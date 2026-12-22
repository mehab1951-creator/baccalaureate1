import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  FileText,
  Loader2,
  MessageCircle,
  Presentation,
  Send,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  fetchMyResearches,
  submitPptxOrderJson,
  uploadFileInChunks,
  verifyPaymentReceipt,
} from '../lib/api';
import { compressReceiptImageToJpg, uploadReceiptToCloudStorage } from '../lib/cloudStorage';
import { syncSinglePptxOrderToCloud } from '../lib/cloudSync';
import { notifyPlatformDataChanged } from '../lib/firebase';
import { prepareProofFileForUpload } from '../lib/imageCompress';
import {
  isLanguagesSchoolInput,
  resolveFrontendSubjectLanguageSpec,
  validateRealStudentNameFrontend,
} from '../lib/subjectUtils';
import type {
  AuthUser,
  PaymentMethod,
  PptxOrderItem,
  PublicConfig,
  ResearchRequestItem,
} from '../types';

interface PowerPointFormProps {
  token: string;
  user: AuthUser;
  config: PublicConfig;
  preselectedRequestId?: number | null;
  onClearPreselectedRequestId?: () => void;
  onViewMyResearches: () => void;
}

const SLIDE_COUNT_OPTIONS = [11, 12, 13, 14, 15] as const;

function validateSenderPhoneInput(raw: string): {
  valid: boolean;
  cleaned: string;
  error?: string;
} {
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const westernDigits = '0123456789';
  let converted = raw.trim();
  for (let i = 0; i < arabicDigits.length; i += 1) {
    converted = converted.replaceAll(arabicDigits[i], westernDigits[i]);
  }
  const digits = converted.replace(/[^\d]/g, '');
  if (!raw.trim() || digits.length === 0) {
    return {
      valid: false,
      cleaned: '',
      error: 'يرجى إدخال رقم الهاتف الذي تم التحويل منه قبل تأكيد الطلب.',
    };
  }
  const normalized =
    digits.startsWith('20') && digits.length === 12 && digits[2] === '1'
      ? `0${digits.slice(2)}`
      : digits.startsWith('0020') && digits.length === 14
        ? `0${digits.slice(4)}`
        : digits;
  if (normalized.length < 10 || normalized.length > 20) {
    return {
      valid: false,
      cleaned: normalized,
      error: 'يرجى إدخال رقم هاتف صحيح لا يقل عن 10 أرقام للرقم الذي تم التحويل منه.',
    };
  }
  return { valid: true, cleaned: normalized };
}

export function PowerPointForm({
  token,
  user,
  config,
  preselectedRequestId,
  onClearPreselectedRequestId,
  onViewMyResearches,
}: PowerPointFormProps) {
  const [completedResearches, setCompletedResearches] = useState<ResearchRequestItem[]>([]);
  const [loadingResearches, setLoadingResearches] = useState(true);

  const [sourceType, setSourceType] = useState<'EXISTING_RESEARCH' | 'UPLOADED_FILE'>(
    preselectedRequestId ? 'EXISTING_RESEARCH' : 'UPLOADED_FILE'
  );
  const [selectedRequestId, setSelectedRequestId] = useState<string>(
    preselectedRequestId ? String(preselectedRequestId) : ''
  );

  const [subject, setSubject] = useState('');
  const [studySystem, setStudySystem] = useState<'ARABIC' | 'LANGUAGES'>('ARABIC');
  const [title, setTitle] = useState('');
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const documentInputRef = useRef<HTMLInputElement | null>(null);

  const [slideCount, setSlideCount] = useState<number>(11);
  const [studentName, setStudentName] = useState(user.fullName || '');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('VODAFONE_CASH');
  const [senderPhone, setSenderPhone] = useState('');
  const [senderPhoneError, setSenderPhoneError] = useState<string | null>(null);

  const [proofFile, setProofFile] = useState<File | null>(null);
  const [receiptToken, setReceiptToken] = useState<string | null>(null);
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);
  const proofInputRef = useRef<HTMLInputElement | null>(null);

  const [copiedNumber, setCopiedNumber] = useState<PaymentMethod | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<PptxOrderItem | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingResearches(true);
    fetchMyResearches(token)
      .then((res) => {
        if (!active) return;
        const fromPackages = (res.packages || []).flatMap((p) => p.researches || []);
        const all = [...(res.requests || []), ...fromPackages].filter(
          (r) => r.status === 'COMPLETED'
        );
        const deduped = Array.from(new Map(all.map((r) => [r.id, r])).values());
        setCompletedResearches(deduped);

        if (preselectedRequestId) {
          const matched = deduped.find((r) => r.id === preselectedRequestId);
          if (matched) {
            setSourceType('EXISTING_RESEARCH');
            setSelectedRequestId(String(matched.id));
            setSubject(matched.subject);
            setTitle(matched.researchTitle);
          }
          onClearPreselectedRequestId?.();
        } else if (deduped.length > 0 && !selectedRequestId) {
          setSourceType('EXISTING_RESEARCH');
          setSelectedRequestId(String(deduped[0].id));
        }
      })
      .catch(() => {
        if (active) setCompletedResearches([]);
      })
      .finally(() => {
        if (active) setLoadingResearches(false);
      });

    return () => {
      active = false;
    };
  }, [token, preselectedRequestId]);

  const price11To12 = config.pptxPrice11To12Egp ?? 15;
  const price13To15 = config.pptxPrice13To15Egp ?? 20;
  const totalAmountEgp = slideCount <= 12 ? price11To12 : price13To15;

  const selectedResearchObj = useMemo(
    () =>
      completedResearches.find((r) => String(r.id) === selectedRequestId) || null,
    [completedResearches, selectedRequestId]
  );

  const effectivePptxStudySystem: 'ARABIC' | 'LANGUAGES' = useMemo(() => {
    if (sourceType === 'EXISTING_RESEARCH' && selectedResearchObj) {
      const trackCtx = `${selectedResearchObj.trackLabel || ''} ${selectedResearchObj.schoolName || ''}`;
      return isLanguagesSchoolInput(trackCtx) ? 'LANGUAGES' : 'ARABIC';
    }
    return studySystem;
  }, [sourceType, selectedResearchObj, studySystem]);

  const activePptxSubject =
    sourceType === 'EXISTING_RESEARCH' && selectedResearchObj
      ? selectedResearchObj.subject
      : subject.trim();

  const pptxLangSpec = useMemo(
    () => resolveFrontendSubjectLanguageSpec(activePptxSubject || 'البحث', effectivePptxStudySystem),
    [activePptxSubject, effectivePptxStudySystem]
  );

  const handleCopyNumber = async (method: PaymentMethod, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedNumber(method);
      setTimeout(() => setCopiedNumber(null), 2000);
    } catch {
      // ignore clipboard errors in restricted browsers
    }
  };

  const handleSelectProof = async (file: File | null) => {
    setError(null);
    setReceiptToken(null);
    if (!file) {
      setProofFile(null);
      return;
    }

    const prepared = await prepareProofFileForUpload(file).catch(() => file);
    const compressed = await compressReceiptImageToJpg(prepared).catch(() => prepared);
    setProofFile(compressed);
    setVerifyingReceipt(true);
    try {
      const verified = await verifyPaymentReceipt(token, compressed);
      setReceiptToken(verified.receiptToken);
    } catch (err) {
      setReceiptToken(null);
      if (err instanceof ApiError) {
        setError(err.message);
      }
    } finally {
      setVerifyingReceipt(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const nameCheck = validateRealStudentNameFrontend(studentName);
    if (!nameCheck.valid) {
      setError(nameCheck.error || 'يرجى كتابة الاسم الحقيقي ثنائياً أو ثلاثياً.');
      return;
    }

    if (sourceType === 'EXISTING_RESEARCH') {
      if (!selectedResearchObj) {
        setError('يرجى اختيار البحث المكتمل المراد تحويله إلى عرض باوربوينت.');
        return;
      }
    } else {
      if (!documentFile) {
        setError('يرجى رفع ملف البحث (PDF أو DOCX أو TXT) بحد أقصى 15 ميجابايت.');
        return;
      }
      if (documentFile.size > 15 * 1024 * 1024) {
        setError('حجم ملف البحث يتجاوز 15 ميجابايت. يرجى ضغط الملف والمحاولة مجدداً.');
        return;
      }
      if (subject.trim().length < 2 || title.trim().length < 4) {
        setError('يرجى كتابة اسم المادة وعنوان العرض التقديمي بشكل واضح.');
        return;
      }
    }

    const senderPhoneCheck = validateSenderPhoneInput(senderPhone);
    if (!senderPhoneCheck.valid) {
      const msg =
        senderPhoneCheck.error ||
        'يرجى إدخال رقم الهاتف الذي تم التحويل منه (لا يقل عن 10 أرقام).';
      setSenderPhoneError(msg);
      setError(msg);
      return;
    }
    setSenderPhoneError(null);

    if (!proofFile && !receiptToken) {
      setError(`يرجى إرفاق صورة إيصال دفع مبلغ ${totalAmountEgp} ج.م أولاً.`);
      return;
    }

    setSubmitting(true);
    setUploadProgress(null);
    try {
      let sourceUploadToken: string | undefined;
      if (sourceType === 'UPLOADED_FILE' && documentFile) {
        setUploadProgress(0);
        sourceUploadToken = await uploadFileInChunks(
          token,
          documentFile,
          'PPTX_SOURCE',
          (pct) => setUploadProgress(pct)
        );
      }

      let proofUploadToken: string | undefined;
      if (!receiptToken && proofFile) {
        proofUploadToken = await uploadFileInChunks(token, proofFile, 'PROOF');
      }

      const res = await submitPptxOrderJson(token, {
        sourceType,
        slideCount,
        studentName: nameCheck.cleaned,
        paymentMethod,
        sender_phone: senderPhoneCheck.cleaned,
        studySystem: effectivePptxStudySystem,
        ...(sourceType === 'EXISTING_RESEARCH' && selectedResearchObj
          ? {
              sourceRequestId: selectedResearchObj.id,
              subject: selectedResearchObj.subject,
              title: selectedResearchObj.researchTitle,
            }
          : {
              subject: subject.trim(),
              title: title.trim(),
              sourceUploadToken,
            }),
        ...(receiptToken ? { receiptToken } : {}),
        ...(proofUploadToken ? { proofUploadToken } : {}),
      });
      const order = res.pptxOrder;

      // Best-effort cloud sync without blocking the student
      if (proofFile && order?.pptxCode) {
        const cloudKey = `pptx_ref_${order.pptxCode}`;
        void uploadReceiptToCloudStorage(cloudKey, proofFile)
          .then((uploaded) =>
            syncSinglePptxOrderToCloud({
              ...order,
              ownerPhone: order.ownerPhone || user.phone,
              receiptUrl: uploaded?.receiptUrl || order.receiptUrl || null,
            })
          )
          .catch(() => false);
      } else if (order?.pptxCode) {
        void syncSinglePptxOrderToCloud({
          ...order,
          ownerPhone: order.ownerPhone || user.phone,
        }).catch(() => false);
      }

      notifyPlatformDataChanged();
      setCreatedOrder(order);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر إرسال طلب الباوربوينت حالياً. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setUploadProgress(null);
      setSubmitting(false);
    }
  };

  if (createdOrder) {
    const whatsappUrl = buildWhatsAppSupportUrl(config, {
      referenceCode: createdOrder.pptxCode,
      studentPhone: user.phone,
      participationMode: 'INDIVIDUAL',
      participantsCount: 1,
      subject: `عرض باوربوينت — ${createdOrder.subject} (${createdOrder.slideCount} شريحة)`,
      researchTitle: createdOrder.title,
      amountEgp: createdOrder.paymentAmountEgp,
    });

    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
        <div className="bg-[#111a24] border border-[#00e5a3]/35 rounded-xl p-6 sm:p-8 text-center space-y-5">
          <div className="w-14 h-14 mx-auto rounded-xl bg-[#00e5a3]/15 border border-[#00e5a3]/40 text-[#00e5a3] flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div>
            <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
              تم استلام طلب عرض الباوربوينت بنجاح
            </h2>
            <p className="text-sm text-[#94a3b8] mt-1.5">
              سيتم مراجعة إيصال الدفع وتوليد العرض التقديمي ({createdOrder.slideCount} شريحة احترافية) فوراً في صفحة «أبحاثي».
            </p>
          </div>

          <div className="bg-[#0b1118] border border-white/12 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div>
              <div className="text-xs text-[#94a3b8]">الرقم المرجعي للطلب</div>
              <div className="font-mono-code font-bold text-[#00e5a3] text-base mt-0.5" dir="ltr">
                {createdOrder.pptxCode}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#94a3b8]">عدد الشرائح</div>
              <div className="font-bold text-white mt-0.5 tabular-nums">
                {createdOrder.slideCount} شريحة
              </div>
            </div>
            <div>
              <div className="text-xs text-[#94a3b8]">الرسوم المدفوعة</div>
              <div className="font-bold text-[#00e5a3] mt-0.5 tabular-nums">
                {createdOrder.paymentAmountEgp} ج.م
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={onViewMyResearches}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg transition-colors cursor-pointer"
            >
              <Presentation className="w-4 h-4" />
              <span>متابعة وتحميل من «أبحاثي»</span>
            </button>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-[#162230] border border-white/15 hover:border-[#00e5a3]/40 rounded-lg transition-colors"
            >
              <MessageCircle className="w-4 h-4 text-[#00e5a3]" />
              <span>إرسال المرجع للإدارة (واتساب)</span>
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
        {/* Header */}
        <div className="p-6 sm:p-8 border-b border-white/12 bg-gradient-to-l from-[#102424]/70 via-[#111a24] to-[#0f1722] flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#38bdf8]/15 border border-[#38bdf8]/35 text-[#38bdf8] flex items-center justify-center shrink-0">
              <Presentation className="w-6 h-6" />
            </div>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                إنشاء عرض تقديمي باوربوينت احترافي (PPTX) للبحث
              </h1>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1 leading-relaxed">
                حوّل بحثك المكتمل على المنصة أو ارفع ملف بحثك (PDF / DOCX / TXT) إلى عرض تقديمي جاهز للعرض المدرسي بصيغة PowerPoint مقاس 16:9.
              </p>
            </div>
          </div>

          <div className="shrink-0 bg-[#0b1118] border border-white/15 rounded-xl px-4 py-3 text-right">
            <div className="text-[11px] font-semibold text-[#94a3b8]">
              التكلفة الحالية ({slideCount} شريحة)
            </div>
            <div className="font-display text-2xl font-extrabold text-[#00e5a3] tabular-nums mt-0.5">
              {totalAmountEgp} ج.م
            </div>
            <div className="text-[11px] text-[#cbd5e1] tabular-nums">
              11–12 شريحة بـ {price11To12} ج.م · 13–15 شريحة بـ {price13To15} ج.م
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 sm:p-8 space-y-8">
          {error && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-sm text-[#fda4af]"
            >
              {error}
            </div>
          )}

          {/* Section 1: Source Type */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold text-[#00e5a3]">
              <Sparkles className="w-4 h-4" />
              <span>1. اختر مصدر محتوى العرض التقديمي</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <button
                type="button"
                onClick={() => setSourceType('EXISTING_RESEARCH')}
                className={`text-right p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                  sourceType === 'EXISTING_RESEARCH'
                    ? 'bg-[#102424]/80 border-[#00e5a3] ring-1 ring-[#00e5a3]/40'
                    : 'bg-[#0b1118]/75 border-white/12 hover:border-white/25'
                }`}
              >
                <FileText
                  className={`w-5 h-5 mt-0.5 shrink-0 ${
                    sourceType === 'EXISTING_RESEARCH' ? 'text-[#00e5a3]' : 'text-[#94a3b8]'
                  }`}
                />
                <div>
                  <div className="text-sm font-bold text-white">
                    من أبحاثي المكتملة على المنصة
                  </div>
                  <p className="text-xs text-[#94a3b8] mt-1 leading-relaxed">
                    تحويل مباشر لأي بحث تم توليده واكتماله في حسابك مع الحفاظ على محاور الأسئلة الخمسة.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSourceType('UPLOADED_FILE')}
                className={`text-right p-4 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${
                  sourceType === 'UPLOADED_FILE'
                    ? 'bg-[#0d1f30]/85 border-[#38bdf8] ring-1 ring-[#38bdf8]/40'
                    : 'bg-[#0b1118]/75 border-white/12 hover:border-white/25'
                }`}
              >
                <Upload
                  className={`w-5 h-5 mt-0.5 shrink-0 ${
                    sourceType === 'UPLOADED_FILE' ? 'text-[#38bdf8]' : 'text-[#94a3b8]'
                  }`}
                />
                <div>
                  <div className="text-sm font-bold text-white">
                    رفع ملف بحث خارجي (PDF / DOCX / TXT)
                  </div>
                  <p className="text-xs text-[#94a3b8] mt-1 leading-relaxed">
                    ارفع ملف بحثك الجاهز (حتى 15 ميجابايت) وسيلخصه الذكاء الاصطناعي في شرائح عرض مرتبة.
                  </p>
                </div>
              </button>
            </div>

            {sourceType === 'EXISTING_RESEARCH' ? (
              <div className="bg-[#0b1118] border border-white/12 rounded-xl p-4 space-y-2.5">
                <label
                  htmlFor="pptx-existing-research"
                  className="block text-sm font-semibold text-[#f0f4f8]"
                >
                  اختر البحث المكتمل
                </label>
                {loadingResearches ? (
                  <div className="flex items-center gap-2 text-xs text-[#94a3b8] py-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[#00e5a3]" />
                    <span>جاري تحميل أبحاثك المكتملة...</span>
                  </div>
                ) : completedResearches.length === 0 ? (
                  <div className="text-xs text-[#fde68a] bg-[#f59e0b]/10 border border-[#f59e0b]/25 rounded-lg p-3">
                    لا توجد أبحاث مكتملة في حسابك حالياً. يمكنك التبديل لخيار «رفع ملف بحث خارجي» أعلاه.
                  </div>
                ) : (
                  <select
                    id="pptx-existing-research"
                    value={selectedRequestId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedRequestId(nextId);
                      const found = completedResearches.find((r) => String(r.id) === nextId);
                      if (found) {
                        setSubject(found.subject);
                        setTitle(found.researchTitle);
                      }
                    }}
                    className="w-full px-3.5 py-2.5 text-sm bg-[#111a24] text-[#f0f4f8] border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                  >
                    {completedResearches.map((item) => (
                      <option key={item.id} value={String(item.id)}>
                        [{item.referenceCode}] {item.subject} — {item.researchTitle}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            ) : (
              <div className="bg-[#0b1118] border border-white/12 rounded-xl p-4 sm:p-5 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="pptx-subject"
                      className="block text-sm font-semibold text-[#f0f4f8] mb-1.5"
                    >
                      المادة الدراسية
                    </label>
                    <input
                      id="pptx-subject"
                      type="text"
                      list="pptx-subjects-list"
                      required={sourceType === 'UPLOADED_FILE'}
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="مثال: الفيزياء / الكيمياء / اللغة العربية"
                      className="w-full px-3.5 py-2.5 text-sm bg-[#111a24] text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:border-[#38bdf8]"
                    />
                    <datalist id="pptx-subjects-list">
                      {config.commonSubjects.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </div>

                  <div>
                    <label
                      htmlFor="pptx-title"
                      className="block text-sm font-semibold text-[#f0f4f8] mb-1.5"
                    >
                      عنوان البحث / العرض التقديمي
                    </label>
                    <input
                      id="pptx-title"
                      type="text"
                      dir={activePptxSubject ? pptxLangSpec.dir : 'auto'}
                      required={sourceType === 'UPLOADED_FILE'}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="اكتب عنوان البحث كاملاً ليظهر في الشريحة الافتتاحية"
                      className="w-full px-3.5 py-2.5 text-sm bg-[#111a24] text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:border-[#38bdf8]"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#cbd5e1]">
                    شعبة الطالب / نوع المدرسة (لمواد التخصص):
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setStudySystem('ARABIC')}
                      className={`p-2.5 rounded-lg border text-right transition-colors cursor-pointer ${
                        studySystem === 'ARABIC'
                          ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                          : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                      }`}
                    >
                      <div className="font-bold text-xs">مدارس عربي (حكومي)</div>
                      <div className="text-[11px] text-[#94a3b8] mt-0.5">
                        مواد التخصص بالعربية الفصيحة (واللغات الأجنبية بنفس لغتها)
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStudySystem('LANGUAGES')}
                      className={`p-2.5 rounded-lg border text-right transition-colors cursor-pointer ${
                        studySystem === 'LANGUAGES'
                          ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                          : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                      }`}
                    >
                      <div className="font-bold text-xs">مدارس اللغات (تجريبي / رسمي لغات)</div>
                      <div className="text-[11px] text-[#94a3b8] mt-0.5">
                        مواد التخصص بالإنجليزية الأكاديمية (العربية والتاريخ تظل بالعربية دائماً)
                      </div>
                    </button>
                  </div>
                  {activePptxSubject && (
                    <div className="text-xs text-[#38bdf8] font-semibold">
                      لغة العرض المحددة تلقائياً للمادة ({pptxLangSpec.localizedSubjectName}): {pptxLangSpec.languageNameAr}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-semibold text-[#f0f4f8] mb-1.5">
                    ملف البحث (PDF أو DOCX أو TXT — بحد أقصى 15 ميجابايت)
                  </label>
                  <input
                    ref={documentInputRef}
                    type="file"
                    accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setDocumentFile(f);
                      setError(null);
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => documentInputRef.current?.click()}
                    className="w-full px-4 py-4 rounded-xl border border-dashed border-[#38bdf8]/45 bg-[#111a24]/70 hover:bg-[#162230] text-sm text-[#e2e8f0] flex flex-col items-center justify-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Upload className="w-5 h-5 text-[#38bdf8]" />
                    <span className="font-semibold">
                      {documentFile
                        ? `تم اختيار: ${documentFile.name} (${(documentFile.size / (1024 * 1024)).toFixed(2)} MB)`
                        : 'اضغط لاختيار ملف البحث من جهازك'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Section 2: Slide Count & Student Name */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold text-[#00e5a3]">
              <FileSpreadsheet className="w-4 h-4" />
              <span>2. عدد الشرائح (تسعير تدريجي) واسم الطالب</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="md:col-span-7 bg-[#0b1118] border border-white/12 rounded-xl p-4 space-y-3">
                <div className="text-sm font-semibold text-white">
                  اختر عدد الشرائح المطلوب (من 11 إلى 15 شريحة)
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {SLIDE_COUNT_OPTIONS.map((count) => {
                    const price = count <= 12 ? price11To12 : price13To15;
                    const active = slideCount === count;
                    return (
                      <button
                        key={count}
                        type="button"
                        onClick={() => setSlideCount(count)}
                        className={`py-2.5 px-2 rounded-lg border text-center transition-all cursor-pointer ${
                          active
                            ? 'bg-[#00e5a3]/15 border-[#00e5a3] text-white'
                            : 'bg-[#111a24] border-white/12 text-[#94a3b8] hover:text-white'
                        }`}
                      >
                        <div className="text-base font-extrabold tabular-nums">
                          {count}
                        </div>
                        <div className="text-[11px] font-semibold text-[#00e5a3] tabular-nums mt-0.5">
                          {price} ج.م
                        </div>
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-[#94a3b8]">
                  يشمل العرض: شريحة عنوان رسمية، محاور الأسئلة، شرائح المحتوى والمباحث، النتائج، والتوصيات والمصادر بتصميم عربي متناسق 16:9.
                </p>
              </div>

              <div className="md:col-span-5 bg-[#0b1118] border border-white/12 rounded-xl p-4 space-y-2">
                <label
                  htmlFor="pptx-student-name"
                  className="block text-sm font-semibold text-white"
                >
                  اسم الطالب على الشريحة الافتتاحية
                </label>
                <input
                  id="pptx-student-name"
                  type="text"
                  required
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  placeholder="الاسم الثنائي أو الثلاثي"
                  className="w-full px-3.5 py-2.5 text-sm bg-[#111a24] text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                />
                <p className="text-[11px] text-[#94a3b8]">
                  يُكتب اسمك الحقيقي ثنائياً أو ثلاثياً في غلاف العرض التقديمي.
                </p>
              </div>
            </div>
          </section>

          {/* Section 3: Payment & Proof */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold text-[#00e5a3]">
                3. سداد الرسوم وإرفاق إيصال الدفع ({totalAmountEgp} ج.م)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div
                onClick={() => setPaymentMethod('VODAFONE_CASH')}
                className={`p-4 rounded-xl border cursor-pointer transition-all ${
                  paymentMethod === 'VODAFONE_CASH'
                    ? 'bg-[#1a0f14] border-[#ef4444]/70 ring-1 ring-[#ef4444]/30'
                    : 'bg-[#0b1118] border-white/12 hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">فودافون كاش</span>
                  <span className="text-xs font-bold text-[#f87171] tabular-nums">
                    {totalAmountEgp} ج.م
                  </span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 bg-black/35 px-3 py-2 rounded-lg border border-white/10">
                  <span className="font-mono-code text-sm font-bold text-white tabular-nums" dir="ltr">
                    {config.vodafoneCashNumber}
                  </span>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void handleCopyNumber('VODAFONE_CASH', config.vodafoneCashNumber);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#00e5a3] hover:text-white cursor-pointer"
                  >
                    {copiedNumber === 'VODAFONE_CASH' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>نسخ</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div
                onClick={() => setPaymentMethod('INSTAPAY')}
                className={`p-4 rounded-xl border cursor-pointer transition-all ${
                  paymentMethod === 'INSTAPAY'
                    ? 'bg-[#131129] border-[#a855f7]/70 ring-1 ring-[#a855f7]/30'
                    : 'bg-[#0b1118] border-white/12 hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">إنستا باي (InstaPay)</span>
                  <span className="text-xs font-bold text-[#c084fc] tabular-nums">
                    {totalAmountEgp} ج.م
                  </span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 bg-black/35 px-3 py-2 rounded-lg border border-white/10">
                  <span className="font-mono-code text-sm font-bold text-white tabular-nums" dir="ltr">
                    {config.instapayHandle}
                  </span>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void handleCopyNumber('INSTAPAY', config.instapayHandle);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#00e5a3] hover:text-white cursor-pointer"
                  >
                    {copiedNumber === 'INSTAPAY' ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>نسخ</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="bg-[#0b1118] border border-white/12 rounded-xl p-4">
              <label
                htmlFor="pptx-sender-phone"
                className="block text-sm font-semibold text-white mb-1.5"
              >
                رقم الهاتف الذي تم التحويل منه *
              </label>
              <input
                id="pptx-sender-phone"
                type="tel"
                inputMode="tel"
                dir="ltr"
                required
                value={senderPhone}
                onChange={(ev) => {
                  setSenderPhone(ev.target.value);
                  if (senderPhoneError) setSenderPhoneError(null);
                }}
                onInvalid={(ev) => {
                  ev.preventDefault();
                  const msg = 'يرجى إدخال رقم الهاتف الذي تم التحويل منه قبل تأكيد الطلب.';
                  setSenderPhoneError(msg);
                  setError(msg);
                  ev.currentTarget.focus();
                }}
                placeholder="01xxxxxxxxx"
                className="w-full px-3.5 py-2.5 text-sm bg-[#111a24] text-white placeholder:text-[#64748b] border border-white/15 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#00e5a3] focus:border-[#00e5a3] font-mono-code tabular-nums text-left"
              />
              {senderPhoneError && (
                <p role="alert" className="mt-1.5 text-xs font-semibold text-[#fda4af]">
                  {senderPhoneError}
                </p>
              )}
            </div>

            <div className="bg-[#0b1118] border border-white/12 rounded-xl p-4">
              <label className="block text-sm font-semibold text-white mb-2">
                صورة أو ملف PDF لإيصال الدفع
              </label>
              <input
                ref={proofInputRef}
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => {
                  void handleSelectProof(e.target.files?.[0] || null);
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={verifyingReceipt}
                onClick={() => proofInputRef.current?.click()}
                className="w-full px-4 py-4 rounded-xl border border-dashed border-[#00e5a3]/45 bg-[#111a24]/80 hover:bg-[#162230] text-sm text-[#e2e8f0] flex flex-col items-center justify-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
              >
                {verifyingReceipt ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-[#00e5a3]" />
                    <span>جاري فحص وتوثيق الإيصال...</span>
                  </>
                ) : (
                  <>
                    <Upload className="w-5 h-5 text-[#00e5a3]" />
                    <span className="font-semibold">
                      {proofFile
                        ? `تم إرفاق: ${proofFile.name}`
                        : `اضغط لرفع إيصال تحويل ${totalAmountEgp} ج.م`}
                    </span>
                  </>
                )}
              </button>
              {receiptToken && (
                <div className="mt-2 text-xs text-[#00e5a3] flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>تم فحص الإيصال وتجهيزه للإرسال.</span>
                </div>
              )}
            </div>
          </section>

          <div className="pt-2">
            <button
              type="submit"
              disabled={submitting || verifyingReceipt}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm sm:text-base font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>
                    {uploadProgress !== null && uploadProgress < 100
                      ? `جاري رفع الملف بأمان (${uploadProgress}%)...`
                      : 'جاري تسجيل الطلب وفحص الإيصال...'}
                  </span>
                </>
              ) : (
                <>
                  <Send className="w-5 h-5" />
                  <span>
                    تأكيد وإرسال طلب الباوربوينت ({slideCount} شريحة · {totalAmountEgp} ج.م)
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
