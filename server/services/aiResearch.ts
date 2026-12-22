import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { settings } from '../../config/settings.ts';
import {
  calculateResearchAiCost,
  computeRemainingBudgetOutputTokenCap,
  estimatePromptTokensConservative,
  GEMINI_3_8_FLASH_MAX_COST_EGP,
  getModelCatalogEntry,
  getNextFallbackAiModel,
  isPaidOnlyAiModel,
  RESEARCH_ALERT_OUTPUT_TOKENS,
  RESEARCH_SOFT_MAX_OUTPUT_TOKENS,
  resolveResearchWordRangeForModel,
  sanitizeResearchAiModel,
  type ResearchAiModel,
} from '../../shared/aiPricing.ts';
import type {
  ResearchBatchProgress,
  ResearchErrorCode,
  ResearchGenerationErrorTelemetry,
} from '../../src/types.ts';
import { getAiPricingSettings, type ParticipantRecord } from '../db.ts';

export type ResearchLanguage =
  | 'AR'
  | 'EN'
  | 'FR'
  | 'DE'
  | 'IT'
  | 'ES'
  | 'ZH'
  | 'FOREIGN';

export interface ResearchLanguageSpec {
  code: ResearchLanguage;
  category: 'FIXED_ARABIC' | 'FOREIGN_LANGUAGE' | 'SPECIALIZATION';
  isForeignLanguageSubject: boolean;
  isSpecializationSubject: boolean;
  keepMinistryFormsArabic: boolean;
  studySystem: 'ARABIC' | 'LANGUAGES';
  targetLanguageNameEn: string;
  targetLanguageNative: string;
  targetLanguageNameAr: string;
  htmlLangAttr: string;
  isLtr: boolean;
}

export interface MabhathSubsection {
  label: string; // أولاً، ثانياً... | First, Second... | Premièrement, Deuxièmement...
  heading: string;
  paragraphs: string[];
}

export interface MabhathWorkPlan {
  tools: string;
  toolJustification: string;
  sampleOrTimeframe: string;
  primarySources: string;
  potentialChallenges: string;
}

export type MabhathPresentationStyle =
  | 'narrative'
  | 'points'
  | 'comparison'
  | 'case_study'
  | 'synthesis';

export interface MabhathComparisonTable {
  caption: string;
  headers: [string, string];
  rows: Array<[string, string]>;
}

export interface GeneratedMabhath {
  questionNumber: number;
  questionText: string;
  assignedStudentLabel: string;
  mabhathTitle: string;
  introNote: string;
  presentationStyle?: MabhathPresentationStyle;
  closingHeading?: string;
  subsections: MabhathSubsection[];
  bulletHighlights?: string[];
  caseHighlight?: string;
  comparisonTable?: MabhathComparisonTable;
  keyTakeaway: string;
  sectionSources?: string[];
  workPlan?: MabhathWorkPlan;
  wordCount: number;
}

export interface IndividualWorkPlan {
  questionNumbers: number[];
  studentLabel: string;
  assignedSubQuestion: string;
  tools: string;
  toolJustification: string;
  sampleOrTimeframe: string;
  primarySources: string;
  potentialChallenges: string;
}

export interface ProjectMinistryMeta {
  teamName: string;
  mainResearchQuestion: string;
  selectionReasons: string[];
  learningOutcomes: string[];
  individualPlans: IndividualWorkPlan[];
}

export interface FieldSurveySection {
  title: string;
  instructions: string;
  statements: string[];
  openQuestions: string[];
}

export interface CategorizedRecommendationGroup {
  category: string;
  points: string[];
}

export interface GeneratedReference {
  title: string;
  authorOrSource: string;
  details: string;
}

export interface CurriculumLinkItem {
  curriculumTopic: string;
  researchInsight: string;
}

export interface CurriculumConnectionPage {
  title: string;
  summaryParagraph: string;
  curriculumLinks: CurriculumLinkItem[];
  closingReflection: string;
  wordCount: number;
}

export interface GeneratedResearchPaper {
  ministryMeta?: ProjectMinistryMeta;
  introduction: {
    title: string;
    paragraphs: string[];
    importancePoints?: string[];
    objectives: string[];
    methodologyNote: string;
    wordCount: number;
  };
  mabāhith: GeneratedMabhath[];
  fieldSurvey?: FieldSurveySection;
  conclusion: {
    title: string;
    paragraphs: string[];
    keyFindings: string[];
    acquiredSkills?: string[];
    recommendations: string[];
    categorizedRecommendations?: CategorizedRecommendationGroup[];
    wordCount: number;
  };
  curriculumConnection?: CurriculumConnectionPage;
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
  trackLabel?: string | null;
  studySystem?: 'ARABIC' | 'LANGUAGES';
  mainResearchQuestion?: string | null;
  teamName?: string | null;
  supervisorName?: string | null;
  participationMode: 'INDIVIDUAL' | 'GROUP';
  participants: ParticipantRecord[];
  questions: string[];
  avoidPreviousSummaries?: string[];
}

export interface SuggestedPackageItem {
  subject: string;
  researchTitle: string;
  mainResearchQuestion?: string;
  questions: string[];
}

export interface AiUsageTelemetry {
  batchIndex?: 1 | 2 | 3;
  modelName: string;
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
  durationMs?: number;
}

const FALLBACK_MODELS: string[] = [];
const MAX_OUTPUT_TOKENS = 65536;
const DEFAULT_GENERATION_TEMPERATURE = 0.35;
const RESEARCH_GENERATE_TIMEOUT_MS = 480_000;
const PER_BATCH_TIMEOUT_MS = 240_000;
const STREAM_INIT_TIMEOUT_MS = 90_000;
const STREAM_CHUNK_IDLE_TIMEOUT_MS = 45_000;
const SMART_RETRY_DELAYS_MS = [2_500] as const;

export class AiBatchError extends Error {
  telemetry: ResearchGenerationErrorTelemetry;
  constructor(message: string, telemetry: ResearchGenerationErrorTelemetry) {
    super(message);
    this.name = 'AiBatchError';
    this.telemetry = telemetry;
  }
}

const STRICT_SPELLING_GRAMMAR_SYSTEM_RULES = `
قواعد الكتابة الأساسية الإلزامية (أسلوب طالب مجتهد بالصف الثاني الثانوي - البكالوريا المصرية، هادئ وواضح بدون حشو):
- اكتب البحث كاملاً بلغة عربية فصحى سليمة واضحة بدون حروف إنجليزية أو أخطاء إملائية (همزات، تاء مربوطة، ألف مقصورة).
- القواعد الثلاث الصارمة: (1) منع تكرار الفقرات أو إعادة صياغتها، (2) توحيد التوثيق بالأقواس المربعة [1] و[2] فقط في البحث كله، (3) تطابق اسم المعلم المشرف وأرقام العينات بين الاستمارات ومتن المباحث، مع مطابقة صيغة المفرد والجمع لعدد الطلاب الفعلي.`.trim();

const STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_EN = `
Core Academic Rules (Conscientious 2nd-Year Egyptian Baccalaureate Student Voice — Calm, Clear, Zero Filler):
- Write 100% in clear, accurate Standard Academic English with ZERO Arabic characters or spelling errors.
- Mandatory Rules: (1) Zero repeated or rephrased paragraphs; (2) Use ONLY square-bracket citations [1], [2] matching references; (3) Keep supervisor name, sample sizes, tools, and singular/plural count identical across forms and sections.`.trim();

const STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_FR = `
Règles essentielles (style élève appliqué de 2e Baccalauréat égyptien — clair, posé, zéro remplissage) :
- Rédigez 100 % en français académique clair sans aucun caractère arabe.
- Règles strictes : (1) Zéro paragraphe répété ; (2) Citations uniquement entre crochets [1], [2] ; (3) Même nom de superviseur, mêmes effectifs d'échantillon et accord singulier/pluriel exact entre formulaires et chapitres.`.trim();

const STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_DE = `
Kernregeln (ruhiger, klarer Stil eines engagierten Oberschülers — ohne Füllsätze):
- Schreiben Sie 100 % in klarem, fehlerfreiem Deutsch ohne arabische Zeichen.
- Pflichtregeln: (1) Keine wiederholten Absätze; (2) Quellenverweise nur in eckigen Klammern [1], [2]; (3) Einheitlicher Betreuername, Stichprobengröße und exakter Singular/Plural zwischen Formularen und Kapiteln.`.trim();

function buildStrictForeignGrammarRules(spec: ResearchLanguageSpec): string {
  if (spec.code === 'AR') return STRICT_SPELLING_GRAMMAR_SYSTEM_RULES;
  if (spec.code === 'EN') return STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_EN;
  if (spec.code === 'FR') return STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_FR;
  if (spec.code === 'DE') return STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_DE;
  return `
Core Rules (${spec.targetLanguageNameEn} / ${spec.targetLanguageNative}, calm 2nd-year Baccalaureate student style, zero filler):
- Write 100% in clear ${spec.targetLanguageNative} with ZERO Arabic characters.
- (1) Zero repeated paragraphs; (2) Square-bracket citations [1], [2] ONLY; (3) Exact match of supervisor name, sample sizes, and singular/plural wording across forms and body prose.`.trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashVariantIndex(seed: string, length: number): number {
  if (length <= 1) return 0;
  const digest = crypto.createHash('sha256').update(seed).digest();
  return digest.readUInt32BE(0) % length;
}

const ARABIC_LENSES = [
  'الربط المباشر بالواقع المدرسي والمجتمعي المصري عبر أمثلة ملموسة من المحافظات والبيئة المحلية',
  'التتبع التاريخي المقارن لكيفية تطور الظاهرة أو الفكرة من جذورها الأولى إلى صورتها الحالية في مصر',
  'زاوية حل المشكلات الواقعية وتحليل التحديات التي يواجهها الطالب أو المواطن المصري يومياً',
  'الاعتماد على دراسات حالة ومواقف تطبيقية محددة من المنهج الدراسي وتجارب المؤسسات الوطنية',
  'التحليل النقدي المتوازن الذي يناقش الإيجابيات والقيود العملية بموضوعية بعيداً عن التعميم',
  'ربط الأسباب والنتائج بسلسلة منطقية واضحة مدعومة بشواهد علمية وتاريخية دقيقة',
  'إبراز البعد المهاري والتطبيقي وكيفية توظيف المعرفة النظرية في الحياة العملية والشخصية',
  'المقارنة بين النماذج التقليدية والأساليب الحديثة المعتمدة في التعليم والبحث العلمي المعاصر',
  'تناول القضية من زاوية الأثر الاقتصادي والاجتماعي على الأسرة والمجتمع المصري',
  'استثمار المفاهيم الدقيقة في المقررات الدراسية المصرية وبنك المعرفة في بناء برهان متماسك',
  'مناقشة الآراء المختلفة وتوضيح الفروق الدقيقة بين المصطلحات المتقاربة بموضوعية ووضوح',
  'التركيز على الدور الواعي للطالب والباحث الشاب في ربط العلم باحتياجات التنمية المحلية',
];

const ARABIC_VOICES = [
  'أسلوب طالب متفوق يكتب بتركيز هادئ ورصين، يبدأ مباشرة بالفكرة الجوهرية دون مقدمات إنشائية طويلة، ويفضل الجمل الواضحة المحددة',
  'أسلوب باحث شاب يميل إلى السرد التاريخي المنظم وربط المقدمات التاريخية بالوقائع الحاضرة بسلاسة طبيعية',
  'أسلوب تحليلي عملي يفضل تقديم مثال واقعي أولاً ثم استخلاص القاعدة أو الفكرة العلمية منه بلغة بسيطة غير متكلفة',
  'أسلوب نقدي متزن يعرض كل فكرة مع شروطها وحدودها الواقعية، متجنباً المبالغات والإنشاء الخطابي',
  'أسلوب مدرسي أكاديمي دقيق يحرص على تعريف المفاهيم بدقة المنهج المصري وربطها بتجارب حياتية مألوفة للطلاب',
  'أسلوب حواري علمي رصين يطرح تساؤلات فكرية ذكية داخل السياق ثم يجيب عنها بتدرج منطقي مقنع',
];

const ENGLISH_LENSES = [
  'Compare foundational curriculum ideas with specific contemporary realities in Egyptian schools and communities',
  'Trace the chronological development of the topic and connect key turning points to present-day practice',
  'Examine concrete obstacles, trade-offs, and practical student-level solutions rather than abstract generalities',
  'Anchor theoretical points in recognizable real-world case studies, institutions, and everyday examples',
  'Balance reasoned benefits against realistic limitations using clear cause-and-effect arguments',
  'Connect interdisciplinary insights from language, history, science, and civic life',
  'Highlight authentic primary terms, textbook concepts, and measurable cultural or social impacts',
  'Contrast older conventional approaches with emerging educational and technological methods',
  'Focus on practical skills, critical reading, and active youth participation in society',
  'Evaluate competing viewpoints calmly and show how nuanced context shapes outcomes',
];

const ENGLISH_VOICES = [
  'Write in the voice of a thoughtful honor-roll Egyptian high-school student: direct, natural, clear-headed, avoiding grandiose buzzwords',
  'Write with a calm narrative-analytical tone that opens paragraphs with concrete observations before explaining wider principles',
  'Write with a crisp, evidence-minded essay style that varies between concise claims and fuller explanatory paragraphs',
  'Write with a balanced, reflective academic tone that weighs practical trade-offs honestly instead of making sweeping praise',
  'Write with an engaging school-research voice grounded in real classroom, EKB, and local Egyptian community examples',
];

const FRENCH_LENSES = [
  'Relier directement les notions du programme aux réalités concrètes des lycées et de la société égyptienne',
  'Suivre une perspective historique montrant l’évolution des idées jusqu’aux pratiques contemporaines',
  'Mettre l’accent sur des situations réelles, des difficultés concrètes et des pistes d’action réalistes',
  'Appuyer chaque point sur des cas précis issus du monde francophone et de l’expérience égyptienne',
  'Adopter une analyse nuancée présentant atouts, limites pratiques et conditions de réussite',
  'Croiser plusieurs disciplines (langue, culture, vie citoyenne et outils numériques modernes)',
  'Privilégier la précision terminologique et des illustrations tirées du quotidien scolaire des élèves',
  'Comparer les habitudes traditionnelles aux démarches éducatives contemporaines',
];

const FRENCH_VOICES = [
  'Style d’un lycéen brillant et rigoureux : phrases naturelles, claires et nuancées, sans formules toutes faites ni emphase artificielle',
  'Ton analytique calme qui part souvent d’un exemple concret ou d’une observation précise avant d’élargir la réflexion',
  'Écriture fluide et équilibrée alternant paragraphes brefs percutants et analyses plus développées',
  'Regard critique mesuré qui examine les avantages mais aussi les nuances et limites réelles sur le terrain',
  'Voix académique authentique nourrie par les programmes du Baccalauréat égyptien et la culture francophone',
];

const GERMAN_LENSES = [
  'Direkte Verbindung der Lehrplaninhalte mit dem konkreten Schulalltag und der Lebensrealität in Ägypten',
  'Historische und kulturelle Entwicklung des Themas im Vergleich zwischen Ägypten und dem deutschsprachigen Raum',
  'Analyse praktischer Alltagsherausforderungen ägyptischer Schülerinnen und Schüler mit realistischen Lösungsansätzen',
  'Konkrete Fallbeispiele aus Unterricht, schulischen Projekten und anerkannten Lernplattformen',
  'Ausgewogene Bewertung von Chancen, Rahmenbedingungen und praktischen Grenzen im Schulumfeld',
  'Verknüpfung von Sprachkompetenz, Landeskunde, Medienkompetenz und gemeinschaftlichem Handeln',
];

const GERMAN_VOICES = [
  'Sachlicher, natürlicher Schreibstil eines engagierten Oberstufenschülers: klar, präzise und ohne künstliche Floskeln',
  'Ruhiger analytischer Ton, der von konkreten Schulbeobachtungen zu allgemeinen Zusammenhängen übergeht',
  'Flüssiger Aufsatzstil mit abwechslungsreicher Satzlänge und anschaulichen Alltagsbeispielen',
  'Kritisch-abwägende Schülerstimme, die Vorteile ebenso prüft wie praktische Schwierigkeiten vor Ort',
  'Authentische Schulsprache auf dem Niveau des ägyptischen 2. Baccalauréat-Lehrplans Deutsch',
];

const ARABIC_SUBSECTION_BLUEPRINTS = [
  [
    'المدخل المفاهيمي وحدود القضية في المنهج',
    'العوامل والدوافع المفسّرة للظاهرة',
    'مشاهد وتطبيقات من البيئة المصرية والمدرسية',
    'موازنة نقدية واستشراف عملي',
  ],
  [
    'الجذور والنشأة وتطور الفكرة',
    'التحليل التفصيلي للآليات والعناصر',
    'نماذج حية وتجارب تطبيقية ملموسة',
    'الصعوبات الواقعية وسبل المعالجة',
  ],
  [
    'توضيح الإطار النظري وضبط المصطلحات',
    'العلاقات السببية والتأثيرات المتبادلة',
    'شواهد واقعية ودراسة حالة تعليمية أو مجتمعية',
    'القيمة المضافة والآفاق المستقبلية للطالب',
  ],
  [
    'قراءة تمهيدية في إشكالية السؤال',
    'محاور التفسير العلمي والمنهجي',
    'انعكاسات التطبيق العملي في الواقع المعاصر',
    'نقد الفرضيات الشائعة وخلاصة الرؤية',
  ],
  [
    'تحديد الأبعاد الأساسية للموضوع',
    'الأدلة والشواهد الداعمة والتحليل المقارن',
    'توظيف المعرفة في مواقف حياتية وميدانية',
    'التحديات الراهنة ومقترحات التطوير',
  ],
  [
    'السياق التاريخي والثقافي للمسألة',
    'الروابط بين الظاهرة ومقررات البكالوريا',
    'مؤشرات ميدانية من المدارس والجامعات المصرية',
    'بدائل حلول عملية قابلة للتنفيذ',
  ],
  [
    'فك التباس المصطلحات وتحديد الزاوية البحثية',
    'المقارنة بين المنهج التقليدي والمعالجة الحديثة',
    'أثر التفاعل الطلابي والأنشطة الواقعية',
    'قراءة تقييمية للقيود وفرص التحسين',
  ],
  [
    'طرح الإشكالية من واقع الملاحظة المدرسية',
    'تفسير الآليات الداخلية والعوامل المساعدة',
    'تطبيقات محلية من محافظات مصر المتنوعة',
    'استخلاص الدروس وتوصيات الممارسة اليومية',
  ],
];

const ENGLISH_SUBSECTION_BLUEPRINTS = [
  [
    'Clarifying Core Concepts & Scope',
    'Underlying Mechanisms and Key Drivers',
    'Concrete Egyptian & Classroom Applications',
    'Measured Critique and Practical Outlook',
  ],
  [
    'Historical Context and Shifting Perspectives',
    'Analytical Breakdown of Core Factors',
    'Illustrative Case Examples in Real Life',
    'Limitations, Challenges, and Future Direction',
  ],
  [
    'Defining Essential Terms in Curriculum Context',
    'Cause-and-Effect Connections and Evidence',
    'Real-World Scenarios and Student Experience',
    'Balanced Evaluation and Constructive Takeaways',
  ],
  [
    'Framing the Central Problem of the Question',
    'Detailed Examination of Linguistic or Social Dimensions',
    'Practical Impact on Learning and Community Life',
    'Evaluating Trade-offs and Actionable Next Steps',
  ],
  [
    'Tracing Key Influences in Egyptian Secondary Schools',
    'Comparing Competing Views and Methods',
    'Field Observations from Youth & Cultural Initiatives',
    'Constructive Proposals for Future Practice',
  ],
  [
    'Establishing the Evidence Baseline',
    'Critical Drivers Behind Current Outcomes',
    'Applied Cases in Community and Digital Spaces',
    'Addressing Practical Gaps and Next Priorities',
  ],
];

const FRENCH_SUBSECTION_BLUEPRINTS = [
  [
    'Repères conceptuels et délimitation du sujet',
    'Facteurs explicatifs et mécanismes essentiels',
    'Exemples concrets dans le contexte égyptien et francophone',
    'Analyse critique nuancée et perspectives',
  ],
  [
    'Évolution historique et enjeux actuels',
    'Étude approfondie des dimensions clés',
    'Illustrations pratiques tirées de la vie scolaire',
    'Difficultés rencontrées et pistes réalistes',
  ],
  [
    'Précision des notions et cadre du programme',
    'Liens de cause à effet et argumentation',
    'Cas d’application et observations concrètes',
    'Bilan équilibré et ouverture vers l’avenir',
  ],
  [
    'Situation du problème dans les lycées égyptiens',
    'Comparaison des approches classiques et actuelles',
    'Témoignages culturels et initiatives locales',
    'Limites observées et propositions concrètes',
  ],
  [
    'Clarification des concepts fondamentaux',
    'Dynamiques causales et preuves empiriques',
    'Scénarios pratiques pour les élèves de 2e Baccalauréat',
    'Synthèse critique et recommandations ciblées',
  ],
];

const ARABIC_CONTEXTS = [
  'التركيز على شواهد من مدارس القاهرة والجيزة والمكتبات العامة وقصور الثقافة',
  'التركيز على أمثلة وتجارب واقعية من محافظات الدلتا والأقاليم المصرية',
  'التركيز على أمثلة حية من صعيد مصر والمبادرات الطلابية والجمعيات المحلية',
  'التركيز على السياق السكندري والمتوسطي ومكتبة الإسكندرية والمؤسسات البحثية',
  'التركيز على المقارنة بين الصحافة والكتب المدرسية وبنك المعرفة المصري',
  'التركيز على تجارب الأندية المدرسية ومسابقات الإبداع والأنشطة الطلابية',
  'التركيز على التحولات التاريخية عبر العقود الأخيرة وربطها بجيل الثانوية الحالي',
  'التركيز على البعد الاقتصادي والمهني وكيف ينعكس على اختيارات الشباب المصري',
];

const ENGLISH_CONTEXTS = [
  'Ground examples in Cairo & Alexandria secondary schools, libraries, and student clubs',
  'Draw concrete illustrations from Nile Delta governorates and local community initiatives',
  'Highlight Upper Egypt student experiences, public libraries, and school competitions',
  'Anchor evidence in EKB primary archives, Ministry textbooks, and comparative school debates',
  'Examine urban vs. regional Egyptian school resources and practical study habits',
  'Contrast classic literary/historical milestones with contemporary youth cultural life',
];

const FRENCH_CONTEXTS = [
  'Appuyer les exemples sur les lycées du Caire et d’Alexandrie et la vie culturelle locale',
  'Illustrer par des initiatives scolaires du Delta du Nil et des clubs de lecture',
  'Mettre en valeur des expériences d’élèves en Haute-Égypte et des projets de classe',
  'Exploiter des dossiers de la Banque de Connaissance Égyptienne (EKB) et la presse francophone',
  'Comparer les pratiques pédagogiques urbaines et régionales en Égypte',
];

const GERMAN_SUBSECTION_BLUEPRINTS = [
  [
    'Begriffliche Grundlagen und Einordnung im Lehrplan',
    'Ursachen, Mechanismen und zentrale Einflussfaktoren',
    'Konkrete Beispiele aus ägyptischen Schulen und dem Alltag',
    'Kritische Einordnung und praxisnahe Perspektiven',
  ],
  [
    'Entwicklung und heutige Bedeutung des Themas',
    'Detaillierte Analyse der sprachlichen und praktischen Aspekte',
    'Anschauliche Fallstudien aus Unterricht und Jugendprojekten',
    'Bestehende Hürden und realistische Verbesserungsansätze',
  ],
  [
    'Klärung zentraler Fachbegriffe im Schulkontext',
    'Zusammenhänge von Ursache, Wirkung und Evidenz',
    'Anwendungsbeispiele aus Kairo, Alexandria und den Gouvernements',
    'Ausgewogenes Fazit und Handlungsempfehlungen',
  ],
  [
    'Darstellung der Leitfrage im Alltag der Sekundarstufe',
    'Vergleich zwischen klassischen Lernformen und modernen Methoden',
    'Erfahrungen aus schulischen Arbeitsgruppen und digitalem Lernen',
    'Grenzen der Umsetzung und konkrete Entwicklungsschritte',
  ],
];

const GERMAN_CONTEXTS = [
  'Beispiele aus weiterführenden Schulen in Kairo, Gizeh und Bibliotheken vor Ort',
  'Praxisnahe Beobachtungen aus dem Nildelta und regionalen Schülerinitiativen',
  'Erfahrungen von Jugendlichen aus Oberägypten, Sprachclubs und Projektwochen',
  'Verweise auf die Egyptian Knowledge Bank (EKB), Lehrbücher und landeskundliche Dossiers',
  'Vergleich zwischen städtischen und ländlichen Lernbedingungen an ägyptischen Gymnasien',
];

interface HumanStyleProfile {
  nonce: string;
  lens: string;
  voice: string;
  contextFocus: string;
  blueprintOffset: number;
  sectionBlueprints: number[];
  openingStyleHint: string;
}

const ARABIC_OPENING_HINTS = [
  'ابدأ المقدمة بسؤال فكري واقعي يواجهه طالب الثانوية ثم ادخل مباشرة إلى صلب البحث',
  'ابدأ المقدمة بملاحظة ملموسة من الواقع التعليمي أو الاجتماعي في مصر قبل الانتقال إلى الإطار العام',
  'ابدأ المقدمة بربط تاريخي موجز بين الماضي والحاضر دون عبارات التهويل المعتادة',
  'ابدأ المقدمة بتعريف عملي مباشر لإشكالية البحث وأهميتها المباشرة لمناهج الصف الثاني بكالوريا',
  'ابدأ المقدمة بمفارقة لافتة يلاحظها الطلاب بين النصوص النظرية والواقع المعاش في المدرسة والشارع المصري',
  'ابدأ المقدمة بمشهد تطبيقي قصير من قاعة الدرس أو نشاط طلابي ثم انطلق منه إلى طرح التساؤلات الخمسة',
];

const ENGLISH_OPENING_HINTS = [
  'Open the introduction with a concrete classroom or real-world observation rather than a sweeping statement about the modern world',
  'Open with a focused historical or curriculum contrast that leads directly into the five research questions',
  'Open by posing a practical question students actually encounter in their studies, then frame the paper clearly',
  'Open with a brief real-life contrast between textbook ideals and everyday practice in Egyptian schools',
];

const FRENCH_OPENING_HINTS = [
  'Commencez l’introduction par une observation concrète du quotidien scolaire ou culturel avant de présenter les cinq questions',
  'Ouvrez l’introduction par une mise en perspective historique sobre et précise, sans généralités abstraites',
  'Introduisez directement la problématique centrale avec des mots simples et précis',
  'Partez d’un contraste concret observé par les lycéens entre la théorie du cours et la réalité quotidienne',
];

const GERMAN_OPENING_HINTS = [
  'Beginnen Sie die Einleitung mit einer konkreten Beobachtung aus dem ägyptischen Schulalltag statt mit pauschalen Allgemeinplätzen',
  'Eröffnen Sie mit einer kurzen sachlichen Gegenüberstellung von Lehrbuchwissen und praktischer Anwendung',
  'Führen Sie direkt über eine alltagsnahe Schülerfrage in das Hauptproblem der Arbeit ein',
  'Starten Sie mit einem anschaulichen Vergleich zwischen sprachlicher Theorie und gelebter Praxis',
];

function createHumanStyleProfile(
  lang: ResearchLanguage,
  seedTag?: string
): HumanStyleProfile {
  const nonce = `${seedTag ? `${seedTag}-` : ''}${crypto.randomBytes(6).toString('hex')}`;
  const lensPool =
    lang === 'EN'
      ? ENGLISH_LENSES
      : lang === 'FR'
        ? FRENCH_LENSES
        : lang === 'DE'
          ? GERMAN_LENSES
          : ARABIC_LENSES;
  const voicePool =
    lang === 'EN'
      ? ENGLISH_VOICES
      : lang === 'FR'
        ? FRENCH_VOICES
        : lang === 'DE'
          ? GERMAN_VOICES
          : ARABIC_VOICES;
  const contextPool =
    lang === 'EN'
      ? ENGLISH_CONTEXTS
      : lang === 'FR'
        ? FRENCH_CONTEXTS
        : lang === 'DE'
          ? GERMAN_CONTEXTS
          : ARABIC_CONTEXTS;
  const openingPool =
    lang === 'EN'
      ? ENGLISH_OPENING_HINTS
      : lang === 'FR'
        ? FRENCH_OPENING_HINTS
        : lang === 'DE'
          ? GERMAN_OPENING_HINTS
          : ARABIC_OPENING_HINTS;
  const blueprintCount =
    lang === 'EN'
      ? ENGLISH_SUBSECTION_BLUEPRINTS.length
      : lang === 'FR'
        ? FRENCH_SUBSECTION_BLUEPRINTS.length
        : lang === 'DE'
          ? GERMAN_SUBSECTION_BLUEPRINTS.length
          : ARABIC_SUBSECTION_BLUEPRINTS.length;

  const sectionBlueprints = Array.from({ length: settings.QUESTIONS_COUNT }, () =>
    crypto.randomInt(0, blueprintCount)
  );

  return {
    nonce,
    lens: lensPool[crypto.randomInt(0, lensPool.length)],
    voice: voicePool[crypto.randomInt(0, voicePool.length)],
    contextFocus: contextPool[crypto.randomInt(0, contextPool.length)],
    blueprintOffset: crypto.randomInt(0, 100),
    sectionBlueprints,
    openingStyleHint: openingPool[crypto.randomInt(0, openingPool.length)],
  };
}

function buildHumanStyleGuide(
  lang: ResearchLanguage,
  profile: HumanStyleProfile,
  targetLanguageNative = ''
): string {
  if (lang === 'EN') {
    return `- Writing Persona: ${profile.voice}
- Analytical Angle: ${profile.lens}
- Field & Regional Evidence Focus: ${profile.contextFocus}
- Opening Direction: ${profile.openingStyleHint}
- STRICT UNIQUENESS & NATURAL HUMAN PROSE RULES:
  1. Write a 100% original paper tailored to this session seed with fresh subsection headings, distinct Egyptian case studies, original survey statement phrasing, and distinct concluding takeaways.
  2. Write like an authentic, articulate human Baccalaureate student — NEVER like an AI chatbot or template.
  3. STRICTLY FORBIDDEN AI CLICHÉS: Do NOT use "delve", "tapestry", "testament", "pivotal", "landscape", "realm", "underscore", "foster", "in today's fast-paced/rapidly evolving world", "it is worth noting that", "plays a crucial/vital role", "Key Analytical Takeaway", or repetitive "Moreover / Furthermore / Additionally" transitions at the start of paragraphs.
  4. Vary sentence lengths, paragraph lengths, and section layout naturally across all 5 sections as if written by 5 distinct students (mix flowing prose, numbered takeaways, brief comparative analysis, and practical Egyptian examples — never copy identical subsection structure or closing headings across sections).`;
  }

  if (lang === 'FR') {
    return `- Voix rédactionnelle : ${profile.voice}
- Angle analytique : ${profile.lens}
- Ancrage concret & régional : ${profile.contextFocus}
- Orientation d’ouverture : ${profile.openingStyleHint}
- RÈGLES STRICTES D’ORIGINALITÉ ET D’ÉCRITURE HUMAINE (ANTI-IA) :
  1. Produisez un texte 100 % original adapté à cette session : titres de sections inédits, exemples égyptiens différents, formulations propres du questionnaire et de la conclusion.
  2. Rédigez comme un véritable élève brillant du Baccalauréat, jamais comme un texte robotique ou stéréotypé.
  3. EXPRESSIONS STÉRÉOTYPÉES STRICTEMENT INTERDITES : N’utilisez pas « dans un monde en constante évolution », « il est indéniable que », « joue un rôle crucial/pivotal », « force est de constater », « en somme », « Synthèse analytique », ni la répétition mécanique de « Par ailleurs / De plus / En outre » en début de paragraphe.
  4. Variez naturellement la longueur des phrases, des paragraphes et la présentation entre les 5 sections comme si 5 élèves différents les avaient rédigées.`;
  }

  if (lang === 'DE') {
    return `- Schreibstimme: ${profile.voice}
- Analytischer Blickwinkel: ${profile.lens}
- Konkreter schulischer & regionaler Fokus: ${profile.contextFocus}
- Einstiegshinweis: ${profile.openingStyleHint}
- STRENGE REGELN FÜR ORIGINALITÄT UND NATÜRLICHEN MENSCHLICHEN STIL:
  1. Verfassen Sie eine zu 100 % eigenständige Arbeit für diesen Sitzungscode mit unverwechselbaren Zwischenüberschriften, konkreten ägyptischen Schulbeispielen und eigener Umfrage- und Schlussformulierung.
  2. Schreiben Sie wie ein aufmerksamer Oberstufenschüler des ägyptischen Baccalauréats — niemals schablonenhaft oder künstlich aufgebläht.
  3. VERBOTENE KI-FLOSKELN: Vermeiden Sie leere Phrasen wie „in der heutigen schnelllebigen Welt“, „spielt eine zentrale/entscheidende Rolle“, „es lässt sich zweifellos feststellen“, „abschließend lässt sich sagen“ sowie ständige Wiederholungen von „Darüber hinaus / Des Weiteren“ am Absatzanfang.
  4. Variieren Sie Satzbau, Absatzlänge und Darstellungsform über alle 5 Abschnitte hinweg wie von 5 verschiedenen Schülerinnen und Schülern verfasst.`;
  }

  if (lang === 'IT' || lang === 'ES' || lang === 'ZH' || lang === 'FOREIGN') {
    const langDisplay = targetLanguageNative || (lang === 'IT' ? 'Italiano' : lang === 'ES' ? 'Español' : lang === 'ZH' ? '中文' : 'the target foreign language');
    return `- Mandatory Output Language: Write ALL content strictly in ${langDisplay} (translate all concepts cleanly into ${langDisplay}; ZERO Arabic, ZERO mixed languages).
- Writing Persona: ${profile.voice}
- Analytical Angle: ${profile.lens}
- Field & Regional Evidence Focus: ${profile.contextFocus}
- Opening Direction: ${profile.openingStyleHint}
- STRICT UNIQUENESS & NATURAL HUMAN PROSE RULES (IN ${langDisplay}):
  1. Write a 100% original Baccalaureate research paper tailored to this session seed with authentic subsection headings, concrete Egyptian classroom/community examples, original survey statements, and distinct concluding insights — all written naturally in ${langDisplay}.
  2. Write like an articulate Egyptian high-school Baccalaureate student writing in ${langDisplay}, avoiding robotic AI clichés or repetitive transitions.
  3. Vary sentence lengths, paragraph lengths, and presentation modes across all 5 sections naturally.`;
  }

  return `- شخصية الكاتب الأكاديمية: ${profile.voice}
- زاوية التناول المخصصة لهذا الطالب: ${profile.lens}
- نطاق الأمثلة والشواهد المميز لهذا البحث: ${profile.contextFocus}
- طريقة الاستهلال المطلوبة: ${profile.openingStyleHint}
- قواعد الأصالة والاختلاف التام والكتابة البشرية (إلزامي):
  1. يجب أن يكون هذا البحث أصيلاً ومختلفاً في صياغته: عناوين مباحث مبتكرة، عناوين فرعية مختلفة، أمثلة وشواهد مصرية ملموسة (من الكتاب المدرسي أو المعمل أو قاعة الدرس)، وصياغة خاصة للاستبيان والنتائج والتوصيات.
  2. اكتب بصوت طالب مصري مجتهد في الصف الثاني بكالوريا يعبّر بأسلوبه الفصيح الطبيعي وتفكيره الواقعي، وليس بنمط آلي محفوظ أو إنشائي مصطنع.
  3. يُمنع منعاً باتاً استخدام الكليشيهات الآلية المكررة مثل: «في ظل التطورات المتسارعة»، «في عالمنا المعاصر»، «مما لا شك فيه»، «لا يخفى على أحد»، «تجدر الإشارة إلى»، «في نهاية المطاف»، «يمثل حجر الزاوية»، «تتجلى الإشكالية في»، «يلعب دوراً محورياً/حيوياً»، «يُعد هذا الموضوع من أهم»، «وعلاوة على ذلك»، «علاوة على ما سبق»، «من نافلة القول»، «سلاح ذو حدين»، «حجر الزاوية»، «يفتح آفاقاً رحبة»، «شامل ومتكامل»، «فعال ومثمر»، «الخلاصة التحليلية للمبحث»، و«وفي ختام هذا المبحث يمكن القول».
  4. نوّع إيقاع الجمل وطول الفقرات وبناء العرض بين المباحث الخمسة كما لو كتبها 5 طلاب مختلفين: امزج بين السرد التحليلي المتصل والنقاط المرقمة والمقارنة الموجزة والمثال العملي، وانهِ كل مبحث بخلاصة بصياغة مختلفة عن الأخرى.`;
}

function normalizeDetectionString(value: string): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

function hasArabicLetters(value: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(
    String(value || '')
  );
}

function isExplicitArabicTrackContext(contextText = ''): boolean {
  const ctx = normalizeDetectionString(contextText);
  if (!ctx) return false;
  return (
    ctx.includes('__arabic__') ||
    ctx.includes('مدارس عربي') ||
    ctx.includes('مسار عربي') ||
    ctx.includes('نظام عربي') ||
    ctx.includes('حكومي / عربي') ||
    ctx.includes('شعبة عربي') ||
    /\bstudy_system:arabic\b/i.test(ctx)
  );
}

export function isExplicitLanguagesTrackContext(contextText = ''): boolean {
  const ctx = normalizeDetectionString(contextText);
  if (!ctx) return false;
  return (
    ctx.includes('مدارس اللغات') ||
    ctx.includes('مسار اللغات') ||
    ctx.includes('نظام اللغات') ||
    ctx.includes('شعبة لغات') ||
    ctx.includes('__languages__') ||
    /\blanguages?\s+track\b/i.test(ctx) ||
    /\benglish\s+track\b/i.test(ctx) ||
    /\bstudy_system:languages\b/i.test(ctx)
  );
}

export function isLanguagesSchoolContext(contextText = ''): boolean {
  const ctx = normalizeDetectionString(contextText);
  if (!ctx) return false;
  return (
    isExplicitLanguagesTrackContext(ctx) ||
    ctx.includes('لغات') ||
    ctx.includes('تجريبي') ||
    /\benglish\b/i.test(ctx) ||
    /\blanguages?\b/i.test(ctx) ||
    /\blanguage\s+school\b/i.test(ctx) ||
    /\bexperimental\s+(?:school|language)\b/i.test(ctx) ||
    /\bofficial\s+language\b/i.test(ctx)
  );
}

export function buildLanguageContext(input: {
  researchTitle?: string | null;
  schoolName?: string | null;
  trackLabel?: string | null;
  studySystem?: string | null;
}): string {
  // قاعدة التنفيذ الحاسمة: لا نُدخل عنوان البحث أبداً في سياق تحديد اللغة منعاً للتخمين من العنوان
  const normStudy = String(input.studySystem || '').trim().toUpperCase();
  const trackToken =
    normStudy === 'LANGUAGES'
      ? '__LANGUAGES__ مدارس اللغات study_system:languages'
      : normStudy === 'ARABIC'
        ? '__ARABIC__ مدارس عربي study_system:arabic'
        : '';
  return [
    trackToken,
    input.trackLabel || '',
    input.schoolName || '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface LanguageResolutionContext {
  studySystem?: 'ARABIC' | 'LANGUAGES' | string | null;
  trackLabel?: string | null;
  schoolName?: string | null;
  researchTitle?: string | null; // Ignored deliberately per Rule 4
}

interface NamedOtherForeignLanguage {
  nameEn: string;
  nameNative: string;
  nameAr: string;
  htmlLang: string;
  patterns: RegExp[];
}

const OTHER_FOREIGN_LANGUAGE_SPECS: NamedOtherForeignLanguage[] = [
  {
    nameEn: 'Academic Russian',
    nameNative: 'Русский язык',
    nameAr: 'اللغة الروسية',
    htmlLang: 'ru',
    patterns: [/ال?لغ[ةه]\s+ال?روسي/, /\bروسي(?:ة)?\b/, /\brussian\b/i, /\bрусск/i],
  },
  {
    nameEn: 'Academic Japanese',
    nameNative: '日本語',
    nameAr: 'اللغة اليابانية',
    htmlLang: 'ja',
    patterns: [/ال?لغ[ةه]\s+ال?ياباني/, /\bياباني(?:ة)?\b/, /\bjapanese\b/i, /\b日本語\b/],
  },
  {
    nameEn: 'Academic Korean',
    nameNative: '한국어',
    nameAr: 'اللغة الكورية',
    htmlLang: 'ko',
    patterns: [/ال?لغ[ةه]\s+ال?كوري/, /\bكوري(?:ة)?\b/, /\bkorean\b/i, /\b한국어\b/],
  },
  {
    nameEn: 'Academic Turkish',
    nameNative: 'Türkçe',
    nameAr: 'اللغة التركية',
    htmlLang: 'tr',
    patterns: [/ال?لغ[ةه]\s+ال?تركي/, /\bتركي(?:ة)?\b/, /\bturkish\b/i, /\btürkçe\b/i],
  },
  {
    nameEn: 'Academic Portuguese',
    nameNative: 'Português',
    nameAr: 'اللغة البرتغالية',
    htmlLang: 'pt',
    patterns: [/ال?لغ[ةه]\s+ال?برتغالي/, /\bبرتغالي(?:ة)?\b/, /\bportuguese\b/i, /\bportuguês\b/i],
  },
  {
    nameEn: 'Academic Greek',
    nameNative: 'Ελληνικά',
    nameAr: 'اللغة اليونانية',
    htmlLang: 'el',
    patterns: [/ال?لغ[ةه]\s+ال?يوناني/, /\bيوناني(?:ة)?\b/, /\bgreek\b/i],
  },
  {
    nameEn: 'Academic Latin',
    nameNative: 'Latina',
    nameAr: 'اللغة اللاتينية',
    htmlLang: 'la',
    patterns: [/ال?لغ[ةه]\s+ال?لاتيني/, /\bلاتيني(?:ة)?\b/, /\blatin\b/i],
  },
  {
    nameEn: 'Academic Dutch',
    nameNative: 'Nederlands',
    nameAr: 'اللغة الهولندية',
    htmlLang: 'nl',
    patterns: [/ال?لغ[ةه]\s+ال?هولندي/, /\bهولندي(?:ة)?\b/, /\bdutch\b/i, /\bnederlands\b/i],
  },
  {
    nameEn: 'Academic Persian',
    nameNative: 'فارسی',
    nameAr: 'اللغة الفارسية',
    htmlLang: 'fa',
    patterns: [/ال?لغ[ةه]\s+ال?فارسي/, /\bفارسي(?:ة)?\b/, /\bpersian\b/i, /\bfarsi\b/i],
  },
];

function detectNamedOtherForeignLanguage(
  rawSubject: string,
  norm: string
): NamedOtherForeignLanguage | null {
  for (const entry of OTHER_FOREIGN_LANGUAGE_SPECS) {
    if (entry.patterns.some((p) => p.test(rawSubject) || p.test(norm))) {
      return entry;
    }
  }
  const arLangMatch = rawSubject.match(/(?:ال)?لغ[ةه]\s+([^\s(]+(?:\s+[^\s(]+)?)/);
  if (arLangMatch) {
    const candidate = arLangMatch[1].trim();
    const normCand = normalizeDetectionString(candidate);
    if (
      normCand &&
      !normCand.includes('عرب') &&
      !normCand.includes('انجليز') &&
      !normCand.includes('فرنس') &&
      !normCand.includes('المان') &&
      !normCand.includes('ايطال') &&
      !normCand.includes('اسبان') &&
      !normCand.includes('صين') &&
      !normCand.includes('برمج')
    ) {
      return {
        nameEn: `Academic ${candidate}`,
        nameNative: candidate,
        nameAr: `اللغة ${candidate}`,
        htmlLang: 'und',
        patterns: [],
      };
    }
  }
  const enLangMatch = rawSubject.match(/\b([A-Za-z]{3,})\s+language\b/i);
  if (enLangMatch) {
    const candidate = enLangMatch[1].trim();
    const lower = candidate.toLowerCase();
    if (!['arabic', 'english', 'french', 'german', 'italian', 'spanish', 'chinese'].includes(lower)) {
      return {
        nameEn: `Academic ${candidate}`,
        nameNative: candidate,
        nameAr: candidate,
        htmlLang: 'und',
        patterns: [],
      };
    }
  }
  return null;
}

export function resolveResearchLanguageSpec(
  subject: string,
  contextOrInput: string | LanguageResolutionContext = ''
): ResearchLanguageSpec {
  const rawSubject = String(subject || '').trim();
  const norm = normalizeDetectionString(rawSubject);
  const contextText =
    typeof contextOrInput === 'string'
      ? contextOrInput
      : buildLanguageContext(contextOrInput);
  const normContext = normalizeDetectionString(contextText);

  const explicitArabicTrack = isExplicitArabicTrackContext(normContext);
  const explicitLanguagesTrack =
    !explicitArabicTrack && isExplicitLanguagesTrackContext(normContext);
  const resolvedStudySystem: 'ARABIC' | 'LANGUAGES' = explicitArabicTrack
    ? 'ARABIC'
    : explicitLanguagesTrack || isLanguagesSchoolContext(normContext)
      ? 'LANGUAGES'
      : 'ARABIC';

  // 1) المواد الثابتة باللغة العربية دائماً (لا تتأثر بنوع المدرسة حكومي أو لغات):
  //    - اللغة العربية الفصيحة
  //    - التاريخ (بما يشمل التاريخ / History / History (لغات) القديمة)
  //    - التربية الوطنية والتربية الدينية
  const isFixedArabicSubject =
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

  if (isFixedArabicSubject) {
    return {
      code: 'AR',
      category: 'FIXED_ARABIC',
      isForeignLanguageSubject: false,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: false,
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Modern Standard Arabic',
      targetLanguageNative: 'العربية الفصحى',
      targetLanguageNameAr: 'اللغة العربية الفصيحة',
      htmlLangAttr: 'ar',
      isLtr: false,
    };
  }

  // 2) مواد اللغات الأجنبية (اللغة الأولى والثانية — لا تتأثر بنوع المدرسة حكومي أو لغات):
  //    يُكتب محتوى البحث العلمي الخاص بها بالكامل بنفس لغتها مع بقاء الاستمارات الوزارية بالعربية عند الحاجة.
  if (norm.includes('ايطال') || /\bitalian\b|\bitaliano\b/i.test(norm)) {
    return {
      code: 'IT',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Academic Italian',
      targetLanguageNative: 'Italiano',
      targetLanguageNameAr: 'اللغة الإيطالية',
      htmlLangAttr: 'it',
      isLtr: true,
    };
  }

  if (
    norm.includes('اسبان') ||
    /\bspanish\b|\bespa[nñ]ol\b/i.test(norm)
  ) {
    return {
      code: 'ES',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Academic Spanish',
      targetLanguageNative: 'Español',
      targetLanguageNameAr: 'اللغة الإسبانية',
      htmlLangAttr: 'es',
      isLtr: true,
    };
  }

  if (
    norm.includes('صين') ||
    /\bchinese\b|\bmandarin\b/i.test(norm) ||
    /[\u4E00-\u9FFF]/.test(rawSubject)
  ) {
    return {
      code: 'ZH',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Academic Mandarin Chinese',
      targetLanguageNative: '中文',
      targetLanguageNameAr: 'اللغة الصينية',
      htmlLangAttr: 'zh',
      isLtr: true,
    };
  }

  if (
    norm.includes('المان') ||
    norm.includes('german') ||
    norm.includes('deutsch')
  ) {
    return {
      code: 'DE',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: resolvedStudySystem === 'ARABIC',
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Academic German',
      targetLanguageNative: 'Deutsch',
      targetLanguageNameAr: 'اللغة الألمانية',
      htmlLangAttr: 'de',
      isLtr: true,
    };
  }

  if (
    norm.includes('فرنس') ||
    norm.includes('french') ||
    norm.includes('français') ||
    norm.includes('francais')
  ) {
    return {
      code: 'FR',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: resolvedStudySystem === 'ARABIC',
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Academic French',
      targetLanguageNative: 'Français',
      targetLanguageNameAr: 'اللغة الفرنسية',
      htmlLangAttr: 'fr',
      isLtr: true,
    };
  }

  if (norm.includes('انجليز') || /\benglish\b/i.test(norm)) {
    return {
      code: 'EN',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: resolvedStudySystem === 'ARABIC',
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: 'Standard Academic English',
      targetLanguageNative: 'English',
      targetLanguageNameAr: 'اللغة الإنجليزية',
      htmlLangAttr: 'en',
      isLtr: true,
    };
  }

  const otherForeign = detectNamedOtherForeignLanguage(rawSubject, norm);
  if (otherForeign) {
    return {
      code: 'FOREIGN',
      category: 'FOREIGN_LANGUAGE',
      isForeignLanguageSubject: true,
      isSpecializationSubject: false,
      keepMinistryFormsArabic: true,
      studySystem: resolvedStudySystem,
      targetLanguageNameEn: otherForeign.nameEn,
      targetLanguageNative: otherForeign.nameNative,
      targetLanguageNameAr: otherForeign.nameAr,
      htmlLangAttr: otherForeign.htmlLang,
      isLtr: true,
    };
  }

  // 3) مواد التخصص فقط (البرمجة، الفيزياء، الكيمياء، الأحياء، الرياضيات، إلخ):
  //    - شعبة لغات -> إنجليزي أكاديمي 100% (بما يشمل اسم المادة وكل أقسام البحث العلمي)
  //    - شعبة حكومي / عربي -> عربية فصيحة 100%
  //    ولا نُخمّن من عنوان المشروع أو واجهة الموقع أبداً.
  const hasEnglishSpecializationToken =
    norm.includes('لغات') ||
    /\b(math(?:ematics)?|pure\s+math(?:ematics)?|applied\s+math(?:ematics)?|calculus|algebra|geometry|mechanics|statistics|physics|chemistry|biology|integrated\s+sciences?|geology|computer\s+science|programming|ict|science|geography|psychology|sociology|philosophy|logic|business|economics|accounting|financial\s+math(?:ematics)?)\b/i.test(
      norm
    );

  const isLanguagesTrackSpecialization = explicitArabicTrack
    ? false
    : explicitLanguagesTrack ||
      hasEnglishSpecializationToken ||
      isLanguagesSchoolContext(normContext);

  if (isLanguagesTrackSpecialization) {
    return {
      code: 'EN',
      category: 'SPECIALIZATION',
      isForeignLanguageSubject: false,
      isSpecializationSubject: true,
      keepMinistryFormsArabic: false,
      studySystem: 'LANGUAGES',
      targetLanguageNameEn: 'Standard Academic English',
      targetLanguageNative: 'English',
      targetLanguageNameAr: 'اللغة الإنجليزية الأكاديمية',
      htmlLangAttr: 'en',
      isLtr: true,
    };
  }

  return {
    code: 'AR',
    category: 'SPECIALIZATION',
    isForeignLanguageSubject: false,
    isSpecializationSubject: true,
    keepMinistryFormsArabic: false,
    studySystem: 'ARABIC',
    targetLanguageNameEn: 'Modern Standard Arabic',
    targetLanguageNative: 'العربية الفصحى',
    targetLanguageNameAr: 'اللغة العربية الفصيحة',
    htmlLangAttr: 'ar',
    isLtr: false,
  };
}

export function detectResearchLanguage(
  subject: string,
  contextOrInput: string | LanguageResolutionContext = ''
): ResearchLanguage {
  return resolveResearchLanguageSpec(subject, contextOrInput).code;
}

export function isEnglishSubject(subject: string, contextText = ''): boolean {
  return detectResearchLanguage(subject, contextText) === 'EN';
}

export function isFrenchSubject(subject: string, contextText = ''): boolean {
  return detectResearchLanguage(subject, contextText) === 'FR';
}

export function isGermanSubject(subject: string, contextText = ''): boolean {
  return detectResearchLanguage(subject, contextText) === 'DE';
}

const ADMIN_PLACEHOLDER_PATTERNS = [
  'مدير منصة بكالوريا',
  'مدير المنصة',
  'مدير النظام',
  'أدمن',
  'ادمن',
  'admin',
  'platform manager',
  'baccalaureate admin',
];

export function isDisallowedPlaceholderName(name: string | null | undefined): boolean {
  if (isEmptyOrNoSubQuestion(name)) return true;
  const norm = normalizeDetectionString(String(name || '')).replace(/\s+/g, ' ').trim();
  if (!norm) return true;
  return ADMIN_PLACEHOLDER_PATTERNS.some((pattern) => {
    const pNorm = normalizeDetectionString(pattern);
    return norm === pNorm || norm.includes(pNorm);
  });
}

const ARABIC_TO_LATIN_DIGITS: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '٫': '.',
  '٬': ',',
};

const ARABIC_COMMON_TERMS_EN: Array<[RegExp, string]> = [
  [/جمهورية\s+مصر\s+العربية/g, 'Arab Republic of Egypt'],
  [/وزارة\s+التربية\s+والتعليم(?:\s+والتعليم\s+الفني)?/g, 'Ministry of Education'],
  [/بنك\s+المعرفة\s+المصري/g, 'Egyptian Knowledge Bank'],
  [/الصف\s+الثاني\s+(?:الثانوي|بكالوريا)/g, 'Grade 2 Baccalaureate'],
  [/البكالوريا\s+المصرية/g, 'Egyptian Baccalaureate'],
  [/[إا]دار[ةه]\s+(.+?)\s+التعليمي[ةه]/g, '$1 Educational Administration'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]\s+الرسمي[ةه]\s+للغات/g, '$1 Official Language Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]\s+التجريبي[ةه]\s+للغات/g, '$1 Experimental Language Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+الرسمي[ةه]\s+للغات/g, '$1 Official Language School'],
  [/مدرس[ةه]\s+(.+?)\s+التجريبي[ةه]\s+للغات/g, '$1 Experimental Language School'],
  [/مدرس[ةه]\s+(.+?)\s+الخاص[ةه]\s+للغات/g, '$1 Private Language School'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]\s+المشترك[ةه]/g, '$1 Co-Ed Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]\s+بنين/g, '$1 Boys Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]\s+بنات/g, '$1 Girls Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+الثانوي[ةه]/g, '$1 Secondary School'],
  [/مدرس[ةه]\s+(.+?)\s+للغات/g, '$1 Language School'],
  [/للغات/g, 'Languages'],
  [/الرسمي[ةه]/g, 'Official'],
  [/التجريبي[ةه]/g, 'Experimental'],
  [/الخاص[ةه]/g, 'Private'],
  [/المشترك[ةه]/g, 'Co-Ed'],
  [/الثانوي[ةه]/g, 'Secondary'],
  [/مدرس[ةه]/g, 'School'],
  [/[إا]دار[ةه]/g, 'Administration'],
  [/التعليمي[ةه]/g, 'Educational'],
  [/محافظة/g, 'Governorate'],
  [/بنين/g, 'Boys'],
  [/بنات/g, 'Girls'],
  [/القاهرة\s+الجديدة/g, 'New Cairo'],
  [/القاهرة/g, 'Cairo'],
  [/الجيزة/g, 'Giza'],
  [/الإسكندرية|الاسكندرية/g, 'Alexandria'],
  [/الدقهلية/g, 'Dakahlia'],
  [/الشرقية/g, 'Sharqia'],
  [/القليوبية/g, 'Qalyubia'],
  [/المنوفية/g, 'Monufia'],
  [/الغربية/g, 'Gharbia'],
  [/البحيرة/g, 'Beheira'],
  [/كفر\s+الشيخ/g, 'Kafr El-Sheikh'],
  [/دمياط/g, 'Damietta'],
  [/بورسعيد/g, 'Port Said'],
  [/الإسماعيلية|الاسماعيلية/g, 'Ismailia'],
  [/السويس/g, 'Suez'],
  [/الفيوم/g, 'Fayoum'],
  [/بني\s+سويف/g, 'Beni Suef'],
  [/المنيا/g, 'Minya'],
  [/أسيوط|اسيوط/g, 'Assiut'],
  [/سوهاج/g, 'Sohag'],
  [/قنا/g, 'Qena'],
  [/الأقصر|الاقصر/g, 'Luxor'],
  [/أسوان|اسوان/g, 'Aswan'],
  [/البحر\s+الأحمر/g, 'Red Sea'],
  [/مطروح/g, 'Matrouh'],
  [/شمال\s+سيناء/g, 'North Sinai'],
  [/جنوب\s+سيناء/g, 'South Sinai'],
  [/الوادي\s+الجديد/g, 'New Valley'],
  [/6\s*أكتوبر|السادس\s+من\s+أكتوبر/g, '6th of October'],
  [/الشيخ\s+زايد/g, 'Sheikh Zayed'],
  [/المعادي/g, 'Maadi'],
  [/مصر\s+الجديدة/g, 'Heliopolis'],
  [/مدينة\s+نصر/g, 'Nasr City'],
  [/شبرا/g, 'Shubra'],
  [/الدقي/g, 'Dokki'],
  [/العجوزة/g, 'Agouza'],
  [/الهرم/g, 'Haram'],
  [/المهندسين/g, 'Mohandessin'],
  [/\bشرق\b/g, 'East'],
  [/\bغرب\b/g, 'West'],
  [/\bشمال\b/g, 'North'],
  [/\bجنوب\b/g, 'South'],
  [/\bوسط\b/g, 'Central'],
  [/فريق/g, 'Team'],
  [/مجموعة/g, 'Group'],
  [/أ\.?\s*د\.?/g, 'Prof.'],
  [/د\.\s*/g, 'Dr. '],
  [/أ\/\s*|أ\.\s*/g, 'Mr./Ms. '],
  [/مستر\s*/g, 'Mr. '],
  [/مس\s*/g, 'Ms. '],
  [/منهج\s+اللغة\s+ال[إا]نجليزية/g, 'English curriculum'],
  [/مادة\s+اللغة\s+ال[إا]نجليزية/g, 'English'],
  [/اللغة\s+ال[إا]نجليزية/g, 'English'],
  [/ال[إا]نجليزي(?:ة)?/g, 'English'],
];

const ARABIC_CHAR_MAP: Record<string, string> = {
  أ: 'a',
  إ: 'e',
  آ: 'a',
  ا: 'a',
  ب: 'b',
  ت: 't',
  ث: 'th',
  ج: 'g',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'z',
  ر: 'r',
  ز: 'z',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'd',
  ط: 't',
  ظ: 'z',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  ه: 'h',
  ة: 'a',
  و: 'o',
  ي: 'y',
  ى: 'a',
  ئ: 'e',
  ؤ: 'o',
  ء: '',
};

const EGYPTIAN_ARABIC_NAME_DICT: Record<string, string> = {
  محمد: 'Mohamed',
  احمد: 'Ahmed',
  أحمد: 'Ahmed',
  محمود: 'Mahmoud',
  ابراهيم: 'Ibrahim',
  إبراهيم: 'Ibrahim',
  حسن: 'Hassan',
  حسين: 'Hussein',
  علي: 'Ali',
  عمر: 'Omar',
  عمرو: 'Amr',
  يوسف: 'Youssef',
  ادهم: 'Adham',
  أدهم: 'Adham',
  ياسر: 'Yasser',
  حماد: 'Hammad',
  جاسر: 'Gasser',
  سمير: 'Samir',
  فاروق: 'Farouk',
  مصطفى: 'Mostafa',
  مصطفي: 'Mostafa',
  حمزة: 'Hamza',
  حمزه: 'Hamza',
  ربيع: 'Rabie',
  حليم: 'Halim',
  حليمة: 'Halima',
  حليمه: 'Halima',
  عبد: 'Abdel',
  عبدالله: 'Abdullah',
  عبدالرحمن: 'Abdelrahman',
  عبدالمجيد: 'Abdelmagid',
  عبدالمقصود: 'Abdelmaksoud',
  المقصود: 'El-Maksoud',
  المجيد: 'El-Magid',
  الرحمن: 'El-Rahman',
  الله: 'Allah',
  خالد: 'Khaled',
  طارق: 'Tarek',
  كريم: 'Karim',
  زياد: 'Ziad',
  علاء: 'Alaa',
  سليم: 'Selim',
  حمدي: 'Hamdy',
  ابوالوفا: 'Abo El-Wafa',
  طه: 'Taha',
  سعيد: 'Saeed',
  عادل: 'Adel',
  مريم: 'Mariam',
  سارة: 'Sara',
  ساره: 'Sara',
  نور: 'Nour',
  سلمى: 'Salma',
  سلمي: 'Salma',
  منة: 'Menna',
  منه: 'Menna',
  فاطمة: 'Fatma',
  فاطمه: 'Fatma',
  ملك: 'Malak',
  حنين: 'Haneen',
  كنزي: 'Kenzy',
  رقية: 'Roqaya',
  رقيه: 'Roqaya',
  جومانا: 'Jomana',
  حبيبة: 'Habiba',
  حبيبه: 'Habiba',
  شريف: 'Sherif',
  وليد: 'Walid',
  تامر: 'Tamer',
  هشام: 'Hesham',
  مصري: 'Masry',
  الاورمان: 'El-Orman',
  الأورمان: 'El-Orman',
  اورمان: 'Orman',
  الحديثة: 'El-Haditha',
  الحديثه: 'El-Haditha',
  حديثة: 'Haditha',
  هرم: 'Haram',
  الهرم: 'El-Haram',
  المستقبل: 'El-Mostaqbal',
  النيل: 'El-Nile',
  السلام: 'El-Salam',
  النصر: 'El-Nasr',
  الشروق: 'El-Shorouk',
  العبور: 'El-Obour',
  السادات: 'El-Sadat',
  سانت: 'Saint',
  فاطيما: 'Fatima',
  بورسعيد: 'Port Said',
  المتحدة: 'United',
  القومية: 'El-Qawmia',
  الأهرام: 'El-Ahram',
  الاهرام: 'El-Ahram',
  أكتوبر: 'October',
  اكتوبر: 'October',
};

function transliterateArabicWordToLatin(word: string): string {
  const clean = word.replace(/[ًٌٍَُِّْـ]/g, '').trim();
  if (!clean) return '';
  if (EGYPTIAN_ARABIC_NAME_DICT[clean]) {
    return EGYPTIAN_ARABIC_NAME_DICT[clean];
  }
  const normalizedKey = clean.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه');
  if (EGYPTIAN_ARABIC_NAME_DICT[normalizedKey]) {
    return EGYPTIAN_ARABIC_NAME_DICT[normalizedKey];
  }
  let prefix = '';
  let stem = clean;
  if (stem.startsWith('ال') && stem.length > 3) {
    prefix = 'El-';
    stem = stem.slice(2);
    if (EGYPTIAN_ARABIC_NAME_DICT[stem]) {
      return `El-${EGYPTIAN_ARABIC_NAME_DICT[stem]}`;
    }
  }
  let out = '';
  for (let i = 0; i < stem.length; i += 1) {
    const ch = stem[i];
    if (ARABIC_TO_LATIN_DIGITS[ch] !== undefined) {
      out += ARABIC_TO_LATIN_DIGITS[ch];
    } else if (ARABIC_CHAR_MAP[ch] !== undefined) {
      out += ARABIC_CHAR_MAP[ch];
    } else if (/[A-Za-z0-9'-]/.test(ch)) {
      out += ch;
    }
  }
  const combined = `${prefix}${out}`.replace(/aa+/g, 'a').replace(/yy+/g, 'y');
  if (!combined) return '';
  return combined.charAt(0).toUpperCase() + combined.slice(1);
}

export function transliterateArabicToLatin(text: string): string {
  if (!text) return '';
  let out = String(text)
    .replace(/[٠-٩٫٬]/g, (d) => ARABIC_TO_LATIN_DIGITS[d] || d)
    .replace(/؛/g, ';')
    .replace(/،/g, ',')
    .replace(/؟/g, '?')
    .replace(/[«»]/g, '"');

  for (const [pattern, replacement] of ARABIC_COMMON_TERMS_EN) {
    out = out.replace(pattern, ` ${replacement} `);
  }

  out = out.replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g, (segment) => {
    const words = segment
      .trim()
      .split(/\s+/)
      .map((w) => transliterateArabicWordToLatin(w))
      .filter(Boolean);
    return words.length > 0 ? ` ${words.join(' ')} ` : ' ';
  });

  // إزالة أي حروف عربية متبقية نهائياً
  out = out
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g, ' ')
    .replace(/\s+([,;:.!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out;
}

export function preserveLiteralUserText(
  value: string | null | undefined
): string {
  return String(value ?? '')
    .replace(/\uFFFD/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isEmptyOrNoSubQuestion(value: unknown): boolean {
  const s = preserveLiteralUserText(typeof value === 'string' ? value : String(value ?? ''));
  if (!s) return true;
  const norm = s
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[.,:;!؟?\-_/\s]+/g, ' ')
    .trim();
  return (
    !norm ||
    norm === 'لا يوجد' ||
    norm === 'لايوجد' ||
    norm === 'لا توجد' ||
    norm === 'لاتوجد' ||
    norm === 'غير محدد' ||
    norm === 'بدون' ||
    norm === 'none' ||
    norm === 'n a' ||
    norm === 'na' ||
    norm === 'nil' ||
    norm === 'null' ||
    norm === 'undefined'
  );
}

export function sanitizePersonNameForLang(
  name: string | null | undefined,
  lang: ResearchLanguage,
  fallbackIfDisallowed = true
): string {
  const clean = preserveLiteralUserText(name);
  if (!clean || (fallbackIfDisallowed && isDisallowedPlaceholderName(clean))) {
    if (lang === 'EN') return 'Student Researcher';
    if (lang === 'FR') return 'Élève chercheur';
    if (lang === 'DE') return 'Schülerforscher';
    if (lang === 'IT') return 'Studente Ricercatore';
    if (lang === 'ES') return 'Estudiante Investigador';
    if (lang === 'ZH') return '研究学生';
    if (lang === 'FOREIGN') return 'Student Researcher';
    return 'الطالب الباحث';
  }
  if (lang === 'AR') {
    return clean;
  }
  if (!hasArabicLetters(clean)) {
    return clean;
  }
  if (lang === 'EN' || lang === 'FR' || lang === 'DE' || lang === 'IT' || lang === 'ES') {
    const latin = transliterateArabicToLatin(clean);
    if (latin) return latin;
    if (lang === 'FR') return 'Élève chercheur';
    if (lang === 'DE') return 'Schülerforscher';
    if (lang === 'IT') return 'Studente Ricercatore';
    if (lang === 'ES') return 'Estudiante Investigador';
    return 'Student Researcher';
  }
  if (lang === 'ZH' || lang === 'FOREIGN') {
    if (/[\u0600-\u06FF]/.test(clean) && !/[^\u0600-\u06FF\s\d\-.,]/.test(clean)) {
      return transliterateArabicToLatin(clean) || (lang === 'ZH' ? '研究学生' : 'Student Researcher');
    }
    return clean;
  }
  return clean;
}

export function getLocalizedSubjectLabel(
  subject: string,
  lang: ResearchLanguage
): string {
  const clean = String(subject || '').trim();
  const norm = normalizeDetectionString(clean);
  if (lang === 'EN') {
    if (!clean || norm.includes('انجليز') || norm.includes('english')) {
      return 'English';
    }
    if (norm.includes('علوم متكامله') || norm.includes('integrated science')) {
      return 'Integrated Sciences';
    }
    if ((norm.includes('رياضيات') && norm.includes('بحت')) || norm.includes('pure math')) {
      return 'Pure Mathematics';
    }
    if ((norm.includes('رياضيات') && norm.includes('تطبيق')) || norm.includes('applied math')) {
      return 'Applied Mathematics';
    }
    if (
      (norm.includes('رياضيات') && norm.includes('مال')) ||
      norm.includes('محاسبه') ||
      norm.includes('accounting')
    ) {
      return 'Accounting & Financial Mathematics';
    }
    if (norm.includes('اداره الاعمال') || norm.includes('اداره اعمال') || norm.includes('اقتصاد') || norm.includes('business') || norm.includes('economics')) {
      return 'Business Administration & Economics';
    }
    if (norm.includes('رياضيات') || norm.includes('رياضه') || /\bmath/i.test(norm)) {
      return 'Mathematics';
    }
    if (norm.includes('احصاء') || norm.includes('statistics')) {
      return 'Statistics';
    }
    if (norm.includes('فيزياء') || norm.includes('physics')) {
      return 'Physics';
    }
    if (norm.includes('كيمياء') || norm.includes('chemistry')) {
      return 'Chemistry';
    }
    if (norm.includes('احياء') || norm.includes('biology')) {
      return 'Biology';
    }
    if (norm.includes('جيولوجيا') || norm.includes('geology')) {
      return 'Geology';
    }
    if (norm.includes('برمجه') && !norm.includes('حاسب') && !norm.includes('computer')) {
      return 'Programming';
    }
    if (norm.includes('برمجه') || norm.includes('حاسب') || norm.includes('computer') || norm.includes('programming')) {
      return 'Programming & Computer Science';
    }
    if (norm.includes('تاريخ') || norm.includes('history')) {
      return 'History';
    }
    if (norm.includes('جغرافيا') || norm.includes('geography')) {
      return 'Geography & Development';
    }
    if (norm.includes('علم نفس') || norm.includes('علم النفس') || norm.includes('اجتماع') || norm.includes('psychology') || norm.includes('sociology')) {
      return 'Psychology & Sociology';
    }
    if (norm.includes('فلسفه') || norm.includes('منطق') || norm.includes('philosophy') || norm.includes('logic')) {
      return 'Philosophy & Logic';
    }
    if (norm.includes('تربيه وطنيه') || norm.includes('civic') || norm.includes('national education')) {
      return 'Civic Education';
    }
    const noLangTag = clean.replace(/\(?\s*لغات\s*\)?/g, '').trim();
    const latin = transliterateArabicToLatin(noLangTag);
    return latin || 'Academic Subject';
  }
  if (lang === 'FR') {
    if (
      !clean ||
      norm.includes('فرنس') ||
      norm.includes('french') ||
      norm.includes('français') ||
      norm.includes('francais')
    ) {
      return 'Français';
    }
    const noLangTag = clean.replace(/\(?\s*لغات\s*\)?/g, '').trim();
    return transliterateArabicToLatin(noLangTag) || 'Matière académique';
  }
  if (lang === 'DE') {
    if (
      !clean ||
      norm.includes('المان') ||
      norm.includes('german') ||
      norm.includes('deutsch')
    ) {
      return 'Deutsch';
    }
    const noLangTag = clean.replace(/\(?\s*لغات\s*\)?/g, '').trim();
    return transliterateArabicToLatin(noLangTag) || 'Unterrichtsfach';
  }
  if (lang === 'IT') {
    if (!clean || norm.includes('ايطال') || /\bitalian\b|\bitaliano\b/i.test(norm)) {
      return 'Italiano';
    }
    const noLangTag = clean.replace(/\(?\s*لغات\s*\)?/g, '').trim();
    return transliterateArabicToLatin(noLangTag) || 'Lingua Italiana';
  }
  if (lang === 'ES') {
    if (!clean || norm.includes('اسبان') || /\bspanish\b|\bespa[nñ]ol\b/i.test(norm)) {
      return 'Español';
    }
    const noLangTag = clean.replace(/\(?\s*لغات\s*\)?/g, '').trim();
    return transliterateArabicToLatin(noLangTag) || 'Lengua Española';
  }
  if (lang === 'ZH') {
    if (!clean || norm.includes('صين') || /\bchinese\b|\bmandarin\b/i.test(norm) || /[\u4E00-\u9FFF]/.test(clean)) {
      return '中文';
    }
    return clean.replace(/\(?\s*لغات\s*\)?/g, '').trim() || '中文';
  }
  if (lang === 'FOREIGN') {
    const named = detectNamedOtherForeignLanguage(clean, norm);
    if (named) return named.nameNative;
    return clean.replace(/\(?\s*لغات\s*\)?/g, '').trim() || 'Foreign Language';
  }
  // المسار العربي أو المواد الثابتة بالعربية: تعريب أي تسمية إنجليزية شائعة لمادة تخصص أو للتاريخ
  if (norm === 'history (لغات)' || norm === 'history' || norm === 'تاريخ' || norm === 'التاريخ') {
    return 'التاريخ';
  }
  if (norm.includes('integrated science')) return 'العلوم المتكاملة';
  if (norm.includes('pure math')) return 'الرياضيات البحتة';
  if (norm.includes('applied math')) return 'الرياضيات التطبيقية';
  if (norm.includes('accounting') || norm.includes('financial math')) return 'المحاسبة والرياضيات المالية';
  if (norm.includes('business') || norm.includes('economics')) return 'إدارة الأعمال والاقتصاد';
  if (/\bmath/i.test(norm)) return 'الرياضيات';
  if (norm.includes('statistics')) return 'الإحصاء';
  if (norm.includes('physics')) return 'الفيزياء';
  if (norm.includes('chemistry')) return 'الكيمياء';
  if (norm.includes('biology')) return 'الأحياء';
  if (norm.includes('geology')) return 'الجيولوجيا';
  if (norm.includes('programming') || norm.includes('computer science') || norm === 'ict') return 'البرمجة';
  if (norm.includes('geography')) return 'الجغرافيا والتنمية';
  if (norm.includes('psychology') || norm.includes('sociology')) return 'علم النفس والاجتماع';
  if (norm.includes('philosophy') || norm.includes('logic')) return 'الفلسفة والمنطق';
  return clean.replace(/\(?\s*لغات\s*\)?/g, '').trim() || clean;
}

const ARABIC_WORD_EXACT_FIXES: Record<string, string> = {
  // أخطاء مطبعية وتداخل كلمات مرصودة فعلياً في مخرجات سابقة
  وتسعواربعيل: 'وتسعمائة وأربعة عشر',
  وتسعواربعين: 'وتسعمائة وأربعين',
  وتسعمائه: 'وتسعمائة',
  ابلاطً: 'طالباً',
  امامتً: 'إمامةً',
  ادادتماً: 'إدامةً',
  // همزات القطع والوصل الشائعة غير الملتبسة
  الى: 'إلى',
  او: 'أو',
  اذا: 'إذا',
  انها: 'إنها',
  انه: 'إنه',
  انهم: 'إنهم',
  اننا: 'إننا',
  ايضا: 'أيضاً',
  اصبح: 'أصبح',
  اصبحت: 'أصبحت',
  اثناء: 'أثناء',
  اكثر: 'أكثر',
  اهم: 'أهم',
  اهميه: 'أهمية',
  اهمية: 'أهمية',
  الاهمية: 'الأهمية',
  الاهميه: 'الأهمية',
  امام: 'أمام',
  اجل: 'أجل',
  احد: 'أحد',
  احدى: 'إحدى',
  احدي: 'إحدى',
  اخرى: 'أخرى',
  اخري: 'أخرى',
  الاخري: 'الأخرى',
  اول: 'أول',
  اولا: 'أولاً',
  ثانيا: 'ثانياً',
  ثالثا: 'ثالثاً',
  رابعا: 'رابعاً',
  اخيرا: 'أخيراً',
  اعلان: 'إعلان',
  اعلام: 'إعلام',
  اعلامي: 'إعلامي',
  اعلاميه: 'إعلامية',
  اعلامية: 'إعلامية',
  ادارة: 'إدارة',
  اداره: 'إدارة',
  الاداره: 'الإدارة',
  الادارة: 'الإدارة',
  احوال: 'أحوال',
  اساسا: 'أساساً',
  اساسيا: 'أساسياً',
  استاذ: 'أستاذ',
  انسان: 'إنسان',
  انساني: 'إنساني',
  انسانيه: 'إنسانية',
  انسانية: 'إنسانية',
  انتاج: 'إنتاج',
  ايجاد: 'إيجاد',
  ايضاح: 'إيضاح',
  اعداد: 'إعداد',
  انشاء: 'إنشاء',
  اسهام: 'إسهام',
  ابراز: 'إبراز',
  ادراك: 'إدراك',
  اطار: 'إطار',
  اقليمي: 'إقليمي',
  افاق: 'آفاق',
  اثار: 'آثار',
  الاثار: 'الآثار',
  الاهداف: 'الأهداف',
  الاساس: 'الأساس',
  الاساسي: 'الأساسي',
  الاساسى: 'الأساسي',
  الاساسيه: 'الأساسية',
  الاساسية: 'الأساسية',
  الاسرة: 'الأسرة',
  الاسره: 'الأسرة',
  الاسكندريه: 'الإسكندرية',
  الاسكندرية: 'الإسكندرية',
  الاسلامي: 'الإسلامي',
  الاسلاميه: 'الإسلامية',
  الاسلامية: 'الإسلامية',
  الاحداث: 'الأحداث',
  الاشكال: 'الأشكال',
  الافراد: 'الأفراد',
  الامم: 'الأمم',
  الانسان: 'الإنسان',
  الانسانية: 'الإنسانية',
  الانسانيه: 'الإنسانية',
  الانتاج: 'الإنتاج',
  الاقتصاد: 'الاقتصاد',
  الاعتماد: 'الاعتماد',
  الاعلام: 'الإعلام',
  الاعمال: 'الأعمال',
  الابحاث: 'الأبحاث',
  الادوات: 'الأدوات',
  الاولى: 'الأولى',
  الاولي: 'الأولى',
  اولي: 'أولى',
  // التاء المربوطة والهاء المربوطة
  المدرسه: 'المدرسة',
  مدرسه: 'مدرسة',
  الثانويه: 'الثانوية',
  ثانويه: 'ثانوية',
  المشتركه: 'المشتركة',
  مشتركه: 'مشتركة',
  الحضاره: 'الحضارة',
  حضاره: 'حضارة',
  المصريه: 'المصرية',
  مصريه: 'مصرية',
  العربيه: 'العربية',
  عربيه: 'عربية',
  الدراسه: 'الدراسة',
  دراسه: 'دراسة',
  التربيه: 'التربية',
  تربيه: 'تربية',
  المعرفه: 'المعرفة',
  معرفه: 'معرفة',
  المدينه: 'المدينة',
  مدينه: 'مدينة',
  القاهره: 'القاهرة',
  الجيزه: 'الجيزة',
  المنوفيه: 'المنوفية',
  الشرقيه: 'الشرقية',
  الغربيه: 'الغربية',
  الدقهليه: 'الدقهلية',
  البحيره: 'البحيرة',
  القليوبيه: 'القليوبية',
  نتيجه: 'نتيجة',
  طريقه: 'طريقة',
  وسيله: 'وسيلة',
  مشكله: 'مشكلة',
  ظاهره: 'ظاهرة',
  علاقه: 'علاقة',
  قضيه: 'قضية',
  تجربه: 'تجربة',
  حاله: 'حالة',
  نسبه: 'نسبة',
  عينه: 'عينة',
  مرحله: 'مرحلة',
  مجموعه: 'مجموعة',
  لجنه: 'لجنة',
  دوله: 'دولة',
  حكومه: 'حكومة',
  جامعه: 'جامعة',
  مكتبه: 'مكتبة',
  صحيفه: 'صحيفة',
  مجله: 'مجلة',
  لغه: 'لغة',
  ثقافه: 'ثقافة',
  تنميه: 'تنمية',
  رؤيه: 'رؤية',
  خطه: 'خطة',
  ورقه: 'ورقة',
  صفحه: 'صفحة',
  فقره: 'فقرة',
  نقطه: 'نقطة',
  فكره: 'فكرة',
  صوره: 'صورة',
  بيئه: 'بيئة',
  ماده: 'مادة',
  علميه: 'علمية',
  عمليه: 'عملية',
  اجتماعيه: 'اجتماعية',
  تاريخيه: 'تاريخية',
  سياسيه: 'سياسية',
  اقتصاديه: 'اقتصادية',
  تعليميه: 'تعليمية',
  ميدانيه: 'ميدانية',
  بحثيه: 'بحثية',
  حقيقيه: 'حقيقية',
  واقعيه: 'واقعية',
  اساسيه: 'أساسية',
  رئيسيه: 'رئيسية',
  فرعيه: 'فرعية',
  مباشره: 'مباشرة',
  مختلفه: 'مختلفة',
  متعدده: 'متعددة',
  متنوعه: 'متنوعة',
  حديثه: 'حديثة',
  قديمه: 'قديمة',
  كبيره: 'كبيرة',
  صغيره: 'صغيرة',
  جديده: 'جديدة',
  مهمه: 'مهمة',
  سليمه: 'سليمة',
  دقيقه: 'دقيقة',
  واضحه: 'واضحة',
  شامله: 'شاملة',
  فصيحه: 'فصيحة',
  موثوقه: 'موثوقة',
  جيده: 'جيدة',
  // الألف المقصورة والياء
  حتي: 'حتى',
  متي: 'متى',
  لدي: 'لدى',
  مدي: 'مدى',
  مستوي: 'مستوى',
  محتوي: 'محتوى',
  معني: 'معنى',
  مبني: 'مبنى',
  مقتضي: 'مقتضى',
  منتدي: 'منتدى',
  التى: 'التي',
  الذى: 'الذي',
  فى: 'في',
  هى: 'هي',
  وهى: 'وهي',
  التالى: 'التالي',
  العالمى: 'العالمي',
  المصرى: 'المصري',
  الوطنى: 'الوطني',
  العلمى: 'العلمي',
  المدرسى: 'المدرسي',
  البحثى: 'البحثي',
  التاريخى: 'التاريخي',
  الاجتماعى: 'الاجتماعي',
  الثقافى: 'الثقافي',
  الاقتصادى: 'الاقتصادي',
  السياسى: 'السياسي',
  التعليمى: 'التعليمي',
  الدولى: 'الدولي',
  المحلى: 'المحلي',
  العملى: 'العملي',
  النظرى: 'النظري',
  التطبيقى: 'التطبيقي',
  الميدانى: 'الميداني',
  الرئيسى: 'الرئيسي',
  الفرعى: 'الفرعي',
  الثانى: 'الثاني',
  الماضى: 'الماضي',
  الحالى: 'الحالي',
  الاداء: 'الأداء',
  الاسلوب: 'الأسلوب',
  الاساليب: 'الأساليب',
  الاشخاص: 'الأشخاص',
  الامور: 'الأمور',
  الاحيان: 'الأحيان',
  الاليات: 'الآليات',
  الابناء: 'الأبناء',
  الافكار: 'الأفكار',
  الاوقات: 'الأوقات',
  الاكبر: 'الأكبر',
  الاقل: 'الأقل',
  الاعلى: 'الأعلى',
  الاعلي: 'الأعلى',
  الادنى: 'الأدنى',
  الادني: 'الأدنى',
  الاجابه: 'الإجابة',
  الاجابة: 'الإجابة',
  الاسئله: 'الأسئلة',
  الاسئلة: 'الأسئلة',
  الامثله: 'الأمثلة',
  الامثلة: 'الأمثلة',
  الانشطه: 'الأنشطة',
  الانشطة: 'الأنشطة',
  الاجهزه: 'الأجهزة',
  الاجهزة: 'الأجهزة',
  المشاركه: 'المشاركة',
  المتابعه: 'المتابعة',
  المدرسيه: 'المدرسية',
  الجامعيه: 'الجامعية',
  الطلابيه: 'الطلابية',
  البيئيه: 'البيئية',
  المعاصره: 'المعاصرة',
  الحاليه: 'الحالية',
  الماضيه: 'الماضية',
  القادمه: 'القادمة',
  السابقه: 'السابقة',
  التاليه: 'التالية',
  الاخيره: 'الأخيرة',
  القصيره: 'القصيرة',
  الطويله: 'الطويلة',
  الخاصه: 'الخاصة',
  العامه: 'العامة',
  التقليديه: 'التقليدية',
  الرقميه: 'الرقمية',
  الالكترونيه: 'الإلكترونية',
  الإلكترونيه: 'الإلكترونية',
  الرياضيه: 'الرياضية',
  الفيزيائيه: 'الفيزيائية',
  الكيميائيه: 'الكيميائية',
  التجريبيه: 'التجريبية',
  التطبيقيه: 'التطبيقية',
  النظريه: 'النظرية',
  المعرفيه: 'المعرفية',
  المهاريه: 'المهارية',
  السلوكيه: 'السلوكية',
  النفسيه: 'النفسية',
  الفكريه: 'الفكرية',
  الاخلاقيه: 'الأخلاقية',
  المجتمعيه: 'المجتمعية',
  الاسريه: 'الأسرية',
  الايجابيه: 'الإيجابية',
  السلبيه: 'السلبية',
  ايجابيه: 'إيجابية',
  سلبيه: 'سلبية',
  ايجابية: 'إيجابية',
  سلبية: 'سلبية',
  احصائيه: 'إحصائية',
  احصائية: 'إحصائية',
  اكاديميه: 'أكاديمية',
  أكاديميه: 'أكاديمية',
  منهجيه: 'منهجية',
  فاعليه: 'فاعلية',
  كفاءه: 'كفاءة',
  انتاجيه: 'إنتاجية',
  رعايه: 'رعاية',
  حمايه: 'حماية',
  وقايه: 'وقاية',
  بدايه: 'بداية',
  نهايه: 'نهاية',
  قراءه: 'قراءة',
  كتابه: 'كتابة',
  توعيه: 'توعية',
  الاحياء: 'الأحياء',
};

const ENGLISH_WORD_EXACT_FIXES: Record<string, string> = {
  teh: 'the',
  recieve: 'receive',
  seperate: 'separate',
  occured: 'occurred',
  untill: 'until',
  langauge: 'language',
  eduction: 'education',
  knowlege: 'knowledge',
  studnets: 'students',
  reasearch: 'research',
  enviroment: 'environment',
  goverment: 'government',
  developement: 'development',
  egypt: 'Egypt',
  ekb: 'EKB',
};

function fixPlainSegmentSpelling(segment: string, lang: ResearchLanguage): string {
  if (!segment) return '';
  let out = segment
    .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
    .replace(/[ \t]+/g, ' ')
    // تثبيت التشكيل أو التنوين المنفصل عن الحرف السابق مثل "ط ابلاطً" -> "طالباً"
    .replace(/\bط\s+ابلاطً\b/g, 'طالباً')
    .replace(/([\u0621-\u064A])\s+([ًٌٍَُِّْ]+)/g, '$1$2')
    // إزالة المسافة قبل علامات الترقيم
    .replace(/\s+([،؛.؟!,:;?])/g, '$1')
    // إضافة مسافة واحدة بعد علامة الترقيم إذا تلاها حرف مباشرة
    .replace(/([،؛؟!,:;])(?=[\p{L}])/gu, '$1 ')
    .replace(/(\.)(?=[A-Za-z\u0621-\u064A]{2,})/g, '$1 ');

  // تصحيح الكلمات العربية غير الملتبسة بحدود الكلمة (في المسار العربي فقط)
  if (lang === 'AR') {
    out = out.replace(/(?<![\p{L}])([\u0621-\u065F]+)(?![\p{L}])/gu, (full) => {
      return ARABIC_WORD_EXACT_FIXES[full] || full;
    });
  }

  // تصحيح الكلمات الإنجليزية الشائعة في الأبحاث الإنجليزية فقط
  if (lang === 'EN') {
    out = out.replace(/\b([A-Za-z]+)\b/g, (word) => {
      const lower = word.toLowerCase();
      const mapped = ENGLISH_WORD_EXACT_FIXES[lower];
      if (mapped) {
        if (word === word.toUpperCase() && word.length > 1 && mapped !== 'Egypt' && mapped !== 'EKB') {
          return mapped.toUpperCase();
        }
        if (word[0] === word[0].toUpperCase() && mapped[0] === mapped[0].toLowerCase()) {
          return mapped[0].toUpperCase() + mapped.slice(1);
        }
        return mapped;
      }
      return word;
    });

    out = out
      .replace(/(^|[.!?]\s+|\s)i(?=['\s,.;:!?]|$)/g, '$1I')
      .replace(/(^|[.!?]\s+)([a-z])/g, (_m, prefix: string, ch: string) => prefix + ch.toUpperCase());
  }

  // إزالة تكرار نفس الكلمة مرتين متتاليتين سهواً أثناء التوليد السريع
  out = out.replace(/(?<![\p{L}])([\p{L}]{2,})\s+\1(?![\p{L}])/giu, '$1');

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function cleanResearchTypographyAndSpelling(
  text: string,
  lang: ResearchLanguage = 'AR'
): string {
  if (!text) return '';
  const raw = String(text);
  // الحفاظ على الروابط كما هي دون تعديل
  const parts = raw.split(/(https?:\/\/[^\s]+)/g);
  return parts
    .map((part) => (part.startsWith('http://') || part.startsWith('https://') ? part : fixPlainSegmentSpelling(part, lang)))
    .join(' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const ARABIC_CLICHE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/في ظل التطورات المتسارعة(?:\s+التي يشهدها العالم)?/g, 'مع التغيرات المتلاحقة'],
  [/في ظل المتغيرات المتسارعة/g, 'في ضوء المتغيرات الراهنة'],
  [/في عالمنا المعاصر|في عصرنا الحاضر|في عصر العولمة/g, 'في الواقع الحالي'],
  [/مما لا شك فيه أن/g, 'وتشير الشواهد إلى أن'],
  [/لا شك أن/g, 'يظهر من التحليل أن'],
  [/ولا يخفى على أحد أن|لا يخفى على أحد أن/g, 'ويلاحظ الدارسون أن'],
  [/من نافلة القول أن?/g, 'ومن الواضح أن'],
  [/وتجدر الإشارة إلى أن|تجدر الإشارة إلى أن/g, 'ونشير هنا إلى أن'],
  [/جدير بالذكر أن/g, 'ويُلاحظ أن'],
  [/وفي نهاية المطاف|في نهاية المطاف/g, 'وفي المحصلة النهائية'],
  [/يمثل حجر الزاوية|يشكل حجر الزاوية|تعد حجر الزاوية|يعد حجر الزاوية/g, 'يمثل ركيزة أساسية'],
  [/حجر الزاوية/g, 'الركيزة الأساسية'],
  [/تتجلى الإشكالية في/g, 'تبرز الإشكالية في'],
  [/تتجلى هذه الظاهرة في/g, 'تظهر هذه الظاهرة في'],
  [/يلعب دوراً محورياً|يلعب دورا محوريا/g, 'يسهم بفاعلية'],
  [/تلعب دوراً محورياً|تلعب دورا محوريا/g, 'تسهم بفاعلية'],
  [/يلعب دوراً حيوياً|يلعب دورا حيويا/g, 'يؤدي أثراً ملموساً'],
  [/تلعب دوراً حيوياً|تلعب دورا حيويا/g, 'تؤدي أثراً ملموساً'],
  [/يفتح آفاقاً رحبة|تفتح آفاقاً رحبة/g, 'يتيح فرصاً عملية'],
  [/سلاح ذو حدين/g, 'وسيلة ذات آثار مزدوجة'],
  [/وعلاوة على ذلك[،,]?/g, 'إلى جانب ذلك'],
  [/علاوة على ما سبق[،,]?/g, 'وبالإضافة إلى ذلك'],
  [/شامل ومتكامل/g, 'مترابط'],
  [/فعال ومثمر/g, 'عملي ومفيد'],
  [/الخلاصة التحليلية للمبحث(?:\s+\d+|\s+(?:الأول|الثاني|الثالث|الرابع|الخامس))?:?/g, 'خلاصة هذا المحور:'],
  [/وفي ختام هذا المبحث يمكن القول إن?/g, 'وبناءً على ما سبق يتبين أن'],
];

const ENGLISH_CLICHE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bin today['’]s (?:fast-paced|rapidly evolving|modern) world\b/gi, 'in current educational practice'],
  [/\bin our modern era\b/gi, 'in contemporary practice'],
  [/\bdelve(?:s|d)? into\b/gi, 'examine'],
  [/\bdelving into\b/gi, 'examining'],
  [/\btapestry\b/gi, 'structure'],
  [/\btestament to\b/gi, 'evidence of'],
  [/\bpivotal\b/gi, 'central'],
  [/\bcrucial\b/gi, 'essential'],
  [/\bunderscore(?:s|d)?\b/gi, 'highlight'],
  [/\bfoster(?:s|ed|ing)?\b/gi, 'support'],
  [/\beducational landscape\b/gi, 'educational setting'],
  [/\brealm of\b/gi, 'field of'],
  [/\bit is worth noting that\b/gi, 'notably,'],
  [/\bit goes without saying that\b/gi, 'evidence indicates that'],
  [/\bKey Analytical Takeaway(?:\s*[—-]\s*Section\s*\d+)?\b/gi, 'Section Synthesis'],
];

const FRENCH_CLICHE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/dans un monde en constante évolution/gi, 'dans le contexte scolaire actuel'],
  [/il est indéniable que/gi, 'les observations montrent que'],
  [/force est de constater que/gi, 'on remarque que'],
  [/joue un rôle crucial|joue un rôle pivotal/gi, 'exerce une influence directe'],
  [/Synthèse analytique(?:\s*[—-]\s*Section\s*\d+)?/gi, 'Observation clé'],
];

const GERMAN_CLICHE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/in der heutigen schnelllebigen welt/gi, 'im heutigen schulischen Alltag'],
  [/spielt eine (?:zentrale|entscheidende|wichtige) rolle/gi, 'zeigt eine unmittelbare Wirkung'],
  [/es lässt sich zweifellos feststellen/gi, 'Beobachtungen zeigen'],
  [/abschließend lässt sich sagen/gi, 'zusammenfassend zeigt sich'],
];

export function stripAiCliches(text: string, lang: ResearchLanguage): string {
  if (!text) return '';
  let out = String(text).replace(/\uFFFD/g, '');
  const list =
    lang === 'EN'
      ? ENGLISH_CLICHE_REPLACEMENTS
      : lang === 'FR'
        ? FRENCH_CLICHE_REPLACEMENTS
        : lang === 'DE'
          ? GERMAN_CLICHE_REPLACEMENTS
          : lang === 'AR'
            ? ARABIC_CLICHE_REPLACEMENTS
            : [];
  for (const [pattern, replacement] of list) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function sanitizeResearchTextForLang(
  text: string,
  lang: ResearchLanguage
): string {
  if (!text) return '';
  let out = String(text).replace(/\uFFFD/g, '');
  if (lang === 'EN') {
    out = out
      .replace(/منهج\s+اللغة\s+ال[إا]نجليزية/g, 'English curriculum')
      .replace(/مادة\s+اللغة\s+ال[إا]نجليزية/g, 'English')
      .replace(/اللغة\s+ال[إا]نجليزية/g, 'English')
      .replace(/ال[إا]نجليزي(?:ة)?/g, 'English')
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
    if (/[\u0600-\u06FF]/.test(out)) {
      out = transliterateArabicToLatin(out);
    }
  } else if (lang === 'FR') {
    out = out
      .replace(/programme\s+de\s+اللغة\s+الفرنسية/gi, 'programme de Français')
      .replace(/مادة\s+اللغة\s+الفرنسية/g, 'Français')
      .replace(/اللغة\s+الفرنسية|فرنساوي/g, 'Français')
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
    if (/[\u0600-\u06FF]/.test(out)) {
      out = transliterateArabicToLatin(out);
    }
  } else if (lang === 'DE') {
    out = out
      .replace(/منهج\s+اللغة\s+الألمانية|مقرر\s+اللغة\s+الألمانية/g, 'Deutschlehrplan')
      .replace(/مادة\s+اللغة\s+الألمانية/g, 'Deutsch')
      .replace(/اللغة\s+الألمانية|ألماني|الماني/g, 'Deutsch')
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
    if (/[\u0600-\u06FF]/.test(out)) {
      out = transliterateArabicToLatin(out);
    }
  } else if (lang === 'IT') {
    out = out
      .replace(/مادة\s+اللغة\s+الإيطالية|اللغة\s+الإيطالية|إيطالي|ايطالي/g, 'Italiano')
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
    if (/[\u0600-\u06FF]/.test(out)) {
      out = transliterateArabicToLatin(out);
    }
  } else if (lang === 'ES') {
    out = out
      .replace(/مادة\s+اللغة\s+الإسبانية|اللغة\s+الإسبانية|إسباني|اسباني/g, 'Español')
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
    if (/[\u0600-\u06FF]/.test(out)) {
      out = transliterateArabicToLatin(out);
    }
  } else if (lang === 'ZH' || lang === 'FOREIGN') {
    // الحفاظ التام على حروف اللغة الأجنبية غير اللاتينية (الصينية، الروسية، اليابانية، التركية...) دون حذفها
    out = out
      .replace(/\s*؛\s*/g, '; ')
      .replace(/\s*،\s*/g, ', ');
  } else if (lang === 'AR') {
    // في المسار العربي: استبدال الاختصارات الأجنبية الشائعة ومنع تداخل حروف أو رموز إنجليزية وسط النص العربي
    out = out
      .replace(/\(\s*EKB\s*\)/gi, '')
      .replace(/\bEKB\b/gi, 'بنك المعرفة المصري')
      .replace(/(^|\s)(https?:\/\/[^\s]+)/g, '$1$2');
    // حذف الكلمات أو الرموز الإنجليزية المتداخلة خارج الروابط، مع الإبقاء على الروابط كاملة
    const segments = out.split(/(https?:\/\/[^\s]+)/g);
    out = segments
      .map((seg) => {
        if (seg.startsWith('http://') || seg.startsWith('https://')) {
          return seg;
        }
        return seg
          .replace(/\(\s*[A-Za-z][A-Za-z0-9\s\-/&.,]*\)/g, '')
          .replace(/\b[A-Za-z]+\b/g, '')
          .replace(/[~^|`{}]/g, '')
          .replace(/\s+([،؛.؟!])/g, '$1')
          .replace(/\s{2,}/g, ' ');
      })
      .join(' ');
  }
  out = stripAiCliches(out, lang);
  return cleanResearchTypographyAndSpelling(out, lang);
}

function normalizeSquareBracketCitations(text: string): string {
  if (!text) return '';
  // تحويل أرقام التوثيق المرجعية بين أقواس هلالية داخل المتن مثل (1) أو (12) إلى [1] مع حماية الترقيم الطبيعي (مثل: رقم (1) أو جدول (2))
  let out = String(text).replace(
    /(?<!(?:رقم|سؤال|مبحث|السؤال|المبحث|جدول|شكل|المرحلة|قسم|بند|نموذج|صفحة|سنة|عام|Section|Question|Table|Figure|Chapter|Phase|Step|Part|No\.?|Nr\.?|Chapitre|Abschnitt|Sezione|Capítulo)\s*)\(\s*(\d{1,2})\s*\)/giu,
    (_m, numStr: string, offset: number, src: string) => {
      const n = Number(numStr);
      if (!Number.isInteger(n) || n < 1 || n > 20) return _m;
      const before = src.slice(Math.max(0, offset - 20), offset).trimEnd();
      if (offset === 0 || /[:\-–—\n]$/.test(before)) return _m;
      return `[${n}]`;
    }
  );
  // فصل التوثيقات المتعددة داخل قوس مربع واحد مثل [1, 2] أو [1، 2] إلى [1] [2]
  out = out.replace(/\[(\s*\d{1,2}(?:\s*[,،]\s*\d{1,2})+\s*)\]/g, (_m, inner: string) =>
    inner
      .split(/[,،]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((n) => `[${n}]`)
      .join(' ')
  );
  return out;
}

function sanitizePaperTree(
  paper: GeneratedResearchPaper,
  lang: ResearchLanguage
): GeneratedResearchPaper {
  const s = (v: unknown): string => sanitizeResearchTextForLang(String(v ?? ''), lang);
  const sCite = (v: unknown): string => normalizeSquareBracketCitations(s(v));
  const sArr = (arr: unknown): string[] =>
    Array.isArray(arr) ? arr.map((item) => s(item)).filter(Boolean) : [];
  const sArrCite = (arr: unknown): string[] =>
    Array.isArray(arr) ? arr.map((item) => sCite(item)).filter(Boolean) : [];

  return {
    ...paper,
    ministryMeta: paper.ministryMeta
      ? {
          teamName: s(paper.ministryMeta.teamName),
          mainResearchQuestion: s(paper.ministryMeta.mainResearchQuestion),
          selectionReasons: sArr(paper.ministryMeta.selectionReasons),
          learningOutcomes: sArr(paper.ministryMeta.learningOutcomes),
          individualPlans: (paper.ministryMeta.individualPlans || []).map((p) => ({
            ...p,
            studentLabel: s(p.studentLabel),
            assignedSubQuestion: s(p.assignedSubQuestion),
            tools: s(p.tools),
            toolJustification: s(p.toolJustification),
            sampleOrTimeframe: s(p.sampleOrTimeframe),
            primarySources: s(p.primarySources),
            potentialChallenges: s(p.potentialChallenges),
          })),
        }
      : undefined,
    introduction: {
      ...paper.introduction,
      title: s(paper.introduction.title),
      paragraphs: sArrCite(paper.introduction.paragraphs),
      importancePoints: Array.isArray(paper.introduction.importancePoints)
        ? sArrCite(paper.introduction.importancePoints)
        : undefined,
      objectives: sArrCite(paper.introduction.objectives),
      methodologyNote: sCite(paper.introduction.methodologyNote),
    },
    mabāhith: (paper.mabāhith || []).map((m) => {
      const cleanedQuestion = isEmptyOrNoSubQuestion(m.questionText)
        ? ''
        : s(m.questionText);
      return {
        ...m,
        questionText: isEmptyOrNoSubQuestion(cleanedQuestion) ? '' : cleanedQuestion,
        assignedStudentLabel: s(m.assignedStudentLabel),
        mabhathTitle: s(m.mabhathTitle),
        introNote: sCite(m.introNote),
        closingHeading: m.closingHeading ? s(m.closingHeading) : undefined,
        subsections: (m.subsections || []).map((sub) => ({
          label: s(sub.label),
          heading: s(sub.heading),
          paragraphs: sArrCite(sub.paragraphs),
        })),
        bulletHighlights: Array.isArray(m.bulletHighlights) ? sArrCite(m.bulletHighlights) : undefined,
        caseHighlight: m.caseHighlight ? sCite(m.caseHighlight) : undefined,
        comparisonTable: m.comparisonTable
          ? {
              caption: s(m.comparisonTable.caption),
              headers: [
                s(m.comparisonTable.headers?.[0]),
                s(m.comparisonTable.headers?.[1]),
              ] as [string, string],
              rows: (m.comparisonTable.rows || []).map(
                (row) => [s(row?.[0]), s(row?.[1])] as [string, string]
              ),
            }
          : undefined,
        keyTakeaway: sCite(m.keyTakeaway),
        sectionSources: Array.isArray(m.sectionSources)
          ? sArr(m.sectionSources)
          : undefined,
        workPlan: m.workPlan
          ? {
              tools: s(m.workPlan.tools),
              toolJustification: s(m.workPlan.toolJustification),
              sampleOrTimeframe: s(m.workPlan.sampleOrTimeframe),
              primarySources: s(m.workPlan.primarySources),
              potentialChallenges: s(m.workPlan.potentialChallenges),
            }
          : undefined,
      };
    }),
    fieldSurvey: paper.fieldSurvey
      ? {
          title: s(paper.fieldSurvey.title),
          instructions: s(paper.fieldSurvey.instructions),
          statements: sArr(paper.fieldSurvey.statements),
          openQuestions: sArr(paper.fieldSurvey.openQuestions),
        }
      : undefined,
    conclusion: {
      ...paper.conclusion,
      title: s(paper.conclusion.title),
      paragraphs: sArrCite(paper.conclusion.paragraphs),
      keyFindings: sArrCite(paper.conclusion.keyFindings),
      acquiredSkills: Array.isArray(paper.conclusion.acquiredSkills)
        ? sArrCite(paper.conclusion.acquiredSkills)
        : undefined,
      recommendations: sArrCite(paper.conclusion.recommendations),
      categorizedRecommendations: (paper.conclusion.categorizedRecommendations || []).map(
        (g) => ({
          category: s(g.category),
          points: sArr(g.points),
        })
      ),
    },
    curriculumConnection: paper.curriculumConnection
      ? {
          ...paper.curriculumConnection,
          title: s(paper.curriculumConnection.title),
          summaryParagraph: s(paper.curriculumConnection.summaryParagraph),
          curriculumLinks: (paper.curriculumConnection.curriculumLinks || []).map((l) => ({
            curriculumTopic: s(l.curriculumTopic),
            researchInsight: s(l.researchInsight),
          })),
          closingReflection: s(paper.curriculumConnection.closingReflection),
        }
      : undefined,
    references: (paper.references || []).map((r) => ({
      title: s(r.title),
      authorOrSource: s(r.authorOrSource),
      details: s(r.details),
    })),
  };
}

export function sanitizeAndFixPaperSpellingZeroToken(
  paper: GeneratedResearchPaper,
  input: ResearchGenerationInput
): GeneratedResearchPaper {
  const existingWords = computeFullPaperWordCount(paper);
  return upgradePaperToMinistryStandards(paper, input, {
    skipUpperCalibration: existingWords > settings.MAX_TARGET_WORDS,
  });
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
      timeout: 500_000,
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
  if (lower.includes('per minute') || lower.includes('perminute') || lower.includes('per_minute')) {
    return false;
  }
  return (
    lower.includes('per day') ||
    lower.includes('perday') ||
    lower.includes('per_day') ||
    lower.includes('generaterequestsperday') ||
    lower.includes('requestsperday') ||
    lower.includes('limit: 0') ||
    lower.includes('"quotavalue":"0"')
  );
}

function extractRetryDelayMs(error: unknown): number | null {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const match = raw.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i) || raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (!match) return null;
  const secs = Number.parseFloat(match[1]);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  return Math.min(65000, Math.max(3000, Math.ceil((secs + 1.5) * 1000)));
}

function extractDailyCooldownMs(error: unknown): number {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const match =
    raw.match(/retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i) ||
    raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (!match) return 4 * 60 * 60 * 1000;
  if (match.length >= 4 && (match[1] !== undefined || match[2] !== undefined)) {
    const hours = Number.parseInt(match[1] || '0', 10) || 0;
    const mins = Number.parseInt(match[2] || '0', 10) || 0;
    const secs = Number.parseFloat(match[3] || '0') || 0;
    const totalMs = (hours * 3600 + mins * 60 + secs) * 1000;
    return Math.min(24 * 60 * 60 * 1000, Math.max(15 * 60 * 1000, totalMs));
  }
  const secs = Number.parseFloat(match[1] || '0');
  if (!Number.isFinite(secs) || secs <= 0) return 4 * 60 * 60 * 1000;
  return Math.min(24 * 60 * 60 * 1000, Math.max(15 * 60 * 1000, secs * 1000));
}

function isBillingOrCreditsError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('402') ||
    lower.includes('payment required') ||
    lower.includes('prepayment') ||
    lower.includes('credits are depleted') ||
    lower.includes('billing#prepay') ||
    lower.includes('billing account')
  );
}

function isModelNotFoundError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('404') ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('not supported for generatecontent')
  );
}

function isTransientApiError(error: unknown): boolean {
  if (isBillingOrCreditsError(error) || isSpendingCapError(error) || isDailyQuotaError(error)) {
    return false;
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('429') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('deadline expired') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('stream timeout') ||
    lower.includes('abort')
  );
}

function isSpendingCapError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return lower.includes('spending cap') || lower.includes('spend cap');
}

function extractRawApiErrorSnippet(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/^__json_parse_error__:/, '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[API_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  return raw.length > 260 ? `${raw.slice(0, 260)}...` : raw;
}

function appendRawApiDetails(arabicSummary: string, error: unknown): string {
  const snippet = extractRawApiErrorSnippet(error);
  if (!snippet || arabicSummary.includes(snippet)) {
    return arabicSummary;
  }
  return `${arabicSummary} — تفاصيل الـ API: ${snippet}`;
}

export function formatAiErrorArabic(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  if (isBillingOrCreditsError(error)) {
    return appendRawApiDetails(
      'نفد رصيد الدفع المسبق على مشروع مفتاح Gemini API (خطأ 402: Your prepayment credits are depleted). يرجى شحن الرصيد من لوحة AI Studio (ai.studio/projects) أو استبدال المفتاح في إعدادات الخادم (Settings > Secrets) ثم الضغط على «إعادة التوليد».',
      error
    );
  }
  if (isSpendingCapError(error)) {
    return appendRawApiDetails(
      'تم تقييد الطلبات مؤقتاً من Google Cloud لبلوغ سقف الإنفاق الشهري (Monthly Spending Cap). يرجى مراجعة إعدادات الفوترة ثم الضغط على «إعادة التوليد».',
      error
    );
  }
  if (isDailyQuotaError(error)) {
    return appendRawApiDetails(
      'تم استهلاك الحصة اليومية المتاحة لنموذج التوليد حالياً (429 RESOURCE_EXHAUSTED).',
      error
    );
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
    return appendRawApiDetails(
      'تشهد واجهة الذكاء الاصطناعي ضغطاً مؤقتاً في معدل الطلبات (429) بعد استنفاد 3 محاولات إعادة تلقائية.',
      error
    );
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return appendRawApiDetails(
      'خادم الذكاء الاصطناعي يشهد ضغطاً مؤقتاً (503) بعد استنفاد 3 محاولات إعادة تلقائية.',
      error
    );
  }
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403') || lower.includes('401')) {
    return appendRawApiDetails(
      'تعذر التحقق من صلاحية مفتاح الذكاء الاصطناعي في إعدادات الخادم (Settings > Secrets).',
      error
    );
  }
  if (isModelNotFoundError(error)) {
    return appendRawApiDetails(
      'النموذج المحدد للذكاء الاصطناعي غير متاح حالياً (404).',
      error
    );
  }
  if (
    lower.includes('stream timeout') ||
    lower.includes('request timeout') ||
    lower.includes('timeout') ||
    lower.includes('504') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('deadline expired')
  ) {
    return appendRawApiDetails(
      'انتهت مهلة استجابة خادم الذكاء الاصطناعي أثناء توليد البحث بعد استنفاد 3 محاولات إعادة تلقائية.',
      error
    );
  }
  return extractRawApiErrorSnippet(error) || 'حدث خطأ غير متوقع أثناء توليد البحث.';
}

const COOLDOWN_CACHE_PATH = path.resolve(process.cwd(), 'data', 'ai-cooldowns.json');
const dailyQuotaCooldownUntil = new Map<string, number>();
const lastDailyProbeByKey = new Map<string, number>();
const modelHighDemandUntil = new Map<string, number>();
let sharedRateLimitUntil = 0;
let sharedSpendCapCooldownUntil = 0;
let sharedBillingExhaustedUntil = 0;
let sharedBillingExhaustedKeyFingerprint = '';
let cooldownCacheLoaded = false;

function ensureCooldownCacheLoaded(): void {
  if (cooldownCacheLoaded) return;
  cooldownCacheLoaded = true;
  try {
    if (!fs.existsSync(COOLDOWN_CACHE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(COOLDOWN_CACHE_PATH, 'utf8')) as {
      cooldowns?: Record<string, number>;
      probes?: Record<string, number>;
    };
    const now = Date.now();
    for (const [k, until] of Object.entries(raw.cooldowns || {})) {
      if (typeof until === 'number' && until > now) {
        dailyQuotaCooldownUntil.set(k, until);
      }
    }
    for (const [k, ts] of Object.entries(raw.probes || {})) {
      if (typeof ts === 'number' && now - ts < 3600_000) {
        lastDailyProbeByKey.set(k, ts);
      }
    }
  } catch {
    // ignore corrupt cooldown cache
  }
}

function persistCooldownCache(): void {
  try {
    const now = Date.now();
    const cooldowns: Record<string, number> = {};
    for (const [k, until] of dailyQuotaCooldownUntil.entries()) {
      if (until > now) cooldowns[k] = until;
    }
    const probes: Record<string, number> = {};
    for (const [k, ts] of lastDailyProbeByKey.entries()) {
      if (now - ts < 3600_000) probes[k] = ts;
    }
    fs.mkdirSync(path.dirname(COOLDOWN_CACHE_PATH), { recursive: true });
    fs.writeFileSync(COOLDOWN_CACHE_PATH, JSON.stringify({ cooldowns, probes }), 'utf8');
  } catch {
    // ignore disk cache write failure
  }
}

export function isAllModelsDailyQuotaExhaustedRecent(
  model?: ResearchAiModel | string | null
): boolean {
  ensureCooldownCacheLoaded();
  const keyFingerprint = getApiKeyFingerprint();
  if (
    sharedBillingExhaustedKeyFingerprint === keyFingerprint &&
    sharedBillingExhaustedUntil > Date.now()
  ) {
    return true;
  }
  const primaryModel = sanitizeResearchAiModel(model ?? settings.AI_MODEL);
  const now = Date.now();
  const isAvailable = (dailyQuotaCooldownUntil.get(`${keyFingerprint}:${primaryModel}`) || 0) <= now;
  if (isAvailable) return false;
  const lastProbe = lastDailyProbeByKey.get(keyFingerprint) || 0;
  return now - lastProbe < 90_000;
}

export function getDailyQuotaExhaustedArabicMessage(): string {
  return 'تم استهلاك الحصة المجانية اليومية لنموذج التوليد المتاح حالياً (429 RESOURCE_EXHAUSTED). تتجدد الحصة المجانية تلقائياً الساعة 10 صباحاً بتوقيت القاهرة، أو يمكنك استخدام مفتاح بفوترة من إعدادات الخادم (Settings > Secrets).';
}

function getApiKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY?.trim() || process.env.AI_API_KEY?.trim() || '';
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 12);
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Request timeout (${label}) after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractBalancedJsonSubstring(input: string): string | null {
  const startIdx = input.search(/[\[{]/);
  if (startIdx === -1) return null;

  const openChar = input[startIdx];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return input.slice(startIdx, i + 1);
      }
    }
  }

  const lastClose = input.lastIndexOf(closeChar);
  if (lastClose > startIdx) {
    return input.slice(startIdx, lastClose + 1);
  }
  return null;
}

function sanitizeJsonStringsAndTrailingCommas(jsonText: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonText.length; i += 1) {
    const ch = jsonText[i];
    const code = ch.charCodeAt(0);

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      if (code < 0x20) {
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
    }
    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, '$1').trim();
}

export function cleanRawJsonText(rawText: string | undefined): string {
  let cleaned = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .trim();

  if (!cleaned) return '';

  const fenceMatch = cleaned.match(/```(?:json|javascript|js)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1] && fenceMatch[1].trim().startsWith('{')) {
    cleaned = fenceMatch[1].trim();
  } else {
    cleaned = cleaned
      .replace(/^```(?:json|javascript|js)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  }

  return cleaned;
}

export function parseJsonSafely<T>(rawText: string | undefined, fallbackMsg: string): T {
  const cleaned = cleanRawJsonText(rawText);
  if (!cleaned) {
    throw new Error(fallbackMsg);
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // try balanced extraction & sanitization before failing
  }

  const sanitizedFull = sanitizeJsonStringsAndTrailingCommas(cleaned);
  try {
    return JSON.parse(sanitizedFull) as T;
  } catch {
    // try extracting outermost balanced JSON block
  }

  const balanced = extractBalancedJsonSubstring(cleaned) || extractBalancedJsonSubstring(sanitizedFull);
  if (balanced) {
    try {
      return JSON.parse(balanced) as T;
    } catch {
      try {
        return JSON.parse(sanitizeJsonStringsAndTrailingCommas(balanced)) as T;
      } catch {
        // fall through to explicit error
      }
    }
  }

  throw new Error(fallbackMsg);
}

function isRetryableModelOrParseError(error: unknown): boolean {
  if (
    isBillingOrCreditsError(error) ||
    isSpendingCapError(error) ||
    isDailyQuotaError(error)
  ) {
    return false;
  }
  const raw = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (
    raw.includes('api_key_invalid') ||
    raw.includes('permission_denied') ||
    raw.includes('invalid_argument') ||
    raw.includes('"code":400') ||
    raw.includes(' 400 ') ||
    raw.includes('403') ||
    raw.includes('401') ||
    isModelNotFoundError(error)
  ) {
    return false;
  }
  if (raw.includes('__json_parse_error__')) {
    return true;
  }
  return (
    isTransientApiError(error) ||
    raw.includes('request timeout') ||
    raw.includes('stream timeout') ||
    raw.includes('timeout') ||
    raw.includes('internal') ||
    raw.includes('500') ||
    raw.includes('502') ||
    raw.includes('empty') ||
    raw.includes('لم يُرجع')
  );
}

function extractUsageTelemetryFromResponse(
  modelName: string,
  response: unknown
): AiUsageTelemetry | null {
  const meta = (response as { usageMetadata?: Record<string, unknown> } | null)?.usageMetadata;
  if (!meta) return null;

  const promptTokenCount =
    (Number(meta.promptTokenCount) || 0) +
    (Number(meta.toolUsePromptTokenCount) || 0);
  const rawCandidates = Number(meta.candidatesTokenCount) || 0;
  const rawThoughts = Number(meta.thoughtsTokenCount) || 0;
  const rawTotal = Number(meta.totalTokenCount) || 0;
  const outputIncludingThinking = Math.max(
    rawCandidates + rawThoughts,
    rawTotal > promptTokenCount ? rawTotal - promptTokenCount : 0
  );
  const totalTokenCount = Math.max(
    rawTotal,
    promptTokenCount + outputIncludingThinking
  );

  return {
    modelName,
    promptTokenCount,
    candidatesTokenCount: outputIncludingThinking,
    totalTokenCount,
  };
}

export function classifyAiErrorTelemetry(
  error: unknown,
  ctx: {
    modelUsed: string;
    batchIndex: number;
    elapsedSec: number;
    receivedChars: number;
  }
): ResearchGenerationErrorTelemetry {
  if (error instanceof AiBatchError) {
    return error.telemetry;
  }
  const rawMessage =
    extractRawApiErrorSnippet(error) ||
    (error instanceof Error ? error.message : String(error ?? 'Unknown API Error')).slice(0, 260);
  const lower = rawMessage.toLowerCase();

  let errorCode: ResearchErrorCode = 'API Error';
  if (isBillingOrCreditsError(error)) {
    errorCode = '402';
  } else if (
    lower.includes('403') ||
    lower.includes('401') ||
    lower.includes('permission_denied') ||
    lower.includes('api_key_invalid')
  ) {
    errorCode = '403';
  } else if (
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    errorCode = '429';
  } else if (
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    errorCode = '503';
  } else if (
    lower.includes('stream timeout') ||
    lower.includes('request timeout') ||
    lower.includes('timeout') ||
    lower.includes('504') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('deadline expired') ||
    lower.includes('abort')
  ) {
    errorCode = 'Timeout';
  } else if (
    lower.includes('__json_parse_error__') ||
    lower.includes('json') ||
    lower.includes('unexpected token') ||
    lower.includes('unexpected end') ||
    lower.includes('لم يُرجع')
  ) {
    errorCode = 'JSON Error';
  }

  return {
    errorCode,
    rawMessage,
    elapsedSec: Math.max(0, Math.round(ctx.elapsedSec)),
    receivedChars: Math.max(0, Math.round(ctx.receivedChars)),
    modelUsed: ctx.modelUsed,
    batchIndex: ctx.batchIndex,
    occurredAt: new Date().toISOString(),
  };
}

function buildModelGenerationConfig(
  modelName: ResearchAiModel,
  params: {
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    maxOutputTokens?: number;
    temperature?: number;
    abortSignal?: AbortSignal;
  }
): Record<string, unknown> {
  const entry = getModelCatalogEntry(modelName);
  const useSeed = crypto.randomInt(1, 2_147_483_647);
  const thinkingLevel =
    entry.thinkingLevel === 'MINIMAL' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;

  const config: Record<string, unknown> = {
    systemInstruction: params.systemInstruction,
    responseMimeType: 'application/json',
    responseSchema: params.responseSchema,
    maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, params.maxOutputTokens ?? MAX_OUTPUT_TOKENS),
    seed: useSeed,
    thinkingConfig: { thinkingLevel },
  };

  // Strict Gemini 4 / 3.8 invariant: never inject temperature or top_p when unsupported
  if (entry.supportsTemperature && !modelName.startsWith('gemini-4-') && !modelName.startsWith('gemini-3.8-')) {
    config.temperature = params.temperature ?? DEFAULT_GENERATION_TEMPERATURE;
  }

  if (params.abortSignal) {
    config.abortSignal = params.abortSignal;
  }
  return config;
}

async function generateWithResilience<T = string>(
  ai: GoogleGenAI,
  params: {
    model?: ResearchAiModel | string;
    batchIndex?: 1 | 2 | 3;
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    streamInitTimeoutMs?: number;
    fallbackToUnaryOnZeroCharTimeout?: boolean;
    retryDelaysMs?: readonly number[];
    parseOutput?: (rawText: string) => T;
    onStatusNote?: (
      stage: string,
      progressPercent?: number,
      previewText?: string,
      stats?: { receivedChars: number; elapsedSec: number }
    ) => void;
    onUsageTelemetry?: (usage: AiUsageTelemetry) => void;
    onRateLimit429?: (model: ResearchAiModel, batchIndex: number) => void;
  }
): Promise<{ text: string; parsed?: T; elapsedSec: number; receivedChars: number }> {
  ensureCooldownCacheLoaded();
  const modelName = sanitizeResearchAiModel(params.model ?? settings.AI_MODEL);
  const batchIndex = params.batchIndex ?? 1;
  const keyFingerprint = getApiKeyFingerprint();
  const now = Date.now();

  if (
    sharedBillingExhaustedKeyFingerprint === keyFingerprint &&
    sharedBillingExhaustedUntil > now
  ) {
    const err = new Error(formatAiErrorArabic(new Error('402 prepayment credits are depleted')));
    throw new AiBatchError(
      err.message,
      classifyAiErrorTelemetry(err, { modelUsed: modelName, batchIndex, elapsedSec: 0, receivedChars: 0 })
    );
  }

  if (sharedSpendCapCooldownUntil > now) {
    const err = new Error(
      formatAiErrorArabic(
        new Error('Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.')
      )
    );
    throw new AiBatchError(
      err.message,
      classifyAiErrorTelemetry(err, { modelUsed: modelName, batchIndex, elapsedSec: 0, receivedChars: 0 })
    );
  }

  const quotaUntil = dailyQuotaCooldownUntil.get(`${keyFingerprint}:${modelName}`) || 0;
  if (quotaUntil > now) {
    const lastProbe = lastDailyProbeByKey.get(keyFingerprint) || 0;
    if (now - lastProbe < 90_000) {
      const err = new Error(getDailyQuotaExhaustedArabicMessage());
      throw new AiBatchError(
        err.message,
        classifyAiErrorTelemetry(err, { modelUsed: modelName, batchIndex, elapsedSec: 0, receivedChars: 0 })
      );
    }
  }

  const timeoutMs =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? params.timeoutMs
      : RESEARCH_GENERATE_TIMEOUT_MS;
  const streamInitTimeoutMs =
    typeof params.streamInitTimeoutMs === 'number' && params.streamInitTimeoutMs > 0
      ? params.streamInitTimeoutMs
      : STREAM_INIT_TIMEOUT_MS;
  const retryDelays = params.retryDelaysMs ?? SMART_RETRY_DELAYS_MS;
  const maxAttempts = 1 + retryDelays.length;

  let lastError: unknown;
  let preferUnaryTransport = false;
  let useFreshClientNext = false;

  for (let attemptIdx = 0; attemptIdx < maxAttempts; attemptIdx += 1) {
    const isLastAttempt = attemptIdx === maxAttempts - 1;
    if (attemptIdx > 0) {
      const waitMs = retryDelays[attemptIdx - 1] ?? 60_000;
      const waitSec = Math.round(waitMs / 1000);
      params.onStatusNote?.(
        `إعادة المحاولة (${attemptIdx}/${retryDelays.length}) على ${modelName} بعد ${waitSec} ثانية...`,
        undefined,
        '',
        { receivedChars: 0, elapsedSec: 0 }
      );
      await sleep(waitMs);
    }

    if (sharedSpendCapCooldownUntil > Date.now()) {
      const err = new Error(
        formatAiErrorArabic(
          lastError ||
            new Error('Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.')
        )
      );
      throw new AiBatchError(
        err.message,
        classifyAiErrorTelemetry(err, { modelUsed: modelName, batchIndex, elapsedSec: 0, receivedChars: 0 })
      );
    }

    const attemptStartedAt = Date.now();
    let fullText = '';
    let lastUsageMetadata: Record<string, unknown> | undefined;
    const abortController = new AbortController();
    const clientToUse =
      useFreshClientNext &&
      (Boolean(process.env.GEMINI_API_KEY?.trim()) || Boolean(process.env.AI_API_KEY?.trim()))
        ? getAiClient()
        : ai;
    const config = buildModelGenerationConfig(modelName, {
      systemInstruction: params.systemInstruction,
      responseSchema: params.responseSchema,
      maxOutputTokens: params.maxOutputTokens,
      temperature: params.temperature,
      abortSignal: abortController.signal,
    });

    try {
      if (preferUnaryTransport) {
        params.onStatusNote?.(
          `الدفعة ${batchIndex}/3 — التحويل إلى الاستلام المباشر السريع عبر ${modelName}...`,
          undefined,
          '',
          { receivedChars: 0, elapsedSec: 0 }
        );
        const unaryResp = await raceWithTimeout(
          clientToUse.models.generateContent({
            model: modelName,
            contents: params.contents,
            config,
          }),
          Math.min(timeoutMs, 165_000),
          `generateContentUnary:${modelName}:batch${batchIndex}:attempt${attemptIdx + 1}`
        );
        fullText = typeof unaryResp?.text === 'string' ? unaryResp.text : '';
        lastUsageMetadata = unaryResp?.usageMetadata as Record<string, unknown> | undefined;
      } else {
        params.onStatusNote?.(
          `الدفعة ${batchIndex}/3 — بدء الاستلام عبر ${modelName}...`,
          undefined,
          '',
          { receivedChars: 0, elapsedSec: 0 }
        );

        let stream: AsyncIterable<unknown>;
        try {
          stream = await raceWithTimeout(
            clientToUse.models.generateContentStream({
              model: modelName,
              contents: params.contents,
              config,
            }),
            Math.min(timeoutMs, streamInitTimeoutMs),
            `generateContentStreamInit:${modelName}:batch${batchIndex}:attempt${attemptIdx + 1}`
          );
        } catch (initErr) {
          abortController.abort();
          throw initErr;
        }

        let lastEmitAt = 0;
        const iterator = stream[Symbol.asyncIterator]();
        while (true) {
          const elapsedMs = Date.now() - attemptStartedAt;
          const remainingOverallMs = timeoutMs - elapsedMs;
          if (remainingOverallMs <= 0) {
            abortController.abort();
            throw new Error(
              `Request timeout (generateContentStream:${modelName}:batch${batchIndex}) after ${timeoutMs}ms`
            );
          }
          const chunkIdleLimitMs =
            fullText.length === 0 ? streamInitTimeoutMs : STREAM_CHUNK_IDLE_TIMEOUT_MS;
          const nextWaitMs = Math.min(chunkIdleLimitMs, remainingOverallMs);
          let step: IteratorResult<unknown>;
          try {
            step = await raceWithTimeout(
              iterator.next(),
              nextWaitMs,
              `streamTimeout:${modelName}:batch${batchIndex}:stall${chunkIdleLimitMs}ms`
            );
          } catch (stepErr) {
            abortController.abort();
            throw stepErr;
          }
          if (step.done) break;

          const chunk = step.value as {
            text?: string;
            usageMetadata?: Record<string, unknown>;
          } | null;

          if (chunk?.usageMetadata) {
            lastUsageMetadata = chunk.usageMetadata;
          }

          const delta = typeof chunk?.text === 'string' ? chunk.text : '';
          if (delta) {
            fullText += delta;
          }

          const nowEmit = Date.now();
          if (nowEmit - lastEmitAt >= 1500) {
            lastEmitAt = nowEmit;
            const elapsedSec = Math.max(0, Math.round((nowEmit - attemptStartedAt) / 1000));
            const pct = Math.min(
              93,
              Math.max(12, Math.round(12 + (fullText.length / 8_500) * 78))
            );
            const snippet = fullText
              .slice(-260)
              .replace(/[{}\[\]"]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            params.onStatusNote?.(
              `الدفعة ${batchIndex}/3 — جاري البث عبر ${modelName} (${fullText.length.toLocaleString('en-US')} حرف)...`,
              pct,
              snippet,
              { receivedChars: fullText.length, elapsedSec }
            );
          }
        }
      }

      const elapsedMs = Date.now() - attemptStartedAt;
      const elapsedSec = Math.max(1, Math.round(elapsedMs / 1000));
      const usageTelemetry = extractUsageTelemetryFromResponse(
        modelName,
        lastUsageMetadata ? { usageMetadata: lastUsageMetadata } : null
      );
      if (usageTelemetry) {
        usageTelemetry.batchIndex = params.batchIndex;
        usageTelemetry.durationMs = elapsedMs;
        console.info(
          `[AI][${modelName}][batch ${batchIndex}] tokens (${elapsedSec}s):`,
          JSON.stringify(lastUsageMetadata)
        );
        params.onUsageTelemetry?.(usageTelemetry);
      }

      if (!fullText.trim()) {
        throw new Error('لم يُرجع خادم الذكاء الاصطناعي محتوى نصياً صالحاً.');
      }

      let parsed: T | undefined;
      if (params.parseOutput) {
        try {
          parsed = params.parseOutput(fullText);
        } catch (parseErr) {
          const msg =
            parseErr instanceof Error ? parseErr.message : 'تعذر قراءة مخرجات JSON.';
          throw new Error(`__json_parse_error__:${msg}`);
        }
      }

      sharedSpendCapCooldownUntil = 0;
      modelHighDemandUntil.delete(modelName);
      if (sharedBillingExhaustedKeyFingerprint === keyFingerprint) {
        sharedBillingExhaustedUntil = 0;
      }
      if (dailyQuotaCooldownUntil.has(`${keyFingerprint}:${modelName}`)) {
        dailyQuotaCooldownUntil.delete(`${keyFingerprint}:${modelName}`);
        persistCooldownCache();
      }
      return { text: fullText, parsed, elapsedSec, receivedChars: fullText.length };
    } catch (error) {
      abortController.abort();
      lastError = error;
      const elapsedSec = Math.max(0, Math.round((Date.now() - attemptStartedAt) / 1000));
      const receivedChars = fullText.length;
      const telemetry = classifyAiErrorTelemetry(error, {
        modelUsed: modelName,
        batchIndex,
        elapsedSec,
        receivedChars,
      });

      const rawErrStr = error instanceof Error ? error.message : String(error ?? '');
      console.warn(
        `[AI][${modelName}][batch ${batchIndex}] attempt ${attemptIdx + 1}/${maxAttempts} failed (${telemetry.errorCode}, ${elapsedSec}s, ${receivedChars} chars):`,
        rawErrStr.slice(0, 500)
      );

      if (telemetry.errorCode === '429') {
        params.onRateLimit429?.(modelName, batchIndex);
      }

      if (telemetry.errorCode === '402') {
        sharedBillingExhaustedKeyFingerprint = keyFingerprint;
        sharedBillingExhaustedUntil = Date.now() + 20_000;
        const baseMsg = isPaidOnlyAiModel(modelName)
          ? `النموذج المدفوع (${modelName}) يتطلب رصيداً/فوترة مفعلة: ${telemetry.rawMessage}`
          : formatAiErrorArabic(error);
        throw new AiBatchError(baseMsg, telemetry);
      }

      if (telemetry.errorCode === '403') {
        const baseMsg = isPaidOnlyAiModel(modelName)
          ? `النموذج المدفوع (${modelName}) غير مفعّل لهذا المفتاح (${telemetry.rawMessage})`
          : formatAiErrorArabic(error);
        throw new AiBatchError(baseMsg, telemetry);
      }

      if (isSpendingCapError(error)) {
        sharedSpendCapCooldownUntil = Date.now() + 15_000;
        throw new AiBatchError(formatAiErrorArabic(error), telemetry);
      }

      if (isDailyQuotaError(error)) {
        const cooldownMs = extractDailyCooldownMs(error);
        dailyQuotaCooldownUntil.set(`${keyFingerprint}:${modelName}`, Date.now() + cooldownMs);
        lastDailyProbeByKey.set(keyFingerprint, Date.now());
        persistCooldownCache();
        throw new AiBatchError(
          `[${telemetry.errorCode}] الدفعة ${batchIndex}/3 (${modelName}): ${telemetry.rawMessage}`,
          telemetry
        );
      }

      if (!isRetryableModelOrParseError(error) || isLastAttempt) {
        const cleanedErrMsg = rawErrStr.replace(/^__json_parse_error__:/, '');
        throw new AiBatchError(
          `[${telemetry.errorCode}] الدفعة ${batchIndex}/3 (${modelName} - ${elapsedSec}ث - ${receivedChars} حرف): ${cleanedErrMsg || telemetry.rawMessage}`,
          telemetry
        );
      }

      if (receivedChars === 0 && (telemetry.errorCode === 'Timeout' || telemetry.errorCode === '503')) {
        useFreshClientNext = true;
        if (params.fallbackToUnaryOnZeroCharTimeout !== false) {
          preferUnaryTransport = !preferUnaryTransport || rawErrStr.includes('generateContentStreamInit');
        }
      }
    }
  }

  const finalTelemetry = classifyAiErrorTelemetry(lastError, {
    modelUsed: modelName,
    batchIndex,
    elapsedSec: 0,
    receivedChars: 0,
  });
  throw new AiBatchError(formatAiErrorArabic(lastError), finalTelemetry);
}

async function generateParsedJsonWithResilience<T>(
  ai: GoogleGenAI,
  params: {
    model?: ResearchAiModel | string;
    batchIndex?: 1 | 2 | 3;
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    streamInitTimeoutMs?: number;
    fallbackToUnaryOnZeroCharTimeout?: boolean;
    retryDelaysMs?: readonly number[];
    parseErrorMessage: string;
    onStatusNote?: (
      stage: string,
      progressPercent?: number,
      previewText?: string,
      stats?: { receivedChars: number; elapsedSec: number }
    ) => void;
    onUsageTelemetry?: (usage: AiUsageTelemetry) => void;
    onRateLimit429?: (model: ResearchAiModel, batchIndex: number) => void;
  }
): Promise<T> {
  const response = await generateWithResilience<T>(ai, {
    model: params.model,
    batchIndex: params.batchIndex,
    contents: params.contents,
    systemInstruction: params.systemInstruction,
    responseSchema: params.responseSchema,
    maxOutputTokens: Math.min(MAX_OUTPUT_TOKENS, params.maxOutputTokens ?? MAX_OUTPUT_TOKENS),
    temperature: params.temperature,
    timeoutMs: params.timeoutMs,
    streamInitTimeoutMs: params.streamInitTimeoutMs,
    fallbackToUnaryOnZeroCharTimeout: params.fallbackToUnaryOnZeroCharTimeout,
    retryDelaysMs: params.retryDelaysMs,
    parseOutput: (rawText) => parseJsonSafely<T>(rawText, params.parseErrorMessage),
    onStatusNote: params.onStatusNote,
    onUsageTelemetry: params.onUsageTelemetry,
    onRateLimit429: params.onRateLimit429,
  });

  if (response.parsed !== undefined) {
    return response.parsed;
  }
  return parseJsonSafely<T>(response.text, params.parseErrorMessage);
}

export async function suggestMainAndFiveQuestions(
  subject: string,
  researchTitle: string,
  recentTitles: string[] = [],
  extraContext: string | LanguageResolutionContext = ''
): Promise<{ mainResearchQuestion: string; questions: string[] }> {
  const ai = getAiClient();
  const cleanSubject = subject.trim();
  const cleanTitle = researchTitle.trim();
  // قاعدة حسم اللغة الإلزامية: نحدد اللغة فقط من (المادة + نظام المدرسة/المسار) ونمنع التخمين من العنوان
  const langSpec = resolveResearchLanguageSpec(cleanSubject, extraContext);
  const lang = langSpec.code;
  const localizedSubj = getLocalizedSubjectLabel(cleanSubject, lang);
  const profile = createHumanStyleProfile(lang);
  const promptTitleForLtr = hasArabicLetters(cleanTitle)
    ? `${cleanTitle} (Translate this Arabic topic meaning cleanly into ${langSpec.targetLanguageNameEn}; NEVER output Arabic or phonetic transliteration)`
    : sanitizeResearchTextForLang(cleanTitle, lang);

  const recentHint =
    recentTitles.length > 0
      ? lang === 'EN'
        ? `\nAvoid phrasing overlapping with recent student topics: ${recentTitles.slice(0, 6).join(' | ')}`
        : lang === 'FR'
          ? `\nÉvitez de reprendre les formulations des sujets récents : ${recentTitles.slice(0, 6).join(' | ')}`
          : lang === 'DE'
            ? `\nVermeiden Sie Überschneidungen mit diesen kürzlich verwendeten Themen: ${recentTitles.slice(0, 6).join(' | ')}`
            : lang === 'IT' || lang === 'ES' || lang === 'ZH' || lang === 'FOREIGN'
              ? `\nAvoid repeating phrasing from these previous topics: ${recentTitles.slice(0, 6).join(' | ')}`
              : `\nتجنب تكرار صياغات الأبحاث السابقة التالية: ${recentTitles.slice(0, 6).join(' | ')}`
      : '';

  const prompt =
    lang === 'EN'
      ? `MANDATORY OUTPUT LANGUAGE RULE (DO NOT GUESS FROM TITLE OR UI):
You MUST write EVERY SINGLE WORD of the JSON output strictly in Standard Academic English (${langSpec.isSpecializationSubject ? 'Languages-Track Specialization Subject' : 'English Language Subject'}).
ZERO Arabic words or letters allowed anywhere in the output.

You are an Egyptian 2nd Baccalaureate (Grade 2 Secondary) ${localizedSubj} curriculum specialist.
Subject: ${localizedSubj}
Research Title: ${promptTitleForLtr}
Unique Session Seed: ${profile.nonce}
Analytical Angle to Emphasize: ${profile.lens}${recentHint}

Task: Formulate:
A) 1 comprehensive Main Research Question ("mainResearchQuestion", 25 to 40 words) starting with ("How...", "To what extent...", or "What impact...") linking the Research Title directly to Egyptian reality and the ${localizedSubj} syllabus.
B) 5 original, distinct, natural-sounding sub-questions ("questions") directly breaking down that Main Research Question, each suitable for a ~600-word section.
Rules:
1. Write 100% in clear, natural academic English (ZERO Arabic words) — NEVER use AI buzzwords ("delve", "landscape", "tapestry", "pivotal", "realm", "underscore", "foster").
2. Reference Egypt / Egyptian secondary schools strictly.
3. Ensure zero duplication across the 5 sub-questions and return JSON with "mainResearchQuestion" and "questions" (array of 5 strings).`
      : lang === 'FR'
        ? `RÈGLE LINGUISTIQUE OBLIGATOIRE (NE PAS DEVINER SELON LE TITRE) :
Vous DEVEZ rédiger CHAQUE MOT du JSON exclusivement en français académique (${langSpec.targetLanguageNative}). ZÉRO mot arabe.

Vous êtes un spécialiste des programmes de français pour la deuxième année du Baccalauréat égyptien.
Matière : ${localizedSubj}
Titre de la recherche : ${promptTitleForLtr}
Identifiant de session unique : ${profile.nonce}
Angle analytique à privilégier : ${profile.lens}${recentHint}

Tâche : Formuler :
A) 1 question de recherche principale ("mainResearchQuestion", 25 à 40 mots) reliant le titre au contexte égyptien et au programme de ${localizedSubj}.
B) 5 sous-questions académiques originales et distinctes ("questions") décomposant cette problématique principale (chacune d'environ 600 mots).
Règles :
1. Rédiger 100 % en français académique fluide (ZÉRO mot arabe).
2. Retourner un JSON valide avec "mainResearchQuestion" et "questions" (5 chaînes).`
        : lang === 'DE'
          ? `VERBINDLICHE SPRACHREGEL (NICHT AUS DEM TITEL RATEN):
Sie MÜSSEN JEDES WORT der JSON-Ausgabe zu 100 % auf akademischem Deutsch (${langSpec.targetLanguageNative}) schreiben. NULL arabische Wörter.

Sie sind Fachberater für den Deutschlehrplan des 2. Jahrgangs des ägyptischen Baccalauréats.
Fach: ${localizedSubj}
Forschungsthema: ${promptTitleForLtr}
Sitzungsschlüssel: ${profile.nonce}
Analytischer Fokus: ${profile.lens}${recentHint}

Aufgabe: Formulieren Sie:
A) 1 umfassende Hauptforschungsfrage ("mainResearchQuestion", 25 bis 40 Wörter), beginnend mit („Wie...“, „Inwiefern...“ oder „Welche Auswirkungen...“), die das Thema direkt mit dem ägyptischen Schulalltag und dem Deutschlehrplan verbindet.
B) 5 eigenständige, logisch aufeinander aufbauende Teilfragen ("questions"), jeweils geeignet für einen Abschnitt von rund 600 Wörtern.
Regeln:
1. Schreiben Sie zu 100 % in natürlichem akademischem Deutsch (NULL arabische Wörter).
2. Geben Sie valides JSON mit "mainResearchQuestion" und "questions" (genau 5 Strings) zurück.`
          : lang === 'IT' || lang === 'ES' || lang === 'ZH' || lang === 'FOREIGN'
            ? `MANDATORY OUTPUT LANGUAGE RULE (EXPLICITLY LOCKED — DO NOT GUESS FROM TITLE OR UI):
You MUST write EVERY SINGLE WORD of "mainResearchQuestion" and all 5 strings in "questions" 100% in **${langSpec.targetLanguageNameEn} (${langSpec.targetLanguageNative})**.
ZERO Arabic characters and ZERO English words (unless borrowing an unavoidable proper noun like EKB if natural in ${langSpec.targetLanguageNative}). If the Research Title below is typed in Arabic or English, translate its exact topic meaning cleanly into natural academic ${langSpec.targetLanguageNative}.

You are an Egyptian 2nd Baccalaureate curriculum specialist for foreign language studies (${localizedSubj}).
Subject: ${localizedSubj} (${langSpec.targetLanguageNameAr})
Research Title: ${promptTitleForLtr}
Unique Session Seed: ${profile.nonce}
Analytical Angle to Emphasize: ${profile.lens}${recentHint}

Task: Formulate strictly in **${langSpec.targetLanguageNative}**:
A) 1 comprehensive Main Research Question ("mainResearchQuestion", 25 to 40 words) linking the topic directly to Egyptian secondary-school life and the ${localizedSubj} syllabus.
B) 5 distinct, non-overlapping sub-questions ("questions") breaking down the Main Research Question, each suitable for a ~600-word academic section in ${langSpec.targetLanguageNative}.
Return valid JSON with "mainResearchQuestion" and "questions" (array of 5 strings in ${langSpec.targetLanguageNative}).`
            : `قاعدة تحديد اللغة الحتمية (إلزامي 100% — لا تُخمّن اللغة من العنوان):
لغة المخرجات المطلوبة لهذا البحث هي **اللغة العربية الفصحى السليمة فقط** (بسبب أن المادة عربية ثابتة أو تخصصية في الشعبة العربية/الحكومية، حتى لو احتوى العنوان أو اسم المادة على كلمات إنجليزية).

أنت خبير مناهج تعليمية للمرحلة الثانوية المصرية (الصف الثاني بكالوريا في مصر).
المادة الدراسية: ${localizedSubj}
عنوان البحث: ${cleanTitle}
معرّف التوليد الفريد: ${profile.nonce}
الزاوية التحليلية المقترحة للتميّز: ${profile.lens}${recentHint}

المطلوب:
أ) صياغة «السؤال الرئيسي» للبحث ("mainResearchQuestion" — سؤال بحثي مفتوح وعميق من 25 إلى 40 كلمة يبدأ بأداة استفهام مناسبة مثل «كيف...» أو «إلى أي مدى...» أو «ما أثر...» ويربط عنوان البحث بالواقع المصري وبمقرر ${localizedSubj}).
ب) صياغة 5 أسئلة فرعية بحثية أكاديمية مترابطة ومنفصلة ("questions") تفكك هذا السؤال الرئيسي إلى 5 محاور بحثية مستقلة (كل محور في حدود 600 كلمة).
الشروط:
1. العربية الفصحى الطبيعية السلسة فقط دون أي كلمات إنجليزية أو أخطاء إملائية.
2. تدرج منطقي واضح (المفهوم والجذور، العوامل والآليات، التطبيق في الواقع المصري، التحديات الواقعية، والرؤية المستقبلية).
3. ألا يتكرر مضمون سؤال في سؤال آخر، وإعادة JSON يحتوي على "mainResearchQuestion" ومصفوفة "questions" من 5 نصوص عربية فصحى فقط.`;

  const systemInstruction =
    lang === 'EN'
      ? `MANDATORY LANGUAGE: Output 100% in Standard Academic English (ZERO Arabic characters). You are an academic curriculum advisor for Egyptian 2nd Baccalaureate studies.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_EN}`
      : lang === 'FR'
        ? `LANGUE OBLIGATOIRE : Rédigez 100 % en français académique naturel (ZÉRO mot arabe). Vous êtes un conseiller académique pour le 2e Baccalauréat égyptien.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_FR}`
        : lang === 'DE'
          ? `PFLICHTSPRACHE: Geben Sie alles zu 100 % in natürlichem akademischem Deutsch aus (NULL arabische Wörter). Sie sind Fachberater für das ägyptische 2. Baccalauréat.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_DE}`
          : lang === 'IT' || lang === 'ES' || lang === 'ZH' || lang === 'FOREIGN'
            ? `MANDATORY LANGUAGE LOCK: Output EVERY string in the JSON response 100% in ${langSpec.targetLanguageNameEn} (${langSpec.targetLanguageNative}). ZERO Arabic words or characters.\n${buildStrictForeignGrammarRules(langSpec)}`
            : `قاعدة اللغة الإلزامية: أخرج JSON مطابقاً للمخطط المطلوب بالكامل باللغة العربية الفصحى السليمة 100% دون أي كلمات إنجليزية.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES}`;

  const parsed = await generateParsedJsonWithResilience<{
    mainResearchQuestion?: string;
    questions?: string[];
  }>(ai, {
    contents: prompt,
    systemInstruction,
    parseErrorMessage: 'تعذر توليد اقتراحات الأسئلة الخمسة من الذكاء الاصطناعي.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        mainResearchQuestion: {
          type: Type.STRING,
          description: 'Comprehensive 25-40 word main research question.',
        },
        questions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of 5 distinct sub-questions.',
        },
      },
      required: ['mainResearchQuestion', 'questions'],
    },
  });

  const list = Array.isArray(parsed.questions)
    ? parsed.questions
        .map((q) => {
          const clean = typeof q === 'string' ? sanitizeResearchTextForLang(q.trim(), lang) : '';
          return clean.replace(/\b(\p{L}+)\s+\1\b/giu, '$1').trim();
        })
        .filter(Boolean)
        .slice(0, settings.QUESTIONS_COUNT)
    : [];

  if (list.length !== settings.QUESTIONS_COUNT) {
    throw new Error('لم تُرجع الخدمة خمسة أسئلة مكتملة، يرجى المحاولة مرة أخرى.');
  }

  const mainResearchQuestion =
    typeof parsed.mainResearchQuestion === 'string' && parsed.mainResearchQuestion.trim().length >= 12
      ? sanitizeResearchTextForLang(parsed.mainResearchQuestion.trim(), lang)
      : buildDefaultMainQuestion(cleanTitle, localizedSubj, lang);

  return { mainResearchQuestion, questions: list };
}

export async function suggestFiveQuestions(
  subject: string,
  researchTitle: string,
  recentTitles: string[] = []
): Promise<string[]> {
  const res = await suggestMainAndFiveQuestions(subject, researchTitle, recentTitles);
  return res.questions;
}

/**
 * يقترح عناوين أبحاث وأسئلة الـ 4 مواد دفعة واحدة لباكدج ثانية بكالوريا
 * وفق قواعد اللغة الحاسمة: العربية والتاريخ بالعربية دائماً، الإنجليزية بالإنجليزية دائماً،
 * اللغات الأجنبية الثانية بلغتها دائماً، والمادة الرابعة التخصصية حسب نظام المدرسة (عربي أو لغات).
 */
export async function suggestPackageTopicsAndQuestions(
  trackLabel: string,
  fourthSubject: string,
  recentTitles: string[] = [],
  options?: {
    studySystem?: 'ARABIC' | 'LANGUAGES';
    schoolName?: string;
    historySubject?: string;
  }
): Promise<SuggestedPackageItem[]> {
  const ai = getAiClient();
  // القاعدة 1: التاريخ دائماً بالعربية الفصيحة حتى لطلاب اللغات
  const thirdSubject = 'التاريخ';
  const subjects = [
    settings.PACKAGE_MANDATORY_SUBJECTS[0],
    settings.PACKAGE_MANDATORY_SUBJECTS[1],
    thirdSubject,
    fourthSubject.trim(),
  ];
  const resolvedCtx: LanguageResolutionContext = {
    trackLabel,
    schoolName: options?.schoolName,
    studySystem: options?.studySystem,
  };

  const subjectRulesText = subjects
    .map((subj, idx) => {
      const spec = resolveResearchLanguageSpec(subj, resolvedCtx);
      const subjLang = spec.code;
      const localizedName = getLocalizedSubjectLabel(subj, subjLang);
      if (subjLang === 'AR') {
        return `${idx + 1}. "${localizedName}" (input: "${subj}") -> REQUIRED LANGUAGE: **Modern Standard Arabic (العربية الفصحى 100%)**. Write researchTitle, mainResearchQuestion, and all 5 questions purely in Arabic (ZERO English words), suitable for "${trackLabel}".`;
      }
      return `${idx + 1}. "${localizedName}" (input: "${subj}") -> REQUIRED LANGUAGE: **${spec.targetLanguageNameEn} (${spec.targetLanguageNative}) 100%**. Write researchTitle, mainResearchQuestion, and all 5 questions purely in ${spec.targetLanguageNative} (ZERO Arabic words).`;
    })
    .join('\n');

  const pkgNonce = crypto.randomBytes(5).toString('hex');
  const pkgAngles = [
    'التجارب الميدانية في المدارس والمؤسسات المصرية',
    'التطور التاريخي المقارن وتحولات الفكر والمنهج',
    'المشكلات الواقعية اليومية وحلولها التطبيقية',
    'التأثير الاقتصادي والاجتماعي على المجتمع المصري',
    'الربط بين المفاهيم العلمية والظواهر الحياتية الملموسة',
    'تحليل القضايا الجدلية من زوايا متعددة ومتوازنة',
    'دور القراءة النقدية والتفكير التحليلي في استيعاب المنهج',
    'العلاقة بين التراث الثقافي والمهارات العملية المعاصرة',
  ];
  const chosenPkgAngle = pkgAngles[crypto.randomInt(0, pkgAngles.length)];
  const avoidTitlesLine =
    recentTitles.length > 0
      ? `\nDO NOT repeat or closely paraphrase any of these previously used student titles:\n${recentTitles
          .slice(0, 10)
          .map((t, i) => `  - ${i + 1}) ${t}`)
          .join('\n')}\n`
      : '';

  const prompt = `You are an Egyptian 2nd Baccalaureate (الصف الثاني بكالوريا) curriculum advisor.
Student Track: ${trackLabel} | Study System: ${options?.studySystem === 'LANGUAGES' ? 'Languages School (مدارس اللغات)' : 'Arabic / Public School (مدارس حكومي / عربي)'}
Unique Request Seed: ${pkgNonce}
Suggested Thematic Variety Focus: ${chosenPkgAngle}${avoidTitlesLine}

MANDATORY DETERMINISTIC LANGUAGE RULES PER SUBJECT (NEVER GUESS OR MIX LANGUAGES):
${subjectRulesText}

For EACH of the 4 subjects above (in the exact same order), propose strictly in that item's REQUIRED LANGUAGE:
- A fresh, authentic, curriculum-aligned 2nd Baccalaureate researchTitle that sounds natural for a human student's research paper (avoid cliché buzzwords like "في ظل التطور الرقمي" / "in the era of modern technology" / "dans un monde en évolution"; choose specific, concrete curriculum angles tailored to this unique session seed)
- A comprehensive 25–40 word open-ended Main Research Question ("mainResearchQuestion") in that item's exact required language linking the title to Egyptian reality and the subject curriculum.
- Exactly 5 distinct, non-overlapping academic sub-questions in that item's exact required language tied directly to that title and main question.

Return JSON with an array "items" of length 4.`;

  const parsed = await generateParsedJsonWithResilience<{ items?: SuggestedPackageItem[] }>(ai, {
    contents: prompt,
    parseErrorMessage: 'تعذر اقتراح عناوين وأسئلة الباكدج من الذكاء الاصطناعي.',
    systemInstruction:
      `You design diverse, non-repetitive Egyptian 2nd Baccalaureate academic research titles, a Main Research Question, and 5 natural sub-questions per subject, STRICTLY obeying each subject's explicitly specified required language with ZERO cross-language mixing.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES}`,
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
              mainResearchQuestion: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['subject', 'researchTitle', 'mainResearchQuestion', 'questions'],
          },
        },
      },
      required: ['items'],
    },
  });

  if (!Array.isArray(parsed.items) || parsed.items.length < 4) {
    throw new Error('لم تُرجع الخدمة بيانات المواد الأربع مكتملة.');
  }

  return subjects.map((subj, idx) => {
    const candidate = parsed.items?.[idx];
    const subjSpec = resolveResearchLanguageSpec(subj, resolvedCtx);
    const subjLang = subjSpec.code;
    const qs = Array.isArray(candidate?.questions)
      ? candidate.questions
          .map((q) => (typeof q === 'string' ? sanitizeResearchTextForLang(q.trim(), subjLang) : ''))
          .filter(Boolean)
          .slice(0, settings.QUESTIONS_COUNT)
      : [];
    const title = sanitizeResearchTextForLang((candidate?.researchTitle || '').trim(), subjLang);
    const mainQ = candidate?.mainResearchQuestion?.trim()
      ? sanitizeResearchTextForLang(candidate.mainResearchQuestion.trim(), subjLang)
      : buildDefaultMainQuestion(title || subj, getLocalizedSubjectLabel(subj, subjLang), subjLang);
    return {
      subject: subj,
      researchTitle: title,
      mainResearchQuestion: mainQ,
      questions: qs.length === 5 ? qs : ['', '', '', '', ''],
    };
  });
}

export function getNormalizedResearchParticipants(
  input: Pick<ResearchGenerationInput, 'participationMode' | 'participants' | 'studentName'>,
  lang: ResearchLanguage
): ParticipantRecord[] {
  const safePrimaryFallback = sanitizePersonNameForLang(input.studentName, lang);
  const mapped = (input.participants || [])
    .map((p, idx) => {
      const rawName = String(p.name || '').trim();
      return {
        ...p,
        index: p.index || idx + 1,
        name: rawName,
        questionNumbers: Array.isArray(p.questionNumbers)
          ? Array.from(
              new Set(
                p.questionNumbers
                  .map((n) => Number(n))
                  .filter((n) => Number.isInteger(n) && n >= 1 && n <= settings.QUESTIONS_COUNT)
              )
            ).sort((a, b) => a - b)
          : [],
      };
    })
    .filter((p) => Boolean(p.name) && !isEmptyOrNoSubQuestion(p.name));

  const realMembers = mapped.filter((p) => !isDisallowedPlaceholderName(p.name));
  const chosenPool =
    realMembers.length > 0
      ? realMembers
      : mapped.length > 0
        ? [{ ...mapped[0], name: safePrimaryFallback }]
        : [
            {
              index: 1,
              name: safePrimaryFallback,
              phone: '',
              role:
                lang === 'EN'
                  ? 'Lead Researcher'
                  : lang === 'FR'
                    ? 'Chercheur principal'
                    : lang === 'DE'
                      ? 'Hauptforscher'
                      : lang === 'IT'
                        ? 'Ricercatore principale'
                        : lang === 'ES'
                          ? 'Investigador principal'
                          : lang === 'ZH'
                            ? '主研学生'
                            : lang === 'FOREIGN'
                              ? 'Lead Researcher'
                              : 'الباحث الرئيسي',
              questionNumbers: [1, 2, 3, 4, 5],
            },
          ];

  return chosenPool.slice(0, settings.MAX_GROUP_STUDENTS).map((p, idx) => ({
    ...p,
    index: idx + 1,
    name: sanitizePersonNameForLang(p.name, lang),
    role: sanitizeResearchTextForLang(p.role || '', lang),
  }));
}

export function resolveQuestionOwnerNames(
  input: Pick<ResearchGenerationInput, 'participationMode' | 'participants' | 'studentName'>,
  lang: ResearchLanguage
): Map<number, string> {
  const result = new Map<number, string>();
  const cleanParticipants = getNormalizedResearchParticipants(input, lang);
  const safeFallbackName = cleanParticipants[0]?.name || sanitizePersonNameForLang(input.studentName, lang);

  if (input.participationMode === 'INDIVIDUAL' || cleanParticipants.length === 0) {
    for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
      result.set(q, safeFallbackName);
    }
    return result;
  }

  // الحفاظ التام على التخصيص والترتيب الصريح لكل طالب في questionNumbers أولاً دون أي إعادة توزيع عشوائية
  const ownersByQ = new Map<number, string[]>();
  const assignedParticipantPos = new Set<number>();

  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    const explicitOwners: string[] = [];
    cleanParticipants.forEach((p, pos) => {
      if (p.questionNumbers.includes(q)) {
        explicitOwners.push(p.name);
        assignedParticipantPos.add(pos);
      }
    });
    if (explicitOwners.length > 0) {
      ownersByQ.set(q, explicitOwners);
    }
  }

  // لأي سؤال لم يُحدد له طالب صراحةً، اسنده لطالب بلا أسئلة أولاً ثم بالتناوب
  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    if (ownersByQ.has(q)) continue;
    const unassignedIdx = cleanParticipants.findIndex((_, pos) => !assignedParticipantPos.has(pos));
    if (unassignedIdx !== -1) {
      assignedParticipantPos.add(unassignedIdx);
      ownersByQ.set(q, [cleanParticipants[unassignedIdx].name]);
    } else {
      const fallbackOwner = cleanParticipants[(q - 1) % cleanParticipants.length]?.name || safeFallbackName;
      ownersByQ.set(q, [fallbackOwner]);
    }
  }

  const sep = lang === 'AR' ? '، ' : ', ';
  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    const names = Array.from(new Set(ownersByQ.get(q) || [safeFallbackName]));
    result.set(q, names.join(sep));
  }
  return result;
}

function getAssignedStudentLabel(
  questionNumber: number,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string {
  const cleanParticipants = getNormalizedResearchParticipants(input, lang);
  if (input.participationMode === 'INDIVIDUAL') {
    const primary = cleanParticipants[0]?.name || sanitizePersonNameForLang(input.studentName, lang);
    if (lang === 'EN') return `Prepared by: ${primary} (Individual Research)`;
    if (lang === 'FR') return `Préparé par : ${primary} (Recherche individuelle)`;
    if (lang === 'DE') return `Erstellt von: ${primary} (Einzelarbeit)`;
    if (lang === 'IT') return `Preparato da: ${primary} (Ricerca individuale)`;
    if (lang === 'ES') return `Preparado por: ${primary} (Investigación individual)`;
    if (lang === 'ZH') return `撰写人：${primary}（个人研究）`;
    if (lang === 'FOREIGN') return `Prepared by: ${primary}`;
    return `إعداد الطالب: ${primary} (بحث فردي)`;
  }

  const ownerMap = resolveQuestionOwnerNames(input, lang);
  const ownerName = ownerMap.get(questionNumber) || cleanParticipants[0]?.name || sanitizePersonNameForLang(input.studentName, lang);
  if (lang === 'EN') return `Assigned Student: ${ownerName}`;
  if (lang === 'FR') return `Étudiant(s) responsable(s) : ${ownerName}`;
  if (lang === 'DE') return `Zuständige(r) Schüler(in): ${ownerName}`;
  if (lang === 'IT') return `Studente responsabile: ${ownerName}`;
  if (lang === 'ES') return `Estudiante responsable: ${ownerName}`;
  if (lang === 'ZH') return `负责学生：${ownerName}`;
  if (lang === 'FOREIGN') return `Student: ${ownerName}`;
  return `الطالب المسؤول عن هذا المبحث: ${ownerName}`;
}

function countMabhathWords(m: Omit<GeneratedMabhath, 'wordCount'>): number {
  const parts: string[] = [
    m.mabhathTitle,
    m.introNote,
    m.closingHeading || '',
    m.keyTakeaway,
    m.caseHighlight || '',
    ...(m.bulletHighlights || []),
    ...(m.sectionSources || []),
  ];
  if (m.comparisonTable) {
    parts.push(
      m.comparisonTable.caption,
      ...m.comparisonTable.headers,
      ...m.comparisonTable.rows.flat()
    );
  }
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
    closingHeading: { type: Type.STRING },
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
    bulletHighlights: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    caseHighlight: { type: Type.STRING },
    comparisonTable: {
      type: Type.OBJECT,
      properties: {
        caption: { type: Type.STRING },
        headers: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        rows: {
          type: Type.ARRAY,
          items: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
      },
      required: ['caption', 'headers', 'rows'],
    },
    keyTakeaway: { type: Type.STRING },
    sectionSources: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    workPlan: {
      type: Type.OBJECT,
      properties: {
        tools: { type: Type.STRING },
        toolJustification: { type: Type.STRING },
        sampleOrTimeframe: { type: Type.STRING },
        primarySources: { type: Type.STRING },
        potentialChallenges: { type: Type.STRING },
      },
    },
  },
  required: [
    'mabhathTitle',
    'introNote',
    'subsections',
    'keyTakeaway',
    'sectionSources',
  ],
};

interface RawMabhath {
  mabhathTitle: string;
  introNote: string;
  presentationStyle?: MabhathPresentationStyle;
  closingHeading?: string;
  subsections: MabhathSubsection[];
  bulletHighlights?: string[];
  caseHighlight?: string;
  comparisonTable?: {
    caption?: string;
    headers?: string[];
    rows?: string[][];
  };
  keyTakeaway: string;
  sectionSources?: string[];
  workPlan?: Partial<MabhathWorkPlan>;
}

export function isPlaceholderSchoolName(schoolName: string | null | undefined): boolean {
  const norm = String(schoolName ?? '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
  if (!norm) return true;
  return /^(?:غير\s*محدد[هة]?|غير\s*معروف[هة]?|مدرس[هة]\s*افتراضي[هة]|لا\s*يوجد|بدون|n\/?a|none|null|undefined|unspecified|virtual\s*school|test\s*school|[-_.]+)$/i.test(
    norm
  );
}

export function resolveSafeSchoolForProse(
  schoolName: string | null | undefined,
  lang: ResearchLanguage
): string {
  const clean = String(schoolName ?? '').trim();
  if (!clean || isPlaceholderSchoolName(clean)) {
    if (lang === 'EN') return 'our secondary school';
    if (lang === 'FR') return 'notre lycée';
    if (lang === 'DE') return 'unserer Schule';
    if (lang === 'IT') return 'la nostra scuola superiore';
    if (lang === 'ES') return 'nuestra escuela secundaria';
    if (lang === 'ZH') return '我们中学';
    if (lang === 'FOREIGN') return 'our secondary school';
    return 'المدرسة';
  }
  return clean;
}

function getDefaultMabhathWorkPlan(
  questionNumber: number,
  questionText: string | undefined,
  subject: string,
  researchTitle: string,
  schoolName: string,
  lang: ResearchLanguage,
  seedKey = ''
): MabhathWorkPlan {
  const safeQuestionText = String(questionText || researchTitle || subject || '').trim();
  const safeSubject = String(subject || '').trim();
  const safeTitle = String(researchTitle || '').trim();
  const safeSchool = resolveSafeSchoolForProse(schoolName, lang);
  const truncateAtWordBoundary = (value: string, maxLen: number): string => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    const sliced = clean.slice(0, maxLen);
    const lastSpace = sliced.lastIndexOf(' ');
    const safeCut = lastSpace > Math.floor(maxLen * 0.55) ? sliced.slice(0, lastSpace) : sliced;
    return `${safeCut.replace(/[\s،,.;:؟?!]+$/u, '')}...`;
  };
  const displayQuestion = truncateAtWordBoundary(safeQuestionText, 120);
  const shift = seedKey
    ? hashVariantIndex(`${seedKey}:wp:${questionNumber}`, 5)
    : 0;
  const idx = (questionNumber - 1 + shift) % 5;

  if (lang === 'EN') {
    const toolsPool = [
      'Document & textbook content analysis',
      'Digital curriculum & media observation',
      'Structured student questionnaire & tallies',
      'Statistical & comparative percentage analysis',
      'Short semi-structured interviews with teachers & specialists',
    ];
    const samplesPool = [
      `Selected Grade 11 (${safeSubject}) units and curriculum worksheets during the current term`,
      `Curated educational articles and verified digital sources published over the past academic year`,
      `A purposive sample of 35 second-year Baccalaureate students at ${safeSchool}`,
      `Aggregated questionnaire responses and official statistical indicators collected this semester`,
      `3–5 subject teachers and curriculum coordinators interviewed over two school weeks`,
    ];
    const challengesPool = [
      'Separating opinion pieces from verified academic studies; mitigated by cross-checking EKB references.',
      'Filtering broad digital resources to stay focused on the 2nd Baccalaureate syllabus scope.',
      'Ensuring candid student responses and balancing sample diversity across classes.',
      'Interpreting numerical trends cautiously without over-generalizing small sample figures.',
      'Coordinating interview appointments within school hours and condensing practical notes.',
    ];
    const justificationsPool = [
      `Chosen to investigate "${displayQuestion}" systematically and collect verifiable evidence rather than general impressions.`,
      `Selected to examine "${displayQuestion}" through structured observation and curriculum-grounded benchmarks.`,
      `Adopted to evaluate practical aspects of "${displayQuestion}" using reliable school-level evidence.`,
    ];
    const jIdx = hashVariantIndex(`${seedKey}:j:${questionNumber}`, justificationsPool.length);
    return {
      tools: toolsPool[idx],
      toolJustification: justificationsPool[jIdx],
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `Egyptian Ministry of Education (${safeSubject}) textbook, Egyptian Knowledge Bank (EKB), peer-reviewed briefs on "${safeTitle}"`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'FR') {
    const toolsPool = [
      'Analyse documentaire et manuels scolaires',
      'Observation des ressources numériques éducatives',
      'Questionnaire structuré auprès des élèves',
      'Analyse comparative et statistique des résultats',
      'Entretiens guidés avec enseignants et spécialistes',
    ];
    const samplesPool = [
      `Chapitres ciblés du programme de ${safeSubject} (2e Baccalauréat) durant ce semestre`,
      `Corpus de documents et ressources pédagogiques vérifiées parus récemment`,
      `Échantillon de 35 élèves du secondaire au lycée ${safeSchool}`,
      `Données issues du questionnaire scolaire et indicateurs officiels récents`,
      `Entretiens avec 3 à 5 enseignants de ${safeSubject} durant deux semaines scolaires`,
    ];
    const challengesPool = [
      'Distinguer les sources académiques fiables des articles généraux via la Banque de Connaissance Égyptienne.',
      'Délimiter le corpus documentaire pour rester fidèle aux objectifs du programme.',
      'Garantir la sincérité des réponses des élèves et la représentativité de l’échantillon.',
      'Interpréter les données chiffrées avec rigueur sans généralisation hâtive.',
      'Organiser les entretiens selon l’emploi du temps scolaire et synthétiser les avis.',
    ];
    const justificationsPool = [
      `Outil adapté pour répondre précisément à la question sur « ${safeTitle} » avec des données vérifiables.`,
      `Méthode choisie pour analyser « ${displayQuestion} » à partir d'observations concrètes.`,
      `Approche sélectionnée afin de croiser les notions de ${safeSubject} avec le vécu scolaire.`,
    ];
    const jIdx = hashVariantIndex(`${seedKey}:jfr:${questionNumber}`, justificationsPool.length);
    return {
      tools: toolsPool[idx],
      toolJustification: justificationsPool[jIdx],
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `Manuel du Ministère égyptien de l'Éducation (${safeSubject}), EKB, publications académiques spécialisées`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'DE') {
    const toolsPool = [
      'Dokumenten- und Lehrbuchanalyse',
      'Beobachtung digitaler Lern- und Sprachressourcen',
      'Strukturierter Schülerfragebogen',
      'Statistische und vergleichende Datenauswertung',
      'Leitfadengestützte Kurzinterviews mit Lehrkräften',
    ];
    const samplesPool = [
      `Ausgewählte Kapitel des Lehrplans ${safeSubject} (2. Baccalauréat) im laufenden Schulhalbjahr`,
      `Geprüfte Fachartikel und digitale Lernmaterialien des laufenden Schuljahres`,
      `Stichprobe von 35 Schülerinnen und Schülern an der Schule ${safeSchool}`,
      `Gesammelte Fragebogen-Ergebnisse und schulische Vergleichsdaten dieses Semesters`,
      `3 bis 5 Deutschlehrkräfte im Zeitraum von zwei Schulwochen`,
    ];
    const challengesPool = [
      'Trennung belastbarer Fachquellen von allgemeinen Texten; gelöst durch Prüfung in der EKB.',
      'Eingrenzung der vielfältigen Materialien auf die Vorgaben des 2.-Baccalauréat-Lehrplans.',
      'Gewährleistung ehrlicher Schülerantworten und ausgewogener Stichprobenverteilung.',
      'Sachliche Auswertung kleiner Zahlenwerte ohne unzulässige Verallgemeinerung.',
      'Terminkoordination im Schulalltag und kompakte Bündelung der Fachhinweise.',
    ];
    const justificationsPool = [
      `Gewählt, um die Frage zu „${safeTitle}“ systematisch mit überprüfbaren Belegen zu untersuchen.`,
      `Geeignete Methode, um „${displayQuestion}“ anhand konkreter Schulbeobachtungen zu prüfen.`,
      `Eingesetzt, um die Praxisrelevanz von „${displayQuestion}“ im Unterrichtsalltag zu erfassen.`,
    ];
    const jIdx = hashVariantIndex(`${seedKey}:jde:${questionNumber}`, justificationsPool.length);
    return {
      tools: toolsPool[idx],
      toolJustification: justificationsPool[jIdx],
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `Schulbuch des ägyptischen Bildungsministeriums (${safeSubject}), Egyptian Knowledge Bank (EKB), Fachbeiträge zu „${safeTitle}“`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'IT') {
    const toolsPool = [
      'Analisi di documenti e libri di testo',
      'Osservazione di risorse linguistiche digitali',
      'Questionario strutturato per gli studenti',
      'Analisi statistica e comparativa dei dati',
      'Brevi interviste guidate con i docenti',
    ];
    const samplesPool = [
      `Unità didattiche di ${safeSubject} (2° anno di Baccalaureato)`,
      `Articoli didattici verificati pubblicati nell'anno scolastico corrente`,
      `Campione di 35 studenti presso ${safeSchool}`,
      `Risposte al questionario scolastico e indicatori recenti`,
      `3–5 docenti di ${safeSubject} intervistati in due settimane`,
    ];
    const challengesPool = [
      'Distinguere le fonti accademiche affidabili; superato tramite EKB.',
      'Selezionare materiali mirati coerenti con il programma ufficiale.',
      'Garantire risposte sincere ed equilibrio del campione scolastico.',
      'Interpretare i dati quantitativi senza generalizzazioni affrettate.',
      'Coordinare i colloqui negli orari scolastici e sintetizzare gli appunti.',
    ];
    return {
      tools: toolsPool[idx],
      toolJustification: `Strumento scelto per esaminare "${displayQuestion}" in modo sistematico e documentato.`,
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `Libro di testo ufficiale (${safeSubject}), Egyptian Knowledge Bank (EKB), studi su "${safeTitle}"`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'ES') {
    const toolsPool = [
      'Análisis documental y de libros de texto',
      'Observación de recursos educativos digitales',
      'Cuestionario estructurado para estudiantes',
      'Análisis estadístico y comparativo',
      'Entrevistas breves con docentes de la materia',
    ];
    const samplesPool = [
      `Unidades seleccionadas del programa de ${safeSubject} (2.º de Bachillerato)`,
      `Materiales académicos verificados del ciclo escolar actual`,
      `Muestra de 35 estudiantes de ${safeSchool}`,
      `Resultados del cuestionario estudiantil e indicadores recientes`,
      `3 a 5 docentes de ${safeSubject} durante dos semanas lectivas`,
    ];
    const challengesPool = [
      'Separar fuentes académicas verificadas mediante la plataforma EKB.',
      'Delimitar los recursos digitales al alcance del programa oficial.',
      'Asegurar respuestas auténticas y representativas en la muestra.',
      'Analizar tendencias porcentuales con rigor metodológico.',
      'Coordinar entrevistas dentro del horario escolar.',
    ];
    return {
      tools: toolsPool[idx],
      toolJustification: `Herramienta seleccionada para analizar "${displayQuestion}" con evidencia verificable.`,
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `Libro oficial (${safeSubject}), Egyptian Knowledge Bank (EKB), fuentes sobre "${safeTitle}"`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'ZH') {
    const toolsPool = [
      '教材与文献内容分析法',
      '数字课程与学习资源观察法',
      '结构化学生问卷调查法',
      '数据统计与对比分析法',
      '教师半结构化访谈法',
    ];
    const samplesPool = [
      `${safeSubject}课程核心单元与教材资料`,
      `本学年最新经核验的数字教学资源`,
      `${safeSchool}的35名学生样本`,
      `本学期课堂问卷数据与统计指标`,
      `3至5位${safeSubject}学科教师访谈`,
    ];
    const challengesPool = [
      '甄别权威学术来源，通过埃及知识库交叉核验解决。',
      '精简资料范围以紧扣高中二年级课程大纲。',
      '确保学生问卷反馈真实客观、样本分布均衡。',
      '谨慎解读统计数据比例，避免过度推论。',
      '协调校内访谈时间并精准整理核心观点。',
    ];
    return {
      tools: toolsPool[idx],
      toolJustification: `选用该研究工具以系统化、可验证的方式探讨“${displayQuestion}”。`,
      sampleOrTimeframe: samplesPool[idx],
      primarySources: `官方教材（${safeSubject}）、埃及知识库（EKB）及围绕“${safeTitle}”的学术资料`,
      potentialChallenges: challengesPool[idx],
    };
  }

  if (lang === 'FOREIGN') {
    return {
      tools: 'Content analysis, structured questionnaire & comparative study',
      toolJustification: `Chosen to examine "${displayQuestion}" systematically with verifiable academic evidence.`,
      sampleOrTimeframe: `35 Baccalaureate students at ${safeSchool} and official ${safeSubject} curriculum materials`,
      primarySources: `Official ${safeSubject} syllabus, Egyptian Knowledge Bank (EKB), and verified references on "${safeTitle}"`,
      potentialChallenges: 'Verifying primary terminology and cross-checking academic sources accurately.',
    };
  }

  const toolsPool = [
    'تحليل وثائق ونصوص ومصادر المنهج',
    'تحليل وملاحظة نماذج تطبيقية ومحتوى تعليمي',
    'استبيان ميداني موجّه للطلاب',
    'تحليل بيانات ومقارنة مؤشرات وإحصاءات',
    'مقابلات شبه مقننة مع معلمين ومتخصصين',
  ];
  const samplesPool = [
    `وحدات ونصوص مقرر ${safeSubject} للصف الثاني بكالوريا والدراسات المرتبطة بها خلال الفصل الدراسي الحالي`,
    `عينة منتقاة من المحتوى التعليمي والمبادرات المصرية الموثقة المنشورة حديثاً`,
    `عينة من 35 طالباً وطالبة بالصف الثاني بكالوريا في ${safeSchool} خلال أسبوعين`,
    `بيانات الاستبيان الطلابي والتقارير الرسمية ذات الصلة بموضوع البحث خلال العام الدراسي الجاري`,
    `3 إلى 5 معلمين وموجهين في مادة ${safeSubject} لإثراء الجانب التطبيقي`,
  ];
  const challengesPool = [
    'صعوبة فرز المصادر المتعددة، والتغلب عليها بالاعتماد على بنك المعرفة المصري ومراجع الوزارة.',
    'اتساع المادة العلمية وتداخل أمثلتها، ويُعالج بالتركيز المباشر على محاور السؤال الفرعي.',
    'التفاوت في جدية استجابات العينة أو ضيق وقت الحصص الدراسية، مع ضمان سرية البيانات.',
    'الحاجة إلى دقة القراءة الإحصائية وعدم تعميم النتائج الجزئية خارج سياق العينة.',
    'تنسيق مواعيد المقابلات داخل اليوم الدراسي وتلخيص الملاحظات التخصصية بدقة.',
  ];
  const justificationsPool = [
    `تتيح هذه الأداة فحص محور «${displayQuestion}» بأسلوب عملي دقيق يجمع بين الشواهد الميدانية والتوثيق العلمي.`,
    `اختيرت هذه الأداة لقياس أبعاد «${displayQuestion}» اعتماداً على بيانات موثقة وشواهد من البيئة المدرسية.`,
    `تساعد هذه الوسيلة على تحليل سؤال «${displayQuestion}» بطريقة موضوعية بعيداً عن الانطباعات العامة.`,
  ];
  const jIdx = hashVariantIndex(`${seedKey}:jar:${questionNumber}`, justificationsPool.length);
  return {
    tools: toolsPool[idx],
    toolJustification: justificationsPool[jIdx],
    sampleOrTimeframe: samplesPool[idx],
    primarySources: `كتاب وزارة التربية والتعليم لمادة ${safeSubject}، وبنك المعرفة المصري، وتقارير ومبادرات تعليمية موثقة حول «${safeTitle}»`,
    potentialChallenges: challengesPool[idx],
  };
}

const MABHATH_STYLE_ROTATIONS: MabhathPresentationStyle[][] = [
  ['narrative', 'points', 'comparison', 'case_study', 'synthesis'],
  ['case_study', 'narrative', 'points', 'comparison', 'synthesis'],
  ['points', 'comparison', 'narrative', 'synthesis', 'case_study'],
  ['narrative', 'case_study', 'comparison', 'points', 'synthesis'],
];

function resolveMabhathPresentationStyle(
  questionNumber: number,
  seedKey: string
): MabhathPresentationStyle {
  const rotIdx = hashVariantIndex(seedKey || 'default-rot', MABHATH_STYLE_ROTATIONS.length);
  const rot = MABHATH_STYLE_ROTATIONS[rotIdx];
  return rot[(Math.max(1, questionNumber) - 1) % rot.length];
}

function getClosingHeadingForSection(
  questionNumber: number,
  lang: ResearchLanguage,
  seedKey: string,
  provided?: string
): string {
  const cleanProvided = String(provided || '').trim();
  if (
    cleanProvided &&
    !/الخلاصة التحليلية للمبحث|Key Analytical Takeaway|Synthèse analytique/i.test(cleanProvided)
  ) {
    return cleanProvided;
  }
  const shift = hashVariantIndex(`${seedKey}:close`, 5);
  const idx = (Math.max(1, questionNumber) - 1 + shift) % 5;
  if (lang === 'EN') {
    return [
      'Student Finding on This Question',
      'Core Insight from This Section',
      'Connection to the Main Research Question',
      'Practical Classroom Observation',
      'Analytical Wrap-Up',
    ][idx];
  }
  if (lang === 'FR') {
    return [
      'Observation clé de cette partie',
      'Bilan analytique de l’élève',
      'Lien avec la question principale',
      'Remarque pratique de terrain',
      'Synthèse de la section',
    ][idx];
  }
  if (lang === 'DE') {
    return [
      'Zentrale Erkenntnis dieses Abschnitts',
      'Schülerfazit zu dieser Teilfrage',
      'Bezug zur Hauptforschungsfrage',
      'Praxisnahe Unterrichtsbeobachtung',
      'Analytische Zusammenfassung',
    ][idx];
  }
  if (lang === 'IT') {
    return [
      'Sintesi dello studente',
      'Osservazione chiave della sezione',
      'Collegamento con la domanda principale',
      'Nota applicativa scolastica',
      'Bilancio analitico',
    ][idx];
  }
  if (lang === 'ES') {
    return [
      'Síntesis del estudiante',
      'Hallazgo clave de la sección',
      'Relación con la pregunta principal',
      'Observación práctica en el aula',
      'Balance analítico final',
    ][idx];
  }
  if (lang === 'ZH') {
    return [
      '本部分核心结论',
      '学生分析要点',
      '与主研究问题的关联',
      '课堂实践观察',
      '专题总结与思考',
    ][idx];
  }
  if (lang === 'FOREIGN') {
    return [
      'Section Synthesis',
      'Core Analytical Finding',
      'Link to Main Research Question',
      'Practical Classroom Insight',
      'Summary & Conclusion',
    ][idx];
  }
  return [
    'ما توصل إليه الطالب في هذا المحور',
    'نتيجة البحث في هذا الجزء',
    'ارتباط المحور بالسؤال الرئيسي',
    'ملاحظة تطبيقية ختامية',
    'خلاصة المناقشة والتحليل',
  ][idx];
}

export function stripLeadingSubsectionPrefix(rawHeading: string): string {
  let out = String(rawHeading || '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i += 1) {
    const next = out
      .replace(/^\(\s*(?:\d{1,2}|[أ-ي]|[A-Za-z])\s*\)\s*[-.:–—]*\s*/, '')
      .replace(/^(?:\d{1,2}|[أبجدهـوز])\s*[-.:–—]\s*/, '')
      .replace(/^[A-Da-d]\s*[.):\-–—]\s+/, '')
      .replace(/^(?:أول[اًا]|ثاني[اًا]|ثالث[اًا]|رابع[اًا]|خامس[اًا])\s*(?:[:.\-–—]\s*|\s+(?=\S))/, '')
      .replace(
        /^(?:First(?:ly)?|Second(?:ly)?|Third(?:ly)?|Fourth(?:ly)?|Fifth(?:ly)?|Premièrement|Deuxièmement|Troisièmement|Quatrièmement|Erstens|Zweitens|Drittens|Viertens|In primo luogo|In secondo luogo|En primer lugar|En segundo lugar)\s*[:.\-–—]\s*/i,
        ''
      )
      .trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function formatSubsectionLabelForStyle(
  style: MabhathPresentationStyle,
  subIdx: number,
  lang: ResearchLanguage
): string {
  if (style === 'narrative' || style === 'case_study') {
    return '';
  }
  if (style === 'points') {
    return lang === 'AR' ? `${subIdx + 1}-` : `${subIdx + 1}.`;
  }
  if (style === 'comparison') {
    if (lang === 'AR') {
      return ['أ-', 'ب-', 'ج-', 'د-'][subIdx] || `${subIdx + 1}-`;
    }
    return ['A.', 'B.', 'C.', 'D.'][subIdx] || `${subIdx + 1}.`;
  }
  // Only the 'synthesis' style (at most 1 out of 5 mabahith) uses classic ordinals
  if (lang === 'EN' || lang === 'FOREIGN') {
    return ['First', 'Second', 'Third', 'Fourth'][subIdx] || `${subIdx + 1}.`;
  }
  if (lang === 'FR') {
    return ['Premièrement', 'Deuxièmement', 'Troisièmement', 'Quatrièmement'][subIdx] || `${subIdx + 1}.`;
  }
  if (lang === 'DE') {
    return ['Erstens', 'Zweitens', 'Drittens', 'Viertens'][subIdx] || `${subIdx + 1}.`;
  }
  if (lang === 'IT') {
    return ['Primo', 'Secondo', 'Terzo', 'Quarto'][subIdx] || `${subIdx + 1}.`;
  }
  if (lang === 'ES') {
    return ['Primero', 'Segundo', 'Tercero', 'Cuarto'][subIdx] || `${subIdx + 1}.`;
  }
  if (lang === 'ZH') {
    return ['一、', '二、', '三、', '四、'][subIdx] || `${subIdx + 1}.`;
  }
  return ['أولاً', 'ثانياً', 'ثالثاً', 'رابعاً'][subIdx] || `${subIdx + 1}-`;
}

function extractFirstSentenceConcise(text: string, maxChars = 135): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const firstSent = clean.split(/(?<=[.!؟。])\s*/)[0] || clean;
  if (firstSent.length <= maxChars) return firstSent;
  const sliced = firstSent.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 45 ? sliced.slice(0, lastSpace) : sliced).replace(/[\s،,.;:؟?!]+$/u, '')}.`;
}

function sanitizeComparisonTable(
  rawTable: RawMabhath['comparisonTable'] | undefined,
  subsections: MabhathSubsection[],
  lang: ResearchLanguage
): MabhathComparisonTable | undefined {
  if (
    rawTable &&
    Array.isArray(rawTable.rows) &&
    rawTable.rows.length >= 2 &&
    Array.isArray(rawTable.headers) &&
    rawTable.headers.length >= 2
  ) {
    const cleanRows = rawTable.rows
      .map((r) => [String(r?.[0] || '').trim(), String(r?.[1] || '').trim()] as [string, string])
      .filter(([a, b]) => Boolean(a && b))
      .slice(0, 4);
    if (cleanRows.length >= 2) {
      return {
        caption:
          String(rawTable.caption || '').trim() ||
          (lang === 'EN' || lang === 'FOREIGN'
            ? 'Comparative Summary of Key Axes'
            : lang === 'FR'
              ? 'Tableau comparatif des axes étudiés'
              : lang === 'DE'
                ? 'Vergleichende Übersicht der Analyseachsen'
                : lang === 'IT'
                  ? 'Sintesi comparativa degli assi analizzati'
                  : lang === 'ES'
                    ? 'Resumen comparativo de los ejes analizados'
                    : lang === 'ZH'
                      ? '核心分析维度对比表'
                      : 'مقارنة موجزة لمحاور الدراسة في هذا الجزء'),
        headers: [
          String(rawTable.headers[0] || '').trim(),
          String(rawTable.headers[1] || '').trim(),
        ],
        rows: cleanRows,
      };
    }
  }
  if (subsections.length < 2) return undefined;
  return {
    caption:
      lang === 'EN' || lang === 'FOREIGN'
        ? 'Comparative Overview of Analytical Dimensions'
        : lang === 'FR'
          ? 'Synthèse comparative des aspects analysés'
          : lang === 'DE'
            ? 'Vergleichender Überblick der untersuchten Dimensionen'
            : lang === 'IT'
              ? 'Quadro comparativo delle dimensioni analizzate'
              : lang === 'ES'
                ? 'Cuadro comparativo de dimensiones analíticas'
                : lang === 'ZH'
                  ? '分析维度对比概览'
                  : 'مقارنة تطبيقية بين الجوانب التحليلية للمحور',
    headers:
      lang === 'EN' || lang === 'FOREIGN'
        ? ['Analytical Dimension', 'Core Evidence & Application']
        : lang === 'FR'
          ? ['Dimension analysée', 'Application et constat clé']
          : lang === 'DE'
            ? ['Analysedimension', 'Kernaussage & Schulpraxis']
            : lang === 'IT'
              ? ['Dimensione analitica', 'Evidenza e applicazione']
              : lang === 'ES'
                ? ['Dimensión analítica', 'Evidencia y aplicación']
                : lang === 'ZH'
                  ? ['分析维度', '核心论据与实践应用']
                  : ['البعد التحليلي', 'الخلاصة التطبيقية والشاهد'],
    rows: subsections.slice(0, 4).map((sub) => [
      sub.heading,
      extractFirstSentenceConcise(sub.paragraphs?.[0] || sub.heading, 145),
    ]),
  };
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
    lang === 'EN' || lang === 'FOREIGN'
      ? `Section ${questionNumber}: Answer to Research Question ${questionNumber}`
      : lang === 'FR'
        ? `Section ${questionNumber} : Réponse à la question ${questionNumber}`
        : lang === 'DE'
          ? `Abschnitt ${questionNumber}: Antwort auf Forschungsfrage ${questionNumber}`
          : lang === 'IT'
            ? `Sezione ${questionNumber}: Risposta alla domanda ${questionNumber}`
            : lang === 'ES'
              ? `Sección ${questionNumber}: Respuesta a la pregunta ${questionNumber}`
              : lang === 'ZH'
                ? `第 ${questionNumber} 章：分研究问题（${questionNumber}）探讨`
                : `المبحث ${ordinal}: إجابة السؤال ${ordinal}`;

  const qText = input.questions[questionNumber - 1] || '';
  const seedKey = `${input.referenceCode}:${input.studentName}:${input.researchTitle}`;
  const fallbackWorkPlan = getDefaultMabhathWorkPlan(
    questionNumber,
    qText,
    input.subject,
    input.researchTitle,
    input.schoolName,
    lang,
    `${input.referenceCode}:${input.studentName}`
  );

  const style =
    raw?.presentationStyle || resolveMabhathPresentationStyle(questionNumber, seedKey);

  const rawSources = Array.isArray(raw?.sectionSources)
    ? raw!.sectionSources.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean)
    : [];

  const subsections = (raw?.subsections || []).slice(0, 4).map((sub, subIdx) => ({
    ...sub,
    label: formatSubsectionLabelForStyle(style, subIdx, lang),
    heading: stripLeadingSubsectionPrefix(sub.heading),
  }));

  const bulletHighlights =
    style === 'points'
      ? Array.isArray(raw?.bulletHighlights) && raw!.bulletHighlights.length >= 2
        ? raw!.bulletHighlights.map((b) => String(b || '').trim()).filter(Boolean).slice(0, 4)
        : subsections
            .slice(0, 3)
            .map((sub) => extractFirstSentenceConcise(sub.paragraphs?.[0] || sub.heading, 130))
            .filter(Boolean)
      : undefined;

  const caseHighlight =
    style === 'case_study'
      ? String(raw?.caseHighlight || '').trim() ||
        extractFirstSentenceConcise(
          subsections[2]?.paragraphs?.[0] || subsections[1]?.paragraphs?.[0] || '',
          210
        )
      : undefined;

  const comparisonTable =
    style === 'comparison'
      ? sanitizeComparisonTable(raw?.comparisonTable, subsections, lang)
      : undefined;

  const result: GeneratedMabhath = {
    questionNumber,
    questionText: qText,
    assignedStudentLabel: getAssignedStudentLabel(questionNumber, input, lang),
    mabhathTitle: raw?.mabhathTitle || defaultTitle,
    introNote: raw?.introNote || '',
    presentationStyle: style,
    closingHeading: getClosingHeadingForSection(
      questionNumber,
      lang,
      seedKey,
      raw?.closingHeading
    ),
    subsections,
    bulletHighlights: bulletHighlights && bulletHighlights.length >= 2 ? bulletHighlights : undefined,
    caseHighlight: caseHighlight || undefined,
    comparisonTable,
    keyTakeaway: raw?.keyTakeaway || '',
    sectionSources: rawSources.length > 0 ? rawSources.slice(0, 3) : undefined,
    workPlan: {
      tools: raw?.workPlan?.tools?.trim() || fallbackWorkPlan.tools,
      toolJustification:
        raw?.workPlan?.toolJustification?.trim() || fallbackWorkPlan.toolJustification,
      sampleOrTimeframe:
        raw?.workPlan?.sampleOrTimeframe?.trim() || fallbackWorkPlan.sampleOrTimeframe,
      primarySources:
        raw?.workPlan?.primarySources?.trim() || fallbackWorkPlan.primarySources,
      potentialChallenges:
        raw?.workPlan?.potentialChallenges?.trim() || fallbackWorkPlan.potentialChallenges,
    },
    wordCount: 0,
  };
  result.wordCount = countMabhathWords(result);
  return result;
}

function buildBudgetSafetyPromptInstruction(
  lang: ResearchLanguage,
  targetLanguageNative = '',
  minWords = settings.MIN_TARGET_WORDS,
  maxWords = settings.MAX_TARGET_WORDS
): string {
  const softMax = RESEARCH_SOFT_MAX_OUTPUT_TOKENS.toLocaleString('en-US');
  const alertMax = RESEARCH_ALERT_OUTPUT_TOKENS.toLocaleString('en-US');
  const minW = minWords.toLocaleString('en-US');
  const maxW = maxWords.toLocaleString('en-US');
  const targetW = Math.round((minWords + maxWords) / 2).toLocaleString('en-US');

  if (lang === 'EN') {
    return `- WORD RANGE (${minW}–${maxW} WORDS): Keep the ENTIRE paper between ${minW} and ${maxW} words (target ~${targetW}; NEVER exceed ${maxW}!). Calm, clear 2nd-year Baccalaureate student voice, zero filler/duplication, [1]..[N] citations only, under ~${softMax}–${alertMax} tokens. Close JSON cleanly.`;
  }
  if (lang === 'FR') {
    return `- LONGUEUR (${minW}–${maxW} MOTS) : Maintenez tout le mémoire entre ${minW} et ${maxW} mots (cible ~${targetW}). Style lycéen clair, zéro répétition, citations [1]..[N] uniquement, sous ~${softMax}–${alertMax} jetons.`;
  }
  if (lang === 'DE') {
    return `- WORTLIMIT (${minW}–${maxW} WÖRTER): Gesamtarbeit strikt zwischen ${minW} und ${maxW} Wörtern (Ziel ~${targetW}). Ruhiger Schülerstil ohne Füllsätze, Zitate nur als [1]..[N], unter ~${softMax}–${alertMax} Tokens.`;
  }
  if (lang !== 'AR') {
    const langDisplay = targetLanguageNative || lang;
    return `- WORD RANGE (${minW}–${maxW} WORDS IN ${langDisplay}): Keep total words between ${minW} and ${maxW} (target ~${targetW}). Clear high-school voice, zero repeated paragraphs, [1]..[N] citations ONLY.`;
  }

  return `- نطاق الكلمات الإلزامي (${minW}–${maxW} كلمة، المستهدف ~${targetW} كلمة، لا تتجاوز ${maxW} كلمة!): اكتب بأسلوب طالب مجتهد بالصف الثاني الثانوي بالبكالوريا المصرية هادئ وواضح بدون حشو أو تكرار فقرات، ووحّد التوثيق بالأقواس المربعة [1]..[N]، مع إبقاء المخرجات ضمن (${softMax}–${alertMax} توكن) وإغلاق JSON كاملاً.`;
}

function buildMabhathInstructions(
  questionNumber: number,
  input: ResearchGenerationInput,
  lang: ResearchLanguage,
  profile?: HumanStyleProfile,
  targetLanguageNative = ''
): string {
  const rawQuestionText = input.questions[questionNumber - 1];
  const questionText = isEmptyOrNoSubQuestion(rawQuestionText) ? '' : String(rawQuestionText || '').trim();
  const assignedLabel = getAssignedStudentLabel(questionNumber, input, lang);
  const pickedIdx =
    profile?.sectionBlueprints?.[questionNumber - 1] ??
    ((profile?.blueprintOffset ?? 0) + questionNumber - 1);
  const seedKey = `${input.referenceCode}:${input.studentName}:${input.researchTitle}`;
  const style = resolveMabhathPresentationStyle(questionNumber, seedKey);

  if (lang === 'EN') {
    const bp =
      ENGLISH_SUBSECTION_BLUEPRINTS[pickedIdx % ENGLISH_SUBSECTION_BLUEPRINTS.length];
    const styleDirective =
      style === 'narrative'
        ? 'Present as smooth analytical prose with 4 descriptive subheadings ("label": "").'
        : style === 'points'
          ? 'Present with numbered labels ("1.", "2.", "3.", "4.") AND include "bulletHighlights" (4 crisp takeaways).'
          : style === 'comparison'
            ? 'Present with lettered labels ("A.", "B.", "C.", "D.") AND include a concise 2-column "comparisonTable".'
            : style === 'case_study'
              ? 'Present with descriptive subheadings ("label": "") AND include an Egyptian school "caseHighlight" (40-50 words).'
              : 'Present with analytical subheadings ("First", "Second", "Third", "Fourth") with practical Egyptian school links.';

    return `**Section ${questionNumber} (Q${questionNumber} — STRICT MATCH):** "${questionText || `Analytical Theme ${questionNumber}`}"
- ${assignedLabel} (output strictly as "mabhath${questionNumber}")
- Style: ${styleDirective}
- Balanced Length: **~660 to 730 clear words** (max 760 words; zero filler or repeated paragraphs).
- 4 subsections (2 focused paragraphs each, ~60–70 words/para): definition (${bp[0]}), examples (${bp[1]}), Egyptian school context matching sample in "workPlan" (${bp[2]}), and synthesis (${bp[3]}).
- Use [1], [2] brackets ONLY, concise "introNote" (30–40w), "closingHeading", "keyTakeaway" (40–55w), "sectionSources" (2–3 refs), and matching "workPlan".`;
  }

  if (lang === 'FR') {
    const bp =
      FRENCH_SUBSECTION_BLUEPRINTS[pickedIdx % FRENCH_SUBSECTION_BLUEPRINTS.length];
    const styleDirective =
      style === 'narrative'
        ? 'Prose analytique fluide avec 4 titres descriptifs ("label": "").'
        : style === 'points'
          ? 'Repères numérotés ("1.", "2.", "3.", "4.") et "bulletHighlights" (4 points clés).'
          : style === 'comparison'
            ? 'Repères ("A.", "B.", "C.", "D.") et "comparisonTable" à 2 colonnes.'
            : style === 'case_study'
              ? 'Titres descriptifs ("label": "") et "caseHighlight" scolaire concret (40-50 mots).'
              : 'Structure ("Premièrement", "Deuxièmement", "Troisièmement", "Quatrièmement").';

    return `**Section ${questionNumber} (Q${questionNumber} — ORDRE STRICT) :** "${questionText || `Axe d'analyse ${questionNumber}`}"
- ${assignedLabel} (dans "mabhath${questionNumber}")
- Format : ${styleDirective}
- Longueur cible : **~660 à 730 mots** (max 760 mots ; zéro répétition).
- 4 sous-parties (2 paragraphes chacun, ~60–70 mots) : définition (${bp[0]}), analyse (${bp[1]}), contexte scolaire égyptien cohérent avec "workPlan" (${bp[2]}), synthèse (${bp[3]}).
- Crochets [1], [2] uniquement, "introNote" (30–40 mots), "closingHeading", "keyTakeaway" (40–55 mots), "sectionSources" (2–3) et "workPlan" cohérent.`;
  }

  if (lang === 'DE') {
    const bp =
      GERMAN_SUBSECTION_BLUEPRINTS[pickedIdx % GERMAN_SUBSECTION_BLUEPRINTS.length];
    const styleDirective =
      style === 'narrative'
        ? 'Fließende Prosa mit 4 Unterüberschriften ("label": "").'
        : style === 'points'
          ? 'Nummerierte Marken ("1.", "2.", "3.", "4.") und "bulletHighlights" (4 Kernpunkte).'
          : style === 'comparison'
            ? 'Buchstaben ("A.", "B.", "C.", "D.") und zweispaltige "comparisonTable".'
            : style === 'case_study'
              ? 'Unterüberschriften ("label": "") und Schulbeispiel in "caseHighlight" (40–50 Wörter).'
              : 'Gliederung ("Erstens", "Zweitens", "Drittens", "Viertens").';

    return `**Abschnitt ${questionNumber} (Teilfrage ${questionNumber}):** "${questionText || `Schwerpunkt ${questionNumber}`}"
- ${assignedLabel} (strict in "mabhath${questionNumber}")
- Format: ${styleDirective}
- Zielumfang: ca. **660 bis 730 klare Wörter** (max. 760 Wörter; keine Wiederholungen).
- 4 Unterpunkte (je 2 Absätze à ~60–70 Wörter): Begriff (${bp[0]}), Analyse (${bp[1]}), Schulbezug & einheitliche Stichprobe wie in "workPlan" (${bp[2]}), Teilfazit (${bp[3]}).
- Zitate nur als [1], [2], kurze "introNote" (30–40 W.), "closingHeading", "keyTakeaway" (40–55 W.), "sectionSources" (2–3) und stimmiger "workPlan".`;
  }

  if (lang === 'IT' || lang === 'ES' || lang === 'ZH' || lang === 'FOREIGN') {
    const bp =
      ENGLISH_SUBSECTION_BLUEPRINTS[pickedIdx % ENGLISH_SUBSECTION_BLUEPRINTS.length];
    const langDisplay = targetLanguageNative || lang;
    const styleDirective =
      style === 'narrative'
        ? `Smooth prose in ${langDisplay} with 4 descriptive subheadings ("label": "").`
        : style === 'points'
          ? `Numbered labels ("1.", "2.", "3.", "4.") + "bulletHighlights" (4 points in ${langDisplay}).`
          : style === 'comparison'
            ? `Lettered labels ("A.", "B.", "C.", "D.") + 2-column "comparisonTable" in ${langDisplay}.`
            : style === 'case_study'
              ? `Descriptive subheadings ("label": "") + school "caseHighlight" (40–50 words in ${langDisplay}).`
              : `4 subsections linking theory to Egyptian school reality in ${langDisplay}.`;

    return `**Section ${questionNumber} (Q${questionNumber} — 100% IN ${langDisplay}):** "${questionText || `Theme ${questionNumber}`}"
- ${assignedLabel} (output strictly in "mabhath${questionNumber}")
- Style: ${styleDirective}
- Target Length: **~660 to 730 words** in ${langDisplay} (max 760 words; zero filler/duplication).
- 4 subsections (2 paragraphs each, ~60–70 words/para): definition (${bp[0]}), examples (${bp[1]}), Egyptian school context aligned with "workPlan" (${bp[2]}), synthesis (${bp[3]}).
- [1], [2] citations ONLY, "introNote" (30–40w), "closingHeading", "keyTakeaway" (40–55w), "sectionSources" (2–3), matching "workPlan".`;
  }

  const arabicOrdinals = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس'];
  const ordinal = arabicOrdinals[questionNumber - 1] || `${questionNumber}`;
  const bp =
    ARABIC_SUBSECTION_BLUEPRINTS[pickedIdx % ARABIC_SUBSECTION_BLUEPRINTS.length];

  const styleDirective =
    style === 'narrative'
      ? 'سرد تحليلي هادئ بعناوين وصفية ("label": "" فارغ).'
      : style === 'points'
        ? 'أرقام ("1-"، "2-"، "3-"، "4-") مع 4 نقاط في "bulletHighlights".'
        : style === 'comparison'
          ? 'حروف ("أ-"، "ب-"، "ج-"، "د-") مع جدول مقارن من عمودين في "comparisonTable".'
          : style === 'case_study'
            ? 'عناوين وصفية ("label": "") مع فقرة تطبيقية من المدرسة المصرية في "caseHighlight" (40–50 كلمة).'
            : 'ترتيب ("أولاً"، "ثانياً"، "ثالثاً"، "رابعاً") بأسلوب طلابي واضح.';

  return `**المبحث ${ordinal} (السؤال ${questionNumber} — "mabhath${questionNumber}"):** "${questionText || `المحور رقم ${questionNumber}`}"
- ${assignedLabel}
- النمط: ${styleDirective}
- الطول المستهدف: **660 إلى 730 كلمة** بأسلوب طالب ثانوية هادئ وواضح (بحد أقصى 760 كلمة، دون حشو أو تكرار فقرات).
- 4 محاور فرعية (فقرتان في كل محور، ~60–70 كلمة للفقرة): المفهوم (${bp[0]})، التحليل والأمثلة (${bp[1]})، التطبيق المدرسي المصري متطابقاً مع عينة "workPlan" (${bp[2]})، وخلاصة جزئية (${bp[3]}).
- وثّق بـ [1] و[2] فقط، وأضف "introNote" (30–40 كلمة)، "closingHeading"، "keyTakeaway" (40–55 كلمة)، "sectionSources" (2–3 مراجع)، وحقل "workPlan" مطابقاً للمتن.`;
}

function buildDefaultTeamName(
  researchTitle: string,
  subject: string,
  mode: 'INDIVIDUAL' | 'GROUP',
  studentName: string,
  lang: ResearchLanguage,
  seedKey = ''
): string {
  const cleanTitleWords = researchTitle
    .replace(/[«»"'؟?!.,:]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');
  const firstStudentWord = studentName.trim().split(/\s+/)[0] || subject;
  const v = hashVariantIndex(`${seedKey}:${studentName}:${researchTitle}`, 3);
  if (lang === 'EN' || lang === 'FOREIGN') {
    if (mode === 'INDIVIDUAL') {
      return [
        `Scholarly Track — ${firstStudentWord}`,
        `Independent Inquiry — ${firstStudentWord}`,
        `Baccalaureate Focus — ${firstStudentWord}`,
      ][v];
    }
    return [
      `${subject} Research Team`,
      `${cleanTitleWords || subject} Study Group`,
      `${subject} Inquiry Collective`,
    ][v];
  }
  if (lang === 'FR') {
    if (mode === 'INDIVIDUAL') {
      return [
        `Projet Individuel — ${firstStudentWord}`,
        `Parcours Recherche — ${firstStudentWord}`,
        `Dossier Académique — ${firstStudentWord}`,
      ][v];
    }
    return [
      `Équipe de recherche ${subject}`,
      `Groupe d'étude — ${cleanTitleWords || subject}`,
      `Atelier ${subject} (2e Bac)`,
    ][v];
  }
  if (lang === 'DE') {
    if (mode === 'INDIVIDUAL') {
      return [
        `Einzelarbeit — ${firstStudentWord}`,
        `Studienprojekt — ${firstStudentWord}`,
        `Forschungsmappe — ${firstStudentWord}`,
      ][v];
    }
    return [
      `Forschungsteam ${subject}`,
      `Arbeitsgruppe — ${cleanTitleWords || subject}`,
      `Projektgruppe ${subject}`,
    ][v];
  }
  if (lang === 'IT') {
    return mode === 'INDIVIDUAL'
      ? `Ricerca Individuale — ${firstStudentWord}`
      : `Gruppo di Ricerca ${subject}`;
  }
  if (lang === 'ES') {
    return mode === 'INDIVIDUAL'
      ? `Proyecto Individual — ${firstStudentWord}`
      : `Equipo de Investigación ${subject}`;
  }
  if (lang === 'ZH') {
    return mode === 'INDIVIDUAL'
      ? `个人课题组 — ${firstStudentWord}`
      : `${subject}研究小组`;
  }
  if (mode === 'INDIVIDUAL') {
    return [
      `فريق البحث الفردي (${cleanTitleWords || subject})`,
      `مسار الباحث — ${firstStudentWord}`,
      `المشروع البحثي (${firstStudentWord})`,
    ][v];
  }
  return [
    `فريق ${cleanTitleWords || subject}`,
    `مجموعة باحثي ${subject}`,
    `فريق رواد ${cleanTitleWords || subject}`,
  ][v];
}

function buildDefaultMainQuestion(
  researchTitle: string,
  subject: string,
  lang: ResearchLanguage,
  seedKey = ''
): string {
  const v = hashVariantIndex(`${seedKey}:mq:${researchTitle}`, 3);
  if (lang === 'EN' || lang === 'FOREIGN') {
    return [
      `To what extent does a systematic investigation of "${researchTitle}" bridge core concepts in the Grade 2 Egyptian Baccalaureate ${subject} curriculum with measurable practical applications and student awareness across secondary schools in Egypt?`,
      `How can analyzing the scientific, educational, and real-world dimensions of "${researchTitle}" deepen Egyptian Grade 2 Baccalaureate learners' mastery of ${subject} while offering realistic solutions for classroom challenges?`,
      `What key analytical factors and practical impacts emerge when examining "${researchTitle}" in light of Egyptian community realities and the official Grade 2 Baccalaureate ${subject} learning outcomes?`,
    ][v];
  }
  if (lang === 'FR') {
    return [
      `Dans quelle mesure l'étude approfondie de « ${researchTitle} » permet-elle de relier les concepts essentiels du programme égyptien de ${subject} (2e Baccalauréat) aux réalités scolaires et aux défis concrets des lycéens en Égypte ?`,
      `Comment l'analyse méthodique des enjeux scientifiques et pratiques de « ${researchTitle} » contribue-t-elle à consolider la maîtrise de ${subject} chez les élèves égyptiens de deuxième année de Baccalauréat ?`,
      `Quels facteurs déterminants et quelles applications concrètes ressortent de l'examen de « ${researchTitle} » au regard du contexte éducatif égyptien et des objectifs officiels du programme de ${subject} ?`,
    ][v];
  }
  if (lang === 'DE') {
    return [
      `Inwiefern trägt die systematische Untersuchung des Themas „${researchTitle}“ dazu bei, zentrale Inhalte des ägyptischen Lehrplans für ${subject} im 2. Baccalauréat-Jahr mit dem Schulalltag und praktischen Lösungsansätzen zu verknüpfen?`,
      `Wie stärkt eine fundierte sprachliche und sachliche Analyse von „${researchTitle}“ die Kompetenzen ägyptischer Schülerinnen und Schüler im Fach ${subject} angesichts realer Herausforderungen in Schule und Alltag?`,
      `Welche wesentlichen Faktoren und praktischen Auswirkungen ergeben sich bei der Betrachtung von „${researchTitle}“ im Licht der Lernziele des ägyptischen ${subject}-Lehrplans und der Schulpraxis?`,
    ][v];
  }
  if (lang === 'IT') {
    return `In che misura l'analisi sistematica del tema «${researchTitle}» collega gli obiettivi del programma egiziano di ${subject} (2° anno di Baccalaureato) alle esperienze scolastiche e alle applicazioni pratiche quotidiane degli studenti?`;
  }
  if (lang === 'ES') {
    return `¿En qué medida el estudio sistemático de «${researchTitle}» permite vincular los objetivos curriculares de ${subject} (2.º de Bachillerato en Egipto) con experiencias escolares reales y soluciones prácticas para los estudiantes?`;
  }
  if (lang === 'ZH') {
    return `在埃及中学高二学段${subject}课程框架下，对“${researchTitle}”进行系统研究如何在多大程度上将语言学习与校园实践及现实应用紧密结合？`;
  }
  return [
    `إلى أي مدى يسهم التحليل العلمي المنهجي لقضية «${researchTitle}» في ربط المفاهيم الأساسية بمقرر ${subject} للصف الثاني بكالوريا بالتحديات التطبيقية والواقع التعليمي والمجتمعي في المدارس المصرية؟`,
    `كيف يمكن لدراسة الأبعاد العلمية والعملية لموضوع «${researchTitle}» أن تنمّي مهارات الفهم التطبيقي لمقرر ${subject} لدى طلاب الصف الثاني بكالوريا وتقدّم حلولاً واقعية في البيئة المصرية؟`,
    `ما أثر فحص وتحليل إشكالية «${researchTitle}» في تعميق استيعاب نواتج تعلم مادة ${subject} لدى طلاب نظام البكالوريا المصرية وربطها بمشاهد التطبيق الفعلي داخل المدرسة والمجتمع؟`,
  ][v];
}

function buildDefaultSelectionReasons(
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string[] {
  const shift = hashVariantIndex(
    `${input.referenceCode}:${input.studentName}:${input.researchTitle}:reasons`,
    3
  );
  if (lang === 'EN' || lang === 'FOREIGN') {
    const sets = [
      [
        `Observe daily phenomena related to "${input.researchTitle}" within our school and local community.`,
        `Bridge theoretical concepts in ${input.subject} with tangible practical challenges.`,
        `Address authentic questions debated by 2nd Baccalaureate students across Egypt.`,
        `Connect academic study with credible Egyptian Knowledge Bank (EKB) sources and field evidence.`,
        `Produce actionable recommendations useful for students, teachers, and families alike.`,
      ],
      [
        `Explore how "${input.researchTitle}" directly influences student study habits at ${resolveSafeSchoolForProse(input.schoolName, lang)}.`,
        `Evaluate the practical relationship between ${input.subject} principles and Egyptian community life.`,
        `Develop structured evidence-gathering and academic writing skills ahead of final Baccalaureate studies.`,
        `Compare reliable textbook foundations with real-world case examples documented on EKB.`,
        `Offer clear, realistic steps that teachers and learners can adopt inside the classroom.`,
      ],
      [
        `Examine recurring misconceptions around "${input.researchTitle}" through systematic academic analysis.`,
        `Link ${input.subject} curriculum objectives with measurable social and educational outcomes.`,
        `Investigate student attitudes directly via field observation and structured survey questions.`,
        `Strengthen critical reading skills using Ministry references alongside current national initiatives.`,
        `Formulate practical proposals tailored to secondary school students and educational stakeholders.`,
      ],
    ];
    return sets[shift];
  }
  if (lang === 'FR') {
    const sets = [
      [
        `Observer les manifestations concrètes liées à « ${input.researchTitle} » dans notre environnement scolaire.`,
        `Relier les notions théoriques de ${input.subject} aux réalités quotidiennes en Égypte.`,
        `Répondre à une problématique actuelle qui intéresse directement les lycéens de 2e Baccalauréat.`,
        `Exploiter des sources fiables telles que la Banque de Connaissance Égyptienne (EKB).`,
        `Formuler des recommandations pratiques utiles à l'école, aux élèves et aux familles.`,
      ],
      [
        `Analyser l'impact direct de « ${input.researchTitle} » sur les pratiques des élèves à ${resolveSafeSchoolForProse(input.schoolName, 'FR')}.`,
        `Mettre en dialogue les concepts clés de ${input.subject} avec des situations vécues.`,
        `Exercer notre esprit critique à travers la recherche documentaire et l'enquête de terrain.`,
        `Confronter les repères du manuel officiel aux analyses issues de publications fiables.`,
        `Proposer des pistes réalistes adaptées au contexte éducatif égyptien contemporain.`,
      ],
      [
        `Éclairer les nuances de « ${input.researchTitle} » au-delà des idées reçues habituelles.`,
        `Valoriser les acquis du programme de ${input.subject} dans des situations concrètes.`,
        `Recueillir l'avis direct des lycéens afin de mesurer l'intérêt réel du sujet.`,
        `Croiser références académiques et observations scolaires de façon méthodique.`,
        `Rédiger une synthèse claire au service de la communauté éducative.`,
      ],
    ];
    return sets[shift];
  }
  if (lang === 'DE') {
    const sets = [
      [
        `Beobachtung konkreter Alltagssituationen rund um „${input.researchTitle}“ in unserer Schule und Umgebung.`,
        `Verknüpfung der theoretischen Grundlagen im Fach ${input.subject} mit praktischer Anwendung.`,
        `Relevanz des Themas für Jugendliche im 2. Baccalauréat-Jahr in Ägypten.`,
        `Nutzung verlässlicher Quellen wie der Ägyptischen Wissensbank (EKB) und des offiziellen Schulbuchs.`,
        `Entwicklung umsetzbarer Empfehlungen für Lernende, Lehrkräfte und Familien.`,
      ],
      [
        `Untersuchung des Einflusses von „${input.researchTitle}“ auf die Lerngewohnheiten an ${resolveSafeSchoolForProse(input.schoolName, 'DE')}.`,
        `Förderung des kritischen Denkens und der schriftlichen Ausdrucksfähigkeit im Fach ${input.subject}.`,
        `Klärung häufiger Missverständnisse durch systematische Quellenanalyse und Umfragedaten.`,
        `Vergleich zwischen Lehrbuchinhalten und realen Erfahrungsberichten aus dem Schulumfeld.`,
        `Ausarbeitung praxisnaher Vorschläge zur Stärkung des Unterrichts und der Teamarbeit.`,
      ],
      [
        `Vertiefung des Verständnisses für die sprachlichen und kulturellen Aspekte von „${input.researchTitle}“.`,
        `Zusammenführung schulischer Lernziele im Fach ${input.subject} mit messbaren Alltagsbezügen.`,
        `Erhebung authentischer Schülermeinungen mittels Fragebogen und strukturiertem Austausch.`,
        `Einübung wissenschaftlicher Arbeitsmethoden und sauberer Quellenangaben auf Deutsch.`,
        `Bereitstellung einer klaren Entscheidungsgrundlage für schulische Projekte und Aktivitäten.`,
      ],
    ];
    return sets[shift];
  }
  if (lang === 'IT') {
    return [
      `Osservare aspetti concreti legati a «${input.researchTitle}» nella vita scolastica quotidiana.`,
      `Collegare i contenuti teorici di ${input.subject} con situazioni reali in Egitto.`,
      `Approfondire un tema attuale di forte interesse per gli studenti del 2° anno.`,
      `Consultare fonti affidabili come la Egyptian Knowledge Bank (EKB) e il libro di testo.`,
      `Formulare proposte pratiche utili per studenti, insegnanti e famiglie.`,
    ];
  }
  if (lang === 'ES') {
    return [
      `Observar situaciones cotidianas vinculadas a «${input.researchTitle}» en el entorno escolar.`,
      `Conectar la teoría del programa de ${input.subject} con la realidad educativa en Egipto.`,
      `Responder a inquietudes reales de los estudiantes de segundo año de Bachillerato.`,
      `Consultar fuentes académicas confiables como el libro oficial y EKB.`,
      `Aportar recomendaciones prácticas para estudiantes, docentes y familias.`,
    ];
  }
  if (lang === 'ZH') {
    return [
      `观察“${input.researchTitle}”在校园与日常生活中的真实体现。`,
      `将${input.subject}课程理论与埃及现实教育情境有机结合。`,
      `回应高中二年级学生群体普遍关注的核心语言文化议题。`,
      `依托埃及知识库（EKB）与官方教材开展严谨查证。`,
      `为学生、学校与家庭提出切实可行的学习改进建议。`,
    ];
  }
  const sets = [
    [
      `نلاحظ ارتباط قضية «${input.researchTitle}» بواقعنا المدرسي والمجتمعي اليومي مما يستدعي دراستها علمياً.`,
      `الرغبة في ربط المعرفة النظرية في مادة ${input.subject} بتطبيقات واقعية ومشكلات ملموسة.`,
      `أهمية الموضوع لطلاب الصف الثاني بكالوريا وصلته الوثيقة باهتمامات الشباب المصري.`,
      `الاعتماد على مصادر موثوقة وبنك المعرفة المصري ومقارنتها بواقع المدرسة المصرية.`,
      `تقديم نتائج وتوصيات عملية تفيد الطلاب والمعلمين والأسر في تحسين نواتج التعلم.`,
    ],
    [
      `استكشاف الأثر المباشر لموضوع «${input.researchTitle}» على ممارسات الطلاب في ${resolveSafeSchoolForProse(input.schoolName, 'AR')} وبيئتهم المحلية.`,
      `تنمية مهارات التحليل والمقارنة وتوظيف مفاهيم ${input.subject} في قراءة الظواهر الواقعية.`,
      `تفسير التساؤلات التي يثيرها الطلاب حول هذه القضية بأسلوب منهجي منظم وموثق.`,
      `الاستفادة من محتوى بنك المعرفة المصري ومراجع الوزارة في دعم الشواهد التطبيقية.`,
      `صياغة مقترحات قابلة للتطبيق تساعد المدرسة والأسرة والطالب على تطوير الأداء العلمي.`,
    ],
    [
      `تحليل الجوانب الدقيقة لقضية «${input.researchTitle}» بعيداً عن الانطباعات السطحية غير الموثقة.`,
      `إبراز التكامل بين دروس مقرر ${input.subject} ومهارات البحث الميداني التعاوني.`,
      `قياس اتجاهات طلاب الصف الثاني بكالوريا ومواقفهم تجاه أبعاد الموضوع من خلال استبيان مباشر.`,
      `الموازنة بين الفوائد المتحققة والتحديات العملية المرتبطة بتطبيق أفكار البحث في مصر.`,
      `الخروج بخلاصة علمية واضحة وتوصيات موزعة على الأطراف التعليمية الفاعلة.`,
    ],
  ];
  return sets[shift];
}

function buildDefaultLearningOutcomes(
  paper: GeneratedResearchPaper,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string[] {
  const fromCurriculum = (paper.curriculumConnection?.curriculumLinks || [])
    .map((l) => `${l.curriculumTopic}: ${l.researchInsight}`.trim())
    .filter(Boolean);

  if (lang === 'EN' || lang === 'FOREIGN') {
    const defaults = [
      `Distinguish accurately between core theoretical terms and practical realities in ${input.subject}.`,
      `Analyze primary texts, field observations, and student survey evidence critically.`,
      `Author a structured, grammatically sound research paper with properly cited references.`,
      `Collaborate in organizing sub-questions, interviews, and evidence-based discussions.`,
      `Apply ${input.subject} learning outcomes to solve real school and community problems.`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  if (lang === 'FR') {
    const defaults = [
      `Maîtriser avec précision les notions clés du programme de ${input.subject} (2e Baccalauréat).`,
      `Analyser des documents fiables et interpréter des données d'enquête scolaire.`,
      `Rédiger un mémoire structuré dans une langue académique claire et sans erreurs.`,
      `Développer l'esprit d'équipe dans la répartition des tâches et l'argumentation scientifique.`,
      `Relier les acquis du cours aux réalités éducatives et culturelles contemporaines en Égypte.`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  if (lang === 'DE') {
    const defaults = [
      `Zentrale Begriffe und Strukturen des Fachs ${input.subject} sicher verstehen und anwenden.`,
      `Fachtexte, Schülerbeobachtungen und Umfrageergebnisse methodisch auswerten.`,
      `Einen klar gegliederten Forschungsbericht in fehlerfreiem Deutsch verfassen.`,
      `Aufgaben im Forschungsteam verantwortungsvoll verteilen und sachlich argumentieren.`,
      `Unterrichtsinhalte mit dem Alltag ägyptischer Schulen sinnvoll und praxisnah verbinden.`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  if (lang === 'IT') {
    const defaults = [
      `Comprendere con precisione i concetti fondamentali di ${input.subject}.`,
      `Analizzare testi autentici, osservazioni scolastiche e dati del questionario.`,
      `Redigere una relazione di ricerca ben strutturata in italiano corretto.`,
      `Collaborare efficacemente nella divisione dei compiti e nel confronto argomentato.`,
      `Collegare i contenuti di ${input.subject} alla vita scolastica in Egitto.`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  if (lang === 'ES') {
    const defaults = [
      `Comprender con precisión los conceptos esenciales del programa de ${input.subject}.`,
      `Analizar fuentes académicas y resultados reales de encuestas escolares.`,
      `Redactar una investigación bien organizada en español académico claro.`,
      `Colaborar de manera responsable dentro del equipo de investigación.`,
      `Aplicar el aprendizaje de ${input.subject} a situaciones cotidianas en Egipto.`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  if (lang === 'ZH') {
    const defaults = [
      `准确理解并掌握${input.subject}课程核心语言与文化概念。`,
      `科学分析教材文本、课堂观察记录与学生问卷数据。`,
      `使用规范流畅的中文撰写结构清晰的研究报告。`,
      `在小组协作中合理分工并开展理性学术讨论。`,
      `将${input.subject}所学内容与埃及校园及现实生活相结合。`,
    ];
    return [...fromCurriculum, ...defaults].slice(0, 5);
  }
  const defaults = [
    `استيعاب المفاهيم الأساسية في مقرر ${input.subject} للصف الثاني بكالوريا وتمييز تطبيقاتها بدقة.`,
    `تحليل النصوص والشواهد والبيانات الميدانية واستخلاص العلاقات السببية منها بموضوعية.`,
    `كتابة تقرير بحثي منهجي بلغة عربية فصيحة سليمة نحويّاً وإملائيّاً وموثق المصادر.`,
    `توظيف مهارات البحث الجماعي والحوار العلمي في جمع المعلومات وتوزيع المهام.`,
    `تقدير قيمة مقرر ${input.subject} في خدمة المجتمع المصري واقتراح حلول عملية قابلة للتطبيق.`,
  ];
  return [...fromCurriculum, ...defaults].slice(0, 5);
}

function rotateStringList(items: string[], offset: number): string[] {
  if (items.length <= 1) return items;
  const shift = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(shift), ...items.slice(0, shift)];
}

function buildDefaultFieldSurvey(
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): FieldSurveySection {
  const v = hashVariantIndex(
    `${input.referenceCode}:${input.studentName}:${input.researchTitle}:survey`,
    11
  );
  if (lang === 'EN' || lang === 'FOREIGN') {
    const statements = rotateStringList(
      [
        `I encounter topics connected to "${input.researchTitle}" in my daily school or community life.`,
        `Studying ${input.subject} helps me understand the scientific/theoretical background of this issue.`,
        `I rely on trusted platforms such as the Egyptian Knowledge Bank (EKB) when researching ${input.subject}.`,
        `I notice a gap between theoretical textbook explanations and real-world student practices.`,
        `Classroom discussions with my teacher clarify complex points related to "${input.researchTitle}".`,
        `I check the credibility of digital sources before citing them in school assignments.`,
        `I prefer practical examples and real case studies when learning ${input.subject} concepts.`,
        `School activities and student projects strengthen my understanding of ${input.subject}.`,
        `Time management or lack of clear references makes researching such topics challenging at times.`,
        `I would like to participate in school workshops or competitions related to ${input.subject}.`,
        `Applying research findings in school life increases my appreciation for ${input.subject}.`,
      ],
      v
    );
    return {
      title: 'Field Study: Student Questionnaire',
      instructions:
        'A questionnaire consisting of 11 statements answered with one of three options (Yes, Sometimes, No), plus 2 open-ended questions.',
      statements,
      openQuestions:
        v % 2 === 0
          ? [
              `(Open Question) Which aspect or real-world example of "${input.researchTitle}" caught your attention most, and why?`,
              `(Open Question) What practical suggestions do you propose to make studying ${input.subject} and applying these findings more effective in your school?`,
            ]
          : [
              `(Open Question) What real obstacle have you noticed regarding "${input.researchTitle}" in daily student life, and how could it be addressed?`,
              `(Open Question) How can student teams at ${resolveSafeSchoolForProse(input.schoolName, lang)} connect ${input.subject} coursework more closely with practical projects?`,
            ],
    };
  }
  if (lang === 'FR') {
    const statements = rotateStringList(
      [
        `Je rencontre des situations liées à « ${input.researchTitle} » dans mon quotidien scolaire ou social.`,
        `L'étude de la matière ${input.subject} m'a aidé à mieux comprendre les bases de ce sujet.`,
        `J'utilise des ressources fiables comme la Banque de Connaissance Égyptienne (EKB) pour mes recherches.`,
        `Je constate parfois un écart entre la théorie du manuel et la pratique quotidienne.`,
        `Les échanges en classe avec le professeur éclairent les points complexes du sujet.`,
        `Je vérifie la fiabilité d'une source numérique avant de la citer dans un devoir scolaire.`,
        `Je préfère les exemples concrets et les études de cas pour assimiler le programme de ${input.subject}.`,
        `Les projets scolaires collectifs renforcent ma motivation et ma maîtrise du sujet.`,
        `La recherche de sources fiables représente parfois une difficulté lors de la préparation d'un dossier.`,
        `J'aimerais participer à des ateliers ou concours scolaires en lien avec ${input.subject}.`,
        `L'application concrète des acquis de la recherche valorise mon apprentissage en 2e Baccalauréat.`,
      ],
      v
    );
    return {
      title: 'Étude de terrain : Questionnaire auprès des élèves',
      instructions:
        'Questionnaire composé de 11 affirmations à choix multiple (Oui, Parfois, Non) et de 2 questions ouvertes.',
      statements,
      openQuestions:
        v % 2 === 0
          ? [
              `(Question ouverte) Quel aspect ou exemple concret lié à « ${input.researchTitle} » vous a le plus marqué, et pourquoi ?`,
              `(Question ouverte) Quelles suggestions proposez-vous pour enrichir l'enseignement de ${input.subject} dans votre lycée ?`,
            ]
          : [
              `(Question ouverte) Quelle difficulté principale avez-vous observée au sujet de « ${input.researchTitle} » dans la vie scolaire ?`,
              `(Question ouverte) Comment les clubs et activités de ${resolveSafeSchoolForProse(input.schoolName, 'FR')} peuvent-ils valoriser davantage la matière ${input.subject} ?`,
            ],
    };
  }
  if (lang === 'DE') {
    const statements = rotateStringList(
      [
        `Ich begegne Themen rund um „${input.researchTitle}“ in meinem Schul- oder Familienalltag.`,
        `Der Unterricht im Fach ${input.subject} hilft mir, die Grundlagen dieses Themas zu verstehen.`,
        `Bei schulischen Projekten nutze ich verlässliche Plattformen wie die Ägyptische Wissensbank (EKB).`,
        `Zwischen theoretischen Übungen im Buch und der Alltagspraxis besteht manchmal eine Lücke.`,
        `Gespräche mit unserer Lehrkraft im Unterricht klären schwierige Fragen rund um „${input.researchTitle}“.`,
        `Vor dem Zitieren digitaler Quellen prüfe ich ihre sachliche und sprachliche Zuverlässigkeit.`,
        `Ich lerne Inhalte im Fach ${input.subject} leichter anhand konkreter Beispiele und Fallstudien.`,
        `Teamprojekte in der Schule stärken meine sprachliche Sicherheit und Arbeitsmotivation.`,
        `Die Suche nach passenden und gut verständlichen Quellen stellt manchmal eine Herausforderung dar.`,
        `Ich würde gern an Workshops oder Sprachwettbewerben im Bereich ${input.subject} teilnehmen.`,
        `Die praktische Anwendung von Forschungsergebnissen erhöht mein Interesse am Fach ${input.subject}.`,
      ],
      v
    );
    return {
      title: 'Feldstudie: Schülerfragebogen',
      instructions:
        'Fragebogen mit 11 Aussagen zum Ankreuzen (Ja, Manchmal, Nein) sowie 2 offenen Fragen.',
      statements,
      openQuestions:
        v % 2 === 0
          ? [
              `(Offene Frage) Welcher Aspekt oder welches Beispiel zu „${input.researchTitle}“ hat Sie besonders überzeugt und warum?`,
              `(Offene Frage) Welche praktischen Maßnahmen schlagen Sie vor, um das Fach ${input.subject} an Ihrer Schule noch lebendiger zu gestalten?`,
            ]
          : [
              `(Offene Frage) Welches konkrete Hindernis beobachten Sie im Schulalltag in Bezug auf „${input.researchTitle}“?`,
              `(Offene Frage) Wie können Arbeitsgruppen an ${resolveSafeSchoolForProse(input.schoolName, 'DE')} das Fach ${input.subject} stärker mit dem Alltag verbinden?`,
            ],
    };
  }
  if (lang === 'IT') {
    const statements = rotateStringList(
      [
        `Incontro temi legati a «${input.researchTitle}» nella mia vita scolastica o quotidiana.`,
        `Lo studio di ${input.subject} mi aiuta a comprendere le basi di questo argomento.`,
        `Utilizzo piattaforme affidabili come l'Egyptian Knowledge Bank (EKB) per le mie ricerche.`,
        `Noto talvolta un divario tra la teoria del libro di testo e la pratica quotidiana.`,
        `Le discussioni in classe con l'insegnante chiariscono gli aspetti più complessi del tema.`,
        `Verifico l'affidabilità delle fonti digitali prima di citarle nei lavori scolastici.`,
        `Preferisco esempi concreti e casi pratici quando studio i contenuti di ${input.subject}.`,
        `I progetti scolastici di gruppo rafforzano la mia padronanza espressiva in ${input.subject}.`,
        `Trovare fonti chiare e affidabili può risultare difficile durante la preparazione.`,
        `Vorrei partecipare a laboratori o attività scolastiche legate a ${input.subject}.`,
        `Applicare i risultati della ricerca a scuola aumenta il mio interesse per ${input.subject}.`,
      ],
      v
    );
    return {
      title: 'Studio sul campo: Questionario per gli studenti',
      instructions:
        'Questionario composto da 11 affermazioni con tre opzioni (Sì, A volte, No) e 2 domande aperte.',
      statements,
      openQuestions: [
        `(Domanda aperta) Quale aspetto o esempio concreto di «${input.researchTitle}» ha attirato maggiormente la tua attenzione e perché?`,
        `(Domanda aperta) Quali proposte suggerisci per rendere lo studio di ${input.subject} più pratico e coinvolgente a scuola?`,
      ],
    };
  }
  if (lang === 'ES') {
    const statements = rotateStringList(
      [
        `Encuentro situaciones relacionadas con «${input.researchTitle}» en mi vida escolar diaria.`,
        `Estudiar ${input.subject} me ayuda a comprender los fundamentos de este tema.`,
        `Utilizo fuentes confiables como el Banco Egipcio del Conocimiento (EKB) en mis trabajos.`,
        `Percibo a veces una brecha entre la teoría del manual y la práctica cotidiana.`,
        `El diálogo en clase con el profesor aclara los puntos difíciles de «${input.researchTitle}».`,
        `Verifico la credibilidad de cada fuente digital antes de citarla.`,
        `Prefiero ejemplos concretos y casos prácticos para asimilar mejor ${input.subject}.`,
        `Los proyectos en equipo fortalecen mi dominio y motivación en ${input.subject}.`,
        `Seleccionar referencias precisas representa a veces una dificultad al investigar.`,
        `Me gustaría participar en talleres o actividades escolares vinculadas a ${input.subject}.`,
        `Aplicar los hallazgos en la escuela aumenta mi valoración por ${input.subject}.`,
      ],
      v
    );
    return {
      title: 'Estudio de campo: Cuestionario estudiantil',
      instructions:
        'Cuestionario con 11 afirmaciones de respuesta (Sí, A veces, No) y 2 preguntas abiertas.',
      statements,
      openQuestions: [
        `(Pregunta abierta) ¿Qué aspecto o ejemplo real de «${input.researchTitle}» te resultó más significativo y por qué?`,
        `(Pregunta abierta) ¿Qué medidas prácticas propones para mejorar la enseñanza de ${input.subject} en tu escuela?`,
      ],
    };
  }
  if (lang === 'ZH') {
    const statements = rotateStringList(
      [
        `我在日常学习或校园生活中经常接触到与“${input.researchTitle}”相关的现象。`,
        `学习${input.subject}课程帮助我更清晰地理解这一主题的理论基础。`,
        `在准备研究报告时，我会使用埃及知识库（EKB）等权威数字平台。`,
        `我发现教材中的理论讲解与日常实际应用之间有时存在一定差距。`,
        `课堂上与老师的讨论有助于厘清“${input.researchTitle}”中的难点问题。`,
        `在引用网络资料之前，我会先核查其内容来源与学术可靠性。`,
        `相比单纯记忆，我更喜欢结合具体案例和实践场景学习${input.subject}。`,
        `小组合作研究提升了我的表达能力与学习主动性。`,
        `筛选准确参考资料或合理安排时间有时会给研究带来一定挑战。`,
        `我希望能参与与${input.subject}相关的校园工作坊或文化交流活动。`,
        `将研究成果运用于校园实践让我更加体会到学习${input.subject}的价值。`,
      ],
      v
    );
    return {
      title: '实地调研：学生调查问卷',
      instructions: '本问卷包含11道陈述题（选项：是、有时、否）及2道开放式问题。',
      statements,
      openQuestions: [
        `（开放题）在“${input.researchTitle}”的研究中，哪一个现实案例或核心观点最吸引你？为什么？`,
        `（开放题）你对在学校进一步提升${input.subject}教学与实践应用效果有哪些具体建议？`,
      ],
    };
  }
  const statements = rotateStringList(
    [
      `ألاحظ حضوراً ملموساً لقضية «${input.researchTitle}» في حياتي المدرسية أو اليومية.`,
      `ساعدتني دراسة مقرر ${input.subject} على فهم الأساس العلمي لهذا الموضوع بوضوح.`,
      `أعتمد على مصادر تعليمية موثوقة مثل بنك المعرفة المصري ومنصة مدرستنا عند إعداد الأبحاث.`,
      `أرى ضرورة ربط الجوانب النظرية في ${input.subject} بتطبيقات عملية من الواقع المصري.`,
      `تسهم المناقشات الصفية مع المعلم في تبسيط الجوانب المعقدة من موضوع البحث.`,
      `أتحقق من مصداقية المعلومات والمراجع الرقمية قبل الاعتماد عليها في تقاريري المدرسية.`,
      `أفضل الشرح المدعوم بأمثلة واقعية وتجارب تطبيقية عند استذكار موضوعات ${input.subject}.`,
      `تشجعني الأنشطة والبحوث الجماعية على تنمية مهارات البحث والتفكير التحليلي.`,
      `أواجه أحياناً صعوبة في فرز المصادر الدقيقة أو تنظيم الوقت أثناء إعداد المشروعات البحثية.`,
      `أرغب في المشاركة في مسابقات أو أنشطة مدرسية تطبيقية مرتبطة بمادة ${input.subject}.`,
      `أشعر بقيمة أكبر للمنهج الدراسي عندما أرى أثره المباشر في معالجة مشكلات المجتمع.`,
    ],
    v
  );
  return {
    title: 'الدراسة الميدانية: استبيان الطلاب',
    instructions:
      'استبيان من 11 عبارة تُجاب بواحد من ثلاثة اختيارات (نعم، أحياناً، لا)، وسؤالين مفتوحين.',
    statements,
    openQuestions:
      v % 2 === 0
        ? [
            `(سؤال مفتوح) ما أكثر فكرة أو تطبيق واقعي في موضوع «${input.researchTitle}» لفت انتباهك؟ ولماذا؟`,
            `(سؤال مفتوح) ما المقترحات التي تقدمها لتطوير دراسة مادة ${input.subject} وتطبيق نتائج هذا البحث في مدرستك؟`,
          ]
        : [
            `(سؤال مفتوح) ما أبرز تحدٍّ واقعي لمسته حول «${input.researchTitle}» في محيطك المدرسي وكيف تقترح التغلب عليه؟`,
            `(سؤال مفتوح) كيف يمكن توظيف الأنشطة الطلابية في ${resolveSafeSchoolForProse(input.schoolName, 'AR')} لربط مقرر ${input.subject} بالحياة اليومية؟`,
          ],
  };
}

function buildDefaultCategorizedRecommendations(
  plainRecommendations: string[],
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): CategorizedRecommendationGroup[] {
  const recs = plainRecommendations.filter(Boolean);
  const v = hashVariantIndex(`${input.referenceCode}:${input.studentName}:recs`, 2);
  if (lang === 'EN' || lang === 'FOREIGN') {
    return [
      {
        category: 'Students',
        points: [
          recs[0] || `Review core ${input.subject} concepts alongside verified EKB articles weekly.`,
          v === 0
            ? `Verify academic sources carefully and practice structured analytical writing.`
            : `Organize study notes around real Egyptian examples and compare primary evidence carefully.`,
        ],
      },
      {
        category: 'School',
        points: [
          recs[1] || `Organize practical ${input.subject} workshops and guided student research clubs.`,
          v === 0
            ? `Provide teachers with structured rubrics and classroom feedback sessions for student projects.`
            : `Integrate short field observations and collaborative presentations into ${input.subject} lessons.`,
        ],
      },
      {
        category: 'Families',
        points: [
          recs[2] || `Follow up on students' study schedules and encourage critical discussion at home.`,
          v === 0
            ? `Support balanced participation in both digital learning and school cultural activities.`
            : `Provide a calm reading routine and encourage curiosity toward ${input.subject} topics.`,
        ],
      },
      {
        category: 'Content Creators & Educational Entities',
        points: [
          recs[3] || `Produce engaging, curriculum-aligned educational content in clear academic language.`,
          v === 0
            ? `Highlight authentic Egyptian examples that bridge secondary school theory with real life.`
            : `Publish accessible visual guides and documented EKB summaries tailored to 2nd Baccalaureate learners.`,
        ],
      },
    ];
  }
  if (lang === 'FR') {
    return [
      {
        category: 'Les élèves',
        points: [
          recs[0] || `Consolider régulièrement les notions clés de ${input.subject} avec des sources fiables.`,
          v === 0
            ? `Vérifier la fiabilité des documents et pratiquer une rédaction structurée et nuancée.`
            : `Croiser les chapitres du cours avec des lectures complémentaires et des fiches analytiques.`,
        ],
      },
      {
        category: "L'école",
        points: [
          recs[1] || `Organiser des ateliers pratiques et des clubs de recherche autour de ${input.subject}.`,
          v === 0
            ? `Accompagner les élèves par des séances de suivi méthodologique régulières.`
            : `Valoriser les exposés d'élèves et les enquêtes de classe dans l'évaluation formative.`,
        ],
      },
      {
        category: 'Les familles',
        points: [
          recs[2] || `Encourager la lecture régulière et dialoguer avec les jeunes sur leurs projets scolaires.`,
          v === 0
            ? `Soutenir l'équilibre entre ressources numériques fiables et activités culturelles.`
            : `Favoriser un cadre de travail serein et attentif à la curiosité scientifique.`,
        ],
      },
      {
        category: 'Créateurs de contenu et acteurs éducatifs',
        points: [
          recs[3] || `Proposer des contenus pédagogiques clairs, attractifs et fidèles au programme.`,
          v === 0
            ? `Valoriser des exemples concrets issus du contexte éducatif et culturel égyptien.`
            : `Mettre à disposition des dossiers synthétiques fiables adaptés au 2e Baccalauréat.`,
        ],
      },
    ];
  }
  if (lang === 'DE') {
    return [
      {
        category: 'Schülerinnen und Schüler',
        points: [
          recs[0] || `Zentrale Themen des Fachs ${input.subject} regelmäßig anhand geprüfter Quellen vertiefen.`,
          v === 0
            ? `Quellen sorgfältig prüfen und strukturiertes wissenschaftliches Schreiben auf Deutsch üben.`
            : `Unterrichtsnotizen mit konkreten Beispielen verknüpfen und regelmäßig im Team besprechen.`,
        ],
      },
      {
        category: 'Schule',
        points: [
          recs[1] || `Praxisnahe Arbeitsgemeinschaften und Workshops rund um ${input.subject} anbieten.`,
          v === 0
            ? `Klare Bewertungsraster und regelmäßiges Feedback für Schülerprojekte bereitstellen.`
            : `Kurze Umfragen und Teampräsentationen fest in den Unterricht einbinden.`,
        ],
      },
      {
        category: 'Familien',
        points: [
          recs[2] || `Lernpläne begleiten und offene Gespräche über schulische Forschungsthemen fördern.`,
          v === 0
            ? `Eine gesunde Balance zwischen digitalen Lernangeboten und ruhiger Lesezeit unterstützen.`
            : `Neugier am Fach ${input.subject} stärken und eigenständiges Arbeiten zu Hause ermutigen.`,
        ],
      },
      {
        category: 'Bildungsmedien und Institutionen',
        points: [
          recs[3] || `Anschauliche, lehrplannahe Materialien in verständlichem Deutsch veröffentlichen.`,
          v === 0
            ? `Authentische Beispiele aus dem ägyptischen Schulkontext für das 2. Baccalauréat-Jahr aufbereiten.`
            : `Übersichtliche Leitfäden und verlässliche EKB-Zusammenfassungen für Lehrkräfte und Lernende bereitstellen.`,
        ],
      },
    ];
  }
  if (lang === 'IT') {
    return [
      {
        category: 'Studenti',
        points: [
          recs[0] || `Approfondire settimanalmente i concetti di ${input.subject} tramite fonti EKB verificate.`,
          `Verificare l'attendibilità delle fonti e curare la chiarezza espositiva in italiano.`,
        ],
      },
      {
        category: 'Scuola',
        points: [
          recs[1] || `Organizzare laboratori linguistici e gruppi di ricerca scolastica su ${input.subject}.`,
          `Fornire momenti regolari di revisione guidata durante i progetti studenteschi.`,
        ],
      },
      {
        category: 'Famiglie',
        points: [
          recs[2] || `Sostenere l'organizzazione dello studio e incoraggiare il dialogo sui temi scolastici.`,
          `Promuovere un equilibrio sano tra risorse digitali affidabili e lettura costante.`,
        ],
      },
      {
        category: 'Creatori di contenuti ed enti educativi',
        points: [
          recs[3] || `Produrre materiali didattici chiari e coerenti con il programma egiziano di ${input.subject}.`,
          `Valorizzare esempi concreti adatti agli studenti del secondo anno.`,
        ],
      },
    ];
  }
  if (lang === 'ES') {
    return [
      {
        category: 'Estudiantes',
        points: [
          recs[0] || `Repasar semanalmente los contenidos clave de ${input.subject} con apoyo de EKB.`,
          `Verificar la fiabilidad académica de las fuentes antes de redactar.`,
        ],
      },
      {
        category: 'Escuela',
        points: [
          recs[1] || `Organizar talleres prácticos y clubes de estudio vinculados a ${input.subject}.`,
          `Ofrecer retroalimentación continua a los equipos durante el desarrollo de sus proyectos.`,
        ],
      },
      {
        category: 'Familias',
        points: [
          recs[2] || `Acompañar el calendario de estudio y fomentar el diálogo en casa.`,
          `Apoyar el uso equilibrado de herramientas digitales educativas.`,
        ],
      },
      {
        category: 'Creadores educativos e instituciones',
        points: [
          recs[3] || `Publicar materiales didácticos rigurosos y alineados al programa oficial.`,
          `Incorporar ejemplos cercanos al contexto escolar egipcio.`,
        ],
      },
    ];
  }
  if (lang === 'ZH') {
    return [
      {
        category: '学生群体',
        points: [
          recs[0] || `每周结合埃及知识库（EKB）权威资料复习${input.subject}核心知识点。`,
          `养成核查文献来源、规范学术引用与严谨写作的良好习惯。`,
        ],
      },
      {
        category: '学校层面',
        points: [
          recs[1] || `定期开展围绕${input.subject}的专题工作坊与研究性学习社团活动。`,
          `为学生研究项目提供分阶段指导与课堂展示机会。`,
        ],
      },
      {
        category: '家庭支持',
        points: [
          recs[2] || `关注学生的学习计划并鼓励在家就研究主题展开积极讨论。`,
          `营造安静专注的阅读氛围，平衡数字资源使用与自主学习。`,
        ],
      },
      {
        category: '教育内容创作者与机构',
        points: [
          recs[3] || `制作贴合高中二年级大纲的高质量中文教育与科普材料。`,
          `结合埃及本土校园实例编写清晰实用的学习参考指南。`,
        ],
      },
    ];
  }
  return [
    {
      category: 'الطلاب',
      points: [
        recs[0] || `تخصيص وقت منتظم للبحث والقراءة في مصادر ${input.subject} الموثوقة مثل بنك المعرفة المصري.`,
        v === 0
          ? `الالتزام بتوثيق المصادر وتدقيق المعلومات والابتعاد عن النقل غير الموثق.`
          : `تلخيص المفاهيم الأساسية وربطها بشواهد واقعية وتطبيقات صفية متجددة.`,
      ],
    },
    {
      category: 'المدرسة',
      points: [
        recs[1] || `تنظيم ورش عمل وأنشطة صفية دورية تربط منهج ${input.subject} بالتطبيقات الميدانية.`,
        v === 0
          ? `تدريب الطلاب وتوجيههم عبر جلسات تغذية راجعة مستمرة أثناء مراحل إعداد المشروعات البحثية.`
          : `تشجيع المبادرات الطلابية والمسابقات الثقافية التي تنمي مهارات الاستقصاء في ${input.subject}.`,
      ],
    },
    {
      category: 'الأسرة',
      points: [
        recs[2] || `متابعة خطة عمل الأبناء ومناقشتهم في محاور البحث وتشجيعهم على التفكير النقدي.`,
        v === 0
          ? `تهيئة البيئة المناسبة للبحث العلمي المتوازن بين المصادر الرقمية الموثوقة والأنشطة المدرسية.`
          : `دعم القراءة الحرة وتشجيع الحوار الهادف حول القضايا التعليمية والمجتمعية المعاصرة.`,
      ],
    },
    {
      category: 'صناع المحتوى / المجتمع',
      points: [
        recs[3] || `تقديم محتوى تعليمي وعلمي موثق بلغة عربية سليمة وأسلوب جذاب يلائم طلاب المرحلة الثانوية.`,
        v === 0
          ? `إنتاج نماذج وشروحات تطبيقية من الواقع المصري تساعد الطلاب على ربط المنهج بالحياة العملية.`
          : `إعداد ملخصات مرئية وبنوك أمثلة محدثة تدعم مناهج الصف الثاني بكالوريا بدقة ووضوح.`,
      ],
    },
  ];
}

export function computeFullPaperWordCount(paper: GeneratedResearchPaper): number {
  const introWords = countArabicWords(
    [
      paper.introduction.title,
      ...paper.introduction.paragraphs,
      ...(paper.introduction.importancePoints || []),
      ...paper.introduction.objectives,
      paper.introduction.methodologyNote,
    ].join(' ')
  );
  const mabWords = paper.mabāhith.reduce((sum, m) => sum + countMabhathWords(m), 0);
  const conclusionWords = countArabicWords(
    [
      paper.conclusion.title,
      ...paper.conclusion.paragraphs,
      ...paper.conclusion.keyFindings,
      ...(paper.conclusion.acquiredSkills || []),
      ...paper.conclusion.recommendations,
      ...(paper.conclusion.categorizedRecommendations || []).flatMap((g) => [
        g.category,
        ...g.points,
      ]),
    ].join(' ')
  );
  const ministryWords = paper.ministryMeta
    ? countArabicWords(
        [
          paper.ministryMeta.teamName,
          paper.ministryMeta.mainResearchQuestion,
          ...(paper.ministryMeta.selectionReasons || []),
          ...(paper.ministryMeta.learningOutcomes || []),
        ].join(' ')
      )
    : 0;
  const surveyWords = paper.fieldSurvey
    ? countArabicWords(
        [
          paper.fieldSurvey.title,
          paper.fieldSurvey.instructions,
          ...(paper.fieldSurvey.statements || []),
          ...(paper.fieldSurvey.openQuestions || []),
        ].join(' ')
      )
    : 0;
  const refWords = countArabicWords(
    (paper.references || [])
      .map((r) => `${r.title} ${r.authorOrSource} ${r.details}`)
      .join(' ')
  );

  return (
    introWords +
    mabWords +
    conclusionWords +
    ministryWords +
    surveyWords +
    refWords
  );
}

function buildIndividualPlansFromPaper(
  paper: GeneratedResearchPaper,
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): IndividualWorkPlan[] {
  const mabahith = paper.mabāhith || [];
  const cleanParticipants = getNormalizedResearchParticipants(input, lang);
  const ownerMap = resolveQuestionOwnerNames(
    {
      participationMode: input.participationMode,
      participants: cleanParticipants,
      studentName: input.studentName,
    },
    lang
  );
  const fallbackStudent =
    cleanParticipants[0]?.name || sanitizePersonNameForLang(input.studentName, lang);

  // ترتيب الخطط الفردية وفق ترتيب الطلاب المشاركين ثم ترتيب الأسئلة الفرعية تصاعدياً لكل طالب
  const orderedQuestions: number[] = [];
  const emittedQ = new Set<number>();
  if (input.participationMode === 'GROUP') {
    for (const p of cleanParticipants) {
      const sortedQs = [...p.questionNumbers]
        .filter((q) => q >= 1 && q <= settings.QUESTIONS_COUNT)
        .sort((a, b) => a - b);
      for (const q of sortedQs) {
        if (!emittedQ.has(q)) {
          emittedQ.add(q);
          orderedQuestions.push(q);
        }
      }
    }
  }
  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    if (!emittedQ.has(q)) {
      emittedQ.add(q);
      orderedQuestions.push(q);
    }
  }

  const plans: IndividualWorkPlan[] = [];
  for (const q of orderedQuestions) {
    const m = mabahith.find((item) => item.questionNumber === q);
    const rawQText =
      input.questions[q - 1] ||
      m?.questionText ||
      (lang === 'EN' || lang === 'FOREIGN'
        ? `Sub-question (${q})`
        : lang === 'FR'
          ? `Sous-question (${q})`
          : lang === 'DE'
            ? `Teilfrage (${q})`
            : lang === 'IT'
              ? `Sotto-domanda (${q})`
              : lang === 'ES'
                ? `Subpregunta (${q})`
                : lang === 'ZH'
                  ? `分研究问题（${q}）`
                  : `السؤال الفرعي رقم (${q})`);
    const qText = sanitizeResearchTextForLang(rawQText, lang);
    const fallbackPlan = getDefaultMabhathWorkPlan(
      q,
      qText,
      input.subject,
      input.researchTitle,
      input.schoolName,
      lang,
      `${input.referenceCode}:${input.studentName}`
    );
    const mPlan = m?.workPlan;

    plans.push({
      questionNumbers: [q],
      studentLabel: ownerMap.get(q) || fallbackStudent,
      assignedSubQuestion: `(${q}) ${qText}`,
      tools: (mPlan?.tools || '').trim() || fallbackPlan.tools,
      toolJustification:
        (mPlan?.toolJustification || '').trim() || fallbackPlan.toolJustification,
      sampleOrTimeframe:
        (mPlan?.sampleOrTimeframe || '').trim() || fallbackPlan.sampleOrTimeframe,
      primarySources:
        (mPlan?.primarySources || '').trim() || fallbackPlan.primarySources,
      potentialChallenges:
        (mPlan?.potentialChallenges || '').trim() || fallbackPlan.potentialChallenges,
    });
  }

  return plans;
}

export function ensureMinistryResearchPaper(
  rawPaper: GeneratedResearchPaper,
  rawInput: ResearchGenerationInput
): GeneratedResearchPaper {
  const langSpec = resolveResearchLanguageSpec(rawInput.subject, rawInput);
  const lang = langSpec.code;
  const localizedSubject = getLocalizedSubjectLabel(rawInput.subject, lang);
  const input: ResearchGenerationInput = {
    ...rawInput,
    studentName: preserveLiteralUserText(rawInput.studentName) || sanitizePersonNameForLang(rawInput.studentName, lang),
    schoolName: preserveLiteralUserText(rawInput.schoolName),
    educationalAdmin: preserveLiteralUserText(rawInput.educationalAdmin),
    subject: localizedSubject,
    researchTitle: sanitizeResearchTextForLang(rawInput.researchTitle, lang),
    teamName: rawInput.teamName?.trim()
      ? preserveLiteralUserText(rawInput.teamName)
      : rawInput.teamName,
    supervisorName: rawInput.supervisorName?.trim()
      ? preserveLiteralUserText(rawInput.supervisorName)
      : rawInput.supervisorName,
    participants: getNormalizedResearchParticipants(rawInput, lang),
    questions: (rawInput.questions || []).map((q, idx) => {
      if (isEmptyOrNoSubQuestion(q)) return '';
      if (lang !== 'AR' && hasArabicLetters(q)) {
        const modelQ = rawPaper.mabāhith?.[idx]?.questionText?.trim() || '';
        const sanitizedModelQ = sanitizeResearchTextForLang(modelQ, lang);
        if (sanitizedModelQ.length >= 10 && !isEmptyOrNoSubQuestion(sanitizedModelQ)) {
          return sanitizedModelQ;
        }
      }
      const cleaned = sanitizeResearchTextForLang(q, lang);
      return isEmptyOrNoSubQuestion(cleaned) ? '' : cleaned;
    }),
  };
  const paper: GeneratedResearchPaper = sanitizePaperTree(
    {
      ...rawPaper,
      introduction: { ...rawPaper.introduction },
      mabāhith: (rawPaper.mabāhith || []).map((m) => ({
        ...m,
        subsections: (m.subsections || []).map((s) => ({
          ...s,
          paragraphs: [...(s.paragraphs || [])],
        })),
      })),
      conclusion: {
        ...rawPaper.conclusion,
        paragraphs: [...(rawPaper.conclusion?.paragraphs || [])],
        keyFindings: [...(rawPaper.conclusion?.keyFindings || [])],
        recommendations: [...(rawPaper.conclusion?.recommendations || [])],
      },
      references: [...(rawPaper.references || [])],
    },
    lang
  );

  const seedKey = `${input.referenceCode}:${input.studentName}:${input.researchTitle}`;
  const refsList = paper.references || [];
  paper.mabāhith = [...paper.mabāhith]
    .map((m, idx) => ({
      ...m,
      questionNumber:
        Number.isInteger(m.questionNumber) &&
        m.questionNumber >= 1 &&
        m.questionNumber <= settings.QUESTIONS_COUNT
          ? m.questionNumber
          : idx + 1,
    }))
    .sort((a, b) => a.questionNumber - b.questionNumber)
    .map((m, idx) => {
      const qNum = m.questionNumber;
      const rawInputQ = input.questions?.[qNum - 1];
      const rawMabhathQ = m.questionText;
      const safeQuestionText =
        (!isEmptyOrNoSubQuestion(rawInputQ) ? rawInputQ : '') ||
        (!isEmptyOrNoSubQuestion(rawMabhathQ) ? rawMabhathQ : '') ||
        '';

    let sources = (m.sectionSources || []).filter(Boolean);
    if (sources.length === 0) {
      const picked: string[] = [];
      for (let k = 0; k < 2; k += 1) {
        if (refsList.length > 0) {
          const r = refsList[(idx * 2 + k) % refsList.length];
          picked.push(`${r.authorOrSource} — ${r.title}`);
        }
      }
      if (picked.length === 0) {
        picked.push(
          lang === 'EN'
            ? `Egyptian Knowledge Bank (EKB) — ${input.subject} Academic Studies`
            : lang === 'FR'
              ? `Banque de Connaissance Égyptienne (EKB) — Ressources de ${input.subject}`
              : lang === 'DE'
                ? `Ägyptische Wissensbank (EKB) — Fachstudien zu ${input.subject}`
                : lang === 'IT'
                  ? `Banca della Conoscenza Egiziana (EKB) — Studi di ${input.subject}`
                  : lang === 'ES'
                    ? `Banco Egipcio del Conocimiento (EKB) — Estudios de ${input.subject}`
                    : lang === 'ZH'
                      ? `埃及知识库 (EKB) — ${input.subject} 学科研究资源`
                      : lang === 'FOREIGN'
                        ? `Egyptian Knowledge Bank (EKB) — ${input.subject} (${langSpec.targetLanguageNative})`
                        : `بنك المعرفة المصري — دراسات ومصادر ${input.subject}`
        );
      }
      sources = picked;
    }

    const workPlan =
      m.workPlan && m.workPlan.tools
        ? m.workPlan
        : getDefaultMabhathWorkPlan(
            m.questionNumber,
            safeQuestionText,
            input.subject,
            input.researchTitle,
            input.schoolName,
            lang,
            `${input.referenceCode}:${input.studentName}`
          );

    const style = resolveMabhathPresentationStyle(m.questionNumber, seedKey);
    const normalizedSubsections = (m.subsections || []).map((sub, subIdx) => ({
      ...sub,
      label: formatSubsectionLabelForStyle(style, subIdx, lang),
      heading: stripLeadingSubsectionPrefix(sub.heading),
    }));

    const bulletHighlights =
      style === 'points'
        ? Array.isArray(m.bulletHighlights) && m.bulletHighlights.length >= 2
          ? m.bulletHighlights.slice(0, 4)
          : normalizedSubsections
              .slice(0, 3)
              .map((sub) => extractFirstSentenceConcise(sub.paragraphs?.[0] || sub.heading, 130))
              .filter(Boolean)
        : undefined;

    const caseHighlight =
      style === 'case_study'
        ? (m.caseHighlight && m.caseHighlight.trim()) ||
          extractFirstSentenceConcise(
            normalizedSubsections[2]?.paragraphs?.[0] ||
              normalizedSubsections[1]?.paragraphs?.[0] ||
              '',
            210
          )
        : undefined;

    const comparisonTable =
      style === 'comparison'
        ? sanitizeComparisonTable(m.comparisonTable, normalizedSubsections, lang)
        : undefined;

    const updated: GeneratedMabhath = {
      ...m,
      assignedStudentLabel: getAssignedStudentLabel(m.questionNumber, input, lang),
      questionText: safeQuestionText,
      presentationStyle: style,
      closingHeading: getClosingHeadingForSection(
        m.questionNumber,
        lang,
        seedKey,
        m.closingHeading
      ),
      subsections: normalizedSubsections,
      bulletHighlights:
        bulletHighlights && bulletHighlights.length >= 2 ? bulletHighlights : undefined,
      caseHighlight: caseHighlight || undefined,
      comparisonTable,
      sectionSources: sources,
      workPlan,
      wordCount: 0,
    };
    updated.wordCount = countMabhathWords(updated);
    return updated;
  });

  const existingMeta = paper.ministryMeta;
  const rawMainWasArabic = Boolean(
    rawInput.mainResearchQuestion?.trim() &&
      hasArabicLetters(rawInput.mainResearchQuestion.trim())
  );
  const candidateMainQ =
    (input.mainResearchQuestion &&
    input.mainResearchQuestion.trim().length >= 8 &&
    !(
      lang !== 'AR' &&
      rawMainWasArabic &&
      existingMeta?.mainResearchQuestion &&
      existingMeta.mainResearchQuestion.trim().length >= 8
    )
      ? sanitizeResearchTextForLang(input.mainResearchQuestion.trim(), lang)
      : '') ||
    (existingMeta?.mainResearchQuestion && existingMeta.mainResearchQuestion.trim().length >= 8
      ? existingMeta.mainResearchQuestion.trim()
      : '');
  const candidateMainWords = countArabicWords(candidateMainQ);
  const resolvedMainResearchQuestion =
    candidateMainWords >= 18 && candidateMainWords <= 48
      ? candidateMainQ
      : buildDefaultMainQuestion(input.researchTitle, input.subject, lang, input.referenceCode);

  paper.ministryMeta = {
    teamName:
      input.teamName?.trim() ||
      existingMeta?.teamName?.trim() ||
      buildDefaultTeamName(
        input.researchTitle,
        input.subject,
        input.participationMode,
        input.studentName,
        lang,
        input.referenceCode
      ),
    mainResearchQuestion: resolvedMainResearchQuestion,
    selectionReasons:
      existingMeta?.selectionReasons && existingMeta.selectionReasons.length >= 5
        ? existingMeta.selectionReasons.slice(0, 5)
        : buildDefaultSelectionReasons(input, lang),
    learningOutcomes:
      existingMeta?.learningOutcomes && existingMeta.learningOutcomes.length >= 5
        ? existingMeta.learningOutcomes.slice(0, 5)
        : buildDefaultLearningOutcomes(paper, input, lang),
    individualPlans: buildIndividualPlansFromPaper(paper, input, lang),
  };

  const actualParticipantCount =
    input.participationMode === 'INDIVIDUAL'
      ? 1
      : Math.max(1, input.participants.length);
  const isSingleStudent = actualParticipantCount === 1;

  // ضمان ألا يتناقض عدد العينة المذكورة في خطط العمل مع بعضها (مثلاً 35 أو 38 طالباً)
  const sampleMatchInPaper = paper.mabāhith
    .flatMap((m) => [
      m.workPlan?.sampleOrTimeframe || '',
      ...m.subsections.flatMap((s) => s.paragraphs || []),
    ])
    .join(' ')
    .match(/(?:عينة\s*(?:من|مكونة\s*من|قوامها)?\s*|sample\s+of\s+|N\s*=\s*)(\d{2})/i);
  const unifiedSampleN = sampleMatchInPaper ? Number(sampleMatchInPaper[1]) : 35;
  if (Number.isFinite(unifiedSampleN) && unifiedSampleN >= 15 && unifiedSampleN <= 120) {
    paper.ministryMeta.individualPlans = paper.ministryMeta.individualPlans.map((plan) => ({
      ...plan,
      sampleOrTimeframe: plan.sampleOrTimeframe.replace(
        /\b(\d{2})\s+(?=(?:طالباً|طالب|students?|Schüler|élèves|estudiantes|studenti|名学生))/gi,
        `${unifiedSampleN} `
      ),
    }));
  }

  // ضمان وجود نقاط «أهمية الموضوع» في المقدمة (3-4 نقاط)
  if (!Array.isArray(paper.introduction.importancePoints) || paper.introduction.importancePoints.length < 3) {
    const outcomesSeed = (paper.ministryMeta.learningOutcomes || []).slice(0, 3);
    if (lang === 'EN' || lang === 'FOREIGN') {
      paper.introduction.importancePoints = [
        `Bridges Grade 2 Baccalaureate ${input.subject} concepts with everyday student reality in Egypt.`,
        `Develops practical analytical and evidence-based inquiry skills around "${input.researchTitle}".`,
        outcomesSeed[0] || `Supports active school-level problem solving through verified academic references.`,
      ];
    } else if (lang === 'FR') {
      paper.introduction.importancePoints = [
        `Relie directement les notions de ${input.subject} (2e Baccalauréat) au vécu scolaire en Égypte.`,
        `Renforce l'esprit critique et la maîtrise méthodologique autour de « ${input.researchTitle} ».`,
        outcomesSeed[0] || `Met en valeur l'usage des sources fiables et des données d'enquête.`,
      ];
    } else if (lang === 'DE') {
      paper.introduction.importancePoints = [
        `Verbindet zentrale Themen des Fachs ${input.subject} direkt mit dem ägyptischen Schulalltag.`,
        `Fördert methodisches Arbeiten und Quellenkritik zum Thema „${input.researchTitle}“.`,
        outcomesSeed[0] || `Stärkt eigenständige Urteilsfähigkeit durch belegte Schuldaten.`,
      ];
    } else {
      paper.introduction.importancePoints = [
        `ربط موضوع «${input.researchTitle}» بواقع الطالب المصري وتطبيقات منهج ${input.subject} للصف الثاني الثانوي.`,
        `تنمية الوعي التحليلي والقدرة على التمييز بين الآراء العامة والشواهد العلمية الموثقة.`,
        outcomesSeed[0] || `إكساب الطالب مهارات البحث المنظم وتوظيف مصادر بنك المعرفة المصري بدقة.`,
      ];
    }
  }

  // ضمان تطابق صياغة الإفراد والجمع في المقدمة والخاتمة والمهارات المكتسبة
  if (isSingleStudent && lang === 'AR') {
    const singularize = (txt: string): string =>
      txt
        .replace(/أعضاء فريق البحث/g, 'الطالب الباحث')
        .replace(/فريق البحث/g, 'الطالب')
        .replace(/خلص الفريق/g, 'خلص الطالب')
        .replace(/قسّم فريق البحث/g, 'قسّم الطالب')
        .replace(/المقدمة المشتركة/g, 'المقدمة')
        .replace(/الخلاصة المشتركة/g, 'الخلاصة');
    paper.introduction.title = singularize(paper.introduction.title);
    paper.introduction.paragraphs = (paper.introduction.paragraphs || []).map(singularize);
    paper.conclusion.title = singularize(paper.conclusion.title);
    paper.conclusion.paragraphs = (paper.conclusion.paragraphs || []).map(singularize);
  }

  // دمج السؤال الرئيسي تلقائياً في المقدمة والخاتمة إن غاب في الأبحاث المخزنة
  const introTextCombined = (paper.introduction.paragraphs || []).join(' ');
  const hasMainQInIntro =
    lang === 'EN'
      ? /main\s+research\s+question|central\s+question|overarching\s+question/i.test(introTextCombined)
      : lang === 'FR'
        ? /question\s+(?:de\s+recherche\s+)?principale|problématique\s+centrale/i.test(introTextCombined)
        : lang === 'DE'
          ? /hauptforschungsfrage|zentrale\s+forschungsfrage|leitfrage/i.test(introTextCombined)
          : lang === 'IT'
            ? /domanda\s+(?:di\s+ricerca\s+)?principale|questione\s+centrale/i.test(introTextCombined)
            : lang === 'ES'
              ? /pregunta\s+(?:de\s+investigación\s+)?principal|cuestión\s+central/i.test(introTextCombined)
              : lang === 'ZH'
                ? /核心研究问题|主要研究问题/.test(introTextCombined)
                : lang === 'FOREIGN'
                  ? introTextCombined.includes(resolvedMainResearchQuestion.slice(0, 24))
                  : /السؤال\s+الرئيسي|الإشكالية\s+المحورية|التساؤل\s+الرئيس/.test(introTextCombined);

  if (!hasMainQInIntro) {
    const subSummary = paper.mabāhith
      .map((m, idx) => `(${idx + 1}) ${extractFirstSentenceConcise(m.mabhathTitle || m.questionText, 70)}`)
      .join(lang === 'AR' ? '، ' : lang === 'ZH' ? '、' : ', ');
    const agentAr = isSingleStudent ? 'الطالب' : 'فريق البحث';
    const framingPara =
      lang === 'EN'
        ? `Central to this study is the Main Research Question: "${resolvedMainResearchQuestion}" To build a clear, evidence-based answer grounded in Egyptian school realities and the ${input.subject} curriculum, the research breaks this inquiry down into five complementary sub-questions: ${subSummary}`
        : lang === 'FR'
          ? `Au cœur de ce dossier figure la question de recherche principale : « ${resolvedMainResearchQuestion} » Afin d'y apporter une réponse précise et documentée, la recherche décompose cette problématique en cinq axes complémentaires : ${subSummary}`
          : lang === 'DE'
            ? `Im Mittelpunkt dieser Arbeit steht die Hauptforschungsfrage: „${resolvedMainResearchQuestion}“ Um diese fundiert im Kontext des Fachs ${input.subject} und des ägyptischen Schulalltags zu beantworten, gliedert sich die Untersuchung in fünf ergänzende Teilfragen: ${subSummary}`
            : lang === 'IT'
              ? `Al centro di questo studio si colloca la domanda di ricerca principale: «${resolvedMainResearchQuestion}» Per costruire una risposta chiara e documentata in rapporto al programma di ${input.subject}, la ricerca articola il tema in cinque sotto-domande complementari: ${subSummary}`
              : lang === 'ES'
                ? `En el centro de este estudio se sitúa la pregunta principal de investigación: «${resolvedMainResearchQuestion}» Para elaborar una respuesta fundamentada y vinculada al currículo de ${input.subject}, el trabajo se organiza en cinco subpreguntas complementarias: ${subSummary}`
                : lang === 'ZH'
                  ? `本研究围绕核心研究问题展开：“${resolvedMainResearchQuestion}” 为结合埃及高中“${input.subject}”课程实际给出严谨解答，研究将总问题细分为五个互补子课题：${subSummary}`
                  : lang === 'FOREIGN'
                    ? `${resolvedMainResearchQuestion} — (1-5): ${subSummary}`
                    : `وينطلق هذا المشروع من إشكالية محورية يصوغها السؤال الرئيسي التالي: «${resolvedMainResearchQuestion}» وللوصول إلى إجابة علمية دقيقة وموثقة مرتبطة بواقع الطالب المصري ومنهج ${input.subject}، قسّم ${agentAr} هذا السؤال الرئيسي إلى خمسة أسئلة فرعية متكاملة تتناول: ${subSummary}`;

    paper.introduction.paragraphs = [
      ...(paper.introduction.paragraphs || []).slice(0, 2),
      framingPara,
    ];
  }

  const concFirstPara = (paper.conclusion.paragraphs || [])[0] || '';
  const hasMainQInConclusion =
    lang === 'EN'
      ? /main\s+research\s+question|central\s+question/i.test(concFirstPara)
      : lang === 'FR'
        ? /question\s+(?:de\s+recherche\s+)?principale/i.test(concFirstPara)
        : lang === 'DE'
          ? /hauptforschungsfrage|zentrale\s+forschungsfrage/i.test(concFirstPara)
          : lang === 'IT'
            ? /domanda\s+(?:di\s+ricerca\s+)?principale/i.test(concFirstPara)
            : lang === 'ES'
              ? /pregunta\s+(?:de\s+investigación\s+)?principal/i.test(concFirstPara)
              : lang === 'ZH'
                ? /核心研究问题|主要研究问题/.test(concFirstPara)
                : lang === 'FOREIGN'
                  ? concFirstPara.includes(resolvedMainResearchQuestion.slice(0, 24))
                  : /السؤال\s+الرئيسي|إجابة\s+السؤال\s+الرئيس/.test(concFirstPara);

  if (!hasMainQInConclusion) {
    const keySynth = (paper.conclusion.keyFindings || [])
      .slice(0, 3)
      .map((k) => extractFirstSentenceConcise(k, 110))
      .filter(Boolean)
      .join(
        lang === 'AR'
          ? ' كما أظهر البحث أن '
          : lang === 'DE'
            ? ' Zudem zeigte die Untersuchung: '
            : lang === 'IT'
              ? ' Inoltre, '
              : lang === 'ES'
                ? ' Asimismo, '
                : lang === 'ZH'
                  ? ' 此外，'
                  : ' '
      );
    const agentConcAr = isSingleStudent ? 'الطالب' : 'الفريق';
    const directAnswerPara =
      lang === 'EN'
        ? `In direct response to the Main Research Question ("${resolvedMainResearchQuestion}"), the findings across all five sections and the field survey plan demonstrate that connecting ${input.subject} theory with real Egyptian school applications markedly strengthens student understanding and problem-solving skills. ${keySynth || ''}`.trim()
        : lang === 'FR'
          ? `En réponse directe à la question de recherche principale (« ${resolvedMainResearchQuestion} »), l'analyse des cinq sections montre que l'articulation entre les notions de ${input.subject} et des exemples concrets égyptiens renforce durablement la maîtrise des élèves. ${keySynth || ''}`.trim()
          : lang === 'DE'
            ? `In direkter Antwort auf die Hauptforschungsfrage („${resolvedMainResearchQuestion}“) belegen die fünf Forschungsabschnitte, dass die Verknüpfung von Lerninhalten des Fachs ${input.subject} mit konkreten Beispielen aus der ägyptischen Schulpraxis das Verständnis deutlich stärkt. ${keySynth || ''}`.trim()
            : lang === 'IT'
              ? `In risposta diretta alla domanda principale («${resolvedMainResearchQuestion}»), i cinque capitoli confermano che collegare il programma di ${input.subject} a situazioni reali della scuola egiziana migliora concretamente la comprensione. ${keySynth || ''}`.trim()
              : lang === 'ES'
                ? `En respuesta directa a la pregunta principal («${resolvedMainResearchQuestion}»), el análisis de las cinco secciones demuestra que vincular los contenidos de ${input.subject} con ejemplos reales de la escuela egipcia fortalece el aprendizaje. ${keySynth || ''}`.trim()
                : lang === 'ZH'
                  ? `针对本研究的核心研究问题（“${resolvedMainResearchQuestion}”），五个章节结果表明，将“${input.subject}”课程理论与埃及校园实际相结合能够有效提升分析与应用能力。${keySynth || ''}`.trim()
                  : lang === 'FOREIGN'
                    ? `${resolvedMainResearchQuestion} — ${keySynth || input.subject}`.trim()
                    : `في إجابة مباشرة ومركّزة على السؤال الرئيسي المطروح في غلاف البحث («${resolvedMainResearchQuestion}»)، خلص ${agentConcAr} من خلال محاور المباحث الخمسة وخطط البحث التطبيقية إلى أن ربط المفاهيم العلمية في مقرر ${input.subject} بشواهد وتطبيقات واقعية من المدرسة والمجتمع المصري يحقق فهماً أعمق وقدرة أوضح على التحليل وحل المشكلات. ${keySynth ? `وقد تبيّن عملياً أن ${keySynth}` : ''}`.trim();

    paper.conclusion.paragraphs = [
      directAnswerPara,
      ...(paper.conclusion.paragraphs || []).slice(0, 2),
    ];
  }

  // ضمان وجود فقرة «المهارات التي اكتسبها الفريق / الطالب من المشروع»
  if (!Array.isArray(paper.conclusion.acquiredSkills) || paper.conclusion.acquiredSkills.length < 3) {
    if (lang === 'EN' || lang === 'FOREIGN') {
      paper.conclusion.acquiredSkills = isSingleStudent
        ? [
            `Designing an independent research plan and verifying credible sources from the Egyptian Knowledge Bank.`,
            `Analyzing academic texts and linking ${input.subject} concepts to real Egyptian school situations.`,
            `Writing structured academic prose cleanly and documenting citations accurately.`,
            `Managing deadlines across sequential research milestones effectively.`,
          ]
        : [
            `Dividing research questions fairly and coordinating collaborative team progress within set deadlines.`,
            `Evaluating digital and textbook sources critically using verified references such as the Egyptian Knowledge Bank.`,
            `Connecting ${input.subject} curriculum concepts to realistic school and social examples.`,
            `Synthesizing individual findings into one cohesive, well-documented research report.`,
          ];
    } else if (lang === 'FR') {
      paper.conclusion.acquiredSkills = [
        `Rechercher et vérifier des sources fiables (dont la Banque de Connaissance Égyptienne).`,
        `Structurer une argumentation claire en reliant les notions de ${input.subject} au réel.`,
        `Rédiger avec précision linguistique et citer les références entre crochets.`,
        isSingleStudent
          ? `Planifier les étapes du projet de manière autonome dans les délais.`
          : `Collaborer efficacement en équipe et respecter le calendrier partagé.`,
      ];
    } else if (lang === 'DE') {
      paper.conclusion.acquiredSkills = [
        `Gezielte Quellensuche und kritische Prüfung fachlicher Belege (u. a. in der EKB).`,
        `Verknüpfung von Inhalten des Fachs ${input.subject} mit der ägyptischen Schulrealität.`,
        `Strukturiertes Schreiben und sauberes Zitieren nach wissenschaftlichen Regeln.`,
        isSingleStudent
          ? `Selbstständige Zeitplanung über aufeinanderfolgende Arbeitsphasen hinweg.`
          : `Kooperative Aufgabenverteilung und gemeinsame Abstimmung im Forschungsteam.`,
      ];
    } else {
      paper.conclusion.acquiredSkills = isSingleStudent
        ? [
            `صياغة الأسئلة البحثية ووضع خطة عمل زمنية متدرجة والالتزام بمواعيد تسليمها.`,
            `مهارة البحث في المصادر الموثوقة مثل بنك المعرفة المصري والتمييز بين المعلومات الدقيقة والآراء العامة.`,
            `ربط المفاهيم النظرية في مقرر ${input.subject} بأمثلة واقعية من البيئة المدرسية والمجتمع المصري.`,
            `التعبير العلمي الواضح وتوثيق المراجع داخل المتن بأسلوب منهجي سليم خالٍ من الأخطاء.`,
          ]
        : [
            `التخطيط التشاركي وتوزيع المهام والأسئلة الفرعية بعدالة والالتزام بالجدول الزمني للمشروع.`,
            `مهارة البحث والتقصي في المصادر الموثوقة مثل بنك المعرفة المصري ونقد المعلومات بموضوعية.`,
            `ربط موضوعات مقرر ${input.subject} بالواقع المصري وتفسير الظواهر بأمثلة عملية ملموسة.`,
            `توحيد صياغة البحث بين أعضاء الفريق وتنسيق النتائج والتوصيات وتوثيق المراجع بدقة.`,
          ];
    }
  }

  if (
    !paper.fieldSurvey ||
    !Array.isArray(paper.fieldSurvey.statements) ||
    paper.fieldSurvey.statements.length < 11
  ) {
    paper.fieldSurvey = buildDefaultFieldSurvey(input, lang);
  }

  if (
    !paper.conclusion.categorizedRecommendations ||
    paper.conclusion.categorizedRecommendations.length < 4
  ) {
    paper.conclusion.categorizedRecommendations =
      buildDefaultCategorizedRecommendations(
        paper.conclusion.recommendations || [],
        input,
        lang
      );
  } else if (lang === 'AR') {
    const canonicalArCats = ['الطلاب', 'المدرسة', 'الأسرة', 'صناع المحتوى / المجتمع'];
    paper.conclusion.categorizedRecommendations =
      paper.conclusion.categorizedRecommendations.slice(0, 4).map((grp, idx) => ({
        category:
          /الطلاب|طالب/i.test(grp.category)
            ? 'الطلاب'
            : /المدرسة|مدارس|معلم/i.test(grp.category)
              ? 'المدرسة'
              : /أسر/i.test(grp.category)
                ? 'الأسرة'
                : /صناع|محتوى|مجتمع|جهات/i.test(grp.category)
                  ? 'صناع المحتوى / المجتمع'
                  : canonicalArCats[idx] || grp.category,
        points: grp.points,
      }));
  }

  paper.totalWordCount = computeFullPaperWordCount(paper);
  return paper;
}

function trimLastCompleteSentence(text: string, minWordsToKeep = 28): string {
  const words = countArabicWords(text);
  if (words <= minWordsToKeep) return text;
  const sentences = text
    .split(/(?<=[.!؟])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return text;
  const candidate = sentences.slice(0, -1).join(' ');
  return countArabicWords(candidate) >= minWordsToKeep ? candidate : text;
}

export function calibratePaperWordRange(
  paper: GeneratedResearchPaper,
  minWords: number = settings.MIN_TARGET_WORDS,
  maxWords: number = settings.MAX_TARGET_WORDS
): GeneratedResearchPaper {
  let total = computeFullPaperWordCount(paper);
  const targetMax = maxWords - 25;
  const mCount = Math.max(1, paper.mabāhith.length || 5);
  const midTarget = Math.round((minWords + maxWords) / 2);
  const estimatedNonMabhath = 1220;
  const idealMabhath = Math.max(
    560,
    Math.round((midTarget - estimatedNonMabhath) / mCount)
  );
  const floorMabhath = Math.max(490, Math.round(idealMabhath * 0.86));

  let safety = 0;
  while (total > targetMax && safety < 90) {
    safety += 1;
    let bestMIdx = -1;
    let bestSIdx = -1;
    let bestScore = -1;

    for (let mi = 0; mi < paper.mabāhith.length; mi += 1) {
      const m = paper.mabāhith[mi];
      const mWords = m.wordCount || countMabhathWords(m);
      for (let si = 0; si < m.subsections.length; si += 1) {
        const sub = m.subsections[si];
        if (sub.paragraphs.length > 1) {
          const lastPara = sub.paragraphs[sub.paragraphs.length - 1];
          const w = countArabicWords(lastPara);
          const candidateTotal = total - w;
          const surplus = Math.max(0, mWords - w - idealMabhath);
          const keepsTargetFloor = mWords - w >= floorMabhath ? 1000 : 0;
          const balanceBonus = mWords > idealMabhath ? 250 : 0;
          const score = keepsTargetFloor + balanceBonus + surplus + w;
          if (candidateTotal >= minWords + 15 && score > bestScore) {
            bestScore = score;
            bestMIdx = mi;
            bestSIdx = si;
          }
        }
      }
    }

    if (bestMIdx === -1) break;
    paper.mabāhith[bestMIdx].subsections[bestSIdx].paragraphs.pop();
    paper.mabāhith[bestMIdx].wordCount = countMabhathWords(paper.mabāhith[bestMIdx]);
    total = computeFullPaperWordCount(paper);
  }

  if (total > maxWords && paper.introduction.paragraphs.length > 2) {
    const last = paper.introduction.paragraphs[paper.introduction.paragraphs.length - 1];
    if (total - countArabicWords(last) >= minWords + 15) {
      paper.introduction.paragraphs.pop();
      total = computeFullPaperWordCount(paper);
    }
  }
  if (total > maxWords && paper.conclusion.paragraphs.length > 2) {
    const last = paper.conclusion.paragraphs[paper.conclusion.paragraphs.length - 1];
    if (total - countArabicWords(last) >= minWords + 15) {
      paper.conclusion.paragraphs.pop();
      total = computeFullPaperWordCount(paper);
    }
  }

  for (const minParaKeep of [28, 18] as const) {
    let sentenceSafety = 0;
    while (total > maxWords && sentenceSafety < 140) {
      sentenceSafety += 1;
      let bestMIdx = -1;
      let bestSIdx = -1;
      let bestPIdx = -1;
      let bestScore = -1;

      for (let mi = 0; mi < paper.mabāhith.length; mi += 1) {
        const m = paper.mabāhith[mi];
        const mWords = m.wordCount || countMabhathWords(m);
        for (let si = 0; si < m.subsections.length; si += 1) {
          const sub = m.subsections[si];
          for (let pi = 0; pi < sub.paragraphs.length; pi += 1) {
            const p = sub.paragraphs[pi];
            const w = countArabicWords(p);
            const trimmed = trimLastCompleteSentence(p, minParaKeep);
            if (trimmed !== p) {
              const removedW = w - countArabicWords(trimmed);
              if (total - removedW < minWords) continue;
              const score =
                (mWords > idealMabhath + 60 ? 1000 : 0) +
                (mWords - floorMabhath) +
                w;
              if (score > bestScore) {
                bestScore = score;
                bestMIdx = mi;
                bestSIdx = si;
                bestPIdx = pi;
              }
            }
          }
        }
      }

      if (bestMIdx === -1) break;
      const targetPara =
        paper.mabāhith[bestMIdx].subsections[bestSIdx].paragraphs[bestPIdx];
      const shortened = trimLastCompleteSentence(targetPara, minParaKeep);
      if (shortened === targetPara) break;
      paper.mabāhith[bestMIdx].subsections[bestSIdx].paragraphs[bestPIdx] =
        shortened;
      paper.mabāhith[bestMIdx].wordCount = countMabhathWords(
        paper.mabāhith[bestMIdx]
      );
      total = computeFullPaperWordCount(paper);
    }
  }

  let extraSafety = 0;
  while (total > maxWords && extraSafety < 30) {
    extraSafety += 1;
    let changed = false;

    for (let pi = paper.conclusion.paragraphs.length - 1; pi >= 0 && total > maxWords; pi -= 1) {
      const p = paper.conclusion.paragraphs[pi];
      const trimmed = trimLastCompleteSentence(p, 24);
      if (trimmed !== p && total - (countArabicWords(p) - countArabicWords(trimmed)) >= minWords) {
        paper.conclusion.paragraphs[pi] = trimmed;
        total = computeFullPaperWordCount(paper);
        changed = true;
      }
    }

    for (let pi = paper.introduction.paragraphs.length - 1; pi >= 0 && total > maxWords; pi -= 1) {
      const p = paper.introduction.paragraphs[pi];
      const trimmed = trimLastCompleteSentence(p, 24);
      if (trimmed !== p && total - (countArabicWords(p) - countArabicWords(trimmed)) >= minWords) {
        paper.introduction.paragraphs[pi] = trimmed;
        total = computeFullPaperWordCount(paper);
        changed = true;
      }
    }

    for (const m of paper.mabāhith) {
      if (total <= maxWords) break;
      if (m.keyTakeaway) {
        const trimmed = trimLastCompleteSentence(m.keyTakeaway, 24);
        if (trimmed !== m.keyTakeaway && total - (countArabicWords(m.keyTakeaway) - countArabicWords(trimmed)) >= minWords) {
          m.keyTakeaway = trimmed;
          m.wordCount = countMabhathWords(m);
          total = computeFullPaperWordCount(paper);
          changed = true;
        }
      }
      if (total > maxWords && m.introNote) {
        const trimmed = trimLastCompleteSentence(m.introNote, 18);
        if (trimmed !== m.introNote && total - (countArabicWords(m.introNote) - countArabicWords(trimmed)) >= minWords) {
          m.introNote = trimmed;
          m.wordCount = countMabhathWords(m);
          total = computeFullPaperWordCount(paper);
          changed = true;
        }
      }
    }

    if (!changed) break;
  }

  paper.introduction.wordCount = countArabicWords(
    [
      paper.introduction.title,
      ...paper.introduction.paragraphs,
      ...(paper.introduction.importancePoints || []),
      ...paper.introduction.objectives,
      paper.introduction.methodologyNote,
    ].join(' ')
  );
  paper.conclusion.wordCount = countArabicWords(
    [
      paper.conclusion.title,
      ...paper.conclusion.paragraphs,
      ...paper.conclusion.keyFindings,
      ...(paper.conclusion.acquiredSkills || []),
      ...paper.conclusion.recommendations,
      ...(paper.conclusion.categorizedRecommendations || []).flatMap((g) => [
        g.category,
        ...g.points,
      ]),
    ].join(' ')
  );
  paper.totalWordCount = computeFullPaperWordCount(paper);
  return paper;
}

function normalizeSentenceForDedup(sentence: string): string {
  return String(sentence || '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function tokenizeParagraphForJaccard(text: string): string[] {
  return normalizeSentenceForDedup(text)
    .split(' ')
    .filter((w) => w.length >= 3);
}

function isNearDuplicateParagraph(tokens: string[], seenTokenSets: Array<Set<string>>): boolean {
  if (tokens.length < 18) return false;
  const candidateSet = new Set(tokens);
  if (candidateSet.size < 12) return false;
  for (const prevSet of seenTokenSets) {
    let intersection = 0;
    for (const tok of candidateSet) {
      if (prevSet.has(tok)) intersection += 1;
    }
    const union = candidateSet.size + prevSet.size - intersection;
    if (union > 0 && intersection / union >= 0.72) {
      return true;
    }
  }
  return false;
}

function deduplicateTextBlock(
  text: string,
  seenSentences: Set<string>
): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const sentences = clean
    .split(/(?<=[.!؟])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) {
    const key = normalizeSentenceForDedup(clean);
    if (key.split(' ').length >= 6 && seenSentences.has(key)) {
      return '';
    }
    if (key.split(' ').length >= 6) {
      seenSentences.add(key);
    }
    return clean;
  }

  const kept: string[] = [];
  for (const s of sentences) {
    const key = normalizeSentenceForDedup(s);
    if (key.split(' ').length >= 6) {
      if (seenSentences.has(key)) continue;
      seenSentences.add(key);
    }
    kept.push(s);
  }
  return kept.join(' ').trim();
}

function deduplicatePaperSentences(paper: GeneratedResearchPaper): void {
  const seen = new Set<string>();
  const seenParagraphTokens: Array<Set<string>> = [];

  const filterParagraphs = (paras: string[], keepAtLeastOne: boolean): string[] => {
    const out: string[] = [];
    for (let i = 0; i < paras.length; i += 1) {
      const dedupedSentences = deduplicateTextBlock(paras[i], seen);
      if (!dedupedSentences) continue;
      const tokens = tokenizeParagraphForJaccard(dedupedSentences);
      const isLastFallback = keepAtLeastOne && out.length === 0 && i === paras.length - 1;
      if (!isLastFallback && isNearDuplicateParagraph(tokens, seenParagraphTokens)) {
        continue;
      }
      if (tokens.length >= 12) {
        seenParagraphTokens.push(new Set(tokens));
      }
      out.push(dedupedSentences);
    }
    return out;
  };

  paper.introduction.paragraphs = filterParagraphs(paper.introduction.paragraphs || [], true);

  paper.mabāhith = (paper.mabāhith || []).map((m) => {
    const nextIntro = m.introNote ? deduplicateTextBlock(m.introNote, seen) : '';
    const nextSubsections = (m.subsections || []).map((sub) => {
      const filtered = filterParagraphs(sub.paragraphs || [], true);
      return {
        ...sub,
        paragraphs: filtered.length > 0 ? filtered : (sub.paragraphs || []).slice(0, 1),
      };
    });
    const nextTakeaway = m.keyTakeaway
      ? deduplicateTextBlock(m.keyTakeaway, seen) || m.keyTakeaway
      : m.keyTakeaway;
    const updated: GeneratedMabhath = {
      ...m,
      introNote: nextIntro,
      subsections: nextSubsections,
      keyTakeaway: nextTakeaway,
      wordCount: 0,
    };
    updated.wordCount = countMabhathWords(updated);
    return updated;
  });

  paper.conclusion.paragraphs = filterParagraphs(paper.conclusion.paragraphs || [], true);

  paper.introduction.wordCount = countArabicWords(
    [
      paper.introduction.title,
      ...paper.introduction.paragraphs,
      ...(paper.introduction.importancePoints || []),
      ...paper.introduction.objectives,
      paper.introduction.methodologyNote,
    ].join(' ')
  );
  paper.conclusion.wordCount = countArabicWords(
    [
      paper.conclusion.title,
      ...paper.conclusion.paragraphs,
      ...paper.conclusion.keyFindings,
      ...(paper.conclusion.acquiredSkills || []),
      ...paper.conclusion.recommendations,
      ...(paper.conclusion.categorizedRecommendations || []).flatMap((g) => [
        g.category,
        ...g.points,
      ]),
    ].join(' ')
  );
  paper.totalWordCount = computeFullPaperWordCount(paper);
}

export interface UpgradePaperOptions {
  minWords?: number;
  maxWords?: number;
  skipUpperCalibration?: boolean;
}

export function upgradePaperToMinistryStandards(
  rawPaper: GeneratedResearchPaper,
  rawInput: ResearchGenerationInput,
  upgradeOptions?: UpgradePaperOptions
): GeneratedResearchPaper {
  const lang = detectResearchLanguage(rawInput.subject, buildLanguageContext(rawInput));
  const localizedSubject = getLocalizedSubjectLabel(rawInput.subject, lang);
  const input: ResearchGenerationInput = {
    ...rawInput,
    studentName: preserveLiteralUserText(rawInput.studentName) || sanitizePersonNameForLang(rawInput.studentName, lang),
    schoolName: preserveLiteralUserText(rawInput.schoolName),
    educationalAdmin: preserveLiteralUserText(rawInput.educationalAdmin),
    subject: localizedSubject,
    researchTitle: sanitizeResearchTextForLang(rawInput.researchTitle, lang),
    teamName: rawInput.teamName?.trim()
      ? preserveLiteralUserText(rawInput.teamName)
      : rawInput.teamName,
    supervisorName: rawInput.supervisorName?.trim()
      ? preserveLiteralUserText(rawInput.supervisorName)
      : rawInput.supervisorName,
    participants: getNormalizedResearchParticipants(rawInput, lang),
    questions: (rawInput.questions || []).map((q) => {
      if (isEmptyOrNoSubQuestion(q)) return '';
      const cleaned = sanitizeResearchTextForLang(q, lang);
      return isEmptyOrNoSubQuestion(cleaned) ? '' : cleaned;
    }),
  };
  const enriched = ensureMinistryResearchPaper(rawPaper, input);

  deduplicatePaperSentences(enriched);
  deduplicatePaperReferences(enriched);

  const minWords = upgradeOptions?.minWords ?? settings.MIN_TARGET_WORDS;
  const maxWords = upgradeOptions?.skipUpperCalibration
    ? Math.max(
        upgradeOptions?.maxWords ?? settings.MAX_TARGET_WORDS,
        computeFullPaperWordCount(enriched) + 500
      )
    : upgradeOptions?.maxWords ?? settings.MAX_TARGET_WORDS;

  return calibratePaperWordRange(enriched, minWords, maxWords);
}

export function deduplicatePaperReferences(paper: GeneratedResearchPaper): void {
  const seenTitles = new Set<string>();
  const seenPairs = new Set<string>();
  const unique: GeneratedReference[] = [];

  for (const ref of paper.references || []) {
    const title = String(ref?.title || '').trim();
    const authorOrSource = String(ref?.authorOrSource || '').trim();
    const details = String(ref?.details || '').trim();
    if (!title && !authorOrSource) continue;

    const normTitle = normalizeSentenceForDedup(title);
    const normAuthor = normalizeSentenceForDedup(authorOrSource);
    const pairKey = `${normAuthor}::${normTitle.slice(0, 40)}`;

    if (normTitle && seenTitles.has(normTitle)) continue;
    if (normAuthor && normTitle && seenPairs.has(pairKey)) continue;

    if (normTitle) seenTitles.add(normTitle);
    if (normAuthor && normTitle) seenPairs.add(pairKey);

    unique.push({
      title: title || authorOrSource,
      authorOrSource: authorOrSource || title,
      details,
    });
  }

  paper.references = unique;
}

export interface Batch1RawResponse {
  ministryCard: {
    teamName: string;
    mainResearchQuestion: string;
    selectionReasons: string[];
    learningOutcomes: string[];
  };
  introduction: {
    title: string;
    paragraphs: string[];
    importancePoints?: string[];
    objectives: string[];
    methodologyNote: string;
  };
  mabhath1: RawMabhath;
  mabhath2: RawMabhath;
}

export interface Batch2RawResponse {
  mabhath3: RawMabhath;
  mabhath4: RawMabhath;
  mabhath5: RawMabhath;
}

export interface Batch3RawResponse {
  fieldSurvey: {
    statements: string[];
    openQuestions: string[];
  };
  conclusion: {
    title: string;
    paragraphs: string[];
    keyFindings: string[];
    acquiredSkills?: string[];
    recommendations: string[];
    categorizedRecommendations: CategorizedRecommendationGroup[];
  };
  curriculumConnection?: {
    title: string;
    summaryParagraph: string;
    curriculumLinks: CurriculumLinkItem[];
    closingReflection: string;
  };
  references: GeneratedReference[];
}

export interface PartialResearchProgress {
  __partial: true;
  targetModel?: ResearchAiModel;
  activeModel?: ResearchAiModel;
  autoFallback?: boolean;
  completedBatches?: {
    batch1?: Batch1RawResponse;
    batch2?: Batch2RawResponse;
    batch3?: Batch3RawResponse;
  };
  partialBatch2?: Partial<Batch2RawResponse>;
  fallbackHistory?: Array<{
    batchIndex: 1 | 2 | 3;
    fromModel: ResearchAiModel;
    toModel: ResearchAiModel;
    reasonCode: string;
    at: string;
  }>;
  ministryMeta?: Partial<ProjectMinistryMeta>;
  introduction?: GeneratedResearchPaper['introduction'];
  mabāhith?: GeneratedMabhath[];
}

export interface GenerateResearchOptions {
  model?: ResearchAiModel;
  autoFallback?: boolean;
  forceFreshGenerate?: boolean;
  partial?: PartialResearchProgress | null;
  onPartialSave?: (partial: PartialResearchProgress) => void;
  onStreamProgress?: (info: {
    stage: string;
    previewText: string;
    progressPercent: number;
  }) => void;
  onBatchProgress?: (progress: ResearchBatchProgress) => void;
  onRateLimit429?: (model: ResearchAiModel, batchIndex: 1 | 2 | 3) => void;
  onUsageTelemetry?: (usage: AiUsageTelemetry) => void;
}

type RawSingleResearchResponse = Batch1RawResponse & Batch2RawResponse & Batch3RawResponse;

const MINISTRY_CARD_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    teamName: { type: Type.STRING },
    mainResearchQuestion: { type: Type.STRING },
    selectionReasons: { type: Type.ARRAY, items: { type: Type.STRING } },
    learningOutcomes: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['teamName', 'mainResearchQuestion', 'selectionReasons', 'learningOutcomes'],
};

const INTRODUCTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
    importancePoints: { type: Type.ARRAY, items: { type: Type.STRING } },
    objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
    methodologyNote: { type: Type.STRING },
  },
  required: ['title', 'paragraphs', 'importancePoints', 'objectives', 'methodologyNote'],
};

const FIELD_SURVEY_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    statements: { type: Type.ARRAY, items: { type: Type.STRING } },
    openQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['statements', 'openQuestions'],
};

const CONCLUSION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
    keyFindings: { type: Type.ARRAY, items: { type: Type.STRING } },
    acquiredSkills: { type: Type.ARRAY, items: { type: Type.STRING } },
    recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
    categorizedRecommendations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['category', 'points'],
      },
    },
  },
  required: [
    'title',
    'paragraphs',
    'keyFindings',
    'acquiredSkills',
    'recommendations',
    'categorizedRecommendations',
  ],
};

const CURRICULUM_CONNECTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    summaryParagraph: { type: Type.STRING },
    curriculumLinks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          curriculumTopic: { type: Type.STRING },
          researchInsight: { type: Type.STRING },
        },
        required: ['curriculumTopic', 'researchInsight'],
      },
    },
    closingReflection: { type: Type.STRING },
  },
  required: ['title', 'summaryParagraph', 'curriculumLinks', 'closingReflection'],
};

const REFERENCES_SCHEMA = {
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
};

export const BATCH_1_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    ministryCard: MINISTRY_CARD_SCHEMA,
    introduction: INTRODUCTION_SCHEMA,
    mabhath1: MABHATH_SCHEMA,
    mabhath2: MABHATH_SCHEMA,
  },
  required: ['ministryCard', 'introduction', 'mabhath1', 'mabhath2'],
};

export const BATCH_2_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhath3: MABHATH_SCHEMA,
    mabhath4: MABHATH_SCHEMA,
    mabhath5: MABHATH_SCHEMA,
  },
  required: ['mabhath3', 'mabhath4', 'mabhath5'],
};

export const BATCH_2A_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhath3: MABHATH_SCHEMA,
    mabhath4: MABHATH_SCHEMA,
  },
  required: ['mabhath3', 'mabhath4'],
};

export const BATCH_2B_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhath5: MABHATH_SCHEMA,
  },
  required: ['mabhath5'],
};

const BATCH_SINGLE_MABHATH3_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhath3: MABHATH_SCHEMA,
  },
  required: ['mabhath3'],
};

const BATCH_SINGLE_MABHATH4_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    mabhath4: MABHATH_SCHEMA,
  },
  required: ['mabhath4'],
};

export const BATCH_3_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    fieldSurvey: FIELD_SURVEY_SCHEMA,
    conclusion: CONCLUSION_SCHEMA,
    curriculumConnection: CURRICULUM_CONNECTION_SCHEMA,
    references: REFERENCES_SCHEMA,
  },
  required: ['fieldSurvey', 'conclusion', 'references'],
};

function assembleSingleResearchPaper(
  raw: RawSingleResearchResponse,
  input: ResearchGenerationInput,
  lang: ResearchLanguage,
  options?: GenerateResearchOptions
): GeneratedResearchPaper {
  const isSingleStudent =
    input.participationMode === 'INDIVIDUAL' || input.participants.length <= 1;
  const defaultIntroTitle =
    lang === 'EN'
      ? 'Introduction & Research Methodology'
      : lang === 'FR'
        ? 'Introduction et méthodologie de la recherche'
        : lang === 'DE'
          ? 'Einleitung und Forschungsmethodik'
          : lang === 'IT'
            ? 'Introduzione e metodologia della ricerca'
            : lang === 'ES'
              ? 'Introducción y metodología de la investigación'
              : lang === 'ZH'
                ? '引言与研究方法'
                : lang === 'FOREIGN'
                  ? 'Introduction & Methodology'
                  : isSingleStudent
                    ? 'المقدمة ومنهجية البحث'
                    : 'المقدمة المشتركة ومنهجية البحث';

  const defaultConclusionTitle =
    lang === 'EN'
      ? 'Conclusion: Findings & Recommendations'
      : lang === 'FR'
        ? 'Conclusion : Résultats et recommandations'
        : lang === 'DE'
          ? 'Fazit: Ergebnisse und Empfehlungen'
          : lang === 'IT'
            ? 'Conclusione: Risultati e raccomandazioni'
            : lang === 'ES'
              ? 'Conclusión: Hallazgos y recomendaciones'
              : lang === 'ZH'
                ? '结论：主要发现与建议'
                : lang === 'FOREIGN'
                  ? 'Conclusion: Findings & Recommendations'
                  : isSingleStudent
                    ? 'الخلاصة: النتائج والتوصيات'
                    : 'الخلاصة المشتركة: النتائج والتوصيات';

  const defaultSurveyTitle =
    lang === 'EN'
      ? 'Field Study: Student Questionnaire'
      : lang === 'FR'
        ? 'Étude de terrain : Questionnaire auprès des élèves'
        : lang === 'DE'
          ? 'Feldstudie: Schülerfragebogen'
          : lang === 'IT'
            ? 'Studio sul campo: Questionario per gli studenti'
            : lang === 'ES'
              ? 'Estudio de campo: Cuestionario estudiantil'
              : lang === 'ZH'
                ? '实地调研：学生调查问卷'
                : lang === 'FOREIGN'
                  ? 'Field Survey'
                  : 'ملحق استبيان الدراسة الميدانية';

  const defaultSurveyInstructions =
    lang === 'EN'
      ? 'A questionnaire consisting of 11 statements answered with one of three options (Yes, Sometimes, No), plus 2 open-ended questions.'
      : lang === 'FR'
        ? 'Questionnaire composé de 11 affirmations à choix multiple (Oui, Parfois, Non) et de 2 questions ouvertes.'
        : lang === 'DE'
          ? 'Fragebogen mit 11 Aussagen zum Ankreuzen (Ja, Manchmal, Nein) sowie 2 offenen Fragen.'
          : lang === 'IT'
            ? 'Questionario composto da 11 affermazioni a scelta multipla (Sì, A volte, No) e 2 domande aperte.'
            : lang === 'ES'
              ? 'Cuestionario con 11 afirmaciones de opción múltiple (Sí, A veces, No) y 2 preguntas abiertas.'
              : lang === 'ZH'
                ? '本问卷包含11道三选一陈述题（是、有时、否）及2道开放式问题。'
                : lang === 'FOREIGN'
                  ? '11 statements (Yes / Sometimes / No) + 2 open questions.'
                  : 'استبيان من 11 عبارة تُجاب بواحد من ثلاثة اختيارات (نعم، أحياناً، لا)، وسؤالين مفتوحين.';

  const introduction: GeneratedResearchPaper['introduction'] = {
    title: raw.introduction?.title || defaultIntroTitle,
    paragraphs: raw.introduction?.paragraphs || [],
    importancePoints: raw.introduction?.importancePoints || [],
    objectives: raw.introduction?.objectives || [],
    methodologyNote: raw.introduction?.methodologyNote || '',
    wordCount: countArabicWords(
      [
        raw.introduction?.title || '',
        ...(raw.introduction?.paragraphs || []),
        ...(raw.introduction?.importancePoints || []),
        ...(raw.introduction?.objectives || []),
        raw.introduction?.methodologyNote || '',
      ].join(' ')
    ),
  };

  const mabāhith: GeneratedMabhath[] = [
    normalizeMabhath(raw.mabhath1, 1, input, lang),
    normalizeMabhath(raw.mabhath2, 2, input, lang),
    normalizeMabhath(raw.mabhath3, 3, input, lang),
    normalizeMabhath(raw.mabhath4, 4, input, lang),
    normalizeMabhath(raw.mabhath5, 5, input, lang),
  ];

  const conclusion: GeneratedResearchPaper['conclusion'] = {
    title: raw.conclusion?.title || defaultConclusionTitle,
    paragraphs: raw.conclusion?.paragraphs || [],
    keyFindings: raw.conclusion?.keyFindings || [],
    acquiredSkills: raw.conclusion?.acquiredSkills || [],
    recommendations: raw.conclusion?.recommendations || [],
    categorizedRecommendations: raw.conclusion?.categorizedRecommendations || [],
    wordCount: 0,
  };

  const curriculumLinks = (raw.curriculumConnection?.curriculumLinks || []).slice(0, 4);
  const curriculumConnection: CurriculumConnectionPage | undefined = raw.curriculumConnection
    ? {
        title: raw.curriculumConnection.title || '',
        summaryParagraph: raw.curriculumConnection.summaryParagraph || '',
        curriculumLinks,
        closingReflection: raw.curriculumConnection.closingReflection || '',
        wordCount: countArabicWords(
          [
            raw.curriculumConnection.title || '',
            raw.curriculumConnection.summaryParagraph || '',
            ...curriculumLinks.map((l) => `${l.curriculumTopic} ${l.researchInsight}`),
            raw.curriculumConnection.closingReflection || '',
          ].join(' ')
        ),
      }
    : undefined;

  const paper = ensureMinistryResearchPaper(
    {
      ministryMeta: raw.ministryCard
        ? {
            teamName: raw.ministryCard.teamName || '',
            mainResearchQuestion: raw.ministryCard.mainResearchQuestion || '',
            selectionReasons: raw.ministryCard.selectionReasons || [],
            learningOutcomes: raw.ministryCard.learningOutcomes || [],
            individualPlans: [],
          }
        : undefined,
      introduction,
      mabāhith,
      fieldSurvey:
        Array.isArray(raw.fieldSurvey?.statements) &&
        raw.fieldSurvey.statements.length >= 11
          ? {
              title: defaultSurveyTitle,
              instructions: defaultSurveyInstructions,
              statements: raw.fieldSurvey.statements.slice(0, 11),
              openQuestions: (raw.fieldSurvey.openQuestions || []).slice(0, 2),
            }
          : undefined,
      conclusion,
      ...(curriculumConnection ? { curriculumConnection } : {}),
      references: raw.references || [],
      totalWordCount: 0,
    },
    input
  );

  options?.onStreamProgress?.({
    stage: 'المعايرة النهائية وإخراج ملف PDF...',
    previewText: '',
    progressPercent: 95,
  });

  const wordRange = resolveResearchWordRangeForModel(options?.model, {
    minWords: settings.MIN_TARGET_WORDS,
    targetWords: settings.TARGET_WORDS,
    maxWords: settings.MAX_TARGET_WORDS,
  });

  return upgradePaperToMinistryStandards(paper, input, {
    minWords: wordRange.minWords,
    maxWords: wordRange.maxWords,
  });
}

function buildOrderedSubQuestionStudentBlock(
  input: ResearchGenerationInput,
  lang: ResearchLanguage
): string {
  const ownerMap = resolveQuestionOwnerNames(input, lang);
  const cleanParticipants = getNormalizedResearchParticipants(input, lang);
  const fallbackName =
    cleanParticipants[0]?.name || sanitizePersonNameForLang(input.studentName, lang);

  const lines: string[] = [];
  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    const rawQ = input.questions[q - 1] || '';
    const qText = isEmptyOrNoSubQuestion(rawQ) ? '' : rawQ;
    const owner = ownerMap.get(q) || fallbackName;
    if (lang === 'EN' || lang === 'FOREIGN') {
      lines.push(`${q}. Sub-Question (${q}): "${qText}" -> Assigned Student: ${owner} [Output strictly in mabhath${q}]`);
    } else if (lang === 'FR') {
      lines.push(`${q}. Sous-question (${q}) : « ${qText} » -> Élève responsable : ${owner} [À rédiger strictement dans mabhath${q}]`);
    } else if (lang === 'DE') {
      lines.push(`${q}. Teilfrage (${q}): „${qText}“ -> Zuständig: ${owner} [Zwingend in mabhath${q} ausgeben]`);
    } else if (lang === 'IT') {
      lines.push(`${q}. Sotto-domanda (${q}): «${qText}» -> Studente responsabile: ${owner} [Scrivere rigorosamente in mabhath${q}]`);
    } else if (lang === 'ES') {
      lines.push(`${q}. Subpregunta (${q}): «${qText}» -> Estudiante responsable: ${owner} [Redactar estrictamente en mabhath${q}]`);
    } else if (lang === 'ZH') {
      lines.push(`${q}. 子课题 (${q}): “${qText}” -> 负责学生: ${owner} [严格输出到 mabhath${q}]`);
    } else {
      lines.push(`${q}. السؤال الفرعي (${q}): «${qText}» ← الطالب المسؤول: ${owner} [يُكتب حصراً في mabhath${q}]`);
    }
  }

  if (input.participationMode === 'GROUP' && cleanParticipants.length > 0) {
    const perStudentOrder = cleanParticipants
      .map((p, idx) => {
        const qs = [...p.questionNumbers].sort((a, b) => a - b);
        const qList = qs.join(lang === 'AR' ? '، ' : lang === 'ZH' ? '、' : ', ');
        if (lang === 'EN' || lang === 'FOREIGN') return `Student ${idx + 1}: ${p.name} -> Ordered Questions: [${qList}]`;
        if (lang === 'FR') return `Élève ${idx + 1} : ${p.name} -> Ordre des questions : [${qList}]`;
        if (lang === 'DE') return `Schüler(in) ${idx + 1}: ${p.name} -> Reihenfolge der Fragen: [${qList}]`;
        if (lang === 'IT') return `Studente ${idx + 1}: ${p.name} -> Ordine delle domande: [${qList}]`;
        if (lang === 'ES') return `Estudiante ${idx + 1}: ${p.name} -> Orden de preguntas: [${qList}]`;
        if (lang === 'ZH') return `学生 ${idx + 1}: ${p.name} -> 负责题号顺序: [${qList}]`;
        return `الطالب (${idx + 1}): ${p.name} ← ترتيب أسئلته: [${qList}]`;
      })
      .join('\n');
    return `${lines.join('\n')}\n\n${perStudentOrder}`;
  }

  return lines.join('\n');
}

async function expandShortPaperToTarget(
  ai: GoogleGenAI,
  paper: GeneratedResearchPaper,
  rawInput: ResearchGenerationInput,
  spec: ResearchLanguageSpec,
  options?: GenerateResearchOptions,
  budgetState?: { spentCostEgp: number }
): Promise<GeneratedResearchPaper> {
  const lang = spec.code;
  const activeModel = sanitizeResearchAiModel(options?.model ?? settings.AI_MODEL);
  const wordRange = resolveResearchWordRangeForModel(activeModel, {
    minWords: settings.MIN_TARGET_WORDS,
    targetWords: settings.TARGET_WORDS,
    maxWords: settings.MAX_TARGET_WORDS,
  });
  const deficit = wordRange.targetWords - paper.totalWordCount;
  if (deficit <= 40) {
    return paper;
  }

  const ranked = [...paper.mabāhith]
    .sort((a, b) => a.wordCount - b.wordCount || a.questionNumber - b.questionNumber)
    .slice(0, Math.min(3, paper.mabāhith.length));

  if (ranked.length === 0) {
    return paper;
  }

  const maxAllowedAddition = Math.max(80, wordRange.maxWords - paper.totalWordCount - 40);
  const plannedAddition = Math.min(maxAllowedAddition, deficit);
  const perSectionTarget = Math.min(
    180,
    Math.max(70, Math.ceil(plannedAddition / ranked.length))
  );
  const targetsSummary = ranked
    .map(
      (m) =>
        `- Question ${m.questionNumber} ("${m.mabhathTitle}") | Sub-question: "${m.questionText}" | Current words: ${m.wordCount} | Subsection 2: "${m.subsections[1]?.heading || ''}" | Subsection 3: "${m.subsections[2]?.heading || ''}"`
    )
    .join('\n');

  const langLabel =
    lang === 'AR'
      ? 'العربية الفصحى السليمة (يُمنع أي حرف إنجليزي)'
      : `${spec.targetLanguageNameEn} (${spec.targetLanguageNative}) — ZERO Arabic characters`;

  const systemInstruction =
    lang === 'EN'
      ? `You enrich under-length sections of an Egyptian 2nd Baccalaureate English research paper without repeating any ideas.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_EN}`
      : lang === 'FR'
        ? `Vous enrichissez des sections trop courtes d'un mémoire égyptien en français sans aucune répétition.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_FR}`
        : lang === 'DE'
          ? `Sie ergänzen zu kurze Forschungsabschnitte einer ägyptischen Schularbeit auf Deutsch ohne Wiederholungen.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES_DE}`
          : lang !== 'AR'
            ? `MANDATORY TARGET LANGUAGE: ${spec.targetLanguageNameEn} (${spec.targetLanguageNative}). Enrich the under-length sections 100% in ${spec.targetLanguageNative} with ZERO Arabic words or characters.\n${buildStrictForeignGrammarRules(spec)}`
            : `أنت باحث أكاديمي تثري المباحث القصيرة في بحث ثانية بكالوريا مصري بأمثلة وتحليل جديد دون أي تكرار أو حشو.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES}`;

  const prompt = `MANDATORY OUTPUT LANGUAGE (DO NOT GUESS): ${langLabel}
Subject: ${getLocalizedSubjectLabel(rawInput.subject, lang)}
Research Title: ${rawInput.researchTitle}

We need +${plannedAddition} net academic words across the sections below so the total paper fits strictly inside ${wordRange.minWords}–${wordRange.maxWords} words (target ${wordRange.targetWords}).
For EACH section listed below, write 2 concise, concrete analytical paragraphs (approx. ${Math.ceil(perSectionTarget / 2)} words each) in ${spec.targetLanguageNameEn} (${spec.targetLanguageNative}) deepening subsection index 1 (second subsection) and subsection index 2 (third subsection) with realistic Egyptian school/curriculum examples, without repeating any sentence already present:

${targetsSummary}

Return JSON: { "additions": [ { "questionNumber": number, "sub1Paragraph": string, "sub2Paragraph": string } ] }`;

  let expansionMaxOutputTokens = 6144;
  if (activeModel === 'gemini-3.8-flash') {
    const pricing = getAiPricingSettings();
    const spent = budgetState?.spentCostEgp ?? 0;
    const capInfo = computeRemainingBudgetOutputTokenCap({
      model: activeModel,
      spentCostEgp: spent,
      estimatedPromptTokens: estimatePromptTokensConservative(`${systemInstruction}\n${prompt}`),
      budgetCapEgp: GEMINI_3_8_FLASH_MAX_COST_EGP,
      reserveInputEgp: 0,
      shareOfRemainingBudget: 0.94,
      hardMaxTokens: 4500,
      usdToEgpRate: pricing.usdToEgpRate,
      flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
      flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
    });
    if (capInfo.budgetExceeded || capInfo.maxOutputTokens < 900) {
      console.info(
        `[AI][${activeModel}] Skipping optional expansion pass to preserve 5 EGP budget cap (spent=${spent.toFixed(2)} EGP, capTokens=${capInfo.maxOutputTokens}).`
      );
      return paper;
    }
    expansionMaxOutputTokens = capInfo.maxOutputTokens;
  }

  options?.onStreamProgress?.({
    stage: 'استكمال عمق المباحث وتوازنها...',
    previewText: '',
    progressPercent: 96,
  });

  try {
    const res = await generateParsedJsonWithResilience<{
      additions?: Array<{
        questionNumber?: number;
        sub1Paragraph?: string;
        sub2Paragraph?: string;
      }>;
    }>(ai, {
      model: activeModel,
      contents: prompt,
      systemInstruction,
      maxOutputTokens: expansionMaxOutputTokens,
      timeoutMs: 120_000,
      retryDelaysMs: [],
      parseErrorMessage: 'تعذر إثراء المباحث القصيرة.',
      onUsageTelemetry: options?.onUsageTelemetry,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          additions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                questionNumber: { type: Type.INTEGER },
                sub1Paragraph: { type: Type.STRING },
                sub2Paragraph: { type: Type.STRING },
              },
              required: ['questionNumber', 'sub1Paragraph', 'sub2Paragraph'],
            },
          },
        },
        required: ['additions'],
      },
    });

    if (!Array.isArray(res.additions) || res.additions.length === 0) {
      return paper;
    }

    let modified = false;
    for (const add of res.additions) {
      const qNum = Number(add.questionNumber);
      const targetMabhath = paper.mabāhith.find((m) => m.questionNumber === qNum);
      if (!targetMabhath) continue;
      const p1 = sanitizeResearchTextForLang(String(add.sub1Paragraph || '').trim(), lang);
      const p2 = sanitizeResearchTextForLang(String(add.sub2Paragraph || '').trim(), lang);
      if (p1 && targetMabhath.subsections[1]) {
        targetMabhath.subsections[1].paragraphs.push(p1);
        modified = true;
      }
      if (p2 && targetMabhath.subsections[2]) {
        targetMabhath.subsections[2].paragraphs.push(p2);
        modified = true;
      }
    }

    if (!modified) {
      return paper;
    }
    return upgradePaperToMinistryStandards(paper, rawInput, {
      minWords: wordRange.minWords,
      maxWords: wordRange.maxWords,
    });
  } catch (err) {
    console.warn('[AI] Optional word-count expansion pass skipped:', err instanceof Error ? err.message : err);
    return paper;
  }
}

async function finalizeGeneratedPaperWithTargetWordCount(
  _ai: GoogleGenAI,
  raw: RawSingleResearchResponse,
  rawInput: ResearchGenerationInput,
  spec: ResearchLanguageSpec,
  options?: GenerateResearchOptions,
  _budgetState?: { spentCostEgp: number }
): Promise<GeneratedResearchPaper> {
  // التزاماً بسرعة التوليد ومنع استدعاءات API إضافية: نكتفي بالدفعات الثلاث المترابطة ومعايرة الطول محلياً.
  return assembleSingleResearchPaper(raw, rawInput, spec.code, options);
}

export function extractExactFinalParagraphOfMabhath(m?: RawMabhath): string {
  if (!m) return '';
  const subs = Array.isArray(m.subsections) ? m.subsections : [];
  for (let i = subs.length - 1; i >= 0; i -= 1) {
    const paras = Array.isArray(subs[i]?.paragraphs) ? subs[i].paragraphs : [];
    for (let j = paras.length - 1; j >= 0; j -= 1) {
      const candidate = String(paras[j] || '').trim();
      if (candidate) return candidate;
    }
  }
  return String(m.keyTakeaway || m.introNote || '').trim();
}

export function buildBatch1ContextChain(
  batch1: Batch1RawResponse,
  lang: ResearchLanguage
): string {
  const finalMabhath2Para = extractExactFinalParagraphOfMabhath(batch1.mabhath2);
  const introPreview = (batch1.introduction?.paragraphs || [])
    .slice(0, 2)
    .map((p) => extractFirstSentenceConcise(p, 160))
    .filter(Boolean)
    .join(' ');
  const objectivesSummary = (batch1.introduction?.objectives || []).slice(0, 4).join(' | ');

  if (lang === 'AR') {
    return `سياق الدفعة الأولى المرجعي (إلزامي لاستمرار البحث بنفس المصطلحات والنبرة دون أي تكرار):
- اسم الفريق/المشروع المعتمد: ${batch1.ministryCard?.teamName || ''}
- السؤال الرئيسي المعتمد (المرجع الأساسي لكل المباحث): ${batch1.ministryCard?.mainResearchQuestion || ''}
- خلاصة المقدمة والأهداف: ${introPreview} | الأهداف: ${objectivesSummary}
- ما أُنجز في المبحث الأول («${batch1.mabhath1?.mabhathTitle || ''}»): ${batch1.mabhath1?.keyTakeaway || ''}
- ما أُنجز في المبحث الثاني («${batch1.mabhath2?.mabhathTitle || ''}»): ${batch1.mabhath2?.keyTakeaway || ''}
- الفقرة الختامية الحرفية للمبحث الثاني (التي ينبغي أن ينساب المبحث الثالث بعدها بسلاسة واتساق تام في المصطلحات والأسلوب):
«${finalMabhath2Para}»
- تنبيه صارم للدفعة 2: لا تُعد كتابة تمهيد المقدمة، ولا تكرر التعريفات أو الأمثلة المدرسية الواردة في المبحثين 1 و2؛ بل واصل التحليل في المباحث 3 و4 و5 كجزء متصل من نفس البحث.`;
  }

  return `MANDATORY CONTEXT CHAIN FROM BATCH 1 (Maintain exact terminology, project framing, and natural continuity WITHOUT repeating intros or Batch 1 examples):
- Approved Team/Project Name: ${batch1.ministryCard?.teamName || ''}
- Anchored Main Research Question: ${batch1.ministryCard?.mainResearchQuestion || ''}
- Introduction Focus & Objectives: ${introPreview} | Objectives: ${objectivesSummary}
- Completed Section 1 ("${batch1.mabhath1?.mabhathTitle || ''}") Takeaway: ${batch1.mabhath1?.keyTakeaway || ''}
- Completed Section 2 ("${batch1.mabhath2?.mabhathTitle || ''}") Takeaway: ${batch1.mabhath2?.keyTakeaway || ''}
- Exact Final Paragraph of Section 2 (Continue seamlessly in the same voice, terms, and academic depth from here):
"${finalMabhath2Para}"
- STRICT CONTINUITY RULE: Do NOT repeat Batch 1 introductions, definitions, or examples; write Sections 3, 4, and 5 as direct analytical continuations of the exact same paper.`;
}

export function buildBatch2ContextChain(
  batch1: Batch1RawResponse,
  batch2: Batch2RawResponse,
  lang: ResearchLanguage
): string {
  const mabList: Array<{ idx: number; item: RawMabhath }> = [
    { idx: 1, item: batch1.mabhath1 },
    { idx: 2, item: batch1.mabhath2 },
    { idx: 3, item: batch2.mabhath3 },
    { idx: 4, item: batch2.mabhath4 },
    { idx: 5, item: batch2.mabhath5 },
  ];

  const findingsDigest = mabList
    .map(
      ({ idx, item }) =>
        `(${idx}) ${item?.mabhathTitle || ''} -> ${item?.keyTakeaway || ''}`
    )
    .join('\n');

  const citedSectionSources = Array.from(
    new Set(
      mabList.flatMap(({ item }) =>
        Array.isArray(item?.sectionSources) ? item.sectionSources : []
      )
    )
  ).filter(Boolean);

  const planSamples = Array.from(
    new Set(
      mabList
        .map(({ idx, item }) =>
          item?.workPlan?.sampleOrTimeframe
            ? `(${idx}) ${item.workPlan.sampleOrTimeframe}`
            : ''
        )
        .filter(Boolean)
    )
  );

  if (lang === 'AR') {
    return `ملخص الدفعتين السابقتين للدفعة 3:
- الفريق: ${batch1.ministryCard?.teamName || ''} | السؤال الرئيسي: ${batch1.ministryCard?.mainResearchQuestion || ''}
- المباحث (1–5):
${findingsDigest}
- عينات المباحث (طابقها مع الاستبيان والخاتمة): ${planSamples.join(' | ') || 'عينة متسقة'}
- المصادر (12–15 مرجعاً فريداً [1]..[15]): ${citedSectionSources.join(' | ')}`;
  }

  return `CONTEXT FROM BATCHES 1 & 2 (Align Survey, Conclusion [order 1–5], and 12–15 Unique References):
- Team: ${batch1.ministryCard?.teamName || ''} | Main Question: ${batch1.ministryCard?.mainResearchQuestion || ''}
- Sections 1–5:
${findingsDigest}
- Samples (match in Survey & Conclusion): ${planSamples.join(' | ') || 'Consistent student sample'}
- Cited Sources: ${citedSectionSources.join(' | ')}`;
}

async function executeBatchWithModelFallback<T>(params: {
  ai: GoogleGenAI;
  batchIndex: 1 | 2 | 3;
  contents: string;
  systemInstruction: string;
  responseSchema: Record<string, unknown>;
  parseErrorMessage: string;
  initialModel: ResearchAiModel;
  targetModel: ResearchAiModel;
  autoFallback: boolean;
  completedBatches: number[];
  fallbackHistory: NonNullable<PartialResearchProgress['fallbackHistory']>;
  progressRange: [number, number];
  stageLabel: string;
  getSpentCostEgp?: () => number;
  reserveInputEgp?: number;
  shareOfRemainingBudget?: number;
  batchMaxOutputTokens?: number;
  timeoutMs?: number;
  streamInitTimeoutMs?: number;
  retryDelaysMs?: readonly number[];
  options?: GenerateResearchOptions;
}): Promise<{ data: T; usedModel: ResearchAiModel }> {
  const triedModels = new Set<ResearchAiModel>();
  let currentModel: ResearchAiModel = params.initialModel;
  const startedAt = Date.now();
  const [minPct, maxPct] = params.progressRange;

  while (true) {
    triedModels.add(currentModel);
    params.options?.onBatchProgress?.({
      currentBatch: params.batchIndex,
      completedBatches: [...params.completedBatches],
      currentModel,
      targetModel: params.targetModel,
      progressPercent: minPct,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      receivedChars: 0,
      stage: `${params.stageLabel} (${currentModel})`,
      autoFallback: params.autoFallback,
      fallbackHistory: [...params.fallbackHistory],
      updatedAt: new Date().toISOString(),
    });
    params.options?.onStreamProgress?.({
      stage: `${params.stageLabel} (${currentModel})`,
      previewText: '',
      progressPercent: minPct,
    });

    let effectiveMaxOutputTokens = MAX_OUTPUT_TOKENS;
    if (currentModel === 'gemini-3.8-flash') {
      const pricing = getAiPricingSettings();
      const capInfo = computeRemainingBudgetOutputTokenCap({
        model: currentModel,
        spentCostEgp: params.getSpentCostEgp?.() ?? 0,
        estimatedPromptTokens: estimatePromptTokensConservative(
          `${params.systemInstruction}\n${params.contents}`
        ),
        budgetCapEgp: GEMINI_3_8_FLASH_MAX_COST_EGP,
        reserveInputEgp: params.reserveInputEgp ?? 0,
        shareOfRemainingBudget: params.shareOfRemainingBudget ?? 1,
        hardMaxTokens: params.batchMaxOutputTokens ?? MAX_OUTPUT_TOKENS,
        usdToEgpRate: pricing.usdToEgpRate,
        flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
        flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
      });
      effectiveMaxOutputTokens = Math.max(512, capInfo.maxOutputTokens);
    }

    try {
      const data = await generateParsedJsonWithResilience<T>(params.ai, {
        model: currentModel,
        batchIndex: params.batchIndex,
        contents: params.contents,
        systemInstruction: params.systemInstruction,
        responseSchema: params.responseSchema,
        maxOutputTokens: effectiveMaxOutputTokens,
        timeoutMs: params.timeoutMs ?? PER_BATCH_TIMEOUT_MS,
        streamInitTimeoutMs: params.streamInitTimeoutMs,
        retryDelaysMs: params.retryDelaysMs ?? [2_500],
        parseErrorMessage: params.parseErrorMessage,
        onRateLimit429: (m, bIdx) => {
          params.options?.onRateLimit429?.(m, (bIdx as 1 | 2 | 3) || params.batchIndex);
        },
        onUsageTelemetry: (usage) => {
          params.options?.onUsageTelemetry?.({
            ...usage,
            batchIndex: params.batchIndex,
          });
        },
        onStatusNote: (stage, rawPct, previewText, stats) => {
          const scaledPct =
            typeof rawPct === 'number'
              ? Math.min(
                  maxPct,
                  Math.max(
                    minPct,
                    Math.round(minPct + ((rawPct - 12) / 81) * (maxPct - minPct))
                  )
                )
              : minPct + 4;
          params.options?.onBatchProgress?.({
            currentBatch: params.batchIndex,
            completedBatches: [...params.completedBatches],
            currentModel,
            targetModel: params.targetModel,
            progressPercent: scaledPct,
            elapsedSec: stats?.elapsedSec ?? Math.round((Date.now() - startedAt) / 1000),
            receivedChars: stats?.receivedChars ?? 0,
            stage,
            autoFallback: params.autoFallback,
            fallbackHistory: [...params.fallbackHistory],
            updatedAt: new Date().toISOString(),
          });
          params.options?.onStreamProgress?.({
            stage,
            previewText: previewText ?? '',
            progressPercent: scaledPct,
          });
        },
      });
      return { data, usedModel: currentModel };
    } catch (error) {
      const telemetry = classifyAiErrorTelemetry(error, {
        modelUsed: currentModel,
        batchIndex: params.batchIndex,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        receivedChars: 0,
      });

      const canFallbackForCode =
        telemetry.errorCode === '429' ||
        telemetry.errorCode === '503' ||
        telemetry.errorCode === 'Timeout' ||
        telemetry.errorCode === 'JSON Error';

      if (params.autoFallback && canFallbackForCode) {
        const nextModel = getNextFallbackAiModel(currentModel, triedModels);
        if (nextModel) {
          params.fallbackHistory.push({
            batchIndex: params.batchIndex,
            fromModel: currentModel,
            toModel: nextModel,
            reasonCode: telemetry.errorCode,
            at: new Date().toISOString(),
          });
          params.options?.onBatchProgress?.({
            currentBatch: params.batchIndex,
            completedBatches: [...params.completedBatches],
            currentModel: nextModel,
            targetModel: params.targetModel,
            progressPercent: minPct,
            elapsedSec: Math.round((Date.now() - startedAt) / 1000),
            receivedChars: 0,
            stage: `التبديل التلقائي من ${currentModel} إلى ${nextModel} بسبب ${telemetry.errorCode}...`,
            autoFallback: params.autoFallback,
            fallbackHistory: [...params.fallbackHistory],
            updatedAt: new Date().toISOString(),
          });
          params.options?.onStreamProgress?.({
            stage: `التبديل التلقائي من ${currentModel} إلى ${nextModel} بسبب ${telemetry.errorCode}...`,
            previewText: '',
            progressPercent: minPct,
          });
          await sleep(1500);
          currentModel = nextModel;
          continue;
        }
      }

      if (error instanceof AiBatchError) {
        throw error;
      }
      throw new AiBatchError(
        error instanceof Error ? error.message : telemetry.rawMessage,
        telemetry
      );
    }
  }
}

function buildLanguagePromptInput(
  rawInput: ResearchGenerationInput,
  lang: ResearchLanguage,
  spec: ResearchLanguageSpec
): {
  promptInput: ResearchGenerationInput;
  localizedSubject: string;
  promptTitle: string;
  teamDesc: string;
} {
  const localizedSubject = getLocalizedSubjectLabel(rawInput.subject, lang);
  if (lang === 'AR') {
    const titleContainsForeign = /[A-Za-z]{3,}/.test(rawInput.researchTitle);
    const promptTitle = titleContainsForeign
      ? `${rawInput.researchTitle.trim()} (ترجم أي مصطلحات أو عنوان أجنبي هنا إلى العربية الفصحى السليمة عند الكتابة)`
      : rawInput.researchTitle;

    const promptInput: ResearchGenerationInput = {
      ...rawInput,
      subject: localizedSubject,
      researchTitle: promptTitle,
      studentName: sanitizePersonNameForLang(rawInput.studentName, 'AR'),
      participants: getNormalizedResearchParticipants(rawInput, 'AR'),
      questions: (rawInput.questions || []).map((q) =>
        /[A-Za-z]{3,}/.test(q) ? `${q.trim()} (صُغ السؤال باللغة العربية الفصحى)` : q
      ),
    };
    const teamDesc =
      promptInput.participationMode === 'INDIVIDUAL'
        ? `بحث فردي أعده الطالب: ${promptInput.participants[0]?.name || promptInput.studentName}`
        : `بحث جماعي أعده فريق مكون من ${promptInput.participants.length} طلاب: ${promptInput.participants
            .map((p) => `${p.name} (الأسئلة: ${p.questionNumbers.join('، ')})`)
            .join(' | ')}`;
    return { promptInput, localizedSubject, promptTitle, teamDesc };
  }

  const translateHint =
    lang === 'EN'
      ? 'Translate accurately into natural Academic English; NEVER keep Arabic letters'
      : lang === 'FR'
        ? 'Traduisez fidèlement en français académique naturel ; aucun mot arabe'
        : lang === 'DE'
          ? 'Übersetzen Sie präzise in akademisches Deutsch; keine arabischen Zeichen'
          : `Translate accurately into ${spec.targetLanguageNameEn} (${spec.targetLanguageNative}); ZERO Arabic characters`;

  const titleContainsArabic = hasArabicLetters(rawInput.researchTitle);
  const promptTitle = titleContainsArabic
    ? `${rawInput.researchTitle.trim()} (${translateHint})`
    : sanitizeResearchTextForLang(rawInput.researchTitle, lang);

  const promptInput: ResearchGenerationInput = {
    ...rawInput,
    studentName: sanitizePersonNameForLang(rawInput.studentName, lang),
    schoolName: sanitizeResearchTextForLang(rawInput.schoolName, lang),
    educationalAdmin: sanitizeResearchTextForLang(rawInput.educationalAdmin, lang),
    subject: localizedSubject,
    researchTitle: promptTitle,
    teamName: rawInput.teamName?.trim()
      ? sanitizeResearchTextForLang(rawInput.teamName.trim(), lang)
      : rawInput.teamName,
    participants: getNormalizedResearchParticipants(rawInput, lang),
    questions: (rawInput.questions || []).map((q) =>
      hasArabicLetters(q) ? `${q.trim()} (${translateHint})` : sanitizeResearchTextForLang(q, lang)
    ),
  };

  const teamDesc =
    promptInput.participationMode === 'INDIVIDUAL'
      ? `Individual research prepared by: ${promptInput.participants[0]?.name || promptInput.studentName}`
      : `Group research prepared by ${promptInput.participants.length} students: ${promptInput.participants
          .map((p) => `${p.name} (Questions: ${p.questionNumbers.join(', ')})`)
          .join(' | ')}`;

  return { promptInput, localizedSubject, promptTitle, teamDesc };
}

function buildChainedBatchPrompts(params: {
  rawInput: ResearchGenerationInput;
  promptInput: ResearchGenerationInput;
  spec: ResearchLanguageSpec;
  localizedSubject: string;
  promptTitle: string;
  teamDesc: string;
  profile: HumanStyleProfile;
  styleGuide: string;
  orderedAssignmentMap: string;
}): {
  systemInstruction: string;
  buildBatch1Prompt: () => string;
  buildBatch2Prompt: (batch1: Batch1RawResponse) => string;
  buildBatch2SubsetPrompt: (
    batch1: Batch1RawResponse,
    sectionNumbers: number[],
    priorMabhath?: RawMabhath
  ) => string;
  buildBatch3Prompt: (batch1: Batch1RawResponse, batch2: Batch2RawResponse) => string;
} {
  const {
    rawInput,
    promptInput,
    spec,
    localizedSubject,
    promptTitle,
    teamDesc,
    profile,
    styleGuide,
    orderedAssignmentMap,
  } = params;
  const lang = spec.code;

  const actualCount =
    promptInput.participationMode === 'INDIVIDUAL'
      ? 1
      : Math.max(1, promptInput.participants.length);
  const voicePronounRuleAr =
    actualCount === 1
      ? 'تنبيه صيغة الإفراد الإلزامي (بحث فردي لطالب واحد): استخدم صيغة المفرد في المقدمة والخاتمة والمهارات («أعدّ الطالب»، «المهارات التي اكتسبها الطالب»، «خلص الطالب») وممنوع استخدام لفظ «فريق البحث» أو «المقدمة المشتركة» أو «الخلاصة المشتركة».'
      : `تنبيه صيغة الجماعة (${actualCount} طلاب): استخدم صيغة الفريق («فريق البحث»، «المهارات التي اكتسبها الفريق»، «الخلاصة المشتركة: النتائج والتوصيات»).`;

  if (lang === 'AR') {
    const supervisorPart = promptInput.supervisorName?.trim()
      ? ` | المعلم المشرف: ${promptInput.supervisorName.trim()}`
      : '';
    const sharedHeader = `- اللغة: عربية فصحى واضحة 100% على لسان طالب مجتهد بالصف الثاني الثانوي (بدون حروف إنجليزية أو ذكر أي منصة).
- ${voicePronounRuleAr}
- البيانات: المادة: ${localizedSubject} | العنوان: ${promptTitle} | المدرسة: ${promptInput.schoolName} | الإدارة: ${promptInput.educationalAdmin}${supervisorPart} | المشاركة: ${teamDesc} | النمط: ${profile.nonce}
${styleGuide}
${buildBudgetSafetyPromptInstruction('AR')}
- ترتيب الأسئلة والطلاب:
${orderedAssignmentMap}`;

    const systemInstruction = `أنت طالب مجتهد في الصف الثاني الثانوي بنظام البكالوريا المصرية تكتب بأسلوب هادئ وواضح بدون حشو باللغة العربية الفصحى فقط.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES}`;

    return {
      systemInstruction,
      buildBatch1Prompt: () => `${sharedHeader}

المطلوب في **الدفعة (1 من 3)**:
1) **ministryCard**:
   - "teamName": ${promptInput.teamName?.trim() ? `"${promptInput.teamName.trim()}"` : 'اسم مبتكر للفريق/المشروع (2–4 كلمات).'}
   - "mainResearchQuestion": ${promptInput.mainResearchQuestion?.trim() ? `"${sanitizeResearchTextForLang(promptInput.mainResearchQuestion.trim(), 'AR')}"` : `سؤال رئيسي مفتوح (22–34 كلمة) يربط «${promptTitle}» بالواقع المصري ومقرر «${localizedSubject}».`}
   - "selectionReasons": 5 أسباب مركزة (10–14 كلمة للسبب).
   - "learningOutcomes": 5 نواتج تعلم مرتبطة بمقرر «${localizedSubject}».
2) **introduction** (~290–340 كلمة إجمالاً):
   - "title": "المقدمة ومنهجية البحث"
   - "paragraphs": 3 فقرات تمهيدية بمجموع **175 إلى 210 كلمات** تطرح السؤال الرئيسي وتفكيكه إلى 5 أسئلة فرعية.
   - "importancePoints": 3 نقاط لـ **«أهمية الموضوع»**.
   - "objectives": 4 أهداف لـ **«أهداف البحث»**.
   - "methodologyNote": نبذة منهجية موجزة تطابق العينة.
3) ${buildMabhathInstructions(1, promptInput, 'AR', profile)}
4) ${buildMabhathInstructions(2, promptInput, 'AR', profile)}`,

      buildBatch2Prompt: (batch1) => `${sharedHeader}

${buildBatch1ContextChain(batch1, 'AR')}

المطلوب في **الدفعة (2 من 3)** — توليد المباحث 3 و4 و5 متصلة بالدفعة 1 (**~660–730 كلمة لكل مبحث** — بحد أقصى 760 كلمة للمبحث، دون تكرار فقرات وبمطابقة العينة و[1]..[N] و"workPlan"):
1) ${buildMabhathInstructions(3, promptInput, 'AR', profile)}
2) ${buildMabhathInstructions(4, promptInput, 'AR', profile)}
3) ${buildMabhathInstructions(5, promptInput, 'AR', profile)}`,

      buildBatch2SubsetPrompt: (batch1, sectionNumbers, priorMabhath) => {
        const priorAnchor = priorMabhath
          ? `\n- خلاصة المبحث السابق («${priorMabhath.mabhathTitle || ''}»): ${priorMabhath.keyTakeaway || ''}\n- الفقرة الختامية للمبحث السابق: «${extractExactFinalParagraphOfMabhath(priorMabhath)}»`
          : '';
        const listStr = sectionNumbers
          .map((qNum, idx) => `${idx + 1}) ${buildMabhathInstructions(qNum, promptInput, 'AR', profile)}`)
          .join('\n');
        return `${sharedHeader}

${buildBatch1ContextChain(batch1, 'AR')}${priorAnchor}

المطلوب في **الدفعة الجزئية (2 من 3)** — توليد ${sectionNumbers.length === 1 ? `المبحث (${sectionNumbers[0]})` : `المبحثين (${sectionNumbers.join(' و')})`} فقط (**~660–730 كلمة لكل مبحث** — حد أقصى 760 كلمة):
${listStr}`;
      },

      buildBatch3Prompt: (batch1, batch2) => `${sharedHeader}

${buildBatch2ContextChain(batch1, batch2, 'AR')}

المطلوب في **الدفعة (3 من 3)**:
1) **conclusion** (~350–410 كلمات إجمالاً):
   - "title": "${actualCount === 1 ? 'الخلاصة: النتائج والتوصيات' : 'الخلاصة المشتركة: النتائج والتوصيات'}"
   - "paragraphs": 3 فقرات بمجموع **175 إلى 210 كلمات** تجيب مباشرة على السؤال الرئيسي.
   - "keyFindings": 5 نتائج مطابقة لترتيب المباحث (1 إلى 5).
   - "acquiredSkills": 4 مهارات اكتسبها ${actualCount === 1 ? 'الطالب' : 'الفريق'}.
   - "recommendations": 4 مقترحات موجزة.
   - "categorizedRecommendations": 4 فئات بالضبط: («الطلاب»، «المدرسة»، «الأسرة»، «صناع المحتوى / المجتمع») وبكل فئة نقطتان عمليتان.
2) **fieldSurvey**: 11 عبارة مغلقة (نعم / أحياناً / لا) + سؤالان مفتوحان.
3) **references**: **12 إلى 15 مرجعاً فريداً** بالعربية فقط يطابق التوثيق [1]..[15] دون تكرار.`,
    };
  }

  const targetName =
    lang === 'EN'
      ? 'Standard Academic English'
      : lang === 'FR'
        ? 'français académique naturel'
        : lang === 'DE'
          ? 'natürlichem akademischem Deutsch'
          : `${spec.targetLanguageNameEn} (${spec.targetLanguageNative})`;

  const catLabels =
    lang === 'EN' || lang === 'FOREIGN'
      ? '"Students", "School", "Families", "Content Creators / Society"'
      : lang === 'FR'
        ? '"Les élèves", "L\'école", "La famille", "Créateurs de contenu / Société"'
        : lang === 'DE'
          ? '„Schülerinnen und Schüler“, „Schule“, „Familie“, „Medienschaffende / Gesellschaft“'
          : lang === 'IT'
            ? '"Studenti", "Scuola", "Famiglia", "Creatori di contenuti / Società"'
            : lang === 'ES'
              ? '"Estudiantes", "Escuela", "Familia", "Creadores de contenido / Sociedad"'
              : '「学生群体」、「学校层面」、「家庭支持」、「内容创作者与社会」';

  const voiceRuleForeign =
    actualCount === 1
      ? 'SINGULAR STUDENT (1 participant): Use singular phrasing ("the student", "Skills Acquired by the Student").'
      : `GROUP (${actualCount} students): Use team phrasing ("the research team", "Skills Acquired by the Team").`;

  const supervisorPartForeign = promptInput.supervisorName?.trim()
    ? ` | Supervisor: ${promptInput.supervisorName.trim()}`
    : '';

  const sharedForeignHeader = `- Required Language: 100% ${targetName} (ZERO Arabic words).
- Metadata: Subject: ${localizedSubject} | Title: ${promptTitle} | School: ${promptInput.schoolName} | Admin: ${promptInput.educationalAdmin}${supervisorPartForeign} | Mode: ${teamDesc} | Seed: ${profile.nonce}
- ${voiceRuleForeign}
${styleGuide}
${buildBudgetSafetyPromptInstruction(lang, spec.targetLanguageNative)}
- Ordered Sub-Questions & Assigned Students (1..5):
${orderedAssignmentMap}`;

  const systemInstruction = `You are a conscientious 2nd-year Egyptian Baccalaureate student writing calmly and clearly in 100% ${targetName} without filler or Arabic characters.\n${buildStrictForeignGrammarRules(spec)}`;

  return {
    systemInstruction,
    buildBatch1Prompt: () => `${sharedForeignHeader}

TASK — **BATCH 1 OF 3** (ministryCard, introduction, mabhath1, mabhath2):
1) **ministryCard**:
   - "teamName": ${promptInput.teamName?.trim() ? `"${promptInput.teamName.trim()}"` : `2–4 word team name in ${targetName}.`}
   - "mainResearchQuestion": ${promptInput.mainResearchQuestion?.trim() ? `"${sanitizeResearchTextForLang(promptInput.mainResearchQuestion.trim(), lang)}"` : `22–34 word question connecting "${promptTitle}" to Egypt and ${localizedSubject}.`}
   - "selectionReasons": 5 crisp reasons (10–14 words each).
   - "learningOutcomes": 5 outcomes aligned with ${localizedSubject}.
2) **introduction** (~290–340 words total):
   - "paragraphs": 3 clear paragraphs (~175–210 words) introducing the topic and framing the main question.
   - "importancePoints": 3 bullet points.
   - "objectives": 4 research objectives.
   - "methodologyNote": brief methodology & sample note.
3) ${buildMabhathInstructions(1, promptInput, lang, profile, spec.targetLanguageNative)}
4) ${buildMabhathInstructions(2, promptInput, lang, profile, spec.targetLanguageNative)}`,

    buildBatch2Prompt: (batch1) => `${sharedForeignHeader}

${buildBatch1ContextChain(batch1, lang)}

TASK — **BATCH 2 OF 3** — Write mabhath3, mabhath4, mabhath5 cleanly (**~660–730 words each**, max 760 words/section, consistent sample sizes & [1]..[N] citations, aligned "workPlan"):
1) ${buildMabhathInstructions(3, promptInput, lang, profile, spec.targetLanguageNative)}
2) ${buildMabhathInstructions(4, promptInput, lang, profile, spec.targetLanguageNative)}
3) ${buildMabhathInstructions(5, promptInput, lang, profile, spec.targetLanguageNative)}`,

    buildBatch2SubsetPrompt: (batch1, sectionNumbers, priorMabhath) => {
      const priorAnchor = priorMabhath
        ? `\n- Previous Section ("${priorMabhath.mabhathTitle || ''}"): ${priorMabhath.keyTakeaway || ''}\n- Closing Paragraph: "${extractExactFinalParagraphOfMabhath(priorMabhath)}"`
        : '';
      const listStr = sectionNumbers
        .map(
          (qNum, idx) =>
            `${idx + 1}) ${buildMabhathInstructions(qNum, promptInput, lang, profile, spec.targetLanguageNative)}`
        )
        .join('\n');
      return `${sharedForeignHeader}

${buildBatch1ContextChain(batch1, lang)}${priorAnchor}

TASK — **BATCH 2 SUB-STEP** — Write ONLY ${sectionNumbers.map((n) => `mabhath${n}`).join(' and ')} cleanly (**~660–730 words each**, max 760 words):
${listStr}`;
    },

    buildBatch3Prompt: (batch1, batch2) => `${sharedForeignHeader}

${buildBatch2ContextChain(batch1, batch2, lang)}

TASK — **BATCH 3 OF 3**:
1) **fieldSurvey**: 11 clear first-person closed statements (Yes / Sometimes / No) + 2 open questions.
2) **conclusion** (~350–410 words total):
   - "paragraphs": 3 concise paragraphs (~175–210 words) answering the main question directly.
   - "keyFindings": 5 ordered findings matching Sections 1–5.
   - "acquiredSkills": 4 skills gained by the ${actualCount === 1 ? 'student' : 'team'}.
   - "recommendations": 4 practical recommendations.
   - "categorizedRecommendations": 4 exact groups (${catLabels}) with 2 points each.
3) **references**: **12 to 15 unique numbered references** in ${targetName} matching [1]..[15].`,
  };
}

function isSplittableBatch2Failure(error: unknown): boolean {
  if (
    isBillingOrCreditsError(error) ||
    isSpendingCapError(error) ||
    isDailyQuotaError(error)
  ) {
    return false;
  }
  const telemetry = classifyAiErrorTelemetry(error, {
    modelUsed: '',
    batchIndex: 2,
    elapsedSec: 0,
    receivedChars: 0,
  });
  return (
    telemetry.errorCode === 'Timeout' ||
    telemetry.errorCode === '503' ||
    telemetry.errorCode === 'JSON Error' ||
    telemetry.errorCode === 'API Error' ||
    telemetry.errorCode === '429'
  );
}

async function executeBatch2WithSplitFallback(params: {
  ai: GoogleGenAI;
  lang: ResearchLanguage;
  batch1: Batch1RawResponse;
  prompts: ReturnType<typeof buildChainedBatchPrompts>;
  initialModel: ResearchAiModel;
  targetModel: ResearchAiModel;
  autoFallback: boolean;
  completedBatches: number[];
  fallbackHistory: NonNullable<PartialResearchProgress['fallbackHistory']>;
  initialPartialBatch2?: Partial<Batch2RawResponse>;
  onSavePartialBatch2: (partial: Partial<Batch2RawResponse>) => void;
  getSpentCostEgp: () => number;
  addSpentCostEgp: (deltaEgp: number) => void;
  options?: GenerateResearchOptions;
}): Promise<{ data: Batch2RawResponse; usedModel: ResearchAiModel }> {
  let activeModel = params.initialModel;
  let partialB2: Partial<Batch2RawResponse> = {
    ...(params.initialPartialBatch2 || {}),
  };

  if (partialB2.mabhath3 && partialB2.mabhath4 && partialB2.mabhath5) {
    return {
      data: {
        mabhath3: partialB2.mabhath3,
        mabhath4: partialB2.mabhath4,
        mabhath5: partialB2.mabhath5,
      },
      usedModel: activeModel,
    };
  }

  let cumPrompt = 0;
  let cumOutput = 0;
  let cumTotal = 0;
  let cumDuration = 0;

  const subCallOptions: GenerateResearchOptions = {
    ...params.options,
    onUsageTelemetry: (usage) => {
      const promptDelta = Math.max(0, Math.round(usage.promptTokenCount || 0));
      const outputDelta = Math.max(0, Math.round(usage.candidatesTokenCount || 0));
      const totalDelta = Math.max(
        promptDelta + outputDelta,
        Math.round(usage.totalTokenCount || 0)
      );
      const pricing = getAiPricingSettings();
      const deltaCost = calculateResearchAiCost({
        model: usage.modelName || activeModel,
        promptTokens: promptDelta,
        outputTokens: outputDelta,
        totalTokens: totalDelta,
        usdToEgpRate: pricing.usdToEgpRate,
        flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
        flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
      });
      params.addSpentCostEgp(deltaCost.totalCostEgp);

      cumPrompt += promptDelta;
      cumOutput += outputDelta;
      cumTotal += totalDelta;
      cumDuration += typeof usage.durationMs === 'number' ? usage.durationMs : 0;

      params.options?.onUsageTelemetry?.({
        batchIndex: 2,
        modelName: usage.modelName || activeModel,
        promptTokenCount: cumPrompt,
        candidatesTokenCount: cumOutput,
        totalTokenCount: cumTotal,
        durationMs: cumDuration,
      });
    },
  };

  // Fast 1-call path only when nothing from Batch 2 is cached yet
  if (!partialB2.mabhath3 && !partialB2.mabhath4 && !partialB2.mabhath5) {
    try {
      const fullRes = await executeBatchWithModelFallback<Batch2RawResponse>({
        ai: params.ai,
        batchIndex: 2,
        contents: params.prompts.buildBatch2Prompt(params.batch1),
        systemInstruction: params.prompts.systemInstruction,
        responseSchema: BATCH_2_RESPONSE_SCHEMA,
        parseErrorMessage: `فشل توليد الدفعة الثانية (2/3) للبحث (${params.lang}).`,
        initialModel: activeModel,
        targetModel: params.targetModel,
        autoFallback: false,
        completedBatches: params.completedBatches,
        fallbackHistory: params.fallbackHistory,
        progressRange: [36, 68],
        stageLabel: 'الدفعة 2/3: استكمال المباحث 3 و4 و5 بربط سياقي',
        getSpentCostEgp: params.getSpentCostEgp,
        reserveInputEgp: 0.14,
        shareOfRemainingBudget: 0.72,
        batchMaxOutputTokens: 11000,
        timeoutMs: 140_000,
        streamInitTimeoutMs: 65_000,
        retryDelaysMs: [],
        options: subCallOptions,
      });
      return fullRes;
    } catch (err) {
      if (!isSplittableBatch2Failure(err)) {
        throw err;
      }
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      console.warn(
        `[AI][${activeModel}][batch 2] Combined 3-section request stalled/failed; splitting cleanly into lighter sub-batches:`,
        errMsg.slice(0, 240)
      );
      params.options?.onStreamProgress?.({
        stage: `تقسيم الدفعة 2/3 تلقائياً إلى دفعات أخف لضمان الاستقرار (${activeModel})...`,
        previewText: '',
        progressPercent: 38,
      });
    }
  }

  // Generate mabhath3 & mabhath4 (Sub-batch 2A), or split individually if 2A stalls
  if (!partialB2.mabhath3 || !partialB2.mabhath4) {
    let sub2ASucceeded = false;
    if (!partialB2.mabhath3 && !partialB2.mabhath4) {
      try {
        const res2A = await executeBatchWithModelFallback<{
          mabhath3: RawMabhath;
          mabhath4: RawMabhath;
        }>({
          ai: params.ai,
          batchIndex: 2,
          contents: params.prompts.buildBatch2SubsetPrompt(params.batch1, [3, 4]),
          systemInstruction: params.prompts.systemInstruction,
          responseSchema: BATCH_2A_RESPONSE_SCHEMA,
          parseErrorMessage: `فشل توليد المبحثين 3 و4 من الدفعة الثانية (${params.lang}).`,
          initialModel: activeModel,
          targetModel: params.targetModel,
          autoFallback: params.autoFallback,
          completedBatches: params.completedBatches,
          fallbackHistory: params.fallbackHistory,
          progressRange: [38, 56],
          stageLabel: 'الدفعة 2/3 (أ): استكمال المبحثين 3 و4 بربط سياقي',
          getSpentCostEgp: params.getSpentCostEgp,
          reserveInputEgp: 0.22,
          shareOfRemainingBudget: 0.56,
          batchMaxOutputTokens: 7800,
          timeoutMs: 170_000,
          streamInitTimeoutMs: 70_000,
          retryDelaysMs: [2_500],
          options: subCallOptions,
        });
        partialB2 = {
          ...partialB2,
          mabhath3: res2A.data.mabhath3,
          mabhath4: res2A.data.mabhath4,
        };
        activeModel = res2A.usedModel;
        params.onSavePartialBatch2(partialB2);
        sub2ASucceeded = true;
      } catch (err2A) {
        if (!isSplittableBatch2Failure(err2A)) {
          throw err2A;
        }
        console.warn(
          `[AI][${activeModel}][batch 2A] 2-section sub-batch failed; falling back to single-section generation (3 then 4).`
        );
      }
    }

    if (!sub2ASucceeded) {
      if (!partialB2.mabhath3) {
        const res3 = await executeBatchWithModelFallback<{ mabhath3: RawMabhath }>({
          ai: params.ai,
          batchIndex: 2,
          contents: params.prompts.buildBatch2SubsetPrompt(params.batch1, [3]),
          systemInstruction: params.prompts.systemInstruction,
          responseSchema: BATCH_SINGLE_MABHATH3_SCHEMA,
          parseErrorMessage: `فشل توليد المبحث الثالث (${params.lang}).`,
          initialModel: activeModel,
          targetModel: params.targetModel,
          autoFallback: params.autoFallback,
          completedBatches: params.completedBatches,
          fallbackHistory: params.fallbackHistory,
          progressRange: [38, 48],
          stageLabel: 'الدفعة 2/3 (1/3): توليد المبحث الثالث',
          getSpentCostEgp: params.getSpentCostEgp,
          reserveInputEgp: 0.28,
          shareOfRemainingBudget: 0.42,
          batchMaxOutputTokens: 4200,
          timeoutMs: 140_000,
          streamInitTimeoutMs: 65_000,
          retryDelaysMs: [2_500],
          options: subCallOptions,
        });
        partialB2 = { ...partialB2, mabhath3: res3.data.mabhath3 };
        activeModel = res3.usedModel;
        params.onSavePartialBatch2(partialB2);
      }

      if (!partialB2.mabhath4) {
        const res4 = await executeBatchWithModelFallback<{ mabhath4: RawMabhath }>({
          ai: params.ai,
          batchIndex: 2,
          contents: params.prompts.buildBatch2SubsetPrompt(params.batch1, [4], partialB2.mabhath3),
          systemInstruction: params.prompts.systemInstruction,
          responseSchema: BATCH_SINGLE_MABHATH4_SCHEMA,
          parseErrorMessage: `فشل توليد المبحث الرابع (${params.lang}).`,
          initialModel: activeModel,
          targetModel: params.targetModel,
          autoFallback: params.autoFallback,
          completedBatches: params.completedBatches,
          fallbackHistory: params.fallbackHistory,
          progressRange: [48, 58],
          stageLabel: 'الدفعة 2/3 (2/3): توليد المبحث الرابع',
          getSpentCostEgp: params.getSpentCostEgp,
          reserveInputEgp: 0.2,
          shareOfRemainingBudget: 0.52,
          batchMaxOutputTokens: 4200,
          timeoutMs: 140_000,
          streamInitTimeoutMs: 65_000,
          retryDelaysMs: [2_500],
          options: subCallOptions,
        });
        partialB2 = { ...partialB2, mabhath4: res4.data.mabhath4 };
        activeModel = res4.usedModel;
        params.onSavePartialBatch2(partialB2);
      }
    }
  }

  // Generate mabhath5 (Sub-batch 2B)
  if (!partialB2.mabhath5) {
    const res5 = await executeBatchWithModelFallback<{ mabhath5: RawMabhath }>({
      ai: params.ai,
      batchIndex: 2,
      contents: params.prompts.buildBatch2SubsetPrompt(params.batch1, [5], partialB2.mabhath4),
      systemInstruction: params.prompts.systemInstruction,
      responseSchema: BATCH_2B_RESPONSE_SCHEMA,
      parseErrorMessage: `فشل توليد المبحث الخامس (${params.lang}).`,
      initialModel: activeModel,
      targetModel: params.targetModel,
      autoFallback: params.autoFallback,
      completedBatches: params.completedBatches,
      fallbackHistory: params.fallbackHistory,
      progressRange: [58, 68],
      stageLabel: 'الدفعة 2/3 (ب): استكمال المبحث الخامس بربط سياقي',
      getSpentCostEgp: params.getSpentCostEgp,
      reserveInputEgp: 0.14,
      shareOfRemainingBudget: 0.68,
      batchMaxOutputTokens: 4400,
      timeoutMs: 140_000,
      streamInitTimeoutMs: 65_000,
      retryDelaysMs: [2_500],
      options: subCallOptions,
    });
    partialB2 = { ...partialB2, mabhath5: res5.data.mabhath5 };
    activeModel = res5.usedModel;
  }

  return {
    data: {
      mabhath3: partialB2.mabhath3!,
      mabhath4: partialB2.mabhath4!,
      mabhath5: partialB2.mabhath5!,
    },
    usedModel: activeModel,
  };
}

async function runChainedThreeBatchResearchPaper(
  ai: GoogleGenAI,
  rawInput: ResearchGenerationInput,
  spec: ResearchLanguageSpec,
  options?: GenerateResearchOptions
): Promise<GeneratedResearchPaper> {
  const lang = spec.code;
  const { promptInput, localizedSubject, promptTitle, teamDesc } = buildLanguagePromptInput(
    rawInput,
    lang,
    spec
  );

  const profile = createHumanStyleProfile(lang, promptInput.referenceCode);
  const styleGuide = buildHumanStyleGuide(lang, profile, spec.targetLanguageNative);
  const orderedAssignmentMap = buildOrderedSubQuestionStudentBlock(promptInput, lang);

  const prompts = buildChainedBatchPrompts({
    rawInput,
    promptInput,
    spec,
    localizedSubject,
    promptTitle,
    teamDesc,
    profile,
    styleGuide,
    orderedAssignmentMap,
  });

  const existingPartial =
    !options?.forceFreshGenerate && options?.partial?.__partial ? options.partial : undefined;
  const targetModel = sanitizeResearchAiModel(options?.model ?? existingPartial?.targetModel ?? settings.AI_MODEL);
  const autoFallback = options?.autoFallback ?? existingPartial?.autoFallback ?? false;

  let activeModel: ResearchAiModel = sanitizeResearchAiModel(
    options?.model ?? existingPartial?.activeModel ?? targetModel
  );
  const fallbackHistory = [...(existingPartial?.fallbackHistory || [])];
  let batch1 = existingPartial?.completedBatches?.batch1;
  let batch2 = existingPartial?.completedBatches?.batch2;
  let batch3 = existingPartial?.completedBatches?.batch3;
  let partialBatch2 = existingPartial?.partialBatch2;

  const getCompletedNums = (): number[] => {
    const out: number[] = [];
    if (batch1) out.push(1);
    if (batch2) out.push(2);
    if (batch3) out.push(3);
    return out;
  };

  const persistProgress = () => {
    options?.onPartialSave?.({
      __partial: true,
      targetModel,
      activeModel,
      autoFallback,
      completedBatches: {
        ...(batch1 ? { batch1 } : {}),
        ...(batch2 ? { batch2 } : {}),
        ...(batch3 ? { batch3 } : {}),
      },
      ...(partialBatch2 && !batch2 ? { partialBatch2 } : {}),
      fallbackHistory,
    });
  };

  const budgetState = { spentCostEgp: 0 };
  const trackedOptions: GenerateResearchOptions = {
    ...options,
    onUsageTelemetry: (usage) => {
      const pricing = getAiPricingSettings();
      const cost = calculateResearchAiCost({
        model: usage.modelName || activeModel,
        promptTokens: usage.promptTokenCount,
        outputTokens: usage.candidatesTokenCount,
        totalTokens: usage.totalTokenCount,
        usdToEgpRate: pricing.usdToEgpRate,
        flash38InputUsdPer1M: pricing.flash38InputUsdPer1M,
        flash38OutputUsdPer1M: pricing.flash38OutputUsdPer1M,
      });
      budgetState.spentCostEgp += cost.totalCostEgp;
      options?.onUsageTelemetry?.(usage);
    },
  };

  if (!batch1) {
    const res1 = await executeBatchWithModelFallback<Batch1RawResponse>({
      ai,
      batchIndex: 1,
      contents: prompts.buildBatch1Prompt(),
      systemInstruction: prompts.systemInstruction,
      responseSchema: BATCH_1_RESPONSE_SCHEMA,
      parseErrorMessage: `فشل توليد الدفعة الأولى (1/3) للبحث (${lang}).`,
      initialModel: activeModel,
      targetModel,
      autoFallback,
      completedBatches: getCompletedNums(),
      fallbackHistory,
      progressRange: [8, 34],
      stageLabel: 'الدفعة 1/3: البطاقة والمقدمة والمبحثين 1 و2',
      getSpentCostEgp: () => budgetState.spentCostEgp,
      reserveInputEgp: 0.25,
      shareOfRemainingBudget: 0.45,
      batchMaxOutputTokens: 9500,
      options: trackedOptions,
    });
    batch1 = res1.data;
    activeModel = res1.usedModel;
    persistProgress();
  } else {
    options?.onBatchProgress?.({
      currentBatch: 2,
      completedBatches: getCompletedNums(),
      currentModel: activeModel,
      targetModel,
      progressPercent: 35,
      elapsedSec: 0,
      receivedChars: 0,
      stage: 'استئناف التوليد: الدفعة 1/3 محفوظة مسبقاً — البدء من الدفعة 2/3...',
      autoFallback,
      fallbackHistory,
      updatedAt: new Date().toISOString(),
    });
  }

  if (!batch2) {
    const res2 = await executeBatch2WithSplitFallback({
      ai,
      lang,
      batch1,
      prompts,
      initialModel: activeModel,
      targetModel,
      autoFallback,
      completedBatches: getCompletedNums(),
      fallbackHistory,
      initialPartialBatch2: partialBatch2,
      onSavePartialBatch2: (savedPartialB2) => {
        partialBatch2 = savedPartialB2;
        persistProgress();
      },
      getSpentCostEgp: () => budgetState.spentCostEgp,
      addSpentCostEgp: (delta) => {
        budgetState.spentCostEgp += delta;
      },
      options,
    });
    batch2 = res2.data;
    partialBatch2 = undefined;
    activeModel = res2.usedModel;
    persistProgress();
  } else {
    options?.onBatchProgress?.({
      currentBatch: 3,
      completedBatches: getCompletedNums(),
      currentModel: activeModel,
      targetModel,
      progressPercent: 69,
      elapsedSec: 0,
      receivedChars: 0,
      stage: 'استئناف التوليد: الدفعتان 1 و2 محفوظتان — البدء من الدفعة 3/3...',
      autoFallback,
      fallbackHistory,
      updatedAt: new Date().toISOString(),
    });
  }

  if (!batch3) {
    const res3 = await executeBatchWithModelFallback<Batch3RawResponse>({
      ai,
      batchIndex: 3,
      contents: prompts.buildBatch3Prompt(batch1, batch2),
      systemInstruction: prompts.systemInstruction,
      responseSchema: BATCH_3_RESPONSE_SCHEMA,
      parseErrorMessage: `فشل توليد الدفعة الثالثة (3/3) للبحث (${lang}).`,
      initialModel: activeModel,
      targetModel,
      autoFallback,
      completedBatches: getCompletedNums(),
      fallbackHistory,
      progressRange: [70, 94],
      stageLabel: 'الدفعة 3/3: الاستبيان والتوصيات والخاتمة والمراجع',
      getSpentCostEgp: () => budgetState.spentCostEgp,
      reserveInputEgp: 0,
      shareOfRemainingBudget: 0.96,
      batchMaxOutputTokens: 7500,
      options: trackedOptions,
    });
    batch3 = res3.data;
    activeModel = res3.usedModel;
    persistProgress();
  }

  const combinedRaw: RawSingleResearchResponse = {
    ...batch1,
    ...batch2,
    ...batch3,
  };

  options?.onBatchProgress?.({
    currentBatch: 3,
    completedBatches: [1, 2, 3],
    currentModel: activeModel,
    targetModel,
    progressPercent: 95,
    elapsedSec: 0,
    receivedChars: 0,
    stage: 'دمج الدفعات الثلاث ومعايرة النصوص وإخراج ملف PDF...',
    autoFallback,
    fallbackHistory,
    updatedAt: new Date().toISOString(),
  });

  return finalizeGeneratedPaperWithTargetWordCount(
    ai,
    combinedRaw,
    rawInput,
    spec,
    {
      ...trackedOptions,
      model: activeModel,
    },
    budgetState
  );
}

export async function generateFullResearchPaper(
  input: ResearchGenerationInput,
  options?: GenerateResearchOptions
): Promise<GeneratedResearchPaper> {
  const ai = getAiClient();
  const spec = resolveResearchLanguageSpec(input.subject, input);
  return runChainedThreeBatchResearchPaper(ai, input, spec, options);
}

/**
 * التدقيق اللغوي عبر Gemini معطل لحصر استهلاك الـ API في وظيفتين فقط (الاقتراح وتوليد البحث).
 */
export async function proofreadPaperWithAi(
  _rawPaper: GeneratedResearchPaper,
  _input: ResearchGenerationInput
): Promise<GeneratedResearchPaper> {
  throw new Error(
    'التدقيق اللغوي التلقائي عبر Gemini معطل لحصر استهلاك الـ API في الاقتراح وتوليد البحث فقط.'
  );
}

export interface ReceiptAiInspectionResult {
  verdict: 'GREEN' | 'YELLOW' | 'RED' | 'PENDING';
  amountEgp: number | null;
  recipientMatch: boolean | null;
  transactionId: string | null;
  receiptDate: string | null;
  suspiciousSignals: string[];
  summaryAr: string;
}

export async function inspectPaymentReceiptWithAi(params: {
  fileBuffer: Buffer;
  mimeType: string;
  expectedAmountEgp: number;
  paymentMethod: 'VODAFONE_CASH' | 'INSTAPAY';
  expectedRecipientDigits: string;
  fastMode?: boolean;
  maxTimeoutMs?: number;
}): Promise<ReceiptAiInspectionResult> {
  const cleanExpectedDigits = params.expectedRecipientDigits.replace(/\D/g, '');
  const cleanMime =
    params.mimeType && (params.mimeType.startsWith('image/') || params.mimeType === 'application/pdf')
      ? params.mimeType
      : 'image/jpeg';

  try {
    const ai = getAiClient();
    const allCandidateModels = Array.from(
      new Set([settings.AI_MODEL, ...FALLBACK_MODELS].filter(Boolean))
    );
    const candidateModels = params.fastMode
      ? allCandidateModels.slice(0, 1)
      : allCandidateModels;
    const perModelTimeoutMs =
      params.maxTimeoutMs && params.maxTimeoutMs > 0
        ? params.maxTimeoutMs
        : params.fastMode
          ? 7_500
          : 35_000;

    const methodLabel =
      params.paymentMethod === 'VODAFONE_CASH' ? 'فودافون كاش (Vodafone Cash)' : 'إنستا باي (InstaPay)';

    const promptText = `افحص إيصال الدفع المرفق بدقة شديدة واستخرج بيانات التحويل.
البيانات المتوقعة من النظام:
- وسيلة الدفع المختارة: ${methodLabel}
- المبلغ المطلوب بالضبط: ${params.expectedAmountEgp} جنيه مصري
- رقم/محفظة الاستلام الصحيحة: ${cleanExpectedDigits}

المطلوب في JSON:
1. amountEgp: المبلغ المكتوب في الإيصال بالأرقام (أو null إذا غير ظاهر).
2. recipientFound: رقم المحفظة أو الحساب المستلم الظاهر في الإيصال (أو null).
3. recipientMatch: true إذا كان الرقم المستلم يحتوي/يطابق الرقم ${cleanExpectedDigits}، أو false إذا ظهر رقم مختلف، أو null إذا غير مقروء.
4. transactionId: رقم العملية أو الرقم المرجعي الفريد الظاهر في الإيصال (Reference / Transaction ID / Operation ID) بدقة كما هو (أو null).
5. receiptDate: تاريخ/وقت التحويل الظاهر في الإيصال (أو null).
6. isEditedOrFake: true فقط إذا كانت هناك علامات واضحة على التلاعب أو التزوير (تغيير خط الأرقام، قص ولصق واضح، صورة غير إيصال دفع إطلاقاً)، وإلا false.
7. suspiciousSignals: مصفوفة نصية عربية لأي ملاحظات مريبة أو اختلافات (مثلاً: نقص المبلغ، اختلاف الرقم المستلم، صورة غير واضحة).
8. summaryAr: ملخص عربي قصير (جملة واحدة واضحة) لمسؤول المراجعة يوضح المبلغ ورقم العملية وحالة المطابقة.`;

    const receiptSchema: Record<string, unknown> = {
      type: Type.OBJECT,
      properties: {
        amountEgp: { type: Type.NUMBER, nullable: true },
        recipientFound: { type: Type.STRING, nullable: true },
        recipientMatch: { type: Type.BOOLEAN, nullable: true },
        transactionId: { type: Type.STRING, nullable: true },
        receiptDate: { type: Type.STRING, nullable: true },
        isEditedOrFake: { type: Type.BOOLEAN },
        suspiciousSignals: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        summaryAr: { type: Type.STRING },
      },
      required: ['isEditedOrFake', 'suspiciousSignals', 'summaryAr'],
    };

    let parsed: {
      amountEgp?: number | null;
      recipientFound?: string | null;
      recipientMatch?: boolean | null;
      transactionId?: string | null;
      receiptDate?: string | null;
      isEditedOrFake?: boolean;
      suspiciousSignals?: string[];
      summaryAr?: string;
    } | null = null;

    for (const modelName of candidateModels) {
      try {
        const response = await raceWithTimeout(
          ai.models.generateContent({
            model: modelName,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType: cleanMime,
                      data: params.fileBuffer.toString('base64'),
                    },
                  },
                  { text: promptText },
                ],
              },
            ],
            config: {
              responseMimeType: 'application/json',
              responseSchema: receiptSchema,
              maxOutputTokens: 1024,
              temperature: 0.1,
            },
          }),
          perModelTimeoutMs,
          `inspectReceipt:${modelName}`
        );
        const text = typeof response?.text === 'string' ? response.text : '';
        if (text.trim()) {
          parsed = parseJsonSafely(text, 'تعذر تحليل قراءة الإيصال.');
          break;
        }
      } catch {
        // try next fallback model
      }
    }

    if (!parsed) {
      if (params.fastMode) {
        return {
          verdict: 'PENDING',
          amountEgp: null,
          recipientMatch: null,
          transactionId: null,
          receiptDate: null,
          suspiciousSignals: [],
          summaryAr: 'جاري الفحص الآلي للإيصال في الخلفية...',
        };
      }
      return {
        verdict: 'YELLOW',
        amountEgp: null,
        recipientMatch: null,
        transactionId: null,
        receiptDate: null,
        suspiciousSignals: ['تعذر الفحص الآلي للوصل حالياً — يرجى المراجعة اليدوية.'],
        summaryAr: 'تعذر الفحص الآلي السريع للوصل، يُرجى مراجعة الصورة يدوياً.',
      };
    }

    const parsedAmount =
      typeof parsed.amountEgp === 'number' && Number.isFinite(parsed.amountEgp)
        ? Math.round(parsed.amountEgp * 100) / 100
        : null;
    const recipientFoundDigits = String(parsed.recipientFound || '').replace(/\D/g, '');
    const explicitRecipientMatch =
      recipientFoundDigits && cleanExpectedDigits
        ? recipientFoundDigits.includes(cleanExpectedDigits) ||
          cleanExpectedDigits.includes(recipientFoundDigits)
        : parsed.recipientMatch ?? null;

    const cleanTxId =
      typeof parsed.transactionId === 'string'
        ? parsed.transactionId.trim().slice(0, 120) || null
        : null;
    const cleanDate =
      typeof parsed.receiptDate === 'string'
        ? parsed.receiptDate.trim().slice(0, 100) || null
        : null;

    const signals = Array.isArray(parsed.suspiciousSignals)
      ? parsed.suspiciousSignals.map((s) => String(s || '').trim()).filter(Boolean)
      : [];

    if (parsedAmount !== null && parsedAmount < params.expectedAmountEgp - 2) {
      signals.push(
        `المبلغ الظاهر (${parsedAmount} ج.م) أقل من المطلوب (${params.expectedAmountEgp} ج.م).`
      );
    }
    if (explicitRecipientMatch === false) {
      signals.push('رقم المحفظة/الحساب المستلم في الإيصال لا يطابق حساب المنصة.');
    }

    let verdict: 'GREEN' | 'YELLOW' | 'RED' = 'YELLOW';
    if (
      parsed.isEditedOrFake ||
      explicitRecipientMatch === false ||
      (parsedAmount !== null && parsedAmount < params.expectedAmountEgp * 0.85)
    ) {
      verdict = 'RED';
    } else if (
      parsedAmount !== null &&
      parsedAmount >= params.expectedAmountEgp - 2 &&
      explicitRecipientMatch === true &&
      signals.length === 0
    ) {
      verdict = 'GREEN';
    }

    const defaultSummary =
      verdict === 'GREEN'
        ? `تم رصد تحويل مطابق بقيمة ${parsedAmount} ج.م إلى ${cleanExpectedDigits}${cleanTxId ? ` (مرجع: ${cleanTxId})` : ''}.`
        : verdict === 'RED'
          ? signals[0] || 'الإيصال غير مطابق أو يحتوي على بيانات مريبة.'
          : signals[0] || 'يحتاج مراجعة بصرية للتأكد من المبلغ أو رقم العملية.';

    return {
      verdict,
      amountEgp: parsedAmount,
      recipientMatch: explicitRecipientMatch,
      transactionId: cleanTxId,
      receiptDate: cleanDate,
      suspiciousSignals: Array.from(new Set(signals)).slice(0, 6),
      summaryAr: String(parsed.summaryAr || '').trim() || defaultSummary,
    };
  } catch {
    return {
      verdict: 'YELLOW',
      amountEgp: null,
      recipientMatch: null,
      transactionId: null,
      receiptDate: null,
      suspiciousSignals: ['تعذر الاتصال بخدمة الفحص الآلي — يرجى المراجعة البصرية.'],
      summaryAr: 'تم استلام الإيصال بنجاح، وتتم مراجعته يدوياً.',
    };
  }
}

function decodeXmlEntities(xml: string): string {
  return xml
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    });
}

function extractXmlFromDocxZip(buffer: Buffer): string | null {
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (
      buffer[offset] !== 0x50 ||
      buffer[offset + 1] !== 0x4b ||
      buffer[offset + 2] !== 0x03 ||
      buffer[offset + 3] !== 0x04
    ) {
      break;
    }
    const compressionMethod = buffer.readUInt16LE(offset + 8);
    let compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    if (nameStart + fileNameLen > buffer.length || dataStart > buffer.length) {
      break;
    }
    const entryName = buffer.subarray(nameStart, nameStart + fileNameLen).toString('utf8');

    // Handle data descriptor if compressedSize === 0 by scanning for next local header
    if (compressedSize === 0 && compressionMethod === 8) {
      const nextSig = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), dataStart);
      if (nextSig > dataStart) {
        compressedSize = nextSig - dataStart;
      } else {
        const centralSig = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), dataStart);
        if (centralSig > dataStart) {
          compressedSize = centralSig - dataStart;
        }
      }
    }

    const dataEnd = dataStart + compressedSize;
    if (entryName === 'word/document.xml' && dataEnd <= buffer.length) {
      const payload = buffer.subarray(dataStart, dataEnd);
      if (compressionMethod === 0) {
        return payload.toString('utf8');
      }
      if (compressionMethod === 8) {
        return zlib.inflateRawSync(payload).toString('utf8');
      }
      return null;
    }

    if (compressedSize === 0) {
      break;
    }
    offset = dataEnd;
  }
  return null;
}

export async function extractTextFromUploadedDocument(
  buffer: Buffer,
  originalName: string,
  mimeType: string
): Promise<string> {
  const ext = path.extname(originalName || '').toLowerCase();
  const normalizedMime = (mimeType || '').toLowerCase().trim();

  if (ext === '.doc' && !originalName.toLowerCase().endsWith('.docx')) {
    throw new Error('صيغة .doc القديمة غير مدعومة، يرجى حفظ الملف بصيغة .docx أو .pdf أو .txt وإعادة رفعه.');
  }

  if (ext === '.txt' || normalizedMime === 'text/plain') {
    const text = buffer.toString('utf8').replace(/\u0000/g, '').trim();
    if (text.length < 40) {
      throw new Error('الملف النصي فارغ أو قصير جداً.');
    }
    return text.slice(0, 26_000);
  }

  if (
    ext === '.docx' ||
    normalizedMime ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (
      buffer.length < 30 ||
      buffer[0] !== 0x50 ||
      buffer[1] !== 0x4b ||
      buffer[2] !== 0x03 ||
      buffer[3] !== 0x04
    ) {
      throw new Error('ملف Word المرفوع غير صالح أو ليس بصيغة DOCX حديثة.');
    }
    const xml = extractXmlFromDocxZip(buffer);
    if (!xml) {
      throw new Error('تعذر قراءة محتوى ملف DOCX. تأكد من سلامة الملف أو احفظه كملف PDF.');
    }
    const extracted = decodeXmlEntities(
      xml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<w:br[^>]*\/>/g, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (extracted.length < 40) {
      throw new Error('لم يتم العثور على نص مقروء كافٍ داخل ملف Word.');
    }
    return extracted.slice(0, 26_000);
  }

  // PDF extraction via Gemini Flash
  const headerSlice = buffer.subarray(0, 32).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new Error('الملف المرفوع ليس ملف PDF أو DOCX أو TXT صالحاً.');
  }

  const ai = getAiClient();
  const candidateModels = Array.from(
    new Set([settings.AI_MODEL, ...FALLBACK_MODELS].filter(Boolean))
  );

  for (const modelName of candidateModels) {
    try {
      const response = await raceWithTimeout(
        ai.models.generateContent({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: buffer.toString('base64'),
                  },
                },
                {
                  text: 'استخرج النص الكامل لهذا البحث الأكاديمي بدقة وبنفس لغته الأصلية (العنوان، المقدمة، المباحث والمحاور، النتائج، التوصيات، والمراجع) كنص منظم وواضح دون أي مقدمات إضافية.',
                },
              ],
            },
          ],
          config: {
            maxOutputTokens: 8192,
            temperature: 0.1,
          },
        }),
        70_000,
        `extractPdf:${modelName}`
      );
      const extracted = typeof response?.text === 'string' ? response.text.trim() : '';
      if (extracted.length >= 40) {
        return extracted.slice(0, 26_000);
      }
    } catch {
      // try fallback
    }
  }

  throw new Error('تعذر استخراج النص من ملف PDF المرفوع. يرجى التأكد من أن الملف غير محمي أو رفعه بصيغة DOCX.');
}

export function buildSourceSummaryFromPaper(paper: GeneratedResearchPaper): string {
  const parts: string[] = [];
  if (paper.ministryMeta?.mainResearchQuestion) {
    parts.push(`السؤال الرئيسي: ${paper.ministryMeta.mainResearchQuestion}`);
  }
  if (paper.introduction) {
    parts.push(`المقدمة: ${paper.introduction.paragraphs.join(' ')}`);
    if (paper.introduction.objectives?.length) {
      parts.push(`الأهداف: ${paper.introduction.objectives.join(' | ')}`);
    }
  }
  for (const m of paper.mabāhith || []) {
    const subSummary = (m.subsections || [])
      .map((s) => `${s.heading}: ${s.paragraphs.slice(0, 2).join(' ')}`)
      .join('\n');
    parts.push(`المبحث ${m.questionNumber} (${m.mabhathTitle}):\n${subSummary}\nالخلاصة: ${m.keyTakeaway}`);
  }
  if (paper.conclusion) {
    parts.push(`النتائج الرئيسية: ${paper.conclusion.keyFindings.join(' | ')}`);
    parts.push(`التوصيات: ${paper.conclusion.recommendations.join(' | ')}`);
  }
  if (paper.references?.length) {
    parts.push(`المراجع: ${paper.references.map((r) => r.title).join(' | ')}`);
  }
  return parts.join('\n\n').slice(0, 24_000);
}

export interface PptxSlideContent {
  slideNumber: number;
  kind: 'cover' | 'intro' | 'content' | 'findings' | 'conclusion';
  title: string;
  subtitle?: string;
  bullets: string[];
  highlightBox?: string;
  speakerNotes?: string;
}

export interface PptxDeckData {
  deckTitle: string;
  subjectLabel: string;
  language: ResearchLanguage;
  slides: PptxSlideContent[];
}

export async function generatePptxDeckStructureWithAi(params: {
  subject: string;
  title: string;
  slideCount: number;
  studentName: string;
  schoolName?: string | null;
  studySystem?: 'ARABIC' | 'LANGUAGES' | string | null;
  trackLabel?: string | null;
  sourceText: string;
}): Promise<PptxDeckData> {
  const safeSlideCount = Math.min(15, Math.max(11, Math.round(params.slideCount || 12)));
  // قاعدة التنفيذ الحاسمة: تحديد لغة العرض برمجياً من المادة ومسار الدراسة فقط دون التخمين من العنوان أو النص
  const spec = resolveResearchLanguageSpec(params.subject, {
    studySystem: params.studySystem,
    trackLabel: params.trackLabel,
    schoolName: params.schoolName,
  });
  const lang = spec.code;
  const localizedSubj = getLocalizedSubjectLabel(params.subject, lang);
  const isLtr = lang !== 'AR';
  const ai = getAiClient();

  const schema: Record<string, unknown> = {
    type: Type.OBJECT,
    properties: {
      deckTitle: { type: Type.STRING },
      slides: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            slideNumber: { type: Type.INTEGER },
            kind: {
              type: Type.STRING,
              enum: ['cover', 'intro', 'content', 'findings', 'conclusion'],
            },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            bullets: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            highlightBox: { type: Type.STRING },
            speakerNotes: { type: Type.STRING },
          },
          required: ['slideNumber', 'kind', 'title', 'bullets'],
        },
      },
    },
    required: ['deckTitle', 'slides'],
  };

  const explicitTargetLangDesc =
    lang === 'AR'
      ? 'Modern Standard Arabic (100% Arabic — ZERO English/Latin words)'
      : `${spec.targetLanguageNameEn} (${spec.targetLanguageNative}) — 100% ${spec.targetLanguageNative} with ZERO Arabic words or characters`;

  const prompt = isLtr
    ? `MANDATORY OUTPUT LANGUAGE LOCK (DO NOT GUESS FROM TITLE OR UI):
- Required Language: ${explicitTargetLangDesc}.
- If the uploaded source or title contains Arabic or another language, translate/adapt all presentation content cleanly into ${spec.targetLanguageNameEn} (${spec.targetLanguageNative}).

Create an academic PowerPoint presentation of EXACTLY ${safeSlideCount} slides based on the research below.
Subject: ${localizedSubj}
Research Title: ${params.title}
Student Name: ${sanitizePersonNameForLang(params.studentName, lang)}
School: ${sanitizeResearchTextForLang(params.schoolName || '', lang) || 'Baccalaureate Secondary School'}

Slide structure (EXACTLY ${safeSlideCount} slides — ALL written 100% in ${spec.targetLanguageNative}):
- Slide 1 (kind: "cover"): Presentation title, subject (${localizedSubj}), student name, school, and 2–3 concise overview lines.
- Slide 2 (kind: "intro"): Introduction, main problem/question, and key objectives.
- Slides 3 to ${safeSlideCount - 2} (kind: "content"): Cover every core section/axis from the research text clearly and sequentially. Each slide MUST have 3 to 5 crisp, readable bullet points (10–18 words each, NEVER walls of text) plus a short "highlightBox" key insight.
- Slide ${safeSlideCount - 1} (kind: "findings"): Key research findings & practical recommendations.
- Slide ${safeSlideCount} (kind: "conclusion"): Final synthesis, sources/references summary, and closing slide.

Research Source Content:
${params.sourceText.slice(0, 18_000)}`
    : `قاعدة تحديد اللغة الإلزامية (يُمنع تخمين اللغة من العنوان أو النص المرفوع):
- اللغة الإلزامية المطلوبة للعرض بالكامل: اللغة العربية الفصحى السليمة 100% دون أي كلمات إنجليزية (حتى لو تضمن العنوان أو النص كلمات أجنبية، عرّبها بالكامل).

صمم عرضاً تقديمياً أكاديمياً (باوربوينت) احترافياً من **${safeSlideCount} شريحة بالضبط** باللغة العربية الفصحى السليمة استناداً إلى نص البحث التالي.
المادة: ${localizedSubj}
عنوان البحث: ${params.title}
اسم الطالب/الفريق: ${params.studentName}
المدرسة: ${params.schoolName || 'المرحلة الثانوية — نظام البكالوريا المصرية'}

هيكل الشرائح المطلوب (**${safeSlideCount} شريحة بالضبط**):
- الشريحة 1 (kind: "cover"): شريحة الغلاف الرسمية (العنوان، المادة، الطالب، المدرسة، وملخص تعريفي قصير في نقطتين).
- الشريحة 2 (kind: "intro"): المقدمة، السؤال الرئيسي/إشكالية البحث، وأهداف المشروع.
- الشرائح من 3 إلى ${safeSlideCount - 2} (kind: "content"): تلخص مباحث ومحاور البحث بالتسلسل، بحيث تحتوي كل شريحة على **3 إلى 5 نقاط مركزة وواضحة** (10–18 كلمة للنقطة — بدون فقرات طويلة مزدحمة) + خانة highlightBox تتضمن فكرة محورية أو خلاصة مركزة.
- الشريحة ${safeSlideCount - 1} (kind: "findings"): أبرز النتائج الميدانية والتوصيات العملية.
- الشريحة ${safeSlideCount} (kind: "conclusion"): الخاتمة النهائية وأهم المراجع والمصادر.

محتوى البحث المصدري:
${params.sourceText.slice(0, 18_000)}`;

  const systemInstruction = isLtr
    ? `MANDATORY OUTPUT LANGUAGE: 100% ${spec.targetLanguageNameEn} (${spec.targetLanguageNative}), ZERO Arabic words, NEVER guess language from title. You are an expert academic presentation designer. Output valid JSON containing EXACTLY ${safeSlideCount} well-balanced, readable slides written 100% in ${spec.targetLanguageNative}.\n${buildStrictForeignGrammarRules(spec)}`
    : `قاعدة اللغة الإلزامية: 100% اللغة العربية الفصحى السليمة فقط (يُمنع الإنجليزي تماماً ولا تُخمّن اللغة من العنوان). أنت مصمم عروض تقديمية أكاديمية محترف. أخرج JSON سليماً يحتوي على ${safeSlideCount} شريحة بالضبط بلغة عربية فصحى سليمة ومنظمة دون حشو أو إطالة مملة في الشريحة الواحدة.\n${STRICT_SPELLING_GRAMMAR_SYSTEM_RULES}`;

  const raw = await generateParsedJsonWithResilience<{
    deckTitle?: string;
    slides?: PptxSlideContent[];
  }>(ai, {
    contents: prompt,
    systemInstruction,
    responseSchema: schema,
    maxOutputTokens: 16384,
    timeoutMs: 150_000,
    temperature: 0.25,
    parseErrorMessage: 'تعذر توليد هيكل شرائح الباوربوينت بالذكاء الاصطناعي.',
  });

  const normalizedSlides: PptxSlideContent[] = Array.isArray(raw.slides)
    ? raw.slides
        .filter((s) => s && typeof s.title === 'string' && s.title.trim())
        .map((s, idx) => ({
          slideNumber: idx + 1,
          kind:
            idx === 0
              ? 'cover'
              : idx === 1
                ? 'intro'
                : idx === safeSlideCount - 2
                  ? 'findings'
                  : idx === safeSlideCount - 1
                    ? 'conclusion'
                    : s.kind || 'content',
          title: String(s.title).trim().slice(0, 120),
          subtitle: typeof s.subtitle === 'string' ? s.subtitle.trim().slice(0, 140) : undefined,
          bullets: Array.isArray(s.bullets)
            ? s.bullets
                .map((b) => String(b || '').trim().slice(0, 220))
                .filter(Boolean)
                .slice(0, 6)
            : [],
          highlightBox:
            typeof s.highlightBox === 'string'
              ? s.highlightBox.trim().slice(0, 220) || undefined
              : undefined,
          speakerNotes:
            typeof s.speakerNotes === 'string'
              ? s.speakerNotes.trim().slice(0, 400) || undefined
              : undefined,
        }))
    : [];

  while (normalizedSlides.length < safeSlideCount) {
    const nextIdx = normalizedSlides.length + 1;
    const isLast = nextIdx === safeSlideCount;
    const fallbackLabels: Record<
      ResearchLanguage,
      {
        conclusionTitle: string;
        dimTitle: string;
        lastB1: string;
        lastB2: string;
        dimB1: string;
        dimB2: string;
        emptyFallback: string;
      }
    > = {
      AR: {
        conclusionTitle: 'الخاتمة والمراجع العلمية',
        dimTitle: `محور تحليلي إضافي (${nextIdx - 1})`,
        lastB1: `خلاصة النتائج الرئيسية لموضوع «${params.title}».`,
        lastB2: `الكتاب المدرسي لمادة ${localizedSubj} وبنك المعرفة المصري.`,
        dimB1: `تحليل العلاقة بين «${params.title}» ومحاور مقرر ${localizedSubj}.`,
        dimB2: 'أمثلة تطبيقية ومؤشرات تفسيرية داعمة لفرضيات البحث.',
        emptyFallback: 'النقاط المحورية المرتبطة بهذا المحور البحثي.',
      },
      EN: {
        conclusionTitle: 'Conclusion & References',
        dimTitle: `Key Research Dimension ${nextIdx - 1}`,
        lastB1: `Synthesis of core insights on ${params.title}.`,
        lastB2: `Egyptian Baccalaureate ${localizedSubj} Curriculum & EKB Sources.`,
        dimB1: `Analytical perspective connecting ${params.title} with ${localizedSubj}.`,
        dimB2: 'Applied examples and critical interpretation of findings.',
        emptyFallback: `Core concepts related to section ${nextIdx}.`,
      },
      FR: {
        conclusionTitle: 'Conclusion et références',
        dimTitle: `Axe d'analyse ${nextIdx - 1}`,
        lastB1: `Synthèse des principaux résultats sur « ${params.title} ».`,
        lastB2: `Programme du 2e Baccalauréat (${localizedSubj}) et ressources EKB.`,
        dimB1: `Analyse des liens entre « ${params.title} » et ${localizedSubj}.`,
        dimB2: 'Exemples concrets et interprétation critique des données.',
        emptyFallback: `Points clés associés à l'axe ${nextIdx}.`,
      },
      DE: {
        conclusionTitle: 'Fazit und Quellenverzeichnis',
        dimTitle: `Analyse-Aspekt ${nextIdx - 1}`,
        lastB1: `Zusammenfassung der Kernergebnisse zu „${params.title}“.`,
        lastB2: `Lehrplan ${localizedSubj} (2. Baccalauréat) und EKB-Quellen.`,
        dimB1: `Analytischer Zusammenhang zwischen „${params.title}“ und ${localizedSubj}.`,
        dimB2: 'Praxisnahe Beispiele und fundierte Auswertung der Befunde.',
        emptyFallback: `Kernaussagen zum Abschnitt ${nextIdx}.`,
      },
      IT: {
        conclusionTitle: 'Conclusione e fonti bibliografiche',
        dimTitle: `Asse di analisi ${nextIdx - 1}`,
        lastB1: `Sintesi dei principali risultati su «${params.title}».`,
        lastB2: `Programma di ${localizedSubj} (2° Baccalaureato) e risorse EKB.`,
        dimB1: `Analisi del rapporto tra «${params.title}» e ${localizedSubj}.`,
        dimB2: 'Esempi applicativi e interpretazione critica dei risultati.',
        emptyFallback: `Punti chiave relativi alla sezione ${nextIdx}.`,
      },
      ES: {
        conclusionTitle: 'Conclusión y referencias',
        dimTitle: `Eje de análisis ${nextIdx - 1}`,
        lastB1: `Síntesis de los resultados clave sobre «${params.title}».`,
        lastB2: `Currículo de ${localizedSubj} (2.º Bachillerato) y fuentes EKB.`,
        dimB1: `Análisis de la relación entre «${params.title}» y ${localizedSubj}.`,
        dimB2: 'Ejemplos aplicados e interpretación crítica de los hallazgos.',
        emptyFallback: `Ideas clave relacionadas con la sección ${nextIdx}.`,
      },
      ZH: {
        conclusionTitle: '结论与参考文献',
        dimTitle: `核心研究维度 ${nextIdx - 1}`,
        lastB1: `关于“${params.title}”核心研究成果的总结。`,
        lastB2: `高中二年级“${localizedSubj}”课程大纲与埃及知识库 (EKB) 资源。`,
        dimB1: `深入分析“${params.title}”与“${localizedSubj}”课程的内在联系。`,
        dimB2: '结合校园实例与调研数据的批判性解读。',
        emptyFallback: `第 ${nextIdx} 专题核心要点。`,
      },
      FOREIGN: {
        conclusionTitle: `${localizedSubj} — Conclusion & References`,
        dimTitle: `${localizedSubj} — Section ${nextIdx - 1}`,
        lastB1: `${params.title} (${localizedSubj})`,
        lastB2: `Egyptian Knowledge Bank (EKB) — ${localizedSubj}`,
        dimB1: `${params.title} — ${localizedSubj}`,
        dimB2: `${localizedSubj} (${spec.targetLanguageNative})`,
        emptyFallback: `${localizedSubj} — ${nextIdx}`,
      },
    };
    const fb = fallbackLabels[lang];
    normalizedSlides.push({
      slideNumber: nextIdx,
      kind: isLast ? 'conclusion' : 'content',
      title: isLast ? fb.conclusionTitle : fb.dimTitle,
      bullets: isLast ? [fb.lastB1, fb.lastB2] : [fb.dimB1, fb.dimB2],
    });
  }

  const finalSlides = normalizedSlides.slice(0, safeSlideCount).map((s, idx) => ({
    ...s,
    slideNumber: idx + 1,
    kind:
      idx === 0
        ? ('cover' as const)
        : idx === 1
          ? ('intro' as const)
          : idx === safeSlideCount - 2
            ? ('findings' as const)
            : idx === safeSlideCount - 1
              ? ('conclusion' as const)
              : ('content' as const),
    bullets:
      s.bullets.length > 0
        ? s.bullets
        : [
            lang === 'AR'
              ? `النقاط المحورية المرتبطة بمحور: ${s.title}`
              : s.title,
          ],
  }));

  return {
    deckTitle: String(raw.deckTitle || params.title).trim().slice(0, 140),
    subjectLabel: localizedSubj,
    language: lang,
    slides: finalSlides,
  };
}

