import { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { fetchPublicConfig } from './lib/api';
import type { AuthUser, PublicConfig } from './types';
import { AuthScreen } from './components/AuthScreen';
import { NewResearchForm } from './components/NewResearchForm';
import { PackageResearchForm } from './components/PackageResearchForm';
import { MyResearches } from './components/MyResearches';
import { AdminDashboard } from './components/AdminDashboard';

type ActiveTab = 'new' | 'package' | 'my' | 'admin';

const DEFAULT_CONFIG: PublicConfig = {
  platformName: 'بكالوريا',
  researchPriceEgp: 50,
  packagePriceEgp: 170,
  vodafoneCashNumber: '01151505979',
  instapayHandle: '01210048098',
  instapayAlias: '',
  adminWhatsappNumber: '201151505979',
  questionsCount: 5,
  maxGroupStudents: 5,
  targetWords: 5000,
  minTargetWords: 4500,
  maxTargetWords: 5000,
  minPages: 25,
  maxPages: 30,
  commonSubjects: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'اللغة الفرنسية',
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
  ],
  packageMandatorySubjects: ['اللغة العربية', 'اللغة الإنجليزية', 'التاريخ'],
  baccalaureateTracks: [
    {
      id: 'ENGINEERING',
      label: 'مسار الهندسة',
      description: '3 مواد إجبارية + اختيار مادة رابعة (الكيمياء أو البرمجة)',
      fourthSubjectOptions: ['الكيمياء', 'البرمجة'],
    },
    {
      id: 'MEDICINE',
      label: 'مسار الطب',
      description: '3 مواد إجبارية + اختيار مادة رابعة (الفيزياء أو الرياضيات)',
      fourthSubjectOptions: ['الفيزياء', 'الرياضيات'],
    },
    {
      id: 'ARTS',
      label: 'المسار الأدبي',
      description: '3 مواد إجبارية + اختيار مادة رابعة (علم النفس أو اللغة الفرنسية)',
      fourthSubjectOptions: ['علم النفس', 'اللغة الفرنسية'],
    },
    {
      id: 'BUSINESS',
      label: 'مسار إدارة الأعمال',
      description: '3 مواد إجبارية + اختيار مادة رابعة تخصصية في إدارة الأعمال',
      fourthSubjectOptions: ['إدارة الأعمال والاقتصاد', 'المحاسبة والرياضيات المالية'],
    },
  ],
};

export default function App() {
  const [config, setConfig] = useState<PublicConfig>(DEFAULT_CONFIG);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('new');

  useEffect(() => {
    fetchPublicConfig()
      .then((loaded) => {
        setConfig(loaded);
        document.title = `${loaded.platformName} — منصة الأبحاث الأكاديمية لثانية بكالوريا`;
      })
      .catch(() => {
        // Use fallback public defaults if initial config fetch fails temporarily
      });
  }, []);

  const handleAuthenticated = (nextToken: string, nextUser: AuthUser) => {
    setToken(nextToken);
    setUser(nextUser);
    setActiveTab(nextUser.role === 'ADMIN' ? 'admin' : 'new');
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setActiveTab('new');
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Three-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          {/* Zone 1: Single text brand wordmark */}
          <button
            type="button"
            onClick={() => {
              if (user) {
                setActiveTab(user.role === 'ADMIN' ? 'admin' : 'new');
              }
            }}
            className="text-xl font-bold tracking-tight text-teal-800 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-teal-700 rounded"
          >
            {config.platformName}
          </button>

          {/* Zone 2: Concise single-line nav links */}
          {user ? (
            <nav
              aria-label="التنقل الرئيسي"
              className="flex items-center gap-4 sm:gap-6 text-xs sm:text-sm font-semibold text-slate-600 overflow-x-auto"
            >
              <button
                type="button"
                onClick={() => setActiveTab('new')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer ${
                  activeTab === 'new'
                    ? 'text-teal-800 border-teal-700'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                بحث مادة واحدة
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('package')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer tabular-nums ${
                  activeTab === 'package'
                    ? 'text-teal-800 border-teal-700'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                باكدج 4 مواد ({config.packagePriceEgp} ج.م)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('my')}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer ${
                  activeTab === 'my'
                    ? 'text-teal-800 border-teal-700'
                    : 'border-transparent hover:text-slate-900'
                }`}
              >
                أبحاثي
              </button>
              {user.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => setActiveTab('admin')}
                  className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 cursor-pointer ${
                    activeTab === 'admin'
                      ? 'text-teal-800 border-teal-700'
                      : 'border-transparent hover:text-slate-900'
                  }`}
                >
                  لوحة الإدارة
                </button>
              )}
            </nav>
          ) : (
            <div className="hidden sm:flex items-center gap-5 text-sm text-slate-500">
              <span className="whitespace-nowrap shrink-0">
                أبحاث الصف الثاني بكالوريا
              </span>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap shrink-0 tabular-nums">
                {config.researchPriceEgp} ج.م للمادة · {config.packagePriceEgp} ج.م للباكدج (4 مواد)
              </span>
            </div>
          )}

          {/* Zone 3: Primary action */}
          <div className="flex items-center gap-3 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>تسجيل الخروج</span>
              </button>
            ) : (
              <span className="text-xs sm:text-sm font-semibold text-teal-800 whitespace-nowrap shrink-0">
                بوابة الطلاب والإدارة
              </span>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {!user || !token ? (
          <AuthScreen config={config} onAuthenticated={handleAuthenticated} />
        ) : activeTab === 'admin' && user.role === 'ADMIN' ? (
          <AdminDashboard token={token} config={config} />
        ) : activeTab === 'my' ? (
          <MyResearches
            token={token}
            user={user}
            config={config}
            onStartNew={() => setActiveTab('new')}
            onStartPackage={() => setActiveTab('package')}
          />
        ) : activeTab === 'package' ? (
          <PackageResearchForm
            token={token}
            user={user}
            config={config}
            onViewMyResearches={() => setActiveTab('my')}
          />
        ) : (
          <NewResearchForm
            token={token}
            user={user}
            config={config}
            onViewMyResearches={() => setActiveTab('my')}
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white py-5 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            منصة {config.platformName} لإعداد الأبحاث الأكاديمية لطلاب الصف الثاني بكالوريا في مصر
          </span>
          <span className="tabular-nums">
            {config.questionsCount} مباحث مستقلة · {config.minTargetWords.toLocaleString('ar-EG')}–{config.maxTargetWords.toLocaleString('ar-EG')} كلمة · {config.minPages}–{config.maxPages} صفحة A4
          </span>
        </div>
      </footer>
    </div>
  );
}
