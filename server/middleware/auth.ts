import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { settings } from '../../config/settings.ts';
import { getDb, type DbUser } from '../db.ts';

function resolveJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET?.trim();
  if (envSecret) {
    return envSecret;
  }
  const secretPath = path.resolve(path.dirname(settings.DB_PATH), '.jwt-secret');
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const RUNTIME_JWT_SECRET = resolveJwtSecret();

export interface AuthTokenPayload {
  userId: number;
  role: 'STUDENT' | 'ADMIN';
}

export interface AuthenticatedRequest extends Request {
  user?: {
    id: number;
    fullName: string;
    phone: string;
    role: 'STUDENT' | 'ADMIN';
  };
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, RUNTIME_JWT_SECRET, { expiresIn: '7d' });
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, RUNTIME_JWT_SECRET);
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof (decoded as AuthTokenPayload).userId !== 'number' ||
    ((decoded as AuthTokenPayload).role !== 'STUDENT' &&
      (decoded as AuthTokenPayload).role !== 'ADMIN')
  ) {
    throw new Error('Invalid token payload');
  }
  return decoded as AuthTokenPayload;
}

export interface PdfDownloadTicketPayload {
  userId: number;
  requestId: number;
  purpose: 'pdf_download';
}

export function signPdfDownloadTicket(userId: number, requestId: number): string {
  const payload: PdfDownloadTicketPayload = {
    userId,
    requestId,
    purpose: 'pdf_download',
  };
  return jwt.sign(payload, RUNTIME_JWT_SECRET, { expiresIn: '24h' });
}

export function verifyPdfDownloadTicket(ticket: string): PdfDownloadTicketPayload {
  const decoded = jwt.verify(ticket, RUNTIME_JWT_SECRET);
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    (decoded as PdfDownloadTicketPayload).purpose !== 'pdf_download' ||
    typeof (decoded as PdfDownloadTicketPayload).userId !== 'number' ||
    typeof (decoded as PdfDownloadTicketPayload).requestId !== 'number'
  ) {
    throw new Error('Invalid PDF download ticket');
  }
  return decoded as PdfDownloadTicketPayload;
}

export interface PptxDownloadTicketPayload {
  userId: number;
  targetId: number;
  targetKind: 'standalone' | 'companion';
  purpose: 'pptx_download';
}

export function signPptxDownloadTicket(
  userId: number,
  targetId: number,
  targetKind: 'standalone' | 'companion'
): string {
  const payload: PptxDownloadTicketPayload = {
    userId,
    targetId,
    targetKind,
    purpose: 'pptx_download',
  };
  return jwt.sign(payload, RUNTIME_JWT_SECRET, { expiresIn: '24h' });
}

export function verifyPptxDownloadTicket(ticket: string): PptxDownloadTicketPayload {
  const decoded = jwt.verify(ticket, RUNTIME_JWT_SECRET);
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    (decoded as PptxDownloadTicketPayload).purpose !== 'pptx_download' ||
    typeof (decoded as PptxDownloadTicketPayload).userId !== 'number' ||
    typeof (decoded as PptxDownloadTicketPayload).targetId !== 'number' ||
    ((decoded as PptxDownloadTicketPayload).targetKind !== 'standalone' &&
      (decoded as PptxDownloadTicketPayload).targetKind !== 'companion')
  ) {
    throw new Error('Invalid PPTX download ticket');
  }
  return decoded as PptxDownloadTicketPayload;
}

export interface ChunkedUploadTokenPayload {
  userId: number;
  uploadPurpose: 'PROOF' | 'PPTX_SOURCE';
  fileKey: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  purpose: 'chunked_upload';
}

export function signChunkedUploadToken(
  payload: Omit<ChunkedUploadTokenPayload, 'purpose'>
): string {
  const fullPayload: ChunkedUploadTokenPayload = {
    ...payload,
    purpose: 'chunked_upload',
  };
  return jwt.sign(fullPayload, RUNTIME_JWT_SECRET, { expiresIn: '2h' });
}

export function verifyChunkedUploadToken(token: string): ChunkedUploadTokenPayload {
  const decoded = jwt.verify(token, RUNTIME_JWT_SECRET);
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    (decoded as ChunkedUploadTokenPayload).purpose !== 'chunked_upload' ||
    typeof (decoded as ChunkedUploadTokenPayload).userId !== 'number' ||
    ((decoded as ChunkedUploadTokenPayload).uploadPurpose !== 'PROOF' &&
      (decoded as ChunkedUploadTokenPayload).uploadPurpose !== 'PPTX_SOURCE') ||
    typeof (decoded as ChunkedUploadTokenPayload).fileKey !== 'string' ||
    !(decoded as ChunkedUploadTokenPayload).fileKey.trim()
  ) {
    throw new Error('رمز الملف المرفوع غير صالح أو منتهي الصلاحية.');
  }
  return decoded as ChunkedUploadTokenPayload;
}

export function findAuthUserById(userId: number): AuthenticatedRequest['user'] | null {
  const db = getDb();
  const user = db
    .prepare('SELECT id, full_name, phone, role FROM users WHERE id = ?')
    .get(userId) as Pick<DbUser, 'id' | 'full_name' | 'phone' | 'role'> | undefined;

  if (!user) {
    return null;
  }

  return {
    id: user.id,
    fullName: user.full_name,
    phone: user.phone,
    role: user.role,
  };
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً للمتابعة.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'رمز الجلسة غير صالح.' });
    return;
  }

  try {
    const payload = verifyAuthToken(token);
    const user = findAuthUserById(payload.userId);

    if (!user) {
      res.status(401).json({ error: 'الحساب غير موجود أو انتهت صلاحية الجلسة.' });
      return;
    }

    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'ADMIN') {
      res.status(403).json({ error: 'هذه الصلاحية مخصصة لإدارة المنصة فقط.' });
      return;
    }
    next();
  });
}
