import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import { settings } from '../../config/settings.ts';
import {
  getDb,
  getInteractiveStudentsCount,
  isAdminConfigured,
  isValidBcryptHash,
  normalizePhone,
  type DbUser,
} from '../db.ts';
import {
  requireAuth,
  signAuthToken,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { verifyFirebaseAdminToken } from '../services/firebaseAdmin.ts';

const router = express.Router();

function isValidPhone(phone: string): boolean {
  return /^01[0125]\d{8}$/.test(phone) || /^\d{8,15}$/.test(phone);
}

function isValidEgyptianStudentPhone(phone: string): boolean {
  if (!/^01[0125]\d{8}$/.test(phone)) {
    return false;
  }
  const tail8 = phone.slice(3);
  if (new Set(tail8).size <= 1) {
    return false;
  }
  if (/^01(?:01){4}0?$/.test(phone) || phone === '01234567890' || phone === '01112345678' || phone === '01098765432') {
    return false;
  }
  return true;
}

const FAKE_NAME_TOKENS = new Set([
  'طالب',
  'طالبه',
  'مستخدم',
  'تجربه',
  'تيست',
  'ادمن',
  'الادمن',
  'حساب',
  'مجهول',
  'فلان',
  'اسم',
  'شخص',
  'مشترك',
  'test',
  'user',
  'student',
  'admin',
  'demo',
  'guest',
  'unknown',
  'none',
  'asdf',
  'qwer',
  'xxxx',
  'aaaa',
]);

function normalizeNameToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function validateStudentRealFullName(rawName: string): { valid: boolean; cleaned: string; error?: string } {
  const cleaned = rawName.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 5 || cleaned.length > 100) {
    return {
      valid: false,
      cleaned,
      error: 'يرجى كتابة الاسم الحقيقي ثنائياً أو ثلاثياً (كلمتان على الأقل دون أرقام أو أسماء مستعارة).',
    };
  }
  if (!/^[\u0621-\u064AA-Za-z\s]+$/.test(cleaned)) {
    return {
      valid: false,
      cleaned,
      error: 'يجب أن يحتوي الاسم الحقيقي على حروف عربية أو إنجليزية فقط دون أرقام أو رموز.',
    };
  }
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length < 2 || parts.some((p) => p.length < 2)) {
    return {
      valid: false,
      cleaned,
      error: 'يرجى كتابة اسمك الحقيقي ثنائياً أو ثلاثياً (كلمتان على الأقل، كل اسم من حرفين فأكثر).',
    };
  }
  if (parts.some((p) => FAKE_NAME_TOKENS.has(normalizeNameToken(p)) || /^(.)\1{2,}$/.test(normalizeNameToken(p)))) {
    return {
      valid: false,
      cleaned,
      error: 'يُمنع استخدام الألقاب أو الأسماء الوهمية أو المستعارة. يرجى كتابة اسمك الحقيقي ثنائياً أو ثلاثياً.',
    };
  }
  return { valid: true, cleaned };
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
  const rawFullName =
    typeof req.body?.fullName === 'string' ? req.body.fullName : '';
  const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const nameValidation = validateStudentRealFullName(rawFullName);
  if (!nameValidation.valid) {
    res.status(400).json({ error: nameValidation.error });
    return;
  }
  const fullName = nameValidation.cleaned;

  const phone = normalizePhone(rawPhone);
  if (!isValidEgyptianStudentPhone(phone)) {
    res.status(400).json({
      error: 'يرجى إدخال رقم هاتف مصري صحيح مكون من 11 رقماً ويبدأ بـ 010 أو 011 أو 012 أو 015',
    });
    return;
  }

  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT id, full_name, password_hash, role FROM users WHERE phone = ?')
    .get(phone) as
    | { id: number; full_name: string; password_hash: string; role: 'STUDENT' | 'ADMIN' }
    | undefined;

  if (existing) {
    if (existing.role === 'STUDENT' && !isValidBcryptHash(existing.password_hash)) {
      const passwordHash = bcrypt.hashSync(password, 12);
      const nextName = fullName.length >= 3 ? fullName : existing.full_name;
      db.prepare('UPDATE users SET full_name = ?, password_hash = ? WHERE id = ?').run(
        nextName,
        passwordHash,
        existing.id
      );
      const token = signAuthToken({ userId: existing.id, role: 'STUDENT' });
      res.status(200).json({
        token,
        user: {
          id: existing.id,
          fullName: nextName,
          phone,
          role: 'STUDENT',
        },
        registeredStudentsCount: getInteractiveStudentsCount(),
      });
      return;
    }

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
    registeredStudentsCount: getInteractiveStudentsCount(),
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

  if (!user) {
    res.status(401).json({ error: 'رقم الهاتف أو كلمة المرور غير صحيحة.' });
    return;
  }

  if (user.role === 'STUDENT' && !isValidBcryptHash(user.password_hash)) {
    res.status(403).json({
      error:
        'حسابك مسجل لدينا من النسخة السحابية ويحتاج تعيين كلمة مرور جديدة للدخول. أدخل اسمك واضغط «إنشاء الحساب والمتابعة» لتفعيل حسابك بنفس رقم الهاتف.',
      needsPasswordSetup: true,
      fullName: user.full_name && user.full_name !== 'طالب' ? user.full_name : '',
    });
    return;
  }

  if (!bcrypt.compareSync(password, user.password_hash)) {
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

router.post('/firebase-admin-login', async (req, res) => {
  const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
  if (!idToken) {
    res.status(400).json({ error: 'رمز التحقق السحابي غير موجود.' });
    return;
  }

  try {
    const decoded = await verifyFirebaseAdminToken(idToken);
    const db = getDb();

    let adminUser = db
      .prepare(`SELECT id, full_name, phone, role FROM users WHERE role = 'ADMIN' ORDER BY id ASC LIMIT 1`)
      .get() as Pick<DbUser, 'id' | 'full_name' | 'phone' | 'role'> | undefined;

    if (!adminUser) {
      const displayName =
        typeof decoded.name === 'string' && decoded.name.trim().length >= 2
          ? decoded.name.trim().slice(0, 80)
          : `مدير منصة ${settings.PLATFORM_NAME}`;
      const fallbackPhone = normalizePhone(process.env.ADMIN_PHONE || '') || '01151505979';
      const randomHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 12);
      const info = db
        .prepare(
          `INSERT INTO users (full_name, phone, password_hash, role) VALUES (?, ?, ?, 'ADMIN')`
        )
        .run(displayName, fallbackPhone, randomHash);
      adminUser = {
        id: Number(info.lastInsertRowid),
        full_name: displayName,
        phone: fallbackPhone,
        role: 'ADMIN',
      };
    }

    const token = signAuthToken({ userId: adminUser.id, role: 'ADMIN' });
    res.json({
      token,
      user: {
        id: adminUser.id,
        fullName: adminUser.full_name,
        phone: adminUser.phone,
        role: 'ADMIN',
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'FORBIDDEN_ADMIN_EMAIL') {
      res.status(403).json({
        error: 'حساب Google هذا غير مصرّح له بالدخول كأدمن للمنصة.',
      });
      return;
    }
    res.status(401).json({
      error: 'تعذر التحقق من جلسة Google السحابية، يرجى المحاولة مرة أخرى.',
    });
  }
});

router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

export default router;
