import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Sparkles,
  Users,
  User,
  Plus,
  Trash2,
  Copy,
  Check,
  Upload,
  FileText,
  MessageCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Lock,
  Presentation,
  Printer,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  submitResearchRequest,
  suggestResearchQuestions,
  verifyPaymentReceipt,
} from '../lib/api';
import {
  compressReceiptImageToJpg,
  uploadReceiptToCloudStorage,
} from '../lib/cloudStorage';
import { notifyPlatformDataChanged } from '../lib/firebase';
import { safeOrderIdForRef, syncSingleOrderRecordToCloud } from '../lib/cloudSync';
import { prepareProofFileForUpload } from '../lib/imageCompress';
import {
  isLanguagesSchoolInput,
  isSpecializationSubjectFrontend,
  resolveFrontendSubjectLanguageSpec,
} from '../lib/subjectUtils';
import type {
  AuthUser,
  FormFillMode,
  ParticipantItem,
  ParticipationMode,
  PaymentMethod,
  PublicConfig,
  ResearchRequestItem,
  VerifiedReceiptResult,
} from '../types';

interface NewResearchFormProps {
  token: string;
  user: AuthUser;
  config: PublicConfig;
  onViewMyResearches: () => void;
}

const ARABIC_ORDINALS = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];

function isAdminPlaceholderName(name: string, role?: string): boolean {
  const norm = name
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
  if (
    role === 'ADMIN' &&
    (!norm ||
      norm.includes('مدير منصه') ||
      norm.includes('مدير النظام') ||
      norm.includes('admin'))
  ) {
    return true;
  }
  return (
    norm.includes('مدير منصه بكالوريا') ||
    norm.includes('مدير المنصه') ||
    norm.includes('مدير النظام') ||
    norm === 'ادمن' ||
    norm === 'admin' ||
    norm.includes('platform manager')
  );
}

const SINGLE_SUBJECT_SYSTEM_PAIR: Record<string, string> = {
  'الرياضيات البحتة': 'Pure Mathematics (لغات)',
  'Pure Mathematics (لغات)': 'الرياضيات البحتة',
  'الرياضيات التطبيقية': 'Applied Mathematics (لغات)',
  'Applied Mathematics (لغات)': 'الرياضيات التطبيقية',
  'الفيزياء': 'Physics (لغات)',
  'Physics (لغات)': 'الفيزياء',
  'الكيمياء': 'Chemistry (لغات)',
  'Chemistry (لغات)': 'الكيمياء',
  'البرمجة': 'Programming / Computer Science (لغات)',
  'Programming / Computer Science (لغات)': 'البرمجة',
  'الأحياء': 'Biology (لغات)',
  'Biology (لغات)': 'الأحياء',
  'إدارة الأعمال والاقتصاد': 'Business & Economics (لغات)',
  'Business & Economics (لغات)': 'إدارة الأعمال والاقتصاد',
  'المحاسبة والرياضيات المالية': 'Accounting & Financial Math (لغات)',
  'Accounting & Financial Math (لغات)': 'المحاسبة والرياضيات المالية',
};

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

export function NewResearchForm({
  token,
  user,
  config,
  onViewMyResearches,
}: NewResearchFormProps) {
  const defaultStudentName = isAdminPlaceholderName(user.fullName, user.role)
    ? ''
    : user.fullName;

  const [studentName, setStudentName] = useState(defaultStudentName);
  const [schoolName, setSchoolName] = useState('');
  const [educationalAdmin, setEducationalAdmin] = useState('');
  const [studySystem, setStudySystem] = useState<'ARABIC' | 'LANGUAGES'>('ARABIC');
  const [studySystemManuallySet, setStudySystemManuallySet] = useState(false);
  const [subject, setSubject] = useState(config.commonSubjects[0] || '');
  const [customSubject, setCustomSubject] = useState('');
  const [researchTitle, setResearchTitle] = useState('');
  const [mainResearchQuestion, setMainResearchQuestion] = useState('');
  const [teamName, setTeamName] = useState('');
  const [supervisorName, setSupervisorName] = useState('');

  const [participationMode, setParticipationMode] =
    useState<ParticipationMode>('INDIVIDUAL');
  const [participants, setParticipants] = useState<ParticipantItem[]>([
    {
      index: 1,
      name: defaultStudentName,
      phone: user.role === 'ADMIN' ? '' : user.phone,
      role: 'الباحث الرئيسي',
      questionNumbers: [1, 2, 3, 4, 5],
    },
  ]);

  const [questions, setQuestions] = useState<string[]>(['', '', '', '', '']);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestSuccess, setSuggestSuccess] = useState<string | null>(null);

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('VODAFONE_CASH');
  const [senderPhone, setSenderPhone] = useState('');
  const [senderPhoneError, setSenderPhoneError] = useState<string | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [verifiedProofFile, setVerifiedProofFile] = useState<File | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [receiptState, setReceiptState] = useState<VerifiedReceiptResult | null>(null);
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const receiptCheckSeqRef = useRef(0);
  const [soloNameEditedManually, setSoloNameEditedManually] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRequest, setSubmittedRequest] =
    useState<ResearchRequestItem | null>(null);

  const [formFillMode, setFormFillMode] = useState<FormFillMode>('AI_AUTO');
  const [includePptx, setIncludePptx] = useState(false);
  const [pptxSlideCount, setPptxSlideCount] = useState<number>(11);

  const effectiveSubject = subject === '__CUSTOM__' ? customSubject.trim() : subject;
  const canAddPptx = isSpecializationSubjectFrontend(effectiveSubject);
  const pptxAddon11To12 =
    config.pptxAddon11To12Egp ?? (config.blackFridayPromo?.active ? 10 : 15);
  const pptxAddon13To15 =
    config.pptxAddon13To15Egp ?? (config.blackFridayPromo?.active ? 15 : 20);
  const pptxAddonCost =
    includePptx && canAddPptx
      ? pptxSlideCount <= 12
        ? pptxAddon11To12
        : pptxAddon13To15
      : 0;
  const totalFeeEgp = config.researchPriceEgp + pptxAddonCost;

  useEffect(() => {
    if (!canAddPptx && includePptx) {
      setIncludePptx(false);
    }
  }, [canAddPptx, includePptx]);

  const activeLangSpec = resolveFrontendSubjectLanguageSpec(
    effectiveSubject,
    studySystem,
    schoolName
  );
  const activeResearchLang = activeLangSpec.code;

  const handleSelectStudySystem = (nextSystem: 'ARABIC' | 'LANGUAGES') => {
    setStudySystem(nextSystem);
    setStudySystemManuallySet(true);
    if (subject !== '__CUSTOM__') {
      const paired = SINGLE_SUBJECT_SYSTEM_PAIR[subject];
      if (paired && config.commonSubjects.includes(paired)) {
        const pairedIsLang = paired.includes('(لغات)');
        if (
          (nextSystem === 'LANGUAGES' && pairedIsLang) ||
          (nextSystem === 'ARABIC' && !pairedIsLang)
        ) {
          setSubject(paired);
        }
      }
    }
  };

  useEffect(() => {
    return () => {
      if (proofPreviewUrl) {
        URL.revokeObjectURL(proofPreviewUrl);
      }
    };
  }, [proofPreviewUrl]);

  const handleModeChange = (mode: ParticipationMode) => {
    setParticipationMode(mode);
    const safeLeaderName = isAdminPlaceholderName(studentName)
      ? ''
      : studentName.trim() || defaultStudentName;
    const safeLeaderPhone = user.role === 'ADMIN' ? '' : user.phone;
    if (mode === 'INDIVIDUAL') {
      setSoloNameEditedManually(false);
      setParticipants([
        {
          index: 1,
          name: safeLeaderName,
          phone: safeLeaderPhone,
          role: 'الباحث الرئيسي',
          questionNumbers: [1, 2, 3, 4, 5],
        },
      ]);
    } else {
      setParticipants([
        {
          index: 1,
          name: safeLeaderName,
          phone: safeLeaderPhone,
          role: 'منسق المجموعة',
          questionNumbers: [1, 2, 3],
        },
        {
          index: 2,
          name: '',
          phone: '',
          role: 'عضو مشارك',
          questionNumbers: [4, 5],
        },
      ]);
    }
  };

  const handleAddGroupStudent = () => {
    if (participants.length >= config.maxGroupStudents) return;
    const nextIdx = participants.length + 1;
    setParticipants((prev) => [
      ...prev,
      {
        index: nextIdx,
        name: '',
        phone: '',
        role: 'عضو مشارك',
        questionNumbers: nextIdx <= 5 ? [nextIdx] : [],
      },
    ]);
  };

  const handleRemoveGroupStudent = (idx: number) => {
    if (participants.length <= 2) return;
    setParticipants((prev) =>
      prev
        .filter((_, i) => i !== idx)
        .map((item, i) => ({ ...item, index: i + 1 }))
    );
  };

  const handleAutoDistributeQuestions = () => {
    setParticipants((prev) =>
      prev.map((member, memberIdx) => {
        const assigned: number[] = [];
        for (let q = 1; q <= config.questionsCount; q += 1) {
          if ((q - 1) % prev.length === memberIdx) {
            assigned.push(q);
          }
        }
        return { ...member, questionNumbers: assigned };
      })
    );
  };

  const toggleStudentQuestion = (studentIdx: number, questionNumber: number) => {
    setParticipants((prev) =>
      prev.map((member, i) => {
        if (i !== studentIdx) return member;
        const exists = member.questionNumbers.includes(questionNumber);
        const nextQuestions = exists
          ? member.questionNumbers.filter((q) => q !== questionNumber)
          : [...member.questionNumbers, questionNumber].sort((a, b) => a - b);
        return { ...member, questionNumbers: nextQuestions };
      })
    );
  };

  const scrollToPaymentProofSection = () => {
    const el = document.getElementById('payment-proof-section');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleSuggestQuestions = async () => {
    setError(null);
    setSuggestError(null);
    setSuggestSuccess(null);

    if (!receiptState?.receiptToken) {
      setSuggestError(
        'ميزة اقتراح الأسئلة مقفلة حالياً: يرجى سداد الرسوم ورفع إيصال الدفع في القسم (4) أولاً لتفعيل الخدمة.'
      );
      scrollToPaymentProofSection();
      return;
    }

    if (receiptState.remainingSuggestUses <= 0) {
      setSuggestError(
        `تم استنفاد الحد الأقصى لمحاولات الاقتراح لهذا الإيصال (${receiptState.maxSuggestUses} محاولات). يمكنك تعديل الأسئلة يدوياً أدناه.`
      );
      return;
    }

    if (effectiveSubject.length < 2) {
      setSuggestError('يرجى تحديد أو كتابة اسم المادة الدراسية في القسم (1) أولاً.');
      return;
    }

    if (researchTitle.trim().length < 5) {
      setSuggestError('يرجى كتابة عنوان البحث (5 أحرف على الأقل) أولاً لاقتراح 5 أسئلة دقيقة.');
      return;
    }

    setSuggesting(true);
    try {
      const res = await suggestResearchQuestions(token, {
        subject: effectiveSubject,
        researchTitle: researchTitle.trim(),
        receiptToken: receiptState.receiptToken,
        schoolName: schoolName.trim(),
        studySystem,
      });
      setQuestions(res.questions);
      if (res.mainResearchQuestion?.trim()) {
        setMainResearchQuestion(res.mainResearchQuestion.trim());
      }
      if (
        typeof res.suggestUses === 'number' &&
        typeof res.maxSuggestUses === 'number' &&
        typeof res.remainingSuggestUses === 'number'
      ) {
        setReceiptState({
          receiptToken: receiptState.receiptToken,
          suggestUses: res.suggestUses,
          maxSuggestUses: res.maxSuggestUses,
          remainingSuggestUses: res.remainingSuggestUses,
        });
      } else {
        setReceiptState((prev) =>
          prev
            ? {
                ...prev,
                suggestUses: prev.suggestUses + 1,
                remainingSuggestUses: Math.max(0, prev.remainingSuggestUses - 1),
              }
            : prev
        );
      }
      setSuggestSuccess(
        'تم اقتراح السؤال الرئيسي و5 أسئلة بحثية فرعية مرتبطة بعنوان البحث بنجاح. يمكنك تعديل أي سؤال أو اعتماده كما هو.'
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setSuggestError(err.message);
      } else {
        setSuggestError('تعذر اقتراح الأسئلة تلقائياً. يمكنك المحاولة مرة أخرى أو كتابة الأسئلة يدوياً.');
      }
    } finally {
      setSuggesting(false);
    }
  };

  const handleCopy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    const seq = ++receiptCheckSeqRef.current;

    if (proofPreviewUrl) {
      URL.revokeObjectURL(proofPreviewUrl);
      setProofPreviewUrl(null);
    }
    setProofFile(file);
    setVerifiedProofFile(null);
    setReceiptState(null);
    setReceiptError(null);
    setSuggestError(null);

    if (!file) return;

    if (file.type.startsWith('image/')) {
      setProofPreviewUrl(URL.createObjectURL(file));
    }

    if (file.size > 10 * 1024 * 1024) {
      setReceiptError('حجم ملف إثبات الدفع يتجاوز 10 ميجابايت. يرجى اختيار ملف أصغر.');
      return;
    }

    setVerifyingReceipt(true);
    try {
      const prepared = await prepareProofFileForUpload(file);
      const readyProofFile = await compressReceiptImageToJpg(prepared);
      const verified = await verifyPaymentReceipt(token, readyProofFile);
      if (receiptCheckSeqRef.current !== seq) return;
      setVerifiedProofFile(readyProofFile);
      setReceiptState(verified);
    } catch (err) {
      if (receiptCheckSeqRef.current !== seq) return;
      setReceiptState(null);
      setReceiptError(
        err instanceof ApiError
          ? err.message
          : 'تعذر التحقق من إيصال الدفع. يرجى التأكد من صيغة الملف (صورة أو PDF) وإعادة المحاولة.'
      );
    } finally {
      if (receiptCheckSeqRef.current === seq) {
        setVerifyingReceipt(false);
      }
    }
  };

  const coveredQuestionSet = new Set(
    participants.flatMap((p) => p.questionNumbers)
  );
  const missingQuestions = [1, 2, 3, 4, 5].filter(
    (q) => !coveredQuestionSet.has(q)
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (studentName.trim().length < 3 || isAdminPlaceholderName(studentName)) {
      setError('يرجى كتابة الاسم الحقيقي للطالب / مقدم الطلب كاملاً (3 أحرف على الأقل).');
      return;
    }

    if (schoolName.trim().length < 2 || educationalAdmin.trim().length < 2) {
      setError('يرجى كتابة اسم المدرسة والإدارة التعليمية بشكل صحيح.');
      return;
    }

    if (effectiveSubject.length < 2 || researchTitle.trim().length < 5) {
      setError('يرجى اختيار المادة الدراسية وكتابة عنوان البحث بشكل كامل.');
      return;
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

    if (!proofFile) {
      setError(
        `يرجى إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${totalFeeEgp} جنيه مصري قبل الإرسال.`
      );
      return;
    }

    if (proofFile.size > 10 * 1024 * 1024) {
      setError('حجم ملف إثبات الدفع يتجاوز 10 ميجابايت. يرجى اختيار صورة أصغر.');
      return;
    }

    if (participationMode === 'INDIVIDUAL') {
      const soloName = (participants[0]?.name || '').trim();
      if (soloName.length < 3 || isAdminPlaceholderName(soloName)) {
        setError('يرجى كتابة الاسم الحقيقي للطالب كاملاً في قسم نظام المشاركة (3 أحرف على الأقل).');
        return;
      }
    } else {
      const shortMember = participants.find(
        (p) => p.name.trim().length < 3 || isAdminPlaceholderName(p.name)
      );
      if (shortMember) {
        setError(`يرجى كتابة الاسم الحقيقي الكامل للطالب رقم ${shortMember.index} في المجموعة.`);
        return;
      }
      const unassignedMember = participants.find((p) => p.questionNumbers.length === 0);
      if (unassignedMember) {
        setError(`يرجى تحديد سؤال واحد على الأقل للطالب (${unassignedMember.name}).`);
        return;
      }
      if (missingQuestions.length > 0) {
        setError(
          `يرجى إسناد جميع الأسئلة الخمسة لطلاب المجموعة (الأسئلة غير الموزعة: ${missingQuestions.join('، ')}).`
        );
        return;
      }
    }

    if (questions.some((q) => q.trim().length < 6)) {
      setError('يرجى التأكد من كتابة جميع الأسئلة الخمسة بشكل واضح.');
      return;
    }

    setSubmitting(true);
    try {
      const readyProofFile =
        verifiedProofFile ||
        (await compressReceiptImageToJpg(await prepareProofFileForUpload(proofFile)));
      const formData = new FormData();
      formData.append('studentName', studentName.trim());
      formData.append('schoolName', schoolName.trim());
      formData.append('educationalAdmin', educationalAdmin.trim());
      formData.append('studySystem', studySystem);
      formData.append('subject', effectiveSubject);
      formData.append('researchTitle', researchTitle.trim());
      if (mainResearchQuestion.trim()) {
        formData.append('mainResearchQuestion', mainResearchQuestion.trim());
      }
      if (teamName.trim()) {
        formData.append('teamName', teamName.trim());
      }
      if (supervisorName.trim()) {
        formData.append('supervisorName', supervisorName.trim());
      }
      formData.append('participationMode', participationMode);
      formData.append('formFillMode', formFillMode);
      formData.append('includePptx', includePptx && canAddPptx ? 'true' : 'false');
      if (includePptx && canAddPptx) {
        formData.append('pptxSlideCount', String(pptxSlideCount));
      }
      formData.append('participants', JSON.stringify(participants));
      formData.append(
        'questions',
        JSON.stringify(questions.map((q) => q.trim()))
      );
      formData.append('paymentMethod', paymentMethod);
      formData.append('sender_phone', senderPhoneCheck.cleaned);
      if (receiptState?.receiptToken) {
        formData.append('receiptToken', receiptState.receiptToken);
      } else {
        formData.append('proof', readyProofFile, readyProofFile.name);
      }

      const res = await submitResearchRequest(token, formData);
      setSubmittedRequest(res.request);
      void (async () => {
        try {
          const orderId = safeOrderIdForRef(
            res.request.referenceCode,
            `req_${res.request.id}`
          );
          const uploaded = await uploadReceiptToCloudStorage(orderId, readyProofFile);
          await syncSingleOrderRecordToCloud({
            kind: 'SINGLE',
            item: res.request,
            receiptUrl: uploaded?.receiptUrl ?? null,
          });
        } catch {
          // Ignore non-blocking cloud sync fallback
        } finally {
          notifyPlatformDataChanged();
        }
      })();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('حدث خطأ أثناء إرسال طلب البحث. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (submittedRequest) {
    const waUrl = buildWhatsAppSupportUrl(config, {
      referenceCode: submittedRequest.referenceCode,
      studentPhone: user.phone,
      participationMode: submittedRequest.participationMode,
      participantsCount: submittedRequest.participants.length,
      subject: submittedRequest.subject,
      researchTitle: submittedRequest.researchTitle,
      amountEgp: submittedRequest.paymentAmountEgp,
    });

    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <div className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-10 space-y-6">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-7 h-7 text-[#00e5a3] shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-[#00e5a3] mb-1">
                تم استلام طلبك وإيصال الدفع بنجاح
              </div>
              <h2 className="font-display text-2xl font-bold text-[#f0f4f8]">
                طلب بحث رقم <span className="font-mono-code text-[#38bdf8] tabular-nums">{submittedRequest.referenceCode}</span>
              </h2>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-2 text-sm text-[#cbd5e1]">
            <div>
              <span className="font-semibold text-[#f0f4f8]">المادة والعنوان:</span>{' '}
              {submittedRequest.subject} — {submittedRequest.researchTitle}
            </div>
            {submittedRequest.teamName && (
              <div>
                <span className="font-semibold text-[#f0f4f8]">اسم المجموعة / الفريق:</span>{' '}
                {submittedRequest.teamName}
              </div>
            )}
            {submittedRequest.supervisorName && (
              <div>
                <span className="font-semibold text-[#f0f4f8]">اسم المعلم / المشرف:</span>{' '}
                {submittedRequest.supervisorName}
              </div>
            )}
            <div>
              <span className="font-semibold text-[#f0f4f8]">نظام المشاركة:</span>{' '}
              {submittedRequest.participationMode === 'INDIVIDUAL'
                ? 'بحث فردي (طالب واحد — 5 أسئلة)'
                : `بحث جماعي (${submittedRequest.participants.length} طلاب)`}
            </div>
            <div>
              <span className="font-semibold text-[#f0f4f8]">الحالة الحالية:</span>{' '}
              بانتظار مراجعة الدفع من إدارة {config.platformName}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 flex items-start gap-2.5 text-xs sm:text-sm text-[#fde68a]">
            <Clock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <div>
              <strong>المدة المتوقعة لتجهيز البحث:</strong> يستغرق إعداد ومراجعة البحث من{' '}
              <span className="font-bold">ساعة واحدة حتى 72 ساعة</span>، وسيظهر ملف PDF جاهزاً للتحميل فور اكتماله في صفحة «أبحاثي».
            </div>
          </div>

          <p className="text-sm text-[#94a3b8] leading-relaxed">
            سيتم مراجعة إثبات الدفع ({submittedRequest.paymentAmountEgp} جنيه مصري) من قبل الإدارة، وبمجرد الاعتماد يبدأ إعداد البحث الكامل ({config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة، {config.minPages === config.maxPages ? `${config.minPages} صفحة PDF` : `${config.minPages}–${config.maxPages} صفحة PDF`}) خلال مدة تتراوح بين ساعة واحدة و72 ساعة ليظهر فوراً في صفحة «أبحاثي».
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-xl transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>التواصل مع الإدارة عبر واتساب للمراجعة السريعة</span>
            </a>

            <button
              type="button"
              onClick={onViewMyResearches}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-[#f0f4f8] bg-[#162230] border border-white/15 hover:bg-[#1e2d3d] rounded-xl transition-colors cursor-pointer"
            >
              <span>متابعة حالة الطلب في أبحاثي</span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const previewWhatsAppUrl = buildWhatsAppSupportUrl(config, {
    studentPhone: user.phone,
    participationMode,
    participantsCount: participants.length,
    subject: effectiveSubject,
    researchTitle: researchTitle.trim(),
    amountEgp: totalFeeEgp,
  });

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/12 pb-6">
        <div>
          <div className="text-xs font-semibold text-[#00e5a3] mb-1">
            منصة {config.platformName} · خدمة إعداد الأبحاث الأكاديمية
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#f0f4f8]">
            تقديم طلب بحث جديد (ثانية بكالوريا)
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-[#94a3b8]">
            <span>5 مباحث مستقلة لـ 5 أسئلة</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {config.minPages === config.maxPages ? `${config.minPages} صفحة PDF` : `${config.minPages}–${config.maxPages} صفحة PDF`}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-[#00e5a3] tabular-nums">
              الرسوم: {totalFeeEgp} جنيه مصري
              {config.blackFridayPromo?.active && config.regularResearchPriceEgp ? (
                <>
                  {' '}
                  <del className="text-[#64748b] font-normal">
                    {config.regularResearchPriceEgp + (includePptx && canAddPptx ? (pptxSlideCount <= 12 ? (config.regularPptxAddon11To12Egp ?? 15) : (config.regularPptxAddon13To15Egp ?? 20)) : 0)} ج.م
                  </del>
                </>
              ) : null}
            </span>
          </div>
        </div>

        <a
          href={previewWhatsAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          <MessageCircle className="w-4 h-4" />
          <span>واتساب الإدارة</span>
        </a>
      </div>

      <div className="mb-6 p-4 rounded-2xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 flex items-start gap-3 text-xs sm:text-sm text-[#fde68a]">
        <Clock className="w-5 h-5 text-[#f59e0b] shrink-0 mt-0.5" />
        <div className="leading-relaxed">
          <strong className="font-bold">تنويه مدة إعداد البحث:</strong> يستغرق مراجعة الطلب وتجهيز البحث كاملاً من{' '}
          <span className="font-bold underline decoration-[#f59e0b]">ساعة واحدة حتى 72 ساعة</span>{' '}
          من وقت إرسال الطلب وتأكيد الدفع.
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-sm text-[#fda4af]"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Section 1: Basic Student & Research Metadata */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="border-b border-white/10 pb-3">
            <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
              1. البيانات الدراسية وعنوان البحث
            </h2>
            <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
              تُطبع هذه البيانات رسمياً على صفحة الغلاف الأولى لملف البحث.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="res-student-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم صاحب الحساب / مقدم الطلب
              </label>
              <input
                id="res-student-name"
                type="text"
                required
                value={studentName}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setStudentName(nextName);
                  if (participationMode === 'INDIVIDUAL' && !soloNameEditedManually) {
                    setParticipants((prev) =>
                      prev.map((m, i) => (i === 0 ? { ...m, name: nextName } : m))
                    );
                  }
                }}
                placeholder="اكتب الاسم الثلاثي أو الرباعي للطالب..."
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="res-school"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المدرسة
              </label>
              <input
                id="res-school"
                type="text"
                required
                value={schoolName}
                onChange={(e) => {
                  const val = e.target.value;
                  setSchoolName(val);
                  if (!studySystemManuallySet && isLanguagesSchoolInput(val)) {
                    setStudySystem('LANGUAGES');
                  }
                }}
                placeholder="مثال: مدرسة السعيدية الثانوية أو مدرسة اللغات الرسمية"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="res-admin"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                الإدارة التعليمية
              </label>
              <input
                id="res-admin"
                type="text"
                required
                value={educationalAdmin}
                onChange={(e) => setEducationalAdmin(e.target.value)}
                placeholder="مثال: إدارة جنوب الجيزة التعليمية"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="res-subject"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                المادة الدراسية
              </label>
              <select
                id="res-subject"
                value={subject}
                onChange={(e) => {
                  const val = e.target.value;
                  setSubject(val);
                  if (!studySystemManuallySet) {
                    const specCheck = resolveFrontendSubjectLanguageSpec(val, 'ARABIC', '');
                    if (
                      specCheck.isSpecializationSubject &&
                      (val.includes('لغات') ||
                        /\b(math|physics|chemistry|biology|business|accounting|integrated|programming)\b/i.test(
                          val
                        ))
                    ) {
                      setStudySystem('LANGUAGES');
                    }
                  }
                }}
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              >
                {config.commonSubjects.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
                <option value="__CUSTOM__">مادة أخرى (إدخال يدوي)...</option>
              </select>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-2.5">
            <div className="text-sm font-semibold text-[#f0f4f8]">
              نظام الدراسة (ينطبق على مواد التخصص فقط: البرمجة، الفيزياء، الكيمياء، الأحياء، الرياضيات...):
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleSelectStudySystem('ARABIC')}
                className={`p-3 rounded-xl border text-right transition-colors cursor-pointer ${
                  studySystem === 'ARABIC'
                    ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                    : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                }`}
              >
                <div className="font-bold text-sm">مدارس عربي (حكومي)</div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  مواد التخصص بالعربية الفصيحة دائماً (بينما اللغة العربية والتاريخ بالعربية دائماً، واللغات الأجنبية بنفس لغتها)
                </div>
              </button>
              <button
                type="button"
                onClick={() => handleSelectStudySystem('LANGUAGES')}
                className={`p-3 rounded-xl border text-right transition-colors cursor-pointer ${
                  studySystem === 'LANGUAGES'
                    ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                    : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                }`}
              >
                <div className="font-bold text-sm">مدارس اللغات (تجريبي / رسمي لغات)</div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  مواد التخصص بالإنجليزية الأكاديمية 100% (Programming, Physics, Chemistry...)، بينما العربية والتاريخ تظل بالعربية دائماً
                </div>
              </button>
            </div>
          </div>

          {subject === '__CUSTOM__' && (
            <div>
              <label
                htmlFor="res-custom-subject"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اكتب اسم المادة الدراسية
              </label>
              <input
                id="res-custom-subject"
                type="text"
                required
                value={customSubject}
                onChange={(e) => setCustomSubject(e.target.value)}
                placeholder="مثال: الجيولوجيا وعلوم البيئة"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="res-title"
              className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
            >
              عنوان البحث
            </label>
            <input
              id="res-title"
              type="text"
              required
              dir={activeResearchLang === 'AR' ? 'rtl' : 'ltr'}
              value={researchTitle}
              onChange={(e) => setResearchTitle(e.target.value)}
              placeholder={
                activeResearchLang === 'EN'
                  ? 'e.g., Applications of Organic Chemistry and Green Catalysis in Sustainable Industry'
                  : activeResearchLang === 'FR'
                    ? 'Ex. : Le rôle du français dans la communication interculturelle...'
                    : activeResearchLang === 'DE'
                      ? 'z. B.: Die Bedeutung der deutschen Sprache für globale Wissenschaft...'
                      : activeResearchLang === 'IT'
                        ? 'Es.: Il ruolo della lingua italiana nel dialogo culturale...'
                        : activeResearchLang === 'ES'
                          ? 'Ej.: El papel del español en la comunicación internacional...'
                          : activeResearchLang === 'ZH'
                            ? '例如：中文在当代国际文化交流中的作用...'
                            : activeResearchLang === 'FOREIGN'
                              ? `Enter research title in ${activeLangSpec.languageLabelNative}...`
                              : 'مثال: أثر التحول الرقمي والطاقة المتجددة في تحقيق التنمية المستدامة في مصر'
              }
              className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
            />
            {activeLangSpec.isFixedArabicSubject && (
              <p className="mt-2 text-xs text-[#38bdf8] font-semibold">
                ملاحظة: مادة «{activeLangSpec.localizedSubjectName}» مادة ثابتة تُكتب دائماً باللغة العربية الفصيحة (RTL) في جميع الشعب (حكومي ولغات) ولا تتأثر بنوع المدرسة.
              </p>
            )}
            {activeLangSpec.isForeignLanguageSubject && (
              <p className="mt-2 text-xs text-[#00e5a3] font-semibold">
                ملاحظة: لأن المادة هي «{activeLangSpec.languageNameAr}»، سيُكتب كامل محتوى البحث العلمي (المقدمة والمباحث والاستبيان والخاتمة والمصادر) باللغة {activeLangSpec.languageLabelNative} ({activeLangSpec.dir.toUpperCase()})
                {activeLangSpec.keepMinistryFormsArabic
                  ? ' مع بقاء الاستمارات الوزارية في البداية باللغة العربية.'
                  : ' بالكامل.'}
              </p>
            )}
            {activeLangSpec.isSpecializationSubject && activeResearchLang === 'EN' && (
              <p className="mt-2 text-xs text-[#00e5a3] font-semibold">
                ملاحظة (شعبة لغات): مادة التخصص «{activeLangSpec.localizedSubjectName}» ستُكتب وتُصدر بالكامل باللغة الإنجليزية الأكاديمية (LTR) شاملة اسم المادة وكل الأقسام، ويُمنع استخدام العربية فيها.
              </p>
            )}
            {activeLangSpec.isSpecializationSubject && activeResearchLang === 'AR' && (
              <p className="mt-2 text-xs text-[#00e5a3] font-semibold">
                ملاحظة (شعبة حكومي / عربي): مادة التخصص «{activeLangSpec.localizedSubjectName}» ستُكتب وتُصدر بالكامل باللغة العربية الفصيحة (RTL).
              </p>
            )}
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label
                htmlFor="res-main-question"
                className="block text-sm font-semibold text-[#cbd5e1]"
              >
                السؤال الرئيسي للبحث{' '}
                <span className="text-xs font-normal text-[#94a3b8]">
                  (يُطبع في الصفحة الأولى وجميع استمارات المتابعة — اختياري: يُصاغ تلقائياً إذا تُرك فارغاً)
                </span>
              </label>
            </div>
            <textarea
              id="res-main-question"
              rows={2}
              maxLength={600}
              dir={activeResearchLang === 'AR' ? 'rtl' : 'ltr'}
              value={mainResearchQuestion}
              onChange={(e) => setMainResearchQuestion(e.target.value)}
              placeholder={
                activeResearchLang === 'EN'
                  ? 'e.g., How do clean energy physics applications improve national grid efficiency in Egypt? (Optional — auto-generated if empty)'
                  : activeResearchLang === 'FR'
                    ? 'Ex. : Dans quelle mesure... (Optionnel — généré automatiquement si vide)'
                    : activeResearchLang === 'DE'
                      ? 'z. B.: Inwiefern... (Optional — wird automatisch generiert, falls leer)'
                      : activeResearchLang === 'IT'
                        ? 'Es.: In che modo... (Opzionale — generato automaticamente se vuoto)'
                        : activeResearchLang === 'ES'
                          ? 'Ej.: ¿En qué medida... (Opcional — generado automáticamente si se deja vacío)'
                          : activeResearchLang === 'ZH'
                            ? '例如：如何评估……（可选 — 留空将自动生成）'
                            : activeResearchLang === 'FOREIGN'
                              ? `Main research question in ${activeLangSpec.languageLabelNative} (optional — auto-generated if empty)`
                              : 'مثال: كيف تسهم تطبيقات الفيزياء الحديثة في رفع كفاءة الطاقة ودعم التنمية المستدامة في مصر؟ (أو اتركه فارغاً ليصيغه الذكاء الاصطناعي)'
              }
              className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="res-team-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المجموعة / الفريق <span className="text-xs font-normal text-[#94a3b8]">(اختياري — يُطبع في غلاف البحث)</span>
              </label>
              <input
                id="res-team-name"
                type="text"
                maxLength={120}
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                placeholder="مثال: فريق جماليات العمارة التراثية"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="res-supervisor-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المعلم / المشرف <span className="text-xs font-normal text-[#94a3b8]">(اختياري — يُطبع في الصفحة الأولى)</span>
              </label>
              <input
                id="res-supervisor-name"
                type="text"
                maxLength={120}
                value={supervisorName}
                onChange={(e) => setSupervisorName(e.target.value)}
                placeholder="مثال: أ. محمد محمود"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>
          </div>

          {/* Ministry Forms Fill Mode & Specialization PowerPoint Option */}
          <div className="pt-2 border-t border-white/10 space-y-4">
            <div>
              <div className="text-sm font-semibold text-[#f0f4f8] mb-2">
                طريقة تعبئة استمارات البحث الوزارية (العمل الجماعي والفردي):
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setFormFillMode('AI_AUTO')}
                  className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                    formFillMode === 'AI_AUTO'
                      ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                      : 'border-white/12 bg-[#162230] text-[#cbd5e1] hover:border-white/25'
                  }`}
                >
                  <Sparkles
                    className={`w-5 h-5 shrink-0 mt-0.5 ${
                      formFillMode === 'AI_AUTO' ? 'text-[#00e5a3]' : 'text-[#94a3b8]'
                    }`}
                  />
                  <div>
                    <div className="font-bold text-sm">
                      ملء الاستمارات آلياً بالذكاء الاصطناعي (مُوصى به)
                    </div>
                    <div className="text-xs text-[#94a3b8] mt-0.5 leading-relaxed">
                      يُطبع اسم الطالب وأعضاء الفريق والمشرف ومهام المتابعة كاملةً وجاهزة داخل الاستمارات الرسمية.
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setFormFillMode('BLANK_PRINT')}
                  className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                    formFillMode === 'BLANK_PRINT'
                      ? 'border-[#38bdf8] bg-[#38bdf8]/10 text-[#f0f4f8]'
                      : 'border-white/12 bg-[#162230] text-[#cbd5e1] hover:border-white/25'
                  }`}
                >
                  <Printer
                    className={`w-5 h-5 shrink-0 mt-0.5 ${
                      formFillMode === 'BLANK_PRINT' ? 'text-[#38bdf8]' : 'text-[#94a3b8]'
                    }`}
                  />
                  <div>
                    <div className="font-bold text-sm">
                      ترك الاستمارات فارغة للكتابة اليدوية بعد الطباعة
                    </div>
                    <div className="text-xs text-[#94a3b8] mt-0.5 leading-relaxed">
                      تبقى خانات العمل الجماعي والفردي واستمارات المتابعة بأسطر فارغة نظيفة لتكتبها بخط يدك بعد الطباعة.
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {canAddPptx ? (
              <div className="p-4 rounded-xl bg-[#0d1d2b] border border-[#38bdf8]/35 space-y-3">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includePptx}
                    onChange={(e) => setIncludePptx(e.target.checked)}
                    className="mt-1 w-4 h-4 accent-[#38bdf8] cursor-pointer"
                  />
                  <div className="flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[#f0f4f8]">
                      <Presentation className="w-4 h-4 text-[#38bdf8]" />
                      <span>إضافة عرض باوربوينت احترافي (PPTX) لمادة التخصص هذه</span>
                      <span className="text-xs font-bold text-[#00e5a3] tabular-nums">
                        (+{pptxAddon11To12} أو +{pptxAddon13To15} ج.م)
                      </span>
                    </div>
                    <p className="text-xs text-[#94a3b8] mt-1">
                      ميزة حصرية لمواد التخصص: يتم توليد ملف PowerPoint جاهز للعرض التقديمي بالتوازي مع بحث الـ PDF.
                    </p>
                  </div>
                </label>

                {includePptx && (
                  <div className="pt-2 border-t border-white/10 space-y-2">
                    <div className="text-xs font-semibold text-[#cbd5e1]">
                      اختر عدد شرائح عرض الباوربوينت (من 11 إلى 15 شريحة):
                    </div>
                    <div className="grid grid-cols-5 gap-2">
                      {[11, 12, 13, 14, 15].map((count) => {
                        const addonPrice = count <= 12 ? pptxAddon11To12 : pptxAddon13To15;
                        const active = pptxSlideCount === count;
                        return (
                          <button
                            key={count}
                            type="button"
                            onClick={() => setPptxSlideCount(count)}
                            className={`py-2 px-2 rounded-lg border text-center transition-all cursor-pointer ${
                              active
                                ? 'bg-[#38bdf8]/15 border-[#38bdf8] text-white'
                                : 'bg-[#0b1118] border-white/12 text-[#94a3b8] hover:text-white'
                            }`}
                          >
                            <div className="text-sm font-extrabold tabular-nums">{count} شريحة</div>
                            <div className="text-[11px] font-bold text-[#00e5a3] tabular-nums">
                              +{addonPrice} ج.م
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-xl bg-[#162230]/60 border border-white/10 text-xs text-[#94a3b8] flex items-center gap-2">
                <Presentation className="w-4 h-4 text-[#64748b] shrink-0" />
                <span>
                  إضافة عرض الباوربوينت المدمج متاحة لمواد التخصص فقط (غير مفعلة للمواد الأساسية المشتركة مثل العربية والإنجليزية والتاريخ).
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Section 2: Individual vs Group (1 to 5 Students) */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                2. نظام المشاركة وتوزيع الأسئلة الخمسة
              </h2>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
                اختر بحثاً فردياً لطالب واحد (يجيب عن الأسئلة الخمسة) أو بحثاً جماعياً من 2 إلى {config.maxGroupStudents} طلاب مع تحديد مسؤولية كل طالب.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleModeChange('INDIVIDUAL')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                participationMode === 'INDIVIDUAL'
                  ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                  : 'border-white/12 bg-[#162230] text-[#cbd5e1] hover:border-white/25'
              }`}
            >
              <User
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  participationMode === 'INDIVIDUAL' ? 'text-[#00e5a3]' : 'text-[#94a3b8]'
                }`}
              />
              <div>
                <div className="font-bold text-sm">طالب واحد (بحث فردي - 1)</div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  الطالب مسؤول عن الأسئلة الخمسة كاملةً في كافة المباحث.
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleModeChange('GROUP')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                participationMode === 'GROUP'
                  ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                  : 'border-white/12 bg-[#162230] text-[#cbd5e1] hover:border-white/25'
              }`}
            >
              <Users
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  participationMode === 'GROUP' ? 'text-[#00e5a3]' : 'text-[#94a3b8]'
                }`}
              />
              <div>
                <div className="font-bold text-sm">
                  مجموعة طلاب (من 2 إلى {config.maxGroupStudents} طلاب)
                </div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  إضافة أسماء المجموعة وإسناد كل سؤال من الأسئلة الخمسة للطالب المسؤول عنه.
                </div>
              </div>
            </button>
          </div>

          {participationMode === 'INDIVIDUAL' ? (
            <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                    اسم الطالب في غلاف البحث
                  </label>
                  <input
                    type="text"
                    required
                    value={participants[0]?.name || ''}
                    placeholder="اكتب اسم الطالب الثلاثي أو الرباعي..."
                    onChange={(e) => {
                      setSoloNameEditedManually(true);
                      setParticipants([
                        {
                          index: 1,
                          name: e.target.value,
                          phone:
                            participants[0]?.phone ||
                            (user.role === 'ADMIN' ? '' : user.phone),
                          role: 'الباحث الرئيسي',
                          questionNumbers: [1, 2, 3, 4, 5],
                        },
                      ]);
                    }}
                    className="w-full px-3 py-2 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                    الأسئلة المسندة
                  </label>
                  <div className="px-3 py-2 text-sm bg-[#0b1118]/90 border border-white/12 rounded-lg text-[#00e5a3] font-semibold">
                    الأسئلة الخمسة كاملةً (س1 – س5)
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-[#94a3b8]">
                  عدد الأعضاء الحالي:{' '}
                  <strong className="tabular-nums text-[#f0f4f8]">
                    {participants.length}
                  </strong>{' '}
                  من {config.maxGroupStudents}
                  {missingQuestions.length > 0 && (
                    <span className="text-[#fbbf24] font-semibold mr-3">
                      (أسئلة غير موزعة بعد: {missingQuestions.join('، ')})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoDistributeQuestions}
                    className="px-3 py-1.5 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-[#1e2d3d] rounded-lg transition-colors cursor-pointer"
                  >
                    توزيع تلقائي متوازن
                  </button>
                  {participants.length < config.maxGroupStudents && (
                    <button
                      type="button"
                      onClick={handleAddGroupStudent}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded-lg transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>إضافة طالب ({participants.length}/{config.maxGroupStudents})</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                {participants.map((member, idx) => (
                  <div
                    key={member.index}
                    className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-bold text-[#00e5a3]">
                        الطالب رقم {idx + 1}
                      </span>
                      {participants.length > 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveGroupStudent(idx)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#fda4af] hover:text-[#f43f5e] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>حذف</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                          اسم الطالب كاملاً
                        </label>
                        <input
                          type="text"
                          required
                          value={member.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setParticipants((prev) =>
                              prev.map((m, i) =>
                                i === idx ? { ...m, name: val } : m
                              )
                            );
                          }}
                          placeholder="الاسم الثلاثي أو الرباعي"
                          className="w-full px-3 py-2 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                          رقم الهاتف (اختياري)
                        </label>
                        <input
                          type="tel"
                          dir="ltr"
                          value={member.phone}
                          onChange={(e) => {
                            const val = e.target.value;
                            setParticipants((prev) =>
                              prev.map((m, i) =>
                                i === idx ? { ...m, phone: val } : m
                              )
                            );
                          }}
                          placeholder="010..."
                          className="w-full px-3 py-2 text-sm text-right font-mono-code tabular-nums bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                          الدور (اختياري)
                        </label>
                        <input
                          type="text"
                          value={member.role}
                          onChange={(e) => {
                            const val = e.target.value;
                            setParticipants((prev) =>
                              prev.map((m, i) =>
                                i === idx ? { ...m, role: val } : m
                              )
                            );
                          }}
                          placeholder="مثال: عضو فريق البحث"
                          className="w-full px-3 py-2 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-[#cbd5e1] mb-1.5">
                        الأسئلة المكلف بإعدادها هذا الطالب:
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {[1, 2, 3, 4, 5].map((qNum) => {
                          const selected = member.questionNumbers.includes(qNum);
                          return (
                            <button
                              key={qNum}
                              type="button"
                              onClick={() => toggleStudentQuestion(idx, qNum)}
                              className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                                selected
                                  ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                                  : 'bg-[#0b1118]/80 text-[#cbd5e1] border-white/15 hover:border-white/30'
                              }`}
                            >
                              السؤال {qNum}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Section 3: The 5 Research Questions */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                3. الأسئلة الخمسة للبحث (5 مباحث مستقلة)
              </h2>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
                يُخصص لكل سؤال مبحث كامل منفصل ومتعمق مع محاور فرعية وأمثلة تطبيقية.
              </p>
            </div>

            <button
              type="button"
              disabled={
                suggesting ||
                verifyingReceipt ||
                !receiptState ||
                receiptState.remainingSuggestUses <= 0
              }
              onClick={handleSuggestQuestions}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {!receiptState ? (
                <Lock className="w-4 h-4 text-[#f59e0b]" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>
                {verifyingReceipt
                  ? 'جاري التحقق من الإيصال...'
                  : !receiptState
                    ? 'اقتراح 5 أسئلة (يتطلب رفع الإيصال)'
                    : receiptState.remainingSuggestUses <= 0
                      ? 'تم استنفاد محاولات الاقتراح (2/2)'
                      : suggesting
                        ? 'جاري اقتراح الأسئلة...'
                        : `اقتراح 5 أسئلة بالذكاء الاصطناعي (متبقي ${receiptState.remainingSuggestUses}/${receiptState.maxSuggestUses})`}
              </span>
            </button>
          </div>

          {!receiptState ? (
            <div className="p-3.5 rounded-xl bg-[#f59e0b]/10 border border-[#f59e0b]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm text-[#fde68a]">
              <div className="flex items-start gap-2">
                <Lock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
                <span>
                  للاستفادة من <strong>اقتراح الأسئلة الفرعية بالذكاء الاصطناعي</strong> (محاولتان كحد أقصى)، يرجى سداد الرسوم ورفع إيصال الدفع في القسم (4) أولاً، أو يمكنك كتابة الأسئلة يدوياً مباشرة.
                </span>
              </div>
              <button
                type="button"
                onClick={scrollToPaymentProofSection}
                className="px-3 py-1.5 text-xs font-bold text-[#0b1118] bg-[#f59e0b] hover:bg-[#fbbf24] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                الانتقال لرفع الإيصال
              </button>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-[#00e5a3]/10 border border-[#00e5a3]/25 text-xs text-[#6ee7b7] font-semibold">
              {receiptState.remainingSuggestUses > 0
                ? `تم التحقق من إيصال الدفع — متبقي لك ${receiptState.remainingSuggestUses} من أصل ${receiptState.maxSuggestUses} محاولة لاقتراح الأسئلة.`
                : `تم استخدام الحد الأقصى لمحاولات الاقتراح (${receiptState.maxSuggestUses}/${receiptState.maxSuggestUses}) لهذا الإيصال. يمكنك تعديل الأسئلة يدوياً أدناه.`}
            </div>
          )}

          {suggestError && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm text-[#fda4af] space-y-3"
            >
              <div className="font-semibold">{suggestError}</div>
              {effectiveSubject.length >= 2 && researchTitle.trim().length < 5 && (
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={researchTitle}
                    onChange={(e) => {
                      setResearchTitle(e.target.value);
                      if (e.target.value.trim().length >= 5) {
                        setSuggestError(null);
                      }
                    }}
                    placeholder="اكتب عنوان البحث هنا (مثال: أثر التحول الرقمي في مصر)..."
                    className="flex-1 px-3 py-2 text-xs sm:text-sm bg-[#0b1118]/90 border border-white/20 text-[#f0f4f8] placeholder:text-[#64748b] rounded-lg focus:outline-none focus:border-[#00e5a3]"
                  />
                  <button
                    type="button"
                    disabled={suggesting || researchTitle.trim().length < 5}
                    onClick={handleSuggestQuestions}
                    className="px-4 py-2 text-xs font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    اقترح الآن
                  </button>
                </div>
              )}
              {effectiveSubject.length < 2 && (
                <button
                  type="button"
                  onClick={() => {
                    const el = document.getElementById('res-custom-subject') || document.getElementById('res-subject');
                    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    el?.focus();
                  }}
                  className="px-3 py-1.5 text-xs font-bold text-[#f0f4f8] bg-[#162230] border border-white/15 hover:border-[#00e5a3]/50 rounded-lg cursor-pointer"
                >
                  الانتقال لتحديد المادة الدراسية
                </button>
              )}
            </div>
          )}

          {suggestSuccess && (
            <div className="p-3.5 rounded-xl bg-[#00e5a3]/10 border border-[#00e5a3]/30 text-xs sm:text-sm font-semibold text-[#6ee7b7]">
              {suggestSuccess}
            </div>
          )}

          <div className="space-y-4">
            {questions.map((qText, idx) => {
              const qNum = idx + 1;
              const responsibleNames = participants
                .filter((p) => p.questionNumbers.includes(qNum))
                .map((p) => p.name.trim())
                .filter(Boolean);

              return (
                <div key={qNum}>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor={`question-${qNum}`}
                      className="text-sm font-semibold text-[#cbd5e1]"
                    >
                      السؤال {ARABIC_ORDINALS[idx]} (المبحث {ARABIC_ORDINALS[idx]})
                    </label>
                    {responsibleNames.length > 0 && (
                      <span className="text-xs text-[#00e5a3]">
                        المسؤول: {responsibleNames.join('، ')}
                      </span>
                    )}
                  </div>
                  <textarea
                    id={`question-${qNum}`}
                    rows={2}
                    required
                    dir={activeResearchLang === 'AR' ? 'rtl' : 'ltr'}
                    value={qText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQuestions((prev) =>
                        prev.map((item, i) => (i === idx ? val : item))
                      );
                    }}
                    placeholder={
                      activeResearchLang === 'EN'
                        ? `Research question ${qNum} in English...`
                        : activeResearchLang === 'FR'
                          ? `Question de recherche ${qNum} en français...`
                          : activeResearchLang === 'DE'
                            ? `Forschungsfrage ${qNum} auf Deutsch...`
                            : activeResearchLang === 'IT'
                              ? `Domanda di ricerca ${qNum} in italiano...`
                              : activeResearchLang === 'ES'
                                ? `Pregunta de investigación ${qNum} en español...`
                                : activeResearchLang === 'ZH'
                                  ? `第 ${qNum} 个研究子问题（中文）...`
                                  : activeResearchLang === 'FOREIGN'
                                    ? `Research question ${qNum} in ${activeLangSpec.languageLabelNative}...`
                                    : `اكتب السؤال البحثي ${ARABIC_ORDINALS[idx]} المرتبط بعنوان البحث...`
                    }
                    className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 4: Mandatory Payment Gate + Proof Upload */}
        <section
          id="payment-proof-section"
          className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                4. سداد رسوم البحث وإرفاق إثبات الدفع
              </h2>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
                لا يتم توليد البحث أو إتاحة ملف PDF إلا بعد سداد الرسوم ومراجعة الإدارة لإثبات التحويل.
              </p>
            </div>
            <div className="text-left">
              <div className="text-xs text-[#94a3b8]">
                {config.blackFridayPromo?.active ? 'المبلغ المطلوب (عرض الـ 12 ساعة)' : 'المبلغ المطلوب'}
                {includePptx && canAddPptx ? ` · يشمل +${pptxAddonCost} ج.م باوربوينت (${pptxSlideCount} شريحة)` : ''}
              </div>
              <div className="font-display text-2xl font-bold text-[#00e5a3] tabular-nums flex items-baseline justify-end gap-2">
                <span>{totalFeeEgp} جنيه مصري</span>
                {config.blackFridayPromo?.active && config.regularResearchPriceEgp ? (
                  <del className="text-sm font-normal text-[#64748b]">
                    {config.regularResearchPriceEgp + (includePptx && canAddPptx ? (pptxSlideCount <= 12 ? (config.regularPptxAddon11To12Egp ?? 15) : (config.regularPptxAddon13To15Egp ?? 20)) : 0)} ج.م
                  </del>
                ) : null}
              </div>
            </div>
          </div>

          {/* Payment Method Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setPaymentMethod('VODAFONE_CASH')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer ${
                paymentMethod === 'VODAFONE_CASH'
                  ? 'border-[#00e5a3] bg-[#00e5a3]/10'
                  : 'border-white/12 bg-[#162230] hover:border-white/25'
              }`}
            >
              <div className="font-bold text-sm text-[#f0f4f8]">
                فودافون كاش (Vodafone Cash)
              </div>
              <div className="text-xs text-[#94a3b8] mt-1">
                تحويل {totalFeeEgp} ج.م على رقم المحفظة الموضح أدناه
              </div>
            </button>

            <button
              type="button"
              onClick={() => setPaymentMethod('INSTAPAY')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer ${
                paymentMethod === 'INSTAPAY'
                  ? 'border-[#00e5a3] bg-[#00e5a3]/10'
                  : 'border-white/12 bg-[#162230] hover:border-white/25'
              }`}
            >
              <div className="font-bold text-sm text-[#f0f4f8]">
                إنستا باي (InstaPay)
              </div>
              <div className="text-xs text-[#94a3b8] mt-1">
                تحويل {totalFeeEgp} ج.م عبر عنوان الدفع اللحظي أو الرقم
              </div>
            </button>
          </div>

          {/* Transfer Details Box */}
          <div className="p-5 rounded-xl bg-[#162230] border border-white/10 space-y-3">
            {paymentMethod === 'VODAFONE_CASH' ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-[#94a3b8]">
                    رقم محفظة فودافون كاش للتحويل:
                  </div>
                  <div
                    dir="ltr"
                    className="font-mono-code text-lg font-bold text-[#f0f4f8] tabular-nums mt-0.5"
                  >
                    {config.vodafoneCashNumber}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy('vf', config.vodafoneCashNumber)
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                >
                  {copiedField === 'vf' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#00e5a3]" />
                      <span>تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>نسخ الرقم</span>
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs text-[#94a3b8]">
                      رقم إنستا باي (InstaPay Mobile):
                    </div>
                    <div
                      dir="ltr"
                      className="font-mono-code text-lg font-bold text-[#f0f4f8] tabular-nums mt-0.5"
                    >
                      {config.instapayHandle}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('ip-num', config.instapayHandle)
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                  >
                    {copiedField === 'ip-num' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#00e5a3]" />
                        <span>تم النسخ</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>نسخ الرقم</span>
                      </>
                    )}
                  </button>
                </div>

                {config.instapayAlias.trim() && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
                    <div>
                      <div className="text-xs text-[#94a3b8]">
                        عنوان الدفع (InstaPay Alias):
                      </div>
                      <div
                        dir="ltr"
                        className="font-mono-code text-base font-bold text-[#38bdf8] mt-0.5"
                      >
                        {config.instapayAlias}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy('ip-alias', config.instapayAlias)
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#111a24] border border-white/15 hover:bg-[#1e2d3d] rounded-lg cursor-pointer"
                    >
                      {copiedField === 'ip-alias' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#00e5a3]" />
                          <span>تم النسخ</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>نسخ العنوان</span>
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sender Phone */}
          <div>
            <label
              htmlFor="single-sender-phone"
              className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
            >
              رقم الهاتف الذي تم التحويل منه *
            </label>
            <input
              id="single-sender-phone"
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
              className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/80 text-[#f0f4f8] placeholder:text-[#64748b] border border-white/15 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#00e5a3] focus:border-[#00e5a3] font-mono-code tabular-nums text-left"
            />
            {senderPhoneError && (
              <p role="alert" className="mt-1.5 text-xs font-semibold text-[#fda4af]">
                {senderPhoneError}
              </p>
            )}
          </div>

          {/* Proof Upload */}
          <div className="min-w-0 max-w-full">
            <label
              htmlFor="proof-upload"
              className="block text-sm font-semibold text-[#cbd5e1] mb-2"
            >
              رفع إثبات الدفع (صورة تحويل أو إيصال PDF) — إلزامي
            </label>
            <label
              htmlFor="proof-upload"
              className="w-full max-w-full overflow-hidden flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-white/20 hover:border-[#00e5a3]/70 rounded-xl bg-[#0b1118]/60 cursor-pointer transition-colors text-center"
            >
              <Upload className="w-6 h-6 text-[#00e5a3] shrink-0" />
              <span className="w-full max-w-full text-sm font-semibold text-[#f0f4f8] break-all">
                {proofFile
                  ? `تم اختيار الملف: ${proofFile.name}`
                  : 'اضغط هنا لاختيار صورة (JPG / PNG / WEBP) أو ملف PDF'}
              </span>
              <span className="text-xs text-[#94a3b8]">
                الحد الأقصى لحجم الملف 10 ميجابايت
              </span>
              <input
                id="proof-upload"
                type="file"
                accept="image/*,application/pdf"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>

            {proofFile && (
              <div className="mt-4 p-4 rounded-xl border border-white/12 bg-[#162230] flex flex-col sm:flex-row items-start sm:items-center gap-4 min-w-0 max-w-full overflow-hidden">
                {proofPreviewUrl ? (
                  <img
                    src={proofPreviewUrl}
                    alt="معاينة إثبات الدفع"
                    className="w-24 h-24 object-cover rounded-lg border border-white/15 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-lg bg-[#00e5a3]/10 border border-[#00e5a3]/30 flex items-center justify-center shrink-0">
                    <FileText className="w-7 h-7 text-[#00e5a3]" />
                  </div>
                )}
                <div className="text-sm w-full min-w-0 flex-1">
                  <div className="font-semibold text-[#f0f4f8] break-all">
                    {proofFile.name}
                  </div>
                  <div className="text-xs text-[#94a3b8] mt-1 tabular-nums break-words [overflow-wrap:anywhere]">
                    الحجم: {(proofFile.size / 1024).toFixed(1)} كيلوبايت · النوع: {proofFile.type || 'PDF'}
                  </div>
                  {verifyingReceipt && (
                    <div className="text-xs font-semibold text-[#38bdf8] mt-1">
                      جاري التحقق من الإيصال وتفعيل ميزة الاقتراح...
                    </div>
                  )}
                  {receiptState && !verifyingReceipt && (
                    <div className="text-xs font-semibold text-[#00e5a3] mt-1">
                      تم قبول الإيصال وتفعيل الاقتراح التلقائي ({receiptState.remainingSuggestUses}/{receiptState.maxSuggestUses} متبقية).
                    </div>
                  )}
                </div>
              </div>
            )}

            {receiptError && (
              <div
                role="alert"
                className="mt-3 p-3 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs font-semibold text-[#fda4af]"
              >
                {receiptError}
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-sm font-semibold text-[#fda4af]"
            >
              {error}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 flex items-start gap-2.5 text-xs sm:text-sm text-[#fde68a]">
            <Clock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <span>
              <strong>ملاحظة قبل الإرسال:</strong> يستغرق تجهيز ومراجعة البحث من{' '}
              <span className="font-bold">ساعة واحدة حتى 72 ساعة</span> بعد إرسال الطلب وتأكيد التحويل.
            </span>
          </div>

          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
            <button
              type="submit"
              disabled={submitting || verifyingReceipt}
              className="inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
            >
              <span>
                {submitting
                  ? 'جاري تجهيز ورفع الإثبات وإرسال الطلب...'
                  : verifyingReceipt
                    ? 'جاري التحقق من الإيصال...'
                    : `إرسال الطلب للمراجعة (${totalFeeEgp} ج.م)`}
              </span>
              <ArrowLeft className="w-4 h-4" />
            </button>

            <a
              href={previewWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 rounded-xl transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>مساعدة عبر واتساب</span>
            </a>
          </div>
        </section>
      </form>
    </div>
  );
}
