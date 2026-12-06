import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Eye,
  Loader2,
  Play,
  RefreshCw,
  Search,
  X,
  XCircle,
  AlertTriangle,
  Layers,
} from 'lucide-react';
import {
  ApiError,
  approveAndGeneratePackage,
  approveAndGenerateResearch,
  fetchAdminRequests,
  fetchProtectedBlob,
  rejectPackageRequest,
  rejectResearchRequest,
  triggerProtectedDownload,
} from '../lib/api';
import type {
  AdminStats,
  PublicConfig,
  RequestStatus,
  ResearchPackageItem,
  ResearchRequestItem,
} from '../types';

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
};

function AdminStatusLabel({ status }: { status: RequestStatus }) {
  switch (status) {
    case 'PENDING_PAYMENT_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-amber-600" />
          <span>بانتظار مراجعة الدفع</span>
        </span>
      );
    case 'GENERATING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-800 whitespace-nowrap">
          <Loader2 className="w-3.5 h-3.5 text-teal-700 animate-spin" />
          <span>جاري إعداد البحث</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
          <span>جاهز للتحميل</span>
        </span>
      );
    case 'REJECTED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-red-800 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 text-red-600" />
          <span>مرفوض</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-red-800 whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
          <span>تعذر التوليد</span>
        </span>
      );
  }
}

type ProofTarget =
  | { kind: 'single'; item: ResearchRequestItem }
  | { kind: 'package'; item: ResearchPackageItem };

type RejectTarget =
  | { kind: 'single'; item: ResearchRequestItem }
  | { kind: 'package'; item: ResearchPackageItem };

export function AdminDashboard({ token, config }: AdminDashboardProps) {
  const [requests, setRequests] = useState<ResearchRequestItem[]>([]);
  const [packages, setPackages] = useState<ResearchPackageItem[]>([]);
  const [stats, setStats] = useState<AdminStats>(INITIAL_STATS);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'PACKAGES' | 'SINGLES'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [proofModal, setProofModal] = useState<{
    target: ProofTarget;
    url: string;
    mimeType: string;
  } | null>(null);

  const [rejectModalTarget, setRejectModalTarget] =
    useState<RejectTarget | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [detailsReq, setDetailsReq] = useState<ResearchRequestItem | null>(null);

  const loadRequests = useCallback(async () => {
    try {
      const res = await fetchAdminRequests(token, statusFilter);
      setRequests(res.requests);
      setPackages(res.packages || []);
      setStats(res.stats);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل طلبات لوحة الإدارة.');
      }
    } finally {
      setLoading(false);
    }
  }, [token, statusFilter]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  // Auto-poll every 4s while any single or package job is generating
  useEffect(() => {
    const hasGenerating =
      stats.generating > 0 ||
      requests.some((r) => r.status === 'GENERATING') ||
      packages.some(
        (p) =>
          p.status === 'GENERATING' ||
          p.researches.some((r) => r.status === 'GENERATING')
      );
    if (!hasGenerating) return;
    const timer = setInterval(() => {
      void loadRequests();
    }, 4000);
    return () => clearInterval(timer);
  }, [stats.generating, requests, packages, loadRequests]);

  useEffect(() => {
    return () => {
      if (proofModal) {
        URL.revokeObjectURL(proofModal.url);
      }
    };
  }, [proofModal]);

  const handleOpenProof = async (target: ProofTarget) => {
    setError(null);
    const urlPath =
      target.kind === 'package'
        ? `/api/requests/packages/${target.item.id}/proof`
        : `/api/requests/${target.item.id}/proof`;
    try {
      const { blob, mimeType } = await fetchProtectedBlob(token, urlPath);
      if (proofModal) {
        URL.revokeObjectURL(proofModal.url);
      }
      const url = URL.createObjectURL(blob);
      setProofModal({ target, url, mimeType });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر فتح ملف إثبات الدفع.');
      }
    }
  };

  const handleApproveAndGenerate = async (reqItem: ResearchRequestItem) => {
    setActionKey(`single-${reqItem.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await approveAndGenerateResearch(token, reqItem.id);
      setNotice(
        `تم اعتماد الدفع للطلب ${reqItem.referenceCode}: ${res.message}`
      );
      await loadRequests();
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

  const handleApprovePackage = async (pkgItem: ResearchPackageItem) => {
    setActionKey(`pkg-${pkgItem.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await approveAndGeneratePackage(token, pkgItem.id);
      setNotice(
        `تم اعتماد الباكدج ${pkgItem.packageCode}: ${res.message}`
      );
      await loadRequests();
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

  const handleConfirmReject = async () => {
    if (!rejectModalTarget) return;
    const key =
      rejectModalTarget.kind === 'package'
        ? `pkg-${rejectModalTarget.item.id}`
        : `single-${rejectModalTarget.item.id}`;
    setActionKey(key);
    setError(null);
    setNotice(null);
    try {
      if (rejectModalTarget.kind === 'package') {
        await rejectPackageRequest(
          token,
          rejectModalTarget.item.id,
          rejectReason.trim()
        );
        setNotice(`تم رفض الباكدج ${rejectModalTarget.item.packageCode}.`);
      } else {
        await rejectResearchRequest(
          token,
          rejectModalTarget.item.id,
          rejectReason.trim()
        );
        setNotice(`تم رفض الطلب ${rejectModalTarget.item.referenceCode}.`);
      }
      setRejectModalTarget(null);
      setRejectReason('');
      await loadRequests();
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

  const handleDownloadPdf = async (reqItem: ResearchRequestItem) => {
    try {
      await triggerProtectedDownload(
        token,
        `/api/requests/${reqItem.id}/pdf`,
        `${config.platformName}-${reqItem.referenceCode}.pdf`
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل ملف PDF.');
      }
    }
  };

  const q = searchQuery.trim().toLowerCase();

  const filteredRequests = requests.filter((item) => {
    if (!q) return true;
    return (
      item.referenceCode.toLowerCase().includes(q) ||
      item.studentName.toLowerCase().includes(q) ||
      (item.ownerPhone || '').includes(q) ||
      item.subject.toLowerCase().includes(q) ||
      item.researchTitle.toLowerCase().includes(q)
    );
  });

  const filteredPackages = packages.filter((pkg) => {
    if (!q) return true;
    return (
      pkg.packageCode.toLowerCase().includes(q) ||
      pkg.studentName.toLowerCase().includes(q) ||
      (pkg.ownerPhone || '').includes(q) ||
      pkg.trackLabel.toLowerCase().includes(q) ||
      pkg.fourthSubject.toLowerCase().includes(q) ||
      pkg.researches.some(
        (r) =>
          r.referenceCode.toLowerCase().includes(q) ||
          r.researchTitle.toLowerCase().includes(q)
      )
    );
  });

  const showPackages = typeFilter === 'ALL' || typeFilter === 'PACKAGES';
  const showSingles = typeFilter === 'ALL' || typeFilter === 'SINGLES';

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            لوحة إدارة منصة {config.platformName}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            مراجعة إثباتات الدفع ({config.researchPriceEgp} ج.م للمادة · {config.packagePriceEgp} ج.م لباكدج الـ 4 مواد)، واعتماد توليد ملفات PDF.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadRequests()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          <span>تحديث الطلبات</span>
        </button>
      </div>

      {/* 4-Column Summary KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">إجمالي الطلبات</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
            {stats.total}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">بانتظار مراجعة الدفع</div>
          <div className="text-2xl font-bold text-amber-700 tabular-nums mt-1">
            {stats.pending}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">جاري إعداد البحث</div>
          <div className="text-2xl font-bold text-teal-800 tabular-nums mt-1">
            {stats.generating}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">مكتمل وجاهز للتحميل</div>
          <div className="text-2xl font-bold text-emerald-700 tabular-nums mt-1">
            {stats.completed}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 text-sm text-teal-900">
          {notice}
        </div>
      )}

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col gap-3 bg-white border border-slate-200 rounded-xl p-3">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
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
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === tab.key
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {[
                { key: 'ALL', label: 'الكل' },
                { key: 'PACKAGES', label: `باكدج 4 مواد (${packages.length})` },
                { key: 'SINGLES', label: `مادة واحدة (${requests.length})` },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() =>
                    setTypeFilter(t.key as 'ALL' | 'PACKAGES' | 'SINGLES')
                  }
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    typeFilter === t.key
                      ? 'bg-white text-teal-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[230px] flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بالمرجع أو الهاتف أو المادة..."
                className="w-full pr-9 pl-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 4-Subject Packages Section */}
      {showPackages && filteredPackages.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
            <Layers className="w-5 h-5 text-teal-700" />
            <span>طلبات باكدج الـ 4 مواد ({filteredPackages.length})</span>
          </h2>

          <div className="space-y-4">
            {filteredPackages.map((pkg) => (
              <div
                key={pkg.id}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-bold text-teal-800 tabular-nums">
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
                        · {pkg.paymentAmountEgp} ج.م
                      </span>
                    </div>

                    <div className="font-bold text-slate-900 text-base">
                      {pkg.studentName}{' '}
                      <span
                        dir="ltr"
                        className="text-xs font-normal text-slate-500 tabular-nums mr-2"
                      >
                        {pkg.ownerPhone || '—'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-500">
                      {pkg.schoolName} — {pkg.educationalAdmin} ·{' '}
                      {pkg.participationMode === 'INDIVIDUAL'
                        ? 'فردي (1 طالب)'
                        : `جماعي (${pkg.participants.length} طلاب)`}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <AdminStatusLabel status={pkg.status} />

                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenProof({ kind: 'package', item: pkg })
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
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
                        onClick={() => void handleApprovePackage(pkg)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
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

                    {pkg.status === 'PENDING_PAYMENT_REVIEW' && (
                      <button
                        type="button"
                        disabled={actionKey === `pkg-${pkg.id}`}
                        onClick={() => {
                          setRejectModalTarget({ kind: 'package', item: pkg });
                          setRejectReason('');
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>رفض الباكدج</span>
                      </button>
                    )}
                  </div>
                </div>

                {pkg.status === 'REJECTED' && pkg.rejectionReason && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                    {pkg.rejectionReason}
                  </div>
                )}

                {/* 4 Child Subject Cards */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                  {pkg.researches.map((child) => (
                    <div
                      key={child.id}
                      className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between gap-2.5"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1 text-[11px] text-slate-500">
                          <span className="font-bold text-teal-800">
                            {child.subject}
                          </span>
                          <span className="tabular-nums">{child.referenceCode}</span>
                        </div>
                        <div className="text-xs font-semibold text-slate-900 line-clamp-2">
                          {child.researchTitle}
                        </div>
                        <div className="pt-1">
                          <AdminStatusLabel status={child.status} />
                        </div>
                        {child.status === 'COMPLETED' && (
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {child.wordCount.toLocaleString('ar-EG')} كلمة ·{' '}
                            {child.pageCount} صفحة
                          </div>
                        )}
                        {child.status === 'FAILED' && child.generationError && (
                          <div className="text-[11px] text-red-700 leading-snug break-words">
                            {child.generationError}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setDetailsReq(child)}
                          className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                        >
                          الأسئلة
                        </button>

                        {child.status === 'COMPLETED' && (
                          <button
                            type="button"
                            onClick={() => void handleDownloadPdf(child)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>PDF</span>
                          </button>
                        )}

                        {child.status === 'FAILED' && (
                          <button
                            type="button"
                            disabled={actionKey === `single-${child.id}`}
                            onClick={() => void handleApproveAndGenerate(child)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-md cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            <span>إعادة</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Single Requests Table */}
      {showSingles && (
        <section className="space-y-3">
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            طلبات المادة الواحدة ({filteredRequests.length})
          </h2>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">
                جاري تحميل الطلبات...
              </div>
            ) : filteredRequests.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                لا توجد طلبات مادة واحدة مطابقة للتصفية الحالية.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs sm:text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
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
                  <tbody className="divide-y divide-slate-100">
                    {filteredRequests.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/70 align-top">
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="font-bold text-slate-900 tabular-nums">
                            {item.referenceCode}
                          </div>
                          <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                            #{item.id}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 sm:px-4 min-w-[130px]">
                          <div className="font-semibold text-slate-900">
                            {item.studentName}
                          </div>
                          <div
                            dir="ltr"
                            className="text-xs text-slate-500 tabular-nums text-right mt-0.5"
                          >
                            {item.ownerPhone || '—'}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 sm:px-4 min-w-[180px] max-w-xs">
                          <div className="font-semibold text-teal-800">
                            {item.subject}
                          </div>
                          <div className="text-slate-800 line-clamp-2 mt-0.5">
                            {item.researchTitle}
                          </div>
                          <button
                            type="button"
                            onClick={() => setDetailsReq(item)}
                            className="text-xs font-semibold text-slate-500 hover:text-teal-800 underline mt-1 cursor-pointer"
                          >
                            عرض الأسئلة الخمسة والمشاركين
                          </button>
                        </td>

                        <td className="py-3.5 px-3 sm:px-4 whitespace-nowrap">
                          <div className="font-semibold text-slate-800">
                            {item.participationMode === 'INDIVIDUAL'
                              ? 'فردي (1 طالب)'
                              : `جماعي (${item.participants.length} طلاب)`}
                          </div>
                        </td>

                        <td className="py-3.5 px-3 sm:px-4 whitespace-nowrap space-y-1.5">
                          <div className="text-xs text-slate-700 tabular-nums">
                            {item.paymentMethod === 'VODAFONE_CASH'
                              ? 'فودافون كاش'
                              : 'إنستا باي'}{' '}
                            · {item.paymentAmountEgp} ج.م
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void handleOpenProof({ kind: 'single', item })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>معاينة الإيصال</span>
                          </button>
                        </td>

                        <td className="py-3.5 px-3 sm:px-4 space-y-1 min-w-[160px]">
                          <AdminStatusLabel status={item.status} />
                          {item.status === 'COMPLETED' && (
                            <div className="text-xs text-slate-500 tabular-nums">
                              {item.wordCount.toLocaleString('ar-EG')} كلمة ·{' '}
                              {item.pageCount} صفحة
                            </div>
                          )}
                          {item.status === 'FAILED' && item.generationError && (
                            <div className="text-xs text-red-700 max-w-[240px] leading-relaxed break-words">
                              {item.generationError}
                            </div>
                          )}
                          {item.status === 'REJECTED' && item.rejectionReason && (
                            <div className="text-xs text-red-700 max-w-[240px] leading-relaxed break-words">
                              {item.rejectionReason}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col gap-1.5">
                            {(item.status === 'PENDING_PAYMENT_REVIEW' ||
                              item.status === 'FAILED' ||
                              item.status === 'REJECTED') && (
                              <button
                                type="button"
                                disabled={actionKey === `single-${item.id}`}
                                onClick={() => void handleApproveAndGenerate(item)}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg cursor-pointer"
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

                            {item.status === 'PENDING_PAYMENT_REVIEW' && (
                              <button
                                type="button"
                                disabled={actionKey === `single-${item.id}`}
                                onClick={() => {
                                  setRejectModalTarget({ kind: 'single', item });
                                  setRejectReason('');
                                }}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 hover:bg-red-100 rounded-lg cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>رفض الطلب</span>
                              </button>
                            )}

                            {item.status === 'COMPLETED' && (
                              <button
                                type="button"
                                onClick={() => void handleDownloadPdf(item)}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-bold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>تحميل PDF</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Proof Modal (supports Image + PDF for both Single & Package) */}
      {proofModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                  معاينة إثبات الدفع —{' '}
                  {proofModal.target.kind === 'package'
                    ? proofModal.target.item.packageCode
                    : proofModal.target.item.referenceCode}
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">
                  {proofModal.target.item.studentName} ·{' '}
                  {proofModal.target.item.proofOriginalName} ·{' '}
                  {proofModal.target.item.paymentAmountEgp} ج.م
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofModal.url);
                  setProofModal(null);
                }}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-auto bg-slate-50 flex items-center justify-center">
              {proofModal.mimeType.includes('pdf') ? (
                <iframe
                  src={proofModal.url}
                  title="معاينة إيصال PDF"
                  className="w-full h-[68vh] rounded-lg border border-slate-200 bg-white"
                />
              ) : (
                <img
                  src={proofModal.url}
                  alt="صورة إثبات الدفع"
                  className="max-h-[68vh] w-auto object-contain rounded-lg"
                />
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
              <a
                href={proofModal.url}
                download={proofModal.target.item.proofOriginalName}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تنزيل الإيصال</span>
              </a>

              {proofModal.target.item.status === 'PENDING_PAYMENT_REVIEW' && (
                <button
                  type="button"
                  onClick={() => {
                    const current = proofModal.target;
                    URL.revokeObjectURL(proofModal.url);
                    setProofModal(null);
                    if (current.kind === 'package') {
                      void handleApprovePackage(current.item);
                    } else {
                      void handleApproveAndGenerate(current.item);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {proofModal.target.kind === 'package'
                      ? 'موافقة وتوليد الـ 4 أبحاث الآن'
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
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 border border-slate-200">
            <h3 className="font-bold text-slate-900 text-base">
              رفض{' '}
              {rejectModalTarget.kind === 'package'
                ? `الباكدج ${rejectModalTarget.item.packageCode}`
                : `الطلب ${rejectModalTarget.item.referenceCode}`}
            </h3>
            <div>
              <label
                htmlFor="reject-reason"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                سبب الرفض (اختياري — يظهر للطالب)
              </label>
              <textarea
                id="reject-reason"
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="مثال: صورة التحويل غير واضحة أو لم يصل المبلغ..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={Boolean(actionKey)}
                onClick={() => void handleConfirmReject()}
                className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-lg cursor-pointer"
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
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                تفاصيل البحث — {detailsReq.referenceCode}
              </h3>
              <button
                type="button"
                onClick={() => setDetailsReq(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-auto space-y-5 text-sm">
              <div>
                <div className="text-xs text-slate-500">المادة والعنوان</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {detailsReq.subject} — {detailsReq.researchTitle}
                </div>
                <div className="text-xs text-slate-600 mt-1">
                  {detailsReq.schoolName} · {detailsReq.educationalAdmin}
                </div>
              </div>

              <div>
                <div className="font-bold text-slate-900 mb-2">
                  المشاركون ({detailsReq.participants.length})
                </div>
                <div className="space-y-2">
                  {detailsReq.participants.map((p) => (
                    <div
                      key={p.index}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-semibold text-slate-900">
                          {p.name}
                        </span>
                        {p.phone && (
                          <span className="text-xs text-slate-500 mr-2 tabular-nums">
                            ({p.phone})
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-semibold text-teal-800">
                        الأسئلة: {p.questionNumbers.map((q) => `س${q}`).join('، ')}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-bold text-slate-900 mb-2">
                  الأسئلة الخمسة للبحث
                </div>
                <ol className="space-y-2 list-decimal list-inside">
                  {detailsReq.questions.map((q, idx) => (
                    <li
                      key={idx}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-800"
                    >
                      {q}
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
