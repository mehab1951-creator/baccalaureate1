import path from 'node:path';

export interface BaccalaureateTrackConfig {
  id: 'ENGINEERING' | 'MEDICINE' | 'ARTS' | 'BUSINESS';
  label: string;
  description: string;
  fourthSubjectOptions: string[];
}

/**
 * الإعدادات المركزية لمنصة «بكالوريا»
 * يمكن تعديل اسم المنصة، أسعار البحث الفردي والباكدج، أرقام فودافون كاش وإنستا باي،
 * رقم الواتساب، المسارات الدراسية، وحدود الكلمات والصفحات من هذا الملف بسهولة تامة.
 */
export const settings = {
  // الهوية والأسعار
  PLATFORM_NAME: 'بكالوريا',
  RESEARCH_PRICE_EGP: 50,
  BLACK_FRIDAY_ACTIVE: true,
  BLACK_FRIDAY_RESEARCH_PRICE_EGP: 40,
  BLACK_FRIDAY_DELAY_HOURS: 0,
  BLACK_FRIDAY_DURATION_HOURS: 12,
  PACKAGE_PRICE_EGP: 200,
  BLACK_FRIDAY_PACKAGE_PRICE_EGP: 175,
  PPTX_PRICE_11_12_EGP: 15,
  PPTX_PRICE_13_15_EGP: 20,
  PPTX_ADDON_PROMO_11_12_EGP: 10,
  PPTX_ADDON_PROMO_13_15_EGP: 15,
  PPTX_ADDON_REGULAR_11_12_EGP: 15,
  PPTX_ADDON_REGULAR_13_15_EGP: 20,
  PACKAGE_PROMO_CODES_ACTIVE: false,
  PACKAGE_PROMO_DISCOUNT_EGP: 25,
  PACKAGE_PROMO_CODES: ['HAMO', 'SASA'] as readonly string[],

  // بيانات الدفع والتواصل المعتمدة
  VODAFONE_CASH_NUMBER: '01157258971',
  INSTAPAY_HANDLE: '01210048098',
  INSTAPAY_ALIAS: '',
  ADMIN_WHATSAPP_NUMBER: '201278587614',

  // قواعد هيكلة البحث العلمي (ثانية بكالوريا - 5 مباحث مركّزة بمعدل ~660–730 كلمة للمبحث، إجمالي 4,500–5,000 كلمة)
  QUESTIONS_COUNT: 5,
  MAX_GROUP_STUDENTS: 5,
  TARGET_WORDS: 4750,
  MIN_TARGET_WORDS: 4500,
  MAX_TARGET_WORDS: 5000,
  MIN_PAGES: 20,
  MAX_PAGES: 25,

  // إعدادات باكدج الـ 4 مواد الكامل
  PACKAGE_MANDATORY_SUBJECTS: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'التاريخ',
  ] as const,

  // المواد المشتركة غير التخصصية (لا يظهر لها خيار الباوربوينت الإضافي في البحث الفردي)
  NON_SPECIALIZATION_SUBJECTS: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'English (لغات)',
    'التاريخ',
    'History (لغات)',
    'التربية الوطنية',
    'التربية الدينية',
  ] as const,

  BACCALAUREATE_TRACKS: [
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
  ] as readonly BaccalaureateTrackConfig[],

  // إعدادات الذكاء الاصطناعي (النموذج الافتراضي السريع والأقل تكلفة بمستوى تفكير منخفض)
  AI_MODEL: 'gemini-3.8-flash' as const,

  // مسارات التخزين والملفات
  PORT: Number(process.env.PORT) || 3000,
  DB_PATH: path.resolve(process.cwd(), 'data', 'baccalaureate.sqlite'),
  UPLOADS_PROOFS_DIR: path.resolve(process.cwd(), 'uploads', 'proofs'),
  UPLOADS_PDFS_DIR: path.resolve(process.cwd(), 'uploads', 'pdfs'),
  UPLOADS_PPTX_DIR: path.resolve(process.cwd(), 'uploads', 'pptx'),
  UPLOADS_PPTX_SOURCES_DIR: path.resolve(process.cwd(), 'uploads', 'pptx_sources'),
  UPLOADS_TEMP_CHUNKS_DIR: path.resolve(process.cwd(), 'uploads', 'temp_chunks'),
  MAX_PROOF_FILE_SIZE_BYTES: 10 * 1024 * 1024, // 10 MB
  MAX_PPTX_SOURCE_FILE_SIZE_BYTES: 15 * 1024 * 1024, // 15 MB

  // إعدادات المواد الدراسية الشائعة للصف الثاني بكالوريا (مدارس العربي ومدارس اللغات)
  COMMON_SUBJECTS: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'اللغة الفرنسية',
    'اللغة الألمانية',
    'اللغة الإيطالية',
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
} as const;

function normalizeSubjectKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

const NON_SPECIALIZATION_KEYS = new Set(
  [
    'اللغة العربية',
    'اللغه العربيه',
    'عربي',
    'اللغة الإنجليزية',
    'اللغه الانجليزيه',
    'english',
    'english (لغات)',
    'التاريخ',
    'تاريخ',
    'history',
    'history (لغات)',
    'التربية الوطنية',
    'التربيه الوطنيه',
    'التربية الدينية',
    'التربيه الدينيه',
  ].map(normalizeSubjectKey)
);

export function isSpecializationSubject(subject: string): boolean {
  const key = normalizeSubjectKey(subject);
  if (!key || key.length < 2) return false;
  if (NON_SPECIALIZATION_KEYS.has(key)) return false;
  if (
    key === 'اللغة العربية' ||
    key.startsWith('اللغه العربيه') ||
    key.startsWith('التربيه الوطنيه') ||
    key.startsWith('التربيه الدينيه') ||
    key === 'التاريخ' ||
    key === 'تاريخ' ||
    key === 'history (لغات)' ||
    key === 'history' ||
    key === 'اللغه الانجليزيه' ||
    key === 'english (لغات)' ||
    key === 'english'
  ) {
    return false;
  }
  return true;
}
