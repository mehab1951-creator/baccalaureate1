import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import path from 'node:path';
import { settings } from '../config/settings.ts';
import {
  isValidBcryptHash,
  seedBundledBackupIfNeeded,
} from './services/backupRestore.ts';
import {
  DEFAULT_USD_TO_EGP_RATE,
  GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
  GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
  sanitizeModelUsdPer1MRate,
  sanitizeUsdToEgpRate,
  type AiPricingSettings,
} from '../shared/aiPricing.ts';

export { isValidBcryptHash };

export interface DbUser {
  id: number;
  full_name: string;
  phone: string;
  password_hash: string;
  role: 'STUDENT' | 'ADMIN';
  created_at: string;
  cloud_synced?: number;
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

export type FormFillMode = 'AI_AUTO' | 'BLANK_PRINT';
export type PptxOrderSourceType = 'EXISTING_RESEARCH' | 'UPLOADED_FILE';
export type CompanionPptxStatus = 'NONE' | 'PENDING' | 'GENERATING' | 'COMPLETED' | 'FAILED';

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
  team_name?: string | null;
  supervisor_name?: string | null;
  participation_mode: 'INDIVIDUAL' | 'GROUP';
  participants_json: string;
  payment_method: 'VODAFONE_CASH' | 'INSTAPAY';
  payment_amount_egp: number;
  promo_code?: string | null;
  discount_amount_egp?: number;
  form_fill_mode?: FormFillMode;
  include_pptx?: number;
  pptx_slide_count?: number;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  sender_phone?: string | null;
  receipt_verification_status?: string | null;
  receipt_verification_json?: string | null;
  receipt_tx_id?: string | null;
  status: RequestStatus;
  rejection_reason: string | null;
  approved_by_user_id: number | null;
  approved_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  receipt_url?: string | null;
  cloud_synced?: number;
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
  main_research_question?: string | null;
  team_name?: string | null;
  supervisor_name?: string | null;
  participation_mode: 'INDIVIDUAL' | 'GROUP';
  participants_json: string;
  questions_json: string;
  payment_method: 'VODAFONE_CASH' | 'INSTAPAY';
  payment_amount_egp: number;
  form_fill_mode?: FormFillMode;
  include_pptx?: number;
  pptx_slide_count?: number;
  pptx_filename?: string | null;
  pptx_url?: string | null;
  pptx_status?: CompanionPptxStatus | null;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  sender_phone?: string | null;
  receipt_verification_status?: string | null;
  receipt_verification_json?: string | null;
  receipt_tx_id?: string | null;
  status: RequestStatus;
  rejection_reason: string | null;
  generation_error: string | null;
  research_content_json: string | null;
  pdf_filename: string | null;
  receipt_url?: string | null;
  pdf_url?: string | null;
  word_count: number;
  page_count: number;
  ai_model?: string | null;
  prompt_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  batch_progress_json?: string | null;
  batch_usages_json?: string | null;
  auto_fallback?: number;
  error_telemetry_json?: string | null;
  approved_by_user_id: number | null;
  approved_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  cloud_synced?: number;
  paper_cloud_synced?: number;
}

export interface DbPptxOrder {
  id: number;
  order_code: string;
  user_id: number;
  source_type: PptxOrderSourceType;
  source_request_id: number | null;
  source_original_name: string | null;
  source_filename?: string | null;
  extracted_text: string | null;
  title: string;
  subject: string;
  language: 'AR' | 'EN' | 'FR' | 'DE';
  slide_count: number;
  payment_method: 'VODAFONE_CASH' | 'INSTAPAY';
  payment_amount_egp: number;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  sender_phone?: string | null;
  receipt_url?: string | null;
  receipt_verification_status: string;
  receipt_verification_json: string | null;
  receipt_tx_id: string | null;
  status: RequestStatus;
  rejection_reason: string | null;
  generation_error: string | null;
  pptx_filename: string | null;
  pptx_url?: string | null;
  approved_by_user_id: number | null;
  approved_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  cloud_synced?: number;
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
  fs.mkdirSync(settings.UPLOADS_PPTX_DIR, { recursive: true });
  fs.mkdirSync(settings.UPLOADS_PPTX_SOURCES_DIR, { recursive: true });
  fs.mkdirSync(settings.UPLOADS_TEMP_CHUNKS_DIR, { recursive: true });
}

export function getDb(): Database.Database {
  if (dbInstance) {
    return dbInstance;
  }

  ensureDirectories();
  const db = new Database(settings.DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('busy_timeout = 5000');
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
      team_name TEXT,
      supervisor_name TEXT,
      participation_mode TEXT NOT NULL CHECK (participation_mode IN ('INDIVIDUAL', 'GROUP')),
      participants_json TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('VODAFONE_CASH', 'INSTAPAY')),
      payment_amount_egp INTEGER NOT NULL DEFAULT 200,
      promo_code TEXT,
      discount_amount_egp INTEGER NOT NULL DEFAULT 0,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      sender_phone TEXT,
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
      main_research_question TEXT,
      team_name TEXT,
      supervisor_name TEXT,
      participation_mode TEXT NOT NULL CHECK (participation_mode IN ('INDIVIDUAL', 'GROUP')),
      participants_json TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('VODAFONE_CASH', 'INSTAPAY')),
      payment_amount_egp INTEGER NOT NULL DEFAULT 50,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      sender_phone TEXT,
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

    CREATE TABLE IF NOT EXISTS promo_code_usages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      promo_code TEXT NOT NULL,
      package_id INTEGER NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      discount_amount_egp INTEGER NOT NULL DEFAULT 25,
      payment_amount_egp INTEGER NOT NULL DEFAULT 175,
      confirmed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (package_id) REFERENCES research_packages(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS platform_counters (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_receipt_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_token TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      receipt_hash TEXT NOT NULL,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      suggest_uses INTEGER NOT NULL DEFAULT 0,
      max_suggest_uses INTEGER NOT NULL DEFAULT 2,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, receipt_hash),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS language_library_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sample_code TEXT NOT NULL UNIQUE,
      subject TEXT NOT NULL,
      language TEXT NOT NULL CHECK (language IN ('EN', 'FR', 'DE')),
      research_title TEXT NOT NULL,
      main_question TEXT NOT NULL,
      questions_json TEXT NOT NULL,
      paper_json TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0,
      pdf_filename TEXT,
      seed_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pptx_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_code TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('EXISTING_RESEARCH', 'UPLOADED_FILE')),
      source_request_id INTEGER,
      source_original_name TEXT,
      source_filename TEXT,
      extracted_text TEXT,
      title TEXT NOT NULL,
      subject TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'AR' CHECK (language IN ('AR', 'EN', 'FR', 'DE')),
      slide_count INTEGER NOT NULL DEFAULT 12 CHECK (slide_count BETWEEN 11 AND 15),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('VODAFONE_CASH', 'INSTAPAY')),
      payment_amount_egp INTEGER NOT NULL DEFAULT 15,
      proof_filename TEXT NOT NULL,
      proof_original_name TEXT NOT NULL,
      proof_mime_type TEXT NOT NULL,
      sender_phone TEXT,
      receipt_url TEXT,
      receipt_verification_status TEXT NOT NULL DEFAULT 'PENDING',
      receipt_verification_json TEXT,
      receipt_tx_id TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT_REVIEW'
        CHECK (status IN ('PENDING_PAYMENT_REVIEW', 'GENERATING', 'COMPLETED', 'REJECTED', 'FAILED')),
      rejection_reason TEXT,
      generation_error TEXT,
      pptx_filename TEXT,
      pptx_url TEXT,
      approved_by_user_id INTEGER,
      approved_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      cloud_synced INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (source_request_id) REFERENCES research_requests(id) ON DELETE SET NULL,
      FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS used_transaction_ids (
      tx_id TEXT PRIMARY KEY,
      order_kind TEXT NOT NULL,
      order_ref TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_requests_user_id ON research_requests(user_id);
    CREATE INDEX IF NOT EXISTS idx_requests_status ON research_requests(status);
    CREATE INDEX IF NOT EXISTS idx_packages_user_id ON research_packages(user_id);
    CREATE INDEX IF NOT EXISTS idx_promo_usages_code ON promo_code_usages(promo_code);
    CREATE INDEX IF NOT EXISTS idx_receipt_verifications_token ON payment_receipt_verifications(receipt_token);
    CREATE INDEX IF NOT EXISTS idx_language_library_code ON language_library_samples(sample_code);
    CREATE INDEX IF NOT EXISTS idx_pptx_orders_user_id ON pptx_orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_pptx_orders_status ON pptx_orders(status);
  `);

  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value) VALUES ('usd_to_egp_rate', ?)`
  ).run(String(DEFAULT_USD_TO_EGP_RATE));
  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value) VALUES ('flash38_input_usd_per_1m', ?)`
  ).run(String(GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M));
  db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value) VALUES ('flash38_output_usd_per_1m', ?)`
  ).run(String(GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M));

  db.exec(`
    INSERT OR IGNORE INTO platform_counters (key, value)
    SELECT 'student_baseline_anchor', COUNT(*)
    FROM users
    WHERE role = 'STUDENT';

    INSERT OR IGNORE INTO platform_counters (key, value)
    SELECT 'package_buyers_baseline_anchor', COUNT(*)
    FROM research_packages
    WHERE status != 'REJECTED';

    INSERT OR IGNORE INTO platform_counters (key, value)
    SELECT 'package_completed_baseline_anchor', COUNT(*)
    FROM research_packages
    WHERE status = 'COMPLETED';
  `);

  // Synchronized 12-hour 10,000+ subscribers promo window (initializes once, never resets on reload, never deletes any data on expiry)
  const nowMs = Date.now();
  const scheduledStartMs = nowMs + settings.BLACK_FRIDAY_DELAY_HOURS * 60 * 60 * 1000;
  const scheduledEndMs =
    scheduledStartMs + settings.BLACK_FRIDAY_DURATION_HOURS * 60 * 60 * 1000;
  const promo10kInitialized = db
    .prepare(`SELECT value FROM platform_counters WHERE key = 'promo_10k_12h_initialized'`)
    .get() as { value: number } | undefined;
  if (!promo10kInitialized) {
    db.prepare(
      `INSERT INTO platform_counters (key, value) VALUES ('promo_48h_starts_at_ms', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(scheduledStartMs);
    db.prepare(
      `INSERT INTO platform_counters (key, value) VALUES ('promo_48h_ends_at_ms', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(scheduledEndMs);
    db.prepare(
      `INSERT INTO platform_counters (key, value) VALUES ('promo_10k_12h_initialized', 1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run();
  }

  // Safe schema migration for existing SQLite databases created prior to package/pptx/form-fill support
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
  if (!existingCols.has('team_name')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN team_name TEXT`);
  }
  if (!existingCols.has('supervisor_name')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN supervisor_name TEXT`);
  }
  if (!existingCols.has('main_research_question')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN main_research_question TEXT`);
  }
  if (!existingCols.has('ai_model')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN ai_model TEXT`);
  }
  if (!existingCols.has('prompt_tokens')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN prompt_tokens INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('output_tokens')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN output_tokens INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('total_tokens')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('cloud_synced')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN cloud_synced INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('paper_cloud_synced')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN paper_cloud_synced INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('receipt_url')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN receipt_url TEXT`);
  }
  if (!existingCols.has('pdf_url')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN pdf_url TEXT`);
  }
  if (!existingCols.has('form_fill_mode')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN form_fill_mode TEXT NOT NULL DEFAULT 'AI_AUTO'`);
  }
  if (!existingCols.has('include_pptx')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN include_pptx INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingCols.has('pptx_slide_count')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN pptx_slide_count INTEGER NOT NULL DEFAULT 12`);
  }
  if (!existingCols.has('pptx_filename')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN pptx_filename TEXT`);
  }
  if (!existingCols.has('pptx_url')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN pptx_url TEXT`);
  }
  if (!existingCols.has('pptx_status')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN pptx_status TEXT NOT NULL DEFAULT 'NONE'`);
  }
  if (!existingCols.has('receipt_verification_status')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN receipt_verification_status TEXT`);
  }
  if (!existingCols.has('receipt_verification_json')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN receipt_verification_json TEXT`);
  }
  if (!existingCols.has('receipt_tx_id')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN receipt_tx_id TEXT`);
  }
  if (!existingCols.has('batch_progress_json')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN batch_progress_json TEXT`);
  }
  if (!existingCols.has('batch_usages_json')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN batch_usages_json TEXT`);
  }
  if (!existingCols.has('auto_fallback')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN auto_fallback INTEGER NOT NULL DEFAULT 0`);
  }
  const manualFallbackMigrated = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'migration_auto_fallback_manual_v1'`)
    .get() as { value: string } | undefined;
  if (!manualFallbackMigrated) {
    db.prepare(
      `UPDATE research_requests SET auto_fallback = 0 WHERE auto_fallback != 0`
    ).run();
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('migration_auto_fallback_manual_v1', '1', datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`
    ).run();
  }
  if (!existingCols.has('error_telemetry_json')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN error_telemetry_json TEXT`);
  }
  if (!existingCols.has('sender_phone')) {
    db.exec(`ALTER TABLE research_requests ADD COLUMN sender_phone TEXT`);
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_requests_package_id ON research_requests(package_id)`
  );

  const userColumns = db
    .prepare(`PRAGMA table_info(users)`)
    .all() as { name: string }[];
  const existingUserCols = new Set(userColumns.map((c) => c.name));
  if (!existingUserCols.has('cloud_synced')) {
    db.exec(`ALTER TABLE users ADD COLUMN cloud_synced INTEGER NOT NULL DEFAULT 0`);
  }

  const pkgColumns = db
    .prepare(`PRAGMA table_info(research_packages)`)
    .all() as { name: string }[];
  const existingPkgCols = new Set(pkgColumns.map((c) => c.name));
  if (!existingPkgCols.has('team_name')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN team_name TEXT`);
  }
  if (!existingPkgCols.has('supervisor_name')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN supervisor_name TEXT`);
  }
  if (!existingPkgCols.has('promo_code')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN promo_code TEXT`);
  }
  if (!existingPkgCols.has('discount_amount_egp')) {
    db.exec(
      `ALTER TABLE research_packages ADD COLUMN discount_amount_egp INTEGER NOT NULL DEFAULT 0`
    );
  }
  if (!existingPkgCols.has('cloud_synced')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN cloud_synced INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingPkgCols.has('receipt_url')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN receipt_url TEXT`);
  }
  if (!existingPkgCols.has('form_fill_mode')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN form_fill_mode TEXT NOT NULL DEFAULT 'AI_AUTO'`);
  }
  if (!existingPkgCols.has('include_pptx')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN include_pptx INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingPkgCols.has('pptx_slide_count')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN pptx_slide_count INTEGER NOT NULL DEFAULT 12`);
  }
  if (!existingPkgCols.has('receipt_verification_status')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN receipt_verification_status TEXT`);
  }
  if (!existingPkgCols.has('receipt_verification_json')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN receipt_verification_json TEXT`);
  }
  if (!existingPkgCols.has('receipt_tx_id')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN receipt_tx_id TEXT`);
  }
  if (!existingPkgCols.has('sender_phone')) {
    db.exec(`ALTER TABLE research_packages ADD COLUMN sender_phone TEXT`);
  }

  const pptxColumns = db
    .prepare(`PRAGMA table_info(pptx_orders)`)
    .all() as { name: string }[];
  const existingPptxCols = new Set(pptxColumns.map((c) => c.name));
  if (!existingPptxCols.has('source_original_name')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN source_original_name TEXT`);
  }
  if (!existingPptxCols.has('source_filename')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN source_filename TEXT`);
  }
  if (!existingPptxCols.has('extracted_text')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN extracted_text TEXT`);
  }
  if (!existingPptxCols.has('language')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN language TEXT NOT NULL DEFAULT 'AR'`);
  }
  if (!existingPptxCols.has('slide_count')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN slide_count INTEGER NOT NULL DEFAULT 12`);
  }
  if (!existingPptxCols.has('receipt_url')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN receipt_url TEXT`);
  }
  if (!existingPptxCols.has('receipt_verification_status')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN receipt_verification_status TEXT NOT NULL DEFAULT 'PENDING'`);
  }
  if (!existingPptxCols.has('receipt_verification_json')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN receipt_verification_json TEXT`);
  }
  if (!existingPptxCols.has('receipt_tx_id')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN receipt_tx_id TEXT`);
  }
  if (!existingPptxCols.has('generation_error')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN generation_error TEXT`);
  }
  if (!existingPptxCols.has('pptx_filename')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN pptx_filename TEXT`);
  }
  if (!existingPptxCols.has('pptx_url')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN pptx_url TEXT`);
  }
  if (!existingPptxCols.has('approved_by_user_id')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN approved_by_user_id INTEGER`);
  }
  if (!existingPptxCols.has('approved_at')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN approved_at TEXT`);
  }
  if (!existingPptxCols.has('completed_at')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN completed_at TEXT`);
  }
  if (!existingPptxCols.has('cloud_synced')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN cloud_synced INTEGER NOT NULL DEFAULT 0`);
  }
  if (!existingPptxCols.has('sender_phone')) {
    db.exec(`ALTER TABLE pptx_orders ADD COLUMN sender_phone TEXT`);
  }

  // Backfill confirmed completed promo usages idempotently without touching existing rows
  db.exec(`
    INSERT OR IGNORE INTO promo_code_usages (
      promo_code, package_id, user_id, discount_amount_egp, payment_amount_egp, confirmed_at
    )
    SELECT
      UPPER(TRIM(promo_code)),
      id,
      user_id,
      discount_amount_egp,
      payment_amount_egp,
      COALESCE(completed_at, updated_at, datetime('now'))
    FROM research_packages
    WHERE status = 'COMPLETED'
      AND promo_code IS NOT NULL
      AND TRIM(promo_code) != ''
  `);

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

  db.prepare(
    `UPDATE pptx_orders
     SET status = 'FAILED',
         generation_error = 'توقفت عملية توليد الباوربوينت أثناء إعادة تشغيل الخادم. يمكن للإدارة إعادة المحاولة.',
         cloud_synced = 0,
         updated_at = datetime('now')
     WHERE status = 'GENERATING'`
  ).run();

  seedEnvAdmin(db);
  seedPersistentAdmins(db);
  seedBundledBackupIfNeeded(db);
  dbInstance = db;
  return db;
}

const PERSISTENT_ADMIN_HASHES: ReadonlyArray<{ phone: string; passwordHash: string }> = [
  {
    phone: '01151505979',
    passwordHash: '$2b$12$fAmeeNeLaFiA7aIqiIFF3uoXASBUWFs7.1r5Xqjt4T19nU7Ib2gGS',
  },
  {
    phone: '01157258971',
    passwordHash: '$2b$12$Htdhh/glyrxYZEl6wah4..2VfEuhNBB5NCoOPOuMI/dAd8i/qg6aa',
  },
];

function seedPersistentAdmins(db: Database.Database): void {
  const selectStmt = db.prepare('SELECT id, role FROM users WHERE phone = ?');
  const promoteStmt = db.prepare(`UPDATE users SET role = 'ADMIN' WHERE id = ?`);
  const insertStmt = db.prepare(
    `INSERT INTO users (full_name, phone, password_hash, role) VALUES (?, ?, ?, 'ADMIN')`
  );

  for (const entry of PERSISTENT_ADMIN_HASHES) {
    const phone = normalizePhone(entry.phone);
    if (phone.length < 8) continue;

    const existing = selectStmt.get(phone) as
      | { id: number; role: string }
      | undefined;

    if (!existing) {
      insertStmt.run(`مدير منصة ${settings.PLATFORM_NAME}`, phone, entry.passwordHash);
    } else if (existing.role !== 'ADMIN') {
      promoteStmt.run(existing.id);
    }
  }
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

  const existing = db
    .prepare('SELECT id, role, password_hash FROM users WHERE phone = ?')
    .get(adminPhone) as
    | { id: number; role: string; password_hash: string }
    | undefined;

  if (existing) {
    const passwordMatches = bcrypt.compareSync(
      rawAdminPassword,
      existing.password_hash
    );
    if (existing.role === 'ADMIN' && passwordMatches) {
      return;
    }
    const nextHash = passwordMatches
      ? existing.password_hash
      : bcrypt.hashSync(rawAdminPassword, 12);
    db.prepare(
      `UPDATE users SET role = 'ADMIN', password_hash = ? WHERE id = ?`
    ).run(nextHash, existing.id);
  } else {
    const passwordHash = bcrypt.hashSync(rawAdminPassword, 12);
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

export function allocateUniqueReferenceCode(
  db: Database.Database,
  startNum: number
): string {
  const year = new Date().getFullYear();
  const prefix = `BAK-${year}-`;
  const rows = db
    .prepare(`SELECT reference_code FROM research_requests WHERE reference_code LIKE ?`)
    .all(`${prefix}%`) as { reference_code: string }[];

  let maxNum = 0;
  const existing = new Set<string>();
  for (const r of rows) {
    existing.add(r.reference_code);
    const parsed = Number.parseInt(r.reference_code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }

  let candidate = Math.max(startNum, maxNum + 1);
  let code = `${prefix}${String(candidate).padStart(4, '0')}`;
  while (existing.has(code)) {
    candidate += 1;
    code = `${prefix}${String(candidate).padStart(4, '0')}`;
  }
  return code;
}

export function allocateUniquePackageCode(
  db: Database.Database,
  startNum: number
): string {
  const year = new Date().getFullYear();
  const prefix = `PKG-${year}-`;
  const rows = db
    .prepare(`SELECT package_code FROM research_packages WHERE package_code LIKE ?`)
    .all(`${prefix}%`) as { package_code: string }[];

  let maxNum = 0;
  const existing = new Set<string>();
  for (const r of rows) {
    existing.add(r.package_code);
    const parsed = Number.parseInt(r.package_code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }

  let candidate = Math.max(startNum, maxNum + 1);
  let code = `${prefix}${String(candidate).padStart(4, '0')}`;
  while (existing.has(code)) {
    candidate += 1;
    code = `${prefix}${String(candidate).padStart(4, '0')}`;
  }
  return code;
}

export function generatePptxCode(id: number): string {
  const year = new Date().getFullYear();
  return `PPTX-${year}-${String(id).padStart(4, '0')}`;
}

export function allocateUniquePptxCode(
  db: Database.Database,
  startNum: number
): string {
  const year = new Date().getFullYear();
  const prefix = `PPTX-${year}-`;
  const rows = db
    .prepare(`SELECT order_code FROM pptx_orders WHERE order_code LIKE ?`)
    .all(`${prefix}%`) as { order_code: string }[];

  let maxNum = 0;
  const existing = new Set<string>();
  for (const r of rows) {
    existing.add(r.order_code);
    const parsed = Number.parseInt(r.order_code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed > maxNum) {
      maxNum = parsed;
    }
  }

  let candidate = Math.max(startNum, maxNum + 1);
  let code = `${prefix}${String(candidate).padStart(4, '0')}`;
  while (existing.has(code)) {
    candidate += 1;
    code = `${prefix}${String(candidate).padStart(4, '0')}`;
  }
  return code;
}

export function getInteractiveStudentsCount(): number {
  const db = getDb();
  const anchorRow = db
    .prepare(
      `SELECT value FROM platform_counters WHERE key = 'student_baseline_anchor'`
    )
    .get() as { value: number } | undefined;
  const currentRow = db
    .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'STUDENT'`)
    .get() as { count: number } | undefined;
  const anchor = Number(anchorRow?.value ?? 0);
  const current = Number(currentRow?.count ?? 0);
  return Math.max(3000 + Math.max(0, current - anchor), current);
}

export function getInteractivePackageStats(): {
  packageBuyersCount: number;
  completedPackagesCount: number;
} {
  const db = getDb();
  const buyersAnchorRow = db
    .prepare(
      `SELECT value FROM platform_counters WHERE key = 'package_buyers_baseline_anchor'`
    )
    .get() as { value: number } | undefined;
  const completedAnchorRow = db
    .prepare(
      `SELECT value FROM platform_counters WHERE key = 'package_completed_baseline_anchor'`
    )
    .get() as { value: number } | undefined;

  const currentRow = db
    .prepare(
      `SELECT
         COUNT(*) AS buyers_count,
         SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_count
       FROM research_packages
       WHERE status != 'REJECTED'`
    )
    .get() as { buyers_count: number; completed_count: number | null } | undefined;

  const buyersAnchor = Number(buyersAnchorRow?.value ?? 0);
  const completedAnchor = Number(completedAnchorRow?.value ?? 0);
  const currentBuyers = Number(currentRow?.buyers_count ?? 0);
  const currentCompleted = Number(currentRow?.completed_count ?? 0);

  return {
    packageBuyersCount: Math.max(2700 + Math.max(0, currentBuyers - buyersAnchor), currentBuyers),
    completedPackagesCount: Math.max(
      2400 + Math.max(0, currentCompleted - completedAnchor),
      currentCompleted
    ),
  };
}

export interface BlackFridayPromoStatus {
  active: boolean;
  title: string;
  startsAtMs: number;
  endsAtMs: number;
  promoPriceEgp: number;
  regularPriceEgp: number;
  packagePromoPriceEgp: number;
  packageRegularPriceEgp: number;
  packagePromoWithCodePriceEgp: number;
  pptxPrice11To12Egp: number;
  pptxPrice13To15Egp: number;
  pptxAddon11To12Egp: number;
  pptxAddon13To15Egp: number;
  regularPptxAddon11To12Egp: number;
  regularPptxAddon13To15Egp: number;
}

export function getBlackFridayPromoStatus(nowMs = Date.now()): BlackFridayPromoStatus {
  const regularAddon11 = settings.PPTX_ADDON_REGULAR_11_12_EGP;
  const regularAddon13 = settings.PPTX_ADDON_REGULAR_13_15_EGP;

  if (!settings.BLACK_FRIDAY_ACTIVE) {
    return {
      active: false,
      title: 'عرض بمناسبة وصول المنصة لـ 10000+ مشترك',
      startsAtMs: 0,
      endsAtMs: 0,
      promoPriceEgp: settings.BLACK_FRIDAY_RESEARCH_PRICE_EGP,
      regularPriceEgp: settings.RESEARCH_PRICE_EGP,
      packagePromoPriceEgp: settings.BLACK_FRIDAY_PACKAGE_PRICE_EGP,
      packageRegularPriceEgp: settings.PACKAGE_PRICE_EGP,
      packagePromoWithCodePriceEgp: Math.max(
        0,
        settings.BLACK_FRIDAY_PACKAGE_PRICE_EGP - settings.PACKAGE_PROMO_DISCOUNT_EGP
      ),
      pptxPrice11To12Egp: settings.PPTX_PRICE_11_12_EGP,
      pptxPrice13To15Egp: settings.PPTX_PRICE_13_15_EGP,
      pptxAddon11To12Egp: regularAddon11,
      pptxAddon13To15Egp: regularAddon13,
      regularPptxAddon11To12Egp: regularAddon11,
      regularPptxAddon13To15Egp: regularAddon13,
    };
  }

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT key, value
       FROM platform_counters
       WHERE key IN ('promo_48h_starts_at_ms', 'promo_48h_ends_at_ms')`
    )
    .all() as { key: string; value: number }[];

  const map = new Map(rows.map((r) => [r.key, Number(r.value)]));
  const startsAtMs = map.get('promo_48h_starts_at_ms') || 0;
  const endsAtMs = map.get('promo_48h_ends_at_ms') || 0;
  const active =
    startsAtMs > 0 &&
    endsAtMs > startsAtMs &&
    nowMs >= startsAtMs &&
    nowMs < endsAtMs;

  return {
    active,
    title: 'عرض بمناسبة وصول المنصة لـ 10000+ مشترك',
    startsAtMs,
    endsAtMs,
    promoPriceEgp: settings.BLACK_FRIDAY_RESEARCH_PRICE_EGP,
    regularPriceEgp: settings.RESEARCH_PRICE_EGP,
    packagePromoPriceEgp: settings.BLACK_FRIDAY_PACKAGE_PRICE_EGP,
    packageRegularPriceEgp: settings.PACKAGE_PRICE_EGP,
    packagePromoWithCodePriceEgp: Math.max(
      0,
      settings.BLACK_FRIDAY_PACKAGE_PRICE_EGP - settings.PACKAGE_PROMO_DISCOUNT_EGP
    ),
    pptxPrice11To12Egp: settings.PPTX_PRICE_11_12_EGP,
    pptxPrice13To15Egp: settings.PPTX_PRICE_13_15_EGP,
    pptxAddon11To12Egp: active
      ? settings.PPTX_ADDON_PROMO_11_12_EGP
      : regularAddon11,
    pptxAddon13To15Egp: active
      ? settings.PPTX_ADDON_PROMO_13_15_EGP
      : regularAddon13,
    regularPptxAddon11To12Egp: regularAddon11,
    regularPptxAddon13To15Egp: regularAddon13,
  };
}

export function getEffectiveResearchPriceEgp(nowMs = Date.now()): number {
  const status = getBlackFridayPromoStatus(nowMs);
  return status.active ? status.promoPriceEgp : status.regularPriceEgp;
}

export function getEffectivePackagePriceEgp(nowMs = Date.now()): number {
  const status = getBlackFridayPromoStatus(nowMs);
  return status.active ? status.packagePromoPriceEgp : status.packageRegularPriceEgp;
}

export function computeStandalonePptxAmountEgp(slideCount: number): number {
  const safeSlides = Math.max(11, Math.min(15, Math.round(Number(slideCount) || 12)));
  return safeSlides <= 12
    ? settings.PPTX_PRICE_11_12_EGP
    : settings.PPTX_PRICE_13_15_EGP;
}

export function computePptxAddonEgp(
  slideCount: number,
  nowMs = Date.now()
): { promoOrCurrentAddonEgp: number; regularAddonEgp: number } {
  const status = getBlackFridayPromoStatus(nowMs);
  const safeSlides = Math.max(11, Math.min(15, Math.round(Number(slideCount) || 12)));
  const isSmallDeck = safeSlides <= 12;
  return {
    promoOrCurrentAddonEgp: isSmallDeck
      ? status.pptxAddon11To12Egp
      : status.pptxAddon13To15Egp,
    regularAddonEgp: isSmallDeck
      ? settings.PPTX_ADDON_REGULAR_11_12_EGP
      : settings.PPTX_ADDON_REGULAR_13_15_EGP,
  };
}

export function computeSingleOrderAmountEgp(
  includePptx: boolean,
  pptxSlideCount: number,
  nowMs = Date.now()
): number {
  const base = getEffectiveResearchPriceEgp(nowMs);
  if (!includePptx) return base;
  return base + computePptxAddonEgp(pptxSlideCount, nowMs).promoOrCurrentAddonEgp;
}

export function computePackageOrderAmountEgp(
  includePptx: boolean,
  pptxSlideCount: number,
  discountEgp = 0,
  nowMs = Date.now()
): number {
  const base = getEffectivePackagePriceEgp(nowMs);
  const addon = includePptx
    ? computePptxAddonEgp(pptxSlideCount, nowMs).promoOrCurrentAddonEgp
    : 0;
  return Math.max(0, base + addon - Math.max(0, discountEgp));
}

export function checkDuplicateTransactionId(
  db: Database.Database,
  txIdRaw: string | null | undefined
): { isDuplicate: boolean; existingOrderRef?: string } {
  const clean = String(txIdRaw || '').trim().toUpperCase();
  if (!clean || clean.length < 4) return { isDuplicate: false };
  const row = db
    .prepare(`SELECT order_ref FROM used_transaction_ids WHERE tx_id = ?`)
    .get(clean) as { order_ref: string } | undefined;
  if (row) {
    return { isDuplicate: true, existingOrderRef: row.order_ref };
  }
  return { isDuplicate: false };
}

export function recordUsedTransactionId(
  db: Database.Database,
  txIdRaw: string | null | undefined,
  orderKind: 'SINGLE' | 'PACKAGE' | 'PPTX',
  orderRef: string,
  userId: number
): void {
  const clean = String(txIdRaw || '').trim().toUpperCase();
  if (!clean || clean.length < 4) return;
  db.prepare(
    `INSERT OR IGNORE INTO used_transaction_ids (tx_id, order_kind, order_ref, user_id)
     VALUES (?, ?, ?, ?)`
  ).run(clean, orderKind, orderRef, userId);
}

export interface DbPaymentReceiptVerification {
  id: number;
  receipt_token: string;
  user_id: number;
  receipt_hash: string;
  proof_filename: string;
  proof_original_name: string;
  proof_mime_type: string;
  suggest_uses: number;
  max_suggest_uses: number;
  created_at: string;
}

export function registerOrGetVerifiedReceipt(params: {
  userId: number;
  receiptHash: string;
  proofFilename: string;
  proofOriginalName: string;
  proofMimeType: string;
}): DbPaymentReceiptVerification {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT * FROM payment_receipt_verifications
       WHERE user_id = ? AND receipt_hash = ?`
    )
    .get(params.userId, params.receiptHash) as
    | DbPaymentReceiptVerification
    | undefined;

  if (existing) {
    const proofPath = path.resolve(
      settings.UPLOADS_PROOFS_DIR,
      path.basename(existing.proof_filename)
    );
    if (!fs.existsSync(proofPath)) {
      db.prepare(
        `UPDATE payment_receipt_verifications
         SET proof_filename = ?, proof_original_name = ?, proof_mime_type = ?
         WHERE id = ?`
      ).run(
        params.proofFilename,
        params.proofOriginalName,
        params.proofMimeType,
        existing.id
      );
      return {
        ...existing,
        proof_filename: params.proofFilename,
        proof_original_name: params.proofOriginalName,
        proof_mime_type: params.proofMimeType,
      };
    }
    return existing;
  }

  const receiptToken = crypto.randomUUID();
  db.prepare(
    `INSERT INTO payment_receipt_verifications (
       receipt_token, user_id, receipt_hash, proof_filename, proof_original_name, proof_mime_type, suggest_uses, max_suggest_uses
     ) VALUES (?, ?, ?, ?, ?, ?, 0, 2)`
  ).run(
    receiptToken,
    params.userId,
    params.receiptHash,
    params.proofFilename,
    params.proofOriginalName,
    params.proofMimeType
  );

  return db
    .prepare(`SELECT * FROM payment_receipt_verifications WHERE receipt_token = ?`)
    .get(receiptToken) as DbPaymentReceiptVerification;
}

export function getVerifiedReceiptForUser(
  receiptToken: string,
  userId: number
): DbPaymentReceiptVerification | null {
  const cleanToken = receiptToken.trim();
  if (!cleanToken) return null;
  const db = getDb();
  const row = db
    .prepare(
      `SELECT * FROM payment_receipt_verifications
       WHERE receipt_token = ? AND user_id = ?`
    )
    .get(cleanToken, userId) as DbPaymentReceiptVerification | undefined;
  return row ?? null;
}

export function consumeReceiptSuggestAttempt(
  receiptToken: string,
  userId: number
):
  | {
      allowed: true;
      receipt: DbPaymentReceiptVerification;
      remainingSuggestUses: number;
    }
  | {
      allowed: false;
      reason: 'NOT_FOUND' | 'FILE_MISSING' | 'LIMIT_REACHED';
      status: number;
      error: string;
    } {
  const cleanToken = receiptToken.trim();
  if (!cleanToken) {
    return {
      allowed: false,
      reason: 'NOT_FOUND',
      status: 403,
      error:
        'يرجى إتمام الدفع ورفع إيصال التحويل أولاً لتفعيل خدمة اقتراح العناوين والأسئلة.',
    };
  }

  const db = getDb();
  const tx = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT * FROM payment_receipt_verifications
         WHERE receipt_token = ? AND user_id = ?`
      )
      .get(cleanToken, userId) as DbPaymentReceiptVerification | undefined;

    if (!row) {
      return {
        allowed: false as const,
        reason: 'NOT_FOUND' as const,
        status: 403,
        error:
          'يرجى إتمام الدفع ورفع إيصال الدفع والتحقق منه أولاً قبل استخدام خدمة الاقتراح.',
      };
    }

    const proofPath = path.resolve(
      settings.UPLOADS_PROOFS_DIR,
      path.basename(row.proof_filename || '')
    );
    if (!row.proof_filename || !fs.existsSync(proofPath)) {
      return {
        allowed: false as const,
        reason: 'FILE_MISSING' as const,
        status: 403,
        error:
          'لم يتم العثور على ملف إيصال الدفع الموثّق. يرجى إعادة رفع إيصال الدفع أولاً.',
      };
    }

    const updateInfo = db
      .prepare(
        `UPDATE payment_receipt_verifications
         SET suggest_uses = suggest_uses + 1
         WHERE id = ? AND suggest_uses < max_suggest_uses`
      )
      .run(row.id);

    if (updateInfo.changes === 0) {
      return {
        allowed: false as const,
        reason: 'LIMIT_REACHED' as const,
        status: 403,
        error:
          'تم استهلاك الحد الأقصى لاقتراح العناوين والأسئلة (محاولتان فقط) لهذا الإيصال منعاً لاستنزاف الحصة.',
      };
    }

    const updated = db
      .prepare(`SELECT * FROM payment_receipt_verifications WHERE id = ?`)
      .get(row.id) as DbPaymentReceiptVerification;

    return {
      allowed: true as const,
      receipt: updated,
      remainingSuggestUses: Math.max(
        0,
        updated.max_suggest_uses - updated.suggest_uses
      ),
    };
  });

  return tx();
}

export function getUsdToEgpRate(): number {
  const db = getDb();
  const row = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'usd_to_egp_rate'`)
    .get() as { value: string } | undefined;
  return sanitizeUsdToEgpRate(row?.value ?? DEFAULT_USD_TO_EGP_RATE);
}

export function setUsdToEgpRate(rawRate: unknown): number {
  const db = getDb();
  const safeRate = sanitizeUsdToEgpRate(rawRate);
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ('usd_to_egp_rate', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = datetime('now')`
  ).run(String(safeRate));
  return safeRate;
}

export function getAiPricingSettings(): AiPricingSettings {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT key, value FROM app_settings
       WHERE key IN ('usd_to_egp_rate', 'flash38_input_usd_per_1m', 'flash38_output_usd_per_1m')`
    )
    .all() as { key: string; value: string }[];
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    usdToEgpRate: sanitizeUsdToEgpRate(
      map.get('usd_to_egp_rate') ?? DEFAULT_USD_TO_EGP_RATE
    ),
    flash38InputUsdPer1M: sanitizeModelUsdPer1MRate(
      map.get('flash38_input_usd_per_1m'),
      GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
    ),
    flash38OutputUsdPer1M: sanitizeModelUsdPer1MRate(
      map.get('flash38_output_usd_per_1m'),
      GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
    ),
  };
}

export function setAiPricingSettings(
  next: Partial<AiPricingSettings>
): AiPricingSettings {
  const db = getDb();
  const current = getAiPricingSettings();
  const merged: AiPricingSettings = {
    usdToEgpRate:
      next.usdToEgpRate !== undefined
        ? sanitizeUsdToEgpRate(next.usdToEgpRate)
        : current.usdToEgpRate,
    flash38InputUsdPer1M:
      next.flash38InputUsdPer1M !== undefined
        ? sanitizeModelUsdPer1MRate(
            next.flash38InputUsdPer1M,
            GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
          )
        : current.flash38InputUsdPer1M,
    flash38OutputUsdPer1M:
      next.flash38OutputUsdPer1M !== undefined
        ? sanitizeModelUsdPer1MRate(
            next.flash38OutputUsdPer1M,
            GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
          )
        : current.flash38OutputUsdPer1M,
  };

  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = datetime('now')`
  );
  const saveTx = db.transaction(() => {
    upsert.run('usd_to_egp_rate', String(merged.usdToEgpRate));
    upsert.run('flash38_input_usd_per_1m', String(merged.flash38InputUsdPer1M));
    upsert.run('flash38_output_usd_per_1m', String(merged.flash38OutputUsdPer1M));
  });
  saveTx();

  return merged;
}



