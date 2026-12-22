import { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Loader2,
  CheckCircle2,
  XCircle,
  Download,
  MessageCircle,
  Plus,
  ChevronDown,
  ChevronUp,
  Eye,
  X,
  Layers,
  Pencil,
  Save,
  Presentation,
  Printer,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  fetchMyResearches,
  fetchProtectedBlob,
  fetchStudentResearchPaperContent,
  fetchVerifiedResearchPdf,
  getSafePdfFilename,
  isEmbeddedIframe,
  isInAppOrMobileBrowser,
  prepareCompanionPptxDownload,
  preparePptxDownload,
  rebuildStudentResearchPdf,
  updatePackageMetadata,
  updateResearchMetadata,
} from '../lib/api';
import { fetchSingleCloudResearchPaper } from '../lib/cloudSync';
import { auth } from '../lib/firebase';
import { buildClientResearchPdfBlob } from '../lib/researchClientPdf';
import { PdfReadyModal, type ReadyPdfPayload } from './PdfReadyModal';
import type {
  AuthUser,
  PptxOrderItem,
  PublicConfig,
  ResearchPackageItem,
  ResearchRequestItem,
} from '../types';

interface MyResearchesProps {
  token: string;
  user: AuthUser;
  config: PublicConfig;
  onStartNew: () => void;
  onStartPackage: () => void;
  onConvertToPptx?: (requestId: number) => void;
}

function StatusDisplay({ status }: { status: ResearchRequestItem['status'] }) {
  switch (status) {
    case 'PENDING_PAYMENT_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#f59e0b]/12 border border-[#f59e0b]/30 text-xs font-bold text-[#fbbf24]">
          <Clock className="w-3.5 h-3.5 text-[#f59e0b] shrink-0" />
          <span>بانتظار مراجعة الدفع</span>
        </span>
      );
    case 'GENERATING':
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#a855f7]/15 border border-[#a855f7]/35 text-xs font-bold text-[#c084fc]">
          <Loader2 className="w-3.5 h-3.5 text-[#a855f7] animate-spin shrink-0" />
          <span>جاري تجهيز ومراجعة البحث...</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#00e5a3]/12 border border-[#00e5a3]/30 text-xs font-bold text-[#00e5a3]">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#00e5a3] shrink-0" />
          <span>جاهز للتحميل</span>
        </span>
      );
    case 'REJECTED':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs font-bold text-[#fda4af]">
          <XCircle className="w-3.5 h-3.5 text-[#f43f5e] shrink-0" />
          <span>مرفوض</span>
        </span>
      );
  }
}

function isLtrSubjectLabel(subject: string): boolean {
  const norm = (subject || '').trim().toLowerCase();
  return (
    norm.includes('لغات') ||
    norm.includes('انجليز') ||
    norm.includes('إنجليز') ||
    norm.includes('المان') ||
    norm.includes('ألمان') ||
    norm.includes('فرنس') ||
    /\b(english|german|deutsch|french|français|mathematics|physics|chemistry|biology|integrated\s+sciences|programming|computer\s+science)\b/i.test(
      norm
    )
  );
}

function StudentCalmWaitingBox({ subject }: { subject: string }) {
  const isLtr = isLtrSubjectLabel(subject);
  return (
    <div
      dir={isLtr ? 'ltr' : 'rtl'}
      className="p-3 rounded-xl bg-[#162230] border border-[#00e5a3]/25 flex items-center gap-2.5 text-xs sm:text-sm font-semibold text-[#e2e8f0]"
    >
      <Loader2 className="w-4 h-4 text-[#00e5a3] animate-spin shrink-0" />
      <span>
        {isLtr
          ? 'Preparing and reviewing your research, please wait...'
          : 'جاري تجهيز ومراجعة البحث...'}
      </span>
    </div>
  );
}

export function MyResearches({
  token,
  user,
  config,
  onStartNew,
  onStartPackage,
  onConvertToPptx,
}: MyResearchesProps) {
  const [requests, setRequests] = useState<ResearchRequestItem[]>([]);
  const [packages, setPackages] = useState<ResearchPackageItem[]>([]);
  const [pptxOrders, setPptxOrders] = useState<PptxOrderItem[]>([]);
  const [downloadingPptxKey, setDownloadingPptxKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [expandedPkgId, setExpandedPkgId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<{
    requestId: number;
    message: string;
    needsReauth?: boolean;
  } | null>(null);
  const [needsReauthLink, setNeedsReauthLink] = useState(false);
  const [readyPdf, setReadyPdf] = useState<ReadyPdfPayload | null>(null);
  const [proofPreview, setProofPreview] = useState<{
    url: string;
    mimeType: string;
    title: string;
  } | null>(null);
  const [editingTarget, setEditingTarget] = useState<{
    kind: 'package' | 'request';
    id: number;
    supervisorName: string;
    teamName: string;
  } | null>(null);
  const [savingMetadata, setSavingMetadata] = useState(false);
  const [metadataNotice, setMetadataNotice] = useState<string | null>(null);
  const [packagesPage, setPackagesPage] = useState(1);
  const [requestsPage, setRequestsPage] = useState(1);

  const MY_PAGE_SIZE = 25;

  useEffect(() => {
    return () => {
      setRequests([]);
      setPackages([]);
      setPptxOrders([]);
    };
  }, []);

  const loadData = useCallback(async () => {
    try {
      const res = await fetchMyResearches(token);
      setRequests(res.requests);
      setPackages(res.packages || []);
      setPptxOrders(res.pptxOrders || []);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل قائمة أبحاثك.');
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Poll automatically while any research, package, or PPTX is generating
  useEffect(() => {
    const hasGenerating =
      requests.some((r) => r.status === 'GENERATING' || r.status === 'FAILED') ||
      packages.some(
        (p) =>
          p.status === 'GENERATING' ||
          p.status === 'FAILED' ||
          p.researches.some((r) => r.status === 'GENERATING' || r.status === 'FAILED')
      ) ||
      pptxOrders.some((o) => o.status === 'GENERATING' || o.status === 'FAILED');
    if (!hasGenerating) return;
    const timer = setInterval(() => {
      void loadData();
    }, 5000);
    return () => clearInterval(timer);
  }, [requests, packages, pptxOrders, loadData]);

  useEffect(() => {
    return () => {
      if (proofPreview && proofPreview.url.startsWith('blob:')) {
        URL.revokeObjectURL(proofPreview.url);
      }
    };
  }, [proofPreview]);

  const handleDownloadPdf = async (item: ResearchRequestItem) => {
    if (downloadingId !== null) return;

    const cloudPdfUrl =
      typeof item.pdfUrl === 'string' && /^https?:\/\//i.test(item.pdfUrl)
        ? item.pdfUrl
        : null;
    const defaultFilename = getSafePdfFilename(
      `${item.subject} - ${item.researchTitle} - ${item.studentName}` || item.referenceCode
    );

    const presentAndTriggerDownload = (
      directDownloadUrl: string,
      directViewUrl: string,
      filename: string,
      pageCountOverride?: number
    ) => {
      setReadyPdf((prev) => {
        if (prev?.directDownloadUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(prev.directDownloadUrl);
        }
        return {
          directDownloadUrl,
          directViewUrl,
          filename,
          title: item.researchTitle,
          subject: item.subject,
          referenceCode: item.referenceCode,
          pageCount: pageCountOverride || item.pageCount,
        };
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

    setDownloadingId(item.id);
    setError(null);
    setDownloadError(null);
    setNeedsReauthLink(false);

    try {
      // 1. Direct cloud PDF check if pdfUrl exists
      if (cloudPdfUrl) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 6000);
          const probe = await fetch(cloudPdfUrl, {
            method: 'GET',
            signal: ctrl.signal,
          });
          clearTimeout(timer);
          if (probe.ok) {
            const ct = (probe.headers.get('content-type') || '').toLowerCase();
            const blob = await probe.blob();
            if (blob.size > 0 && (!ct || ct.includes('pdf') || ct.includes('octet-stream'))) {
              const blobUrl = URL.createObjectURL(blob);
              presentAndTriggerDownload(blobUrl, blobUrl, defaultFilename);
              return;
            }
          }
          // Non-OK status (404/403/etc.): fall through to server/client rebuild
        } catch {
          // CORS or network error: let server-side download-ticket probe cloudPdfUrl CORS-free or rebuild
        }
      }

      // 2. Primary server ticket check (returns reachable cloudUrl, existing disk/archive PDF, or auto-rebuilt PDF)
      try {
        const { directDownloadUrl, directViewUrl, filename } =
          await fetchVerifiedResearchPdf(token, item.id, item.referenceCode);
        presentAndTriggerDownload(directDownloadUrl, directViewUrl, filename);
        return;
      } catch (primaryErr) {
        // 3. Automatic student self-healing fallback:
        //    a) Check browser Firebase session if signed in (zero tokens)
        //    b) Ask server to rebuild from DB / bundled seed / optional cloud paper JSON
        let cloudPaperPayload: Record<string, unknown> | undefined;
        if (auth.currentUser?.emailVerified) {
          const cloudRecord = await fetchSingleCloudResearchPaper(item.referenceCode).catch(
            () => null
          );
          if (cloudRecord?.paper) {
            cloudPaperPayload = cloudRecord.paper;
          }
        }

        try {
          const rebuilt = await rebuildStudentResearchPdf(token, item.id, cloudPaperPayload);
          const resolvedUrl =
            rebuilt.cloudUrl && /^https?:\/\//i.test(rebuilt.cloudUrl)
              ? rebuilt.cloudUrl
              : rebuilt.downloadUrl;
          const viewUrl =
            resolvedUrl === rebuilt.cloudUrl ? resolvedUrl : `${resolvedUrl}&inline=1`;
          presentAndTriggerDownload(
            resolvedUrl,
            viewUrl,
            rebuilt.filename || defaultFilename
          );
          return;
        } catch (rebuildErr) {
          // 4. Client-side PDF fallback if saved paper content exists on server/cloud but server Chromium rendering failed
          try {
            let paperToRender: Record<string, unknown> | null = cloudPaperPayload || null;
            let resolvedRequest = item;
            let resolvedFilename = defaultFilename;
            if (!paperToRender) {
              const contentRes = await fetchStudentResearchPaperContent(token, item.id);
              paperToRender = contentRes.paper;
              resolvedRequest = contentRes.request || item;
              resolvedFilename = contentRes.filename || defaultFilename;
            }
            if (paperToRender) {
              const clientBuilt = await buildClientResearchPdfBlob(
                resolvedRequest,
                paperToRender,
                resolvedFilename
              );
              const blobUrl = URL.createObjectURL(clientBuilt.blob);
              presentAndTriggerDownload(
                blobUrl,
                blobUrl,
                clientBuilt.filename,
                clientBuilt.pageCount
              );
              return;
            }
          } catch {
            // Fall through to error reporting below
          }

          throw rebuildErr instanceof ApiError ? rebuildErr : primaryErr;
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setNeedsReauthLink(Boolean(err.needsCookieReauth));
        setDownloadError({
          requestId: item.id,
          message: err.message,
          needsReauth: Boolean(err.needsCookieReauth),
        });
      } else {
        const msg = 'تعذر تحميل ملف PDF. يرجى المحاولة مرة أخرى.';
        setError(msg);
        setDownloadError({ requestId: item.id, message: msg });
      }
    } finally {
      setDownloadingId(null);
    }
  };

  const triggerBrowserFileDownload = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleDownloadCompanionPptx = async (item: ResearchRequestItem) => {
    const key = `comp-${item.id}`;
    setDownloadingPptxKey(key);
    setError(null);
    const cloudUrl =
      typeof item.pptxUrl === 'string' && /^https?:\/\//i.test(item.pptxUrl)
        ? item.pptxUrl
        : null;
    try {
      const prepared = await prepareCompanionPptxDownload(token, item.id);
      const url = prepared.downloadUrl || cloudUrl;
      if (!url) {
        throw new Error('ملف الباوربوينت غير متاح حالياً.');
      }
      triggerBrowserFileDownload(url, prepared.filename || `${item.referenceCode}.pptx`);
    } catch (err) {
      if (cloudUrl) {
        triggerBrowserFileDownload(cloudUrl, `${item.referenceCode}.pptx`);
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل ملف الباوربوينت حالياً. يرجى المحاولة بعد قليل.');
      }
    } finally {
      setDownloadingPptxKey(null);
    }
  };

  const handleDownloadStandalonePptx = async (order: PptxOrderItem) => {
    const key = `pptx-${order.id}`;
    setDownloadingPptxKey(key);
    setError(null);
    const cloudUrl =
      typeof order.pptxUrl === 'string' && /^https?:\/\//i.test(order.pptxUrl)
        ? order.pptxUrl
        : null;
    try {
      const prepared = await preparePptxDownload(token, order.id);
      const url = prepared.downloadUrl || cloudUrl;
      if (!url) {
        throw new Error('ملف الباوربوينت غير متاح حالياً.');
      }
      triggerBrowserFileDownload(url, prepared.filename || `${order.pptxCode}.pptx`);
    } catch (err) {
      if (cloudUrl) {
        triggerBrowserFileDownload(cloudUrl, `${order.pptxCode}.pptx`);
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل ملف الباوربوينت حالياً. يرجى المحاولة بعد قليل.');
      }
    } finally {
      setDownloadingPptxKey(null);
    }
  };

  const handleOpenProof = async (
    urlPath: string,
    title: string,
    fallbackCloudUrl?: string | null
  ) => {
    const cleanCloudUrl =
      typeof fallbackCloudUrl === 'string' && /^https?:\/\//i.test(fallbackCloudUrl.trim())
        ? fallbackCloudUrl.trim()
        : null;

    try {
      const { blob, mimeType } = await fetchProtectedBlob(token, urlPath);
      if (proofPreview && proofPreview.url.startsWith('blob:')) {
        URL.revokeObjectURL(proofPreview.url);
      }
      const url = URL.createObjectURL(blob);
      setProofPreview({
        url,
        mimeType,
        title,
      });
    } catch (err) {
      if (cleanCloudUrl) {
        if (proofPreview && proofPreview.url.startsWith('blob:')) {
          URL.revokeObjectURL(proofPreview.url);
        }
        setProofPreview({
          url: cleanCloudUrl,
          mimeType: cleanCloudUrl.toLowerCase().includes('.pdf')
            ? 'application/pdf'
            : 'image/jpeg',
          title,
        });
        return;
      }
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر فتح إثبات الدفع.');
      }
    }
  };

  const handleOpenEditMetadata = (
    kind: 'package' | 'request',
    id: number,
    currentSupervisor?: string | null,
    currentTeam?: string | null
  ) => {
    setError(null);
    setMetadataNotice(null);
    setEditingTarget({
      kind,
      id,
      supervisorName: currentSupervisor || '',
      teamName: currentTeam || '',
    });
  };

  const handleSaveMetadata = async () => {
    if (!editingTarget) return;
    setSavingMetadata(true);
    setError(null);
    setMetadataNotice(null);
    try {
      if (editingTarget.kind === 'package') {
        const res = await updatePackageMetadata(token, editingTarget.id, {
          supervisorName: editingTarget.supervisorName.trim(),
          teamName: editingTarget.teamName.trim(),
        });
        setPackages((prev) =>
          prev.map((p) => (p.id === editingTarget.id ? res.package : p))
        );
        setMetadataNotice(
          res.package.status === 'COMPLETED'
            ? 'تم حفظ اسم المعلم والمجموعة بنجاح، وجاري تحديث ملفات PDF للباكدج بالبيانات الجديدة.'
            : 'تم حفظ اسم المعلم والمجموعة بنجاح وسيُطبعان في الصفحة الأولى من أبحاث الباكدج فور إعدادها.'
        );
      } else {
        const res = await updateResearchMetadata(token, editingTarget.id, {
          supervisorName: editingTarget.supervisorName.trim(),
          teamName: editingTarget.teamName.trim(),
        });
        setRequests((prev) =>
          prev.map((r) => (r.id === editingTarget.id ? res.request : r))
        );
        setMetadataNotice(
          res.request.status === 'COMPLETED'
            ? 'تم حفظ اسم المعلم والمجموعة وتحديث غلاف ملف PDF بنجاح.'
            : 'تم حفظ اسم المعلم والمجموعة بنجاح وسيُطبعان في الصفحة الأولى للبحث فور إعداده.'
        );
      }
      setEditingTarget(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر حفظ اسم المعلم واسم المجموعة. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setSavingMetadata(false);
    }
  };

  const hasNothing =
    requests.length === 0 && packages.length === 0 && pptxOrders.length === 0;
  const totalPackagePages = Math.max(1, Math.ceil(packages.length / MY_PAGE_SIZE));
  const safePackagesPage = Math.min(packagesPage, totalPackagePages);
  const paginatedPackages = packages.slice(
    (safePackagesPage - 1) * MY_PAGE_SIZE,
    safePackagesPage * MY_PAGE_SIZE
  );
  const totalRequestPages = Math.max(1, Math.ceil(requests.length / MY_PAGE_SIZE));
  const safeRequestsPage = Math.min(requestsPage, totalRequestPages);
  const paginatedRequests = requests.slice(
    (safeRequestsPage - 1) * MY_PAGE_SIZE,
    safeRequestsPage * MY_PAGE_SIZE
  );

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/12 pb-6 mb-8">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#f0f4f8]">
            أبحاثي على منصة {config.platformName}
          </h1>
          <p className="text-sm text-[#94a3b8] mt-1">
            متابعة حالة مراجعة الدفع وتحميل ملفات PDF الجاهزة للأبحاث الفردية وباكدجات الـ 4 مواد.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onStartPackage}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Layers className="w-4 h-4" />
            <span>باكدج 4 مواد ({config.packagePriceEgp} ج.م)</span>
          </button>

          <button
            type="button"
            onClick={onStartNew}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>طلب بحث مادة واحدة</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-sm text-[#fda4af] space-y-2.5"
        >
          <div>{error}</div>
          {needsReauthLink && (
            <div>
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg transition-colors"
              >
                <span>فتح المنصة في نافذة جديدة لتنشيط التحميل</span>
              </a>
            </div>
          )}
        </div>
      )}

      {metadataNotice && (
        <div
          role="status"
          className="mb-6 p-4 rounded-xl bg-[#00e5a3]/12 border border-[#00e5a3]/30 text-sm text-[#a7f3d0] flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#00e5a3] shrink-0" />
            <span>{metadataNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setMetadataNotice(null)}
            className="text-xs text-[#94a3b8] hover:text-white cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="h-32 bg-[#111a24] border border-white/12 rounded-2xl animate-pulse"
            />
          ))}
        </div>
      ) : hasNothing ? (
        <div className="bg-[#111a24] border border-white/12 rounded-2xl p-10 text-center space-y-4">
          <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
            لا توجد طلبات أبحاث مسجلة بعد
          </h2>
          <p className="text-sm text-[#94a3b8] max-w-md mx-auto">
            ابدأ بإنشاء طلب بحث لمادة واحدة ({config.researchPriceEgp} ج.م) أو اطلب باكدج الـ 4 مواد الكامل حسب مسارك ({config.packagePriceEgp} ج.م).
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onStartNew}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-xl transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إنشاء بحث مادة واحدة</span>
            </button>
            <button
              type="button"
              onClick={onStartPackage}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded-xl transition-colors cursor-pointer"
            >
              <Layers className="w-4 h-4" />
              <span>طلب باكدج 4 مواد</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-10">
          {/* Packages Section */}
          {packages.length > 0 && (
            <section className="space-y-4">
              <h2 className="font-display text-lg font-bold text-[#f0f4f8] flex items-center gap-2">
                <Layers className="w-5 h-5 text-[#00e5a3]" />
                <span>باكدجات الـ 4 مواد الكاملة ({packages.length})</span>
              </h2>

              <div className="space-y-5">
                {paginatedPackages.map((pkg) => {
                  const isExpanded = expandedPkgId === pkg.id;
                  const waUrl = buildWhatsAppSupportUrl(config, {
                    referenceCode: pkg.packageCode,
                    studentPhone: user.phone,
                    participationMode: pkg.participationMode,
                    participantsCount: pkg.participants.length,
                    subject: `${config.packageMandatorySubjects.join('، ')}، ${pkg.fourthSubject}`,
                    trackLabel: pkg.trackLabel,
                    isPackage: true,
                    amountEgp: pkg.paymentAmountEgp,
                  });

                  const completedCount = pkg.researches.filter(
                    (r) => r.status === 'COMPLETED'
                  ).length;

                  const topBorder =
                    pkg.status === 'COMPLETED'
                      ? 'border-t-[#00e5a3]'
                      : pkg.status === 'GENERATING' || pkg.status === 'FAILED'
                        ? 'border-t-[#a855f7]'
                        : pkg.status === 'PENDING_PAYMENT_REVIEW'
                          ? 'border-t-[#f59e0b]'
                          : 'border-t-[#f43f5e]';

                  return (
                    <article
                      key={pkg.id}
                      className={`bg-[#111a24] border border-white/12 border-t-[3px] ${topBorder} rounded-2xl p-5 sm:p-6 space-y-5`}
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94a3b8]">
                            <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                              {pkg.packageCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{pkg.trackLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>المادة الرابعة: {pkg.fourthSubject}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {pkg.paymentMethod === 'VODAFONE_CASH'
                                ? 'فودافون كاش'
                                : 'إنستا باي'}{' '}
                              ({pkg.paymentAmountEgp} ج.م
                              {pkg.promoCode
                                ? ` · كود خصم ${pkg.promoCode}`
                                : ''}
                              )
                            </span>
                            {pkg.formFillMode === 'BLANK_PRINT' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1 text-[#38bdf8] font-semibold">
                                  <Printer className="w-3 h-3" />
                                  <span>استمارات فارغة للكتابة اليدوية</span>
                                </span>
                              </>
                            )}
                          </div>

                          <h3 className="font-display text-lg sm:text-xl font-bold text-[#f0f4f8]">
                            باكدج 4 أبحاث — {pkg.studentName}
                          </h3>

                          <div className="text-xs text-[#94a3b8]">
                            {pkg.schoolName} — {pkg.educationalAdmin} ·{' '}
                            {pkg.participationMode === 'INDIVIDUAL'
                              ? 'بحث فردي (طالب واحد)'
                              : `بحث جماعي (${pkg.participants.length} طلاب)`}
                          </div>
                          {(pkg.supervisorName || pkg.teamName) && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#cbd5e1] pt-0.5">
                              {pkg.supervisorName && (
                                <span>
                                  <strong className="text-[#00e5a3]">المعلم / المشرف:</strong>{' '}
                                  {pkg.supervisorName}
                                </span>
                              )}
                              {pkg.teamName && (
                                <span>
                                  <strong className="text-[#38bdf8]">المجموعة / الفريق:</strong>{' '}
                                  {pkg.teamName}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col items-start lg:items-end gap-1.5 shrink-0">
                          <StatusDisplay status={pkg.status} />
                          <div className="text-xs text-[#94a3b8] tabular-nums">
                            المكتمل: {completedCount} من {pkg.researches.length} أبحاث
                          </div>
                        </div>
                      </div>

                      {pkg.status === 'PENDING_PAYMENT_REVIEW' && (
                        <div className="p-3.5 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 text-xs sm:text-sm text-[#fde68a]">
                          طلبك قيد المراجعة حالياً. يستغرق تجهيز ومراجعة الأبحاث الأربعة من <strong>ساعة واحدة حتى 72 ساعة</strong> من وقت إرسال الطلب وتأكيد الدفع.
                        </div>
                      )}

                      {(pkg.status === 'GENERATING' || pkg.status === 'FAILED') && (
                        <div className="p-3.5 rounded-xl bg-[#162230] border border-[#00e5a3]/25 flex items-center gap-2.5 text-xs sm:text-sm font-semibold text-[#e2e8f0]">
                          <Loader2 className="w-4 h-4 text-[#00e5a3] animate-spin shrink-0" />
                          <span>جاري تجهيز ومراجعة البحث...</span>
                        </div>
                      )}

                      {pkg.status === 'REJECTED' && pkg.rejectionReason && (
                        <div className="p-3.5 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af]">
                          <strong>سبب الرفض:</strong> {pkg.rejectionReason}
                        </div>
                      )}

                      {/* 4 Child Subject Cards */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {pkg.researches.map((child, idx) => (
                          <div
                            key={child.id}
                            className="p-4 rounded-xl bg-[#162230] border border-white/10 flex flex-col justify-between gap-3"
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-[#00e5a3]">
                                  {idx + 1}. {child.subject}
                                </span>
                                <span className="font-mono-code text-[11px] text-[#94a3b8] tabular-nums">
                                  {child.referenceCode}
                                </span>
                              </div>
                              <div className="font-semibold text-sm text-[#f0f4f8] line-clamp-2">
                                {child.researchTitle}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <StatusDisplay status={child.status} />
                                {child.status === 'COMPLETED' && (
                                  <span className="text-xs text-[#94a3b8] tabular-nums">
                                    {child.wordCount > 0
                                      ? `${child.wordCount.toLocaleString('ar-EG')} كلمة · `
                                      : ''}
                                    {child.pageCount.toLocaleString('ar-EG')} صفحة
                                  </span>
                                )}
                              </div>
                              {(child.status === 'GENERATING' || child.status === 'FAILED') && (
                                <StudentCalmWaitingBox subject={child.subject} />
                              )}
                            </div>

                            {child.status === 'COMPLETED' && (
                              <div className="space-y-2">
                                <button
                                  type="button"
                                  disabled={downloadingId === child.id}
                                  onClick={() => void handleDownloadPdf(child)}
                                  className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                                >
                                  {downloadingId === child.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Download className="w-3.5 h-3.5" />
                                  )}
                                  <span>
                                    {downloadingId === child.id
                                      ? 'جاري تجهيز الملف...'
                                      : `تحميل PDF (${child.subject})`}
                                  </span>
                                </button>
                                {(child.hasPptxAvailable || child.pptxUrl) ? (
                                  <button
                                    type="button"
                                    disabled={downloadingPptxKey === `comp-${child.id}`}
                                    onClick={() => void handleDownloadCompanionPptx(child)}
                                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#38bdf8] bg-[#38bdf8]/12 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                                  >
                                    {downloadingPptxKey === `comp-${child.id}` ? (
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Presentation className="w-3.5 h-3.5" />
                                    )}
                                    <span>تحميل باوربوينت ({child.pptxSlideCount || 12} شريحة)</span>
                                  </button>
                                ) : (
                                  onConvertToPptx && (
                                    <button
                                      type="button"
                                      onClick={() => onConvertToPptx(child.id)}
                                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#cbd5e1] bg-[#0b1118]/70 border border-white/12 hover:border-[#38bdf8]/50 hover:text-[#38bdf8] rounded-lg transition-colors cursor-pointer"
                                    >
                                      <Presentation className="w-3.5 h-3.5" />
                                      <span>تحويل لباوربوينت (PPTX)</span>
                                    </button>
                                  )
                                )}
                                {downloadError?.requestId === child.id && (
                                  <div
                                    role="alert"
                                    className="p-2.5 rounded-lg bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs text-[#fda4af] space-y-2"
                                  >
                                    <div>{downloadError.message}</div>
                                    {downloadError.needsReauth && (
                                      <a
                                        href={window.location.href}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg"
                                      >
                                        فتح المنصة في نافذة جديدة لتنشيط التحميل
                                      </a>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Package Actions */}
                      <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenProof(
                                `/api/requests/packages/${pkg.id}/proof`,
                                `إثبات الدفع — ${pkg.packageCode}`,
                                pkg.receiptUrl
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-xl transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض إيصال الدفع</span>
                          </button>

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/25 hover:bg-[#00e5a3]/20 rounded-xl transition-colors"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>متابعة عبر واتساب</span>
                          </a>

                          {pkg.status !== 'REJECTED' && (
                            <button
                              type="button"
                              onClick={() =>
                                editingTarget?.kind === 'package' && editingTarget.id === pkg.id
                                  ? setEditingTarget(null)
                                  : handleOpenEditMetadata(
                                      'package',
                                      pkg.id,
                                      pkg.supervisorName,
                                      pkg.teamName
                                    )
                              }
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/25 hover:bg-[#38bdf8]/20 rounded-xl transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>إضافة / تعديل اسم المعلم والمجموعة</span>
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedPkgId(isExpanded ? null : pkg.id)
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#94a3b8] hover:text-[#f0f4f8] cursor-pointer"
                        >
                          <span>
                            {isExpanded
                              ? 'إخفاء الأسئلة والمشاركين'
                              : 'عرض أسئلة المواد والمشاركين'}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {editingTarget?.kind === 'package' && editingTarget.id === pkg.id && (
                        <div className="p-4 rounded-xl bg-[#162230] border border-[#38bdf8]/30 space-y-3">
                          <div className="text-xs font-bold text-[#38bdf8]">
                            تعديل اسم المعلم المشرف واسم المجموعة (يُطبعان في الصفحة الأولى لأبحاث الباكدج)
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                                اسم المعلم / المشرف
                              </label>
                              <input
                                type="text"
                                maxLength={120}
                                value={editingTarget.supervisorName}
                                onChange={(e) =>
                                  setEditingTarget((prev) =>
                                    prev ? { ...prev, supervisorName: e.target.value } : prev
                                  )
                                }
                                placeholder="مثال: أ. محمد محمود"
                                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                                اسم المجموعة / الفريق
                              </label>
                              <input
                                type="text"
                                maxLength={120}
                                value={editingTarget.teamName}
                                onChange={(e) =>
                                  setEditingTarget((prev) =>
                                    prev ? { ...prev, teamName: e.target.value } : prev
                                  )
                                }
                                placeholder="مثال: فريق التميز العلمي"
                                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={savingMetadata}
                              onClick={() => void handleSaveMetadata()}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              {savingMetadata ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {savingMetadata ? 'جاري الحفظ والتحديث...' : 'حفظ التعديلات'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={savingMetadata}
                              onClick={() => setEditingTarget(null)}
                              className="px-3.5 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#111a24] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="pt-4 border-t border-white/10 space-y-5 text-xs sm:text-sm">
                          <div>
                            <div className="font-bold text-[#f0f4f8] mb-2">
                              الطلاب المشاركون وتوزيع الأسئلة
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {pkg.participants.map((p) => (
                                <div
                                  key={p.index}
                                  className="p-2.5 rounded-lg bg-[#162230] border border-white/10"
                                >
                                  <div className="font-semibold text-[#f0f4f8]">
                                    {p.name}
                                  </div>
                                  <div className="text-xs text-[#94a3b8] mt-0.5">
                                    الأسئلة المسندة:{' '}
                                    <span className="text-[#00e5a3]">
                                      {(Array.isArray(p.questionNumbers) ? p.questionNumbers : [])
                                        .map((q) => `س${q}`)
                                        .join('، ') || 'غير محدد'}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {pkg.researches.map((child) => (
                              <div
                                key={child.id}
                                className="p-3.5 rounded-xl bg-[#162230] border border-white/10 space-y-2"
                              >
                                <div className="font-bold text-[#00e5a3]">
                                  {child.subject} — {child.researchTitle}
                                </div>
                                <ol className="space-y-1 list-decimal list-inside text-xs text-[#cbd5e1]">
                                  {child.questions.map((q, qIdx) => (
                                    <li key={qIdx}>{q}</li>
                                  ))}
                                </ol>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {totalPackagePages > 1 && (
                <div className="px-4 py-3 rounded-xl border border-white/12 bg-[#111a24] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="text-[#94a3b8] tabular-nums">
                    صفحة {safePackagesPage} من {totalPackagePages} (عرض {paginatedPackages.length} من أصل {packages.length} باكدج)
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
                      onClick={() => setPackagesPage((p) => Math.min(totalPackagePages, p + 1))}
                      className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                    >
                      التالي
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Standalone Requests Section */}
          {requests.length > 0 && (
            <section className="space-y-4">
              {packages.length > 0 && (
                <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                  طلبات الأبحاث الفردية — مادة واحدة ({requests.length})
                </h2>
              )}

              <div className="space-y-5">
                {paginatedRequests.map((item) => {
                  const isExpanded = expandedId === item.id;
                  const waUrl = buildWhatsAppSupportUrl(config, {
                    referenceCode: item.referenceCode,
                    studentPhone: user.phone,
                    participationMode: item.participationMode,
                    participantsCount: item.participants.length,
                    subject: item.subject,
                    researchTitle: item.researchTitle,
                    amountEgp: item.paymentAmountEgp,
                  });

                  const topBorder =
                    item.status === 'COMPLETED'
                      ? 'border-t-[#00e5a3]'
                      : item.status === 'GENERATING' || item.status === 'FAILED'
                        ? 'border-t-[#a855f7]'
                        : item.status === 'PENDING_PAYMENT_REVIEW'
                          ? 'border-t-[#f59e0b]'
                          : 'border-t-[#f43f5e]';

                  return (
                    <article
                      key={item.id}
                      className={`bg-[#111a24] border border-white/12 border-t-[3px] ${topBorder} rounded-2xl p-5 sm:p-6 space-y-4`}
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94a3b8]">
                            <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                              {item.referenceCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[#00e5a3]">{item.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.participationMode === 'INDIVIDUAL'
                                ? 'بحث فردي (طالب واحد)'
                                : `بحث جماعي (${item.participants.length} طلاب)`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              {item.paymentMethod === 'VODAFONE_CASH'
                                ? 'فودافون كاش'
                                : 'إنستا باي'}{' '}
                              ({item.paymentAmountEgp} ج.م)
                            </span>
                            {item.formFillMode === 'BLANK_PRINT' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1 text-[#38bdf8] font-semibold">
                                  <Printer className="w-3 h-3" />
                                  <span>استمارات فارغة للكتابة اليدوية</span>
                                </span>
                              </>
                            )}
                          </div>

                          <h2 className="font-display text-lg sm:text-xl font-bold text-[#f0f4f8] leading-snug">
                            {item.researchTitle}
                          </h2>

                          <div className="text-xs text-[#94a3b8]">
                            {item.schoolName} — {item.educationalAdmin}
                            {item.teamName ? ` · المجموعة: ${item.teamName}` : ''}
                            {item.supervisorName ? ` · المعلم / المشرف: ${item.supervisorName}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
                          <StatusDisplay status={item.status} />
                          {item.status === 'COMPLETED' && (
                            <div className="text-xs text-[#94a3b8] tabular-nums">
                              {item.wordCount > 0
                                ? `${item.wordCount.toLocaleString('ar-EG')} كلمة · `
                                : ''}
                              {item.pageCount.toLocaleString('ar-EG')} صفحة A4
                            </div>
                          )}
                        </div>
                      </div>

                      {item.status === 'PENDING_PAYMENT_REVIEW' && (
                        <div className="p-3.5 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 text-xs sm:text-sm text-[#fde68a]">
                          طلبك قيد المراجعة حالياً. يستغرق تجهيز ومراجعة البحث من <strong>ساعة واحدة حتى 72 ساعة</strong> من وقت إرسال الطلب وتأكيد الدفع.
                        </div>
                      )}

                      {(item.status === 'GENERATING' || item.status === 'FAILED') && (
                        <StudentCalmWaitingBox subject={item.subject} />
                      )}

                      {item.status === 'REJECTED' && item.rejectionReason && (
                        <div className="p-3.5 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af]">
                          <strong>سبب الرفض:</strong> {item.rejectionReason}
                        </div>
                      )}

                      {/* Actions Row */}
                      <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          {item.status === 'COMPLETED' && (
                            <>
                              <button
                                type="button"
                                disabled={downloadingId === item.id}
                                onClick={() => void handleDownloadPdf(item)}
                                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                              >
                                {downloadingId === item.id ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                  <Download className="w-4 h-4" />
                                )}
                                <span>
                                  {downloadingId === item.id
                                    ? 'جاري تجهيز الملف...'
                                    : 'تحميل ملف PDF'}
                                </span>
                              </button>

                              {(item.hasPptxAvailable || item.pptxUrl) ? (
                                <button
                                  type="button"
                                  disabled={downloadingPptxKey === `comp-${item.id}`}
                                  onClick={() => void handleDownloadCompanionPptx(item)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-[#38bdf8] bg-[#38bdf8]/12 border border-[#38bdf8]/30 hover:bg-[#38bdf8]/20 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                                >
                                  {downloadingPptxKey === `comp-${item.id}` ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Presentation className="w-3.5 h-3.5" />
                                  )}
                                  <span>تحميل باوربوينت ({item.pptxSlideCount || 12} شريحة)</span>
                                </button>
                              ) : (
                                onConvertToPptx && (
                                  <button
                                    type="button"
                                    onClick={() => onConvertToPptx(item.id)}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:border-[#38bdf8]/50 hover:text-[#38bdf8] rounded-xl transition-colors cursor-pointer"
                                  >
                                    <Presentation className="w-3.5 h-3.5" />
                                    <span>تحويل لباوربوينت</span>
                                  </button>
                                )
                              )}
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenProof(
                                `/api/requests/${item.id}/proof`,
                                `إثبات الدفع — ${item.referenceCode}`,
                                item.receiptUrl
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-xl transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض إيصال الدفع</span>
                          </button>

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/25 hover:bg-[#00e5a3]/20 rounded-xl transition-colors"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>متابعة عبر واتساب</span>
                          </a>

                          {item.status !== 'REJECTED' && (
                            <button
                              type="button"
                              onClick={() =>
                                editingTarget?.kind === 'request' && editingTarget.id === item.id
                                  ? setEditingTarget(null)
                                  : handleOpenEditMetadata(
                                      'request',
                                      item.id,
                                      item.supervisorName,
                                      item.teamName
                                    )
                              }
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#38bdf8] bg-[#38bdf8]/10 border border-[#38bdf8]/25 hover:bg-[#38bdf8]/20 rounded-xl transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>إضافة / تعديل اسم المعلم والمجموعة</span>
                            </button>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedId(isExpanded ? null : item.id)
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#94a3b8] hover:text-[#f0f4f8] cursor-pointer"
                        >
                          <span>{isExpanded ? 'إخفاء التفاصيل' : 'عرض الأسئلة والمشاركين'}</span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {downloadError?.requestId === item.id && (
                        <div
                          role="alert"
                          className="p-3 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af] space-y-2"
                        >
                          <div>{downloadError.message}</div>
                          {downloadError.needsReauth && (
                            <div>
                              <a
                                href={window.location.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg"
                              >
                                فتح المنصة في نافذة جديدة لتنشيط التحميل
                              </a>
                            </div>
                          )}
                        </div>
                      )}

                      {editingTarget?.kind === 'request' && editingTarget.id === item.id && (
                        <div className="p-4 rounded-xl bg-[#162230] border border-[#38bdf8]/30 space-y-3">
                          <div className="text-xs font-bold text-[#38bdf8]">
                            تعديل اسم المعلم المشرف واسم المجموعة (يُطبعان في الصفحة الأولى من البحث)
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                              <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                                اسم المعلم / المشرف
                              </label>
                              <input
                                type="text"
                                maxLength={120}
                                value={editingTarget.supervisorName}
                                onChange={(e) =>
                                  setEditingTarget((prev) =>
                                    prev ? { ...prev, supervisorName: e.target.value } : prev
                                  )
                                }
                                placeholder="مثال: أ. محمد محمود"
                                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                                اسم المجموعة / الفريق
                              </label>
                              <input
                                type="text"
                                maxLength={120}
                                value={editingTarget.teamName}
                                onChange={(e) =>
                                  setEditingTarget((prev) =>
                                    prev ? { ...prev, teamName: e.target.value } : prev
                                  )
                                }
                                placeholder="مثال: فريق جماليات العمارة التراثية"
                                className="w-full px-3 py-2 text-sm bg-[#0b1118] border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={savingMetadata}
                              onClick={() => void handleSaveMetadata()}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg cursor-pointer"
                            >
                              {savingMetadata ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {savingMetadata
                                  ? 'جاري الحفظ وتحديث الغلاف...'
                                  : item.status === 'COMPLETED'
                                    ? 'حفظ وتحديث غلاف PDF'
                                    : 'حفظ التعديلات'}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={savingMetadata}
                              onClick={() => setEditingTarget(null)}
                              className="px-3.5 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#111a24] border border-white/12 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="pt-4 border-t border-white/10 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs sm:text-sm">
                          <div className="space-y-2">
                            <div className="font-bold text-[#f0f4f8]">
                              الطلاب المشاركون وتوزيع الأسئلة
                            </div>
                            <ul className="space-y-1.5 text-[#cbd5e1]">
                              {item.participants.map((p) => (
                                <li
                                  key={p.index}
                                  className="p-2.5 rounded-lg bg-[#162230] border border-white/10"
                                >
                                  <div className="font-semibold text-[#f0f4f8]">
                                    {p.name}
                                  </div>
                                  <div className="text-xs text-[#94a3b8] mt-0.5">
                                    الأسئلة المسندة:{' '}
                                    <span className="text-[#00e5a3]">
                                      {(Array.isArray(p.questionNumbers) ? p.questionNumbers : [])
                                        .map((q) => `س${q}`)
                                        .join('، ') || 'غير محدد'}
                                    </span>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="space-y-2">
                            <div className="font-bold text-[#f0f4f8]">
                              الأسئلة البحثية الخمسة
                            </div>
                            <ol className="space-y-1.5 list-decimal list-inside text-[#cbd5e1]">
                              {item.questions.map((q, idx) => (
                                <li
                                  key={idx}
                                  className="p-2.5 rounded-lg bg-[#162230] border border-white/10"
                                >
                                  {q}
                                </li>
                              ))}
                            </ol>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {totalRequestPages > 1 && (
                <div className="px-4 py-3 rounded-xl border border-white/12 bg-[#111a24] flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="text-[#94a3b8] tabular-nums">
                    صفحة {safeRequestsPage} من {totalRequestPages} (عرض {paginatedRequests.length} من أصل {requests.length} بحث)
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeRequestsPage <= 1}
                      onClick={() => setRequestsPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                    >
                      السابق
                    </button>
                    <button
                      type="button"
                      disabled={safeRequestsPage >= totalRequestPages}
                      onClick={() => setRequestsPage((p) => Math.min(totalRequestPages, p + 1))}
                      className="px-3 py-1.5 font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 rounded-lg hover:bg-[#1e2d3d] disabled:opacity-40 cursor-pointer"
                    >
                      التالي
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Standalone PowerPoint Orders Section */}
          {pptxOrders.length > 0 && (
            <section className="space-y-4">
              <h2 className="font-display text-lg font-bold text-[#f0f4f8] flex items-center gap-2">
                <Presentation className="w-5 h-5 text-[#38bdf8]" />
                <span>عروض الباوربوينت التقديمية — PPTX ({pptxOrders.length})</span>
              </h2>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {pptxOrders.map((order) => {
                  const topBorder =
                    order.status === 'COMPLETED'
                      ? 'border-t-[#00e5a3]'
                      : order.status === 'GENERATING' || order.status === 'FAILED'
                        ? 'border-t-[#a855f7]'
                        : order.status === 'PENDING_PAYMENT_REVIEW'
                          ? 'border-t-[#f59e0b]'
                          : 'border-t-[#f43f5e]';

                  return (
                    <article
                      key={order.id}
                      className={`bg-[#111a24] border border-white/12 border-t-[3px] ${topBorder} rounded-2xl p-5 space-y-4`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94a3b8]">
                            <span className="font-mono-code font-bold text-[#38bdf8] tabular-nums">
                              {order.pptxCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[#00e5a3]">{order.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{order.slideCount} شريحة</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{order.paymentAmountEgp} ج.م</span>
                          </div>
                          <h3 className="font-display text-base sm:text-lg font-bold text-[#f0f4f8] line-clamp-2">
                            {order.title}
                          </h3>
                          <div className="text-xs text-[#94a3b8]">
                            {order.sourceType === 'EXISTING_RESEARCH' || order.sourceType === 'RESEARCH_ID'
                              ? 'مُحول من بحث مكتمل على المنصة'
                              : `من ملف مرفوع: ${order.sourceOriginalName || 'ملف البحث'}`}
                          </div>
                        </div>

                        <div className="shrink-0">
                          <StatusDisplay status={order.status} />
                        </div>
                      </div>

                      {order.status === 'PENDING_PAYMENT_REVIEW' && (
                        <div className="p-3 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 text-xs text-[#fde68a]">
                          طلب الباوربوينت قيد مراجعة الإيصال من الإدارة، وسيبدأ التوليد فور الاعتماد.
                        </div>
                      )}

                      {(order.status === 'GENERATING' || order.status === 'FAILED') && (
                        <StudentCalmWaitingBox subject={order.subject} />
                      )}

                      {order.status === 'REJECTED' && order.rejectionReason && (
                        <div className="p-3 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs text-[#fda4af]">
                          <strong>سبب الرفض:</strong> {order.rejectionReason}
                        </div>
                      )}

                      <div className="pt-3 border-t border-white/10 flex flex-wrap items-center gap-2.5">
                        {order.status === 'COMPLETED' && (
                          <button
                            type="button"
                            disabled={downloadingPptxKey === `pptx-${order.id}`}
                            onClick={() => void handleDownloadStandalonePptx(order)}
                            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#38bdf8] hover:bg-[#7dd3fc] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                          >
                            {downloadingPptxKey === `pptx-${order.id}` ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Download className="w-3.5 h-3.5" />
                            )}
                            <span>تحميل العرض (.pptx)</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            void handleOpenProof(
                              `/api/requests/pptx/${order.id}/proof`,
                              `إثبات الدفع — ${order.pptxCode}`,
                              order.receiptUrl
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-xl transition-colors cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>إيصال الدفع</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Proof Preview Modal */}
      {proofPreview && (
        <div
          className="fixed inset-0 z-50 bg-[#05080d]/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[#111a24] rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-white/15">
            <div className="px-5 py-4 border-b border-white/12 bg-[#162230] flex items-center justify-between">
              <h3 className="font-bold text-[#f0f4f8] text-sm sm:text-base">
                {proofPreview.title}
              </h3>
              <button
                type="button"
                onClick={() => {
                  if (proofPreview.url.startsWith('blob:')) {
                    URL.revokeObjectURL(proofPreview.url);
                  }
                  setProofPreview(null);
                }}
                className="p-1.5 rounded-lg text-[#94a3b8] hover:text-[#f0f4f8] hover:bg-white/10 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex-1 overflow-auto bg-[#0b1118] flex items-center justify-center">
              {proofPreview.mimeType.includes('pdf') ? (
                <iframe
                  src={proofPreview.url}
                  title={proofPreview.title}
                  className="w-full h-[70vh] rounded-lg border border-white/12 bg-white"
                />
              ) : (
                <img
                  src={proofPreview.url}
                  alt={proofPreview.title}
                  className="max-h-[72vh] w-auto object-contain rounded-lg border border-white/10"
                />
              )}
            </div>
          </div>
        </div>
      )}
      <PdfReadyModal
        readyPdf={readyPdf}
        onClose={() => {
          setReadyPdf((prev) => {
            if (prev?.directDownloadUrl?.startsWith('blob:')) {
              URL.revokeObjectURL(prev.directDownloadUrl);
            }
            return null;
          });
        }}
      />
    </div>
  );
}
