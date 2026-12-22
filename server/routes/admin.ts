import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import bcrypt from 'bcryptjs';
import express from 'express';
import multer from 'multer';
import { settings } from '../../config/settings.ts';
import {
  getAiPricingSettings,
  getDb,
  getUsdToEgpRate,
  isValidBcryptHash,
  normalizePhone,
  setAiPricingSettings,
  setUsdToEgpRate,
  type DbPptxOrder,
  type DbResearchPackage,
  type DbResearchRequest,
  type DbUser,
  type ParticipantRecord,
} from '../db.ts';
import {
  calculateBatchListAiCost,
  DEFAULT_RESEARCH_AI_MODEL,
  sanitizeResearchAiModel,
  type AiPricingSettings,
  type BatchUsageEntry,
} from '../../shared/aiPricing.ts';
import {
  requireAdmin,
  signPdfDownloadTicket,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  pdfManualUpload,
  pptxManualUpload,
  resolveSafePdfPath,
  resolveSafePptxPath,
  resolveSafeProofPath,
  saveValidatedPdfBuffer,
  saveValidatedPdfFile,
  saveValidatedPptxBuffer,
  saveValidatedProofBuffer,
} from '../middleware/upload.ts';
import {
  buildOrganizedPdfFilename,
  parseCompleteResearchPaper,
  renderAndPersistPdfForRow,
  sanitizeCloudUrl,
  serializePackageRow,
  serializePptxOrderRow,
  serializeRequestRow,
} from './requests.ts';
import {
  importBackupPayload,
  type BackupPayloadInput,
} from '../services/backupRestore.ts';
import { hasArchivedPdf } from '../services/pdfArchive.ts';
import {
  BASE_CONCURRENCY,
  MAX_CONCURRENT_GENERATIONS,
  SEQUENTIAL_QUEUE_DELAY_MS,
  getAdminQueueStatusSnapshot,
  getBatchProofreadStatus,
  isPackageGenerating,
  isPptxGenerating,
  isResearchGenerating,
  recoverOrphanedGeneratingJobs,
  recoverOrphanedGeneratingPptxJobs,
  runPackageGenerationJob,
  runPptxGenerationJob,
  runResearchGenerationJob,
  runResearchesInParallelBatches,
  runZeroTokenCleanupAndRerenderAll,
  startBatchAiProofreadingJob,
  syncParentPackageStatus,
} from '../services/researchPipeline.ts';

const router = express.Router();

router.use(requireAdmin);

const VALID_STATUSES = [
  'PENDING_PAYMENT_REVIEW',
  'GENERATING',
  'COMPLETED',
  'REJECTED',
  'FAILED',
];

const backupUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024,
  },
});

function readProofAsBase64(filename: string): string | null {
  try {
    const safePath = resolveSafeProofPath(filename);
    if (!fs.existsSync(safePath)) return null;
    const stats = fs.statSync(safePath);
    if (stats.size > settings.MAX_PROOF_FILE_SIZE_BYTES) return null;
    return fs.readFileSync(safePath).toString('base64');
  } catch {
    return null;
  }
}

function csvCell(value: unknown): string {
  const str = String(value ?? '');
  const sanitized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${sanitized.replaceAll('"', '""')}"`;
}

function formatStatusAr(status: string): string {
  switch (status) {
    case 'PENDING_PAYMENT_REVIEW':
      return 'بانتظار مراجعة الدفع';
    case 'GENERATING':
      return 'جاري إعداد البحث';
    case 'COMPLETED':
      return 'مكتمل وجاهز للتحميل';
    case 'REJECTED':
      return 'مرفوض';
    case 'FAILED':
      return 'تعذر التوليد';
    default:
      return status;
  }
}

function computeAdminTokenSummary(
  db: ReturnType<typeof getDb>,
  pricingOrRate: number | AiPricingSettings
) {
  const pricing: AiPricingSettings =
    typeof pricingOrRate === 'number'
      ? { ...getAiPricingSettings(), usdToEgpRate: pricingOrRate }
      : pricingOrRate;

  const rows = db
    .prepare(
      `SELECT
         COALESCE(NULLIF(TRIM(ai_model), ''), 'gemini-4-hydrogen') AS model_name,
         COALESCE(prompt_tokens, 0) AS prompt_tokens,
         COALESCE(output_tokens, 0) AS output_tokens,
         COALESCE(total_tokens, 0) AS total_tokens,
         batch_usages_json
       FROM research_requests
       WHERE COALESCE(total_tokens, 0) > 0
          OR COALESCE(prompt_tokens, 0) > 0
          OR COALESCE(output_tokens, 0) > 0
          OR (batch_usages_json IS NOT NULL AND TRIM(batch_usages_json) != '')`
    )
    .all() as Array<{
    model_name: string;
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    batch_usages_json: string | null;
  }>;

  let promptTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let inputCostUsd = 0;
  let outputCostUsd = 0;
  let totalCostUsd = 0;
  let totalCostEgp = 0;
  let measuredRequestsCount = 0;

  for (const r of rows) {
    let parsedBatches: Partial<BatchUsageEntry>[] = [];
    if (r.batch_usages_json) {
      try {
        const parsed = JSON.parse(r.batch_usages_json);
        if (Array.isArray(parsed)) parsedBatches = parsed as Partial<BatchUsageEntry>[];
      } catch {
        parsedBatches = [];
      }
    }
    const breakdown = calculateBatchListAiCost({
      batches: parsedBatches,
      fallbackModel: r.model_name,
      fallbackPromptTokens: Number(r.prompt_tokens) || 0,
      fallbackOutputTokens: Number(r.output_tokens) || 0,
      fallbackTotalTokens: Number(r.total_tokens) || 0,
      usdToEgpRate: pricing.usdToEgpRate,
      flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
      flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
    });
    promptTokens += breakdown.promptTokens;
    outputTokens += breakdown.outputTokens;
    totalTokens += breakdown.totalTokens;
    inputCostUsd += breakdown.inputCostUsd;
    outputCostUsd += breakdown.outputCostUsd;
    totalCostUsd += breakdown.totalCostUsd;
    totalCostEgp += breakdown.totalCostEgp;
    if (breakdown.totalTokens > 0) {
      measuredRequestsCount += 1;
    }
  }

  return {
    promptTokens,
    outputTokens,
    totalTokens,
    inputCostUsd,
    outputCostUsd,
    totalCostUsd,
    totalCostEgp,
    usdToEgpRate: pricing.usdToEgpRate,
    flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
    flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
    measuredRequestsCount,
  };
}

router.put('/settings/exchange-rate', (req: AuthenticatedRequest, res) => {
  const rawRate = Number(req.body?.usdToEgpRate);
  if (!Number.isFinite(rawRate) || rawRate <= 0 || rawRate > 1000) {
    res.status(400).json({
      error: 'يرجى إدخال سعر صرف صالح أكبر من 0 وأقل من أو يساوي 1000 جنيه للدولار.',
    });
    return;
  }

  const usdToEgpRate = setUsdToEgpRate(rawRate);
  const pricing = getAiPricingSettings();
  const db = getDb();
  const tokenSummary = computeAdminTokenSummary(db, pricing);

  res.json({
    usdToEgpRate,
    aiPricingSettings: pricing,
    tokenSummary,
    message: `تم تحديث سعر صرف الدولار المعتمد إلى ${usdToEgpRate.toFixed(2)} ج.م بنجاح.`,
  });
});

router.put('/settings/ai-pricing', (req: AuthenticatedRequest, res) => {
  const patch: Partial<AiPricingSettings> = {};

  if (req.body?.usdToEgpRate !== undefined) {
    const rawRate = Number(req.body.usdToEgpRate);
    if (!Number.isFinite(rawRate) || rawRate <= 0 || rawRate > 1000) {
      res.status(400).json({
        error: 'يرجى إدخال سعر صرف صالح أكبر من 0 وأقل من أو يساوي 1000 جنيه للدولار.',
      });
      return;
    }
    patch.usdToEgpRate = rawRate;
  }

  if (req.body?.flash38InputUsdPer1M !== undefined) {
    const rawIn = Number(req.body.flash38InputUsdPer1M);
    if (!Number.isFinite(rawIn) || rawIn < 0 || rawIn > 1000) {
      res.status(400).json({
        error: 'يرجى إدخال سعر إدخال صالح لنموذج gemini-3.8-flash (بالدولار لكل مليون توكن).',
      });
      return;
    }
    patch.flash38InputUsdPer1M = rawIn;
  }

  if (req.body?.flash38OutputUsdPer1M !== undefined) {
    const rawOut = Number(req.body.flash38OutputUsdPer1M);
    if (!Number.isFinite(rawOut) || rawOut < 0 || rawOut > 1000) {
      res.status(400).json({
        error: 'يرجى إدخال سعر إخراج صالح لنموذج gemini-3.8-flash (بالدولار لكل مليون توكن).',
      });
      return;
    }
    patch.flash38OutputUsdPer1M = rawOut;
  }

  const aiPricingSettings = setAiPricingSettings(patch);
  const db = getDb();
  const tokenSummary = computeAdminTokenSummary(db, aiPricingSettings);

  res.json({
    usdToEgpRate: aiPricingSettings.usdToEgpRate,
    aiPricingSettings,
    tokenSummary,
    message: 'تم تحديث إعدادات التسعير وسعر الصرف بنجاح.',
  });
});

function buildSelectColumnsWithNulls(
  db: ReturnType<typeof getDb>,
  tableName: 'research_requests' | 'pptx_orders',
  nullColumns: string[]
): string {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  const nullSet = new Set(nullColumns);
  return cols
    .map((c) => (nullSet.has(c.name) ? `NULL AS ${c.name}` : c.name))
    .join(', ');
}

function writeStreamChunk(
  target: NodeJS.WritableStream,
  chunk: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = target.write(chunk, 'utf8');
    if (ok) {
      resolve();
      return;
    }
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      target.off('drain', onDrain);
      target.off('error', onError);
    };
    target.once('drain', onDrain);
    target.once('error', onError);
  });
}

router.get('/backup/export', async (req, res) => {
  const modeParam = String(req.query.mode || '').toLowerCase();
  const includeResearchContent =
    req.query.includeResearchContent !== '0' && modeParam !== 'core';
  const includeProofs =
    includeResearchContent &&
    modeParam !== 'light' &&
    modeParam !== 'core' &&
    req.query.includeProofs !== '0';
  const useGzip = req.query.gzip === '1' || req.query.format === 'gz';

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  try {
    const db = getDb();
    const dateTag = new Date().toISOString().slice(0, 10);
    const filenamePrefix = !includeResearchContent
      ? 'bakaloria-backup-core'
      : includeProofs
        ? 'bakaloria-backup'
        : 'bakaloria-backup-light';

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');

    let outStream: NodeJS.WritableStream = res;
    let gzipStream: zlib.Gzip | null = null;

    if (useGzip) {
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filenamePrefix}-${dateTag}.json.gz"`
      );
      gzipStream = zlib.createGzip({ level: 6 });
      gzipStream.pipe(res);
      outStream = gzipStream;
    } else {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filenamePrefix}-${dateTag}.json"`
      );
    }

    const exportedAt = new Date().toISOString();
    await writeStreamChunk(
      outStream,
      `{"version":1,"platformName":${JSON.stringify(settings.PLATFORM_NAME)},"exportedAt":${JSON.stringify(exportedAt)},"users":[`
    );

    let first = true;
    const usersIter = db
      .prepare('SELECT id, full_name, phone, password_hash, role, created_at FROM users ORDER BY id ASC')
      .iterate() as IterableIterator<DbUser>;
    for (const u of usersIter) {
      if (clientClosed) break;
      await writeStreamChunk(outStream, `${first ? '' : ','}${JSON.stringify(u)}`);
      first = false;
    }

    await writeStreamChunk(outStream, '],"packages":[');
    let embeddedProofBytes = 0;
    first = true;
    const packagesIter = db
      .prepare('SELECT * FROM research_packages ORDER BY id ASC')
      .iterate() as IterableIterator<DbResearchPackage>;
    for (const pkg of packagesIter) {
      if (clientClosed) break;
      let proof_base64: string | null = null;
      if (includeProofs && embeddedProofBytes < 14 * 1024 * 1024) {
        const b64 = readProofAsBase64(pkg.proof_filename);
        if (b64) {
          embeddedProofBytes += b64.length;
          proof_base64 = b64;
        }
      }
      await writeStreamChunk(
        outStream,
        `${first ? '' : ','}${JSON.stringify({ ...pkg, proof_base64 })}`
      );
      first = false;
    }

    await writeStreamChunk(outStream, '],"requests":[');
    first = true;
    const requestColumns = includeResearchContent
      ? '*'
      : buildSelectColumnsWithNulls(db, 'research_requests', ['research_content_json']);
    const requestsIter = db
      .prepare(`SELECT ${requestColumns} FROM research_requests ORDER BY id ASC`)
      .iterate() as IterableIterator<DbResearchRequest>;
    for (const reqItem of requestsIter) {
      if (clientClosed) break;
      let proof_base64: string | null = null;
      if (
        includeProofs &&
        !reqItem.package_id &&
        embeddedProofBytes < 14 * 1024 * 1024
      ) {
        const b64 = readProofAsBase64(reqItem.proof_filename);
        if (b64) {
          embeddedProofBytes += b64.length;
          proof_base64 = b64;
        }
      }
      await writeStreamChunk(
        outStream,
        `${first ? '' : ','}${JSON.stringify({ ...reqItem, proof_base64 })}`
      );
      first = false;
    }

    await writeStreamChunk(outStream, '],"pptxOrders":[');
    first = true;
    const pptxColumns = includeResearchContent
      ? '*'
      : buildSelectColumnsWithNulls(db, 'pptx_orders', ['extracted_text']);
    const pptxIter = db
      .prepare(`SELECT ${pptxColumns} FROM pptx_orders ORDER BY id ASC`)
      .iterate() as IterableIterator<DbPptxOrder>;
    for (const pptxItem of pptxIter) {
      if (clientClosed) break;
      let proof_base64: string | null = null;
      if (includeProofs && embeddedProofBytes < 14 * 1024 * 1024) {
        const b64 = readProofAsBase64(pptxItem.proof_filename);
        if (b64) {
          embeddedProofBytes += b64.length;
          proof_base64 = b64;
        }
      }
      await writeStreamChunk(
        outStream,
        `${first ? '' : ','}${JSON.stringify({ ...pptxItem, proof_base64 })}`
      );
      first = false;
    }

    if (clientClosed) {
      gzipStream?.destroy();
      return;
    }

    await writeStreamChunk(outStream, ']}');
    await new Promise<void>((resolve, reject) => {
      res.once('finish', resolve);
      res.once('error', reject);
      if (gzipStream) {
        gzipStream.once('error', reject);
        gzipStream.end();
      } else {
        res.end();
      }
    });
  } catch (err) {
    console.error('[BackupExport] Streaming export failed:', err);
    if (!res.headersSent) {
      const msg = err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية من الخادم.';
      res.status(500).json({ error: msg });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

router.get('/backup/export-chunk', (req, res) => {
  try {
    const rawTable = String(req.query.table || '');
    if (
      rawTable !== 'users' &&
      rawTable !== 'packages' &&
      rawTable !== 'requests' &&
      rawTable !== 'pptxOrders'
    ) {
      res.status(400).json({
        error: 'قيمة table غير صالحة. القيم المسموحة: users, packages, requests, pptxOrders.',
      });
      return;
    }

    const afterId = Math.max(0, Number.parseInt(String(req.query.afterId ?? '0'), 10) || 0);
    const includeResearchContent = req.query.includeResearchContent !== '0';
    const defaultLimit =
      rawTable === 'users'
        ? 1000
        : rawTable === 'requests'
          ? includeResearchContent
            ? 80
            : 400
          : 250;
    const requestedLimit = Number.parseInt(String(req.query.limit ?? defaultLimit), 10);
    const limit = Math.min(
      1500,
      Math.max(1, Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : defaultLimit)
    );

    const db = getDb();
    let total: number | undefined;
    if (afterId === 0) {
      const countSql =
        rawTable === 'users'
          ? 'SELECT COUNT(*) AS c FROM users'
          : rawTable === 'packages'
            ? 'SELECT COUNT(*) AS c FROM research_packages'
            : rawTable === 'requests'
              ? 'SELECT COUNT(*) AS c FROM research_requests'
              : 'SELECT COUNT(*) AS c FROM pptx_orders';
      const countRow = db.prepare(countSql).get() as { c: number } | undefined;
      total = Number(countRow?.c ?? 0);
    }

    let rows: Array<Record<string, unknown>> = [];
    if (rawTable === 'users') {
      rows = db
        .prepare(
          `SELECT id, full_name, phone, password_hash, role, created_at
           FROM users
           WHERE id > ?
           ORDER BY id ASC
           LIMIT ?`
        )
        .all(afterId, limit + 1) as Array<Record<string, unknown>>;
    } else if (rawTable === 'packages') {
      rows = db
        .prepare(
          `SELECT *
           FROM research_packages
           WHERE id > ?
           ORDER BY id ASC
           LIMIT ?`
        )
        .all(afterId, limit + 1) as Array<Record<string, unknown>>;
    } else if (rawTable === 'requests') {
      const requestColumns = includeResearchContent
        ? '*'
        : buildSelectColumnsWithNulls(db, 'research_requests', ['research_content_json']);
      rows = db
        .prepare(
          `SELECT ${requestColumns}
           FROM research_requests
           WHERE id > ?
           ORDER BY id ASC
           LIMIT ?`
        )
        .all(afterId, limit + 1) as Array<Record<string, unknown>>;
    } else {
      const pptxColumns = includeResearchContent
        ? '*'
        : buildSelectColumnsWithNulls(db, 'pptx_orders', ['extracted_text']);
      rows = db
        .prepare(
          `SELECT ${pptxColumns}
           FROM pptx_orders
           WHERE id > ?
           ORDER BY id ASC
           LIMIT ?`
        )
        .all(afterId, limit + 1) as Array<Record<string, unknown>>;
    }

    const MAX_CHUNK_JSON_BYTES = Math.floor(3.5 * 1024 * 1024);
    const items: Array<Record<string, unknown>> = [];
    let accumulatedBytes = 0;
    let lastId = afterId;

    const maxToInspect = Math.min(rows.length, limit);
    for (let i = 0; i < maxToInspect; i += 1) {
      const row = rows[i];
      const mapped =
        rawTable === 'users' ? row : { ...row, proof_base64: null };
      const rowBytes = Buffer.byteLength(JSON.stringify(mapped), 'utf8');
      if (items.length > 0 && accumulatedBytes + rowBytes > MAX_CHUNK_JSON_BYTES) {
        break;
      }
      items.push(mapped);
      accumulatedBytes += rowBytes;
      const numericId = Number(row.id);
      if (Number.isFinite(numericId) && numericId > lastId) {
        lastId = numericId;
      }
    }

    const hasMore = items.length < rows.length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      version: 1,
      platformName: settings.PLATFORM_NAME,
      exportedAt: new Date().toISOString(),
      table: rawTable,
      afterId,
      nextAfterId: lastId,
      hasMore,
      ...(total !== undefined ? { total } : {}),
      items,
    });
  } catch (err) {
    console.error('[BackupExportChunk] Failed:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'تعذر تصدير دفعة النسخة الاحتياطية.',
    });
  }
});

router.get('/backup/export-proofs', (req, res) => {
  const kind =
    req.query.kind === 'packages'
      ? 'packages'
      : req.query.kind === 'pptx'
        ? 'pptx'
        : 'requests';
  const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0);
  const limit = Math.min(20, Math.max(1, Number.parseInt(String(req.query.limit ?? '8'), 10) || 8));

  const db = getDb();
  const totalRow =
    kind === 'packages'
      ? (db.prepare('SELECT COUNT(*) AS c FROM research_packages').get() as { c: number })
      : kind === 'pptx'
        ? (db.prepare('SELECT COUNT(*) AS c FROM pptx_orders').get() as { c: number })
        : (db
            .prepare('SELECT COUNT(*) AS c FROM research_requests WHERE package_id IS NULL')
            .get() as { c: number });
  const total = Number(totalRow?.c ?? 0);

  const rows =
    kind === 'packages'
      ? (db
          .prepare(
            `SELECT id, package_code AS code, proof_filename, proof_mime_type
             FROM research_packages
             ORDER BY id ASC
             LIMIT ? OFFSET ?`
          )
          .all(limit, offset) as {
          id: number;
          code: string;
          proof_filename: string;
          proof_mime_type: string;
        }[])
      : kind === 'pptx'
        ? (db
            .prepare(
              `SELECT id, order_code AS code, proof_filename, proof_mime_type
               FROM pptx_orders
               ORDER BY id ASC
               LIMIT ? OFFSET ?`
            )
            .all(limit, offset) as {
            id: number;
            code: string;
            proof_filename: string;
            proof_mime_type: string;
          }[])
        : (db
            .prepare(
              `SELECT id, reference_code AS code, proof_filename, proof_mime_type
               FROM research_requests
               WHERE package_id IS NULL
               ORDER BY id ASC
               LIMIT ? OFFSET ?`
            )
            .all(limit, offset) as {
            id: number;
            code: string;
            proof_filename: string;
            proof_mime_type: string;
          }[]);

  const MAX_BATCH_BASE64_BYTES = 6 * 1024 * 1024;
  let totalBytes = 0;
  let processed = 0;
  const items: Array<{
    id: number;
    code: string;
    proof_filename: string;
    proof_mime_type: string;
    proof_base64: string;
  }> = [];

  for (const row of rows) {
    const b64 = readProofAsBase64(row.proof_filename);
    if (b64) {
      if (processed > 0 && totalBytes + b64.length > MAX_BATCH_BASE64_BYTES) {
        break;
      }
      totalBytes += b64.length;
      items.push({
        id: row.id,
        code: row.code,
        proof_filename: row.proof_filename,
        proof_mime_type: row.proof_mime_type,
        proof_base64: b64,
      });
    }
    processed += 1;
  }

  const nextOffset = offset + processed;
  res.json({
    kind,
    offset,
    total,
    nextOffset,
    hasMore: nextOffset < total,
    items,
  });
});

router.get('/backup/csv', (_req, res) => {
  const db = getDb();
  const packages = db
    .prepare(
      `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_packages p
       LEFT JOIN users u ON u.id = p.user_id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all() as (DbResearchPackage & { owner_phone: string; owner_name: string })[];

  const requests = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       LEFT JOIN users u ON u.id = r.user_id
       ORDER BY r.created_at DESC, r.id DESC`
    )
    .all() as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  const pkgCodeMap = new Map<number, string>();
  for (const pkg of packages) {
    pkgCodeMap.set(pkg.id, pkg.package_code);
  }

  const headers = [
    'الرقم المرجعي',
    'النوع',
    'رقم الباكدج',
    'تاريخ الطلب',
    'اسم مقدم الطلب',
    'هاتف الحساب',
    'المدرسة',
    'الإدارة التعليمية',
    'المسار',
    'المادة',
    'عنوان البحث',
    'نظام المشاركة',
    'الطلاب المشاركون',
    'الأسئلة الخمسة',
    'وسيلة الدفع',
    'المبلغ (ج.م)',
    'الحالة',
    'عدد الكلمات',
    'عدد الصفحات',
  ];

  const rows: string[] = [headers.map(csvCell).join(',')];

  for (const pkg of packages) {
    let participantsText = '';
    try {
      const parsed = JSON.parse(pkg.participants_json) as ParticipantRecord[];
      participantsText = parsed
        .map((p) => `${p.name} (س${p.questionNumbers.join(',س')})`)
        .join(' | ');
    } catch {
      participantsText = '';
    }

    rows.push(
      [
        pkg.package_code,
        'باكدج 4 مواد',
        pkg.package_code,
        pkg.created_at,
        pkg.student_name,
        pkg.owner_phone,
        pkg.school_name,
        pkg.educational_admin,
        pkg.track_label,
        `العربية + الإنجليزية + التاريخ + ${pkg.fourth_subject}`,
        `باكدج ${pkg.track_label}`,
        pkg.participation_mode === 'INDIVIDUAL' ? 'فردي' : 'جماعي',
        participantsText,
        'انظر أبحاث الباكدج المرفقة',
        pkg.payment_method === 'VODAFONE_CASH' ? 'فودافون كاش' : 'إنستا باي',
        pkg.payment_amount_egp,
        formatStatusAr(pkg.status),
        '',
        '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  const pptxOrders = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all() as (DbPptxOrder & { owner_phone: string; owner_name: string })[];

  for (const r of requests) {
    let participantsText = '';
    let questionsText = '';
    try {
      const parsed = JSON.parse(r.participants_json) as ParticipantRecord[];
      participantsText = parsed
        .map((p) => `${p.name} (س${p.questionNumbers.join(',س')})`)
        .join(' | ');
    } catch {
      participantsText = '';
    }
    try {
      const qs = JSON.parse(r.questions_json) as string[];
      questionsText = qs.map((q, idx) => `${idx + 1}) ${q}`).join(' | ');
    } catch {
      questionsText = '';
    }

    rows.push(
      [
        r.reference_code,
        r.package_id ? 'بحث ضمن باكدج' : 'بحث مادة واحدة',
        r.package_id ? pkgCodeMap.get(r.package_id) || '' : '',
        r.created_at,
        r.student_name,
        r.owner_phone,
        r.school_name,
        r.educational_admin,
        r.track_label || '',
        r.subject,
        r.research_title,
        r.participation_mode === 'INDIVIDUAL' ? 'فردي' : 'جماعي',
        participantsText,
        questionsText,
        r.payment_method === 'VODAFONE_CASH' ? 'فودافون كاش' : 'إنستا باي',
        r.package_id ? 0 : r.payment_amount_egp,
        formatStatusAr(r.status),
        r.word_count,
        r.page_count,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  for (const p of pptxOrders) {
    rows.push(
      [
        p.order_code,
        'طلب باوربوينت (PPTX)',
        '',
        p.created_at,
        p.owner_name || 'طالب',
        p.owner_phone || '',
        'عرض تقديمي (PPTX)',
        'طلب باوربوينت',
        '',
        p.subject,
        p.title,
        'فردي',
        '',
        `${p.slide_count} شريحة`,
        p.payment_method === 'VODAFONE_CASH' ? 'فودافون كاش' : 'إنستا باي',
        p.payment_amount_egp,
        formatStatusAr(p.status),
        0,
        p.slide_count,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  const dateTag = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="bakaloria-orders-${dateTag}.csv"`
  );
  res.send(`\uFEFF${rows.join('\n')}`);
});

router.post(
  '/backup/import',
  backupUpload.single('backup'),
  (req: AuthenticatedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف النسخة الاحتياطية (JSON أو JSON.GZ).' });
      return;
    }

    let parsed: BackupPayloadInput;
    try {
      const buf = req.file.buffer;
      const isGzip =
        (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) ||
        (req.file.originalname || '').toLowerCase().endsWith('.gz');
      const jsonText = isGzip
        ? zlib.gunzipSync(buf).toString('utf8')
        : buf.toString('utf8');
      parsed = JSON.parse(jsonText) as BackupPayloadInput;
    } catch {
      res.status(400).json({ error: 'ملف النسخة الاحتياطية غير صالح أو تالف.' });
      return;
    }

    if (
      !parsed ||
      !Array.isArray(parsed.users) ||
      !Array.isArray(parsed.packages) ||
      !Array.isArray(parsed.requests) ||
      (parsed.pptxOrders !== undefined && !Array.isArray(parsed.pptxOrders))
    ) {
      res.status(400).json({
        error: 'تنسيق ملف النسخة الاحتياطية غير مكتمل.',
      });
      return;
    }

    const db = getDb();
    const result = importBackupPayload(db, parsed, req.user!.id);

    res.json({
      message: `تمت استعادة النسخة الاحتياطية بنجاح (${result.importedPackages} باكدج جديد، ${result.updatedPackages} باكدج محدّث، ${result.importedRequests} طلب بحث جديد، ${result.updatedRequests} طلب بحث محدّث، ${result.importedPptxOrders} طلب باوربوينت جديد، ${result.updatedPptxOrders} طلب باوربوينت محدّث، ${result.importedUsers} عميل جديد، وتفعيل كلمات المرور لـ ${result.upgradedPasswords} حساب).`,
      importedUsers: result.importedUsers,
      upgradedPasswords: result.upgradedPasswords,
      importedPackages: result.importedPackages,
      updatedPackages: result.updatedPackages,
      importedRequests: result.importedRequests,
      updatedRequests: result.updatedRequests,
      importedPptxOrders: result.importedPptxOrders,
      updatedPptxOrders: result.updatedPptxOrders,
    });
  }
);

router.post('/backup/import-batch', (req: AuthenticatedRequest, res) => {
  const body = req.body as BackupPayloadInput | undefined;
  if (
    !body ||
    (body.users !== undefined && !Array.isArray(body.users)) ||
    (body.packages !== undefined && !Array.isArray(body.packages)) ||
    (body.requests !== undefined && !Array.isArray(body.requests)) ||
    (body.pptxOrders !== undefined && !Array.isArray(body.pptxOrders))
  ) {
    res.status(400).json({
      error: 'تنسيق دفعة النسخة الاحتياطية غير صالح.',
    });
    return;
  }

  const db = getDb();
  const result = importBackupPayload(
    db,
    {
      users: Array.isArray(body.users) ? body.users : [],
      packages: Array.isArray(body.packages) ? body.packages : [],
      requests: Array.isArray(body.requests) ? body.requests : [],
      pptxOrders: Array.isArray(body.pptxOrders) ? body.pptxOrders : [],
    },
    req.user!.id
  );

  res.json(result);
});

router.get('/users', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
         u.id,
         u.full_name,
         u.phone,
         u.role,
         u.created_at,
         u.password_hash,
         COALESCE(u.cloud_synced, 0) AS cloud_synced,
         COALESCE(rs.single_requests_count, 0) AS single_requests_count,
         COALESCE(ps.packages_count, 0) AS packages_count,
         COALESCE(rs.completed_researches_count, 0) AS completed_researches_count,
         (COALESCE(rs.single_paid_egp, 0) + COALESCE(ps.pkg_paid_egp, 0)) AS total_paid_egp,
         CASE
           WHEN rs.last_req_at IS NULL THEN ps.last_pkg_at
           WHEN ps.last_pkg_at IS NULL THEN rs.last_req_at
           WHEN rs.last_req_at >= ps.last_pkg_at THEN rs.last_req_at
           ELSE ps.last_pkg_at
         END AS last_order_at
       FROM users u
       LEFT JOIN (
         SELECT
           user_id,
           SUM(CASE WHEN package_id IS NULL THEN 1 ELSE 0 END) AS single_requests_count,
           SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_researches_count,
           SUM(CASE WHEN package_id IS NULL AND status != 'REJECTED' THEN payment_amount_egp ELSE 0 END) AS single_paid_egp,
           MAX(created_at) AS last_req_at
         FROM research_requests
         GROUP BY user_id
       ) rs ON rs.user_id = u.id
       LEFT JOIN (
         SELECT
           user_id,
           COUNT(*) AS packages_count,
           SUM(CASE WHEN status != 'REJECTED' THEN payment_amount_egp ELSE 0 END) AS pkg_paid_egp,
           MAX(created_at) AS last_pkg_at
         FROM research_packages
         GROUP BY user_id
       ) ps ON ps.user_id = u.id
       ORDER BY CASE WHEN u.role = 'ADMIN' THEN 0 ELSE 1 END, u.created_at DESC, u.id DESC`
    )
    .all() as {
    id: number;
    full_name: string;
    phone: string;
    role: 'STUDENT' | 'ADMIN';
    created_at: string;
    password_hash: string;
    cloud_synced: number;
    single_requests_count: number;
    packages_count: number;
    completed_researches_count: number;
    total_paid_egp: number;
    last_order_at: string | null;
  }[];

  res.json({
    users: rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      phone: row.phone,
      role: row.role,
      createdAt: row.created_at,
      hasPassword: isValidBcryptHash(row.password_hash),
      synced: Boolean(row.cloud_synced),
      singleRequestsCount: Number(row.single_requests_count) || 0,
      packagesCount: Number(row.packages_count) || 0,
      completedResearchesCount: Number(row.completed_researches_count) || 0,
      totalPaidEgp: Number(row.total_paid_egp) || 0,
      lastOrderAt: row.last_order_at || null,
    })),
  });
});

router.get('/users/paged', (req, res) => {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '25'), 10) || 25));
  const rawSearch = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const db = getDb();

  let whereSql = '';
  const whereParams: unknown[] = [];
  if (rawSearch) {
    const likePattern = `%${rawSearch}%`;
    const numericId = /^\d+$/.test(rawSearch) ? Number.parseInt(rawSearch, 10) : -1;
    whereSql = `WHERE (u.full_name LIKE ? OR u.phone LIKE ? OR u.id = ?)`;
    whereParams.push(likePattern, likePattern, numericId);
  }

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS c FROM users u ${whereSql}`)
    .get(...whereParams) as { c: number };
  const total = Number(totalRow?.c ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * limit;

  const unsyncedRow = db
    .prepare(`SELECT COUNT(*) AS c FROM users WHERE COALESCE(cloud_synced, 0) = 0`)
    .get() as { c: number };

  const rows = db
    .prepare(
      `SELECT
         u.id,
         u.full_name,
         u.phone,
         u.role,
         u.created_at,
         u.password_hash,
         COALESCE(u.cloud_synced, 0) AS cloud_synced,
         COALESCE(rs.single_requests_count, 0) AS single_requests_count,
         COALESCE(ps.packages_count, 0) AS packages_count,
         COALESCE(rs.completed_researches_count, 0) AS completed_researches_count,
         (COALESCE(rs.single_paid_egp, 0) + COALESCE(ps.pkg_paid_egp, 0)) AS total_paid_egp,
         CASE
           WHEN rs.last_req_at IS NULL THEN ps.last_pkg_at
           WHEN ps.last_pkg_at IS NULL THEN rs.last_req_at
           WHEN rs.last_req_at >= ps.last_pkg_at THEN rs.last_req_at
           ELSE ps.last_pkg_at
         END AS last_order_at
       FROM users u
       LEFT JOIN (
         SELECT
           user_id,
           SUM(CASE WHEN package_id IS NULL THEN 1 ELSE 0 END) AS single_requests_count,
           SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_researches_count,
           SUM(CASE WHEN package_id IS NULL AND status != 'REJECTED' THEN payment_amount_egp ELSE 0 END) AS single_paid_egp,
           MAX(created_at) AS last_req_at
         FROM research_requests
         GROUP BY user_id
       ) rs ON rs.user_id = u.id
       LEFT JOIN (
         SELECT
           user_id,
           COUNT(*) AS packages_count,
           SUM(CASE WHEN status != 'REJECTED' THEN payment_amount_egp ELSE 0 END) AS pkg_paid_egp,
           MAX(created_at) AS last_pkg_at
         FROM research_packages
         GROUP BY user_id
       ) ps ON ps.user_id = u.id
       ${whereSql}
       ORDER BY CASE WHEN u.role = 'ADMIN' THEN 0 ELSE 1 END, u.created_at DESC, u.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...whereParams, limit, offset) as {
    id: number;
    full_name: string;
    phone: string;
    role: 'STUDENT' | 'ADMIN';
    created_at: string;
    password_hash: string;
    cloud_synced: number;
    single_requests_count: number;
    packages_count: number;
    completed_researches_count: number;
    total_paid_egp: number;
    last_order_at: string | null;
  }[];

  res.json({
    users: rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      phone: row.phone,
      role: row.role,
      createdAt: row.created_at,
      hasPassword: isValidBcryptHash(row.password_hash),
      synced: Boolean(row.cloud_synced),
      singleRequestsCount: Number(row.single_requests_count) || 0,
      packagesCount: Number(row.packages_count) || 0,
      completedResearchesCount: Number(row.completed_researches_count) || 0,
      totalPaidEgp: Number(row.total_paid_egp) || 0,
      lastOrderAt: row.last_order_at || null,
    })),
    total,
    page: safePage,
    limit,
    totalPages,
    cloudUnsyncedCount: Number(unsyncedRow?.c ?? 0),
  });
});

router.get('/cloud-sync-batch', (req: AuthenticatedRequest, res) => {
  const maxUsers = Math.min(200, Math.max(10, Number.parseInt(String(req.query.maxUsers ?? '150'), 10) || 150));
  const maxOrders = Math.min(200, Math.max(10, Number.parseInt(String(req.query.maxOrders ?? '100'), 10) || 100));
  const db = getDb();

  const halfUsers = Math.ceil(maxUsers / 2);
  const newestUsers = db
    .prepare(
      `SELECT u.id, u.full_name, u.phone, u.role, u.created_at, COALESCE(u.cloud_synced, 0) AS cloud_synced
       FROM users u
       WHERE COALESCE(u.cloud_synced, 0) = 0
       ORDER BY u.id DESC
       LIMIT ?`
    )
    .all(halfUsers) as Array<{ id: number; full_name: string; phone: string; role: 'STUDENT' | 'ADMIN'; created_at: string; cloud_synced: number }>;

  const pickedUserIds = new Set(newestUsers.map((u) => u.id));
  const oldestUsers = db
    .prepare(
      `SELECT u.id, u.full_name, u.phone, u.role, u.created_at, COALESCE(u.cloud_synced, 0) AS cloud_synced
       FROM users u
       WHERE COALESCE(u.cloud_synced, 0) = 0
       ORDER BY u.id ASC
       LIMIT ?`
    )
    .all(maxUsers - halfUsers) as Array<{ id: number; full_name: string; phone: string; role: 'STUDENT' | 'ADMIN'; created_at: string; cloud_synced: number }>;

  const combinedUsersRaw = [
    ...newestUsers,
    ...oldestUsers.filter((u) => !pickedUserIds.has(u.id)),
  ];

  const singleRowsNewest = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.package_id IS NULL
         AND (
           COALESCE(r.cloud_synced, 0) = 0
           OR (r.status = 'COMPLETED' AND COALESCE(r.paper_cloud_synced, 0) = 0)
         )
       ORDER BY CASE WHEN r.status = 'COMPLETED' THEN 0 ELSE 1 END ASC, r.id DESC
       LIMIT ?`
    )
    .all(Math.ceil(maxOrders / 2)) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];
  const pickedReqIds = new Set(singleRowsNewest.map((r) => r.id));
  const singleRowsOldest = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.package_id IS NULL
         AND (
           COALESCE(r.cloud_synced, 0) = 0
           OR (r.status = 'COMPLETED' AND COALESCE(r.paper_cloud_synced, 0) = 0)
         )
       ORDER BY CASE WHEN r.status = 'COMPLETED' THEN 0 ELSE 1 END ASC, r.id ASC
       LIMIT ?`
    )
    .all(Math.floor(maxOrders / 2)) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];
  const singleRows = [
    ...singleRowsNewest,
    ...singleRowsOldest.filter((r) => !pickedReqIds.has(r.id)),
  ];

  const packageRows = db
    .prepare(
      `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_packages p
       LEFT JOIN users u ON u.id = p.user_id
       WHERE COALESCE(p.cloud_synced, 0) = 0
          OR EXISTS (
            SELECT 1 FROM research_requests rc
            WHERE rc.package_id = p.id
              AND (COALESCE(rc.cloud_synced, 0) = 0 OR (rc.status = 'COMPLETED' AND COALESCE(rc.paper_cloud_synced, 0) = 0))
          )
       ORDER BY CASE
         WHEN p.status = 'COMPLETED' OR EXISTS (
           SELECT 1 FROM research_requests rc2
           WHERE rc2.package_id = p.id
             AND rc2.status = 'COMPLETED'
             AND (COALESCE(rc2.cloud_synced, 0) = 0 OR COALESCE(rc2.paper_cloud_synced, 0) = 0)
         ) THEN 0 ELSE 1 END ASC, p.id DESC
       LIMIT ?`
    )
    .all(maxOrders) as (DbResearchPackage & { owner_phone: string; owner_name: string })[];

  const pkgIds = packageRows.map((p) => p.id);
  const childrenByPackage = new Map<number, (DbResearchRequest & { owner_phone: string; owner_name: string })[]>();
  if (pkgIds.length > 0) {
    const placeholders = pkgIds.map(() => '?').join(',');
    const childRows = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.package_id IN (${placeholders})
         ORDER BY r.id ASC`
      )
      .all(...pkgIds) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];
    for (const child of childRows) {
      if (!child.package_id) continue;
      const list = childrenByPackage.get(child.package_id) || [];
      list.push(child);
      childrenByPackage.set(child.package_id, list);
    }
  }

  const pptxRowsNewest = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE COALESCE(o.cloud_synced, 0) = 0
       ORDER BY CASE WHEN o.status = 'COMPLETED' THEN 0 ELSE 1 END ASC, o.id DESC
       LIMIT ?`
    )
    .all(Math.ceil(maxOrders / 2)) as (DbPptxOrder & { owner_phone?: string; owner_name?: string })[];
  const pickedPptxIds = new Set(pptxRowsNewest.map((p) => p.id));
  const pptxRowsOldest = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE COALESCE(o.cloud_synced, 0) = 0
       ORDER BY CASE WHEN o.status = 'COMPLETED' THEN 0 ELSE 1 END ASC, o.id ASC
       LIMIT ?`
    )
    .all(Math.floor(maxOrders / 2)) as (DbPptxOrder & { owner_phone?: string; owner_name?: string })[];
  const pptxRows = [
    ...pptxRowsNewest,
    ...pptxRowsOldest.filter((p) => !pickedPptxIds.has(p.id)),
  ];

  const totalUnsyncedUsers = Number(
    (db.prepare(`SELECT COUNT(*) AS c FROM users WHERE COALESCE(cloud_synced, 0) = 0`).get() as { c: number })?.c ?? 0
  );
  const totalUnsyncedOrders =
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM research_requests WHERE COALESCE(cloud_synced, 0) = 0 OR (status = 'COMPLETED' AND COALESCE(paper_cloud_synced, 0) = 0)`
          )
          .get() as { c: number }
      )?.c ?? 0
    ) +
    Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM research_packages WHERE COALESCE(cloud_synced, 0) = 0`).get() as { c: number })?.c ?? 0
    ) +
    Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM pptx_orders WHERE COALESCE(cloud_synced, 0) = 0`).get() as { c: number })?.c ?? 0
    );
  const totalUnsyncedCompleted =
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM research_requests WHERE status = 'COMPLETED' AND (COALESCE(cloud_synced, 0) = 0 OR COALESCE(paper_cloud_synced, 0) = 0)`
          )
          .get() as { c: number }
      )?.c ?? 0
    ) +
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM research_packages WHERE status = 'COMPLETED' AND COALESCE(cloud_synced, 0) = 0`
          )
          .get() as { c: number }
      )?.c ?? 0
    ) +
    Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM pptx_orders WHERE status = 'COMPLETED' AND COALESCE(cloud_synced, 0) = 0`
          )
          .get() as { c: number }
      )?.c ?? 0
    );

  res.json({
    users: combinedUsersRaw.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      phone: row.phone,
      role: row.role,
      createdAt: row.created_at,
      synced: Boolean(row.cloud_synced),
      singleRequestsCount: 0,
      packagesCount: 0,
      completedResearchesCount: 0,
      totalPaidEgp: 0,
      lastOrderAt: null,
    })),
    requests: singleRows.map((row) => serializeRequestRow(row, req.user!.id, true)),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [], req.user!.id, true)
    ),
    pptxOrders: pptxRows.map((row) => serializePptxOrderRow(row, req.user!.id, true)),
    totalUnsyncedUsers,
    totalUnsyncedOrders,
    totalUnsyncedCompleted,
  });
});

router.post('/users/:id/reset-password', (req: AuthenticatedRequest, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'معرف الحساب غير صالح.' });
    return;
  }

  const newPassword =
    typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  if (newPassword.length < 6 || newPassword.length > 128) {
    res.status(400).json({
      error: 'كلمة المرور الجديدة يجب أن تتكون من 6 أحرف على الأقل.',
    });
    return;
  }

  const db = getDb();
  const targetUser = db
    .prepare('SELECT id, full_name, phone, role FROM users WHERE id = ?')
    .get(targetId) as
    | { id: number; full_name: string; phone: string; role: 'STUDENT' | 'ADMIN' }
    | undefined;

  if (!targetUser) {
    res.status(404).json({ error: 'حساب العميل غير موجود.' });
    return;
  }

  if (targetUser.role === 'ADMIN' && targetUser.id !== req.user?.id) {
    res.status(403).json({
      error: 'لا يمكن تعديل كلمة مرور حساب إدارة آخر من هذه الشاشة.',
    });
    return;
  }

  const passwordHash = bcrypt.hashSync(newPassword, 12);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    passwordHash,
    targetUser.id
  );

  res.json({
    message: `تم تحديث وتشفير كلمة المرور الجديدة لحساب ${targetUser.full_name} (${targetUser.phone}) بنجاح.`,
  });
});

router.get('/users/csv', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
         u.id,
         u.full_name,
         u.phone,
         u.role,
         u.created_at,
         (SELECT COUNT(*) FROM research_requests r WHERE r.user_id = u.id AND r.package_id IS NULL) AS single_requests_count,
         (SELECT COUNT(*) FROM research_packages p WHERE p.user_id = u.id) AS packages_count,
         (SELECT COUNT(*) FROM research_requests r WHERE r.user_id = u.id AND r.status = 'COMPLETED') AS completed_researches_count,
         (
           COALESCE((SELECT SUM(r.payment_amount_egp) FROM research_requests r WHERE r.user_id = u.id AND r.package_id IS NULL AND r.status != 'REJECTED'), 0) +
           COALESCE((SELECT SUM(p.payment_amount_egp) FROM research_packages p WHERE p.user_id = u.id AND p.status != 'REJECTED'), 0)
         ) AS total_paid_egp
       FROM users u
       ORDER BY u.id ASC`
    )
    .all() as {
    id: number;
    full_name: string;
    phone: string;
    role: 'STUDENT' | 'ADMIN';
    created_at: string;
    single_requests_count: number;
    packages_count: number;
    completed_researches_count: number;
    total_paid_egp: number;
  }[];

  const headers = [
    'رقم الحساب',
    'الاسم الكامل',
    'رقم الهاتف',
    'نوع الحساب',
    'تاريخ التسجيل',
    'أبحاث المادة الواحدة',
    'الباكدجات (4 مواد)',
    'الأبحاث المكتملة',
    'إجمالي المدفوعات (ج.م)',
  ];

  const csvLines = [
    headers.map(csvCell).join(','),
    ...rows.map((row) =>
      [
        row.id,
        row.full_name,
        row.phone,
        row.role === 'ADMIN' ? 'أدمن' : 'طالب',
        row.created_at,
        row.single_requests_count,
        row.packages_count,
        row.completed_researches_count,
        row.total_paid_egp,
      ]
        .map(csvCell)
        .join(',')
    ),
  ];

  const dateTag = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="bakaloria-clients-${dateTag}.csv"`
  );
  res.send(`\uFEFF${csvLines.join('\n')}`);
});

router.get('/cloud-sync-papers', (req, res) => {
  const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? '0'), 10) || 0);
  const limit = Math.min(60, Math.max(1, Number.parseInt(String(req.query.limit ?? '25'), 10) || 25));
  const onlyUnsynced = req.query.onlyUnsynced === '1' || req.query.onlyUnsynced === 'true';

  const db = getDb();
  const unsyncedFilter = onlyUnsynced ? 'AND COALESCE(r.paper_cloud_synced, 0) = 0' : '';

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM research_requests r
       WHERE r.status = 'COMPLETED'
         AND r.research_content_json IS NOT NULL
         AND TRIM(r.research_content_json) != ''
         ${unsyncedFilter}`
    )
    .get() as { c: number };
  const total = Number(totalRow?.c ?? 0);

  const rows = db
    .prepare(
      `SELECT
         r.id,
         r.reference_code,
         r.package_id,
         p.package_code AS package_code,
         r.subject,
         r.research_title,
         r.main_research_question,
         r.team_name,
         r.supervisor_name,
         r.questions_json,
         r.participants_json,
         r.research_content_json,
         r.pdf_url,
         r.word_count,
         r.page_count,
         COALESCE(r.paper_cloud_synced, 0) AS paper_cloud_synced
       FROM research_requests r
       LEFT JOIN research_packages p ON p.id = r.package_id
       WHERE r.status = 'COMPLETED'
         AND r.research_content_json IS NOT NULL
         AND TRIM(r.research_content_json) != ''
         ${unsyncedFilter}
       ORDER BY r.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(limit, offset) as Array<{
    id: number;
    reference_code: string;
    package_id: number | null;
    package_code: string | null;
    subject: string;
    research_title: string;
    main_research_question: string | null;
    team_name: string | null;
    supervisor_name: string | null;
    questions_json: string;
    participants_json: string;
    research_content_json: string | null;
    pdf_url: string | null;
    word_count: number;
    page_count: number;
    paper_cloud_synced: number;
  }>;

  const items: Array<{
    referenceCode: string;
    packageCode: string | null;
    subject: string;
    researchTitle: string;
    mainResearchQuestion: string | null;
    teamName: string | null;
    supervisorName: string | null;
    questions: string[];
    participants: ParticipantRecord[];
    wordCount: number;
    pageCount: number;
    pdfUrl: string | null;
    synced: boolean;
    paper: unknown;
  }> = [];

  for (const row of rows) {
    const parsedPaper = parseCompleteResearchPaper(row.research_content_json);
    if (!parsedPaper) continue;

    let questions: string[] = [];
    let participants: ParticipantRecord[] = [];
    try {
      const q = JSON.parse(row.questions_json || '[]');
      if (Array.isArray(q)) questions = q.map((item) => String(item ?? '')).filter(Boolean).slice(0, 5);
    } catch {
      questions = [];
    }
    try {
      const p = JSON.parse(row.participants_json || '[]');
      if (Array.isArray(p)) participants = (p as ParticipantRecord[]).slice(0, 5);
    } catch {
      participants = [];
    }

    items.push({
      referenceCode: row.reference_code,
      packageCode: row.package_code || null,
      subject: row.subject,
      researchTitle: row.research_title,
      mainResearchQuestion: row.main_research_question || null,
      teamName: row.team_name || null,
      supervisorName: row.supervisor_name || null,
      questions,
      participants,
      wordCount: Number(row.word_count) || parsedPaper.totalWordCount || 0,
      pageCount: Number(row.page_count) || 0,
      pdfUrl: sanitizeCloudUrl(row.pdf_url),
      synced: Boolean(row.paper_cloud_synced),
      paper: parsedPaper,
    });
  }

  const nextOffset = offset + rows.length;
  res.json({
    total,
    offset,
    nextOffset,
    hasMore: nextOffset < total,
    items,
  });
});

router.get('/requests/:id/paper', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare(
      `SELECT
         r.id,
         r.reference_code,
         r.package_id,
         p.package_code AS package_code,
         r.subject,
         r.research_title,
         r.main_research_question,
         r.team_name,
         r.supervisor_name,
         r.questions_json,
         r.participants_json,
         r.research_content_json,
         r.pdf_url,
         r.word_count,
         r.page_count,
         COALESCE(r.paper_cloud_synced, 0) AS paper_cloud_synced
       FROM research_requests r
       LEFT JOIN research_packages p ON p.id = r.package_id
       WHERE r.id = ? AND r.status = 'COMPLETED'`
    )
    .get(id) as
    | {
        id: number;
        reference_code: string;
        package_id: number | null;
        package_code: string | null;
        subject: string;
        research_title: string;
        main_research_question: string | null;
        team_name: string | null;
        supervisor_name: string | null;
        questions_json: string;
        participants_json: string;
        research_content_json: string | null;
        pdf_url: string | null;
        word_count: number;
        page_count: number;
        paper_cloud_synced: number;
      }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب المكتمل غير موجود.' });
    return;
  }

  const parsedPaper = parseCompleteResearchPaper(row.research_content_json);
  if (!parsedPaper) {
    res.json({ item: null });
    return;
  }

  let questions: string[] = [];
  let participants: ParticipantRecord[] = [];
  try {
    const q = JSON.parse(row.questions_json || '[]');
    if (Array.isArray(q)) questions = q.map((item) => String(item ?? '')).filter(Boolean).slice(0, 5);
  } catch {
    questions = [];
  }
  try {
    const p = JSON.parse(row.participants_json || '[]');
    if (Array.isArray(p)) participants = (p as ParticipantRecord[]).slice(0, 5);
  } catch {
    participants = [];
  }

  res.json({
    item: {
      referenceCode: row.reference_code,
      packageCode: row.package_code || null,
      subject: row.subject,
      researchTitle: row.research_title,
      mainResearchQuestion: row.main_research_question || null,
      teamName: row.team_name || null,
      supervisorName: row.supervisor_name || null,
      questions,
      participants,
      wordCount: Number(row.word_count) || parsedPaper.totalWordCount || 0,
      pageCount: Number(row.page_count) || 0,
      pdfUrl: sanitizeCloudUrl(row.pdf_url),
      synced: Boolean(row.paper_cloud_synced),
      paper: parsedPaper,
    },
  });
});

router.get('/cloud-storage-pending', (req: AuthenticatedRequest, res) => {
  const limit = Math.min(
    25,
    Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20)
  );
  const db = getDb();

  const pkgProofRows = db
    .prepare(
      `SELECT id, package_code AS reference_code, proof_filename, proof_mime_type
       FROM research_packages
       WHERE (receipt_url IS NULL OR TRIM(receipt_url) = '')
         AND proof_filename IS NOT NULL
         AND proof_filename NOT LIKE 'cloud_restored_%'
         AND LOWER(COALESCE(proof_mime_type, '')) LIKE 'image/%'
       ORDER BY id DESC`
    )
    .all() as Array<{
    id: number;
    reference_code: string;
    proof_filename: string;
    proof_mime_type: string;
  }>;

  const singleProofRows = db
    .prepare(
      `SELECT id, reference_code, proof_filename, proof_mime_type
       FROM research_requests
       WHERE package_id IS NULL
         AND (receipt_url IS NULL OR TRIM(receipt_url) = '')
         AND proof_filename IS NOT NULL
         AND proof_filename NOT LIKE 'cloud_restored_%'
         AND LOWER(COALESCE(proof_mime_type, '')) LIKE 'image/%'
       ORDER BY id DESC`
    )
    .all() as Array<{
    id: number;
    reference_code: string;
    proof_filename: string;
    proof_mime_type: string;
  }>;

  const pptxProofRows = db
    .prepare(
      `SELECT id, order_code AS reference_code, proof_filename, proof_mime_type
       FROM pptx_orders
       WHERE (receipt_url IS NULL OR TRIM(receipt_url) = '')
         AND proof_filename IS NOT NULL
         AND proof_filename NOT LIKE 'cloud_restored_%'
         AND LOWER(COALESCE(proof_mime_type, '')) LIKE 'image/%'
       ORDER BY id DESC`
    )
    .all() as Array<{
    id: number;
    reference_code: string;
    proof_filename: string;
    proof_mime_type: string;
  }>;

  const eligibleReceipts: Array<{
    orderKind: 'PACKAGE' | 'SINGLE' | 'PPTX';
    id: number;
    referenceCode: string;
    proofUrl: string;
    proofMimeType: string;
  }> = [];

  for (const row of pkgProofRows) {
    try {
      const p = resolveSafeProofPath(row.proof_filename);
      if (fs.existsSync(p)) {
        eligibleReceipts.push({
          orderKind: 'PACKAGE',
          id: row.id,
          referenceCode: row.reference_code,
          proofUrl: `/api/requests/packages/${row.id}/proof`,
          proofMimeType: row.proof_mime_type || 'image/jpeg',
        });
      }
    } catch {
      // ignore invalid proof paths
    }
  }
  for (const row of singleProofRows) {
    try {
      const p = resolveSafeProofPath(row.proof_filename);
      if (fs.existsSync(p)) {
        eligibleReceipts.push({
          orderKind: 'SINGLE',
          id: row.id,
          referenceCode: row.reference_code,
          proofUrl: `/api/requests/${row.id}/proof`,
          proofMimeType: row.proof_mime_type || 'image/jpeg',
        });
      }
    } catch {
      // ignore invalid proof paths
    }
  }
  for (const row of pptxProofRows) {
    try {
      const p = resolveSafeProofPath(row.proof_filename);
      if (fs.existsSync(p)) {
        eligibleReceipts.push({
          orderKind: 'PPTX',
          id: row.id,
          referenceCode: row.reference_code,
          proofUrl: `/api/requests/pptx/${row.id}/proof`,
          proofMimeType: row.proof_mime_type || 'image/jpeg',
        });
      }
    } catch {
      // ignore invalid proof paths
    }
  }

  const completedPdfRows = db
    .prepare(
      `SELECT r.id, r.reference_code, p.package_code AS package_code,
              r.subject, r.research_title, r.pdf_filename, r.research_content_json
       FROM research_requests r
       LEFT JOIN research_packages p ON p.id = r.package_id
       WHERE r.status = 'COMPLETED'
         AND (r.pdf_url IS NULL OR TRIM(r.pdf_url) = '')
       ORDER BY r.id DESC`
    )
    .all() as Array<{
    id: number;
    reference_code: string;
    package_code: string | null;
    subject: string;
    research_title: string;
    pdf_filename: string | null;
    research_content_json: string | null;
  }>;

  const eligiblePdfs: Array<{
    id: number;
    referenceCode: string;
    packageCode: string | null;
    subject: string;
    researchTitle: string;
  }> = [];

  for (const row of completedPdfRows) {
    let available = false;
    if (row.pdf_filename) {
      try {
        const p = resolveSafePdfPath(row.pdf_filename);
        if (fs.existsSync(p) || hasArchivedPdf(row.pdf_filename)) {
          available = true;
        }
      } catch {
        // ignore invalid path
      }
    }
    if (!available && row.research_content_json && parseCompleteResearchPaper(row.research_content_json) !== null) {
      available = true;
    }
    if (available) {
      eligiblePdfs.push({
        id: row.id,
        referenceCode: row.reference_code,
        packageCode: row.package_code || null,
        subject: row.subject,
        researchTitle: row.research_title,
      });
    }
  }

  const completedPptxRows = db
    .prepare(
      `SELECT id, order_code AS reference_code, subject, title, pptx_filename
       FROM pptx_orders
       WHERE status = 'COMPLETED'
         AND (pptx_url IS NULL OR TRIM(pptx_url) = '')
         AND pptx_filename IS NOT NULL
       ORDER BY id DESC`
    )
    .all() as Array<{
    id: number;
    reference_code: string;
    subject: string;
    title: string;
    pptx_filename: string | null;
  }>;

  const eligiblePptxFiles: Array<{
    id: number;
    referenceCode: string;
    subject: string;
    title: string;
  }> = [];

  for (const row of completedPptxRows) {
    if (!row.pptx_filename) continue;
    try {
      const p = resolveSafePptxPath(row.pptx_filename);
      if (fs.existsSync(p)) {
        eligiblePptxFiles.push({
          id: row.id,
          referenceCode: row.reference_code,
          subject: row.subject,
          title: row.title,
        });
      }
    } catch {
      // ignore invalid path
    }
  }

  res.json({
    receipts: eligibleReceipts.slice(0, limit),
    pdfs: eligiblePdfs.slice(0, limit),
    pptxFiles: eligiblePptxFiles.slice(0, limit),
    totalPendingReceipts: eligibleReceipts.length,
    totalPendingPdfs: eligiblePdfs.length,
    totalPendingPptx: eligiblePptxFiles.length,
  });
});

router.post('/cloud-mark-synced', (req: AuthenticatedRequest, res) => {
  const clientPhones = Array.isArray(req.body?.clientPhones)
    ? req.body.clientPhones
        .map((p: unknown) => (typeof p === 'string' ? normalizePhone(p) : ''))
        .filter((p: string) => p.length >= 8)
    : [];
  const packageCodes = Array.isArray(req.body?.packageCodes)
    ? req.body.packageCodes
        .map((c: unknown) => (typeof c === 'string' ? c.trim() : ''))
        .filter(Boolean)
    : [];
  const requestRefs = Array.isArray(req.body?.requestRefs)
    ? req.body.requestRefs
        .map((r: unknown) => (typeof r === 'string' ? r.trim() : ''))
        .filter(Boolean)
    : [];
  const pptxRefs = Array.isArray(req.body?.pptxRefs)
    ? req.body.pptxRefs
        .map((r: unknown) => (typeof r === 'string' ? r.trim() : ''))
        .filter(Boolean)
    : [];
  const paperRefs = Array.isArray(req.body?.paperRefs)
    ? req.body.paperRefs
        .map((r: unknown) => (typeof r === 'string' ? r.trim() : ''))
        .filter(Boolean)
    : [];

  const receiptUrlsRaw =
    req.body?.receiptUrls && typeof req.body.receiptUrls === 'object'
      ? (req.body.receiptUrls as Record<string, unknown>)
      : {};
  const pdfUrlsRaw =
    req.body?.pdfUrls && typeof req.body.pdfUrls === 'object'
      ? (req.body.pdfUrls as Record<string, unknown>)
      : {};
  const pptxUrlsRaw =
    req.body?.pptxUrls && typeof req.body.pptxUrls === 'object'
      ? (req.body.pptxUrls as Record<string, unknown>)
      : {};

  const db = getDb();
  const markUserStmt = db.prepare('UPDATE users SET cloud_synced = 1 WHERE phone = ?');
  const markPkgStmt = db.prepare(
    'UPDATE research_packages SET cloud_synced = 1 WHERE package_code = ?'
  );
  const markReqStmt = db.prepare(
    'UPDATE research_requests SET cloud_synced = 1 WHERE reference_code = ?'
  );
  const markPptxStmt = db.prepare(
    'UPDATE pptx_orders SET cloud_synced = 1 WHERE order_code = ?'
  );
  const markPaperStmt = db.prepare(
    'UPDATE research_requests SET paper_cloud_synced = 1 WHERE reference_code = ?'
  );
  const setPkgReceiptUrlStmt = db.prepare(
    'UPDATE research_packages SET receipt_url = ?, cloud_synced = 1 WHERE package_code = ?'
  );
  const setChildrenReceiptUrlStmt = db.prepare(
    `UPDATE research_requests
     SET receipt_url = COALESCE(NULLIF(TRIM(receipt_url), ''), ?)
     WHERE package_id = (SELECT id FROM research_packages WHERE package_code = ?)`
  );
  const setReqReceiptUrlStmt = db.prepare(
    'UPDATE research_requests SET receipt_url = ?, cloud_synced = 1 WHERE reference_code = ?'
  );
  const setPptxReceiptUrlStmt = db.prepare(
    'UPDATE pptx_orders SET receipt_url = ?, cloud_synced = 1 WHERE order_code = ?'
  );
  const setReqPdfUrlStmt = db.prepare(
    'UPDATE research_requests SET pdf_url = ?, paper_cloud_synced = 1, cloud_synced = 1 WHERE reference_code = ?'
  );
  const setPptxFileUrlStmt = db.prepare(
    'UPDATE pptx_orders SET pptx_url = ?, cloud_synced = 1 WHERE order_code = ?'
  );

  let markedUrls = 0;
  const tx = db.transaction(() => {
    for (const phone of clientPhones) markUserStmt.run(phone);
    for (const code of packageCodes) markPkgStmt.run(code);
    for (const ref of requestRefs) markReqStmt.run(ref);
    for (const ref of pptxRefs) markPptxStmt.run(ref);
    for (const ref of paperRefs) markPaperStmt.run(ref);

    for (const [code, rawUrl] of Object.entries(receiptUrlsRaw)) {
      const cleanCode = code.trim();
      const safeUrl = sanitizeCloudUrl(rawUrl);
      if (!cleanCode || !safeUrl) continue;
      if (cleanCode.startsWith('PKG-')) {
        setPkgReceiptUrlStmt.run(safeUrl, cleanCode);
        setChildrenReceiptUrlStmt.run(safeUrl, cleanCode);
      } else if (cleanCode.startsWith('PPT-')) {
        setPptxReceiptUrlStmt.run(safeUrl, cleanCode);
      } else {
        setReqReceiptUrlStmt.run(safeUrl, cleanCode);
      }
      markedUrls += 1;
    }

    for (const [ref, rawUrl] of Object.entries(pdfUrlsRaw)) {
      const cleanRef = ref.trim();
      const safeUrl = sanitizeCloudUrl(rawUrl);
      if (!cleanRef || !safeUrl) continue;
      setReqPdfUrlStmt.run(safeUrl, cleanRef);
      markedUrls += 1;
    }

    for (const [ref, rawUrl] of Object.entries(pptxUrlsRaw)) {
      const cleanRef = ref.trim();
      const safeUrl = sanitizeCloudUrl(rawUrl);
      if (!cleanRef || !safeUrl) continue;
      setPptxFileUrlStmt.run(safeUrl, cleanRef);
      markedUrls += 1;
    }
  });
  tx();

  res.json({
    ok: true,
    markedClients: clientPhones.length,
    markedPackages: packageCodes.length,
    markedRequests: requestRefs.length,
    markedPptxOrders: pptxRefs.length,
    markedPapers: paperRefs.length,
    markedUrls,
  });
});

router.post('/cloud-restore', (req: AuthenticatedRequest, res) => {
  const clients = Array.isArray(req.body?.clients) ? req.body.clients : [];
  const rawOrders = Array.isArray(req.body?.orders) ? req.body.orders : [];
  const rawPptxOrders = Array.isArray(req.body?.pptxOrders) ? req.body.pptxOrders : [];
  const papers = Array.isArray(req.body?.papers) ? req.body.papers : [];

  // Process PACKAGE orders before SINGLE/child/PPTX orders so package_id links cleanly in one pass
  const orders = [...rawOrders].sort((a, b) => {
    const aPkg = a?.orderKind === 'PACKAGE' ? 0 : 1;
    const bPkg = b?.orderKind === 'PACKAGE' ? 0 : 1;
    return aPkg - bPkg;
  });

  const db = getDb();
  let restoredUsers = 0;
  let restoredStudentUsers = 0;
  let restoredPackages = 0;
  let restoredRequests = 0;
  let restoredPptxOrders = 0;
  let restoredPapers = 0;

  const existingUsers = db
    .prepare('SELECT id, phone FROM users')
    .all() as { id: number; phone: string }[];
  const phoneToUserId = new Map<string, number>(
    existingUsers.map((u) => [u.phone, u.id])
  );

  const existingPkgMap = new Map(
    (
      db
        .prepare(
          `SELECT id, package_code, user_id, status, promo_code,
                  discount_amount_egp, payment_amount_egp,
                  team_name, supervisor_name, participants_json, receipt_url
           FROM research_packages`
        )
        .all() as {
        id: number;
        package_code: string;
        user_id: number;
        status: string;
        promo_code: string | null;
        discount_amount_egp: number;
        payment_amount_egp: number;
        team_name: string | null;
        supervisor_name: string | null;
        participants_json: string;
        receipt_url: string | null;
      }[]
    ).map((p) => [p.package_code, p])
  );
  const existingReqMap = new Map(
    (
      db
        .prepare(
          `SELECT id, reference_code, user_id, package_id, status,
                  main_research_question, team_name, supervisor_name,
                  participants_json, questions_json, research_content_json,
                  receipt_url, pdf_url, word_count, page_count
           FROM research_requests`
        )
        .all() as {
        id: number;
        reference_code: string;
        user_id: number;
        package_id: number | null;
        status: string;
        main_research_question: string | null;
        team_name: string | null;
        supervisor_name: string | null;
        participants_json: string;
        questions_json: string;
        research_content_json: string | null;
        receipt_url: string | null;
        pdf_url: string | null;
        word_count: number;
        page_count: number;
      }[]
    ).map((r) => [r.reference_code, r])
  );

  const reqByCodeMapReady = true;
  const existingPptxMap = new Map(
    (
      db
        .prepare(
          `SELECT id, order_code, user_id, status, slide_count, receipt_url, pptx_url
           FROM pptx_orders`
        )
        .all() as {
        id: number;
        order_code: string;
        user_id: number;
        status: string;
        slide_count: number;
        receipt_url: string | null;
        pptx_url: string | null;
      }[]
    ).map((p) => [p.order_code, p])
  );
  void reqByCodeMapReady;

  const insertUserStmt = db.prepare(
    `INSERT INTO users (full_name, phone, password_hash, role, created_at, cloud_synced)
     VALUES (?, ?, ?, ?, ?, 1)`
  );
  const insertPkgStmt = db.prepare(
    `INSERT INTO research_packages (
      package_code, user_id, student_name, school_name, educational_admin,
      track_id, track_label, fourth_subject, team_name, supervisor_name,
      participation_mode, participants_json,
      payment_method, payment_amount_egp, promo_code, discount_amount_egp,
      proof_filename, proof_original_name, proof_mime_type, sender_phone, receipt_url, status, created_at, updated_at, cloud_synced
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  );
  const updatePkgStatusStmt = db.prepare(
    `UPDATE research_packages SET status = ?, cloud_synced = 1, updated_at = datetime('now') WHERE id = ?`
  );
  const updatePkgUrlsStmt = db.prepare(
    `UPDATE research_packages
     SET receipt_url = COALESCE(NULLIF(TRIM(receipt_url), ''), ?),
         cloud_synced = 1
     WHERE id = ?`
  );
  const updatePkgMetaStmt = db.prepare(
    `UPDATE research_packages
     SET team_name = COALESCE(NULLIF(TRIM(team_name), ''), ?),
         supervisor_name = COALESCE(NULLIF(TRIM(supervisor_name), ''), ?),
         participants_json = CASE
           WHEN participants_json IS NULL OR TRIM(participants_json) IN ('', '[]')
           THEN ?
           ELSE participants_json
         END,
         updated_at = datetime('now')
     WHERE id = ?`
  );
  const insertPptxRestoreStmt = db.prepare(
    `INSERT INTO pptx_orders (
      order_code, user_id, source_type, source_request_id, source_original_name,
      title, subject, language, slide_count,
      payment_method, payment_amount_egp,
      proof_filename, proof_original_name, proof_mime_type, sender_phone, receipt_url,
      pptx_url, status, created_at, updated_at, cloud_synced
    ) VALUES (?, ?, ?, NULL, NULL, ?, ?, 'AR', ?, ?, ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, ?, 1)`
  );
  const updatePptxStatusRestoreStmt = db.prepare(
    `UPDATE pptx_orders
     SET status = ?,
         cloud_synced = 1,
         updated_at = datetime('now')
     WHERE id = ?`
  );
  const updatePptxUrlsRestoreStmt = db.prepare(
    `UPDATE pptx_orders
     SET receipt_url = COALESCE(NULLIF(TRIM(receipt_url), ''), ?),
         pptx_url = COALESCE(NULLIF(TRIM(pptx_url), ''), ?),
         cloud_synced = 1
     WHERE id = ?`
  );
  const updatePptxOwnerRestoreStmt = db.prepare(
    `UPDATE pptx_orders SET user_id = ? WHERE id = ?`
  );
  const updatePkgOwnerStmt = db.prepare(
    `UPDATE research_packages SET user_id = ? WHERE id = ?`
  );
  const insertPromoStmt = db.prepare(
    `INSERT OR IGNORE INTO promo_code_usages (
      promo_code, package_id, user_id, discount_amount_egp, payment_amount_egp, confirmed_at
    ) VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertReqStmt = db.prepare(
    `INSERT INTO research_requests (
      reference_code, user_id, package_id, track_label, student_name,
      school_name, educational_admin, subject, research_title,
      main_research_question, team_name, supervisor_name,
      participation_mode, participants_json, questions_json,
      payment_method, payment_amount_egp, proof_filename,
      proof_original_name, proof_mime_type, sender_phone, receipt_url, pdf_url, status, word_count,
      page_count, created_at, updated_at, cloud_synced
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  );
  const updateReqStatusStmt = db.prepare(
    `UPDATE research_requests
     SET status = ?,
         cloud_synced = 1,
         word_count = CASE WHEN ? > 0 THEN ? ELSE word_count END,
         page_count = CASE WHEN ? > 0 THEN ? ELSE page_count END,
         updated_at = datetime('now')
     WHERE id = ?`
  );
  const updateReqUrlsStmt = db.prepare(
    `UPDATE research_requests
     SET receipt_url = COALESCE(NULLIF(TRIM(receipt_url), ''), ?),
         pdf_url = COALESCE(NULLIF(TRIM(pdf_url), ''), ?),
         cloud_synced = 1
     WHERE id = ?`
  );
  const updateReqMetaStmt = db.prepare(
    `UPDATE research_requests
     SET package_id = COALESCE(package_id, ?),
         main_research_question = COALESCE(NULLIF(TRIM(main_research_question), ''), ?),
         team_name = COALESCE(NULLIF(TRIM(team_name), ''), ?),
         supervisor_name = COALESCE(NULLIF(TRIM(supervisor_name), ''), ?),
         participants_json = CASE
           WHEN participants_json IS NULL OR TRIM(participants_json) IN ('', '[]')
           THEN ?
           ELSE participants_json
         END,
         questions_json = CASE
           WHEN questions_json IS NULL OR TRIM(questions_json) IN ('', '[]')
           THEN ?
           ELSE questions_json
         END
     WHERE id = ?`
  );
  const updateReqOwnerStmt = db.prepare(
    `UPDATE research_requests SET user_id = ? WHERE id = ?`
  );
  const updateReqPaperStmt = db.prepare(
    `UPDATE research_requests
     SET research_content_json = ?,
         status = 'COMPLETED',
         cloud_synced = 1,
         paper_cloud_synced = 1,
         pdf_url = COALESCE(NULLIF(TRIM(pdf_url), ''), ?),
         word_count = CASE WHEN ? > word_count THEN ? ELSE word_count END,
         page_count = CASE WHEN ? > page_count THEN ? ELSE page_count END,
         main_research_question = COALESCE(NULLIF(TRIM(main_research_question), ''), ?),
         team_name = COALESCE(NULLIF(TRIM(team_name), ''), ?),
         supervisor_name = COALESCE(NULLIF(TRIM(supervisor_name), ''), ?),
         participants_json = CASE
           WHEN participants_json IS NULL OR TRIM(participants_json) IN ('', '[]')
           THEN ?
           ELSE participants_json
         END,
         questions_json = CASE
           WHEN questions_json IS NULL OR TRIM(questions_json) IN ('', '[]')
           THEN ?
           ELSE questions_json
         END,
         completed_at = COALESCE(completed_at, datetime('now')),
         updated_at = datetime('now')
     WHERE id = ?`
  );

  const safeJsonArrayStr = (val: unknown, maxItems = 5): string => {
    if (!Array.isArray(val) || val.length === 0) return '[]';
    try {
      return JSON.stringify(val.slice(0, maxItems));
    } catch {
      return '[]';
    }
  };

  const resolveSafeCloudIso = (localCreatedAt: unknown, createdAt: unknown): string => {
    if (typeof localCreatedAt === 'string' && localCreatedAt.trim()) {
      return localCreatedAt.trim().slice(0, 40);
    }
    if (typeof createdAt === 'string' && createdAt.trim()) {
      return createdAt.trim().slice(0, 40);
    }
    if (createdAt && typeof createdAt === 'object') {
      const sec =
        typeof (createdAt as { seconds?: unknown }).seconds === 'number'
          ? (createdAt as { seconds: number }).seconds
          : typeof (createdAt as { _seconds?: unknown })._seconds === 'number'
            ? (createdAt as { _seconds: number })._seconds
            : null;
      if (sec !== null && Number.isFinite(sec)) {
        return new Date(sec * 1000).toISOString().slice(0, 40);
      }
    }
    return new Date().toISOString();
  };

  const shouldCloudUpgrade = (
    currentStatus: string,
    cloudStatus: string,
    currentHasContent = false
  ): boolean => {
    if (currentStatus === 'COMPLETED') return false;
    if (cloudStatus === 'COMPLETED') return true;
    if (currentHasContent) return false;
    if (cloudStatus === 'PENDING_PAYMENT_REVIEW') return false;
    if (currentStatus === 'PENDING_PAYMENT_REVIEW' && cloudStatus !== 'PENDING_PAYMENT_REVIEW') {
      return true;
    }
    if (currentStatus === 'FAILED' && cloudStatus === 'REJECTED') return true;
    return false;
  };

  const touchedPackageIds = new Set<number>();
  let updatedUrls = 0;
  let upgradedToCompleted = 0;

  const tx = db.transaction(() => {
    for (const c of clients) {
      const phone = typeof c?.phone === 'string' ? normalizePhone(c.phone) : '';
      if (phone.length < 8 || phone === '00000000') continue;

      if (phoneToUserId.has(phone)) {
        continue;
      }

      const safeRole = c?.role === 'ADMIN' ? 'ADMIN' : 'STUDENT';
      const fullName =
        typeof c?.fullName === 'string' && c.fullName.trim().length >= 2
          ? c.fullName.trim().slice(0, 100)
          : 'طالب';
      const registeredAt = resolveSafeCloudIso(c?.registeredAt, c?.createdAt);

      const info = insertUserStmt.run(
        fullName,
        phone,
        'NEEDS_PASSWORD_SETUP',
        safeRole,
        registeredAt
      );

      phoneToUserId.set(phone, Number(info.lastInsertRowid));
      restoredUsers += 1;
      if (safeRole === 'STUDENT') {
        restoredStudentUsers += 1;
      }
    }

    for (const o of orders) {
      const refCode = typeof o?.referenceCode === 'string' ? o.referenceCode.trim() : '';
      if (!refCode) continue;

      const phone = typeof o?.ownerPhone === 'string' ? normalizePhone(o.ownerPhone) : '';
      const rawSenderPhone =
        typeof (o?.senderPhone ?? o?.sender_phone) === 'string'
          ? normalizePhone(String(o?.senderPhone ?? o?.sender_phone))
          : '';
      const senderPhoneClean =
        rawSenderPhone.length >= 10 && rawSenderPhone.length <= 20 ? rawSenderPhone : null;
      const ownerId = phone ? phoneToUserId.get(phone) : undefined;
      const targetUserId = ownerId || req.user!.id;
      const receiptUrlClean = sanitizeCloudUrl(o?.receiptUrl);
      const pdfUrlClean = sanitizeCloudUrl(o?.pdfUrl);
      const pptxUrlClean = sanitizeCloudUrl(o?.pptxUrl);
      const hasPaperFlag = o?.hasResearchPaper === true;

      let safeStatus = VALID_STATUSES.includes(o?.status)
        ? o.status === 'GENERATING'
          ? 'FAILED'
          : o.status
        : 'PENDING_PAYMENT_REVIEW';
      if (pdfUrlClean || pptxUrlClean || hasPaperFlag) {
        safeStatus = 'COMPLETED';
      }

      const safeCreatedAt = resolveSafeCloudIso(o?.localCreatedAt, o?.createdAt);
      const paymentMethod = o?.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH';
      const participationMode = o?.participationMode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL';
      const teamName =
        typeof o?.teamName === 'string' && o.teamName.trim()
          ? o.teamName.trim().slice(0, 160)
          : null;
      const supervisorName =
        typeof o?.supervisorName === 'string' && o.supervisorName.trim()
          ? o.supervisorName.trim().slice(0, 160)
          : null;
      const participantsJson = safeJsonArrayStr(o?.participants, 5);

      if (o?.orderKind === 'PACKAGE') {
        const promoCodeClean =
          typeof o?.promoCode === 'string' && o.promoCode.trim()
            ? o.promoCode.trim().toUpperCase().slice(0, 32)
            : null;
        const discountEgp = promoCodeClean
          ? Number.isFinite(Number(o?.discountAmountEgp)) && Number(o?.discountAmountEgp) >= 0
            ? Number(o.discountAmountEgp)
            : settings.PACKAGE_PROMO_DISCOUNT_EGP
          : 0;
        const pkgPaymentAmount =
          Number.isFinite(Number(o?.paymentAmountEgp)) && Number(o?.paymentAmountEgp) >= 0
            ? Number(o.paymentAmountEgp)
            : settings.PACKAGE_PRICE_EGP;

        const existingPkg = existingPkgMap.get(refCode);
        if (existingPkg) {
          if (ownerId && existingPkg.user_id === req.user!.id && ownerId !== req.user!.id) {
            updatePkgOwnerStmt.run(ownerId, existingPkg.id);
            existingPkg.user_id = ownerId;
          }
          if (shouldCloudUpgrade(existingPkg.status, safeStatus)) {
            updatePkgStatusStmt.run(safeStatus, existingPkg.id);
            existingPkg.status = safeStatus;
            restoredPackages += 1;
            if (safeStatus === 'COMPLETED') upgradedToCompleted += 1;
          }
          if (receiptUrlClean && !existingPkg.receipt_url) {
            updatePkgUrlsStmt.run(receiptUrlClean, existingPkg.id);
            existingPkg.receipt_url = receiptUrlClean;
            updatedUrls += 1;
          }
          if (
            (teamName && !existingPkg.team_name) ||
            (supervisorName && !existingPkg.supervisor_name) ||
            (participantsJson !== '[]' &&
              (!existingPkg.participants_json || existingPkg.participants_json === '[]'))
          ) {
            updatePkgMetaStmt.run(
              teamName,
              supervisorName,
              participantsJson,
              existingPkg.id
            );
          }
          if (existingPkg.status === 'COMPLETED') {
            const effectivePromo = promoCodeClean || existingPkg.promo_code;
            if (effectivePromo) {
              insertPromoStmt.run(
                effectivePromo,
                existingPkg.id,
                existingPkg.user_id,
                discountEgp || existingPkg.discount_amount_egp || settings.PACKAGE_PROMO_DISCOUNT_EGP,
                pkgPaymentAmount || existingPkg.payment_amount_egp || settings.PACKAGE_PRICE_EGP,
                safeCreatedAt
              );
            }
          }
          continue;
        }

        const trackLabelStr = String(o.trackLabel || 'باكدج بكالوريا');
        const inferredTrackId =
          typeof o?.trackId === 'string' && o.trackId.trim()
            ? o.trackId.trim().slice(0, 40)
            : trackLabelStr.includes('الطب')
              ? 'MEDICINE'
              : trackLabelStr.includes('الأدبي')
                ? 'ARTS'
                : trackLabelStr.includes('إدارة الأعمال')
                  ? 'BUSINESS'
                  : 'ENGINEERING';
        const fourthSubject =
          typeof o?.fourthSubject === 'string' && o.fourthSubject.trim()
            ? o.fourthSubject.trim().slice(0, 160)
            : String(o.subject || 'المادة الرابعة').replace(
                /^باكدج 4 مواد\s*\((.+)\)$/,
                '$1'
              );

        const restoredPkgInfo = insertPkgStmt.run(
          refCode,
          targetUserId,
          String(o.studentName || 'طالب'),
          String(o.schoolName || 'غير محدد'),
          String(o.educationalAdmin || 'غير محددة'),
          inferredTrackId,
          trackLabelStr,
          fourthSubject,
          teamName,
          supervisorName,
          participationMode,
          participantsJson,
          paymentMethod,
          pkgPaymentAmount,
          promoCodeClean,
          discountEgp,
          `cloud_restored_${crypto.randomUUID()}.jpg`,
          'cloud-synced-proof',
          'image/jpeg',
          senderPhoneClean,
          receiptUrlClean,
          safeStatus,
          safeCreatedAt,
          safeCreatedAt
        );
        const newPkgId = Number(restoredPkgInfo.lastInsertRowid);
        if (safeStatus === 'COMPLETED' && promoCodeClean) {
          insertPromoStmt.run(
            promoCodeClean,
            newPkgId,
            targetUserId,
            discountEgp,
            pkgPaymentAmount,
            safeCreatedAt
          );
        }
        existingPkgMap.set(refCode, {
          id: newPkgId,
          package_code: refCode,
          user_id: targetUserId,
          status: safeStatus,
          promo_code: promoCodeClean,
          discount_amount_egp: discountEgp,
          payment_amount_egp: pkgPaymentAmount,
          team_name: teamName,
          supervisor_name: supervisorName,
          participants_json: participantsJson,
          receipt_url: receiptUrlClean,
        });
        restoredPackages += 1;
      } else if (o?.orderKind === 'PPTX') {
        const pptxUrlClean = sanitizeCloudUrl(o?.pptxUrl);
        const slideCountRaw = Math.round(Number(o?.slideCount ?? o?.pptxSlideCount ?? o?.pageCount) || 12);
        const safeSlideCount = Math.min(15, Math.max(11, slideCountRaw));
        const safeSourceType =
          o?.sourceType === 'RESEARCH_ID' || o?.sourceType === 'EXISTING_RESEARCH'
            ? 'EXISTING_RESEARCH'
            : 'UPLOADED_FILE';
        const defaultPptxAmount =
          safeSlideCount >= 13 ? settings.PPTX_PRICE_13_15_EGP : settings.PPTX_PRICE_11_12_EGP;
        const pptxPaymentAmount =
          Number.isFinite(Number(o?.paymentAmountEgp)) && Number(o?.paymentAmountEgp) >= 0
            ? Number(o.paymentAmountEgp)
            : defaultPptxAmount;

        const existingPptx = existingPptxMap.get(refCode);
        if (existingPptx) {
          if (ownerId && existingPptx.user_id === req.user!.id && ownerId !== req.user!.id) {
            updatePptxOwnerRestoreStmt.run(ownerId, existingPptx.id);
            existingPptx.user_id = ownerId;
          }
          const existingPptxHasContent = Boolean(existingPptx.pptx_url && existingPptx.pptx_url.trim());
          if (shouldCloudUpgrade(existingPptx.status, safeStatus, existingPptxHasContent)) {
            updatePptxStatusRestoreStmt.run(safeStatus, existingPptx.id);
            existingPptx.status = safeStatus;
            restoredPptxOrders += 1;
            if (safeStatus === 'COMPLETED') upgradedToCompleted += 1;
          }
          if ((receiptUrlClean && !existingPptx.receipt_url) || (pptxUrlClean && !existingPptx.pptx_url)) {
            updatePptxUrlsRestoreStmt.run(receiptUrlClean, pptxUrlClean, existingPptx.id);
            if (receiptUrlClean && !existingPptx.receipt_url) {
              existingPptx.receipt_url = receiptUrlClean;
              updatedUrls += 1;
            }
            if (pptxUrlClean && !existingPptx.pptx_url) {
              existingPptx.pptx_url = pptxUrlClean;
              updatedUrls += 1;
            }
          }
          continue;
        }

        const pptxInfo = insertPptxRestoreStmt.run(
          refCode,
          targetUserId,
          safeSourceType,
          String(o.researchTitle || o.title || 'عرض تقديمي'),
          String(o.subject || 'عرض تقديمي'),
          safeSlideCount,
          paymentMethod,
          pptxPaymentAmount,
          `cloud_restored_${crypto.randomUUID()}.jpg`,
          'cloud-synced-proof',
          senderPhoneClean,
          receiptUrlClean,
          pptxUrlClean,
          safeStatus,
          safeCreatedAt,
          safeCreatedAt
        );
        existingPptxMap.set(refCode, {
          id: Number(pptxInfo.lastInsertRowid),
          order_code: refCode,
          user_id: targetUserId,
          status: safeStatus,
          slide_count: safeSlideCount,
          receipt_url: receiptUrlClean,
          pptx_url: pptxUrlClean,
        });
        restoredPptxOrders += 1;
      } else {
        const wc = Number(o.wordCount) || 0;
        const pc = Number(o.pageCount) || 0;
        const pkgCode =
          typeof o?.packageCode === 'string' && o.packageCode.trim()
            ? o.packageCode.trim()
            : null;
        const resolvedPkgId = pkgCode ? existingPkgMap.get(pkgCode)?.id ?? null : null;
        const mainResearchQuestion =
          typeof o?.mainResearchQuestion === 'string' && o.mainResearchQuestion.trim()
            ? o.mainResearchQuestion.trim().slice(0, 800)
            : null;
        const questionsJson = safeJsonArrayStr(o?.questions, 5);
        const reqPaymentAmount =
          resolvedPkgId
            ? 0
            : Number.isFinite(Number(o?.paymentAmountEgp)) && Number(o?.paymentAmountEgp) >= 0
              ? Number(o.paymentAmountEgp)
              : settings.RESEARCH_PRICE_EGP;

        const existingReq = existingReqMap.get(refCode);
        if (existingReq) {
          if (ownerId && existingReq.user_id === req.user!.id && ownerId !== req.user!.id) {
            updateReqOwnerStmt.run(ownerId, existingReq.id);
            existingReq.user_id = ownerId;
          }
          const existingHasContent = Boolean(
            (existingReq.research_content_json && existingReq.research_content_json.trim()) ||
              (existingReq.pdf_url && existingReq.pdf_url.trim())
          );
          if (shouldCloudUpgrade(existingReq.status, safeStatus, existingHasContent)) {
            updateReqStatusStmt.run(safeStatus, wc, wc, pc, pc, existingReq.id);
            existingReq.status = safeStatus;
            restoredRequests += 1;
            if (safeStatus === 'COMPLETED') upgradedToCompleted += 1;
            if (existingReq.package_id) {
              touchedPackageIds.add(existingReq.package_id);
            }
          }
          if ((receiptUrlClean && !existingReq.receipt_url) || (pdfUrlClean && !existingReq.pdf_url)) {
            updateReqUrlsStmt.run(receiptUrlClean, pdfUrlClean, existingReq.id);
            if (receiptUrlClean && !existingReq.receipt_url) {
              existingReq.receipt_url = receiptUrlClean;
              updatedUrls += 1;
            }
            if (pdfUrlClean && !existingReq.pdf_url) {
              existingReq.pdf_url = pdfUrlClean;
              updatedUrls += 1;
            }
          }
          if (
            (resolvedPkgId && !existingReq.package_id) ||
            (mainResearchQuestion && !existingReq.main_research_question) ||
            (teamName && !existingReq.team_name) ||
            (supervisorName && !existingReq.supervisor_name) ||
            (participantsJson !== '[]' &&
              (!existingReq.participants_json || existingReq.participants_json === '[]')) ||
            (questionsJson !== '[]' &&
              (!existingReq.questions_json || existingReq.questions_json === '[]'))
          ) {
            updateReqMetaStmt.run(
              resolvedPkgId,
              mainResearchQuestion,
              teamName,
              supervisorName,
              participantsJson,
              questionsJson,
              existingReq.id
            );
            if (resolvedPkgId) {
              existingReq.package_id = resolvedPkgId;
              touchedPackageIds.add(resolvedPkgId);
            }
          }
          continue;
        }

        const reqInfo = insertReqStmt.run(
          refCode,
          targetUserId,
          resolvedPkgId,
          o.trackLabel ?? null,
          String(o.studentName || 'طالب'),
          String(o.schoolName || 'غير محدد'),
          String(o.educationalAdmin || 'غير محددة'),
          String(o.subject || 'مادة دراسية'),
          String(o.researchTitle || 'بحث أكاديمي'),
          mainResearchQuestion,
          teamName,
          supervisorName,
          participationMode,
          participantsJson,
          questionsJson,
          paymentMethod,
          reqPaymentAmount,
          `cloud_restored_${crypto.randomUUID()}.jpg`,
          'cloud-synced-proof',
          senderPhoneClean,
          receiptUrlClean,
          pdfUrlClean,
          safeStatus,
          wc,
          pc,
          safeCreatedAt,
          safeCreatedAt
        );
        const newReqId = Number(reqInfo.lastInsertRowid);
        if (resolvedPkgId) touchedPackageIds.add(resolvedPkgId);
        existingReqMap.set(refCode, {
          id: newReqId,
          reference_code: refCode,
          user_id: targetUserId,
          package_id: resolvedPkgId,
          status: safeStatus,
          main_research_question: mainResearchQuestion,
          team_name: teamName,
          supervisor_name: supervisorName,
          participants_json: participantsJson,
          questions_json: questionsJson,
          research_content_json: null,
          receipt_url: receiptUrlClean,
          pdf_url: pdfUrlClean,
          word_count: wc,
          page_count: pc,
        });
        restoredRequests += 1;
      }
    }

    for (const p of papers) {
      const refCode = typeof p?.referenceCode === 'string' ? p.referenceCode.trim() : '';
      if (!refCode || !p?.paper || typeof p.paper !== 'object') continue;

      const pPdfUrl = sanitizeCloudUrl(p?.pdfUrl);

      let paperJson = '';
      try {
        paperJson = JSON.stringify(p.paper);
      } catch {
        continue;
      }
      if (!parseCompleteResearchPaper(paperJson)) continue;

      const wc = Number(p.wordCount) || Number(p.paper?.totalWordCount) || 0;
      const pc = Number(p.pageCount) || 24;
      const mainQ =
        typeof p.mainResearchQuestion === 'string' && p.mainResearchQuestion.trim()
          ? p.mainResearchQuestion.trim().slice(0, 800)
          : null;
      const tName =
        typeof p.teamName === 'string' && p.teamName.trim()
          ? p.teamName.trim().slice(0, 160)
          : null;
      const sName =
        typeof p.supervisorName === 'string' && p.supervisorName.trim()
          ? p.supervisorName.trim().slice(0, 160)
          : null;
      const pJson = safeJsonArrayStr(p.participants, 5);
      const qJson = safeJsonArrayStr(p.questions, 5);

      let existingReq = existingReqMap.get(refCode);
      if (!existingReq) {
        const pkgCode =
          typeof p?.packageCode === 'string' && p.packageCode.trim()
            ? p.packageCode.trim()
            : null;
        const resolvedPkgId = pkgCode ? existingPkgMap.get(pkgCode)?.id ?? null : null;
        const ministryMeta =
          p.paper?.ministryMeta && typeof p.paper.ministryMeta === 'object'
            ? (p.paper.ministryMeta as Record<string, unknown>)
            : {};
        const studentName = String(
          ministryMeta.studentName || 'طالب'
        ).slice(0, 120);
        const schoolName = String(
          ministryMeta.schoolName || 'غير محدد'
        ).slice(0, 160);
        const educationalAdmin = String(
          ministryMeta.educationalAdmin || 'غير محددة'
        ).slice(0, 160);
        const createdIso = resolveSafeCloudIso(undefined, p?.createdAt);
        const reqInfo = insertReqStmt.run(
          refCode,
          req.user!.id,
          resolvedPkgId,
          null,
          studentName,
          schoolName,
          educationalAdmin,
          String(p.subject || 'مادة دراسية'),
          String(p.researchTitle || 'بحث أكاديمي'),
          mainQ,
          tName,
          sName,
          'INDIVIDUAL',
          pJson,
          qJson,
          'VODAFONE_CASH',
          resolvedPkgId ? 0 : settings.RESEARCH_PRICE_EGP,
          `cloud_restored_${crypto.randomUUID()}.jpg`,
          'cloud-synced-proof',
          null,
          pPdfUrl,
          'COMPLETED',
          wc,
          pc,
          createdIso,
          createdIso
        );
        const newReqId = Number(reqInfo.lastInsertRowid);
        existingReq = {
          id: newReqId,
          reference_code: refCode,
          user_id: req.user!.id,
          package_id: resolvedPkgId,
          status: 'COMPLETED',
          main_research_question: mainQ,
          team_name: tName,
          supervisor_name: sName,
          participants_json: pJson,
          questions_json: qJson,
          research_content_json: null,
          receipt_url: null,
          pdf_url: pPdfUrl,
          word_count: wc,
          page_count: pc,
        };
        existingReqMap.set(refCode, existingReq);
        restoredRequests += 1;
        upgradedToCompleted += 1;
        if (resolvedPkgId) touchedPackageIds.add(resolvedPkgId);
      }

      const alreadyHasValidPaper =
        parseCompleteResearchPaper(existingReq.research_content_json) !== null;
      if (alreadyHasValidPaper && existingReq.status === 'COMPLETED') {
        if (pPdfUrl && !existingReq.pdf_url) {
          updateReqUrlsStmt.run(null, pPdfUrl, existingReq.id);
          existingReq.pdf_url = pPdfUrl;
          updatedUrls += 1;
        }
        continue;
      }

      const wasNotCompleted = existingReq.status !== 'COMPLETED';
      updateReqPaperStmt.run(
        paperJson,
        pPdfUrl,
        wc,
        wc,
        pc,
        pc,
        mainQ,
        tName,
        sName,
        pJson,
        qJson,
        existingReq.id
      );
      existingReq.research_content_json = paperJson;
      if (pPdfUrl && !existingReq.pdf_url) {
        existingReq.pdf_url = pPdfUrl;
        updatedUrls += 1;
      }
      existingReq.status = 'COMPLETED';
      if (wasNotCompleted) {
        upgradedToCompleted += 1;
      }
      if (existingReq.package_id) {
        touchedPackageIds.add(existingReq.package_id);
      }
      restoredPapers += 1;
    }

    for (const lp of rawPptxOrders) {
      const refCode =
        typeof lp?.pptxCode === 'string'
          ? lp.pptxCode.trim()
          : typeof lp?.referenceCode === 'string'
            ? lp.referenceCode.trim()
            : '';
      if (!refCode) continue;

      const phone = typeof lp?.ownerPhone === 'string' ? normalizePhone(lp.ownerPhone) : '';
      const ownerId = phone ? phoneToUserId.get(phone) : undefined;
      const targetUserId = ownerId || req.user!.id;
      const receiptUrlClean = sanitizeCloudUrl(lp?.receiptUrl);
      const pptxUrlClean = sanitizeCloudUrl(lp?.pptxUrl);
      let safeStatus = VALID_STATUSES.includes(lp?.status)
        ? lp.status === 'GENERATING'
          ? 'FAILED'
          : lp.status
        : 'PENDING_PAYMENT_REVIEW';
      if (pptxUrlClean) {
        safeStatus = 'COMPLETED';
      }
      const safeCreatedAt =
        typeof lp?.localCreatedAt === 'string' && lp.localCreatedAt.trim()
          ? lp.localCreatedAt.trim().slice(0, 40)
          : new Date().toISOString();
      const paymentMethod = lp?.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH';
      const slideCountRaw = Math.round(Number(lp?.slideCount) || 12);
      const safeSlideCount = Math.min(15, Math.max(11, slideCountRaw));
      const safeSourceType =
        lp?.sourceType === 'RESEARCH_ID' || lp?.sourceType === 'EXISTING_RESEARCH'
          ? 'EXISTING_RESEARCH'
          : 'UPLOADED_FILE';
      const defaultPptxAmount =
        safeSlideCount >= 13 ? settings.PPTX_PRICE_13_15_EGP : settings.PPTX_PRICE_11_12_EGP;
      const pptxPaymentAmount =
        Number.isFinite(Number(lp?.paymentAmountEgp)) && Number(lp?.paymentAmountEgp) >= 0
          ? Number(lp.paymentAmountEgp)
          : defaultPptxAmount;

      const existingPptx = existingPptxMap.get(refCode);
      if (existingPptx) {
        if (ownerId && existingPptx.user_id === req.user!.id && ownerId !== req.user!.id) {
          updatePptxOwnerRestoreStmt.run(ownerId, existingPptx.id);
          existingPptx.user_id = ownerId;
        }
        const existingPptxHasContent = Boolean(existingPptx.pptx_url && existingPptx.pptx_url.trim());
        if (shouldCloudUpgrade(existingPptx.status, safeStatus, existingPptxHasContent)) {
          updatePptxStatusRestoreStmt.run(safeStatus, existingPptx.id);
          existingPptx.status = safeStatus;
          restoredPptxOrders += 1;
          if (safeStatus === 'COMPLETED') upgradedToCompleted += 1;
        }
        if ((receiptUrlClean && !existingPptx.receipt_url) || (pptxUrlClean && !existingPptx.pptx_url)) {
          updatePptxUrlsRestoreStmt.run(receiptUrlClean, pptxUrlClean, existingPptx.id);
          if (receiptUrlClean && !existingPptx.receipt_url) existingPptx.receipt_url = receiptUrlClean;
          if (pptxUrlClean && !existingPptx.pptx_url) existingPptx.pptx_url = pptxUrlClean;
        }
        continue;
      }

      const pptxInfo = insertPptxRestoreStmt.run(
        refCode,
        targetUserId,
        safeSourceType,
        String(lp.title || 'عرض تقديمي'),
        String(lp.subject || 'عرض تقديمي'),
        safeSlideCount,
        paymentMethod,
        pptxPaymentAmount,
        `cloud_restored_${crypto.randomUUID()}.jpg`,
        'cloud-synced-proof',
        receiptUrlClean,
        pptxUrlClean,
        safeStatus,
        safeCreatedAt,
        safeCreatedAt
      );
      existingPptxMap.set(refCode, {
        id: Number(pptxInfo.lastInsertRowid),
        order_code: refCode,
        user_id: targetUserId,
        status: safeStatus,
        slide_count: safeSlideCount,
        receipt_url: receiptUrlClean,
        pptx_url: pptxUrlClean,
      });
      restoredPptxOrders += 1;
    }

    if (restoredStudentUsers > 0) {
      db.prepare(
        `UPDATE platform_counters
         SET value = value + ?
         WHERE key = 'student_baseline_anchor'`
      ).run(restoredStudentUsers);
    }
  });

  tx();

  for (const pkgId of touchedPackageIds) {
    try {
      syncParentPackageStatus(pkgId);
    } catch {
      // non-fatal
    }
  }

  res.json({
    message: `تمت الاستعادة من السحابة دون المساس بالبيانات الحالية (${restoredUsers} عميل، ${restoredPackages} باكدج، ${restoredRequests} بحث، ${restoredPptxOrders} باوربوينت، ${restoredPapers} محتوى بحث PDF، ${upgradedToCompleted} ترقية لحالة مكتمل، ${updatedUrls} رابط PDF/إيصال).`,
    restoredUsers,
    restoredPackages,
    restoredRequests,
    restoredPptxOrders,
    restoredPapers,
    upgradedToCompleted,
    updatedUrls,
  });
});

function validateRemoteHttpsOrigin(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('رابط الموقع المنشور غير صالح.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('يجب أن يبدأ رابط الموقع المنشور بـ https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) {
    throw new Error('لا يُسمح بسحب البيانات من عناوين الشبكة الداخلية.');
  }
  return parsed.origin;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]);
    }
  });
  await Promise.all(runners);
}

router.post('/sync-from-remote', async (req: AuthenticatedRequest, res) => {
  const rawUrl =
    typeof req.body?.remoteUrl === 'string' && req.body.remoteUrl.trim()
      ? req.body.remoteUrl.trim()
      : 'https://baccalaureatemasr.ai.studio';
  const phoneInput = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const passwordInput = typeof req.body?.password === 'string' ? req.body.password : '';
  const tokenInput = typeof req.body?.remoteToken === 'string' ? req.body.remoteToken.trim() : '';
  const includeProofs = req.body?.includeProofs !== false;
  const includePdfs = req.body?.includePdfs !== false;

  let origin: string;
  try {
    origin = validateRemoteHttpsOrigin(rawUrl);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'رابط غير صالح.' });
    return;
  }

  let remoteToken = tokenInput;
  if (!remoteToken) {
    const phone = normalizePhone(phoneInput);
    if (!phone || !passwordInput) {
      res.status(400).json({
        error: 'يرجى إدخال رقم هاتف الإدارة وكلمة المرور الخاصة بالموقع المنشور.',
      });
      return;
    }

    try {
      const loginRes = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, password: passwordInput }),
        signal: AbortSignal.timeout(20000),
      });
      const loginJson = (await loginRes.json().catch(() => ({}))) as {
        token?: string;
        user?: { role?: string };
        error?: string;
      };
      if (!loginRes.ok || !loginJson.token) {
        res.status(loginRes.status === 401 ? 401 : 400).json({
          error:
            loginJson.error ||
            'تعذر تسجيل الدخول إلى الموقع المنشور. تأكد من رقم الهاتف وكلمة المرور.',
        });
        return;
      }
      if (loginJson.user?.role !== 'ADMIN') {
        res.status(403).json({
          error: 'الحساب المستخدم في الموقع المنشور ليس حساب إدارة (ADMIN).',
        });
        return;
      }
      remoteToken = loginJson.token;
    } catch {
      res.status(502).json({
        error: 'تعذر الاتصال بالموقع المنشور لتسجيل الدخول. تحقق من الرابط والاتصال.',
      });
      return;
    }
  }

  const remoteHeaders = {
    Authorization: `Bearer ${remoteToken}`,
    Accept: 'application/json',
  };

  let remoteUsers: Array<{
    id: number;
    fullName?: string;
    phone?: string;
    role?: string;
    createdAt?: string;
  }> = [];
  let remotePackages: Array<Record<string, unknown>> = [];
  let remoteSingles: Array<Record<string, unknown>> = [];
  let remotePptxOrders: Array<Record<string, unknown>> = [];

  try {
    const [usersRes, reqsRes, pptxRes] = await Promise.all([
      fetch(`${origin}/api/admin/users`, {
        headers: remoteHeaders,
        signal: AbortSignal.timeout(60000),
      }),
      fetch(`${origin}/api/admin/requests?status=ALL`, {
        headers: remoteHeaders,
        signal: AbortSignal.timeout(90000),
      }),
      fetch(`${origin}/api/admin/pptx?status=ALL`, {
        headers: remoteHeaders,
        signal: AbortSignal.timeout(60000),
      }).catch(() => null),
    ]);

    if (!usersRes.ok || !reqsRes.ok) {
      const status = !usersRes.ok ? usersRes.status : reqsRes.status;
      res.status(status === 401 || status === 403 ? 401 : 502).json({
        error:
          status === 401 || status === 403
            ? 'انتهت أو رُفضت صلاحية الدخول على الموقع المنشور.'
            : `تعذر جلب السجلات من الموقع المنشور (رمز ${status}).`,
      });
      return;
    }

    const usersPayload = (await usersRes.json()) as { users?: typeof remoteUsers };
    const reqsPayload = (await reqsRes.json()) as {
      packages?: Array<Record<string, unknown>>;
      requests?: Array<Record<string, unknown>>;
    };
    const pptxPayload =
      pptxRes && pptxRes.ok
        ? ((await pptxRes.json().catch(() => ({}))) as {
            pptxOrders?: Array<Record<string, unknown>>;
          })
        : { pptxOrders: [] };

    remoteUsers = Array.isArray(usersPayload.users) ? usersPayload.users : [];
    remotePackages = Array.isArray(reqsPayload.packages) ? reqsPayload.packages : [];
    remoteSingles = Array.isArray(reqsPayload.requests) ? reqsPayload.requests : [];
    remotePptxOrders = Array.isArray(pptxPayload.pptxOrders) ? pptxPayload.pptxOrders : [];
  } catch {
    res.status(502).json({
      error: 'انتهت مهلة الاتصال أثناء سحب البيانات من الموقع المنشور. حاول مرة أخرى.',
    });
    return;
  }

  const db = getDb();
  const existingPkgProofs = new Map<string, string>(
    (
      db.prepare('SELECT package_code, proof_filename FROM research_packages').all() as {
        package_code: string;
        proof_filename: string;
      }[]
    ).map((p) => [p.package_code, p.proof_filename])
  );
  const existingReqInfo = new Map<
    string,
    { proof_filename: string; pdf_filename: string | null; has_json: boolean }
  >(
    (
      db
        .prepare(
          `SELECT reference_code, proof_filename, pdf_filename,
                  (research_content_json IS NOT NULL AND length(research_content_json) > 100) AS has_json
           FROM research_requests`
        )
        .all() as {
        reference_code: string;
        proof_filename: string;
        pdf_filename: string | null;
        has_json: number;
      }[]
    ).map((r) => [
      r.reference_code,
      {
        proof_filename: r.proof_filename,
        pdf_filename: r.pdf_filename,
        has_json: Boolean(r.has_json),
      },
    ])
  );
  const existingPptxInfo = new Map<
    string,
    { proof_filename: string; pptx_filename: string | null }
  >(
    (
      db
        .prepare('SELECT order_code, proof_filename, pptx_filename FROM pptx_orders')
        .all() as {
        order_code: string;
        proof_filename: string;
        pptx_filename: string | null;
      }[]
    ).map((p) => [
      p.order_code,
      { proof_filename: p.proof_filename, pptx_filename: p.pptx_filename },
    ])
  );

  const hasValidFile = (
    dirType: 'proof' | 'pdf' | 'pptx',
    filename: string | null | undefined
  ): boolean => {
    if (!filename) return false;
    try {
      const resolved =
        dirType === 'proof'
          ? resolveSafeProofPath(filename)
          : dirType === 'pptx'
            ? resolveSafePptxPath(filename)
            : resolveSafePdfPath(filename);
      if (fs.existsSync(resolved)) return true;
      return dirType === 'pdf' && hasArchivedPdf(filename);
    } catch {
      return false;
    }
  };

  let downloadedProofs = 0;
  const downloadedPkgProof = new Map<string, { filename: string; mimeType: string; originalName: string }>();
  const downloadedReqProof = new Map<string, { filename: string; mimeType: string; originalName: string }>();
  const downloadedPptxProof = new Map<string, { filename: string; mimeType: string; originalName: string }>();

  if (includeProofs) {
    const pkgTasks = remotePackages.filter((pkg) => {
      const code = String(pkg.packageCode || '');
      return code && !hasValidFile('proof', existingPkgProofs.get(code));
    });
    const singleTasks = remoteSingles.filter((reqItem) => {
      const code = String(reqItem.referenceCode || '');
      return code && !hasValidFile('proof', existingReqInfo.get(code)?.proof_filename);
    });
    const pptxProofTasks = remotePptxOrders.filter((pptxItem) => {
      const code = String(pptxItem.pptxCode || '');
      return code && !hasValidFile('proof', existingPptxInfo.get(code)?.proof_filename);
    });

    await runWithConcurrency(pkgTasks, 6, async (pkg) => {
      const id = Number(pkg.id);
      const code = String(pkg.packageCode || '');
      if (!Number.isFinite(id) || !code) return;
      try {
        const resp = await fetch(`${origin}/api/admin/packages/${id}/proof`, {
          headers: { Authorization: `Bearer ${remoteToken}` },
          signal: AbortSignal.timeout(20000),
        });
        if (!resp.ok) return;
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = saveValidatedProofBuffer(
          buf,
          typeof pkg.proofOriginalName === 'string' ? pkg.proofOriginalName : undefined
        );
        downloadedPkgProof.set(code, saved);
        downloadedProofs += 1;
      } catch {
        // Ignore single missing proof on remote
      }
    });

    await runWithConcurrency(singleTasks, 6, async (reqItem) => {
      const id = Number(reqItem.id);
      const code = String(reqItem.referenceCode || '');
      if (!Number.isFinite(id) || !code) return;
      try {
        const resp = await fetch(`${origin}/api/admin/requests/${id}/proof`, {
          headers: { Authorization: `Bearer ${remoteToken}` },
          signal: AbortSignal.timeout(20000),
        });
        if (!resp.ok) return;
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = saveValidatedProofBuffer(
          buf,
          typeof reqItem.proofOriginalName === 'string' ? reqItem.proofOriginalName : undefined
        );
        downloadedReqProof.set(code, saved);
        downloadedProofs += 1;
      } catch {
        // Ignore single missing proof on remote
      }
    });

    await runWithConcurrency(pptxProofTasks, 6, async (pptxItem) => {
      const id = Number(pptxItem.id);
      const code = String(pptxItem.pptxCode || '');
      if (!Number.isFinite(id) || !code) return;
      try {
        const resp = await fetch(`${origin}/api/requests/pptx/${id}/proof`, {
          headers: { Authorization: `Bearer ${remoteToken}` },
          signal: AbortSignal.timeout(20000),
        });
        if (!resp.ok) return;
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = saveValidatedProofBuffer(
          buf,
          typeof pptxItem.proofOriginalName === 'string' ? pptxItem.proofOriginalName : undefined
        );
        downloadedPptxProof.set(code, saved);
        downloadedProofs += 1;
      } catch {
        // Ignore single missing proof on remote
      }
    });
  }

  const backupUsers = remoteUsers.map((u) => ({
    id: Number(u.id),
    full_name: String(u.fullName || 'طالب'),
    phone: String(u.phone || ''),
    role: u.role === 'ADMIN' ? 'ADMIN' : 'STUDENT',
    created_at: String(u.createdAt || new Date().toISOString()),
  }));

  const backupPackages = remotePackages.map((pkg) => {
    const code = String(pkg.packageCode || '');
    const dlProof = downloadedPkgProof.get(code);
    return {
      id: Number(pkg.id),
      package_code: code,
      user_id: Number(pkg.userId || 0),
      owner_phone: typeof pkg.ownerPhone === 'string' ? pkg.ownerPhone : undefined,
      student_name: String(pkg.studentName || ''),
      school_name: String(pkg.schoolName || ''),
      educational_admin: String(pkg.educationalAdmin || ''),
      track_id: String(pkg.trackId || 'ENGINEERING'),
      track_label: String(pkg.trackLabel || 'مسار الهندسة'),
      fourth_subject: String(pkg.fourthSubject || 'الكيمياء'),
      team_name: typeof pkg.teamName === 'string' ? pkg.teamName : null,
      supervisor_name: typeof pkg.supervisorName === 'string' ? pkg.supervisorName : null,
      participation_mode: pkg.participationMode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL',
      participants_json: JSON.stringify(Array.isArray(pkg.participants) ? pkg.participants : []),
      payment_method: pkg.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
      payment_amount_egp: Number(pkg.paymentAmountEgp) || settings.PACKAGE_PRICE_EGP,
      promo_code: typeof pkg.promoCode === 'string' ? pkg.promoCode : null,
      discount_amount_egp: Number(pkg.discountAmountEgp) || 0,
      proof_filename: dlProof?.filename || undefined,
      proof_original_name:
        dlProof?.originalName ||
        (typeof pkg.proofOriginalName === 'string' ? pkg.proofOriginalName : 'proof.jpg'),
      proof_mime_type:
        dlProof?.mimeType ||
        (typeof pkg.proofMimeType === 'string' ? pkg.proofMimeType : 'image/jpeg'),
      status: String(pkg.status || 'PENDING_PAYMENT_REVIEW'),
      rejection_reason: typeof pkg.rejectionReason === 'string' ? pkg.rejectionReason : null,
      approved_at: typeof pkg.approvedAt === 'string' ? pkg.approvedAt : null,
      completed_at: typeof pkg.completedAt === 'string' ? pkg.completedAt : null,
      created_at: String(pkg.createdAt || new Date().toISOString()),
      updated_at: String(pkg.updatedAt || new Date().toISOString()),
    };
  });

  const backupRequests: Array<Record<string, unknown>> = [];
  const pdfSyncTargets: Array<{ remoteId: number; referenceCode: string }> = [];

  const pushRequestItem = (
    item: Record<string, unknown>,
    parentPkgCode?: string,
    parentOwnerPhone?: string
  ) => {
    const code = String(item.referenceCode || '');
    if (!code) return;
    const dlProof = downloadedReqProof.get(code);
    const isCompleted = item.status === 'COMPLETED';
    const existingInfo = existingReqInfo.get(code);
    if (
      includePdfs &&
      isCompleted &&
      item.hasPdfAvailable &&
      !existingInfo?.has_json &&
      !hasValidFile('pdf', existingInfo?.pdf_filename)
    ) {
      const remoteId = Number(item.id);
      if (Number.isFinite(remoteId) && remoteId > 0) {
        pdfSyncTargets.push({ remoteId, referenceCode: code });
      }
    }

    backupRequests.push({
      id: Number(item.id),
      reference_code: code,
      user_id: Number(item.userId || 0),
      owner_phone:
        (typeof item.ownerPhone === 'string' ? item.ownerPhone : undefined) || parentOwnerPhone,
      package_id: item.packageId != null ? Number(item.packageId) : null,
      package_code: parentPkgCode || null,
      track_label: typeof item.trackLabel === 'string' ? item.trackLabel : null,
      student_name: String(item.studentName || ''),
      school_name: String(item.schoolName || ''),
      educational_admin: String(item.educationalAdmin || ''),
      subject: String(item.subject || ''),
      research_title: String(item.researchTitle || ''),
      team_name: typeof item.teamName === 'string' ? item.teamName : null,
      supervisor_name: typeof item.supervisorName === 'string' ? item.supervisorName : null,
      participation_mode: item.participationMode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL',
      participants_json: JSON.stringify(Array.isArray(item.participants) ? item.participants : []),
      questions_json: JSON.stringify(Array.isArray(item.questions) ? item.questions : []),
      payment_method: item.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
      payment_amount_egp: Number(item.paymentAmountEgp) || 0,
      proof_filename: dlProof?.filename || undefined,
      proof_original_name:
        dlProof?.originalName ||
        (typeof item.proofOriginalName === 'string' ? item.proofOriginalName : 'proof.jpg'),
      proof_mime_type:
        dlProof?.mimeType ||
        (typeof item.proofMimeType === 'string' ? item.proofMimeType : 'image/jpeg'),
      status: String(item.status || 'PENDING_PAYMENT_REVIEW'),
      rejection_reason: typeof item.rejectionReason === 'string' ? item.rejectionReason : null,
      generation_error:
        item.status === 'GENERATING'
          ? 'تم سحب الطلب أثناء التوليد في الموقع المنشور — جاهز لإعادة التوليد.'
          : typeof item.generationError === 'string'
            ? item.generationError
            : null,
      word_count: Number(item.wordCount) || 0,
      page_count: Number(item.pageCount) || 0,
      approved_at: typeof item.approvedAt === 'string' ? item.approvedAt : null,
      completed_at: typeof item.completedAt === 'string' ? item.completedAt : null,
      created_at: String(item.createdAt || new Date().toISOString()),
      updated_at: String(item.updatedAt || new Date().toISOString()),
    });
  };

  for (const pkg of remotePackages) {
    const pkgCode = String(pkg.packageCode || '');
    const pkgPhone = typeof pkg.ownerPhone === 'string' ? pkg.ownerPhone : undefined;
    const children = Array.isArray(pkg.researches)
      ? (pkg.researches as Array<Record<string, unknown>>)
      : [];
    for (const child of children) {
      pushRequestItem(child, pkgCode, pkgPhone);
    }
  }
  for (const reqItem of remoteSingles) {
    pushRequestItem(reqItem);
  }

  const pptxSyncTargets: Array<{ remoteId: number; orderCode: string }> = [];
  const backupPptxOrders = remotePptxOrders
    .filter((item) => typeof item.pptxCode === 'string' && item.pptxCode.trim())
    .map((item) => {
      const code = String(item.pptxCode || '').trim();
      const dlProof = downloadedPptxProof.get(code);
      const existing = existingPptxInfo.get(code);
      if (
        includePdfs &&
        item.status === 'COMPLETED' &&
        item.hasPptxAvailable &&
        !hasValidFile('pptx', existing?.pptx_filename)
      ) {
        const remoteId = Number(item.id);
        if (Number.isFinite(remoteId) && remoteId > 0) {
          pptxSyncTargets.push({ remoteId, orderCode: code });
        }
      }
      return {
        id: Number(item.id),
        order_code: code,
        user_id: Number(item.userId || 0),
        owner_phone: typeof item.ownerPhone === 'string' ? item.ownerPhone : undefined,
        source_type:
          typeof item.sourceType === 'string' ? item.sourceType : 'UPLOADED_FILE',
        source_original_name:
          typeof item.sourceOriginalName === 'string' ? item.sourceOriginalName : null,
        title: String(item.title || 'عرض تقديمي'),
        subject: String(item.subject || 'مادة دراسية'),
        slide_count: Number(item.slideCount) || 12,
        payment_method: item.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
        payment_amount_egp: Number(item.paymentAmountEgp) || settings.PPTX_PRICE_11_12_EGP,
        proof_filename: dlProof?.filename || undefined,
        proof_original_name:
          dlProof?.originalName ||
          (typeof item.proofOriginalName === 'string' ? item.proofOriginalName : 'proof.jpg'),
        proof_mime_type:
          dlProof?.mimeType ||
          (typeof item.proofMimeType === 'string' ? item.proofMimeType : 'image/jpeg'),
        receipt_url: sanitizeCloudUrl(item.receiptUrl),
        pptx_url: sanitizeCloudUrl(item.pptxUrl),
        status: String(item.status || 'PENDING_PAYMENT_REVIEW'),
        rejection_reason: typeof item.rejectionReason === 'string' ? item.rejectionReason : null,
        generation_error:
          item.status === 'GENERATING'
            ? 'تم سحب طلب الباوربوينت أثناء التوليد في الموقع المنشور — جاهز لإعادة التوليد.'
            : typeof item.generationError === 'string'
              ? item.generationError
              : null,
        approved_at: typeof item.approvedAt === 'string' ? item.approvedAt : null,
        completed_at: typeof item.completedAt === 'string' ? item.completedAt : null,
        created_at: String(item.createdAt || new Date().toISOString()),
        updated_at: String(item.updatedAt || new Date().toISOString()),
      };
    });

  const importResult = importBackupPayload(
    db,
    {
      users: backupUsers,
      packages: backupPackages,
      requests: backupRequests as never,
      pptxOrders: backupPptxOrders,
    },
    req.user!.id
  );

  // Backfill newly downloaded proofs onto existing records if needed
  const updatePkgProofStmt = db.prepare(
    'UPDATE research_packages SET proof_filename = ?, proof_mime_type = ? WHERE package_code = ?'
  );
  const updateReqProofStmt = db.prepare(
    'UPDATE research_requests SET proof_filename = ?, proof_mime_type = ? WHERE reference_code = ?'
  );
  const updatePptxProofStmt = db.prepare(
    'UPDATE pptx_orders SET proof_filename = ?, proof_mime_type = ?, cloud_synced = 0 WHERE order_code = ?'
  );
  for (const [code, saved] of downloadedPkgProof.entries()) {
    updatePkgProofStmt.run(saved.filename, saved.mimeType, code);
  }
  for (const [code, saved] of downloadedReqProof.entries()) {
    updateReqProofStmt.run(saved.filename, saved.mimeType, code);
  }
  for (const [code, saved] of downloadedPptxProof.entries()) {
    updatePptxProofStmt.run(saved.filename, saved.mimeType, code);
  }

  let downloadedPdfs = 0;
  if (includePdfs && pdfSyncTargets.length > 0) {
    const updatePdfStmt = db.prepare(
      'UPDATE research_requests SET pdf_filename = ?, page_count = CASE WHEN page_count > 0 THEN page_count ELSE ? END WHERE reference_code = ?'
    );
    await runWithConcurrency(pdfSyncTargets, 5, async (target) => {
      try {
        const resp = await fetch(`${origin}/api/requests/${target.remoteId}/pdf`, {
          headers: { Authorization: `Bearer ${remoteToken}` },
          signal: AbortSignal.timeout(30000),
        });
        if (!resp.ok) return;
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = saveValidatedPdfBuffer(buf, target.referenceCode, 'synced');
        updatePdfStmt.run(saved.pdfFilename, saved.pageCount, target.referenceCode);
        downloadedPdfs += 1;
      } catch {
        // Skip failed individual PDF download
      }
    });
  }

  let downloadedPptxFiles = 0;
  if (includePdfs && pptxSyncTargets.length > 0) {
    const updatePptxFileStmt = db.prepare(
      'UPDATE pptx_orders SET pptx_filename = ?, cloud_synced = 0 WHERE order_code = ?'
    );
    await runWithConcurrency(pptxSyncTargets, 4, async (target) => {
      try {
        const resp = await fetch(`${origin}/api/requests/pptx/${target.remoteId}/pptx`, {
          headers: { Authorization: `Bearer ${remoteToken}` },
          signal: AbortSignal.timeout(30000),
        });
        if (!resp.ok) return;
        const buf = Buffer.from(await resp.arrayBuffer());
        const saved = saveValidatedPptxBuffer(buf, target.orderCode, 'synced');
        updatePptxFileStmt.run(saved.pptxFilename, target.orderCode);
        downloadedPptxFiles += 1;
      } catch {
        // Skip failed individual PPTX download
      }
    });
  }

  res.json({
    message: `تم سحب ومزامنة بيانات الموقع المنشور بنجاح (+${importResult.importedUsers} عميل جديد، +${importResult.importedPackages} باكدج، ${importResult.updatedPackages} باكدج محدّث، +${importResult.importedRequests} بحث جديد، ${importResult.updatedRequests} بحث محدّث، +${importResult.importedPptxOrders} باوربوينت، ${downloadedProofs} إيصال، ${downloadedPdfs} PDF، ${downloadedPptxFiles} PPTX).`,
    ...importResult,
    downloadedProofs,
    downloadedPdfs,
    downloadedPptxFiles,
    remoteSummary: {
      users: remoteUsers.length,
      packages: remotePackages.length,
      singles: remoteSingles.length,
      pptxOrders: remotePptxOrders.length,
    },
  });
});

router.get('/generation-status', (_req, res) => {
  res.json(getAdminQueueStatusSnapshot());
});

router.get('/requests', (req: AuthenticatedRequest, res) => {
  recoverOrphanedGeneratingJobs();
  const db = getDb();
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const hasFilter = VALID_STATUSES.includes(statusFilter);

  const singleRows = (
    hasFilter
      ? db
          .prepare(
            `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_requests r
             LEFT JOIN users u ON u.id = r.user_id
             WHERE r.package_id IS NULL AND r.status = ?
             ORDER BY r.created_at DESC, r.id DESC`
          )
          .all(statusFilter)
      : db
          .prepare(
            `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_requests r
             LEFT JOIN users u ON u.id = r.user_id
             WHERE r.package_id IS NULL
             ORDER BY r.created_at DESC, r.id DESC`
          )
          .all()
  ) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  const packageRows = (
    hasFilter
      ? db
          .prepare(
            `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_packages p
             LEFT JOIN users u ON u.id = p.user_id
             WHERE p.status = ?
             ORDER BY p.created_at DESC, p.id DESC`
          )
          .all(statusFilter)
      : db
          .prepare(
            `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_packages p
             LEFT JOIN users u ON u.id = p.user_id
             ORDER BY p.created_at DESC, p.id DESC`
          )
          .all()
  ) as (DbResearchPackage & { owner_phone: string; owner_name: string })[];

  const childRows = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.package_id IS NOT NULL
       ORDER BY r.id ASC`
    )
    .all() as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  const childrenByPackage = new Map<
    number,
    (DbResearchRequest & { owner_phone: string; owner_name: string })[]
  >();
  for (const child of childRows) {
    if (!child.package_id) continue;
    const list = childrenByPackage.get(child.package_id) || [];
    list.push(child);
    childrenByPackage.set(child.package_id, list);
  }

  const singleStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_requests
       WHERE package_id IS NULL`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  const pkgStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_packages`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  const completedPromoAgg = db
    .prepare(
      `SELECT
         promo_code AS code,
         COUNT(*) AS completed_count,
         COALESCE(SUM(discount_amount_egp), 0) AS total_discount_egp,
         COALESCE(SUM(payment_amount_egp), 0) AS total_revenue_egp
       FROM promo_code_usages
       GROUP BY promo_code`
    )
    .all() as {
    code: string;
    completed_count: number;
    total_discount_egp: number;
    total_revenue_egp: number;
  }[];

  const pendingPromoAgg = db
    .prepare(
      `SELECT
         UPPER(TRIM(promo_code)) AS code,
         SUM(CASE WHEN status IN ('PENDING_PAYMENT_REVIEW', 'GENERATING') THEN 1 ELSE 0 END) AS in_progress_count,
         SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected_count
       FROM research_packages
       WHERE promo_code IS NOT NULL AND TRIM(promo_code) != ''
       GROUP BY UPPER(TRIM(promo_code))`
    )
    .all() as {
    code: string;
    in_progress_count: number | null;
    rejected_count: number | null;
  }[];

  const recentPromoUsages = db
    .prepare(
      `SELECT
         pcu.promo_code AS code,
         p.package_code AS package_code,
         p.student_name AS student_name,
         u.phone AS owner_phone,
         pcu.payment_amount_egp AS payment_amount_egp,
         pcu.discount_amount_egp AS discount_amount_egp,
         pcu.confirmed_at AS confirmed_at
       FROM promo_code_usages pcu
       LEFT JOIN research_packages p ON p.id = pcu.package_id
       LEFT JOIN users u ON u.id = pcu.user_id
       ORDER BY pcu.confirmed_at DESC, pcu.id DESC`
    )
    .all() as {
    code: string;
    package_code: string;
    student_name: string;
    owner_phone: string;
    payment_amount_egp: number;
    discount_amount_egp: number;
    confirmed_at: string;
  }[];

  const completedPromoMap = new Map(completedPromoAgg.map((r) => [r.code, r]));
  const pendingPromoMap = new Map(pendingPromoAgg.map((r) => [r.code, r]));
  const recentByCode = new Map<
    string,
    {
      packageCode: string;
      studentName: string;
      ownerPhone: string;
      paymentAmountEgp: number;
      discountAmountEgp: number;
      confirmedAt: string;
    }[]
  >();

  for (const row of recentPromoUsages) {
    const list = recentByCode.get(row.code) || [];
    if (list.length < 15) {
      list.push({
        packageCode: row.package_code,
        studentName: row.student_name,
        ownerPhone: row.owner_phone,
        paymentAmountEgp: Number(row.payment_amount_egp) || 0,
        discountAmountEgp: Number(row.discount_amount_egp) || 0,
        confirmedAt: row.confirmed_at,
      });
      recentByCode.set(row.code, list);
    }
  }

  const allPromoCodes = Array.from(
    new Set([
      ...settings.PACKAGE_PROMO_CODES,
      ...completedPromoAgg.map((r) => r.code),
      ...pendingPromoAgg.map((r) => r.code),
    ])
  );

  const promoStats = allPromoCodes.map((code) => {
    const completed = completedPromoMap.get(code);
    const pending = pendingPromoMap.get(code);
    return {
      code,
      completedCount: Number(completed?.completed_count) || 0,
      inProgressCount: Number(pending?.in_progress_count) || 0,
      rejectedCount: Number(pending?.rejected_count) || 0,
      totalDiscountEgp: Number(completed?.total_discount_egp) || 0,
      totalRevenueEgp: Number(completed?.total_revenue_egp) || 0,
      recentUsers: recentByCode.get(code) || [],
    };
  });

  const usersCountRow = db
    .prepare('SELECT COUNT(*) AS c FROM users')
    .get() as { c: number };
  const allRequestsStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed
       FROM research_requests`
    )
    .get() as { total: number; pending: number; completed: number };
  const pptxAllStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed
       FROM pptx_orders`
    )
    .get() as { total: number; pending: number; completed: number };
  const missingContentRow = db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM research_requests
       WHERE status = 'COMPLETED'
         AND (pdf_url IS NULL OR TRIM(pdf_url) = '')
         AND (research_content_json IS NULL OR TRIM(research_content_json) = '')`
    )
    .get() as { c: number };
  const aiPricingSettings = getAiPricingSettings();
  const usdToEgpRate = aiPricingSettings.usdToEgpRate;
  const tokenSummary = computeAdminTokenSummary(db, aiPricingSettings);

  res.json({
    requests: singleRows.map((row) => serializeRequestRow(row, req.user!.id, true)),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [], req.user!.id, true)
    ),
    stats: {
      total: (singleStats.total || 0) + (pkgStats.total || 0),
      pending: (singleStats.pending || 0) + (pkgStats.pending || 0),
      generating: (singleStats.generating || 0) + (pkgStats.generating || 0),
      completed: (singleStats.completed || 0) + (pkgStats.completed || 0),
      rejected: (singleStats.rejected || 0) + (pkgStats.rejected || 0),
      failed: (singleStats.failed || 0) + (pkgStats.failed || 0),
      singleTotal: singleStats.total || 0,
      packagesTotal: pkgStats.total || 0,
      usersCount: Number(usersCountRow?.c ?? 0),
      allOrdersTotal:
        Number(allRequestsStats?.total || 0) +
        Number(pkgStats.total || 0) +
        Number(pptxAllStats?.total || 0),
      allCompletedTotal:
        Number(allRequestsStats?.completed || 0) +
        Number(pkgStats.completed || 0) +
        Number(pptxAllStats?.completed || 0),
      allPendingTotal:
        Number(allRequestsStats?.pending || 0) +
        Number(pkgStats.pending || 0) +
        Number(pptxAllStats?.pending || 0),
      completedMissingContentCount: Number(missingContentRow?.c ?? 0),
    },
    promoStats,
    usdToEgpRate,
    aiPricingSettings,
    tokenSummary,
  });
});

router.get('/requests/paged', (req: AuthenticatedRequest, res) => {
  recoverOrphanedGeneratingJobs();
  const db = getDb();
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim() : 'ALL';
  const hasStatusFilter = VALID_STATUSES.includes(statusFilter);
  const typeFilter =
    req.query.type === 'PACKAGES' || req.query.type === 'SINGLES' ? req.query.type : 'ALL';
  const packagesPage = Math.max(
    1,
    Number.parseInt(String(req.query.packagesPage ?? req.query.page ?? '1'), 10) || 1
  );
  const requestsPage = Math.max(
    1,
    Number.parseInt(String(req.query.requestsPage ?? req.query.page ?? '1'), 10) || 1
  );
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '25'), 10) || 25));
  const rawSearch = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const singleConditions: string[] = ['r.package_id IS NULL'];
  const singleParams: unknown[] = [];
  if (hasStatusFilter) {
    singleConditions.push('r.status = ?');
    singleParams.push(statusFilter);
  }
  if (rawSearch) {
    const like = `%${rawSearch}%`;
    singleConditions.push(
      '(r.reference_code LIKE ? OR r.student_name LIKE ? OR r.subject LIKE ? OR r.research_title LIKE ? OR u.phone LIKE ?)'
    );
    singleParams.push(like, like, like, like, like);
  }
  const singleWhere = `WHERE ${singleConditions.join(' AND ')}`;

  const totalSinglesRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM research_requests r LEFT JOIN users u ON u.id = r.user_id ${singleWhere}`
    )
    .get(...singleParams) as { c: number };
  const totalFilteredSingles = Number(totalSinglesRow?.c ?? 0);
  const totalRequestPages = Math.max(1, Math.ceil(totalFilteredSingles / limit));
  const safeRequestsPage = Math.min(requestsPage, totalRequestPages);
  const singleOffset = (safeRequestsPage - 1) * limit;

  const singleRows =
    typeFilter === 'PACKAGES'
      ? []
      : (db
          .prepare(
            `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_requests r
             LEFT JOIN users u ON u.id = r.user_id
             ${singleWhere}
             ORDER BY r.created_at DESC, r.id DESC
             LIMIT ? OFFSET ?`
          )
          .all(...singleParams, limit, singleOffset) as (DbResearchRequest & {
          owner_phone: string;
          owner_name: string;
        })[]);

  const pkgConditions: string[] = [];
  const pkgParams: unknown[] = [];
  if (hasStatusFilter) {
    pkgConditions.push('p.status = ?');
    pkgParams.push(statusFilter);
  }
  if (rawSearch) {
    const like = `%${rawSearch}%`;
    pkgConditions.push(
      `(p.package_code LIKE ? OR p.student_name LIKE ? OR p.track_label LIKE ? OR p.fourth_subject LIKE ? OR u.phone LIKE ? OR EXISTS (SELECT 1 FROM research_requests rc WHERE rc.package_id = p.id AND (rc.reference_code LIKE ? OR rc.research_title LIKE ?)))`
    );
    pkgParams.push(like, like, like, like, like, like, like);
  }
  const pkgWhere = pkgConditions.length > 0 ? `WHERE ${pkgConditions.join(' AND ')}` : '';

  const totalPackagesRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM research_packages p LEFT JOIN users u ON u.id = p.user_id ${pkgWhere}`
    )
    .get(...pkgParams) as { c: number };
  const totalFilteredPackages = Number(totalPackagesRow?.c ?? 0);
  const totalPackagePages = Math.max(1, Math.ceil(totalFilteredPackages / limit));
  const safePackagesPage = Math.min(packagesPage, totalPackagePages);
  const pkgOffset = (safePackagesPage - 1) * limit;

  const packageRows =
    typeFilter === 'SINGLES'
      ? []
      : (db
          .prepare(
            `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
             FROM research_packages p
             LEFT JOIN users u ON u.id = p.user_id
             ${pkgWhere}
             ORDER BY p.created_at DESC, p.id DESC
             LIMIT ? OFFSET ?`
          )
          .all(...pkgParams, limit, pkgOffset) as (DbResearchPackage & {
          owner_phone: string;
          owner_name: string;
        })[]);

  const childrenByPackage = new Map<
    number,
    (DbResearchRequest & { owner_phone: string; owner_name: string })[]
  >();
  if (packageRows.length > 0) {
    const pkgIds = packageRows.map((p) => p.id);
    const placeholders = pkgIds.map(() => '?').join(',');
    const childRows = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.package_id IN (${placeholders})
         ORDER BY r.id ASC`
      )
      .all(...pkgIds) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];
    for (const child of childRows) {
      if (!child.package_id) continue;
      const list = childrenByPackage.get(child.package_id) || [];
      list.push(child);
      childrenByPackage.set(child.package_id, list);
    }
  }

  const singleStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_requests
       WHERE package_id IS NULL`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  const pkgStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM research_packages`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  const usersCountRow = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  const allRequestsStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed
       FROM research_requests`
    )
    .get() as { total: number; pending: number; completed: number };
  const pptxAllStats = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed
       FROM pptx_orders`
    )
    .get() as { total: number; pending: number; completed: number };

  const completedPromoAgg = db
    .prepare(
      `SELECT promo_code AS code, COUNT(*) AS completed_count, COALESCE(SUM(discount_amount_egp), 0) AS total_discount_egp, COALESCE(SUM(payment_amount_egp), 0) AS total_revenue_egp
       FROM promo_code_usages
       GROUP BY promo_code`
    )
    .all() as { code: string; completed_count: number; total_discount_egp: number; total_revenue_egp: number }[];

  const pendingPromoAgg = db
    .prepare(
      `SELECT UPPER(TRIM(promo_code)) AS code, SUM(CASE WHEN status IN ('PENDING_PAYMENT_REVIEW', 'GENERATING') THEN 1 ELSE 0 END) AS in_progress_count, SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected_count
       FROM research_packages
       WHERE promo_code IS NOT NULL AND TRIM(promo_code) != ''
       GROUP BY UPPER(TRIM(promo_code))`
    )
    .all() as { code: string; in_progress_count: number | null; rejected_count: number | null }[];

  const recentPromoUsages = db
    .prepare(
      `SELECT pcu.promo_code AS code, p.package_code AS package_code, p.student_name AS student_name, u.phone AS owner_phone, pcu.payment_amount_egp AS payment_amount_egp, pcu.discount_amount_egp AS discount_amount_egp, pcu.confirmed_at AS confirmed_at
       FROM promo_code_usages pcu
       LEFT JOIN research_packages p ON p.id = pcu.package_id
       LEFT JOIN users u ON u.id = pcu.user_id
       ORDER BY pcu.confirmed_at DESC, pcu.id DESC
       LIMIT 60`
    )
    .all() as { code: string; package_code: string; student_name: string; owner_phone: string; payment_amount_egp: number; discount_amount_egp: number; confirmed_at: string }[];

  const completedPromoMap = new Map(completedPromoAgg.map((r) => [r.code, r]));
  const pendingPromoMap = new Map(pendingPromoAgg.map((r) => [r.code, r]));
  const recentByCode = new Map<string, { packageCode: string; studentName: string; ownerPhone: string; paymentAmountEgp: number; discountAmountEgp: number; confirmedAt: string }[]>();
  for (const row of recentPromoUsages) {
    const list = recentByCode.get(row.code) || [];
    if (list.length < 15) {
      list.push({
        packageCode: row.package_code,
        studentName: row.student_name,
        ownerPhone: row.owner_phone,
        paymentAmountEgp: Number(row.payment_amount_egp) || 0,
        discountAmountEgp: Number(row.discount_amount_egp) || 0,
        confirmedAt: row.confirmed_at,
      });
      recentByCode.set(row.code, list);
    }
  }
  const allPromoCodes = Array.from(
    new Set([
      ...settings.PACKAGE_PROMO_CODES,
      ...completedPromoAgg.map((r) => r.code),
      ...pendingPromoAgg.map((r) => r.code),
    ])
  );
  const promoStats = allPromoCodes.map((code) => {
    const completed = completedPromoMap.get(code);
    const pending = pendingPromoMap.get(code);
    return {
      code,
      completedCount: Number(completed?.completed_count) || 0,
      inProgressCount: Number(pending?.in_progress_count) || 0,
      rejectedCount: Number(pending?.rejected_count) || 0,
      totalDiscountEgp: Number(completed?.total_discount_egp) || 0,
      totalRevenueEgp: Number(completed?.total_revenue_egp) || 0,
      recentUsers: recentByCode.get(code) || [],
    };
  });

  const missingContentRow = db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM research_requests
       WHERE status = 'COMPLETED'
         AND (pdf_url IS NULL OR TRIM(pdf_url) = '')
         AND (research_content_json IS NULL OR TRIM(research_content_json) = '')`
    )
    .get() as { c: number };
  const aiPricingSettings = getAiPricingSettings();
  const usdToEgpRate = aiPricingSettings.usdToEgpRate;
  const tokenSummary = computeAdminTokenSummary(db, aiPricingSettings);

  res.json({
    requests: singleRows.map((row) => serializeRequestRow(row, req.user!.id, true)),
    packages: packageRows.map((pkg) =>
      serializePackageRow(pkg, childrenByPackage.get(pkg.id) || [], req.user!.id, true)
    ),
    totalFilteredSingles,
    totalFilteredPackages,
    requestsPage: safeRequestsPage,
    totalRequestPages,
    packagesPage: safePackagesPage,
    totalPackagePages,
    stats: {
      total: (singleStats.total || 0) + (pkgStats.total || 0),
      pending: (singleStats.pending || 0) + (pkgStats.pending || 0),
      generating: (singleStats.generating || 0) + (pkgStats.generating || 0),
      completed: (singleStats.completed || 0) + (pkgStats.completed || 0),
      rejected: (singleStats.rejected || 0) + (pkgStats.rejected || 0),
      failed: (singleStats.failed || 0) + (pkgStats.failed || 0),
      singleTotal: singleStats.total || 0,
      packagesTotal: pkgStats.total || 0,
      usersCount: Number(usersCountRow?.c ?? 0),
      allOrdersTotal:
        Number(allRequestsStats?.total || 0) +
        Number(pkgStats.total || 0) +
        Number(pptxAllStats?.total || 0),
      allCompletedTotal:
        Number(allRequestsStats?.completed || 0) +
        Number(pkgStats.completed || 0) +
        Number(pptxAllStats?.completed || 0),
      allPendingTotal:
        Number(allRequestsStats?.pending || 0) +
        Number(pkgStats.pending || 0) +
        Number(pptxAllStats?.pending || 0),
      completedMissingContentCount: Number(missingContentRow?.c ?? 0),
    },
    promoStats,
    usdToEgpRate,
    aiPricingSettings,
    tokenSummary,
  });
});

router.post(
  '/packages/:id/approve-and-generate',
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

    if (isPackageGenerating(id)) {
      res.status(409).json({
        error: 'جاري إعداد وتوليد أبحاث هذا الباكدج حالياً بالفعل.',
      });
      return;
    }

    if (!pkg.proof_filename || !pkg.proof_filename.trim()) {
      res.status(400).json({
        error: 'ممنوع توليد أبحاث الباكدج قبل وجود إيصال دفع موثّق للطلب.',
      });
      return;
    }

    const chosenModel = sanitizeResearchAiModel(req.body?.model);
    const allowRegenerate = Boolean(req.body?.regenerate);
    const autoFallback = req.body?.autoFallback === true;

    if (pkg.status === 'COMPLETED' && !allowRegenerate) {
      res.status(400).json({
        error: 'تم إعداد واكتمال جميع أبحاث هذا الباكدج مسبقاً.',
      });
      return;
    }

    const isRegeneratingCompletedPkg = pkg.status === 'COMPLETED' && allowRegenerate;

    const approveTx = db.transaction(() => {
      db.prepare(
        `UPDATE research_packages
         SET status = 'GENERATING',
             rejection_reason = NULL,
             approved_by_user_id = ?,
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, id);

      if (isRegeneratingCompletedPkg) {
        db.prepare(
          `UPDATE research_requests
           SET status = 'GENERATING',
               ai_model = ?,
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
               rejection_reason = NULL,
               generation_error = NULL,
               approved_by_user_id = ?,
               approved_at = COALESCE(approved_at, datetime('now')),
               updated_at = datetime('now')
           WHERE package_id = ?${isRegeneratingCompletedPkg ? '' : " AND status != 'COMPLETED'"}`
        ).run(chosenModel, autoFallback ? 1 : 0, req.user!.id, id);
      } else {
        db.prepare(
          `UPDATE research_requests
           SET status = 'GENERATING',
               ai_model = ?,
               auto_fallback = ?,
               rejection_reason = NULL,
               generation_error = NULL,
               error_telemetry_json = NULL,
               approved_by_user_id = ?,
               approved_at = COALESCE(approved_at, datetime('now')),
               updated_at = datetime('now')
           WHERE package_id = ? AND status != 'COMPLETED'`
        ).run(chosenModel, autoFallback ? 1 : 0, req.user!.id, id);
      }
    });
    approveTx();

    void runPackageGenerationJob(id, {
      model: chosenModel,
      autoFallback,
      forceFreshGenerate: isRegeneratingCompletedPkg,
    });

    const updatedPkg = db
      .prepare(
        `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_packages p
         LEFT JOIN users u ON u.id = p.user_id
         WHERE p.id = ?`
      )
      .get(id) as DbResearchPackage & { owner_phone: string; owner_name: string };

    const updatedChildren = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.package_id = ?
         ORDER BY r.id ASC`
      )
      .all(id) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

    res.json({
      message: `تم اعتماد الدفع وبدء توليد أبحاث الباكدج عبر ${chosenModel} (حتى ${BASE_CONCURRENCY} أبحاث بالتوازي، 3 دفعات مترابطة).`,
      package: serializePackageRow(updatedPkg, updatedChildren, req.user!.id, true),
    });
  }
);

router.post('/packages/:id/reject', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الباكدج غير صالح.' });
    return;
  }

  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
      ? req.body.reason.trim().slice(0, 400)
      : 'تعذر التحقق من إثبات الدفع المرفق للباكدج. يرجى مراجعة الإدارة أو إعادة الرفع.';

  const db = getDb();
  const pkg = db
    .prepare('SELECT * FROM research_packages WHERE id = ?')
    .get(id) as DbResearchPackage | undefined;

  if (!pkg) {
    res.status(404).json({ error: 'طلب الباكدج غير موجود.' });
    return;
  }

  if (pkg.status === 'GENERATING' || isPackageGenerating(id)) {
    res.status(409).json({ error: 'لا يمكن رفض الباكدج أثناء جريان التوليد.' });
    return;
  }

  const rejectTx = db.transaction(() => {
    db.prepare(
      `UPDATE research_packages
       SET status = 'REJECTED',
           rejection_reason = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(reason, id);

    db.prepare(
      `UPDATE research_requests
       SET status = 'REJECTED',
           rejection_reason = ?,
           updated_at = datetime('now')
       WHERE package_id = ? AND status != 'COMPLETED'`
    ).run(reason, id);
  });
  rejectTx();

  const updatedPkg = db
    .prepare(
      `SELECT p.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_packages p
       LEFT JOIN users u ON u.id = p.user_id
       WHERE p.id = ?`
    )
    .get(id) as DbResearchPackage & { owner_phone: string; owner_name: string };

  const updatedChildren = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.package_id = ?
       ORDER BY r.id ASC`
    )
    .all(id) as (DbResearchRequest & { owner_phone: string; owner_name: string })[];

  res.json({
    message: 'تم رفض الباكدج وتحديث الحالة بنجاح.',
    package: serializePackageRow(updatedPkg, updatedChildren, req.user!.id, true),
  });
});

router.post(
  '/requests/:id/approve-and-generate',
  (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الطلب غير صالح.' });
      return;
    }

    const chosenModel = sanitizeResearchAiModel(req.body?.model);
    const allowRegenerate = Boolean(req.body?.regenerate);
    const autoFallback = req.body?.autoFallback === true;

    const db = getDb();
    const row = db
      .prepare('SELECT * FROM research_requests WHERE id = ?')
      .get(id) as DbResearchRequest | undefined;

    if (!row) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }

    if (isResearchGenerating(id)) {
      res.status(409).json({ error: 'جاري إعداد وتوليد هذا البحث حالياً بالفعل.' });
      return;
    }

    if (!row.proof_filename || !row.proof_filename.trim()) {
      res.status(400).json({
        error: 'ممنوع توليد البحث قبل وجود إيصال دفع موثّق للطلب.',
      });
      return;
    }

    if (row.status === 'COMPLETED' && !allowRegenerate) {
      res.status(400).json({ error: 'تم إعداد هذا البحث واكتماله مسبقاً.' });
      return;
    }

    const forceFreshGenerate = row.status === 'COMPLETED' || (allowRegenerate && row.status !== 'FAILED');

    if (forceFreshGenerate) {
      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             ai_model = ?,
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
             rejection_reason = NULL,
             generation_error = NULL,
             approved_by_user_id = ?,
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(chosenModel, autoFallback ? 1 : 0, req.user!.id, id);
    } else {
      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             ai_model = ?,
             auto_fallback = ?,
             rejection_reason = NULL,
             generation_error = NULL,
             error_telemetry_json = NULL,
             approved_by_user_id = ?,
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(chosenModel, autoFallback ? 1 : 0, req.user!.id, id);
    }

    if (row.package_id) {
      syncParentPackageStatus(row.package_id);
    }

    void runResearchGenerationJob(id, {
      model: chosenModel,
      autoFallback,
      forceFreshGenerate,
    });

    const updated = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.id = ?`
      )
      .get(id) as DbResearchRequest & {
      owner_phone: string;
      owner_name: string;
    };

    res.json({
      message: forceFreshGenerate
        ? `تم بدء توليد البحث من جديد عبر ${chosenModel} (3 دفعات مترابطة وتوازي حتى ${BASE_CONCURRENCY}).`
        : `تم بدء استكمال توليد البحث عبر ${chosenModel} من آخر دفعة محفوظة.`,
      request: serializeRequestRow(updated, req.user!.id, true),
    });
  }
);

router.post('/requests/:id/rebuild-pdf', async (req: AuthenticatedRequest, res) => {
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

  if (isResearchGenerating(id)) {
    res.status(409).json({
      error: 'جاري توليد هذا البحث حالياً. يرجى الانتظار لحين اكتماله.',
    });
    return;
  }

  let candidatePaper = parseCompleteResearchPaper(row.research_content_json);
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
         SET research_content_json = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(JSON.stringify(parsedBodyPaper), id);
    }
  }

  if (!candidatePaper) {
    res.status(404).json({
      error: 'لا يوجد محتوى نصي محفوظ (JSON) لهذا البحث لإعادة بناء ملف PDF بدون تكلفة.',
    });
    return;
  }

  try {
    await renderAndPersistPdfForRow(row, candidatePaper);
    db.prepare(
      `UPDATE research_requests
       SET status = 'COMPLETED',
           rejection_reason = NULL,
           generation_error = NULL,
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(id);

    const updated = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.id = ?`
      )
      .get(id) as DbResearchRequest & {
      owner_phone: string;
      owner_name: string;
    };

    const ticket = signPdfDownloadTicket(req.user!.id, updated.id);
    const filename = buildOrganizedPdfFilename(updated);
    res.json({
      message: `تم إعادة بناء ملف PDF للطلب ${updated.reference_code} من النص المحفوظ مجاناً بنجاح.`,
      request: serializeRequestRow(updated, req.user!.id, true),
      ticket,
      downloadUrl: `/api/requests/${updated.id}/pdf?ticket=${encodeURIComponent(ticket)}`,
      filename,
    });
  } catch (err) {
    console.error('[Admin Rebuild PDF Error]', err);
    res.status(500).json({ error: 'تعذر إعادة بناء ملف PDF من النص المحفوظ.' });
  }
});

router.post('/requests/:id/upload-pdf', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  pdfManualUpload.single('pdf')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({
          error: 'حجم ملف PDF يتجاوز الحد الأقصى المسموح به (25 ميجابايت).',
        });
        return;
      }
      const msg =
        uploadErr instanceof Error ? uploadErr.message : 'حدث خطأ أثناء رفع ملف PDF.';
      res.status(400).json({ error: msg });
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

    if (isResearchGenerating(id)) {
      res.status(409).json({
        error: 'جاري توليد هذا البحث حالياً بالذكاء الاصطناعي. يرجى الانتظار لحين انتهاء المحاولة أو تعذرها.',
      });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف PDF صالح للرفع.' });
      return;
    }

    let saved: { pdfFilename: string; pageCount: number };
    try {
      saved = saveValidatedPdfFile(req.file, row.reference_code);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر حفظ ملف PDF المرفوع.';
      res.status(400).json({ error: msg });
      return;
    }

    const previousPdf = row.pdf_filename;

    db.prepare(
      `UPDATE research_requests
       SET status = 'COMPLETED',
           pdf_filename = ?,
           page_count = ?,
           rejection_reason = NULL,
           generation_error = NULL,
           cloud_synced = 0,
           approved_by_user_id = COALESCE(approved_by_user_id, ?),
           approved_at = COALESCE(approved_at, datetime('now')),
           completed_at = COALESCE(completed_at, datetime('now')),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(saved.pdfFilename, saved.pageCount, req.user!.id, id);

    if (previousPdf && previousPdf !== saved.pdfFilename) {
      try {
        const oldPath = resolveSafePdfPath(previousPdf);
        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      } catch {
        // ignore cleanup failure
      }
    }

    if (row.package_id) {
      syncParentPackageStatus(row.package_id);
    }

    const updated = db
      .prepare(
        `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM research_requests r
         LEFT JOIN users u ON u.id = r.user_id
         WHERE r.id = ?`
      )
      .get(id) as DbResearchRequest & {
      owner_phone: string;
      owner_name: string;
    };

    res.json({
      message: `تم رفع ملف PDF واعتماد واكتمال البحث (${updated.reference_code}) وإرساله للطالب بنجاح.`,
      request: serializeRequestRow(updated, req.user!.id, true),
    });
  });
});

router.post('/requests/:id/reject', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
      ? req.body.reason.trim().slice(0, 400)
      : 'تعذر التحقق من إثبات الدفع المرفق. يرجى مراجعة الإدارة أو إعادة الرفع.';

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM research_requests WHERE id = ?')
    .get(id) as DbResearchRequest | undefined;

  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }

  if (row.status === 'GENERATING' || isResearchGenerating(id)) {
    res.status(409).json({ error: 'لا يمكن رفض الطلب أثناء جريان التوليد.' });
    return;
  }

  db.prepare(
    `UPDATE research_requests
     SET status = 'REJECTED',
         rejection_reason = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, id);

  if (row.package_id) {
    syncParentPackageStatus(row.package_id);
  }

  const updated = db
    .prepare(
      `SELECT r.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM research_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.id = ?`
    )
    .get(id) as DbResearchRequest & {
    owner_phone: string;
    owner_name: string;
  };

  res.json({
    message: 'تم رفض الطلب وتحديث الحالة بنجاح.',
    request: serializeRequestRow(updated, req.user!.id, true),
  });
});

router.post('/requests/retry-all-failed', (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const requestedModel =
    typeof req.body?.model === 'string' && req.body.model.trim()
      ? sanitizeResearchAiModel(req.body.model)
      : undefined;
  const chosenBatchModel = requestedModel ?? DEFAULT_RESEARCH_AI_MODEL;
  const hasExplicitModel = requestedModel ? 1 : 0;
  const autoFallback = req.body?.autoFallback === true;

  const candidatePackages = db
    .prepare(
      `SELECT id, status FROM research_packages
       WHERE status IN ('FAILED', 'GENERATING')
         AND proof_filename IS NOT NULL AND TRIM(proof_filename) != ''
       ORDER BY id ASC`
    )
    .all() as { id: number; status: string }[];

  const candidateSingles = db
    .prepare(
      `SELECT id, status FROM research_requests
       WHERE package_id IS NULL AND status IN ('FAILED', 'GENERATING')
         AND proof_filename IS NOT NULL AND TRIM(proof_filename) != ''
       ORDER BY id ASC`
    )
    .all() as { id: number; status: string }[];

  const targetPackages = candidatePackages.filter(
    (pkg) => !isPackageGenerating(pkg.id)
  );
  const targetSingles = candidateSingles.filter(
    (single) => !isResearchGenerating(single.id)
  );

  let queuedPackages = 0;
  let queuedSingles = 0;
  const allBatchRequestIds: number[] = [];

  const queueTx = db.transaction(() => {
    for (const pkg of targetPackages) {
      const pendingChildren = db
        .prepare(
          `SELECT id FROM research_requests
           WHERE package_id = ? AND status != 'COMPLETED'
           ORDER BY id ASC`
        )
        .all(pkg.id) as { id: number }[];

      db.prepare(
        `UPDATE research_packages
         SET status = 'GENERATING',
             rejection_reason = NULL,
             approved_by_user_id = COALESCE(approved_by_user_id, ?),
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, pkg.id);

      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             ai_model = CASE WHEN ? = 1 THEN ? ELSE COALESCE(NULLIF(ai_model, ''), ?) END,
             auto_fallback = ?,
             rejection_reason = NULL,
             generation_error = NULL,
             error_telemetry_json = NULL,
             approved_by_user_id = COALESCE(approved_by_user_id, ?),
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE package_id = ? AND status != 'COMPLETED'`
      ).run(hasExplicitModel, chosenBatchModel, chosenBatchModel, autoFallback ? 1 : 0, req.user!.id, pkg.id);

      for (const child of pendingChildren) {
        if (!isResearchGenerating(child.id)) {
          allBatchRequestIds.push(child.id);
        }
      }

      queuedPackages += 1;
    }

    for (const single of targetSingles) {
      db.prepare(
        `UPDATE research_requests
         SET status = 'GENERATING',
             ai_model = CASE WHEN ? = 1 THEN ? ELSE COALESCE(NULLIF(ai_model, ''), ?) END,
             auto_fallback = ?,
             rejection_reason = NULL,
             generation_error = NULL,
             error_telemetry_json = NULL,
             approved_by_user_id = COALESCE(approved_by_user_id, ?),
             approved_at = COALESCE(approved_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(hasExplicitModel, chosenBatchModel, chosenBatchModel, autoFallback ? 1 : 0, req.user!.id, single.id);

      if (!isResearchGenerating(single.id)) {
        allBatchRequestIds.push(single.id);
      }

      queuedSingles += 1;
    }
  });

  queueTx();

  if (allBatchRequestIds.length > 0) {
    void runResearchesInParallelBatches(allBatchRequestIds, {
      batchSize: BASE_CONCURRENCY,
      skipSingleAutoRetry: true,
      model: requestedModel ? chosenBatchModel : undefined,
      autoFallback,
      forceFreshGenerate: false,
    });
  }

  const totalQueued = queuedPackages + queuedSingles;
  res.json({
    message:
      totalQueued > 0
        ? `تمت جدولة الاستكمال عبر ${chosenBatchModel} (حتى ${BASE_CONCURRENCY} أبحاث بالتوازي) لـ ${queuedSingles} طلب فردي و ${queuedPackages} باكدج.`
        : 'جميع الطلبات النشطة قيد التوليد حالياً بالفعل.',
    queuedSingles,
    queuedPackages,
  });
});

router.get('/proofread-status', (_req, res) => {
  res.json({
    status: getBatchProofreadStatus(),
  });
});

router.post('/proofread-completed', (_req, res) => {
  const { started, status } = startBatchAiProofreadingJob();
  res.json({
    started,
    status,
    message:
      status.lastError ||
      'تم إيقاف التدقيق الجماعي بالذكاء الاصطناعي لحصر استهلاك الـ API في وظيفتي الاقتراح وتوليد البحث فقط.',
  });
});

router.post('/cleanup-rerender', async (_req, res) => {
  try {
    const result = await runZeroTokenCleanupAndRerenderAll({ forceAll: true });
    res.json({
      message: `تم تنظيف وتحديث ${result.updatedJsonAndPdf} بحثاً وملف PDF إلى القالب المحدّث (${result.updatedJsonOnlyManualPdf} ملف يدوي) بدون استهلاك أي توكنز.`,
      result,
    });
  } catch (err) {
    console.error('[ZeroTokenCleanup Route Error]', err);
    res.status(500).json({ error: 'تعذر إتمام التنظيف وإعادة التنسيق للأبحاث.' });
  }
});

// ==================== Admin PowerPoint Orders ====================
router.get('/pptx', (req: AuthenticatedRequest, res) => {
  recoverOrphanedGeneratingPptxJobs();
  const db = getDb();
  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim() : 'ALL';
  const hasFilter = VALID_STATUSES.includes(statusFilter);
  const rawSearch = typeof req.query.q === 'string' ? req.query.q.trim() : '';

  const conditions: string[] = [];
  const params: unknown[] = [];
  if (hasFilter) {
    conditions.push('o.status = ?');
    params.push(statusFilter);
  }
  if (rawSearch) {
    const like = `%${rawSearch}%`;
    conditions.push(
      '(o.order_code LIKE ? OR u.full_name LIKE ? OR o.subject LIKE ? OR o.title LIKE ? OR u.phone LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ${whereSql}
       ORDER BY o.created_at DESC, o.id DESC`
    )
    .all(...params) as (DbPptxOrder & { owner_phone?: string; owner_name?: string })[];

  const statsRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = 'PENDING_PAYMENT_REVIEW' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'GENERATING' THEN 1 ELSE 0 END) AS generating,
        SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected,
        SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed
       FROM pptx_orders`
    )
    .get() as {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };

  res.json({
    pptxOrders: rows.map((row) => serializePptxOrderRow(row, req.user!.id, true)),
    stats: statsRow,
  });
});

router.post('/pptx/:id/approve-and-generate', (req: AuthenticatedRequest, res) => {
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
  if (isPptxGenerating(id)) {
    res.status(409).json({ error: 'جاري تجهيز العرض التقديمي حالياً بالفعل.' });
    return;
  }
  if (!row.proof_filename || !row.proof_filename.trim()) {
    res.status(400).json({ error: 'ممنوع بدء التوليد قبل وجود إيصال دفع موثّق.' });
    return;
  }
  if (row.status === 'COMPLETED') {
    res.status(400).json({ error: 'تم إعداد هذا العرض التقديمي واكتماله مسبقاً.' });
    return;
  }

  db.prepare(
    `UPDATE pptx_orders
     SET status = 'GENERATING',
         rejection_reason = NULL,
         generation_error = NULL,
         approved_by_user_id = ?,
         approved_at = COALESCE(approved_at, datetime('now')),
         cloud_synced = 0,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(req.user!.id, id);

  void runPptxGenerationJob(id);

  const updated = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.id = ?`
    )
    .get(id) as DbPptxOrder & { owner_phone?: string; owner_name?: string };

  res.json({
    message: 'تم اعتماد الدفع وبدء توليد شرائح الباوربوينت بنجاح.',
    pptxOrder: serializePptxOrderRow(updated, req.user!.id, true),
  });
});

router.post('/pptx/:id/retry', (req: AuthenticatedRequest, res) => {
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
  if (isPptxGenerating(id)) {
    res.status(409).json({ error: 'عملية التوليد جارية حالياً بالفعل.' });
    return;
  }
  if (row.status === 'COMPLETED') {
    res.status(400).json({ error: 'الطلب مكتمل بالفعل.' });
    return;
  }

  db.prepare(
    `UPDATE pptx_orders
     SET status = 'GENERATING',
         rejection_reason = NULL,
         generation_error = NULL,
         pptx_url = NULL,
         cloud_synced = 0,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(id);

  void runPptxGenerationJob(id);

  const updated = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.id = ?`
    )
    .get(id) as DbPptxOrder & { owner_phone?: string; owner_name?: string };

  res.json({
    message: 'تمت إعادة جدولة توليد العرض التقديمي.',
    pptxOrder: serializePptxOrderRow(updated, req.user!.id, true),
  });
});

router.post('/pptx/:id/reject', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }
  const reason =
    typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
      ? req.body.reason.trim().slice(0, 400)
      : 'تعذر التحقق من إيصال الدفع المرفق لطلب الباوربوينت.';

  const db = getDb();
  const row = db.prepare('SELECT * FROM pptx_orders WHERE id = ?').get(id) as DbPptxOrder | undefined;
  if (!row) {
    res.status(404).json({ error: 'الطلب غير موجود.' });
    return;
  }
  if (row.status === 'GENERATING' || isPptxGenerating(id)) {
    res.status(409).json({ error: 'لا يمكن رفض الطلب أثناء جريان التوليد.' });
    return;
  }

  db.prepare(
    `UPDATE pptx_orders
     SET status = 'REJECTED',
         rejection_reason = ?,
         cloud_synced = 0,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, id);

  const updated = db
    .prepare(
      `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
       FROM pptx_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.id = ?`
    )
    .get(id) as DbPptxOrder & { owner_phone?: string; owner_name?: string };

  res.json({
    message: 'تم رفض طلب الباوربوينت بنجاح.',
    pptxOrder: serializePptxOrderRow(updated, req.user!.id, true),
  });
});

router.post('/pptx/:id/upload-pptx', (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'معرف الطلب غير صالح.' });
    return;
  }

  pptxManualUpload.single('pptx')(req, res, (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({
        error: uploadErr instanceof Error ? uploadErr.message : 'تعذر رفع ملف الباوربوينت.',
      });
      return;
    }
    const db = getDb();
    const row = db.prepare('SELECT * FROM pptx_orders WHERE id = ?').get(id) as DbPptxOrder | undefined;
    if (!row) {
      res.status(404).json({ error: 'الطلب غير موجود.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف عرض بصيغة PPTX.' });
      return;
    }

    let saved: { pptxFilename: string };
    try {
      saved = saveValidatedPptxBuffer(req.file.buffer, row.order_code, 'manual_pptx');
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'ملف PPTX غير صالح.',
      });
      return;
    }

    const oldFilename = row.pptx_filename;
    db.prepare(
      `UPDATE pptx_orders
       SET status = 'COMPLETED',
           pptx_filename = ?,
           pptx_url = NULL,
           rejection_reason = NULL,
           generation_error = NULL,
           approved_by_user_id = COALESCE(approved_by_user_id, ?),
           approved_at = COALESCE(approved_at, datetime('now')),
           completed_at = COALESCE(completed_at, datetime('now')),
           cloud_synced = 0,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(saved.pptxFilename, req.user!.id, id);

    if (oldFilename && oldFilename !== saved.pptxFilename) {
      try {
        const oldPath = resolveSafePptxPath(oldFilename);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // ignore cleanup failure
      }
    }

    const updated = db
      .prepare(
        `SELECT o.*, u.phone AS owner_phone, u.full_name AS owner_name
         FROM pptx_orders o
         LEFT JOIN users u ON u.id = o.user_id
         WHERE o.id = ?`
      )
      .get(id) as DbPptxOrder & { owner_phone?: string; owner_name?: string };

    res.json({
      message: `تم رفع ملف PPTX واعتماد طلب الباوربوينت (${updated.order_code}) بنجاح.`,
      pptxOrder: serializePptxOrderRow(updated, req.user!.id, true),
    });
  });
});

export default router;

