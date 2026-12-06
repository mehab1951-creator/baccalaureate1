import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { settings } from '../config/settings.ts';

export interface DbUser {
  id: number;
  full_name: string;
  phone: string;
  password_hash: string;
  role: 'STUDENT' | 'ADMIN';
  created_at: string;
}

export interface ParticipantRecord {
  index: number;
  name: string;
  phone: string;
  role: string;
  questionNumbers: number[];
}

export type RequestStatus =
  | 'PENDING_PAYMENT_REVIEW'
  | 'GENERATING'
  | 'COMPLETED'
  | 'REJECTED'
  | 'FAILED';

export interface DbResearchPackage {
  id: number;
  package_code: string;
  user_id: number;
  student_name: string;
  school_name: string;
  educational_admin: string;
  track_id: string;
  track_label: string;
  fourth_subject: string;
  participation_mode: 'INDIVIDUAL' | 'GROUP';
  participants_json: string;
  payment_method: 'VODAFONE_CASH' | 'INSTAPAY';
  payment_amount_egp: number;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  status: RequestStatus;
  rejection_reason: string | null;
  approved_by_user_id: number | null;
  approved_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbResearchRequest {
  id: number;
  reference_code: string;
  user_id: number;
  package_id: number | null;
  track_label: string | null;
  student_name: string;
  school_name: string;
  educational_admin: string;
  subject: string;
  research_title: string;
  participation_mode: 'INDIVIDUAL' | 'GROUP';
  participants_json: string;
  questions_json: string;
  payment_method: 'VODAFONE_CASH' | 'INSTAPAY';
  payment_amount_egp: number;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  status: RequestStatus;
  rejection_reason: string | null;
  generation_error: string | null;
  research_content_json: string | null;
  pdf_filename: string | null;
  word_count: number;
  page_count: number;
  approved_by_user_id: number | null;
  approved_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

let dbInstance: Database.Database | null = null;

export function normalizePhone(raw: string): string {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const westernDigits = '0123456789';
  let converted = raw.trim();
  for (let i = 0; i < arabicDigits.length; i += 1) {
    converted = converted.replaceAll(arabicDigits[i], westernDigits[i]);
  }
  const digits = converted.replace(/[^\d]/g, '');
  if (digits.startsWith('20') && digits.length === 12 && digits[2] === '1') {
    return `0${digits.slice(2)}`;
  }
  if (digits.startsWith('0020') && digits.length === 14) {
    return `0${digits.slice(4)}`;
  }
  return digits;
}

export function ensureDirectories(): void {
  fs.mkdirSync(path.dirname(settings.DB_PATH), { recursive: true });
  fs.mkdirSync(settings.UPLOADS_PROOFS_DIR, { recursive: true });
  fs.mkdirSync(settings.UPLOADS_PDFS_DIR, { recursive: true });
}

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  ensureDirectories();
  const db = new Database(settings.DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'STUDENT' CHECK (role IN ('STUDENT', 'ADMIN')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS research_packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      package_code TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      school_name TEXT NOT NULL,
      educational_admin TEXT NOT NULL,
      track_id TEXT NOT NULL,
      track_label TEXT NOT NULL,
      fourth_subject TEXT NOT NULL,
      participation_mode TEXT NOT NULL CHECK (participation_mode IN ('INDIVIDUAL', 'GROUP')),
      participants_json TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('VODAFONE_CASH', 'INSTAPAY')),
      payment_amount_egp INTEGER NOT NULL DEFAULT 170,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT_REVIEW'
        CHECK (status IN ('PENDING_PAYMENT_REVIEW', 'GENERATING', 'COMPLETED', 'REJECTED', 'FAILED')),
      rejection_reason TEXT,
      approved_by_user_id INTEGER,
      approved_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS research_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference_code TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      package_id INTEGER,
      track_label TEXT,
      student_name TEXT NOT NULL,
      school_name TEXT NOT NULL,
      educational_admin TEXT NOT NULL,
      subject TEXT NOT NULL,
      research_title TEXT NOT NULL,
      participation_mode TEXT NOT NULL CHECK (participation_mode IN ('INDIVIDUAL', 'GROUP')),
      participants_json TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('VODAFONE_CASH', 'INSTAPAY')),
      payment_amount_egp INTEGER NOT NULL DEFAULT 50,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT_REVIEW'
        CHECK (status IN ('PENDING_PAYMENT_REVIEW', 'GENERATING', 'COMPLETED', 'REJECTED', 'FAILED')),
      rejection_reason TEXT,
      generation_error TEXT,
      research_content_json TEXT,
      pdf_filename TEXT,
      word_count INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0,
      approved_by_user_id INTEGER,
      approved_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (package_id) REFERENCES research_packages(id) ON DELETE CASCADE,
      FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_requests_user_id ON research_requests(user_id);
    CREATE INDEX IF NOT EXISTS idx_requests_status ON research_requests(status);
    CREATE INDEX IF NOT EXISTS idx_packages_user_id ON research_packages(user_id);
  `);

  // Safe schema migration for existing SQLite databases created prior to package support
  const reqColumns = db
    .prepare(`PRAGMA table_info(research_requests)`)
    .all() as { name: string }[];
  const existingCols = new Set(reqColumns.map((c) => c.name));
  if (!existingCols.has('package_id')) {
    db.exec(
      `ALTER TABLE research_requests ADD COLUMN package_id INTEGER REFERENCES research_packages(id) ON DELETE CASCADE`
    );
  }
  if (!existingCols.has('track_label')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN track_label TEXT`);
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_requests_package_id ON research_requests(package_id)`
  );

  // Recover any interrupted generation jobs across restarts
  db.prepare(
    `UPDATE research_requests
     SET status = 'FAILED',
         generation_error = 'توقفت عملية التوليد أثناء إعادة تشغيل الخادم. يمكن للإدارة إعادة المحاولة.',
         updated_at = datetime('now')
     WHERE status = 'GENERATING'`
  ).run();

  db.prepare(
    `UPDATE research_packages
     SET status = 'FAILED',
         updated_at = datetime('now')
     WHERE status = 'GENERATING'`
  ).run();

  seedEnvAdmin(db);
  dbInstance = db;
  return db;
}

function seedEnvAdmin(db: Database.Database): void {
  const rawAdminPhone = process.env.ADMIN_PHONE?.trim() || '';
  const rawAdminPassword = process.env.ADMIN_PASSWORD?.trim() || '';

  if (!rawAdminPhone || !rawAdminPassword) {
    return;
  }

  const adminPhone = normalizePhone(rawAdminPhone);
  if (adminPhone.length < 8) {
    return;
  }

  const passwordHash = bcrypt.hashSync(rawAdminPassword, 12);
  const existing = db
    .prepare('SELECT id FROM users WHERE phone = ?')
    .get(adminPhone) as { id: number } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE users SET role = 'ADMIN', password_hash = ? WHERE id = ?`
    ).run(passwordHash, existing.id);
  } else {
    db.prepare(
      `INSERT INTO users (full_name, phone, password_hash, role) VALUES (?, ?, ?, 'ADMIN')`
    ).run(`مدير منصة ${settings.PLATFORM_NAME}`, adminPhone, passwordHash);
  }
}

export function isAdminConfigured(): boolean {
  const db = getDb();
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN'`)
    .get() as { count: number };
  return row.count > 0;
}

export function generateReferenceCode(id: number): string {
  const year = new Date().getFullYear();
  return `BAK-${year}-${String(id).padStart(4, '0')}`;
}

export function generatePackageCode(id: number): string {
  const year = new Date().getFullYear();
  return `PKG-${year}-${String(id).padStart(4, '0')}`;
}
