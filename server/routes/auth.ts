import bcrypt from 'bcryptjs';
import express from 'express';
import { settings } from '../../config/settings.ts';
import { getDb, isAdminConfigured, normalizePhone, type DbUser } from '../db.ts';
import {
  requireAuth,
  signAuthToken,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';

const router = express.Router();

function isValidPhone(phone: string): boolean {
  return /^01[0125]\d{8}$/.test(phone) || /^\d{8,15}$/.test(phone);
}

router.get('/admin-status', (_req, res) => {
  res.json({
    adminConfigured: isAdminConfigured(),
    envAdminSet: Boolean(
      process.env.ADMIN_PHONE?.trim() && process.env.ADMIN_PASSWORD?.trim()
    ),
  });
});

router.post('/claim-admin', (req, res) => {
  if (isAdminConfigured()) {
    res.status(403).json({
      error: 'تم تفعيل حساب الإدارة مسبقاً ولا يمكن استخدام هذه الخطوة مرة أخرى.',
    });
    return;
  }

  const fullName =
    typeof req.body?.fullName === 'string' && req.body.fullName.trim().length >= 2
      ? req.body.fullName.trim().slice(0, 80)
      : `مدير منصة ${settings.PLATFORM_NAME}`;
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const phone = normalizePhone(rawPhone);
  if (!isValidPhone(phone)) {
    res.status(400).json({ error: 'يرجى إدخال رقم هاتف مصري صحيح لحساب الإدارة.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'كلمة المرور يجب أن تتكون من 6 أحرف على الأقل.' });
    return;
  }

  const db = getDb();
  const passwordHash = bcrypt.hashSync(password, 12);

  try {
    const claimTx = db.transaction(() => {
      const adminCount = db
        .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN'`)
        .get() as { count: number };
      if (adminCount.count > 0) {
        throw new Error('ADMIN_ALREADY_EXISTS');
      }

      const existing = db
        .prepare('SELECT id FROM users WHERE phone = ?')
        .get(phone) as { id: number } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE users SET full_name = ?, password_hash = ?, role = 'ADMIN' WHERE id = ?`
        ).run(fullName, passwordHash, existing.id);
        return existing.id;
      }

      const info = db
        .prepare(
          `INSERT INTO users (full_name, phone, password_hash, role) VALUES (?, ?, ?, 'ADMIN')`
        )
        .run(fullName, phone, passwordHash);
      return Number(info.lastInsertRowid);
    });

    const userId = claimTx();
    const token = signAuthToken({ userId, role: 'ADMIN' });
    res.status(201).json({
      token,
      user: {
        id: userId,
        fullName,
        phone,
        role: 'ADMIN',
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'ADMIN_ALREADY_EXISTS') {
      res.status(403).json({ error: 'تم إعداد حساب الإدارة بالفعل.' });
      return;
    }
    res.status(500).json({ error: 'تعذر تفعيل حساب الإدارة.' });
  }
});

router.post('/register', (req, res) => {
  const fullName =
    typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (fullName.length < 3 || fullName.length > 100) {
    res.status(400).json({ error: 'يرجى كتابة الاسم الكامل (3 أحرف على الأقل).' });
    return;
  }

  const phone = normalizePhone(rawPhone);
  if (!isValidPhone(phone)) {
    res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح (مثال: 01012345678).' });
    return;
  }

  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id FROM users WHERE phone = ?')
    .get(phone) as { id: number } | undefined;

  if (existing) {
    res.status(409).json({ error: 'رقم الهاتف مسجل بالفعل. يمكنك تسجيل الدخول مباشرة.' });
    return;
  }

  const passwordHash = bcrypt.hashSync(password, 12);
  const info = db
    .prepare(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES (?, ?, ?, 'STUDENT')`
    )
    .run(fullName, phone, passwordHash);

  const userId = Number(info.lastInsertRowid);
  const token = signAuthToken({ userId, role: 'STUDENT' });

  res.status(201).json({
    token,
    user: {
      id: userId,
      fullName,
      phone,
      role: 'STUDENT',
    },
  });
});

router.post('/login', (req, res) => {
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const phone = normalizePhone(rawPhone);
  if (!phone || !password) {
    res.status(400).json({ error: 'يرجى إدخال رقم الهاتف وكلمة المرور.' });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT id, full_name, phone, password_hash, role FROM users WHERE phone = ?')
    .get(phone) as DbUser | undefined;

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    res.status(401).json({ error: 'رقم الهاتف أو كلمة المرور غير صحيحة.' });
    return;
  }

  const token = signAuthToken({ userId: user.id, role: user.role });
  res.json({
    token,
    user: {
      id: user.id,
      fullName: user.full_name,
      phone: user.phone,
      role: user.role,
    },
  });
});

router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

export default router;
