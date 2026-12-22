import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { isSpecializationSubject, settings } from '../../config/settings.ts';
import {
  calculateResearchAiCost,
  DEFAULT_RESEARCH_AI_MODEL,
  sanitizeResearchAiModel,
  type BatchUsageEntry,
  type ResearchAiModel,
} from '../../shared/aiPricing.ts';
import type {
  ActiveQueueJobSnapshot,
  ActiveQueueStatusSnapshot,
  ResearchBatchProgress,
  ResearchGenerationErrorTelemetry,
} from '../../src/types.ts';
import {
  getAiPricingSettings,
  getDb,
  type DbPptxOrder,
  type DbResearchRequest,
  type ParticipantRecord,
  type RequestStatus,
} from '../db.ts';
import {
  resolveSafePdfPath,
  resolveSafePptxSourcePath,
} from '../middleware/upload.ts';
import {
  AiBatchError,
  buildSourceSummaryFromPaper,
  classifyAiErrorTelemetry,
  computeFullPaperWordCount,
  extractTextFromUploadedDocument,
  formatAiErrorArabic,
  generateFullResearchPaper,
  generatePptxDeckStructureWithAi,
  getDailyQuotaExhaustedArabicMessage,
  isAllModelsDailyQuotaExhaustedRecent,
  sanitizeAndFixPaperSpellingZeroToken,
  upgradePaperToMinistryStandards,
  type AiUsageTelemetry,
  type GeneratedResearchPaper,
  type PartialResearchProgress,
} from './aiResearch.ts';
import { pruneCachedPdfFiles } from './pdfArchive.ts';
import { isLegacyBrandedPdfFilename, renderArabicResearchPdf } from './pdfGenerator.ts';
import { renderResearchPptxFile } from './pptxGenerator.ts';

function deriveStudySystemFromTrackLabel(
  trackLabel?: string | null
): 'ARABIC' | 'LANGUAGES' | undefined {
  const raw = String(trackLabel || '').trim();
  if (!raw) return undefined;
  if (raw.includes('لغات') || /languages/i.test(raw)) return 'LANGUAGES';
  if (raw.includes('عربي') || raw.includes('حكومي') || /arabic/i.test(raw)) return 'ARABIC';
  return undefined;
}

export interface EnqueueResearchOptions {
  skipSingleAutoRetry?: boolean;
  insidePackageQueue?: boolean;
  model?: ResearchAiModel;
  autoFallback?: boolean;
  forceFreshGenerate?: boolean;
}

interface QueuedJobEntry {
  requestId: number;
  options: EnqueueResearchOptions;
  resolve: () => void;
}

interface LiveJobMeta {
  referenceCode: string;
  studentName: string;
  subject: string;
  state: 'ACTIVE' | 'QUEUED';
  targetModel: ResearchAiModel;
  autoFallback: boolean;
  startedAtMs?: number;
}

export const BASE_CONCURRENCY = 3;
export const MAX_CONCURRENT_GENERATIONS = BASE_CONCURRENCY;
export const SEQUENTIAL_QUEUE_DELAY_MS = 0;
const ADAPTIVE_THROTTLE_DURATION_MS = 45_000;

const activeJobs = new Set<number>();
const queuedJobIds = new Set<number>();
const queuedJobsList: QueuedJobEntry[] = [];
const jobPromises = new Map<number, Promise<void>>();
const activePackageJobs = new Set<number>();
const activePptxJobs = new Set<number>();
const liveJobMetaMap = new Map<number, LiveJobMeta>();
const liveBatchProgressMap = new Map<number, ResearchBatchProgress>();

let effectiveConcurrency = BASE_CONCURRENCY;
let throttledUntilMs: number | null = null;
let throttleReason: string | null = null;
let throttleRestoreTimer: NodeJS.Timeout | null = null;
let queueDelayOverrideMs: number | null = null;

export function setSequentialQueueDelayMsForTest(ms: number | null): void {
  queueDelayOverrideMs = ms;
}

function refreshEffectiveConcurrency(): number {
  if (throttledUntilMs !== null && Date.now() >= throttledUntilMs) {
    effectiveConcurrency = BASE_CONCURRENCY;
    throttledUntilMs = null;
    throttleReason = null;
    if (throttleRestoreTimer) {
      clearTimeout(throttleRestoreTimer);
      throttleRestoreTimer = null;
    }
  }
  return effectiveConcurrency;
}

function notifyRateLimit429(model: ResearchAiModel, batchIndex: 1 | 2 | 3): void {
  const prev = refreshEffectiveConcurrency();
  if (prev >= 3) {
    effectiveConcurrency = 2;
  } else if (prev === 2) {
    effectiveConcurrency = 1;
  }
  throttledUntilMs = Date.now() + ADAPTIVE_THROTTLE_DURATION_MS;
  throttleReason = `تم خفض التوازي مؤقتاً إلى ${effectiveConcurrency}/${BASE_CONCURRENCY} بسبب ضغط الطلبات (429) على ${model} في الدفعة ${batchIndex}/3.`;

  if (throttleRestoreTimer) {
    clearTimeout(throttleRestoreTimer);
  }
  throttleRestoreTimer = setTimeout(() => {
    throttleRestoreTimer = null;
    effectiveConcurrency = BASE_CONCURRENCY;
    throttledUntilMs = null;
    throttleReason = null;
    pumpWorkerPool();
  }, ADAPTIVE_THROTTLE_DURATION_MS);
  if (typeof throttleRestoreTimer.unref === 'function') {
    throttleRestoreTimer.unref();
  }
}

export interface LiveGenerationStreamState {
  requestId: number;
  stage: string;
  previewText: string;
  progressPercent: number;
  updatedAt: string;
}

export type LiveGenerationStreamEvent =
  | LiveGenerationStreamState
  | { done: true; requestId: number; status: RequestStatus };

const liveStreamStates = new Map<number, LiveGenerationStreamState>();
const liveStreamEmitter = new EventEmitter();
liveStreamEmitter.setMaxListeners(1000);

export function getLiveStreamState(requestId: number): LiveGenerationStreamState | undefined {
  return liveStreamStates.get(requestId);
}

export function getLiveBatchProgress(requestId: number): ResearchBatchProgress | undefined {
  return liveBatchProgressMap.get(requestId);
}

export function getAdminQueueStatusSnapshot(): ActiveQueueStatusSnapshot {
  const currentConcurrency = refreshEffectiveConcurrency();
  const jobs: ActiveQueueJobSnapshot[] = [];

  for (const requestId of activeJobs) {
    const meta = liveJobMetaMap.get(requestId);
    const bp = liveBatchProgressMap.get(requestId);
    jobs.push({
      requestId,
      referenceCode: meta?.referenceCode || `#${requestId}`,
      studentName: meta?.studentName || '',
      subject: meta?.subject || '',
      state: 'ACTIVE',
      currentBatch: bp?.currentBatch ?? 1,
      completedBatches: bp?.completedBatches ?? [],
      currentModel: bp?.currentModel ?? meta?.targetModel ?? DEFAULT_RESEARCH_AI_MODEL,
      progressPercent: bp?.progressPercent ?? 5,
      elapsedSec:
        bp?.elapsedSec ??
        (meta?.startedAtMs ? Math.max(0, Math.round((Date.now() - meta.startedAtMs) / 1000)) : 0),
      receivedChars: bp?.receivedChars ?? 0,
      stage: bp?.stage || 'جاري المعالجة...',
      autoFallback: bp?.autoFallback ?? meta?.autoFallback ?? false,
    });
  }

  for (const queued of queuedJobsList) {
    const meta = liveJobMetaMap.get(queued.requestId);
    const bp = liveBatchProgressMap.get(queued.requestId);
    jobs.push({
      requestId: queued.requestId,
      referenceCode: meta?.referenceCode || `#${queued.requestId}`,
      studentName: meta?.studentName || '',
      subject: meta?.subject || '',
      state: 'QUEUED',
      currentBatch: bp?.currentBatch ?? 1,
      completedBatches: bp?.completedBatches ?? [],
      currentModel: bp?.currentModel ?? meta?.targetModel ?? DEFAULT_RESEARCH_AI_MODEL,
      progressPercent: bp?.progressPercent ?? 3,
      elapsedSec: 0,
      receivedChars: bp?.receivedChars ?? 0,
      stage: bp?.stage || 'في قائمة الانتظار — سيبدأ تلقائياً فور توفر خانة...',
      autoFallback: bp?.autoFallback ?? meta?.autoFallback ?? false,
    });
  }

  return {
    baseConcurrency: BASE_CONCURRENCY,
    effectiveConcurrency: currentConcurrency,
    throttledUntilMs,
    throttleReason,
    activeCount: activeJobs.size,
    queuedCount: queuedJobsList.length,
    jobs,
  };
}

export function subscribeLiveStream(
  requestId: number,
  listener: (event: LiveGenerationStreamEvent) => void
): () => void {
  const channel = `stream:${requestId}`;
  liveStreamEmitter.on(channel, listener);
  return () => {
    liveStreamEmitter.off(channel, listener);
  };
}

function publishLiveStreamProgress(
  requestId: number,
  stage: string,
  previewText: string,
  progressPercent: number
): void {
  const state: LiveGenerationStreamState = {
    requestId,
    stage,
    previewText,
    progressPercent,
    updatedAt: new Date().toISOString(),
  };
  liveStreamStates.set(requestId, state);
  liveStreamEmitter.emit(`stream:${requestId}`, state);
}

function clearLiveStreamState(requestId: number, finalStatus: RequestStatus): void {
  liveStreamStates.delete(requestId);
  liveBatchProgressMap.delete(requestId);
  liveJobMetaMap.delete(requestId);
  liveStreamEmitter.emit(`stream:${requestId}`, {
    done: true,
    requestId,
    status: finalStatus,
  });
}

export function chunkIdsIntoBatches(
  ids: number[],
  batchSize = BASE_CONCURRENCY
): number[][] {
  const cleanSize = Math.max(1, Math.min(BASE_CONCURRENCY, Math.floor(batchSize)));
  const uniqueIds = Array.from(new Set(ids.filter((id) => Number.isInteger(id) && id > 0)));
  const batches: number[][] = [];
  for (let i = 0; i < uniqueIds.length; i += cleanSize) {
    batches.push(uniqueIds.slice(i, i + cleanSize));
  }
  return batches;
}

/**
 * يعالج الأبحاث عبر طابور ديناميكي متوازٍ (حتى 3 أبحاث في نفس الوقت)
 * مع تخفيض التوازي مؤقتاً عند حدوث ضغط 429 والعودة تلقائياً إلى 3 عند زوال الضغط.
 */
export async function runResearchesInParallelBatches(
  requestIds: number[],
  options?: {
    batchSize?: number;
    skipSingleAutoRetry?: boolean;
    model?: ResearchAiModel;
    autoFallback?: boolean;
    forceFreshGenerate?: boolean;
  }
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(requestIds.filter((id) => Number.isInteger(id) && id > 0))
  );
  if (uniqueIds.length === 0) return;

  await Promise.all(
    uniqueIds.map((id) =>
      enqueueResearchGeneration(id, {
        skipSingleAutoRetry: options?.skipSingleAutoRetry ?? true,
        model: options?.model,
        autoFallback: options?.autoFallback,
        forceFreshGenerate: options?.forceFreshGenerate,
      })
    )
  );
}

export function isResearchGenerating(requestId: number): boolean {
  return activeJobs.has(requestId) || queuedJobIds.has(requestId);
}

export function isPackageGenerating(packageId: number): boolean {
  return activePackageJobs.has(packageId);
}

export function recoverOrphanedGeneratingJobs(): number {
  const db = getDb();
  const stuckRows = db
    .prepare(
      `SELECT id, package_id
       FROM research_requests
       WHERE status = 'GENERATING'
         AND updated_at <= datetime('now', '-15 seconds')`
    )
    .all() as { id: number; package_id: number | null }[];

  let recovered = 0;
  const affectedPackages = new Set<number>();

  const updateStmt = db.prepare(
    `UPDATE research_requests
     SET status = 'FAILED',
         generation_error = 'توقفت عملية التوليد السابقة — اضغط «إعادة التوليد» للمتابعة.',
         updated_at = datetime('now')
     WHERE id = ? AND status = 'GENERATING'`
  );

  for (const row of stuckRows) {
    if (isResearchGenerating(row.id)) {
      continue;
    }
    const info = updateStmt.run(row.id);
    if (info.changes > 0) {
      recovered += 1;
      if (row.package_id) {
        affectedPackages.add(row.package_id);
      }
    }
  }

  for (const pkgId of affectedPackages) {
    if (!isPackageGenerating(pkgId)) {
      syncParentPackageStatus(pkgId);
    }
  }

  return recovered;
}

export function syncParentPackageStatus(packageId: number): void {
  const db = getDb();
  const currentPkg = db
    .prepare('SELECT status FROM research_packages WHERE id = ?')
    .get(packageId) as { status: RequestStatus } | undefined;
  const children = db
    .prepare('SELECT status FROM research_requests WHERE package_id = ?')
    .all(packageId) as { status: RequestStatus }[];

  if (children.length === 0) {
    return;
  }

  let nextStatus: RequestStatus = 'PENDING_PAYMENT_REVIEW';
  if (children.some((c) => c.status === 'GENERATING')) {
    nextStatus = 'GENERATING';
  } else if (children.every((c) => c.status === 'COMPLETED')) {
    nextStatus = 'COMPLETED';
  } else if (children.some((c) => c.status === 'FAILED')) {
    nextStatus = 'FAILED';
  } else if (children.every((c) => c.status === 'REJECTED')) {
    nextStatus = 'REJECTED';
  }

  // Never downgrade an already-COMPLETED package or revert non-pending packages back to PENDING_PAYMENT_REVIEW
  if (currentPkg?.status === 'COMPLETED' && nextStatus !== 'GENERATING') {
    nextStatus = 'COMPLETED';
  } else if (
    nextStatus === 'PENDING_PAYMENT_REVIEW' &&
    currentPkg?.status &&
    currentPkg.status !== 'PENDING_PAYMENT_REVIEW' &&
    children.some((c) => c.status === 'COMPLETED' || c.status === 'REJECTED')
  ) {
    nextStatus = currentPkg.status;
  }

  if (nextStatus === 'COMPLETED') {
    db.prepare(
      `UPDATE research_packages
       SET status = 'COMPLETED',
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(packageId);

    const pkgRow = db
      .prepare(
        `SELECT id, user_id, promo_code, discount_amount_egp, payment_amount_egp, completed_at
         FROM research_packages
         WHERE id = ?`
      )
      .get(packageId) as
      | {
          id: number;
          user_id: number;
          promo_code: string | null;
          discount_amount_egp: number;
          payment_amount_egp: number;
          completed_at: string | null;
        }
      | undefined;

    if (pkgRow && pkgRow.promo_code && pkgRow.promo_code.trim()) {
      db.prepare(
        `INSERT OR IGNORE INTO promo_code_usages (
           promo_code, package_id, user_id, discount_amount_egp, payment_amount_egp, confirmed_at
         ) VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
      ).run(
        pkgRow.promo_code.trim().toUpperCase(),
        pkgRow.id,
        pkgRow.user_id,
        Number(pkgRow.discount_amount_egp) || 0,
        Number(pkgRow.payment_amount_egp) || 0,
        pkgRow.completed_at
      );
    }
  } else {
    db.prepare(
      `UPDATE research_packages
       SET status = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextStatus, packageId);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecoverableGenerationError(message: string): boolean {
  const lower = message.toLowerCase();
  if (
    lower.includes('402') ||
    lower.includes('403') ||
    lower.includes('404') ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('payment required') ||
    lower.includes('prepayment') ||
    lower.includes('credits are depleted') ||
    lower.includes('نفد رصيد') ||
    lower.includes('الدفع المسبق') ||
    lower.includes('ai.studio/projects') ||
    lower.includes('غير مضبوط') ||
    lower.includes('غير متاح حالياً') ||
    lower.includes('الحصة اليومية') ||
    lower.includes('الحصة المجانية اليومية') ||
    lower.includes('سقف الإنفاق الشهري') ||
    lower.includes('spending cap')
  ) {
    return false;
  }
  return true;
}

function parseStoredBatchUsages(rawJson: string | null | undefined): Map<1 | 2 | 3, BatchUsageEntry> {
  const map = new Map<1 | 2 | 3, BatchUsageEntry>();
  if (!rawJson) return map;
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return map;
    for (const entry of parsed) {
      if (
        entry &&
        (entry.batchIndex === 1 || entry.batchIndex === 2 || entry.batchIndex === 3)
      ) {
        map.set(entry.batchIndex, entry as BatchUsageEntry);
      }
    }
  } catch {
    // ignore malformed batch_usages_json
  }
  return map;
}

function serializeBatchUsagesSorted(map: Map<1 | 2 | 3, BatchUsageEntry>): BatchUsageEntry[] {
  return Array.from(map.values()).sort((a, b) => a.batchIndex - b.batchIndex);
}

async function executeResearchWorker(
  requestId: number,
  options?: EnqueueResearchOptions
): Promise<void> {
  const db = getDb();
  let parentPackageId: number | null = null;
  let finalStatus: RequestStatus = 'FAILED';
  let lastProgressPersistAtMs = 0;
  let lastSavedBatchKey = '';
  let latestProgress: ResearchBatchProgress | null = null;
  let activeModelUsed: ResearchAiModel = sanitizeResearchAiModel(options?.model);

  const meta = liveJobMetaMap.get(requestId);
  if (meta) {
    meta.state = 'ACTIVE';
    meta.startedAtMs = Date.now();
  }

  try {
    const row = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(requestId) as DbResearchRequest | undefined;

    if (!row) {
      return;
    }

    if (!row.proof_filename || !row.proof_filename.trim()) {
      db.prepare(
        `UPDATE research_requests
         SET status = 'FAILED',
             generation_error = 'ممنوع التوليد قبل رفع والتحقق من إيصال الدفع.',
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(requestId);
      return;
    }

    const targetModel = sanitizeResearchAiModel(
      options?.model || row.ai_model || DEFAULT_RESEARCH_AI_MODEL
    );
    activeModelUsed = targetModel;
    const autoFallback =
      options?.autoFallback !== undefined ? Boolean(options.autoFallback) : row.auto_fallback === 1;

    if (options?.forceFreshGenerate) {
      db.prepare(
        `UPDATE research_requests
         SET ai_model = ?,
             auto_fallback = ?,
             research_content_json = NULL,
             pdf_filename = NULL,
             word_count = 0,
             page_count = 0,
             batch_progress_json = NULL,
             batch_usages_json = NULL,
             error_telemetry_json = NULL,
             prompt_tokens = 0,
             output_tokens = 0,
             total_tokens = 0,
             generation_error = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(targetModel, autoFallback ? 1 : 0, requestId);
    } else {
      db.prepare(
        `UPDATE research_requests
         SET ai_model = ?,
             auto_fallback = ?,
             generation_error = NULL,
             error_telemetry_json = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(targetModel, autoFallback ? 1 : 0, requestId);
    }

    parentPackageId = row.package_id ?? null;
    publishLiveStreamProgress(
      requestId,
      `تجهيز بيانات البحث وتشغيل الدفعات المترابطة عبر ${targetModel}...`,
      '',
      5
    );

    const batchUsagesMap = options?.forceFreshGenerate
      ? new Map<1 | 2 | 3, BatchUsageEntry>()
      : parseStoredBatchUsages(row.batch_usages_json);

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

    if (queueDelayOverrideMs !== null && queueDelayOverrideMs > 0) {
      await sleep(queueDelayOverrideMs);
    }

    const freshRow = db
      .prepare('SELECT research_content_json FROM research_requests WHERE id = ?')
      .get(requestId) as { research_content_json: string | null } | undefined;

    let paper: GeneratedResearchPaper | null = null;
    let partialCache: PartialResearchProgress | null = null;

    if (!options?.forceFreshGenerate && freshRow?.research_content_json) {
      try {
        const parsed = JSON.parse(freshRow.research_content_json) as {
          __partial?: boolean;
          introduction?: GeneratedResearchPaper['introduction'];
          mabāhith?: GeneratedResearchPaper['mabāhith'];
          conclusion?: GeneratedResearchPaper['conclusion'];
          references?: GeneratedResearchPaper['references'];
          totalWordCount?: number;
        };
        if (
          parsed &&
          !parsed.__partial &&
          Array.isArray(parsed.mabāhith) &&
          parsed.mabāhith.length === 5 &&
          parsed.conclusion
        ) {
          paper = parsed as GeneratedResearchPaper;
        } else if (parsed && parsed.__partial) {
          partialCache = parsed as PartialResearchProgress;
        }
      } catch {
        paper = null;
        partialCache = null;
      }
    }

    try {
      if (paper) {
        const cachedWords = computeFullPaperWordCount(paper);
        paper = upgradePaperToMinistryStandards(
          paper,
          {
            referenceCode: row.reference_code,
            studentName: row.student_name,
            schoolName: row.school_name,
            educationalAdmin: row.educational_admin,
            subject: row.subject,
            researchTitle: row.research_title,
            trackLabel: row.track_label,
            studySystem: deriveStudySystemFromTrackLabel(row.track_label),
            mainResearchQuestion: row.main_research_question || undefined,
            teamName: row.team_name || undefined,
            supervisorName: row.supervisor_name || undefined,
            participationMode: row.participation_mode,
            participants,
            questions,
          },
          {
            skipUpperCalibration: cachedWords > settings.MAX_TARGET_WORDS,
          }
        );
      } else {
        if (isAllModelsDailyQuotaExhaustedRecent(targetModel)) {
          throw new Error(getDailyQuotaExhaustedArabicMessage());
        }

        paper = await generateFullResearchPaper(
          {
            referenceCode: row.reference_code,
            studentName: row.student_name,
            schoolName: row.school_name,
            educationalAdmin: row.educational_admin,
            subject: row.subject,
            researchTitle: row.research_title,
            trackLabel: row.track_label,
            studySystem: deriveStudySystemFromTrackLabel(row.track_label),
            mainResearchQuestion: row.main_research_question || undefined,
            teamName: row.team_name || undefined,
            supervisorName: row.supervisor_name || undefined,
            participationMode: row.participation_mode,
            participants,
            questions,
          },
          {
            model: targetModel,
            autoFallback,
            forceFreshGenerate: options?.forceFreshGenerate,
            partial: partialCache,
            onPartialSave: (partial) => {
              const savedModel = sanitizeResearchAiModel(partial.activeModel || activeModelUsed);
              activeModelUsed = savedModel;
              db.prepare(
                `UPDATE research_requests
                 SET research_content_json = ?,
                     ai_model = ?,
                     updated_at = datetime('now')
                 WHERE id = ?`
              ).run(JSON.stringify(partial), savedModel, requestId);
            },
            onBatchProgress: (progress) => {
              latestProgress = progress;
              activeModelUsed = progress.currentModel;
              liveBatchProgressMap.set(requestId, progress);
              const batchKey = `${progress.currentBatch}:${progress.completedBatches.join(',')}:${progress.currentModel}`;
              const nowMs = Date.now();
              if (batchKey !== lastSavedBatchKey || nowMs - lastProgressPersistAtMs >= 2500) {
                lastSavedBatchKey = batchKey;
                lastProgressPersistAtMs = nowMs;
                db.prepare(
                  `UPDATE research_requests
                   SET batch_progress_json = ?,
                       ai_model = ?,
                       updated_at = datetime('now')
                   WHERE id = ?`
                ).run(JSON.stringify(progress), progress.currentModel, requestId);
              }
            },
            onStreamProgress: (info) => {
              publishLiveStreamProgress(
                requestId,
                info.stage,
                info.previewText,
                info.progressPercent
              );
            },
            onRateLimit429: (model, batchIndex) => {
              notifyRateLimit429(model, batchIndex);
            },
            onUsageTelemetry: (usage: AiUsageTelemetry) => {
              const promptDelta = Math.max(0, Math.round(usage.promptTokenCount || 0));
              const outputDelta = Math.max(0, Math.round(usage.candidatesTokenCount || 0));
              const totalDelta = Math.max(
                promptDelta + outputDelta,
                Math.round(usage.totalTokenCount || 0)
              );
              const resolvedModel = sanitizeResearchAiModel(usage.modelName || activeModelUsed);
              activeModelUsed = resolvedModel;
              const batchIdx: 1 | 2 | 3 =
                usage.batchIndex === 1 || usage.batchIndex === 2 || usage.batchIndex === 3
                  ? usage.batchIndex
                  : latestProgress?.currentBatch ?? 1;

              const pricing = getAiPricingSettings();
              const cost = calculateResearchAiCost({
                model: resolvedModel,
                promptTokens: promptDelta,
                outputTokens: outputDelta,
                totalTokens: totalDelta,
                usdToEgpRate: pricing.usdToEgpRate,
                flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
                flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
              });

              batchUsagesMap.set(batchIdx, {
                batchIndex: batchIdx,
                model: resolvedModel,
                promptTokens: cost.promptTokens,
                outputTokens: cost.outputTokens,
                totalTokens: cost.totalTokens,
                inputCostUsd: cost.inputCostUsd,
                outputCostUsd: cost.outputCostUsd,
                totalCostUsd: cost.totalCostUsd,
                totalCostEgp: cost.totalCostEgp,
                durationMs: typeof usage.durationMs === 'number' ? usage.durationMs : undefined,
              });

              const sortedBatches = serializeBatchUsagesSorted(batchUsagesMap);
              const sumPrompt = sortedBatches.reduce((acc, b) => acc + b.promptTokens, 0);
              const sumOutput = sortedBatches.reduce((acc, b) => acc + b.outputTokens, 0);
              const sumTotal = sortedBatches.reduce((acc, b) => acc + b.totalTokens, 0);

              db.prepare(
                `UPDATE research_requests
                 SET ai_model = ?,
                     batch_usages_json = ?,
                     prompt_tokens = ?,
                     output_tokens = ?,
                     total_tokens = ?,
                     updated_at = datetime('now')
                 WHERE id = ?`
              ).run(
                resolvedModel,
                JSON.stringify(sortedBatches),
                sumPrompt,
                sumOutput,
                sumTotal,
                requestId
              );
            },
          }
        );

        db.prepare(
          `UPDATE research_requests
           SET research_content_json = ?,
               word_count = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(JSON.stringify(paper), paper.totalWordCount, requestId);
      }

      const currentLatest = latestProgress as ResearchBatchProgress | null;
      const finalProgress: ResearchBatchProgress = {
        currentBatch: 3,
        completedBatches: [1, 2, 3],
        currentModel: activeModelUsed,
        targetModel,
        progressPercent: 96,
        elapsedSec: currentLatest?.elapsedSec ?? 0,
        receivedChars: currentLatest?.receivedChars ?? 0,
        stage: 'تنسيق الصفحات وإخراج ملف PDF النهائي...',
        autoFallback,
        fallbackHistory: currentLatest?.fallbackHistory,
        updatedAt: new Date().toISOString(),
      };
      latestProgress = finalProgress;
      liveBatchProgressMap.set(requestId, finalProgress);
      publishLiveStreamProgress(
        requestId,
        'تنسيق الصفحات وإخراج ملف PDF النهائي...',
        '',
        96
      );

      const rendered = await renderArabicResearchPdf({
        referenceCode: row.reference_code,
        studentName: row.student_name,
        schoolName: row.school_name,
        educationalAdmin: row.educational_admin,
        subject: row.subject,
        researchTitle: row.research_title,
        trackLabel: row.track_label,
        studySystem: deriveStudySystemFromTrackLabel(row.track_label),
        mainResearchQuestion: row.main_research_question || undefined,
        teamName: row.team_name || undefined,
        supervisorName: row.supervisor_name || undefined,
        participationMode: row.participation_mode,
        formFillMode: row.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO',
        participants,
        questions,
        paper,
        createdAt: row.created_at,
      });

      finalProgress.progressPercent = 100;
      finalProgress.stage = 'اكتمل توليد البحث وتجهيز ملف PDF بنجاح';
      finalProgress.updatedAt = new Date().toISOString();

      db.prepare(
        `UPDATE research_requests
         SET status = 'COMPLETED',
             research_content_json = ?,
             pdf_filename = ?,
             word_count = ?,
             page_count = ?,
             batch_progress_json = ?,
             generation_error = NULL,
             error_telemetry_json = NULL,
             cloud_synced = 0,
             paper_cloud_synced = 0,
             completed_at = COALESCE(completed_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        JSON.stringify(rendered.paper),
        rendered.pdfFilename,
        rendered.wordCount,
        rendered.pageCount,
        JSON.stringify(finalProgress),
        requestId
      );
      finalStatus = 'COMPLETED';

      // إذا كان البحث يتضمن إضافة باوربوينت التخصص، يتم توليده مباشرة دون تعطيل تسليم البحث PDF
      if (Number(row.include_pptx) === 1 && isSpecializationSubject(row.subject)) {
        try {
          const targetSlides = Math.min(15, Math.max(11, Number(row.pptx_slide_count) || 12));
          db.prepare(
            `UPDATE research_requests
             SET pptx_status = 'GENERATING', updated_at = datetime('now')
             WHERE id = ?`
          ).run(requestId);
          const deck = await generatePptxDeckStructureWithAi({
            subject: row.subject,
            title: row.research_title,
            slideCount: targetSlides,
            studentName: row.student_name,
            schoolName: row.school_name,
            trackLabel: row.track_label,
            studySystem: deriveStudySystemFromTrackLabel(row.track_label),
            sourceText: buildSourceSummaryFromPaper(rendered.paper),
          });
          const renderedDeck = await renderResearchPptxFile({
            referenceCode: `${row.reference_code}-PPTX`,
            studentName: row.student_name,
            schoolName: row.school_name,
            deck,
          });
          db.prepare(
            `UPDATE research_requests
             SET pptx_filename = ?,
                 pptx_status = 'COMPLETED',
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(renderedDeck.pptxFilename, requestId);
        } catch (pptxErr) {
          console.error(`[Pipeline] Companion PPTX failed for request #${requestId}:`, pptxErr);
          db.prepare(
            `UPDATE research_requests
             SET pptx_status = 'FAILED',
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(requestId);
        }
      }
      return;
    } catch (err) {
      const message = formatAiErrorArabic(err);
      const currentLatest = latestProgress as ResearchBatchProgress | null;
      const telemetry: ResearchGenerationErrorTelemetry =
        err instanceof AiBatchError
          ? err.telemetry
          : classifyAiErrorTelemetry(err, {
              modelUsed: currentLatest?.currentModel || activeModelUsed,
              batchIndex: currentLatest?.currentBatch ?? 1,
              elapsedSec: currentLatest?.elapsedSec ?? 0,
              receivedChars: currentLatest?.receivedChars ?? 0,
            });

      const failUpdateInfo = db
        .prepare(
          `UPDATE research_requests
           SET status = 'FAILED',
               generation_error = ?,
               error_telemetry_json = ?,
               batch_progress_json = COALESCE(?, batch_progress_json),
               updated_at = datetime('now')
           WHERE id = ?
             AND (status != 'COMPLETED' OR ? = 1)`
        )
        .run(
          message,
          JSON.stringify(telemetry),
          latestProgress ? JSON.stringify(latestProgress) : null,
          requestId,
          options?.forceFreshGenerate ? 1 : 0
        );
      finalStatus = failUpdateInfo.changes > 0 ? 'FAILED' : 'COMPLETED';
      return;
    }
  } finally {
    clearLiveStreamState(requestId, finalStatus);
    if (parentPackageId) {
      syncParentPackageStatus(parentPackageId);
    }
  }
}

function pumpWorkerPool(): void {
  const limit = refreshEffectiveConcurrency();
  while (activeJobs.size < limit && queuedJobsList.length > 0) {
    const nextEntry = queuedJobsList.shift();
    if (!nextEntry) break;

    const { requestId, options, resolve } = nextEntry;
    queuedJobIds.delete(requestId);
    activeJobs.add(requestId);

    void executeResearchWorker(requestId, options).finally(() => {
      activeJobs.delete(requestId);
      jobPromises.delete(requestId);
      resolve();
      pumpWorkerPool();
    });
  }
}

export function enqueueResearchGeneration(
  requestId: number,
  options?: EnqueueResearchOptions
): Promise<void> {
  const existing = jobPromises.get(requestId);
  if (existing || activeJobs.has(requestId) || queuedJobIds.has(requestId)) {
    return existing ?? Promise.resolve();
  }

  const db = getDb();
  const metaRow = db
    .prepare(
      `SELECT reference_code, student_name, subject, ai_model, auto_fallback
       FROM research_requests
       WHERE id = ?`
    )
    .get(requestId) as
    | {
        reference_code: string;
        student_name: string;
        subject: string;
        ai_model: string | null;
        auto_fallback: number | null;
      }
    | undefined;

  const targetModel = sanitizeResearchAiModel(
    options?.model || metaRow?.ai_model || DEFAULT_RESEARCH_AI_MODEL
  );
  const autoFallback =
    options?.autoFallback !== undefined
      ? Boolean(options.autoFallback)
      : metaRow?.auto_fallback === 1;

  liveJobMetaMap.set(requestId, {
    referenceCode: metaRow?.reference_code || `#${requestId}`,
    studentName: metaRow?.student_name || '',
    subject: metaRow?.subject || '',
    state: 'QUEUED',
    targetModel,
    autoFallback,
  });

  if (activeJobs.size >= refreshEffectiveConcurrency()) {
    publishLiveStreamProgress(
      requestId,
      `في طابور التوليد المتوازي (${activeJobs.size}/${refreshEffectiveConcurrency()}) — سيبدأ تلقائياً...`,
      '',
      3
    );
  }

  const promise = new Promise<void>((resolve) => {
    queuedJobIds.add(requestId);
    queuedJobsList.push({
      requestId,
      options: {
        ...options,
        model: targetModel,
        autoFallback,
      },
      resolve,
    });
  });

  jobPromises.set(requestId, promise);
  pumpWorkerPool();
  return promise;
}

export async function runResearchGenerationJob(
  requestId: number,
  options?: EnqueueResearchOptions
): Promise<void> {
  return enqueueResearchGeneration(requestId, options);
}

export async function runPackageGenerationJob(
  packageId: number,
  options?: { model?: ResearchAiModel; autoFallback?: boolean; forceFreshGenerate?: boolean }
): Promise<void> {
  if (activePackageJobs.has(packageId)) {
    return;
  }
  activePackageJobs.add(packageId);

  const db = getDb();
  try {
    const children = db
      .prepare(
        `SELECT id, status FROM research_requests
         WHERE package_id = ?
         ORDER BY id ASC`
      )
      .all(packageId) as { id: number; status: RequestStatus }[];

    const pendingChildren = options?.forceFreshGenerate
      ? children
      : children.filter((c) => c.status !== 'COMPLETED');
    const chosenModel = sanitizeResearchAiModel(options?.model ?? DEFAULT_RESEARCH_AI_MODEL);
    const autoFallback = options?.autoFallback === true;

    for (const child of pendingChildren) {
      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             ai_model = ?,
             auto_fallback = ?,
             generation_error = NULL,
             error_telemetry_json = NULL,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(chosenModel, autoFallback ? 1 : 0, child.id);
    }

    await runResearchesInParallelBatches(
      pendingChildren.map((child) => child.id),
      {
        batchSize: BASE_CONCURRENCY,
        skipSingleAutoRetry: true,
        model: chosenModel,
        autoFallback,
        forceFreshGenerate: options?.forceFreshGenerate,
      }
    );
  } finally {
    activePackageJobs.delete(packageId);
    syncParentPackageStatus(packageId);
  }
}

function hasCompleteResearchPaperJson(rawJson: string | null | undefined): boolean {
  if (!rawJson) return false;
  try {
    const parsed = JSON.parse(rawJson) as {
      __partial?: boolean;
      introduction?: unknown;
      mabāhith?: unknown[];
      conclusion?: unknown;
    };
    return Boolean(
      parsed &&
        !parsed.__partial &&
        Array.isArray(parsed.mabāhith) &&
        parsed.mabāhith.length === 5 &&
        parsed.introduction &&
        parsed.conclusion
    );
  } catch {
    return false;
  }
}

export function invalidateLegacyBrandedPdfs(): number {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, pdf_filename, research_content_json
       FROM research_requests
       WHERE pdf_filename IS NOT NULL
         AND pdf_filename != ''
         AND research_content_json IS NOT NULL
         AND research_content_json != ''`
    )
    .all() as { id: number; pdf_filename: string; research_content_json: string }[];

  let invalidated = 0;
  const clearStmt = db.prepare(
    `UPDATE research_requests
     SET pdf_filename = NULL
     WHERE id = ?`
  );

  for (const row of rows) {
    if (!isLegacyBrandedPdfFilename(row.pdf_filename)) {
      continue;
    }
    if (!hasCompleteResearchPaperJson(row.research_content_json)) {
      continue;
    }
    try {
      const filePath = resolveSafePdfPath(row.pdf_filename);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore disk cleanup errors
    }
    clearStmt.run(row.id);
    invalidated += 1;
  }

  if (invalidated > 0) {
    console.log(
      `[Pipeline] Invalidated ${invalidated} legacy branded PDFs so they re-render cleanly without platform metadata.`
    );
  }
  return invalidated;
}

let isUpgradingCompletedPdfs = false;

function parseRowParticipantsAndQuestions(row: DbResearchRequest): {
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

export async function upgradeCompletedPdfsInBackground(): Promise<number> {
  if (isUpgradingCompletedPdfs) {
    return 0;
  }
  isUpgradingCompletedPdfs = true;
  let upgradedCount = 0;

  try {
    const db = getDb();
    const pendingRows = db
      .prepare(
        `SELECT *
         FROM research_requests
         WHERE status = 'COMPLETED'
           AND research_content_json IS NOT NULL
           AND research_content_json != ''
           AND (
             pdf_filename IS NULL
             OR pdf_filename = ''
             OR (pdf_filename NOT LIKE 'v9form_%' AND pdf_filename NOT LIKE 'manual_%')
           )
         ORDER BY id DESC`
      )
      .all() as DbResearchRequest[];

    if (pendingRows.length === 0) {
      return 0;
    }

    console.log(
      `[Pipeline] Upgrading ${pendingRows.length} existing completed PDFs to v9form 24-29 page literal Ministry layout...`
    );

    for (const staleRow of pendingRows) {
      try {
        while (activeJobs.size > 0) {
          await sleep(1000);
        }

        const row = db
          .prepare('SELECT * FROM research_requests WHERE id = ?')
          .get(staleRow.id) as DbResearchRequest | undefined;

        if (!row || row.status !== 'COMPLETED') {
          continue;
        }
        if (
          row.pdf_filename &&
          (row.pdf_filename.startsWith('v9form_') ||
            row.pdf_filename.startsWith('manual_'))
        ) {
          continue;
        }
        if (!row.research_content_json) {
          continue;
        }

        const parsed = JSON.parse(row.research_content_json) as {
          __partial?: boolean;
          mabāhith?: unknown[];
          conclusion?: unknown;
        };
        if (
          !parsed ||
          parsed.__partial ||
          !Array.isArray(parsed.mabāhith) ||
          parsed.mabāhith.length !== 5 ||
          !parsed.conclusion
        ) {
          continue;
        }

        const { participants, questions } = parseRowParticipantsAndQuestions(row);
        const oldFilename = row.pdf_filename;

        const rendered = await renderArabicResearchPdf({
          referenceCode: row.reference_code,
          studentName: row.student_name,
          schoolName: row.school_name,
          educationalAdmin: row.educational_admin,
          subject: row.subject,
          researchTitle: row.research_title,
          trackLabel: row.track_label,
          studySystem: deriveStudySystemFromTrackLabel(row.track_label),
          mainResearchQuestion: row.main_research_question || undefined,
          teamName: row.team_name || undefined,
          supervisorName: row.supervisor_name || undefined,
          participationMode: row.participation_mode,
          formFillMode: row.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO',
          participants,
          questions,
          paper: parsed as unknown as GeneratedResearchPaper,
          createdAt: row.created_at,
        });

        const latestBeforeWrite = db
          .prepare('SELECT status, pdf_filename FROM research_requests WHERE id = ?')
          .get(row.id) as { status: RequestStatus; pdf_filename: string | null } | undefined;

        if (
          !latestBeforeWrite ||
          latestBeforeWrite.status !== 'COMPLETED' ||
          (latestBeforeWrite.pdf_filename &&
            (latestBeforeWrite.pdf_filename.startsWith('v9form_') ||
              latestBeforeWrite.pdf_filename.startsWith('manual_')))
        ) {
          try {
            const newPath = resolveSafePdfPath(rendered.pdfFilename);
            if (fs.existsSync(newPath)) fs.unlinkSync(newPath);
          } catch {
            // ignore cleanup failure
          }
          continue;
        }

        if (oldFilename && oldFilename !== rendered.pdfFilename && !oldFilename.startsWith('manual_')) {
          try {
            const oldPath = resolveSafePdfPath(oldFilename);
            if (fs.existsSync(oldPath)) {
              fs.unlinkSync(oldPath);
            }
          } catch {
            // ignore cleanup failure
          }
        }

        db.prepare(
          `UPDATE research_requests
           SET research_content_json = ?,
               pdf_filename = ?,
               word_count = ?,
               page_count = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          JSON.stringify(rendered.paper),
          rendered.pdfFilename,
          rendered.wordCount,
          rendered.pageCount,
          row.id
        );

        upgradedCount += 1;
        pruneCachedPdfFiles(12);
        await sleep(80);
      } catch (err) {
        console.error(`[Pipeline] Failed upgrading completed PDF #${staleRow.id}:`, err);
      }
    }

    if (upgradedCount > 0) {
      console.log(
        `[Pipeline] Finished upgrading ${upgradedCount} existing completed PDFs.`
      );
    }
    return upgradedCount;
  } finally {
    isUpgradingCompletedPdfs = false;
  }
}

export interface ZeroTokenCleanupResult {
  totalCompleted: number;
  eligibleWithJson: number;
  skippedNoJson: number;
  updatedJsonAndPdf: number;
  updatedJsonOnlyManualPdf: number;
  failed: number;
}

export async function runZeroTokenCleanupAndRerenderAll(options?: {
  concurrency?: number;
  forceAll?: boolean;
}): Promise<ZeroTokenCleanupResult> {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT *
       FROM research_requests
       WHERE status = 'COMPLETED'
       ORDER BY id ASC`
    )
    .all() as DbResearchRequest[];

  const result: ZeroTokenCleanupResult = {
    totalCompleted: rows.length,
    eligibleWithJson: 0,
    skippedNoJson: 0,
    updatedJsonAndPdf: 0,
    updatedJsonOnlyManualPdf: 0,
    failed: 0,
  };

  const eligibleRows: Array<{ row: DbResearchRequest; paper: GeneratedResearchPaper }> = [];
  for (const row of rows) {
    if (!hasCompleteResearchPaperJson(row.research_content_json)) {
      result.skippedNoJson += 1;
      continue;
    }
    try {
      const parsed = JSON.parse(row.research_content_json!) as GeneratedResearchPaper;
      eligibleRows.push({ row, paper: parsed });
    } catch {
      result.skippedNoJson += 1;
    }
  }
  result.eligibleWithJson = eligibleRows.length;

  const targetRows = options?.forceAll
    ? eligibleRows
    : eligibleRows.filter(
        ({ row }) =>
          !row.pdf_filename ||
          (!row.pdf_filename.startsWith('v9form_') &&
            !row.pdf_filename.startsWith('manual_'))
      );

  const workerCount = Math.max(1, Math.min(4, Math.floor(options?.concurrency ?? 3)));
  let cursor = 0;

  const runWorker = async () => {
    while (cursor < targetRows.length) {
      const idx = cursor;
      cursor += 1;
      const item = targetRows[idx];
      if (!item) break;
      const { row, paper } = item;

      try {
        const { participants, questions } = parseRowParticipantsAndQuestions(row);
        const inputPayload = {
          referenceCode: row.reference_code,
          studentName: row.student_name,
          schoolName: row.school_name,
          educationalAdmin: row.educational_admin,
          subject: row.subject,
          researchTitle: row.research_title,
          trackLabel: row.track_label,
          studySystem: deriveStudySystemFromTrackLabel(row.track_label),
          mainResearchQuestion: row.main_research_question || undefined,
          teamName: row.team_name || undefined,
          supervisorName: row.supervisor_name || undefined,
          participationMode: row.participation_mode,
          participants,
          questions,
        };
        const cleanedPaper = sanitizeAndFixPaperSpellingZeroToken(paper, inputPayload);

        if (row.pdf_filename && row.pdf_filename.startsWith('manual_')) {
          db.prepare(
            `UPDATE research_requests
             SET research_content_json = ?,
                 word_count = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(JSON.stringify(cleanedPaper), cleanedPaper.totalWordCount, row.id);
          result.updatedJsonOnlyManualPdf += 1;
          continue;
        }

        const oldFilename = row.pdf_filename;
        const rendered = await renderArabicResearchPdf({
          ...inputPayload,
          formFillMode: row.form_fill_mode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO',
          paper: cleanedPaper,
          createdAt: row.created_at,
        });

        if (
          oldFilename &&
          oldFilename !== rendered.pdfFilename &&
          !oldFilename.startsWith('manual_')
        ) {
          try {
            const oldPath = resolveSafePdfPath(oldFilename);
            if (fs.existsSync(oldPath)) {
              fs.unlinkSync(oldPath);
            }
          } catch {
            // ignore old PDF cleanup errors
          }
        }

        db.prepare(
          `UPDATE research_requests
           SET research_content_json = ?,
               pdf_filename = ?,
               word_count = ?,
               page_count = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          JSON.stringify(rendered.paper),
          rendered.pdfFilename,
          rendered.wordCount,
          rendered.pageCount,
          row.id
        );
        result.updatedJsonAndPdf += 1;
      } catch (err) {
        result.failed += 1;
        console.error(`[ZeroTokenCleanup] Failed on request #${row.id} (${row.reference_code}):`, err);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  pruneCachedPdfFiles(12);
  return result;
}

export interface BatchProofreadStatus {
  running: boolean;
  totalEligible: number;
  processed: number;
  succeeded: number;
  failed: number;
  skippedNoJson: number;
  currentRef: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
}

const batchProofreadState: BatchProofreadStatus = {
  running: false,
  totalEligible: 0,
  processed: 0,
  succeeded: 0,
  failed: 0,
  skippedNoJson: 0,
  currentRef: null,
  startedAt: null,
  finishedAt: null,
  lastError: null,
};

export function getBatchProofreadStatus(): BatchProofreadStatus {
  return { ...batchProofreadState };
}

export function startBatchAiProofreadingJob(): {
  started: boolean;
  status: BatchProofreadStatus;
} {
  // معطل لحماية رصيد Gemini API: يقتصر استدعاء API على اقتراح الأسئلة (بعد إيصال الدفع) وتوليد البحث فقط.
  batchProofreadState.running = false;
  batchProofreadState.totalEligible = 0;
  batchProofreadState.processed = 0;
  batchProofreadState.succeeded = 0;
  batchProofreadState.failed = 0;
  batchProofreadState.skippedNoJson = 0;
  batchProofreadState.currentRef = null;
  batchProofreadState.startedAt = new Date().toISOString();
  batchProofreadState.finishedAt = new Date().toISOString();
  batchProofreadState.lastError =
    'تم إيقاف التدقيق الجماعي بالذكاء الاصطناعي لحصر استهلاك الـ API في وظيفتي الاقتراح وتوليد البحث فقط.';
  return { started: false, status: getBatchProofreadStatus() };
}

export function resumePendingGenerationJobs(): {
  resumedSingles: number;
  resumedPackages: number;
} {
  invalidateLegacyBrandedPdfs();

  const db = getDb();

  const generatingPackageRows = db
    .prepare(
      `SELECT DISTINCT package_id
       FROM research_requests
       WHERE package_id IS NOT NULL AND status = 'GENERATING'
       ORDER BY package_id ASC`
    )
    .all() as { package_id: number }[];

  const generatingSingles = db
    .prepare(
      `SELECT id
       FROM research_requests
       WHERE package_id IS NULL AND status = 'GENERATING'
       ORDER BY id ASC`
    )
    .all() as { id: number }[];

  const packageChildRows = db
    .prepare(
      `SELECT id
       FROM research_requests
       WHERE package_id IS NOT NULL AND status = 'GENERATING'
       ORDER BY id ASC`
    )
    .all() as { id: number }[];

  const allPendingIds = [
    ...generatingSingles.map((r) => r.id),
    ...packageChildRows.map((r) => r.id),
  ].filter((id) => !isResearchGenerating(id));

  if (allPendingIds.length > 0) {
    void runResearchesInParallelBatches(allPendingIds, {
      batchSize: BASE_CONCURRENCY,
      skipSingleAutoRetry: true,
    });
  }

  const resumedPackages = generatingPackageRows.length;
  const resumedSingles = generatingSingles.length;

  if (resumedPackages > 0 || resumedSingles > 0) {
    console.log(
      `[Pipeline] Resumed ${resumedSingles} single requests and ${resumedPackages} packages into parallel pool (concurrency=${BASE_CONCURRENCY}).`
    );
  }

  return { resumedSingles, resumedPackages };
}

export function isPptxGenerating(pptxOrderId: number): boolean {
  return activePptxJobs.has(pptxOrderId);
}

export function recoverOrphanedGeneratingPptxJobs(): number {
  const db = getDb();
  const stuck = db
    .prepare(
      `SELECT id FROM pptx_orders
       WHERE status = 'GENERATING'
         AND updated_at <= datetime('now', '-20 seconds')`
    )
    .all() as { id: number }[];

  let recovered = 0;
  const stmt = db.prepare(
    `UPDATE pptx_orders
     SET status = 'FAILED',
         generation_error = 'توقفت عملية تجهيز العرض التقديمي السابقة — يمكن للإدارة إعادة التوليد.',
         cloud_synced = 0,
         updated_at = datetime('now')
     WHERE id = ? AND status = 'GENERATING'`
  );

  for (const row of stuck) {
    if (!isPptxGenerating(row.id)) {
      const info = stmt.run(row.id);
      if (info.changes > 0) recovered += 1;
    }
  }
  return recovered;
}

export async function runPptxGenerationJob(pptxOrderId: number): Promise<void> {
  if (activePptxJobs.has(pptxOrderId)) {
    return;
  }
  activePptxJobs.add(pptxOrderId);

  const db = getDb();
  try {
    const order = db
      .prepare('SELECT * FROM pptx_orders WHERE id = ?')
      .get(pptxOrderId) as DbPptxOrder | undefined;

    if (!order) {
      return;
    }

    const ownerRow = db
      .prepare('SELECT full_name FROM users WHERE id = ?')
      .get(order.user_id) as { full_name?: string } | undefined;
    const studentName = (ownerRow?.full_name || '').trim() || 'طالب';

    let sourceText = (order.extracted_text || '').trim();
    if ((!sourceText || sourceText.length < 30) && order.source_filename) {
      try {
        const srcPath = resolveSafePptxSourcePath(order.source_filename);
        if (fs.existsSync(srcPath)) {
          const docBuffer = fs.readFileSync(srcPath);
          const extracted = await extractTextFromUploadedDocument(
            docBuffer,
            order.source_original_name || order.source_filename,
            ''
          );
          if (extracted && extracted.trim().length >= 30) {
            sourceText = extracted.trim();
            db.prepare(
              `UPDATE pptx_orders
               SET extracted_text = ?,
                   updated_at = datetime('now')
               WHERE id = ?`
            ).run(sourceText, pptxOrderId);
          }
        }
      } catch (extractErr) {
        console.warn(`[PPTX #${pptxOrderId}] Deferred source extraction fallback:`, extractErr);
      }
    }

    const linkedReq = order.source_request_id
      ? (db
          .prepare('SELECT * FROM research_requests WHERE id = ?')
          .get(order.source_request_id) as DbResearchRequest | undefined)
      : undefined;

    if (!sourceText && linkedReq?.research_content_json) {
      try {
        const paper = JSON.parse(linkedReq.research_content_json) as GeneratedResearchPaper;
        sourceText = buildSourceSummaryFromPaper(paper);
      } catch {
        sourceText = '';
      }
    }

    if (!sourceText || sourceText.length < 30) {
      sourceText = `المادة: ${order.subject}\nالعنوان: ${order.title}\nملف العرض الأكاديمي المطلوب لمشروع بكالوريا مصر.`;
    }

    const pptxStudySystem = linkedReq
      ? deriveStudySystemFromTrackLabel(linkedReq.track_label)
      : order.language === 'EN'
        ? 'LANGUAGES'
        : order.language === 'AR'
          ? 'ARABIC'
          : undefined;

    const deck = await generatePptxDeckStructureWithAi({
      subject: order.subject,
      title: order.title,
      slideCount: order.slide_count,
      studentName,
      schoolName: linkedReq?.school_name || undefined,
      trackLabel: linkedReq?.track_label || undefined,
      studySystem: pptxStudySystem,
      sourceText,
    });

    const rendered = await renderResearchPptxFile({
      referenceCode: order.order_code,
      studentName,
      schoolName: linkedReq?.school_name || undefined,
      deck,
    });

    db.prepare(
      `UPDATE pptx_orders
       SET status = 'COMPLETED',
           pptx_filename = ?,
           slide_count = ?,
           generation_error = NULL,
           cloud_synced = 0,
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(rendered.pptxFilename, rendered.slideCount, pptxOrderId);
  } catch (err) {
    const msg = formatAiErrorArabic(err);
    db.prepare(
      `UPDATE pptx_orders
       SET status = 'FAILED',
           generation_error = ?,
           cloud_synced = 0,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(msg, pptxOrderId);
  } finally {
    activePptxJobs.delete(pptxOrderId);
  }
}
