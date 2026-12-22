import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type Database from 'better-sqlite3';
import { settings } from '../../config/settings.ts';
import { resolveSafeProofPath } from '../middleware/upload.ts';

const VALID_STATUSES = new Set([
  'PENDING_PAYMENT_REVIEW',
  'GENERATING',
  'COMPLETED',
  'REJECTED',
  'FAILED',
]);

const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export function isValidBcryptHash(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && BCRYPT_HASH_RE.test(hash.trim());
}

function normalizePhoneLocal(raw: string): string {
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

function restoreProofFromBase64(base64Data: unknown, mimeType: string): string {
  fs.mkdirSync(settings.UPLOADS_PROOFS_DIR, { recursive: true });
  const ext = mimeType.includes('pdf')
    ? 'pdf'
    : mimeType.includes('png')
      ? 'png'
      : mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
  const newFilename = `proof_${crypto.randomUUID()}.${ext}`;
  const targetPath = resolveSafeProofPath(newFilename);
  if (typeof base64Data === 'string' && base64Data.length > 0) {
    fs.writeFileSync(targetPath, Buffer.from(base64Data, 'base64'));
  }
  return newFilename;
}

export interface BackupUserInput {
  id: number;
  full_name?: string;
  phone?: string;
  password_hash?: string;
  role?: string;
  created_at?: string;
}

export interface BackupPackageInput {
  id: number;
  package_code: string;
  user_id: number;
  owner_phone?: string;
  student_name?: string;
  school_name?: string;
  educational_admin?: string;
  track_id?: string;
  track_label?: string;
  fourth_subject?: string;
  team_name?: string | null;
  supervisor_name?: string | null;
  participation_mode?: string;
  participants_json?: string;
  payment_method?: string;
  payment_amount_egp?: number;
  promo_code?: string | null;
  discount_amount_egp?: number;
  proof_filename?: string;
  proof_original_name?: string;
  proof_mime_type?: string;
  sender_phone?: string | null;
  proof_base64?: string | null;
  status?: string;
  rejection_reason?: string | null;
  approved_at?: string | null;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BackupRequestInput {
  id: number;
  reference_code: string;
  user_id: number;
  owner_phone?: string;
  package_id?: number | null;
  package_code?: string | null;
  track_label?: string | null;
  student_name?: string;
  school_name?: string;
  educational_admin?: string;
  subject?: string;
  research_title?: string;
  team_name?: string | null;
  supervisor_name?: string | null;
  participation_mode?: string;
  participants_json?: string;
  questions_json?: string;
  payment_method?: string;
  payment_amount_egp?: number;
  proof_filename?: string;
  proof_original_name?: string;
  proof_mime_type?: string;
  sender_phone?: string | null;
  proof_base64?: string | null;
  status?: string;
  rejection_reason?: string | null;
  generation_error?: string | null;
  research_content_json?: string | null;
  pdf_url?: string | null;
  main_research_question?: string | null;
  ai_model?: string | null;
  prompt_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  word_count?: number;
  page_count?: number;
  approved_at?: string | null;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BackupPptxOrderInput {
  id: number;
  order_code: string;
  user_id: number;
  owner_phone?: string;
  source_type?: string;
  source_request_id?: number | null;
  source_original_name?: string | null;
  source_filename?: string | null;
  extracted_text?: string | null;
  title?: string;
  subject?: string;
  language?: string;
  slide_count?: number;
  payment_method?: string;
  payment_amount_egp?: number;
  proof_filename?: string;
  proof_original_name?: string;
  proof_mime_type?: string;
  sender_phone?: string | null;
  proof_base64?: string | null;
  receipt_url?: string | null;
  pptx_filename?: string | null;
  pptx_url?: string | null;
  status?: string;
  rejection_reason?: string | null;
  generation_error?: string | null;
  approved_at?: string | null;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BackupPayloadInput {
  version?: number;
  users?: BackupUserInput[];
  packages?: BackupPackageInput[];
  requests?: BackupRequestInput[];
  pptxOrders?: BackupPptxOrderInput[];
}

function proofFileExists(filename: string | null | undefined): boolean {
  if (!filename) return false;
  try {
    return fs.existsSync(resolveSafeProofPath(filename));
  } catch {
    return false;
  }
}

function shouldUpdateExistingOrder(params: {
  currentStatus: string;
  incomingStatus: string;
  currentUpdatedAt: string | null | undefined;
  incomingUpdatedAt: string | null | undefined;
  currentHasContent?: boolean;
  incomingHasContent?: boolean;
}): boolean {
  const {
    currentStatus,
    incomingStatus,
    currentHasContent = false,
    incomingHasContent = false,
  } = params;

  if (currentStatus === 'COMPLETED') {
    return (
      incomingStatus === 'COMPLETED' &&
      !currentHasContent &&
      incomingHasContent
    );
  }
  if (incomingStatus === 'COMPLETED') {
    return true;
  }
  if (currentHasContent) {
    return false;
  }
  if (incomingStatus === 'PENDING_PAYMENT_REVIEW') {
    return false;
  }
  if (
    currentStatus === 'PENDING_PAYMENT_REVIEW' &&
    incomingStatus !== 'PENDING_PAYMENT_REVIEW'
  ) {
    return true;
  }
  if (currentStatus === 'FAILED' && incomingStatus === 'REJECTED') {
    return true;
  }
  return false;
}

export interface BackupImportResult {
  importedUsers: number;
  upgradedPasswords: number;
  importedPackages: number;
  updatedPackages: number;
  importedRequests: number;
  updatedRequests: number;
  importedPptxOrders: number;
  updatedPptxOrders: number;
}

export function importBackupPayload(
  db: Database.Database,
  parsed: BackupPayloadInput,
  fallbackUserId: number
): BackupImportResult {
  let importedUsers = 0;
  let upgradedPasswords = 0;
  let importedStudentUsers = 0;
  let importedPackages = 0;
  let updatedPackages = 0;
  let importedRequests = 0;
  let updatedRequests = 0;
  let importedPptxOrders = 0;
  let updatedPptxOrders = 0;

  const existingUsers = db
    .prepare('SELECT id, full_name, phone, password_hash, role FROM users')
    .all() as {
    id: number;
    full_name: string;
    phone: string;
    password_hash: string;
    role: 'STUDENT' | 'ADMIN';
  }[];

  const userByPhone = new Map(existingUsers.map((u) => [u.phone, u]));

  const existingPackages = db
    .prepare(
      `SELECT id, package_code, user_id, proof_filename, status, updated_at, promo_code, discount_amount_egp, payment_amount_egp
       FROM research_packages`
    )
    .all() as {
    id: number;
    package_code: string;
    user_id: number;
    proof_filename: string;
    status: string;
    updated_at: string;
    promo_code: string | null;
    discount_amount_egp: number;
    payment_amount_egp: number;
  }[];

  const pkgByCode = new Map(existingPackages.map((p) => [p.package_code, p]));

  const existingRequests = db
    .prepare(
      `SELECT id, reference_code, package_id, proof_filename, status, research_content_json, pdf_url, word_count, page_count, updated_at
       FROM research_requests`
    )
    .all() as {
    id: number;
    reference_code: string;
    package_id: number | null;
    proof_filename: string;
    status: string;
    research_content_json: string | null;
    pdf_url: string | null;
    word_count: number;
    page_count: number;
    updated_at: string;
  }[];

  const reqByCode = new Map(existingRequests.map((r) => [r.reference_code, r]));

  const existingPptxOrders = db
    .prepare(
      `SELECT id, order_code, proof_filename, status, updated_at, receipt_url, pptx_filename, pptx_url
       FROM pptx_orders`
    )
    .all() as {
    id: number;
    order_code: string;
    proof_filename: string;
    status: string;
    updated_at: string;
    receipt_url: string | null;
    pptx_filename: string | null;
    pptx_url: string | null;
  }[];

  const pptxByCode = new Map(existingPptxOrders.map((p) => [p.order_code, p]));

  const insertUserStmt = db.prepare(
    `INSERT INTO users (full_name, phone, password_hash, role, created_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const updatePasswordStmt = db.prepare(
    `UPDATE users SET password_hash = ?, full_name = ? WHERE id = ?`
  );
  const updateNameStmt = db.prepare(
    `UPDATE users SET full_name = ? WHERE id = ?`
  );

  const insertPackageStmt = db.prepare(
    `INSERT INTO research_packages (
      package_code, user_id, student_name, school_name, educational_admin,
      track_id, track_label, fourth_subject, team_name, supervisor_name, participation_mode, participants_json,
      payment_method, payment_amount_egp, promo_code, discount_amount_egp,
      proof_filename, proof_original_name, proof_mime_type, sender_phone, status,
      rejection_reason, approved_at, completed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const updatePackageStmt = db.prepare(
    `UPDATE research_packages
     SET status = ?,
         rejection_reason = ?,
         team_name = COALESCE(?, team_name),
         supervisor_name = COALESCE(?, supervisor_name),
         approved_at = COALESCE(?, approved_at),
         completed_at = COALESCE(?, completed_at),
         proof_filename = ?,
         updated_at = ?
     WHERE id = ?`
  );

  const updatePackageProofStmt = db.prepare(
    `UPDATE research_packages SET proof_filename = ? WHERE id = ?`
  );

  const insertPromoStmt = db.prepare(
    `INSERT OR IGNORE INTO promo_code_usages (
      promo_code, package_id, user_id, discount_amount_egp, payment_amount_egp, confirmed_at
    ) VALUES (?, ?, ?, ?, ?, ?)`
  );

  const insertRequestStmt = db.prepare(
    `INSERT INTO research_requests (
      reference_code, user_id, package_id, track_label, student_name,
      school_name, educational_admin, subject, research_title, main_research_question,
      team_name, supervisor_name,
      participation_mode, participants_json, questions_json,
      payment_method, payment_amount_egp, proof_filename,
      proof_original_name, proof_mime_type, sender_phone, status, rejection_reason,
      generation_error, research_content_json, pdf_filename,
      word_count, page_count, ai_model, prompt_tokens, output_tokens, total_tokens,
      approved_at, completed_at,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const updateRequestStmt = db.prepare(
    `UPDATE research_requests
     SET package_id = COALESCE(package_id, ?),
         main_research_question = COALESCE(?, main_research_question),
         team_name = COALESCE(?, team_name),
         supervisor_name = COALESCE(?, supervisor_name),
         status = ?,
         rejection_reason = ?,
         generation_error = ?,
         research_content_json = COALESCE(?, research_content_json),
         word_count = CASE WHEN ? > 0 THEN ? ELSE word_count END,
         page_count = CASE WHEN ? > 0 THEN ? ELSE page_count END,
         ai_model = COALESCE(?, ai_model),
         prompt_tokens = CASE WHEN ? > 0 THEN ? ELSE prompt_tokens END,
         output_tokens = CASE WHEN ? > 0 THEN ? ELSE output_tokens END,
         total_tokens = CASE WHEN ? > 0 THEN ? ELSE total_tokens END,
         approved_at = COALESCE(?, approved_at),
         completed_at = COALESCE(?, completed_at),
         proof_filename = ?,
         updated_at = ?
     WHERE id = ?`
  );

  const updateRequestProofStmt = db.prepare(
    `UPDATE research_requests SET proof_filename = ? WHERE id = ?`
  );

  const insertPptxStmt = db.prepare(
    `INSERT INTO pptx_orders (
      order_code, user_id, source_type, source_request_id,
      source_original_name, source_filename, extracted_text,
      title, subject, language, slide_count,
      payment_method, payment_amount_egp,
      proof_filename, proof_original_name, proof_mime_type, sender_phone, receipt_url,
      status, rejection_reason, generation_error,
      pptx_filename, pptx_url,
      approved_at, completed_at, created_at, updated_at, cloud_synced
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );

  const updatePptxStmt = db.prepare(
    `UPDATE pptx_orders
     SET status = ?,
         rejection_reason = ?,
         generation_error = ?,
         slide_count = CASE WHEN ? BETWEEN 11 AND 15 THEN ? ELSE slide_count END,
         receipt_url = COALESCE(NULLIF(TRIM(receipt_url), ''), ?),
         pptx_filename = COALESCE(NULLIF(TRIM(pptx_filename), ''), ?),
         pptx_url = COALESCE(NULLIF(TRIM(pptx_url), ''), ?),
         approved_at = COALESCE(?, approved_at),
         completed_at = COALESCE(?, completed_at),
         proof_filename = ?,
         cloud_synced = 0,
         updated_at = ?
     WHERE id = ?`
  );

  const updatePptxProofStmt = db.prepare(
    `UPDATE pptx_orders SET proof_filename = ?, cloud_synced = 0 WHERE id = ?`
  );

  const restoreTx = db.transaction(() => {
    const oldUserToNewId = new Map<number, number>();
    const oldPkgToNewId = new Map<number, number>();
    const restoredPkgProofByNewId = new Map<number, string>();

    for (const u of parsed.users || []) {
      const rawPhone = u?.phone != null ? String(u.phone) : '';
      const phone = normalizePhoneLocal(rawPhone);
      if (phone.length < 8) continue;

      const incomingName = String(u.full_name || 'طالب').trim().slice(0, 100) || 'طالب';
      const incomingHash =
        typeof u.password_hash === 'string' ? u.password_hash.trim() : '';
      const hasRealIncomingHash = isValidBcryptHash(incomingHash);

      const existing = userByPhone.get(phone);
      if (existing) {
        oldUserToNewId.set(u.id, existing.id);

        const existingHasRealHash = isValidBcryptHash(existing.password_hash);
        const betterName =
          (existing.full_name === 'طالب' || existing.full_name === 'مستخدم') &&
          incomingName !== 'طالب' &&
          incomingName !== 'مستخدم'
            ? incomingName
            : existing.full_name;

        if (!existingHasRealHash && hasRealIncomingHash) {
          updatePasswordStmt.run(incomingHash, betterName, existing.id);
          existing.password_hash = incomingHash;
          existing.full_name = betterName;
          upgradedPasswords += 1;
        } else if (betterName !== existing.full_name) {
          updateNameStmt.run(betterName, existing.id);
          existing.full_name = betterName;
        }
      } else {
        const safeRole = u.role === 'ADMIN' ? 'ADMIN' : 'STUDENT';
        const storedHash = hasRealIncomingHash
          ? incomingHash
          : 'NEEDS_PASSWORD_SETUP';
        const info = insertUserStmt.run(
          incomingName,
          phone,
          storedHash,
          safeRole,
          String(u.created_at || new Date().toISOString())
        );
        const newId = Number(info.lastInsertRowid);
        oldUserToNewId.set(u.id, newId);
        userByPhone.set(phone, {
          id: newId,
          full_name: incomingName,
          phone,
          password_hash: storedHash,
          role: safeRole,
        });
        importedUsers += 1;
        if (safeRole === 'STUDENT') {
          importedStudentUsers += 1;
        }
      }
    }

    for (const pkg of parsed.packages || []) {
      const pkgCode = String(pkg.package_code || '').trim();
      if (!pkgCode) continue;

      const rawStatus = String(pkg.status || '');
      const pkgStatus = VALID_STATUSES.has(rawStatus)
        ? rawStatus === 'GENERATING'
          ? 'FAILED'
          : rawStatus
        : 'PENDING_PAYMENT_REVIEW';

      const promoCodeClean =
        typeof pkg.promo_code === 'string' && pkg.promo_code.trim()
          ? pkg.promo_code.trim().toUpperCase().slice(0, 32)
          : null;
      const discountEgp = promoCodeClean
        ? Number.isFinite(Number(pkg.discount_amount_egp)) && Number(pkg.discount_amount_egp) >= 0
          ? Number(pkg.discount_amount_egp)
          : settings.PACKAGE_PROMO_DISCOUNT_EGP
        : 0;
      const paymentAmount =
        Number.isFinite(Number(pkg.payment_amount_egp)) && Number(pkg.payment_amount_egp) >= 0
          ? Number(pkg.payment_amount_egp)
          : settings.PACKAGE_PRICE_EGP;
      const mimeType = String(pkg.proof_mime_type || 'image/jpeg');

      const existingPkg = pkgByCode.get(pkgCode);
      if (existingPkg) {
        oldPkgToNewId.set(pkg.id, existingPkg.id);
        let nextProofFilename = existingPkg.proof_filename;
        const existingPkgProofMissing = !proofFileExists(existingPkg.proof_filename);
        if (existingPkgProofMissing && pkg.proof_base64) {
          nextProofFilename = restoreProofFromBase64(pkg.proof_base64, mimeType);
        }
        restoredPkgProofByNewId.set(existingPkg.id, nextProofFilename);

        if (
          shouldUpdateExistingOrder({
            currentStatus: existingPkg.status,
            incomingStatus: pkgStatus,
            currentUpdatedAt: existingPkg.updated_at,
            incomingUpdatedAt: pkg.updated_at,
          })
        ) {
          const nextUpdatedAt = String(pkg.updated_at || new Date().toISOString());
          updatePackageStmt.run(
            pkgStatus,
            pkg.rejection_reason ?? null,
            pkg.team_name ?? null,
            pkg.supervisor_name ?? null,
            pkg.approved_at ?? null,
            pkg.completed_at ?? null,
            nextProofFilename,
            nextUpdatedAt,
            existingPkg.id
          );
          existingPkg.status = pkgStatus;
          existingPkg.updated_at = nextUpdatedAt;
          existingPkg.proof_filename = nextProofFilename;
          updatedPackages += 1;
        } else if (existingPkgProofMissing && nextProofFilename !== existingPkg.proof_filename) {
          updatePackageProofStmt.run(nextProofFilename, existingPkg.id);
          existingPkg.proof_filename = nextProofFilename;
        }

        if (existingPkg.status === 'COMPLETED') {
          const effectivePromo = promoCodeClean || existingPkg.promo_code;
          if (effectivePromo) {
            insertPromoStmt.run(
              effectivePromo,
              existingPkg.id,
              existingPkg.user_id,
              discountEgp || existingPkg.discount_amount_egp || settings.PACKAGE_PROMO_DISCOUNT_EGP,
              paymentAmount || existingPkg.payment_amount_egp || settings.PACKAGE_PRICE_EGP,
              String(pkg.completed_at || pkg.updated_at || new Date().toISOString())
            );
          }
        }
        continue;
      }

      const pkgPhone = pkg.owner_phone ? normalizePhoneLocal(String(pkg.owner_phone)) : '';
      const targetUserId =
        (pkgPhone.length >= 8 ? userByPhone.get(pkgPhone)?.id : undefined) ||
        oldUserToNewId.get(pkg.user_id) ||
        fallbackUserId;
      const proofFilename = pkg.proof_base64
        ? restoreProofFromBase64(pkg.proof_base64, mimeType)
        : String(pkg.proof_filename || `proof_missing_${crypto.randomUUID()}.jpg`);

      const info = insertPackageStmt.run(
        pkgCode,
        targetUserId,
        String(pkg.student_name || ''),
        String(pkg.school_name || ''),
        String(pkg.educational_admin || ''),
        String(pkg.track_id || 'ENGINEERING'),
        String(pkg.track_label || 'مسار الهندسة'),
        String(pkg.fourth_subject || 'الكيمياء'),
        pkg.team_name ?? null,
        pkg.supervisor_name ?? null,
        pkg.participation_mode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL',
        String(pkg.participants_json || '[]'),
        pkg.payment_method === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
        paymentAmount,
        promoCodeClean,
        discountEgp,
        proofFilename,
        String(pkg.proof_original_name || 'proof.jpg'),
        mimeType,
        pkg.sender_phone ? normalizePhoneLocal(String(pkg.sender_phone)) || null : null,
        pkgStatus,
        pkg.rejection_reason ?? null,
        pkg.approved_at ?? null,
        pkg.completed_at ?? null,
        String(pkg.created_at || new Date().toISOString()),
        String(pkg.updated_at || new Date().toISOString())
      );

      const newPkgId = Number(info.lastInsertRowid);
      if (pkgStatus === 'COMPLETED' && promoCodeClean) {
        insertPromoStmt.run(
          promoCodeClean,
          newPkgId,
          targetUserId,
          discountEgp,
          paymentAmount,
          String(pkg.completed_at || pkg.updated_at || new Date().toISOString())
        );
      }

      pkgByCode.set(pkgCode, {
        id: newPkgId,
        package_code: pkgCode,
        user_id: targetUserId,
        proof_filename: proofFilename,
        status: pkgStatus,
        updated_at: String(pkg.updated_at || new Date().toISOString()),
        promo_code: promoCodeClean,
        discount_amount_egp: discountEgp,
        payment_amount_egp: paymentAmount,
      });
      oldPkgToNewId.set(pkg.id, newPkgId);
      restoredPkgProofByNewId.set(newPkgId, proofFilename);
      importedPackages += 1;
    }

    for (const r of parsed.requests || []) {
      const refCode = String(r.reference_code || '').trim();
      if (!refCode) continue;

      const pkgCodeClean =
        typeof r.package_code === 'string' && r.package_code.trim()
          ? r.package_code.trim()
          : '';
      const mappedPkgId =
        (pkgCodeClean ? pkgByCode.get(pkgCodeClean)?.id : undefined) ??
        (r.package_id ? oldPkgToNewId.get(r.package_id) ?? null : null);
      const mimeType = String(r.proof_mime_type || 'image/jpeg');
      const incomingWordCount = Number(r.word_count) || 0;
      const incomingPageCount = Number(r.page_count) || 0;
      const incomingContent =
        typeof r.research_content_json === 'string' && r.research_content_json.trim()
          ? r.research_content_json
          : null;
      const incomingPdfUrl =
        typeof r.pdf_url === 'string' && r.pdf_url.trim().startsWith('https://')
          ? r.pdf_url.trim()
          : null;
      const rawStatus = String(r.status || '');
      let reqStatus = VALID_STATUSES.has(rawStatus)
        ? rawStatus === 'GENERATING'
          ? 'FAILED'
          : rawStatus
        : 'PENDING_PAYMENT_REVIEW';
      if (incomingContent || incomingPdfUrl) {
        reqStatus = 'COMPLETED';
      }

      const incomingPromptTokens = Math.max(0, Number(r.prompt_tokens) || 0);
      const incomingOutputTokens = Math.max(0, Number(r.output_tokens) || 0);
      const incomingTotalTokens = Math.max(0, Number(r.total_tokens) || 0);
      const incomingAiModel =
        typeof r.ai_model === 'string' && r.ai_model.trim() ? r.ai_model.trim() : null;
      const incomingMainQuestion =
        typeof r.main_research_question === 'string' && r.main_research_question.trim()
          ? r.main_research_question.trim()
          : null;

      const existingReq = reqByCode.get(refCode);
      if (existingReq) {
        const existingProofMissing = !proofFileExists(existingReq.proof_filename);
        let nextProofFilename = existingReq.proof_filename;
        if (existingProofMissing) {
          if (mappedPkgId && restoredPkgProofByNewId.has(mappedPkgId)) {
            nextProofFilename = restoredPkgProofByNewId.get(mappedPkgId)!;
          } else if (mappedPkgId && pkgCodeClean && pkgByCode.get(pkgCodeClean)?.proof_filename) {
            nextProofFilename = pkgByCode.get(pkgCodeClean)!.proof_filename;
          } else if (r.proof_base64) {
            nextProofFilename = restoreProofFromBase64(r.proof_base64, mimeType);
          }
        }

        if (
          shouldUpdateExistingOrder({
            currentStatus: existingReq.status,
            incomingStatus: reqStatus,
            currentUpdatedAt: existingReq.updated_at,
            incomingUpdatedAt: r.updated_at,
            currentHasContent: Boolean(existingReq.research_content_json || existingReq.pdf_url),
            incomingHasContent: Boolean(incomingContent || incomingPdfUrl),
          })
        ) {
          const nextUpdatedAt = String(r.updated_at || new Date().toISOString());
          updateRequestStmt.run(
            mappedPkgId,
            incomingMainQuestion,
            r.team_name ?? null,
            r.supervisor_name ?? null,
            reqStatus,
            r.rejection_reason ?? null,
            r.generation_error ?? null,
            incomingContent,
            incomingWordCount,
            incomingWordCount,
            incomingPageCount,
            incomingPageCount,
            incomingAiModel,
            incomingPromptTokens,
            incomingPromptTokens,
            incomingOutputTokens,
            incomingOutputTokens,
            incomingTotalTokens,
            incomingTotalTokens,
            r.approved_at ?? null,
            r.completed_at ?? null,
            nextProofFilename,
            nextUpdatedAt,
            existingReq.id
          );
          existingReq.status = reqStatus;
          existingReq.updated_at = nextUpdatedAt;
          existingReq.proof_filename = nextProofFilename;
          if (incomingContent) {
            existingReq.research_content_json = incomingContent;
          }
          updatedRequests += 1;
        } else if (existingProofMissing && nextProofFilename !== existingReq.proof_filename) {
          updateRequestProofStmt.run(nextProofFilename, existingReq.id);
          existingReq.proof_filename = nextProofFilename;
        }
        continue;
      }

      const reqPhone = r.owner_phone ? normalizePhoneLocal(String(r.owner_phone)) : '';
      const targetUserId =
        (reqPhone.length >= 8 ? userByPhone.get(reqPhone)?.id : undefined) ||
        oldUserToNewId.get(r.user_id) ||
        fallbackUserId;
      const proofFilename =
        mappedPkgId && restoredPkgProofByNewId.has(mappedPkgId)
          ? restoredPkgProofByNewId.get(mappedPkgId)!
          : mappedPkgId && pkgCodeClean && pkgByCode.get(pkgCodeClean)?.proof_filename
            ? pkgByCode.get(pkgCodeClean)!.proof_filename
            : r.proof_base64
              ? restoreProofFromBase64(r.proof_base64, mimeType)
              : String(r.proof_filename || `proof_missing_${crypto.randomUUID()}.jpg`);

      const reqPaymentAmount =
        Number.isFinite(Number(r.payment_amount_egp)) && Number(r.payment_amount_egp) >= 0
          ? Number(r.payment_amount_egp)
          : mappedPkgId
            ? 0
            : settings.RESEARCH_PRICE_EGP;

      const reqInfo = insertRequestStmt.run(
        refCode,
        targetUserId,
        mappedPkgId,
        r.track_label ?? null,
        String(r.student_name || ''),
        String(r.school_name || ''),
        String(r.educational_admin || ''),
        String(r.subject || ''),
        String(r.research_title || ''),
        incomingMainQuestion,
        r.team_name ?? null,
        r.supervisor_name ?? null,
        r.participation_mode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL',
        String(r.participants_json || '[]'),
        String(r.questions_json || '[]'),
        r.payment_method === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
        reqPaymentAmount,
        proofFilename,
        String(r.proof_original_name || 'proof.jpg'),
        mimeType,
        r.sender_phone ? normalizePhoneLocal(String(r.sender_phone)) || null : null,
        reqStatus,
        r.rejection_reason ?? null,
        r.generation_error ?? null,
        incomingContent,
        null,
        incomingWordCount,
        incomingPageCount,
        incomingAiModel,
        incomingPromptTokens,
        incomingOutputTokens,
        incomingTotalTokens,
        r.approved_at ?? null,
        r.completed_at ?? null,
        String(r.created_at || new Date().toISOString()),
        String(r.updated_at || new Date().toISOString())
      );

      reqByCode.set(refCode, {
        id: Number(reqInfo.lastInsertRowid),
        reference_code: refCode,
        package_id: mappedPkgId,
        proof_filename: proofFilename,
        status: reqStatus,
        research_content_json: incomingContent,
        pdf_url: incomingPdfUrl,
        word_count: incomingWordCount,
        page_count: incomingPageCount,
        updated_at: String(r.updated_at || new Date().toISOString()),
      });
      importedRequests += 1;
    }

    for (const pptx of parsed.pptxOrders || []) {
      const orderCode = String(pptx.order_code || '').trim();
      if (!orderCode) continue;

      const mimeType = String(pptx.proof_mime_type || 'image/jpeg');
      const incomingReceiptUrl =
        typeof pptx.receipt_url === 'string' && pptx.receipt_url.trim().startsWith('https://')
          ? pptx.receipt_url.trim()
          : null;
      const incomingPptxUrl =
        typeof pptx.pptx_url === 'string' && pptx.pptx_url.trim().startsWith('https://')
          ? pptx.pptx_url.trim()
          : null;
      const incomingPptxFilename =
        typeof pptx.pptx_filename === 'string' && pptx.pptx_filename.trim()
          ? pptx.pptx_filename.trim()
          : null;
      const rawStatus = String(pptx.status || '');
      let pptxStatus = VALID_STATUSES.has(rawStatus)
        ? rawStatus === 'GENERATING'
          ? 'FAILED'
          : rawStatus
        : 'PENDING_PAYMENT_REVIEW';
      if (incomingPptxFilename || incomingPptxUrl) {
        pptxStatus = 'COMPLETED';
      }
      const slideCountRaw = Math.round(Number(pptx.slide_count) || 12);
      const safeSlideCount = Math.min(15, Math.max(11, slideCountRaw));
      const safeSourceType =
        pptx.source_type === 'EXISTING_RESEARCH' || pptx.source_type === 'RESEARCH_ID'
          ? 'EXISTING_RESEARCH'
          : pptx.source_type === 'UPLOADED_FILE' || pptx.source_type === 'FILE_UPLOAD'
            ? 'UPLOADED_FILE'
            : pptx.source_request_id
              ? 'EXISTING_RESEARCH'
              : 'UPLOADED_FILE';
      const safeLang =
        pptx.language === 'EN' || pptx.language === 'FR' || pptx.language === 'DE'
          ? pptx.language
          : 'AR';

      const existingPptx = pptxByCode.get(orderCode);
      if (existingPptx) {
        const existingProofMissing = !proofFileExists(existingPptx.proof_filename);
        let nextProofFilename = existingPptx.proof_filename;
        if (existingProofMissing && pptx.proof_base64) {
          nextProofFilename = restoreProofFromBase64(pptx.proof_base64, mimeType);
        }

        const currentHasContent = Boolean(existingPptx.pptx_filename || existingPptx.pptx_url);
        const incomingHasContent = Boolean(incomingPptxFilename || incomingPptxUrl);

        if (
          shouldUpdateExistingOrder({
            currentStatus: existingPptx.status,
            incomingStatus: pptxStatus,
            currentUpdatedAt: existingPptx.updated_at,
            incomingUpdatedAt: pptx.updated_at,
            currentHasContent,
            incomingHasContent,
          })
        ) {
          const nextUpdatedAt = String(pptx.updated_at || new Date().toISOString());
          updatePptxStmt.run(
            pptxStatus,
            pptx.rejection_reason ?? null,
            pptx.generation_error ?? null,
            safeSlideCount,
            safeSlideCount,
            incomingReceiptUrl,
            incomingPptxFilename,
            incomingPptxUrl,
            pptx.approved_at ?? null,
            pptx.completed_at ?? null,
            nextProofFilename,
            nextUpdatedAt,
            existingPptx.id
          );
          existingPptx.status = pptxStatus;
          existingPptx.updated_at = nextUpdatedAt;
          existingPptx.proof_filename = nextProofFilename;
          updatedPptxOrders += 1;
        } else if (existingProofMissing && nextProofFilename !== existingPptx.proof_filename) {
          updatePptxProofStmt.run(nextProofFilename, existingPptx.id);
          existingPptx.proof_filename = nextProofFilename;
        }
        continue;
      }

      const pptxPhone = pptx.owner_phone ? normalizePhoneLocal(String(pptx.owner_phone)) : '';
      const targetUserId =
        (pptxPhone.length >= 8 ? userByPhone.get(pptxPhone)?.id : undefined) ||
        oldUserToNewId.get(pptx.user_id) ||
        fallbackUserId;
      const proofFilename = pptx.proof_base64
        ? restoreProofFromBase64(pptx.proof_base64, mimeType)
        : String(pptx.proof_filename || `proof_missing_${crypto.randomUUID()}.jpg`);
      const defaultPrice = safeSlideCount >= 13 ? settings.PPTX_PRICE_13_15_EGP : settings.PPTX_PRICE_11_12_EGP;
      const pptxAmount =
        Number.isFinite(Number(pptx.payment_amount_egp)) && Number(pptx.payment_amount_egp) >= 0
          ? Number(pptx.payment_amount_egp)
          : defaultPrice;

      const pptxInfo = insertPptxStmt.run(
        orderCode,
        targetUserId,
        safeSourceType,
        null,
        pptx.source_original_name ?? null,
        null,
        typeof pptx.extracted_text === 'string' ? pptx.extracted_text : null,
        String(pptx.title || 'عرض تقديمي'),
        String(pptx.subject || 'مادة دراسية'),
        safeLang,
        safeSlideCount,
        pptx.payment_method === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
        pptxAmount,
        proofFilename,
        String(pptx.proof_original_name || 'proof.jpg'),
        mimeType,
        pptx.sender_phone ? normalizePhoneLocal(String(pptx.sender_phone)) || null : null,
        incomingReceiptUrl,
        pptxStatus,
        pptx.rejection_reason ?? null,
        pptx.generation_error ?? null,
        incomingPptxFilename,
        incomingPptxUrl,
        pptx.approved_at ?? null,
        pptx.completed_at ?? null,
        String(pptx.created_at || new Date().toISOString()),
        String(pptx.updated_at || new Date().toISOString())
      );

      pptxByCode.set(orderCode, {
        id: Number(pptxInfo.lastInsertRowid),
        order_code: orderCode,
        proof_filename: proofFilename,
        status: pptxStatus,
        updated_at: String(pptx.updated_at || new Date().toISOString()),
        receipt_url: incomingReceiptUrl,
        pptx_filename: incomingPptxFilename,
        pptx_url: incomingPptxUrl,
      });
      importedPptxOrders += 1;
    }

    if (importedStudentUsers > 0) {
      db.prepare(
        `UPDATE platform_counters
         SET value = value + ?
         WHERE key = 'student_baseline_anchor'`
      ).run(importedStudentUsers);
    }
  });

  restoreTx();

  return {
    importedUsers,
    upgradedPasswords,
    importedPackages,
    updatedPackages,
    importedRequests,
    updatedRequests,
    importedPptxOrders,
    updatedPptxOrders,
  };
}

const BUNDLED_BACKUP_COUNTER_KEY = 'bundled_backup_2026_12_14_v2';

export function seedBundledBackupIfNeeded(db: Database.Database): void {
  const alreadySeeded = db
    .prepare(`SELECT value FROM platform_counters WHERE key = ?`)
    .get(BUNDLED_BACKUP_COUNTER_KEY) as { value: number } | undefined;

  if (alreadySeeded && alreadySeeded.value >= 1) {
    return;
  }

  const gzPath = path.resolve(
    process.cwd(),
    'server',
    'seeds',
    'initial-backup.json.gz'
  );
  const jsonPath = path.resolve(
    process.cwd(),
    'server',
    'seeds',
    'initial-backup.json'
  );
  const hasGz = fs.existsSync(gzPath);
  const hasJson = !hasGz && fs.existsSync(jsonPath);
  if (!hasGz && !hasJson) {
    return;
  }

  try {
    const raw = hasGz
      ? zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8')
      : fs.readFileSync(jsonPath, 'utf8');
    const parsed = JSON.parse(raw) as BackupPayloadInput;
    if (
      !parsed ||
      !Array.isArray(parsed.users) ||
      !Array.isArray(parsed.packages) ||
      !Array.isArray(parsed.requests)
    ) {
      return;
    }

    const adminRow = db
      .prepare(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id ASC LIMIT 1`)
      .get() as { id: number } | undefined;
    const fallbackUserId = adminRow?.id ?? 1;

    const result = importBackupPayload(db, parsed, fallbackUserId);
    db.prepare(
      `INSERT OR REPLACE INTO platform_counters (key, value) VALUES (?, 1)`
    ).run(BUNDLED_BACKUP_COUNTER_KEY);

    console.log(
      `[${settings.PLATFORM_NAME}] Bundled backup applied: +${result.importedUsers} users, ${result.upgradedPasswords} passwords restored, +${result.importedPackages} packages, +${result.importedRequests} requests.`
    );
  } catch (err) {
    console.error('[BackupSeed] Failed to apply bundled backup:', err);
  }
}
