import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  CheckCircle2,
  Clock,
  Cloud,
  CloudUpload,
  Database,
  Download,
  Eye,
  FileSpreadsheet,
  FileUp,
  Globe,
  HardDriveDownload,
  HardDriveUpload,
  KeyRound,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
  Users,
  X,
  XCircle,
  AlertTriangle,
  Check,
  Copy,
  Layers,
  Presentation,
  Printer,
  ShieldAlert,
  FileCheck2,
  Coins,
  Save,
} from 'lucide-react';
import {
  ApiError,
  approveAdminPptxOrder,
  approveAndGeneratePackage,
  approveAndGenerateResearch,
  downloadAdminBackupCsv,
  downloadAdminBackupJson,
  downloadAdminUsersCsv,
  fetchAdminCloudStoragePending,
  fetchAdminCloudSyncBatch,
  fetchAdminGenerationStatus,
  fetchAdminPptxOrders,
  fetchAdminRequestsPage,
  fetchAdminSingleCloudPaper,
  fetchAdminUsersPage,
  fetchAllAdminCloudPapers,
  fetchProtectedBlob,
  fetchVerifiedResearchPdf,
  importAdminBackupJson,
  isEmbeddedIframe,
  isInAppOrMobileBrowser,
  markCloudRecordsSynced,
  preparePptxDownload,
  prepareResearchPdfDownload,
  rebuildAdminResearchPdf,
  rejectAdminPptxOrder,
  rejectPackageRequest,
  rejectResearchRequest,
  resetAdminUserPassword,
  restoreCloudSnapshotToServer,
  retryAdminPptxOrder,
  retryAllFailedGenerations,
  syncAdminFromRemoteSite,
  updateAdminAiPricing,
  uploadAdminManualPptx,
  uploadManualResearchPdf,
  type AdminCloudPaperBundleItem,
} from '../lib/api';
import {
  AI_MODEL_CATALOG,
  DEFAULT_RESEARCH_AI_MODEL,
  DEFAULT_USD_TO_EGP_RATE,
  GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
  GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
  GEMINI_3_8_FLASH_PROMO_DEADLINE_AR,
  GEMINI_4_HYDROGEN_INPUT_USD_PER_1M,
  GEMINI_4_HYDROGEN_OUTPUT_USD_PER_1M,
  RESEARCH_BUDGET_ALERT_EGP,
  RESEARCH_BUDGET_SOFT_EGP,
  calculateBatchListAiCost,
  sanitizeModelUsdPer1MRate,
  sanitizeResearchAiModel,
  sanitizeUsdToEgpRate,
} from '../../shared/aiPricing';
import { LiveStreamPreview } from './LiveStreamPreview';
import { PdfReadyModal, type ReadyPdfPayload } from './PdfReadyModal';
import { auth, CLOUD_READ_OK_EVENT, DATA_CHANGED_EVENT } from '../lib/firebase';
import {
  uploadPdfToCloudStorage,
  uploadPptxToCloudStorage,
  uploadReceiptBlobToCloudStorage,
} from '../lib/cloudStorage';
import {
  CLOUD_PAGE_SIZE,
  FIRESTORE_UPGRADE_URL,
  clearCloudQuotaBlocked,
  connectCloudAdminAccount,
  disconnectCloudAccount,
  fetchAllCloudClientsReadOnly,
  fetchAllCloudOrdersReadOnly,
  fetchAllCloudPapersReadOnly,
  fetchCloudAdminCounters,
  fetchCloudClientsPage,
  fetchCloudOrdersPage,
  fetchCloudPackageChildOrders,
  fetchCloudSavedRecords,
  fetchSingleCloudResearchPaper,
  formatCloudSyncErrorArabic,
  isCloudQuotaBlocked,
  safeOrderIdForRef,
  syncAdminDatabaseToCloud,
  syncPromo48hToCloud,
  syncResearchJobsBatchToCloud,
  syncSingleOrderRecordToCloud,
  syncSinglePaperAndPdfUrlToCloud,
  syncSinglePptxOrderToCloud,
  updateCloudOrderMediaUrls,
  type CloudAdminCounters,
  type CloudClientRecord,
  type CloudOrderRecord,
  type CloudResearchPaperRecord,
  type ReadOnlyCloudBreakdown,
} from '../lib/cloudSync';
import type {
  ActiveQueueStatusSnapshot,
  AdminPromoStat,
  AdminRegisteredUser,
  AdminStats,
  AdminTokenSummary,
  AiPricingSettings,
  PptxOrderItem,
  PublicConfig,
  ReceiptVerificationStatus,
  RequestStatus,
  ResearchAiModel,
  ResearchPackageItem,
  ResearchRequestItem,
} from '../types';

function isCloudQuotaUiMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('resource-exhausted') ||
    msg.includes('الحصة') ||
    msg.includes('حد القراءة')
  );
}

interface AdminDashboardProps {
  token: string;
  config: PublicConfig;
}

const INITIAL_STATS: AdminStats = {
  total: 0,
  pending: 0,
  generating: 0,
  completed: 0,
  rejected: 0,
  failed: 0,
  allOrdersTotal: 0,
  allCompletedTotal: 0,
  allPendingTotal: 0,
};

function AdminStatusLabel({ status }: { status: RequestStatus }) {
  switch (status) {
    case 'PENDING_PAYMENT_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#f59e0b]/15 text-[#f59e0b] text-[11px] font-bold whitespace-nowrap">
          <Clock className="w-3 h-3 shrink-0" />
          <span>بانتظار مراجعة الدفع</span>
        </span>
      );
    case 'GENERATING':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#a855f7]/15 text-[#c084fc] text-[11px] font-bold whitespace-nowrap">
          <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
          <span>جاري إعداد البحث</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#00e5a3]/15 text-[#00e5a3] text-[11px] font-bold whitespace-nowrap">
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          <span>جاهز للتحميل</span>
        </span>
      );
    case 'REJECTED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#f43f5e]/15 text-[#fb7185] text-[11px] font-bold whitespace-nowrap">
          <XCircle className="w-3 h-3 shrink-0" />
          <span>مرفوض</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#f43f5e]/15 text-[#fb7185] text-[11px] font-bold whitespace-nowrap">
          <AlertTriangle className="w-3 h-3 shrink-0" />
          <span>تعذر التوليد</span>
        </span>
      );
  }
}

function ReceiptVerificationBadge({
  status,
  summary,
  txId,
}: {
  status?: ReceiptVerificationStatus;
  summary?: string | null;
  txId?: string | null;
}) {
  if (!status && !summary && !txId) return null;

  const badge = (() => {
    switch (status) {
      case 'GREEN':
        return {
          cls: 'bg-[#00e5a3]/12 border-[#00e5a3]/35 text-[#00e5a3]',
          icon: <FileCheck2 className="w-3 h-3 shrink-0" />,
          label: 'تم التحقق — مطابق',
        };
      case 'YELLOW':
        return {
          cls: 'bg-[#f59e0b]/12 border-[#f59e0b]/35 text-[#fbbf24]',
          icon: <AlertTriangle className="w-3 h-3 shrink-0" />,
          label: 'مراجعة يدوياً — اشتباه',
        };
      case 'RED':
        return {
          cls: 'bg-[#f43f5e]/15 border-[#f43f5e]/40 text-[#fda4af]',
          icon: <ShieldAlert className="w-3 h-3 shrink-0" />,
          label: 'تحذير — وصل مرفوض/غير مطابق',
        };
      default:
        return {
          cls: 'bg-white/[0.04] border-white/15 text-[#cbd5e1]',
          icon: <Clock className="w-3 h-3 shrink-0" />,
          label: 'قيد الفحص الآلي',
        };
    }
  })();

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold whitespace-nowrap ${badge.cls}`}
        >
          {badge.icon}
          <span>{badge.label}</span>
        </span>
        {txId && (
          <span
            dir="ltr"
            className="px-1.5 py-0.5 rounded bg-black/30 border border-white/10 font-mono-code text-[10px] text-[#38bdf8] tabular-nums"
          >
            TX: {txId}
          </span>
        )}
      </div>
      {summary && (
        <p className="text-[10px] text-[#94a3b8] leading-snug max-w-[260px] break-words">
          {summary}
        </p>
      )}
    </div>
  );
}

function AdminResearchUsageBadge({
  item,
  pricing,
  compact = false,
}: {
  item: ResearchRequestItem;
  pricing: AiPricingSettings;
  compact?: boolean;
}) {
  const totalTok = Number(item.totalTokens) || 0;
  const promptTok = Number(item.promptTokens) || 0;
  const outputTok = Number(item.outputTokens) || 0;
  const hasBatches = Array.isArray(item.batchUsages) && item.batchUsages.length > 0;
  if (!item.aiModel && totalTok <= 0 && !hasBatches) return null;

  const cost = calculateBatchListAiCost({
    batches: item.batchUsages,
    fallbackModel: item.aiModel || DEFAULT_RESEARCH_AI_MODEL,
    fallbackPromptTokens: promptTok,
    fallbackOutputTokens: outputTok,
    fallbackTotalTokens: totalTok,
    usdToEgpRate: pricing.usdToEgpRate,
    flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
    flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
  });

  const displayModel =
    cost.batches.length > 0
      ? cost.batches[cost.batches.length - 1].model
      : sanitizeResearchAiModel(item.aiModel || DEFAULT_RESEARCH_AI_MODEL);
  const displayCostEgp =
    typeof item.totalCostEgp === 'number' && item.totalCostEgp > 0
      ? item.totalCostEgp
      : cost.totalCostEgp;
  const overBudget =
    Boolean(item.isOverBudget) ||
    cost.isOverBudget ||
    displayCostEgp > RESEARCH_BUDGET_ALERT_EGP;

  return (
    <div
      className={`rounded-lg border ${
        overBudget
          ? 'border-[#f43f5e]/55 bg-[#f43f5e]/12'
          : 'border-[#38bdf8]/20 bg-[#0b1118]/75'
      } ${compact ? 'px-2 py-1.5 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'} space-y-1`}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`font-mono-code font-bold px-1.5 py-0.5 rounded border ${
              displayModel === 'gemini-3.8-flash'
                ? 'text-[#00e5a3] bg-[#00e5a3]/10 border-[#00e5a3]/30'
                : 'text-[#38bdf8] bg-[#38bdf8]/10 border-[#38bdf8]/30'
            }`}
          >
            {displayModel}
          </span>
          {overBudget && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#f43f5e]/20 border border-[#f43f5e]/55 text-[#fda4af] text-[10px] font-extrabold whitespace-nowrap">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>تجاوز الميزانية (&gt;{RESEARCH_BUDGET_ALERT_EGP.toFixed(0)} ج.م)</span>
            </span>
          )}
        </div>
        {cost.totalTokens > 0 && (
          <span
            className={`font-mono-code font-bold tabular-nums ${
              overBudget ? 'text-[#fda4af]' : 'text-[#00e5a3]'
            }`}
          >
            {cost.totalCostUsd.toFixed(4)} USD · {displayCostEgp.toFixed(2)} ج.م
          </span>
        )}
      </div>

      {cost.totalTokens > 0 && (
        <div className="font-mono-code text-[#94a3b8] tabular-nums leading-tight">
          الإجمالي: {cost.totalTokens.toLocaleString('en-US')} توكن (إدخال:{' '}
          {cost.promptTokens.toLocaleString('en-US')} / إخراج:{' '}
          {cost.outputTokens.toLocaleString('en-US')})
        </div>
      )}

      {cost.batches.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {cost.batches.map((b) => (
            <span
              key={b.batchIndex}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/35 border border-white/10 font-mono-code text-[9px] text-[#cbd5e1] tabular-nums"
            >
              <span className="text-[#38bdf8] font-bold">د{b.batchIndex}:</span>
              <span>{b.model.replace('gemini-', '')}</span>
              <span>({b.totalCostEgp.toFixed(2)} ج.م)</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AdminErrorTelemetryBox({
  item,
  compact = false,
}: {
  item: ResearchRequestItem;
  compact?: boolean;
}) {
  if (item.status !== 'FAILED') return null;
  const telemetry = item.errorTelemetry;
  if (!telemetry && !item.generationError) return null;

  return (
    <div
      className={`rounded-lg bg-[#f43f5e]/12 border border-[#f43f5e]/35 text-[#fda4af] space-y-1 ${
        compact ? 'p-1.5 text-[10px]' : 'p-2 text-[11px] max-w-[260px]'
      }`}
    >
      {telemetry && (
        <div className="flex flex-wrap items-center gap-1 font-mono-code text-[9px] tabular-nums">
          <span className="px-1.5 py-0.5 rounded bg-[#f43f5e]/25 border border-[#f43f5e]/50 font-extrabold text-white">
            {telemetry.errorCode}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-black/35 text-[#fcd34d] font-bold">
            دفعة {telemetry.batchIndex}/3
          </span>
          <span className="px-1.5 py-0.5 rounded bg-black/35 text-[#7dd3fc]">
            {telemetry.modelUsed}
          </span>
          <span className="text-[#cbd5e1]">
            {Math.round(telemetry.elapsedSec)}ث · {telemetry.receivedChars.toLocaleString('en-US')} ح
          </span>
        </div>
      )}
      <div className="leading-snug break-words">
        {item.generationError || telemetry?.rawMessage}
      </div>
    </div>
  );
}

type ProofTarget =
  | { kind: 'single'; item: ResearchRequestItem }
  | { kind: 'package'; item: ResearchPackageItem }
  | { kind: 'pptx'; item: PptxOrderItem }
  | { kind: 'cloud'; item: CloudOrderRecord };

type RejectTarget =
  | { kind: 'single'; item: ResearchRequestItem }
  | { kind: 'package'; item: ResearchPackageItem }
  | { kind: 'pptx'; item: PptxOrderItem };

type ModelPickerTarget =
  | { kind: 'single'; item: ResearchRequestItem; regenerate: boolean }
  | { kind: 'package'; item: ResearchPackageItem; regenerate: boolean }
  | { kind: 'retryAll' }
  | { kind: 'cloud'; item: CloudOrderRecord };

function buildResearchCopyText(req: ResearchRequestItem): string {
  const modeLabel =
    req.participationMode === 'INDIVIDUAL'
      ? 'فردي (طالب واحد)'
      : `جماعي (${req.participants.length} طلاب)`;

  const lines: string[] = [
    `رقم البحث: ${req.referenceCode}`,
    `المادة: ${req.subject}`,
    ...(req.trackLabel ? [`المسار: ${req.trackLabel}`] : []),
    `نوع البحث: ${modeLabel}`,
    `عنوان البحث: ${req.researchTitle}`,
    ...(req.teamName ? [`اسم المجموعة / الفريق: ${req.teamName}`] : []),
    ...(req.supervisorName ? [`اسم المعلم / المشرف: ${req.supervisorName}`] : []),
    `اسم الطالب (مقدم الطلب): ${req.studentName}${req.ownerPhone ? ` (${req.ownerPhone})` : ''}`,
    `المدرسة: ${req.schoolName}`,
    `الإدارة التعليمية: ${req.educationalAdmin}`,
    '',
    `الطلاب المشاركون (${req.participants.length}):`,
    ...req.participants.map((p, idx) => {
      const qList = p.questionNumbers?.length
        ? p.questionNumbers.map((q) => `س${q}`).join('، ')
        : 'غير محدد';
      const phonePart = p.phone ? ` (${p.phone})` : '';
      return `${idx + 1}. ${p.name}${phonePart} — الأسئلة: ${qList}`;
    }),
    '',
    'الأسئلة الخمسة للبحث:',
    ...req.questions.map((q, idx) => `${idx + 1}. ${q}`),
  ];

  return lines.join('\n');
}

export function AdminDashboard({ token, config }: AdminDashboardProps) {
  const [adminView, setAdminView] = useState<'ORDERS' | 'CLIENTS' | 'PROMOS' | 'PPTX' | 'CLOUD'>('ORDERS');
  const [requests, setRequests] = useState<ResearchRequestItem[]>([]);
  const [packages, setPackages] = useState<ResearchPackageItem[]>([]);
  const [pptxOrders, setPptxOrders] = useState<PptxOrderItem[]>([]);
  const [pptxStats, setPptxStats] = useState({
    total: 0,
    pending: 0,
    generating: 0,
    completed: 0,
    rejected: 0,
    failed: 0,
  });
  const [pptxStatusFilter, setPptxStatusFilter] = useState<string>('ALL');
  const [pptxSearch, setPptxSearch] = useState('');
  const [debouncedPptxSearch, setDebouncedPptxSearch] = useState('');
  const [pptxLoading, setPptxLoading] = useState(false);
  const [registeredUsers, setRegisteredUsers] = useState<AdminRegisteredUser[]>([]);
  const [promoStats, setPromoStats] = useState<AdminPromoStat[]>([]);
  const [stats, setStats] = useState<AdminStats>(INITIAL_STATS);
  const [usdToEgpRate, setUsdToEgpRate] = useState<number>(DEFAULT_USD_TO_EGP_RATE);
  const [flash38InputUsdPer1M, setFlash38InputUsdPer1M] = useState<number>(
    GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
  );
  const [flash38OutputUsdPer1M, setFlash38OutputUsdPer1M] = useState<number>(
    GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
  );
  const [exchangeRateInput, setExchangeRateInput] = useState<string>(
    String(DEFAULT_USD_TO_EGP_RATE)
  );
  const [flash38InputRateInput, setFlash38InputRateInput] = useState<string>(
    String(GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M)
  );
  const [flash38OutputRateInput, setFlash38OutputRateInput] = useState<string>(
    String(GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M)
  );
  const [exchangeRateDirty, setExchangeRateDirty] = useState(false);
  const [pricingRatesDirty, setPricingRatesDirty] = useState(false);
  const [savingExchangeRate, setSavingExchangeRate] = useState(false);
  const [tokenSummary, setTokenSummary] = useState<AdminTokenSummary>({
    promptTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    inputCostUsd: 0,
    outputCostUsd: 0,
    totalCostUsd: 0,
    totalCostEgp: 0,
    usdToEgpRate: DEFAULT_USD_TO_EGP_RATE,
    flash38InputUsdPer1M: GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
    flash38OutputUsdPer1M: GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
    measuredRequestsCount: 0,
  });
  const [modelPickerTarget, setModelPickerTarget] =
    useState<ModelPickerTarget | null>(null);
  const [selectedPickerModel, setSelectedPickerModel] = useState<ResearchAiModel>(
    DEFAULT_RESEARCH_AI_MODEL
  );
  const [autoFallbackEnabled, setAutoFallbackEnabled] = useState<boolean>(false);
  const [queueStatus, setQueueStatus] = useState<ActiveQueueStatusSnapshot | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'PACKAGES' | 'SINGLES'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [clientSearch, setClientSearch] = useState('');
  const [debouncedClientSearch, setDebouncedClientSearch] = useState('');
  const [clientPage, setClientPage] = useState(1);
  const [totalUsersCount, setTotalUsersCount] = useState(0);
  const [totalClientPages, setTotalClientPages] = useState(1);
  const [packagesPage, setPackagesPage] = useState(1);
  const [totalFilteredPackages, setTotalFilteredPackages] = useState(0);
  const [totalPackagePages, setTotalPackagePages] = useState(1);
  const [requestsPage, setRequestsPage] = useState(1);
  const [totalFilteredSingles, setTotalFilteredSingles] = useState(0);
  const [totalRequestPages, setTotalRequestPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [cloudUser, setCloudUser] = useState<FirebaseUser | null>(auth.currentUser);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudRecords, setCloudRecords] = useState<{
    clients: CloudClientRecord[];
    orders: CloudOrderRecord[];
    papers?: CloudResearchPaperRecord[];
  } | null>(null);
  const [cloudCounters, setCloudCounters] = useState<CloudAdminCounters | null>(null);
  const [cloudCountersLoading, setCloudCountersLoading] = useState(false);
  const [cloudClientSearch, setCloudClientSearch] = useState('');
  const [cloudOrderSearch, setCloudOrderSearch] = useState('');
  const [cloudOrderStatusFilter, setCloudOrderStatusFilter] = useState('ALL');
  const [cloudOrderKindFilter, setCloudOrderKindFilter] = useState<'ALL' | 'SINGLE' | 'PACKAGE' | 'PPTX'>('ALL');
  const [cloudClientsCursorStack, setCloudClientsCursorStack] = useState<
    Array<QueryDocumentSnapshot<DocumentData> | null>
  >([null]);
  const [cloudClientsPageIndex, setCloudClientsPageIndex] = useState(0);
  const [cloudClientsHasMore, setCloudClientsHasMore] = useState(false);
  const [cloudClientsLastDoc, setCloudClientsLastDoc] =
    useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [cloudClientsLoading, setCloudClientsLoading] = useState(false);

  const [cloudOrdersCursorStack, setCloudOrdersCursorStack] = useState<
    Array<QueryDocumentSnapshot<DocumentData> | null>
  >([null]);
  const [cloudOrdersPageIndex, setCloudOrdersPageIndex] = useState(0);
  const [cloudOrdersHasMore, setCloudOrdersHasMore] = useState(false);
  const [cloudOrdersLastDoc, setCloudOrdersLastDoc] =
    useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [cloudOrdersLoading, setCloudOrdersLoading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const manualPdfInputRef = useRef<HTMLInputElement | null>(null);
  const manualPdfTargetRef = useRef<ResearchRequestItem | null>(null);
  const manualPptxInputRef = useRef<HTMLInputElement | null>(null);
  const manualPptxTargetRef = useRef<PptxOrderItem | null>(null);
  const autoCloudCheckedRef = useRef<string | null>(null);
  const lastAutoCloudPullAtRef = useRef<number>(0);
  const autoCloudPullInFlightRef = useRef<boolean>(false);
  const autoPapersBackfillAttemptedRef = useRef<boolean>(false);
  const immediateCompletedSyncInFlightRef = useRef<boolean>(false);
  const lastCompletedSyncSignatureRef = useRef<string>('');
  const [cloudCheckSettledUid, setCloudCheckSettledUid] = useState<string | null>(null);
  const lastCloudSyncSignatureRef = useRef<string>('');
  const syncedPromoSignatureRef = useRef<string>('');
  const lastCountersFetchAtRef = useRef<number>(0);
  const watchedGeneratingIdsRef = useRef<Set<number>>(new Set());
  const uploadedCompletedIdsRef = useRef<Set<number>>(new Set());
  const watchedGeneratingPptxIdsRef = useRef<Set<number>>(new Set());
  const uploadedCompletedPptxIdsRef = useRef<Set<number>>(new Set());
  const fullMigrationStopRef = useRef<boolean>(false);
  const [fullMigrationState, setFullMigrationState] = useState<{
    running: boolean;
    phase: string;
    clientsDone: number;
    ordersDone: number;
    papersDone: number;
    receiptsDone: number;
    pdfsDone: number;
    pptxDone: number;
    remainingEstimate: string;
  } | null>(null);
  const [missingPdfRebuildBusy, setMissingPdfRebuildBusy] = useState(false);
  const [readOnlySyncBusy, setReadOnlySyncBusy] = useState(false);
  const [lastCloudBreakdown, setLastCloudBreakdown] =
    useState<ReadOnlyCloudBreakdown | null>(null);

  const [proofModal, setProofModal] = useState<{
    target: ProofTarget;
    url: string;
    mimeType: string;
  } | null>(null);

  const [rejectModalTarget, setRejectModalTarget] =
    useState<RejectTarget | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [detailsReq, setDetailsReq] = useState<ResearchRequestItem | null>(null);
  const [copiedDetails, setCopiedDetails] = useState(false);
  const [resetPasswordTarget, setResetPasswordTarget] =
    useState<AdminRegisteredUser | null>(null);
  const [newClientPassword, setNewClientPassword] = useState('');
  const [resetPasswordBusy, setResetPasswordBusy] = useState(false);
  const [readyPdf, setReadyPdf] = useState<ReadyPdfPayload | null>(null);
  const [remoteSyncOpen, setRemoteSyncOpen] = useState(false);
  const [remoteSyncUrl, setRemoteSyncUrl] = useState('https://baccalaureatemasr.ai.studio');
  const [remoteSyncPhone, setRemoteSyncPhone] = useState('');
  const [remoteSyncPassword, setRemoteSyncPassword] = useState('');
  const [remoteSyncIncludeProofs, setRemoteSyncIncludeProofs] = useState(true);
  const [remoteSyncIncludePdfs, setRemoteSyncIncludePdfs] = useState(true);
  const [remoteSyncBusy, setRemoteSyncBusy] = useState(false);

  useEffect(() => {
    setCopiedDetails(false);
  }, [detailsReq]);

  useEffect(() => {
    if (!copiedDetails) return;
    const timer = setTimeout(() => setCopiedDetails(false), 2500);
    return () => clearTimeout(timer);
  }, [copiedDetails]);

  const handleCopyResearchDetails = useCallback(async () => {
    if (!detailsReq) return;
    const text = buildResearchCopyText(detailsReq);
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedDetails(true);
  }, [detailsReq]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setCloudUser(fbUser);
    });
    return unsubscribe;
  }, []);

  const clearQuotaErrorIfAny = useCallback(() => {
    setError((prev) => (prev && isCloudQuotaUiMessage(prev) ? null : prev));
  }, []);

  const refreshCloudCounters = useCallback(
    async (allowBypassQuotaCache = false): Promise<CloudAdminCounters | null> => {
      if (!cloudUser || !cloudUser.emailVerified) return null;
      const now = Date.now();
      if (!allowBypassQuotaCache && now - lastCountersFetchAtRef.current < 5000) {
        return null;
      }
      lastCountersFetchAtRef.current = now;
      setCloudCountersLoading(true);
      try {
        const counters = await fetchCloudAdminCounters({ allowBypassQuotaCache });
        setCloudCounters(counters);
        clearQuotaErrorIfAny();
        return counters;
      } catch (err) {
        if (allowBypassQuotaCache) {
          setError(
            formatCloudSyncErrorArabic(err, 'تعذر قراءة العدادات السحابية من Firestore.')
          );
        }
        return null;
      } finally {
        setCloudCountersLoading(false);
      }
    },
    [cloudUser, clearQuotaErrorIfAny]
  );

  const handleRetryCloudCheck = useCallback(async () => {
    clearCloudQuotaBlocked();
    setError(null);
    if (!cloudUser || !cloudUser.emailVerified) {
      await handleConnectAndSyncCloud();
      return;
    }
    const counters = await refreshCloudCounters(true);
    if (counters) {
      setNotice('تمت استعادة الاتصال السحابي وتحديث عدادات Firestore بنجاح.');
    }
  }, [cloudUser, refreshCloudCounters]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedClientSearch(clientSearch.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [clientSearch]);

  const loadClientsPage = useCallback(async () => {
    setClientsLoading(true);
    try {
      const usersRes = await fetchAdminUsersPage(token, {
        page: clientPage,
        limit: 25,
        q: debouncedClientSearch,
      });
      setRegisteredUsers(usersRes.users || []);
      setTotalUsersCount(usersRes.total);
      setTotalClientPages(usersRes.totalPages);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل قائمة العملاء.');
      }
    } finally {
      setClientsLoading(false);
    }
  }, [token, clientPage, debouncedClientSearch]);

  const loadRequests = useCallback(
    async (includeUsers = false) => {
      try {
        const reqRes = await fetchAdminRequestsPage(token, {
          status: statusFilter,
          type: typeFilter,
          packagesPage,
          requestsPage,
          limit: 25,
          q: debouncedSearchQuery,
        });
        setRequests(reqRes.requests);
        setPackages(reqRes.packages || []);
        setTotalFilteredSingles(reqRes.totalFilteredSingles);
        setTotalFilteredPackages(reqRes.totalFilteredPackages);
        setTotalRequestPages(reqRes.totalRequestPages);
        setTotalPackagePages(reqRes.totalPackagePages);
        setStats(reqRes.stats);
        setPromoStats(reqRes.promoStats || []);
        if (reqRes.aiPricingSettings) {
          setUsdToEgpRate(reqRes.aiPricingSettings.usdToEgpRate);
          setFlash38InputUsdPer1M(reqRes.aiPricingSettings.flash38InputUsdPer1M);
          setFlash38OutputUsdPer1M(reqRes.aiPricingSettings.flash38OutputUsdPer1M);
          if (!exchangeRateDirty) {
            setExchangeRateInput(String(reqRes.aiPricingSettings.usdToEgpRate));
          }
          if (!pricingRatesDirty) {
            setFlash38InputRateInput(String(reqRes.aiPricingSettings.flash38InputUsdPer1M));
            setFlash38OutputRateInput(String(reqRes.aiPricingSettings.flash38OutputUsdPer1M));
          }
        } else if (typeof reqRes.usdToEgpRate === 'number' && reqRes.usdToEgpRate > 0) {
          setUsdToEgpRate(reqRes.usdToEgpRate);
          if (!exchangeRateDirty) {
            setExchangeRateInput(String(reqRes.usdToEgpRate));
          }
        }
        if (reqRes.tokenSummary) {
          setTokenSummary(reqRes.tokenSummary);
        }
        if (typeof reqRes.stats.usersCount === 'number') {
          setTotalUsersCount(reqRes.stats.usersCount);
        }
        if (includeUsers || adminView === 'CLIENTS') {
          await loadClientsPage();
        }
        setError(null);
      } catch (err) {
        if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError('تعذر تحميل بيانات لوحة الإدارة.');
        }
      } finally {
        setLoading(false);
      }
    },
    [
      token,
      statusFilter,
      typeFilter,
      packagesPage,
      requestsPage,
      debouncedSearchQuery,
      adminView,
      loadClientsPage,
      exchangeRateDirty,
      pricingRatesDirty,
    ]
  );

  const handleSaveAiPricing = async () => {
    const parsedRate = Number(exchangeRateInput);
    const parsedFlashIn = Number(flash38InputRateInput);
    const parsedFlashOut = Number(flash38OutputRateInput);
    if (!Number.isFinite(parsedRate) || parsedRate <= 0 || parsedRate > 1000) {
      setError('يرجى إدخال سعر صرف صالح للدولار (أكبر من 0 وأقل من أو يساوي 1000 ج.م).');
      return;
    }
    if (!Number.isFinite(parsedFlashIn) || parsedFlashIn < 0 || parsedFlashIn > 1000) {
      setError('يرجى إدخال سعر إدخال صالح لنموذج gemini-3.8-flash (بالدولار لكل مليون توكن).');
      return;
    }
    if (!Number.isFinite(parsedFlashOut) || parsedFlashOut < 0 || parsedFlashOut > 1000) {
      setError('يرجى إدخال سعر إخراج صالح لنموذج gemini-3.8-flash (بالدولار لكل مليون توكن).');
      return;
    }
    setSavingExchangeRate(true);
    setError(null);
    try {
      const res = await updateAdminAiPricing(token, {
        usdToEgpRate: parsedRate,
        flash38InputUsdPer1M: parsedFlashIn,
        flash38OutputUsdPer1M: parsedFlashOut,
      });
      setUsdToEgpRate(res.aiPricingSettings.usdToEgpRate);
      setFlash38InputUsdPer1M(res.aiPricingSettings.flash38InputUsdPer1M);
      setFlash38OutputUsdPer1M(res.aiPricingSettings.flash38OutputUsdPer1M);
      setExchangeRateInput(String(res.aiPricingSettings.usdToEgpRate));
      setFlash38InputRateInput(String(res.aiPricingSettings.flash38InputUsdPer1M));
      setFlash38OutputRateInput(String(res.aiPricingSettings.flash38OutputUsdPer1M));
      setExchangeRateDirty(false);
      setPricingRatesDirty(false);
      setTokenSummary(res.tokenSummary);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذر تحديث إعدادات التسعير وسعر الصرف.');
    } finally {
      setSavingExchangeRate(false);
    }
  };

  const loadPptxOrders = useCallback(async () => {
    setPptxLoading(true);
    try {
      const res = await fetchAdminPptxOrders(
        token,
        pptxStatusFilter,
        debouncedPptxSearch
      );
      setPptxOrders(res.pptxOrders || []);
      if (res.stats) {
        setPptxStats(res.stats);
      }
    } catch (err) {
      if (adminView === 'PPTX') {
        setError(
          err instanceof ApiError
            ? err.message
            : 'تعذر تحميل طلبات الباوربوينت.'
        );
      }
    } finally {
      setPptxLoading(false);
    }
  }, [token, pptxStatusFilter, debouncedPptxSearch, adminView]);

  const loadGenerationStatus = useCallback(async () => {
    try {
      const snap = await fetchAdminGenerationStatus(token);
      setQueueStatus(snap);
    } catch {
      // Non-blocking background queue telemetry
    }
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedPptxSearch(pptxSearch.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [pptxSearch]);

  useEffect(() => {
    void loadRequests(false);
    void loadGenerationStatus();
  }, [loadRequests, loadGenerationStatus]);

  useEffect(() => {
    void loadPptxOrders();
  }, [loadPptxOrders]);

  useEffect(() => {
    if (adminView === 'CLIENTS') {
      void loadClientsPage();
    }
  }, [adminView, loadClientsPage]);

  useEffect(() => {
    const handleDataChanged = () => {
      void loadRequests(adminView === 'CLIENTS');
      void loadPptxOrders();
      void loadGenerationStatus();
      if (cloudUser?.emailVerified) {
        void refreshCloudCounters(false);
      }
    };
    window.addEventListener(DATA_CHANGED_EVENT, handleDataChanged);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, handleDataChanged);
    };
  }, [loadRequests, loadPptxOrders, loadGenerationStatus, adminView, cloudUser, refreshCloudCounters]);

  useEffect(() => {
    if (!cloudUser?.emailVerified) return;
    const promo = config.promo48h ?? config.blackFridayPromo;
    if (!promo) return;
    const sig = `${promo.active}_${promo.startsAtMs}_${promo.endsAtMs}_${promo.promoPriceEgp}_${promo.packagePromoPriceEgp}_${promo.pptxPrice11To12Egp ?? ''}_${promo.pptxPrice13To15Egp ?? ''}`;
    if (syncedPromoSignatureRef.current === sig) return;
    syncedPromoSignatureRef.current = sig;
    void syncPromo48hToCloud(promo).catch(() => false);
  }, [cloudUser, config.promo48h, config.blackFridayPromo]);

  useEffect(() => {
    setPackagesPage(1);
    setRequestsPage(1);
  }, [statusFilter, typeFilter, debouncedSearchQuery]);

  useEffect(() => {
    setClientPage(1);
  }, [debouncedClientSearch]);

  // Automatically clear any red Firestore Quota Exceeded banner as soon as any Firestore read succeeds
  useEffect(() => {
    const handleCloudReadOk = () => {
      clearQuotaErrorIfAny();
    };
    window.addEventListener(CLOUD_READ_OK_EVENT, handleCloudReadOk);
    return () => {
      window.removeEventListener(CLOUD_READ_OK_EVENT, handleCloudReadOk);
    };
  }, [clearQuotaErrorIfAny]);

  const runReadOnlyCloudSync = useCallback(
    async (options?: {
      includeAllClients?: boolean;
      includePapers?: boolean;
      progressPrefix?: string;
    }): Promise<{
      counters: CloudAdminCounters;
      breakdown: ReadOnlyCloudBreakdown;
      restoredUsers: number;
      restoredPackages: number;
      restoredRequests: number;
      restoredPptxOrders: number;
      restoredPapers: number;
      upgradedToCompleted: number;
      updatedUrls: number;
    }> => {
      const counters = await fetchCloudAdminCounters({ allowBypassQuotaCache: true });
      setCloudCounters(counters);
      clearQuotaErrorIfAny();

      const serverUsersTotal = stats.usersCount ?? totalUsersCount;
      let restoredUsers = 0;
      let restoredPackages = 0;
      let restoredRequests = 0;
      let restoredPptxOrders = 0;
      let restoredPapers = 0;
      let upgradedToCompleted = 0;
      let updatedUrls = 0;

      const sampleClients: CloudClientRecord[] = [];
      const sampleOrders: CloudOrderRecord[] = [];

      if (options?.includeAllClients || counters.clientsCount > serverUsersTotal) {
        await fetchAllCloudClientsReadOnly({
          allowBypassQuotaCache: true,
          pageSize: 350,
          onBatch: async (clientsBatch, progress) => {
            if (sampleClients.length < CLOUD_PAGE_SIZE) {
              sampleClients.push(
                ...clientsBatch.slice(0, CLOUD_PAGE_SIZE - sampleClients.length)
              );
            }
            if (options?.progressPrefix) {
              setNotice(
                `${options.progressPrefix}: قراءة العملاء (${progress.totalFetched.toLocaleString('en-US')})...`
              );
            }
            const res = await restoreCloudSnapshotToServer(token, {
              clients: clientsBatch,
              orders: [],
            });
            restoredUsers += res.restoredUsers;
          },
        });
      }

      const ordersResult = await fetchAllCloudOrdersReadOnly({
        allowBypassQuotaCache: true,
        pageSize: 200,
        onBatch: async (ordersBatch, progress) => {
          if (sampleOrders.length < CLOUD_PAGE_SIZE) {
            sampleOrders.push(
              ...ordersBatch.slice(0, CLOUD_PAGE_SIZE - sampleOrders.length)
            );
          }
          if (options?.progressPrefix) {
            setNotice(
              `${options.progressPrefix}: قراءة الطلبات (${progress.totalFetched.toLocaleString('en-US')})...`
            );
          }
          const res = await restoreCloudSnapshotToServer(token, {
            clients: [],
            orders: ordersBatch,
          });
          restoredPackages += res.restoredPackages;
          restoredRequests += res.restoredRequests;
          restoredPptxOrders += res.restoredPptxOrders ?? 0;
          upgradedToCompleted += res.upgradedToCompleted ?? 0;
          updatedUrls += res.updatedUrls ?? 0;
        },
      });
      setLastCloudBreakdown(ordersResult.breakdown);

      if (options?.includePapers && counters.papersCount > 0) {
        await fetchAllCloudPapersReadOnly({
          allowBypassQuotaCache: true,
          pageSize: 20,
          onBatch: async (papersBatch, progress) => {
            if (options?.progressPrefix) {
              setNotice(
                `${options.progressPrefix}: استعادة نصوص الأبحاث (${progress.totalFetched.toLocaleString('en-US')})...`
              );
            }
            const res = await restoreCloudSnapshotToServer(token, {
              clients: [],
              orders: [],
              papers: papersBatch,
            });
            restoredRequests += res.restoredRequests;
            restoredPapers += res.restoredPapers;
            upgradedToCompleted += res.upgradedToCompleted ?? 0;
            updatedUrls += res.updatedUrls ?? 0;
          },
        });
      }

      if (sampleClients.length > 0 || sampleOrders.length > 0) {
        setCloudRecords((prev) => ({
          clients: sampleClients.length > 0 ? sampleClients : prev?.clients ?? [],
          orders: sampleOrders.length > 0 ? sampleOrders : prev?.orders ?? [],
          papers: prev?.papers,
        }));
      }

      return {
        counters,
        breakdown: ordersResult.breakdown,
        restoredUsers,
        restoredPackages,
        restoredRequests,
        restoredPptxOrders,
        restoredPapers,
        upgradedToCompleted,
        updatedUrls,
      };
    },
    [token, stats.usersCount, totalUsersCount, clearQuotaErrorIfAny]
  );

  const runAutoCloudCheckAndPull = useCallback(
    async (options?: { force?: boolean; minIntervalMs?: number }) => {
      if (!cloudUser || !cloudUser.emailVerified || loading || isCloudQuotaBlocked()) {
        return;
      }
      if (autoCloudPullInFlightRef.current) {
        return;
      }
      const now = Date.now();
      const minIntervalMs = options?.minIntervalMs ?? 20000;
      if (!options?.force && now - lastAutoCloudPullAtRef.current < minIntervalMs) {
        return;
      }

      autoCloudPullInFlightRef.current = true;
      lastAutoCloudPullAtRef.current = now;
      autoCloudCheckedRef.current = cloudUser.uid;

      try {
        const counters = await fetchCloudAdminCounters({ allowBypassQuotaCache: true });
        setCloudCounters(counters);
        clearQuotaErrorIfAny();

        const serverUsersTotal = stats.usersCount ?? totalUsersCount;
        const localAllOrdersTotal = stats.allOrdersTotal ?? (stats.total + pptxStats.total);
        const localAllCompletedTotal =
          stats.allCompletedTotal ?? (stats.completed + pptxStats.completed);
        const localAllPendingTotal = stats.allPendingTotal ?? (stats.pending + pptxStats.pending);

        const cloudHasMoreClients = counters.clientsCount > serverUsersTotal;
        const cloudHasMoreOrders = counters.totalOrdersCount > localAllOrdersTotal;
        const cloudHasMoreCompleted = counters.completedCount > localAllCompletedTotal;
        const cloudHasMorePapers = counters.papersCount > localAllCompletedTotal;
        const localHasInflatedPendingVsCloud =
          counters.pendingCount < localAllPendingTotal && counters.completedCount > 0;
        const missingLocalPapers =
          !autoPapersBackfillAttemptedRef.current &&
          (stats.completedMissingContentCount ?? 0) > 0 &&
          counters.papersCount > 0;

        if (
          cloudHasMoreClients ||
          cloudHasMoreOrders ||
          cloudHasMoreCompleted ||
          cloudHasMorePapers ||
          localHasInflatedPendingVsCloud ||
          missingLocalPapers
        ) {
          if (missingLocalPapers) {
            autoPapersBackfillAttemptedRef.current = true;
          }
          const syncRes = await runReadOnlyCloudSync({
            includeAllClients: cloudHasMoreClients,
            includePapers:
              cloudHasMorePapers ||
              cloudHasMoreCompleted ||
              localHasInflatedPendingVsCloud ||
              missingLocalPapers,
          });
          setCloudCounters(syncRes.counters);

          await Promise.all([
            loadRequests(adminView === 'CLIENTS' || syncRes.restoredUsers > 0),
            loadPptxOrders(),
            loadGenerationStatus(),
          ]);

          if (
            syncRes.restoredUsers > 0 ||
            syncRes.restoredPackages > 0 ||
            syncRes.restoredRequests > 0 ||
            syncRes.restoredPptxOrders > 0 ||
            syncRes.restoredPapers > 0 ||
            syncRes.upgradedToCompleted > 0 ||
            syncRes.updatedUrls > 0
          ) {
            setNotice(
              `تمت مزامنة الحالات تلقائياً من Firestore (الإجمالي ${syncRes.breakdown.totalOrders} · المكتمل ${syncRes.breakdown.completedOrders} · الانتظار ${syncRes.breakdown.pendingOrders}): استعادة ${syncRes.restoredRequests} بحث و ${syncRes.restoredPackages} باكدج و ${syncRes.upgradedToCompleted} ترقية لمكتمل و ${syncRes.restoredPapers} محتوى PDF.`
            );
          }
        }
      } catch (err) {
        setError(
          formatCloudSyncErrorArabic(
            err,
            'تعذر قراءة التحديثات من Firestore — يمكنك الضغط على «مزامنة الحالات من قاعدة البيانات».'
          )
        );
      } finally {
        autoCloudPullInFlightRef.current = false;
        setCloudCheckSettledUid(cloudUser.uid);
      }
    },
    [
      cloudUser,
      loading,
      stats.usersCount,
      stats.allOrdersTotal,
      stats.allCompletedTotal,
      stats.allPendingTotal,
      stats.completedMissingContentCount,
      stats.total,
      stats.completed,
      stats.pending,
      pptxStats.total,
      pptxStats.completed,
      pptxStats.pending,
      totalUsersCount,
      adminView,
      clearQuotaErrorIfAny,
      runReadOnlyCloudSync,
      loadRequests,
      loadPptxOrders,
      loadGenerationStatus,
    ]
  );

  // Automatic Firestore counters check + read-only pull + immediate UI refresh
  useEffect(() => {
    if (!cloudUser || !cloudUser.emailVerified || loading) {
      if (!cloudUser) {
        autoCloudCheckedRef.current = null;
        lastAutoCloudPullAtRef.current = 0;
        autoPapersBackfillAttemptedRef.current = false;
        setCloudCheckSettledUid(null);
        setCloudCounters(null);
      }
      return;
    }

    const isFirstCheckForUid = autoCloudCheckedRef.current !== cloudUser.uid;
    void runAutoCloudCheckAndPull({
      force: isFirstCheckForUid,
      minIntervalMs: 25000,
    });
  }, [
    cloudUser,
    loading,
    stats.allOrdersTotal,
    stats.allCompletedTotal,
    stats.allPendingTotal,
    runAutoCloudCheckAndPull,
  ]);

  // Re-check Firestore automatically whenever the admin returns to the tab or regains network
  useEffect(() => {
    if (!cloudUser || !cloudUser.emailVerified) return;
    const handleVisibilityOrOnline = () => {
      if (document.visibilityState === 'hidden') return;
      void runAutoCloudCheckAndPull({ minIntervalMs: 20000 });
    };
    window.addEventListener('online', handleVisibilityOrOnline);
    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
    return () => {
      window.removeEventListener('online', handleVisibilityOrOnline);
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
    };
  }, [cloudUser, runAutoCloudCheckAndPull]);

  // Strict differential background backup: pulls only small unsynced batch (never blocked while other items generate)
  useEffect(() => {
    if (
      !cloudUser ||
      !cloudUser.emailVerified ||
      cloudCheckSettledUid !== cloudUser.uid ||
      loading ||
      isCloudQuotaBlocked()
    ) {
      return;
    }
    const serverUsersTotal = stats.usersCount ?? totalUsersCount;
    const sig = `${serverUsersTotal}:${stats.total}:${stats.completed}:${stats.allCompletedTotal ?? 0}:${stats.rejected}:${stats.failed}:${pptxStats.total}:${pptxStats.completed}:${pptxStats.rejected}:${pptxStats.failed}`;
    const sigKey = `bakaloria_cloud_sig_v6_${cloudUser.uid}`;
    const storedSig = (() => {
      try {
        return sessionStorage.getItem(sigKey) || '';
      } catch {
        return '';
      }
    })();

    if (sig === lastCloudSyncSignatureRef.current || sig === storedSig) {
      lastCloudSyncSignatureRef.current = sig;
      return;
    }

    const timer = setTimeout(() => {
      lastCloudSyncSignatureRef.current = sig;
      void (async () => {
        try {
          const [batchRes, papers] = await Promise.all([
            fetchAdminCloudSyncBatch(token, { maxUsers: 50, maxOrders: 50 }),
            fetchAllAdminCloudPapers(token, {
              onlyUnsynced: true,
              maxItems: CLOUD_PAGE_SIZE,
            }),
          ]);
          const syncResult = await syncAdminDatabaseToCloud({
            users: batchRes.users,
            requests: batchRes.requests,
            packages: batchRes.packages,
            pptxOrders: batchRes.pptxOrders || [],
            papers,
            promoStats,
            skipCollectionScan: true,
            maxClientsPerSync: CLOUD_PAGE_SIZE,
            maxOrdersPerSync: CLOUD_PAGE_SIZE,
            maxPapersPerSync: CLOUD_PAGE_SIZE,
            maxClientChecksPerSync: CLOUD_PAGE_SIZE,
            maxOrderChecksPerSync: CLOUD_PAGE_SIZE,
          });
          if (
            syncResult.syncedClientPhones.length > 0 ||
            syncResult.syncedPackageCodes.length > 0 ||
            syncResult.syncedRequestRefs.length > 0 ||
            syncResult.syncedPptxRefs.length > 0 ||
            syncResult.syncedPaperRefs.length > 0
          ) {
            await markCloudRecordsSynced(token, {
              clientPhones: syncResult.syncedClientPhones,
              packageCodes: syncResult.syncedPackageCodes,
              requestRefs: syncResult.syncedRequestRefs,
              pptxRefs: syncResult.syncedPptxRefs,
              paperRefs: syncResult.syncedPaperRefs,
            });
            void refreshCloudCounters(false);
          }
          clearQuotaErrorIfAny();
          if (
            batchRes.totalUnsyncedUsers <= syncResult.syncedClients &&
            batchRes.totalUnsyncedOrders <= syncResult.syncedOrders &&
            syncResult.remainingUnsyncedPapers === 0
          ) {
            try {
              sessionStorage.setItem(sigKey, sig);
            } catch {
              // ignore
            }
          }
        } catch {
          // Non-blocking background backup
        }
      })();
    }, 6000);

    return () => clearTimeout(timer);
  }, [
    cloudUser,
    cloudCheckSettledUid,
    loading,
    token,
    stats.usersCount,
    totalUsersCount,
    stats.total,
    stats.completed,
    stats.allCompletedTotal,
    stats.rejected,
    stats.failed,
    pptxStats.total,
    pptxStats.completed,
    pptxStats.rejected,
    pptxStats.failed,
    promoStats,
    clearQuotaErrorIfAny,
    refreshCloudCounters,
  ]);

  const syncPendingCompletedOrdersToCloud = useCallback(async () => {
    if (
      !auth.currentUser?.emailVerified ||
      isCloudQuotaBlocked() ||
      immediateCompletedSyncInFlightRef.current
    ) {
      return;
    }
    immediateCompletedSyncInFlightRef.current = true;
    try {
      const [batchRes, papers] = await Promise.all([
        fetchAdminCloudSyncBatch(token, { maxUsers: 25, maxOrders: 60 }),
        fetchAllAdminCloudPapers(token, {
          onlyUnsynced: true,
          maxItems: CLOUD_PAGE_SIZE,
        }),
      ]);

      const completedPackages = batchRes.packages.filter(
        (pkg) =>
          pkg.status === 'COMPLETED' ||
          pkg.researches.some((child) => child.status === 'COMPLETED')
      );
      const completedRequests = batchRes.requests.filter((r) => r.status === 'COMPLETED');
      const completedPptx = (batchRes.pptxOrders || []).filter(
        (o) => o.status === 'COMPLETED'
      );

      if (
        completedPackages.length > 0 ||
        completedRequests.length > 0 ||
        completedPptx.length > 0 ||
        papers.length > 0
      ) {
        const syncResult = await syncAdminDatabaseToCloud({
          users: batchRes.users,
          requests: completedRequests,
          packages: completedPackages,
          pptxOrders: completedPptx,
          papers,
          promoStats,
          skipCollectionScan: true,
          maxClientsPerSync: CLOUD_PAGE_SIZE,
          maxOrdersPerSync: CLOUD_PAGE_SIZE,
          maxPapersPerSync: CLOUD_PAGE_SIZE,
          maxClientChecksPerSync: CLOUD_PAGE_SIZE,
          maxOrderChecksPerSync: CLOUD_PAGE_SIZE,
        });

        if (
          syncResult.syncedClientPhones.length > 0 ||
          syncResult.syncedPackageCodes.length > 0 ||
          syncResult.syncedRequestRefs.length > 0 ||
          syncResult.syncedPptxRefs.length > 0 ||
          syncResult.syncedPaperRefs.length > 0
        ) {
          await markCloudRecordsSynced(token, {
            clientPhones: syncResult.syncedClientPhones,
            packageCodes: syncResult.syncedPackageCodes,
            requestRefs: syncResult.syncedRequestRefs,
            pptxRefs: syncResult.syncedPptxRefs,
            paperRefs: syncResult.syncedPaperRefs,
          });
        }
      }

      const pendingStorage = await fetchAdminCloudStoragePending(token, 5).catch(
        () => null
      );
      if (pendingStorage && pendingStorage.pdfs.length > 0) {
        const uploadedPdfUrls: Record<string, string> = {};
        const syncedRefs: string[] = [];
        for (const pendingPdf of pendingStorage.pdfs) {
          try {
            const prepared = await prepareResearchPdfDownload(token, pendingPdf.id);
            let finalPdfUrl =
              prepared.downloadUrl && /^https?:\/\//i.test(prepared.downloadUrl)
                ? prepared.downloadUrl
                : '';
            if (!finalPdfUrl && prepared.downloadUrl) {
              const pdfRes = await fetch(prepared.downloadUrl, {
                credentials: 'include',
              });
              if (pdfRes.ok) {
                const pdfBlob = await pdfRes.blob();
                if (pdfBlob.size > 0) {
                  const orderId = safeOrderIdForRef(
                    pendingPdf.referenceCode,
                    `req_${pendingPdf.id}`
                  );
                  const uploaded = await uploadPdfToCloudStorage(orderId, pdfBlob);
                  if (uploaded?.pdfUrl) {
                    finalPdfUrl = uploaded.pdfUrl;
                  }
                }
              }
            }
            if (finalPdfUrl) {
              const orderUpdated = await updateCloudOrderMediaUrls({
                referenceCode: pendingPdf.referenceCode,
                orderKind: 'SINGLE',
                pdfUrl: finalPdfUrl,
                hasResearchPaper: true,
                status: 'COMPLETED',
              }).catch(() => false);
              if (orderUpdated) {
                uploadedPdfUrls[pendingPdf.referenceCode] = finalPdfUrl;
                syncedRefs.push(pendingPdf.referenceCode);
              }
            }
          } catch {
            // Non-blocking best-effort PDF storage upload
          }
        }
        if (syncedRefs.length > 0) {
          await markCloudRecordsSynced(token, {
            requestRefs: syncedRefs,
            pdfUrls: uploadedPdfUrls,
          }).catch(() => null);
        }
      }

      await refreshCloudCounters(false);
    } catch {
      // Non-blocking immediate completed sync
    } finally {
      immediateCompletedSyncInFlightRef.current = false;
    }
  }, [token, promoStats, refreshCloudCounters]);

  // Immediately sync completed researches to Firestore regardless of page/filter or other queued jobs
  useEffect(() => {
    if (
      !cloudUser ||
      !cloudUser.emailVerified ||
      cloudCheckSettledUid !== cloudUser.uid ||
      loading ||
      isCloudQuotaBlocked()
    ) {
      return;
    }
    const completedSig = `${stats.allCompletedTotal ?? stats.completed}:${stats.completed}:${pptxStats.completed}`;
    if (completedSig === lastCompletedSyncSignatureRef.current) {
      return;
    }
    lastCompletedSyncSignatureRef.current = completedSig;
    void syncPendingCompletedOrdersToCloud();
  }, [
    cloudUser,
    cloudCheckSettledUid,
    loading,
    stats.allCompletedTotal,
    stats.completed,
    pptxStats.completed,
    syncPendingCompletedOrdersToCloud,
  ]);

  const syncCompletedRequestArtifactsToCloud = useCallback(
    async (
      reqItem: ResearchRequestItem,
      packageCode?: string | null
    ): Promise<boolean> => {
      if (!auth.currentUser?.emailVerified || isCloudQuotaBlocked()) return false;

      const orderId = safeOrderIdForRef(
        reqItem.referenceCode,
        `req_${reqItem.id}`
      );
      let pdfUrl =
        typeof reqItem.pdfUrl === 'string' && /^https?:\/\//i.test(reqItem.pdfUrl)
          ? reqItem.pdfUrl
          : null;

      if (!pdfUrl) {
        try {
          const prepared = await prepareResearchPdfDownload(token, reqItem.id);
          if (prepared.downloadUrl && /^https?:\/\//i.test(prepared.downloadUrl)) {
            pdfUrl = prepared.downloadUrl;
          } else if (prepared.downloadUrl) {
            const pdfRes = await fetch(prepared.downloadUrl, {
              credentials: 'include',
            });
            if (pdfRes.ok) {
              const pdfBlob = await pdfRes.blob();
              if (pdfBlob.size > 0) {
                const uploaded = await uploadPdfToCloudStorage(orderId, pdfBlob);
                if (uploaded?.pdfUrl) {
                  pdfUrl = uploaded.pdfUrl;
                }
              }
            }
          }
        } catch {
          // Best-effort instant PDF storage upload
        }
      }

      const paperRes = await fetchAdminSingleCloudPaper(token, reqItem.id).catch(
        () => null
      );
      const paperBundle = paperRes?.item ?? null;

      const completedReqItem: ResearchRequestItem = {
        ...reqItem,
        status: 'COMPLETED',
        pdfUrl: pdfUrl || reqItem.pdfUrl || null,
      };
      const orderSynced = await syncSingleOrderRecordToCloud({
        kind: 'SINGLE',
        item: completedReqItem,
        packageCode: packageCode ?? null,
        pdfUrl,
        hasResearchPaper:
          Boolean(paperBundle) || Boolean(pdfUrl) || reqItem.hasPdfAvailable === true,
      }).catch(() => false);

      const paperSynced = paperBundle
        ? await syncSinglePaperAndPdfUrlToCloud(paperBundle, pdfUrl, {
            reqItem: completedReqItem,
            packageCode: packageCode ?? null,
          }).catch(() => false)
        : true;

      if (orderSynced || pdfUrl) {
        await markCloudRecordsSynced(token, {
          ...(orderSynced ? { requestRefs: [reqItem.referenceCode] } : {}),
          ...(paperBundle && paperSynced ? { paperRefs: [reqItem.referenceCode] } : {}),
          ...(pdfUrl ? { pdfUrls: { [reqItem.referenceCode]: pdfUrl } } : {}),
        }).catch(() => null);
      }

      return Boolean(orderSynced && paperSynced);
    },
    [token]
  );

  const syncCompletedPptxArtifactsToCloud = useCallback(
    async (pptxItem: PptxOrderItem): Promise<boolean> => {
      if (!auth.currentUser?.emailVerified || isCloudQuotaBlocked()) return false;

      const cleanRef = (pptxItem.pptxCode || `pptx_${pptxItem.id}`).replace(/[^a-zA-Z0-9_-]/g, '-');
      const orderId = `pptx_ref_${cleanRef}`;
      let pptxUrl =
        typeof pptxItem.pptxUrl === 'string' && /^https?:\/\//i.test(pptxItem.pptxUrl)
          ? pptxItem.pptxUrl
          : null;

      if (!pptxUrl) {
        try {
          const prepared = await preparePptxDownload(token, pptxItem.id);
          if (prepared.cloudUrl && /^https?:\/\//i.test(prepared.cloudUrl)) {
            pptxUrl = prepared.cloudUrl;
          } else if (prepared.downloadUrl && /^https?:\/\//i.test(prepared.downloadUrl)) {
            pptxUrl = prepared.downloadUrl;
          } else if (prepared.downloadUrl) {
            const pptxRes = await fetch(prepared.downloadUrl, {
              credentials: 'include',
            });
            if (pptxRes.ok) {
              const pptxBlob = await pptxRes.blob();
              if (pptxBlob.size > 0) {
                const uploaded = await uploadPptxToCloudStorage(orderId, pptxBlob);
                if (uploaded?.pptxUrl) {
                  pptxUrl = uploaded.pptxUrl;
                }
              }
            }
          }
        } catch {
          // Best-effort instant PPTX storage upload
        }
      }

      const synced = await syncSinglePptxOrderToCloud({
        ...pptxItem,
        status: 'COMPLETED',
        pptxUrl: pptxUrl || pptxItem.pptxUrl || null,
      }).catch(() => false);

      if (synced || pptxUrl) {
        await markCloudRecordsSynced(token, {
          ...(synced ? { pptxRefs: [pptxItem.pptxCode] } : {}),
          ...(pptxUrl ? { pptxUrls: { [pptxItem.pptxCode]: pptxUrl } } : {}),
        }).catch(() => null);
      }

      return Boolean(synced);
    },
    [token]
  );

  // Watch generating requests and instantly persist completed PDF + research JSON to Firebase Storage & Firestore
  useEffect(() => {
    const allItems: Array<{
      req: ResearchRequestItem;
      pkg: ResearchPackageItem | null;
    }> = [
      ...requests.map((req) => ({ req, pkg: null })),
      ...packages.flatMap((pkg) => pkg.researches.map((req) => ({ req, pkg }))),
    ];

    for (const { req } of allItems) {
      if (req.status === 'GENERATING') {
        watchedGeneratingIdsRef.current.add(req.id);
      }
    }

    for (const pptxItem of pptxOrders) {
      if (pptxItem.status === 'GENERATING') {
        watchedGeneratingPptxIdsRef.current.add(pptxItem.id);
      }
    }

    if (!cloudUser?.emailVerified || isCloudQuotaBlocked()) return;

    const newlyCompleted = allItems.filter(
      ({ req }) =>
        req.status === 'COMPLETED' &&
        watchedGeneratingIdsRef.current.has(req.id) &&
        !uploadedCompletedIdsRef.current.has(req.id)
    );

    const missingCloudPdfBackfill = allItems
      .filter(
        ({ req }) =>
          req.status === 'COMPLETED' &&
          req.hasPdfAvailable !== false &&
          !(typeof req.pdfUrl === 'string' && /^https?:\/\//i.test(req.pdfUrl)) &&
          !watchedGeneratingIdsRef.current.has(req.id) &&
          !uploadedCompletedIdsRef.current.has(req.id)
      )
      .slice(0, 5);

    const completedToSync = [...newlyCompleted, ...missingCloudPdfBackfill];

    const newlyCompletedPptx = pptxOrders.filter(
      (item) =>
        item.status === 'COMPLETED' &&
        watchedGeneratingPptxIdsRef.current.has(item.id) &&
        !uploadedCompletedPptxIdsRef.current.has(item.id)
    );

    const missingCloudPptxBackfill = pptxOrders
      .filter(
        (item) =>
          item.status === 'COMPLETED' &&
          item.hasPptxAvailable !== false &&
          !(typeof item.pptxUrl === 'string' && /^https?:\/\//i.test(item.pptxUrl)) &&
          !watchedGeneratingPptxIdsRef.current.has(item.id) &&
          !uploadedCompletedPptxIdsRef.current.has(item.id)
      )
      .slice(0, 5);

    const completedPptxToSync = [...newlyCompletedPptx, ...missingCloudPptxBackfill];

    if (completedToSync.length === 0 && completedPptxToSync.length === 0) return;

    const backfillIds = new Set(missingCloudPdfBackfill.map(({ req }) => req.id));
    for (const { req } of missingCloudPdfBackfill) {
      uploadedCompletedIdsRef.current.add(req.id);
    }

    void (async () => {
      const updatedPkgIds = new Set<number>();
      for (const { req, pkg } of completedToSync) {
        const ok = await syncCompletedRequestArtifactsToCloud(
          req,
          pkg?.packageCode ?? null
        );
        if (ok || backfillIds.has(req.id)) {
          uploadedCompletedIdsRef.current.add(req.id);
        }
        if (pkg && !updatedPkgIds.has(pkg.id)) {
          updatedPkgIds.add(pkg.id);
          await syncSingleOrderRecordToCloud({ kind: 'PACKAGE', item: pkg }).catch(
            () => false
          );
        }
      }
      for (const pptxItem of completedPptxToSync) {
        const ok = await syncCompletedPptxArtifactsToCloud(pptxItem);
        if (ok) {
          uploadedCompletedPptxIdsRef.current.add(pptxItem.id);
        }
      }
      await refreshCloudCounters(false);
    })();
  }, [
    requests,
    packages,
    pptxOrders,
    cloudUser,
    syncCompletedRequestArtifactsToCloud,
    syncCompletedPptxArtifactsToCloud,
    refreshCloudCounters,
  ]);

  // Sync admin researchJobs telemetry to Firestore quietly on transitions
  useEffect(() => {
    if (!cloudUser?.emailVerified || isCloudQuotaBlocked()) return;
    const allJobs: ResearchRequestItem[] = [
      ...requests,
      ...packages.flatMap((pkg) => pkg.researches),
    ];
    if (allJobs.length === 0) return;
    const timer = setTimeout(() => {
      void syncResearchJobsBatchToCloud(allJobs);
    }, 1500);
    return () => clearTimeout(timer);
  }, [requests, packages, cloudUser]);

  // Auto-poll every 4s while any single, package, pptx, or queued worker is active
  useEffect(() => {
    const hasGenerating =
      stats.generating > 0 ||
      pptxStats.generating > 0 ||
      (queueStatus?.activeCount ?? 0) > 0 ||
      (queueStatus?.queuedCount ?? 0) > 0 ||
      requests.some((r) => r.status === 'GENERATING') ||
      packages.some(
        (p) =>
          p.status === 'GENERATING' ||
          p.researches.some((r) => r.status === 'GENERATING')
      ) ||
      pptxOrders.some((o) => o.status === 'GENERATING');
    if (!hasGenerating) return;
    const timer = setInterval(() => {
      void loadRequests();
      void loadPptxOrders();
      void loadGenerationStatus();
    }, 4000);
    return () => clearInterval(timer);
  }, [
    stats.generating,
    pptxStats.generating,
    queueStatus?.activeCount,
    queueStatus?.queuedCount,
    requests,
    packages,
    pptxOrders,
    loadRequests,
    loadPptxOrders,
    loadGenerationStatus,
  ]);

  useEffect(() => {
    return () => {
      if (proofModal && proofModal.url.startsWith('blob:')) {
        URL.revokeObjectURL(proofModal.url);
      }
    };
  }, [proofModal]);

  const handleOpenProof = async (target: ProofTarget) => {
    setError(null);

    if (target.kind === 'cloud') {
      const cloudReceiptUrl =
        typeof target.item.receiptUrl === 'string' &&
        /^https?:\/\//i.test(target.item.receiptUrl.trim())
          ? target.item.receiptUrl.trim()
          : null;
      if (cloudReceiptUrl) {
        if (proofModal && proofModal.url.startsWith('blob:')) {
          URL.revokeObjectURL(proofModal.url);
        }
        setProofModal({
          target,
          url: cloudReceiptUrl,
          mimeType: cloudReceiptUrl.toLowerCase().includes('.pdf')
            ? 'application/pdf'
            : 'image/jpeg',
        });
        return;
      }

      try {
        const refUpper = target.item.referenceCode.trim().toUpperCase();
        if (target.item.orderKind === 'PPTX') {
          const pptxRes = await fetchAdminPptxOrders(
            token,
            'ALL',
            target.item.referenceCode
          );
          const matchedPptx = (pptxRes.pptxOrders || []).find(
            (p) => p.pptxCode.trim().toUpperCase() === refUpper
          );
          if (matchedPptx) {
            await handleOpenProof({ kind: 'pptx', item: matchedPptx });
            return;
          }
        }
        const searchRes = await fetchAdminRequestsPage(token, {
          status: 'ALL',
          type: 'ALL',
          q: target.item.referenceCode,
          limit: 25,
        });
        const matchedPkg = (searchRes.packages || []).find(
          (p) => p.packageCode.trim().toUpperCase() === refUpper
        );
        if (matchedPkg) {
          await handleOpenProof({ kind: 'package', item: matchedPkg });
          return;
        }
        const matchedSingle = [
          ...searchRes.requests,
          ...(searchRes.packages || []).flatMap((p) => p.researches),
        ].find((r) => r.referenceCode.trim().toUpperCase() === refUpper);
        if (matchedSingle) {
          await handleOpenProof({ kind: 'single', item: matchedSingle });
          return;
        }
        const pptxFallbackRes = await fetchAdminPptxOrders(
          token,
          'ALL',
          target.item.referenceCode
        );
        const matchedPptxFallback = (pptxFallbackRes.pptxOrders || []).find(
          (p) => p.pptxCode.trim().toUpperCase() === refUpper
        );
        if (matchedPptxFallback) {
          await handleOpenProof({ kind: 'pptx', item: matchedPptxFallback });
          return;
        }
        setError(
          `لم يتم رفع صورة إيصال الطلب ${target.item.referenceCode} إلى Firebase Storage بعد.`
        );
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : 'تعذر جلب صورة الإيصال من السحابة أو الخادم.'
        );
      }
      return;
    }

    const cleanReceiptUrl =
      typeof target.item.receiptUrl === 'string' &&
      /^https?:\/\//i.test(target.item.receiptUrl.trim())
        ? target.item.receiptUrl.trim()
        : null;
    const urlPath =
      target.kind === 'package'
        ? `/api/requests/packages/${target.item.id}/proof`
        : target.kind === 'pptx'
          ? `/api/requests/pptx/${target.item.id}/proof`
          : `/api/requests/${target.item.id}/proof`;
    try {
      const { blob, mimeType } = await fetchProtectedBlob(token, urlPath);
      if (proofModal && proofModal.url.startsWith('blob:')) {
        URL.revokeObjectURL(proofModal.url);
      }
      const url = URL.createObjectURL(blob);
      setProofModal({ target, url, mimeType });

      if (
        cloudUser?.emailVerified &&
        !cleanReceiptUrl &&
        blob.size > 0 &&
        !mimeType.includes('pdf')
      ) {
        const refCode =
          target.kind === 'package'
            ? target.item.packageCode
            : target.kind === 'pptx'
              ? target.item.pptxCode
              : target.item.referenceCode;
        const storageOrderKey =
          target.kind === 'package'
            ? `pkg_ref_${refCode}`
            : target.kind === 'pptx'
              ? `pptx_ref_${refCode}`
              : safeOrderIdForRef(refCode, `req_${target.item.id}`);
        void (async () => {
          const uploaded = await uploadReceiptBlobToCloudStorage(
            storageOrderKey,
            blob,
            target.item.proofOriginalName || 'receipt.jpg'
          );
          if (!uploaded?.receiptUrl) return;
          await Promise.all([
            markCloudRecordsSynced(token, {
              receiptUrls: { [refCode]: uploaded.receiptUrl },
            }),
            updateCloudOrderMediaUrls({
              orderKind:
                target.kind === 'package'
                  ? 'PACKAGE'
                  : target.kind === 'pptx'
                    ? 'PPTX'
                    : 'SINGLE',
              referenceCode: refCode,
              receiptUrl: uploaded.receiptUrl,
            }),
          ]);
        })().catch(() => false);
      }
    } catch (err) {
      if (cleanReceiptUrl) {
        if (proofModal && proofModal.url.startsWith('blob:')) {
          URL.revokeObjectURL(proofModal.url);
        }
        setProofModal({
          target,
          url: cleanReceiptUrl,
          mimeType: cleanReceiptUrl.toLowerCase().includes('.pdf')
            ? 'application/pdf'
            : 'image/jpeg',
        });
        return;
      }
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر فتح ملف إثبات الدفع.');
      }
    }
  };

  const openModelPicker = (target: ModelPickerTarget) => {
    if (target.kind === 'single' && target.item.aiModel) {
      setSelectedPickerModel(sanitizeResearchAiModel(target.item.aiModel));
    } else {
      setSelectedPickerModel(DEFAULT_RESEARCH_AI_MODEL);
    }
    setAutoFallbackEnabled(false);
    setModelPickerTarget(target);
  };

  const handleApproveAndGenerate = async (
    reqItem: ResearchRequestItem,
    model: ResearchAiModel = DEFAULT_RESEARCH_AI_MODEL,
    regenerate = false,
    autoFallback = autoFallbackEnabled
  ) => {
    setActionKey(`single-${reqItem.id}`);
    setError(null);
    setNotice(null);
    try {
      watchedGeneratingIdsRef.current.add(reqItem.id);
      const res = await approveAndGenerateResearch(token, reqItem.id, {
        model,
        regenerate,
        autoFallback,
      });
      setNotice(
        `تم اعتماد الدفع للطلب ${reqItem.referenceCode}: ${res.message}`
      );
      await Promise.all([loadRequests(), loadGenerationStatus()]);
      if (cloudUser?.emailVerified) {
        void syncSingleOrderRecordToCloud({
          kind: 'SINGLE',
          item: res.request,
        })
          .then(() => refreshCloudCounters(false))
          .catch(() => false);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر بدء عملية التوليد.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const handleApprovePackage = async (
    pkgItem: ResearchPackageItem,
    model: ResearchAiModel = DEFAULT_RESEARCH_AI_MODEL,
    regenerate = false,
    autoFallback = autoFallbackEnabled
  ) => {
    setActionKey(`pkg-${pkgItem.id}`);
    setError(null);
    setNotice(null);
    try {
      for (const child of pkgItem.researches) {
        if (regenerate || child.status !== 'COMPLETED') {
          watchedGeneratingIdsRef.current.add(child.id);
        }
      }
      const res = await approveAndGeneratePackage(token, pkgItem.id, {
        model,
        regenerate,
        autoFallback,
      });
      for (const child of res.package.researches) {
        if (child.status === 'GENERATING') {
          watchedGeneratingIdsRef.current.add(child.id);
        }
      }
      setNotice(
        `تم اعتماد الباكدج ${pkgItem.packageCode}: ${res.message}`
      );
      await Promise.all([loadRequests(), loadGenerationStatus()]);
      if (cloudUser?.emailVerified) {
        void syncSingleOrderRecordToCloud({
          kind: 'PACKAGE',
          item: res.package,
        })
          .then(() => refreshCloudCounters(false))
          .catch(() => false);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر بدء عملية توليد الباكدج.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const handleRetryAllFailed = async (
    model: ResearchAiModel = DEFAULT_RESEARCH_AI_MODEL,
    autoFallback = autoFallbackEnabled
  ) => {
    setActionKey('retry-all-failed');
    setError(null);
    setNotice(null);
    try {
      for (const item of requests) {
        if (item.status === 'FAILED' || item.status === 'GENERATING') {
          watchedGeneratingIdsRef.current.add(item.id);
        }
      }
      for (const pkg of packages) {
        for (const child of pkg.researches) {
          if (child.status === 'FAILED' || child.status === 'GENERATING') {
            watchedGeneratingIdsRef.current.add(child.id);
          }
        }
      }
      const res = await retryAllFailedGenerations(token, { model, autoFallback });
      setNotice(res.message);
      await Promise.all([loadRequests(), loadGenerationStatus()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر جدولة إعادة التوليد للطلبات المتعثرة.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectModalTarget) return;
    const key =
      rejectModalTarget.kind === 'package'
        ? `pkg-${rejectModalTarget.item.id}`
        : rejectModalTarget.kind === 'pptx'
          ? `pptx-${rejectModalTarget.item.id}`
          : `single-${rejectModalTarget.item.id}`;
    setActionKey(key);
    setError(null);
    setNotice(null);
    try {
      if (rejectModalTarget.kind === 'package') {
        const res = await rejectPackageRequest(
          token,
          rejectModalTarget.item.id,
          rejectReason.trim()
        );
        setNotice(`تم رفض الباكدج ${rejectModalTarget.item.packageCode}.`);
        if (cloudUser?.emailVerified) {
          void syncSingleOrderRecordToCloud({
            kind: 'PACKAGE',
            item: res.package,
          })
            .then(() => refreshCloudCounters(false))
            .catch(() => false);
        }
      } else if (rejectModalTarget.kind === 'pptx') {
        const res = await rejectAdminPptxOrder(
          token,
          rejectModalTarget.item.id,
          rejectReason.trim()
        );
        setNotice(`تم رفض طلب الباوربوينت ${rejectModalTarget.item.pptxCode}.`);
        if (cloudUser?.emailVerified) {
          void syncSinglePptxOrderToCloud(res.pptxOrder)
            .then((ok) => {
              if (ok) {
                return markCloudRecordsSynced(token, {
                  pptxRefs: [res.pptxOrder.pptxCode],
                });
              }
              return null;
            })
            .then(() => refreshCloudCounters(false))
            .catch(() => false);
        }
      } else {
        const res = await rejectResearchRequest(
          token,
          rejectModalTarget.item.id,
          rejectReason.trim()
        );
        setNotice(`تم رفض الطلب ${rejectModalTarget.item.referenceCode}.`);
        if (cloudUser?.emailVerified) {
          void syncSingleOrderRecordToCloud({
            kind: 'SINGLE',
            item: res.request,
          })
            .then(() => refreshCloudCounters(false))
            .catch(() => false);
        }
      }
      setRejectModalTarget(null);
      setRejectReason('');
      await Promise.all([loadRequests(), loadPptxOrders()]);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر رفض الطلب.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const handleApprovePptx = async (pptxItem: PptxOrderItem) => {
    setActionKey(`pptx-${pptxItem.id}`);
    setError(null);
    setNotice(null);
    try {
      watchedGeneratingPptxIdsRef.current.add(pptxItem.id);
      const res = await approveAdminPptxOrder(token, pptxItem.id);
      setNotice(
        `تم اعتماد الدفع لطلب الباوربوينت ${pptxItem.pptxCode}: ${res.message}`
      );
      await loadPptxOrders();
      if (cloudUser?.emailVerified) {
        void syncSinglePptxOrderToCloud(res.pptxOrder)
          .then((ok) => {
            if (ok) {
              return markCloudRecordsSynced(token, {
                pptxRefs: [res.pptxOrder.pptxCode],
              });
            }
            return null;
          })
          .then(() => refreshCloudCounters(false))
          .catch(() => false);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'تعذر بدء توليد عرض الباوربوينت.'
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleRetryPptx = async (pptxItem: PptxOrderItem) => {
    setActionKey(`pptx-${pptxItem.id}`);
    setError(null);
    setNotice(null);
    try {
      watchedGeneratingPptxIdsRef.current.add(pptxItem.id);
      const res = await retryAdminPptxOrder(token, pptxItem.id);
      setNotice(
        `تمت إعادة جدولة توليد العرض ${pptxItem.pptxCode}: ${res.message}`
      );
      await loadPptxOrders();
      if (cloudUser?.emailVerified) {
        void syncSinglePptxOrderToCloud(res.pptxOrder)
          .then((ok) => {
            if (ok) {
              return markCloudRecordsSynced(token, {
                pptxRefs: [res.pptxOrder.pptxCode],
              });
            }
            return null;
          })
          .then(() => refreshCloudCounters(false))
          .catch(() => false);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'تعذر إعادة توليد عرض الباوربوينت.'
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleDownloadAdminPptx = async (pptxItem: PptxOrderItem) => {
    setActionKey(`dl-pptx-${pptxItem.id}`);
    setError(null);
    try {
      const prepared = await preparePptxDownload(token, pptxItem.id);
      const targetUrl = prepared.downloadUrl || prepared.cloudUrl || pptxItem.pptxUrl;
      if (!targetUrl) {
        throw new Error('ملف الباوربوينت غير متاح حالياً.');
      }
      const link = document.createElement('a');
      link.href = targetUrl;
      link.download = prepared.filename || `${pptxItem.pptxCode || 'presentation'}.pptx`;
      if (/^https?:\/\//i.test(targetUrl) && !targetUrl.startsWith(window.location.origin)) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      if (pptxItem.pptxUrl && /^https?:\/\//i.test(pptxItem.pptxUrl)) {
        const link = document.createElement('a');
        link.href = pptxItem.pptxUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.download = `${pptxItem.pptxCode || 'presentation'}.pptx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        return;
      }
      setError(
        err instanceof ApiError
          ? err.message
          : 'تعذر تنزيل ملف الباوربوينت.'
      );
    } finally {
      setActionKey(null);
    }
  };

  const triggerManualPptxPicker = (pptxItem: PptxOrderItem) => {
    manualPptxTargetRef.current = pptxItem;
    if (manualPptxInputRef.current) {
      manualPptxInputRef.current.value = '';
      manualPptxInputRef.current.click();
    }
  };

  const handleManualPptxFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const target = manualPptxTargetRef.current;
    manualPptxTargetRef.current = null;
    if (!file || !target) return;

    setActionKey(`upload-pptx-${target.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadAdminManualPptx(token, target.id, file);
      setNotice(res.message);
      await loadPptxOrders();
      if (cloudUser?.emailVerified) {
        void (async () => {
          const cleanRef = (res.pptxOrder.pptxCode || `pptx_${res.pptxOrder.id}`).replace(
            /[^a-zA-Z0-9_-]/g,
            '-'
          );
          const orderId = `pptx_ref_${cleanRef}`;
          const uploaded = await uploadPptxToCloudStorage(orderId, file);
          const synced = await syncSinglePptxOrderToCloud({
            ...res.pptxOrder,
            pptxUrl: uploaded?.pptxUrl || res.pptxOrder.pptxUrl || null,
          });
          if (synced || uploaded?.pptxUrl) {
            await markCloudRecordsSynced(token, {
              pptxRefs: [res.pptxOrder.pptxCode],
              ...(uploaded?.pptxUrl
                ? { pptxUrls: { [res.pptxOrder.pptxCode]: uploaded.pptxUrl } }
                : {}),
            }).catch(() => null);
          }
          await refreshCloudCounters(false).catch(() => null);
        })().catch(() => false);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'تعذر رفع ملف الباوربوينت (.pptx).'
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleDownloadPdf = async (reqItem: ResearchRequestItem) => {
    const cloudPdfUrl =
      typeof reqItem.pdfUrl === 'string' && /^https?:\/\//i.test(reqItem.pdfUrl)
        ? reqItem.pdfUrl
        : null;
    const defaultFilename = `${(reqItem.referenceCode || 'research').replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;

    const deliverPdfResult = (
      directDownloadUrl: string,
      directViewUrl: string,
      filename: string
    ) => {
      setReadyPdf({
        directDownloadUrl,
        directViewUrl,
        filename,
        title: reqItem.researchTitle,
        subject: reqItem.subject,
        referenceCode: reqItem.referenceCode,
        pageCount: reqItem.pageCount,
      });
      const { isMobile, isInApp } = isInAppOrMobileBrowser();
      if (!isEmbeddedIframe() && !isMobile && !isInApp && directDownloadUrl) {
        const link = document.createElement('a');
        link.href = directDownloadUrl;
        link.download = filename;
        if (
          /^https?:\/\//i.test(directDownloadUrl) &&
          !directDownloadUrl.startsWith(window.location.origin)
        ) {
          link.target = '_blank';
        }
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    };

    // 1. Prefer Firebase Storage URL directly if already saved on the request
    if (cloudPdfUrl) {
      deliverPdfResult(cloudPdfUrl, cloudPdfUrl, defaultFilename);
      return;
    }

    setActionKey(`dl-pdf-${reqItem.id}`);
    setError(null);
    try {
      let directDownloadUrl = '';
      let directViewUrl = '';
      let filename = defaultFilename;
      let resolvedCloudPaper: CloudResearchPaperRecord | null = null;

      try {
        const verified = await fetchVerifiedResearchPdf(
          token,
          reqItem.id,
          reqItem.referenceCode
        );
        directDownloadUrl = verified.directDownloadUrl;
        directViewUrl = verified.directViewUrl;
        filename = verified.filename;
      } catch (primaryErr) {
        // Zero-cost fallback: fetch saved research paper JSON from Firestore and rebuild PDF
        if (cloudUser?.emailVerified) {
          resolvedCloudPaper = await fetchSingleCloudResearchPaper(
            reqItem.referenceCode
          ).catch(() => null);
          if (resolvedCloudPaper?.paper) {
            const rebuilt = await rebuildAdminResearchPdf(
              token,
              reqItem.id,
              resolvedCloudPaper.paper
            );
            directDownloadUrl = rebuilt.downloadUrl;
            directViewUrl = `${rebuilt.downloadUrl}&inline=1`;
            filename = rebuilt.filename || defaultFilename;
            await loadRequests(false);
          } else {
            throw primaryErr;
          }
        } else {
          throw primaryErr;
        }
      }

      deliverPdfResult(directDownloadUrl, directViewUrl, filename);

      if (
        cloudUser?.emailVerified &&
        !isCloudQuotaBlocked() &&
        directDownloadUrl &&
        !uploadedCompletedIdsRef.current.has(reqItem.id)
      ) {
        uploadedCompletedIdsRef.current.add(reqItem.id);
        void (async () => {
          const orderId = safeOrderIdForRef(
            reqItem.referenceCode,
            `req_${reqItem.id}`
          );
          let uploadedPdfUrl: string | null = /^https?:\/\//i.test(
            directDownloadUrl
          )
            ? directDownloadUrl
            : null;
          if (!uploadedPdfUrl) {
            const pdfRes = await fetch(directDownloadUrl, {
              credentials: 'include',
            });
            if (pdfRes.ok) {
              const pdfBlob = await pdfRes.blob();
              if (pdfBlob.size > 0) {
                const uploaded = await uploadPdfToCloudStorage(
                  orderId,
                  pdfBlob
                );
                if (uploaded?.pdfUrl) {
                  uploadedPdfUrl = uploaded.pdfUrl;
                }
              }
            }
          }
          if (uploadedPdfUrl) {
            await Promise.all([
              updateCloudOrderMediaUrls({
                orderKind: 'SINGLE',
                referenceCode: reqItem.referenceCode,
                orderId,
                pdfUrl: uploadedPdfUrl,
                hasResearchPaper: true,
              }),
              markCloudRecordsSynced(token, {
                requestRefs: [reqItem.referenceCode],
                pdfUrls: { [reqItem.referenceCode]: uploadedPdfUrl },
              }),
            ]);
          }
        })().catch(() => false);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل ملف PDF.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const triggerManualPdfPicker = (reqItem: ResearchRequestItem) => {
    manualPdfTargetRef.current = reqItem;
    if (manualPdfInputRef.current) {
      manualPdfInputRef.current.value = '';
      manualPdfInputRef.current.click();
    }
  };

  const handleManualPdfFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const target = manualPdfTargetRef.current;
    manualPdfTargetRef.current = null;
    if (!file || !target) return;

    setActionKey(`upload-pdf-${target.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await uploadManualResearchPdf(token, target.id, file);
      setNotice(res.message);
      await loadRequests();
      if (cloudUser?.emailVerified) {
        void (async () => {
          const orderId = safeOrderIdForRef(
            res.request.referenceCode,
            `req_${res.request.id}`
          );
          const uploaded = await uploadPdfToCloudStorage(orderId, file);
          await syncSingleOrderRecordToCloud({
            kind: 'SINGLE',
            item: res.request,
            pdfUrl: uploaded?.pdfUrl ?? null,
            hasResearchPaper: true,
          });
          await markCloudRecordsSynced(token, {
            requestRefs: [res.request.referenceCode],
            paperRefs: [res.request.referenceCode],
            ...(uploaded?.pdfUrl
              ? { pdfUrls: { [res.request.referenceCode]: uploaded.pdfUrl } }
              : {}),
          });
          await refreshCloudCounters(false);
        })().catch(() => false);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر رفع ملف PDF.');
      }
    } finally {
      setActionKey(null);
    }
  };

  const handleExportJson = async (modeOrIncludeProofs: 'full' | 'light' | 'core' | boolean = 'full') => {
    const mode: 'full' | 'light' | 'core' =
      typeof modeOrIncludeProofs === 'string'
        ? modeOrIncludeProofs
        : modeOrIncludeProofs
          ? 'full'
          : 'light';

    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await downloadAdminBackupJson(
        token,
        { mode },
        (label) => setNotice(label)
      );
      setNotice(
        mode === 'full'
          ? `تم تنزيل النسخة الاحتياطية الكاملة (${res.filename}) مع ${res.proofsAttached} صورة إيصال بنجاح.`
          : mode === 'core'
            ? `تم تنزيل البيانات الأساسية فقط (${res.filename}) بنجاح.`
            : `تم تنزيل النسخة الاحتياطية السريعة للبيانات والأبحاث (${res.filename}) بنجاح.`
      );
    } catch (err) {
      setNotice(null);
      setError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'تعذر تصدير النسخة الاحتياطية.'
      );
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRemoteSyncSubmit = async () => {
    if (!remoteSyncPhone.trim() || !remoteSyncPassword) {
      setError('يرجى إدخال رقم هاتف الإدارة وكلمة المرور الخاصة بالموقع المنشور.');
      return;
    }
    setRemoteSyncBusy(true);
    setError(null);
    setNotice('جاري الاتصال بالموقع المنشور وسحب العملاء والطلبات والملفات...');
    try {
      const res = await syncAdminFromRemoteSite(token, {
        remoteUrl: remoteSyncUrl.trim() || 'https://baccalaureatemasr.ai.studio',
        phone: remoteSyncPhone.trim(),
        password: remoteSyncPassword,
        includeProofs: remoteSyncIncludeProofs,
        includePdfs: remoteSyncIncludePdfs,
      });
      setRemoteSyncPassword('');
      setRemoteSyncOpen(false);
      setNotice(res.message);
      await loadRequests(true);
    } catch (err) {
      setNotice(null);
      setError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'تعذر سحب البيانات من الموقع المنشور.'
      );
    } finally {
      setRemoteSyncBusy(false);
    }
  };

  const handleExportCsv = async () => {
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      await downloadAdminBackupCsv(token);
      setNotice('تم تصدير سجل طلبات العملاء بصيغة Excel CSV بنجاح.');
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'تعذر تصدير ملف CSV.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExportClientsCsv = async () => {
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      await downloadAdminUsersCsv(token);
      setNotice('تم تصدير سجل العملاء ومعلومات التسجيل بصيغة Excel CSV بنجاح.');
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'تعذر تصدير سجل العملاء.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConnectAndSyncCloud = async () => {
    setCloudBusy(true);
    setError(null);
    setNotice(null);
    try {
      const fbUser = await connectCloudAdminAccount();
      setCloudUser(fbUser);

      // 1. Live server-side getCountFromServer counts; read-only paginated reconcile Firestore -> SQLite first
      const counters = await fetchCloudAdminCounters({ allowBypassQuotaCache: true });
      setCloudCounters(counters);
      clearQuotaErrorIfAny();

      const serverUsersTotal = stats.usersCount ?? totalUsersCount;
      const localAllOrdersTotal = stats.allOrdersTotal ?? (stats.total + pptxStats.total);
      const localAllCompletedTotal =
        stats.allCompletedTotal ?? (stats.completed + pptxStats.completed);
      const localAllPendingTotal = stats.allPendingTotal ?? (stats.pending + pptxStats.pending);
      const cloudHasMore =
        counters.clientsCount > serverUsersTotal ||
        counters.totalOrdersCount > localAllOrdersTotal ||
        counters.completedCount > localAllCompletedTotal ||
        counters.papersCount > localAllCompletedTotal ||
        (counters.pendingCount < localAllPendingTotal && counters.completedCount > 0);

      let restoredMsg = '';
      if (cloudHasMore) {
        const restoreRes = await runReadOnlyCloudSync({
          includeAllClients: counters.clientsCount > serverUsersTotal,
          includePapers:
            counters.papersCount > localAllCompletedTotal ||
            counters.completedCount > localAllCompletedTotal,
          progressPrefix: 'جاري مزامنة السجلات من Firestore',
        });
        if (
          restoreRes.restoredUsers > 0 ||
          restoreRes.restoredPackages > 0 ||
          restoreRes.restoredRequests > 0 ||
          restoreRes.restoredPapers > 0 ||
          restoreRes.upgradedToCompleted > 0 ||
          restoreRes.updatedUrls > 0
        ) {
          restoredMsg = `تم دمج واستعادة ${restoreRes.restoredUsers} عميل و ${restoreRes.restoredPackages} باكدج و ${restoreRes.restoredRequests} بحث و ${restoreRes.upgradedToCompleted} ترقية لمكتمل و ${restoreRes.restoredPapers} محتوى PDF من السحابة، `;
        }
      }

      // 2. Differential sync ONLY unsynced records (<= 25 per collection, never pulls all 9,600+ rows)
      const [batchRes, papers] = await Promise.all([
        fetchAdminCloudSyncBatch(token, { maxUsers: 150, maxOrders: 150 }),
        fetchAllAdminCloudPapers(token, {
          onlyUnsynced: true,
          maxItems: CLOUD_PAGE_SIZE,
        }),
      ]);
      const syncResult = await syncAdminDatabaseToCloud({
        users: batchRes.users,
        requests: batchRes.requests,
        packages: batchRes.packages,
        pptxOrders: batchRes.pptxOrders || [],
        papers,
        promoStats,
        skipCollectionScan: true,
        maxClientsPerSync: CLOUD_PAGE_SIZE,
        maxOrdersPerSync: CLOUD_PAGE_SIZE,
        maxPapersPerSync: CLOUD_PAGE_SIZE,
        maxClientChecksPerSync: CLOUD_PAGE_SIZE * 6,
        maxOrderChecksPerSync: CLOUD_PAGE_SIZE * 4,
        allowBypassQuotaCache: true,
      });
      if (
        syncResult.syncedClientPhones.length > 0 ||
        syncResult.syncedPackageCodes.length > 0 ||
        syncResult.syncedRequestRefs.length > 0 ||
        syncResult.syncedPptxRefs.length > 0 ||
        syncResult.syncedPaperRefs.length > 0
      ) {
        await markCloudRecordsSynced(token, {
          clientPhones: syncResult.syncedClientPhones,
          packageCodes: syncResult.syncedPackageCodes,
          requestRefs: syncResult.syncedRequestRefs,
          pptxRefs: syncResult.syncedPptxRefs,
          paperRefs: syncResult.syncedPaperRefs,
        });
      }
      if (
        syncResult.syncedClients > 0 ||
        syncResult.syncedOrders > 0 ||
        syncResult.syncedPapers > 0
      ) {
        try {
          const freshCounters = await fetchCloudAdminCounters({
            allowBypassQuotaCache: true,
          });
          setCloudCounters(freshCounters);
        } catch {
          // ignore non-critical count refresh failure
        }
      }
      await loadRequests(true);

      const remainingClients = Math.max(
        syncResult.remainingUnsyncedClients,
        Math.max(0, batchRes.totalUnsyncedUsers - syncResult.syncedClients)
      );
      const remainingOrders = Math.max(
        syncResult.remainingUnsyncedOrders,
        Math.max(0, batchRes.totalUnsyncedOrders - syncResult.syncedOrders)
      );
      const remainingTotal =
        remainingClients + remainingOrders + syncResult.remainingUnsyncedPapers;
      const remainingNote =
        remainingTotal > 0
          ? ` (يتبقى ${remainingClients} عميل و ${remainingOrders} طلب و ${syncResult.remainingUnsyncedPapers} بحث للمزامنة في الدفعات التالية — اضغط مزامنة مرة أخرى لاستكمالها بأمان).`
          : ' واكتملت مزامنة جميع السجلات الجديدة بنجاح.';

      setNotice(
        `${restoredMsg}تم ربط قاعدة البيانات السحابية ومعالجة الدفعة التفاضلية (${syncResult.syncedClients} عميل جديد، ${syncResult.syncedOrders} طلب جديد، ${syncResult.syncedPapers} بحث كامل، والتحقق من ${syncResult.alreadyExistingMarked + syncResult.skippedUnchanged} سجل محفوظ مسبقاً)${remainingNote}`
      );
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر ربط أو مزامنة قاعدة البيانات السحابية.')
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSyncNowToCloud = async () => {
    setCloudBusy(true);
    setError(null);
    setNotice(null);
    try {
      const counters = await fetchCloudAdminCounters({ allowBypassQuotaCache: true });
      setCloudCounters(counters);
      clearQuotaErrorIfAny();

      const serverUsersTotal = stats.usersCount ?? totalUsersCount;
      let mergedNotice = '';
      if (
        !cloudRecords &&
        (counters.clientsCount > serverUsersTotal ||
          counters.totalOrdersCount > stats.total)
      ) {
        const mergeSnapshot = await fetchCloudSavedRecords({
          allowBypassQuotaCache: true,
          pageSize: CLOUD_PAGE_SIZE,
          includePapers: counters.papersCount > 0,
        });
        setCloudRecords({
          clients: mergeSnapshot.clients,
          orders: mergeSnapshot.orders,
          papers: mergeSnapshot.papers,
        });
        setCloudClientsCursorStack([null]);
        setCloudClientsPageIndex(0);
        setCloudClientsLastDoc(mergeSnapshot.clientsLastDoc);
        setCloudClientsHasMore(mergeSnapshot.clientsHasMore);
        setCloudOrdersCursorStack([null]);
        setCloudOrdersPageIndex(0);
        setCloudOrdersLastDoc(mergeSnapshot.ordersLastDoc);
        setCloudOrdersHasMore(mergeSnapshot.ordersHasMore);
        const restoreRes = await restoreCloudSnapshotToServer(token, mergeSnapshot);
        if (
          restoreRes.restoredUsers > 0 ||
          restoreRes.restoredPackages > 0 ||
          restoreRes.restoredRequests > 0 ||
          restoreRes.restoredPapers > 0
        ) {
          mergedNotice = `تم دمج ${restoreRes.restoredUsers} عميل و ${restoreRes.restoredRequests} بحث و ${restoreRes.restoredPapers} محتوى بحث من السحابة أولاً، `;
        }
      }

      const [batchRes, papers] = await Promise.all([
        fetchAdminCloudSyncBatch(token, { maxUsers: 150, maxOrders: 150 }),
        fetchAllAdminCloudPapers(token, {
          onlyUnsynced: true,
          maxItems: CLOUD_PAGE_SIZE,
        }),
      ]);
      const syncResult = await syncAdminDatabaseToCloud({
        users: batchRes.users,
        requests: batchRes.requests,
        packages: batchRes.packages,
        pptxOrders: batchRes.pptxOrders || [],
        papers,
        promoStats,
        skipCollectionScan: true,
        maxClientsPerSync: CLOUD_PAGE_SIZE,
        maxOrdersPerSync: CLOUD_PAGE_SIZE,
        maxPapersPerSync: CLOUD_PAGE_SIZE,
        maxClientChecksPerSync: CLOUD_PAGE_SIZE * 6,
        maxOrderChecksPerSync: CLOUD_PAGE_SIZE * 4,
        allowBypassQuotaCache: true,
      });
      if (
        syncResult.syncedClientPhones.length > 0 ||
        syncResult.syncedPackageCodes.length > 0 ||
        syncResult.syncedRequestRefs.length > 0 ||
        syncResult.syncedPptxRefs.length > 0 ||
        syncResult.syncedPaperRefs.length > 0
      ) {
        await markCloudRecordsSynced(token, {
          clientPhones: syncResult.syncedClientPhones,
          packageCodes: syncResult.syncedPackageCodes,
          requestRefs: syncResult.syncedRequestRefs,
          pptxRefs: syncResult.syncedPptxRefs,
          paperRefs: syncResult.syncedPaperRefs,
        });
      }
      if (
        syncResult.syncedClients > 0 ||
        syncResult.syncedOrders > 0 ||
        syncResult.syncedPapers > 0
      ) {
        try {
          const [freshCounters, refreshedClientsPage, refreshedOrdersPage] =
            await Promise.all([
              fetchCloudAdminCounters({ allowBypassQuotaCache: true }),
              adminView === 'CLOUD' && syncResult.syncedClients > 0
                ? fetchCloudClientsPage({
                    pageSize: CLOUD_PAGE_SIZE,
                    cursor: null,
                    searchQuery: cloudClientSearch,
                    allowBypassQuotaCache: true,
                  })
                : Promise.resolve(null),
              adminView === 'CLOUD' && syncResult.syncedOrders > 0
                ? fetchCloudOrdersPage({
                    pageSize: CLOUD_PAGE_SIZE,
                    cursor: null,
                    searchQuery: cloudOrderSearch,
                    statusFilter: cloudOrderStatusFilter,
                    orderKindFilter: cloudOrderKindFilter,
                    allowBypassQuotaCache: true,
                  })
                : Promise.resolve(null),
            ]);
          setCloudCounters(freshCounters);
          if (refreshedClientsPage || refreshedOrdersPage) {
            setCloudRecords((prev) => ({
              clients: refreshedClientsPage?.clients ?? prev?.clients ?? [],
              orders: refreshedOrdersPage?.orders ?? prev?.orders ?? [],
              papers: prev?.papers,
            }));
            if (refreshedClientsPage) {
              setCloudClientsCursorStack([null]);
              setCloudClientsPageIndex(0);
              setCloudClientsLastDoc(refreshedClientsPage.lastDoc);
              setCloudClientsHasMore(refreshedClientsPage.hasMore);
            }
            if (refreshedOrdersPage) {
              setCloudOrdersCursorStack([null]);
              setCloudOrdersPageIndex(0);
              setCloudOrdersLastDoc(refreshedOrdersPage.lastDoc);
              setCloudOrdersHasMore(refreshedOrdersPage.hasMore);
            }
          }
        } catch {
          // ignore non-critical count refresh failure
        }
      }
      await loadRequests(true);

      const remainingClients = Math.max(
        syncResult.remainingUnsyncedClients,
        Math.max(0, batchRes.totalUnsyncedUsers - syncResult.syncedClients)
      );
      const remainingOrders = Math.max(
        syncResult.remainingUnsyncedOrders,
        Math.max(0, batchRes.totalUnsyncedOrders - syncResult.syncedOrders)
      );
      const remainingTotal =
        remainingClients + remainingOrders + syncResult.remainingUnsyncedPapers;
      const remainingNote =
        remainingTotal > 0
          ? ` — متبقي ${remainingClients} عميل و ${remainingOrders} طلب و ${syncResult.remainingUnsyncedPapers} بحث (اضغط مزامنة مرة أخرى لدفعة الـ ${CLOUD_PAGE_SIZE} التالية).`
          : ' — جميع السجلات الجديدة متزامنة بالكامل.';

      setNotice(
        `${mergedNotice}تمت المزامنة التفاضلية الآمنة (${syncResult.syncedClients} عميل جديد، ${syncResult.syncedOrders} طلب جديد، ${syncResult.syncedPapers} بحث جديد، وتخطي/تأكيد ${syncResult.alreadyExistingMarked + syncResult.skippedUnchanged} سجل محفوظ مسبقاً)${remainingNote}`
      );
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر مزامنة البيانات إلى السحابة.')
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleLoadCloudRecords = async () => {
    setCloudBusy(true);
    setError(null);
    try {
      const [counters, clientsPage, ordersPage] = await Promise.all([
        fetchCloudAdminCounters({ allowBypassQuotaCache: true }),
        fetchCloudClientsPage({
          pageSize: CLOUD_PAGE_SIZE,
          cursor: null,
          searchQuery: cloudClientSearch,
          allowBypassQuotaCache: true,
        }),
        fetchCloudOrdersPage({
          pageSize: CLOUD_PAGE_SIZE,
          cursor: null,
          searchQuery: cloudOrderSearch,
          statusFilter: cloudOrderStatusFilter,
          orderKindFilter: cloudOrderKindFilter,
          allowBypassQuotaCache: true,
        }),
      ]);
      clearQuotaErrorIfAny();
      setCloudCounters(counters);
      setCloudRecords({
        clients: clientsPage.clients,
        orders: ordersPage.orders,
      });
      setCloudClientsCursorStack([null]);
      setCloudClientsPageIndex(0);
      setCloudClientsLastDoc(clientsPage.lastDoc);
      setCloudClientsHasMore(clientsPage.hasMore);
      setCloudOrdersCursorStack([null]);
      setCloudOrdersPageIndex(0);
      setCloudOrdersLastDoc(ordersPage.lastDoc);
      setCloudOrdersHasMore(ordersPage.hasMore);
      setAdminView('CLOUD');
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر جلب السجلات السحابية.')
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleSearchCloudClients = async (nextQuery?: string) => {
    const effectiveQuery = nextQuery !== undefined ? nextQuery : cloudClientSearch;
    setCloudClientsLoading(true);
    setError(null);
    try {
      const page = await fetchCloudClientsPage({
        pageSize: CLOUD_PAGE_SIZE,
        cursor: null,
        searchQuery: effectiveQuery,
        allowBypassQuotaCache: true,
      });
      clearQuotaErrorIfAny();
      setCloudClientsCursorStack([null]);
      setCloudClientsPageIndex(0);
      setCloudClientsLastDoc(page.lastDoc);
      setCloudClientsHasMore(page.hasMore);
      setCloudRecords((prev) => ({
        clients: page.clients,
        orders: prev?.orders ?? [],
        papers: prev?.papers,
      }));
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر البحث في عملاء السحابة.')
      );
    } finally {
      setCloudClientsLoading(false);
    }
  };

  const handleFilterCloudOrders = async (overrides?: {
    q?: string;
    status?: string;
    kind?: 'ALL' | 'SINGLE' | 'PACKAGE' | 'PPTX';
  }) => {
    const effectiveSearch = overrides?.q !== undefined ? overrides.q : cloudOrderSearch;
    const effectiveStatus = overrides?.status !== undefined ? overrides.status : cloudOrderStatusFilter;
    const effectiveKind = overrides?.kind !== undefined ? overrides.kind : cloudOrderKindFilter;

    setCloudOrdersLoading(true);
    setError(null);
    try {
      const page = await fetchCloudOrdersPage({
        pageSize: CLOUD_PAGE_SIZE,
        cursor: null,
        searchQuery: effectiveSearch,
        statusFilter: effectiveStatus,
        orderKindFilter: effectiveKind,
        allowBypassQuotaCache: true,
      });
      clearQuotaErrorIfAny();
      setCloudOrdersCursorStack([null]);
      setCloudOrdersPageIndex(0);
      setCloudOrdersLastDoc(page.lastDoc);
      setCloudOrdersHasMore(page.hasMore);
      setCloudRecords((prev) => ({
        clients: prev?.clients ?? [],
        orders: page.orders,
        papers: prev?.papers,
      }));
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر تصفية طلبات السحابة.')
      );
    } finally {
      setCloudOrdersLoading(false);
    }
  };

  const handleCloudClientsPageChange = async (direction: 'next' | 'prev') => {
    if (cloudClientsLoading) return;
    if (direction === 'next' && (!cloudClientsHasMore || !cloudClientsLastDoc)) return;
    if (direction === 'prev' && cloudClientsPageIndex <= 0) return;

    setCloudClientsLoading(true);
    setError(null);
    try {
      const targetIndex =
        direction === 'next' ? cloudClientsPageIndex + 1 : cloudClientsPageIndex - 1;
      const targetCursor =
        direction === 'next'
          ? cloudClientsLastDoc
          : (cloudClientsCursorStack[targetIndex] ?? null);

      const page = await fetchCloudClientsPage({
        pageSize: CLOUD_PAGE_SIZE,
        cursor: targetCursor,
        searchQuery: cloudClientSearch,
        allowBypassQuotaCache: true,
      });
      clearQuotaErrorIfAny();

      setCloudClientsCursorStack((prev) =>
        direction === 'next'
          ? [...prev.slice(0, cloudClientsPageIndex + 1), targetCursor]
          : prev.slice(0, targetIndex + 1)
      );
      setCloudClientsPageIndex(targetIndex);
      setCloudClientsLastDoc(page.lastDoc);
      setCloudClientsHasMore(page.hasMore);
      setCloudRecords((prev) => ({
        clients: page.clients,
        orders: prev?.orders ?? [],
        papers: prev?.papers,
      }));
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر تحميل الصفحة المطلوبة من عملاء السحابة.')
      );
    } finally {
      setCloudClientsLoading(false);
    }
  };

  const handleCloudOrdersPageChange = async (direction: 'next' | 'prev') => {
    if (cloudOrdersLoading) return;
    if (direction === 'next' && (!cloudOrdersHasMore || !cloudOrdersLastDoc)) return;
    if (direction === 'prev' && cloudOrdersPageIndex <= 0) return;

    setCloudOrdersLoading(true);
    setError(null);
    try {
      const targetIndex =
        direction === 'next' ? cloudOrdersPageIndex + 1 : cloudOrdersPageIndex - 1;
      const targetCursor =
        direction === 'next'
          ? cloudOrdersLastDoc
          : (cloudOrdersCursorStack[targetIndex] ?? null);

      const page = await fetchCloudOrdersPage({
        pageSize: CLOUD_PAGE_SIZE,
        cursor: targetCursor,
        searchQuery: cloudOrderSearch,
        statusFilter: cloudOrderStatusFilter,
        orderKindFilter: cloudOrderKindFilter,
        allowBypassQuotaCache: true,
      });
      clearQuotaErrorIfAny();

      setCloudOrdersCursorStack((prev) =>
        direction === 'next'
          ? [...prev.slice(0, cloudOrdersPageIndex + 1), targetCursor]
          : prev.slice(0, targetIndex + 1)
      );
      setCloudOrdersPageIndex(targetIndex);
      setCloudOrdersLastDoc(page.lastDoc);
      setCloudOrdersHasMore(page.hasMore);
      setCloudRecords((prev) => ({
        clients: prev?.clients ?? [],
        orders: page.orders,
        papers: prev?.papers,
      }));
    } catch (err) {
      setError(
        formatCloudSyncErrorArabic(err, 'تعذر تحميل الصفحة المطلوبة من طلبات السحابة.')
      );
    } finally {
      setCloudOrdersLoading(false);
    }
  };

  const handleSyncStatusesReadOnlyFromCloud = async () => {
    if (readOnlySyncBusy || cloudBusy) return;
    setReadOnlySyncBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (!auth.currentUser || !auth.currentUser.emailVerified) {
        const fbUser = await connectCloudAdminAccount();
        setCloudUser(fbUser);
      }
      const res = await runReadOnlyCloudSync({
        includeAllClients: true,
        includePapers: true,
        progressPrefix: 'مزامنة الحالات من Firestore (قراءة فقط)',
      });
      await Promise.all([loadRequests(true), loadPptxOrders(), loadGenerationStatus()]);
      setCloudCounters(res.counters);
      setNotice(
        `تقرير المزامنة من Firestore (قراءة فقط بدون تعديل السحابة): إجمالي الطلبات ${res.breakdown.totalOrders.toLocaleString('en-US')} · المكتمل ${res.breakdown.completedOrders.toLocaleString('en-US')} · في الانتظار ${res.breakdown.pendingOrders.toLocaleString('en-US')} · روابط PDF ${res.breakdown.ordersWithPdfUrl.toLocaleString('en-US')} | تم تحديث محلياً: ${res.restoredUsers} عميل، ${res.restoredPackages} باكدج، ${res.restoredRequests} بحث، ${res.restoredPptxOrders} باوربوينت، ${res.restoredPapers} محتوى PDF، ${res.upgradedToCompleted} ترقية لمكتمل، ${res.updatedUrls} رابط.`
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر مزامنة الحالات من قاعدة بيانات Firestore.')
      );
    } finally {
      setReadOnlySyncBusy(false);
    }
  };

  const handleQuickRestoreFromCloud = async () => {
    setCloudBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await runReadOnlyCloudSync({
        includeAllClients: true,
        includePapers: true,
        progressPrefix: 'جاري الاستعادة الكاملة من Firestore',
      });
      if (res.breakdown.totalOrders === 0 && res.counters.clientsCount === 0) {
        setNotice('لا توجد سجلات محفوظة بعد في قاعدة البيانات السحابية.');
        return;
      }
      setCloudCounters(res.counters);
      setNotice(
        `تمت الاستعادة الكاملة من Firestore (إجمالي الطلبات بالسحابة: ${res.breakdown.totalOrders.toLocaleString('en-US')} · مكتمل: ${res.breakdown.completedOrders.toLocaleString('en-US')} · انتظار: ${res.breakdown.pendingOrders.toLocaleString('en-US')}): ${res.restoredUsers} عميل، ${res.restoredPackages} باكدج، ${res.restoredRequests} بحث، ${res.restoredPptxOrders} باوربوينت، ${res.restoredPapers} محتوى PDF، ${res.upgradedToCompleted} ترقية لحالة مكتمل، ${res.updatedUrls} رابط PDF/إيصال.`
      );
      await Promise.all([loadRequests(true), loadPptxOrders(), loadGenerationStatus()]);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر استعادة السجلات من السحابة إلى المنصة.')
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleDisconnectCloud = async () => {
    await disconnectCloudAccount();
    setCloudUser(null);
    setCloudRecords(null);
    setCloudCounters(null);
    setLastCloudBreakdown(null);
  };

  const handleRestoreFromCloudToServer = async () => {
    setCloudBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await runReadOnlyCloudSync({
        includeAllClients: true,
        includePapers: true,
        progressPrefix: 'جاري استعادة كافة السجلات والملفات من السحابة',
      });
      setNotice(
        `تمت الاستعادة الكاملة من السحابة (إجمالي السحابة: ${res.breakdown.totalOrders.toLocaleString('en-US')} طلب · ${res.breakdown.completedOrders.toLocaleString('en-US')} مكتمل): ${res.restoredUsers} عميل، ${res.restoredPackages} باكدج، ${res.restoredRequests} بحث، ${res.restoredPptxOrders} باوربوينت، ${res.restoredPapers} محتوى PDF، ${res.upgradedToCompleted} ترقية لمكتمل، ${res.updatedUrls} رابط.`
      );
      await Promise.all([loadRequests(true), loadPptxOrders()]);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر استعادة السجلات من السحابة إلى المنصة.')
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleDownloadCloudOrderPdf = async (order: CloudOrderRecord) => {
    const directCloudPdfUrl =
      typeof order.pdfUrl === 'string' && /^https?:\/\//i.test(order.pdfUrl)
        ? order.pdfUrl
        : null;
    setActionKey(`cloud-pdf-${order.orderId}`);
    setError(null);
    try {
      const refUpper = order.referenceCode.trim().toUpperCase();
      const allLocal = [
        ...requests,
        ...packages.flatMap((p) => p.researches),
      ];
      const existingLocal = allLocal.find(
        (r) => r.referenceCode.trim().toUpperCase() === refUpper
      );

      if (existingLocal && existingLocal.hasPdfAvailable !== false) {
        await handleDownloadPdf(existingLocal);
        return;
      }

      if (directCloudPdfUrl) {
        setReadyPdf({
          directDownloadUrl: directCloudPdfUrl,
          directViewUrl: directCloudPdfUrl,
          filename: `${order.referenceCode || 'research'}.pdf`,
          title: order.researchTitle,
          subject: order.subject,
          referenceCode: order.referenceCode,
          pageCount: order.pageCount || 1,
        });
        return;
      }

      const paper = await fetchSingleCloudResearchPaper(
        order.referenceCode,
        order.orderId
      );
      if (!paper && (!existingLocal || existingLocal.hasPdfAvailable === false)) {
        setError(
          `لم يتم حفظ المحتوى النصي الكامل للبحث ${order.referenceCode} في السحابة بعد.`
        );
        return;
      }

      await restoreCloudSnapshotToServer(token, {
        clients: [],
        orders: [order],
        papers: paper ? [paper] : [],
      });

      const refreshed = await fetchAdminRequestsPage(token, {
        status: 'ALL',
        type: 'ALL',
        q: order.referenceCode,
        limit: 25,
      });
      await loadRequests(false);

      const restoredTarget = [
        ...refreshed.requests,
        ...(refreshed.packages || []).flatMap((p) => p.researches),
      ].find((r) => r.referenceCode.trim().toUpperCase() === refUpper);

      if (!restoredTarget) {
        setError(`تعذر إيجاد الطلب ${order.referenceCode} بعد استعادته من السحابة.`);
        return;
      }

      await handleDownloadPdf(restoredTarget);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر تحميل ملف PDF من السحابة.')
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleDownloadCloudOrderPptx = async (order: CloudOrderRecord) => {
    const directCloudPptxUrl =
      typeof order.pptxUrl === 'string' && /^https?:\/\//i.test(order.pptxUrl)
        ? order.pptxUrl
        : null;
    setActionKey(`cloud-pptx-${order.orderId}`);
    setError(null);
    try {
      const refUpper = order.referenceCode.trim().toUpperCase();
      const existingLocal = pptxOrders.find(
        (p) => p.pptxCode.trim().toUpperCase() === refUpper
      );

      if (directCloudPptxUrl) {
        const link = document.createElement('a');
        link.href = directCloudPptxUrl;
        link.download = `${order.referenceCode || 'presentation'}.pptx`;
        if (!directCloudPptxUrl.startsWith(window.location.origin)) {
          link.target = '_blank';
        }
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return;
      }

      if (existingLocal && existingLocal.hasPptxAvailable !== false) {
        await handleDownloadAdminPptx(existingLocal);
        return;
      }

      await restoreCloudSnapshotToServer(token, {
        clients: [],
        orders: [order],
        papers: [],
      });

      const refreshedPptx = await fetchAdminPptxOrders(
        token,
        'ALL',
        order.referenceCode
      );
      await loadPptxOrders();
      const restoredPptx = (refreshedPptx.pptxOrders || []).find(
        (p) => p.pptxCode.trim().toUpperCase() === refUpper
      );
      if (!restoredPptx) {
        setError(`تعذر إيجاد عرض الباوربوينت ${order.referenceCode} بعد استعادته.`);
        return;
      }
      await handleDownloadAdminPptx(restoredPptx);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر تنزيل عرض الباوربوينت من السحابة.')
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleRebuildAndUploadMissingCloudPdfs = async () => {
    if (missingPdfRebuildBusy || fullMigrationState?.running) return;
    setMissingPdfRebuildBusy(true);
    setError(null);
    setNotice(
      'جاري فحص الطلبات المكتملة وإعادة بناء ورفع ملفات PDF المفقودة إلى Firebase Storage (مجاناً بدون AI)...'
    );

    let uploadedFromServer = 0;
    let rebuiltAndUploaded = 0;
    let skippedNoContent = 0;

    try {
      let currentFbUser = cloudUser;
      if (!currentFbUser || !currentFbUser.emailVerified) {
        currentFbUser = await connectCloudAdminAccount();
        setCloudUser(currentFbUser);
      }
      clearCloudQuotaBlocked();
      clearQuotaErrorIfAny();

      const attemptedRefs = new Set<string>();

      const uploadAndLinkPdfBlob = async (
        refCode: string,
        reqId: number,
        downloadUrl: string,
        paperBundle?: AdminCloudPaperBundleItem | null
      ): Promise<string | null> => {
        const orderId = safeOrderIdForRef(refCode, `req_${reqId}`);
        let finalPdfUrl: string | null = /^https?:\/\//i.test(downloadUrl)
          ? downloadUrl
          : null;
        if (!finalPdfUrl && downloadUrl) {
          const res = await fetch(downloadUrl, { credentials: 'include' });
          if (res.ok) {
            const pdfBlob = await res.blob();
            if (pdfBlob.size > 0) {
              const uploaded = await uploadPdfToCloudStorage(orderId, pdfBlob);
              if (uploaded?.pdfUrl) {
                finalPdfUrl = uploaded.pdfUrl;
              }
            }
          }
        }
        if (!finalPdfUrl) return null;

        await updateCloudOrderMediaUrls({
          orderKind: 'SINGLE',
          referenceCode: refCode,
          orderId,
          pdfUrl: finalPdfUrl,
          hasResearchPaper: true,
        }).catch(() => false);

        if (paperBundle) {
          await syncSinglePaperAndPdfUrlToCloud(paperBundle, finalPdfUrl).catch(
            () => false
          );
        }

        await markCloudRecordsSynced(token, {
          requestRefs: [refCode],
          pdfUrls: { [refCode]: finalPdfUrl },
          ...(paperBundle ? { paperRefs: [refCode] } : {}),
        }).catch(() => null);

        return finalPdfUrl;
      };

      // Phase 1: Pending completed PDFs on local server missing Firebase Storage pdf_url
      for (let pass = 0; pass < 150; pass++) {
        if (isCloudQuotaBlocked()) break;
        const pending = await fetchAdminCloudStoragePending(token, 10);
        const batch = pending.pdfs.filter(
          (p) => !attemptedRefs.has(p.referenceCode.trim().toUpperCase())
        );
        if (batch.length === 0) break;

        for (const pdfItem of batch) {
          if (isCloudQuotaBlocked()) break;
          const refUpper = pdfItem.referenceCode.trim().toUpperCase();
          attemptedRefs.add(refUpper);
          try {
            let downloadUrl = '';
            let wasRebuilt = false;
            try {
              const prepared = await prepareResearchPdfDownload(token, pdfItem.id);
              downloadUrl = prepared.cloudUrl || prepared.downloadUrl || '';
            } catch {
              const cloudPaper = await fetchSingleCloudResearchPaper(
                pdfItem.referenceCode
              ).catch(() => null);
              if (cloudPaper?.paper) {
                const rebuilt = await rebuildAdminResearchPdf(
                  token,
                  pdfItem.id,
                  cloudPaper.paper
                );
                downloadUrl = rebuilt.downloadUrl;
                wasRebuilt = true;
              }
            }

            if (!downloadUrl) {
              skippedNoContent += 1;
              continue;
            }

            const paperRes = await fetchAdminSingleCloudPaper(
              token,
              pdfItem.id
            ).catch(() => null);
            const finalUrl = await uploadAndLinkPdfBlob(
              pdfItem.referenceCode,
              pdfItem.id,
              downloadUrl,
              paperRes?.item ?? null
            );
            if (finalUrl) {
              if (wasRebuilt) {
                rebuiltAndUploaded += 1;
              } else {
                uploadedFromServer += 1;
              }
            } else {
              skippedNoContent += 1;
            }
          } catch {
            skippedNoContent += 1;
          }
        }

        setNotice(
          `جاري الرفع وإعادة البناء في Firebase Storage: تم رفع ${uploadedFromServer} موجود وإعادة بناء ${rebuiltAndUploaded} من النص المحفوظ...`
        );
        await new Promise((r) => setTimeout(r, 200));
      }

      // Phase 2: Scan COMPLETED SINGLE orders in Firestore that still lack pdfUrl
      let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
      for (let pageIdx = 0; pageIdx < 40; pageIdx++) {
        if (isCloudQuotaBlocked()) break;
        const page = await fetchCloudOrdersPage({
          pageSize: 25,
          cursor,
          statusFilter: 'COMPLETED',
          orderKindFilter: 'SINGLE',
          allowBypassQuotaCache: true,
        });
        const missingOrders = page.orders.filter((o) => {
          const refUpper = o.referenceCode.trim().toUpperCase();
          if (attemptedRefs.has(refUpper)) return false;
          return !(typeof o.pdfUrl === 'string' && /^https?:\/\//i.test(o.pdfUrl));
        });

        for (const order of missingOrders) {
          if (isCloudQuotaBlocked()) break;
          const refUpper = order.referenceCode.trim().toUpperCase();
          attemptedRefs.add(refUpper);
          try {
            const cloudPaper = await fetchSingleCloudResearchPaper(
              order.referenceCode,
              order.orderId
            ).catch(() => null);

            await restoreCloudSnapshotToServer(token, {
              clients: [],
              orders: [order],
              papers: cloudPaper ? [cloudPaper] : [],
            });

            const refreshed = await fetchAdminRequestsPage(token, {
              status: 'ALL',
              type: 'ALL',
              q: order.referenceCode,
              limit: 15,
            });
            const localReq = [
              ...refreshed.requests,
              ...(refreshed.packages || []).flatMap((p) => p.researches),
            ].find((r) => r.referenceCode.trim().toUpperCase() === refUpper);

            if (!localReq) {
              skippedNoContent += 1;
              continue;
            }

            let downloadUrl = '';
            let wasRebuilt = false;
            try {
              const rebuilt = await rebuildAdminResearchPdf(
                token,
                localReq.id,
                cloudPaper?.paper
              );
              downloadUrl = rebuilt.downloadUrl;
              wasRebuilt = true;
            } catch {
              const prepared = await prepareResearchPdfDownload(
                token,
                localReq.id
              ).catch(() => null);
              downloadUrl = prepared?.cloudUrl || prepared?.downloadUrl || '';
            }

            if (!downloadUrl) {
              skippedNoContent += 1;
              continue;
            }

            const paperRes = await fetchAdminSingleCloudPaper(
              token,
              localReq.id
            ).catch(() => null);
            const finalUrl = await uploadAndLinkPdfBlob(
              localReq.referenceCode,
              localReq.id,
              downloadUrl,
              paperRes?.item ?? null
            );
            if (finalUrl) {
              if (wasRebuilt) {
                rebuiltAndUploaded += 1;
              } else {
                uploadedFromServer += 1;
              }
            } else {
              skippedNoContent += 1;
            }
          } catch {
            skippedNoContent += 1;
          }
        }

        setNotice(
          `جاري فحص السحابة: رفع ${uploadedFromServer} ملف · إعادة بناء ورفع ${rebuiltAndUploaded} ملف من النص المحفوظ...`
        );

        if (!page.hasMore || !page.lastDoc) break;
        cursor = page.lastDoc;
        await new Promise((r) => setTimeout(r, 200));
      }

      await Promise.all([refreshCloudCounters(true), loadRequests(true)]);
      const totalDone = uploadedFromServer + rebuiltAndUploaded;
      setNotice(
        totalDone > 0
          ? `اكتمل الفحص مجاناً: تم رفع ${uploadedFromServer} ملف PDF وإعادة بناء ورفع ${rebuiltAndUploaded} ملف PDF من النص المحفوظ إلى Firebase Storage${skippedNoContent > 0 ? ` (تخطي ${skippedNoContent} لعدم توفر نص محفوظ)` : ''}.`
          : skippedNoContent > 0
            ? `لم تتوفر نصوص محفوظة لإعادة بناء ${skippedNoContent} طلب مفقود؛ جميع الملفات المتاحة مرفوعة بالفعل.`
            : 'جميع ملفات PDF للطلبات المكتملة مرفوعة ومربوطة بالفعل في Firebase Storage!'
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(
              err,
              'تعذر إكمال رفع وإعادة بناء ملفات PDF في Firebase Storage.'
            )
      );
    } finally {
      setMissingPdfRebuildBusy(false);
    }
  };

  const handleApproveCloudOrder = async (
    order: CloudOrderRecord,
    model: ResearchAiModel = DEFAULT_RESEARCH_AI_MODEL,
    autoFallback = autoFallbackEnabled
  ) => {
    setActionKey(`cloud-approve-${order.orderId}`);
    setError(null);
    setNotice(null);
    try {
      const refUpper = order.referenceCode.trim().toUpperCase();
      if (order.orderKind === 'PACKAGE') {
        const childOrders = await fetchCloudPackageChildOrders(
          order.referenceCode
        ).catch(() => []);
        await restoreCloudSnapshotToServer(token, {
          clients: [],
          orders: [order, ...childOrders],
          papers: [],
        });
        const refreshed = await fetchAdminRequestsPage(token, {
          status: 'ALL',
          type: 'ALL',
          q: order.referenceCode,
          limit: 25,
        });
        const pkg = (refreshed.packages || []).find(
          (p) => p.packageCode.trim().toUpperCase() === refUpper
        );
        if (!pkg) {
          setError(`تعذر إيجاد الباكدج ${order.referenceCode} بعد استعادته للتشغيل.`);
          return;
        }
        for (const child of pkg.researches) {
          watchedGeneratingIdsRef.current.add(child.id);
        }
        const res = await approveAndGeneratePackage(token, pkg.id, {
          model,
          autoFallback,
        });
        for (const child of res.package.researches) {
          if (child.status === 'GENERATING') {
            watchedGeneratingIdsRef.current.add(child.id);
          }
        }
        if (cloudUser?.emailVerified) {
          await syncSingleOrderRecordToCloud({
            kind: 'PACKAGE',
            item: res.package,
          }).catch(() => false);
          for (const child of res.package.researches) {
            await syncSingleOrderRecordToCloud({
              kind: 'SINGLE',
              item: child,
              packageCode: res.package.packageCode,
            }).catch(() => false);
          }
          setCloudRecords((prev) =>
            prev
              ? {
                  ...prev,
                  orders: prev.orders.map((item) =>
                    item.orderId === order.orderId
                      ? { ...item, status: res.package.status }
                      : item
                  ),
                }
              : prev
          );
          void refreshCloudCounters(false);
        }
        setNotice(`تم اعتماد الباكدج ${order.referenceCode} من السجل السحابي: ${res.message}`);
      } else if (order.orderKind === 'PPTX') {
        await restoreCloudSnapshotToServer(token, {
          clients: [],
          orders: [order],
          papers: [],
        });
        const refreshedPptx = await fetchAdminPptxOrders(
          token,
          'ALL',
          order.referenceCode
        );
        const pptxItem = (refreshedPptx.pptxOrders || []).find(
          (p) => p.pptxCode.trim().toUpperCase() === refUpper
        );
        if (!pptxItem) {
          setError(`تعذر إيجاد طلب الباوربوينت ${order.referenceCode} بعد استعادته للتشغيل.`);
          return;
        }
        watchedGeneratingPptxIdsRef.current.add(pptxItem.id);
        const res = await approveAdminPptxOrder(token, pptxItem.id);
        if (cloudUser?.emailVerified) {
          await syncSinglePptxOrderToCloud(res.pptxOrder).catch(() => false);
          await markCloudRecordsSynced(token, {
            pptxRefs: [res.pptxOrder.pptxCode],
          }).catch(() => null);
          setCloudRecords((prev) =>
            prev
              ? {
                  ...prev,
                  orders: prev.orders.map((item) =>
                    item.orderId === order.orderId
                      ? { ...item, status: res.pptxOrder.status }
                      : item
                  ),
                }
              : prev
          );
          void refreshCloudCounters(false);
        }
        await loadPptxOrders();
        setNotice(`تم اعتماد طلب الباوربوينت ${order.referenceCode} من السجل السحابي: ${res.message}`);
      } else {
        await restoreCloudSnapshotToServer(token, {
          clients: [],
          orders: [order],
          papers: [],
        });
        const refreshed = await fetchAdminRequestsPage(token, {
          status: 'ALL',
          type: 'ALL',
          q: order.referenceCode,
          limit: 25,
        });
        const reqItem = [
          ...refreshed.requests,
          ...(refreshed.packages || []).flatMap((p) => p.researches),
        ].find((r) => r.referenceCode.trim().toUpperCase() === refUpper);
        if (!reqItem) {
          setError(`تعذر إيجاد الطلب ${order.referenceCode} بعد استعادته للتشغيل.`);
          return;
        }
        watchedGeneratingIdsRef.current.add(reqItem.id);
        const res = await approveAndGenerateResearch(token, reqItem.id, {
          model,
          autoFallback,
        });
        if (cloudUser?.emailVerified) {
          await syncSingleOrderRecordToCloud({
            kind: 'SINGLE',
            item: res.request,
          }).catch(() => false);
          setCloudRecords((prev) =>
            prev
              ? {
                  ...prev,
                  orders: prev.orders.map((item) =>
                    item.orderId === order.orderId
                      ? { ...item, status: res.request.status }
                      : item
                  ),
                }
              : prev
          );
          void refreshCloudCounters(false);
        }
        setNotice(`تم اعتماد الطلب ${order.referenceCode} من السجل السحابي: ${res.message}`);
      }
      await Promise.all([loadRequests(false), loadGenerationStatus()]);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر اعتماد وتشغيل الطلب السحابي.')
      );
    } finally {
      setActionKey(null);
    }
  };

  const handleStopFullCloudMigration = () => {
    fullMigrationStopRef.current = true;
    setFullMigrationState((prev) =>
      prev ? { ...prev, phase: 'جاري إيقاف الترحيل بأمان بعد الدفعة الحالية...' } : prev
    );
  };

  const handleStartFullCloudMigration = async () => {
    if (fullMigrationState?.running) return;
    fullMigrationStopRef.current = false;
    setError(null);
    setNotice(null);

    let clientsDone = 0;
    let ordersDone = 0;
    let papersDone = 0;
    let receiptsDone = 0;
    let pdfsDone = 0;
    let pptxDone = 0;

    setFullMigrationState({
      running: true,
      phase: 'التحقق من الاتصال السحابي...',
      clientsDone: 0,
      ordersDone: 0,
      papersDone: 0,
      receiptsDone: 0,
      pdfsDone: 0,
      pptxDone: 0,
      remainingEstimate: 'جاري الفحص...',
    });

    try {
      let currentFbUser = cloudUser;
      if (!currentFbUser || !currentFbUser.emailVerified) {
        currentFbUser = await connectCloudAdminAccount();
        setCloudUser(currentFbUser);
      }
      clearCloudQuotaBlocked();
      clearQuotaErrorIfAny();

      // Phase A: Throttled sequential sync of all unsynced clients, orders, PPTX & research papers
      let stalledPasses = 0;
      for (let batchIdx = 0; batchIdx < 600; batchIdx++) {
        if (fullMigrationStopRef.current || isCloudQuotaBlocked()) break;

        setFullMigrationState((prev) =>
          prev
            ? {
                ...prev,
                phase: 'ترحيل العملاء والطلبات والباوربوينت والأبحاث إلى Firestore...',
              }
            : prev
        );

        const [batchRes, papers] = await Promise.all([
          fetchAdminCloudSyncBatch(token, { maxUsers: 50, maxOrders: 50 }),
          fetchAllAdminCloudPapers(token, {
            onlyUnsynced: true,
            maxItems: CLOUD_PAGE_SIZE,
          }),
        ]);

        const hasWork =
          batchRes.users.length > 0 ||
          batchRes.requests.length > 0 ||
          batchRes.packages.length > 0 ||
          (batchRes.pptxOrders?.length ?? 0) > 0 ||
          papers.length > 0;

        if (!hasWork) {
          break;
        }

        const syncResult = await syncAdminDatabaseToCloud({
          users: batchRes.users,
          requests: batchRes.requests,
          packages: batchRes.packages,
          pptxOrders: batchRes.pptxOrders || [],
          papers,
          promoStats,
          skipCollectionScan: true,
          maxClientsPerSync: CLOUD_PAGE_SIZE,
          maxOrdersPerSync: CLOUD_PAGE_SIZE,
          maxPapersPerSync: CLOUD_PAGE_SIZE,
          maxClientChecksPerSync: 50,
          maxOrderChecksPerSync: 50,
          allowBypassQuotaCache: true,
        });

        if (
          syncResult.syncedClientPhones.length > 0 ||
          syncResult.syncedPackageCodes.length > 0 ||
          syncResult.syncedRequestRefs.length > 0 ||
          syncResult.syncedPptxRefs.length > 0 ||
          syncResult.syncedPaperRefs.length > 0
        ) {
          await markCloudRecordsSynced(token, {
            clientPhones: syncResult.syncedClientPhones,
            packageCodes: syncResult.syncedPackageCodes,
            requestRefs: syncResult.syncedRequestRefs,
            pptxRefs: syncResult.syncedPptxRefs,
            paperRefs: syncResult.syncedPaperRefs,
          });
          stalledPasses = 0;
        } else {
          stalledPasses += 1;
        }

        clientsDone += syncResult.syncedClients;
        ordersDone += syncResult.syncedOrders;
        papersDone += syncResult.syncedPapers;

        const remUsers = Math.max(
          0,
          batchRes.totalUnsyncedUsers - syncResult.syncedClients
        );
        const remOrders = Math.max(
          0,
          batchRes.totalUnsyncedOrders - syncResult.syncedOrders
        );
        const remPapers = syncResult.remainingUnsyncedPapers;

        setFullMigrationState({
          running: true,
          phase: 'ترحيل العملاء والطلبات والباوربوينت والأبحاث إلى Firestore...',
          clientsDone,
          ordersDone,
          papersDone,
          receiptsDone,
          pdfsDone,
          pptxDone,
          remainingEstimate: `متبقي: ${remUsers} عميل · ${remOrders} طلب · ${remPapers} بحث`,
        });

        if (remUsers === 0 && remOrders === 0 && remPapers === 0) {
          break;
        }
        if (stalledPasses >= 3) {
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }

      // Phase B: Upload pending receipt images, completed PDFs, and PPTX decks to Firebase Storage
      const failedReceiptKeys = new Set<string>();
      const failedPdfKeys = new Set<string>();
      const failedPptxKeys = new Set<string>();

      for (let mediaIdx = 0; mediaIdx < 400; mediaIdx++) {
        if (fullMigrationStopRef.current || isCloudQuotaBlocked()) break;

        setFullMigrationState((prev) =>
          prev
            ? {
                ...prev,
                phase: 'رفع صور الوصولات وملفات الـ PDF وعروض الباوربوينت إلى Firebase Storage...',
              }
            : prev
        );

        const pending = await fetchAdminCloudStoragePending(token, 10);
        const pendingReceipts = pending.receipts.filter(
          (r) => !failedReceiptKeys.has(`${r.orderKind}:${r.referenceCode}`)
        );
        const pendingPdfs = pending.pdfs.filter(
          (p) => !failedPdfKeys.has(p.referenceCode)
        );
        const pendingPptxFiles = (pending.pptxFiles || []).filter(
          (p) => !failedPptxKeys.has(p.referenceCode)
        );

        if (
          pendingReceipts.length === 0 &&
          pendingPdfs.length === 0 &&
          pendingPptxFiles.length === 0
        ) {
          break;
        }

        const uploadedReceiptUrls: Record<string, string> = {};
        const uploadedPdfUrls: Record<string, string> = {};
        const uploadedPptxUrls: Record<string, string> = {};
        const syncedPaperRefs: string[] = [];

        for (const rec of pendingReceipts) {
          if (fullMigrationStopRef.current || isCloudQuotaBlocked()) break;
          const key = `${rec.orderKind}:${rec.referenceCode}`;
          try {
            const { blob, mimeType } = await fetchProtectedBlob(token, rec.proofUrl);
            if (blob.size <= 0 || mimeType.includes('pdf')) {
              failedReceiptKeys.add(key);
              continue;
            }
            const storageKey =
              rec.orderKind === 'PACKAGE'
                ? `pkg_ref_${rec.referenceCode}`
                : rec.orderKind === 'PPTX'
                  ? `pptx_ref_${rec.referenceCode}`
                  : safeOrderIdForRef(rec.referenceCode, `req_${rec.id}`);
            const uploaded = await uploadReceiptBlobToCloudStorage(
              storageKey,
              blob,
              `${rec.referenceCode}.jpg`
            );
            if (!uploaded?.receiptUrl) {
              failedReceiptKeys.add(key);
              continue;
            }
            await updateCloudOrderMediaUrls({
              orderKind: rec.orderKind,
              referenceCode: rec.referenceCode,
              receiptUrl: uploaded.receiptUrl,
            });
            uploadedReceiptUrls[rec.referenceCode] = uploaded.receiptUrl;
            receiptsDone += 1;
          } catch {
            failedReceiptKeys.add(key);
          }
        }

        for (const pdfItem of pendingPdfs) {
          if (fullMigrationStopRef.current || isCloudQuotaBlocked()) break;
          try {
            const orderId = safeOrderIdForRef(
              pdfItem.referenceCode,
              `req_${pdfItem.id}`
            );
            const prepared = await prepareResearchPdfDownload(token, pdfItem.id);
            let finalPdfUrl: string | null = null;
            if (prepared.cloudUrl && /^https?:\/\//i.test(prepared.cloudUrl)) {
              finalPdfUrl = prepared.cloudUrl;
            } else if (
              prepared.downloadUrl &&
              /^https?:\/\//i.test(prepared.downloadUrl)
            ) {
              finalPdfUrl = prepared.downloadUrl;
            } else if (prepared.downloadUrl) {
              const res = await fetch(prepared.downloadUrl, {
                credentials: 'include',
              });
              if (res.ok) {
                const pdfBlob = await res.blob();
                if (pdfBlob.size > 0) {
                  const uploaded = await uploadPdfToCloudStorage(orderId, pdfBlob);
                  if (uploaded?.pdfUrl) {
                    finalPdfUrl = uploaded.pdfUrl;
                  }
                }
              }
            }

            if (!finalPdfUrl) {
              failedPdfKeys.add(pdfItem.referenceCode);
              continue;
            }

            const paperRes = await fetchAdminSingleCloudPaper(
              token,
              pdfItem.id
            ).catch(() => null);
            if (paperRes?.item) {
              await syncSinglePaperAndPdfUrlToCloud(
                paperRes.item,
                finalPdfUrl
              ).catch(() => false);
              syncedPaperRefs.push(pdfItem.referenceCode);
            }
            await updateCloudOrderMediaUrls({
              orderKind: 'SINGLE',
              referenceCode: pdfItem.referenceCode,
              orderId,
              pdfUrl: finalPdfUrl,
              hasResearchPaper: true,
            });
            uploadedPdfUrls[pdfItem.referenceCode] = finalPdfUrl;
            pdfsDone += 1;
          } catch {
            failedPdfKeys.add(pdfItem.referenceCode);
          }
        }

        for (const pptxFile of pendingPptxFiles) {
          if (fullMigrationStopRef.current || isCloudQuotaBlocked()) break;
          try {
            const cleanRef = (
              pptxFile.referenceCode || `pptx_${pptxFile.id}`
            ).replace(/[^a-zA-Z0-9_-]/g, '-');
            const orderId = `pptx_ref_${cleanRef}`;
            const prepared = await preparePptxDownload(token, pptxFile.id);
            let finalPptxUrl: string | null = null;
            if (prepared.cloudUrl && /^https?:\/\//i.test(prepared.cloudUrl)) {
              finalPptxUrl = prepared.cloudUrl;
            } else if (
              prepared.downloadUrl &&
              /^https?:\/\//i.test(prepared.downloadUrl)
            ) {
              finalPptxUrl = prepared.downloadUrl;
            } else if (prepared.downloadUrl) {
              const res = await fetch(prepared.downloadUrl, {
                credentials: 'include',
              });
              if (res.ok) {
                const pptxBlob = await res.blob();
                if (pptxBlob.size > 0) {
                  const uploaded = await uploadPptxToCloudStorage(
                    orderId,
                    pptxBlob
                  );
                  if (uploaded?.pptxUrl) {
                    finalPptxUrl = uploaded.pptxUrl;
                  }
                }
              }
            }

            if (!finalPptxUrl) {
              failedPptxKeys.add(pptxFile.referenceCode);
              continue;
            }

            await updateCloudOrderMediaUrls({
              orderKind: 'PPTX',
              referenceCode: pptxFile.referenceCode,
              orderId,
              pptxUrl: finalPptxUrl,
            });
            uploadedPptxUrls[pptxFile.referenceCode] = finalPptxUrl;
            pptxDone += 1;
          } catch {
            failedPptxKeys.add(pptxFile.referenceCode);
          }
        }

        if (
          Object.keys(uploadedReceiptUrls).length > 0 ||
          Object.keys(uploadedPdfUrls).length > 0 ||
          Object.keys(uploadedPptxUrls).length > 0
        ) {
          await markCloudRecordsSynced(token, {
            receiptUrls: uploadedReceiptUrls,
            pdfUrls: uploadedPdfUrls,
            pptxUrls: uploadedPptxUrls,
            ...(syncedPaperRefs.length > 0 ? { paperRefs: syncedPaperRefs } : {}),
          });
        }

        setFullMigrationState({
          running: true,
          phase: 'رفع صور الوصولات وملفات الـ PDF وعروض الباوربوينت إلى Firebase Storage...',
          clientsDone,
          ordersDone,
          papersDone,
          receiptsDone,
          pdfsDone,
          pptxDone,
          remainingEstimate: `متبقي: ${Math.max(0, pending.totalPendingReceipts - Object.keys(uploadedReceiptUrls).length)} وصل · ${Math.max(0, pending.totalPendingPdfs - Object.keys(uploadedPdfUrls).length)} PDF · ${Math.max(0, (pending.totalPendingPptx || 0) - Object.keys(uploadedPptxUrls).length)} PPTX`,
        });

        await new Promise((r) => setTimeout(r, 350));
      }

      const stoppedEarly = fullMigrationStopRef.current;
      const quotaBlocked = isCloudQuotaBlocked();
      setFullMigrationState({
        running: false,
        phase: stoppedEarly
          ? 'تم إيقاف الترحيل مؤقتاً بناءً على طلبك'
          : quotaBlocked
            ? 'توقف الترحيل مؤقتاً بسبب حد الحصة'
            : 'اكتمل الترحيل السحابي الشامل بنجاح!',
        clientsDone,
        ordersDone,
        papersDone,
        receiptsDone,
        pdfsDone,
        pptxDone,
        remainingEstimate: stoppedEarly
          ? 'يمكنك الضغط مرة أخرى لاستئناف ما تبقى.'
          : 'جميع السجلات والملفات محدثة.',
      });

      await refreshCloudCounters(true);
      await loadRequests(true);
      await loadPptxOrders();
      setNotice(
        `${stoppedEarly ? 'تم إيقاف الترحيل الشامل مؤقتاً' : 'اكتمل الترحيل السحابي الشامل'}: ${clientsDone} عميل، ${ordersDone} طلب، ${papersDone} بحث، ${receiptsDone} وصل دفع، ${pdfsDone} ملف PDF، و ${pptxDone} عرض PPTX في Firebase Storage.`
      );
    } catch (err) {
      setFullMigrationState((prev) =>
        prev ? { ...prev, running: false, phase: 'توقف بسبب خطأ سحابي' } : null
      );
      setError(
        err instanceof ApiError
          ? err.message
          : formatCloudSyncErrorArabic(err, 'تعذر إكمال الترحيل السحابي الشامل.')
      );
    }
  };

  const handleConfirmResetPassword = async () => {
    if (!resetPasswordTarget) return;
    if (newClientPassword.length < 6) {
      setError('كلمة المرور الجديدة يجب أن تتكون من 6 أحرف على الأقل.');
      return;
    }
    setResetPasswordBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await resetAdminUserPassword(
        token,
        resetPasswordTarget.id,
        newClientPassword
      );
      setNotice(res.message);
      setResetPasswordTarget(null);
      setNewClientPassword('');
      await loadRequests(true);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'تعذر تحديث كلمة المرور.'
      );
    } finally {
      setResetPasswordBusy(false);
    }
  };

  const handleRestoreFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await importAdminBackupJson(token, file, (percent, label) => {
        setNotice(`جاري استعادة ${label}... (${percent}%)`);
      });
      setNotice(res.message);
      await loadRequests(true);
    } catch (err) {
      setNotice(null);
      setError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'تعذر استعادة النسخة الاحتياطية.'
      );
    } finally {
      setBackupBusy(false);
    }
  };

  const CLIENTS_PAGE_SIZE = 25;
  const safeClientPage = Math.min(clientPage, Math.max(1, totalClientPages));

  const PACKAGES_PAGE_SIZE = 25;
  const safePackagesPage = Math.min(packagesPage, Math.max(1, totalPackagePages));

  const REQUESTS_PAGE_SIZE = 25;
  const safeRequestsPage = Math.min(requestsPage, Math.max(1, totalRequestPages));

  const effectiveUsersTotal = stats.usersCount ?? totalUsersCount;
  const cloudClientsList = cloudRecords?.clients || [];
  const totalCloudClientsCount = cloudCounters?.clientsCount ?? cloudClientsList.length;
  const totalCloudClientPages = Math.max(
    1,
    Math.ceil(totalCloudClientsCount / CLOUD_PAGE_SIZE)
  );

  const cloudOrdersList = cloudRecords?.orders || [];
  const totalCloudOrdersCount = cloudCounters?.totalOrdersCount ?? cloudOrdersList.length;
  const totalCloudOrderPages = Math.max(
    1,
    Math.ceil(totalCloudOrdersCount / CLOUD_PAGE_SIZE)
  );

  const showPackages =
    adminView === 'ORDERS' && (typeFilter === 'ALL' || typeFilter === 'PACKAGES');
  const showSingles =
    adminView === 'ORDERS' && (typeFilter === 'ALL' || typeFilter === 'SINGLES');

  return (
    <div className="max-w-[1600px] mx-auto border-x border-white/12 grid grid-cols-1 lg:grid-cols-[330px_1fr] lg:min-h-[calc(100vh-94px)]">
      {/* Right Operations Rail (RTL Sidebar) */}
      <aside className="border-b lg:border-b-0 lg:border-l border-white/12 bg-[#0e161f]/80 p-4 flex flex-col gap-3.5">
        <div>
          <div className="text-[11px] font-mono-code text-[#94a3b8]">
            لوحة التحكم · عمليات المنصة
          </div>
          <h1 className="font-display text-lg font-bold text-white mt-0.5">
            لوحة إدارة منصة {config.platformName}
          </h1>
          <p className="text-[11px] text-[#94a3b8] mt-1 leading-relaxed">
            مراجعة إثباتات الدفع ({config.researchPriceEgp} ج.م للمادة · {config.packagePriceEgp} ج.م لباكدج الـ 4 مواد)، واعتماد توليد ملفات PDF.
          </p>
        </div>

        {/* Quick Actions */}
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void handleExportCsv()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>تصدير Excel</span>
          </button>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => void handleExportJson('full')}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#f0f4f8] bg-transparent border border-white/12 hover:bg-white/10 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-[#00e5a3]" />
              <span>نسخة احتياطية</span>
            </button>

            <button
              type="button"
              disabled={backupBusy}
              onClick={() => restoreInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#f0f4f8] bg-transparent border border-white/12 hover:bg-white/10 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
            >
              <HardDriveUpload className="w-3.5 h-3.5 text-[#94a3b8]" />
              <span>استعادة نسخة</span>
            </button>
          </div>

          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void handleExportJson('light')}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-[#cbd5e1] bg-white/[0.03] border border-white/10 hover:bg-white/10 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#38bdf8]" />
            <span>نسخة سريعة (البيانات والأبحاث بدون صور)</span>
          </button>

          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void handleExportJson('core')}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-[#e2e8f0] bg-[#00e5a3]/8 border border-[#00e5a3]/20 hover:bg-[#00e5a3]/15 disabled:opacity-60 rounded transition-colors whitespace-normal text-center leading-snug cursor-pointer"
          >
            <Database className="w-3.5 h-3.5 shrink-0 text-[#00e5a3]" />
            <span>البيانات الأساسية فقط (طلبات + عملاء بدون نصوص الأبحاث الكاملة)</span>
          </button>

          <button
            type="button"
            disabled={backupBusy || remoteSyncBusy}
            onClick={() => setRemoteSyncOpen(true)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/25 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>سحب من الموقع المنشور</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,.gz,.json.gz,application/json,application/gzip"
            onChange={(e) => void handleRestoreFileChange(e)}
            className="sr-only"
          />
          <input
            ref={manualPdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            onChange={(e) => void handleManualPdfFileChange(e)}
            className="sr-only"
          />
          <input
            ref={manualPptxInputRef}
            type="file"
            accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            onChange={(e) => void handleManualPptxFileChange(e)}
            className="sr-only"
          />

          <button
            type="button"
            onClick={() => void loadRequests(true)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-[#f0f4f8] bg-transparent border border-white/12 hover:bg-white/10 rounded transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#94a3b8]" />
            <span>تحديث</span>
          </button>
        </div>

        {/* 5-Metric Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-[#111a24] border border-white/12 rounded-lg px-3 py-2.5">
            <div className="text-[10px] font-mono-code text-[#94a3b8]">العملاء المسجلون</div>
            <div className="font-display text-2xl font-bold text-[#38bdf8] tabular-nums mt-0.5 leading-none">
              {effectiveUsersTotal.toLocaleString('en-US')}
            </div>
          </div>
          <div className="bg-[#111a24] border border-white/12 rounded-lg px-3 py-2.5">
            <div className="text-[10px] font-mono-code text-[#94a3b8]">إجمالي الطلبات</div>
            <div className="font-display text-2xl font-bold text-white tabular-nums mt-0.5 leading-none">
              {stats.total.toLocaleString('en-US')}
            </div>
          </div>
          <div className="bg-[#111a24] border border-white/12 rounded-lg px-3 py-2.5">
            <div className="text-[10px] font-mono-code text-[#94a3b8]">بانتظار الدفع</div>
            <div className="font-display text-2xl font-bold text-[#f59e0b] tabular-nums mt-0.5 leading-none">
              {stats.pending.toLocaleString('en-US')}
            </div>
          </div>
          <div className="bg-[#111a24] border border-white/12 rounded-lg px-3 py-2.5">
            <div className="text-[10px] font-mono-code text-[#94a3b8]">جاري الإعداد</div>
            <div className="font-display text-2xl font-bold text-[#a855f7] tabular-nums mt-0.5 leading-none">
              {stats.generating.toLocaleString('en-US')}
            </div>
          </div>
          <div className="col-span-2 bg-[#111a24] border border-white/12 rounded-lg px-3 py-2.5">
            <div className="text-[10px] font-mono-code text-[#94a3b8]">مكتمل وجاهز للتحميل</div>
            <div className="font-display text-2xl font-bold text-[#00e5a3] tabular-nums mt-0.5 leading-none">
              {stats.completed.toLocaleString('en-US')}
            </div>
          </div>
        </div>

        {/* Cloud Status Panel */}
        <div className="bg-gradient-to-br from-[#102424]/70 to-[#0c1822]/90 border border-[#00e5a3]/25 rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[#00e5a3] font-bold text-xs">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>قاعدة البيانات السحابية (Firestore)</span>
            </span>
            {cloudUser?.emailVerified && (
              <button
                type="button"
                disabled={cloudCountersLoading}
                onClick={() => void refreshCloudCounters(true)}
                title="تحديث عدادات السحابة مباشرة"
                className="p-1 text-[#94a3b8] hover:text-[#00e5a3] disabled:opacity-50 rounded cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${cloudCountersLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>
          <p className="text-[11px] text-[#94a3b8] leading-relaxed">
            {cloudUser
              ? `متصل بالحساب السحابي (${cloudUser.email}). الكتابة والقراءة سحابية مباشرة دون تخزين محلي ثقيل.`
              : 'اربط حساب الإدارة السحابي (Google) لمزامنة وحفظ جميع بيانات العملاء والطلبات والملفات مباشرةً في السحابة.'}
          </p>
          {cloudCounters && (
            <div className="grid grid-cols-2 gap-1.5 pt-0.5 text-[10px]">
              <div className="bg-black/25 border border-white/8 rounded px-2 py-1 flex items-center justify-between">
                <span className="text-[#94a3b8]">عملاء السحابة</span>
                <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                  {cloudCounters.clientsCount.toLocaleString('en-US')}
                </span>
              </div>
              <div className="bg-black/25 border border-white/8 rounded px-2 py-1 flex items-center justify-between">
                <span className="text-[#94a3b8]">طلبات السحابة</span>
                <span className="font-mono-code font-bold text-[#f0f4f8] tabular-nums">
                  {cloudCounters.totalOrdersCount.toLocaleString('en-US')}
                </span>
              </div>
              <div className="bg-black/25 border border-white/8 rounded px-2 py-1 flex items-center justify-between">
                <span className="text-[#94a3b8]">مادة / باكدج</span>
                <span className="font-mono-code font-bold text-[#cbd5e1] tabular-nums">
                  {cloudCounters.singleSubjectCount.toLocaleString('en-US')} / {cloudCounters.package4Count.toLocaleString('en-US')}
                </span>
              </div>
              <div className="bg-black/25 border border-white/8 rounded px-2 py-1 flex items-center justify-between">
                <span className="text-[#94a3b8]">أبحاث مكتملة</span>
                <span className="font-mono-code font-bold text-[#00e5a3] tabular-nums">
                  {cloudCounters.completedCount.toLocaleString('en-US')}
                </span>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-1 pt-0.5">
            {!cloudUser ? (
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleConnectAndSyncCloud()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded transition-colors cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>
                  {cloudBusy ? 'جاري الربط والمزامنة...' : 'ربط وحفظ البيانات في السحابة'}
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={cloudBusy || fullMigrationState?.running}
                  onClick={() => void handleSyncNowToCloud()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded transition-colors cursor-pointer"
                >
                  <CloudUpload className="w-3 h-3" />
                  <span>{cloudBusy ? 'جاري المزامنة...' : 'مزامنة سريعة (25 سجل)'}</span>
                </button>
                {fullMigrationState?.running ? (
                  <button
                    type="button"
                    onClick={handleStopFullCloudMigration}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#0b1118] bg-[#f59e0b] hover:bg-[#fbbf24] rounded transition-colors cursor-pointer"
                  >
                    <Pause className="w-3 h-3" />
                    <span>إيقاف الترحيل</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={cloudBusy}
                    onClick={() => void handleStartFullCloudMigration()}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#38bdf8] bg-[#38bdf8]/12 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded transition-colors cursor-pointer"
                  >
                    <CloudUpload className="w-3 h-3" />
                    <span>ترحيل شامل + Storage</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={readOnlySyncBusy || cloudBusy || fullMigrationState?.running}
                  onClick={() => void handleSyncStatusesReadOnlyFromCloud()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#00e5a3] bg-[#00e5a3]/12 border border-[#00e5a3]/35 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${readOnlySyncBusy ? 'animate-spin' : ''}`} />
                  <span>
                    {readOnlySyncBusy ? 'جاري المزامنة...' : 'مزامنة الحالات من قاعدة البيانات'}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={cloudBusy || readOnlySyncBusy || fullMigrationState?.running}
                  onClick={() => void handleQuickRestoreFromCloud()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-[#f0f4f8] border border-white/12 hover:bg-white/10 disabled:opacity-60 rounded transition-colors cursor-pointer"
                >
                  <HardDriveDownload className="w-3 h-3 text-[#00e5a3]" />
                  <span>استعادة العملاء والطلبات</span>
                </button>
                <button
                  type="button"
                  disabled={cloudBusy || readOnlySyncBusy}
                  onClick={() => void handleLoadCloudRecords()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-[#f0f4f8] border border-white/12 hover:bg-white/10 disabled:opacity-60 rounded transition-colors cursor-pointer"
                >
                  <Eye className="w-3 h-3 text-[#38bdf8]" />
                  <span>المحفوظ بالسحابة</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnectCloud()}
                  className="px-2 py-1 text-[10px] font-semibold text-[#fb7185] border border-[#f43f5e]/40 hover:bg-[#f43f5e]/10 rounded transition-colors cursor-pointer"
                >
                  فصل
                </button>
              </>
            )}
          </div>
          {lastCloudBreakdown && (
            <div className="mt-1 p-1.5 rounded bg-black/25 border border-[#00e5a3]/20 text-[10px] text-[#cbd5e1] tabular-nums">
              Firestore: إجمالي {lastCloudBreakdown.totalOrders.toLocaleString('en-US')} · مكتمل{' '}
              <span className="text-[#00e5a3] font-bold">
                {lastCloudBreakdown.completedOrders.toLocaleString('en-US')}
              </span>{' '}
              · انتظار{' '}
              <span className="text-[#fbbf24] font-bold">
                {lastCloudBreakdown.pendingOrders.toLocaleString('en-US')}
              </span>
            </div>
          )}
          {fullMigrationState && (
            <div className="mt-1.5 p-2 rounded bg-black/30 border border-[#38bdf8]/25 text-[10px] space-y-1">
              <div className="flex items-center justify-between gap-1.5 font-bold text-[#38bdf8]">
                <span className="inline-flex items-center gap-1">
                  {fullMigrationState.running && (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  )}
                  <span className="truncate">{fullMigrationState.phase}</span>
                </span>
              </div>
              <div className="text-[#cbd5e1] tabular-nums">
                عملاء: {fullMigrationState.clientsDone} · طلبات: {fullMigrationState.ordersDone} · أبحاث: {fullMigrationState.papersDone} · وصولات: {fullMigrationState.receiptsDone} · PDF: {fullMigrationState.pdfsDone} · PPTX: {fullMigrationState.pptxDone}
              </div>
              <div className="text-[#94a3b8]">{fullMigrationState.remainingEstimate}</div>
            </div>
          )}
        </div>

        {/* Section Switcher */}
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setAdminView('ORDERS')}
            className={`inline-flex items-center justify-between px-3 py-2 text-xs font-bold rounded border transition-colors cursor-pointer ${
              adminView === 'ORDERS'
                ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                : 'bg-transparent border-white/12 text-[#f0f4f8] hover:bg-white/10'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5" />
              <span>الطلبات والأبحاث</span>
            </span>
            <span className="font-mono-code text-[11px]">({stats.total})</span>
          </button>

          <button
            type="button"
            onClick={() => setAdminView('CLIENTS')}
            className={`inline-flex items-center justify-between px-3 py-2 text-xs font-bold rounded border transition-colors cursor-pointer ${
              adminView === 'CLIENTS'
                ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                : 'bg-transparent border-white/12 text-[#f0f4f8] hover:bg-white/10'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              <span>بيانات العملاء والتسجيل</span>
            </span>
            <span className="font-mono-code text-[11px]">({effectiveUsersTotal})</span>
          </button>

          <button
            type="button"
            onClick={() => setAdminView('PROMOS')}
            className={`inline-flex items-center justify-between px-3 py-2 text-xs font-bold rounded border transition-colors cursor-pointer ${
              adminView === 'PROMOS'
                ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                : 'bg-transparent border-white/12 text-[#f0f4f8] hover:bg-white/10'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5" />
              <span>أكواد الخصم</span>
            </span>
            <span className="font-mono-code text-[11px]">
              ({promoStats.reduce((sum, item) => sum + item.completedCount, 0)})
            </span>
          </button>

          <button
            type="button"
            onClick={() => setAdminView('PPTX')}
            className={`inline-flex items-center justify-between px-3 py-2 text-xs font-bold rounded border transition-colors cursor-pointer ${
              adminView === 'PPTX'
                ? 'bg-[#38bdf8] text-[#0b1118] border-[#38bdf8]'
                : 'bg-transparent border-white/12 text-[#f0f4f8] hover:bg-white/10'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Presentation className="w-3.5 h-3.5" />
              <span>طلبات الباوربوينت</span>
            </span>
            <span className="font-mono-code text-[11px]">
              ({pptxStats.total || pptxOrders.length})
            </span>
          </button>

          {(cloudRecords || cloudCounters) && (
            <button
              type="button"
              onClick={() => {
                if (!cloudRecords && cloudUser?.emailVerified) {
                  void handleLoadCloudRecords();
                } else {
                  setAdminView('CLOUD');
                }
              }}
              className={`inline-flex items-center justify-between px-3 py-2 text-xs font-bold rounded border transition-colors cursor-pointer ${
                adminView === 'CLOUD'
                  ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                  : 'bg-transparent border-white/12 text-[#f0f4f8] hover:bg-white/10'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5" />
                <span>السجل السحابي</span>
              </span>
              <span className="font-mono-code text-[11px]">
                ({totalCloudClientsCount}/{totalCloudOrdersCount})
              </span>
            </button>
          )}
        </div>
      </aside>

      {/* Left Workspace Area */}
      <section className="flex flex-col min-w-0 bg-[#0b1118]/60">
        {(() => {
          const effectiveRate = sanitizeUsdToEgpRate(usdToEgpRate);
          const effectiveFlashIn = sanitizeModelUsdPer1MRate(
            flash38InputUsdPer1M,
            GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
          );
          const effectiveFlashOut = sanitizeModelUsdPer1MRate(
            flash38OutputUsdPer1M,
            GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
          );
          const totalCostUsd = Number(tokenSummary.totalCostUsd) || 0;
          const totalCostEgp = totalCostUsd * effectiveRate;
          return (
            <div className="px-4 sm:px-5 py-3.5 border-b border-white/12 bg-gradient-to-l from-[#10202e] via-[#111a24] to-[#0f1722] space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="bg-[#0b1118]/75 border border-white/10 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#94a3b8]">
                    <Coins className="w-3.5 h-3.5 text-[#38bdf8]" />
                    <span>إجمالي استهلاك التوكنز (لكل الأبحاث)</span>
                  </div>
                  <div className="font-mono-code text-lg font-extrabold text-[#f0f4f8] tabular-nums mt-0.5">
                    {tokenSummary.totalTokens.toLocaleString('en-US')}
                  </div>
                  <div className="text-[10px] font-mono-code text-[#94a3b8] tabular-nums">
                    إدخال: {tokenSummary.promptTokens.toLocaleString('en-US')} · إخراج (+التفكير):{' '}
                    {tokenSummary.outputTokens.toLocaleString('en-US')}
                  </div>
                </div>

                <div className="bg-[#0b1118]/75 border border-[#38bdf8]/25 rounded-lg px-3 py-2">
                  <div className="text-[11px] font-bold text-[#94a3b8]">
                    إجمالي التكلفة بالدولار (حسب النموذج المستخدم)
                  </div>
                  <div
                    dir="ltr"
                    className="font-mono-code text-lg font-extrabold text-[#38bdf8] tabular-nums text-right mt-0.5"
                  >
                    ${totalCostUsd.toFixed(4)}
                  </div>
                  <div className="text-[10px] text-[#94a3b8] tabular-nums leading-snug">
                    3.8-flash: ${effectiveFlashIn.toFixed(2)}/${effectiveFlashOut.toFixed(2)} ·
                    4-hydrogen: ${GEMINI_4_HYDROGEN_INPUT_USD_PER_1M.toFixed(2)}/
                    ${GEMINI_4_HYDROGEN_OUTPUT_USD_PER_1M.toFixed(2)} (
                    {tokenSummary.measuredRequestsCount.toLocaleString('en-US')} بحث)
                  </div>
                </div>

                <div className="bg-[#0b1118]/75 border border-[#00e5a3]/30 rounded-lg px-3 py-2">
                  <div className="text-[11px] font-bold text-[#94a3b8]">
                    التكلفة الإجمالية بالجنيه المصري
                  </div>
                  <div className="font-mono-code text-lg font-extrabold text-[#00e5a3] tabular-nums mt-0.5">
                    {totalCostEgp.toFixed(2)} ج.م
                  </div>
                  <div className="text-[10px] text-[#94a3b8] tabular-nums">
                    بسعر صرف {effectiveRate.toFixed(2)} ج.م للدولار · سقف الأمان:{' '}
                    {RESEARCH_BUDGET_SOFT_EGP.toFixed(2)}–{RESEARCH_BUDGET_ALERT_EGP.toFixed(2)} ج.م/بحث
                  </div>
                </div>
              </div>

              <div className="bg-[#0b1118]/80 border border-white/12 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor="admin-usd-egp-rate"
                      className="text-[11px] font-bold text-[#cbd5e1] whitespace-nowrap"
                    >
                      الدولار (ج.م):
                    </label>
                    <input
                      id="admin-usd-egp-rate"
                      type="number"
                      step="0.01"
                      min="1"
                      max="1000"
                      dir="ltr"
                      value={exchangeRateInput}
                      onChange={(e) => {
                        setExchangeRateInput(e.target.value);
                        setExchangeRateDirty(true);
                      }}
                      className="w-20 px-2 py-1 text-xs font-mono-code font-bold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded focus:outline-none focus:border-[#00e5a3] tabular-nums text-center"
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor="admin-flash38-in"
                      className="text-[11px] font-bold text-[#cbd5e1] whitespace-nowrap"
                    >
                      3.8-flash إدخال $/1M:
                    </label>
                    <input
                      id="admin-flash38-in"
                      type="number"
                      step="0.01"
                      min="0"
                      max="1000"
                      dir="ltr"
                      value={flash38InputRateInput}
                      onChange={(e) => {
                        setFlash38InputRateInput(e.target.value);
                        setPricingRatesDirty(true);
                      }}
                      className="w-20 px-2 py-1 text-xs font-mono-code font-bold text-[#00e5a3] bg-[#162230] border border-white/15 rounded focus:outline-none focus:border-[#00e5a3] tabular-nums text-center"
                    />
                  </div>

                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor="admin-flash38-out"
                      className="text-[11px] font-bold text-[#cbd5e1] whitespace-nowrap"
                    >
                      3.8-flash إخراج $/1M:
                    </label>
                    <input
                      id="admin-flash38-out"
                      type="number"
                      step="0.01"
                      min="0"
                      max="1000"
                      dir="ltr"
                      value={flash38OutputRateInput}
                      onChange={(e) => {
                        setFlash38OutputRateInput(e.target.value);
                        setPricingRatesDirty(true);
                      }}
                      className="w-20 px-2 py-1 text-xs font-mono-code font-bold text-[#00e5a3] bg-[#162230] border border-white/15 rounded focus:outline-none focus:border-[#00e5a3] tabular-nums text-center"
                    />
                  </div>

                  <span className="text-[10px] text-[#94a3b8]">
                    تسعير ترويجي حتى {GEMINI_3_8_FLASH_PROMO_DEADLINE_AR} (قابل للتعديل)
                  </span>
                </div>

                <button
                  type="button"
                  disabled={savingExchangeRate}
                  onClick={() => void handleSaveAiPricing()}
                  className="inline-flex items-center gap-1 px-3 py-1 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
                >
                  {savingExchangeRate ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>حفظ الأسعار</span>
                </button>
              </div>
            </div>
          );
        })()}
        {adminView === 'ORDERS' && (
          <div className="px-4 sm:px-5 py-3 border-b border-white/12 bg-[#111a24]/50 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1 p-1 bg-black/30 rounded-md border border-white/12">
                {[
                  { key: 'ALL', label: 'الكل' },
                  { key: 'PENDING_PAYMENT_REVIEW', label: 'بانتظار الدفع' },
                  { key: 'GENERATING', label: 'جاري التوليد' },
                  { key: 'COMPLETED', label: 'مكتمل' },
                  { key: 'REJECTED', label: 'مرفوض' },
                  { key: 'FAILED', label: 'تعذر التوليد' },
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setStatusFilter(tab.key)}
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                      statusFilter === tab.key
                        ? 'bg-[#00e5a3] text-[#0b1118] font-bold'
                        : 'text-[#94a3b8] hover:text-white font-medium'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 bg-black/30 rounded-md border border-white/12">
                {[
                  { key: 'ALL', label: 'الكل' },
                  {
                    key: 'PACKAGES',
                    label: `باكدج 4 مواد (${stats.packagesTotal ?? totalFilteredPackages})`,
                  },
                  {
                    key: 'SINGLES',
                    label: `مادة واحدة (${stats.singleTotal ?? totalFilteredSingles})`,
                  },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() =>
                      setTypeFilter(t.key as 'ALL' | 'PACKAGES' | 'SINGLES')
                    }
                    className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap cursor-pointer ${
                      typeFilter === t.key
                        ? 'bg-[#00e5a3] text-[#0b1118] font-bold'
                        : 'text-[#94a3b8] hover:text-white font-medium'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
              <div className="relative min-w-0 w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-[#94a3b8] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="بحث بالمرجع أو الهاتف أو المادة..."
                  className="w-full pr-8 pl-3 py-1.5 text-xs bg-black/35 text-white placeholder:text-slate-500 border border-white/12 rounded-md focus:outline-none focus:border-[#00e5a3]"
                />
              </div>

              <button
                type="button"
                disabled={readOnlySyncBusy || cloudBusy || Boolean(fullMigrationState?.running)}
                onClick={() => void handleSyncStatusesReadOnlyFromCloud()}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-bold bg-[#00e5a3]/12 border border-[#00e5a3]/35 text-[#00e5a3] hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${readOnlySyncBusy ? 'animate-spin' : ''}`} />
                <span>
                  {readOnlySyncBusy ? 'جاري المزامنة...' : 'مزامنة الحالات من قاعدة البيانات'}
                </span>
              </button>

              {(stats.failed > 0 || stats.generating > 0) && (
                <button
                  type="button"
                  disabled={actionKey === 'retry-all-failed'}
                  onClick={() => openModelPicker({ kind: 'retryAll' })}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-[#f43f5e]/15 border border-[#f43f5e]/40 text-[#fb7185] hover:bg-[#f43f5e]/25 disabled:opacity-60 rounded transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Play className="w-3 h-3" />
                  <span>
                    {actionKey === 'retry-all-failed'
                      ? 'جاري الجدولة...'
                      : stats.failed > 0
                        ? `تشغيل وإعادة المتعثر (${stats.failed + stats.generating})`
                        : `استكمال قيد الإعداد (${stats.generating})`}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Live Parallel Queue Status Bar ("المعالجة الجارية") */}
        {adminView === 'ORDERS' &&
          queueStatus &&
          (queueStatus.activeCount > 0 ||
            queueStatus.queuedCount > 0 ||
            (queueStatus.throttledUntilMs !== null &&
              queueStatus.throttledUntilMs > Date.now())) && (
            <div className="mx-4 sm:mx-5 mt-4 p-3.5 rounded-xl bg-[#0d1622] border border-[#a855f7]/35 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-bold text-[#e9d5ff]">
                    <Loader2 className="w-3.5 h-3.5 text-[#c084fc] animate-spin" />
                    <span>المعالجة الجارية (توازي الخادم)</span>
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#a855f7]/15 border border-[#a855f7]/35 text-[#e9d5ff] font-mono-code text-[11px] font-bold tabular-nums">
                    العمال النشطون: {queueStatus.activeCount}/{queueStatus.effectiveConcurrency} (الحد {queueStatus.baseConcurrency})
                  </span>
                  {queueStatus.queuedCount > 0 && (
                    <span className="px-2 py-0.5 rounded bg-[#38bdf8]/12 border border-[#38bdf8]/30 text-[#7dd3fc] font-mono-code text-[11px] font-bold tabular-nums">
                      في الانتظار: {queueStatus.queuedCount}
                    </span>
                  )}
                </div>

                {queueStatus.throttledUntilMs &&
                  queueStatus.throttledUntilMs > Date.now() && (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#f59e0b]/15 border border-[#f59e0b]/40 text-[11px] font-bold text-[#fcd34d]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        تم خفض التوازي مؤقتاً بسبب ضغط 429 (استعادة خلال{' '}
                        {Math.max(
                          1,
                          Math.ceil((queueStatus.throttledUntilMs - Date.now()) / 1000)
                        )}
                        ث)
                      </span>
                    </div>
                  )}
              </div>

              {queueStatus.jobs.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {queueStatus.jobs
                    .filter((j) => j.state === 'ACTIVE')
                    .slice(0, 3)
                    .map((job) => (
                      <div
                        key={job.requestId}
                        className="p-2.5 rounded-lg bg-[#111a24] border border-white/10 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                            {job.referenceCode}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#a855f7]/15 text-[#e9d5ff] font-mono-code text-[10px] font-bold tabular-nums">
                            دفعة {job.currentBatch}/3 · {job.progressPercent}%
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-[#f0f4f8] truncate">
                          {job.subject} — {job.studentName}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono-code text-[#94a3b8] tabular-nums">
                          <span className="text-[#00e5a3] font-bold">{job.currentModel}</span>
                          <span>
                            {Math.round(job.elapsedSec)}ث · {job.receivedChars.toLocaleString('en-US')} ح
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

        <div className="p-4 sm:p-5 space-y-5 flex-1">
          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af] space-y-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="leading-relaxed">{error}</span>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  aria-label="إغلاق التنبيه"
                  className="p-1 text-[#fda4af]/80 hover:text-white rounded cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {isCloudQuotaUiMessage(error) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <a
                    href={FIRESTORE_UPGRADE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#0b1118] bg-[#f59e0b] hover:bg-[#fbbf24] rounded-lg transition-colors"
                  >
                    <Cloud className="w-3.5 h-3.5" />
                    <span>فتح ترقية قاعدة البيانات في Firebase Console</span>
                  </a>
                  <button
                    type="button"
                    disabled={cloudBusy || cloudCountersLoading}
                    onClick={() => void handleRetryCloudCheck()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#f0f4f8] bg-white/10 hover:bg-white/15 border border-white/15 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${cloudCountersLoading || cloudBusy ? 'animate-spin' : ''}`} />
                    <span>إعادة الفحص الآن</span>
                  </button>
                  <a
                    href="https://firebase.google.com/pricing#cloud-firestore"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] underline text-[#cbd5e1] hover:text-white px-1"
                  >
                    تفاصيل حصص Firestore Enterprise
                  </a>
                </div>
              )}
            </div>
          )}

          {notice && (
            <div className="p-3.5 rounded-lg bg-[#00e5a3]/12 border border-[#00e5a3]/30 text-xs sm:text-sm text-[#a7f3d0]">
              {notice}
            </div>
          )}

          {/* Registered Clients & Registration Info Section */}
          {adminView === 'CLIENTS' && (
            <section className="space-y-4">
              <div className="bg-[#111a24] border border-white/12 rounded-xl p-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <div className="relative min-w-0 w-full sm:max-w-md">
                  <Search className="w-4 h-4 text-[#94a3b8] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={clientSearch}
                    onChange={(e) => {
                      setClientSearch(e.target.value);
                      setClientPage(1);
                    }}
                    placeholder="بحث باسم العميل أو رقم الهاتف..."
                    className="w-full pr-9 pl-3 py-2 text-xs sm:text-sm bg-[#0b1118] border border-white/12 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]/60"
                  />
                </div>

                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => void handleExportClientsCsv()}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>تصدير بيانات العملاء Excel</span>
                </button>
              </div>

              <div className="bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
                {clientsLoading && registeredUsers.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#94a3b8]">
                    جاري تحميل صفحة العملاء...
                  </div>
                ) : registeredUsers.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#94a3b8]">
                    لا توجد حسابات مطابقة للبحث الحالي.
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-right text-xs">
                        <thead className="bg-white/[0.03] border-b border-white/12 text-[#94a3b8] font-mono-code text-[11px]">
                          <tr>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">#</th>
                            <th className="py-3 px-4 font-bold">الاسم المسجّل</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">رقم الهاتف</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">كلمة المرور</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">الصلاحية</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">تاريخ التسجيل</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">الطلبات والباكدجات</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">إجمالي المدفوعات</th>
                            <th className="py-3 px-4 font-bold whitespace-nowrap">آخر نشاط</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/8">
                          {registeredUsers.map((u) => (
                            <tr key={u.id} className="hover:bg-white/[0.025] transition-colors">
                              <td className="py-3 px-4 font-bold text-[#38bdf8] font-mono-code tabular-nums whitespace-nowrap">
                                #{u.id}
                              </td>
                              <td className="py-3 px-4 font-semibold text-[#f0f4f8] min-w-[160px]">
                                {u.fullName}
                              </td>
                              <td
                                dir="ltr"
                                className="py-3 px-4 text-[#cbd5e1] font-mono-code tabular-nums text-right whitespace-nowrap"
                              >
                                {u.phone}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                      u.hasPassword === false
                                        ? 'text-[#fbbf24] bg-[#f59e0b]/12 border-[#f59e0b]/30'
                                        : 'text-[#00e5a3] bg-[#00e5a3]/10 border-[#00e5a3]/25'
                                    }`}
                                  >
                                    <KeyRound className="w-3 h-3" />
                                    <span>
                                      {u.hasPassword === false
                                        ? 'تفعيل عند الدخول'
                                        : 'مشفّرة ومحمية'}
                                    </span>
                                  </span>
                                  {u.role === 'STUDENT' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setResetPasswordTarget(u);
                                        setNewClientPassword('');
                                      }}
                                      className="text-[11px] font-semibold text-[#38bdf8] hover:text-[#7dd3fc] underline cursor-pointer"
                                    >
                                      تعيين جديد
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                {u.role === 'ADMIN' ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-[#00e5a3]/12 border border-[#00e5a3]/30 text-[#00e5a3] text-[11px] font-bold">
                                    <ShieldCheck className="w-3.5 h-3.5" />
                                    <span>أدمن المنصة</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded bg-white/5 border border-white/10 text-[#94a3b8] text-[11px] font-semibold">
                                    طالب / عميل
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-[11px] text-[#94a3b8] font-mono-code tabular-nums whitespace-nowrap">
                                {u.createdAt.slice(0, 16).replace('T', ' ')}
                              </td>
                              <td className="py-3 px-4 text-xs text-[#cbd5e1] tabular-nums whitespace-nowrap">
                                {u.singleRequestsCount} فردي · {u.packagesCount} باكدج ({u.completedResearchesCount} مكتمل)
                              </td>
                              <td className="py-3 px-4 font-bold text-[#00e5a3] tabular-nums whitespace-nowrap">
                                {u.totalPaidEgp.toLocaleString('ar-EG')} ج.م
                              </td>
                              <td className="py-3 px-4 text-[11px] text-[#94a3b8] font-mono-code tabular-nums whitespace-nowrap">
                                {u.lastOrderAt
                                  ? u.lastOrderAt.slice(0, 16).replace('T', ' ')
                                  : 'لا يوجد طلبات بعد'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {totalClientPages > 1 && (
                      <div className="px-4 py-3 border-t border-white/12 bg-[#162230]/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="text-[#94a3b8] tabular-nums">
                          عرض {(safeClientPage - 1) * CLIENTS_PAGE_SIZE + 1}–
                          {Math.min(safeClientPage * CLIENTS_PAGE_SIZE, totalUsersCount)} من أصل{' '}
                          {totalUsersCount.toLocaleString('en-US')} عميل (صفحة {safeClientPage} من{' '}
                          {totalClientPages})
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={safeClientPage <= 1 || clientsLoading}
                            onClick={() => setClientPage((p) => Math.max(1, p - 1))}
                            className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                          >
                            السابق
                          </button>
                          <button
                            type="button"
                            disabled={safeClientPage >= totalClientPages || clientsLoading}
                            onClick={() =>
                              setClientPage((p) => Math.min(totalClientPages, p + 1))
                            }
                            className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                          >
                            التالي
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
          )}

          {/* Promo Codes Usage Analytics Section (Confirmed & Completed Packages Only) */}
          {adminView === 'PROMOS' && (
            <section className="space-y-5">
              <div className="bg-[#102424] border border-[#00e5a3]/25 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="font-display text-base sm:text-lg font-bold text-[#f0f4f8] flex items-center gap-2">
                    <Tag className="w-5 h-5 text-[#00e5a3]" />
                    <span>إحصائيات استخدام أكواد خصم باكدج البكالوريا (HAMO · SASA)</span>
                  </h2>
                  <p className="text-xs sm:text-sm text-[#cbd5e1]">
                    يُحتسب استخدام الكود في العداد الرسمي فقط بعد اعتماد الدفع واكتمال شراء وتجهيز الباكدج بالكامل (حالة: مكتمل).
                  </p>
                </div>
                <div className="bg-[#111a24] border border-[#00e5a3]/30 rounded-xl px-4 py-2.5 text-center shrink-0">
                  <div className="text-[11px] font-semibold text-[#94a3b8]">
                    إجمالي الاستخدامات المكتملة
                  </div>
                  <div className="font-display text-2xl font-extrabold text-[#00e5a3] tabular-nums">
                    {promoStats.reduce((sum, p) => sum + p.completedCount, 0).toLocaleString('ar-EG')}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {promoStats.map((stat) => (
                  <div
                    key={stat.code}
                    className="bg-[#111a24] border border-white/12 rounded-xl p-5 space-y-4"
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
                      <div>
                        <div className="text-xs font-semibold text-[#94a3b8]">
                          كود الخصم ({config.packagePromoDiscountEgp || 25} ج.م على الباكدج)
                        </div>
                        <div
                          dir="ltr"
                          className="font-mono-code text-2xl font-extrabold text-[#00e5a3] tracking-wider mt-0.5 text-right"
                        >
                          {stat.code}
                        </div>
                      </div>
                      <div className="bg-[#00e5a3]/10 border border-[#00e5a3]/25 rounded-xl px-4 py-2 text-center">
                        <div className="text-[11px] font-semibold text-[#6ee7b7]">
                          استخدموه (مكتمل ومدفوع)
                        </div>
                        <div
                          data-testid={`promo-completed-${stat.code}`}
                          className="font-display text-2xl font-extrabold text-[#00e5a3] tabular-nums mt-0.5"
                        >
                          {stat.completedCount.toLocaleString('ar-EG')}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2.5 text-center">
                      <div className="p-3 rounded-lg bg-[#162230] border border-white/10">
                        <div className="text-[11px] text-[#94a3b8]">صافي التحصيل</div>
                        <div className="text-sm sm:text-base font-bold text-[#f0f4f8] tabular-nums mt-0.5">
                          {stat.totalRevenueEgp.toLocaleString('ar-EG')} ج.م
                        </div>
                      </div>
                      <div className="p-3 rounded-lg bg-[#162230] border border-white/10">
                        <div className="text-[11px] text-[#94a3b8]">إجمالي الخصومات</div>
                        <div className="text-sm sm:text-base font-bold text-[#00e5a3] tabular-nums mt-0.5">
                          {stat.totalDiscountEgp.toLocaleString('ar-EG')} ج.م
                        </div>
                      </div>
                      <div className="p-3 rounded-lg bg-[#f59e0b]/10 border border-[#f59e0b]/25">
                        <div className="text-[11px] text-[#fbbf24]">قيد المراجعة/التوليد</div>
                        <div className="text-sm sm:text-base font-bold text-[#fcd34d] tabular-nums mt-0.5">
                          {stat.inProgressCount.toLocaleString('ar-EG')}
                        </div>
                      </div>
                    </div>

                    {stat.recentUsers.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-xs font-bold text-[#cbd5e1]">
                          أحدث العملاء المكتملين بكود {stat.code}:
                        </div>
                        <div className="overflow-x-auto border border-white/12 rounded-lg bg-[#0b1118]/60">
                          <table className="w-full text-right text-xs">
                            <thead className="bg-white/[0.03] border-b border-white/12 text-[#94a3b8]">
                              <tr>
                                <th className="py-2 px-3 font-bold">الباكدج</th>
                                <th className="py-2 px-3 font-bold">العميل</th>
                                <th className="py-2 px-3 font-bold">الهاتف</th>
                                <th className="py-2 px-3 font-bold">المدفوع</th>
                                <th className="py-2 px-3 font-bold">تاريخ الاكتمال</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/8">
                              {stat.recentUsers.map((buyer) => (
                                <tr key={buyer.packageCode} className="hover:bg-white/[0.02]">
                                  <td className="py-2 px-3 font-bold text-[#38bdf8] font-mono-code tabular-nums whitespace-nowrap">
                                    {buyer.packageCode}
                                  </td>
                                  <td className="py-2 px-3 font-semibold text-[#f0f4f8]">
                                    {buyer.studentName}
                                  </td>
                                  <td
                                    dir="ltr"
                                    className="py-2 px-3 text-right font-mono-code tabular-nums text-[#cbd5e1] whitespace-nowrap"
                                  >
                                    {buyer.ownerPhone}
                                  </td>
                                  <td className="py-2 px-3 font-bold text-[#00e5a3] tabular-nums whitespace-nowrap">
                                    {buyer.paymentAmountEgp} ج.م
                                  </td>
                                  <td className="py-2 px-3 text-[#94a3b8] font-mono-code tabular-nums whitespace-nowrap">
                                    {buyer.confirmedAt.slice(0, 16).replace('T', ' ')}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : (
                      <div className="p-4 rounded-lg bg-[#162230] border border-white/10 text-xs text-[#94a3b8] text-center">
                        لا توجد عمليات مكتملة ومدفوعة بكود {stat.code} حتى الآن.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* PowerPoint Orders Section */}
          {adminView === 'PPTX' && (
            <section className="space-y-4">
              <div className="bg-[#111a24] border border-white/12 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#f0f4f8] flex items-center gap-2">
                    <Presentation className="w-4 h-4 text-[#38bdf8]" />
                    <span>طلبات عروض الباوربوينت التقديمية (PPTX)</span>
                  </h2>
                  <p className="text-xs text-[#94a3b8] mt-0.5 tabular-nums">
                    الإجمالي: {pptxStats.total} · بانتظار الدفع: {pptxStats.pending} · قيد الإعداد: {pptxStats.generating} · مكتمل: {pptxStats.completed} · متعثر: {pptxStats.failed}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-black/30 rounded-md border border-white/12">
                    {[
                      { key: 'ALL', label: 'الكل' },
                      { key: 'PENDING_PAYMENT_REVIEW', label: 'بانتظار الدفع' },
                      { key: 'GENERATING', label: 'جاري التوليد' },
                      { key: 'COMPLETED', label: 'مكتمل' },
                      { key: 'FAILED', label: 'تعذر التوليد' },
                      { key: 'REJECTED', label: 'مرفوض' },
                    ].map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setPptxStatusFilter(tab.key)}
                        className={`px-2.5 py-1 text-xs rounded transition-colors cursor-pointer ${
                          pptxStatusFilter === tab.key
                            ? 'bg-[#38bdf8] text-[#0b1118] font-bold'
                            : 'text-[#94a3b8] hover:text-white font-medium'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-[#94a3b8] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={pptxSearch}
                      onChange={(e) => setPptxSearch(e.target.value)}
                      placeholder="بحث بالكود أو الهاتف أو العنوان..."
                      className="w-full pr-8 pl-3 py-1.5 text-xs bg-black/35 text-white placeholder:text-slate-500 border border-white/12 rounded-md focus:outline-none focus:border-[#38bdf8]"
                    />
                  </div>
                </div>
              </div>

              {pptxLoading && pptxOrders.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#94a3b8] bg-[#111a24] border border-white/12 rounded-xl">
                  جاري تحميل طلبات الباوربوينت...
                </div>
              ) : pptxOrders.length === 0 ? (
                <div className="p-10 text-center text-sm text-[#94a3b8] bg-[#111a24] border border-white/12 rounded-xl">
                  لا توجد طلبات باوربوينت مطابقة للتصفية الحالية.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3.5">
                  {pptxOrders.map((item) => {
                    const topBorder =
                      item.status === 'COMPLETED'
                        ? 'border-t-[#00e5a3]'
                        : item.status === 'GENERATING'
                          ? 'border-t-[#a855f7]'
                          : item.status === 'PENDING_PAYMENT_REVIEW'
                            ? 'border-t-[#f59e0b]'
                            : 'border-t-[#f43f5e]';

                    const sourceLabel =
                      item.sourceType === 'FILE_UPLOAD' || item.sourceType === 'UPLOADED_FILE'
                        ? 'ملف مرفوع'
                        : 'تحويل بحث مكتمل';

                    return (
                      <div
                        key={item.id}
                        className={`bg-[#111a24] border border-white/12 border-t-[3px] ${topBorder} rounded-xl p-4 flex flex-col justify-between gap-3`}
                      >
                        <div className="space-y-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                                  {item.pptxCode}
                                </span>
                                <span className="text-[#64748b]" aria-hidden="true">·</span>
                                <span className="text-[#00e5a3] font-bold tabular-nums">
                                  {item.paymentAmountEgp} ج.م
                                </span>
                                <span className="text-[#64748b]" aria-hidden="true">·</span>
                                <span className="px-1.5 py-0.5 rounded bg-[#38bdf8]/12 border border-[#38bdf8]/25 text-[#7dd3fc] text-[10px] font-bold tabular-nums">
                                  {item.slideCount} شريحة
                                </span>
                              </div>
                              <div className="font-bold text-[#f0f4f8] text-sm truncate">
                                {item.studentName}
                              </div>
                            </div>

                            <div className="shrink-0">
                              <AdminStatusLabel status={item.status} />
                            </div>
                          </div>

                          <div className="space-y-1 text-xs">
                            <div className="font-semibold text-[#00e5a3]">
                              {item.subject}
                            </div>
                            <div className="text-[#f0f4f8] font-medium line-clamp-2">
                              {item.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#94a3b8]">
                              <span dir="ltr" className="font-mono-code tabular-nums text-[#cbd5e1]">
                                {item.ownerPhone || '—'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{sourceLabel}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                {item.paymentMethod === 'VODAFONE_CASH' ? 'فودافون كاش' : 'إنستا باي'}
                              </span>
                            </div>
                            <div className="text-[11px] text-[#cbd5e1] select-text">
                              الرقم المحوّل منه:{' '}
                              <span dir="ltr" className="font-mono-code tabular-nums text-[#f0f4f8] select-all">
                                {item.senderPhone || 'غير مسجل'}
                              </span>
                            </div>
                            {item.sourceOriginalName && (
                              <div className="text-[10px] text-[#64748b] truncate">
                                الملف المصدر: {item.sourceOriginalName}
                              </div>
                            )}
                          </div>

                          <ReceiptVerificationBadge
                            status={item.receiptVerificationStatus}
                            summary={item.receiptVerificationSummary}
                            txId={item.receiptTxId}
                          />

                          {item.status === 'FAILED' && item.generationError && (
                            <div className="p-2.5 rounded-lg bg-[#f43f5e]/12 border border-[#f43f5e]/30 text-[11px] text-[#fda4af] break-words">
                              خطأ التوليد (للإدارة فقط): {item.generationError}
                            </div>
                          )}

                          {item.status === 'REJECTED' && item.rejectionReason && (
                            <div className="p-2.5 rounded-lg bg-[#f43f5e]/12 border border-[#f43f5e]/30 text-[11px] text-[#fda4af]">
                              {item.rejectionReason}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-white/10">
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenProof({ kind: 'pptx', item })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>معاينة الإيصال</span>
                          </button>

                          {(item.status === 'PENDING_PAYMENT_REVIEW' ||
                            item.status === 'REJECTED') && (
                            <button
                              type="button"
                              disabled={actionKey === `pptx-${item.id}`}
                              onClick={() => void handleApprovePptx(item)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>
                                {actionKey === `pptx-${item.id}`
                                  ? 'جاري البدء...'
                                  : 'موافقة وتوليد PPTX'}
                              </span>
                            </button>
                          )}

                          {item.status === 'FAILED' && (
                            <button
                              type="button"
                              disabled={actionKey === `pptx-${item.id}`}
                              onClick={() => void handleRetryPptx(item)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>إعادة التوليد</span>
                            </button>
                          )}

                          {item.status === 'COMPLETED' && (
                            <button
                              type="button"
                              disabled={actionKey === `dl-pptx-${item.id}`}
                              onClick={() => void handleDownloadAdminPptx(item)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              {actionKey === `dl-pptx-${item.id}` ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Download className="w-3.5 h-3.5" />
                              )}
                              <span>تحميل PPTX</span>
                            </button>
                          )}

                          {item.status !== 'GENERATING' && (
                            <button
                              type="button"
                              disabled={actionKey === `upload-pptx-${item.id}`}
                              onClick={() => triggerManualPptxPicker(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold text-[#c084fc] bg-[#a855f7]/12 border border-[#a855f7]/30 hover:bg-[#a855f7]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              {actionKey === `upload-pptx-${item.id}` ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <FileUp className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {item.status === 'COMPLETED' ? 'استبدال PPTX' : 'رفع PPTX يدوي'}
                              </span>
                            </button>
                          )}

                          {item.status === 'PENDING_PAYMENT_REVIEW' && (
                            <button
                              type="button"
                              disabled={actionKey === `pptx-${item.id}`}
                              onClick={() => {
                                setRejectModalTarget({ kind: 'pptx', item });
                                setRejectReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#fda4af] bg-[#f43f5e]/12 border border-[#f43f5e]/30 hover:bg-[#f43f5e]/20 rounded-lg cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>رفض</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Cloud Firestore Saved Snapshot View (True limit(25) cursor pagination + Live getCountFromServer counters) */}
          {adminView === 'CLOUD' && cloudRecords && (
            <section className="space-y-5">
              {/* Live Firestore getCountFromServer Counters */}
              <div className="bg-[#111a24] border border-[#00e5a3]/25 rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[#f0f4f8]">
                      العدادات السحابية المباشرة من خادم Firestore (getCountFromServer)
                    </div>
                    <p className="text-[11px] text-[#94a3b8] mt-0.5">
                      يتم احتساب جميع الإجماليات مباشرة من الخادم السحابي دون تحميل آلاف المستندات أو استهلاك ذاكرة المتصفح.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={cloudCountersLoading}
                    onClick={() => void refreshCloudCounters(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${cloudCountersLoading ? 'animate-spin' : ''}`} />
                    <span>{cloudCountersLoading ? 'جاري التحديث...' : 'تحديث العدادات'}</span>
                  </button>
                </div>

                {cloudCounters && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2.5 text-center">
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">إجمالي العملاء</div>
                      <div className="text-base font-extrabold text-[#38bdf8] tabular-nums mt-0.5">
                        {cloudCounters.clientsCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">إجمالي الطلبات</div>
                      <div className="text-base font-extrabold text-white tabular-nums mt-0.5">
                        {cloudCounters.totalOrdersCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">مادة واحدة</div>
                      <div className="text-base font-extrabold text-[#cbd5e1] tabular-nums mt-0.5">
                        {cloudCounters.singleSubjectCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">باكدج 4 مواد</div>
                      <div className="text-base font-extrabold text-[#cbd5e1] tabular-nums mt-0.5">
                        {cloudCounters.package4Count.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">عروض PPTX</div>
                      <div className="text-base font-extrabold text-[#38bdf8] tabular-nums mt-0.5">
                        {(cloudCounters.pptxCount || 0).toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">بانتظار الدفع</div>
                      <div className="text-base font-extrabold text-[#f59e0b] tabular-nums mt-0.5">
                        {cloudCounters.pendingCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">جاري التوليد</div>
                      <div className="text-base font-extrabold text-[#c084fc] tabular-nums mt-0.5">
                        {cloudCounters.generatingCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">مكتمل</div>
                      <div className="text-base font-extrabold text-[#00e5a3] tabular-nums mt-0.5">
                        {cloudCounters.completedCount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[#162230] border border-white/10">
                      <div className="text-[10px] text-[#94a3b8]">مكتبة الأبحاث</div>
                      <div className="text-base font-extrabold text-[#38bdf8] tabular-nums mt-0.5">
                        {cloudCounters.papersCount.toLocaleString('en-US')}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-[#102424] border border-[#00e5a3]/25 rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#f0f4f8]">
                      الترحيل الشامل والاستعادة الآمنة (Firestore + Firebase Storage)
                    </div>
                    <p className="text-xs text-[#cbd5e1] leading-relaxed">
                      يرفع جميع العملاء والطلبات والأبحاث وصور الوصولات وملفات الـ PDF إلى السحابة دفعة تلو الأخرى دون فقدان أي سجل أو استهلاك الحصة، كما يعرض أحدث {CLOUD_PAGE_SIZE} سجل في كل صفحة.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {fullMigrationState?.running ? (
                      <button
                        type="button"
                        onClick={handleStopFullCloudMigration}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#f59e0b] hover:bg-[#fbbf24] rounded-lg transition-colors cursor-pointer"
                      >
                        <Pause className="w-4 h-4" />
                        <span>إيقاف الترحيل مؤقتاً</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={cloudBusy}
                        onClick={() => void handleStartFullCloudMigration()}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#38bdf8] hover:bg-[#7dd3fc] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                      >
                        <CloudUpload className="w-4 h-4" />
                        <span>ترحيل شامل لكل البيانات والملفات</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        cloudBusy ||
                        missingPdfRebuildBusy ||
                        Boolean(fullMigrationState?.running)
                      }
                      onClick={() => void handleRebuildAndUploadMissingCloudPdfs()}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-[#f0f4f8] bg-[#6366f1]/25 hover:bg-[#6366f1]/40 border border-[#818cf8]/45 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                    >
                      {missingPdfRebuildBusy ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <FileCheck2 className="w-4 h-4 text-[#a5b4fc]" />
                      )}
                      <span>
                        {missingPdfRebuildBusy
                          ? 'جاري الرفع وإعادة البناء...'
                          : 'رفع وإعادة بناء ملفات PDF المفقودة في Firebase Storage'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={cloudBusy || readOnlySyncBusy || fullMigrationState?.running}
                      onClick={() => void handleRestoreFromCloudToServer()}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      <span>
                        {cloudBusy ? 'جاري الاستعادة الكاملة...' : 'استعادة كافة السجلات والملفات إلى المنصة'}
                      </span>
                    </button>
                  </div>
                </div>

                {fullMigrationState && (
                  <div className="p-3 rounded-lg bg-[#0b1118]/75 border border-[#38bdf8]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 font-bold text-[#38bdf8]">
                      {fullMigrationState.running && (
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      )}
                      <span>{fullMigrationState.phase}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#cbd5e1] tabular-nums">
                      <span>عملاء: {fullMigrationState.clientsDone}</span>
                      <span>طلبات: {fullMigrationState.ordersDone}</span>
                      <span>أبحاث: {fullMigrationState.papersDone}</span>
                      <span>وصولات: {fullMigrationState.receiptsDone}</span>
                      <span>PDF: {fullMigrationState.pdfsDone}</span>
                      <span>PPTX: {fullMigrationState.pptxDone}</span>
                      <span className="text-[#94a3b8]">{fullMigrationState.remainingEstimate}</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-white/12 bg-[#162230] flex flex-wrap items-center justify-between gap-3">
                  <div className="font-bold text-sm text-[#f0f4f8]">
                    العملاء المحفوظون في السحابة ({totalCloudClientsCount.toLocaleString('en-US')})
                    <span className="text-xs font-normal text-[#94a3b8] mr-2">
                      · عرض {cloudClientsList.length} سجل بالصفحة (بحد أقصى {CLOUD_PAGE_SIZE})
                    </span>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSearchCloudClients();
                    }}
                    className="flex items-center gap-1.5 w-full sm:w-auto"
                  >
                    <input
                      type="search"
                      value={cloudClientSearch}
                      onChange={(e) => setCloudClientSearch(e.target.value)}
                      placeholder="بحث بالهاتف أو الاسم أو المعرف..."
                      className="w-full sm:w-56 px-3 py-1.5 text-xs bg-[#0b1118] text-white placeholder:text-slate-500 border border-white/12 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                    />
                    <button
                      type="submit"
                      disabled={cloudClientsLoading}
                      className="px-3 py-1.5 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                    >
                      بحث
                    </button>
                    {cloudClientSearch && (
                      <button
                        type="button"
                        onClick={() => {
                          setCloudClientSearch('');
                          void handleSearchCloudClients('');
                        }}
                        className="px-2.5 py-1.5 text-xs text-[#cbd5e1] border border-white/12 hover:bg-white/10 rounded-lg cursor-pointer"
                      >
                        مسح
                      </button>
                    )}
                  </form>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-white/[0.03] border-b border-white/12 text-[#94a3b8]">
                      <tr>
                        <th className="py-2.5 px-4 font-bold">الاسم</th>
                        <th className="py-2.5 px-4 font-bold">الهاتف</th>
                        <th className="py-2.5 px-4 font-bold">الدور</th>
                        <th className="py-2.5 px-4 font-bold">تاريخ التسجيل</th>
                        <th className="py-2.5 px-4 font-bold">الطلبات / المدفوع</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {cloudClientsList.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-[#94a3b8]">
                            لا توجد سجلات عملاء مطابقة في السحابة.
                          </td>
                        </tr>
                      ) : (
                        cloudClientsList.map((c) => (
                          <tr key={c.clientId} className="hover:bg-white/[0.02]">
                            <td className="py-2.5 px-4 font-semibold text-[#f0f4f8]">{c.fullName}</td>
                            <td dir="ltr" className="py-2.5 px-4 text-right font-mono-code tabular-nums text-[#cbd5e1]">{c.phone}</td>
                            <td className="py-2.5 px-4 text-[#94a3b8]">{c.role === 'ADMIN' ? 'أدمن' : 'عميل'}</td>
                            <td className="py-2.5 px-4 font-mono-code tabular-nums text-[11px] text-[#94a3b8]">
                              {c.registeredAt.slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="py-2.5 px-4 tabular-nums text-xs text-[#cbd5e1]">
                              {c.singleRequestsCount} فردي · {c.packagesCount} باكدج · <span className="text-[#00e5a3] font-bold">{c.totalPaidEgp} ج.م</span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {!cloudClientSearch.trim() && (totalCloudClientPages > 1 || cloudClientsPageIndex > 0 || cloudClientsHasMore) && (
                  <div className="px-4 py-3 border-t border-white/12 bg-[#162230]/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="text-[#94a3b8] tabular-nums">
                      صفحة {cloudClientsPageIndex + 1} من {totalCloudClientPages} ({totalCloudClientsCount.toLocaleString('en-US')} عميل — 25 لكل صفحة)
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={cloudClientsPageIndex <= 0 || cloudClientsLoading}
                        onClick={() => void handleCloudClientsPageChange('prev')}
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        {cloudClientsLoading ? '...' : 'السابق'}
                      </button>
                      <button
                        type="button"
                        disabled={!cloudClientsHasMore || cloudClientsLoading}
                        onClick={() => void handleCloudClientsPageChange('next')}
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        {cloudClientsLoading ? '...' : 'التالي'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-white/12 bg-[#162230] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="font-bold text-sm text-[#f0f4f8]">
                    الطلبات المحفوظة في السحابة ({totalCloudOrdersCount.toLocaleString('en-US')})
                    <span className="text-xs font-normal text-[#94a3b8] mr-2">
                      · عرض {cloudOrdersList.length} سجل بالصفحة (بحد أقصى {CLOUD_PAGE_SIZE})
                    </span>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleFilterCloudOrders();
                    }}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <select
                      value={cloudOrderKindFilter}
                      onChange={(e) => {
                        const kind = e.target.value as 'ALL' | 'SINGLE' | 'PACKAGE' | 'PPTX';
                        setCloudOrderKindFilter(kind);
                        void handleFilterCloudOrders({ kind });
                      }}
                      className="px-2.5 py-1.5 text-xs bg-[#0b1118] text-white border border-white/12 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                    >
                      <option value="ALL">كل الأنواع</option>
                      <option value="SINGLE">مادة واحدة</option>
                      <option value="PACKAGE">باكدج 4 مواد</option>
                      <option value="PPTX">باوربوينت (PPTX)</option>
                    </select>
                    <select
                      value={cloudOrderStatusFilter}
                      onChange={(e) => {
                        const status = e.target.value;
                        setCloudOrderStatusFilter(status);
                        void handleFilterCloudOrders({ status });
                      }}
                      className="px-2.5 py-1.5 text-xs bg-[#0b1118] text-white border border-white/12 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                    >
                      <option value="ALL">كل الحالات</option>
                      <option value="PENDING_PAYMENT_REVIEW">بانتظار مراجعة الدفع</option>
                      <option value="GENERATING">جاري التوليد</option>
                      <option value="COMPLETED">مكتمل</option>
                      <option value="REJECTED">مرفوض</option>
                      <option value="FAILED">تعذر التوليد</option>
                    </select>
                    <input
                      type="search"
                      value={cloudOrderSearch}
                      onChange={(e) => setCloudOrderSearch(e.target.value)}
                      placeholder="بحث بالمرجع أو الهاتف أو الطالب..."
                      className="w-full sm:w-52 px-3 py-1.5 text-xs bg-[#0b1118] text-white placeholder:text-slate-500 border border-white/12 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                    />
                    <button
                      type="submit"
                      disabled={cloudOrdersLoading}
                      className="px-3 py-1.5 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                    >
                      بحث
                    </button>
                    {(cloudOrderSearch || cloudOrderStatusFilter !== 'ALL' || cloudOrderKindFilter !== 'ALL') && (
                      <button
                        type="button"
                        onClick={() => {
                          setCloudOrderSearch('');
                          setCloudOrderStatusFilter('ALL');
                          setCloudOrderKindFilter('ALL');
                          void handleFilterCloudOrders({ q: '', status: 'ALL', kind: 'ALL' });
                        }}
                        className="px-2.5 py-1.5 text-xs text-[#cbd5e1] border border-white/12 hover:bg-white/10 rounded-lg cursor-pointer"
                      >
                        مسح
                      </button>
                    )}
                  </form>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-xs">
                    <thead className="bg-white/[0.03] border-b border-white/12 text-[#94a3b8]">
                      <tr>
                        <th className="py-2.5 px-4 font-bold">المرجع</th>
                        <th className="py-2.5 px-4 font-bold">الطالب والهاتف</th>
                        <th className="py-2.5 px-4 font-bold">المادة والعنوان</th>
                        <th className="py-2.5 px-4 font-bold">المبلغ</th>
                        <th className="py-2.5 px-4 font-bold">الحالة</th>
                        <th className="py-2.5 px-4 font-bold">الوصل والبحث السحابي</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {cloudOrdersList.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-[#94a3b8]">
                            لا توجد طلبات مطابقة للتصفية السحابية الحالية.
                          </td>
                        </tr>
                      ) : (
                        cloudOrdersList.map((o) => (
                          <tr key={o.orderId} className="hover:bg-white/[0.02]">
                            <td className="py-2.5 px-4 font-bold font-mono-code tabular-nums text-[#38bdf8]">{o.referenceCode}</td>
                            <td className="py-2.5 px-4">
                              <div className="font-semibold text-[#f0f4f8]">{o.studentName}</div>
                              <div dir="ltr" className="text-[11px] text-[#94a3b8] font-mono-code text-right tabular-nums">{o.ownerPhone}</div>
                            </td>
                            <td className="py-2.5 px-4">
                              <div className="font-semibold text-[#00e5a3]">{o.subject}</div>
                              <div className="text-xs text-[#94a3b8] line-clamp-1">{o.researchTitle}</div>
                            </td>
                            <td className="py-2.5 px-4 tabular-nums font-semibold text-[#f0f4f8]">{o.paymentAmountEgp} ج.م</td>
                            <td className="py-2.5 px-4">
                              <AdminStatusLabel status={o.status as RequestStatus} />
                            </td>
                            <td className="py-2.5 px-4">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleOpenProof({ kind: 'cloud', item: o })
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 rounded whitespace-nowrap cursor-pointer"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>{o.receiptUrl ? 'عرض الوصل' : 'الوصل'}</span>
                                </button>
                                {o.senderPhone && (
                                  <span className="text-[11px] text-[#cbd5e1] select-text whitespace-nowrap">
                                    الرقم المحوّل منه:{' '}
                                    <span dir="ltr" className="font-mono-code tabular-nums text-[#f0f4f8] select-all">
                                      {o.senderPhone}
                                    </span>
                                  </span>
                                )}

                                {(o.status === 'PENDING_PAYMENT_REVIEW' ||
                                  o.status === 'FAILED' ||
                                  o.status === 'REJECTED') && (
                                  <button
                                    type="button"
                                    disabled={actionKey === `cloud-approve-${o.orderId}`}
                                    onClick={() =>
                                      o.orderKind === 'PPTX'
                                        ? void handleApproveCloudOrder(o)
                                        : openModelPicker({ kind: 'cloud', item: o })
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
                                  >
                                    {actionKey === `cloud-approve-${o.orderId}` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Play className="w-3 h-3" />
                                    )}
                                    <span>
                                      {actionKey === `cloud-approve-${o.orderId}`
                                        ? 'جاري البدء...'
                                        : o.orderKind === 'PPTX'
                                          ? 'قبول وتوليد PPTX'
                                          : 'قبول وتوليد البحث'}
                                    </span>
                                  </button>
                                )}

                                {o.status === 'COMPLETED' && o.orderKind === 'SINGLE' && (
                                  <button
                                    type="button"
                                    disabled={actionKey === `cloud-pdf-${o.orderId}`}
                                    onClick={() => void handleDownloadCloudOrderPdf(o)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
                                  >
                                    {actionKey === `cloud-pdf-${o.orderId}` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Download className="w-3 h-3" />
                                    )}
                                    <span>
                                      {actionKey === `cloud-pdf-${o.orderId}`
                                        ? 'جاري...'
                                        : o.pdfUrl
                                          ? 'تحميل PDF السحابي'
                                          : 'تحميل PDF'}
                                    </span>
                                  </button>
                                )}

                                {o.status === 'COMPLETED' && o.orderKind === 'PPTX' && (
                                  <button
                                    type="button"
                                    disabled={actionKey === `cloud-pptx-${o.orderId}`}
                                    onClick={() => void handleDownloadCloudOrderPptx(o)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded cursor-pointer whitespace-nowrap"
                                  >
                                    {actionKey === `cloud-pptx-${o.orderId}` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Presentation className="w-3 h-3" />
                                    )}
                                    <span>
                                      {actionKey === `cloud-pptx-${o.orderId}`
                                        ? 'جاري...'
                                        : o.pptxUrl
                                          ? 'تحميل PPTX السحابي'
                                          : 'تحميل PPTX'}
                                    </span>
                                  </button>
                                )}

                                {o.status === 'COMPLETED' && o.orderKind === 'PACKAGE' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSearchQuery(o.referenceCode);
                                      setAdminView('ORDERS');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded cursor-pointer whitespace-nowrap"
                                  >
                                    <Layers className="w-3 h-3" />
                                    <span>أبحاث الباكدج</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {!cloudOrderSearch.trim() && (totalCloudOrderPages > 1 || cloudOrdersPageIndex > 0 || cloudOrdersHasMore) && (
                  <div className="px-4 py-3 border-t border-white/12 bg-[#162230]/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="text-[#94a3b8] tabular-nums">
                      صفحة {cloudOrdersPageIndex + 1} من {totalCloudOrderPages} ({totalCloudOrdersCount.toLocaleString('en-US')} طلب — 25 لكل صفحة)
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={cloudOrdersPageIndex <= 0 || cloudOrdersLoading}
                        onClick={() => void handleCloudOrdersPageChange('prev')}
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        {cloudOrdersLoading ? '...' : 'السابق'}
                      </button>
                      <button
                        type="button"
                        disabled={!cloudOrdersHasMore || cloudOrdersLoading}
                        onClick={() => void handleCloudOrdersPageChange('next')}
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        {cloudOrdersLoading ? '...' : 'التالي'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* 4-Subject Packages Section */}
          {showPackages && packages.length > 0 && (
            <section className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm sm:text-base font-bold text-[#f0f4f8] flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#00e5a3]" />
                  <span>طلبات باكدج الـ 4 مواد ({totalFilteredPackages.toLocaleString('en-US')})</span>
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3.5">
                {packages.map((pkg) => {
                  const statusTopBorder =
                    pkg.status === 'COMPLETED'
                      ? 'border-t-[#00e5a3]'
                      : pkg.status === 'GENERATING'
                        ? 'border-t-[#a855f7]'
                        : pkg.status === 'PENDING_PAYMENT_REVIEW'
                          ? 'border-t-[#f59e0b]'
                          : 'border-t-[#f43f5e]';

                  return (
                    <div
                      key={pkg.id}
                      className={`bg-[#111a24] border border-white/12 border-t-[3px] ${statusTopBorder} rounded-xl p-4 flex flex-col justify-between gap-3.5`}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-0.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                                {pkg.packageCode}
                              </span>
                              <span className="text-[#64748b]" aria-hidden="true">·</span>
                              <span className="text-[#94a3b8] tabular-nums">
                                {pkg.paymentAmountEgp} ج.م
                              </span>
                              {pkg.promoCode && (
                                <span className="px-1.5 py-0.5 rounded bg-[#00e5a3]/10 border border-[#00e5a3]/25 text-[#00e5a3] font-mono-code text-[10px] font-bold">
                                  {pkg.promoCode}
                                </span>
                              )}
                              {pkg.formFillMode === 'BLANK_PRINT' && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#38bdf8]/12 border border-[#38bdf8]/25 text-[#7dd3fc] text-[10px] font-bold">
                                  <Printer className="w-2.5 h-2.5" />
                                  <span>استمارات فارغة للطباعة</span>
                                </span>
                              )}
                              {pkg.includePptx && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#a855f7]/12 border border-[#a855f7]/30 text-[#d8b4fe] text-[10px] font-bold">
                                  <Presentation className="w-2.5 h-2.5" />
                                  <span>+ باوربوينت التخصص ({pkg.pptxSlideCount || 11} شريحة)</span>
                                </span>
                              )}
                            </div>

                            <div className="font-bold text-[#f0f4f8] text-sm truncate">
                              {pkg.studentName}
                            </div>
                          </div>

                          <div className="shrink-0">
                            <AdminStatusLabel status={pkg.status} />
                          </div>
                        </div>

                        <div className="text-[11px] text-[#94a3b8] space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[#cbd5e1]">{pkg.trackLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>المادة الرابعة: <strong className="text-[#f0f4f8]">{pkg.fourthSubject}</strong></span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span dir="ltr" className="font-mono-code tabular-nums text-[#cbd5e1]">
                              {pkg.ownerPhone || '—'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {pkg.paymentMethod === 'VODAFONE_CASH' ? 'فودافون كاش' : 'إنستا باي'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {pkg.participationMode === 'INDIVIDUAL'
                                ? 'فردي (1 طالب)'
                                : `جماعي (${pkg.participants.length} طلاب)`}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#64748b] truncate">
                            {pkg.schoolName} — {pkg.educationalAdmin}
                          </div>
                        </div>

                        <ReceiptVerificationBadge
                          status={pkg.receiptVerificationStatus}
                          summary={pkg.receiptVerificationSummary}
                          txId={pkg.receiptTxId}
                        />

                        {pkg.status === 'REJECTED' && pkg.rejectionReason && (
                          <div className="p-2.5 rounded-lg bg-[#f43f5e]/12 border border-[#f43f5e]/30 text-[11px] text-[#fda4af]">
                            {pkg.rejectionReason}
                          </div>
                        )}

                        {/* 4 Child Subject Compact Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2.5 border-t border-white/10">
                          {pkg.researches.map((child) => (
                            <div
                              key={child.id}
                              className="p-2.5 rounded-lg bg-[#162230] border border-white/8 flex flex-col justify-between gap-2"
                            >
                              <div className="space-y-1">
                                <div className="flex items-center justify-between gap-1 text-[10px]">
                                  <span className="font-bold text-[#00e5a3] truncate">
                                    {child.subject}
                                  </span>
                                  <span className="font-mono-code text-[#64748b] tabular-nums shrink-0">
                                    {child.referenceCode}
                                  </span>
                                </div>
                                <div className="text-[11px] font-semibold text-[#f0f4f8] line-clamp-2 leading-snug">
                                  {child.researchTitle}
                                </div>
                                <div className="pt-0.5 flex flex-wrap items-center justify-between gap-1">
                                  <AdminStatusLabel status={child.status} />
                                  {child.status === 'COMPLETED' && (
                                    <span className="text-[10px] text-[#94a3b8] tabular-nums">
                                      {child.wordCount > 0
                                        ? `${child.wordCount.toLocaleString('ar-EG')} ك · `
                                        : ''}
                                      {child.pageCount} ص
                                    </span>
                                  )}
                                </div>
                                <AdminResearchUsageBadge
                                  item={child}
                                  pricing={{
                                    usdToEgpRate,
                                    flash38InputUsdPer1M,
                                    flash38OutputUsdPer1M,
                                  }}
                                  compact
                                />
                                {child.status === 'GENERATING' && (
                                  <LiveStreamPreview
                                    token={token}
                                    requestId={child.id}
                                    status={child.status}
                                    initialPreview={child.streamPreview}
                                    batchProgress={child.batchProgress}
                                    compact
                                    onFinished={() => void loadRequests()}
                                  />
                                )}
                                <AdminErrorTelemetryBox item={child} compact />
                              </div>

                              <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-white/8">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDetailsReq({
                                      ...child,
                                      ownerPhone: child.ownerPhone || pkg.ownerPhone,
                                      trackLabel: child.trackLabel || pkg.trackLabel,
                                    })
                                  }
                                  className="px-2 py-1 text-[10px] font-semibold text-[#cbd5e1] bg-[#0b1118]/70 border border-white/12 hover:bg-white/10 rounded cursor-pointer"
                                >
                                  الأسئلة
                                </button>

                                {child.status === 'COMPLETED' && (
                                  <button
                                    type="button"
                                    disabled={actionKey === `dl-pdf-${child.id}`}
                                    onClick={() => void handleDownloadPdf(child)}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/25 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded cursor-pointer"
                                  >
                                    {actionKey === `dl-pdf-${child.id}` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Download className="w-3 h-3" />
                                    )}
                                    <span>{actionKey === `dl-pdf-${child.id}` ? 'جاري...' : 'PDF'}</span>
                                  </button>
                                )}

                                {child.status === 'FAILED' &&
                                  ((child.batchProgress?.completedBatches?.length ?? 0) > 0 ||
                                    (child.errorTelemetry?.batchIndex ?? 0) > 1) && (
                                    <button
                                      type="button"
                                      disabled={
                                        actionKey === `single-${child.id}` ||
                                        actionKey === `upload-pdf-${child.id}`
                                      }
                                      onClick={() =>
                                        openModelPicker({
                                          kind: 'single',
                                          item: child,
                                          regenerate: false,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded cursor-pointer"
                                    >
                                      <Play className="w-3 h-3" />
                                      <span>استكمال المتبقي</span>
                                    </button>
                                  )}

                                {(child.status === 'FAILED' || child.status === 'COMPLETED') && (
                                  <button
                                    type="button"
                                    disabled={
                                      actionKey === `single-${child.id}` ||
                                      actionKey === `upload-pdf-${child.id}`
                                    }
                                    onClick={() =>
                                      openModelPicker({
                                        kind: 'single',
                                        item: child,
                                        regenerate: true,
                                      })
                                    }
                                    className={
                                      child.status === 'COMPLETED'
                                        ? 'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded cursor-pointer'
                                        : (child.batchProgress?.completedBatches?.length ?? 0) > 0 ||
                                            (child.errorTelemetry?.batchIndex ?? 0) > 1
                                          ? 'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#fbbf24] bg-[#f59e0b]/12 border border-[#f59e0b]/35 hover:bg-[#f59e0b]/20 disabled:opacity-60 rounded cursor-pointer'
                                          : 'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded cursor-pointer'
                                    }
                                  >
                                    <RefreshCw className="w-3 h-3" />
                                    <span>
                                      {child.status === 'COMPLETED'
                                        ? 'إعادة التوليد'
                                        : (child.batchProgress?.completedBatches?.length ?? 0) > 0 ||
                                            (child.errorTelemetry?.batchIndex ?? 0) > 1
                                          ? 'من الصفر'
                                          : 'إعادة التوليد'}
                                    </span>
                                  </button>
                                )}

                                {child.status !== 'GENERATING' && (
                                  <button
                                    type="button"
                                    disabled={
                                      actionKey === `upload-pdf-${child.id}` ||
                                      actionKey === `single-${child.id}`
                                    }
                                    onClick={() => triggerManualPdfPicker(child)}
                                    className={
                                      child.status === 'COMPLETED' && child.hasPdfAvailable !== false
                                        ? 'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-[#94a3b8] bg-[#0b1118]/70 border border-white/12 hover:text-[#f0f4f8] hover:bg-white/10 disabled:opacity-60 rounded cursor-pointer'
                                        : 'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-bold text-[#c084fc] bg-[#a855f7]/12 border border-[#a855f7]/30 hover:bg-[#a855f7]/20 disabled:opacity-60 rounded cursor-pointer'
                                    }
                                  >
                                    {actionKey === `upload-pdf-${child.id}` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <FileUp className="w-3 h-3" />
                                    )}
                                    <span>
                                      {actionKey === `upload-pdf-${child.id}`
                                        ? 'رفع...'
                                        : child.status === 'COMPLETED' &&
                                            child.hasPdfAvailable !== false
                                          ? 'استبدال'
                                          : 'رفع PDF'}
                                    </span>
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="text-[11px] text-[#cbd5e1] select-text">
                        الرقم المحوّل منه:{' '}
                        <span dir="ltr" className="font-mono-code tabular-nums text-[#f0f4f8] select-all">
                          {pkg.senderPhone || 'غير مسجل'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-white/10">
                        <button
                          type="button"
                          onClick={() =>
                            void handleOpenProof({ kind: 'package', item: pkg })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>معاينة الإيصال</span>
                        </button>

                        {(pkg.status === 'PENDING_PAYMENT_REVIEW' ||
                          pkg.status === 'FAILED' ||
                          pkg.status === 'REJECTED') && (
                          <button
                            type="button"
                            disabled={actionKey === `pkg-${pkg.id}`}
                            onClick={() =>
                              openModelPicker({
                                kind: 'package',
                                item: pkg,
                                regenerate: false,
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                            <span>
                              {actionKey === `pkg-${pkg.id}`
                                ? 'جاري البدء...'
                                : pkg.status === 'FAILED'
                                  ? 'استكمال توليد المتبقي'
                                  : 'موافقة وتوليد الـ 4 أبحاث'}
                            </span>
                          </button>
                        )}

                        {pkg.status === 'COMPLETED' && (
                          <button
                            type="button"
                            disabled={actionKey === `pkg-${pkg.id}`}
                            onClick={() =>
                              openModelPicker({
                                kind: 'package',
                                item: pkg,
                                regenerate: true,
                              })
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-bold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>
                              {actionKey === `pkg-${pkg.id}`
                                ? 'جاري البدء...'
                                : 'إعادة توليد الباكدج'}
                            </span>
                          </button>
                        )}

                        {pkg.status === 'PENDING_PAYMENT_REVIEW' && (
                          <button
                            type="button"
                            disabled={actionKey === `pkg-${pkg.id}`}
                            onClick={() => {
                              setRejectModalTarget({ kind: 'package', item: pkg });
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#fda4af] bg-[#f43f5e]/12 border border-[#f43f5e]/30 hover:bg-[#f43f5e]/20 rounded-lg cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>رفض الباكدج</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {totalPackagePages > 1 && (
                <div className="px-4 py-3 rounded-xl border border-white/12 bg-[#111a24] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="text-[#94a3b8] tabular-nums">
                    عرض {(safePackagesPage - 1) * PACKAGES_PAGE_SIZE + 1}–
                    {Math.min(safePackagesPage * PACKAGES_PAGE_SIZE, totalFilteredPackages)} من أصل{' '}
                    {totalFilteredPackages.toLocaleString('en-US')} باكدج (صفحة {safePackagesPage} من{' '}
                    {totalPackagePages})
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safePackagesPage <= 1}
                      onClick={() => setPackagesPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                    >
                      السابق
                    </button>
                    <button
                      type="button"
                      disabled={safePackagesPage >= totalPackagePages}
                      onClick={() =>
                        setPackagesPage((p) => Math.min(totalPackagePages, p + 1))
                      }
                      className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                    >
                      التالي
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Single Requests Table */}
          {showSingles && (
            <section className="space-y-3">
              <h2 className="font-display text-sm sm:text-base font-bold text-[#f0f4f8]">
                طلبات المادة الواحدة ({totalFilteredSingles.toLocaleString('en-US')})
              </h2>

              <div className="bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
                {loading ? (
                  <div className="p-8 text-center text-sm text-[#94a3b8]">
                    جاري تحميل الطلبات...
                  </div>
                ) : requests.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#94a3b8]">
                    لا توجد طلبات مادة واحدة مطابقة للتصفية الحالية.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-white/[0.03] border-b border-white/12 text-[#94a3b8] font-mono-code text-[11px]">
                        <tr>
                          <th className="py-3 px-4 font-bold whitespace-nowrap">المرجع</th>
                          <th className="py-3 px-4 font-bold">الطالب والهاتف</th>
                          <th className="py-3 px-4 font-bold">المادة وعنوان البحث</th>
                          <th className="py-3 px-4 font-bold whitespace-nowrap">المشاركة</th>
                          <th className="py-3 px-4 font-bold whitespace-nowrap">الدفع والإيصال</th>
                          <th className="py-3 px-4 font-bold whitespace-nowrap">الحالة والإحصائيات</th>
                          <th className="py-3 px-4 font-bold whitespace-nowrap">الإجراءات</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/8">
                        {requests.map((item) => (
                          <tr key={item.id} className="hover:bg-white/[0.02] align-top transition-colors">
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <div className="font-bold font-mono-code text-[#38bdf8] tabular-nums">
                                {item.referenceCode}
                              </div>
                              <div className="text-[11px] font-mono-code text-[#64748b] tabular-nums mt-0.5">
                                #{item.id}
                              </div>
                            </td>

                            <td className="py-3.5 px-3 sm:px-4 min-w-[160px]">
                              <div className="font-semibold text-[#f0f4f8]">
                                {item.studentName}
                              </div>
                              <div
                                dir="ltr"
                                className="text-[11px] font-mono-code text-[#cbd5e1] tabular-nums text-right mt-0.5"
                              >
                                {item.ownerPhone || '—'}
                              </div>
                              <div className="text-[11px] text-[#94a3b8] mt-1">
                                {item.schoolName} · {item.educationalAdmin}
                              </div>
                              <div className="text-[10px] font-mono-code text-[#64748b] tabular-nums mt-0.5">
                                {item.createdAt.slice(0, 16).replace('T', ' ')}
                              </div>
                            </td>

                            <td className="py-3.5 px-3 sm:px-4 min-w-[180px] max-w-xs">
                              <div className="font-semibold text-[#00e5a3]">
                                {item.subject}
                              </div>
                              <div className="text-[#f0f4f8] line-clamp-2 mt-0.5">
                                {item.researchTitle}
                              </div>
                              <button
                                type="button"
                                onClick={() => setDetailsReq(item)}
                                className="text-[11px] font-semibold text-[#38bdf8] hover:text-[#7dd3fc] underline mt-1 cursor-pointer"
                              >
                                عرض الأسئلة الخمسة والمشاركين
                              </button>
                            </td>

                            <td className="py-3.5 px-3 sm:px-4 whitespace-nowrap space-y-1">
                              <div className="font-semibold text-[#cbd5e1]">
                                {item.participationMode === 'INDIVIDUAL'
                                  ? 'فردي (1 طالب)'
                                  : `جماعي (${item.participants.length} طلاب)`}
                              </div>
                              {item.formFillMode === 'BLANK_PRINT' && (
                                <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#38bdf8]/12 border border-[#38bdf8]/25 text-[#7dd3fc] text-[10px] font-bold">
                                  <Printer className="w-2.5 h-2.5" />
                                  <span>استمارة فارغة</span>
                                </div>
                              )}
                              {item.includePptx && (
                                <div className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#a855f7]/12 border border-[#a855f7]/30 text-[#d8b4fe] text-[10px] font-bold">
                                  <Presentation className="w-2.5 h-2.5" />
                                  <span>+ باوربوينت ({item.pptxSlideCount || 11})</span>
                                </div>
                              )}
                            </td>

                            <td className="py-3.5 px-3 sm:px-4 space-y-1.5 min-w-[200px]">
                              <div className="text-[11px] text-[#cbd5e1] tabular-nums whitespace-nowrap">
                                {item.paymentMethod === 'VODAFONE_CASH'
                                  ? 'فودافون كاش'
                                  : 'إنستا باي'}{' '}
                                · <span className="font-bold text-[#f0f4f8]">{item.paymentAmountEgp} ج.م</span>
                              </div>
                              <div className="text-[11px] text-[#cbd5e1] select-text whitespace-nowrap">
                                الرقم المحوّل منه:{' '}
                                <span dir="ltr" className="font-mono-code tabular-nums text-[#f0f4f8] select-all">
                                  {item.senderPhone || 'غير مسجل'}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleOpenProof({ kind: 'single', item })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>معاينة الإيصال</span>
                              </button>
                              <ReceiptVerificationBadge
                                status={item.receiptVerificationStatus}
                                summary={item.receiptVerificationSummary}
                                txId={item.receiptTxId}
                              />
                            </td>

                            <td className="py-3.5 px-3 sm:px-4 space-y-1 min-w-[160px]">
                              <AdminStatusLabel status={item.status} />
                              {item.status === 'GENERATING' && (
                                <div className="max-w-[260px]">
                                  <LiveStreamPreview
                                    token={token}
                                    requestId={item.id}
                                    status={item.status}
                                    initialPreview={item.streamPreview}
                                    batchProgress={item.batchProgress}
                                    compact
                                    onFinished={() => void loadRequests()}
                                  />
                                </div>
                              )}
                              {item.status === 'COMPLETED' && (
                                <div className="text-[11px] text-[#94a3b8] tabular-nums">
                                  {item.wordCount > 0
                                    ? `${item.wordCount.toLocaleString('ar-EG')} كلمة · `
                                    : ''}
                                  {item.pageCount} صفحة
                                </div>
                              )}
                              <AdminResearchUsageBadge
                                item={item}
                                pricing={{
                                  usdToEgpRate,
                                  flash38InputUsdPer1M,
                                  flash38OutputUsdPer1M,
                                }}
                              />
                              <AdminErrorTelemetryBox item={item} />
                              {item.status === 'REJECTED' && item.rejectionReason && (
                                <div className="text-[11px] text-[#fda4af] max-w-[240px] leading-relaxed break-words">
                                  {item.rejectionReason}
                                </div>
                              )}
                            </td>

                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <div className="flex flex-col gap-1.5">
                                {(item.status === 'PENDING_PAYMENT_REVIEW' ||
                                  item.status === 'FAILED' ||
                                  item.status === 'REJECTED') && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {item.status === 'FAILED' &&
                                    ((item.batchProgress?.completedBatches?.length ?? 0) > 0 ||
                                      (item.errorTelemetry?.batchIndex ?? 0) > 1) ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={
                                            actionKey === `single-${item.id}` ||
                                            actionKey === `upload-pdf-${item.id}`
                                          }
                                          onClick={() =>
                                            openModelPicker({
                                              kind: 'single',
                                              item,
                                              regenerate: false,
                                            })
                                          }
                                          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                                        >
                                          <Play className="w-3.5 h-3.5" />
                                          <span>
                                            {actionKey === `single-${item.id}`
                                              ? 'جاري البدء...'
                                              : 'استكمال الدفعات المتبقية'}
                                          </span>
                                        </button>

                                        <button
                                          type="button"
                                          disabled={
                                            actionKey === `single-${item.id}` ||
                                            actionKey === `upload-pdf-${item.id}`
                                          }
                                          onClick={() =>
                                            openModelPicker({
                                              kind: 'single',
                                              item,
                                              regenerate: true,
                                            })
                                          }
                                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-[#fbbf24] bg-[#f59e0b]/12 border border-[#f59e0b]/35 hover:bg-[#f59e0b]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                                        >
                                          <RefreshCw className="w-3.5 h-3.5" />
                                          <span>إعادة من الصفر</span>
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={
                                          actionKey === `single-${item.id}` ||
                                          actionKey === `upload-pdf-${item.id}`
                                        }
                                        onClick={() =>
                                          openModelPicker({
                                            kind: 'single',
                                            item,
                                            regenerate: false,
                                          })
                                        }
                                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                                      >
                                        <Play className="w-3.5 h-3.5" />
                                        <span>
                                          {actionKey === `single-${item.id}`
                                            ? 'جاري البدء...'
                                            : item.status === 'FAILED'
                                              ? 'إعادة التوليد'
                                              : 'موافقة وتوليد البحث'}
                                        </span>
                                      </button>
                                    )}

                                    <button
                                      type="button"
                                      disabled={
                                        actionKey === `upload-pdf-${item.id}` ||
                                        actionKey === `single-${item.id}`
                                      }
                                      onClick={() => triggerManualPdfPicker(item)}
                                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#c084fc] bg-[#a855f7]/12 border border-[#a855f7]/30 hover:bg-[#a855f7]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                                    >
                                      {actionKey === `upload-pdf-${item.id}` ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <FileUp className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        {actionKey === `upload-pdf-${item.id}`
                                          ? 'جاري الرفع...'
                                          : 'رفع PDF وإكماله'}
                                      </span>
                                    </button>
                                  </div>
                                )}

                                {item.status === 'PENDING_PAYMENT_REVIEW' && (
                                  <button
                                    type="button"
                                    disabled={
                                      actionKey === `single-${item.id}` ||
                                      actionKey === `upload-pdf-${item.id}`
                                    }
                                    onClick={() => {
                                      setRejectModalTarget({ kind: 'single', item });
                                      setRejectReason('');
                                    }}
                                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-[#fda4af] bg-[#f43f5e]/12 border border-[#f43f5e]/30 hover:bg-[#f43f5e]/20 rounded-lg cursor-pointer"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>رفض الطلب</span>
                                  </button>
                                )}

                                {item.status === 'COMPLETED' && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={actionKey === `dl-pdf-${item.id}`}
                                      onClick={() => void handleDownloadPdf(item)}
                                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                                    >
                                      {actionKey === `dl-pdf-${item.id}` ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Download className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        {actionKey === `dl-pdf-${item.id}` ? 'جاري التجهيز...' : 'تحميل PDF'}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      disabled={
                                        actionKey === `single-${item.id}` ||
                                        actionKey === `upload-pdf-${item.id}`
                                      }
                                      onClick={() =>
                                        openModelPicker({
                                          kind: 'single',
                                          item,
                                          regenerate: true,
                                        })
                                      }
                                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded-lg cursor-pointer"
                                    >
                                      <RefreshCw className="w-3.5 h-3.5" />
                                      <span>
                                        {actionKey === `single-${item.id}`
                                          ? 'جاري البدء...'
                                          : 'إعادة التوليد'}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      disabled={actionKey === `upload-pdf-${item.id}`}
                                      onClick={() => triggerManualPdfPicker(item)}
                                      className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] disabled:opacity-60 rounded-lg cursor-pointer"
                                    >
                                      {actionKey === `upload-pdf-${item.id}` ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <FileUp className="w-3.5 h-3.5" />
                                      )}
                                      <span>
                                        {actionKey === `upload-pdf-${item.id}`
                                          ? 'جاري الرفع...'
                                          : item.hasPdfAvailable === false
                                            ? 'رفع PDF بديل'
                                            : 'استبدال PDF'}
                                      </span>
                                    </button>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {totalRequestPages > 1 && (
                  <div className="px-4 py-3 border-t border-white/12 bg-[#162230]/70 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="text-[#94a3b8] tabular-nums">
                      عرض {(safeRequestsPage - 1) * REQUESTS_PAGE_SIZE + 1}–
                      {Math.min(safeRequestsPage * REQUESTS_PAGE_SIZE, totalFilteredSingles)} من أصل{' '}
                      {totalFilteredSingles.toLocaleString('en-US')} طلب (صفحة {safeRequestsPage} من{' '}
                      {totalRequestPages})
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={safeRequestsPage <= 1}
                        onClick={() => setRequestsPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        السابق
                      </button>
                      <button
                        type="button"
                        disabled={safeRequestsPage >= totalRequestPages}
                        onClick={() =>
                          setRequestsPage((p) => Math.min(totalRequestPages, p + 1))
                        }
                        className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                      >
                        التالي
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </section>

      {/* Proof Modal (supports Image + PDF + Cloud receiptUrl for Single, Package & Cloud) */}
      {proofModal && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-white/15">
            <div className="px-5 py-4 border-b border-white/12 bg-[#162230] flex items-center justify-between gap-4">
              <div>
                <h3 className="font-bold text-[#f0f4f8] text-sm sm:text-base">
                  معاينة إثبات الدفع —{' '}
                  <span className="font-mono-code text-[#38bdf8]">
                    {proofModal.target.kind === 'package'
                      ? proofModal.target.item.packageCode
                      : proofModal.target.kind === 'pptx'
                        ? proofModal.target.item.pptxCode
                        : proofModal.target.item.referenceCode}
                  </span>
                </h3>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  {proofModal.target.item.studentName} ·{' '}
                  {proofModal.target.kind === 'cloud'
                    ? 'إيصال سحابي'
                    : proofModal.target.item.proofOriginalName}{' '}
                  ·{' '}
                  <span className="text-[#00e5a3] font-semibold">
                    {proofModal.target.item.paymentAmountEgp} ج.م
                  </span>
                  {proofModal.target.item.senderPhone && (
                    <>
                      {' · '}
                      <span className="text-[#cbd5e1] select-text">
                        الرقم المحوّل منه:{' '}
                        <span dir="ltr" className="font-mono-code tabular-nums text-[#f0f4f8] select-all">
                          {proofModal.target.item.senderPhone}
                        </span>
                      </span>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (proofModal.url.startsWith('blob:')) {
                    URL.revokeObjectURL(proofModal.url);
                  }
                  setProofModal(null);
                }}
                className="p-1.5 rounded-lg text-[#94a3b8] hover:text-[#f0f4f8] hover:bg-white/10 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-auto bg-[#0b1118] flex items-center justify-center">
              {proofModal.mimeType.includes('pdf') ? (
                <iframe
                  src={proofModal.url}
                  title="معاينة إيصال PDF"
                  className="w-full h-[68vh] rounded-lg border border-white/12 bg-white"
                />
              ) : (
                <img
                  src={proofModal.url}
                  alt="صورة إثبات الدفع"
                  className="max-h-[68vh] w-auto object-contain rounded-lg border border-white/10"
                />
              )}
            </div>

            <div className="px-5 py-3 border-t border-white/12 flex flex-wrap items-center justify-between gap-3 bg-[#162230]">
              <a
                href={proofModal.url}
                target="_blank"
                rel="noopener noreferrer"
                download={
                  proofModal.target.kind === 'cloud'
                    ? `${proofModal.target.item.referenceCode || 'receipt'}.jpg`
                    : proofModal.target.item.proofOriginalName
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 hover:bg-[#1e2d3d] rounded-lg"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تنزيل الإيصال</span>
              </a>

              {proofModal.target.item.status === 'PENDING_PAYMENT_REVIEW' && (
                <button
                  type="button"
                  onClick={() => {
                    const current = proofModal.target;
                    if (proofModal.url.startsWith('blob:')) {
                      URL.revokeObjectURL(proofModal.url);
                    }
                    setProofModal(null);
                    if (current.kind === 'package') {
                      openModelPicker({
                        kind: 'package',
                        item: current.item,
                        regenerate: false,
                      });
                    } else if (current.kind === 'pptx') {
                      void handleApprovePptx(current.item);
                    } else if (current.kind === 'cloud') {
                      openModelPicker({ kind: 'cloud', item: current.item });
                    } else {
                      openModelPicker({
                        kind: 'single',
                        item: current.item,
                        regenerate: false,
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {proofModal.target.kind === 'package' ||
                    (proofModal.target.kind === 'cloud' &&
                      proofModal.target.item.orderKind === 'PACKAGE')
                      ? 'موافقة وتوليد الـ 4 أبحاث الآن'
                      : proofModal.target.kind === 'pptx'
                        ? 'موافقة وتوليد الباوربوينت الآن'
                        : 'موافقة وتوليد البحث الآن'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectModalTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-md w-full p-6 space-y-4 border border-white/15">
            <h3 className="font-display font-bold text-[#f0f4f8] text-base">
              رفض{' '}
              {rejectModalTarget.kind === 'package'
                ? `الباكدج ${rejectModalTarget.item.packageCode}`
                : rejectModalTarget.kind === 'pptx'
                  ? `طلب الباوربوينت ${rejectModalTarget.item.pptxCode}`
                  : `الطلب ${rejectModalTarget.item.referenceCode}`}
            </h3>
            <div>
              <label
                htmlFor="reject-reason"
                className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
              >
                سبب الرفض (اختياري — يظهر للطالب)
              </label>
              <textarea
                id="reject-reason"
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="مثال: صورة التحويل غير واضحة أو لم يصل المبلغ..."
                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#f43f5e]"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={Boolean(actionKey)}
                onClick={() => void handleConfirmReject()}
                className="px-4 py-2 text-xs font-bold text-white bg-[#f43f5e] hover:bg-[#e11d48] disabled:opacity-60 rounded-lg cursor-pointer"
              >
                تأكيد الرفض
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Details Modal */}
      {detailsReq && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden border border-white/15">
            <div className="px-5 py-4 border-b border-white/12 bg-[#162230] flex items-center justify-between">
              <h3 className="font-bold text-[#f0f4f8] text-sm sm:text-base">
                تفاصيل البحث —{' '}
                <span className="font-mono-code text-[#38bdf8]">{detailsReq.referenceCode}</span>
              </h3>
              <button
                type="button"
                onClick={() => setDetailsReq(null)}
                className="p-1.5 rounded-lg text-[#94a3b8] hover:text-[#f0f4f8] hover:bg-white/10 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-auto space-y-5 text-sm">
              <div className="p-3.5 rounded-xl bg-[#162230] border border-white/10 space-y-1.5 text-xs">
                <div className="text-[#94a3b8]">بيانات مقدم الطلب والمادة</div>
                <div className="font-bold text-[#f0f4f8] text-sm">
                  {detailsReq.subject} — {detailsReq.researchTitle}
                </div>
                {detailsReq.teamName && (
                  <div className="text-[#00e5a3] font-semibold">
                    <strong>اسم المجموعة / الفريق:</strong> {detailsReq.teamName}
                  </div>
                )}
                {detailsReq.supervisorName && (
                  <div className="text-[#38bdf8] font-semibold">
                    <strong>اسم المعلم / المشرف:</strong> {detailsReq.supervisorName}
                  </div>
                )}
                <div className="text-[#cbd5e1]">
                  <strong>اسم الطالب:</strong> {detailsReq.studentName}
                  {detailsReq.ownerPhone ? ` · الهاتف: ${detailsReq.ownerPhone}` : ''}
                </div>
                <div className="text-[#cbd5e1]">
                  <strong>المدرسة والإدارة:</strong> {detailsReq.schoolName} · {detailsReq.educationalAdmin}
                </div>
                <div className="text-[#94a3b8] font-mono-code tabular-nums">
                  تاريخ التسجيل: {detailsReq.createdAt.slice(0, 16).replace('T', ' ')}
                </div>
                <AdminResearchUsageBadge
                  item={detailsReq}
                  pricing={{
                    usdToEgpRate,
                    flash38InputUsdPer1M,
                    flash38OutputUsdPer1M,
                  }}
                />
              </div>

              <div>
                <div className="font-bold text-[#f0f4f8] mb-2">
                  المشاركون ({detailsReq.participants.length})
                </div>
                <div className="space-y-2">
                  {detailsReq.participants.map((p) => (
                    <div
                      key={p.index}
                      className="p-3 rounded-xl bg-[#162230] border border-white/10 flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-semibold text-[#f0f4f8]">
                          {p.name}
                        </span>
                        {p.phone && (
                          <span className="text-xs text-[#94a3b8] mr-2 font-mono-code tabular-nums">
                            ({p.phone})
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-semibold text-[#00e5a3]">
                        الأسئلة: {(Array.isArray(p.questionNumbers) ? p.questionNumbers : []).map((q) => `س${q}`).join('، ') || 'غير محدد'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-bold text-[#f0f4f8] mb-2">
                  الأسئلة الخمسة للبحث
                </div>
                <ol className="space-y-2 list-decimal list-inside">
                  {detailsReq.questions.map((q, idx) => (
                    <li
                      key={idx}
                      className="p-3 rounded-xl bg-[#162230] border border-white/10 text-[#cbd5e1]"
                    >
                      {q}
                    </li>
                  ))}
                </ol>
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-white/12 bg-[#162230] flex items-center justify-between gap-3 shrink-0">
              <button
                type="button"
                onClick={() => void handleCopyResearchDetails()}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-bold rounded-xl transition-colors cursor-pointer ${
                  copiedDetails
                    ? 'bg-[#00e5a3] text-[#0b1118]'
                    : 'bg-[#00e5a3]/15 border border-[#00e5a3]/35 text-[#00e5a3] hover:bg-[#00e5a3]/25'
                }`}
              >
                {copiedDetails ? (
                  <>
                    <Check className="w-4 h-4 shrink-0" />
                    <span>تم نسخ جميع بيانات البحث</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 shrink-0" />
                    <span>نسخ جميع بيانات البحث</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setDetailsReq(null)}
                className="px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#cbd5e1] bg-[#111a24] border border-white/15 hover:bg-[#1e2d3d] rounded-xl cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Reset Student Password Modal */}
      {resetPasswordTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-md w-full p-6 space-y-4 border border-white/15">
            <h3 className="font-display font-bold text-[#f0f4f8] text-base">
              تعيين كلمة مرور جديدة للعميل
            </h3>
            <div className="text-xs text-[#cbd5e1] space-y-1">
              <div>
                <strong>الاسم:</strong> {resetPasswordTarget.fullName}
              </div>
              <div dir="ltr" className="text-right font-mono-code tabular-nums">
                <strong>الهاتف:</strong> {resetPasswordTarget.phone}
              </div>
              <p className="text-[#94a3b8] pt-1">
                تُحفظ كلمة المرور مشفّرة بالكامل على الخادم ولا تُخزّن كنص صريح حمايةً لبيانات العميل.
              </p>
            </div>
            <div>
              <label
                htmlFor="admin-reset-client-pw"
                className="block text-xs font-semibold text-[#cbd5e1] mb-1.5"
              >
                كلمة المرور الجديدة (6 أحرف على الأقل)
              </label>
              <input
                id="admin-reset-client-pw"
                type="password"
                minLength={6}
                value={newClientPassword}
                onChange={(e) => setNewClientPassword(e.target.value)}
                placeholder="أدخل كلمة مرور جديدة..."
                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPasswordTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={resetPasswordBusy || newClientPassword.length < 6}
                onClick={() => void handleConfirmResetPassword()}
                className="px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {resetPasswordBusy ? 'جاري الحفظ...' : 'حفظ وتشفير كلمة المرور'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Remote Live Site Pull Modal */}
      {remoteSyncOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-md w-full p-6 space-y-4 border border-white/15">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-[#f0f4f8] text-base flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#38bdf8]" />
                <span>سحب الطلبات والعملاء من الموقع المنشور</span>
              </h3>
              <button
                type="button"
                onClick={() => setRemoteSyncOpen(false)}
                disabled={remoteSyncBusy}
                className="p-1 rounded-lg text-[#94a3b8] hover:text-white hover:bg-white/10 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#94a3b8] leading-relaxed">
              يسحب هذا الإجراء جميع العملاء والطلبات (المنتظرة والمتعثرة والمكتملة والباكدجات) وصور الإيصالات وملفات PDF مباشرة من الموقع المنشور ويضيفها هنا دون حذف أي سجل حالي.
            </p>
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="remote-sync-url"
                  className="block text-xs font-semibold text-[#cbd5e1] mb-1"
                >
                  رابط الموقع المنشور
                </label>
                <input
                  id="remote-sync-url"
                  type="url"
                  dir="ltr"
                  value={remoteSyncUrl}
                  onChange={(e) => setRemoteSyncUrl(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-code bg-[#0b1118] border border-white/15 text-[#f0f4f8] rounded-xl focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
              <div>
                <label
                  htmlFor="remote-sync-phone"
                  className="block text-xs font-semibold text-[#cbd5e1] mb-1"
                >
                  رقم هاتف حساب الإدارة في الموقع المنشور
                </label>
                <input
                  id="remote-sync-phone"
                  type="tel"
                  dir="ltr"
                  value={remoteSyncPhone}
                  onChange={(e) => setRemoteSyncPhone(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-3 py-2 text-sm font-mono-code bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
              <div>
                <label
                  htmlFor="remote-sync-password"
                  className="block text-xs font-semibold text-[#cbd5e1] mb-1"
                >
                  كلمة مرور الإدارة
                </label>
                <input
                  id="remote-sync-password"
                  type="password"
                  value={remoteSyncPassword}
                  onChange={(e) => setRemoteSyncPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#38bdf8]"
                />
              </div>
              <div className="space-y-1.5 pt-1 text-xs text-[#cbd5e1]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={remoteSyncIncludeProofs}
                    onChange={(e) => setRemoteSyncIncludeProofs(e.target.checked)}
                    className="accent-[#00e5a3]"
                  />
                  <span>سحب صور إيصالات الدفع المرفقة</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={remoteSyncIncludePdfs}
                    onChange={(e) => setRemoteSyncIncludePdfs(e.target.checked)}
                    className="accent-[#00e5a3]"
                  />
                  <span>سحب ملفات PDF المكتملة</span>
                </label>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={remoteSyncBusy}
                onClick={() => setRemoteSyncOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={remoteSyncBusy}
                onClick={() => void handleRemoteSyncSubmit()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#38bdf8] hover:bg-[#0ea5e9] disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {remoteSyncBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{remoteSyncBusy ? 'جاري السحب...' : 'بدء السحب والمزامنة'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <PdfReadyModal
        readyPdf={readyPdf}
        onClose={() => {
          setReadyPdf(null);
        }}
      />

      {/* Admin-Only Quick Model Picker Modal (5 Models + Paid-Only Warning + Auto-Fallback Toggle) */}
      {modelPickerTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-xl w-full max-h-[90vh] flex flex-col border border-white/15 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3 shrink-0">
              <div>
                <h3 className="font-display font-bold text-[#f0f4f8] text-base">
                  {modelPickerTarget.kind === 'retryAll'
                    ? 'اختيار نموذج التوليد للطلبات المتعثرة'
                    : modelPickerTarget.kind === 'package'
                      ? modelPickerTarget.regenerate
                        ? `إعادة توليد الباكدج ${modelPickerTarget.item.packageCode}`
                        : `توليد باكدج ${modelPickerTarget.item.packageCode}`
                      : modelPickerTarget.kind === 'cloud'
                        ? `توليد الطلب السحابي ${modelPickerTarget.item.referenceCode}`
                        : modelPickerTarget.regenerate
                          ? `إعادة توليد البحث ${modelPickerTarget.item.referenceCode} من الصفر`
                          : modelPickerTarget.item.status === 'FAILED'
                            ? `استكمال الدفعات المتبقية للبحث ${modelPickerTarget.item.referenceCode}`
                            : `توليد البحث ${modelPickerTarget.item.referenceCode}`}
                </h3>
                <p className="text-xs text-[#94a3b8] mt-1">
                  يعمل التوليد بنظام 3 دفعات سريعة ومترابطة مع حفظ تلقائي بعد كل دفعة.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModelPickerTarget(null)}
                className="p-1.5 rounded-lg text-[#94a3b8] hover:text-[#f0f4f8] hover:bg-white/10 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-2.5 overflow-y-auto">
              {AI_MODEL_CATALOG.map((entry) => {
                const isSelected = selectedPickerModel === entry.id;
                const inRate =
                  entry.id === 'gemini-3.8-flash'
                    ? sanitizeModelUsdPer1MRate(
                        flash38InputUsdPer1M,
                        GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
                      )
                    : entry.inputUsdPer1M;
                const outRate =
                  entry.id === 'gemini-3.8-flash'
                    ? sanitizeModelUsdPer1MRate(
                        flash38OutputUsdPer1M,
                        GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
                      )
                    : entry.outputUsdPer1M;

                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedPickerModel(entry.id)}
                    className={`w-full text-right p-3.5 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? entry.paidOnly
                          ? 'bg-[#f59e0b]/12 border-[#f59e0b] ring-1 ring-[#f59e0b]/45'
                          : 'bg-[#00e5a3]/10 border-[#00e5a3] ring-1 ring-[#00e5a3]/40'
                        : 'bg-[#0b1118]/75 border-white/12 hover:border-white/25'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`font-mono-code text-sm font-extrabold ${
                            entry.paidOnly
                              ? 'text-[#fbbf24]'
                              : entry.id === 'gemini-3.8-flash'
                                ? 'text-[#00e5a3]'
                                : 'text-[#38bdf8]'
                          }`}
                        >
                          {entry.id}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            entry.paidOnly
                              ? 'bg-[#f59e0b]/20 text-[#fcd34d] border border-[#f59e0b]/40'
                              : entry.id === DEFAULT_RESEARCH_AI_MODEL
                                ? 'bg-[#00e5a3]/15 text-[#00e5a3]'
                                : 'bg-[#38bdf8]/15 text-[#7dd3fc]'
                          }`}
                        >
                          {entry.badgeAr}
                        </span>
                      </div>
                      <span className="font-mono-code text-[11px] text-[#cbd5e1] tabular-nums">
                        ${inRate.toFixed(2)} / ${outRate.toFixed(2)} لكل 1M
                      </span>
                    </div>
                    <p className="text-xs text-[#94a3b8] mt-1 leading-relaxed">
                      {entry.id === 'gemini-3.8-flash'
                        ? `${entry.descriptionAr} (تسعير ترويجي حتى ${GEMINI_3_8_FLASH_PROMO_DEADLINE_AR})`
                        : entry.descriptionAr}
                    </p>
                  </button>
                );
              })}

              {(selectedPickerModel === 'gemini-4-neon' ||
                selectedPickerModel === 'gemini-4-carbon') && (
                <div className="p-3 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/40 text-xs text-[#fde68a] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#fbbf24] shrink-0 mt-0.5" />
                  <span>
                    تنبيه: نموذج <strong className="font-mono-code">{selectedPickerModel}</strong>{' '}
                    يتطلب مفتاح API مدفوع نشط (Tier 1+)؛ في حال عدم تفعيل الفوترة قد يظهر خطأ 402/403.
                  </span>
                </div>
              )}

              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0b1118]/80 border border-white/12 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoFallbackEnabled}
                  onChange={(e) => setAutoFallbackEnabled(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-white/25 accent-[#00e5a3] cursor-pointer"
                />
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-[#f0f4f8]">
                    التبديل التلقائي عند الضغط (معطّل افتراضياً — تحديد يدوي من الإدارة)
                  </div>
                  <div className="text-[11px] text-[#94a3b8] leading-snug">
                    عند ترك هذا الخيار غير مفعّل (الوضع الافتراضي)، يلتزم الخادم بالنموذج الذي اخترته أنت فقط ولا يبدّل إلى أي نسخة أخرى تلقائياً.
                  </div>
                </div>
              </label>
            </div>

            <div className="px-5 py-3.5 border-t border-white/10 bg-[#162230]/60 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setModelPickerTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = modelPickerTarget;
                  const chosen = selectedPickerModel;
                  const fallbackFlag = autoFallbackEnabled;
                  setModelPickerTarget(null);
                  if (target.kind === 'single') {
                    void handleApproveAndGenerate(
                      target.item,
                      chosen,
                      target.regenerate,
                      fallbackFlag
                    );
                  } else if (target.kind === 'package') {
                    void handleApprovePackage(
                      target.item,
                      chosen,
                      target.regenerate,
                      fallbackFlag
                    );
                  } else if (target.kind === 'retryAll') {
                    void handleRetryAllFailed(chosen, fallbackFlag);
                  } else if (target.kind === 'cloud') {
                    void handleApproveCloudOrder(target.item, chosen, fallbackFlag);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>بدء التوليد عبر {selectedPickerModel}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
