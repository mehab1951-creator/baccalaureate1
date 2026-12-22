import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Layers,
  Lock,
  MessageCircle,
  Plus,
  Presentation,
  Printer,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  User,
  Users,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  fetchPackageStats,
  submitPackageRequest,
  suggestPackageTopics,
  suggestResearchQuestions,
  validatePackagePromo,
  verifyPaymentReceipt,
} from '../lib/api';
import {
  compressReceiptImageToJpg,
  uploadReceiptToCloudStorage,
} from '../lib/cloudStorage';
import { notifyPlatformDataChanged } from '../lib/firebase';
import { syncSingleOrderRecordToCloud } from '../lib/cloudSync';
import { prepareProofFileForUpload } from '../lib/imageCompress';
import {
  isLanguagesSchoolInput,
  isSpecializationSubjectFrontend,
  resolveFrontendSubjectLanguageSpec,
} from '../lib/subjectUtils';
import type {
  AuthUser,
  BaccalaureateTrackId,
  FormFillMode,
  ParticipantItem,
  ParticipationMode,
  PaymentMethod,
  PublicConfig,
  ResearchPackageItem,
  VerifiedReceiptResult,
} from '../types';

interface PackageResearchFormProps {
  token: string;
  user: AuthUser;
  config: PublicConfig;
  onViewMyResearches: () => void;
}

interface PackageSubjectDraft {
  subject: string;
  researchTitle: string;
  mainResearchQuestion: string;
  questions: string[];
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

function getSubjectLanguage(
  subject: string,
  studySystem: 'ARABIC' | 'LANGUAGES' = 'ARABIC',
  schoolName = ''
) {
  return resolveFrontendSubjectLanguageSpec(subject, studySystem, schoolName).code;
}

function getLanguageHint(
  subject: string,
  studySystem: 'ARABIC' | 'LANGUAGES' = 'ARABIC',
  schoolName = ''
): string {
  const spec = resolveFrontendSubjectLanguageSpec(subject, studySystem, schoolName);
  if (spec.isFixedArabicSubject) {
    return 'ثابت باللغة العربية الفصيحة دائماً (RTL)';
  }
  if (spec.isForeignLanguageSubject) {
    return spec.keepMinistryFormsArabic
      ? `المحتوى العلمي بـ ${spec.languageLabelNative} (LTR) + استمارات عربية`
      : `يُعد ويُصدر بـ ${spec.languageLabelNative} (LTR)`;
  }
  if (spec.code === 'EN') {
    return `بالإنجليزية الأكاديمية (${spec.localizedSubjectName} - LTR)`;
  }
  return 'يُعد ويُصدر بالعربية الفصيحة (RTL)';
}

const PACKAGE_FOURTH_PAIR_TO_LANG: Record<string, string> = {
  'الكيمياء': 'Chemistry (لغات)',
  'البرمجة': 'Programming / Computer Science (لغات)',
  'الفيزياء': 'Physics (لغات)',
  'الرياضيات': 'Mathematics (لغات)',
  'علم النفس': 'Psychology & Sociology (لغات)',
  'إدارة الأعمال والاقتصاد': 'Business & Economics (لغات)',
  'المحاسبة والرياضيات المالية': 'Accounting & Financial Math (لغات)',
};

const PACKAGE_FOURTH_PAIR_TO_AR: Record<string, string> = {
  'Chemistry (لغات)': 'الكيمياء',
  'Programming / Computer Science (لغات)': 'البرمجة',
  'Physics (لغات)': 'الفيزياء',
  'Mathematics (لغات)': 'الرياضيات',
  'Pure Mathematics (لغات)': 'الرياضيات',
  'Applied Mathematics (لغات)': 'الرياضيات',
  'Psychology & Sociology (لغات)': 'علم النفس',
  'Business & Economics (لغات)': 'إدارة الأعمال والاقتصاد',
  'Accounting & Financial Math (لغات)': 'المحاسبة والرياضيات المالية',
};

function mapFourthOptionForSystem(
  currentFourth: string,
  options: string[],
  targetSystem: 'ARABIC' | 'LANGUAGES'
): string {
  if (options.length === 0) return currentFourth;
  if (targetSystem === 'LANGUAGES') {
    const mapped = PACKAGE_FOURTH_PAIR_TO_LANG[currentFourth];
    if (mapped && options.includes(mapped)) return mapped;
    const isAlreadyNonArabic = getSubjectLanguage(currentFourth, 'LANGUAGES') !== 'AR';
    if (isAlreadyNonArabic && options.includes(currentFourth)) return currentFourth;
    return (
      options.find((opt) => opt.includes('لغات')) ||
      options.find((opt) => getSubjectLanguage(opt, 'LANGUAGES') === 'EN') ||
      options[0]
    );
  }
  const mappedAr = PACKAGE_FOURTH_PAIR_TO_AR[currentFourth];
  if (mappedAr && options.includes(mappedAr)) return mappedAr;
  const specAr = resolveFrontendSubjectLanguageSpec(currentFourth, 'ARABIC');
  if ((specAr.code === 'AR' || specAr.isForeignLanguageSubject) && options.includes(currentFourth)) {
    return currentFourth;
  }
  return options.find((opt) => !opt.includes('لغات')) || options[0];
}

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

function buildInitialDrafts(
  mandatorySubjects: string[],
  fourthSubject: string
): PackageSubjectDraft[] {
  return [...mandatorySubjects, fourthSubject].map((subj) => ({
    subject: subj,
    researchTitle: '',
    mainResearchQuestion: '',
    questions: ['', '', '', '', ''],
  }));
}

export function PackageResearchForm({
  token,
  user,
  config,
  onViewMyResearches,
}: PackageResearchFormProps) {
  const initialTrack = config.baccalaureateTracks[0];
  const defaultStudentName = isAdminPlaceholderName(user.fullName, user.role)
    ? ''
    : user.fullName;

  const [studentName, setStudentName] = useState(defaultStudentName);
  const [schoolName, setSchoolName] = useState('');
  const [educationalAdmin, setEducationalAdmin] = useState('');
  const [teamName, setTeamName] = useState('');
  const [supervisorName, setSupervisorName] = useState('');
  const [studySystem, setStudySystem] = useState<'ARABIC' | 'LANGUAGES'>('ARABIC');
  const [studySystemManuallySet, setStudySystemManuallySet] = useState(false);

  const [trackId, setTrackId] = useState<BaccalaureateTrackId>(
    initialTrack?.id || 'ENGINEERING'
  );
  const selectedTrack =
    config.baccalaureateTracks.find((t) => t.id === trackId) || initialTrack;

  const [fourthSubject, setFourthSubject] = useState<string>(
    selectedTrack?.fourthSubjectOptions[0] || 'الكيمياء'
  );

  const [subjectDrafts, setSubjectDrafts] = useState<PackageSubjectDraft[]>(() =>
    buildInitialDrafts(
      config.packageMandatorySubjects,
      selectedTrack?.fourthSubjectOptions[0] || 'الكيمياء'
    )
  );
  const [activeSubjectIdx, setActiveSubjectIdx] = useState<number>(0);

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

  const [suggestingAll, setSuggestingAll] = useState(false);
  const [suggestingSubjectIdx, setSuggestingSubjectIdx] = useState<number | null>(
    null
  );
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestSuccess, setSuggestSuccess] = useState<string | null>(null);

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('VODAFONE_CASH');
  const [promoInput, setPromoInput] = useState('');
  const [appliedPromo, setAppliedPromo] = useState<{
    code: string;
    discountEgp: number;
    finalPriceEgp: number;
  } | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoFeedback, setPromoFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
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
  const [submittedPackage, setSubmittedPackage] =
    useState<ResearchPackageItem | null>(null);
  const [packageBuyersCount, setPackageBuyersCount] = useState<number>(
    Math.max(2700, config.packageBuyersCount ?? 2700)
  );
  const [completedPackagesCount, setCompletedPackagesCount] = useState<number>(2400);

  const [formFillMode, setFormFillMode] = useState<FormFillMode>('AI_AUTO');
  const [includePptx, setIncludePptx] = useState(false);
  const [pptxSlideCount, setPptxSlideCount] = useState<number>(11);

  const canAddPptxToFourth = isSpecializationSubjectFrontend(fourthSubject);
  const pptxAddon11To12 =
    config.pptxAddon11To12Egp ?? (config.blackFridayPromo?.active ? 10 : 15);
  const pptxAddon13To15 =
    config.pptxAddon13To15Egp ?? (config.blackFridayPromo?.active ? 15 : 20);
  const pptxAddonCost =
    includePptx && canAddPptxToFourth
      ? pptxSlideCount <= 12
        ? pptxAddon11To12
        : pptxAddon13To15
      : 0;

  useEffect(() => {
    if (!canAddPptxToFourth && includePptx) {
      setIncludePptx(false);
    }
  }, [canAddPptxToFourth, includePptx]);

  const basePackagePrice = appliedPromo
    ? Math.max(0, config.packagePriceEgp - appliedPromo.discountEgp)
    : config.packagePriceEgp;
  const effectivePackagePrice = basePackagePrice + pptxAddonCost;
  const regularPackagePrice =
    config.regularPackagePriceEgp ??
    config.blackFridayPromo?.packageRegularPriceEgp ??
    config.packagePriceEgp;
  const isPackageBlackFridayActive = Boolean(
    config.blackFridayPromo?.active && regularPackagePrice > config.packagePriceEgp
  );

  useEffect(() => {
    let active = true;
    fetchPackageStats(token)
      .then((res) => {
        if (!active) return;
        setPackageBuyersCount(res.packageBuyersCount);
        setCompletedPackagesCount(res.completedPackagesCount);
      })
      .catch(() => {
        // Keep fallback count if fetch fails temporarily
      });
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    return () => {
      if (proofPreviewUrl) {
        URL.revokeObjectURL(proofPreviewUrl);
      }
    };
  }, [proofPreviewUrl]);

  // مادة التاريخ ثابتة باللغة العربية الفصيحة دائماً في جميع الشعب (حكومي ولغات)
  const effectiveHistorySubject =
    config.packageMandatorySubjects[2] || 'التاريخ';

  const applyStudySystemChange = (
    nextSystem: 'ARABIC' | 'LANGUAGES',
    isManual = true
  ) => {
    setStudySystem(nextSystem);
    if (isManual) {
      setStudySystemManuallySet(true);
    }
    const nextHistory = config.packageMandatorySubjects[2] || 'التاريخ';
    const nextFourth = mapFourthOptionForSystem(
      fourthSubject,
      selectedTrack?.fourthSubjectOptions || [],
      nextSystem
    );
    const fourthChanged = nextFourth !== fourthSubject;
    if (fourthChanged) {
      setFourthSubject(nextFourth);
    }
    setSubjectDrafts((prev) =>
      prev.map((draft, idx) => {
        if (idx === 2 && draft.subject !== nextHistory) {
          return {
            ...draft,
            subject: nextHistory,
          };
        }
        if (idx === 3 && fourthChanged) {
          return {
            subject: nextFourth,
            researchTitle: '',
            mainResearchQuestion: '',
            questions: ['', '', '', '', ''],
          };
        }
        return draft;
      })
    );
  };

  const handleSelectTrack = (nextTrackId: BaccalaureateTrackId) => {
    const nextTrack = config.baccalaureateTracks.find((t) => t.id === nextTrackId);
    if (!nextTrack) return;
    const nextFourth = mapFourthOptionForSystem(
      nextTrack.fourthSubjectOptions[0],
      nextTrack.fourthSubjectOptions,
      studySystem
    );
    setTrackId(nextTrackId);
    setFourthSubject(nextFourth);
    setSubjectDrafts((prev) =>
      prev.map((draft, idx) =>
        idx === 3
          ? {
              subject: nextFourth,
              researchTitle: '',
              mainResearchQuestion: '',
              questions: ['', '', '', '', ''],
            }
          : draft
      )
    );
  };

  const handleSelectFourthSubject = (nextFourth: string) => {
    setFourthSubject(nextFourth);
    setSubjectDrafts((prev) =>
      prev.map((draft, idx) =>
        idx === 3
          ? {
              subject: nextFourth,
              researchTitle: '',
              mainResearchQuestion: '',
              questions: ['', '', '', '', ''],
            }
          : draft
      )
    );
  };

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
    const el = document.getElementById('pkg-payment-proof-section');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleSuggestAllPackage = async () => {
    setError(null);
    setSuggestError(null);
    setSuggestSuccess(null);

    if (!receiptState?.receiptToken) {
      setSuggestError(
        'ميزة الاقتراح التلقائي مقفلة حالياً: يرجى سداد رسوم الباكدج ورفع إيصال الدفع في القسم (4) أولاً لتفعيل الخدمة.'
      );
      scrollToPaymentProofSection();
      return;
    }

    if (receiptState.remainingSuggestUses <= 0) {
      setSuggestError(
        `تم استنفاد الحد الأقصى لمحاولات الاقتراح لهذا الإيصال (${receiptState.maxSuggestUses} محاولات). يمكنك تعديل العناوين والأسئلة يدوياً.`
      );
      return;
    }

    setSuggestingAll(true);
    try {
      const res = await suggestPackageTopics(token, {
        trackId,
        fourthSubject,
        receiptToken: receiptState.receiptToken,
        schoolName: schoolName.trim(),
        studySystem,
        historySubject: effectiveHistorySubject,
      });
      if (Array.isArray(res.items) && res.items.length === 4) {
        setSubjectDrafts(
          res.items.map((item, idx) => ({
            subject:
              idx === 2
                ? effectiveHistorySubject
                : idx < 2
                  ? config.packageMandatorySubjects[idx] || item.subject
                  : fourthSubject,
            researchTitle: item.researchTitle || '',
            mainResearchQuestion: item.mainResearchQuestion || '',
            questions:
              Array.isArray(item.questions) && item.questions.length === 5
                ? item.questions
                : ['', '', '', '', ''],
          }))
        );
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
        setSuggestSuccess('تم اقتراح عناوين المواد الأربع والسؤال الرئيسي والأسئلة الفرعية بنجاح.');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setSuggestError(err.message);
      } else {
        setSuggestError('تعذر اقتراح عناوين وأسئلة الباكدج تلقائياً. يمكنك كتابتها يدوياً.');
      }
    } finally {
      setSuggestingAll(false);
    }
  };

  const handleSuggestSingleSubjectQuestions = async (idx: number) => {
    const target = subjectDrafts[idx];
    setError(null);
    setSuggestError(null);
    setSuggestSuccess(null);

    if (!receiptState?.receiptToken) {
      setSuggestError(
        'ميزة اقتراح الأسئلة مقفلة حالياً: يرجى سداد رسوم الباكدج ورفع إيصال الدفع في القسم (4) أولاً لتفعيل الخدمة.'
      );
      scrollToPaymentProofSection();
      return;
    }

    if (receiptState.remainingSuggestUses <= 0) {
      setSuggestError(
        `تم استنفاد الحد الأقصى لمحاولات الاقتراح لهذا الإيصال (${receiptState.maxSuggestUses} محاولات). يمكنك تعديل الأسئلة يدوياً.`
      );
      return;
    }

    if (!target || target.researchTitle.trim().length < 5) {
      setSuggestError(`يرجى كتابة عنوان بحث مادة (${target?.subject}) (5 أحرف على الأقل) أولاً لاقتراح أسئلتها الخمسة.`);
      const titleInput = document.getElementById('pkg-active-title');
      titleInput?.focus();
      return;
    }
    setSuggestingSubjectIdx(idx);
    try {
      const res = await suggestResearchQuestions(token, {
        subject: target.subject,
        researchTitle: target.researchTitle.trim(),
        receiptToken: receiptState.receiptToken,
        schoolName: schoolName.trim(),
        studySystem,
      });
      setSubjectDrafts((prev) =>
        prev.map((d, i) =>
          i === idx
            ? {
                ...d,
                mainResearchQuestion:
                  res.mainResearchQuestion?.trim() || d.mainResearchQuestion,
                questions: res.questions,
              }
            : d
        )
      );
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
      setSuggestSuccess(`تم اقتراح السؤال الرئيسي و5 أسئلة لمادة ${target.subject} بنجاح.`);
    } catch (err) {
      if (err instanceof ApiError) {
        setSuggestError(err.message);
      } else {
        setSuggestError('تعذر اقتراح أسئلة المادة تلقائياً.');
      }
    } finally {
      setSuggestingSubjectIdx(null);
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

  const handleApplyPromo = async () => {
    const cleaned = promoInput.trim();
    if (!cleaned) {
      setPromoFeedback({
        type: 'error',
        text: 'يرجى كتابة كود الخصم أولاً.',
      });
      return;
    }
    setPromoBusy(true);
    setPromoFeedback(null);
    setError(null);
    try {
      const res = await validatePackagePromo(token, cleaned);
      setAppliedPromo({
        code: res.promoCode,
        discountEgp: res.discountEgp,
        finalPriceEgp: res.finalPriceEgp,
      });
      setPromoInput(res.promoCode);
      setPromoFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err) {
      setAppliedPromo(null);
      setPromoFeedback({
        type: 'error',
        text:
          err instanceof ApiError
            ? err.message
            : 'تعذر التحقق من كود الخصم.',
      });
    } finally {
      setPromoBusy(false);
    }
  };

  const handleClearPromo = () => {
    setPromoInput('');
    setAppliedPromo(null);
    setPromoFeedback(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (studentName.trim().length < 3 || isAdminPlaceholderName(studentName)) {
      setError('يرجى كتابة الاسم الحقيقي لصاحب الحساب / مقدم الطلب كاملاً (3 أحرف على الأقل).');
      return;
    }

    if (schoolName.trim().length < 2 || educationalAdmin.trim().length < 2) {
      setError('يرجى كتابة اسم المدرسة والإدارة التعليمية بشكل صحيح.');
      return;
    }

    if (config.packagePromoEnabled && promoInput.trim() && !appliedPromo) {
      setError('يرجى الضغط على «تطبيق الكود» لتفعيل البروموكود أو مسح الحقل قبل الإرسال.');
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
        `يرجى إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${effectivePackagePrice} جنيه مصري قبل إرسال طلب الباكدج.`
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

    for (let i = 0; i < subjectDrafts.length; i += 1) {
      const draft = subjectDrafts[i];
      if (draft.researchTitle.trim().length < 5) {
        setActiveSubjectIdx(i);
        setError(`يرجى كتابة عنوان البحث لمادة (${draft.subject}).`);
        return;
      }
      if (draft.questions.some((q) => q.trim().length < 6)) {
        setActiveSubjectIdx(i);
        setError(
          `يرجى استكمال جميع الأسئلة الخمسة لمادة (${draft.subject}) بشكل واضح.`
        );
        return;
      }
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
      formData.append('trackId', trackId);
      formData.append('fourthSubject', fourthSubject);
      if (teamName.trim()) {
        formData.append('teamName', teamName.trim());
      }
      if (supervisorName.trim()) {
        formData.append('supervisorName', supervisorName.trim());
      }
      formData.append('participationMode', participationMode);
      formData.append('formFillMode', formFillMode);
      formData.append('includePptx', includePptx && canAddPptxToFourth ? 'true' : 'false');
      if (includePptx && canAddPptxToFourth) {
        formData.append('pptxSlideCount', String(pptxSlideCount));
      }
      formData.append('participants', JSON.stringify(participants));
      formData.append(
        'items',
        JSON.stringify(
          subjectDrafts.map((d) => ({
            subject: d.subject,
            researchTitle: d.researchTitle.trim(),
            mainResearchQuestion: d.mainResearchQuestion.trim() || undefined,
            questions: d.questions.map((q) => q.trim()),
          }))
        )
      );
      formData.append('paymentMethod', paymentMethod);
      formData.append('sender_phone', senderPhoneCheck.cleaned);
      if (appliedPromo) {
        formData.append('promoCode', appliedPromo.code);
      }
      if (receiptState?.receiptToken) {
        formData.append('receiptToken', receiptState.receiptToken);
      } else {
        formData.append('proof', readyProofFile, readyProofFile.name);
      }

      const res = await submitPackageRequest(token, formData);
      setSubmittedPackage(res.package);
      setPackageBuyersCount((prev) => prev + 1);
      fetchPackageStats(token)
        .then((statsRes) => {
          setPackageBuyersCount(statsRes.packageBuyersCount);
          setCompletedPackagesCount(statsRes.completedPackagesCount);
        })
        .catch(() => {
          // Optimistic +1 already applied
        });
      void (async () => {
        try {
          const pkgOrderId = `pkg_ref_${(res.package.packageCode || `pkg_${res.package.id}`).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
          const uploaded = await uploadReceiptToCloudStorage(pkgOrderId, readyProofFile);
          await syncSingleOrderRecordToCloud({
            kind: 'PACKAGE',
            item: res.package,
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
        setError('حدث خطأ أثناء إرسال طلب الباكدج. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (submittedPackage) {
    const waUrl = buildWhatsAppSupportUrl(config, {
      referenceCode: submittedPackage.packageCode,
      studentPhone: user.phone,
      participationMode: submittedPackage.participationMode,
      participantsCount: submittedPackage.participants.length,
      subject: `${config.packageMandatorySubjects.join('، ')}، ${submittedPackage.fourthSubject}`,
      trackLabel: submittedPackage.trackLabel,
      isPackage: true,
      amountEgp: submittedPackage.paymentAmountEgp,
    });

    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <div className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-10 space-y-6">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-7 h-7 text-[#00e5a3] shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-[#00e5a3] mb-1">
                تم استلام طلب باكدج الـ 4 مواد وإيصال الدفع بنجاح
              </div>
              <h2 className="font-display text-2xl font-bold text-[#f0f4f8]">
                باكدج رقم{' '}
                <span className="font-mono-code text-[#38bdf8] tabular-nums">{submittedPackage.packageCode}</span>
              </h2>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#102424] border border-[#00e5a3]/25 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-[#f0f4f8]">
              <Users className="w-4 h-4 text-[#00e5a3] shrink-0" />
              <span>تم تسجيل طلبك في عداد مشتري باكدج البكالوريا</span>
            </div>
            <span className="font-display text-base sm:text-lg font-extrabold text-[#00e5a3] tabular-nums whitespace-nowrap">
              <span dir="ltr">+{packageBuyersCount.toLocaleString('ar-EG')}</span> مشتري
            </span>
          </div>

          <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-2 text-sm text-[#cbd5e1]">
            <div>
              <span className="font-semibold text-[#f0f4f8]">المسار والمادة الرابعة:</span>{' '}
              {submittedPackage.trackLabel} — {submittedPackage.fourthSubject}
            </div>
            {submittedPackage.teamName && (
              <div>
                <span className="font-semibold text-[#f0f4f8]">اسم المجموعة / الفريق:</span>{' '}
                {submittedPackage.teamName}
              </div>
            )}
            {submittedPackage.supervisorName && (
              <div>
                <span className="font-semibold text-[#f0f4f8]">اسم المعلم / المشرف:</span>{' '}
                {submittedPackage.supervisorName}
              </div>
            )}
            <div>
              <span className="font-semibold text-[#f0f4f8]">الأبحاث المشمولة (4 أبحاث):</span>{' '}
              {submittedPackage.researches.map((r) => r.subject).join(' · ')}
            </div>
            <div>
              <span className="font-semibold text-[#f0f4f8]">نظام المشاركة:</span>{' '}
              {submittedPackage.participationMode === 'INDIVIDUAL'
                ? 'بحث فردي (طالب واحد — 5 أسئلة لكل مادة)'
                : `بحث جماعي (${submittedPackage.participants.length} طلاب)`}
            </div>
            <div>
              <span className="font-semibold text-[#f0f4f8]">الحالة الحالية:</span>{' '}
              بانتظار مراجعة الدفع ({submittedPackage.paymentAmountEgp} ج.م
              {submittedPackage.promoCode
                ? ` — بعد خصم ${submittedPackage.discountAmountEgp || config.packagePromoDiscountEgp || 25} ج.م بكود ${submittedPackage.promoCode}`
                : ''}
              ) من إدارة {config.platformName}
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#f59e0b]/12 border border-[#f59e0b]/30 flex items-start gap-2.5 text-xs sm:text-sm text-[#fde68a]">
            <Clock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <div>
              <strong>المدة المتوقعة لتجهيز أبحاث الباكدج:</strong> يستغرق إعداد ومراجعة الأبحاث الأربعة من{' '}
              <span className="font-bold">ساعة واحدة حتى 72 ساعة</span>، وتظهر ملفات PDF جاهزة للتحميل في صفحة «أبحاثي».
            </div>
          </div>

          <p className="text-sm text-[#94a3b8] leading-relaxed">
            سيتم مراجعة إيصال الدفع من قبل الإدارة، وبمجرد الاعتماد يبدأ توليد جميع الأبحاث الأربعة بالتتابع (كل بحث {config.minPages === config.maxPages ? `${config.minPages} صفحة PDF` : `${config.minPages}–${config.maxPages} صفحة PDF`} باللغة المخصصة للمادة) خلال مدة تتراوح بين ساعة واحدة و72 ساعة لتظهر جاهزة للتحميل في صفحة «أبحاثي».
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
              <span>متابعة الباكدج في أبحاثي</span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const effectiveTrackLabel =
    studySystem === 'LANGUAGES' && selectedTrack && !selectedTrack.label.includes('لغات')
      ? `${selectedTrack.label} (مدارس اللغات)`
      : selectedTrack?.label;

  const previewWhatsAppUrl = buildWhatsAppSupportUrl(config, {
    studentPhone: user.phone,
    participationMode,
    participantsCount: participants.length,
    subject: `${config.packageMandatorySubjects[0]}، ${config.packageMandatorySubjects[1]}، ${effectiveHistorySubject}، ${fourthSubject}`,
    trackLabel: effectiveTrackLabel,
    isPackage: true,
    amountEgp: effectivePackagePrice,
  });

  const activeDraft = subjectDrafts[activeSubjectIdx] || subjectDrafts[0];
  const activeLangSpec = resolveFrontendSubjectLanguageSpec(activeDraft.subject, studySystem, schoolName);
  const activeLang = activeLangSpec.code;
  const activeInputDir = activeLangSpec.dir;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/12 pb-6">
        <div>
          <div className="text-xs font-semibold text-[#00e5a3] mb-1 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" />
            <span>منصة {config.platformName} · الباكدج الشامل لثانية بكالوريا</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#f0f4f8]">
            باكدج الـ 4 مواد الكامل حسب المسار
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-[#94a3b8]">
            <span>3 مواد إجبارية (العربية · الإنجليزية · التاريخ) + المادة الرابعة التخصصية</span>
            <span aria-hidden="true">·</span>
            <span>4 ملفات PDF مستقلة</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-[#00e5a3] tabular-nums">
              سعر الباكدج: {config.packagePriceEgp} جنيه مصري
              {isPackageBlackFridayActive ? (
                <>
                  {' '}
                  <del className="text-[#64748b] font-normal">{regularPackagePrice} ج.م</del>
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
          <strong className="font-bold">تنويه مدة إعداد الأبحاث:</strong> يستغرق مراجعة الطلب وتجهيز أبحاث الباكدج الأربعة من{' '}
          <span className="font-bold underline decoration-[#f59e0b]">ساعة واحدة حتى 72 ساعة</span>{' '}
          من وقت إرسال الطلب وتأكيد الدفع.
        </div>
      </div>

      {/* Live Package Buyers Counter at the top of Package Page */}
      <div className="mb-6 p-4 sm:p-5 rounded-2xl bg-[#102424] border border-[#00e5a3]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#00e5a3]/15 border border-[#00e5a3]/30 text-[#00e5a3] flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-semibold text-[#00e5a3]">
              إحصائية مباشرة لباكدج الـ 4 مواد (ثانية بكالوريا)
            </div>
            <div className="text-sm sm:text-base font-bold text-[#f0f4f8] mt-0.5">
              إجمالي الطلاب والمجموعات الذين اشتروا الباكدج حتى الآن
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 sm:gap-6 shrink-0">
          <div className="bg-[#111a24] border border-[#00e5a3]/25 rounded-xl px-4 py-2.5 text-center min-w-[110px]">
            <div className="text-[11px] font-semibold text-[#94a3b8]">
              إجمالي المشترين
            </div>
            <div
              dir="ltr"
              data-testid="package-buyers-count"
              className="font-display text-2xl font-extrabold text-[#00e5a3] tabular-nums leading-tight mt-0.5"
            >
              +{packageBuyersCount.toLocaleString('ar-EG')}
            </div>
          </div>

          {completedPackagesCount > 0 && (
            <div className="bg-[#111a24] border border-[#38bdf8]/25 rounded-xl px-4 py-2.5 text-center min-w-[110px]">
              <div className="text-[11px] font-semibold text-[#94a3b8]">
                باكدجات مكتملة
              </div>
              <div
                dir="ltr"
                className="font-display text-2xl font-extrabold text-[#38bdf8] tabular-nums leading-tight mt-0.5"
              >
                +{completedPackagesCount.toLocaleString('ar-EG')}
              </div>
            </div>
          )}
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
        {/* Section 1: Metadata + Track + 4th Subject */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="border-b border-white/10 pb-3">
            <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
              1. البيانات الدراسية واختيار المسار والمادة الرابعة
            </h2>
            <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
              يشمل الباكدج 3 أبحاث إجبارية (اللغة العربية، اللغة الإنجليزية، التاريخ) بالإضافة إلى بحث رابع تختاره حسب مسارك.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="pkg-student-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم صاحب الحساب / مقدم الطلب
              </label>
              <input
                id="pkg-student-name"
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
                htmlFor="pkg-school"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المدرسة
              </label>
              <input
                id="pkg-school"
                type="text"
                required
                value={schoolName}
                onChange={(e) => {
                  const val = e.target.value;
                  setSchoolName(val);
                  if (!studySystemManuallySet && isLanguagesSchoolInput(val)) {
                    applyStudySystemChange('LANGUAGES', false);
                  }
                }}
                placeholder="مثال: مدرسة الأورمان الثانوية أو مدرسة اللغات الرسمية"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="pkg-admin"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                الإدارة التعليمية
              </label>
              <input
                id="pkg-admin"
                type="text"
                required
                value={educationalAdmin}
                onChange={(e) => setEducationalAdmin(e.target.value)}
                placeholder="مثال: إدارة الدقي التعليمية"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="pkg-team-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المجموعة / الفريق <span className="text-xs font-normal text-[#94a3b8]">(اختياري — يُطبع في أغلفة أبحاث الباكدج)</span>
              </label>
              <input
                id="pkg-team-name"
                type="text"
                maxLength={120}
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                placeholder="مثال: فريق التميز العلمي"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="pkg-supervisor-name"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                اسم المعلم / المشرف <span className="text-xs font-normal text-[#94a3b8]">(اختياري — يُطبع في الصفحة الأولى لكل بحث)</span>
              </label>
              <input
                id="pkg-supervisor-name"
                type="text"
                maxLength={120}
                value={supervisorName}
                onChange={(e) => setSupervisorName(e.target.value)}
                placeholder="مثال: أ. محمد محمود"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0b1118]/90 border border-white/15 text-[#f0f4f8] placeholder:text-[#64748b] rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>
          </div>

          {/* Study System Selection (Arabic vs Languages) */}
          <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-2.5">
            <div className="text-sm font-semibold text-[#f0f4f8]">
              نظام الدراسة لباكدج الـ 4 مواد:
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => applyStudySystemChange('ARABIC')}
                className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer ${
                  studySystem === 'ARABIC'
                    ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                    : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                }`}
              >
                <div className="font-bold text-sm">مدارس عربي (حكومي)</div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  اللغة العربية والتاريخ بالعربية + الإنجليزية بالإنجليزية + المادة الرابعة التخصصية بالعربية (أو لغة أجنبية ثانية بنفس لغتها)
                </div>
              </button>
              <button
                type="button"
                onClick={() => applyStudySystemChange('LANGUAGES')}
                className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer ${
                  studySystem === 'LANGUAGES'
                    ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                    : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                }`}
              >
                <div className="font-bold text-sm">مدارس اللغات (تجريبي / رسمي لغات)</div>
                <div className="text-xs text-[#94a3b8] mt-0.5">
                  المادة الرابعة التخصصية بالإنجليزية الأكاديمية 100% + الإنجليزية بالإنجليزية، بينما العربية والتاريخ تظل بالعربية دائماً
                </div>
              </button>
            </div>
          </div>

          {/* Track Selection */}
          <div>
            <div className="text-sm font-semibold text-[#cbd5e1] mb-2.5">
              اختر مسارك في ثانية بكالوريا:
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {config.baccalaureateTracks.map((track) => {
                const active = track.id === trackId;
                return (
                  <button
                    key={track.id}
                    type="button"
                    onClick={() => handleSelectTrack(track.id)}
                    className={`p-4 rounded-xl border text-right transition-colors cursor-pointer ${
                      active
                        ? 'border-[#00e5a3] bg-[#00e5a3]/10 text-[#f0f4f8]'
                        : 'border-white/12 bg-[#162230] text-[#cbd5e1] hover:border-white/25'
                    }`}
                  >
                    <div className="font-bold text-sm text-[#f0f4f8]">
                      {track.label}
                    </div>
                    <div className="text-xs text-[#94a3b8] mt-1 leading-relaxed">
                      {track.fourthSubjectOptions.join(' أو ')}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4th Subject Selection */}
          {selectedTrack && (
            <div className="p-4 rounded-xl bg-[#162230] border border-white/10 space-y-3">
              <div className="text-sm font-semibold text-[#f0f4f8]">
                اختر المادة الرابعة ضمن {selectedTrack.label}:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {selectedTrack.fourthSubjectOptions.map((option) => {
                  const chosen = fourthSubject === option;
                  const optSpec = resolveFrontendSubjectLanguageSpec(option, studySystem, schoolName);
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => handleSelectFourthSubject(option)}
                      className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer ${
                        chosen
                          ? 'border-[#00e5a3] bg-[#00e5a3]/12 text-[#00e5a3]'
                          : 'border-white/12 bg-[#111a24] text-[#cbd5e1] hover:border-white/25'
                      }`}
                    >
                      <div className="font-bold text-sm text-[#f0f4f8]">{option}</div>
                      <div className="text-xs text-[#94a3b8] mt-0.5">
                        {optSpec.isForeignLanguageSubject
                          ? `محتوى البحث العلمي بالكامل باللغة ${optSpec.languageLabelNative}${optSpec.keepMinistryFormsArabic ? ' مع بقاء الاستمارات بالعربية' : ''}`
                          : optSpec.code === 'EN'
                            ? `يُكتب البحث بالكامل بالإنجليزية الأكاديمية (${optSpec.localizedSubjectName})`
                            : 'يُكتب البحث وتُصدر النسخة باللغة العربية الفصيحة'}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="text-xs text-[#cbd5e1] pt-1 leading-relaxed">
                <strong>المواد الأربع المشمولة في طلبك:</strong>{' '}
                اللغة العربية (عربي — ثابت) · اللغة الإنجليزية (إنجليزي) ·{' '}
                {effectiveHistorySubject} (عربي — ثابت) ·{' '}
                <span className="font-bold text-[#00e5a3]">
                  {fourthSubject} (
                  {
                    resolveFrontendSubjectLanguageSpec(fourthSubject, studySystem, schoolName)
                      .languageNameAr
                  }
                  )
                </span>
              </div>
            </div>
          )}

          {/* Ministry Forms Fill Mode & Fourth-Subject Specialization PowerPoint */}
          <div className="pt-2 border-t border-white/10 space-y-4">
            <div>
              <div className="text-sm font-semibold text-[#f0f4f8] mb-2">
                طريقة تعبئة استمارات الأبحاث الأربعة (العمل الجماعي والفردي):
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
                      تُطبع بيانات الطلاب وتوزيع الأسئلة والمشرف كاملةً وجاهزة داخل استمارات المتابعة.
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
                      تُترك حقول العمل الجماعي والفردي ومتابعة المعلم فارغة بأسطر نظيفة للكتابة اليدوية بالقلم.
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {canAddPptxToFourth ? (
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
                      <span>إضافة عرض باوربوينت (PPTX) للمادة التخصصية فقط ({fourthSubject})</span>
                      <span className="text-xs font-bold text-[#00e5a3] tabular-nums">
                        (+{pptxAddon11To12} أو +{pptxAddon13To15} ج.م)
                      </span>
                    </div>
                    <p className="text-xs text-[#94a3b8] mt-1">
                      خيار مخصص للمادة الرابعة التخصصية فقط (لا يشمل العربية أو الإنجليزية أو التاريخ): يصدر عرض PowerPoint 16:9 جاهز للمناقشة المدرسية.
                    </p>
                  </div>
                </label>

                {includePptx && (
                  <div className="pt-2 border-t border-white/10 space-y-2">
                    <div className="text-xs font-semibold text-[#cbd5e1]">
                      اختر عدد شرائح عرض الباوربوينت لمادة {fourthSubject}:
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
                  إضافة عرض الباوربوينت متاحة لمواد التخصص التخصصية فقط (غير مفعلة للغة الإنجليزية أو العربية أو التاريخ).
                </span>
              </div>
            )}
          </div>
        </section>

        {/* Section 2: Participation Mode */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="border-b border-white/10 pb-3">
            <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
              2. نظام المشاركة وتوزيع الأسئلة الخمسة
            </h2>
            <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
              يُطبق هذا التوزيع على جميع أبحاث الباكدج الأربعة (فردي لطالب واحد أو جماعي من 2 إلى {config.maxGroupStudents} طلاب).
            </p>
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
                  الطالب مسؤول عن الأسئلة الخمسة في المواد الأربع.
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
                  إضافة أسماء المجموعة وإسناد الأسئلة الخمسة على الأعضاء.
                </div>
              </div>
            </button>
          </div>

          {participationMode === 'INDIVIDUAL' ? (
            <div className="p-4 rounded-xl bg-[#162230] border border-white/10 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                  اسم الطالب في أغلفة الأبحاث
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
                  className="w-full px-3 py-2 text-sm text-[#f0f4f8] placeholder:text-[#64748b] bg-[#0b1118]/90 border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#cbd5e1] mb-1">
                  الأسئلة المسندة
                </label>
                <div className="px-3 py-2 text-sm bg-[#0b1118]/90 border border-[#00e5a3]/25 rounded-lg text-[#00e5a3] font-semibold">
                  الأسئلة الخمسة كاملةً في كل مادة (س1 – س5)
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-[#94a3b8]">
                  عدد الأعضاء:{' '}
                  <strong className="tabular-nums text-[#f0f4f8]">
                    {participants.length}
                  </strong>{' '}
                  من {config.maxGroupStudents}
                  {missingQuestions.length > 0 && (
                    <span className="text-[#f59e0b] font-semibold mr-3">
                      (أسئلة غير موزعة: {missingQuestions.join('، ')})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoDistributeQuestions}
                    className="px-3 py-1.5 text-xs font-semibold text-[#cbd5e1] bg-[#162230] border border-white/12 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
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
                      <span>
                        إضافة طالب ({participants.length}/{config.maxGroupStudents})
                      </span>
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
                              prev.map((m, i) => (i === idx ? { ...m, name: val } : m))
                            );
                          }}
                          className="w-full px-3 py-2 text-sm text-[#f0f4f8] bg-[#0b1118]/90 border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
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
                              prev.map((m, i) => (i === idx ? { ...m, phone: val } : m))
                            );
                          }}
                          className="w-full px-3 py-2 text-sm text-[#f0f4f8] text-right tabular-nums bg-[#0b1118]/90 border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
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
                              prev.map((m, i) => (i === idx ? { ...m, role: val } : m))
                            );
                          }}
                          className="w-full px-3 py-2 text-sm text-[#f0f4f8] bg-[#0b1118]/90 border border-white/15 rounded-lg focus:outline-none focus:border-[#00e5a3]"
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

        {/* Section 3: 4 Subjects Titles + 5 Questions Each */}
        <section className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                3. عناوين وأسئلة المواد الأربع (5 أسئلة لكل مادة)
              </h2>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
                اضغط على زر الاقتراح التلقائي لتعبئة عناوين وأسئلة المواد الأربع باللغة المناسبة لكل مادة، أو اكتبها وعدّلها يدوياً.
              </p>
            </div>

            <button
              type="button"
              disabled={
                suggestingAll ||
                verifyingReceipt ||
                !receiptState ||
                receiptState.remainingSuggestUses <= 0
              }
              onClick={handleSuggestAllPackage}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#00e5a3] bg-[#00e5a3]/10 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/20 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {!receiptState ? (
                <Lock className="w-4 h-4 text-[#f59e0b]" />
              ) : (
                <Sparkles className="w-4 h-4 text-[#00e5a3]" />
              )}
              <span>
                {verifyingReceipt
                  ? 'جاري التحقق من الإيصال...'
                  : !receiptState
                    ? 'اقتراح الـ 4 مواد (يتطلب رفع الإيصال)'
                    : receiptState.remainingSuggestUses <= 0
                      ? 'تم استنفاد محاولات الاقتراح (2/2)'
                      : suggestingAll
                        ? 'جاري تجهيز الـ 4 مواد بالذكاء الاصطناعي...'
                        : `اقتراح عناوين وأسئلة الـ 4 مواد (${receiptState.remainingSuggestUses}/${receiptState.maxSuggestUses})`}
              </span>
            </button>
          </div>

          {!receiptState ? (
            <div className="p-3.5 rounded-xl bg-[#f59e0b]/10 border border-[#f59e0b]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm text-[#fde68a]">
              <div className="flex items-start gap-2">
                <Lock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
                <span>
                  أزرار <strong>الاقتراح التلقائي</strong> مقفلة حالياً لحين سداد رسوم الباكدج ورفع إيصال الدفع في القسم (4) أدناه (حد أقصى محاولتان لكل إيصال)، أو يمكنك كتابة العناوين والأسئلة يدوياً.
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
                ? `تم التحقق من إيصال الدفع — متبقي لك ${receiptState.remainingSuggestUses} من أصل ${receiptState.maxSuggestUses} محاولة لاقتراح المواضيع والأسئلة.`
                : `تم استخدام الحد الأقصى لمحاولات الاقتراح (${receiptState.maxSuggestUses}/${receiptState.maxSuggestUses}) لهذا الإيصال. يمكنك تعديل العناوين والأسئلة يدوياً.`}
            </div>
          )}

          {suggestError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-xs sm:text-sm font-semibold text-[#fda4af]"
            >
              {suggestError}
            </div>
          )}

          {suggestSuccess && (
            <div className="p-3.5 rounded-xl bg-[#00e5a3]/10 border border-[#00e5a3]/30 text-xs sm:text-sm font-semibold text-[#6ee7b7]">
              {suggestSuccess}
            </div>
          )}

          {/* 4 Subject Tabs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            {subjectDrafts.map((draft, idx) => {
              const isSelected = activeSubjectIdx === idx;
              const filledQuestionsCount = draft.questions.filter(
                (q) => q.trim().length >= 6
              ).length;
              const isReady =
                draft.researchTitle.trim().length >= 5 && filledQuestionsCount === 5;
              return (
                <button
                  key={`${draft.subject}-${idx}`}
                  type="button"
                  onClick={() => setActiveSubjectIdx(idx)}
                  className={`p-3 rounded-xl border text-right transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#00e5a3] bg-[#00e5a3]/10'
                      : 'border-white/12 bg-[#162230] hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-[#94a3b8]">
                    <span>{idx < 3 ? `إجباري ${idx + 1}` : 'المادة الرابعة'}</span>
                    <span
                      className={`tabular-nums font-bold ${
                        isReady ? 'text-[#00e5a3]' : 'text-[#f59e0b]'
                      }`}
                    >
                      {filledQuestionsCount}/5
                    </span>
                  </div>
                  <div className="font-bold text-sm text-[#f0f4f8] mt-1 truncate">
                    {draft.subject}
                  </div>
                  <div className="text-[11px] text-[#94a3b8] mt-0.5">
                    {getLanguageHint(draft.subject, studySystem, schoolName)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Subject Editor */}
          <div className="p-5 rounded-xl bg-[#162230] border border-white/10 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#f0f4f8]">
                  المادة {activeSubjectIdx + 1}: {activeDraft.subject}
                </h3>
                <div className="text-xs text-[#00e5a3] mt-0.5">
                  {getLanguageHint(activeDraft.subject, studySystem, schoolName)}
                </div>
              </div>

              <button
                type="button"
                disabled={
                  suggestingSubjectIdx === activeSubjectIdx ||
                  verifyingReceipt ||
                  !receiptState ||
                  receiptState.remainingSuggestUses <= 0
                }
                onClick={() => handleSuggestSingleSubjectQuestions(activeSubjectIdx)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#00e5a3] bg-[#0b1118]/90 border border-[#00e5a3]/30 hover:bg-[#00e5a3]/15 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {!receiptState ? (
                  <Lock className="w-3.5 h-3.5 text-[#f59e0b]" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-[#00e5a3]" />
                )}
                <span>
                  {!receiptState
                    ? 'اقتراح 5 أسئلة (ارفع الإيصال أولاً)'
                    : receiptState.remainingSuggestUses <= 0
                      ? 'استُنفدت المحاولات'
                      : suggestingSubjectIdx === activeSubjectIdx
                        ? 'جاري الاقتراح...'
                        : 'اقتراح 5 أسئلة لعنوان هذه المادة'}
                </span>
              </button>
            </div>

            <div>
              <label
                htmlFor="pkg-active-title"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                عنوان البحث لمادة {activeDraft.subject}
              </label>
              <input
                id="pkg-active-title"
                type="text"
                dir={activeInputDir}
                value={activeDraft.researchTitle}
                onChange={(e) => {
                  const val = e.target.value;
                  setSubjectDrafts((prev) =>
                    prev.map((d, i) =>
                      i === activeSubjectIdx ? { ...d, researchTitle: val } : d
                    )
                  );
                }}
                placeholder={
                  activeLang === 'EN'
                    ? 'Write the English research title here...'
                    : activeLang === 'FR'
                      ? 'Saisissez le titre de recherche en français ici...'
                      : activeLang === 'DE'
                        ? 'Geben Sie hier den deutschen Forschungstitel ein...'
                        : activeLang === 'IT'
                          ? 'Inserisci qui il titolo della ricerca in italiano...'
                          : activeLang === 'ES'
                            ? 'Escriba aquí el título de investigación en español...'
                            : activeLang === 'ZH'
                              ? '请在此输入中文研究课题名称...'
                              : activeLang === 'FOREIGN'
                                ? `Enter the research title in ${activeLangSpec.languageLabelNative}...`
                                : `اكتب عنوان البحث لمادة ${activeDraft.subject}...`
                }
                className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] placeholder-[#64748b] bg-[#0b1118]/90 border border-white/15 rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div>
              <label
                htmlFor="pkg-active-main-question"
                className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
              >
                السؤال الرئيسي لمادة {activeDraft.subject}{' '}
                <span className="text-xs font-normal text-[#94a3b8]">
                  (يُطبع في الصفحة الأولى — اختياري: يُصاغ تلقائياً إذا تُرك فارغاً)
                </span>
              </label>
              <textarea
                id="pkg-active-main-question"
                rows={2}
                maxLength={600}
                dir={activeInputDir}
                value={activeDraft.mainResearchQuestion}
                onChange={(e) => {
                  const val = e.target.value;
                  setSubjectDrafts((prev) =>
                    prev.map((d, i) =>
                      i === activeSubjectIdx ? { ...d, mainResearchQuestion: val } : d
                    )
                  );
                }}
                placeholder={
                  activeLang === 'EN'
                    ? 'Write the Main Research Question in English (or leave blank for AI generation)...'
                    : activeLang === 'FR'
                      ? 'Saisissez la question de recherche principale en français (ou laissez vide)...'
                      : activeLang === 'DE'
                        ? 'Schreiben Sie die Hauptforschungsfrage auf Deutsch (oder lassen Sie es leer)...'
                        : activeLang === 'IT'
                          ? 'Scrivi la domanda di ricerca principale in italiano (o lascia vuoto)...'
                          : activeLang === 'ES'
                            ? 'Escriba la pregunta principal en español (o déjela vacía)...'
                            : activeLang === 'ZH'
                              ? '请输入中文核心研究问题（留空将自动生成）...'
                              : activeLang === 'FOREIGN'
                                ? `Write main research question in ${activeLangSpec.languageLabelNative} (optional)...`
                                : `اكتب السؤال الرئيسي لمادة ${activeDraft.subject} أو اتركه فارغاً ليُصاغ تلقائياً...`
                }
                className="w-full px-3.5 py-2.5 text-sm text-[#f0f4f8] placeholder-[#64748b] bg-[#0b1118]/90 border border-white/15 rounded-xl focus:outline-none focus:border-[#00e5a3]"
              />
            </div>

            <div className="space-y-3">
              {activeDraft.questions.map((qText, qIdx) => (
                <div key={qIdx}>
                  <label
                    htmlFor={`pkg-q-${activeSubjectIdx}-${qIdx}`}
                    className="block text-xs sm:text-sm font-semibold text-[#cbd5e1] mb-1"
                  >
                    السؤال {ARABIC_ORDINALS[qIdx]} ({activeDraft.subject})
                  </label>
                  <textarea
                    id={`pkg-q-${activeSubjectIdx}-${qIdx}`}
                    rows={2}
                    dir={activeInputDir}
                    value={qText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSubjectDrafts((prev) =>
                        prev.map((d, i) =>
                          i === activeSubjectIdx
                            ? {
                                ...d,
                                questions: d.questions.map((item, j) =>
                                  j === qIdx ? val : item
                                ),
                              }
                            : d
                        )
                      );
                    }}
                    placeholder={
                      activeLang === 'EN'
                        ? `Research question ${qIdx + 1} in English...`
                        : activeLang === 'FR'
                          ? `Question de recherche ${qIdx + 1} en français...`
                          : activeLang === 'DE'
                            ? `Forschungsfrage ${qIdx + 1} auf Deutsch...`
                            : activeLang === 'IT'
                              ? `Domanda di ricerca ${qIdx + 1} in italiano...`
                              : activeLang === 'ES'
                                ? `Pregunta de investigación ${qIdx + 1} en español...`
                                : activeLang === 'ZH'
                                  ? `第 ${qIdx + 1} 个研究子问题（中文）...`
                                  : activeLang === 'FOREIGN'
                                    ? `Research question ${qIdx + 1} in ${activeLangSpec.languageLabelNative}...`
                                    : `اكتب السؤال ${ARABIC_ORDINALS[qIdx]}...`
                    }
                    className="w-full px-3.5 py-2 text-sm text-[#f0f4f8] placeholder-[#64748b] bg-[#0b1118]/90 border border-white/15 rounded-xl focus:outline-none focus:border-[#00e5a3]"
                  />
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Section 4: Payment Gate + Package Promo Code */}
        <section
          id="pkg-payment-proof-section"
          className="bg-[#111a24] border border-white/12 rounded-2xl p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-lg font-bold text-[#f0f4f8]">
                4. سداد رسوم الباكدج وإرفاق إثبات الدفع
              </h2>
              <p className="text-xs sm:text-sm text-[#94a3b8] mt-1">
                دفع واحد شامل للأبحاث الأربعة، ويبدأ التوليد فور مراجعة الإدارة لإثبات التحويل.
              </p>
            </div>
            <div className="text-left">
              <div className="text-xs text-[#94a3b8]">
                {isPackageBlackFridayActive
                  ? 'إجمالي الباكدج (عرض الـ 12 ساعة)'
                  : 'إجمالي الباكدج (4 أبحاث)'}
                {includePptx && canAddPptxToFourth
                  ? ` · يشمل +${pptxAddonCost} ج.م باوربوينت (${pptxSlideCount} شريحة)`
                  : ''}
              </div>
              <div className="flex items-baseline gap-2 justify-end">
                {(appliedPromo || isPackageBlackFridayActive) && (
                  <span className="text-sm font-semibold text-[#64748b] line-through tabular-nums">
                    {regularPackagePrice +
                      (includePptx && canAddPptxToFourth
                        ? pptxSlideCount <= 12
                          ? config.regularPptxAddon11To12Egp ?? 15
                          : config.regularPptxAddon13To15Egp ?? 20
                        : 0)}{' '}
                    ج.م
                  </span>
                )}
                <span className="font-mono-code text-2xl font-bold text-[#00e5a3] tabular-nums">
                  {effectivePackagePrice} جنيه مصري
                </span>
              </div>
              {appliedPromo ? (
                <div className="text-xs font-semibold text-[#00e5a3] mt-0.5 tabular-nums">
                  {isPackageBlackFridayActive
                    ? `عرض الـ 12 ساعة + خصم ${appliedPromo.discountEgp} ج.م بكود ${appliedPromo.code}`
                    : `تم خصم ${appliedPromo.discountEgp} ج.م بكود ${appliedPromo.code}`}
                </div>
              ) : isPackageBlackFridayActive ? (
                <div className="text-xs font-semibold text-[#f87171] mt-0.5 tabular-nums">
                  بدلاً من {regularPackagePrice} ج.م
                  {config.packagePromoEnabled
                    ? ` (ومع كود الخصم يصبح ${Math.max(0, config.packagePriceEgp - (config.packagePromoDiscountEgp || 25) + pptxAddonCost)} ج.م فقط!)`
                    : ''}
                </div>
              ) : null}
            </div>
          </div>

          {/* Package Promo Code Box */}
          {config.packagePromoEnabled && (
          <div className="p-4 rounded-xl bg-[#102424] border border-[#00e5a3]/25 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-[#f0f4f8]">
                <Tag className="w-4 h-4 text-[#00e5a3] shrink-0" />
                <span>هل لديك كود خصم (بروموكود) لباكدج البكالوريا؟</span>
              </div>
              {isPackageBlackFridayActive && !appliedPromo && (
                <span className="text-xs font-semibold text-[#fca5a5] tabular-nums">
                  بتطبيق الكود يصبح السعر {Math.max(0, config.packagePriceEgp - (config.packagePromoDiscountEgp || 25))} ج.م
                </span>
              )}
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                type="text"
                dir="ltr"
                value={promoInput}
                disabled={Boolean(appliedPromo) || promoBusy}
                onChange={(e) => {
                  setPromoInput(e.target.value);
                  setPromoFeedback(null);
                }}
                placeholder="أدخل كود الخصم هنا..."
                className="flex-1 min-w-0 px-3.5 py-2 text-sm text-[#f0f4f8] placeholder-[#64748b] text-right uppercase bg-[#0b1118]/90 border border-white/15 rounded-xl focus:outline-none focus:border-[#00e5a3] disabled:opacity-60"
              />
              {!appliedPromo ? (
                <button
                  type="button"
                  disabled={promoBusy}
                  onClick={() => void handleApplyPromo()}
                  className="px-4 py-2 text-xs sm:text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {promoBusy ? 'جاري التحقق...' : 'تطبيق الكود'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleClearPromo}
                  className="px-4 py-2 text-xs sm:text-sm font-semibold text-[#cbd5e1] bg-[#162230] border border-white/15 hover:bg-white/10 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  إزالة الكود
                </button>
              )}
            </div>
            {promoFeedback && (
              <div
                className={`text-xs font-semibold ${
                  promoFeedback.type === 'success'
                    ? 'text-[#00e5a3]'
                    : 'text-[#fda4af]'
                }`}
              >
                {promoFeedback.text}
              </div>
            )}
          </div>
          )}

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
                تحويل {effectivePackagePrice} ج.م على رقم المحفظة الموضح أدناه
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
                تحويل {effectivePackagePrice} ج.م عبر الرقم الموضح أدناه
              </div>
            </button>
          </div>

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
                  onClick={() => handleCopy('vf', config.vodafoneCashNumber)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#0b1118]/90 border border-white/15 hover:border-[#00e5a3]/50 rounded-lg cursor-pointer transition-colors"
                >
                  {copiedField === 'vf' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#00e5a3]" />
                      <span className="text-[#00e5a3]">تم النسخ</span>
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
                  onClick={() => handleCopy('ip-num', config.instapayHandle)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#f0f4f8] bg-[#0b1118]/90 border border-white/15 hover:border-[#00e5a3]/50 rounded-lg cursor-pointer transition-colors"
                >
                  {copiedField === 'ip-num' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#00e5a3]" />
                      <span className="text-[#00e5a3]">تم النسخ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>نسخ الرقم</span>
                    </>
                  )}
                </button>
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="pkg-sender-phone"
              className="block text-sm font-semibold text-[#cbd5e1] mb-1.5"
            >
              رقم الهاتف الذي تم التحويل منه *
            </label>
            <input
              id="pkg-sender-phone"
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

          <div className="min-w-0 max-w-full">
            <label
              htmlFor="pkg-proof-upload"
              className="block text-sm font-semibold text-[#cbd5e1] mb-2"
            >
              رفع إثبات الدفع (صورة تحويل أو إيصال PDF) — إلزامي
            </label>
            <label
              htmlFor="pkg-proof-upload"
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
                id="pkg-proof-upload"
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
                    الحجم: {(proofFile.size / 1024).toFixed(1)} كيلوبايت · النوع:{' '}
                    {proofFile.type || 'PDF'}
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
              className="p-4 rounded-xl bg-[#f43f5e]/10 border border-[#f43f5e]/30 text-sm font-semibold text-[#fda4af]"
            >
              {error}
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-[#f59e0b]/10 border border-[#f59e0b]/30 flex items-start gap-2.5 text-xs sm:text-sm text-[#fcd34d]">
            <Clock className="w-4 h-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <span>
              <strong>ملاحظة قبل الإرسال:</strong> يستغرق تجهيز ومراجعة أبحاث الباكدج من{' '}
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
                  ? 'جاري تجهيز ورفع الإثبات وإرسال طلب الباكدج...'
                  : verifyingReceipt
                    ? 'جاري التحقق من الإيصال...'
                    : `إرسال طلب الباكدج للمراجعة (${effectivePackagePrice} ج.م)`}
              </span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
