import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { settings } from '../../config/settings.ts';
import { resolveSafePdfPath } from '../middleware/upload.ts';

interface PdfPackEntry {
  pack: string;
  offset: number;
  length: number;
}

type PdfPackIndex = Record<string, PdfPackEntry>;

const PACKS_DIR = path.resolve(path.dirname(settings.DB_PATH), 'pdf-packs');
const INDEX_PATH = path.join(PACKS_DIR, 'index.json');

let cachedIndex: PdfPackIndex | null | undefined;

function loadArchiveIndex(): PdfPackIndex | null {
  if (cachedIndex !== undefined) {
    return cachedIndex;
  }
  try {
    if (!fs.existsSync(INDEX_PATH)) {
      cachedIndex = null;
      return null;
    }
    const raw = fs.readFileSync(INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw) as PdfPackIndex;
    cachedIndex = parsed && typeof parsed === 'object' ? parsed : null;
    return cachedIndex;
  } catch {
    cachedIndex = null;
    return null;
  }
}

export function clearArchiveIndexCache(): void {
  cachedIndex = undefined;
}

function findNextStreamKeyword(lat: string, fromPos: number): { idx: number; nlLen: number } | null {
  let searchFrom = fromPos;
  while (searchFrom < lat.length) {
    const idxLf = lat.indexOf('stream\n', searchFrom);
    const idxCrlf = lat.indexOf('stream\r\n', searchFrom);
    let idx = -1;
    let nlLen = 1;
    if (idxLf !== -1 && (idxCrlf === -1 || idxLf < idxCrlf)) {
      idx = idxLf;
      nlLen = 1;
    } else if (idxCrlf !== -1) {
      idx = idxCrlf;
      nlLen = 2;
    }
    if (idx === -1) return null;
    if (idx === 0 || /[\s>]/.test(lat[idx - 1])) {
      return { idx, nlLen };
    }
    searchFrom = idx + 6;
  }
  return null;
}

export function unpackPdfStreams(buf: Buffer): Buffer {
  const lat = buf.toString('latin1');
  const xrefPos =
    lat.lastIndexOf('\nxref\n') !== -1
      ? lat.lastIndexOf('\nxref\n')
      : lat.lastIndexOf('\nxref\r\n');
  const limit = xrefPos > 0 ? xrefPos : lat.length;

  const out: Buffer[] = [];
  let pos = 0;
  let last = 0;

  while (pos < limit) {
    const marker = findNextStreamKeyword(lat, pos);
    if (!marker || marker.idx >= limit) break;

    const dataStart = marker.idx + 6 + marker.nlLen;
    let eIdx = lat.indexOf('\nendstream', dataStart);
    const eIdxCr = lat.indexOf('\r\nendstream', dataStart);
    if (eIdxCr !== -1 && (eIdx === -1 || eIdxCr < eIdx)) {
      eIdx = eIdxCr;
    }
    if (eIdx === -1 || eIdx >= limit) break;

    const objStart = lat.lastIndexOf(' obj', marker.idx);
    const header = lat.slice(Math.max(objStart, last), marker.idx);
    if (/\/Filter\s*\/FlateDecode\b/.test(header) && !/\/DecodeParms/.test(header)) {
      const rawStream = buf.subarray(dataStart, eIdx);
      try {
        const inflated = zlib.inflateSync(rawStream);
        out.push(buf.subarray(last, dataStart));
        out.push(inflated);
        last = eIdx;
      } catch {
        // Leave stream as-is if inflate fails
      }
    }
    pos = eIdx + 11;
  }

  out.push(buf.subarray(last));
  return Buffer.concat(out);
}

export function repackPdfStreams(unpackedBuf: Buffer): Buffer {
  const lat = unpackedBuf.toString('latin1');
  const xrefPos =
    lat.lastIndexOf('\nxref\n') !== -1
      ? lat.lastIndexOf('\nxref\n') + 1
      : lat.lastIndexOf('\nxref\r\n') + 1;
  if (xrefPos <= 0) {
    throw new Error('Missing xref table in unpacked PDF');
  }
  const trailerMatch = lat.slice(xrefPos).match(/trailer\s*(<<[\s\S]*?>>)/);
  if (!trailerMatch) {
    throw new Error('Missing trailer dictionary in unpacked PDF');
  }
  const trailerDict = trailerMatch[1];

  const firstObjMatch = /(\d+)\s+(\d+)\s+obj\b/.exec(lat);
  if (!firstObjMatch) {
    throw new Error('Missing PDF objects in unpacked PDF');
  }

  const bodySourceLat = lat.slice(0, xrefPos);
  const objHeaderRe = /(?:^|\r?\n)(\d+)\s+(\d+)\s+obj\b/g;
  const objMatches: { objNum: number; gen: number; start: number }[] = [];
  let hm: RegExpExecArray | null;
  while ((hm = objHeaderRe.exec(bodySourceLat)) !== null) {
    const leadingNl = hm[0].startsWith('\r\n') ? 2 : hm[0].startsWith('\n') ? 1 : 0;
    objMatches.push({
      objNum: Number(hm[1]),
      gen: Number(hm[2]),
      start: hm.index + leadingNl,
    });
  }

  if (objMatches.length === 0) {
    throw new Error('Missing PDF objects in unpacked PDF');
  }

  const parts: Buffer[] = [unpackedBuf.subarray(0, objMatches[0].start)];
  let runningLen = objMatches[0].start;
  const offsets = new Map<number, { gen: number; off: number }>();

  for (let i = 0; i < objMatches.length; i += 1) {
    const cur = objMatches[i];
    const nextStart = i + 1 < objMatches.length ? objMatches[i + 1].start : xrefPos;
    const endobjIdx = bodySourceLat.lastIndexOf('endobj', nextStart);
    if (endobjIdx <= cur.start) continue;

    const objEnd = endobjIdx + 6;
    offsets.set(cur.objNum, { gen: cur.gen, off: runningLen });

    const objBodyBuf = unpackedBuf.subarray(cur.start, objEnd);
    const objBodyLat = bodySourceLat.slice(cur.start, objEnd);

    const streamMarker = findNextStreamKeyword(objBodyLat, 0);
    if (streamMarker) {
      const sStart = streamMarker.idx + 6 + streamMarker.nlLen;
      let sEnd = objBodyLat.lastIndexOf('\r\nendstream');
      const sEndLf = objBodyLat.lastIndexOf('\nendstream');
      if (sEndLf !== -1 && (sEnd === -1 || sEndLf > sEnd)) {
        sEnd = sEndLf;
      }
      const dictPart = objBodyLat.slice(0, streamMarker.idx);
      if (
        sEnd >= sStart &&
        /\/Filter\s*\/FlateDecode\b/.test(dictPart) &&
        !/\/DecodeParms/.test(dictPart) &&
        /\/Length\s+\d+/.test(dictPart)
      ) {
        const decBytes = objBodyBuf.subarray(sStart, sEnd);
        const defBytes = zlib.deflateSync(decBytes, { level: 6 });
        const newDict = dictPart.replace(/\/Length\s+\d+/, `/Length ${defBytes.length}`);
        const p1 = Buffer.from(newDict + objBodyLat.slice(streamMarker.idx, sStart), 'latin1');
        const p3 = Buffer.from(objBodyLat.slice(sEnd), 'latin1');
        parts.push(p1, defBytes, p3, Buffer.from('\n', 'latin1'));
        runningLen += p1.length + defBytes.length + p3.length + 1;
        continue;
      }
    }

    parts.push(objBodyBuf, Buffer.from('\n', 'latin1'));
    runningLen += objBodyBuf.length + 1;
  }

  const bodyBuf = Buffer.concat(parts);
  const xrefStart = bodyBuf.length;
  const maxObj = Math.max(...offsets.keys());
  const xrefLines = ['xref', `0 ${maxObj + 1}`, '0000000000 65535 f '];
  for (let i = 1; i <= maxObj; i += 1) {
    const info = offsets.get(i);
    if (!info) {
      xrefLines.push('0000000000 65535 f ');
    } else {
      xrefLines.push(
        `${String(info.off).padStart(10, '0')} ${String(info.gen).padStart(5, '0')} n `
      );
    }
  }
  const fixedTrailer = trailerDict.replace(/\/Size\s+\d+/, `/Size ${maxObj + 1}`);
  const tail = `${xrefLines.join('\n')}\ntrailer\n${fixedTrailer}\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.concat([bodyBuf, Buffer.from(tail, 'latin1')]);
}

export function hasArchivedPdf(pdfFilename: string | null | undefined): boolean {
  if (!pdfFilename) return false;
  const index = loadArchiveIndex();
  if (!index) return false;
  return Object.prototype.hasOwnProperty.call(index, path.basename(pdfFilename));
}

export function restoreArchivedPdfBuffer(
  pdfFilename: string | null | undefined
): Buffer | null {
  if (!pdfFilename) return null;
  const safeName = path.basename(pdfFilename);
  const index = loadArchiveIndex();
  const entry = index?.[safeName];
  if (!entry) {
    return null;
  }

  const packFile = path.resolve(PACKS_DIR, path.basename(entry.pack));
  if (!packFile.startsWith(PACKS_DIR + path.sep) || !fs.existsSync(packFile)) {
    return null;
  }

  try {
    const compressed = fs.readFileSync(packFile);
    const isZstd =
      packFile.endsWith('.zst') ||
      (compressed.length >= 4 &&
        compressed[0] === 0x28 &&
        compressed[1] === 0xb5 &&
        compressed[2] === 0x2f &&
        compressed[3] === 0xfd);
    const zlibWithZstd = zlib as typeof zlib & {
      zstdDecompressSync?: (buf: Buffer) => Buffer;
    };
    const decompressed = isZstd
      ? (() => {
          if (typeof zlibWithZstd.zstdDecompressSync !== 'function') {
            throw new Error('Zstd decompression requires Node.js 22+');
          }
          return zlibWithZstd.zstdDecompressSync(compressed);
        })()
      : zlib.brotliDecompressSync(compressed);
    const unpackedPdf = decompressed.subarray(
      entry.offset,
      entry.offset + entry.length
    );
    return repackPdfStreams(unpackedPdf);
  } catch (err) {
    console.error(`[PdfArchive] Failed to restore ${safeName}:`, err);
    return null;
  }
}

export function ensureArchivedPdfRestored(
  pdfFilename: string | null | undefined
): boolean {
  if (!pdfFilename) return false;
  const safeName = path.basename(pdfFilename);
  let targetPath: string;
  try {
    targetPath = resolveSafePdfPath(safeName);
  } catch {
    return false;
  }
  if (fs.existsSync(targetPath)) {
    return true;
  }

  const repackedPdf = restoreArchivedPdfBuffer(safeName);
  if (!repackedPdf) {
    return false;
  }

  try {
    fs.mkdirSync(settings.UPLOADS_PDFS_DIR, { recursive: true });
    fs.writeFileSync(targetPath, repackedPdf);
    return true;
  } catch (err) {
    console.error(`[PdfArchive] Failed to write restored ${safeName}:`, err);
    return false;
  }
}

export function pruneCachedPdfFiles(maxKeep = 12): void {
  try {
    if (!fs.existsSync(settings.UPLOADS_PDFS_DIR)) return;
    const entries = fs
      .readdirSync(settings.UPLOADS_PDFS_DIR)
      .filter(
        (name) =>
          name.endsWith('.pdf') &&
          !name.startsWith('manual_') &&
          (name.startsWith('v9form_') ||
            name.startsWith('v8word_') ||
            name.startsWith('v7word_') ||
            name.startsWith('synced_'))
      )
      .map((name) => {
        const full = path.join(settings.UPLOADS_PDFS_DIR, name);
        try {
          const stat = fs.statSync(full);
          return { full, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (let i = maxKeep; i < entries.length; i += 1) {
      try {
        fs.unlinkSync(entries[i].full);
      } catch {
        // ignore cleanup failure
      }
    }
  } catch {
    // ignore cleanup failure
  }
}
