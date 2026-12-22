import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { settings } from '../../config/settings.ts';

interface DetectedProofType {
  mimeType: string;
  ext: string;
}

const ALLOWED_UPLOAD_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'application/octet-stream',
  '',
]);

export const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: settings.MAX_PROOF_FILE_SIZE_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    if (!ALLOWED_UPLOAD_MIMES.has(normalizedMime) && !normalizedMime.startsWith('image/')) {
      cb(
        new Error(
          'نوع الملف غير مدعوم. يُسمح فقط بصور (JPG, PNG, WEBP) أو ملفات PDF.'
        )
      );
      return;
    }
    cb(null, true);
  },
});

function detectProofTypeByMagicBytes(buffer: Buffer): DetectedProofType | null {
  if (buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' };
  }
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { mimeType: 'image/png', ext: '.png' };
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp' };
  }
  const gifHead = buffer.subarray(0, 6).toString('ascii');
  if (gifHead === 'GIF87a' || gifHead === 'GIF89a') {
    return { mimeType: 'image/gif', ext: '.gif' };
  }
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', ext: '.pdf' };
  }
  return null;
}

export function saveValidatedProofBuffer(
  buffer: Buffer,
  originalName?: string
): {
  filename: string;
  mimeType: string;
  originalName: string;
} {
  const detected = detectProofTypeByMagicBytes(buffer);
  if (!detected) {
    throw new Error(
      'محتوى ملف إثبات الدفع غير صالح أو غير مدعوم. يرجى رفع صورة واضحة (JPG / PNG / WEBP) أو ملف PDF سليم.'
    );
  }

  fs.mkdirSync(settings.UPLOADS_PROOFS_DIR, { recursive: true });
  const filename = `proof_${crypto.randomUUID()}${detected.ext}`;
  const targetPath = path.resolve(settings.UPLOADS_PROOFS_DIR, filename);

  if (!targetPath.startsWith(settings.UPLOADS_PROOFS_DIR + path.sep)) {
    throw new Error('مسار حفظ الملف غير صالح.');
  }

  fs.writeFileSync(targetPath, buffer);
  const safeOriginal = path
    .basename(originalName || `proof${detected.ext}`)
    .slice(0, 140);

  return {
    filename,
    mimeType: detected.mimeType,
    originalName: safeOriginal,
  };
}

export function saveValidatedProofFile(file: Express.Multer.File): {
  filename: string;
  mimeType: string;
  originalName: string;
} {
  return saveValidatedProofBuffer(file.buffer, file.originalname);
}

export function resolveSafeProofPath(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(settings.UPLOADS_PROOFS_DIR, safeName);
  if (!resolved.startsWith(settings.UPLOADS_PROOFS_DIR + path.sep)) {
    throw new Error('مسار الملف غير مصرح به.');
  }
  return resolved;
}

export function resolveSafePdfPath(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(settings.UPLOADS_PDFS_DIR, safeName);
  if (!resolved.startsWith(settings.UPLOADS_PDFS_DIR + path.sep)) {
    throw new Error('مسار الملف غير مصرح به.');
  }
  return resolved;
}

export const pdfManualUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB max manual research PDF
  },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (
      normalizedMime !== 'application/pdf' &&
      normalizedMime !== 'application/x-pdf' &&
      normalizedMime !== 'application/octet-stream' &&
      normalizedMime !== '' &&
      ext !== '.pdf'
    ) {
      cb(new Error('يُسمح فقط برفع ملفات بصيغة PDF.'));
      return;
    }
    cb(null, true);
  },
});

function estimatePdfPageCount(buffer: Buffer): number {
  try {
    const text = buffer.toString('latin1');
    const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    if (matches && matches.length > 0) {
      return matches.length;
    }
  } catch {
    // ignore scan fallback
  }
  return 1;
}

export function saveValidatedPdfBuffer(
  buffer: Buffer,
  referenceCode: string,
  prefix = 'manual'
): { pdfFilename: string; pageCount: number } {
  const headerSlice = buffer.subarray(0, 32).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new Error('الملف المرفوع ليس ملف PDF صالحاً أو قد يكون تالفاً.');
  }

  fs.mkdirSync(settings.UPLOADS_PDFS_DIR, { recursive: true });
  const safeRef = referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'research';
  const pdfFilename = `${prefix}_${safeRef}_${crypto.randomUUID()}.pdf`;
  const targetPath = path.resolve(settings.UPLOADS_PDFS_DIR, pdfFilename);

  if (!targetPath.startsWith(settings.UPLOADS_PDFS_DIR + path.sep)) {
    throw new Error('مسار حفظ ملف PDF غير صالح.');
  }

  fs.writeFileSync(targetPath, buffer);
  return {
    pdfFilename,
    pageCount: estimatePdfPageCount(buffer),
  };
}

export function saveValidatedPdfFile(
  file: Express.Multer.File,
  referenceCode: string
): { pdfFilename: string; pageCount: number } {
  return saveValidatedPdfBuffer(file.buffer, referenceCode, 'manual');
}

export function resolveSafePptxPath(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(settings.UPLOADS_PPTX_DIR, safeName);
  if (!resolved.startsWith(settings.UPLOADS_PPTX_DIR + path.sep)) {
    throw new Error('مسار ملف الباوربوينت غير مصرح به.');
  }
  return resolved;
}

export const pptxManualUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (
      normalizedMime !==
        'application/vnd.openxmlformats-officedocument.presentationml.presentation' &&
      normalizedMime !== 'application/octet-stream' &&
      normalizedMime !== '' &&
      ext !== '.pptx'
    ) {
      cb(new Error('يُسمح فقط برفع عروض تقديمية بصيغة PPTX.'));
      return;
    }
    cb(null, true);
  },
});

export function saveValidatedPptxBuffer(
  buffer: Buffer,
  referenceCode: string,
  prefix = 'manual_pptx'
): { pptxFilename: string } {
  if (
    buffer.length < 32 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    buffer[2] !== 0x03 ||
    buffer[3] !== 0x04
  ) {
    throw new Error('الملف المرفوع ليس عرضاً تقديمياً صالحاً بصيغة PPTX.');
  }

  fs.mkdirSync(settings.UPLOADS_PPTX_DIR, { recursive: true });
  const safeRef =
    referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'deck';
  const pptxFilename = `${prefix}_${safeRef}_${crypto.randomUUID()}.pptx`;
  const targetPath = path.resolve(settings.UPLOADS_PPTX_DIR, pptxFilename);

  if (!targetPath.startsWith(settings.UPLOADS_PPTX_DIR + path.sep)) {
    throw new Error('مسار حفظ ملف PPTX غير صالح.');
  }

  fs.writeFileSync(targetPath, buffer);
  return { pptxFilename };
}

export const pptxOrderUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: settings.MAX_PPTX_SOURCE_FILE_SIZE_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    const ext = path.extname(file.originalname || '').toLowerCase();

    if (file.fieldname === 'proof') {
      if (
        !ALLOWED_UPLOAD_MIMES.has(normalizedMime) &&
        !normalizedMime.startsWith('image/')
      ) {
        cb(
          new Error(
            'نوع ملف إيصال الدفع غير مدعوم. يُسمح بصور (JPG, PNG, WEBP) أو PDF.'
          )
        );
        return;
      }
      cb(null, true);
      return;
    }

    if (file.fieldname === 'document') {
      const allowedDocExts = new Set(['.pdf', '.docx', '.txt']);
      const allowedDocMimes = new Set([
        'application/pdf',
        'application/x-pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
        'application/octet-stream',
        '',
      ]);
      if (!allowedDocExts.has(ext) && !allowedDocMimes.has(normalizedMime)) {
        cb(
          new Error(
            'صيغة ملف البحث غير مدعومة. الصيغ المتاحة: PDF أو DOCX أو TXT.'
          )
        );
        return;
      }
      cb(null, true);
      return;
    }

    cb(new Error('حقل الملف المرفوع غير معروف.'));
  },
});

export function savePptxSourceDocument(
  buffer: Buffer,
  originalName?: string
): { filename: string } {
  fs.mkdirSync(settings.UPLOADS_PPTX_SOURCES_DIR, { recursive: true });
  const rawExt = path.extname(originalName || '').toLowerCase();
  const safeExt =
    rawExt === '.pdf' || rawExt === '.docx' || rawExt === '.txt' ? rawExt : '.pdf';
  const filename = `pptx_src_${crypto.randomUUID()}${safeExt}`;
  const targetPath = path.resolve(settings.UPLOADS_PPTX_SOURCES_DIR, filename);

  if (!targetPath.startsWith(settings.UPLOADS_PPTX_SOURCES_DIR + path.sep)) {
    throw new Error('مسار حفظ ملف مصدر الباوربوينت غير صالح.');
  }

  fs.writeFileSync(targetPath, buffer);
  return { filename };
}

export function resolveSafePptxSourcePath(filename: string): string {
  const safeName = path.basename(filename);
  const resolved = path.resolve(settings.UPLOADS_PPTX_SOURCES_DIR, safeName);
  if (!resolved.startsWith(settings.UPLOADS_PPTX_SOURCES_DIR + path.sep)) {
    throw new Error('مسار ملف مصدر الباوربوينت غير مصرح به.');
  }
  return resolved;
}

function cleanupExpiredTempChunks(maxAgeMs = 2 * 60 * 60 * 1000): void {
  try {
    if (!fs.existsSync(settings.UPLOADS_TEMP_CHUNKS_DIR)) return;
    const now = Date.now();
    const entries = fs.readdirSync(settings.UPLOADS_TEMP_CHUNKS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(settings.UPLOADS_TEMP_CHUNKS_DIR, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs > maxAgeMs) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch {
        // ignore single entry cleanup error
      }
    }
  } catch {
    // ignore directory cleanup error
  }
}

export function resolveSafeTempChunkFilePath(fileKey: string): string {
  const safeName = path.basename(fileKey).replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeName || safeName !== fileKey) {
    throw new Error('معرف الملف المؤقت غير صالح.');
  }
  const resolved = path.resolve(settings.UPLOADS_TEMP_CHUNKS_DIR, safeName);
  if (!resolved.startsWith(settings.UPLOADS_TEMP_CHUNKS_DIR + path.sep)) {
    throw new Error('مسار الملف المؤقت غير مصرح به.');
  }
  return resolved;
}

export function saveTempUploadChunk(params: {
  userId: number;
  uploadId: string;
  chunkIndex: number;
  totalChunks: number;
  chunkBuffer: Buffer;
  maxBytes: number;
}): {
  complete: boolean;
  receivedCount: number;
  fileKey?: string;
  fileSize?: number;
} {
  cleanupExpiredTempChunks();
  fs.mkdirSync(settings.UPLOADS_TEMP_CHUNKS_DIR, { recursive: true });

  const safeUploadId = params.uploadId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (safeUploadId.length < 8 || safeUploadId.length > 64) {
    throw new Error('معرف الرفع غير صالح.');
  }
  if (
    !Number.isInteger(params.totalChunks) ||
    params.totalChunks < 1 ||
    params.totalChunks > 80 ||
    !Number.isInteger(params.chunkIndex) ||
    params.chunkIndex < 0 ||
    params.chunkIndex >= params.totalChunks
  ) {
    throw new Error('ترتيب جزء الملف المرفوع غير صالح.');
  }
  if (params.chunkBuffer.length === 0 || params.chunkBuffer.length > 1024 * 1024) {
    throw new Error('حجم جزء الملف المرفوع غير صالح.');
  }

  const chunkDirName = `u${params.userId}_${safeUploadId}`;
  const chunkDir = path.resolve(settings.UPLOADS_TEMP_CHUNKS_DIR, chunkDirName);
  if (!chunkDir.startsWith(settings.UPLOADS_TEMP_CHUNKS_DIR + path.sep)) {
    throw new Error('مسار أجزاء الرفع غير صالح.');
  }
  fs.mkdirSync(chunkDir, { recursive: true });

  const partPath = path.join(chunkDir, `part_${String(params.chunkIndex).padStart(4, '0')}`);
  fs.writeFileSync(partPath, params.chunkBuffer);

  let receivedCount = 0;
  let totalSize = 0;
  for (let i = 0; i < params.totalChunks; i += 1) {
    const p = path.join(chunkDir, `part_${String(i).padStart(4, '0')}`);
    if (fs.existsSync(p)) {
      receivedCount += 1;
      totalSize += fs.statSync(p).size;
    }
  }

  if (totalSize > params.maxBytes) {
    fs.rmSync(chunkDir, { recursive: true, force: true });
    throw new Error(
      `حجم الملف يتجاوز الحد الأقصى المسموح به (${Math.round(params.maxBytes / (1024 * 1024))} ميجابايت).`
    );
  }

  if (receivedCount < params.totalChunks) {
    return { complete: false, receivedCount };
  }

  const fileKey = `u${params.userId}_${safeUploadId}.bin`;
  const assembledPath = resolveSafeTempChunkFilePath(fileKey);
  const parts: Buffer[] = [];
  for (let i = 0; i < params.totalChunks; i += 1) {
    const p = path.join(chunkDir, `part_${String(i).padStart(4, '0')}`);
    parts.push(fs.readFileSync(p));
  }
  const assembledBuffer = Buffer.concat(parts);
  if (assembledBuffer.length > params.maxBytes) {
    fs.rmSync(chunkDir, { recursive: true, force: true });
    throw new Error(
      `حجم الملف يتجاوز الحد الأقصى المسموح به (${Math.round(params.maxBytes / (1024 * 1024))} ميجابايت).`
    );
  }
  fs.writeFileSync(assembledPath, assembledBuffer);
  fs.rmSync(chunkDir, { recursive: true, force: true });

  return {
    complete: true,
    receivedCount,
    fileKey,
    fileSize: assembledBuffer.length,
  };
}

export function consumeTempAssembledFile(fileKey: string): Buffer {
  const assembledPath = resolveSafeTempChunkFilePath(fileKey);
  if (!fs.existsSync(assembledPath)) {
    throw new Error('انتهت صلاحية الملف المؤقت المرفوع. يرجى إعادة اختيار الملف والمحاولة مرة أخرى.');
  }
  const buffer = fs.readFileSync(assembledPath);
  try {
    fs.unlinkSync(assembledPath);
  } catch {
    // ignore cleanup error
  }
  return buffer;
}
