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
  PACKAGE_PRICE_EGP: 170,

  // بيانات الدفع والتواصل المعتمدة
  VODAFONE_CASH_NUMBER: '01151505979',
  INSTAPAY_HANDLE: '01210048098',
  INSTAPAY_ALIAS: '',
  ADMIN_WHATSAPP_NUMBER: '201151505979',

  // قواعد هيكلة البحث العلمي (ثانية بكالوريا)
  QUESTIONS_COUNT: 5,
  MAX_GROUP_STUDENTS: 5,
  TARGET_WORDS: 5000,
  MIN_TARGET_WORDS: 4500,
  MAX_TARGET_WORDS: 5000,
  MIN_PAGES: 25,
  MAX_PAGES: 30,

  // إعدادات باكدج الـ 4 مواد الكامل
  PACKAGE_MANDATORY_SUBJECTS: [
    'اللغة العربية',
    'اللغة الإنجليزية',
    'التاريخ',
  ] as const,

  BACCALAUREATE_TRACKS: [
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
  ] as readonly BaccalaureateTrackConfig[],

  // إعدادات الذكاء الاصطناعي
  AI_MODEL: process.env.AI_MODEL?.trim() || 'gemini-4-hydrogen',

  // مسارات التخزين والملفات
  PORT: Number(process.env.PORT) || 3000,
  DB_PATH: path.resolve(process.cwd(), 'data', 'baccalaureate.sqlite'),
  UPLOADS_PROOFS_DIR: path.resolve(process.cwd(), 'uploads', 'proofs'),
  UPLOADS_PDFS_DIR: path.resolve(process.cwd(), 'uploads', 'pdfs'),
  MAX_PROOF_FILE_SIZE_BYTES: 10 * 1024 * 1024, // 10 MB

  // إعدادات المواد الدراسية الشائعة للصف الثاني بكالوريا (قابلة للتوسيع أو الكتابة الحرة)
  COMMON_SUBJECTS: [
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
    'التربية الوطنية',
  ],
} as const;
