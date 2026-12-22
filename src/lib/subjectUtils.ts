const NON_SPECIALIZATION_SUBJECT_SET = new Set([
  'اللغة العربية',
  'اللغه العربيه',
  'عربي',
  'اللغة الإنجليزية',
  'اللغه الانجليزيه',
  'اللغة الانجليزية',
  'انجليزي',
  'إنجليزي',
  'english',
  'english (لغات)',
  'اللغة الفرنسية',
  'اللغه الفرنسيه',
  'فرنسي',
  'french',
  'اللغة الإيطالية',
  'اللغه الايطاليه',
  'إيطالي',
  'ايطالي',
  'italian',
  'اللغة الألمانية',
  'اللغه الالمانيه',
  'ألماني',
  'الماني',
  'german',
  'اللغة الإسبانية',
  'اللغه الاسبانيه',
  'إسباني',
  'اسباني',
  'spanish',
  'اللغة الصينية',
  'اللغه الصينيه',
  'صيني',
  'chinese',
  'التاريخ',
  'تاريخ',
  'history',
  'history (لغات)',
  'التربية الوطنية',
  'التربيه الوطنيه',
  'تربية وطنية',
  'التربية الدينية',
  'التربيه الدينيه',
  'تربية دينية',
  'دين',
]);

export function normalizeSubjectToken(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function isLanguagesSchoolInput(schoolName: string): boolean {
  const ctx = normalizeSubjectToken(schoolName);
  if (!ctx) return false;
  return (
    ctx.includes('لغات') ||
    ctx.includes('تجريبي') ||
    /\benglish\b/i.test(ctx) ||
    /\blanguage\s+school\b/i.test(ctx) ||
    /\blanguages\b/i.test(ctx)
  );
}

export type FrontendResearchLanguage =
  | 'AR'
  | 'EN'
  | 'FR'
  | 'DE'
  | 'IT'
  | 'ES'
  | 'ZH'
  | 'FOREIGN';

export interface FrontendLanguageSpec {
  code: FrontendResearchLanguage;
  languageNameAr: string;
  languageLabelNative: string;
  dir: 'rtl' | 'ltr';
  isFixedArabicSubject: boolean;
  isForeignLanguageSubject: boolean;
  isSpecializationSubject: boolean;
  keepMinistryFormsArabic: boolean;
  localizedSubjectName: string;
}

const OTHER_FOREIGN_LANG_DEFS: Array<{
  nameAr: string;
  nameNative: string;
  patterns: RegExp[];
}> = [
  {
    nameAr: 'اللغة الروسية',
    nameNative: 'Русский язык',
    patterns: [/ال?لغ[ةه]\s+ال?روسي/, /\bروسي(?:ة)?\b/, /\brussian\b/i],
  },
  {
    nameAr: 'اللغة اليابانية',
    nameNative: '日本語',
    patterns: [/ال?لغ[ةه]\s+ال?ياباني/, /\bياباني(?:ة)?\b/, /\bjapanese\b/i],
  },
  {
    nameAr: 'اللغة الكورية',
    nameNative: '한국어',
    patterns: [/ال?لغ[ةه]\s+ال?كوري/, /\bكوري(?:ة)?\b/, /\bkorean\b/i],
  },
  {
    nameAr: 'اللغة التركية',
    nameNative: 'Türkçe',
    patterns: [/ال?لغ[ةه]\s+ال?تركي/, /\bتركي(?:ة)?\b/, /\bturkish\b/i],
  },
  {
    nameAr: 'اللغة البرتغالية',
    nameNative: 'Português',
    patterns: [/ال?لغ[ةه]\s+ال?برتغالي/, /\bبرتغالي(?:ة)?\b/, /\bportuguese\b/i],
  },
  {
    nameAr: 'اللغة اليونانية',
    nameNative: 'Ελληνικά',
    patterns: [/ال?لغ[ةه]\s+ال?يوناني/, /\bيوناني(?:ة)?\b/, /\bgreek\b/i],
  },
  {
    nameAr: 'اللغة اللاتينية',
    nameNative: 'Latina',
    patterns: [/ال?لغ[ةه]\s+ال?لاتيني/, /\bلاتيني(?:ة)?\b/, /\blatin\b/i],
  },
  {
    nameAr: 'اللغة الهولندية',
    nameNative: 'Nederlands',
    patterns: [/ال?لغ[ةه]\s+ال?هولندي/, /\bهولندي(?:ة)?\b/, /\bdutch\b/i],
  },
  {
    nameAr: 'اللغة الفارسية',
    nameNative: 'فارسی',
    patterns: [/ال?لغ[ةه]\s+ال?فارسي/, /\bفارسي(?:ة)?\b/, /\bpersian\b/i, /\bfarsi\b/i],
  },
];

export function localizeSpecializationSubjectForLanguages(subject: string): string {
  const raw = String(subject || '').trim();
  const norm = normalizeSubjectToken(raw);
  if (!raw) return 'Academic Research';
  if (norm.includes('برمج') || norm.includes('حاسب') || /\bprogramming\b|\bcomputer\s+science\b/i.test(norm)) {
    return 'Programming';
  }
  if (norm.includes('فيزياء') || /\bphysics\b/i.test(norm)) return 'Physics';
  if (norm.includes('كيمياء') || /\bchemistry\b/i.test(norm)) return 'Chemistry';
  if (norm.includes('احياء') || /\bbiology\b/i.test(norm)) return 'Biology';
  if (norm.includes('رياضيات بحته') || /\bpure\s+math/i.test(norm)) return 'Pure Mathematics';
  if (norm.includes('رياضيات تطبيقيه') || /\bapplied\s+math/i.test(norm)) return 'Applied Mathematics';
  if (norm.includes('رياضيات ماليه') || norm.includes('محاسب') || /\baccounting\b/i.test(norm)) {
    return 'Accounting & Financial Math';
  }
  if (norm.includes('رياضيات') || norm.includes('رياضه') || /\bmath/i.test(norm)) return 'Mathematics';
  if (norm.includes('علوم متكامله') || /\bintegrated\s+science/i.test(norm)) return 'Integrated Sciences';
  if (norm.includes('جيولوجيا') || /\bgeology\b/i.test(norm)) return 'Geology';
  if (norm.includes('علم نفس') || norm.includes('اجتماع') || /\bpsychology\b/i.test(norm)) {
    return 'Psychology & Sociology';
  }
  if (norm.includes('اداره الاعمال') || norm.includes('اقتصاد') || /\bbusiness\b|\beconomics\b/i.test(norm)) {
    return 'Business & Economics';
  }
  if (norm.includes('جغرافيا') || /\bgeography\b/i.test(norm)) return 'Geography & Development';
  if (norm.includes('فلسفه') || norm.includes('منطق') || /\bphilosophy\b/i.test(norm)) {
    return 'Philosophy & Logic';
  }
  if (norm.includes('احصاء') || /\bstatistics\b/i.test(norm)) return 'Statistics';
  return raw.replace(/\s*\(لغات\)\s*/g, ' ').trim();
}

export function localizeSpecializationSubjectForArabic(subject: string): string {
  const raw = String(subject || '').trim();
  const norm = normalizeSubjectToken(raw);
  if (!raw) return 'البحث العلمي';
  if (/\bprogramming\b|\bcomputer\s+science\b/i.test(norm)) return 'البرمجة';
  if (/\bphysics\b/i.test(norm)) return 'الفيزياء';
  if (/\bchemistry\b/i.test(norm)) return 'الكيمياء';
  if (/\bbiology\b/i.test(norm)) return 'الأحياء';
  if (/\bpure\s+math/i.test(norm)) return 'الرياضيات البحتة';
  if (/\bapplied\s+math/i.test(norm)) return 'الرياضيات التطبيقية';
  if (/\baccounting\b/i.test(norm)) return 'المحاسبة والرياضيات المالية';
  if (/\bmath/i.test(norm)) return 'الرياضيات';
  if (/\bintegrated\s+science/i.test(norm)) return 'العلوم المتكاملة';
  if (/\bgeology\b/i.test(norm)) return 'الجيولوجيا وعلوم البيئة';
  if (/\bpsychology\b/i.test(norm)) return 'علم النفس والاجتماع';
  if (/\bbusiness\b|\beconomics\b/i.test(norm)) return 'إدارة الأعمال والاقتصاد';
  if (/\bgeography\b/i.test(norm)) return 'الجغرافيا والتنمية';
  if (/\bphilosophy\b/i.test(norm)) return 'الفلسفة والمنطق';
  return raw.replace(/\s*\(لغات\)\s*/g, ' ').trim();
}

export function resolveFrontendSubjectLanguageSpec(
  subject: string,
  studySystem: 'ARABIC' | 'LANGUAGES' = 'ARABIC',
  schoolName = ''
): FrontendLanguageSpec {
  const raw = String(subject || '').trim();
  const norm = normalizeSubjectToken(raw);

  // 1) المواد الثابتة باللغة العربية دائماً (اللغة العربية والتاريخ لا يتأثران بنوع المدرسة)
  const isFixedArabic =
    norm === 'عربي' ||
    norm === 'اللغه العربيه' ||
    norm.includes('لغه عربيه') ||
    norm.includes('النحو العربي') ||
    norm.includes('الادب العربي') ||
    /\barabic(?:\s+language)?\b/i.test(norm) ||
    norm === 'تاريخ' ||
    norm === 'التاريخ' ||
    norm.startsWith('التاريخ ') ||
    /\bhistory(?:\s*\(لغات\))?\b/i.test(norm) ||
    norm.includes('التربيه الوطنيه') ||
    norm.includes('تربيه وطنيه') ||
    norm.includes('التربيه الدينيه') ||
    norm.includes('تربيه دينيه') ||
    norm === 'دين';

  if (isFixedArabic) {
    const localized =
      /\bhistory/i.test(norm) || norm.includes('تاريخ')
        ? 'التاريخ'
        : norm.includes('وطنيه')
          ? 'التربية الوطنية'
          : norm.includes('دينيه') || norm === 'دين'
            ? 'التربية الدينية'
            : 'اللغة العربية';
    return {
      code: 'AR',
      languageNameAr: 'اللغة العربية الفصيحة',
      languageLabelNative: 'العربية الفصحى',
      dir: 'rtl',
      isFixedArabicSubject: true,
      isForeignLanguageSubject: false,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: false,
      localizedSubjectName: localized,
    };
  }

  // 2) مواد اللغات الأجنبية (الأولى والثانية — تُكتب بنفس لغتها مع بقاء الاستمارات الوزارية بالعربية عند الحاجة)
  if (norm.includes('ايطال') || /\bitalian\b|\bitaliano\b/i.test(norm)) {
    return {
      code: 'IT',
      languageNameAr: 'اللغة الإيطالية',
      languageLabelNative: 'Italiano',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      localizedSubjectName: 'Lingua Italiana',
    };
  }
  if (norm.includes('اسبان') || /\bspanish\b|\bespa[nñ]ol\b/i.test(norm)) {
    return {
      code: 'ES',
      languageNameAr: 'اللغة الإسبانية',
      languageLabelNative: 'Español',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      localizedSubjectName: 'Lengua Española',
    };
  }
  if (norm.includes('صين') || /\bchinese\b|\bmandarin\b/i.test(norm) || /[\u4E00-\u9FFF]/.test(raw)) {
    return {
      code: 'ZH',
      languageNameAr: 'اللغة الصينية',
      languageLabelNative: '中文',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      localizedSubjectName: '汉语 / 中文',
    };
  }
  if (norm.includes('المان') || norm.includes('german') || norm.includes('deutsch')) {
    return {
      code: 'DE',
      languageNameAr: 'اللغة الألمانية',
      languageLabelNative: 'Deutsch',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: studySystem === 'ARABIC',
      localizedSubjectName: 'Deutsch',
    };
  }
  if (norm.includes('فرنس') || norm.includes('french') || norm.includes('français') || norm.includes('francais')) {
    return {
      code: 'FR',
      languageNameAr: 'اللغة الفرنسية',
      languageLabelNative: 'Français',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: studySystem === 'ARABIC',
      localizedSubjectName: 'Langue Française',
    };
  }
  if (norm.includes('انجليز') || /\benglish\b/i.test(norm)) {
    return {
      code: 'EN',
      languageNameAr: 'اللغة الإنجليزية',
      languageLabelNative: 'English',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: studySystem === 'ARABIC',
      localizedSubjectName: 'English Language',
    };
  }

  for (const def of OTHER_FOREIGN_LANG_DEFS) {
    if (def.patterns.some((p) => p.test(raw) || p.test(norm))) {
      return {
        code: 'FOREIGN',
        languageNameAr: def.nameAr,
        languageLabelNative: def.nameNative,
        dir: 'ltr',
        isFixedArabicSubject: false,
        isForeignLanguageSubject: true,
        isSpecializationSubject: false,
        keepMinistryFormsArabic: true,
        localizedSubjectName: def.nameNative,
      };
    }
  }
  const customLangMatch = raw.match(/(?:ال)?لغ[ةه]\s+([^\s(]+(?:\s+[^\s(]+)?)/);
  if (customLangMatch) {
    const cand = customLangMatch[1].trim();
    const normCand = normalizeSubjectToken(cand);
    if (cand && !normCand.includes('عرب') && !normCand.includes('برمج')) {
      return {
        code: 'FOREIGN',
        languageNameAr: `اللغة ${cand}`,
        languageLabelNative: cand,
        dir: 'ltr',
        isFixedArabicSubject: false,
        isForeignLanguageSubject: true,
        isSpecializationSubject: false,
        keepMinistryFormsArabic: true,
        localizedSubjectName: cand,
      };
    }
  }

  // 3) مواد التخصص فقط (حكومي/عربي -> العربية، لغات -> الإنجليزية الأكاديمية مع ترجمة اسم المادة)
  if (studySystem === 'LANGUAGES') {
    return {
      code: 'EN',
      languageNameAr: 'اللغة الإنجليزية الأكاديمية',
      languageLabelNative: 'Academic English',
      dir: 'ltr',
      isFixedArabicSubject: false,
      isForeignLanguageSubject: false,
      isSpecializationSubject: true,
      keepMinistryFormsArabic: false,
      localizedSubjectName: localizeSpecializationSubjectForLanguages(raw),
    };
  }

  return {
    code: 'AR',
    languageNameAr: 'اللغة العربية الفصيحة',
    languageLabelNative: 'العربية الفصحى',
    dir: 'rtl',
    isFixedArabicSubject: false,
    isForeignLanguageSubject: false,
    isSpecializationSubject: true,
    keepMinistryFormsArabic: false,
    localizedSubjectName: localizeSpecializationSubjectForArabic(raw),
  };
}

export function isSpecializationSubjectFrontend(subject: string): boolean {
  const clean = normalizeSubjectToken(subject);
  if (!clean || clean.length < 2) return false;
  for (const excluded of NON_SPECIALIZATION_SUBJECT_SET) {
    if (clean === normalizeSubjectToken(excluded)) {
      return false;
    }
  }
  const spec = resolveFrontendSubjectLanguageSpec(subject, 'ARABIC', '');
  if (spec.isFixedArabicSubject || spec.isForeignLanguageSubject) {
    return false;
  }
  return true;
}

export function normalizeEgyptianDigitsFrontend(raw: string): string {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  let out = String(raw || '');
  for (let i = 0; i < 10; i += 1) {
    out = out.replaceAll(arabicIndic[i], String(i)).replaceAll(persian[i], String(i));
  }
  return out.replace(/[\s\-().+]/g, '');
}

export function validateEgyptianMobileFrontend(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  let digits = normalizeEgyptianDigitsFrontend(raw);
  if (digits.startsWith('0020')) {
    digits = `0${digits.slice(4)}`;
  } else if (digits.startsWith('20') && digits.length === 12) {
    digits = `0${digits.slice(2)}`;
  }
  if (!/^01[0125]\d{8}$/.test(digits)) {
    return {
      valid: false,
      normalized: digits,
      error: 'يرجى إدخال رقم هاتف مصري صحيح مكوّن من 11 رقماً يبدأ بـ (010 أو 011 أو 012 أو 015).',
    };
  }
  // Reject repeating fake digits like 01000000000 or 01111111111 or sequential 01234567890
  if (/^01[0125](\d)\1{7}$/.test(digits) || digits === '01234567890') {
    return {
      valid: false,
      normalized: digits,
      error: 'يرجى إدخال رقم هاتف حقيقي فعال وليس رقماً عشوائياً أو مكرراً.',
    };
  }
  return { valid: true, normalized: digits };
}

const DISALLOWED_NAME_TOKENS = new Set([
  'ادمن',
  'أدمن',
  'admin',
  'administrator',
  'test',
  'testing',
  'طالب',
  'مستخدم',
  'user',
  'student',
  'غير معروف',
  'مجهول',
  'بدون اسم',
  'اسم',
  'فلان',
  'تجربة',
  'تجربه',
  'حساب',
  'صاحب',
  'ابو',
  'ام',
]);

export function validateRealStudentNameFrontend(raw: string): {
  valid: boolean;
  cleaned: string;
  error?: string;
} {
  const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length < 2) {
    return {
      valid: false,
      cleaned,
      error: 'يجب كتابة الاسم الحقيقي ثنائياً أو ثلاثياً على الأقل (يُمنع الأسماء الأحادية أو الألقاب).',
    };
  }
  const hasInvalidWord = words.some((w) => {
    const lettersOnly = w.replace(/[^\p{L}]/gu, '');
    return lettersOnly.length < 2;
  });
  if (hasInvalidWord) {
    return {
      valid: false,
      cleaned,
      error: 'يرجى كتابة الاسم الأول واسم العائلة بحروف واضحة بدون رموز أو اختصارات.',
    };
  }
  const lowerWords = words.map((w) => w.toLowerCase());
  if (
    DISALLOWED_NAME_TOKENS.has(cleaned.toLowerCase()) ||
    lowerWords.some((w) => DISALLOWED_NAME_TOKENS.has(w))
  ) {
    return {
      valid: false,
      cleaned,
      error: 'يُمنع استخدام الألقاب أو الأسماء الوهمية. يرجى كتابة اسمك الحقيقي ثنائياً أو ثلاثياً.',
    };
  }
  return { valid: true, cleaned };
}
