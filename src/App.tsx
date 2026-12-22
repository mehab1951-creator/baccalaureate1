import { useEffect, useState } from 'react';
import { CheckCircle2, LogOut } from 'lucide-react';
import { fetchCurrentAuthUser, fetchPublicConfig } from './lib/api';
import { fetchPromo48hFromCloud } from './lib/cloudSync';
import {
  clearAuthSession,
  loadAuthSession,
  purgeHeavyBrowserStorage,
  saveAuthSession,
} from './lib/firebase';
import type { AuthUser, PublicConfig } from './types';
import { AuthScreen } from './components/AuthScreen';
import { BlackFridayBanner } from './components/BlackFridayBanner';
import { NewResearchForm } from './components/NewResearchForm';
import { PackageResearchForm } from './components/PackageResearchForm';
import { PowerPointForm } from './components/PowerPointForm';
import { MyResearches } from './components/MyResearches';
import { FreeFormsPage } from './components/FreeFormsPage';
import { AdminDashboard } from './components/AdminDashboard';

type ActiveTab = 'new' | 'package' | 'pptx' | 'my' | 'free-forms' | 'admin';

const DEFAULT_CONFIG: PublicConfig = {
  platformName: 'بكالوريا',
  researchPriceEgp: 50,
  regularResearchPriceEgp: 50,
  packagePriceEgp: 200,
  regularPackagePriceEgp: 200,
  pptxPrice11To12Egp: 15,
  pptxPrice13To15Egp: 20,
  pptxAddon11To12Egp: 10,
  pptxAddon13To15Egp: 15,
  regularPptxAddon11To12Egp: 15,
  regularPptxAddon13To15Egp: 20,
  packagePromoEnabled: false,
  packagePromoDiscountEgp: 25,
  packageBuyersCount: 2700,
  registeredStudentsCount: 3000,
  vodafoneCashNumber: '01157258971',
  instapayHandle: '01210048098',
  instapayAlias: '',
  adminWhatsappNumber: '201278587614',
  questionsCount: 5,
  maxGroupStudents: 5,
  targetWords: 4750,
  minTargetWords: 4500,
  maxTargetWords: 5000,
  minPages: 20,
  maxPages: 25,
  commonSubjects: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'اللغة الفرنسية',
    'اللغة الإيطالية',
    'اللغة الألمانية',
    'اللغة الإسبانية',
    'اللغة الصينية',
    'التاريخ',
    'الرياضيات البحتة',
    'الرياضيات التطبيقية',
    'الفيزياء',
    'الكيمياء',
    'البرمجة',
    'الأحياء',
    'الجغرافيا والتنمية',
    'علم النفس والاجتماع',
    'إدارة الأعمال والاقتصاد',
    'المحاسبة والرياضيات المالية',
    'الفلسفة والمنطق',
    'التربية الوطنية',
    'English (لغات)',
    'Mathematics (لغات)',
    'Pure Mathematics (لغات)',
    'Applied Mathematics (لغات)',
    'Physics (لغات)',
    'Chemistry (لغات)',
    'Biology (لغات)',
    'Integrated Sciences (لغات)',
    'Programming / Computer Science (لغات)',
    'Business & Economics (لغات)',
    'Accounting & Financial Math (لغات)',
  ],
  packageMandatorySubjects: ['اللغة العربية', 'اللغة الإنجليزية', 'التاريخ'],
  baccalaureateTracks: [
    {
      id: 'ENGINEERING',
      label: 'مسار الهندسة',
      description: '3 مواد إجبارية + اختيار مادة رابعة (عربي أو لغات: الكيمياء، البرمجة، الفيزياء، الرياضيات)',
      fourthSubjectOptions: [
        'الكيمياء',
        'البرمجة',
        'Chemistry (لغات)',
        'Programming / Computer Science (لغات)',
        'Physics (لغات)',
        'Mathematics (لغات)',
        'Pure Mathematics (لغات)',
        'Applied Mathematics (لغات)',
        'Integrated Sciences (لغات)',
      ],
    },
    {
      id: 'MEDICINE',
      label: 'مسار الطب',
      description: '3 مواد إجبارية + اختيار مادة رابعة (عربي أو لغات: الفيزياء، الرياضيات، الأحياء، العلوم المتكاملة)',
      fourthSubjectOptions: [
        'الفيزياء',
        'الرياضيات',
        'Physics (لغات)',
        'Mathematics (لغات)',
        'Biology (لغات)',
        'Chemistry (لغات)',
        'Integrated Sciences (لغات)',
      ],
    },
    {
      id: 'ARTS',
      label: 'المسار الأدبي',
      description: '3 مواد إجبارية + اختيار مادة رابعة (علم النفس أو اللغة الفرنسية أو اللغة الألمانية أو English لغات)',
      fourthSubjectOptions: [
        'علم النفس',
        'اللغة الفرنسية',
        'اللغة الألمانية',
        'English (لغات)',
        'Psychology & Sociology (لغات)',
      ],
    },
    {
      id: 'BUSINESS',
      label: 'مسار إدارة الأعمال',
      description: '3 مواد إجبارية + اختيار مادة رابعة تخصصية في إدارة الأعمال (عربي أو لغات)',
      fourthSubjectOptions: [
        'إدارة الأعمال والاقتصاد',
        'المحاسبة والرياضيات المالية',
        'Business & Economics (لغات)',
        'Accounting & Financial Math (لغات)',
      ],
    },
  ],
};

export default function App() {
  const [config, setConfig] = useState<PublicConfig>(DEFAULT_CONFIG);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [token, setToken] = useState<string | null>(() => loadAuthSession()?.token ?? null);
  const [user, setUser] = useState<AuthUser | null>(() => loadAuthSession()?.user ?? null);
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    loadAuthSession()?.user?.role === 'ADMIN' ? 'admin' : 'new'
  );
  const [preselectedPptxRequestId, setPreselectedPptxRequestId] = useState<number | null>(null);

  useEffect(() => {
    purgeHeavyBrowserStorage();

    const storedSession = loadAuthSession();
    if (storedSession) {
      fetchCurrentAuthUser(storedSession.token)
        .then((res) => {
          setUser(res.user);
          saveAuthSession(storedSession.token, res.user);
        })
        .catch((err) => {
          if (err && typeof err === 'object' && 'status' in err && (err as { status?: number }).status === 401) {
            clearAuthSession();
            setToken(null);
            setUser(null);
          }
        });
    }

    fetchPublicConfig()
      .then(async (loaded) => {
        const offset = typeof loaded.serverNowMs === 'number' ? loaded.serverNowMs - Date.now() : 0;
        setClockOffsetMs(offset);
        setNowMs(Date.now() + offset);
        let merged = loaded;
        try {
          const cloudPromo = await fetchPromo48hFromCloud();
          const basePromo = loaded.promo48h ?? loaded.blackFridayPromo;
          if (cloudPromo && basePromo && cloudPromo.endsAtMs && (!basePromo.endsAtMs || basePromo.endsAtMs <= 0)) {
            merged = {
              ...loaded,
              promo48h: { ...basePromo, ...cloudPromo },
              blackFridayPromo: { ...basePromo, ...cloudPromo },
            };
          }
        } catch {
          // Keep server-provided promo48h bounds
        }
        setConfig(merged);
        document.title = `${merged.platformName} — منصة الأبحاث الأكاديمية لثانية بكالوريا`;
      })
      .catch(() => {
        // Use fallback public defaults if initial config fetch fails temporarily
      });
  }, []);

  const rawPromo = config.promo48h ?? config.blackFridayPromo;
  const isPromoFlagEnabled = Boolean(rawPromo?.active);
  const promoStartsAtMs = isPromoFlagEnabled ? (rawPromo?.startsAtMs ?? 0) : 0;
  const promoEndsAtMs = isPromoFlagEnabled ? (rawPromo?.endsAtMs ?? 0) : 0;

  useEffect(() => {
    let timerId: number | undefined;

    const tick = () => {
      const current = Date.now() + clockOffsetMs;
      setNowMs(current);
      if (!promoStartsAtMs || !promoEndsAtMs || current >= promoEndsAtMs + 2000) {
        return;
      }
      const delayMs =
        current < promoStartsAtMs - 5000
          ? Math.min(promoStartsAtMs - current - 2000, 30 * 60 * 1000)
          : 1000;
      timerId = window.setTimeout(tick, Math.max(250, delayMs));
    };

    tick();
    return () => {
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [promoStartsAtMs, promoEndsAtMs, clockOffsetMs]);

  const isPromoActive = Boolean(
    rawPromo &&
      rawPromo.active &&
      rawPromo.startsAtMs > 0 &&
      rawPromo.endsAtMs > rawPromo.startsAtMs &&
      nowMs >= rawPromo.startsAtMs &&
      nowMs < rawPromo.endsAtMs
  );
  const remainingPromoMs =
    isPromoActive && rawPromo ? Math.max(0, rawPromo.endsAtMs - nowMs) : 0;
  const regularPrice =
    config.regularResearchPriceEgp ?? rawPromo?.regularPriceEgp ?? config.researchPriceEgp;
  const regularPackagePrice =
    config.regularPackagePriceEgp ?? rawPromo?.packageRegularPriceEgp ?? config.packagePriceEgp;
  const effectivePackagePrice =
    isPromoActive && rawPromo
      ? rawPromo.packagePromoPriceEgp ?? 175
      : regularPackagePrice;
  const regularPptxAddon11To12 =
    config.regularPptxAddon11To12Egp ?? rawPromo?.regularPptxAddon11To12Egp ?? 15;
  const regularPptxAddon13To15 =
    config.regularPptxAddon13To15Egp ?? rawPromo?.regularPptxAddon13To15Egp ?? 20;
  const effectivePptxAddon11To12 =
    isPromoActive && rawPromo
      ? rawPromo.pptxAddon11To12Egp ?? config.pptxAddon11To12Egp ?? 10
      : regularPptxAddon11To12;
  const effectivePptxAddon13To15 =
    isPromoActive && rawPromo
      ? rawPromo.pptxAddon13To15Egp ?? config.pptxAddon13To15Egp ?? 15
      : regularPptxAddon13To15;
  const normalizedPromo = rawPromo
    ? {
        ...rawPromo,
        active: isPromoActive,
        pptxAddon11To12Egp: effectivePptxAddon11To12,
        pptxAddon13To15Egp: effectivePptxAddon13To15,
        regularPptxAddon11To12Egp: regularPptxAddon11To12,
        regularPptxAddon13To15Egp: regularPptxAddon13To15,
      }
    : undefined;
  const effectiveConfig: PublicConfig = {
    ...config,
    researchPriceEgp: isPromoActive && rawPromo ? rawPromo.promoPriceEgp : regularPrice,
    regularResearchPriceEgp: regularPrice,
    packagePriceEgp: effectivePackagePrice,
    regularPackagePriceEgp: regularPackagePrice,
    pptxPrice11To12Egp: config.pptxPrice11To12Egp ?? rawPromo?.pptxPrice11To12Egp ?? 15,
    pptxPrice13To15Egp: config.pptxPrice13To15Egp ?? rawPromo?.pptxPrice13To15Egp ?? 20,
    pptxAddon11To12Egp: effectivePptxAddon11To12,
    pptxAddon13To15Egp: effectivePptxAddon13To15,
    regularPptxAddon11To12Egp: regularPptxAddon11To12,
    regularPptxAddon13To15Egp: regularPptxAddon13To15,
    blackFridayPromo: normalizedPromo,
    promo48h: normalizedPromo,
  };

  const handleAuthenticated = (nextToken: string, nextUser: AuthUser) => {
    saveAuthSession(nextToken, nextUser);
    setToken(nextToken);
    setUser(nextUser);
    setActiveTab(nextUser.role === 'ADMIN' ? 'admin' : 'new');
  };

  const handleLogout = () => {
    clearAuthSession();
    setToken(null);
    setUser(null);
    setActiveTab('new');
  };

  const isAdminScreen = Boolean(user && token && activeTab === 'admin' && user.role === 'ADMIN');

  return (
    <div className="min-h-screen flex flex-col bg-[#0b1118] text-[#f0f4f8] bg-[radial-gradient(circle_at_90%_0%,rgba(0,229,163,0.06)_0%,transparent_40%),radial-gradient(circle_at_0%_100%,rgba(56,189,248,0.04)_0%,transparent_40%)]">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#111a24]/95 border-b border-white/12">
        <div
          className={`${
            isAdminScreen ? 'max-w-[1600px]' : 'max-w-7xl'
          } mx-auto px-3 sm:px-5 py-2.5 md:py-0 md:h-14 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-4 gap-y-2 md:gap-8`}
        >
          {/* Zone 1: Brand wordmark */}
          <button
            type="button"
            onClick={() => {
              if (user) {
                setActiveTab(user.role === 'ADMIN' ? 'admin' : 'new');
              } else {
                setActiveTab('new');
              }
            }}
            className="order-1 inline-flex items-center gap-2.5 font-display text-xl sm:text-2xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#00e5a3] rounded"
          >
            <span
              aria-hidden="true"
              className="w-2.5 h-2.5 rounded-[2px] bg-[#00e5a3] shadow-[0_0_10px_#00e5a3] shrink-0"
            />
            <span>{config.platformName}</span>
          </button>

          {/* Zone 3: Primary action */}
          <div className="order-2 md:order-3 flex items-center gap-2 sm:gap-3 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#f0f4f8] bg-transparent border border-white/12 hover:bg-white/10 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 text-[#94a3b8]" />
                <span>تسجيل الخروج</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setActiveTab(activeTab === 'free-forms' ? 'new' : 'free-forms')
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                    activeTab === 'free-forms'
                      ? 'bg-[#162230] text-[#00e5a3] border-[#00e5a3]/40'
                      : 'bg-[#00e5a3]/12 text-[#00e5a3] border-[#00e5a3]/30 hover:bg-[#00e5a3]/20'
                  }`}
                >
                  <span>النماذج المجانية</span>
                </button>
                {activeTab === 'free-forms' ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('new')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#f0f4f8] bg-transparent border border-white/15 hover:bg-white/10 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>تسجيل الدخول</span>
                  </button>
                ) : (
                  <span className="hidden sm:inline text-xs sm:text-sm font-semibold text-[#00e5a3] whitespace-nowrap shrink-0">
                    بوابة الطلاب والإدارة
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Zone 2: Navigation tabs */}
          {user ? (
            <nav
              aria-label="التنقل الرئيسي"
              className="order-3 md:order-2 w-full md:w-auto flex flex-wrap md:flex-nowrap items-center justify-start md:justify-center gap-1 p-1 bg-black/30 rounded-lg border border-white/12 text-xs font-semibold"
            >
              <button
                type="button"
                onClick={() => setActiveTab('new')}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                  activeTab === 'new'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                بحث مادة واحدة
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('package')}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer tabular-nums border ${
                  activeTab === 'package'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                باكدج 4 مواد ({effectiveConfig.packagePriceEgp} ج.م)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('pptx')}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer tabular-nums border ${
                  activeTab === 'pptx'
                    ? 'bg-[#162230] text-[#38bdf8] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                باوربوينت البحث (من {effectiveConfig.pptxPrice11To12Egp ?? 15} ج.م)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('my')}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                  activeTab === 'my'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                أبحاثي
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('free-forms')}
                className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                  activeTab === 'free-forms'
                    ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                    : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                }`}
              >
                النماذج المجانية
              </button>
              {user.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('admin')}
                  className={`px-3 py-1.5 rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                    activeTab === 'admin'
                      ? 'bg-[#162230] text-[#00e5a3] border-white/12'
                      : 'border-transparent text-[#94a3b8] hover:text-[#f0f4f8]'
                  }`}
                >
                  لوحة الإدارة
                </button>
              )}
            </nav>
          ) : (
            <div className="order-3 md:order-2 hidden sm:flex items-center gap-4 text-xs sm:text-sm text-[#94a3b8]">
              <span className="whitespace-nowrap shrink-0">
                أبحاث الصف الثاني بكالوريا
              </span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap shrink-0 tabular-nums text-[#f0f4f8]">
                {isPromoActive ? (
                  <>
                    <strong className="text-[#ff4d4d]">{effectiveConfig.researchPriceEgp} ج.م</strong>{' '}
                    <del className="text-[#94a3b8] text-[11px]">{regularPrice} ج.م</del>{' '}
                    للمادة ·{' '}
                    <strong className="text-[#ff4d4d]">{effectiveConfig.packagePriceEgp} ج.م</strong>{' '}
                    <del className="text-[#94a3b8] text-[11px]">{regularPackagePrice} ج.م</del>{' '}
                    للباكدج (4 مواد)
                  </>
                ) : (
                  <>
                    {effectiveConfig.researchPriceEgp} ج.م للمادة · {effectiveConfig.packagePriceEgp} ج.م للباكدج (4 مواد)
                  </>
                )}
              </span>
            </div>
          )}
        </div>
      </header>

      <main className="flex-1">
        {!isAdminScreen && activeTab !== 'free-forms' && (
          <div
            className={`${
              !user || !token ? 'max-w-7xl pt-6 -mb-2 lg:-mb-4' : 'max-w-5xl pt-6 -mb-3'
            } mx-auto px-4 sm:px-6 space-y-3`}
          >
            {isPromoActive && effectiveConfig.blackFridayPromo && (
              <BlackFridayBanner
                promo={effectiveConfig.blackFridayPromo}
                remainingMs={remainingPromoMs}
                packagePromoEnabled={effectiveConfig.packagePromoEnabled}
              />
            )}

            <div className="rounded-xl border border-[#00e5a3]/25 bg-gradient-to-l from-[#102424]/80 via-[#111a24] to-[#0c1822]/90 px-4 py-3.5 sm:px-6 sm:py-4 flex items-start sm:items-center gap-3.5">
              <div className="w-9 h-9 rounded-lg bg-[#00e5a3]/15 border border-[#00e5a3]/30 text-[#00e5a3] flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-bold text-[#f0f4f8]">
                  لجميع العملاء القدماء
                </div>
                <p className="text-xs sm:text-sm text-[#94a3b8] leading-relaxed mt-0.5">
                  تم تحديث البحث ليتوافق مع تعليمات وزارة التربية والتعليم، وتم تحديث البحوث القديمة لتتناسب مع تعليمات الوزارة.
                </p>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'free-forms' ? (
          <FreeFormsPage />
        ) : !user || !token ? (
          <AuthScreen
            config={effectiveConfig}
            onAuthenticated={handleAuthenticated}
            onStudentCountChange={(nextCount) =>
              setConfig((prev) => ({ ...prev, registeredStudentsCount: nextCount }))
            }
          />
        ) : isAdminScreen ? (
          <AdminDashboard token={token} config={effectiveConfig} />
        ) : activeTab === 'pptx' ? (
          <PowerPointForm
            token={token}
            user={user}
            config={effectiveConfig}
            preselectedRequestId={preselectedPptxRequestId}
            onClearPreselectedRequestId={() => setPreselectedPptxRequestId(null)}
            onViewMyResearches={() => setActiveTab('my')}
          />
        ) : activeTab === 'my' ? (
          <MyResearches
            token={token}
            user={user}
            config={effectiveConfig}
            onStartNew={() => setActiveTab('new')}
            onStartPackage={() => setActiveTab('package')}
            onConvertToPptx={(requestId) => {
              setPreselectedPptxRequestId(requestId);
              setActiveTab('pptx');
            }}
          />
        ) : activeTab === 'package' ? (
          <PackageResearchForm
            token={token}
            user={user}
            config={effectiveConfig}
            onViewMyResearches={() => setActiveTab('my')}
          />
        ) : (
          <NewResearchForm
            token={token}
            user={user}
            config={effectiveConfig}
            onViewMyResearches={() => setActiveTab('my')}
          />
        )}
      </main>

      <footer className="border-t border-white/12 bg-[#0a0e14] py-2.5 mt-auto">
        <div
          className={`${
            isAdminScreen ? 'max-w-[1600px]' : 'max-w-7xl'
          } mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] font-mono-code text-[#94a3b8]`}
        >
          <span>
            منصة {config.platformName} لإعداد الأبحاث الأكاديمية لطلاب الصف الثاني بكالوريا في مصر
          </span>
          <span className="tabular-nums text-[#94a3b8]">
            {config.questionsCount} مباحث مستقلة · {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة · {config.minPages === config.maxPages ? `${config.minPages} صفحة A4` : `${config.minPages}–${config.maxPages} صفحة A4`}
          </span>
        </div>
      </footer>
    </div>
  );
}
