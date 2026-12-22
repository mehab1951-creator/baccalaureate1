import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import multer from 'multer';
import { isSpecializationSubject, settings } from '../../config/settings.ts';
import {
  allocateUniquePackageCode,
  allocateUniquePptxCode,
  allocateUniqueReferenceCode,
  checkDuplicateTransactionId,
  computePptxAddonEgp,
  computeSingleOrderAmountEgp,
  computeStandalonePptxAmountEgp,
  consumeReceiptSuggestAttempt,
  getAiPricingSettings,
  getDb,
  getEffectivePackagePriceEgp,
  getEffectiveResearchPriceEgp,
  getInteractivePackageStats,
  getVerifiedReceiptForUser,
  normalizePhone,
  recordUsedTransactionId,
  registerOrGetVerifiedReceipt,
  type DbPptxOrder,
  type DbResearchPackage,
  type DbResearchRequest,
  type FormFillMode,
  type ParticipantRecord,
} from '../db.ts';
import {
  calculateBatchListAiCost,
  type BatchUsageEntry,
} from '../../shared/aiPricing.ts';
import type {
  ResearchBatchProgress,
  ResearchGenerationErrorTelemetry,
} from '../../src/types.ts';
import {
  findAuthUserById,
  requireAuth,
  signChunkedUploadToken,
  signPdfDownloadTicket,
  signPptxDownloadTicket,
  verifyAuthToken,
  verifyChunkedUploadToken,
  verifyPdfDownloadTicket,
  verifyPptxDownloadTicket,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  consumeTempAssembledFile,
  pptxOrderUpload,
  proofUpload,
  resolveSafePdfPath,
  resolveSafePptxPath,
  resolveSafeProofPath,
  savePptxSourceDocument,
  saveTempUploadChunk,
  saveValidatedProofBuffer,
  saveValidatedProofFile,
} from '../middleware/upload.ts';
import {
  buildLanguageContext,
  buildSourceSummaryFromPaper,
  extractTextFromUploadedDocument,
  inspectPaymentReceiptWithAi,
  isDisallowedPlaceholderName,
  resolveResearchLanguageSpec,
  suggestMainAndFiveQuestions,
  suggestPackageTopicsAndQuestions,
  type GeneratedResearchPaper,
  type ReceiptAiInspectionResult,
} from '../services/aiResearch.ts';
import {
  isLegacyBrandedPdfFilename,
  renderArabicResearchPdf,
} from '../services/pdfGenerator.ts';
import {
  hasArchivedPdf,
  pruneCachedPdfFiles,
  restoreArchivedPdfBuffer,
} from '../services/pdfArchive.ts';
import {
  getLiveBatchProgress,
  getLiveStreamState,
  isResearchGenerating,
  recoverOrphanedGeneratingJobs,
  recoverOrphanedGeneratingPptxJobs,
  subscribeLiveStream,
  upgradeCompletedPdfsInBackground,
} from '../services/researchPipeline.ts';

const router = express.Router();
const inFlightPdfRenders = new Map<
  number,
  Promise<{
    pdfFilename: string;
    filePath: string;
    wordCount: number;
    pageCount: number;
  }>
>();

function parseRowParticipantsAndQuestionsForRender(row: DbResearchRequest): {
  participants: ParticipantRecord[];
  questions: string[];
} {
  let participants: ParticipantRecord[] = [];
  let questions: string[] = [];
  try {
    const parsedParticipants = JSON.parse(row.participants_json || '[]');
    if (Array.isArray(parsedParticipants)) {
      participants = parsedParticipants as ParticipantRecord[];
    }
  } catch {
    participants = [];
  }
  try {
    const parsedQuestions = JSON.parse(row.questions_json || '[]');
    if (Array.isArray(parsedQuestions)) {
      questions = parsedQuestions.map((q) => String(q ?? '')).filter(Boolean);
    }
  } catch {
    questions = [];
  }
  return { participants, questions };
}

export async function renderAndPersistPdfForRow(
  row: DbResearchRequest,
  paper: GeneratedResearchPaper,
  overrides?: {
    teamName?: string | null;
    supervisorName?: string | null;
    targetPagesOverride?: { minPages: number; maxPages: number };
  }
): Promise<{
  pdfFilename: string;
  filePath: string;
  wordCount: number;
  pageCount: number;
}> {
  const existing = inFlightPdfRenders.get(row.id);
  if (existing && !overrides) {
    return existing;
  }

  const job = (async () => {
    const db = getDb();
    const oldFilename = row.pdf_filename;
    const { participants, questions } = parseRowParticipantsAndQuestionsForRender(row);
    const nextTeamName =
      overrides && 'teamName' in overrides ? overrides.teamName : row.team_name;
    const nextSupervisorName =
      overrides && 'supervisorName' in overrides
        ? overrides.supervisorName
        : row.supervisor_name;

    const rendered = await renderArabicResearchPdf({
      referenceCode: row.reference_code,
      studentName: row.student_name,
      schoolName: row.school_name,
      educationalAdmin: row.educational_admin,
      subject: row.subject,
      researchTitle: row.research_title,
      trackLabel: row.track_label,
      mainResearchQuestion: row.main_research_question || undefined,
      teamName: nextTeamName || undefined,
      supervisorName: nextSupervisorName || undefined,
      participationMode: row.participation_mode,
      formFillMode: row.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO',
      participants,
      questions,
      paper,
      createdAt: row.created_at,
      targetPagesOverride: overrides?.targetPagesOverride,
    });

    if (
      oldFilename &&
      oldFilename !== rendered.pdfFilename &&
      !oldFilename.startsWith('manual_')
    ) {
      try {
        const oldPath = resolveSafePdfPath(oldFilename);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // ignore cleanup failure
      }
    }

    const filePath = resolveSafePdfPath(rendered.pdfFilename);
    pruneCachedPdfFiles(12);
    db.prepare(
      `UPDATE research_requests
       SET team_name = ?,
           supervisor_name = ?,
           research_content_json = ?,
           pdf_filename = ?,
           word_count = ?,
           page_count = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextTeamName ?? null,
      nextSupervisorName ?? null,
      JSON.stringify(rendered.paper),
      rendered.pdfFilename,
      rendered.wordCount,
      rendered.pageCount,
      row.id
    );

    return {
      pdfFilename: rendered.pdfFilename,
      filePath,
      wordCount: rendered.wordCount,
      pageCount: rendered.pageCount,
    };
  })().finally(() => {
    if (inFlightPdfRenders.get(row.id) === job) {
      inFlightPdfRenders.delete(row.id);
    }
  });

  inFlightPdfRenders.set(row.id, job);
  return job;
}

export function buildOrganizedPdfFilename(row: DbResearchRequest): string {
  const cleanDisplayName = `${row.subject} - ${row.research_title} - ${row.student_name}`
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${cleanDisplayName || `research-${row.id}`}.pdf`;
}

export function parseCompleteResearchPaper(
  rawJson: string | null | undefined
): GeneratedResearchPaper | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson) as GeneratedResearchPaper & {
      __partial?: boolean;
    };
    if (
      parsed &&
      !parsed.__partial &&
      Array.isArray(parsed.mabāhith) &&
      parsed.mabāhith.length === settings.QUESTIONS_COUNT &&
      parsed.introduction &&
      parsed.conclusion
    ) {
      return parsed;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

export function sanitizeCloudUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || !/^https:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function validateRequiredSenderPhone(raw: unknown): {
  ok: boolean;
  phone?: string;
  error?: string;
} {
  const str = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
  if (!str) {
    return {
      ok: false,
      error: 'يرجى إدخال رقم الهاتف الذي تم التحويل منه قبل إرسال الطلب.',
    };
  }
  const normalized = normalizePhone(str);
  if (normalized.length < 10 || normalized.length > 20) {
    return {
      ok: false,
      error: 'يرجى إدخال رقم هاتف صحيح لا يقل عن 10 أرقام للرقم الذي تم التحويل منه.',
    };
  }
  return { ok: true, phone: normalized };
}

let cachedSeedPaperMap: Map<string, string> | null = null;

function getSeedPaperByRef(referenceCode: string): string | null {
  const refUpper = (referenceCode || '').trim().toUpperCase();
  if (!refUpper) return null;

  if (!cachedSeedPaperMap) {
    cachedSeedPaperMap = new Map<string, string>();
    try {
      const gzPath = path.resolve(process.cwd(), 'server', 'seeds', 'initial-backup.json.gz');
      if (fs.existsSync(gzPath)) {
        const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8')) as {
          requests?: Array<{ reference_code?: string; research_content_json?: string | null }>;
        };
        if (Array.isArray(parsed?.requests)) {
          for (const item of parsed.requests) {
            const code = typeof item?.reference_code === 'string' ? item.reference_code.trim().toUpperCase() : '';
            const jsonStr = typeof item?.research_content_json === 'string' ? item.research_content_json.trim() : '';
            if (code && jsonStr && parseCompleteResearchPaper(jsonStr)) {
              cachedSeedPaperMap.set(code, jsonStr);
            }
          }
        }
      }
    } catch {
      // Ignore seed lookup failures
    }
  }

  return cachedSeedPaperMap.get(refUpper) ?? null;
}

function resolveSavedPaperForRow(
  db: ReturnType<typeof getDb>,
  row: DbResearchRequest
): GeneratedResearchPaper | null {
  const direct = parseCompleteResearchPaper(row.research_content_json);
  if (direct) return direct;

  const seedJson = getSeedPaperByRef(row.reference_code);
  if (seedJson) {
    const parsedSeed = parseCompleteResearchPaper(seedJson);
    if (parsedSeed) {
      try {
        db.prepare(
          `UPDATE research_requests
           SET research_content_json = COALESCE(NULLIF(TRIM(research_content_json), ''), ?),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(seedJson, row.id);
        row.research_content_json = seedJson;
      } catch {
        // Non-fatal
      }
      return parsedSeed;
    }
  }
  return null;
}

function findExistingPdfFilenameOnDiskByRef(referenceCode: string): string | null {
  const refSafe = (referenceCode || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!refSafe || !fs.existsSync(settings.UPLOADS_PDFS_DIR)) return null;
  try {
    const entries = fs.readdirSync(settings.UPLOADS_PDFS_DIR);
    const matched = entries.find((name) => {
      if (!name.endsWith('.pdf')) return false;
      return (
        name.includes(`_${refSafe}_`) ||
        name.startsWith(`${refSafe}_`) ||
        name === `${refSafe}.pdf`
      );
    });
    if (!matched) return null;
    const full = resolveSafePdfPath(matched);
    if (fs.existsSync(full) && fs.statSync(full).size > 1024) {
      return matched;
    }
  } catch {
    // Ignore disk scan failure
  }
  return null;
}

async function isCloudPdfUrlReachable(cloudUrl: string): Promise<boolean> {
  try {
    let resp = await fetch(cloudUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(4000),
    });
    if (resp.status === 405 || resp.status === 501) {
      resp = await fetch(cloudUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        signal: AbortSignal.timeout(4000),
      });
    }
    return resp.ok || resp.status === 206;
  } catch {
    return false;
  }
}

function checkHasPdfAvailable(row: DbResearchRequest): boolean {
  if (row.pdf_filename) {
    try {
      const p = resolveSafePdfPath(row.pdf_filename);
      if (fs.existsSync(p) || hasArchivedPdf(row.pdf_filename)) return true;
    } catch {
      // ignore invalid path
    }
  }
  if (sanitizeCloudUrl(row.pdf_url)) {
    return true;
  }
  if (findExistingPdfFilenameOnDiskByRef(row.reference_code)) {
    return true;
  }
  return parseCompleteResearchPaper(row.research_content_json) !== null;
}

function parseReceiptVerificationSummary(rawJson: string | null | undefined): string | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson) as Partial<ReceiptAiInspectionResult>;
    return typeof parsed.summaryAr === 'string' ? parsed.summaryAr : null;
  } catch {
    return null;
  }
}

function scheduleBackgroundReceiptInspection(params: {
  orderKind: 'PACKAGE' | 'SINGLE' | 'PPTX';
  orderId: number;
  orderCode: string;
  userId: number;
  fileBuffer: Buffer;
  mimeType: string;
  expectedAmountEgp: number;
  paymentMethod: 'VODAFONE_CASH' | 'INSTAPAY';
  expectedRecipientDigits: string;
}): void {
  void (async () => {
    try {
      const db = getDb();
      const result = await inspectPaymentReceiptWithAi({
        fileBuffer: params.fileBuffer,
        mimeType: params.mimeType,
        expectedAmountEgp: params.expectedAmountEgp,
        paymentMethod: params.paymentMethod,
        expectedRecipientDigits: params.expectedRecipientDigits,
        fastMode: false,
      });

      if (result.transactionId) {
        const dupCheck = checkDuplicateTransactionId(db, result.transactionId);
        if (dupCheck.isDuplicate && dupCheck.existingOrderRef !== params.orderCode) {
          result.verdict = 'RED';
          result.suspiciousSignals = Array.from(
            new Set([
              `تم رصد رقم العملية (${result.transactionId}) مستخدماً في طلب سابق (${dupCheck.existingOrderRef || 'مسجل'}).`,
              ...result.suspiciousSignals,
            ])
          ).slice(0, 6);
          result.summaryAr = `تحذير: رقم العملية (${result.transactionId}) مكرر مع الطلب ${dupCheck.existingOrderRef || 'السابق'}.`;
        } else {
          recordUsedTransactionId(
            db,
            result.transactionId,
            params.orderKind,
            params.orderCode,
            params.userId
          );
        }
      }

      const serializedJson = JSON.stringify(result);
      if (params.orderKind === 'PACKAGE') {
        db.prepare(
          `UPDATE research_packages
           SET receipt_verification_status = ?,
               receipt_verification_json = ?,
               receipt_tx_id = COALESCE(receipt_tx_id, ?),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(result.verdict, serializedJson, result.transactionId, params.orderId);
        db.prepare(
          `UPDATE research_requests
           SET receipt_verification_status = ?,
               receipt_verification_json = ?,
               receipt_tx_id = COALESCE(receipt_tx_id, ?),
               updated_at = datetime('now')
           WHERE package_id = ?`
        ).run(result.verdict, serializedJson, result.transactionId, params.orderId);
      } else if (params.orderKind === 'SINGLE') {
        db.prepare(
          `UPDATE research_requests
           SET receipt_verification_status = ?,
               receipt_verification_json = ?,
               receipt_tx_id = COALESCE(receipt_tx_id, ?),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(result.verdict, serializedJson, result.transactionId, params.orderId);
      } else {
        db.prepare(
          `UPDATE pptx_orders
           SET receipt_verification_status = ?,
               receipt_verification_json = ?,
               receipt_tx_id = COALESCE(receipt_tx_id, ?),
               cloud_synced = 0,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(result.verdict, serializedJson, result.transactionId, params.orderId);
      }
    } catch (err) {
      console.warn(`[BackgroundReceiptInspection:${params.orderCode}]`, err);
    }
  })();
}

export function serializeRequestRow(
  row: DbResearchRequest & { owner_phone?: string; owner_name?: string },
  viewerUserId?: number,
  includeAdminTelemetry = false
) {
  let participants: ParticipantRecord[] = [];
  let questions: string[] = [];
  try {
    participants = JSON.parse(row.participants_json) as ParticipantRecord[];
  } catch {
    participants = [];
  }
  try {
    questions = JSON.parse(row.questions_json) as string[];
  } catch {
    questions = [];
  }

  const isCompleted = row.status === 'COMPLETED';
  const exposedStatus =
    !includeAdminTelemetry && row.status === 'FAILED' ? 'GENERATING' : row.status;
  const targetViewerId =
    typeof viewerUserId === 'number' && viewerUserId > 0 ? viewerUserId : row.user_id;

  const hasCompanionPptx = Boolean(
    isCompleted &&
      Number(row.include_pptx) === 1 &&
      row.pptx_status === 'COMPLETED' &&
      row.pptx_filename
  );

  let adminBatchProgress: ResearchBatchProgress | null | undefined;
  let adminBatchUsages: BatchUsageEntry[] | undefined;
  let adminErrorTelemetry: ResearchGenerationErrorTelemetry | null | undefined;
  let adminTotalCostEgp: number | undefined;
  let adminIsOverBudget: boolean | undefined;

  if (includeAdminTelemetry) {
    const liveProgress =
      row.status === 'GENERATING' ? getLiveBatchProgress(row.id) : undefined;
    if (liveProgress) {
      adminBatchProgress = liveProgress;
    } else if (row.batch_progress_json) {
      try {
        adminBatchProgress = JSON.parse(row.batch_progress_json) as ResearchBatchProgress;
      } catch {
        adminBatchProgress = null;
      }
    } else {
      adminBatchProgress = null;
    }

    let parsedBatches: Partial<BatchUsageEntry>[] = [];
    if (row.batch_usages_json) {
      try {
        const parsed = JSON.parse(row.batch_usages_json);
        if (Array.isArray(parsed)) parsedBatches = parsed as Partial<BatchUsageEntry>[];
      } catch {
        parsedBatches = [];
      }
    }
    const pricing = getAiPricingSettings();
    const costSummary = calculateBatchListAiCost({
      batches: parsedBatches,
      fallbackModel: row.ai_model,
      fallbackPromptTokens: row.prompt_tokens,
      fallbackOutputTokens: row.output_tokens,
      fallbackTotalTokens: row.total_tokens,
      usdToEgpRate: pricing.usdToEgpRate,
      flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
      flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
    });
    adminBatchUsages = costSummary.batches;
    adminTotalCostEgp = costSummary.totalCostEgp;
    adminIsOverBudget = costSummary.isOverBudget;

    if (row.error_telemetry_json) {
      try {
        adminErrorTelemetry = JSON.parse(
          row.error_telemetry_json
        ) as ResearchGenerationErrorTelemetry;
      } catch {
        adminErrorTelemetry = null;
      }
    } else {
      adminErrorTelemetry = null;
    }
  }

  return {
    id: row.id,
    referenceCode: row.reference_code,
    userId: row.user_id,
    packageId: row.package_id ?? null,
    trackLabel: row.track_label ?? null,
    ownerPhone: row.owner_phone || undefined,
    ownerName: row.owner_name || undefined,
    studentName: row.student_name,
    schoolName: row.school_name,
    educationalAdmin: row.educational_admin,
    subject: row.subject,
    researchTitle: row.research_title,
    mainResearchQuestion: row.main_research_question ?? null,
    teamName: row.team_name ?? null,
    supervisorName: row.supervisor_name ?? null,
    participationMode: row.participation_mode,
    formFillMode: (row.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO') as FormFillMode,
    includePptx: Boolean(row.include_pptx),
    pptxSlideCount: Boolean(row.include_pptx) ? (row.pptx_slide_count ?? 12) : null,
    pptxStatus:
      !includeAdminTelemetry && row.pptx_status === 'FAILED'
        ? 'GENERATING'
        : row.pptx_status ?? 'NONE',
    hasPptxAvailable: hasCompanionPptx,
    pptxUrl: sanitizeCloudUrl(row.pptx_url),
    pptxDownloadTicket: hasCompanionPptx
      ? signPptxDownloadTicket(targetViewerId, row.id, 'companion')
      : undefined,
    participants,
    questions,
    paymentMethod: row.payment_method,
    paymentAmountEgp: row.payment_amount_egp,
    senderPhone: row.sender_phone ?? null,
    proofOriginalName: row.proof_original_name,
    proofMimeType: row.proof_mime_type,
    status: exposedStatus,
    rejectionReason: row.rejection_reason,
    generationError: includeAdminTelemetry ? row.generation_error : null,
    wordCount: row.word_count,
    pageCount: row.page_count,
    approvedAt: row.approved_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    hasPdfAvailable: isCompleted ? checkHasPdfAvailable(row) : false,
    receiptUrl: sanitizeCloudUrl(row.receipt_url),
    pdfUrl: sanitizeCloudUrl(row.pdf_url),
    receiptVerificationStatus: includeAdminTelemetry
      ? row.receipt_verification_status ?? 'PENDING'
      : undefined,
    receiptVerificationSummary: includeAdminTelemetry
      ? parseReceiptVerificationSummary(row.receipt_verification_json)
      : undefined,
    receiptTxId: includeAdminTelemetry ? row.receipt_tx_id ?? null : undefined,
    synced: includeAdminTelemetry ? Boolean(row.cloud_synced) : undefined,
    downloadTicket: isCompleted
      ? signPdfDownloadTicket(targetViewerId, row.id)
      : undefined,
    aiModel: includeAdminTelemetry ? row.ai_model ?? null : undefined,
    promptTokens: includeAdminTelemetry ? Number(row.prompt_tokens) || 0 : undefined,
    outputTokens: includeAdminTelemetry ? Number(row.output_tokens) || 0 : undefined,
    totalTokens: includeAdminTelemetry ? Number(row.total_tokens) || 0 : undefined,
    streamPreview:
      includeAdminTelemetry && row.status === 'GENERATING'
        ? getLiveStreamState(row.id) || undefined
        : undefined,
    autoFallback: includeAdminTelemetry ? row.auto_fallback === 1 : undefined,
    batchProgress: includeAdminTelemetry ? adminBatchProgress : undefined,
    batchUsages: includeAdminTelemetry ? adminBatchUsages : undefined,
    errorTelemetry: includeAdminTelemetry ? adminErrorTelemetry : undefined,
    totalCostEgp: includeAdminTelemetry ? adminTotalCostEgp : undefined,
    isOverBudget: includeAdminTelemetry ? adminIsOverBudget : undefined,
  };
}

export function serializePackageRow(
  pkg: DbResearchPackage & { owner_phone?: string; owner_name?: string },
  children: (DbResearchRequest & { owner_phone?: string; owner_name?: string })[],
  viewerUserId?: number,
  includeAdminTelemetry = false
) {
  let participants: ParticipantRecord[] = [];
  try {
    participants = JSON.parse(pkg.participants_json) as ParticipantRecord[];
  } catch {
    participants = [];
  }

  const exposedPkgStatus =
    !includeAdminTelemetry && pkg.status === 'FAILED' ? 'GENERATING' : pkg.status;

  return {
    id: pkg.id,
    packageCode: pkg.package_code,
    userId: pkg.user_id,
    ownerPhone: pkg.owner_phone || undefined,
    ownerName: pkg.owner_name || undefined,
    studentName: pkg.student_name,
    schoolName: pkg.school_name,
    educationalAdmin: pkg.educational_admin,
    trackId: pkg.track_id,
    trackLabel: pkg.track_label,
    fourthSubject: pkg.fourth_subject,
    teamName: pkg.team_name ?? null,
    supervisorName: pkg.supervisor_name ?? null,
    participationMode: pkg.participation_mode,
    formFillMode: (pkg.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO') as FormFillMode,
    includePptx: Boolean(pkg.include_pptx),
    pptxSlideCount: Boolean(pkg.include_pptx) ? (pkg.pptx_slide_count ?? 12) : null,
    participants,
    paymentMethod: pkg.payment_method,
    paymentAmountEgp: pkg.payment_amount_egp,
    senderPhone: pkg.sender_phone ?? null,
    promoCode: pkg.promo_code ?? null,
    discountAmountEgp: Number(pkg.discount_amount_egp) || 0,
    proofOriginalName: pkg.proof_original_name,
    proofMimeType: pkg.proof_mime_type,
    status: exposedPkgStatus,
    rejectionReason: pkg.rejection_reason,
    approvedAt: pkg.approved_at,
    completedAt: pkg.completed_at,
    createdAt: pkg.created_at,
    updatedAt: pkg.updated_at,
    receiptUrl: sanitizeCloudUrl(pkg.receipt_url),
    receiptVerificationStatus: includeAdminTelemetry
      ? pkg.receipt_verification_status ?? 'PENDING'
      : undefined,
    receiptVerificationSummary: includeAdminTelemetry
      ? parseReceiptVerificationSummary(pkg.receipt_verification_json)
      : undefined,
    receiptTxId: includeAdminTelemetry ? pkg.receipt_tx_id ?? null : undefined,
    synced: includeAdminTelemetry ? Boolean(pkg.cloud_synced) : undefined,
    researches: children.map((child) =>
      serializeRequestRow(child, viewerUserId, includeAdminTelemetry)
    ),
  };
}

export function serializePptxOrderRow(
  row: DbPptxOrder & { owner_phone?: string; owner_name?: string },
  viewerUserId?: number,
  includeAdminTelemetry = false
) {
  const isCompleted = row.status === 'COMPLETED';
  const exposedStatus =
    !includeAdminTelemetry && row.status === 'FAILED' ? 'GENERATING' : row.status;
  const targetViewerId =
    typeof viewerUserId === 'number' && viewerUserId > 0 ? viewerUserId : row.user_id;

  let hasPptxAvailable = false;
  if (isCompleted) {
    if (row.pptx_filename) {
      try {
        hasPptxAvailable = fs.existsSync(resolveSafePptxPath(row.pptx_filename));
      } catch {
        hasPptxAvailable = false;
      }
    }
    if (!hasPptxAvailable && sanitizeCloudUrl(row.pptx_url)) {
      hasPptxAvailable = true;
    }
  }

  return {
    id: row.id,
    pptxCode: row.order_code,
    userId: row.user_id,
    ownerPhone: row.owner_phone || undefined,
    ownerName: row.owner_name || undefined,
    studentName: row.owner_name || 'طالب',
    subject: row.subject,
    title: row.title,
    sourceType: row.source_type,
    sourceRequestId: row.source_request_id ?? null,
    sourceOriginalName: row.source_original_name ?? null,
    slideCount: row.slide_count,
    paymentMethod: row.payment_method,
    paymentAmountEgp: row.payment_amount_egp,
    senderPhone: row.sender_phone ?? null,
    proofOriginalName: row.proof_original_name,
    proofMimeType: row.proof_mime_type,
    receiptUrl: sanitizeCloudUrl(row.receipt_url),
    status: exposedStatus,
    rejectionReason: row.rejection_reason,
    generationError: includeAdminTelemetry ? row.generation_error : null,
    hasPptxAvailable,
    pptxUrl: sanitizeCloudUrl(row.pptx_url),
    downloadTicket: isCompleted
      ? signPptxDownloadTicket(targetViewerId, row.id, 'standalone')
      : undefined,
    receiptVerificationStatus: includeAdminTelemetry
      ? row.receipt_verification_status ?? 'PENDING'
      : undefined,
    receiptVerificationSummary: includeAdminTelemetry
      ? parseReceiptVerificationSummary(row.receipt_verification_json)
      : undefined,
    receiptTxId: includeAdminTelemetry ? row.receipt_tx_id ?? null : undefined,
    synced: includeAdminTelemetry ? Boolean(row.cloud_synced) : undefined,
    approvedAt: row.approved_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function resolvePackagePromo(rawCode: unknown): {
  valid: boolean;
  promoCode: string | null;
  discountEgp: number;
  finalPriceEgp: number;
} {
  const basePackagePrice = getEffectivePackagePriceEgp();
  const normalized =
    typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (!normalized) {
    return {
      valid: true,
      promoCode: null,
      discountEgp: 0,
      finalPriceEgp: basePackagePrice,
    };
  }
  if (!settings.PACKAGE_PROMO_CODES_ACTIVE) {
    return {
      valid: false,
      promoCode: null,
      discountEgp: 0,
      finalPriceEgp: basePackagePrice,
    };
  }
  const matched = settings.PACKAGE_PROMO_CODES.includes(normalized);
  if (!matched) {
    return {
      valid: false,
      promoCode: null,
      discountEgp: 0,
      finalPriceEgp: basePackagePrice,
    };
  }
  const discountEgp = settings.PACKAGE_PROMO_DISCOUNT_EGP;
  return {
    valid: true,
    promoCode: normalized,
    discountEgp,
    finalPriceEgp: Math.max(0, basePackagePrice - discountEgp),
  };
}

function validateAndSanitizeParticipants(
  participationMode: string,
  rawParticipants: unknown
): { participants?: ParticipantRecord[]; error?: string } {
  if (participationMode !== 'INDIVIDUAL' && participationMode !== 'GROUP') {
    return { error: 'يرجى اختيار نظام المشاركة (فردي أو جماعي).' };
  }

  if (!Array.isArray(rawParticipants)) {
    return { error: 'بيانات الطلاب المشاركين غير صالحة.' };
  }

  const sanitizedParticipants: ParticipantRecord[] = rawParticipants.map(
    (item, idx) => {
      const obj = (typeof item === 'object' && item !== null ? item : {}) as Record<
        string,
        unknown
      >;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      const phone =
        typeof obj.phone === 'string' ? normalizePhone(obj.phone) : '';
      const role = typeof obj.role === 'string' ? obj.role.trim() : '';
      const qNums = Array.isArray(obj.questionNumbers)
        ? Array.from(
            new Set(
              obj.questionNumbers
                .map((n) => Number(n))
                .filter(
                  (n) =>
                    Number.isInteger(n) &&
                    n >= 1 &&
                    n <= settings.QUESTIONS_COUNT
                )
            )
          ).sort((a, b) => a - b)
        : [];

      return {
        index: idx + 1,
        name,
        phone,
        role,
        questionNumbers: qNums,
      };
    }
  );

  if (participationMode === 'INDIVIDUAL') {
    if (
      sanitizedParticipants.length !== 1 ||
      sanitizedParticipants[0].name.length < 3 ||
      isDisallowedPlaceholderName(sanitizedParticipants[0].name)
    ) {
      return {
        error: 'في البحث الفردي يجب إدخال الاسم الحقيقي للطالب المشارك كاملاً.',
      };
    }
    sanitizedParticipants[0].questionNumbers = [1, 2, 3, 4, 5];
    sanitizedParticipants[0].role =
      sanitizedParticipants[0].role || 'الباحث الرئيسي (جميع الأسئلة)';
    return { participants: sanitizedParticipants };
  }

  if (
    sanitizedParticipants.length < 2 ||
    sanitizedParticipants.length > settings.MAX_GROUP_STUDENTS
  ) {
    return {
      error: `في البحث الجماعي يجب أن يكون عدد الطلاب من 2 إلى ${settings.MAX_GROUP_STUDENTS} طلاب.`,
    };
  }
  if (
    sanitizedParticipants.some(
      (p) => p.name.length < 3 || isDisallowedPlaceholderName(p.name)
    )
  ) {
    return {
      error: 'يرجى كتابة الاسم الحقيقي الكامل لكل طالب في المجموعة.',
    };
  }

  const covered = new Set<number>();
  for (const p of sanitizedParticipants) {
    if (p.questionNumbers.length === 0) {
      return {
        error: `يرجى تحديد السؤال المخصص للطالب (${p.name}).`,
      };
    }
    for (const qn of p.questionNumbers) {
      covered.add(qn);
    }
  }

  for (let qn = 1; qn <= settings.QUESTIONS_COUNT; qn += 1) {
    if (!covered.has(qn)) {
      return {
        error: `يجب إسناد السؤال رقم ${qn} إلى أحد طلاب المجموعة.`,
      };
    }
  }

  return { participants: sanitizedParticipants };
}

const maybeProofMultipart: express.RequestHandler = (req, res, next) => {
  if (req.is('multipart/form-data')) {
    proofUpload.single('proof')(req, res, next);
    return;
  }
  next();
};

router.post('/upload-chunk', requireAuth, (req: AuthenticatedRequest, res) => {
  if (!req.user) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }
  try {
    const uploadPurpose =
      req.body?.purpose === 'PROOF'
        ? 'PROOF'
        : req.body?.purpose === 'PPTX_SOURCE'
          ? 'PPTX_SOURCE'
          : null;
    if (!uploadPurpose) {
      res.status(400).json({ error: 'غرض رفع الملف غير معروف.' });
      return;
    }

    const uploadId = typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
    const chunkIndex = Number(req.body?.chunkIndex);
    const totalChunks = Number(req.body?.totalChunks);
    const chunkBase64 = typeof req.body?.chunkBase64 === 'string' ? req.body.chunkBase64 : '';
    const originalName =
      typeof req.body?.originalName === 'string'
        ? req.body.originalName.trim().slice(0, 140)
        : 'file';
    const mimeType =
      typeof req.body?.mimeType === 'string'
        ? req.body.mimeType.trim().slice(0, 120)
        : '';

    if (!chunkBase64) {
      res.status(400).json({ error: 'بيانات الجزء المرفوع فارغة.' });
      return;
    }

    const chunkBuffer = Buffer.from(chunkBase64, 'base64');
    const maxBytes =
      uploadPurpose === 'PROOF'
        ? settings.MAX_PROOF_FILE_SIZE_BYTES
        : settings.MAX_PPTX_SOURCE_FILE_SIZE_BYTES;

    const saved = saveTempUploadChunk({
      userId: req.user.id,
      uploadId,
      chunkIndex,
      totalChunks,
      chunkBuffer,
      maxBytes,
    });

    if (!saved.complete || !saved.fileKey) {
      res.json({ complete: false, receivedCount: saved.receivedCount });
      return;
    }

    const uploadToken = signChunkedUploadToken({
      userId: req.user.id,
      uploadPurpose,
      fileKey: saved.fileKey,
      originalName,
      mimeType,
      fileSize: saved.fileSize ?? 0,
    });

    res.json({
      complete: true,
      uploadToken,
      fileSize: saved.fileSize ?? 0,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'تعذر استقبال جزء الملف المرفوع.',
    });
  }
});

router.post(
  '/verify-receipt',
  requireAuth,
  maybeProofMultipart,
  (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    let proofBuffer: Buffer | null = null;
    let proofOriginalName = 'receipt';

    try {
      if (req.file) {
        proofBuffer = req.file.buffer;
        proofOriginalName = req.file.originalname || 'receipt';
      } else if (typeof req.body?.uploadToken === 'string' && req.body.uploadToken.trim()) {
        const tokenPayload = verifyChunkedUploadToken(req.body.uploadToken.trim());
        if (
          tokenPayload.userId !== req.user.id ||
          tokenPayload.uploadPurpose !== 'PROOF'
        ) {
          res.status(403).json({ error: 'غير مصرح باستخدام ملف الإيصال المرفوع.' });
          return;
        }
        proofBuffer = consumeTempAssembledFile(tokenPayload.fileKey);
        proofOriginalName = tokenPayload.originalName || 'receipt';
      } else if (typeof req.body?.fileBase64 === 'string' && req.body.fileBase64.trim()) {
        const decoded = Buffer.from(req.body.fileBase64, 'base64');
        if (decoded.length === 0 || decoded.length > settings.MAX_PROOF_FILE_SIZE_BYTES) {
          res.status(400).json({
            error: 'حجم ملف إثبات الدفع غير صالح أو يتجاوز 10 ميجابايت.',
          });
          return;
        }
        proofBuffer = decoded;
        proofOriginalName =
          typeof req.body?.fileName === 'string' && req.body.fileName.trim()
            ? req.body.fileName.trim().slice(0, 140)
            : 'receipt.jpg';
      }

      if (!proofBuffer || proofBuffer.length === 0) {
        res.status(400).json({
          error: 'يرجى إرفاق صورة أو ملف PDF لإيصال الدفع للتحقق منه أولاً.',
        });
        return;
      }

      const receiptHash = crypto
        .createHash('sha256')
        .update(proofBuffer)
        .digest('hex');
      const savedProof = saveValidatedProofBuffer(proofBuffer, proofOriginalName);
      const record = registerOrGetVerifiedReceipt({
        userId: req.user.id,
        receiptHash,
        proofFilename: savedProof.filename,
        proofOriginalName: savedProof.originalName,
        proofMimeType: savedProof.mimeType,
      });

      if (record.proof_filename !== savedProof.filename) {
        try {
          const dupPath = resolveSafeProofPath(savedProof.filename);
          if (fs.existsSync(dupPath)) fs.unlinkSync(dupPath);
        } catch {
          // ignore duplicate proof cleanup failure
        }
      }

      const remainingSuggestUses = Math.max(
        0,
        record.max_suggest_uses - record.suggest_uses
      );
      res.json({
        receiptToken: record.receipt_token,
        suggestUses: record.suggest_uses,
        maxSuggestUses: record.max_suggest_uses,
        remainingSuggestUses,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر التحقق من ملف إيصال الدفع.';
      res.status(400).json({ error: msg });
    }
  }
);

router.post(
  '/suggest-questions',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const subject =
      typeof req.body?.subject === 'string'
        ? req.body.subject.trim().slice(0, 120)
        : '';
    const researchTitle =
      typeof req.body?.researchTitle === 'string'
        ? req.body.researchTitle.trim().slice(0, 260)
        : '';
    const schoolName =
      typeof req.body?.schoolName === 'string'
        ? req.body.schoolName.trim().slice(0, 160)
        : '';
    const studySystem =
      req.body?.studySystem === 'LANGUAGES' ? 'LANGUAGES' : 'ARABIC';
    const receiptToken =
      typeof req.body?.receiptToken === 'string'
        ? req.body.receiptToken.trim()
        : '';

    if (subject.length < 2 || researchTitle.length < 5) {
      res.status(400).json({
        error: 'يرجى إدخال اسم المادة وعنوان البحث أولاً لاقتراح الأسئلة الخمسة.',
      });
      return;
    }

    const quotaCheck = consumeReceiptSuggestAttempt(receiptToken, req.user!.id);
    if (!quotaCheck.allowed) {
      res.status(quotaCheck.status).json({
        error: quotaCheck.error,
        code: quotaCheck.reason,
      });
      return;
    }

    try {
      const db = getDb();
      const recentRows = db
        .prepare(
          `SELECT DISTINCT research_title
           FROM research_requests
           WHERE subject = ?
           ORDER BY id DESC
           LIMIT 8`
        )
        .all(subject) as { research_title: string }[];
      const recentTitles = recentRows.map((r) => r.research_title).filter(Boolean);

      const trackLabel =
        typeof req.body?.trackLabel === 'string'
          ? req.body.trackLabel.trim().slice(0, 120)
          : '';
      const extraContext = buildLanguageContext({
        schoolName,
        trackLabel,
        studySystem,
      });
      const suggested = await suggestMainAndFiveQuestions(
        subject,
        researchTitle,
        recentTitles,
        extraContext
      );
      res.json({
        mainResearchQuestion: suggested.mainResearchQuestion,
        questions: suggested.questions,
        suggestUses: quotaCheck.receipt.suggest_uses,
        maxSuggestUses: quotaCheck.receipt.max_suggest_uses,
        remainingSuggestUses: quotaCheck.remainingSuggestUses,
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر اقتراح الأسئلة عبر الذكاء الاصطناعي.';
      res.status(502).json({ error: message });
    }
  }
);

router.post(
  '/suggest-package',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const trackId =
      typeof req.body?.trackId === 'string' ? req.body.trackId.trim() : '';
    const fourthSubject =
      typeof req.body?.fourthSubject === 'string'
        ? req.body.fourthSubject.trim().slice(0, 120)
        : '';
    const schoolName =
      typeof req.body?.schoolName === 'string'
        ? req.body.schoolName.trim().slice(0, 160)
        : '';
    const studySystem =
      req.body?.studySystem === 'LANGUAGES' ? 'LANGUAGES' : 'ARABIC';
    // قاعدة حاسمة: مادة التاريخ ثابتة باللغة العربية الفصيحة دائماً في جميع الشعب (حكومي ولغات)
    const historySubject = 'التاريخ';
    const receiptToken =
      typeof req.body?.receiptToken === 'string'
        ? req.body.receiptToken.trim()
        : '';

    const track = settings.BACCALAUREATE_TRACKS.find((t) => t.id === trackId);
    if (!track || !track.fourthSubjectOptions.includes(fourthSubject)) {
      res.status(400).json({
        error: 'يرجى اختيار المسار الدراسي والمادة الرابعة المتاحة له أولاً.',
      });
      return;
    }

    const quotaCheck = consumeReceiptSuggestAttempt(receiptToken, req.user!.id);
    if (!quotaCheck.allowed) {
      res.status(quotaCheck.status).json({
        error: quotaCheck.error,
        code: quotaCheck.reason,
      });
      return;
    }

    try {
      const db = getDb();
      const recentRows = db
        .prepare(
          `SELECT DISTINCT research_title
           FROM research_requests
           ORDER BY id DESC
           LIMIT 12`
        )
        .all() as { research_title: string }[];
      const recentTitles = recentRows.map((r) => r.research_title).filter(Boolean);

      const effectiveTrackLabel =
        studySystem === 'LANGUAGES' && !track.label.includes('لغات')
          ? `${track.label} (مدارس اللغات)`
          : track.label;

      const items = await suggestPackageTopicsAndQuestions(
        effectiveTrackLabel,
        fourthSubject,
        recentTitles,
        {
          studySystem,
          schoolName,
          historySubject,
        }
      );
      res.json({
        items,
        suggestUses: quotaCheck.receipt.suggest_uses,
        maxSuggestUses: quotaCheck.receipt.max_suggest_uses,
        remainingSuggestUses: quotaCheck.remainingSuggestUses,
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر اقتراح عناوين وأسئلة الباكدج عبر الذكاء الاصطناعي.';
      res.status(502).json({ error: message });
    }
  }
);

router.get('/package-stats', requireAuth, (_req, res) => {
  res.json(getInteractivePackageStats());
});

router.post(
  '/validate-package-promo',
  requireAuth,
  (req: AuthenticatedRequest, res) => {
    if (!settings.PACKAGE_PROMO_CODES_ACTIVE) {
      res.status(400).json({
        error: 'تم إيقاف استخدام أكواد الخصم والعروض حالياً.',
      });
      return;
    }

    const rawCode =
      typeof req.body?.promoCode === 'string' ? req.body.promoCode.trim() : '';
    if (!rawCode) {
      res.status(400).json({ error: 'يرجى إدخال كود الخصم أولاً.' });
      return;
    }

    const promo = resolvePackagePromo(rawCode);
    if (!promo.valid || !promo.promoCode) {
      res.status(400).json({
        error: 'كود الخصم غير صحيح أو غير صالح لباكدج البكالوريا.',
      });
      return;
    }

    res.json({
      valid: true,
      promoCode: promo.promoCode,
      discountEgp: promo.discountEgp,
      originalPriceEgp: getEffectivePackagePriceEgp(),
      finalPriceEgp: promo.finalPriceEgp,
      message: `تم تطبيق كود الخصم (${promo.promoCode}) بخصم ${promo.discountEgp} ج.م ليصبح السعر ${promo.finalPriceEgp} ج.م.`,
    });
  }
);

router.post(
  '/package',
  requireAuth,
  proofUpload.single('proof'),
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    const promo = resolvePackagePromo(req.body?.promoCode);
    if (!promo.valid) {
      res.status(400).json({
        error: 'كود الخصم المُدخل غير صحيح. يرجى تصحيحه أو مسحه للمتابعة.',
      });
      return;
    }

    const formFillMode: FormFillMode =
      req.body?.formFillMode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO';
    const includePptx =
      req.body?.includePptx === true ||
      req.body?.includePptx === 'true' ||
      req.body?.includePptx === '1';
    const rawSlideCount = Number.parseInt(String(req.body?.pptxSlideCount ?? '12'), 10);
    const pptxSlideCount = includePptx
      ? Math.min(15, Math.max(11, Number.isFinite(rawSlideCount) ? rawSlideCount : 12))
      : null;

    const studentName =
      typeof req.body?.studentName === 'string'
        ? req.body.studentName.trim().slice(0, 120)
        : '';
    const schoolName =
      typeof req.body?.schoolName === 'string'
        ? req.body.schoolName.trim().slice(0, 160)
        : '';
    const educationalAdmin =
      typeof req.body?.educationalAdmin === 'string'
        ? req.body.educationalAdmin.trim().slice(0, 160)
        : '';
    const trackId =
      typeof req.body?.trackId === 'string' ? req.body.trackId.trim() : '';
    const fourthSubject =
      typeof req.body?.fourthSubject === 'string'
        ? req.body.fourthSubject.trim().slice(0, 120)
        : '';
    const rawTeamName =
      typeof req.body?.teamName === 'string'
        ? req.body.teamName.trim().slice(0, 120)
        : '';
    const teamName = rawTeamName.length >= 2 ? rawTeamName : null;
    const rawSupervisorName =
      typeof req.body?.supervisorName === 'string'
        ? req.body.supervisorName.trim().slice(0, 120)
        : '';
    const supervisorName = rawSupervisorName.length >= 2 ? rawSupervisorName : null;
    const participationMode = String(req.body?.participationMode || '');
    const paymentMethod = req.body?.paymentMethod;

    if (
      studentName.length < 3 ||
      isDisallowedPlaceholderName(studentName) ||
      schoolName.length < 2 ||
      educationalAdmin.length < 2
    ) {
      res.status(400).json({
        error: 'يرجى استكمال البيانات الأساسية الحقيقية (الاسم الكامل للطالب، المدرسة، والإدارة التعليمية).',
      });
      return;
    }

    const track = settings.BACCALAUREATE_TRACKS.find((t) => t.id === trackId);
    if (!track || !track.fourthSubjectOptions.includes(fourthSubject)) {
      res.status(400).json({
        error: 'يرجى اختيار المسار الدراسي والمادة الرابعة المتاحة له بشكل صحيح.',
      });
      return;
    }

    if (includePptx && !isSpecializationSubject(fourthSubject)) {
      res.status(400).json({
        error: 'إضافة الباوربوينت متاحة لمادة التخصص الرابعة فقط.',
      });
      return;
    }

    const pptxAddonEgp =
      includePptx && pptxSlideCount
        ? computePptxAddonEgp(pptxSlideCount).promoOrCurrentAddonEgp
        : 0;
    const finalPackagePriceEgp = Math.max(0, promo.finalPriceEgp + pptxAddonEgp);

    const receiptToken =
      typeof req.body?.receiptToken === 'string'
        ? req.body.receiptToken.trim()
        : '';
    const verifiedReceipt = receiptToken
      ? getVerifiedReceiptForUser(receiptToken, req.user.id)
      : null;

    if (!req.file && !verifiedReceipt) {
      res.status(400).json({
        error: `يجب إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${finalPackagePriceEgp} جنيه مصري قبل إرسال طلب الباكدج.`,
      });
      return;
    }

    if (paymentMethod !== 'VODAFONE_CASH' && paymentMethod !== 'INSTAPAY') {
      res.status(400).json({
        error: 'يرجى اختيار وسيلة الدفع (فودافون كاش أو إنستا باي).',
      });
      return;
    }

    const senderPhoneCheck = validateRequiredSenderPhone(
      req.body?.sender_phone ?? req.body?.senderPhone
    );
    if (!senderPhoneCheck.ok || !senderPhoneCheck.phone) {
      res.status(400).json({ error: senderPhoneCheck.error });
      return;
    }
    const senderPhone = senderPhoneCheck.phone;

    let rawParticipants: unknown;
    let rawItems: unknown;
    try {
      rawParticipants = JSON.parse(String(req.body?.participants || '[]'));
      rawItems = JSON.parse(String(req.body?.items || '[]'));
    } catch {
      res.status(400).json({
        error: 'تنسيق بيانات المشاركين أو أبحاث الباكدج غير صالح.',
      });
      return;
    }

    const participantsCheck = validateAndSanitizeParticipants(
      participationMode,
      rawParticipants
    );
    if (participantsCheck.error || !participantsCheck.participants) {
      res.status(400).json({ error: participantsCheck.error });
      return;
    }

    const studySystem =
      req.body?.studySystem === 'LANGUAGES' ? 'LANGUAGES' : 'ARABIC';
    const effectiveTrackLabel =
      studySystem === 'LANGUAGES' && !track.label.includes('لغات')
        ? `${track.label} (مدارس اللغات)`
        : track.label;

    // قاعدة حاسمة: مادة التاريخ ثابتة باللغة العربية الفصيحة دائماً في جميع الشعب (حكومي ولغات)
    const expectedSubjects = [
      settings.PACKAGE_MANDATORY_SUBJECTS[0],
      settings.PACKAGE_MANDATORY_SUBJECTS[1],
      settings.PACKAGE_MANDATORY_SUBJECTS[2],
      fourthSubject,
    ];

    if (!Array.isArray(rawItems) || rawItems.length !== expectedSubjects.length) {
      res.status(400).json({
        error: 'يجب استكمال بيانات الأبحاث الأربعة (3 مواد إجبارية + المادة الرابعة التخصصية).',
      });
      return;
    }

    const validatedItems: {
      subject: string;
      researchTitle: string;
      mainResearchQuestion: string | null;
      questions: string[];
    }[] = [];

    for (let i = 0; i < expectedSubjects.length; i += 1) {
      const expectedSubject = expectedSubjects[i];
      const candidate = (
        typeof rawItems[i] === 'object' && rawItems[i] !== null ? rawItems[i] : {}
      ) as Record<string, unknown>;

      const researchTitle =
        typeof candidate.researchTitle === 'string'
          ? candidate.researchTitle.trim().slice(0, 260)
          : '';
      const rawMainQuestion =
        typeof candidate.mainResearchQuestion === 'string'
          ? candidate.mainResearchQuestion.trim().slice(0, 600)
          : '';
      const mainResearchQuestion = rawMainQuestion.length >= 8 ? rawMainQuestion : null;
      if (researchTitle.length < 5) {
        res.status(400).json({
          error: `يرجى كتابة عنوان البحث لمادة (${expectedSubject}) بشكل كامل.`,
        });
        return;
      }

      if (
        !Array.isArray(candidate.questions) ||
        candidate.questions.length !== settings.QUESTIONS_COUNT
      ) {
        res.status(400).json({
          error: `يجب إدخال ${settings.QUESTIONS_COUNT} أسئلة بحثية لمادة (${expectedSubject}).`,
        });
        return;
      }

      const cleanedQuestions = candidate.questions.map((q) =>
        typeof q === 'string' ? q.trim().slice(0, 500) : ''
      );
      if (cleanedQuestions.some((q) => q.length < 6)) {
        res.status(400).json({
          error: `يرجى التأكد من كتابة جميع الأسئلة الخمسة لمادة (${expectedSubject}) بشكل واضح ومكتمل.`,
        });
        return;
      }

      validatedItems.push({
        subject: expectedSubject,
        researchTitle,
        mainResearchQuestion,
        questions: cleanedQuestions,
      });
    }

    let savedProof: { filename: string; mimeType: string; originalName: string };
    let proofBufferForAi: Buffer;
    try {
      if (req.file) {
        savedProof = saveValidatedProofFile(req.file);
        proofBufferForAi = req.file.buffer;
      } else if (verifiedReceipt && fs.existsSync(resolveSafeProofPath(verifiedReceipt.proof_filename))) {
        savedProof = {
          filename: verifiedReceipt.proof_filename,
          mimeType: verifiedReceipt.proof_mime_type,
          originalName: verifiedReceipt.proof_original_name,
        };
        proofBufferForAi = fs.readFileSync(resolveSafeProofPath(verifiedReceipt.proof_filename));
      } else {
        throw new Error('لم يتم العثور على ملف إثبات الدفع. يرجى إعادة رفعه.');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر التحقق من ملف إثبات الدفع.';
      res.status(400).json({ error: msg });
      return;
    }

    const expectedRecipientDigits =
      paymentMethod === 'VODAFONE_CASH'
        ? settings.VODAFONE_CASH_NUMBER
        : settings.INSTAPAY_HANDLE;
    const aiCheck = await inspectPaymentReceiptWithAi({
      fileBuffer: proofBufferForAi,
      mimeType: savedProof.mimeType,
      expectedAmountEgp: finalPackagePriceEgp,
      paymentMethod,
      expectedRecipientDigits,
      fastMode: true,
      maxTimeoutMs: 7_500,
    });

    const db = getDb();
    if (aiCheck.transactionId) {
      const dupCheck = checkDuplicateTransactionId(db, aiCheck.transactionId);
      if (dupCheck.isDuplicate) {
        if (req.file) {
          try {
            const p = resolveSafeProofPath(savedProof.filename);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // ignore cleanup failure
          }
        }
        res.status(409).json({
          error: `تم استخدام رقم العملية المرجعي (${aiCheck.transactionId}) في طلب سابق (${dupCheck.existingOrderRef || 'مسجل'}). يرجى رفع إيصال دفع جديد ومختلف.`,
        });
        return;
      }
    }

    const inputReceiptUrl = sanitizeCloudUrl(req.body?.receiptUrl);
    const createPkgTx = db.transaction(() => {
      const tempPkgCode = `TMP-PKG-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const pkgInsert = db
        .prepare(
          `INSERT INTO research_packages (
            package_code, user_id, student_name, school_name, educational_admin,
            track_id, track_label, fourth_subject, team_name, supervisor_name,
            participation_mode, form_fill_mode, include_pptx, pptx_slide_count, participants_json,
            payment_method, payment_amount_egp, promo_code, discount_amount_egp,
            proof_filename, proof_original_name, proof_mime_type, sender_phone, receipt_url,
            receipt_verification_status, receipt_verification_json, receipt_tx_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
        )
        .run(
          tempPkgCode,
          req.user!.id,
          studentName,
          schoolName,
          educationalAdmin,
          track.id,
          effectiveTrackLabel,
          fourthSubject,
          teamName,
          supervisorName,
          participationMode,
          formFillMode,
          includePptx ? 1 : 0,
          pptxSlideCount ?? 12,
          JSON.stringify(participantsCheck.participants),
          paymentMethod,
          finalPackagePriceEgp,
          promo.promoCode,
          promo.discountEgp,
          savedProof.filename,
          savedProof.originalName,
          savedProof.mimeType,
          senderPhone,
          inputReceiptUrl,
          aiCheck.verdict,
          JSON.stringify(aiCheck),
          aiCheck.transactionId
        );

      const packageId = Number(pkgInsert.lastInsertRowid);
      const packageCode = allocateUniquePackageCode(db, packageId);
      db.prepare('UPDATE research_packages SET package_code = ? WHERE id = ?').run(
        packageCode,
        packageId
      );
      if (aiCheck.transactionId) {
        recordUsedTransactionId(db, aiCheck.transactionId, 'PACKAGE', packageCode, req.user!.id);
      }

      for (let i = 0; i < validatedItems.length; i += 1) {
        const item = validatedItems[i];
        const isFourthSpec = i === validatedItems.length - 1 && includePptx;
        const tempRef = `TMP-${Date.now()}-${packageId}-${i}-${Math.floor(Math.random() * 10000)}`;
        const childInsert = db
          .prepare(
            `INSERT INTO research_requests (
              reference_code, user_id, package_id, track_label, student_name, school_name,
              educational_admin, subject, research_title, main_research_question, team_name, supervisor_name,
              participation_mode, form_fill_mode, include_pptx, pptx_slide_count, pptx_status, participants_json,
              questions_json, payment_method, payment_amount_egp, proof_filename,
              proof_original_name, proof_mime_type, sender_phone, receipt_url,
              receipt_verification_status, receipt_verification_json, receipt_tx_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
          )
          .run(
            tempRef,
            req.user!.id,
            packageId,
            effectiveTrackLabel,
            studentName,
            schoolName,
            educationalAdmin,
            item.subject,
            item.researchTitle,
            item.mainResearchQuestion,
            teamName,
            supervisorName,
            participationMode,
            formFillMode,
            isFourthSpec ? 1 : 0,
            isFourthSpec ? (pptxSlideCount ?? 12) : 12,
            isFourthSpec ? 'PENDING' : 'NONE',
            JSON.stringify(participantsCheck.participants),
            JSON.stringify(item.questions),
            paymentMethod,
            0,
            savedProof.filename,
            savedProof.originalName,
            savedProof.mimeType,
            senderPhone,
            inputReceiptUrl,
            aiCheck.verdict,
            JSON.stringify(aiCheck),
            aiCheck.transactionId
          );

        const childId = Number(childInsert.lastInsertRowid);
        const refCode = allocateUniqueReferenceCode(db, childId);
        db.prepare('UPDATE research_requests SET reference_code = ? WHERE id = ?').run(
          refCode,
          childId
        );
      }

      const createdPkg = db
        .prepare('SELECT * FROM research_packages WHERE id = ?')
        .get(packageId) as DbResearchPackage;
      const createdChildren = db
        .prepare('SELECT * FROM research_requests WHERE package_id = ? ORDER BY id ASC')
        .all(packageId) as DbResearchRequest[];

      return serializePackageRow(createdPkg, createdChildren, req.user!.id, false);
    });

    const createdPackage = createPkgTx();
    res.status(201).json({ package: createdPackage });

    if (aiCheck.verdict === 'PENDING') {
      scheduleBackgroundReceiptInspection({
        orderKind: 'PACKAGE',
        orderId: createdPackage.id,
        orderCode: createdPackage.packageCode,
        userId: req.user.id,
        fileBuffer: proofBufferForAi,
        mimeType: savedProof.mimeType,
        expectedAmountEgp: finalPackagePriceEgp,
        paymentMethod,
        expectedRecipientDigits,
      });
    }
  }
);

router.post(
  '/',
  requireAuth,
  proofUpload.single('proof'),
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    const formFillMode: FormFillMode =
      req.body?.formFillMode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO';
    const includePptx =
      req.body?.includePptx === true ||
      req.body?.includePptx === 'true' ||
      req.body?.includePptx === '1';
    const rawSlideCount = Number.parseInt(String(req.body?.pptxSlideCount ?? '12'), 10);
    const pptxSlideCount = includePptx
      ? Math.min(15, Math.max(11, Number.isFinite(rawSlideCount) ? rawSlideCount : 12))
      : null;

    const studentName =
      typeof req.body?.studentName === 'string'
        ? req.body.studentName.trim().slice(0, 120)
        : '';
    const schoolName =
      typeof req.body?.schoolName === 'string'
        ? req.body.schoolName.trim().slice(0, 160)
        : '';
    const educationalAdmin =
      typeof req.body?.educationalAdmin === 'string'
        ? req.body.educationalAdmin.trim().slice(0, 160)
        : '';
    const subject =
      typeof req.body?.subject === 'string'
        ? req.body.subject.trim().slice(0, 120)
        : '';
    const researchTitle =
      typeof req.body?.researchTitle === 'string'
        ? req.body.researchTitle.trim().slice(0, 260)
        : '';
    const rawMainQuestion =
      typeof req.body?.mainResearchQuestion === 'string'
        ? req.body.mainResearchQuestion.trim().slice(0, 600)
        : '';
    const mainResearchQuestion = rawMainQuestion.length >= 8 ? rawMainQuestion : null;
    const rawTeamName =
      typeof req.body?.teamName === 'string'
        ? req.body.teamName.trim().slice(0, 120)
        : '';
    const teamName = rawTeamName.length >= 2 ? rawTeamName : null;
    const rawSupervisorName =
      typeof req.body?.supervisorName === 'string'
        ? req.body.supervisorName.trim().slice(0, 120)
        : '';
    const supervisorName = rawSupervisorName.length >= 2 ? rawSupervisorName : null;
    const participationMode = String(req.body?.participationMode || '');
    const paymentMethod = req.body?.paymentMethod;
    const singleStudySystem =
      req.body?.studySystem === 'LANGUAGES' ? 'LANGUAGES' : 'ARABIC';
    const singleTrackLabel =
      singleStudySystem === 'LANGUAGES' ? 'مدارس اللغات' : 'مدارس عربي';

    if (
      studentName.length < 3 ||
      isDisallowedPlaceholderName(studentName) ||
      schoolName.length < 2 ||
      educationalAdmin.length < 2 ||
      subject.length < 2 ||
      researchTitle.length < 5
    ) {
      res.status(400).json({
        error: 'يرجى استكمال كافة البيانات الأساسية الحقيقية للبحث (اسم الطالب، المدرسة، الإدارة، المادة، وعنوان البحث).',
      });
      return;
    }

    if (includePptx && !isSpecializationSubject(subject)) {
      res.status(400).json({
        error: 'إضافة عرض الباوربوينت متاحة لمواد التخصص فقط (مستثنى المواد الأساسية المشتركة مثل العربية والإنجليزية والتاريخ).',
      });
      return;
    }

    const activeResearchPrice = computeSingleOrderAmountEgp(
      includePptx,
      pptxSlideCount ?? 12
    );

    const receiptToken =
      typeof req.body?.receiptToken === 'string'
        ? req.body.receiptToken.trim()
        : '';
    const verifiedReceipt = receiptToken
      ? getVerifiedReceiptForUser(receiptToken, req.user.id)
      : null;

    if (!req.file && !verifiedReceipt) {
      res.status(400).json({
        error: `يجب إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${activeResearchPrice} جنيه مصري قبل إرسال الطلب.`,
      });
      return;
    }

    if (paymentMethod !== 'VODAFONE_CASH' && paymentMethod !== 'INSTAPAY') {
      res.status(400).json({
        error: 'يرجى اختيار وسيلة الدفع (فودافون كاش أو إنستا باي).',
      });
      return;
    }

    const senderPhoneCheck = validateRequiredSenderPhone(
      req.body?.sender_phone ?? req.body?.senderPhone
    );
    if (!senderPhoneCheck.ok || !senderPhoneCheck.phone) {
      res.status(400).json({ error: senderPhoneCheck.error });
      return;
    }
    const senderPhone = senderPhoneCheck.phone;

    let rawQuestions: unknown;
    let rawParticipants: unknown;
    try {
      rawQuestions = JSON.parse(String(req.body?.questions || '[]'));
      rawParticipants = JSON.parse(String(req.body?.participants || '[]'));
    } catch {
      res.status(400).json({ error: 'تنسيق الأسئلة أو المشاركين غير صالح.' });
      return;
    }

    if (
      !Array.isArray(rawQuestions) ||
      rawQuestions.length !== settings.QUESTIONS_COUNT
    ) {
      res.status(400).json({
        error: `يجب إدخال ${settings.QUESTIONS_COUNT} أسئلة بحثية مرتبطة بعنوان البحث.`,
      });
      return;
    }

    const questions = rawQuestions.map((q) =>
      typeof q === 'string' ? q.trim().slice(0, 500) : ''
    );
    if (questions.some((q) => q.length < 6)) {
      res.status(400).json({
        error: 'يرجى التأكد من كتابة جميع الأسئلة الخمسة بشكل واضح ومكتمل.',
      });
      return;
    }

    const participantsCheck = validateAndSanitizeParticipants(
      participationMode,
      rawParticipants
    );
    if (participantsCheck.error || !participantsCheck.participants) {
      res.status(400).json({ error: participantsCheck.error });
      return;
    }

    let savedProof: { filename: string; mimeType: string; originalName: string };
    let proofBufferForAi: Buffer;
    try {
      if (req.file) {
        savedProof = saveValidatedProofFile(req.file);
        proofBufferForAi = req.file.buffer;
      } else if (verifiedReceipt && fs.existsSync(resolveSafeProofPath(verifiedReceipt.proof_filename))) {
        savedProof = {
          filename: verifiedReceipt.proof_filename,
          mimeType: verifiedReceipt.proof_mime_type,
          originalName: verifiedReceipt.proof_original_name,
        };
        proofBufferForAi = fs.readFileSync(resolveSafeProofPath(verifiedReceipt.proof_filename));
      } else {
        throw new Error('لم يتم العثور على ملف إثبات الدفع. يرجى إعادة رفعه.');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر التحقق من ملف إثبات الدفع.';
      res.status(400).json({ error: msg });
      return;
    }

    const expectedRecipientDigits =
      paymentMethod === 'VODAFONE_CASH'
        ? settings.VODAFONE_CASH_NUMBER
        : settings.INSTAPAY_HANDLE;
    const aiCheck = await inspectPaymentReceiptWithAi({
      fileBuffer: proofBufferForAi,
      mimeType: savedProof.mimeType,
      expectedAmountEgp: activeResearchPrice,
      paymentMethod,
      expectedRecipientDigits,
      fastMode: true,
      maxTimeoutMs: 7_500,
    });

    const db = getDb();
    if (aiCheck.transactionId) {
      const dupCheck = checkDuplicateTransactionId(db, aiCheck.transactionId);
      if (dupCheck.isDuplicate) {
        if (req.file) {
          try {
            const p = resolveSafeProofPath(savedProof.filename);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // ignore cleanup failure
          }
        }
        res.status(409).json({
          error: `تم استخدام رقم العملية المرجعي (${aiCheck.transactionId}) في طلب سابق (${dupCheck.existingOrderRef || 'مسجل'}). يرجى رفع إيصال دفع جديد ومختلف.`,
        });
        return;
      }
    }

    const inputReceiptUrl = sanitizeCloudUrl(req.body?.receiptUrl);
    const createTx = db.transaction(() => {
      const tempRef = `TMP-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const insertInfo = db
        .prepare(
          `INSERT INTO research_requests (
            reference_code, user_id, track_label, student_name, school_name, educational_admin,
            subject, research_title, main_research_question, team_name, supervisor_name,
            participation_mode, form_fill_mode, include_pptx, pptx_slide_count, pptx_status,
            participants_json, questions_json, payment_method, payment_amount_egp,
            proof_filename, proof_original_name, proof_mime_type, sender_phone, receipt_url,
            receipt_verification_status, receipt_verification_json, receipt_tx_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
        )
        .run(
          tempRef,
          req.user!.id,
          singleTrackLabel,
          studentName,
          schoolName,
          educationalAdmin,
          subject,
          researchTitle,
          mainResearchQuestion,
          teamName,
          supervisorName,
          participationMode,
          formFillMode,
          includePptx ? 1 : 0,
          pptxSlideCount ?? 12,
          includePptx ? 'PENDING' : 'NONE',
          JSON.stringify(participantsCheck.participants),
          JSON.stringify(questions),
          paymentMethod,
          activeResearchPrice,
          savedProof.filename,
          savedProof.originalName,
          savedProof.mimeType,
          senderPhone,
          inputReceiptUrl,
          aiCheck.verdict,
          JSON.stringify(aiCheck),
          aiCheck.transactionId
        );

      const newId = Number(insertInfo.lastInsertRowid);
      const referenceCode = allocateUniqueReferenceCode(db, newId);
      db.prepare('UPDATE research_requests SET reference_code = ? WHERE id = ?').run(
        referenceCode,
        newId
      );
      if (aiCheck.transactionId) {
        recordUsedTransactionId(db, aiCheck.transactionId, 'SINGLE', referenceCode, req.user!.id);
      }

      return db
        .prepare('SELECT * FROM research_requests WHERE id = ?')
        .get(newId) as DbResearchRequest;
    });

    const createdRow = createTx();
    res.status(201).json({ request: serializeRequestRow(createdRow, req.user!.id, false) });

    if (aiCheck.verdict === 'PENDING') {
      scheduleBackgroundReceiptInspection({
        orderKind: 'SINGLE',
        orderId: createdRow.id,
        orderCode: createdRow.reference_code,
        userId: req.user!.id,
        fileBuffer: proofBufferForAi,
        mimeType: savedProof.mimeType,
        expectedAmountEgp: activeResearchPrice,
        paymentMethod,
        expectedRecipientDigits,
      });
    }
  }
);

router.get('/my', requireAuth, (req: AuthenticatedRequest, res) => {
  recoverOrphanedGeneratingJobs();
  recoverOrphanedGeneratingPptxJobs();
  const db = getDb();
  const standaloneRows = db
    .prepare(
      `SELECT * FROM research_requests
       WHERE user_id = ? AND package_id IS NULL
       ORDER BY created_at DESC, id DESC`
    )
    .all(req.user!.id) as DbResearchRequest[];

  const packageRows = db
    .prepare(
      `SELECT * FROM research_packages
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(req.user!.id) as DbResearchPackage[];

  const childRows = db
    .prepare(
      `SELECT * FROM research_requests
       WHERE user_id = ? AND package_id IS NOT NULL
       ORDER BY id ASC`
    )
    .all(req.user!.id) as DbResearchRequest[];

  const pptxRows = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.user_id = ?
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all(req.user!.id) as (DbPptxOrder & { owner_phone?: string; owner_name?: string })[];

  const childrenByPackage = new Map<number, DbResearchRequest[]>();
  for (const child of childRows) {
    if (!child.package_id) continue;
    const list = childrenByPackage.get(child.package_id) || [];
    list.push(child);
    childrenByPackage.set(child.package_id, list);
  }

  res.json({
    requests: standaloneRows.map((row) => serializeRequestRow(row, req.user!.id, false)),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [], req.user!.id, false)
    ),
    pptxOrders: pptxRows.map((row) => serializePptxOrderRow(row, req.user!.id, false)),
  });
});

// ==================== Standalone PowerPoint Routes ====================
router.get('/pptx/my', requireAuth, (req: AuthenticatedRequest, res) => {
  recoverOrphanedGeneratingPptxJobs();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.user_id = ?
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all(req.user!.id) as (DbPptxOrder & { owner_phone?: string; owner_name?: string })[];
  res.json({
    pptxOrders: rows.map((row) => serializePptxOrderRow(row, req.user!.id, false)),
  });
});

async function handlePptxSubmission(
  req: AuthenticatedRequest,
  res: express.Response,
  multipartProofFile?: Express.Multer.File,
  multipartDocFile?: Express.Multer.File
): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
      return;
    }

    let docInput:
      | { buffer: Buffer; originalname: string; mimetype: string }
      | undefined = multipartDocFile
      ? {
          buffer: multipartDocFile.buffer,
          originalname: multipartDocFile.originalname,
          mimetype: multipartDocFile.mimetype,
        }
      : undefined;

    if (!docInput && typeof req.body?.sourceUploadToken === 'string' && req.body.sourceUploadToken.trim()) {
      try {
        const tokenPayload = verifyChunkedUploadToken(req.body.sourceUploadToken.trim());
        if (
          tokenPayload.userId !== req.user.id ||
          tokenPayload.uploadPurpose !== 'PPTX_SOURCE'
        ) {
          res.status(403).json({ error: 'غير مصرح باستخدام ملف البحث المرفوع.' });
          return;
        }
        docInput = {
          buffer: consumeTempAssembledFile(tokenPayload.fileKey),
          originalname: tokenPayload.originalName || 'research.pdf',
          mimetype: tokenPayload.mimeType || '',
        };
      } catch (tokErr) {
        res.status(400).json({
          error:
            tokErr instanceof Error
              ? tokErr.message
              : 'انتهت صلاحية ملف البحث المرفوع. يرجى المحاولة مرة أخرى.',
        });
        return;
      }
    }

    let proofInput:
      | { buffer: Buffer; originalname: string; mimetype: string }
      | undefined = multipartProofFile
      ? {
          buffer: multipartProofFile.buffer,
          originalname: multipartProofFile.originalname,
          mimetype: multipartProofFile.mimetype,
        }
      : undefined;

    if (!proofInput && typeof req.body?.proofUploadToken === 'string' && req.body.proofUploadToken.trim()) {
      try {
        const tokenPayload = verifyChunkedUploadToken(req.body.proofUploadToken.trim());
        if (
          tokenPayload.userId !== req.user.id ||
          tokenPayload.uploadPurpose !== 'PROOF'
        ) {
          res.status(403).json({ error: 'غير مصرح باستخدام إيصال الدفع المرفوع.' });
          return;
        }
        proofInput = {
          buffer: consumeTempAssembledFile(tokenPayload.fileKey),
          originalname: tokenPayload.originalName || 'receipt.jpg',
          mimetype: tokenPayload.mimeType || 'image/jpeg',
        };
      } catch (tokErr) {
        res.status(400).json({
          error:
            tokErr instanceof Error
              ? tokErr.message
              : 'انتهت صلاحية ملف إثبات الدفع. يرجى المحاولة مرة أخرى.',
        });
        return;
      }
    }

    const sourceType =
      req.body?.sourceType === 'EXISTING_RESEARCH' ? 'EXISTING_RESEARCH' : 'UPLOADED_FILE';
    const rawSlideCount = Number.parseInt(String(req.body?.slideCount ?? '12'), 10);
    if (!Number.isInteger(rawSlideCount) || rawSlideCount < 11 || rawSlideCount > 15) {
      res.status(400).json({ error: 'يرجى اختيار عدد شرائح الباوربوينت من 11 إلى 15 شريحة.' });
      return;
    }

    const paymentAmountEgp = computeStandalonePptxAmountEgp(rawSlideCount);
    const paymentMethod = req.body?.paymentMethod;
    if (paymentMethod !== 'VODAFONE_CASH' && paymentMethod !== 'INSTAPAY') {
      res.status(400).json({ error: 'يرجى اختيار وسيلة الدفع (فودافون كاش أو إنستا باي).' });
      return;
    }

    const senderPhoneCheck = validateRequiredSenderPhone(
      req.body?.sender_phone ?? req.body?.senderPhone
    );
    if (!senderPhoneCheck.ok || !senderPhoneCheck.phone) {
      res.status(400).json({ error: senderPhoneCheck.error });
      return;
    }
    const senderPhone = senderPhoneCheck.phone;

    const studentName =
      typeof req.body?.studentName === 'string' && req.body.studentName.trim().length >= 3
        ? req.body.studentName.trim().slice(0, 120)
        : req.user.fullName;

    let subject =
      typeof req.body?.subject === 'string' ? req.body.subject.trim().slice(0, 120) : '';
    let title =
      typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 260) : '';
    let sourceRequestId: number | null = null;
    let sourceOriginalName: string | null = null;
    let sourceFilename: string | null = null;
    let sourceText = '';

    const db = getDb();
    let existingReq: DbResearchRequest | undefined;

    if (sourceType === 'EXISTING_RESEARCH') {
      const reqId = Number.parseInt(String(req.body?.sourceRequestId ?? '0'), 10);
      if (!Number.isInteger(reqId) || reqId <= 0) {
        res.status(400).json({ error: 'يرجى اختيار البحث المكتمل المراد تحويله لباوربوينت.' });
        return;
      }
      existingReq = db
        .prepare('SELECT * FROM research_requests WHERE id = ?')
        .get(reqId) as DbResearchRequest | undefined;
      if (
        !existingReq ||
        (req.user.role !== 'ADMIN' && existingReq.user_id !== req.user.id)
      ) {
        res.status(404).json({ error: 'البحث المختار غير موجود أو غير مصرح به.' });
        return;
      }
      if (existingReq.status !== 'COMPLETED') {
        res.status(400).json({ error: 'يمكن تحويل الأبحاث المكتملة فقط إلى عرض باوربوينت.' });
        return;
      }
      sourceRequestId = existingReq.id;
      subject = subject || existingReq.subject;
      title = title || existingReq.research_title;
      const parsedPaper = parseCompleteResearchPaper(existingReq.research_content_json);
      if (parsedPaper) {
        sourceText = buildSourceSummaryFromPaper(parsedPaper);
      } else {
        sourceText = `المادة: ${subject}\nعنوان البحث: ${title}\nالطالب: ${existingReq.student_name}`;
      }
    } else {
      if (!docInput) {
        res.status(400).json({ error: 'يرجى رفع ملف البحث (PDF أو DOCX أو TXT) أولاً.' });
        return;
      }
      if (subject.length < 2 || title.length < 4) {
        res.status(400).json({ error: 'يرجى كتابة اسم المادة وعنوان البحث للعرض التقديمي.' });
        return;
      }
      sourceOriginalName = docInput.originalname.slice(0, 140);
      const docExt = path.extname(docInput.originalname || '').toLowerCase();
      const docMime = (docInput.mimetype || '').toLowerCase().trim();
      const hasPdfHeader = docInput.buffer.subarray(0, 32).toString('latin1').includes('%PDF-');
      const isPdfSource =
        docExt === '.pdf' ||
        docMime === 'application/pdf' ||
        docMime === 'application/x-pdf' ||
        (docExt !== '.docx' && docExt !== '.txt' && hasPdfHeader);

      if (isPdfSource) {
        if (!hasPdfHeader) {
          res.status(400).json({
            error: 'الملف المرفوع ليس ملف PDF صالحاً أو قد يكون تالفاً.',
          });
          return;
        }
        // Save uploaded PDF immediately and extract its text asynchronously during slide generation
        // so submission returns immediately without hitting proxy gateway timeouts.
        const savedSource = savePptxSourceDocument(docInput.buffer, docInput.originalname);
        sourceFilename = savedSource.filename;
        sourceText = '';
      } else {
        try {
          sourceText = await extractTextFromUploadedDocument(
            docInput.buffer,
            docInput.originalname,
            docInput.mimetype
          );
        } catch (extractErr) {
          res.status(400).json({
            error:
              extractErr instanceof Error
                ? extractErr.message
                : 'تعذر قراءة محتوى ملف البحث المرفوع.',
          });
          return;
        }
      }
    }

    const receiptToken =
      typeof req.body?.receiptToken === 'string' ? req.body.receiptToken.trim() : '';
    const verifiedReceipt = receiptToken
      ? getVerifiedReceiptForUser(receiptToken, req.user.id)
      : null;

    if (!proofInput && !verifiedReceipt) {
      res.status(400).json({
        error: `يجب إرفاق إيصال دفع مبلغ ${paymentAmountEgp} جنيه مصري لإرسال طلب الباوربوينت.`,
      });
      return;
    }

    let savedProof: { filename: string; mimeType: string; originalName: string };
    let proofBufferForAi: Buffer;
    try {
      if (proofInput) {
        savedProof = saveValidatedProofBuffer(proofInput.buffer, proofInput.originalname);
        proofBufferForAi = proofInput.buffer;
      } else if (
        verifiedReceipt &&
        fs.existsSync(resolveSafeProofPath(verifiedReceipt.proof_filename))
      ) {
        savedProof = {
          filename: verifiedReceipt.proof_filename,
          mimeType: verifiedReceipt.proof_mime_type,
          originalName: verifiedReceipt.proof_original_name,
        };
        proofBufferForAi = fs.readFileSync(resolveSafeProofPath(verifiedReceipt.proof_filename));
      } else {
        throw new Error('لم يتم العثور على ملف إثبات الدفع.');
      }
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'تعذر التحقق من إيصال الدفع.',
      });
      return;
    }

    const expectedRecipientDigits =
      paymentMethod === 'VODAFONE_CASH'
        ? settings.VODAFONE_CASH_NUMBER
        : settings.INSTAPAY_HANDLE;
    const aiCheck = await inspectPaymentReceiptWithAi({
      fileBuffer: proofBufferForAi,
      mimeType: savedProof.mimeType,
      expectedAmountEgp: paymentAmountEgp,
      paymentMethod,
      expectedRecipientDigits,
      fastMode: true,
      maxTimeoutMs: 7_500,
    });

    if (aiCheck.transactionId) {
      const dupCheck = checkDuplicateTransactionId(db, aiCheck.transactionId);
      if (dupCheck.isDuplicate) {
        if (proofInput) {
          try {
            const p = resolveSafeProofPath(savedProof.filename);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // ignore cleanup failure
          }
        }
        res.status(409).json({
          error: `تم استخدام رقم العملية المرجعي (${aiCheck.transactionId}) في طلب سابق (${dupCheck.existingOrderRef || 'مسجل'}). يرجى رفع إيصال تحويل جديد.`,
        });
        return;
      }
    }

    const pptxStudySystem =
      req.body?.studySystem === 'LANGUAGES'
        ? 'LANGUAGES'
        : req.body?.studySystem === 'ARABIC'
          ? 'ARABIC'
          : undefined;
    const pptxLangSpec = resolveResearchLanguageSpec(subject, {
      studySystem: pptxStudySystem,
      trackLabel: existingReq?.track_label,
      schoolName: existingReq?.school_name,
    });
    const pptxLanguage: 'AR' | 'EN' | 'FR' | 'DE' =
      pptxLangSpec.code === 'AR' || pptxLangSpec.code === 'FR' || pptxLangSpec.code === 'DE'
        ? pptxLangSpec.code
        : 'EN';

    const inputReceiptUrl = sanitizeCloudUrl(req.body?.receiptUrl);
    const tx = db.transaction(() => {
      const tempCode = `TMP-PPT-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const insertInfo = db
        .prepare(
          `INSERT INTO pptx_orders (
            order_code, user_id, source_type, source_request_id, source_original_name, source_filename,
            extracted_text, title, subject, language, slide_count,
            payment_method, payment_amount_egp, proof_filename, proof_original_name,
            proof_mime_type, sender_phone, receipt_url, receipt_verification_status,
            receipt_verification_json, receipt_tx_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT_REVIEW')`
        )
        .run(
          tempCode,
          req.user!.id,
          sourceType,
          sourceRequestId,
          sourceOriginalName,
          sourceFilename,
          sourceText,
          title,
          subject,
          pptxLanguage,
          rawSlideCount,
          paymentMethod,
          paymentAmountEgp,
          savedProof.filename,
          savedProof.originalName,
          savedProof.mimeType,
          senderPhone,
          inputReceiptUrl,
          aiCheck.verdict,
          JSON.stringify(aiCheck),
          aiCheck.transactionId
        );

      const newId = Number(insertInfo.lastInsertRowid);
      const pptxCode = allocateUniquePptxCode(db, newId);
      db.prepare('UPDATE pptx_orders SET order_code = ? WHERE id = ?').run(pptxCode, newId);
      if (aiCheck.transactionId) {
        recordUsedTransactionId(db, aiCheck.transactionId, 'PPTX', pptxCode, req.user!.id);
      }
      return db
        .prepare(
          `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
           FROM pptx_orders o
           LEFT JOIN users u ON u.id = o.user_id
           WHERE o.id = ?`
        )
        .get(newId) as DbPptxOrder & { owner_phone?: string; owner_name?: string };
    });

    const created = tx();
    const serialized = serializePptxOrderRow(created, req.user.id, false);
    if (!serialized.studentName || serialized.studentName === 'طالب') {
      serialized.studentName = studentName || req.user.fullName;
    }
    res.status(201).json({
      pptxOrder: serialized,
    });

    if (aiCheck.verdict === 'PENDING') {
      scheduleBackgroundReceiptInspection({
        orderKind: 'PPTX',
        orderId: created.id,
        orderCode: created.order_code,
        userId: req.user.id,
        fileBuffer: proofBufferForAi,
        mimeType: savedProof.mimeType,
        expectedAmountEgp: paymentAmountEgp,
        paymentMethod,
        expectedRecipientDigits,
      });
    }
  } catch (err) {
    console.error('[POST /api/requests/pptx] Unhandled error:', err);
    if (!res.headersSent) {
      res.status(500).json({
        error:
          err instanceof Error && err.message
            ? err.message
            : 'حدث خطأ أثناء معالجة طلب الباوربوينت. يرجى المحاولة مرة أخرى.',
      });
    }
  }
}

router.post('/pptx', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.is('multipart/form-data')) {
    pptxOrderUpload.fields([
      { name: 'proof', maxCount: 1 },
      { name: 'document', maxCount: 1 },
    ])(req, res, async (uploadErr) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ error: 'حجم الملف المرفوع يتجاوز الحد الأقصى المسموح به (15 ميجابايت).' });
          return;
        }
        res.status(400).json({
          error: uploadErr instanceof Error ? uploadErr.message : 'حدث خطأ أثناء رفع الملفات.',
        });
        return;
      }
      const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      await handlePptxSubmission(req, res, filesMap.proof?.[0], filesMap.document?.[0]);
    });
    return;
  }

  void handlePptxSubmission(req, res, undefined, undefined);
});

router.post('/pptx/:id/download-ticket', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف طلب الباوربوينت غير صالح.' });
    return;
  }
  const db = getDb();
  const row = db.prepare('SELECT * FROM pptx_orders WHERE id = ?').get(id) as DbPptxOrder | undefined;
  if (!row) {
    res.status(404).json({ error: 'طلب الباوربوينت غير موجود.' });
    return;
  }
  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا العرض التقديمي.' });
    return;
  }
  if (row.status !== 'COMPLETED') {
    res.status(403).json({ error: 'العرض التقديمي لم يكتمل بعد.' });
    return;
  }
  const cloudUrl = sanitizeCloudUrl(row.pptx_url);
  let hasDisk = false;
  if (row.pptx_filename) {
    try {
      hasDisk = fs.existsSync(resolveSafePptxPath(row.pptx_filename));
    } catch {
      hasDisk = false;
    }
  }
  if (!hasDisk && cloudUrl) {
    res.json({
      ticket: '',
      downloadUrl: cloudUrl,
      cloudUrl,
      filename: `${row.order_code}-${row.subject}.pptx`,
    });
    return;
  }
  if (!hasDisk) {
    res.status(404).json({ error: 'ملف العرض التقديمي غير متاح على الخادم حالياً.' });
    return;
  }
  const ticket = signPptxDownloadTicket(req.user!.id, row.id, 'standalone');
  res.json({
    ticket,
    downloadUrl: `/api/requests/pptx/${row.id}/pptx?ticket=${encodeURIComponent(ticket)}`,
    filename: `${row.order_code}-${row.subject}.pptx`,
  });
});

router.get('/pptx/:id/pptx', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }
  let authUser: AuthenticatedRequest['user'] | null = null;
  const authHeader = req.headers.authorization;
  const ticketQuery = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const payload = verifyAuthToken(authHeader.slice('Bearer '.length).trim());
      authUser = findAuthUserById(payload.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة.' });
      return;
    }
  } else if (ticketQuery) {
    try {
      const ticket = verifyPptxDownloadTicket(ticketQuery);
      if (ticket.targetKind !== 'standalone' || ticket.targetId !== id) {
        res.status(403).json({ error: 'رابط التحميل غير مخصص لهذا العرض.' });
        return;
      }
      authUser = findAuthUserById(ticket.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية رابط التحميل.' });
      return;
    }
  } else {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }

  if (!authUser) {
    res.status(401).json({ error: 'الحساب غير موجود.' });
    return;
  }

  const db = getDb();
  const row = db.prepare('SELECT * FROM pptx_orders WHERE id = ?').get(id) as DbPptxOrder | undefined;
  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (authUser.role !== 'ADMIN' && row.user_id !== authUser.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا الملف.' });
    return;
  }
  if (row.status !== 'COMPLETED') {
    res.status(403).json({ error: 'العرض التقديمي قيد التجهيز.' });
    return;
  }

  try {
    const filePath = row.pptx_filename ? resolveSafePptxPath(row.pptx_filename) : '';
    if (!filePath || !fs.existsSync(filePath)) {
      const cloudUrl = sanitizeCloudUrl(row.pptx_url);
      if (cloudUrl) {
        res.redirect(302, cloudUrl);
        return;
      }
      res.status(404).json({ error: 'ملف الباوربوينت غير متاح حالياً.' });
      return;
    }
    const cleanName = `${row.subject} - ${row.title}`
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
    const downloadName = `${cleanName || row.order_code}.pptx`;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${row.order_code}.pptx"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    res.sendFile(filePath);
  } catch {
    res.status(500).json({ error: 'تعذر إرسال ملف الباوربوينت.' });
  }
});

router.get('/pptx/:id/proof', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }
  const db = getDb();
  const row = db.prepare('SELECT * FROM pptx_orders WHERE id = ?').get(id) as DbPptxOrder | undefined;
  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بعرض هذا الملف.' });
    return;
  }
  try {
    const filePath = resolveSafeProofPath(row.proof_filename);
    if (!fs.existsSync(filePath)) {
      const cloudUrl = sanitizeCloudUrl(row.receipt_url);
      if (cloudUrl) {
        res.redirect(302, cloudUrl);
        return;
      }
      res.status(404).json({ error: 'ملف إثبات الدفع غير موجود.' });
      return;
    }
    res.setHeader('Content-Type', row.proof_mime_type);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="proof"; filename*=UTF-8''${encodeURIComponent(row.proof_original_name)}`
    );
    fs.createReadStream(filePath).pipe(res);
  } catch {
    res.status(400).json({ error: 'تعذر الوصول إلى ملف إثبات الدفع.' });
  }
});

router.patch(
  '/packages/:id/metadata',
  requireAuth,
  (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الباكدج غير صالح.' });
      return;
    }

    const db = getDb();
    const pkg = db
      .prepare('SELECT * FROM research_packages WHERE id = ?')
      .get(id) as DbResearchPackage | undefined;

    if (!pkg) {
      res.status(404).json({ error: 'طلب الباكدج غير موجود.' });
      return;
    }

    if (req.user!.role !== 'ADMIN' && pkg.user_id !== req.user!.id) {
      res.status(403).json({ error: 'غير مصرح لك بتعديل بيانات هذا الباكدج.' });
      return;
    }

    if (pkg.status === 'REJECTED') {
      res.status(400).json({ error: 'لا يمكن تعديل بيانات باكدج مرفوض.' });
      return;
    }

    const nextTeamName =
      typeof req.body?.teamName === 'string'
        ? req.body.teamName.trim().slice(0, 120) || null
        : pkg.team_name ?? null;
    const nextSupervisorName =
      typeof req.body?.supervisorName === 'string'
        ? req.body.supervisorName.trim().slice(0, 120) || null
        : pkg.supervisor_name ?? null;

    const children = db
      .prepare('SELECT * FROM research_requests WHERE package_id = ? ORDER BY id ASC')
      .all(id) as DbResearchRequest[];

    const filesToUnlink: string[] = [];
    let needsPdfUpgrade = false;

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE research_packages
         SET team_name = ?,
             supervisor_name = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextTeamName, nextSupervisorName, id);

      for (const child of children) {
        if (child.status === 'REJECTED') continue;
        const parsedPaper = parseCompleteResearchPaper(child.research_content_json);
        let updatedJson = child.research_content_json;
        if (parsedPaper && typeof req.body?.teamName === 'string' && parsedPaper.ministryMeta) {
          parsedPaper.ministryMeta.teamName = nextTeamName || '';
          updatedJson = JSON.stringify(parsedPaper);
        }

        let nextPdfFilename = child.pdf_filename;
        if (
          child.status === 'COMPLETED' &&
          parsedPaper !== null &&
          (!child.pdf_filename || !child.pdf_filename.startsWith('manual_'))
        ) {
          if (child.pdf_filename) {
            filesToUnlink.push(child.pdf_filename);
          }
          nextPdfFilename = null;
          needsPdfUpgrade = true;
        }

        db.prepare(
          `UPDATE research_requests
           SET team_name = ?,
               supervisor_name = ?,
               research_content_json = ?,
               pdf_filename = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextTeamName, nextSupervisorName, updatedJson, nextPdfFilename, child.id);
      }
    });

    tx();

    for (const filename of filesToUnlink) {
      try {
        const p = resolveSafePdfPath(filename);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore disk cleanup failure
      }
    }

    if (needsPdfUpgrade) {
      void upgradeCompletedPdfsInBackground();
    }

    const updatedPkg = db
      .prepare('SELECT * FROM research_packages WHERE id = ?')
      .get(id) as DbResearchPackage;
    const updatedChildren = db
      .prepare('SELECT * FROM research_requests WHERE package_id = ? ORDER BY id ASC')
      .all(id) as DbResearchRequest[];

    res.json({
      package: serializePackageRow(
        updatedPkg,
        updatedChildren,
        req.user!.id,
        req.user!.role === 'ADMIN'
      ),
    });
  }
);

router.patch(
  '/:id/metadata',
  requireAuth,
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الطلب غير صالح.' });
      return;
    }

    const db = getDb();
    const row = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(id) as DbResearchRequest | undefined;

    if (!row) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }

    if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
      res.status(403).json({ error: 'غير مصرح لك بتعديل بيانات هذا البحث.' });
      return;
    }

    if (row.status === 'REJECTED') {
      res.status(400).json({ error: 'لا يمكن تعديل بيانات بحث مرفوض.' });
      return;
    }

    const nextTeamName =
      typeof req.body?.teamName === 'string'
        ? req.body.teamName.trim().slice(0, 120) || null
        : row.team_name ?? null;
    const nextSupervisorName =
      typeof req.body?.supervisorName === 'string'
        ? req.body.supervisorName.trim().slice(0, 120) || null
        : row.supervisor_name ?? null;

    const parsedPaper = parseCompleteResearchPaper(row.research_content_json);
    if (
      row.status === 'COMPLETED' &&
      parsedPaper !== null &&
      (!row.pdf_filename || !row.pdf_filename.startsWith('manual_'))
    ) {
      try {
        if (typeof req.body?.teamName === 'string' && parsedPaper.ministryMeta) {
          parsedPaper.ministryMeta.teamName = nextTeamName || '';
        }

        await renderAndPersistPdfForRow(row, parsedPaper, {
          teamName: nextTeamName,
          supervisorName: nextSupervisorName,
          targetPagesOverride:
            !isLegacyBrandedPdfFilename(row.pdf_filename) && row.page_count >= 20
              ? { minPages: row.page_count, maxPages: row.page_count }
              : undefined,
        });
      } catch (err) {
        console.error('[Metadata PDF Refresh Error]', err);
        res.status(500).json({ error: 'تعذر تحديث ملف PDF بالبيانات الجديدة.' });
        return;
      }
    } else {
      let updatedJson = row.research_content_json;
      if (parsedPaper && typeof req.body?.teamName === 'string' && parsedPaper.ministryMeta) {
        parsedPaper.ministryMeta.teamName = nextTeamName || '';
        updatedJson = JSON.stringify(parsedPaper);
      }
      db.prepare(
        `UPDATE research_requests
         SET team_name = ?,
             supervisor_name = ?,
             research_content_json = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextTeamName, nextSupervisorName, updatedJson, id);
    }

    const updatedRow = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(id) as DbResearchRequest;

    res.json({
      request: serializeRequestRow(
        updatedRow,
        req.user!.id,
        req.user!.role === 'ADMIN'
      ),
    });
  }
);

router.get(
  '/packages/:id/proof',
  requireAuth,
  (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الباكدج غير صالح.' });
      return;
    }

    const db = getDb();
    const pkg = db
      .prepare('SELECT * FROM research_packages WHERE id = ?')
      .get(id) as DbResearchPackage | undefined;

    if (!pkg) {
      res.status(404).json({ error: 'طلب الباكدج غير موجود.' });
      return;
    }

    if (req.user!.role !== 'ADMIN' && pkg.user_id !== req.user!.id) {
      res.status(403).json({ error: 'غير مصرح لك بعرض هذا الملف.' });
      return;
    }

    try {
      const filePath = resolveSafeProofPath(pkg.proof_filename);
      if (!fs.existsSync(filePath)) {
        const cloudReceiptUrl = sanitizeCloudUrl(pkg.receipt_url);
        if (cloudReceiptUrl) {
          res.redirect(302, cloudReceiptUrl);
          return;
        }
        res.status(404).json({ error: 'ملف إثبات الدفع غير موجود على الخادم.' });
        return;
      }

      res.setHeader('Content-Type', pkg.proof_mime_type);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="proof"; filename*=UTF-8''${encodeURIComponent(pkg.proof_original_name)}`
      );
      fs.createReadStream(filePath).pipe(res);
    } catch {
      const cloudReceiptUrl = sanitizeCloudUrl(pkg.receipt_url);
      if (cloudReceiptUrl) {
        res.redirect(302, cloudReceiptUrl);
        return;
      }
      res.status(400).json({ error: 'تعذر الوصول إلى ملف إثبات الدفع.' });
    }
  }
);

router.get('/:id/proof', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بعرض هذا الملف.' });
    return;
  }

  try {
    const filePath = resolveSafeProofPath(row.proof_filename);
    if (!fs.existsSync(filePath)) {
      const cloudReceiptUrl = sanitizeCloudUrl(row.receipt_url);
      if (cloudReceiptUrl) {
        res.redirect(302, cloudReceiptUrl);
        return;
      }
      res.status(404).json({ error: 'ملف إثبات الدفع غير موجود على الخادم.' });
      return;
    }

    res.setHeader('Content-Type', row.proof_mime_type);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="proof"; filename*=UTF-8''${encodeURIComponent(row.proof_original_name)}`
    );
    fs.createReadStream(filePath).pipe(res);
  } catch {
    const cloudReceiptUrl = sanitizeCloudUrl(row.receipt_url);
    if (cloudReceiptUrl) {
      res.redirect(302, cloudReceiptUrl);
      return;
    }
    res.status(400).json({ error: 'تعذر الوصول إلى ملف إثبات الدفع.' });
  }
});

router.post('/:id/download-ticket', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا البحث.' });
    return;
  }

  if (row.status !== 'COMPLETED') {
    res.status(403).json({
      error: 'لا يمكن تحميل البحث قبل اعتماد الدفع واكتمال إعداد ملف PDF.',
    });
    return;
  }

  try {
    let activeFilename = row.pdf_filename;
    let filePath = activeFilename ? resolveSafePdfPath(activeFilename) : '';
    if (!activeFilename || !filePath || !fs.existsSync(filePath)) {
      const diskMatch = findExistingPdfFilenameOnDiskByRef(row.reference_code);
      if (diskMatch) {
        activeFilename = diskMatch;
        filePath = resolveSafePdfPath(diskMatch);
        db.prepare(`UPDATE research_requests SET pdf_filename = ? WHERE id = ?`).run(
          diskMatch,
          row.id
        );
      }
    }

    const archivedAvailable =
      Boolean(activeFilename && filePath && !fs.existsSync(filePath) && hasArchivedPdf(activeFilename));
    const paperIfAvailable = resolveSavedPaperForRow(db, row);
    const cloudPdfUrl = sanitizeCloudUrl(row.pdf_url);
    const downloadName = buildOrganizedPdfFilename(row);

    if (cloudPdfUrl && !archivedAvailable && (!activeFilename || !fs.existsSync(filePath))) {
      const reachable = await isCloudPdfUrlReachable(cloudPdfUrl);
      if (reachable) {
        res.json({
          ticket: '',
          downloadUrl: cloudPdfUrl,
          cloudUrl: cloudPdfUrl,
          filename: downloadName,
          hasSavedContent: Boolean(paperIfAvailable),
        });
        return;
      }
    }

    const needsCleanRender =
      !archivedAvailable &&
      (!activeFilename ||
        !fs.existsSync(filePath) ||
        (isLegacyBrandedPdfFilename(activeFilename) && paperIfAvailable !== null));

    if (needsCleanRender) {
      if (paperIfAvailable) {
        const renderedResult = await renderAndPersistPdfForRow(row, paperIfAvailable);
        activeFilename = renderedResult.pdfFilename;
        filePath = renderedResult.filePath;
      } else if (cloudPdfUrl) {
        res.json({
          ticket: '',
          downloadUrl: cloudPdfUrl,
          cloudUrl: cloudPdfUrl,
          filename: downloadName,
          hasSavedContent: false,
        });
        return;
      } else {
        res.status(404).json({
          error: 'ملف PDF غير متاح على الخادم حالياً (قد يكون من سجل مستعاد). يرجى التواصل مع الإدارة لإعادة بنائه من السحابة مجاناً.',
        });
        return;
      }
    }

    if (!archivedAvailable && (!filePath || !fs.existsSync(filePath))) {
      if (cloudPdfUrl) {
        res.json({
          ticket: '',
          downloadUrl: cloudPdfUrl,
          cloudUrl: cloudPdfUrl,
          filename: downloadName,
          hasSavedContent: Boolean(paperIfAvailable),
        });
        return;
      }
      res.status(404).json({ error: 'ملف PDF غير موجود على الخادم.' });
      return;
    }

    const ticket = signPdfDownloadTicket(req.user!.id, row.id);
    res.json({
      ticket,
      downloadUrl: `/api/requests/${row.id}/pdf?ticket=${encodeURIComponent(ticket)}`,
      ...(cloudPdfUrl ? { cloudUrl: cloudPdfUrl } : {}),
      filename: downloadName,
      hasSavedContent: Boolean(paperIfAvailable),
    });
  } catch (err) {
    console.error('[PDF Prepare Error]', err);
    res.status(500).json({ error: 'تعذر تجهيز ملف PDF للتحميل.' });
  }
});

router.post('/:id/rebuild-pdf', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا البحث.' });
    return;
  }

  if (row.status !== 'COMPLETED') {
    res.status(403).json({
      error: 'لا يمكن تحميل البحث قبل اعتماد الدفع واكتمال إعداد ملف PDF.',
    });
    return;
  }

  try {
    const downloadName = buildOrganizedPdfFilename(row);
    const cloudPdfUrl = sanitizeCloudUrl(row.pdf_url);

    // 1. Direct reachable cloud PDF link
    if (cloudPdfUrl && (await isCloudPdfUrlReachable(cloudPdfUrl))) {
      res.json({
        ticket: '',
        downloadUrl: cloudPdfUrl,
        cloudUrl: cloudPdfUrl,
        filename: downloadName,
        hasSavedContent: Boolean(resolveSavedPaperForRow(db, row)),
      });
      return;
    }

    // 2. Existing file on disk or archive
    let activeFilename = row.pdf_filename;
    let filePath = activeFilename ? resolveSafePdfPath(activeFilename) : '';
    if (!activeFilename || !filePath || !fs.existsSync(filePath)) {
      const diskMatch = findExistingPdfFilenameOnDiskByRef(row.reference_code);
      if (diskMatch) {
        activeFilename = diskMatch;
        filePath = resolveSafePdfPath(diskMatch);
        db.prepare(`UPDATE research_requests SET pdf_filename = ? WHERE id = ?`).run(
          diskMatch,
          row.id
        );
      }
    }

    const archivedAvailable =
      Boolean(activeFilename && filePath && !fs.existsSync(filePath) && hasArchivedPdf(activeFilename));

    if (archivedAvailable || (activeFilename && filePath && fs.existsSync(filePath))) {
      const ticket = signPdfDownloadTicket(req.user!.id, row.id);
      res.json({
        ticket,
        downloadUrl: `/api/requests/${row.id}/pdf?ticket=${encodeURIComponent(ticket)}`,
        ...(cloudPdfUrl ? { cloudUrl: cloudPdfUrl } : {}),
        filename: downloadName,
        hasSavedContent: Boolean(resolveSavedPaperForRow(db, row)),
      });
      return;
    }

    // 3. Saved paper JSON (DB / bundled seed / verified body payload) -> rebuild zero-cost
    let candidatePaper = resolveSavedPaperForRow(db, row);
    if (!candidatePaper && req.body?.paper) {
      const rawBodyPaper =
        typeof req.body.paper === 'string'
          ? req.body.paper
          : JSON.stringify(req.body.paper);
      const parsedBodyPaper = parseCompleteResearchPaper(rawBodyPaper);
      if (parsedBodyPaper) {
        candidatePaper = parsedBodyPaper;
        db.prepare(
          `UPDATE research_requests
           SET research_content_json = COALESCE(NULLIF(TRIM(research_content_json), ''), ?),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(JSON.stringify(parsedBodyPaper), row.id);
      }
    }

    if (!candidatePaper) {
      res.status(404).json({
        error:
          'لا يوجد محتوى بحثي محفوظ أو رابط سحابي متاح لهذا الطلب على الخادم حالياً. يرجى التواصل مع الإدارة لإعادة بنائه من السحابة مجاناً.',
      });
      return;
    }

    await renderAndPersistPdfForRow(row, candidatePaper);
    const ticket = signPdfDownloadTicket(req.user!.id, row.id);
    res.json({
      ticket,
      downloadUrl: `/api/requests/${row.id}/pdf?ticket=${encodeURIComponent(ticket)}`,
      ...(cloudPdfUrl ? { cloudUrl: cloudPdfUrl } : {}),
      filename: downloadName,
      hasSavedContent: true,
    });
  } catch (err) {
    console.error('[Student Rebuild PDF Error]', err);
    res.status(500).json({ error: 'تعذر إعادة بناء ملف PDF على الخادم.' });
  }
});

router.get('/:id/paper-content', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بالوصول إلى محتوى هذا البحث.' });
    return;
  }

  if (row.status !== 'COMPLETED') {
    res.status(403).json({ error: 'هذا البحث غير مكتمل بعد.' });
    return;
  }

  const paper = resolveSavedPaperForRow(db, row);
  if (!paper) {
    res.status(404).json({
      error: 'المحتوى النصي الكامل لهذا البحث غير محفوظ محلياً حالياً.',
    });
    return;
  }

  res.json({
    request: serializeRequestRow(row, req.user!.id, false),
    paper,
    filename: buildOrganizedPdfFilename(row),
  });
});

router.get('/:id/pdf', async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  // Authenticate either via Authorization Bearer token OR via signed scoped ?ticket=...
  let authUser: AuthenticatedRequest['user'] | null = null;
  const authHeader = req.headers.authorization;
  const ticketQuery =
    typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    try {
      const payload = verifyAuthToken(token);
      authUser = findAuthUserById(payload.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول.' });
      return;
    }
  } else if (ticketQuery) {
    try {
      const ticket = verifyPdfDownloadTicket(ticketQuery);
      if (ticket.requestId !== id) {
        res.status(403).json({ error: 'رابط التحميل غير مخصص لهذا البحث.' });
        return;
      }
      authUser = findAuthUserById(ticket.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية رابط التحميل. يرجى تحديث الصفحة والمحاولة مجدداً.' });
      return;
    }
  } else {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً للمتابعة.' });
    return;
  }

  if (!authUser) {
    res.status(401).json({ error: 'الحساب غير موجود أو انتهت صلاحية الجلسة.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (authUser.role !== 'ADMIN' && row.user_id !== authUser.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا البحث.' });
    return;
  }

  if (row.status !== 'COMPLETED') {
    res.status(403).json({
      error: 'لا يمكن تحميل البحث قبل اعتماد الدفع واكتمال إعداد ملف PDF.',
    });
    return;
  }

  try {
    let activeFilename = row.pdf_filename;
    let filePath = activeFilename ? resolveSafePdfPath(activeFilename) : '';
    if (!activeFilename || !filePath || !fs.existsSync(filePath)) {
      const diskMatch = findExistingPdfFilenameOnDiskByRef(row.reference_code);
      if (diskMatch) {
        activeFilename = diskMatch;
        filePath = resolveSafePdfPath(diskMatch);
        db.prepare(`UPDATE research_requests SET pdf_filename = ? WHERE id = ?`).run(
          diskMatch,
          row.id
        );
      }
    }

    let archivedBuffer: Buffer | null = null;
    if (activeFilename && filePath && !fs.existsSync(filePath)) {
      archivedBuffer = restoreArchivedPdfBuffer(activeFilename);
    }
    const paperIfAvailable = resolveSavedPaperForRow(db, row);
    const cloudPdfUrl = sanitizeCloudUrl(row.pdf_url);
    if (cloudPdfUrl && !archivedBuffer && (!activeFilename || !filePath || !fs.existsSync(filePath))) {
      if (await isCloudPdfUrlReachable(cloudPdfUrl)) {
        res.redirect(302, cloudPdfUrl);
        return;
      }
    }

    const needsCleanRender =
      !archivedBuffer &&
      (!activeFilename ||
        !fs.existsSync(filePath) ||
        (isLegacyBrandedPdfFilename(activeFilename) && paperIfAvailable !== null));

    if (needsCleanRender) {
      if (paperIfAvailable) {
        const renderedResult = await renderAndPersistPdfForRow(row, paperIfAvailable);
        activeFilename = renderedResult.pdfFilename;
        filePath = renderedResult.filePath;
      }
    }

    if (!archivedBuffer && (!activeFilename || !filePath || !fs.existsSync(filePath))) {
      if (cloudPdfUrl) {
        res.redirect(302, cloudPdfUrl);
        return;
      }
      res.status(404).json({
        error: 'ملف PDF غير متاح على الخادم حالياً (قد يكون من سجل مستعاد). يرجى التواصل مع الإدارة لإعادة توليده.',
      });
      return;
    }

    const asciiFilename = `research-${row.id}.pdf`;
    const downloadName = buildOrganizedPdfFilename(row);
    const isInline =
      req.query.inline === '1' || req.query.inline === 'true';
    const dispositionType = isInline ? 'inline' : 'attachment';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
    );
    if (archivedBuffer) {
      res.send(archivedBuffer);
      return;
    }
    res.sendFile(filePath, (sendErr) => {
      if (sendErr && !res.headersSent) {
        console.error('[PDF Send Error]', sendErr);
        res.status(500).json({ error: 'تعذر إرسال ملف PDF.' });
      }
    });
  } catch (err) {
    console.error('[PDF Download Error]', err);
    res.status(500).json({ error: 'تعذر تحميل ملف البحث.' });
  }
});

router.post('/:id/pptx-download-ticket', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;
  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (req.user!.role !== 'ADMIN' && row.user_id !== req.user!.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا العرض.' });
    return;
  }
  if (row.status !== 'COMPLETED' || !row.pptx_filename || row.pptx_status !== 'COMPLETED') {
    const cloudPptx = sanitizeCloudUrl(row.pptx_url);
    if (cloudPptx) {
      res.json({
        ticket: '',
        downloadUrl: cloudPptx,
        cloudUrl: cloudPptx,
        filename: `${row.subject} - ${row.research_title}.pptx`,
      });
      return;
    }
    res.status(404).json({ error: 'ملف الباوربوينت المرفق غير جاهز للتحميل بعد.' });
    return;
  }
  const filePath = resolveSafePptxPath(row.pptx_filename);
  if (!fs.existsSync(filePath)) {
    const cloudPptx = sanitizeCloudUrl(row.pptx_url);
    if (cloudPptx) {
      res.json({
        ticket: '',
        downloadUrl: cloudPptx,
        cloudUrl: cloudPptx,
        filename: `${row.subject} - ${row.research_title}.pptx`,
      });
      return;
    }
    res.status(404).json({ error: 'ملف الباوربوينت غير موجود على الخادم حالياً.' });
    return;
  }
  const ticket = signPptxDownloadTicket(req.user!.id, row.id, 'companion');
  res.json({
    ticket,
    downloadUrl: `/api/requests/${row.id}/pptx?ticket=${encodeURIComponent(ticket)}`,
    filename: `${row.subject} - ${row.research_title}.pptx`,
  });
});

router.get('/:id/pptx', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }
  let authUser: AuthenticatedRequest['user'] | null = null;
  const authHeader = req.headers.authorization;
  const ticketQuery = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const payload = verifyAuthToken(authHeader.slice('Bearer '.length).trim());
      authUser = findAuthUserById(payload.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية الجلسة.' });
      return;
    }
  } else if (ticketQuery) {
    try {
      const ticket = verifyPptxDownloadTicket(ticketQuery);
      if (ticket.targetKind !== 'companion' || ticket.targetId !== id) {
        res.status(403).json({ error: 'رابط التحميل غير مخصص لهذا العرض.' });
        return;
      }
      authUser = findAuthUserById(ticket.userId);
    } catch {
      res.status(401).json({ error: 'انتهت صلاحية رابط التحميل.' });
      return;
    }
  } else {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً.' });
    return;
  }

  if (!authUser) {
    res.status(401).json({ error: 'الحساب غير موجود.' });
    return;
  }
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;
  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (authUser.role !== 'ADMIN' && row.user_id !== authUser.id) {
    res.status(403).json({ error: 'غير مصرح لك بتحميل هذا العرض.' });
    return;
  }
  const filePath = row.pptx_filename ? resolveSafePptxPath(row.pptx_filename) : '';
  if (!filePath || !fs.existsSync(filePath)) {
    const cloudPptx = sanitizeCloudUrl(row.pptx_url);
    if (cloudPptx) {
      res.redirect(302, cloudPptx);
      return;
    }
    res.status(404).json({ error: 'ملف الباوربوينت غير متاح حالياً.' });
    return;
  }
  const cleanName = `${row.subject} - ${row.research_title}`
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="research-${row.id}.pptx"; filename*=UTF-8''${encodeURIComponent(`${cleanName || row.reference_code}.pptx`)}`
  );
  res.sendFile(filePath);
});

router.get('/:id/stream', requireAuth, (req: AuthenticatedRequest, res) => {
  if (req.user!.role !== 'ADMIN') {
    res.status(403).json({ error: 'متابعة مراحل التوليد المباشرة متاحة لإدارة المنصة فقط.' });
    return;
  }

  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT id, user_id, status FROM research_requests WHERE id = ?')
    .get(id) as { id: number; user_id: number; status: string } | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (payload: unknown) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  if (row.status === 'GENERATING' && !isResearchGenerating(id)) {
    recoverOrphanedGeneratingJobs();
    const refreshed = db
      .prepare('SELECT status FROM research_requests WHERE id = ?')
      .get(id) as { status: string } | undefined;
    if (refreshed && refreshed.status !== 'GENERATING') {
      sendEvent({ done: true, requestId: id, status: refreshed.status });
      res.end();
      return;
    }
  }

  if (row.status !== 'GENERATING') {
    sendEvent({ done: true, requestId: id, status: row.status });
    res.end();
    return;
  }

  const initial = getLiveStreamState(id);
  if (initial) {
    sendEvent(initial);
  } else {
    sendEvent({
      requestId: id,
      stage: 'جاري تجهيز وكتابة البحث الآن...',
      previewText: '',
      progressPercent: 6,
      updatedAt: new Date().toISOString(),
    });
  }

  let closed = false;
  let unsubscribe = () => {};
  const keepaliveTimer = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 15000);

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(keepaliveTimer);
    unsubscribe();
    if (!res.writableEnded) {
      res.end();
    }
  };

  unsubscribe = subscribeLiveStream(id, (event) => {
    sendEvent(event);
    if ('done' in event && event.done) {
      cleanup();
    }
  });

  req.on('close', cleanup);
});

export default router;
