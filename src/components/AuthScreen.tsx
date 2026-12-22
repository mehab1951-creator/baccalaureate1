import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck, Phone, Lock, User, ArrowLeft, Users } from 'lucide-react';
import {
  ApiError,
  claimInitialAdmin,
  fetchAdminStatus,
  fetchPublicConfig,
  loginUser,
  registerStudent,
} from '../lib/api';
import { auth, notifyPlatformDataChanged } from '../lib/firebase';
import { syncSingleClientRecordToCloud } from '../lib/cloudSync';
import {
  validateEgyptianMobileFrontend,
  validateRealStudentNameFrontend,
} from '../lib/subjectUtils';
import type { AuthUser, PublicConfig } from '../types';

interface AuthScreenProps {
  config: PublicConfig;
  onAuthenticated: (token: string, user: AuthUser) => void;
  onStudentCountChange?: (nextCount: number) => void;
}

type AuthTab = 'login' | 'register' | 'claim-admin';

export function AuthScreen({
  config,
  onAuthenticated,
  onStudentCountChange,
}: AuthScreenProps) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  const initialCount = Math.max(3000, config.registeredStudentsCount ?? 3000);
  const [liveCount, setLiveCount] = useState<number>(initialCount);
  const [displayCount, setDisplayCount] = useState<number>(Math.max(0, initialCount - 35));
  const [recentBump, setRecentBump] = useState<number>(0);
  const displayRef = useRef<number>(Math.max(0, initialCount - 35));
  const prevLiveRef = useRef<number>(initialCount);
  const fullNameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const incoming = Math.max(3000, config.registeredStudentsCount ?? 3000);
    setLiveCount(incoming);
  }, [config.registeredStudentsCount]);

  useEffect(() => {
    if (liveCount > prevLiveRef.current) {
      setRecentBump(liveCount - prevLiveRef.current);
      const timer = setTimeout(() => setRecentBump(0), 3000);
      prevLiveRef.current = liveCount;
      return () => clearTimeout(timer);
    }
    prevLiveRef.current = liveCount;
    return undefined;
  }, [liveCount]);

  useEffect(() => {
    const startVal = displayRef.current;
    const targetVal = liveCount;
    if (startVal === targetVal) return;

    const durationMs = Math.abs(targetVal - startVal) > 5 ? 650 : 380;
    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextVal = Math.round(startVal + (targetVal - startVal) * eased);
      displayRef.current = nextVal;
      setDisplayCount(nextVal);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [liveCount]);

  const onStudentCountChangeRef = useRef(onStudentCountChange);
  onStudentCountChangeRef.current = onStudentCountChange;

  useEffect(() => {
    const interval = setInterval(() => {
      fetchPublicConfig()
        .then((loaded) => {
          if (typeof loaded.registeredStudentsCount === 'number') {
            const nextCount = Math.max(3000, loaded.registeredStudentsCount);
            setLiveCount(nextCount);
            onStudentCountChangeRef.current?.(nextCount);
          }
        })
        .catch(() => {
          // Ignore transient polling failures
        });
    }, 12000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    fetchAdminStatus()
      .then((res) => {
        setAdminConfigured(res.adminConfigured);
      })
      .catch(() => {
        setAdminConfigured(true);
      });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (tab === 'login') {
        const res = await loginUser({ phone, password });
        onAuthenticated(res.token, res.user);
      } else if (tab === 'register') {
        const nameCheck = validateRealStudentNameFrontend(fullName);
        if (!nameCheck.valid) {
          setError(
            nameCheck.error ||
              'تنبيه: يرجى كتابة اسمك الحقيقي ثنائياً أو ثلاثياً (يُمنع استخدام الألقاب أو الأسماء المستعارة).'
          );
          setSubmitting(false);
          return;
        }
        const phoneCheck = validateEgyptianMobileFrontend(phone);
        if (!phoneCheck.valid) {
          setError(
            phoneCheck.error ||
              'يرجى إدخال رقم هاتف مصري صحيح مكوّن من 11 رقماً يبدأ بـ 010 أو 011 أو 012 أو 015.'
          );
          setSubmitting(false);
          return;
        }

        const res = await registerStudent({
          fullName: nameCheck.cleaned,
          phone: phoneCheck.normalized,
          password,
        });
        const nextCount = Math.max(
          liveCount + 1,
          res.registeredStudentsCount ?? liveCount + 1
        );
        setLiveCount(nextCount);
        onStudentCountChange?.(nextCount);
        notifyPlatformDataChanged();
        if (auth.currentUser?.emailVerified) {
          void syncSingleClientRecordToCloud({
            id: res.user.id,
            fullName: res.user.fullName,
            phone: res.user.phone,
            role: res.user.role,
            createdAt: new Date().toISOString(),
            singleRequestsCount: 0,
            packagesCount: 0,
            completedResearchesCount: 0,
            totalPaidEgp: 0,
            lastOrderAt: null,
          }).catch(() => false);
        }
        onAuthenticated(res.token, res.user);
      } else {
        const res = await claimInitialAdmin({
          fullName: fullName.trim() || `مدير منصة ${config.platformName}`,
          phone,
          password,
        });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.needsPasswordSetup) {
          setTab('register');
          if (!fullName.trim() && err.suggestedFullName) {
            setFullName(err.suggestedFullName);
          }
        }
        setError(err.message);
      } else {
        setError('تعذر إتمام العملية، يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 lg:py-10">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 items-stretch bg-[#111a24] border border-white/12 rounded-xl overflow-hidden">
        {/* Form Column */}
        <div className="lg:col-span-6 p-6 sm:p-10 flex flex-col justify-between">
          <div>
            <div className="text-xs font-semibold text-[#00e5a3] mb-2">
              منصة {config.platformName} · الصف الثاني بكالوريا
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white leading-snug mb-3">
              إعداد الأبحاث المدرسية الأكاديمية وفق هيكل الأسئلة الخمسة
            </h1>
            <p className="text-sm sm:text-base text-[#94a3b8] leading-relaxed mb-5">
              سجّل برقم الهاتف لإنشاء بحث فردي أو جماعي (حتى {config.maxGroupStudents} طلاب) بصيغة PDF احترافية {config.minPages === config.maxPages ? `من ${config.minPages} صفحة` : `من ${config.minPages} إلى ${config.maxPages} صفحة`} وبنطاق {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة مقابل{' '}
              {(config.promo48h?.active || config.blackFridayPromo?.active) &&
              config.regularResearchPriceEgp ? (
                <>
                  <strong className="text-[#00e5a3] tabular-nums">{config.researchPriceEgp} ج.م</strong>{' '}
                  <del className="text-[#64748b] text-xs tabular-nums">{config.regularResearchPriceEgp} ج.م</del>{' '}
                  (عرض وصول المنصة لـ 10000+ مشترك · 12 ساعة).
                </>
              ) : (
                <>{config.researchPriceEgp} ج.م فقط.</>
              )}
            </p>

            {/* Live Interactive Student Counter */}
            <button
              type="button"
              onClick={() => {
                setTab('register');
                setError(null);
                setTimeout(() => fullNameInputRef.current?.focus(), 40);
              }}
              className="w-full text-right mb-6 p-3.5 sm:p-4 rounded-lg bg-gradient-to-br from-[#102424]/70 to-[#0c1822]/90 hover:border-[#00e5a3]/50 border border-[#00e5a3]/25 transition-colors flex items-center justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg bg-[#00e5a3]/15 border border-[#00e5a3]/30 text-[#00e5a3] flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#00e5a3]">
                    <span>عداد الطلاب التفاعلي · مباشر</span>
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-white mt-0.5 truncate">
                    {tab === 'register'
                      ? `أكمل تسجيلك لتصبح الطالب رقم ${(liveCount + 1).toLocaleString('en-US')}`
                      : `انضم الآن لتكون الطالب رقم ${(liveCount + 1).toLocaleString('en-US')}`}
                  </div>
                </div>
              </div>

              <div className="text-left shrink-0">
                <div className="flex items-baseline gap-1.5 justify-end">
                  {recentBump > 0 && (
                    <span
                      dir="ltr"
                      className="text-xs font-bold text-[#00e5a3] tabular-nums"
                    >
                      +{recentBump}
                    </span>
                  )}
                  <span
                    dir="ltr"
                    className="font-display text-2xl font-bold text-[#00e5a3] tabular-nums"
                  >
                    +{displayCount.toLocaleString('en-US')}
                  </span>
                </div>
                <div className="text-[11px] font-semibold text-[#94a3b8]">
                  طالب مسجل حتى الآن
                </div>
              </div>
            </button>

            {/* Segmented Mode Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-black/35 border border-white/12 rounded-lg mb-6">
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setError(null);
                }}
                className={`flex-1 min-w-[120px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer border ${
                  tab === 'login'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                تسجيل الدخول
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('register');
                  setError(null);
                }}
                className={`flex-1 min-w-[120px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer border ${
                  tab === 'register'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                حساب طالب جديد
              </button>
              {!adminConfigured && (
                <button
                  type="button"
                  onClick={() => {
                    setTab('claim-admin');
                    setError(null);
                  }}
                  className={`flex-1 min-w-[130px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer border ${
                    tab === 'claim-admin'
                      ? 'bg-[#00e5a3] text-[#0b1118] border-[#00e5a3]'
                      : 'border-transparent text-[#00e5a3] hover:bg-[#162230]'
                  }`}
                >
                  تفعيل الإدارة الأول
                </button>
              )}
            </div>

            {tab === 'claim-admin' && (
              <div className="mb-5 p-3.5 rounded-lg bg-[#162230] border border-[#00e5a3]/30 text-xs sm:text-sm text-[#f0f4f8] flex items-start gap-2.5">
                <ShieldCheck className="w-5 h-5 shrink-0 text-[#00e5a3] mt-0.5" />
                <div>
                  لم يتم ضبط بيانات الإدارة بعد. يمكنك تعيين رقم الهاتف وكلمة المرور لحساب مدير منصة {config.platformName} لمرة واحدة الآن، وسيُغلق هذا الخيار تلقائياً بعد الإنشاء.
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-lg bg-[#f43f5e]/15 border border-[#f43f5e]/35 text-sm text-[#fda4af]"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {(tab === 'register' || tab === 'claim-admin') && (
                <div>
                  <label
                    htmlFor="auth-fullname"
                    className="block text-sm font-semibold text-[#f0f4f8] mb-1.5"
                  >
                    {tab === 'claim-admin' ? 'اسم المسؤول' : 'الاسم الكامل للطالب'}
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#94a3b8] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={fullNameInputRef}
                      id="auth-fullname"
                      type="text"
                      required={tab === 'register'}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder={
                        tab === 'claim-admin'
                          ? `مدير منصة ${config.platformName}`
                          : 'مثال: أحمد محمد محمود علي'
                      }
                      className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-[#0b1118]/90 text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00e5a3]/30 focus:border-[#00e5a3]"
                    />
                  </div>
                  {tab === 'register' && (
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[#fde68a]">
                      تنبيه: يرجى كتابة اسمك الحقيقي ثنائياً أو ثلاثياً (يُمنع استخدام الألقاب أو الأسماء المستعارة)
                    </p>
                  )}
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-phone"
                  className="block text-sm font-semibold text-[#f0f4f8] mb-1.5"
                >
                  رقم الهاتف (المصري)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-[#94a3b8] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-phone"
                    type="tel"
                    required
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="01012345678"
                    className="w-full pr-10 pl-3.5 py-2.5 text-sm text-right tabular-nums bg-[#0b1118]/90 text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00e5a3]/30 focus:border-[#00e5a3]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-sm font-semibold text-[#f0f4f8] mb-1.5"
                >
                  كلمة المرور
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#94a3b8] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="6 أحرف على الأقل"
                    className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-[#0b1118]/90 text-[#f0f4f8] placeholder:text-slate-500 border border-white/15 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00e5a3]/30 focus:border-[#00e5a3]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
              >
                <span>
                  {submitting
                    ? 'جاري المعالجة...'
                    : tab === 'login'
                      ? 'دخول إلى المنصة'
                      : tab === 'register'
                        ? 'إنشاء الحساب والمتابعة'
                        : 'إنشاء حساب الإدارة والدخول'}
                </span>
                <ArrowLeft className="w-4 h-4" />
              </button>
            </form>
          </div>

          <div className="mt-8 pt-5 border-t border-white/12 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#94a3b8]">
            <span>فودافون كاش وإنستا باي</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums text-[#f0f4f8]">
              {config.blackFridayPromo?.active && config.regularResearchPriceEgp ? (
                <>
                  <strong className="text-[#00e5a3]">{config.researchPriceEgp} جنيه مصري</strong>{' '}
                  <del className="text-[#64748b]">{config.regularResearchPriceEgp} ج.م</del> للبحث
                </>
              ) : (
                <>{config.researchPriceEgp} جنيه مصري للبحث</>
              )}
            </span>
            <span aria-hidden="true">·</span>
            <span>دعم مباشر عبر واتساب</span>
          </div>
        </div>

        {/* Visual Editorial Showcase Column */}
        <div className="lg:col-span-6 relative min-h-[320px] lg:min-h-[540px] bg-[#0a0f16] border-t lg:border-t-0 lg:border-r border-white/12">
          {!imageFailed ? (
            <img
              src="/src/assets/images/hero_baccalaureate_study_1796554834543.jpg"
              alt="مكتب دراسي أكاديمي لمنصة بكالوريا للأبحاث"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-[#0e2420] via-[#111a24] to-[#0b1118]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0b1118]/95 via-[#0b1118]/55 to-[#0b1118]/20 flex flex-col justify-end p-6 sm:p-10 text-white">
            <div className="text-xs font-semibold text-[#00e5a3] mb-2">
              منهجية البحث العلمي — {config.platformName}
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-bold leading-snug mb-3">
              خمسة مباحث مستقلة لكل بحث، منسّقة باللغة العربية الفصحى
            </h2>
            <p className="text-xs sm:text-sm text-[#cbd5e1] leading-relaxed max-w-xl">
              توزيع دقيق للأسئلة الخمسة سواء للطالب المنفرد أو لمجموعة تصل إلى 5 طلاب، مع صفحة غلاف رسمية، فهرس تفصيلي، مقدمة، خمسة مباحث متعمقة، خاتمة، ومراجع علمية معتمدة.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
