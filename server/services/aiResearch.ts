import { GoogleGenAI, Type } from '@google/genai';
import { settings } from '../../config/settings.ts';
import type { ParticipantRecord } from '../db.ts';

export type ResearchLanguage = 'AR' | 'EN' | 'FR';

export interface MabhathSubsection {
  label: string; // أولاً، ثانياً... | First, Second... | Premièrement, Deuxièmement...
  heading: string;
  paragraphs: string[];
}

export interface GeneratedMabhath {
  questionNumber: number;
  questionText: string;
  assignedStudentLabel: string;
  mabhathTitle: string;
  introNote: string;
  subsections: MabhathSubsection[];
  keyTakeaway: string;
  wordCount: number;
}

export interface GeneratedReference {
  title: string;
  authorOrSource: string;
  details: string;
}

export interface GeneratedResearchPaper {
  introduction: {
    title: string;
    paragraphs: string[];
    objectives: string[];
    methodologyNote: string;
    wordCount: number;
  };
  mabāhith: GeneratedMabhath[];
  conclusion: {
    title: string;
    paragraphs: string[];
    keyFindings: string[];
    recommendations: string[];
    wordCount: number;
  };
  references: GeneratedReference[];
  totalWordCount: number;
}

export interface ResearchGenerationInput {
  referenceCode: string;
  studentName: string;
  schoolName: string;
  educationalAdmin: string;
  subject: string;
  researchTitle: string;
  participationMode: 'INDIVIDUAL' | 'GROUP';
  participants: ParticipantRecord[];
  questions: string[];
}

export interface SuggestedPackageItem {
  subject: string;
  researchTitle: string;
  questions: string[];
}

const FALLBACK_MODELS = ['gemini-3.1-flash-lite'];

export function detectResearchLanguage(subject: string): ResearchLanguage {
  const norm = subject
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه');
  if (norm.includes('انجليز') || norm.includes('english')) {
    return 'EN';
  }
  if (
    norm.includes('فرنس') ||
    norm.includes('french') ||
    norm.includes('français') ||
    norm.includes('francais')
  ) {
    return 'FR';
  }
  return 'AR';
}

export function isEnglishSubject(subject: string): boolean {
  return detectResearchLanguage(subject) === 'EN';
}

export function isFrenchSubject(subject: string): boolean {
  return detectResearchLanguage(subject) === 'FR';
}

function getAiClient(): GoogleGenAI {
  const apiKey =
    process.env.GEMINI_API_KEY?.trim() || process.env.AI_API_KEY?.trim() || '';
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'مفتاح الذكاء الاصطناعي (GEMINI_API_KEY) غير مضبوط في إعدادات الخادم.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function countArabicWords(text: string): number {
  const cleaned = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function isDailyQuotaError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('per day') ||
    lower.includes('perday') ||
    lower.includes('generaterequestsperday') ||
    lower.includes('free_tier_requests')
  );
}

function isTransientApiError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('503') ||
    lower.includes('429') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('resource_exhausted') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed')
  );
}

export function formatAiErrorArabic(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return 'تم استهلاك الحد المجاني اليومي لطلبات الذكاء الاصطناعي (429 RESOURCE_EXHAUSTED). يرجى ترقية مفتاح API بحساب مدفوع من لوحة Settings > Secrets أو المحاولة بعد تجدد الحصة اليومية ثم الضغط على «إعادة التوليد».';
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return 'خادم الذكاء الاصطناعي يشهد ضغطاً مؤقتاً حالياً (503). يرجى الضغط على «إعادة التوليد» بعد لحظات.';
  }
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return 'تعذر التحقق من صلاحية مفتاح الذكاء الاصطناعي في إعدادات الخادم (Settings > Secrets).';
  }
  if (lower.includes('404') || lower.includes('not_found')) {
    return 'النموذج المحدد للذكاء الاصطناعي غير متاح حالياً. يرجى المحاولة مرة أخرى.';
  }
  return raw || 'حدث خطأ غير متوقع أثناء توليد البحث.';
}

async function generateWithResilience(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
  }
) {
  const primaryModel = settings.AI_MODEL || 'gemini-4-hydrogen';
  const modelsToTry = Array.from(new Set([primaryModel, ...FALLBACK_MODELS]));

  let lastError: unknown;

  for (const modelName of modelsToTry) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await ai.models.generateContent({
          model: modelName,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema,
          },
        });
      } catch (error) {
        lastError = error;
        if (isDailyQuotaError(error)) {
          break;
        }
        if (!isTransientApiError(error)) {
          throw new Error(formatAiErrorArabic(error));
        }
        if (attempt < maxAttempts) {
          const delayMs = 1500 * attempt + Math.floor(Math.random() * 400);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
  }

  throw new Error(formatAiErrorArabic(lastError));
}

function parseJsonSafely<T>(rawText: string | undefined, fallbackMsg: string): T {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error(fallbackMsg);
  }
  const cleanJson = trimmed
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleanJson) as T;
  } catch {
    throw new Error(fallbackMsg);
  }
}

export async function suggestFiveQuestions(
  subject: string,
  researchTitle: string
): Promise<string[]> {
  const ai = getAiClient();
  const cleanSubject = subject.trim();
  const cleanTitle = researchTitle.trim();
  const lang = detectResearchLanguage(cleanSubject);

  const prompt =
    lang === 'EN'
      ? `You are an Egyptian 2nd Baccalaureate (ثانية بكالوريا) English curriculum specialist.
Subject: ${cleanSubject}
Research Title: ${cleanTitle}

Task: Formulate 5 distinct, non-overlapping academic research questions directly tied to the research title, each suitable to serve as an independent 850–950 word section of the research paper.
Rules:
1. Write all 5 questions in clear, formal academic English.
2. Follow a logical progression: (1) conceptual foundations/definitions, (2) mechanisms/linguistic or analytical factors, (3) real-world applications/Egyptian educational & societal examples, (4) challenges and critical analysis, (5) future outlook and strategic impact.
3. Ensure zero duplication across the 5 questions.
4. Return JSON with an array of exactly 5 strings.`
      : lang === 'FR'
        ? `Vous êtes un spécialiste des programmes de français pour la deuxième année du Baccalauréat égyptien (ثانية بكالوريا).
Matière : ${cleanSubject}
Titre de la recherche : ${cleanTitle}

Tâche : Formuler 5 questions de recherche académiques distinctes, sans répétition et directement liées au titre de la recherche, chacune devant servir de base à une section indépendante de 850 à 950 mots.
Règles :
1. Rédiger toutes les 5 questions en français académique clair et soutenu.
2. Suivre une progression logique : (1) fondements conceptuels et définitions, (2) mécanismes linguistiques, culturels ou analytiques, (3) applications concrètes et exemples dans le contexte égyptien et francophone, (4) défis et analyse critique, (5) perspectives d'avenir et recommandations.
3. Retourner un objet JSON contenant exactement 5 chaînes de caractères.`
        : `أنت خبير مناهج تعليمية للمرحلة الثانوية المصرية (الصف الثاني بكالوريا).
المادة الدراسية: ${cleanSubject}
عنوان البحث: ${cleanTitle}

المطلوب: صياغة 5 أسئلة بحثية أكاديمية مترابطة ومنفصلة تغطي كافة جوانب عنوان البحث بعمق، بحيث يصلح كل سؤال ليكون محور مبحث علمي مستقل (من 850 إلى 950 كلمة تقريباً).
الشروط:
1. أن تكون الأسئلة باللغة العربية الفصحى السليمة الواضحة.
2. أن تغطي التدرج المنطقي (المفهوم والنشأة/الأسس، الآليات والتحليل، التطبيقات والأمثلة في الواقع المصري/العلمي، التحديات والحلول، الأثر المستقبلي/الاستنتاج).
3. ألا يتكرر مضمون سؤال في سؤال آخر.
4. أعد مصفوفة JSON تحتوي على 5 نصوص فقط.`;

  const systemInstruction =
    lang === 'EN'
      ? 'You are an academic curriculum advisor for Egyptian 2nd Baccalaureate English studies. Output valid JSON strictly in formal academic English.'
      : lang === 'FR'
        ? 'Vous êtes un conseiller académique pour le programme de français du 2e Baccalauréat égyptien. Produisez un JSON valide strictement en français académique.'
        : 'أنت مستشار أكاديمي متخصص في مناهج الصف الثاني بكالوريا بجمهورية مصر العربية. تخرج JSON مطابقاً للمخطط المطلوب فقط باللغة العربية.';

  const response = await generateWithResilience(ai, {
    contents: prompt,
    systemInstruction,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        questions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of 5 distinct research questions.',
        },
      },
      required: ['questions'],
    },
  });

  const parsed = parseJsonSafely<{ questions?: string[] }>(
    response.text,
    'تعذر توليد اقتراحات الأسئلة الخمسة من الذكاء الاصطناعي.'
  );

  const list = Array.isArray(parsed.questions)
    ? parsed.questions
        .map((q) => (typeof q === 'string' ? q.trim() : ''))
        .filter(Boolean)
        .slice(0, settings.QUESTIONS_COUNT)
    : [];

  if (list.length !== settings.QUESTIONS_COUNT) {
    throw new Error('لم تُرجع الخدمة خمسة أسئلة مكتملة، يرجى المحاولة مرة أخرى.');
  }
  return list;
}

/**
 * يقترح عناوين أبحاث وأسئلة الـ 4 مواد دفعة واحدة لباكدج ثانية بكالوريا
 * بلغة كل مادة (عربي للعربي والتاريخ، إنجليزي للإنجليزي، فرنسي للفرنساوي، وعربي لبقية المواد التخصصية).
 */
export async function suggestPackageTopicsAndQuestions(
  trackLabel: string,
  fourthSubject: string
): Promise<SuggestedPackageItem[]> {
  const ai = getAiClient();
  const subjects = [
    ...settings.PACKAGE_MANDATORY_SUBJECTS,
    fourthSubject.trim(),
  ];
  const fourthLang = detectResearchLanguage(fourthSubject);

  const fourthLangRule =
    fourthLang === 'FR'
      ? `4. "${fourthSubject}" -> MUST write the researchTitle and all 5 questions in formal academic **French** (Français).`
      : fourthLang === 'EN'
        ? `4. "${fourthSubject}" -> MUST write the researchTitle and all 5 questions in formal academic **English**.`
        : `4. "${fourthSubject}" -> MUST write the researchTitle and all 5 questions in formal academic **Arabic** (العربية الفصحى) suitable for "${trackLabel}".`;

  const prompt = `You are an Egyptian 2nd Baccalaureate (الصف الثاني بكالوريا) curriculum advisor.
Student Track: ${trackLabel}
Subjects in this 4-subject package:
1. "اللغة العربية" -> MUST write the researchTitle and all 5 questions in formal academic **Arabic**.
2. "اللغة الإنجليزية" -> MUST write the researchTitle and all 5 questions in formal academic **English**.
3. "التاريخ" -> MUST write the researchTitle and all 5 questions in formal academic **Arabic**.
${fourthLangRule}

For EACH of the 4 subjects above (in the exact same order), propose:
- A compelling, curriculum-aligned 2nd Baccalaureate researchTitle
- Exactly 5 distinct, non-overlapping academic questions tied to that title.

Return JSON with an array "items" of length 4.`;

  const response = await generateWithResilience(ai, {
    contents: prompt,
    systemInstruction:
      'You design Egyptian 2nd Baccalaureate academic research titles and 5 structured questions per subject, strictly respecting each subject language (Arabic, English, or French).',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              subject: { type: Type.STRING },
              researchTitle: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['subject', 'researchTitle', 'questions'],
          },
        },
      },
      required: ['items'],
    },
  });

  const parsed = parseJsonSafely<{ items?: SuggestedPackageItem[] }>(
    response.text,
    'تعذر اقتراح عناوين وأسئلة الباكدج من الذكاء الاصطناعي.'
  );

  if (!Array.isArray(parsed.items) || parsed.items.length < 4) {
    throw new Error('لم تُرجع الخدمة بيانات المواد الأربع مكتملة.');
  }

  return subjects.map((subj, idx) => {
    const candidate = parsed.items?.[idx];
    const qs = Array.isArray(candidate?.questions)
      ? candidate.questions
          .map((q) => (typeof q === 'string' ? q.trim() : ''))
          .filter(Boolean)
          .slice(0, settings.QUESTIONS_COUNT)
      : [];
    return {
      subject: subj,
      researchTitle: (candidate?.researchTitle || '').trim(),
      questions: qs.length === 5 ? qs : ['', '', '', '', ''],
    };
  });
}

function getAssignedStudentLabel(
  questionNumber: number,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string {
  if (input.participationMode === 'INDIVIDUAL') {
    const primary = input.participants[0]?.name || input.studentName;
    if (lang === 'EN') return `Prepared by: ${primary} (Individual Research)`;
    if (lang === 'FR') return `Préparé par : ${primary} (Recherche individuelle)`;
    return `إعداد الطالب: ${primary} (بحث فردي)`;
  }

  const assigned = input.participants.filter((p) =>
    p.questionNumbers.includes(questionNumber)
  );
  if (assigned.length === 0) {
    if (lang === 'EN') return `Prepared by Research Team (${input.studentName})`;
    if (lang === 'FR') return `Préparé par l'équipe (${input.studentName})`;
    return `إعداد فريق البحث (${input.studentName})`;
  }
  const namesEn = assigned.map((p) => p.name).join(', ');
  const namesAr = assigned.map((p) => p.name).join('، ');
  if (lang === 'EN') return `Assigned Student: ${namesEn}`;
  if (lang === 'FR') return `Étudiant(s) responsable(s) : ${namesEn}`;
  return `الطالب المسؤول عن هذا المبحث: ${namesAr}`;
}

function countMabhathWords(m: Omit<GeneratedMabhath, 'wordCount'>): number {
  const parts: string[] = [m.mabhathTitle, m.introNote, m.keyTakeaway];
  for (const sub of m.subsections) {
    parts.push(sub.label, sub.heading, ...sub.paragraphs);
  }
  return countArabicWords(parts.join(' '));
}

const MABHATH_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhathTitle: { type: Type.STRING },
    introNote: { type: Type.STRING },
    subsections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          heading: { type: Type.STRING },
          paragraphs: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['label', 'heading', 'paragraphs'],
      },
    },
    keyTakeaway: { type: Type.STRING },
  },
  required: ['mabhathTitle', 'introNote', 'subsections', 'keyTakeaway'],
};

interface RawMabhath {
  mabhathTitle: string;
  introNote: string;
  subsections: MabhathSubsection[];
  keyTakeaway: string;
}

function normalizeMabhath(
  raw: RawMabhath | undefined,
  questionNumber: number,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): GeneratedMabhath {
  const arabicOrdinals = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];
  const ordinal = arabicOrdinals[questionNumber - 1] || `${questionNumber}`;
  const defaultTitle =
    lang === 'EN'
      ? `Section ${questionNumber}: Answer to Research Question ${questionNumber}`
      : lang === 'FR'
        ? `Section ${questionNumber} : Réponse à la question ${questionNumber}`
        : `المبحث ${ordinal}: إجابة السؤال ${ordinal}`;

  const result: GeneratedMabhath = {
    questionNumber,
    questionText: input.questions[questionNumber - 1],
    assignedStudentLabel: getAssignedStudentLabel(questionNumber, input, lang),
    mabhathTitle: raw?.mabhathTitle || defaultTitle,
    introNote: raw?.introNote || '',
    subsections: (raw?.subsections || []).slice(0, 4),
    keyTakeaway: raw?.keyTakeaway || '',
    wordCount: 0,
  };
  result.wordCount = countMabhathWords(result);
  return result;
}

function buildMabhathInstructions(
  questionNumber: number,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string {
  const questionText = input.questions[questionNumber - 1];
  const assignedLabel = getAssignedStudentLabel(questionNumber, input, lang);

  if (lang === 'EN') {
    return `**Section ${questionNumber} (Question ${questionNumber}):** "${questionText}"
- ${assignedLabel}
- Strict word target for this section alone: **820 to 940 formal academic English words** without abbreviation.
- Structure into exactly **4 subsections** labeled ("First", "Second", "Third", "Fourth"):
  - First: Conceptual & theoretical framing tied to the English Baccalaureate curriculum.
  - Second: In-depth linguistic, analytical, or socio-educational factors.
  - Third: Practical applications, concrete Egyptian/global case examples, and textual evidence.
  - Fourth: Critical evaluation, challenges, and constructive outlook.
- Write 3 to 4 rich, well-developed paragraphs (60–85 words each) inside every subsection, plus "introNote" and a concise 45–60 word "keyTakeaway".`;
  }

  if (lang === 'FR') {
    return `**Section ${questionNumber} (Question ${questionNumber}) :** "${questionText}"
- ${assignedLabel}
- Objectif strict pour cette section seule : **820 à 940 mots en français académique soutenu** sans abréviation.
- Structurer en exactement **4 sous-sections** intitulées ("Premièrement", "Deuxièmement", "Troisièmement", "Quatrièmement") :
  - Premièrement : Cadre conceptuel et théorique lié au programme de français du 2e Baccalauréat.
  - Deuxièmement : Analyse linguistique, culturelle et méthodologique approfondie.
  - Troisièmement : Applications pratiques, exemples concrets en Égypte et dans l'espace francophone.
  - Quatrièmement : Évaluation critique, défis et perspectives d'amélioration.
- Rédiger 3 à 4 paragraphes détaillés (60–85 mots chacun) dans chaque sous-section, plus une "introNote" et une "keyTakeaway" de 45–60 mots.`;
  }

  const arabicOrdinals = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];
  const ordinal = arabicOrdinals[questionNumber - 1] || `${questionNumber}`;

  return `**المبحث ${ordinal} (السؤال ${questionNumber}):** "${questionText}"
- ${assignedLabel}
- الطول المطلوب لهذا المبحث وحده: **820 إلى 940 كلمة عربية فصيحة** دون اختصار.
- 4 محاور فرعية (أولاً: التأصيل المفاهيمي والمنهجي، ثانياً: التحليل العلمي والعوامل، ثالثاً: نماذج وتطبيقات عملية مصرية، رابعاً: التقييم النقدي والتحديات)، وكل محور يحتوي 3 إلى 4 فقرات أكاديمية مفصلة (كل فقرة 60–85 كلمة).`;
}

async function expandMabhathSection(
  ai: GoogleGenAI,
  input: ResearchGenerationInput,
  existing: GeneratedMabhath,
  targetWords: number,
  lang: ResearchLanguage
): Promise<GeneratedMabhath> {
  const needed = Math.max(240, targetWords - existing.wordCount);

  const prompt =
    lang === 'EN'
      ? `The following research section is for subject "${input.subject}" and research title "${input.researchTitle}", answering Question ${existing.questionNumber}: "${existing.questionText}".
Its current word count is ${existing.wordCount} words, which is below the academic target of ${targetWords} words.

Current content:
${JSON.stringify({
  mabhathTitle: existing.mabhathTitle,
  introNote: existing.introNote,
  subsections: existing.subsections,
  keyTakeaway: existing.keyTakeaway,
})}

Task: Expand and deepen each of the 4 subsections (First, Second, Third, Fourth) in formal academic English by adding rich analytical paragraphs, Egyptian and international examples, and detailed academic explanations so the section grows by at least ${needed} words to reach ~${targetWords} words, preserving the exact JSON schema.`
      : lang === 'FR'
        ? `La section suivante concerne la matière "${input.subject}" et le titre "${input.researchTitle}", en réponse à la question ${existing.questionNumber} : "${existing.questionText}".
Son nombre de mots actuel est de ${existing.wordCount} mots, inférieur à l'objectif académique de ${targetWords} mots.

Contenu actuel :
${JSON.stringify({
  mabhathTitle: existing.mabhathTitle,
  introNote: existing.introNote,
  subsections: existing.subsections,
  keyTakeaway: existing.keyTakeaway,
})}

Tâche : Développez et approfondissez chacune des 4 sous-sections (Premièrement, Deuxièmement, Troisièmement, Quatrièmement) en français académique soutenu en ajoutant des paragraphes analytiques et des exemples concrets pour atteindre environ ${targetWords} mots (+${needed} mots), tout en conservant le schéma JSON exact.`
        : `المبحث التالي خاص بمادة "${input.subject}" وعنوان البحث "${input.researchTitle}" ويجيب عن السؤال: "${existing.questionText}".
عدد كلماته الحالي ${existing.wordCount} كلمة، وهو أقل من الحد الأكاديمي المطلوب (${targetWords} كلمة).

المحتوى الحالي:
${JSON.stringify({
  mabhathTitle: existing.mabhathTitle,
  introNote: existing.introNote,
  subsections: existing.subsections,
  keyTakeaway: existing.keyTakeaway,
})}

المطلوب: قم بتوسيع وتعميق كل محور من المحاور الأربعة (أولاً، ثانياً، ثالثاً، رابعاً) باللغة العربية الفصحى بإضافة فقرات تحليلية جديدة وأمثلة تطبيقية مصرية وعلمية دقيقة بحيث يزداد المحتوى بنحو ${needed} كلمة إضافية ليصبح الإجمالي حوالي ${targetWords} كلمة، مع الحفاظ على نفس البنية JSON.`;

  const systemInstruction =
    lang === 'EN'
      ? 'You are an academic editor specializing in enriching English Baccalaureate research papers with deep analysis and concrete examples in formal academic English.'
      : lang === 'FR'
        ? 'Vous êtes un éditeur académique spécialisé dans l’enrichissement des recherches du Baccalauréat en français académique soutenu.'
        : 'أنت محرر أكاديمي متخصص في إثراء الأبحاث العلمية المدرسية بالتحليل العميق والشواهد التطبيقية باللغة العربية الفصحى.';

  const response = await generateWithResilience(ai, {
    contents: prompt,
    systemInstruction,
    responseSchema: MABHATH_SCHEMA,
  });

  const expanded = parseJsonSafely<RawMabhath>(
    response.text,
    'تعذر توسيع المبحث البحثي.'
  );

  const updated = normalizeMabhath(
    expanded,
    existing.questionNumber,
    input,
    lang
  );
  return updated.wordCount >= existing.wordCount ? updated : existing;
}

/**
 * خط أنابيب من 3 طلبات رئيسية مركّزة:
 * يكتب بالإنجليزية للإنجليزية، وبالفرنسية للفرنسية، وبالعربية الفصحى لباقي المواد.
 */
export async function generateFullResearchPaper(
  input: ResearchGenerationInput
): Promise<GeneratedResearchPaper> {
  const ai = getAiClient();
  const lang = detectResearchLanguage(input.subject);

  if (lang === 'EN') {
    return generateEnglishResearchPaper(ai, input);
  }
  if (lang === 'FR') {
    return generateFrenchResearchPaper(ai, input);
  }
  return generateArabicResearchPaper(ai, input);
}

async function generateEnglishResearchPaper(
  ai: GoogleGenAI,
  input: ResearchGenerationInput
): Promise<GeneratedResearchPaper> {
  const teamDesc =
    input.participationMode === 'INDIVIDUAL'
      ? `Individual research prepared by student: ${input.participants[0]?.name || input.studentName}`
      : `Group research prepared by ${input.participants.length} students: ${input.participants
          .map((p) => `${p.name} (Questions: ${p.questionNumbers.join(', ')})`)
          .join(' | ')}`;

  const baseHeader = `Research Metadata (2nd Baccalaureate Egypt — "${settings.PLATFORM_NAME}" Platform):
- Subject: ${input.subject}
- Research Title: ${input.researchTitle}
- School: ${input.schoolName} | Educational Administration: ${input.educationalAdmin}
- Participation Mode: ${teamDesc}
- CRITICAL LANGUAGE RULE: Every single title, heading, subsection label, paragraph, finding, recommendation, and reference MUST be written in **formal academic English**.`;

  const batch1Prompt = `${baseHeader}

The 5 Research Questions:
${input.questions.map((q, idx) => `${idx + 1}. ${q}`).join('\n')}

Required in this batch (~2,100 English words total):
1) **introduction**: 400–450 words covering academic background, significance of the topic for Egyptian 2nd Baccalaureate students, overview of the 5-section structure, 4 clear research objectives, and research methodology note.
2) ${buildMabhathInstructions(1, input, 'EN')}
3) ${buildMabhathInstructions(2, input, 'EN')}`;

  const batch1Response = await generateWithResilience(ai, {
    contents: batch1Prompt,
    systemInstruction:
      'You are an Egyptian 2nd Baccalaureate English professor and academic researcher. Write thoroughly in formal academic English, meeting the full word count without summarizing or cutting corners.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        introduction: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
            methodologyNote: { type: Type.STRING },
          },
          required: ['title', 'paragraphs', 'objectives', 'methodologyNote'],
        },
        mabhath1: MABHATH_SCHEMA,
        mabhath2: MABHATH_SCHEMA,
      },
      required: ['introduction', 'mabhath1', 'mabhath2'],
    },
  });

  const batch1 = parseJsonSafely<{
    introduction: {
      title: string;
      paragraphs: string[];
      objectives: string[];
      methodologyNote: string;
    };
    mabhath1: RawMabhath;
    mabhath2: RawMabhath;
  }>(batch1Response.text, 'فشل توليد المقدمة والمبحثين الأول والثاني باللغة الإنجليزية.');

  const introduction: GeneratedResearchPaper['introduction'] = {
    title: batch1.introduction?.title || 'Introduction & Research Methodology',
    paragraphs: batch1.introduction?.paragraphs || [],
    objectives: batch1.introduction?.objectives || [],
    methodologyNote: batch1.introduction?.methodologyNote || '',
    wordCount: countArabicWords(
      [
        batch1.introduction?.title || '',
        ...(batch1.introduction?.paragraphs || []),
        ...(batch1.introduction?.objectives || []),
        batch1.introduction?.methodologyNote || '',
      ].join(' ')
    ),
  };

  const mabhath1 = normalizeMabhath(batch1.mabhath1, 1, input, 'EN');
  const mabhath2 = normalizeMabhath(batch1.mabhath2, 2, input, 'EN');

  const batch2Prompt = `${baseHeader}

Write Sections 3 and 4 independently without repeating material covered in Sections 1 and 2:
${buildMabhathInstructions(3, input, 'EN')}

${buildMabhathInstructions(4, input, 'EN')}

Ensure full academic depth (820–940 English words per section = ~1,750 words in this batch).`;

  const batch2Response = await generateWithResilience(ai, {
    contents: batch2Prompt,
    systemInstruction:
      'You are an Egyptian 2nd Baccalaureate English professor. Write two comprehensive, independent research sections in formal academic English meeting the full word-count requirements.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath3: MABHATH_SCHEMA,
        mabhath4: MABHATH_SCHEMA,
      },
      required: ['mabhath3', 'mabhath4'],
    },
  });

  const batch2 = parseJsonSafely<{
    mabhath3: RawMabhath;
    mabhath4: RawMabhath;
  }>(batch2Response.text, 'فشل توليد المبحثين الثالث والرابع باللغة الإنجليزية.');

  const mabhath3 = normalizeMabhath(batch2.mabhath3, 3, input, 'EN');
  const mabhath4 = normalizeMabhath(batch2.mabhath4, 4, input, 'EN');

  const batch3Prompt = `${baseHeader}

Brief summary of Sections 1–4:
- Q1: ${mabhath1.keyTakeaway}
- Q2: ${mabhath2.keyTakeaway}
- Q3: ${mabhath3.keyTakeaway}
- Q4: ${mabhath4.keyTakeaway}

Required in this batch (all in formal academic English):
1) ${buildMabhathInstructions(5, input, 'EN')}
2) **conclusion**: 420–480 words including 3–4 concluding paragraphs synthesizing all 5 questions, 5 key findings (one per question), and 4 actionable recommendations for Egyptian Baccalaureate students and educators.
3) **references**: 8 to 10 credible English academic references (Egyptian Ministry of Education English textbooks, Egyptian Knowledge Bank EKB, Oxford/Cambridge/academic publications relevant to the topic).`;

  const batch3Response = await generateWithResilience(ai, {
    contents: batch3Prompt,
    systemInstruction:
      'You are an Egyptian 2nd Baccalaureate English professor authoring Section 5, Conclusion, and References in formal academic English.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath5: MABHATH_SCHEMA,
        conclusion: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            keyFindings: { type: Type.ARRAY, items: { type: Type.STRING } },
            recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['title', 'paragraphs', 'keyFindings', 'recommendations'],
        },
        references: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              authorOrSource: { type: Type.STRING },
              details: { type: Type.STRING },
            },
            required: ['title', 'authorOrSource', 'details'],
          },
        },
      },
      required: ['mabhath5', 'conclusion', 'references'],
    },
  });

  const batch3 = parseJsonSafely<{
    mabhath5: RawMabhath;
    conclusion: {
      title: string;
      paragraphs: string[];
      keyFindings: string[];
      recommendations: string[];
    };
    references: GeneratedReference[];
  }>(batch3Response.text, 'فشل توليد المبحث الخامس والخاتمة باللغة الإنجليزية.');

  const mabhath5 = normalizeMabhath(batch3.mabhath5, 5, input, 'EN');
  const mabāhith = [mabhath1, mabhath2, mabhath3, mabhath4, mabhath5];

  const conclusion: GeneratedResearchPaper['conclusion'] = {
    title: batch3.conclusion?.title || 'Conclusion, Key Findings & Recommendations',
    paragraphs: batch3.conclusion?.paragraphs || [],
    keyFindings: batch3.conclusion?.keyFindings || [],
    recommendations: batch3.conclusion?.recommendations || [],
    wordCount: countArabicWords(
      [
        batch3.conclusion?.title || '',
        ...(batch3.conclusion?.paragraphs || []),
        ...(batch3.conclusion?.keyFindings || []),
        ...(batch3.conclusion?.recommendations || []),
        ...(batch3.references || []).map(
          (r) => `${r.title} ${r.authorOrSource} ${r.details}`
        ),
      ].join(' ')
    ),
  };

  let totalWordCount =
    introduction.wordCount +
    mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
    conclusion.wordCount;

  if (totalWordCount < settings.MIN_TARGET_WORDS - 150) {
    let shortestIdx = 0;
    for (let i = 1; i < mabāhith.length; i += 1) {
      if (mabāhith[i].wordCount < mabāhith[shortestIdx].wordCount) {
        shortestIdx = i;
      }
    }
    const deficit = Math.min(
      550,
      Math.max(260, settings.MIN_TARGET_WORDS - totalWordCount)
    );
    mabāhith[shortestIdx] = await expandMabhathSection(
      ai,
      input,
      mabāhith[shortestIdx],
      mabāhith[shortestIdx].wordCount + deficit,
      'EN'
    );
    totalWordCount =
      introduction.wordCount +
      mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
      conclusion.wordCount;
  }

  return {
    introduction,
    mabāhith,
    conclusion,
    references: batch3.references || [],
    totalWordCount,
  };
}

async function generateFrenchResearchPaper(
  ai: GoogleGenAI,
  input: ResearchGenerationInput
): Promise<GeneratedResearchPaper> {
  const teamDesc =
    input.participationMode === 'INDIVIDUAL'
      ? `Recherche individuelle préparée par : ${input.participants[0]?.name || input.studentName}`
      : `Recherche collective préparée par ${input.participants.length} étudiants : ${input.participants
          .map((p) => `${p.name} (Questions : ${p.questionNumbers.join(', ')})`)
          .join(' | ')}`;

  const baseHeader = `Métadonnées de la recherche (2e Baccalauréat Égypte — Plateforme "${settings.PLATFORM_NAME}") :
- Matière : ${input.subject}
- Titre de la recherche : ${input.researchTitle}
- Établissement : ${input.schoolName} | Administration scolaire : ${input.educationalAdmin}
- Mode de participation : ${teamDesc}
- RÈGLE LINGUISTIQUE STRICTE : Tous les titres, sous-titres, paragraphes, synthèses, résultats, recommandations et références doivent être rédigés intégralement en **français académique soutenu**.`;

  const batch1Prompt = `${baseHeader}

Les 5 questions de recherche :
${input.questions.map((q, idx) => `${idx + 1}. ${q}`).join('\n')}

Contenu demandé dans ce lot (~2 100 mots français au total) :
1) **introduction** : 400–450 mots couvrant le contexte académique, l'importance du sujet pour le 2e Baccalauréat égyptien, la structure en 5 sections, 4 objectifs clairs et la note méthodologique.
2) ${buildMabhathInstructions(1, input, 'FR')}
3) ${buildMabhathInstructions(2, input, 'FR')}`;

  const batch1Response = await generateWithResilience(ai, {
    contents: batch1Prompt,
    systemInstruction:
      'Vous êtes professeur de français au 2e Baccalauréat égyptien. Rédigez un travail académique approfondi en français soutenu en respectant strictement la longueur demandée sans résumer.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        introduction: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
            methodologyNote: { type: Type.STRING },
          },
          required: ['title', 'paragraphs', 'objectives', 'methodologyNote'],
        },
        mabhath1: MABHATH_SCHEMA,
        mabhath2: MABHATH_SCHEMA,
      },
      required: ['introduction', 'mabhath1', 'mabhath2'],
    },
  });

  const batch1 = parseJsonSafely<{
    introduction: {
      title: string;
      paragraphs: string[];
      objectives: string[];
      methodologyNote: string;
    };
    mabhath1: RawMabhath;
    mabhath2: RawMabhath;
  }>(batch1Response.text, 'فشل توليد المقدمة والمبحثين الأول والثاني باللغة الفرنسية.');

  const introduction: GeneratedResearchPaper['introduction'] = {
    title: batch1.introduction?.title || 'Introduction et méthodologie de la recherche',
    paragraphs: batch1.introduction?.paragraphs || [],
    objectives: batch1.introduction?.objectives || [],
    methodologyNote: batch1.introduction?.methodologyNote || '',
    wordCount: countArabicWords(
      [
        batch1.introduction?.title || '',
        ...(batch1.introduction?.paragraphs || []),
        ...(batch1.introduction?.objectives || []),
        batch1.introduction?.methodologyNote || '',
      ].join(' ')
    ),
  };

  const mabhath1 = normalizeMabhath(batch1.mabhath1, 1, input, 'FR');
  const mabhath2 = normalizeMabhath(batch1.mabhath2, 2, input, 'FR');

  const batch2Prompt = `${baseHeader}

Rédigez les sections 3 et 4 de manière indépendante sans répéter les points abordés dans les sections 1 et 2 :
${buildMabhathInstructions(3, input, 'FR')}

${buildMabhathInstructions(4, input, 'FR')}

Assurez une profondeur académique complète (820–940 mots français par section = ~1 750 mots dans ce lot).`;

  const batch2Response = await generateWithResilience(ai, {
    contents: batch2Prompt,
    systemInstruction:
      'Vous êtes professeur de français au 2e Baccalauréat égyptien. Rédigez deux sections indépendantes et détaillées en français académique soutenu.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath3: MABHATH_SCHEMA,
        mabhath4: MABHATH_SCHEMA,
      },
      required: ['mabhath3', 'mabhath4'],
    },
  });

  const batch2 = parseJsonSafely<{
    mabhath3: RawMabhath;
    mabhath4: RawMabhath;
  }>(batch2Response.text, 'فشل توليد المبحثين الثالث والرابع باللغة الفرنسية.');

  const mabhath3 = normalizeMabhath(batch2.mabhath3, 3, input, 'FR');
  const mabhath4 = normalizeMabhath(batch2.mabhath4, 4, input, 'FR');

  const batch3Prompt = `${baseHeader}

Résumé bref des sections 1–4 :
- Q1 : ${mabhath1.keyTakeaway}
- Q2 : ${mabhath2.keyTakeaway}
- Q3 : ${mabhath3.keyTakeaway}
- Q4 : ${mabhath4.keyTakeaway}

Contenu demandé dans ce lot (entièrement en français académique) :
1) ${buildMabhathInstructions(5, input, 'FR')}
2) **conclusion** : 420–480 mots comprenant 3–4 paragraphes de synthèse, 5 résultats clés (un par question) et 4 recommandations pratiques pour les élèves et enseignants égyptiens.
3) **references** : 8 à 10 références académiques fiables en français (manuels scolaires du Ministère égyptien de l'Éducation, Banque de Connaissance Égyptienne EKB, ouvrages de référence francophones).`;

  const batch3Response = await generateWithResilience(ai, {
    contents: batch3Prompt,
    systemInstruction:
      'Vous êtes professeur de français au 2e Baccalauréat égyptien rédigeant la section 5, la conclusion et les références bibliographiques en français académique.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath5: MABHATH_SCHEMA,
        conclusion: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            keyFindings: { type: Type.ARRAY, items: { type: Type.STRING } },
            recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['title', 'paragraphs', 'keyFindings', 'recommendations'],
        },
        references: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              authorOrSource: { type: Type.STRING },
              details: { type: Type.STRING },
            },
            required: ['title', 'authorOrSource', 'details'],
          },
        },
      },
      required: ['mabhath5', 'conclusion', 'references'],
    },
  });

  const batch3 = parseJsonSafely<{
    mabhath5: RawMabhath;
    conclusion: {
      title: string;
      paragraphs: string[];
      keyFindings: string[];
      recommendations: string[];
    };
    references: GeneratedReference[];
  }>(batch3Response.text, 'فشل توليد المبحث الخامس والخاتمة باللغة الفرنسية.');

  const mabhath5 = normalizeMabhath(batch3.mabhath5, 5, input, 'FR');
  const mabāhith = [mabhath1, mabhath2, mabhath3, mabhath4, mabhath5];

  const conclusion: GeneratedResearchPaper['conclusion'] = {
    title: batch3.conclusion?.title || 'Conclusion, résultats et recommandations',
    paragraphs: batch3.conclusion?.paragraphs || [],
    keyFindings: batch3.conclusion?.keyFindings || [],
    recommendations: batch3.conclusion?.recommendations || [],
    wordCount: countArabicWords(
      [
        batch3.conclusion?.title || '',
        ...(batch3.conclusion?.paragraphs || []),
        ...(batch3.conclusion?.keyFindings || []),
        ...(batch3.conclusion?.recommendations || []),
        ...(batch3.references || []).map(
          (r) => `${r.title} ${r.authorOrSource} ${r.details}`
        ),
      ].join(' ')
    ),
  };

  let totalWordCount =
    introduction.wordCount +
    mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
    conclusion.wordCount;

  if (totalWordCount < settings.MIN_TARGET_WORDS - 150) {
    let shortestIdx = 0;
    for (let i = 1; i < mabāhith.length; i += 1) {
      if (mabāhith[i].wordCount < mabāhith[shortestIdx].wordCount) {
        shortestIdx = i;
      }
    }
    const deficit = Math.min(
      550,
      Math.max(260, settings.MIN_TARGET_WORDS - totalWordCount)
    );
    mabāhith[shortestIdx] = await expandMabhathSection(
      ai,
      input,
      mabāhith[shortestIdx],
      mabāhith[shortestIdx].wordCount + deficit,
      'FR'
    );
    totalWordCount =
      introduction.wordCount +
      mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
      conclusion.wordCount;
  }

  return {
    introduction,
    mabāhith,
    conclusion,
    references: batch3.references || [],
    totalWordCount,
  };
}

async function generateArabicResearchPaper(
  ai: GoogleGenAI,
  input: ResearchGenerationInput
): Promise<GeneratedResearchPaper> {
  const teamDesc =
    input.participationMode === 'INDIVIDUAL'
      ? `بحث فردي أعده الطالب: ${input.participants[0]?.name || input.studentName}`
      : `بحث جماعي أعده فريق مكون من ${input.participants.length} طلاب: ${input.participants
          .map((p) => `${p.name} (الأسئلة: ${p.questionNumbers.join('، ')})`)
          .join(' | ')}`;

  const baseHeader = `بيانات البحث (الصف الثاني بكالوريا — منصة «${settings.PLATFORM_NAME}»):
- المادة الدراسية: ${input.subject}
- عنوان البحث: ${input.researchTitle}
- المدرسة: ${input.schoolName} | الإدارة التعليمية: ${input.educationalAdmin}
- نظام المشاركة: ${teamDesc}
- جميع النصوص والعناوين والفقرات يجب أن تُكتب باللغة العربية الفصحى الرصينة.`;

  const batch1Prompt = `${baseHeader}

الأسئلة الخمسة الكاملة للبحث:
${input.questions.map((q, idx) => `${idx + 1}. ${q}`).join('\n')}

المطلوب في هذه الدفعة (إجمالي مستهدف ~2,100 كلمة عربية):
1) **المقدمة (introduction):** 400–450 كلمة تشمل التمهيد العلمي، إشكالية البحث وأهميته، خطة تقسيم البحث إلى 5 مباحث مستقلة، 4 أهداف رئيسية، ومنهجية البحث.
2) ${buildMabhathInstructions(1, input, 'AR')}
3) ${buildMabhathInstructions(2, input, 'AR')}`;

  const batch1Response = await generateWithResilience(ai, {
    contents: batch1Prompt,
    systemInstruction:
      'أنت أستاذ أكاديمي مصري متخصص في مناهج الصف الثاني بكالوريا. اكتب باللغة العربية الفصحى بحثاً موسّعاً ومفصلاً يلتزم بعدد الكلمات المطلوب لكل قسم دون اختصار.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        introduction: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
            methodologyNote: { type: Type.STRING },
          },
          required: ['title', 'paragraphs', 'objectives', 'methodologyNote'],
        },
        mabhath1: MABHATH_SCHEMA,
        mabhath2: MABHATH_SCHEMA,
      },
      required: ['introduction', 'mabhath1', 'mabhath2'],
    },
  });

  const batch1 = parseJsonSafely<{
    introduction: {
      title: string;
      paragraphs: string[];
      objectives: string[];
      methodologyNote: string;
    };
    mabhath1: RawMabhath;
    mabhath2: RawMabhath;
  }>(batch1Response.text, 'فشل توليد المقدمة والمبحثين الأول والثاني.');

  const introduction: GeneratedResearchPaper['introduction'] = {
    title: batch1.introduction?.title || 'مقدمة البحث',
    paragraphs: batch1.introduction?.paragraphs || [],
    objectives: batch1.introduction?.objectives || [],
    methodologyNote: batch1.introduction?.methodologyNote || '',
    wordCount: countArabicWords(
      [
        batch1.introduction?.title || '',
        ...(batch1.introduction?.paragraphs || []),
        ...(batch1.introduction?.objectives || []),
        batch1.introduction?.methodologyNote || '',
      ].join(' ')
    ),
  };

  const mabhath1 = normalizeMabhath(batch1.mabhath1, 1, input, 'AR');
  const mabhath2 = normalizeMabhath(batch1.mabhath2, 2, input, 'AR');

  const batch2Prompt = `${baseHeader}

الأسئلة المخصصة لهذه الدفعة (مع مراعاة عدم تكرار ما نوقش في السؤالين 1 و2):
${buildMabhathInstructions(3, input, 'AR')}

${buildMabhathInstructions(4, input, 'AR')}

احرص على استيفاء الطول الكامل (820–940 كلمة لكل مبحث من المبحثين = ~1,750 كلمة لهذه الدفعة).`;

  const batch2Response = await generateWithResilience(ai, {
    contents: batch2Prompt,
    systemInstruction:
      'أنت أستاذ أكاديمي مصري متخصص في مناهج الصف الثاني بكالوريا. اكتب مبحثين مستقلين متعمقين باللغة العربية الفصحى مع التزام كامل بالطول الأكاديمي المطلوب.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath3: MABHATH_SCHEMA,
        mabhath4: MABHATH_SCHEMA,
      },
      required: ['mabhath3', 'mabhath4'],
    },
  });

  const batch2 = parseJsonSafely<{
    mabhath3: RawMabhath;
    mabhath4: RawMabhath;
  }>(batch2Response.text, 'فشل توليد المبحثين الثالث والرابع.');

  const mabhath3 = normalizeMabhath(batch2.mabhath3, 3, input, 'AR');
  const mabhath4 = normalizeMabhath(batch2.mabhath4, 4, input, 'AR');

  const batch3Prompt = `${baseHeader}

ملخص ما تم تناوله في المباحث 1–4:
- س1: ${mabhath1.keyTakeaway}
- س2: ${mabhath2.keyTakeaway}
- س3: ${mabhath3.keyTakeaway}
- س4: ${mabhath4.keyTakeaway}

المطلوب في هذه الدفعة:
1) ${buildMabhathInstructions(5, input, 'AR')}
2) **الخاتمة والنتائج والتوصيات (conclusion):** حوالي 420–480 كلمة تشمل 3–4 فقرات ختامية تربط الأسئلة الخمسة، و5 نتائج رئيسية (نتيجة لكل سؤال)، و4 توصيات عملية.
3) **المراجع والمصادر (references):** من 8 إلى 10 مراجع عربية ومصرية موثوقة مناسبة لمادة ${input.subject} (مثل كتب وزارة التربية والتعليم المصرية وبنك المعرفة المصري ومراجع علمية متخصصة).`;

  const batch3Response = await generateWithResilience(ai, {
    contents: batch3Prompt,
    systemInstruction:
      'أنت أستاذ أكاديمي مصري تعد المبحث الخامس والخاتمة والمراجع العلمية لبحث الصف الثاني بكالوريا باللغة العربية الفصحى.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mabhath5: MABHATH_SCHEMA,
        conclusion: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            keyFindings: { type: Type.ARRAY, items: { type: Type.STRING } },
            recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          required: ['title', 'paragraphs', 'keyFindings', 'recommendations'],
        },
        references: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              authorOrSource: { type: Type.STRING },
              details: { type: Type.STRING },
            },
            required: ['title', 'authorOrSource', 'details'],
          },
        },
      },
      required: ['mabhath5', 'conclusion', 'references'],
    },
  });

  const batch3 = parseJsonSafely<{
    mabhath5: RawMabhath;
    conclusion: {
      title: string;
      paragraphs: string[];
      keyFindings: string[];
      recommendations: string[];
    };
    references: GeneratedReference[];
  }>(batch3Response.text, 'فشل توليد المبحث الخامس والخاتمة والمراجع.');

  const mabhath5 = normalizeMabhath(batch3.mabhath5, 5, input, 'AR');
  const mabāhith = [mabhath1, mabhath2, mabhath3, mabhath4, mabhath5];

  const conclusion: GeneratedResearchPaper['conclusion'] = {
    title: batch3.conclusion?.title || 'الخاتمة والنتائج والتوصيات',
    paragraphs: batch3.conclusion?.paragraphs || [],
    keyFindings: batch3.conclusion?.keyFindings || [],
    recommendations: batch3.conclusion?.recommendations || [],
    wordCount: countArabicWords(
      [
        batch3.conclusion?.title || '',
        ...(batch3.conclusion?.paragraphs || []),
        ...(batch3.conclusion?.keyFindings || []),
        ...(batch3.conclusion?.recommendations || []),
        ...(batch3.references || []).map(
          (r) => `${r.title} ${r.authorOrSource} ${r.details}`
        ),
      ].join(' ')
    ),
  };

  let totalWordCount =
    introduction.wordCount +
    mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
    conclusion.wordCount;

  if (totalWordCount < settings.MIN_TARGET_WORDS - 150) {
    let shortestIdx = 0;
    for (let i = 1; i < mabāhith.length; i += 1) {
      if (mabāhith[i].wordCount < mabāhith[shortestIdx].wordCount) {
        shortestIdx = i;
      }
    }
    const deficit = Math.min(
      550,
      Math.max(260, settings.MIN_TARGET_WORDS - totalWordCount)
    );
    mabāhith[shortestIdx] = await expandMabhathSection(
      ai,
      input,
      mabāhith[shortestIdx],
      mabāhith[shortestIdx].wordCount + deficit,
      'AR'
    );
    totalWordCount =
      introduction.wordCount +
      mabāhith.reduce((sum, m) => sum + m.wordCount, 0) +
      conclusion.wordCount;
  }

  return {
    introduction,
    mabāhith,
    conclusion,
    references: batch3.references || [],
    totalWordCount,
  };
}
