import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, Phone, Lock, User, ArrowLeft } from 'lucide-react';
import {
  ApiError,
  claimInitialAdmin,
  fetchAdminStatus,
  loginUser,
  registerStudent,
} from '../lib/api';
import type { AuthUser, PublicConfig } from '../types';

interface AuthScreenProps {
  config: PublicConfig;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

type AuthTab = 'login' | 'register' | 'claim-admin';

export function AuthScreen({ config, onAuthenticated }: AuthScreenProps) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [adminConfigured, setAdminConfigured] = useState(true);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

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
        const res = await registerStudent({ fullName, phone, password });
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
        setError(err.message);
      } else {
        setError('تعذر إتمام العملية، يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 lg:py-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch bg-white border border-slate-200 rounded-2xl overflow-hidden">
        {/* Form Column */}
        <div className="lg:col-span-6 p-6 sm:p-10 flex flex-col justify-between">
          <div>
            <div className="text-sm font-semibold text-teal-800 mb-2">
              منصة {config.platformName} · الصف الثاني بكالوريا
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 leading-snug mb-3">
              إعداد الأبحاث المدرسية الأكاديمية وفق هيكل الأسئلة الخمسة
            </h1>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed mb-6">
              سجّل برقم الهاتف لإنشاء بحث فردي أو جماعي (حتى {config.maxGroupStudents} طلاب) بصيغة PDF احترافية من {config.minPages} إلى {config.maxPages} صفحة وبنطاق {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة مقابل {config.researchPriceEgp} ج.م فقط.
            </p>

            {/* Segmented Mode Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl mb-6">
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setError(null);
                }}
                className={`flex-1 min-w-[120px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  tab === 'login'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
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
                className={`flex-1 min-w-[120px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  tab === 'register'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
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
                  className={`flex-1 min-w-[130px] px-3 py-2 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    tab === 'claim-admin'
                      ? 'bg-teal-700 text-white shadow-sm'
                      : 'text-teal-800 hover:bg-teal-50'
                  }`}
                >
                  تفعيل الإدارة الأول
                </button>
              )}
            </div>

            {tab === 'claim-admin' && (
              <div className="mb-5 p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs sm:text-sm text-teal-900 flex items-start gap-2.5">
                <ShieldCheck className="w-5 h-5 shrink-0 text-teal-700 mt-0.5" />
                <div>
                  لم يتم ضبط بيانات الإدارة بعد. يمكنك تعيين رقم الهاتف وكلمة المرور لحساب مدير منصة {config.platformName} لمرة واحدة الآن، وسيُغلق هذا الخيار تلقائياً بعد الإنشاء.
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800"
              >
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {(tab === 'register' || tab === 'claim-admin') && (
                <div>
                  <label
                    htmlFor="auth-fullname"
                    className="block text-sm font-semibold text-slate-800 mb-1.5"
                  >
                    {tab === 'claim-admin' ? 'اسم المسؤول' : 'الاسم الكامل للطالب'}
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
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
                      className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700 focus:border-teal-700"
                    />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-phone"
                  className="block text-sm font-semibold text-slate-800 mb-1.5"
                >
                  رقم الهاتف (المصري)
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-phone"
                    type="tel"
                    required
                    dir="ltr"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="01012345678"
                    className="w-full pr-10 pl-3.5 py-2.5 text-sm text-right tabular-nums bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700 focus:border-teal-700"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-sm font-semibold text-slate-800 mb-1.5"
                >
                  كلمة المرور
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="6 أحرف على الأقل"
                    className="w-full pr-10 pl-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-700 focus:border-teal-700"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-bold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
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

          <div className="mt-8 pt-5 border-t border-slate-200 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span>فودافون كاش وإنستا باي</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{config.researchPriceEgp} جنيه مصري للبحث</span>
            <span aria-hidden="true">·</span>
            <span>دعم مباشر عبر واتساب</span>
          </div>
        </div>

        {/* Visual Editorial Showcase Column */}
        <div className="lg:col-span-6 relative min-h-[320px] lg:min-h-[540px] bg-slate-900">
          {!imageFailed ? (
            <img
              src="/src/assets/images/hero_baccalaureate_study_1796554834543.jpg"
              alt="مكتب دراسي أكاديمي لمنصة بكالوريا للأبحاث"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-teal-900 via-slate-900 to-slate-950" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/15 flex flex-col justify-end p-6 sm:p-10 text-white">
            <div className="text-xs font-semibold text-teal-300 mb-2">
              منهجية البحث العلمي — {config.platformName}
            </div>
            <h2 className="text-xl sm:text-2xl font-bold leading-snug mb-3">
              خمسة مباحث مستقلة لكل بحث، منسّقة باللغة العربية الفصحى
            </h2>
            <p className="text-xs sm:text-sm text-slate-200 leading-relaxed max-w-xl">
              توزيع دقيق للأسئلة الخمسة سواء للطالب المنفرد أو لمجموعة تصل إلى 5 طلاب، مع صفحة غلاف رسمية، فهرس تفصيلي، مقدمة، خمسة مباحث متعمقة، خاتمة، ومراجع علمية معتمدة.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
