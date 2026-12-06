import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { settings } from '../../config/settings.ts';

const ALLOWED_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

export const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: settings.MAX_PROOF_FILE_SIZE_BYTES,
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TO_EXT[file.mimetype]) {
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

function hasValidMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;

  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  return false;
}

export function saveValidatedProofFile(file: Express.Multer.File): {
  filename: string;
  mimeType: string;
  originalName: string;
} {
  const ext = ALLOWED_MIME_TO_EXT[file.mimetype];
  if (!ext || !hasValidMagicBytes(file.buffer, file.mimetype)) {
    throw new Error(
      'محتوى ملف إثبات الدفع غير صالح. يرجى رفع صورة واضحة أو ملف PDF سليم.'
    );
  }

  fs.mkdirSync(settings.UPLOADS_PROOFS_DIR, { recursive: true });
  const filename = `proof_${crypto.randomUUID()}${ext}`;
  const targetPath = path.resolve(settings.UPLOADS_PROOFS_DIR, filename);

  if (!targetPath.startsWith(settings.UPLOADS_PROOFS_DIR + path.sep)) {
    throw new Error('مسار حفظ الملف غير صالح.');
  }

  fs.writeFileSync(targetPath, file.buffer);
  const safeOriginal = path.basename(file.originalname || `proof${ext}`).slice(0, 140);

  return {
    filename,
    mimeType: file.mimetype,
    originalName: safeOriginal,
  };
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
