import { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Download,
  MessageCircle,
  Plus,
  ChevronDown,
  ChevronUp,
  Eye,
  X,
  Layers,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  fetchMyResearches,
  fetchProtectedBlob,
  triggerProtectedDownload,
} from '../lib/api';
import type {
  AuthUser,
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
}

function StatusDisplay({ status }: { status: ResearchRequestItem['status'] }) {
  switch (status) {
    case 'PENDING_PAYMENT_REVIEW':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-amber-800">
          <Clock className="w-4 h-4 text-amber-600 shrink-0" />
          <span>بانتظار مراجعة الدفع</span>
        </span>
      );
    case 'GENERATING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-teal-800">
          <Loader2 className="w-4 h-4 text-teal-700 animate-spin shrink-0" />
          <span>جاري إعداد البحث</span>
        </span>
      );
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>جاهز للتحميل</span>
        </span>
      );
    case 'REJECTED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-red-800">
          <XCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>مرفوض</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-red-800">
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
          <span>تعذر التوليد</span>
        </span>
      );
  }
}

export function MyResearches({
  token,
  user,
  config,
  onStartNew,
  onStartPackage,
}: MyResearchesProps) {
  const [requests, setRequests] = useState<ResearchRequestItem[]>([]);
  const [packages, setPackages] = useState<ResearchPackageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [expandedPkgId, setExpandedPkgId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [proofPreview, setProofPreview] = useState<{
    url: string;
    mimeType: string;
    title: string;
  } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await fetchMyResearches(token);
      setRequests(res.requests);
      setPackages(res.packages || []);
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

  // Poll automatically while any research or package is generating
  useEffect(() => {
    const hasGenerating =
      requests.some((r) => r.status === 'GENERATING') ||
      packages.some(
        (p) =>
          p.status === 'GENERATING' ||
          p.researches.some((r) => r.status === 'GENERATING')
      );
    if (!hasGenerating) return;
    const timer = setInterval(() => {
      void loadData();
    }, 5000);
    return () => clearInterval(timer);
  }, [requests, packages, loadData]);

  useEffect(() => {
    return () => {
      if (proofPreview) {
        URL.revokeObjectURL(proofPreview.url);
      }
    };
  }, [proofPreview]);

  const handleDownloadPdf = async (item: ResearchRequestItem) => {
    setDownloadingId(item.id);
    setError(null);
    try {
      await triggerProtectedDownload(
        token,
        `/api/requests/${item.id}/pdf`,
        `${config.platformName}-${item.referenceCode}.pdf`
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر تحميل ملف PDF.');
      }
    } finally {
      setDownloadingId(null);
    }
  };

  const handleOpenProof = async (urlPath: string, title: string) => {
    try {
      const { blob, mimeType } = await fetchProtectedBlob(token, urlPath);
      if (proofPreview) {
        URL.revokeObjectURL(proofPreview.url);
      }
      const url = URL.createObjectURL(blob);
      setProofPreview({
        url,
        mimeType,
        title,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر فتح إثبات الدفع.');
      }
    }
  };

  const hasNothing = requests.length === 0 && packages.length === 0;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-6 mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            أبحاثي على منصة {config.platformName}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            متابعة حالة مراجعة الدفع وتحميل ملفات PDF الجاهزة للأبحاث الفردية وباكدجات الـ 4 مواد.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onStartPackage}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Layers className="w-4 h-4" />
            <span>باكدج 4 مواد ({config.packagePriceEgp} ج.م)</span>
          </button>

          <button
            type="button"
            onClick={onStartNew}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>طلب بحث مادة واحدة</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          {[1, 2].map((n) => (
            <div
              key={n}
              className="h-32 bg-white border border-slate-200 rounded-2xl animate-pulse"
            />
          ))}
        </div>
      ) : hasNothing ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
          <h2 className="text-lg font-bold text-slate-900">
            لا توجد طلبات أبحاث مسجلة بعد
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            ابدأ بإنشاء طلب بحث لمادة واحدة ({config.researchPriceEgp} ج.م) أو اطلب باكدج الـ 4 مواد الكامل حسب مسارك ({config.packagePriceEgp} ج.م).
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onStartNew}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-white bg-teal-700 hover:bg-teal-800 rounded-xl transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إنشاء بحث مادة واحدة</span>
            </button>
            <button
              type="button"
              onClick={onStartPackage}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-xl transition-colors cursor-pointer"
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
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-5 h-5 text-teal-700" />
                <span>باكدجات الـ 4 مواد الكاملة ({packages.length})</span>
              </h2>

              <div className="space-y-5">
                {packages.map((pkg) => {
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

                  return (
                    <article
                      key={pkg.id}
                      className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-1.5">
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
                              ({pkg.paymentAmountEgp} ج.م)
                            </span>
                          </div>

                          <h3 className="text-lg sm:text-xl font-bold text-slate-900">
                            باكدج 4 أبحاث — {pkg.studentName}
                          </h3>

                          <div className="text-xs text-slate-500">
                            {pkg.schoolName} — {pkg.educationalAdmin} ·{' '}
                            {pkg.participationMode === 'INDIVIDUAL'
                              ? 'بحث فردي (طالب واحد)'
                              : `بحث جماعي (${pkg.participants.length} طلاب)`}
                          </div>
                        </div>

                        <div className="flex flex-col items-start lg:items-end gap-1.5 shrink-0">
                          <StatusDisplay status={pkg.status} />
                          <div className="text-xs text-slate-500 tabular-nums">
                            المكتمل: {completedCount} من {pkg.researches.length} أبحاث
                          </div>
                        </div>
                      </div>

                      {pkg.status === 'GENERATING' && (
                        <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs sm:text-sm text-teal-900">
                          تم اعتماد الدفع! جاري الآن إعداد الأبحاث الأربعة بالتتابع (العربية، الإنجليزية، التاريخ، و{pkg.fourthSubject}). يظهر زر تحميل PDF لكل مادة فور اكتمالها مباشرةً.
                        </div>
                      )}

                      {pkg.status === 'REJECTED' && pkg.rejectionReason && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900">
                          <strong>سبب الرفض:</strong> {pkg.rejectionReason}
                        </div>
                      )}

                      {/* 4 Child Subject Cards */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {pkg.researches.map((child, idx) => (
                          <div
                            key={child.id}
                            className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3"
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-teal-800">
                                  {idx + 1}. {child.subject}
                                </span>
                                <span className="text-[11px] text-slate-500 tabular-nums">
                                  {child.referenceCode}
                                </span>
                              </div>
                              <div className="font-semibold text-sm text-slate-900 line-clamp-2">
                                {child.researchTitle}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <StatusDisplay status={child.status} />
                                {child.status === 'COMPLETED' && (
                                  <span className="text-xs text-slate-500 tabular-nums">
                                    {child.wordCount.toLocaleString('ar-EG')} كلمة ·{' '}
                                    {child.pageCount} صفحة
                                  </span>
                                )}
                              </div>
                              {child.status === 'FAILED' && child.generationError && (
                                <p className="text-xs text-red-700 leading-relaxed">
                                  {child.generationError}
                                </p>
                              )}
                            </div>

                            {child.status === 'COMPLETED' && (
                              <button
                                type="button"
                                disabled={downloadingId === child.id}
                                onClick={() => handleDownloadPdf(child)}
                                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5" />
                                <span>
                                  {downloadingId === child.id
                                    ? 'جاري التحميل...'
                                    : `تحميل PDF (${child.subject})`}
                                </span>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Package Actions */}
                      <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleOpenProof(
                                `/api/requests/packages/${pkg.id}/proof`,
                                `إثبات الدفع — ${pkg.packageCode}`
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض إيصال الدفع</span>
                          </button>

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl transition-colors"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>متابعة عبر واتساب</span>
                          </a>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedPkgId(isExpanded ? null : pkg.id)
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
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

                      {isExpanded && (
                        <div className="pt-4 border-t border-slate-100 space-y-5 text-xs sm:text-sm">
                          <div>
                            <div className="font-bold text-slate-900 mb-2">
                              الطلاب المشاركون وتوزيع الأسئلة
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {pkg.participants.map((p) => (
                                <div
                                  key={p.index}
                                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200"
                                >
                                  <div className="font-semibold text-slate-900">
                                    {p.name}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5">
                                    الأسئلة المسندة:{' '}
                                    {p.questionNumbers.map((q) => `س${q}`).join('، ')}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {pkg.researches.map((child) => (
                              <div
                                key={child.id}
                                className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2"
                              >
                                <div className="font-bold text-teal-900">
                                  {child.subject} — {child.researchTitle}
                                </div>
                                <ol className="space-y-1 list-decimal list-inside text-xs text-slate-700">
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
            </section>
          )}

          {/* Standalone Requests Section */}
          {requests.length > 0 && (
            <section className="space-y-4">
              {packages.length > 0 && (
                <h2 className="text-lg font-bold text-slate-900">
                  طلبات الأبحاث الفردية — مادة واحدة ({requests.length})
                </h2>
              )}

              <div className="space-y-5">
                {requests.map((item) => {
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

                  return (
                    <article
                      key={item.id}
                      className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-bold text-slate-700 tabular-nums">
                              {item.referenceCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{item.subject}</span>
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
                          </div>

                          <h2 className="text-lg sm:text-xl font-bold text-slate-900 leading-snug">
                            {item.researchTitle}
                          </h2>

                          <div className="text-xs text-slate-500">
                            {item.schoolName} — {item.educationalAdmin}
                          </div>
                        </div>

                        <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
                          <StatusDisplay status={item.status} />
                          {item.status === 'COMPLETED' && (
                            <div className="text-xs text-slate-500 tabular-nums">
                              {item.wordCount.toLocaleString('ar-EG')} كلمة ·{' '}
                              {item.pageCount.toLocaleString('ar-EG')} صفحة A4
                            </div>
                          )}
                        </div>
                      </div>

                      {item.status === 'GENERATING' && (
                        <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs sm:text-sm text-teal-900">
                          تم اعتماد الدفع! جاري الآن كتابة المقدمة والمباحث الخمسة المستقلة والخاتمة وتجهيز ملف PDF ({config.minPages}–{config.maxPages} صفحة). تتحدث هذه الصفحة تلقائياً عند الانتهاء.
                        </div>
                      )}

                      {item.status === 'REJECTED' && item.rejectionReason && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900">
                          <strong>سبب الرفض:</strong> {item.rejectionReason}
                        </div>
                      )}

                      {item.status === 'FAILED' && (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900">
                          {item.generationError ||
                            'حدث عطل مؤقت أثناء إعداد البحث. يرجى التواصل مع الإدارة لإعادة التوليد.'}
                        </div>
                      )}

                      {/* Actions Row */}
                      <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          {item.status === 'COMPLETED' && (
                            <button
                              type="button"
                              disabled={downloadingId === item.id}
                              onClick={() => handleDownloadPdf(item)}
                              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
                            >
                              <Download className="w-4 h-4" />
                              <span>
                                {downloadingId === item.id
                                  ? 'جاري التحميل...'
                                  : 'تحميل ملف PDF'}
                              </span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              handleOpenProof(
                                `/api/requests/${item.id}/proof`,
                                `إثبات الدفع — ${item.referenceCode}`
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض إيصال الدفع</span>
                          </button>

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl transition-colors"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>متابعة عبر واتساب</span>
                          </a>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedId(isExpanded ? null : item.id)
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          <span>{isExpanded ? 'إخفاء التفاصيل' : 'عرض الأسئلة والمشاركين'}</span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs sm:text-sm">
                          <div className="space-y-2">
                            <div className="font-bold text-slate-900">
                              الطلاب المشاركون وتوزيع الأسئلة
                            </div>
                            <ul className="space-y-1.5 text-slate-700">
                              {item.participants.map((p) => (
                                <li
                                  key={p.index}
                                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200"
                                >
                                  <div className="font-semibold text-slate-900">
                                    {p.name}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5">
                                    الأسئلة المسندة:{' '}
                                    {p.questionNumbers.map((q) => `س${q}`).join('، ')}
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>

                          <div className="space-y-2">
                            <div className="font-bold text-slate-900">
                              الأسئلة البحثية الخمسة
                            </div>
                            <ol className="space-y-1.5 list-decimal list-inside text-slate-700">
                              {item.questions.map((q, idx) => (
                                <li
                                  key={idx}
                                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200"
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
            </section>
          )}
        </div>
      )}

      {/* Proof Preview Modal */}
      {proofPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                {proofPreview.title}
              </h3>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofPreview.url);
                  setProofPreview(null);
                }}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex-1 overflow-auto bg-slate-50 flex items-center justify-center">
              {proofPreview.mimeType.includes('pdf') ? (
                <iframe
                  src={proofPreview.url}
                  title={proofPreview.title}
                  className="w-full h-[70vh] rounded-lg border border-slate-200 bg-white"
                />
              ) : (
                <img
                  src={proofPreview.url}
                  alt={proofPreview.title}
                  className="max-h-[72vh] w-auto object-contain rounded-lg"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
