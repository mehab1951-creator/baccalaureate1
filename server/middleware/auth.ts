import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { getDb, type DbUser } from '../db.ts';

// Ephemeral fallback secret for local preview if JWT_SECRET is not provided in environment
const RUNTIME_JWT_SECRET =
  process.env.JWT_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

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
    const db = getDb();
    const user = db
      .prepare('SELECT id, full_name, phone, role FROM users WHERE id = ?')
      .get(payload.userId) as Pick<DbUser, 'id' | 'full_name' | 'phone' | 'role'> | undefined;

    if (!user) {
      res.status(401).json({ error: 'الحساب غير موجود أو انتهت صلاحية الجلسة.' });
      return;
    }

    req.user = {
      id: user.id,
      fullName: user.full_name,
      phone: user.phone,
      role: user.role,
    };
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
