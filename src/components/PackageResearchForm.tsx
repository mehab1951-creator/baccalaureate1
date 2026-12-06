import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Layers,
  MessageCircle,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  User,
  Users,
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  submitPackageRequest,
  suggestPackageTopics,
  suggestResearchQuestions,
} from '../lib/api';
import type {
  AuthUser,
  BaccalaureateTrackId,
  ParticipantItem,
  ParticipationMode,
  PaymentMethod,
  PublicConfig,
  ResearchPackageItem,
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
  questions: string[];
}

const ARABIC_ORDINALS = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];

function getSubjectLanguage(subject: string): 'AR' | 'EN' | 'FR' {
  const norm = subject.trim().toLowerCase();
  if (norm.includes('إنجليز') || norm.includes('انجليز') || norm.includes('english')) {
    return 'EN';
  }
  if (norm.includes('فرنس') || norm.includes('french') || norm.includes('français')) {
    return 'FR';
  }
  return 'AR';
}

function getLanguageHint(subject: string): string {
  const lang = getSubjectLanguage(subject);
  if (lang === 'EN') return 'يُعد ويُصدر بالإنجليزية (LTR)';
  if (lang === 'FR') return 'يُعد ويُصدر بالفرنسية (LTR)';
  return 'يُعد ويُصدر بالعربية (RTL)';
}

function buildInitialDrafts(
  mandatorySubjects: string[],
  fourthSubject: string
): PackageSubjectDraft[] {
  return [...mandatorySubjects, fourthSubject].map((subj) => ({
    subject: subj,
    researchTitle: '',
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
  const [studentName, setStudentName] = useState(user.fullName);
  const [schoolName, setSchoolName] = useState('');
  const [educationalAdmin, setEducationalAdmin] = useState('');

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
      name: user.fullName,
      phone: user.phone,
      role: 'الباحث الرئيسي',
      questionNumbers: [1, 2, 3, 4, 5],
    },
  ]);

  const [suggestingAll, setSuggestingAll] = useState(false);
  const [suggestingSubjectIdx, setSuggestingSubjectIdx] = useState<number | null>(
    null
  );

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('VODAFONE_CASH');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedPackage, setSubmittedPackage] =
    useState<ResearchPackageItem | null>(null);

  useEffect(() => {
    return () => {
      if (proofPreviewUrl) {
        URL.revokeObjectURL(proofPreviewUrl);
      }
    };
  }, [proofPreviewUrl]);

  const handleSelectTrack = (nextTrackId: BaccalaureateTrackId) => {
    const nextTrack = config.baccalaureateTracks.find((t) => t.id === nextTrackId);
    if (!nextTrack) return;
    const nextFourth = nextTrack.fourthSubjectOptions[0];
    setTrackId(nextTrackId);
    setFourthSubject(nextFourth);
    setSubjectDrafts((prev) =>
      prev.map((draft, idx) =>
        idx === 3
          ? { subject: nextFourth, researchTitle: '', questions: ['', '', '', '', ''] }
          : draft
      )
    );
  };

  const handleSelectFourthSubject = (nextFourth: string) => {
    setFourthSubject(nextFourth);
    setSubjectDrafts((prev) =>
      prev.map((draft, idx) =>
        idx === 3
          ? { subject: nextFourth, researchTitle: '', questions: ['', '', '', '', ''] }
          : draft
      )
    );
  };

  const handleModeChange = (mode: ParticipationMode) => {
    setParticipationMode(mode);
    if (mode === 'INDIVIDUAL') {
      setParticipants([
        {
          index: 1,
          name: studentName.trim() || user.fullName,
          phone: user.phone,
          role: 'الباحث الرئيسي',
          questionNumbers: [1, 2, 3, 4, 5],
        },
      ]);
    } else {
      setParticipants([
        {
          index: 1,
          name: studentName.trim() || user.fullName,
          phone: user.phone,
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

  const handleSuggestAllPackage = async () => {
    setError(null);
    setSuggestingAll(true);
    try {
      const res = await suggestPackageTopics(token, {
        trackId,
        fourthSubject,
      });
      if (Array.isArray(res.items) && res.items.length === 4) {
        setSubjectDrafts(
          res.items.map((item, idx) => ({
            subject:
              idx < 3
                ? config.packageMandatorySubjects[idx] || item.subject
                : fourthSubject,
            researchTitle: item.researchTitle || '',
            questions:
              Array.isArray(item.questions) && item.questions.length === 5
                ? item.questions
                : ['', '', '', '', ''],
          }))
        );
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر اقتراح عناوين وأسئلة الباكدج تلقائياً. يمكنك كتابتها يدوياً.');
      }
    } finally {
      setSuggestingAll(false);
    }
  };

  const handleSuggestSingleSubjectQuestions = async (idx: number) => {
    const target = subjectDrafts[idx];
    setError(null);
    if (!target || target.researchTitle.trim().length < 5) {
      setError(`يرجى كتابة عنوان بحث مادة (${target?.subject}) أولاً لاقتراح أسئلتها الخمسة.`);
      return;
    }
    setSuggestingSubjectIdx(idx);
    try {
      const res = await suggestResearchQuestions(token, {
        subject: target.subject,
        researchTitle: target.researchTitle.trim(),
      });
      setSubjectDrafts((prev) =>
        prev.map((d, i) => (i === idx ? { ...d, questions: res.questions } : d))
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر اقتراح أسئلة المادة تلقائياً.');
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

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    if (proofPreviewUrl) {
      URL.revokeObjectURL(proofPreviewUrl);
      setProofPreviewUrl(null);
    }
    setProofFile(file);
    if (file && file.type.startsWith('image/')) {
      setProofPreviewUrl(URL.createObjectURL(file));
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

    if (!proofFile) {
      setError(
        `يرجى إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${config.packagePriceEgp} جنيه مصري قبل إرسال طلب الباكدج.`
      );
      return;
    }

    if (participationMode === 'GROUP' && missingQuestions.length > 0) {
      setError(
        `يرجى إسناد جميع الأسئلة الخمسة لطلاب المجموعة (الأسئلة غير الموزعة: ${missingQuestions.join('، ')}).`
      );
      return;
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

    const formData = new FormData();
    formData.append('studentName', studentName.trim());
    formData.append('schoolName', schoolName.trim());
    formData.append('educationalAdmin', educationalAdmin.trim());
    formData.append('trackId', trackId);
    formData.append('fourthSubject', fourthSubject);
    formData.append('participationMode', participationMode);
    formData.append('participants', JSON.stringify(participants));
    formData.append(
      'items',
      JSON.stringify(
        subjectDrafts.map((d) => ({
          subject: d.subject,
          researchTitle: d.researchTitle.trim(),
          questions: d.questions.map((q) => q.trim()),
        }))
      )
    );
    formData.append('paymentMethod', paymentMethod);
    formData.append('proof', proofFile);

    setSubmitting(true);
    try {
      const res = await submitPackageRequest(token, formData);
      setSubmittedPackage(res.package);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('حدث خطأ أثناء إرسال طلب الباكدج.');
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
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10 space-y-6">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-7 h-7 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-teal-800 mb-1">
                تم استلام طلب باكدج الـ 4 مواد وإيصال الدفع بنجاح
              </div>
              <h2 className="text-2xl font-bold text-slate-900">
                باكدج رقم{' '}
                <span className="tabular-nums">{submittedPackage.packageCode}</span>
              </h2>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-sm text-slate-700">
            <div>
              <span className="font-semibold text-slate-900">المسار والمادة الرابعة:</span>{' '}
              {submittedPackage.trackLabel} — {submittedPackage.fourthSubject}
            </div>
            <div>
              <span className="font-semibold text-slate-900">الأبحاث المشمولة (4 أبحاث):</span>{' '}
              {submittedPackage.researches.map((r) => r.subject).join(' · ')}
            </div>
            <div>
              <span className="font-semibold text-slate-900">نظام المشاركة:</span>{' '}
              {submittedPackage.participationMode === 'INDIVIDUAL'
                ? 'بحث فردي (طالب واحد — 5 أسئلة لكل مادة)'
                : `بحث جماعي (${submittedPackage.participants.length} طلاب)`}
            </div>
            <div>
              <span className="font-semibold text-slate-900">الحالة الحالية:</span>{' '}
              بانتظار مراجعة الدفع ({config.packagePriceEgp} ج.م) من إدارة {config.platformName}
            </div>
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">
            سيتم مراجعة إيصال الدفع من قبل الإدارة، وبمجرد الاعتماد يبدأ توليد جميع الأبحاث الأربعة بالتتابع (كل بحث 25–30 صفحة PDF باللغة المخصصة للمادة) لتظهر جاهزة للتحميل في صفحة «أبحاثي».
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>التواصل مع الإدارة عبر واتساب للمراجعة السريعة</span>
            </a>

            <button
              type="button"
              onClick={onViewMyResearches}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
            >
              <span>متابعة الباكدج في أبحاثي</span>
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
    subject: `${config.packageMandatorySubjects.join('، ')}، ${fourthSubject}`,
    trackLabel: selectedTrack?.label,
    isPackage: true,
    amountEgp: config.packagePriceEgp,
  });

  const activeDraft = subjectDrafts[activeSubjectIdx] || subjectDrafts[0];
  const activeLang = getSubjectLanguage(activeDraft.subject);
  const activeInputDir = activeLang === 'AR' ? 'rtl' : 'ltr';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <div className="text-xs font-semibold text-teal-800 mb-1 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" />
            <span>منصة {config.platformName} · الباكدج الشامل لثانية بكالوريا</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            باكدج الـ 4 مواد الكامل حسب المسار
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-500">
            <span>3 مواد إجبارية (العربية · الإنجليزية · التاريخ) + المادة الرابعة التخصصية</span>
            <span aria-hidden="true">·</span>
            <span>4 ملفات PDF مستقلة</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-teal-800 tabular-nums">
              سعر الباكدج: {config.packagePriceEgp} جنيه مصري
            </span>
          </div>
        </div>

        <a
          href={previewWhatsAppUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          <MessageCircle className="w-4 h-4" />
          <span>واتساب الإدارة</span>
        </a>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Section 1: Metadata + Track + 4th Subject */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-lg font-bold text-slate-900">
              1. البيانات الدراسية واختيار المسار والمادة الرابعة
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              يشمل الباكدج 3 أبحاث إجبارية (اللغة العربية، اللغة الإنجليزية، التاريخ) بالإضافة إلى بحث رابع تختاره حسب مسارك.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="pkg-student-name"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
              >
                اسم صاحب الحساب / مقدم الطلب
              </label>
              <input
                id="pkg-student-name"
                type="text"
                required
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div>
              <label
                htmlFor="pkg-school"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
              >
                اسم المدرسة
              </label>
              <input
                id="pkg-school"
                type="text"
                required
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="مثال: مدرسة الأورمان الثانوية"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div>
              <label
                htmlFor="pkg-admin"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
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
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>
          </div>

          {/* Track Selection */}
          <div>
            <div className="text-sm font-semibold text-slate-800 mb-2.5">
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
                        ? 'border-teal-700 bg-teal-50/80 text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="font-bold text-sm text-slate-900">
                      {track.label}
                    </div>
                    <div className="text-xs text-slate-500 mt-1 leading-relaxed">
                      {track.fourthSubjectOptions.join(' أو ')}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4th Subject Selection */}
          {selectedTrack && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="text-sm font-semibold text-slate-900">
                اختر المادة الرابعة ضمن {selectedTrack.label}:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {selectedTrack.fourthSubjectOptions.map((option) => {
                  const chosen = fourthSubject === option;
                  const isFr = getSubjectLanguage(option) === 'FR';
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => handleSelectFourthSubject(option)}
                      className={`p-3.5 rounded-xl border text-right transition-colors cursor-pointer ${
                        chosen
                          ? 'border-teal-700 bg-white text-teal-900 shadow-xs'
                          : 'border-slate-200 bg-white/70 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="font-bold text-sm">{option}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {isFr
                          ? 'يُكتب البحث وتُصدر النسخة بالكامل باللغة الفرنسية (Français)'
                          : 'يُكتب البحث وتُصدر النسخة باللغة العربية الأكاديمية'}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="text-xs text-slate-600 pt-1 leading-relaxed">
                <strong>المواد الأربع المشمولة في طلبك:</strong>{' '}
                اللغة العربية (عربي) · اللغة الإنجليزية (إنجليزي) · التاريخ (عربي) ·{' '}
                <span className="font-bold text-teal-800">
                  {fourthSubject} ({getSubjectLanguage(fourthSubject) === 'FR' ? 'فرنسي' : 'عربي'})
                </span>
              </div>
            </div>
          )}
        </section>

        {/* Section 2: Participation Mode */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-lg font-bold text-slate-900">
              2. نظام المشاركة وتوزيع الأسئلة الخمسة
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              يُطبق هذا التوزيع على جميع أبحاث الباكدج الأربعة (فردي لطالب واحد أو جماعي من 2 إلى {config.maxGroupStudents} طلاب).
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => handleModeChange('INDIVIDUAL')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                participationMode === 'INDIVIDUAL'
                  ? 'border-teal-700 bg-teal-50/70 text-slate-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <User
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  participationMode === 'INDIVIDUAL' ? 'text-teal-700' : 'text-slate-400'
                }`}
              />
              <div>
                <div className="font-bold text-sm">طالب واحد (بحث فردي - 1)</div>
                <div className="text-xs text-slate-500 mt-0.5">
                  الطالب مسؤول عن الأسئلة الخمسة في المواد الأربع.
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleModeChange('GROUP')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer flex items-start gap-3 ${
                participationMode === 'GROUP'
                  ? 'border-teal-700 bg-teal-50/70 text-slate-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Users
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  participationMode === 'GROUP' ? 'text-teal-700' : 'text-slate-400'
                }`}
              />
              <div>
                <div className="font-bold text-sm">
                  مجموعة طلاب (من 2 إلى {config.maxGroupStudents} طلاب)
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  إضافة أسماء المجموعة وإسناد الأسئلة الخمسة على الأعضاء.
                </div>
              </div>
            </button>
          </div>

          {participationMode === 'INDIVIDUAL' ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  اسم الطالب في أغلفة الأبحاث
                </label>
                <input
                  type="text"
                  required
                  value={participants[0]?.name || ''}
                  onChange={(e) =>
                    setParticipants([
                      {
                        index: 1,
                        name: e.target.value,
                        phone: participants[0]?.phone || user.phone,
                        role: 'الباحث الرئيسي',
                        questionNumbers: [1, 2, 3, 4, 5],
                      },
                    ])
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  الأسئلة المسندة
                </label>
                <div className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-teal-800 font-semibold">
                  الأسئلة الخمسة كاملةً في كل مادة (س1 – س5)
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-slate-600">
                  عدد الأعضاء:{' '}
                  <strong className="tabular-nums text-slate-900">
                    {participants.length}
                  </strong>{' '}
                  من {config.maxGroupStudents}
                  {missingQuestions.length > 0 && (
                    <span className="text-amber-700 font-semibold mr-3">
                      (أسئلة غير موزعة: {missingQuestions.join('، ')})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoDistributeQuestions}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                  >
                    توزيع تلقائي متوازن
                  </button>
                  {participants.length < config.maxGroupStudents && (
                    <button
                      type="button"
                      onClick={handleAddGroupStudent}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors cursor-pointer"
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
                    className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-bold text-teal-800">
                        الطالب رقم {idx + 1}
                      </span>
                      {participants.length > 2 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveGroupStudent(idx)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:text-red-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>حذف</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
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
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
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
                          className="w-full px-3 py-2 text-sm text-right tabular-nums bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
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
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-700"
                        />
                      </div>
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-slate-700 mb-1.5">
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
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'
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
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                3. عناوين وأسئلة المواد الأربع (5 أسئلة لكل مادة)
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                اضغط على زر الاقتراح التلقائي لتعبئة عناوين وأسئلة المواد الأربع باللغة المناسبة لكل مادة، أو اكتبها وعدّلها يدوياً.
              </p>
            </div>

            <button
              type="button"
              disabled={suggestingAll}
              onClick={handleSuggestAllPackage}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-bold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-teal-700" />
              <span>
                {suggestingAll
                  ? 'جاري تجهيز الـ 4 مواد بالذكاء الاصطناعي...'
                  : 'اقتراح عناوين وأسئلة الـ 4 مواد تلقائياً'}
              </span>
            </button>
          </div>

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
                      ? 'border-teal-700 bg-teal-50/70'
                      : 'border-slate-200 bg-slate-50/60 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span>{idx < 3 ? `إجباري ${idx + 1}` : 'المادة الرابعة'}</span>
                    <span
                      className={`tabular-nums font-bold ${
                        isReady ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {filledQuestionsCount}/5
                    </span>
                  </div>
                  <div className="font-bold text-sm text-slate-900 mt-1 truncate">
                    {draft.subject}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {getLanguageHint(draft.subject)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Subject Editor */}
          <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  المادة {activeSubjectIdx + 1}: {activeDraft.subject}
                </h3>
                <div className="text-xs text-teal-800 mt-0.5">
                  {getLanguageHint(activeDraft.subject)}
                </div>
              </div>

              <button
                type="button"
                disabled={suggestingSubjectIdx === activeSubjectIdx}
                onClick={() => handleSuggestSingleSubjectQuestions(activeSubjectIdx)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-teal-900 bg-white border border-teal-200 hover:bg-teal-50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                <span>
                  {suggestingSubjectIdx === activeSubjectIdx
                    ? 'جاري الاقتراح...'
                    : 'اقتراح 5 أسئلة لعنوان هذه المادة'}
                </span>
              </button>
            </div>

            <div>
              <label
                htmlFor="pkg-active-title"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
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
                      : `اكتب عنوان البحث لمادة ${activeDraft.subject}...`
                }
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div className="space-y-3">
              {activeDraft.questions.map((qText, qIdx) => (
                <div key={qIdx}>
                  <label
                    htmlFor={`pkg-q-${activeSubjectIdx}-${qIdx}`}
                    className="block text-xs sm:text-sm font-semibold text-slate-800 mb-1"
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
                          : `اكتب السؤال ${ARABIC_ORDINALS[qIdx]}...`
                    }
                    className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
                  />
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Section 4: Payment Gate (170 EGP) */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                4. سداد رسوم الباكدج وإرفاق إثبات الدفع
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                دفع واحد شامل للأبحاث الأربعة، ويبدأ التوليد فور مراجعة الإدارة لإثبات التحويل.
              </p>
            </div>
            <div className="text-left">
              <div className="text-xs text-slate-500">إجمالي الباكدج (4 أبحاث)</div>
              <div className="text-2xl font-bold text-teal-800 tabular-nums">
                {config.packagePriceEgp} جنيه مصري
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setPaymentMethod('VODAFONE_CASH')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer ${
                paymentMethod === 'VODAFONE_CASH'
                  ? 'border-teal-700 bg-teal-50/70'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="font-bold text-sm text-slate-900">
                فودافون كاش (Vodafone Cash)
              </div>
              <div className="text-xs text-slate-500 mt-1">
                تحويل {config.packagePriceEgp} ج.م على رقم المحفظة الموضح أدناه
              </div>
            </button>

            <button
              type="button"
              onClick={() => setPaymentMethod('INSTAPAY')}
              className={`p-4 rounded-xl border text-right transition-colors cursor-pointer ${
                paymentMethod === 'INSTAPAY'
                  ? 'border-teal-700 bg-teal-50/70'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="font-bold text-sm text-slate-900">
                إنستا باي (InstaPay)
              </div>
              <div className="text-xs text-slate-500 mt-1">
                تحويل {config.packagePriceEgp} ج.م عبر الرقم الموضح أدناه
              </div>
            </button>
          </div>

          <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            {paymentMethod === 'VODAFONE_CASH' ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500">
                    رقم محفظة فودافون كاش للتحويل:
                  </div>
                  <div
                    dir="ltr"
                    className="text-lg font-bold text-slate-900 tabular-nums mt-0.5"
                  >
                    {config.vodafoneCashNumber}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('vf', config.vodafoneCashNumber)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  {copiedField === 'vf' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-teal-700" />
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
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500">
                    رقم إنستا باي (InstaPay Mobile):
                  </div>
                  <div
                    dir="ltr"
                    className="text-lg font-bold text-slate-900 tabular-nums mt-0.5"
                  >
                    {config.instapayHandle}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('ip-num', config.instapayHandle)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                >
                  {copiedField === 'ip-num' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-teal-700" />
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
            )}
          </div>

          <div>
            <label
              htmlFor="pkg-proof-upload"
              className="block text-sm font-semibold text-slate-800 mb-2"
            >
              رفع إثبات الدفع (صورة تحويل أو إيصال PDF) — إلزامي
            </label>
            <label
              htmlFor="pkg-proof-upload"
              className="flex flex-col items-center justify-center gap-2 p-6 border-2 border-dashed border-slate-300 hover:border-teal-600 rounded-xl bg-slate-50/70 cursor-pointer transition-colors text-center"
            >
              <Upload className="w-6 h-6 text-teal-700" />
              <span className="text-sm font-semibold text-slate-800">
                {proofFile
                  ? `تم اختيار الملف: ${proofFile.name}`
                  : 'اضغط هنا لاختيار صورة (JPG / PNG / WEBP) أو ملف PDF'}
              </span>
              <span className="text-xs text-slate-500">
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
              <div className="mt-4 p-4 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row items-start sm:items-center gap-4">
                {proofPreviewUrl ? (
                  <img
                    src={proofPreviewUrl}
                    alt="معاينة إثبات الدفع"
                    className="w-24 h-24 object-cover rounded-lg border border-slate-200 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center shrink-0">
                    <FileText className="w-7 h-7 text-teal-700" />
                  </div>
                )}
                <div className="text-sm">
                  <div className="font-semibold text-slate-900">
                    {proofFile.name}
                  </div>
                  <div className="text-xs text-slate-500 mt-1 tabular-nums">
                    الحجم: {(proofFile.size / 1024).toFixed(1)} كيلوبايت · النوع:{' '}
                    {proofFile.type || 'PDF'}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-2 px-6 py-3.5 text-sm font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
            >
              <span>
                {submitting
                  ? 'جاري رفع الإثبات وإرسال طلب الباكدج...'
                  : `إرسال طلب الباكدج للمراجعة (${config.packagePriceEgp} ج.م)`}
              </span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          </div>
        </section>
      </form>
    </div>
  );
}
