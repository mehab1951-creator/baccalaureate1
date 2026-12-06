import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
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
} from 'lucide-react';
import {
  ApiError,
  buildWhatsAppSupportUrl,
  submitResearchRequest,
  suggestResearchQuestions,
} from '../lib/api';
import type {
  AuthUser,
  ParticipantItem,
  ParticipationMode,
  PaymentMethod,
  PublicConfig,
  ResearchRequestItem,
} from '../types';

interface NewResearchFormProps {
  token: string;
  user: AuthUser;
  config: PublicConfig;
  onViewMyResearches: () => void;
}

const ARABIC_ORDINALS = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];

export function NewResearchForm({
  token,
  user,
  config,
  onViewMyResearches,
}: NewResearchFormProps) {
  const [studentName, setStudentName] = useState(user.fullName);
  const [schoolName, setSchoolName] = useState('');
  const [educationalAdmin, setEducationalAdmin] = useState('');
  const [subject, setSubject] = useState(config.commonSubjects[0] || '');
  const [customSubject, setCustomSubject] = useState('');
  const [researchTitle, setResearchTitle] = useState('');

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

  const [questions, setQuestions] = useState<string[]>(['', '', '', '', '']);
  const [suggesting, setSuggesting] = useState(false);

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>('VODAFONE_CASH');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRequest, setSubmittedRequest] =
    useState<ResearchRequestItem | null>(null);

  const effectiveSubject = subject === '__CUSTOM__' ? customSubject.trim() : subject;

  useEffect(() => {
    return () => {
      if (proofPreviewUrl) {
        URL.revokeObjectURL(proofPreviewUrl);
      }
    };
  }, [proofPreviewUrl]);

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

  const handleSuggestQuestions = async () => {
    setError(null);
    if (effectiveSubject.length < 2 || researchTitle.trim().length < 5) {
      setError('يرجى إدخال المادة الدراسية وعنوان البحث أولاً لاقتراح 5 أسئلة دقيقة.');
      return;
    }

    setSuggesting(true);
    try {
      const res = await suggestResearchQuestions(token, {
        subject: effectiveSubject,
        researchTitle: researchTitle.trim(),
      });
      setQuestions(res.questions);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('تعذر اقتراح الأسئلة تلقائياً. يمكنك كتابتها يدوياً.');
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
        `يرجى إرفاق صورة أو ملف PDF لإثبات دفع مبلغ ${config.researchPriceEgp} جنيه مصري قبل الإرسال.`
      );
      return;
    }

    if (participationMode === 'GROUP' && missingQuestions.length > 0) {
      setError(
        `يرجى إسناد جميع الأسئلة الخمسة لطلاب المجموعة (الأسئلة غير الموزعة: ${missingQuestions.join('، ')}).`
      );
      return;
    }

    if (questions.some((q) => q.trim().length < 6)) {
      setError('يرجى التأكد من كتابة جميع الأسئلة الخمسة بشكل واضح.');
      return;
    }

    const formData = new FormData();
    formData.append('studentName', studentName.trim());
    formData.append('schoolName', schoolName.trim());
    formData.append('educationalAdmin', educationalAdmin.trim());
    formData.append('subject', effectiveSubject);
    formData.append('researchTitle', researchTitle.trim());
    formData.append('participationMode', participationMode);
    formData.append('participants', JSON.stringify(participants));
    formData.append(
      'questions',
      JSON.stringify(questions.map((q) => q.trim()))
    );
    formData.append('paymentMethod', paymentMethod);
    formData.append('proof', proofFile);

    setSubmitting(true);
    try {
      const res = await submitResearchRequest(token, formData);
      setSubmittedRequest(res.request);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('حدث خطأ أثناء إرسال طلب البحث.');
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
    });

    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-10 space-y-6">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-7 h-7 text-teal-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-semibold text-teal-800 mb-1">
                تم استلام طلبك وإيصال الدفع بنجاح
              </div>
              <h2 className="text-2xl font-bold text-slate-900">
                طلب بحث رقم <span className="tabular-nums">{submittedRequest.referenceCode}</span>
              </h2>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-sm text-slate-700">
            <div>
              <span className="font-semibold text-slate-900">المادة والعنوان:</span>{' '}
              {submittedRequest.subject} — {submittedRequest.researchTitle}
            </div>
            <div>
              <span className="font-semibold text-slate-900">نظام المشاركة:</span>{' '}
              {submittedRequest.participationMode === 'INDIVIDUAL'
                ? 'بحث فردي (طالب واحد — 5 أسئلة)'
                : `بحث جماعي (${submittedRequest.participants.length} طلاب)`}
            </div>
            <div>
              <span className="font-semibold text-slate-900">الحالة الحالية:</span>{' '}
              بانتظار مراجعة الدفع من إدارة {config.platformName}
            </div>
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">
            سيتم مراجعة إثبات الدفع ({config.researchPriceEgp} جنيه مصري) من قبل الإدارة، وبمجرد الاعتماد يبدأ إعداد البحث الكامل ({config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة، {config.minPages}–{config.maxPages} صفحة PDF) ليظهر فوراً في صفحة «أبحاثي».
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
  });

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <div className="text-xs font-semibold text-teal-800 mb-1">
            منصة {config.platformName} · خدمة إعداد الأبحاث الأكاديمية
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
            تقديم طلب بحث جديد (ثانية بكالوريا)
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm text-slate-500">
            <span>5 مباحث مستقلة لـ 5 أسئلة</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {config.minPages}–{config.maxPages} صفحة PDF
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-teal-800 tabular-nums">
              الرسوم: {config.researchPriceEgp} جنيه مصري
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
        {/* Section 1: Basic Student & Research Metadata */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-lg font-bold text-slate-900">
              1. البيانات الدراسية وعنوان البحث
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              تُطبع هذه البيانات رسمياً على صفحة الغلاف الأولى لملف البحث.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="res-student-name"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
              >
                اسم صاحب الحساب / مقدم الطلب
              </label>
              <input
                id="res-student-name"
                type="text"
                required
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div>
              <label
                htmlFor="res-school"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
              >
                اسم المدرسة
              </label>
              <input
                id="res-school"
                type="text"
                required
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="مثال: مدرسة السعيدية الثانوية بنين"
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div>
              <label
                htmlFor="res-admin"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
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
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>

            <div>
              <label
                htmlFor="res-subject"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
              >
                المادة الدراسية
              </label>
              <select
                id="res-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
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

          {subject === '__CUSTOM__' && (
            <div>
              <label
                htmlFor="res-custom-subject"
                className="block text-sm font-semibold text-slate-800 mb-1.5"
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
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="res-title"
              className="block text-sm font-semibold text-slate-800 mb-1.5"
            >
              عنوان البحث
            </label>
            <input
              id="res-title"
              type="text"
              required
              value={researchTitle}
              onChange={(e) => setResearchTitle(e.target.value)}
              placeholder="مثال: أثر التحول الرقمي والطاقة المتجددة في تحقيق التنمية المستدامة في مصر"
              className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
            />
            {(effectiveSubject.includes('إنجليز') ||
              effectiveSubject.includes('انجليز') ||
              effectiveSubject.toLowerCase().includes('english')) && (
              <p className="mt-2 text-xs text-teal-800 font-semibold">
                ملاحظة: لأن المادة هي «اللغة الإنجليزية»، سيتم اقتراح الأسئلة وإعداد كامل البحث وملف PDF باللغة الإنجليزية الأكاديمية.
              </p>
            )}
            {(effectiveSubject.includes('فرنس') ||
              effectiveSubject.toLowerCase().includes('french') ||
              effectiveSubject.toLowerCase().includes('français')) && (
              <p className="mt-2 text-xs text-teal-800 font-semibold">
                ملاحظة: لأن المادة هي «اللغة الفرنسية»، سيتم اقتراح الأسئلة وإعداد كامل البحث وملف PDF باللغة الفرنسية الأكاديمية.
              </p>
            )}
          </div>
        </section>

        {/* Section 2: Individual vs Group (1 to 5 Students) */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                2. نظام المشاركة وتوزيع الأسئلة الخمسة
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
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
                  الطالب مسؤول عن الأسئلة الخمسة كاملةً في كافة المباحث.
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
                  إضافة أسماء المجموعة وإسناد كل سؤال من الأسئلة الخمسة للطالب المسؤول عنه.
                </div>
              </div>
            </button>
          </div>

          {participationMode === 'INDIVIDUAL' ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    اسم الطالب في غلاف البحث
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
                    الأسئلة الخمسة كاملةً (س1 – س5)
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-slate-600">
                  عدد الأعضاء الحالي:{' '}
                  <strong className="tabular-nums text-slate-900">
                    {participants.length}
                  </strong>{' '}
                  من {config.maxGroupStudents}
                  {missingQuestions.length > 0 && (
                    <span className="text-amber-700 font-semibold mr-3">
                      (أسئلة غير موزعة بعد: {missingQuestions.join('، ')})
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
                      <span>إضافة طالب ({participants.length}/{config.maxGroupStudents})</span>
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
                              prev.map((m, i) =>
                                i === idx ? { ...m, name: val } : m
                              )
                            );
                          }}
                          placeholder="الاسم الثلاثي أو الرباعي"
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
                              prev.map((m, i) =>
                                i === idx ? { ...m, phone: val } : m
                              )
                            );
                          }}
                          placeholder="010..."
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
                              prev.map((m, i) =>
                                i === idx ? { ...m, role: val } : m
                              )
                            );
                          }}
                          placeholder="مثال: عضو فريق البحث"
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

        {/* Section 3: The 5 Research Questions */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                3. الأسئلة الخمسة للبحث (5 مباحث مستقلة)
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                يُخصص لكل سؤال مبحث كامل منفصل ومتعمق مع محاور فرعية وأمثلة تطبيقية.
              </p>
            </div>

            <button
              type="button"
              disabled={suggesting}
              onClick={handleSuggestQuestions}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-teal-700" />
              <span>
                {suggesting ? 'جاري اقتراح الأسئلة...' : 'اقتراح 5 أسئلة بالذكاء الاصطناعي'}
              </span>
            </button>
          </div>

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
                      className="text-sm font-semibold text-slate-800"
                    >
                      السؤال {ARABIC_ORDINALS[idx]} (المبحث {ARABIC_ORDINALS[idx]})
                    </label>
                    {responsibleNames.length > 0 && (
                      <span className="text-xs text-teal-800">
                        المسؤول: {responsibleNames.join('، ')}
                      </span>
                    )}
                  </div>
                  <textarea
                    id={`question-${qNum}`}
                    rows={2}
                    required
                    value={qText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setQuestions((prev) =>
                        prev.map((item, i) => (i === idx ? val : item))
                      );
                    }}
                    placeholder={`اكتب السؤال البحثي ${ARABIC_ORDINALS[idx]} المرتبط بعنوان البحث...`}
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700"
                  />
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 4: Mandatory Payment Gate (30 EGP) + Proof Upload */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                4. سداد رسوم البحث وإرفاق إثبات الدفع
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 mt-1">
                لا يتم توليد البحث أو إتاحة ملف PDF إلا بعد سداد الرسوم ومراجعة الإدارة لإثبات التحويل.
              </p>
            </div>
            <div className="text-left">
              <div className="text-xs text-slate-500">المبلغ المطلوب</div>
              <div className="text-2xl font-bold text-teal-800 tabular-nums">
                {config.researchPriceEgp} جنيه مصري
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
                  ? 'border-teal-700 bg-teal-50/70'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="font-bold text-sm text-slate-900">
                فودافون كاش (Vodafone Cash)
              </div>
              <div className="text-xs text-slate-500 mt-1">
                تحويل {config.researchPriceEgp} ج.م على رقم المحفظة الموضح أدناه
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
                تحويل {config.researchPriceEgp} ج.م عبر عنوان الدفع اللحظي أو الرقم
              </div>
            </button>
          </div>

          {/* Transfer Details Box */}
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
                  onClick={() =>
                    handleCopy('vf', config.vodafoneCashNumber)
                  }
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
              <div className="space-y-3">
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
                    onClick={() =>
                      handleCopy('ip-num', config.instapayHandle)
                    }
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

                {config.instapayAlias.trim() && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                    <div>
                      <div className="text-xs text-slate-500">
                        عنوان الدفع (InstaPay Alias):
                      </div>
                      <div
                        dir="ltr"
                        className="text-base font-bold text-slate-900 mt-0.5"
                      >
                        {config.instapayAlias}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy('ip-alias', config.instapayAlias)
                      }
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                    >
                      {copiedField === 'ip-alias' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-teal-700" />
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

          {/* Proof Upload */}
          <div>
            <label
              htmlFor="proof-upload"
              className="block text-sm font-semibold text-slate-800 mb-2"
            >
              رفع إثبات الدفع (صورة تحويل أو إيصال PDF) — إلزامي
            </label>
            <label
              htmlFor="proof-upload"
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
                id="proof-upload"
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
                    الحجم: {(proofFile.size / 1024).toFixed(1)} كيلوبايت · النوع: {proofFile.type || 'PDF'}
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
                  ? 'جاري رفع الإثبات وإرسال الطلب...'
                  : `إرسال الطلب للمراجعة (${config.researchPriceEgp} ج.م)`}
              </span>
              <ArrowLeft className="w-4 h-4" />
            </button>

            <a
              href={previewWhatsAppUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-xl transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>مساعدة أو تأكيد عبر واتساب</span>
            </a>
          </div>
        </section>
      </form>
    </div>
  );
}
