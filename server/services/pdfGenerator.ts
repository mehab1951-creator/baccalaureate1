import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chromiumPack, { inflate, setupLambdaEnvironment } from '@sparticuz/chromium-min';
import puppeteer from 'puppeteer-core';
import { settings } from '../../config/settings.ts';
import type { FormFillMode, ParticipantRecord } from '../db.ts';
import {
  computeFullPaperWordCount,
  getLocalizedSubjectLabel,
  getNormalizedResearchParticipants,
  isDisallowedPlaceholderName,
  isEmptyOrNoSubQuestion,
  preserveLiteralUserText,
  resolveQuestionOwnerNames,
  resolveResearchLanguageSpec,
  resolveSafeSchoolForProse,
  sanitizeResearchTextForLang,
  stripLeadingSubsectionPrefix,
  upgradePaperToMinistryStandards,
  type GeneratedResearchPaper,
  type ResearchLanguage,
  type ResearchLanguageSpec,
} from './aiResearch.ts';

function hasArabicScript(value: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(
    String(value || '')
  );
}

export interface PdfRenderInput {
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
  formFillMode?: FormFillMode;
  participants: ParticipantRecord[];
  questions: string[];
  paper: GeneratedResearchPaper;
  createdAt?: string;
  targetPagesOverride?: {
    minPages: number;
    maxPages: number;
  };
}

export interface PdfRenderResult {
  pdfFilename: string;
  pageCount: number;
  wordCount: number;
  paper: GeneratedResearchPaper;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function truncateHeaderTitle(title: string, maxChars = 64): string {
  const clean = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(0, maxChars);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[\s,;:،؛.\-–—]+$/, '')}…`;
}

function escapeCssString(value: unknown): string {
  return String(value ?? '')
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replace(/\r?\n/g, ' ');
}

function findChromiumExecutable(): string | undefined {
  if (
    process.env.PLAYWRIGHT_EXECUTABLE_PATH &&
    fs.existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)
  ) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }

  const msPlaywrightDir = '/ms-playwright';
  if (fs.existsSync(msPlaywrightDir)) {
    const entries = fs.readdirSync(msPlaywrightDir);
    for (const entry of entries) {
      if (entry.startsWith('chromium_headless_shell')) {
        const candidate = path.join(
          msPlaywrightDir,
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell'
        );
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
      if (entry.startsWith('chromium-')) {
        const candidate = path.join(
          msPlaywrightDir,
          entry,
          'chrome-linux',
          'chrome'
        );
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  const systemCandidates = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ];
  for (const candidate of systemCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function loadFontDataUri(
  bundledFilename: string,
  systemFallbackPath: string
): string | null {
  const bundledPath = path.resolve(process.cwd(), 'server', 'fonts', bundledFilename);
  const resolved = fs.existsSync(bundledPath)
    ? bundledPath
    : fs.existsSync(systemFallbackPath)
      ? systemFallbackPath
      : null;

  if (!resolved) {
    return null;
  }
  const buffer = fs.readFileSync(resolved);
  return `data:font/ttf;base64,${buffer.toString('base64')}`;
}

let cachedFontFaceCss: string | null = null;

function buildFontFaceCss(): string {
  if (cachedFontFaceCss !== null) {
    return cachedFontFaceCss;
  }
  const naskhRegular = loadFontDataUri(
    'NotoNaskhArabic-Regular.ttf',
    '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf'
  );
  const naskhBold = loadFontDataUri(
    'NotoNaskhArabic-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Bold.ttf'
  );
  const kufiRegular = loadFontDataUri(
    'NotoKufiArabic-Regular.ttf',
    '/usr/share/fonts/truetype/noto/NotoKufiArabic-Regular.ttf'
  );
  const kufiBold = loadFontDataUri(
    'NotoKufiArabic-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoKufiArabic-Bold.ttf'
  );
  const dejavuSans = loadFontDataUri(
    'DejaVuSans.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
  );
  const dejavuSansBold = loadFontDataUri(
    'DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
  );

  const rules: string[] = [];
  if (naskhRegular) {
    rules.push(`
      @font-face {
        font-family: 'BkNaskh';
        src: url('${naskhRegular}') format('truetype');
        font-weight: 400;
        font-style: normal;
      }
    `);
  }
  if (naskhBold) {
    rules.push(`
      @font-face {
        font-family: 'BkNaskh';
        src: url('${naskhBold}') format('truetype');
        font-weight: 700;
        font-style: normal;
      }
    `);
  }
  if (kufiRegular) {
    rules.push(`
      @font-face {
        font-family: 'BkKufi';
        src: url('${kufiRegular}') format('truetype');
        font-weight: 400;
        font-style: normal;
      }
    `);
  }
  if (kufiBold) {
    rules.push(`
      @font-face {
        font-family: 'BkKufi';
        src: url('${kufiBold}') format('truetype');
        font-weight: 700;
        font-style: normal;
      }
    `);
  }
  if (dejavuSans) {
    rules.push(`
      @font-face {
        font-family: 'BkLatin';
        src: url('${dejavuSans}') format('truetype');
        font-weight: 400;
        font-style: normal;
      }
    `);
  }
  if (dejavuSansBold) {
    rules.push(`
      @font-face {
        font-family: 'BkLatin';
        src: url('${dejavuSansBold}') format('truetype');
        font-weight: 700;
        font-style: normal;
      }
    `);
  }
  cachedFontFaceCss = rules.join('\n');
  return cachedFontFaceCss;
}

function countPdfPagesFromBuffer(pdfBuffer: Buffer): number {
  const text = pdfBuffer.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b/g);
  return matches ? matches.length : 0;
}

function extractDestPageMapFromPdf(pdfBuffer: Buffer): Record<string, number> {
  const text = pdfBuffer.toString('latin1');
  const objMap = new Map<number, string>();
  const objRegex = /(\d+)\s+0\s+obj\b([\s\S]*?)\bendobj\b/g;
  let match: RegExpExecArray | null;
  while ((match = objRegex.exec(text)) !== null) {
    objMap.set(Number(match[1]), match[2]);
  }

  let catalogBody = '';
  for (const body of objMap.values()) {
    if (/\/Type\s*\/Catalog\b/.test(body)) {
      catalogBody = body;
      break;
    }
  }
  if (!catalogBody) return {};

  const rootPagesRef = catalogBody.match(/\/Pages\s+(\d+)\s+0\s+R/);
  if (!rootPagesRef) return {};

  const leafPageIds: number[] = [];
  const walkPagesTree = (objId: number) => {
    const body = objMap.get(objId);
    if (!body) return;
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const kidsMatch = body.match(/\/Kids\s*\[([\s\S]*?)\]/);
      if (!kidsMatch) return;
      for (const kidRef of kidsMatch[1].matchAll(/(\d+)\s+0\s+R/g)) {
        walkPagesTree(Number(kidRef[1]));
      }
      return;
    }
    leafPageIds.push(objId);
  };
  walkPagesTree(Number(rootPagesRef[1]));

  const pageObjIdToNum = new Map<number, number>();
  leafPageIds.forEach((id, idx) => {
    pageObjIdToNum.set(id, idx + 1);
  });

  let destsText = '';
  const destsRefMatch = catalogBody.match(/\/Dests\s+(\d+)\s+0\s+R/);
  if (destsRefMatch) {
    destsText = objMap.get(Number(destsRefMatch[1])) || '';
  } else {
    const inlineDestsMatch = catalogBody.match(/\/Dests\s*<<([\s\S]*?)>>/);
    if (inlineDestsMatch) {
      destsText = inlineDestsMatch[1];
    }
  }
  if (!destsText) return {};

  const result: Record<string, number> = {};
  for (const destMatch of destsText.matchAll(/\/([A-Za-z0-9_-]+)\s*\[\s*(\d+)\s+0\s+R\b/g)) {
    const destName = destMatch[1];
    const targetObjId = Number(destMatch[2]);
    const pageNum = pageObjIdToNum.get(targetObjId);
    if (pageNum) {
      result[destName] = pageNum;
    }
  }
  return result;
}

function formatDateDmy(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

function getLocaleCopy(lang: ResearchLanguage) {
  if (lang === 'EN') {
    return {
      isLtr: true,
      langAttr: 'en',
      dirAttr: 'ltr',
      locale: 'en-EG',
      headerLine1: 'First Cohort of the Egyptian Baccalaureate System — Grade 2',
      headerLine2: 'Educational Activity: "Research Project"',
      headerLine3: 'Ministry of Education and Technical Education',
      groupBadge: 'This section is completed collaboratively by the team',
      individualBadge: 'This section is completed individually by each student',
      projectTeamHeading: 'Project & Team Information',
      subjectLabel: 'Subject',
      projectTitleLabel: 'Project Title',
      mainQuestionLabel: 'Main Research Question',
      selectionReasonsLabel: 'Team Reasons for Choosing This Question:',
      teamSizeLabel: 'Team Members',
      teamSizeIndividual: '1 Student (Individual Research)',
      teamSizeGroup: (n: number) => `${n} Students`,
      supervisorLabel: 'Teacher / Supervisor Name',
      supervisorPlaceholder: '..............................',
      schoolAdminLabel: 'School & Educational Administration',
      startDateLabel: 'Project Start Date',
      deadlineLabel: 'Final Submission Deadline',
      learningOutcomesLabel: 'Alignment with Curriculum & Learning Outcomes:',
      subQuestionsHeading: 'Table (1): Distribution of Sub-Questions Among Team Members',
      actualWordsNote: (n: number) => `Document Scope: ~${n.toLocaleString('en-US')} academic words`,
      colStudentName: 'Student Name',
      colSubQuestion: 'Assigned Sub-Question',
      teamNameBannerLabel: 'Team / Project Group Name:',
      studentNameLabel: 'Student Name',
      researchGroupLabel: 'Research Group Name',
      phase1Heading: 'Phase One: Preparation, Topic Selection & Action Plan',
      planColQuestion: 'Assigned Sub-Question',
      planColTools: 'Tools I Plan to Use in the Project',
      planColJustification: 'Justification for Choosing These Tools:',
      planColSample: 'Sample or Timeframe',
      planColPrimarySources: 'Suggested Primary Sources',
      planColChallenges: 'Potential Challenges:',
      timelineHeading: 'Project Timeline',
      timelineNote:
        'Updated as needed, recording actual delivery dates and completed milestones.',
      tlColPhase: 'Phase',
      tlColTasks: 'Tasks & Activities',
      tlColStatus: 'Execution Status / Notes',
      tlColStart: 'Start Date',
      tlColDue: 'Due Date',
      coverStudentLabel: 'Prepared By',
      coverCohortLabel: 'Grade & Cohort',
      coverRefCodeLabel: 'Project Reference Code',
      coverAcademicTermLabel: 'Submission Window',
      tocTitle: 'Table of Contents',
      tocCoverTitle: 'Official Cover Page & Project Identity',
      tocCoverMeta: 'Cover Page',
      tocTeamCardTitle: 'Official Group Project & Team Card (Filled)',
      tocTeamCardMeta: 'Project & Team Data',
      tocTocMeta: 'Sections 1–11 Guide',
      tocMabahithGroupTitle: 'The Five Research Sections (Mabāhith 1–5)',
      tocMabahithGroupMeta: '5 Analytical Chapters',
      tocRecommendationsTitle: 'Categorized Recommendations by Stakeholder',
      tocRecommendationsMeta: 'Actionable Matrix',
      tocBlankTeamCardTitle: 'Appendix: Printable Blank Group Project Form',
      tocBlankTeamCardMeta: 'Handwritten Copy',
      blankFormSubheading: 'Printable Blank Copy — For Manual Handwriting Completion',
      tocIntroMeta: 'Background, Objectives & Methodology',
      tocSurveyTitle: 'Field Study: Student Questionnaire & Results Table',
      tocSurveyMeta: '11 Statements & 2 Open Questions',
      tocConclusionMeta: 'Synthesis & Key Findings',
      tocCurriculumTitle: 'Connecting Research to the 2nd Baccalaureate Curriculum',
      tocCurriculumMeta: '1-Page Curriculum Bridge',
      tocRefsTitle: 'Academic References & Sources',
      tocRefsMeta: (n: number) => `${n} Verified Sources`,
      sectionKicker: (n: number) => `Section ${n} of ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Research Question (${n}):`,
      sectionSourcesLabel: 'Sources:',
      takeawayTitle: (n: number) =>
        [
          'Student Synthesis',
          'Core Analytical Note',
          'Key Empirical Takeaway',
          'Section Conclusion',
          'Link Back to Main Inquiry',
        ][n - 1] || 'Section Conclusion',
      bulletHighlightsHeading: 'Key Focal Points:',
      caseHighlightHeading: 'Applied Classroom & Field Example:',
      comparisonFallbackCaption: 'Comparative Analytical Matrix',
      objectivesHeading: 'Key Research Objectives',
      methodologyHeading: 'Research Methodology & Work Plan',
      surveyHeading: 'Field Study: Student Questionnaire',
      tableSurveyCaption: 'Table (2): Student Field Questionnaire Instrument',
      surveyColIdx: '#',
      surveyColStatement: 'Statement',
      surveyYes: 'Yes',
      surveySometimes: 'Sometimes',
      surveyNo: 'No',
      surveySummaryHeading: 'Table (3): Field Survey Results Summary Tally',
      surveySummaryNote: (n: number) =>
        `Completed classroom field survey tally (Sample Size: N = ${n} second-year Baccalaureate students), showing response counts and "Yes" percentages for each statement.`,
      surveyColPctYes: '% of "Yes"',
      surveyTotalAvgLabel: (n: number) => `Mean (N=${n})`,
      surveyOpenAnswerLabel: 'Sample Student Response:',
      categorizedRecsHeading: 'Table (4): Recommendations by Stakeholder Category',
      findingsHeading: 'Key Findings from the Five Research Questions',
      recommendationsHeading: 'Additional Practical Recommendations',
      curriculumKicker: 'Curriculum Alignment — 2nd Baccalaureate',
      tableCurriculumCaption: 'Table (5): Research-to-Curriculum Alignment Matrix',
      curriculumColTopic: '2nd Baccalaureate Syllabus Unit / Concept',
      curriculumColInsight: 'How Collected Research Evidence Connects',
      curriculumClosingLabel: 'Academic Curriculum Takeaway',
      referencesHeading: 'Academic References & Sources',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Page " counter(page) " of " counter(pages)',
    };
  }

  if (lang === 'FR') {
    return {
      isLtr: true,
      langAttr: 'fr',
      dirAttr: 'ltr',
      locale: 'fr-EG',
      headerLine1: 'Première promotion du Baccalauréat égyptien — 2e année',
      headerLine2: 'Activité pédagogique « Projet de recherche »',
      headerLine3: "Ministère de l'Éducation et de l'Enseignement Technique",
      groupBadge: 'Cette partie est renseignée collectivement par le groupe',
      individualBadge: 'Cette partie est rédigée individuellement par chaque élève',
      projectTeamHeading: "Données du projet et de l'équipe",
      subjectLabel: 'Matière',
      projectTitleLabel: 'Titre du projet',
      mainQuestionLabel: 'Question de recherche principale',
      selectionReasonsLabel: 'Raisons du choix de la question :',
      teamSizeLabel: 'Nombre de membres',
      teamSizeIndividual: '1 élève (Recherche individuelle)',
      teamSizeGroup: (n: number) => `${n} élèves`,
      supervisorLabel: "Nom de l'enseignant / encadrant",
      supervisorPlaceholder: '..............................',
      schoolAdminLabel: 'Établissement et administration scolaire',
      startDateLabel: 'Date de début du projet',
      deadlineLabel: 'Date limite de remise',
      learningOutcomesLabel: 'Lien avec le programme et acquis visés :',
      subQuestionsHeading: 'Tableau (1) : Répartition des sous-questions',
      actualWordsNote: (n: number) => `Volume réel du mémoire : ~${n.toLocaleString('fr-FR')} mots`,
      colStudentName: "Nom de l'élève",
      colSubQuestion: 'Sous-question attribuée',
      teamNameBannerLabel: 'Nom du groupe / équipe :',
      studentNameLabel: "Nom de l'élève",
      researchGroupLabel: 'Nom du groupe de recherche',
      phase1Heading: "Phase 1 : Préparation, choix du sujet et plan d'action",
      planColQuestion: 'Sous-question attribuée',
      planColTools: 'Outils prévus pour le projet',
      planColJustification: 'Justification du choix des outils :',
      planColSample: 'Échantillon ou période',
      planColPrimarySources: 'Sources primaires proposées',
      planColChallenges: 'Difficultés potentielles :',
      timelineHeading: 'Calendrier prévisionnel du projet',
      timelineNote:
        'Mis à jour si nécessaire avec la date réelle de remise et les progrès réalisés.',
      tlColPhase: 'Phase',
      tlColTasks: 'Tâches et activités',
      tlColStatus: 'État / Remarques',
      tlColStart: 'Date de début',
      tlColDue: "Date d'échéance",
      coverStudentLabel: 'Élaboré par',
      coverCohortLabel: 'Niveau et cursus',
      coverRefCodeLabel: 'Code de référence',
      coverAcademicTermLabel: 'Période du projet',
      tocTitle: 'Table des matières',
      tocCoverTitle: 'Page de garde officielle et identité du projet',
      tocCoverMeta: 'Couverture',
      tocTeamCardTitle: "Fiche officielle du projet et de l'équipe (Remplie)",
      tocTeamCardMeta: 'Données du groupe',
      tocTocMeta: 'Plan des sections (1–11)',
      tocMabahithGroupTitle: 'Les cinq chapitres scientifiques (Sections 1 à 5)',
      tocMabahithGroupMeta: '5 chapitres analytiques',
      tocRecommendationsTitle: 'Recommandations classées par catégorie',
      tocRecommendationsMeta: 'Propositions pratiques',
      tocBlankTeamCardTitle: 'Annexe : Formulaire collectif vierge imprimable',
      tocBlankTeamCardMeta: 'Copie manuscrite',
      blankFormSubheading: 'Version imprimable vierge — À compléter manuellement',
      tocIntroMeta: 'Contexte, objectifs et méthodologie',
      tocSurveyTitle: 'Étude de terrain : Questionnaire et grille de dépouillement',
      tocSurveyMeta: '11 affirmations et 2 questions ouvertes',
      tocConclusionMeta: 'Synthèse finale et résultats',
      tocCurriculumTitle: 'Lien entre la recherche et le programme de 2e Baccalauréat',
      tocCurriculumMeta: 'Synthèse pédagogique (1 page)',
      tocRefsTitle: 'Références et sources académiques',
      tocRefsMeta: (n: number) => `${n} sources vérifiées`,
      sectionKicker: (n: number) => `Section ${n} sur ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Question de recherche (${n}) :`,
      sectionSourcesLabel: 'Sources :',
      takeawayTitle: (n: number) =>
        [
          'Synthèse de l’élève',
          'Bilan analytique',
          'Points essentiels retenus',
          'Conclusion partielle',
          'Lien avec la question principale',
        ][n - 1] || 'Conclusion partielle',
      bulletHighlightsHeading: 'Points clés dégagés :',
      caseHighlightHeading: 'Exemple appliqué en contexte scolaire :',
      comparisonFallbackCaption: 'Tableau comparatif',
      objectivesHeading: 'Objectifs principaux de la recherche',
      methodologyHeading: 'Méthodologie et plan de travail',
      surveyHeading: 'Étude de terrain : Questionnaire auprès des élèves',
      tableSurveyCaption: 'Tableau (2) : Questionnaire destiné aux élèves',
      surveyColIdx: 'N°',
      surveyColStatement: 'Affirmation',
      surveyYes: 'Oui',
      surveySometimes: 'Parfois',
      surveyNo: 'Non',
      surveySummaryHeading: 'Tableau (3) : Synthèse statistique des résultats',
      surveySummaryNote: (n: number) =>
        `Dépouillement complet de l'enquête scolaire (Échantillon : N = ${n} élèves de 2e Baccalauréat) indiquant les effectifs et le pourcentage de réponses « Oui ».`,
      surveyColPctYes: 'Taux « Oui »',
      surveyTotalAvgLabel: (n: number) => `Moyenne (N=${n})`,
      surveyOpenAnswerLabel: 'Réponse type proposée :',
      categorizedRecsHeading: 'Tableau (4) : Recommandations par catégorie',
      findingsHeading: 'Principaux résultats des cinq questions',
      recommendationsHeading: 'Recommandations pratiques complémentaires',
      curriculumKicker: 'Correspondance avec le programme — 2e Baccalauréat',
      tableCurriculumCaption: 'Tableau (5) : Matrice de correspondance avec le programme',
      curriculumColTopic: 'Notion du programme (2e Baccalauréat)',
      curriculumColInsight: 'Apport des informations recueillies',
      curriculumClosingLabel: 'Synthèse pédagogique finale',
      referencesHeading: 'Références et sources académiques',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Page " counter(page) " sur " counter(pages)',
    };
  }

  if (lang === 'DE') {
    return {
      isLtr: true,
      langAttr: 'de',
      dirAttr: 'ltr',
      locale: 'de-DE',
      headerLine1: 'Erster Jahrgang des ägyptischen Bakkalaureat-Systems – 2. Klasse',
      headerLine2: 'Bildungsaktivität „Forschungsprojekt“',
      headerLine3: 'Ministerium für Bildung und Technische Bildung',
      groupBadge: 'Dieser Teil wird gemeinsam vom Forschungsteam ausgefüllt',
      individualBadge: 'Dieser Teil wird von jedem Schüler individuell ausgefüllt',
      projectTeamHeading: 'Projekt- und Teamdaten',
      subjectLabel: 'Unterrichtsfach',
      projectTitleLabel: 'Projekttitel',
      mainQuestionLabel: 'Hauptforschungsfrage',
      selectionReasonsLabel: 'Gründe der Gruppe für die Wahl der Forschungsfrage:',
      teamSizeLabel: 'Anzahl der Teammitglieder',
      teamSizeIndividual: '1 Schüler (Einzelarbeit)',
      teamSizeGroup: (n: number) => `${n} Schülerinnen und Schüler`,
      supervisorLabel: 'Name der betreuenden Lehrkraft',
      supervisorPlaceholder: '..............................',
      schoolAdminLabel: 'Schule und Schulverwaltung',
      startDateLabel: 'Projektbeginn',
      deadlineLabel: 'Endgültiger Abgabetermin',
      learningOutcomesLabel: 'Bezug zum Lehrplan und zu den Lernzielen:',
      subQuestionsHeading: 'Tabelle (1): Verteilung der Teilfragen auf die Teammitglieder',
      actualWordsNote: (n: number) => `Umfang der Arbeit: ca. ${n.toLocaleString('de-DE')} Wörter`,
      colStudentName: 'Name des Schülers',
      colSubQuestion: 'Zugewiesene Teilfrage',
      teamNameBannerLabel: 'Name der Projektgruppe / des Teams',
      studentNameLabel: 'Name des Schülers',
      researchGroupLabel: 'Name der Forschungsgruppe',
      phase1Heading: 'Phase 1: Vorbereitung, Themenwahl und Erstellung des Arbeitsplans.',
      planColQuestion: 'Zugewiesene Teilfrage',
      planColTools: 'Werkzeuge, die ich im Projekt einsetzen möchte',
      planColJustification: 'Begründung für die Wahl der Werkzeuge:',
      planColSample: 'Stichprobe oder Zeitraum',
      planColPrimarySources: 'Vorgeschlagene Primärquellen',
      planColChallenges: 'Mögliche Herausforderungen:',
      timelineHeading: 'Zeitplan des Projekts',
      timelineNote:
        'Wird bei Bedarf aktualisiert; tatsächliches Abgabedatum und abgeschlossene Schritte werden dokumentiert.',
      tlColPhase: 'Phase',
      tlColTasks: 'Aufgaben & Aktivitäten',
      tlColStatus: 'Umsetzungsstatus / Hinweise',
      tlColStart: 'Startdatum',
      tlColDue: 'Abgabedatum',
      coverStudentLabel: 'Erstellt von',
      coverCohortLabel: 'Jahrgang & System',
      coverRefCodeLabel: 'Projekt-Referenzcode',
      coverAcademicTermLabel: 'Bearbeitungszeitraum',
      tocTitle: 'Inhaltsverzeichnis',
      tocCoverTitle: 'Offizielles Deckblatt & Projektidentität',
      tocCoverMeta: 'Deckblatt',
      tocTeamCardTitle: 'Offizielle Projekt- und Teamkarte (Ausgefüllt)',
      tocTeamCardMeta: 'Projekt- & Teamdaten',
      tocTocMeta: 'Überblick (Abschnitte 1–11)',
      tocMabahithGroupTitle: 'Die fünf Forschungsabschnitte (Kapitel 1–5)',
      tocMabahithGroupMeta: '5 Analysekapitel',
      tocRecommendationsTitle: 'Klassifizierte Empfehlungen nach Zielgruppen',
      tocRecommendationsMeta: 'Praxisnahe Empfehlungen',
      tocBlankTeamCardTitle: 'Anhang: Druckbare leere Gruppenarbeitsvorlage',
      tocBlankTeamCardMeta: 'Handschriftliche Kopie',
      blankFormSubheading: 'Druckbare leere Vorlage — Zum handschriftlichen Ausfüllen',
      tocIntroMeta: 'Hintergrund, Ziele und Methodik',
      tocSurveyTitle: 'Feldstudie: Schülerfragebogen und Ergebnistabelle',
      tocSurveyMeta: '11 Aussagen und 2 offene Fragen',
      tocConclusionMeta: 'Gesamtfazit und Kernergebnisse',
      tocCurriculumTitle: 'Verknüpfung der Forschung mit dem Lehrplan (2. Bakkalaureat)',
      tocCurriculumMeta: 'Lehrplanbezug (1 Seite)',
      tocRefsTitle: 'Wissenschaftliche Quellen und Literaturverzeichnis',
      tocRefsMeta: (n: number) => `${n} geprüfte Quellen`,
      sectionKicker: (n: number) => `Abschnitt ${n} von ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Forschungsfrage (${n}):`,
      sectionSourcesLabel: 'Quellen:',
      takeawayTitle: (n: number) =>
        [
          'Schülerauswertung zu diesem Schwerpunkt',
          'Zentrale Erkenntnis des Abschnitts',
          'Wesentliche Schlussfolgerung',
          'Ergebnis der Teiluntersuchung',
          'Bezug zur Hauptforschungsfrage',
        ][n - 1] || 'Abschnittsergebnis',
      bulletHighlightsHeading: 'Zentrale Schwerpunkte:',
      caseHighlightHeading: 'Praxisbeispiel aus dem Schulalltag:',
      comparisonFallbackCaption: 'Vergleichende Übersicht',
      objectivesHeading: 'Wesentliche Forschungsziele',
      methodologyHeading: 'Forschungsmethodik und Arbeitsplan',
      surveyHeading: 'Feldstudie: Schülerfragebogen',
      tableSurveyCaption: 'Tabelle (2): Schülerfragebogen der Feldstudie',
      surveyColIdx: 'Nr.',
      surveyColStatement: 'Aussage',
      surveyYes: 'Ja',
      surveySometimes: 'Manchmal',
      surveyNo: 'Nein',
      surveySummaryHeading: 'Tabelle (3): Zusammenfassung der Befragungsergebnisse',
      surveySummaryNote: (n: number) =>
        `Auswertung der schulischen Befragung (Stichprobenumfang: N = ${n} Schülerinnen und Schüler des 2. Bakkalaureats) mit Häufigkeiten und Anteil der „Ja“-Antworten.`,
      surveyColPctYes: 'Anteil „Ja“',
      surveyTotalAvgLabel: (n: number) => `Mittelwert (N=${n})`,
      surveyOpenAnswerLabel: 'Beispielhafte Schülerantwort:',
      categorizedRecsHeading: 'Tabelle (4): Empfehlungen nach Zielgruppen',
      findingsHeading: 'Zentrale Ergebnisse aus den fünf Forschungsfragen',
      recommendationsHeading: 'Weitere praxisnahe Empfehlungen',
      curriculumKicker: 'Lehrplanbezug — 2. Bakkalaureat',
      tableCurriculumCaption: 'Tabelle (5): Zuordnung der Forschungsergebnisse zum Lehrplan',
      curriculumColTopic: 'Lehrplanthema (2. Bakkalaureat)',
      curriculumColInsight: 'Beitrag der gesammelten Forschungsergebnisse',
      curriculumClosingLabel: 'Abschließendes Lehrplanfazit',
      referencesHeading: 'Quellen und Literaturverzeichnis',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Seite " counter(page) " von " counter(pages)',
    };
  }

  if (lang === 'IT') {
    return {
      isLtr: true,
      langAttr: 'it',
      dirAttr: 'ltr',
      locale: 'it-IT',
      headerLine1: 'Prima Coorte del Baccalaureato Egiziano – Secondo Anno',
      headerLine2: 'Attività Didattica "Progetto di Ricerca"',
      headerLine3: 'Ministero dell’Istruzione e dell’Istruzione Tecnica',
      groupBadge: 'Questa sezione è compilata dal gruppo di lavoro',
      individualBadge: 'Questa sezione è redatta individualmente',
      projectTeamHeading: 'Dati del Progetto e del Team',
      subjectLabel: 'Materia di studio',
      projectTitleLabel: 'Titolo della ricerca',
      mainQuestionLabel: 'Domanda di ricerca principale',
      selectionReasonsLabel: 'Motivazioni della scelta della domanda da parte del gruppo:',
      teamSizeLabel: 'Numero dei componenti del gruppo',
      teamSizeIndividual: 'Uno studente (Ricerca individuale)',
      teamSizeGroup: (n: number) => `${n} studenti`,
      supervisorLabel: 'Docente / Supervisore',
      supervisorPlaceholder: '......................',
      schoolAdminLabel: 'Istituto e Distretto Scolastico',
      startDateLabel: 'Data di inizio del progetto',
      deadlineLabel: 'Termine di consegna',
      learningOutcomesLabel: 'Collegamento del progetto al programma e ai risultati di apprendimento:',
      subQuestionsHeading: 'Distribuzione delle sotto-domande',
      actualWordsNote: (n: number) =>
        `Estensione effettiva della ricerca: circa ${n.toLocaleString('it-IT')} parole`,
      colStudentName: 'Nome dello studente',
      colSubQuestion: 'Sotto-domanda',
      teamNameBannerLabel: 'Nome del gruppo / team:',
      studentNameLabel: 'Nome dello studente',
      researchGroupLabel: 'Nome del gruppo di ricerca',
      phase1Heading: 'Fase 1: Preparazione, scelta del progetto e piano di lavoro.',
      planColQuestion: 'Sotto-domanda assegnata',
      planColTools: 'Strumenti che intendo utilizzare nel progetto',
      planColJustification: 'Motivazione nella scelta degli strumenti:',
      planColSample: 'Campione o periodo temporale',
      planColPrimarySources: 'Fonti primarie suggerite',
      planColChallenges: 'Possibili difficoltà:',
      timelineHeading: 'Cronoprogramma del Progetto',
      timelineNote:
        'Aggiornato secondo necessità, registrando le date effettive di consegna e i traguardi raggiunti.',
      tlColPhase: 'Fase',
      tlColTasks: 'Compiti e attività',
      tlColStatus: 'Stato / Note',
      tlColStart: 'Data di inizio',
      tlColDue: 'Scadenza',
      coverStudentLabel: 'A cura di',
      coverCohortLabel: 'Classe e percorso',
      coverRefCodeLabel: 'Codice di riferimento',
      coverAcademicTermLabel: 'Periodo di svolgimento',
      tocTitle: 'Indice dei Contenuti',
      tocCoverTitle: 'Frontespizio ufficiale e identità della ricerca',
      tocCoverMeta: 'Copertina',
      tocTeamCardTitle: 'Scheda ufficiale del progetto e del team (Compilata)',
      tocTeamCardMeta: 'Dati del progetto e gruppo',
      tocTocMeta: 'Struttura (Sezioni 1–11)',
      tocMabahithGroupTitle: 'I cinque capitoli di ricerca (Sezioni 1–5)',
      tocMabahithGroupMeta: '5 capitoli analitici',
      tocRecommendationsTitle: 'Raccomandazioni classificate per destinatari',
      tocRecommendationsMeta: 'Proposte operative',
      tocBlankTeamCardTitle: 'Allegato: Modulo di gruppo in bianco stampabile',
      tocBlankTeamCardMeta: 'Copia manoscritta',
      blankFormSubheading: 'Copia stampabile in bianco — Da compilare a mano',
      tocIntroMeta: 'Introduzione, obiettivi e metodologia',
      tocSurveyTitle: 'Studio sul campo: Questionario per gli studenti e tabella dei risultati',
      tocSurveyMeta: '11 affermazioni e 2 domande aperte',
      tocConclusionMeta: 'Sintesi finale e risultati chiave',
      tocCurriculumTitle: 'Collegamento al programma del 2° anno del Baccalaureato',
      tocCurriculumMeta: 'Sintesi curricolare (una pagina)',
      tocRefsTitle: 'Fonti e Bibliografia Accademica',
      tocRefsMeta: (n: number) => `${n} riferimenti verificati`,
      sectionKicker: (n: number) => `Sezione ${n} di ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Domanda di ricerca (${n}):`,
      sectionSourcesLabel: 'Fonti:',
      takeawayTitle: (n: number) =>
        [
          'Sintesi chiave di questa sezione',
          'Cosa emerge dall’analisi',
          'Conclusioni principali della sezione',
          'Esito principale della ricerca',
          'Collegamento alla domanda principale',
        ][n - 1] || 'Risultato principale della sezione',
      bulletHighlightsHeading: 'Punti salienti dello studio:',
      caseHighlightHeading: 'Esempio pratico dal contesto scolastico:',
      comparisonFallbackCaption: 'Tabella comparativa di sintesi',
      objectivesHeading: 'Obiettivi principali della ricerca',
      methodologyHeading: 'Metodologia di ricerca e piano d’azione',
      surveyHeading: 'Studio sul campo: Questionario per gli studenti',
      tableSurveyCaption: 'Tabella (2): Modulo del questionario scolastico',
      surveyColIdx: 'N.',
      surveyColStatement: 'Affermazione',
      surveyYes: 'Sì',
      surveySometimes: 'A volte',
      surveyNo: 'No',
      surveySummaryHeading: 'Tabella (3): Riepilogo e analisi dei risultati del questionario',
      surveySummaryNote: (n: number) =>
        `Analisi dei risultati del sondaggio scolastico (Campione: N = ${n} studenti del 2° anno di Baccalaureato), con frequenze e percentuale di risposte «Sì».`,
      surveyColPctYes: '% «Sì»',
      surveyTotalAvgLabel: (n: number) => `Media complessiva (N=${n})`,
      surveyOpenAnswerLabel: 'Esempio di risposta degli studenti:',
      categorizedRecsHeading: 'Tabella (4): Raccomandazioni per destinatari',
      findingsHeading: 'Risultati principali dalle cinque domande di ricerca',
      recommendationsHeading: 'Ulteriori proposte pratiche',
      curriculumKicker: 'Collegamento curricolare — 2° anno di Baccalaureato',
      tableCurriculumCaption: 'Tabella (5): Matrice tra i risultati della ricerca e il programma scolastico',
      curriculumColTopic: 'Asse del programma (2° Baccalaureato)',
      curriculumColInsight: 'Contributo delle informazioni raccolte',
      curriculumClosingLabel: 'Sintesi conclusiva sul programma',
      referencesHeading: 'Fonti e Bibliografia',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Pagina " counter(page) " di " counter(pages)',
    };
  }

  if (lang === 'ES') {
    return {
      isLtr: true,
      langAttr: 'es',
      dirAttr: 'ltr',
      locale: 'es-ES',
      headerLine1: 'Primera Promoción del Bachillerato Egipcio – Segundo Año',
      headerLine2: 'Actividad Educativa "Proyecto de Investigación"',
      headerLine3: 'Ministerio de Educación y Educación Técnica',
      groupBadge: 'Esta sección se completa de forma grupal',
      individualBadge: 'Esta sección se redacta de forma individual',
      projectTeamHeading: 'Datos del Proyecto y del Equipo',
      subjectLabel: 'Asignatura',
      projectTitleLabel: 'Título de la investigación',
      mainQuestionLabel: 'Pregunta principal de investigación',
      selectionReasonsLabel: 'Motivos por los que el grupo eligió la pregunta:',
      teamSizeLabel: 'Número de integrantes del equipo',
      teamSizeIndividual: 'Un estudiante (Investigación individual)',
      teamSizeGroup: (n: number) => `${n} estudiantes`,
      supervisorLabel: 'Docente / Supervisor',
      supervisorPlaceholder: '......................',
      schoolAdminLabel: 'Centro Escolar y Dirección Educativa',
      startDateLabel: 'Fecha de inicio del proyecto',
      deadlineLabel: 'Fecha límite de entrega',
      learningOutcomesLabel: 'Relación del proyecto con el currículo y los resultados de aprendizaje:',
      subQuestionsHeading: 'Distribución de las subpreguntas',
      actualWordsNote: (n: number) =>
        `Extensión real de la investigación: aprox. ${n.toLocaleString('es-ES')} palabras`,
      colStudentName: 'Nombre del estudiante',
      colSubQuestion: 'Subpregunta',
      teamNameBannerLabel: 'Nombre del grupo / equipo:',
      studentNameLabel: 'Nombre del estudiante',
      researchGroupLabel: 'Nombre del grupo de investigación',
      phase1Heading: 'Fase 1: Preparación, selección del proyecto y plan de trabajo.',
      planColQuestion: 'Subpregunta asignada',
      planColTools: 'Herramientas que deseo utilizar en el proyecto',
      planColJustification: 'Justificación de la elección de herramientas:',
      planColSample: 'Muestra o período de tiempo',
      planColPrimarySources: 'Fuentes primarias propuestas',
      planColChallenges: 'Posibles desafíos:',
      timelineHeading: 'Cronograma del Proyecto',
      timelineNote:
        'Se actualiza según sea necesario, registrando las fechas reales de entrega y los logros alcanzados.',
      tlColPhase: 'Fase',
      tlColTasks: 'Tareas y actividades',
      tlColStatus: 'Estado / Observaciones',
      tlColStart: 'Fecha de inicio',
      tlColDue: 'Fecha límite',
      coverStudentLabel: 'Elaborado por',
      coverCohortLabel: 'Curso y modalidad',
      coverRefCodeLabel: 'Código de referencia',
      coverAcademicTermLabel: 'Período del proyecto',
      tocTitle: 'Índice de Contenidos',
      tocCoverTitle: 'Portada oficial e identidad de la investigación',
      tocCoverMeta: 'Portada',
      tocTeamCardTitle: 'Ficha oficial del proyecto y equipo (Completada)',
      tocTeamCardMeta: 'Datos del proyecto y equipo',
      tocTocMeta: 'Secciones (1–11)',
      tocMabahithGroupTitle: 'Los cinco capítulos científicos (Secciones 1–5)',
      tocMabahithGroupMeta: '5 capítulos analíticos',
      tocRecommendationsTitle: 'Recomendaciones clasificadas por sectores',
      tocRecommendationsMeta: 'Propuestas prácticas',
      tocBlankTeamCardTitle: 'Anexo: Formulario grupal en blanco imprimible',
      tocBlankTeamCardMeta: 'Copia manuscrita',
      blankFormSubheading: 'Copia imprimible en blanco — Para completar a mano',
      tocIntroMeta: 'Introducción, objetivos y metodología',
      tocSurveyTitle: 'Estudio de campo: Cuestionario estudiantil y tabla de resultados',
      tocSurveyMeta: '11 enunciados y 2 preguntas abiertas',
      tocConclusionMeta: 'Síntesis final y hallazgos',
      tocCurriculumTitle: 'Vínculo con el currículo de 2.º de Bachillerato',
      tocCurriculumMeta: 'Resumen curricular (una página)',
      tocRefsTitle: 'Fuentes y Referencias Académicas',
      tocRefsMeta: (n: number) => `${n} referencias verificadas`,
      sectionKicker: (n: number) => `Capítulo ${n} de ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Pregunta de investigación (${n}):`,
      sectionSourcesLabel: 'Fuentes:',
      takeawayTitle: (n: number) =>
        [
          'Síntesis clave de este capítulo',
          'Hallazgo principal del análisis',
          'Conclusiones esenciales de esta sección',
          'Aporte central de la investigación',
          'Conexión con la pregunta principal',
        ][n - 1] || 'Conclusión central del capítulo',
      bulletHighlightsHeading: 'Puntos destacados del estudio:',
      caseHighlightHeading: 'Ejemplo práctico del entorno escolar:',
      comparisonFallbackCaption: 'Tabla comparativa resumida',
      objectivesHeading: 'Objetivos principales de la investigación',
      methodologyHeading: 'Metodología de investigación y plan de acción',
      surveyHeading: 'Estudio de campo: Cuestionario estudiantil',
      tableSurveyCaption: 'Tabla (2): Formulario del cuestionario escolar',
      surveyColIdx: 'N.º',
      surveyColStatement: 'Enunciado',
      surveyYes: 'Sí',
      surveySometimes: 'A veces',
      surveyNo: 'No',
      surveySummaryHeading: 'Tabla (3): Resumen y análisis de los resultados del cuestionario',
      surveySummaryNote: (n: number) =>
        `Análisis de las respuestas del cuestionario escolar (Muestra: N = ${n} estudiantes de 2.º de Bachillerato), con frecuencias y porcentaje de respuestas «Sí».`,
      surveyColPctYes: '% «Sí»',
      surveyTotalAvgLabel: (n: number) => `Promedio general (N=${n})`,
      surveyOpenAnswerLabel: 'Respuesta representativa del alumnado:',
      categorizedRecsHeading: 'Tabla (4): Recomendaciones por público objetivo',
      findingsHeading: 'Principales hallazgos de las cinco preguntas de investigación',
      recommendationsHeading: 'Propuestas prácticas adicionales',
      curriculumKicker: 'Vinculación curricular — 2.º de Bachillerato',
      tableCurriculumCaption: 'Tabla (5): Relación entre los hallazgos y el plan de estudios',
      curriculumColTopic: 'Eje temático del currículo (2.º Bachillerato)',
      curriculumColInsight: 'Aporte de la información recopilada',
      curriculumClosingLabel: 'Síntesis curricular final',
      referencesHeading: 'Fuentes y Bibliografía',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Página " counter(page) " de " counter(pages)',
    };
  }

  if (lang === 'ZH') {
    return {
      isLtr: true,
      langAttr: 'zh-CN',
      dirAttr: 'ltr',
      locale: 'zh-CN',
      headerLine1: '埃及新学制高中（二年级）首届研究性学习项目',
      headerLine2: '教育实践活动“学术研究项目”',
      headerLine3: '埃及教育与技术教育部',
      groupBadge: '本部分由研究小组成员共同填写',
      individualBadge: '本部分由学生个人独立撰写',
      projectTeamHeading: '项目与研究团队信息',
      subjectLabel: '学科名称',
      projectTitleLabel: '研究课题名称',
      mainQuestionLabel: '核心研究问题',
      selectionReasonsLabel: '小组选题原因说明：',
      teamSizeLabel: '团队人数',
      teamSizeIndividual: '1 名学生（个人研究）',
      teamSizeGroup: (n: number) => `${n} 名学生`,
      supervisorLabel: '指导教师',
      supervisorPlaceholder: '......................',
      schoolAdminLabel: '学校与学区名称',
      startDateLabel: '项目开始日期',
      deadlineLabel: '最终提交日期',
      learningOutcomesLabel: '本项目与课程标准及学习成果的关联：',
      subQuestionsHeading: '子问题分工分配表',
      actualWordsNote: (n: number) =>
        `研究报告实际规模：约 ${n.toLocaleString('zh-CN')} 字`,
      colStudentName: '学生姓名',
      colSubQuestion: '负责的子问题',
      teamNameBannerLabel: '研究小组名称：',
      studentNameLabel: '学生姓名',
      researchGroupLabel: '研究小组名称',
      phase1Heading: '第一阶段：前期准备、课题确定与个人工作计划。',
      planColQuestion: '分配到的子问题',
      planColTools: '计划使用的研究工具',
      planColJustification: '工具选择理由：',
      planColSample: '研究样本或时间周期',
      planColPrimarySources: '建议查阅的核心文献资料',
      planColChallenges: '可能面临的困难：',
      timelineHeading: '项目实施进度表',
      timelineNote: '根据研究进展实时更新，并记录实际提交日期与完成情况。',
      tlColPhase: '阶段',
      tlColTasks: '主要任务与活动',
      tlColStatus: '完成状态 / 备注',
      tlColStart: '开始日期',
      tlColDue: '截止日期',
      coverStudentLabel: '研究作者 / 团队',
      coverCohortLabel: '年级与学制',
      coverRefCodeLabel: '项目参考编号',
      coverAcademicTermLabel: '项目起止日期',
      tocTitle: '目录',
      tocCoverTitle: '官方封面与课题基本信息',
      tocCoverMeta: '研究封面',
      tocTeamCardTitle: '官方团队项目信息卡（已填写）',
      tocTeamCardMeta: '项目与团队资料',
      tocTocMeta: '全书 1–11 节目录',
      tocMabahithGroupTitle: '五大核心研究专题（第一章至第五章）',
      tocMabahithGroupMeta: '5 个深度章节',
      tocRecommendationsTitle: '面向各群体的分类建议',
      tocRecommendationsMeta: '分类建议矩阵',
      tocBlankTeamCardTitle: '附录：可打印空白团队工作表',
      tocBlankTeamCardMeta: '手写填报页',
      blankFormSubheading: '可打印空白表 — 供手写填写使用',
      tocIntroMeta: '研究背景、目标与方法',
      tocSurveyTitle: '实地调查：学生问卷与结果统计分析表',
      tocSurveyMeta: '11 道陈述题与 2 道开放性问答',
      tocConclusionMeta: '核心结论与总结',
      tocCurriculumTitle: '与高中二年级课程体系的衔接',
      tocCurriculumMeta: '课程融合总结（单页）',
      tocRefsTitle: '参考文献与权威资料',
      tocRefsMeta: (n: number) => `共 ${n} 篇参考资料`,
      sectionKicker: (n: number) => `第 ${n} 章（共 ${settings.QUESTIONS_COUNT} 章）`,
      sectionQuestionLabel: (n: number) => `研究子问题（${n}）：`,
      sectionSourcesLabel: '本节引用来源：',
      takeawayTitle: (n: number) =>
        [
          '本节核心摘要',
          '主要分析发现',
          '章节关键结论',
          '研究核心成果',
          '与主问题的关联',
        ][n - 1] || '本节重点总结',
      bulletHighlightsHeading: '本节研究要点：',
      caseHighlightHeading: '校园实践应用案例：',
      comparisonFallbackCaption: '核心对比分析表',
      objectivesHeading: '主要研究目标',
      methodologyHeading: '研究方法与实施路径',
      surveyHeading: '实地调查：学生问卷调查表',
      tableSurveyCaption: '表（2）：校园研究问卷调查表',
      surveyColIdx: '序号',
      surveyColStatement: '调查陈述项',
      surveyYes: '是',
      surveySometimes: '有时',
      surveyNo: '否',
      surveySummaryHeading: '表（3）：问卷调查数据汇总与分析',
      surveySummaryNote: (n: number) =>
        `校园问卷统计分析（有效样本量：N = ${n} 名高中二年级学生），包含各选项频数及“是”选项占比。`,
      surveyColPctYes: '“是”比例',
      surveyTotalAvgLabel: (n: number) => `总体均值 (N=${n})`,
      surveyOpenAnswerLabel: '典型学生作答示例：',
      categorizedRecsHeading: '表（4）：面向不同群体的可行性建议',
      findingsHeading: '五大研究子问题的核心结论',
      recommendationsHeading: '延伸实践建议',
      curriculumKicker: '课程融合衔接 — 高中二年级',
      tableCurriculumCaption: '表（5）：研究成果与高中二年级课程要点映射表',
      curriculumColTopic: '课程核心主题',
      curriculumColInsight: '本研究成果的支撑作用',
      curriculumClosingLabel: '课程衔接总结',
      referencesHeading: '参考文献与资料来源',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"第 " counter(page) " 页 / 共 " counter(pages) " 页"',
    };
  }

  if (lang === 'FOREIGN') {
    return {
      isLtr: true,
      langAttr: 'en',
      dirAttr: 'ltr',
      locale: 'en-GB',
      headerLine1: 'First Cohort of the Egyptian Baccalaureate System – Grade 2',
      headerLine2: 'Educational Activity "The Research Project"',
      headerLine3: 'Ministry of Education and Technical Education',
      groupBadge: 'This section is completed collaboratively by the group',
      individualBadge: 'This section is written individually',
      projectTeamHeading: 'Project & Team Information',
      subjectLabel: 'Subject',
      projectTitleLabel: 'Project Title',
      mainQuestionLabel: 'Main Research Question',
      selectionReasonsLabel: 'Reasons for choosing this research question:',
      teamSizeLabel: 'Number of Team Members',
      teamSizeIndividual: '1 Student (Individual Research)',
      teamSizeGroup: (n: number) => `${n} Students`,
      supervisorLabel: 'Teacher / Supervisor Name',
      supervisorPlaceholder: '......................',
      schoolAdminLabel: 'School & Educational Administration',
      startDateLabel: 'Project Start Date',
      deadlineLabel: 'Final Submission Deadline',
      learningOutcomesLabel: 'Project Alignment with Curriculum & Learning Outcomes:',
      subQuestionsHeading: 'Distribution of Sub-Questions',
      actualWordsNote: (n: number) =>
        `Actual Research Length: approx. ${n.toLocaleString('en-US')} words`,
      colStudentName: 'Student Name',
      colSubQuestion: 'Sub-Question',
      teamNameBannerLabel: 'Group / Team Name:',
      studentNameLabel: 'Student Name',
      researchGroupLabel: 'Research Group Name',
      phase1Heading: 'Phase 1: Preparation, Topic Selection, and Action Plan.',
      planColQuestion: 'Assigned Sub-Question',
      planColTools: 'Tools Planned for Use in the Project',
      planColJustification: 'Justification for Selecting Tools:',
      planColSample: 'Sample or Time Period',
      planColPrimarySources: 'Suggested Primary Sources',
      planColChallenges: 'Potential Challenges:',
      timelineHeading: 'Project Timeline',
      timelineNote: 'Updated as needed, recording actual completion dates and deliverables.',
      tlColPhase: 'Phase',
      tlColTasks: 'Tasks & Activities',
      tlColStatus: 'Execution Status / Notes',
      tlColStart: 'Start Date',
      tlColDue: 'Due Date',
      coverStudentLabel: 'Prepared By',
      coverCohortLabel: 'Grade & Cohort',
      coverRefCodeLabel: 'Project Reference Code',
      coverAcademicTermLabel: 'Submission Window',
      tocTitle: 'Table of Contents',
      tocCoverTitle: 'Official Cover Page & Research Identity',
      tocCoverMeta: 'Cover Page',
      tocTeamCardTitle: 'Official Group Project & Team Card (Filled)',
      tocTeamCardMeta: 'Project & Team Data',
      tocTocMeta: 'Sections 1–11 Overview',
      tocMabahithGroupTitle: 'The Five Research Sections (Mabāhith 1–5)',
      tocMabahithGroupMeta: '5 Analytical Chapters',
      tocRecommendationsTitle: 'Categorized Recommendations by Stakeholder',
      tocRecommendationsMeta: 'Actionable Matrix',
      tocBlankTeamCardTitle: 'Appendix: Printable Blank Group Project Form',
      tocBlankTeamCardMeta: 'Handwritten Copy',
      blankFormSubheading: 'Printable Blank Copy — For Manual Handwriting Completion',
      tocIntroMeta: 'Introduction, objectives & methodology',
      tocSurveyTitle: 'Field Study: Student Questionnaire & Results Summary',
      tocSurveyMeta: '11 statements and 2 open-ended questions',
      tocConclusionMeta: 'Synthesis & key findings',
      tocCurriculumTitle: 'Curriculum Alignment (Grade 2 Baccalaureate)',
      tocCurriculumMeta: 'Curriculum synthesis (1 page)',
      tocRefsTitle: 'Sources & Academic References',
      tocRefsMeta: (n: number) => `${n} verified references`,
      sectionKicker: (n: number) => `Chapter ${n} of ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Research Question (${n}):`,
      sectionSourcesLabel: 'Sources:',
      takeawayTitle: (n: number) =>
        [
          'Key Takeaway from This Chapter',
          'Core Insight from the Analysis',
          'Primary Conclusions for This Theme',
          'Main Research Outcome',
          'Connection to the Main Research Question',
        ][n - 1] || 'Core Chapter Takeaway',
      bulletHighlightsHeading: 'Key Research Highlights:',
      caseHighlightHeading: 'Applied School Context Example:',
      comparisonFallbackCaption: 'Concise Comparative Summary Table',
      objectivesHeading: 'Primary Research Objectives',
      methodologyHeading: 'Research Methodology & Work Plan',
      surveyHeading: 'Field Study: Student Questionnaire',
      tableSurveyCaption: 'Table (2): Student Field Questionnaire Form',
      surveyColIdx: '#',
      surveyColStatement: 'Statement',
      surveyYes: 'Yes',
      surveySometimes: 'Sometimes',
      surveyNo: 'No',
      surveySummaryHeading: 'Table (3): Summary and Analysis of Survey Responses',
      surveySummaryNote: (n: number) =>
        `Analysis of student field responses (Sample size: N = ${n} Baccalaureate Grade 2 students), reporting counts and Yes percentage per statement.`,
      surveyColPctYes: '% Yes',
      surveyTotalAvgLabel: (n: number) => `Overall Mean (N=${n})`,
      surveyOpenAnswerLabel: 'Representative Student Response:',
      categorizedRecsHeading: 'Table (4): Actionable Recommendations by Target Group',
      findingsHeading: 'Key Findings Synthesized from the Five Questions',
      recommendationsHeading: 'Additional Practical Recommendations',
      curriculumKicker: 'Curriculum Alignment — Grade 2 Baccalaureate',
      tableCurriculumCaption: 'Table (5): Mapping Research Findings to the Curriculum',
      curriculumColTopic: 'Curriculum Core Theme',
      curriculumColInsight: 'Contribution of Collected Research Findings',
      curriculumClosingLabel: 'Concluding Curriculum Synthesis',
      referencesHeading: 'Sources & References',
      headerTitle: (title: string) => truncateHeaderTitle(title, 64),
      footerPageContent: '"Page " counter(page) " of " counter(pages)',
    };
  }

  return {
    isLtr: false,
    langAttr: 'ar',
    dirAttr: 'rtl',
    locale: 'ar-EG',
    headerLine1: 'أول دفعة لنظام البكالوريا المصرية – الصف الثاني',
    headerLine2: 'النشاط التعليمي "المشروع البحثي"',
    headerLine3: 'وزارة التربية والتعليم والتعليم الفني',
    groupBadge: 'يتم إدخال بيانات هذا الجزء بشكل جماعي',
    individualBadge: 'يتم كتابة هذا الجزء بشكل فردي',
    projectTeamHeading: 'بيانات المشروع والفريق',
    subjectLabel: 'المادة الدراسية',
    projectTitleLabel: 'عنوان المشروع',
    mainQuestionLabel: 'السؤال البحثي الرئيسي',
    selectionReasonsLabel: 'سبب اختيار المجموعة للسؤال:',
    teamSizeLabel: 'عدد أعضاء الفريق',
    teamSizeIndividual: 'طالب واحد (بحث فردي)',
    teamSizeGroup: (n: number) => `${n} طلاب`,
    supervisorLabel: 'اسم المعلم/المشرف',
    supervisorPlaceholder: '......................',
    schoolAdminLabel: 'المدرسة والإدارة التعليمية',
    startDateLabel: 'تاريخ بدء المشروع',
    deadlineLabel: 'الموعد النهائي للتسليم',
    learningOutcomesLabel: 'صلة المشروع بالمقرر الدراسي ونواتج التعلم:',
    subQuestionsHeading: 'توزيع الأسئلة الفرعية',
    actualWordsNote: (n: number) => `الحجم الفعلي للبحث: نحو ${n.toLocaleString('ar-EG')} كلمة`,
    colStudentName: 'اسم الطالب',
    colSubQuestion: 'السؤال الفرعي',
    teamNameBannerLabel: 'اسم مجموعة/الفريق:',
    studentNameLabel: 'اسم الطالب',
    researchGroupLabel: 'اسم المجموعة البحثية',
    phase1Heading: 'المرحلة الأولى: التهيئة واختيار المشروع وإعداد خطة العمل.',
    planColQuestion: 'السؤال الفرعي المسند إليه',
    planColTools: 'الأدوات التي أرغب في استخدامها في المشروع',
    planColJustification: 'مبررات اختيار الأدوات:',
    planColSample: 'العينة أو الفترة الزمنية',
    planColPrimarySources: 'المصادر الأولية المقترحة',
    planColChallenges: 'التحديات المحتملة:',
    timelineHeading: 'الخريطة الزمنية للمشروع',
    timelineNote:
      'تُحدَّث الخريطة عند الحاجة، مع تسجيل تاريخ التسليم الفعلي وما تم إنجازه.',
    tlColPhase: 'المرحلة',
    tlColTasks: 'المهام والأنشطة',
    tlColStatus: 'حالة التنفيذ / ملاحظات',
    tlColStart: 'موعد البدء',
    tlColDue: 'موعد التسليم',
    coverStudentLabel: 'إعداد الطالب / الفريق البحثي',
    coverCohortLabel: 'الصف والنظام الدراسي',
    coverRefCodeLabel: 'الرمز المرجعي للبحث',
    coverAcademicTermLabel: 'فترة تنفيذ المشروع',
    tocTitle: 'فهرس المحتويات',
    tocCoverTitle: 'صفحة الغلاف الرسمية وبيانات البحث',
    tocCoverMeta: 'الغلاف الأكاديمي',
    tocTeamCardTitle: 'استمارة بيانات المشروع والفريق الرسمية (مكتملة)',
    tocTeamCardMeta: 'بيانات المشروع وتوزيع الأسئلة',
    tocTocMeta: 'دليل أقسام البحث (1 – 11)',
    tocMabahithGroupTitle: 'المباحث العلمية الخمسة (المحاور البحثية)',
    tocMabahithGroupMeta: '5 محاور مترابطة',
    tocRecommendationsTitle: 'التوصيات المصنفة حسب الفئات المستهدفة',
    tocRecommendationsMeta: 'مقترحات تطبيقية مصنفة',
    tocBlankTeamCardTitle: 'ملحق: نموذج العمل الجماعي الفارغ القابل للطباعة',
    tocBlankTeamCardMeta: 'استمارة للطباعة والكتابة اليدوية',
    blankFormSubheading: 'نموذج فارغ جاهز للطباعة — للاستيفاء بخط اليد',
    tocIntroMeta: 'تمهيد وأهداف ومنهجية البحث',
    tocSurveyTitle: 'الدراسة الميدانية: استبيان الطلاب وجدول تجميع النتائج',
    tocSurveyMeta: '11 عبارة وسؤالان مفتوحان',
    tocConclusionMeta: 'الخاتمة وأبرز النتائج المستخلصة',
    tocCurriculumTitle: 'ربط البحث بمنهج الصف الثاني بكالوريا',
    tocCurriculumMeta: 'ملخص الربط المنهجي (صفحة واحدة)',
    tocRefsTitle: 'المصادر والمراجع العلمية',
    tocRefsMeta: (n: number) => `${n} مراجع معتمدة`,
    sectionKicker: (n: number) => `المبحث ${n} من ${settings.QUESTIONS_COUNT}`,
    sectionQuestionLabel: (n: number) => `السؤال البحثي رقم (${n}):`,
    sectionSourcesLabel: 'المصادر:',
    takeawayTitle: (n: number) =>
      [
        'خلاصة الطالب من هذا المحور',
        'ما خلص إليه التحليل هنا',
        'أهم الاستنتاجات المرتبطة بالمحور',
        'حصيلة البحث في هذا الجانب',
        'صلة المبحث بالسؤال الرئيسي',
      ][n - 1] || 'النتيجة المركزة للمحور',
    bulletHighlightsHeading: 'نقاط مركزة من الدراسة:',
    caseHighlightHeading: 'نموذج تطبيقي من الواقع المدرسي:',
    comparisonFallbackCaption: 'جدول مقارن موجز',
    objectivesHeading: 'أهداف البحث الرئيسية',
    methodologyHeading: 'منهجية البحث وخطة العمل',
    surveyHeading: 'الدراسة الميدانية: استبيان الطلاب',
    tableSurveyCaption: 'جدول (2): استمارة الاستبيان الميداني للطلاب',
    surveyColIdx: 'م',
    surveyColStatement: 'العبارة',
    surveyYes: 'نعم',
    surveySometimes: 'أحياناً',
    surveyNo: 'لا',
    surveySummaryHeading: 'جدول (3): تجميع وتحليل نتائج الاستبيان الميداني',
    surveySummaryNote: (n: number) =>
      `تم تجميع وتحليل استجابات العينة الميدانية (حجم العينة: ${n} طالباً وطالبة بالصف الثاني بكالوريا) مع حساب التكرارات ونسبة الاستجابة بـ«نعم» لكل عبارة.`,
    surveyColPctYes: 'نسبة «نعم»',
    surveyTotalAvgLabel: (n: number) => `المتوسط العام (ن=${n})`,
    surveyOpenAnswerLabel: 'نموذج إجابة طلابية:',
    categorizedRecsHeading: 'جدول (4): التوصيات المصنفة حسب الفئات المستهدفة',
    findingsHeading: 'أبرز النتائج المستخلصة من الأسئلة الخمسة',
    recommendationsHeading: 'مقترحات تطبيقية إضافية',
    curriculumKicker: 'الربط بالمنهج الدراسي — الصف الثاني بكالوريا',
    tableCurriculumCaption: 'جدول (5): مصفوفة ربط نتائج البحث بمنهج الصف الثاني بكالوريا',
    curriculumColTopic: 'محور منهج ثانية بكالوريا',
    curriculumColInsight: 'ربط المعلومات التي جمعناها في البحث',
    curriculumClosingLabel: 'خلاصة الربط بالمنهج',
    referencesHeading: 'المصادر والمراجع',
    headerTitle: (title: string) => truncateHeaderTitle(title, 64),
    footerPageContent: '"صفحة " counter(page) " من " counter(pages)',
  };
}

function buildSubQuestionAssignmentRows(
  input: PdfRenderInput,
  formsLang: ResearchLanguage,
  paper?: GeneratedResearchPaper
): string {
  const ownerMap = resolveQuestionOwnerNames(
    {
      participationMode: input.participationMode,
      participants: input.participants,
      studentName: input.studentName,
    },
    formsLang
  );
  const literalByQuestion = new Map<number, string>();
  const validLiteralNames: string[] = [];
  for (const p of input.participants || []) {
    const cleanLiteral = preserveLiteralUserText(p?.name);
    if (
      !cleanLiteral ||
      isEmptyOrNoSubQuestion(cleanLiteral) ||
      isDisallowedPlaceholderName(cleanLiteral)
    ) {
      continue;
    }
    validLiteralNames.push(cleanLiteral);
    for (const qNum of p?.questionNumbers || []) {
      if (!literalByQuestion.has(qNum)) {
        literalByQuestion.set(qNum, cleanLiteral);
      }
    }
  }
  const literalStudentFallback =
    validLiteralNames[0] ||
    (!isEmptyOrNoSubQuestion(input.studentName) &&
    !isDisallowedPlaceholderName(input.studentName)
      ? preserveLiteralUserText(input.studentName)
      : '');
  const cleanParticipants = getNormalizedResearchParticipants(input, formsLang);
  const fallbackName =
    literalStudentFallback || cleanParticipants[0]?.name || '';
  const rows: Array<{ label: string; question: string }> = [];
  for (let q = 1; q <= settings.QUESTIONS_COUNT; q += 1) {
    const rawQText =
      paper?.mabāhith?.[q - 1]?.questionText?.trim() ||
      input.questions?.[q - 1] ||
      '';
    const qText = isEmptyOrNoSubQuestion(rawQText)
      ? preserveLiteralUserText(paper?.mabāhith?.[q - 1]?.mabhathTitle || '')
      : preserveLiteralUserText(rawQText);
    if (!qText || isEmptyOrNoSubQuestion(qText)) {
      continue;
    }
    const ownerName =
      literalByQuestion.get(q) || ownerMap.get(q) || fallbackName;
    rows.push({
      label: `${q}. ${ownerName}`,
      question: qText,
    });
  }

  return rows
    .map(
      (r) => `
      <tr>
        <td class="assign-student-cell" dir="auto"><span class="handwritten-fill">${escapeHtml(r.label)}</span></td>
        <td class="assign-question-cell" dir="auto"><span class="handwritten-fill">${escapeHtml(r.question)}</span></td>
      </tr>
    `
    )
    .join('');
}

function deterministicHashInt(seed: string): number {
  const digest = crypto.createHash('sha256').update(seed).digest();
  return digest.readUInt32BE(0);
}

function normalizeTocTitleForCompare(raw: string): string {
  return String(raw || '')
    .replace(/[*_~`]+/g, '')
    .replace(/^(?:section|مبحث|المبحث)\s*[^:–—-]*[:–—-]\s*/i, '')
    .replace(/^\d+[.)]\s*/, '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[؟?!.,:«»"'()\-\u2013\u2014\s]+/g, ' ')
    .trim();
}

function isDuplicateTocQuestion(cleanTitle: string, cleanQuestion: string): boolean {
  const normTitle = normalizeTocTitleForCompare(cleanTitle);
  const normQuestion = normalizeTocTitleForCompare(cleanQuestion);
  if (!normQuestion) return true;
  if (
    normQuestion === normTitle ||
    normTitle.includes(normQuestion) ||
    normQuestion.includes(normTitle)
  ) {
    return true;
  }
  const titleWords = new Set(normTitle.split(' ').filter((w) => w.length >= 2));
  const qWords = normQuestion.split(' ').filter((w) => w.length >= 2);
  if (qWords.length >= 2 && titleWords.size >= 2) {
    const matched = qWords.filter((w) => titleWords.has(w)).length;
    if (matched / qWords.length >= 0.8) {
      return true;
    }
  }
  return false;
}

function stripLeadingTocNumber(raw: string): string {
  return String(raw || '').replace(/^\d+[.)]\s+/, '').trim();
}

function getNinePartCopy(lang: ResearchLanguage) {
  if (lang === 'EN' || lang === 'FOREIGN') {
    return {
      coverCountryLine: 'Arab Republic of Egypt',
      coverStudentSingular: 'Prepared by Student',
      coverStudentGroup: 'Prepared by Research Team',
      importanceHeading: 'Significance of the Topic',
      objectivesHeading: 'Research Objectives',
      tocTitle: 'Table of Contents',
      tocGroupFormTitle: 'Project & Team Information Form',
      tocGroupFormMeta: 'Group Project Data',
      tocIndividualFormsTitle: (n: number) => `Individual Work Plans & Timelines (${n})`,
      tocIndividualFormsMeta: (n: number) => `${n} Individual ${n === 1 ? 'Form' : 'Forms'}`,
      tocCoverTitle: 'Official Cover Page',
      tocCoverMeta: 'Cover Identity',
      tocTocTitle: 'Table of Contents & Task Distribution',
      tocTocMeta: 'Guide & Mapping',
      tocIntroTitle: 'Introduction & Research Methodology',
      tocIntroMeta: 'Significance, Objectives & Plan',
      tocMabahithTitle: 'The Five Research Chapters (Mabāhith 1–5)',
      tocMabahithMeta: '5 Analytical Chapters',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? 'Conclusion: Findings & Recommendations' : 'Shared Conclusion: Findings & Recommendations',
      tocConclusionMeta: 'Findings, Skills & Actions',
      tocRefsTitle: 'References & Sources',
      tocSurveyTitle: 'Field Study: Student Questionnaire',
      tocSurveyMeta: '11 Statements & 2 Open Questions',
      tocDistributionTitle: 'Team Assignment Distribution Table',
      distColStudent: 'Student Name',
      distColSubQ: 'Assigned Sub-Question',
      distColMabhath: 'Section / Chapter',
      distColPage: 'Page',
      sectionSourcesLabel: 'Sources Used by the Student in This Section:',
      findingsHeading: 'First: Key Findings',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? 'Second: Skills Acquired by the Student' : 'Second: Skills Acquired by the Team',
      recommendationsHeading: 'Third: Recommendations',
      recColCategory: 'Target Category',
      recColPoints: 'Actionable Recommendations',
      assignedStudentPrefix: 'Assigned Student:',
      signatureStudentLabel: 'Student Name & Signature:',
      signatureSupervisorLabel: 'Supervisor Approval:',
      timelineStages: [
        { phase: 'Stage 1', tasks: 'Preparation, sub-question selection & action plan drafting', status: 'Completed on schedule' },
        { phase: 'Stage 2', tasks: 'Collecting primary sources & reviewing Egyptian Knowledge Bank', status: 'Completed & verified' },
        { phase: 'Stage 3', tasks: 'Designing study tools & gathering classroom/field notes', status: 'Completed' },
        { phase: 'Stage 4', tasks: 'Analyzing data, drafting analysis & linking to Egyptian context', status: 'Completed' },
        { phase: 'Stage 5', tasks: 'Linguistic review, self-check & verifying [1]..[N] citations', status: 'Reviewed & approved' },
        { phase: 'Stage 6', tasks: 'Integrating section into final project & preparing submission', status: 'Ready for submission' },
      ],
    };
  }
  if (lang === 'FR') {
    return {
      coverCountryLine: 'République arabe d’Égypte',
      coverStudentSingular: 'Élaboré par l’élève',
      coverStudentGroup: 'Élaboré par l’équipe de recherche',
      importanceHeading: 'Importance du sujet',
      objectivesHeading: 'Objectifs de la recherche',
      tocTitle: 'Table des matières',
      tocGroupFormTitle: 'Fiche des données du projet et de l’équipe',
      tocGroupFormMeta: 'Données collectives',
      tocIndividualFormsTitle: (n: number) => `Fiches de travail individuel et calendrier (${n})`,
      tocIndividualFormsMeta: (n: number) => `${n} ${n === 1 ? 'fiche individuelle' : 'fiches individuelles'}`,
      tocCoverTitle: 'Page de garde officielle',
      tocCoverMeta: 'Couverture',
      tocTocTitle: 'Table des matières et répartition des tâches',
      tocTocMeta: 'Guide et répartition',
      tocIntroTitle: 'Introduction et méthodologie de recherche',
      tocIntroMeta: 'Importance, objectifs et méthode',
      tocMabahithTitle: 'Les cinq chapitres scientifiques (1–5)',
      tocMabahithMeta: '5 chapitres',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? 'Conclusion : Résultats et recommandations' : 'Conclusion commune : Résultats et recommandations',
      tocConclusionMeta: 'Résultats, compétences et conseils',
      tocRefsTitle: 'Sources et références académiques',
      tocSurveyTitle: 'Étude de terrain : Questionnaire des élèves',
      tocSurveyMeta: '11 affirmations et 2 questions ouvertes',
      tocDistributionTitle: 'Tableau de répartition des membres sur les sous-questions',
      distColStudent: 'Nom de l’élève',
      distColSubQ: 'Sous-question attribuée',
      distColMabhath: 'Chapitre',
      distColPage: 'Page',
      sectionSourcesLabel: 'Sources utilisées par l’élève dans cette partie :',
      findingsHeading: 'Premièrement : Les résultats',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? 'Deuxièmement : Compétences acquises par l’élève' : 'Deuxièmement : Compétences acquises par l’équipe',
      recommendationsHeading: 'Troisièmement : Les recommandations',
      recColCategory: 'Public cible',
      recColPoints: 'Recommandations pratiques',
      assignedStudentPrefix: 'Élève responsable :',
      signatureStudentLabel: 'Nom et signature de l’élève :',
      signatureSupervisorLabel: 'Validation de l’enseignant :',
      timelineStages: [
        { phase: 'Étape 1', tasks: 'Préparation, choix de la sous-question et plan d’action', status: 'Achevé à temps' },
        { phase: 'Étape 2', tasks: 'Collecte des sources primaires et consultation EKB', status: 'Achevé et vérifié' },
        { phase: 'Étape 3', tasks: 'Préparation des outils et recueil des observations', status: 'Achevé' },
        { phase: 'Étape 4', tasks: 'Analyse des données et rédaction contextualisée', status: 'Achevé' },
        { phase: 'Étape 5', tasks: 'Relecture linguistique et contrôle des citations [1]..[N]', status: 'Relu et validé' },
        { phase: 'Étape 6', tasks: 'Intégration finale et préparation à la remise', status: 'Prêt pour remise' },
      ],
    };
  }
  if (lang === 'DE') {
    return {
      coverCountryLine: 'Arabische Republik Ägypten',
      coverStudentSingular: 'Erstellt von (Schüler/in)',
      coverStudentGroup: 'Erstellt vom Forschungsteam',
      importanceHeading: 'Bedeutung des Themas',
      objectivesHeading: 'Forschungsziele',
      tocTitle: 'Inhaltsverzeichnis',
      tocGroupFormTitle: 'Projekt- und Teamdatenblatt',
      tocGroupFormMeta: 'Gruppendaten',
      tocIndividualFormsTitle: (n: number) => `Einzelarbeitsformulare & Zeitpläne (${n})`,
      tocIndividualFormsMeta: (n: number) => `${n} Einzelformular(e)`,
      tocCoverTitle: 'Offizielles Deckblatt',
      tocCoverMeta: 'Deckblatt',
      tocTocTitle: 'Inhaltsverzeichnis & Aufgabenverteilung',
      tocTocMeta: 'Übersicht & Verteilung',
      tocIntroTitle: 'Einleitung und Forschungsmethodik',
      tocIntroMeta: 'Bedeutung, Ziele & Methode',
      tocMabahithTitle: 'Die fünf Forschungsabschnitte (1–5)',
      tocMabahithMeta: '5 Kapitel',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? 'Fazit: Ergebnisse und Empfehlungen' : 'Gemeinsames Fazit: Ergebnisse und Empfehlungen',
      tocConclusionMeta: 'Ergebnisse, Kompetenzen & Empfehlungen',
      tocRefsTitle: 'Quellen und Literaturverzeichnis',
      tocSurveyTitle: 'Feldstudie: Schülerfragebogen',
      tocSurveyMeta: '11 Aussagen und 2 offene Fragen',
      tocDistributionTitle: 'Verteilungstabelle der Teammitglieder auf Teilfragen',
      distColStudent: 'Schülername',
      distColSubQ: 'Zugewiesene Teilfrage',
      distColMabhath: 'Forschungsabschnitt',
      distColPage: 'Seite',
      sectionSourcesLabel: 'Vom Schüler genutzte Quellen in diesem Teil:',
      findingsHeading: 'Erstens: Die Ergebnisse',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? 'Zweitens: Erworbene Kompetenzen des Schülers' : 'Zweitens: Erworbene Kompetenzen des Teams',
      recommendationsHeading: 'Drittens: Empfehlungen',
      recColCategory: 'Zielgruppe',
      recColPoints: 'Konkrete Empfehlungen',
      assignedStudentPrefix: 'Zuständiger Schüler:',
      signatureStudentLabel: 'Name und Unterschrift:',
      signatureSupervisorLabel: 'Unterschrift der Lehrkraft:',
      timelineStages: [
        { phase: 'Phase 1', tasks: 'Vorbereitung, Teilfragenwahl & Arbeitsplan', status: 'Fristgerecht erledigt' },
        { phase: 'Phase 2', tasks: 'Quellensammlung & Auswertung der EKB-Materialien', status: 'Geprüft & erfasst' },
        { phase: 'Phase 3', tasks: 'Erstellung der Werkzeuge & Schulbeobachtungen', status: 'Abgeschlossen' },
        { phase: 'Phase 4', tasks: 'Datenanalyse, Ausarbeitung & Ägypten-Bezug', status: 'Abgeschlossen' },
        { phase: 'Phase 5', tasks: 'Sprachprüfung & Kontrolle der Quellenangaben [1]..[N]', status: 'Geprüft' },
        { phase: 'Phase 6', tasks: 'Zusammenführung im Endbericht & Abgabe', status: 'Abgabebereit' },
      ],
    };
  }
  if (lang === 'IT') {
    return {
      coverCountryLine: 'Repubblica Araba d’Egitto',
      coverStudentSingular: 'Elaborato dallo studente',
      coverStudentGroup: 'Elaborato dal team di ricerca',
      importanceHeading: 'Importanza del tema',
      objectivesHeading: 'Obiettivi della ricerca',
      tocTitle: 'Indice dei Contenuti',
      tocGroupFormTitle: 'Scheda dei dati del progetto e del team',
      tocGroupFormMeta: 'Dati collettivi',
      tocIndividualFormsTitle: (n: number) => `Moduli individuali e cronoprogramma (${n})`,
      tocIndividualFormsMeta: (n: number) => `${n} ${n === 1 ? 'modulo individuale' : 'moduli individuali'}`,
      tocCoverTitle: 'Frontespizio ufficiale',
      tocCoverMeta: 'Copertina',
      tocTocTitle: 'Indice e distribuzione dei compiti',
      tocTocMeta: 'Guida e ripartizione',
      tocIntroTitle: 'Introduzione e metodologia di ricerca',
      tocIntroMeta: 'Importanza, obiettivi e metodo',
      tocMabahithTitle: 'I cinque capitoli scientifici (1–5)',
      tocMabahithMeta: '5 capitoli',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? 'Conclusione: Risultati e raccomandazioni' : 'Conclusione comune: Risultati e raccomandazioni',
      tocConclusionMeta: 'Risultati, competenze e proposte',
      tocRefsTitle: 'Fonti e Bibliografia',
      tocSurveyTitle: 'Studio sul campo: Questionario per gli studenti',
      tocSurveyMeta: '11 affermazioni e 2 domande aperte',
      tocDistributionTitle: 'Tabella di assegnazione dei membri alle sotto-domande',
      distColStudent: 'Nome dello studente',
      distColSubQ: 'Sotto-domanda assegnata',
      distColMabhath: 'Capitolo',
      distColPage: 'Pagina',
      sectionSourcesLabel: 'Fonti consultate dallo studente in questa parte:',
      findingsHeading: 'Primo: I risultati',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? 'Secondo: Competenze acquisite dallo studente' : 'Secondo: Competenze acquisite dal team',
      recommendationsHeading: 'Terzo: Raccomandazioni',
      recColCategory: 'Destinatari',
      recColPoints: 'Proposte operative',
      assignedStudentPrefix: 'Studente incaricato:',
      signatureStudentLabel: 'Nome e firma dello studente:',
      signatureSupervisorLabel: 'Firma del docente:',
      timelineStages: [
        { phase: 'Fase 1', tasks: 'Preparazione, scelta sotto-domanda e piano di lavoro', status: 'Completato' },
        { phase: 'Fase 2', tasks: 'Raccolta fonti primarie e ricerca EKB', status: 'Verificato' },
        { phase: 'Fase 3', tasks: 'Strumenti di indagine e raccolta note scolastiche', status: 'Completato' },
        { phase: 'Fase 4', tasks: 'Analisi dei dati e redazione contestualizzata', status: 'Completato' },
        { phase: 'Fase 5', tasks: 'Revisione linguistica e controllo citazioni [1]..[N]', status: 'Approvato' },
        { phase: 'Fase 6', tasks: 'Integrazione nel progetto finale e consegna', status: 'Pronto' },
      ],
    };
  }
  if (lang === 'ES') {
    return {
      coverCountryLine: 'República Árabe de Egipto',
      coverStudentSingular: 'Elaborado por el estudiante',
      coverStudentGroup: 'Elaborado por el equipo investigador',
      importanceHeading: 'Importancia del tema',
      objectivesHeading: 'Objetivos de la investigación',
      tocTitle: 'Índice de Contenidos',
      tocGroupFormTitle: 'Ficha de datos del proyecto y del equipo',
      tocGroupFormMeta: 'Datos del grupo',
      tocIndividualFormsTitle: (n: number) => `Formularios individuales y cronograma (${n})`,
      tocIndividualFormsMeta: (n: number) => `${n} ${n === 1 ? 'ficha individual' : 'fichas individuales'}`,
      tocCoverTitle: 'Portada oficial',
      tocCoverMeta: 'Portada',
      tocTocTitle: 'Índice y distribución de tareas',
      tocTocMeta: 'Guía y reparto',
      tocIntroTitle: 'Introducción y metodología de investigación',
      tocIntroMeta: 'Importancia, objetivos y método',
      tocMabahithTitle: 'Los cinco capítulos científicos (1–5)',
      tocMabahithMeta: '5 capítulos',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? 'Conclusión: Resultados y recomendaciones' : 'Conclusión conjunta: Resultados y recomendaciones',
      tocConclusionMeta: 'Resultados, competencias y propuestas',
      tocRefsTitle: 'Fuentes y Bibliografía',
      tocSurveyTitle: 'Estudio de campo: Cuestionario estudiantil',
      tocSurveyMeta: '11 enunciados y 2 preguntas abiertas',
      tocDistributionTitle: 'Tabla de asignación de integrantes a las subpreguntas',
      distColStudent: 'Estudiante',
      distColSubQ: 'Subpregunta asignada',
      distColMabhath: 'Capítulo',
      distColPage: 'Página',
      sectionSourcesLabel: 'Fuentes consultadas por el estudiante en esta parte:',
      findingsHeading: 'Primero: Resultados',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? 'Segundo: Competencias adquiridas por el estudiante' : 'Segundo: Competencias adquiridas por el equipo',
      recommendationsHeading: 'Tercero: Recomendaciones',
      recColCategory: 'Sector',
      recColPoints: 'Propuestas prácticas',
      assignedStudentPrefix: 'Estudiante asignado:',
      signatureStudentLabel: 'Nombre y firma del estudiante:',
      signatureSupervisorLabel: 'Visto bueno del docente:',
      timelineStages: [
        { phase: 'Etapa 1', tasks: 'Preparación, subpregunta y plan de trabajo', status: 'Completado' },
        { phase: 'Etapa 2', tasks: 'Recopilación de fuentes primarias y revisión EKB', status: 'Verificado' },
        { phase: 'Etapa 3', tasks: 'Diseño de herramientas y notas de campo', status: 'Completado' },
        { phase: 'Etapa 4', tasks: 'Análisis de datos y redacción aplicada', status: 'Completado' },
        { phase: 'Etapa 5', tasks: 'Revisión lingüística y control de citas [1]..[N]', status: 'Aprobado' },
        { phase: 'Etapa 6', tasks: 'Integración final y preparación de entrega', status: 'Listo' },
      ],
    };
  }
  if (lang === 'ZH') {
    return {
      coverCountryLine: '阿拉伯埃及共和国',
      coverStudentSingular: '研究学生',
      coverStudentGroup: '研究团队成员',
      importanceHeading: '选题意义与重要性',
      objectivesHeading: '研究目标',
      tocTitle: '目录',
      tocGroupFormTitle: '项目与研究团队信息表',
      tocGroupFormMeta: '团队填报表',
      tocIndividualFormsTitle: (n: number) => `个人研究分工与进度表（${n} 份）`,
      tocIndividualFormsMeta: (n: number) => `共 ${n} 份个人表`,
      tocCoverTitle: '官方研究封面',
      tocCoverMeta: '研究封面',
      tocTocTitle: '目录与团队任务分工表',
      tocTocMeta: '导航与分工',
      tocIntroTitle: '引言与研究方法',
      tocIntroMeta: '意义、目标与方法',
      tocMabahithTitle: '五大核心研究章节（1–5）',
      tocMabahithMeta: '5 个专题',
      tocConclusionTitle: (isSingle: boolean) =>
        isSingle ? '结论：主要发现与建议' : '共同结论：主要发现与建议',
      tocConclusionMeta: '结论、能力提升与建议',
      tocRefsTitle: '参考文献与资料来源',
      tocSurveyTitle: '实地调查：学生问卷调查表',
      tocSurveyMeta: '11 道陈述题与 2 道开放题',
      tocDistributionTitle: '成员与分研究问题分工总表',
      distColStudent: '学生姓名',
      distColSubQ: '负责的分研究问题',
      distColMabhath: '对应章节',
      distColPage: '页码',
      sectionSourcesLabel: '本部分参考资料来源：',
      findingsHeading: '第一部分：研究结论',
      skillsHeading: (isSingle: boolean) =>
        isSingle ? '第二部分：学生通过项目获得的能力提升' : '第二部分：研究团队通过项目获得的能力提升',
      recommendationsHeading: '第三部分：可行性建议',
      recColCategory: '建议对象',
      recColPoints: '具体实践建议',
      assignedStudentPrefix: '负责学生：',
      signatureStudentLabel: '学生姓名与签名：',
      signatureSupervisorLabel: '指导教师审阅签字：',
      timelineStages: [
        { phase: '阶段 1', tasks: '前期准备、确定分研究问题并制定行动计划', status: '按期完成' },
        { phase: '阶段 2', tasks: '检索第一手文献并查阅埃及知识库资料', status: '核查完成' },
        { phase: '阶段 3', tasks: '设计研究工具并记录校园实地观察', status: '已完成' },
        { phase: '阶段 4', tasks: '分析数据并结合埃及现实撰写正文', status: '已完成' },
        { phase: '阶段 5', tasks: '语言润色并核对正文引用标注 [1]..[N]', status: '审核通过' },
        { phase: '阶段 6', tasks: '汇总章节并准备最终提交', status: '准备就绪' },
      ],
    };
  }

  return {
    coverCountryLine: 'جمهورية مصر العربية',
    coverStudentSingular: 'إعداد الطالب',
    coverStudentGroup: 'إعداد الفريق البحثي',
    importanceHeading: 'أهمية الموضوع',
    objectivesHeading: 'أهداف البحث',
    tocTitle: 'فهرس المحتويات',
    tocGroupFormTitle: 'استمارة بيانات المشروع والفريق',
    tocGroupFormMeta: 'بيانات المشروع وتوزيع الأسئلة',
    tocIndividualFormsTitle: (n: number) => `نماذج العمل الفردي والخريطة الزمنية (${n})`,
    tocIndividualFormsMeta: (n: number) => `${n === 1 ? 'نموذج فردي مستقل' : `${n} نماذج فردية مستقلة`}`,
    tocCoverTitle: 'صفحة الغلاف الرسمية',
    tocCoverMeta: 'بيانات البحث الرسمية',
    tocTocTitle: 'فهرس المحتويات وتوزيع المهام',
    tocTocMeta: 'دليل الأقسام والمباحث',
    tocIntroTitle: 'المقدمة ومنهجية البحث',
    tocIntroMeta: 'الأهمية والأهداف والمنهجية',
    tocMabahithTitle: 'المباحث العلمية الخمسة',
    tocMabahithMeta: '5 محاور بحثية متكاملة',
    tocConclusionTitle: (isSingle: boolean) =>
      isSingle ? 'الخلاصة: النتائج والتوصيات' : 'الخلاصة المشتركة: النتائج والتوصيات',
    tocConclusionMeta: 'النتائج والمهارات والتوصيات',
    tocRefsTitle: 'المصادر والمراجع',
    tocSurveyTitle: 'الدراسة الميدانية: استبيان الطلاب',
    tocSurveyMeta: '11 عبارة وسؤالان مفتوحان',
    tocDistributionTitle: 'جدول توزيع الأعضاء على الأسئلة الفرعية',
    distColStudent: 'اسم الطالب',
    distColSubQ: 'السؤال الفرعي المسند إليه',
    distColMabhath: 'عنوان المبحث',
    distColPage: 'الصفحة',
    sectionSourcesLabel: 'المصادر التي اعتمد عليها الطالب في هذا الجزء:',
    findingsHeading: 'أولاً: النتائج',
    skillsHeading: (isSingle: boolean) =>
      isSingle ? 'ثانياً: المهارات التي اكتسبها الطالب من المشروع' : 'ثانياً: المهارات التي اكتسبها الفريق من المشروع',
    recommendationsHeading: 'ثالثاً: التوصيات',
    recColCategory: 'الفئة المستهدفة',
    recColPoints: 'التوصيات العملية',
    assignedStudentPrefix: 'الطالب المكلف به:',
    signatureStudentLabel: 'اسم الطالب وتوقيعه:',
    signatureSupervisorLabel: 'اعتماد المعلم المشرف:',
    timelineStages: [
      { phase: '1', tasks: 'التهيئة وتحديد السؤال الفرعي وصياغة خطة العمل', status: 'تم التنفيذ في الموعد' },
      { phase: '2', tasks: 'جمع المصادر الأولية ومراجعة بنك المعرفة المصري', status: 'تم التوثيق والمراجعة' },
      { phase: '3', tasks: 'تصميم أدوات البحث وجمع البيانات والملاحظات الميدانية', status: 'تم الإنجاز' },
      { phase: '4', tasks: 'تحليل البيانات وكتابة محاور المبحث والربط بالواقع المصري', status: 'تمت الصياغة' },
      { phase: '5', tasks: 'المراجعة اللغوية والعلمية وتدقيق التوثيق [1]..[N]', status: 'تمت المراجعة الذاتية' },
      { phase: '6', tasks: 'دمج المبحث في البحث النهائي والاستعداد للتسليم', status: 'جاهز للتسليم' },
    ],
  };
}

function buildIndividualTimelineRows(
  projectStart: Date,
  projectDeadline: Date,
  formsLang: ResearchLanguage
): Array<{ phase: string; tasks: string; status: string; start: string; due: string }> {
  const stageMeta = getNinePartCopy(formsLang).timelineStages;
  const totalDays = Math.max(
    18,
    Math.round((projectDeadline.getTime() - projectStart.getTime()) / (24 * 60 * 60 * 1000))
  );
  const splits = [
    [0, Math.round(totalDays * 0.13)],
    [Math.round(totalDays * 0.13) + 1, Math.round(totalDays * 0.31)],
    [Math.round(totalDays * 0.31) + 1, Math.round(totalDays * 0.51)],
    [Math.round(totalDays * 0.51) + 1, Math.round(totalDays * 0.74)],
    [Math.round(totalDays * 0.74) + 1, Math.round(totalDays * 0.90)],
    [Math.round(totalDays * 0.90) + 1, totalDays],
  ];

  return stageMeta.map((st, idx) => {
    const [dStart, dEnd] = splits[idx] || [0, totalDays];
    return {
      phase: st.phase,
      tasks: st.tasks,
      status: st.status,
      start: formatDateDmy(addDays(projectStart, dStart)),
      due: formatDateDmy(addDays(projectStart, Math.min(totalDays, Math.max(dStart + 1, dEnd)))),
    };
  });
}

function buildIndividualFormPagesHtml(params: {
  input: PdfRenderInput;
  paper: GeneratedResearchPaper;
  formsLang: ResearchLanguage;
  formsCopy: ReturnType<typeof getLocaleCopy>;
  formsNineCopy: ReturnType<typeof getNinePartCopy>;
  officialHeaderHtml: string;
  formsTeamName: string;
  mainQuestion: string;
  projectStart: Date;
  projectDeadline: Date;
}): string {
  const {
    input,
    paper,
    formsLang,
    formsCopy,
    formsNineCopy,
    officialHeaderHtml,
    formsTeamName,
    mainQuestion,
    projectStart,
    projectDeadline,
  } = params;

  const rawMembers = getNormalizedResearchParticipants(input, formsLang);
  const seenMemberKeys = new Set<string>();
  const uniqueMembers: Array<{ name: string; questionNumbers: number[] }> = [];
  for (const m of rawMembers) {
    const key = normalizeTocTitleForCompare(m.name);
    if (!key || seenMemberKeys.has(key)) continue;
    seenMemberKeys.add(key);
    uniqueMembers.push({
      name: m.name,
      questionNumbers: m.questionNumbers || [],
    });
  }
  if (uniqueMembers.length === 0) {
    const fallbackName =
      preserveLiteralUserText(input.studentName) ||
      (formsLang === 'AR' ? 'الطالب الباحث' : 'Student Researcher');
    uniqueMembers.push({
      name: fallbackName,
      questionNumbers: [1, 2, 3, 4, 5],
    });
  }

  const plans = paper.ministryMeta?.individualPlans || [];
  const timelineRows = buildIndividualTimelineRows(projectStart, projectDeadline, formsLang);

  return uniqueMembers
    .map((member, memberIdx) => {
      const memberQSet = new Set(member.questionNumbers || []);
      let matchedPlans = plans.filter((pl) =>
        (pl.questionNumbers || []).some((qn) => memberQSet.has(qn))
      );
      if (matchedPlans.length === 0) {
        const normName = normalizeTocTitleForCompare(member.name);
        matchedPlans = plans.filter(
          (pl) => normalizeTocTitleForCompare(pl.studentLabel) === normName
        );
      }
      if (matchedPlans.length === 0 && plans.length > 0) {
        matchedPlans = [plans[memberIdx % plans.length]];
      }

      const assignedQuestionsText =
        matchedPlans
          .map((pl) => pl.assignedSubQuestion?.trim())
          .filter(Boolean)
          .join(matchedPlans.length > 1 ? ' — ' : '') ||
        (member.questionNumbers || [])
          .map((qn) => {
            const qTxt =
              paper.mabāhith?.[qn - 1]?.questionText?.trim() ||
              input.questions?.[qn - 1]?.trim() ||
              '';
            return qTxt ? `(${qn}) ${qTxt}` : '';
          })
          .filter(Boolean)
          .join(' — ');

      const uniqueJoin = (values: Array<string | undefined>, limit = 2): string => {
        const out: string[] = [];
        const seen = new Set<string>();
        for (const raw of values) {
          const clean = String(raw || '').trim();
          if (!clean) continue;
          const k = normalizeTocTitleForCompare(clean).slice(0, 48);
          if (!seen.has(k)) {
            seen.add(k);
            out.push(clean);
            if (out.length >= limit) break;
          }
        }
        return out.join(' / ');
      };

      const toolsText = uniqueJoin(matchedPlans.map((p) => p.tools), 2);
      const justifText = uniqueJoin(matchedPlans.map((p) => p.toolJustification), 1);
      const sampleText = uniqueJoin(matchedPlans.map((p) => p.sampleOrTimeframe), 1);
      const sourcesText = uniqueJoin(matchedPlans.map((p) => p.primarySources), 2);
      const challengesText = uniqueJoin(matchedPlans.map((p) => p.potentialChallenges), 1);

      const tlRowsHtml = timelineRows
        .map(
          (row) => `
          <tr>
            <td><span class="handwritten-fill">${escapeHtml(row.phase)}</span></td>
            <td class="timeline-tasks-cell"><span class="handwritten-fill">${escapeHtml(row.tasks)}</span></td>
            <td><span class="handwritten-fill">${escapeHtml(row.status)}</span></td>
            <td class="tabular-num"><span class="handwritten-fill">${escapeHtml(row.start)}</span></td>
            <td class="tabular-num"><span class="handwritten-fill">${escapeHtml(row.due)}</span></td>
          </tr>
        `
        )
        .join('');

      return `
  <section id="sec-individual-${memberIdx + 1}" class="individual-project-page">
    ${officialHeaderHtml}
    <div class="ministry-directive-line ministry-individual-banner">${escapeHtml(formsCopy.individualBadge)}</div>

    <div class="cover-flow-fields ind-meta-block">
      <div class="cover-pair-row">
        <div class="cover-pair-start">
          <span class="cover-field-label">${escapeHtml(formsCopy.studentNameLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml(member.name)}</span>
        </div>
        <div class="cover-pair-end">
          <span class="cover-field-label">${escapeHtml(formsCopy.researchGroupLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml(formsTeamName)}</span>
        </div>
      </div>
      <div class="cover-single-line">
        <span class="cover-field-label">${escapeHtml(formsCopy.mainQuestionLabel)}:</span>
        <span class="handwritten-fill" dir="auto">${escapeHtml(mainQuestion)}</span>
      </div>
    </div>

    <div class="blue-subheading ind-subheading">${escapeHtml(formsCopy.phase1Heading)}</div>
    <table class="assign-table individual-table">
      <thead>
        <tr>
          <th style="width: 31%;">${escapeHtml(formsCopy.planColQuestion)}</th>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(assignedQuestionsText)}</span></td>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td class="assign-student-cell">${escapeHtml(formsCopy.planColTools)}</td>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(toolsText)}</span></td>
        </tr>
        <tr>
          <td class="assign-student-cell">${escapeHtml(formsCopy.planColJustification)}</td>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(justifText)}</span></td>
        </tr>
        <tr>
          <td class="assign-student-cell">${escapeHtml(formsCopy.planColSample)}</td>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(sampleText)}</span></td>
        </tr>
        <tr>
          <td class="assign-student-cell">${escapeHtml(formsCopy.planColPrimarySources)}</td>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(sourcesText)}</span></td>
        </tr>
        <tr>
          <td class="assign-student-cell">${escapeHtml(formsCopy.planColChallenges)}</td>
          <td><span class="handwritten-fill" dir="auto">${escapeHtml(challengesText)}</span></td>
        </tr>
      </tbody>
    </table>

    <div class="blue-subheading ind-subheading">${escapeHtml(formsCopy.timelineHeading)}</div>
    <p class="timeline-caption">${escapeHtml(formsCopy.timelineNote)}</p>
    <table class="timeline-table">
      <thead>
        <tr>
          <th style="width: 9%;">${escapeHtml(formsCopy.tlColPhase)}</th>
          <th style="width: 37%;">${escapeHtml(formsCopy.tlColTasks)}</th>
          <th style="width: 24%;">${escapeHtml(formsCopy.tlColStatus)}</th>
          <th style="width: 15%;">${escapeHtml(formsCopy.tlColStart)}</th>
          <th style="width: 15%;">${escapeHtml(formsCopy.tlColDue)}</th>
        </tr>
      </thead>
      <tbody>
        ${tlRowsHtml}
      </tbody>
    </table>

    <div class="individual-signature-row">
      <span><strong>${escapeHtml(formsNineCopy.signatureStudentLabel)}</strong> ....................................</span>
      <span><strong>${escapeHtml(formsNineCopy.signatureSupervisorLabel)}</strong> ....................................</span>
    </div>
  </section>
      `;
    })
    .join('\n');
}

export function buildResearchHtml(
  input: PdfRenderInput,
  paper: GeneratedResearchPaper,
  lang: ResearchLanguage,
  params: {
    bodyFontPt: number;
    lineHeight: number;
    paragraphGapPt: number;
    pageMarginMm: number;
    breakEachMabhath: boolean;
    compactCards: boolean;
    splitConclusionPage?: boolean;
  },
  specOverride?: ResearchLanguageSpec
): string {
  const resolvedSpec =
    specOverride ??
    resolveResearchLanguageSpec(input.subject, {
      studySystem: input.studySystem,
      trackLabel: input.trackLabel,
      schoolName: input.schoolName,
    });
  const copy = getLocaleCopy(lang);
  const useArabicForms = Boolean(resolvedSpec.keepMinistryFormsArabic && copy.isLtr);
  const formsLang: ResearchLanguage = useArabicForms ? 'AR' : lang;
  const formsCopy = useArabicForms ? getLocaleCopy('AR') : copy;

  const fontCss = buildFontFaceCss();
  const localizedSubject = getLocalizedSubjectLabel(input.subject, lang);
  const localizedTitle = sanitizeResearchTextForLang(input.researchTitle, lang);
  const cleanOptionalUserField = (raw: string | null | undefined): string => {
    const literal = preserveLiteralUserText(raw);
    if (
      !literal ||
      isEmptyOrNoSubQuestion(literal) ||
      isDisallowedPlaceholderName(literal)
    ) {
      return '';
    }
    return literal;
  };

  const literalSchool = cleanOptionalUserField(input.schoolName);
  const literalAdmin = cleanOptionalUserField(input.educationalAdmin);

  const formsSubject = useArabicForms
    ? getLocalizedSubjectLabel(input.subject, 'AR')
    : localizedSubject;
  const formsTitle =
    useArabicForms && hasArabicScript(input.researchTitle)
      ? preserveLiteralUserText(input.researchTitle)
      : paper.introduction?.title && useArabicForms
        ? localizedTitle
        : localizedTitle;
  const formsSchool =
    literalSchool || cleanOptionalUserField(sanitizeResearchTextForLang(input.schoolName, formsLang));
  const formsAdmin =
    literalAdmin || cleanOptionalUserField(sanitizeResearchTextForLang(input.educationalAdmin, formsLang));
  const cleanSupervisor = cleanOptionalUserField(input.supervisorName);
  const formsSupervisorDisplay = cleanSupervisor || formsCopy.supervisorPlaceholder;

  const parsedCreated = input.createdAt ? new Date(input.createdAt) : new Date();
  const projectStart = Number.isNaN(parsedCreated.getTime())
    ? new Date()
    : parsedCreated;
  const projectDeadline = addDays(projectStart, 111); // ~16 weeks academic term window

  const meta = paper.ministryMeta!;
  const cleanMetaTeamName = cleanOptionalUserField(meta.teamName);
  const formsTeamName = cleanOptionalUserField(input.teamName) || cleanMetaTeamName || localizedTitle;
  const survey = paper.fieldSurvey!;

  const formsMembers = getNormalizedResearchParticipants(input, formsLang);
  const teamCountText =
    input.participationMode === 'INDIVIDUAL' || formsMembers.length <= 1
      ? formsCopy.teamSizeIndividual
      : formsCopy.teamSizeGroup(formsMembers.length);

  const coverParticipantNames = Array.from(
    new Set(
      (input.participants || [])
        .map((p) => cleanOptionalUserField(p?.name))
        .filter(Boolean)
    )
  );
  const coverStudentPrimary =
    coverParticipantNames.length > 0
      ? coverParticipantNames.join(' — ')
      : cleanOptionalUserField(input.studentName) || formsMembers[0]?.name || formsTeamName;
  const coverSchoolAdminLine = [formsSchool, formsAdmin].filter(Boolean).join(' — ');
  const coverCohortText = [copy.headerLine1, input.trackLabel ? preserveLiteralUserText(input.trackLabel) : '']
    .filter(Boolean)
    .join(' · ');

  const officialHeaderHtml = `
    <div class="ministry-official-header">
      <div class="ministry-h1">${escapeHtml(formsCopy.headerLine1)}</div>
      <div class="ministry-h2">${escapeHtml(formsCopy.headerLine2)}</div>
      <div class="ministry-h3">${escapeHtml(formsCopy.headerLine3)}</div>
    </div>
  `;

  const safeOwnerMapForLabels = resolveQuestionOwnerNames(input, lang);
  const cleanStudentFallbackForLabel =
    preserveLiteralUserText(
      (input.participants || []).find(
        (p) =>
          preserveLiteralUserText(p?.name) &&
          !isEmptyOrNoSubQuestion(p?.name) &&
          !isDisallowedPlaceholderName(p?.name)
      )?.name
    ) ||
    (!isEmptyOrNoSubQuestion(input.studentName)
      ? preserveLiteralUserText(input.studentName)
      : '') ||
    (lang === 'EN' ? 'Student Researcher' : 'الطالب الباحث');

  const safeAssignedLabel = (m: GeneratedResearchPaper['mabāhith'][number]): string => {
    const raw = String(m.assignedStudentLabel || '').trim();
    const afterColon = raw.includes(':') ? raw.split(':').slice(1).join(':').trim() : raw;
    if (
      raw &&
      !isEmptyOrNoSubQuestion(afterColon) &&
      !/(?:^|[\s:])(?:لا\s*يوجد|لا\s*توجد|غير\s*محدد)(?:[\s]|$)/i.test(afterColon)
    ) {
      return raw;
    }
    const owner = safeOwnerMapForLabels.get(m.questionNumber) || cleanStudentFallbackForLabel;
    if (lang === 'EN' || lang === 'FOREIGN') return `Assigned Student: ${owner}`;
    if (lang === 'FR') return `Étudiant(s) responsable(s) : ${owner}`;
    if (lang === 'DE') return `Zuständige(r) Schüler(in): ${owner}`;
    if (lang === 'IT') return `Studente responsabile: ${owner}`;
    if (lang === 'ES') return `Estudiante responsable: ${owner}`;
    if (lang === 'ZH') return `负责学生：${owner}`;
    return `الطالب المسؤول عن هذا المبحث: ${owner}`;
  };

  const nineCopy = getNinePartCopy(lang);
  const formsNineCopy = useArabicForms ? getNinePartCopy('AR') : nineCopy;
  const uniqueMemberCount = (() => {
    const s = new Set(formsMembers.map((m) => normalizeTocTitleForCompare(m.name)).filter(Boolean));
    return Math.max(1, s.size || (input.participationMode === 'INDIVIDUAL' ? 1 : formsMembers.length));
  })();
  const isSingleStudentDoc = input.participationMode === 'INDIVIDUAL' || uniqueMemberCount <= 1;

  const individualFormsHtml = buildIndividualFormPagesHtml({
    input,
    paper,
    formsLang,
    formsCopy,
    formsNineCopy,
    officialHeaderHtml,
    formsTeamName,
    mainQuestion: meta.mainResearchQuestion,
    projectStart,
    projectDeadline,
  });

  const tocMabahithRows = paper.mabāhith
    .map((m, idx) => {
      const cleanTitle = stripLeadingTocNumber(m.mabhathTitle || '');
      const rawQuestion = String(m.questionText || '').trim();
      const cleanQuestion = isEmptyOrNoSubQuestion(rawQuestion) ? '' : rawQuestion;
      const showSubQuestion =
        Boolean(cleanQuestion) && !isDuplicateTocQuestion(cleanTitle, cleanQuestion);
      const secId = `sec-mabhath-${m.questionNumber || idx + 1}`;

      return `
      <a class="toc-link" href="#${secId}">
        <div class="toc-row toc-sub-row">
          <div class="toc-title">
            <strong>6.${idx + 1}. ${escapeHtml(cleanTitle)}</strong>
            ${showSubQuestion ? `<div class="toc-sub" dir="auto">${escapeHtml(cleanQuestion)}</div>` : ''}
          </div>
          <div class="toc-meta">
            <span class="toc-meta-text" dir="auto">${escapeHtml(safeAssignedLabel(m))}</span>
            <span class="toc-page-num" data-toc-target="${secId}">—</span>
          </div>
        </div>
      </a>
    `;
    })
    .join('');

  const tocDistributionRows = paper.mabāhith
    .map((m, idx) => {
      const qNum = m.questionNumber || idx + 1;
      const secId = `sec-mabhath-${qNum}`;
      const owner = safeOwnerMapForLabels.get(qNum) || cleanStudentFallbackForLabel;
      const cleanTitle = stripLeadingTocNumber(m.mabhathTitle || '');
      const qText = isEmptyOrNoSubQuestion(m.questionText)
        ? cleanTitle
        : String(m.questionText || '').trim();

      return `
      <tr>
        <td class="dist-student-cell" dir="auto">${escapeHtml(owner)}</td>
        <td dir="auto">${escapeHtml(qText)}</td>
        <td dir="auto">${escapeHtml(cleanTitle)}</td>
        <td class="dist-page-cell">
          <a class="toc-inline-link" href="#${secId}">
            <span class="toc-page-num" data-toc-target="${secId}">—</span>
          </a>
        </td>
      </tr>
    `;
    })
    .join('');

  const mabāhithHtml = paper.mabāhith
    .map((m, idx) => {
      const qNum = m.questionNumber || idx + 1;
      const fallbackStyles = ['narrative', 'points', 'comparison', 'case_study', 'synthesis'] as const;
      const style = m.presentationStyle || fallbackStyles[idx % fallbackStyles.length];
      const closingHeading = m.closingHeading?.trim() || copy.takeawayTitle(qNum);

      const subsectionsHtml = m.subsections
        .map((sub, subIdx) => {
          const cleanLabel = String(sub.label || '').trim();
          const labelSep = /[:.\-–—]$/.test(cleanLabel) ? '' : ':';
          const cleanHeading = stripLeadingSubsectionPrefix(sub.heading || '');
          return `
          <div class="subsection" data-sub-idx="${subIdx + 1}">
            <h3 class="subsection-heading">
              ${cleanLabel ? `<span class="sub-label">${escapeHtml(cleanLabel + labelSep)}</span>` : ''}
              ${escapeHtml(cleanHeading)}
            </h3>
            ${sub.paragraphs
              .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
              .join('')}
          </div>
        `;
        })
        .join('');

      let styleSupplementHtml = '';
      if (style === 'points' && Array.isArray(m.bulletHighlights) && m.bulletHighlights.length > 0) {
        styleSupplementHtml = `
          <div class="word-highlights-box">
            <div class="word-supplement-title">${escapeHtml(copy.bulletHighlightsHeading)}</div>
            <ul class="bullet-list word-compact-list">
              ${m.bulletHighlights.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
            </ul>
          </div>
        `;
      } else if (
        style === 'comparison' &&
        m.comparisonTable &&
        Array.isArray(m.comparisonTable.rows) &&
        m.comparisonTable.rows.length > 0
      ) {
        styleSupplementHtml = `
          <div class="word-comparison-wrap">
            <div class="word-supplement-title">${escapeHtml(m.comparisonTable.caption || copy.comparisonFallbackCaption)}</div>
            <table class="word-comparison-table">
              <thead>
                <tr>
                  <th>${escapeHtml(m.comparisonTable.headers?.[0] || '')}</th>
                  <th>${escapeHtml(m.comparisonTable.headers?.[1] || '')}</th>
                </tr>
              </thead>
              <tbody>
                ${m.comparisonTable.rows
                  .map(
                    (row) => `
                  <tr>
                    <td class="comp-left-cell">${escapeHtml(row[0] || '')}</td>
                    <td>${escapeHtml(row[1] || '')}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `;
      } else if (style === 'case_study' && m.caseHighlight && m.caseHighlight.trim()) {
        styleSupplementHtml = `
          <div class="word-case-box">
            <div class="word-supplement-title">${escapeHtml(copy.caseHighlightHeading)}</div>
            <p class="body-paragraph" style="margin-bottom: 0;">${escapeHtml(m.caseHighlight)}</p>
          </div>
        `;
      }

      const closingBlockHtml =
        style === 'narrative' || style === 'case_study'
          ? `
          <div class="word-closing-plain">
            <div class="takeaway-title">${escapeHtml(closingHeading)}</div>
            <p class="takeaway-text">${escapeHtml(m.keyTakeaway)}</p>
          </div>
        `
          : style === 'synthesis'
            ? `
          <div class="takeaway-box word-closing-boxed">
            <div class="takeaway-title">${escapeHtml(closingHeading)}</div>
            <p class="takeaway-text">${escapeHtml(m.keyTakeaway)}</p>
          </div>
        `
            : `
          <div class="word-closing-ruled">
            <div class="takeaway-title">${escapeHtml(closingHeading)}</div>
            <p class="takeaway-text">${escapeHtml(m.keyTakeaway)}</p>
          </div>
        `;

      const sourcesText = (m.sectionSources || []).filter(Boolean).join(' · ');

      return `
        <section id="sec-mabhath-${qNum}" class="page-section mabhath-section mabhath-style-${escapeHtml(style)}" data-mabhath-index="${qNum}">
          <div class="mabhath-header">
            <div class="mabhath-header-top">
              <span class="mabhath-kicker">${escapeHtml(copy.sectionKicker(qNum))}</span>
              <span class="mabhath-student-line" dir="auto">${escapeHtml(safeAssignedLabel(m))}</span>
            </div>
            <h2 class="mabhath-title">${escapeHtml(m.mabhathTitle)}</h2>
            ${
              !isEmptyOrNoSubQuestion(m.questionText)
                ? `<div class="mabhath-question-box">
              <span class="q-label">${escapeHtml(copy.sectionQuestionLabel(qNum))}</span>
              <span class="q-text" dir="auto">${escapeHtml(m.questionText)}</span>
            </div>`
                : ''
            }
          </div>

          <div class="mabhath-body">
            ${
              m.introNote
                ? `<p class="mabhath-intro-note">${escapeHtml(m.introNote)}</p>`
                : ''
            }

            ${subsectionsHtml}
            ${styleSupplementHtml}
          </div>

          <div class="mabhath-closing-panel">
            ${closingBlockHtml}
            ${
              sourcesText
                ? `
            <div class="section-sources-box">
              <strong>${escapeHtml(nineCopy.sectionSourcesLabel)}</strong>
              <span dir="auto">${escapeHtml(sourcesText)}</span>
            </div>`
                : ''
            }
          </div>
        </section>
      `;
    })
    .join('');

  const surveyRowsHtml = survey.statements
    .slice(0, 11)
    .map(
      (stmt, idx) => `
      <tr>
        <td class="survey-idx survey-idx-num">${idx + 1}</td>
        <td class="survey-stmt" dir="${copy.dirAttr}">${escapeHtml(stmt)}</td>
        <td class="survey-choice">☐</td>
        <td class="survey-choice">☐</td>
        <td class="survey-choice">☐</td>
      </tr>
    `
    )
    .join('');

  const closedCount = Math.min(11, (survey.statements || []).length);
  const surveyOpenRowsHtml = (survey.openQuestions || [])
    .slice(0, 2)
    .map(
      (oq, idx) => `
      <tr>
        <td class="survey-idx survey-idx-num">${closedCount + idx + 1}</td>
        <td colspan="4" class="survey-open-cell" dir="${copy.dirAttr}">
          <div>${escapeHtml(oq)}</div>
          <div class="survey-blank-lines" aria-hidden="true">
            <div class="survey-blank-line"></div>
            <div class="survey-blank-line"></div>
            <div class="survey-blank-line"></div>
          </div>
        </td>
      </tr>
    `
    )
    .join('');

  const categorizedRecsRows = (paper.conclusion.categorizedRecommendations || [])
    .slice(0, 4)
    .map(
      (group) => `
      <tr>
        <td class="rec-cat-cell" dir="${copy.dirAttr}">${escapeHtml(group.category)}</td>
        <td class="rec-points-cell" dir="${copy.dirAttr}">
          <ul class="rec-bullet-list">
            ${(group.points || []).map((pt) => `<li dir="${copy.dirAttr}">${escapeHtml(pt)}</li>`).join('')}
          </ul>
        </td>
      </tr>
    `
    )
    .join('');

  const normalizeRefKey = (value: string): string =>
    String(value || '')
      .toLowerCase()
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();

  const dedupedReferences: typeof paper.references = [];
  const seenRefTitles = new Set<string>();
  const seenRefPairs = new Set<string>();
  for (const ref of paper.references || []) {
    const title = String(ref?.title || '').trim();
    const authorOrSource = String(ref?.authorOrSource || '').trim();
    const details = String(ref?.details || '').trim();
    if (!title && !authorOrSource) continue;
    const normTitle = normalizeRefKey(title);
    const normAuthor = normalizeRefKey(authorOrSource);
    const pairKey = `${normAuthor}::${normTitle.slice(0, 40)}`;
    if (normTitle && seenRefTitles.has(normTitle)) continue;
    if (normAuthor && normTitle && seenRefPairs.has(pairKey)) continue;
    if (normTitle) seenRefTitles.add(normTitle);
    if (normAuthor && normTitle) seenRefPairs.add(pairKey);
    dedupedReferences.push({
      title: title || authorOrSource,
      authorOrSource: authorOrSource || title,
      details,
    });
    if (dedupedReferences.length >= 15) break;
  }

  const referencesHtml = dedupedReferences
    .map(
      (ref, idx) => `
      <li class="reference-item">
        <strong>[${idx + 1}] ${escapeHtml(ref.title)}</strong>
        — <span dir="${copy.dirAttr}">${escapeHtml(ref.authorOrSource)}</span>
        ${ref.details ? `<div class="ref-details" dir="${copy.dirAttr}">${escapeHtml(ref.details)}</div>` : ''}
      </li>
    `
    )
    .join('');

  const bodyFontFamily = copy.isLtr
    ? "'BkLatin', 'Cairo', 'Liberation Sans', 'DejaVu Sans', 'Noto Sans CJK SC', 'Noto Sans SC', 'Noto Sans', 'Unifont', Arial, sans-serif"
    : "'Cairo', 'BkNaskh', 'Noto Naskh Arabic', 'Arial', sans-serif";
  const headingFontFamily = copy.isLtr
    ? "'BkLatin', 'Cairo', 'Liberation Sans', 'DejaVu Sans', 'Noto Sans CJK SC', 'Noto Sans SC', 'Noto Sans', 'Unifont', Arial, sans-serif"
    : "'Cairo', 'BkKufi', 'BkNaskh', 'Noto Kufi Arabic', 'Arial', sans-serif";
  const arabicFormsFontFamily =
    "'Cairo', 'BkKufi', 'BkNaskh', 'Noto Kufi Arabic', 'Noto Naskh Arabic', 'Arial', sans-serif";

  const cardPadScale = params.compactCards ? 0.85 : 1;

  return `<!doctype html>
<html lang="${copy.langAttr}" dir="${copy.dirAttr}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(localizedTitle)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700&family=Aref+Ruqaa:wght@400;700&display=swap" rel="stylesheet" />
  <style>
    ${fontCss}

    :root {
      --body-size: ${params.bodyFontPt}pt;
      --body-leading: ${params.lineHeight};
      --p-gap: ${params.paragraphGapPt}pt;
      --navy: #0f172a;
      --ink: #111827;
      --muted: #374151;
      --border: #1f2937;
      --border-soft: #9ca3af;
      --gray-head: #f3f4f6;
      --gray-subtle: #f9fafb;
      --ministry-pink-bg: #fce7e9;
      --ministry-pink-border: #eab3b8;
      --ministry-maroon: #7f1d1d;
      --ministry-blue-bg: #e0eef9;
      --ministry-blue-border: #93c5fd;
      --ministry-blue-ink: #0c4a6e;
      --ministry-teal: #0369a1;
    }

    @page {
      size: A4;
      margin: ${params.pageMarginMm}mm 13mm ${params.pageMarginMm}mm 13mm;
      @top-center {
        content: "${escapeCssString(copy.headerTitle(localizedTitle))}";
        font-family: ${headingFontFamily};
        font-size: 8.5pt;
        color: #4b5563;
        border-bottom: 0.5pt solid #d1d5db;
        width: 100%;
        padding-bottom: 4pt;
        margin-bottom: 4pt;
      }
      @bottom-center {
        content: ${copy.footerPageContent};
        font-family: ${headingFontFamily};
        font-size: 8.5pt;
        color: #374151;
        border-top: 0.5pt solid #d1d5db;
        width: 100%;
        padding-top: 4pt;
        margin-top: 4pt;
      }
    }

    @page :first {
      margin: ${params.pageMarginMm}mm 13mm ${params.pageMarginMm}mm 13mm;
      @top-center { content: none; border: none; }
      @bottom-center {
        content: ${copy.footerPageContent};
        font-family: ${headingFontFamily};
        font-size: 8.5pt;
        color: #374151;
        border-top: 0.5pt solid #d1d5db;
        width: 100%;
        padding-top: 4pt;
        margin-top: 4pt;
      }
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 0 2mm;
      background: #ffffff;
      direction: ${copy.dirAttr};
      font-family: ${bodyFontFamily};
      font-size: var(--body-size);
      line-height: var(--body-leading);
      color: var(--ink);
      text-align: justify;
    }

    .cover-page,
    .collective-project-page,
    .individual-project-page,
    .toc-page,
    .page-section,
    .mabhath-section {
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
      padding-top: 1.5mm;
      padding-bottom: 2mm;
    }

    /* Section 3: Dedicated Formal Cover Page (Cairo Black Ink Print) */
    .cover-page {
      page-break-before: always;
      break-before: page;
      page-break-after: always;
      break-after: page;
      min-height: calc(297mm - ${params.pageMarginMm * 2}mm - 12mm);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      border: 1.5pt solid var(--ink);
      padding: 10mm 9mm;
      background: #ffffff;
      text-align: center;
      font-family: ${headingFontFamily};
    }
    .cover-country-line {
      font-size: 13pt;
      font-weight: 700;
      color: var(--ink);
      margin-bottom: 2pt;
    }
    .cover-subject-badge {
      display: inline-block;
      margin: 4mm auto 3mm auto;
      padding: 4pt 14pt;
      border: 0.75pt solid var(--navy);
      background: var(--gray-head);
      color: var(--navy);
      font-family: ${headingFontFamily};
      font-size: 11pt;
      font-weight: 700;
    }
    .cover-main-title {
      font-family: ${headingFontFamily};
      font-size: ${copy.isLtr ? '21pt' : '23pt'};
      font-weight: 700;
      color: var(--navy);
      line-height: 1.38;
      margin: 4mm auto 5mm auto;
      max-width: 92%;
    }
    .cover-question-card {
      border-top: 1.25pt solid var(--navy);
      border-bottom: 1.25pt solid var(--navy);
      background: var(--gray-subtle);
      padding: 4.5mm 6mm;
      margin: 3mm auto 6mm auto;
      text-align: center;
    }
    .cover-question-label {
      font-family: ${headingFontFamily};
      font-size: 10pt;
      font-weight: 700;
      color: var(--navy);
      margin-bottom: 1.5mm;
    }
    .cover-question-text {
      font-size: ${copy.isLtr ? '11.5pt' : '12.5pt'};
      font-weight: 700;
      color: var(--ink);
      line-height: 1.5;
    }
    .cover-meta-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: auto;
      font-family: ${headingFontFamily};
      font-size: 9.8pt;
      line-height: 1.45;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }
    .cover-meta-table th,
    .cover-meta-table td {
      border: 0.75pt solid var(--border-soft);
      padding: 4.5pt 7pt;
      vertical-align: top;
      color: var(--ink);
      background: #ffffff;
    }
    .cover-meta-table th {
      width: 34%;
      background: var(--gray-head);
      color: var(--navy);
      font-weight: 700;
    }

    h1, h2, h3, h4, .kufi {
      font-family: ${headingFontFamily};
      color: var(--navy);
      line-height: 1.42;
    }

    /* Official 3-line Ministry Header */
    .ministry-official-header {
      text-align: center;
      font-family: ${headingFontFamily};
      color: var(--ink);
      margin-bottom: ${3 * cardPadScale}mm;
      line-height: 1.38;
    }
    .ministry-h1 {
      font-size: 12.5pt;
      font-weight: 700;
      color: #1e293b;
    }
    .ministry-h2 {
      font-size: 11.5pt;
      font-weight: 700;
      color: #1e293b;
    }
    .ministry-h3 {
      font-size: 10pt;
      color: #64748b;
    }

    .ministry-directive-line {
      margin: 0 0 ${2.5 * cardPadScale}mm 0;
      padding: 4pt 10pt;
      border-radius: 5pt;
      text-align: center;
      font-family: ${headingFontFamily};
      font-size: 10pt;
      font-weight: 700;
    }
    .ministry-group-banner {
      background: var(--ministry-pink-bg);
      border: 0.75pt solid var(--ministry-pink-border);
      color: var(--ministry-maroon);
    }

    .blue-subheading {
      font-family: ${headingFontFamily};
      font-size: 11.2pt;
      font-weight: 700;
      color: var(--ministry-teal);
      margin: ${2.2 * cardPadScale}mm 0 ${1.4 * cardPadScale}mm 0;
      page-break-after: avoid;
      break-after: avoid;
    }

    /* Page 1: Collective Ministry Form — Exact Unboxed Fields + Maroon Assignment Table + Pink Banners */
    .collective-project-page {
      page-break-inside: avoid;
      break-inside: avoid;
      font-family: ${headingFontFamily};
      font-size: 8.6pt;
      line-height: 1.36;
      color: #111827;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }

    .individual-project-page {
      page-break-before: always;
      break-before: page;
      page-break-inside: avoid;
      break-inside: avoid;
      font-family: ${headingFontFamily};
      font-size: 8.3pt;
      line-height: 1.34;
      color: #111827;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      --ind-font-pt: 8.2pt;
      --ind-cell-pad: 2.5pt 5pt;
    }
    .individual-project-page .assign-table,
    .individual-project-page .timeline-table {
      font-size: var(--ind-font-pt);
      line-height: 1.3;
      margin-top: 1mm;
      margin-bottom: 2mm;
    }
    .individual-project-page .assign-table th,
    .individual-project-page .assign-table td,
    .individual-project-page .timeline-table th,
    .individual-project-page .timeline-table td {
      padding: var(--ind-cell-pad);
    }
    .ind-meta-block {
      margin-bottom: 1.5mm;
    }
    .ind-subheading {
      margin: 1.4mm 0 0.8mm 0 !important;
      font-size: 10.2pt;
    }
    .ministry-individual-banner {
      background: var(--ministry-blue-bg);
      border: 0.75pt solid var(--ministry-blue-border);
      color: var(--ministry-blue-ink);
    }
    .assign-table.individual-table thead th {
      background: var(--ministry-blue-ink);
      color: #ffffff;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      font-weight: 700;
    }
    .assign-table.individual-table thead td {
      background: #ffffff;
      color: var(--ink);
      font-weight: 400;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }
    .timeline-table {
      width: 100%;
      border-collapse: collapse;
      font-family: ${headingFontFamily};
    }
    .timeline-table th,
    .timeline-table td {
      border: 0.75pt solid var(--border);
      text-align: center;
      vertical-align: middle;
      background: #ffffff;
      color: var(--ink);
    }
    .timeline-table thead th {
      background: var(--ministry-blue-ink);
      color: #ffffff;
      font-weight: 700;
    }
    .timeline-tasks-cell {
      text-align: ${copy.isLtr ? 'left' : 'right'} !important;
    }
    .individual-signature-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 2.2mm;
      padding-top: 2mm;
      border-top: 0.5pt dashed var(--border-soft);
      font-size: 8.6pt;
      color: var(--ink);
    }

    .cover-flow-fields {
      margin-bottom: 2.2mm;
    }
    .cover-pair-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8mm;
      margin-bottom: 2.2pt;
    }
    .cover-pair-start {
      flex: 0 0 38%;
    }
    .cover-pair-end {
      flex: 1;
    }
    .cover-single-line {
      margin-bottom: 2.6pt;
    }
    .cover-field-label {
      font-weight: 700;
      color: #0f172a;
    }
    .cover-list-block {
      margin: 2pt 0 3pt 0;
    }
    .cover-list-title {
      font-weight: 700;
      color: #0f172a;
      margin-bottom: 1.5pt;
    }
    .cover-numbered-lines {
      list-style: decimal;
      margin: 0;
      ${copy.isLtr ? 'padding-left: 14pt;' : 'padding-right: 14pt;'}
      font-size: 8.1pt;
      line-height: 1.32;
      color: #111827;
    }
    .cover-numbered-lines li {
      padding: 1.4pt 0;
      border-bottom: 0.5pt solid #e2e8f0;
    }
    .cover-numbered-lines li:last-child {
      border-bottom: none;
    }

    .assign-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 1.2mm;
      margin-bottom: 2.4mm;
      font-size: 8.3pt;
      line-height: 1.32;
      font-family: ${headingFontFamily};
    }
    .assign-table th,
    .assign-table td {
      border: 0.75pt solid var(--border);
      padding: 2.8pt 5.5pt;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      direction: ${copy.dirAttr};
      unicode-bidi: embed;
      vertical-align: middle;
      background: #ffffff;
      color: var(--ink);
    }
    .assign-table thead th {
      background: var(--ministry-maroon);
      color: #ffffff;
      font-weight: 700;
      text-align: center;
      padding: 3.2pt 6pt;
    }
    .assign-student-cell {
      width: 34%;
      font-weight: 700;
      color: var(--ink);
    }

    .team-name-banner {
      background: var(--ministry-pink-bg);
      border: 0.75pt solid var(--ministry-pink-border);
      border-radius: 5pt;
      padding: 4.5pt 10pt;
      text-align: center;
      font-family: ${headingFontFamily};
      font-size: 9.8pt;
      font-weight: 700;
      color: var(--ministry-maroon);
      margin-top: 1.8mm;
    }

    .timeline-caption {
      margin: 0 0 1.2mm 0;
      font-size: 7.8pt;
      color: #475569;
      page-break-after: avoid;
      break-after: avoid;
    }

    /* Table of Contents */
    .toc-page {
      page-break-before: always;
      page-break-after: always;
    }

    .section-banner {
      border-bottom: 1.5pt solid var(--navy);
      padding-bottom: 2.4mm;
      margin-bottom: 4mm;
    }
    .section-banner h2 {
      margin: 0;
      font-size: 16pt;
      font-weight: 700;
      color: var(--navy);
    }

    .toc-link {
      display: block;
      text-decoration: none;
      color: inherit;
    }
    .toc-inline-link {
      text-decoration: none;
      color: inherit;
    }
    .toc-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 10pt;
      padding: 3pt 0;
      border-bottom: 0.5pt dotted #595959;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }
    .toc-row.toc-sub-row {
      ${copy.isLtr ? 'padding-left: 14pt;' : 'padding-right: 14pt;'}
      padding-top: 2.2pt;
      padding-bottom: 2.2pt;
      border-bottom-color: #cbd5e1;
    }
    .toc-row.toc-sub-row .toc-title {
      font-size: 9.6pt;
      line-height: 1.36;
    }
    .toc-title {
      font-size: 10.4pt;
      line-height: 1.4;
      flex: 1;
      color: var(--ink);
    }
    .toc-sub {
      font-size: 8.6pt;
      color: var(--muted);
      margin-top: 0.8pt;
    }
    .toc-meta {
      display: flex;
      align-items: baseline;
      gap: 8pt;
      font-family: ${headingFontFamily};
      font-size: 9pt;
      color: var(--navy);
      font-weight: 700;
      white-space: nowrap;
      padding-top: 1.5pt;
    }
    .toc-meta-text {
      color: var(--muted);
      font-weight: 600;
      font-size: 8.4pt;
    }
    .toc-page-num {
      display: inline-block;
      min-width: 22pt;
      text-align: center;
      font-family: ${headingFontFamily};
      font-weight: 700;
      color: var(--ink);
      border: 0.5pt solid var(--border-soft);
      background: var(--gray-subtle);
      padding: 0.5pt 4pt;
      font-size: 8.8pt;
      font-variant-numeric: tabular-nums;
    }
    .dist-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 2mm;
      font-size: 8.8pt;
      line-height: 1.36;
      font-family: ${headingFontFamily};
    }
    .dist-table th,
    .dist-table td {
      border: 0.75pt solid var(--border);
      padding: 3pt 5.5pt;
      vertical-align: middle;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      color: var(--ink);
      background: #ffffff;
    }
    .dist-table thead th {
      background: var(--gray-head);
      color: var(--ink);
      font-weight: 700;
      text-align: center;
    }
    .dist-student-cell {
      width: 22%;
      font-weight: 700;
    }
    .dist-page-cell {
      width: 10%;
      text-align: center !important;
    }

    /* Sections & Flow */
    .page-section {
      page-break-before: always;
      break-before: page;
    }

    #__page_probe {
      position: fixed;
      top: 0;
      left: 0;
      width: 1px;
      height: calc(297mm - ${params.pageMarginMm * 2}mm);
      visibility: hidden;
      pointer-events: none;
    }

    /* Classic Word styling for each of the 5 individual student research sections */
    .mabhath-section {
      page-break-before: always;
      break-before: page;
      --mabhath-font-pt: var(--body-size);
      --mabhath-leading: var(--body-leading);
      --mabhath-p-gap: var(--p-gap);
      --mabhath-sub-gap: 3mm;
      font-size: var(--mabhath-font-pt);
      line-height: var(--mabhath-leading);
    }

    .mabhath-header {
      border-top: 1.5pt solid var(--navy);
      border-bottom: 0.75pt solid var(--border);
      padding: 3mm 2mm;
      background: #ffffff;
      margin-bottom: 3.5mm;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .mabhath-header-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8pt;
      margin-bottom: 1.5mm;
    }
    .mabhath-kicker {
      font-family: ${headingFontFamily};
      font-size: 10pt;
      font-weight: 700;
      color: var(--muted);
    }
    .mabhath-title {
      font-size: 16pt;
      font-weight: 700;
      margin: 0 0 2mm 0;
      color: var(--navy);
    }
    .mabhath-student-line {
      font-family: ${headingFontFamily};
      font-size: 10.5pt;
      font-weight: 700;
      color: var(--ink);
    }
    .mabhath-question-box {
      border-top: 0.5pt solid var(--border-soft);
      background: #ffffff;
      padding: 2mm 0 0.5mm 0;
      font-size: 10.5pt;
      line-height: 1.48;
    }
    .q-label {
      font-family: ${headingFontFamily};
      font-weight: 700;
      color: var(--navy);
      ${copy.isLtr ? 'margin-right: 4pt;' : 'margin-left: 4pt;'}
    }
    .q-text {
      font-weight: 700;
      color: var(--ink);
    }

    .mabhath-intro-note {
      font-size: var(--mabhath-font-pt);
      line-height: var(--body-leading);
      margin: 1.5mm 0 var(--mabhath-p-gap) 0;
      color: var(--ink);
    }

    .subsection {
      margin-bottom: 2.5mm;
    }
    .mabhath-section .subsection {
      margin-bottom: var(--mabhath-sub-gap);
    }
    .subsection-heading {
      font-size: 14pt;
      font-weight: 700;
      color: var(--navy);
      margin: 2.4mm 0 1.6mm 0;
      border-bottom: 0.5pt solid #bfbfbf;
      padding-bottom: 1.2pt;
      page-break-after: avoid;
      break-after: avoid;
    }
    .mabhath-section .subsection-heading {
      font-size: calc(var(--mabhath-font-pt) + 1.2pt);
      line-height: 1.45;
    }
    .sub-label {
      color: var(--ink);
      ${copy.isLtr ? 'margin-right: 4pt;' : 'margin-left: 4pt;'}
    }

    .body-paragraph {
      margin: 0 0 var(--p-gap) 0;
    }
    .mabhath-section .body-paragraph {
      margin: 0 0 var(--mabhath-p-gap) 0;
      line-height: var(--mabhath-leading);
    }

    /* Varied Word-native Section Elements (anti-template differentiation) */
    .word-supplement-title {
      font-family: ${headingFontFamily};
      font-size: 11.5pt;
      font-weight: 700;
      color: var(--navy);
      margin-bottom: 1.5mm;
    }
    .word-highlights-box {
      margin: 2.5mm 0;
      padding: 2.5mm 4mm;
      border: 0.75pt solid var(--border);
      background: var(--gray-subtle);
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .word-compact-list {
      margin: 1mm 0 0 0 !important;
    }
    .word-compact-list li {
      margin-bottom: 1.2mm !important;
      font-size: calc(var(--mabhath-font-pt) - 0.5pt);
    }
    .word-comparison-wrap {
      margin: 2.5mm 0;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .word-comparison-table {
      width: 100%;
      border-collapse: collapse;
      font-size: calc(var(--mabhath-font-pt) - 1pt);
      line-height: 1.42;
    }
    .word-comparison-table th,
    .word-comparison-table td {
      border: 0.75pt solid var(--border);
      padding: 3.5pt 6pt;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      direction: ${copy.dirAttr};
      unicode-bidi: embed;
      vertical-align: top;
      color: var(--ink);
      background: #ffffff;
    }
    .word-comparison-table th {
      background: var(--gray-head);
      color: var(--navy);
      font-family: ${headingFontFamily};
      font-weight: 700;
      text-align: center;
    }
    .word-comparison-table .comp-left-cell {
      width: 38%;
      font-weight: 700;
      background: var(--gray-subtle);
    }
    .word-case-box {
      margin: 2.5mm 0;
      padding: 2.5mm 4mm;
      background: var(--gray-head);
      ${copy.isLtr ? 'border-left: 2.5pt solid var(--navy);' : 'border-right: 2.5pt solid var(--navy);'}
      page-break-inside: avoid;
      break-inside: avoid;
    }

    .mabhath-closing-panel {
      margin-top: 3.5mm;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .word-closing-plain {
      margin-top: 2mm;
    }
    .word-closing-ruled {
      margin-top: 2mm;
      padding-top: 2mm;
      border-top: 0.75pt solid var(--navy);
    }
    .takeaway-box {
      border: 0.75pt solid var(--border);
      background: #ffffff;
      padding: 2.8mm 4mm;
      margin-top: 2.5mm;
      border-radius: 0;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .word-closing-boxed {
      background: var(--gray-subtle);
    }
    .takeaway-title {
      font-family: ${headingFontFamily};
      font-size: 11.5pt;
      font-weight: 700;
      color: var(--navy);
      margin-bottom: 1.5pt;
    }
    .takeaway-text {
      margin: 0;
      font-size: var(--body-size);
      line-height: 1.55;
      color: var(--ink);
    }

    /* Classic Word Footnote-Style Sources Block */
    .section-sources-box {
      margin-top: 2.5mm;
      padding-top: 2mm;
      border-top: 0.5pt solid var(--border-soft);
      background: #ffffff;
      font-size: 9.5pt;
      line-height: 1.45;
      color: var(--muted);
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .section-sources-box strong {
      font-family: ${headingFontFamily};
      color: var(--ink);
      ${copy.isLtr ? 'margin-right: 4pt;' : 'margin-left: 4pt;'}
    }

    .bullet-list {
      margin: 2mm 0 4mm 0;
      ${copy.isLtr ? 'padding-left: 6mm;' : 'padding-right: 6mm;'}
    }
    .bullet-list li {
      margin-bottom: 2mm;
    }

    /* Field Survey Tables — Classic Word Tables */
    .survey-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 2mm;
      margin-bottom: 4.5mm;
      font-size: 9.6pt;
      line-height: 1.42;
      font-family: ${headingFontFamily};
    }
    .survey-table th,
    .survey-table td {
      border: 0.75pt solid var(--border);
      padding: 3.6pt 6pt;
      vertical-align: middle;
      direction: ${copy.dirAttr};
      unicode-bidi: embed;
      color: var(--ink);
      background: #ffffff;
    }
    .survey-table th {
      background: var(--gray-head);
      color: var(--navy);
      font-weight: 700;
      text-align: center;
    }
    .survey-idx {
      width: 6%;
      text-align: center;
      font-weight: 700;
    }
    .survey-idx-num {
      direction: ltr !important;
      unicode-bidi: isolate !important;
    }
    .survey-stmt {
      width: 58%;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }
    .survey-choice {
      width: 11%;
      text-align: center;
      white-space: nowrap;
    }
    .survey-table th:nth-child(4),
    .survey-table td:nth-child(4) {
      width: 14%;
    }
    .survey-open-cell {
      text-align: ${copy.isLtr ? 'left' : 'right'};
      font-weight: 700;
      background: var(--gray-subtle) !important;
      padding: 5.5pt 6.5pt !important;
    }
    .survey-blank-lines {
      margin-top: 4pt;
    }
    .survey-blank-line {
      height: 18pt;
      border-bottom: 0.9pt dotted #64748b;
    }
    .ordered-list {
      margin: 2mm 0 4mm 0;
      ${copy.isLtr ? 'padding-left: 6.5mm;' : 'padding-right: 6.5mm;'}
    }
    .ordered-list li {
      margin-bottom: 1.8mm;
    }

    .tabular-num {
      font-variant-numeric: tabular-nums;
    }

    /* Categorized Recommendations Table */
    .rec-table {
      width: 100%;
      border-collapse: collapse;
      margin: 2mm 0 4.5mm 0;
      font-size: 10pt;
      line-height: 1.48;
    }
    .rec-table th,
    .rec-table td {
      border: 0.75pt solid var(--border);
      padding: 4.5pt 7.5pt;
      vertical-align: top;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      direction: ${copy.dirAttr};
      unicode-bidi: embed;
      background: #ffffff;
      color: var(--ink);
    }
    .rec-table thead th {
      background: var(--gray-head);
      color: var(--navy);
      font-family: ${headingFontFamily};
      font-weight: 700;
      text-align: center;
    }
    .rec-cat-cell {
      width: 26%;
      font-family: ${headingFontFamily};
      font-weight: 700;
      color: var(--navy);
      background: var(--gray-head) !important;
    }
    .rec-bullet-list {
      margin: 0;
      ${copy.isLtr ? 'padding-left: 14pt;' : 'padding-right: 14pt;'}
    }
    .rec-bullet-list li {
      margin-bottom: 2pt;
    }
    .rec-bullet-list li:last-child {
      margin-bottom: 0;
    }

    /* Curriculum Link Page */
    .curriculum-link-page {
      page-break-before: always;
      page-break-after: always;
      page-break-inside: avoid;
    }
    .curriculum-summary {
      font-size: var(--body-size);
      line-height: var(--body-leading);
      margin: 0 0 3.5mm 0;
      color: var(--ink);
    }
    .curriculum-table {
      width: 100%;
      border-collapse: collapse;
      margin: 0 0 4mm 0;
      font-size: 10.5pt;
      line-height: 1.52;
    }
    .curriculum-table th,
    .curriculum-table td {
      border: 0.75pt solid var(--border);
      padding: 5pt 7.5pt;
      text-align: ${copy.isLtr ? 'left' : 'right'};
      direction: ${copy.dirAttr};
      unicode-bidi: embed;
      vertical-align: top;
      background: #ffffff;
      color: var(--ink);
    }
    .curriculum-table th {
      background: var(--gray-head);
      color: var(--navy);
      font-family: ${headingFontFamily};
      font-weight: 700;
    }
    .curriculum-topic-cell {
      width: 32%;
      font-family: ${headingFontFamily};
      font-weight: 700;
      color: var(--navy);
      background: var(--gray-subtle) !important;
    }
    .curriculum-closing-box {
      border: 0.75pt solid var(--border);
      background: var(--gray-subtle);
      padding: 3.5mm 5mm;
      border-radius: 0;
      page-break-inside: avoid;
    }

    .intro-page {
      font-size: var(--body-size);
      line-height: var(--body-leading);
    }
    .intro-page .body-paragraph {
      margin-bottom: 5.5pt;
    }
    .intro-page .bullet-list {
      margin: 2mm 0 3mm 0;
    }
    .intro-page .bullet-list li {
      margin-bottom: 1.5mm;
    }
    .intro-page .takeaway-box {
      margin-top: 2mm;
      padding: 2.5mm 4mm;
    }

    .references-page .references-list {
      list-style: none;
      padding: 0;
      margin: 0;
      font-size: ${copy.isLtr ? '11pt' : '12pt'};
      line-height: 1.52;
    }
    .references-page .reference-item {
      padding: 2.2mm 0;
      border-bottom: 0.5pt solid #d4d4d4;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .references-page .ref-details {
      font-size: 9.8pt;
      color: var(--muted);
      margin-top: 0.8mm;
    }

    .references-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .reference-item {
      padding: 2.5mm 0;
      border-bottom: 0.5pt solid #d4d4d4;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .ref-details {
      font-size: 9.8pt;
      color: var(--muted);
      margin-top: 0.8mm;
    }

    /* Blank Printable Hand-Written Ministry Form Controls */
    .blank-write-inline {
      display: inline-block;
      min-width: 58mm;
      border-bottom: 1pt dotted #475569;
      height: 11pt;
      vertical-align: bottom;
    }
    .blank-write-inline.blank-write-short {
      min-width: 32mm;
    }
    .blank-write-inline.blank-write-wide {
      min-width: 78mm;
    }
    .blank-write-inline.blank-write-full {
      min-width: 115mm;
    }
    .cover-numbered-blank li {
      min-height: 15.5pt;
      border-bottom: 0.75pt dotted #64748b !important;
      margin-bottom: 2.5pt;
    }
    .assign-blank-row td {
      height: 22pt;
    }
    .blank-collective-project-page {
      page-break-before: always;
      break-before: page;
      page-break-after: auto;
      break-after: auto;
    }
    .blank-collective-project-page .cover-pair-row,
    .blank-collective-project-page .cover-single-line {
      margin-bottom: 5pt;
    }
    .blank-form-subtitle {
      font-size: 8.6pt;
      font-weight: 600;
      color: var(--ministry-maroon);
      background: #fff5f8;
      border: 0.5pt dashed var(--ministry-pink-border);
      border-radius: 4pt;
      padding: 2.5pt 8pt;
      text-align: center;
      margin-bottom: 2mm;
    }

    /* Arabic Ministry Cover & Group Card Forms Override (for Foreign Language Subjects) */
    .forms-rtl {
      direction: rtl;
      unicode-bidi: isolate;
      text-align: right;
      font-family: ${arabicFormsFontFamily};
    }
    .forms-rtl .ministry-official-header,
    .forms-rtl .ministry-directive-line,
    .forms-rtl .blue-subheading,
    .forms-rtl .team-name-banner {
      font-family: ${arabicFormsFontFamily};
    }
    .forms-rtl .collective-project-page,
    .forms-rtl .individual-project-page {
      direction: rtl;
      text-align: right;
      font-family: ${arabicFormsFontFamily};
    }
    .forms-rtl .cover-numbered-lines {
      padding-left: 0;
      padding-right: 14pt;
    }
    .forms-rtl .assign-table,
    .forms-rtl .timeline-table {
      font-family: ${arabicFormsFontFamily};
    }
    .forms-rtl .assign-table th,
    .forms-rtl .assign-table td,
    .forms-rtl .timeline-table th,
    .forms-rtl .timeline-table td {
      direction: rtl;
      unicode-bidi: embed;
    }
    .forms-rtl .assign-table td {
      text-align: right;
    }
    .forms-rtl .assign-table thead th {
      text-align: center;
    }
    .forms-rtl .assign-table.individual-table thead th,
    .forms-rtl .assign-table.individual-table thead td {
      text-align: right;
    }

    .handwritten-fill {
      font-family: 'Aref Ruqaa', serif;
      color: #1e3a8a;
      font-size: 1.05em;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <div id="__page_probe"></div>

  ${useArabicForms ? '<div class="forms-rtl" dir="rtl" lang="ar">' : ''}
  <!-- Part 1 (Page 1): Official Group Project & Team Information Form -->
  <section id="sec-group-form" class="collective-project-page">
    ${officialHeaderHtml}
    <div class="ministry-directive-line ministry-group-banner">${escapeHtml(formsCopy.groupBadge)}</div>

    <div class="blue-subheading" style="margin-top: 1.2mm; margin-bottom: 1.2mm;">
      ${escapeHtml(formsCopy.projectTeamHeading)}
    </div>

    <div class="cover-flow-fields">
      <div class="cover-pair-row">
        <div class="cover-pair-start">
          <span class="cover-field-label">${escapeHtml(formsCopy.subjectLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml(formsSubject)}</span>
        </div>
        <div class="cover-pair-end">
          <span class="cover-field-label">${escapeHtml(formsCopy.projectTitleLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml(formsTitle)}</span>
        </div>
      </div>

      <div class="cover-single-line">
        <span class="cover-field-label">${escapeHtml(formsCopy.mainQuestionLabel)}:</span>
        <span class="handwritten-fill" dir="auto">${escapeHtml(meta.mainResearchQuestion)}</span>
      </div>

      <div class="cover-list-block">
        <div class="cover-list-title">${escapeHtml(formsCopy.selectionReasonsLabel)}</div>
        <ol class="cover-numbered-lines">
          ${meta.selectionReasons.map((r) => `<li dir="auto"><span class="handwritten-fill">${escapeHtml(r)}</span></li>`).join('')}
        </ol>
      </div>

      <div class="cover-pair-row">
        <div class="cover-pair-start">
          <span class="cover-field-label">${escapeHtml(formsCopy.teamSizeLabel)}:</span>
          <span class="handwritten-fill">${escapeHtml(teamCountText)}</span>
        </div>
        <div class="cover-pair-end">
          <span class="cover-field-label">${escapeHtml(formsCopy.supervisorLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml(formsSupervisorDisplay)}</span>
        </div>
      </div>

      ${
        [formsSchool, formsAdmin].filter(Boolean).length > 0
          ? `
      <div class="cover-pair-row">
        <div class="cover-pair-start" style="flex: 1;">
          <span class="cover-field-label">${escapeHtml(formsCopy.schoolAdminLabel)}:</span>
          <span class="handwritten-fill" dir="auto">${escapeHtml([formsSchool, formsAdmin].filter(Boolean).join(' — '))}</span>
        </div>
        <div class="cover-pair-end" style="flex: 0 0 auto;">
          <span class="cover-field-label">${escapeHtml(formsCopy.deadlineLabel)}:</span>
          <span class="handwritten-fill">${escapeHtml(formatDateDmy(projectDeadline))}</span>
        </div>
      </div>`
          : `
      <div class="cover-single-line">
        <span class="cover-field-label">${escapeHtml(formsCopy.deadlineLabel)}:</span>
        <span class="handwritten-fill">${escapeHtml(formatDateDmy(projectDeadline))}</span>
      </div>`
      }

      <div class="cover-single-line">
        <span class="cover-field-label">${escapeHtml(formsCopy.startDateLabel)}:</span>
        <span class="handwritten-fill">${escapeHtml(formatDateDmy(projectStart))}</span>
      </div>

      <div class="cover-list-block">
        <div class="cover-list-title">${escapeHtml(formsCopy.learningOutcomesLabel)}</div>
        <ol class="cover-numbered-lines">
          ${meta.learningOutcomes.map((l) => `<li dir="auto"><span class="handwritten-fill">${escapeHtml(l)}</span></li>`).join('')}
        </ol>
      </div>
    </div>

    <div class="blue-subheading" style="margin-top: 1.2mm; margin-bottom: 0.8mm;">
      ${escapeHtml(formsCopy.subQuestionsHeading)}
    </div>
    <table class="assign-table">
      <thead>
        <tr>
          <th>${escapeHtml(formsCopy.colStudentName)}</th>
          <th>${escapeHtml(formsCopy.colSubQuestion)}</th>
        </tr>
      </thead>
      <tbody>
        ${buildSubQuestionAssignmentRows(input, formsLang, paper)}
      </tbody>
    </table>

    <div class="team-name-banner" dir="auto">
      ${escapeHtml(formsCopy.teamNameBannerLabel)} <span class="handwritten-fill">${escapeHtml(formsTeamName)}</span>
    </div>
  </section>

  <!-- Part 2: Individual Work Plans & 6-Stage Timelines (1 page per real unique student) -->
  ${individualFormsHtml}
  ${useArabicForms ? '</div>' : ''}

  <!-- Part 3: Dedicated Formal Cover Page -->
  <section id="sec-cover" class="cover-page">
    <div>
      <div class="ministry-official-header">
        <div class="cover-country-line">${escapeHtml(nineCopy.coverCountryLine)}</div>
        <div class="ministry-h1">${escapeHtml(copy.headerLine3)}</div>
        <div class="ministry-h2">${escapeHtml(copy.headerLine1)}</div>
        <div class="ministry-h3">${escapeHtml(copy.headerLine2)}</div>
      </div>

      <div class="cover-subject-badge">${escapeHtml(localizedSubject)}</div>
      <h1 class="cover-main-title" dir="auto">${escapeHtml(localizedTitle)}</h1>

      <div class="cover-question-card">
        <div class="cover-question-label">${escapeHtml(copy.mainQuestionLabel)}</div>
        <div class="cover-question-text" dir="auto">${escapeHtml(meta.mainResearchQuestion)}</div>
      </div>
    </div>

    <table class="cover-meta-table">
      <tbody>
        <tr>
          <th>${escapeHtml(isSingleStudentDoc ? nineCopy.coverStudentSingular : nineCopy.coverStudentGroup)}</th>
          <td dir="auto">${escapeHtml(coverStudentPrimary)}${!isSingleStudentDoc && formsTeamName ? ` (${escapeHtml(formsTeamName)})` : ''}</td>
        </tr>
        <tr>
          <th>${escapeHtml(copy.supervisorLabel)}</th>
          <td dir="auto">${escapeHtml(cleanSupervisor || formsCopy.supervisorPlaceholder)}</td>
        </tr>
        ${
          coverSchoolAdminLine
            ? `
        <tr>
          <th>${escapeHtml(copy.schoolAdminLabel)}</th>
          <td dir="auto">${escapeHtml(coverSchoolAdminLine)}</td>
        </tr>`
            : ''
        }
        <tr>
          <th>${escapeHtml(copy.coverCohortLabel)}</th>
          <td dir="auto">${escapeHtml(coverCohortText)}</td>
        </tr>
        <tr>
          <th>${escapeHtml(copy.coverAcademicTermLabel)}</th>
          <td>${escapeHtml(formatDateDmy(projectStart))} — ${escapeHtml(formatDateDmy(projectDeadline))}</td>
        </tr>
        <tr>
          <th>${escapeHtml(copy.coverRefCodeLabel)}</th>
          <td>${escapeHtml(input.referenceCode)}</td>
        </tr>
      </tbody>
    </table>
  </section>

  <!-- Part 4: Table of Contents & Member Distribution Table -->
  <section id="sec-toc" class="toc-page">
    <div class="section-banner">
      <h2>${escapeHtml(nineCopy.tocTitle)}</h2>
    </div>

    <a class="toc-link" href="#sec-group-form">
      <div class="toc-row">
        <div class="toc-title"><strong>1. ${escapeHtml(nineCopy.tocGroupFormTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocGroupFormMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-group-form">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-individual-1">
      <div class="toc-row">
        <div class="toc-title"><strong>2. ${escapeHtml(nineCopy.tocIndividualFormsTitle(uniqueMemberCount))}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocIndividualFormsMeta(uniqueMemberCount))}</span>
          <span class="toc-page-num" data-toc-target="sec-individual-1">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-cover">
      <div class="toc-row">
        <div class="toc-title"><strong>3. ${escapeHtml(nineCopy.tocCoverTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocCoverMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-cover">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-toc">
      <div class="toc-row">
        <div class="toc-title"><strong>4. ${escapeHtml(nineCopy.tocTocTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocTocMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-toc">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-intro">
      <div class="toc-row">
        <div class="toc-title"><strong>5. ${escapeHtml(paper.introduction.title || nineCopy.tocIntroTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocIntroMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-intro">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-mabhath-1">
      <div class="toc-row">
        <div class="toc-title"><strong>6. ${escapeHtml(nineCopy.tocMabahithTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocMabahithMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-mabhath-1">—</span>
        </div>
      </div>
    </a>
    ${tocMabahithRows}

    <a class="toc-link" href="#sec-conclusion">
      <div class="toc-row">
        <div class="toc-title"><strong>7. ${escapeHtml(paper.conclusion.title || nineCopy.tocConclusionTitle(isSingleStudentDoc))}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocConclusionMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-conclusion">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-references">
      <div class="toc-row">
        <div class="toc-title"><strong>8. ${escapeHtml(nineCopy.tocRefsTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(copy.tocRefsMeta(dedupedReferences.length))}</span>
          <span class="toc-page-num" data-toc-target="sec-references">—</span>
        </div>
      </div>
    </a>

    <a class="toc-link" href="#sec-survey">
      <div class="toc-row">
        <div class="toc-title"><strong>9. ${escapeHtml(nineCopy.tocSurveyTitle)}</strong></div>
        <div class="toc-meta">
          <span class="toc-meta-text">${escapeHtml(nineCopy.tocSurveyMeta)}</span>
          <span class="toc-page-num" data-toc-target="sec-survey">—</span>
        </div>
      </div>
    </a>

    <h3 class="subsection-heading" style="margin-top: 4.5mm; margin-bottom: 1.5mm; font-size: 11.5pt;">
      ${escapeHtml(nineCopy.tocDistributionTitle)}
    </h3>
    <table class="dist-table">
      <thead>
        <tr>
          <th>${escapeHtml(nineCopy.distColStudent)}</th>
          <th>${escapeHtml(nineCopy.distColSubQ)}</th>
          <th>${escapeHtml(nineCopy.distColMabhath)}</th>
          <th>${escapeHtml(nineCopy.distColPage)}</th>
        </tr>
      </thead>
      <tbody>
        ${tocDistributionRows}
      </tbody>
    </table>
  </section>

  <!-- Part 5: Introduction, Importance, Objectives & Methodology -->
  <section id="sec-intro" class="page-section intro-page">
    <div class="section-banner">
      <h2>${escapeHtml(paper.introduction.title || nineCopy.tocIntroTitle)}</h2>
    </div>
    ${paper.introduction.paragraphs
      .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
      .join('')}

    ${
      Array.isArray(paper.introduction.importancePoints) &&
      paper.introduction.importancePoints.length > 0
        ? `
    <h3 class="subsection-heading">${escapeHtml(nineCopy.importanceHeading)}</h3>
    <ul class="bullet-list">
      ${paper.introduction.importancePoints
        .map((imp) => `<li>${escapeHtml(imp)}</li>`)
        .join('')}
    </ul>`
        : ''
    }

    <h3 class="subsection-heading">${escapeHtml(nineCopy.objectivesHeading)}</h3>
    <ol class="ordered-list">
      ${paper.introduction.objectives
        .map((obj) => `<li>${escapeHtml(obj)}</li>`)
        .join('')}
    </ol>

    <div class="takeaway-box">
      <div class="takeaway-title">${escapeHtml(copy.methodologyHeading)}</div>
      <p class="takeaway-text">${escapeHtml(paper.introduction.methodologyNote)}</p>
    </div>
  </section>

  <!-- Part 6: Five Research Sections (Mabāhith 1–5) -->
  ${mabāhithHtml}

  <!-- Part 7: Conclusion — Findings, Acquired Skills & Categorized Recommendations -->
  <section id="sec-conclusion" class="page-section conclusion-page">
    <div class="section-banner">
      <h2>${escapeHtml(paper.conclusion.title || nineCopy.tocConclusionTitle(isSingleStudentDoc))}</h2>
    </div>
    ${paper.conclusion.paragraphs
      .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
      .join('')}

    <h3 class="subsection-heading">${escapeHtml(nineCopy.findingsHeading)}</h3>
    <ol class="ordered-list">
      ${(paper.conclusion.keyFindings || [])
        .map((f) => `<li>${escapeHtml(f)}</li>`)
        .join('')}
    </ol>

    ${
      Array.isArray(paper.conclusion.acquiredSkills) &&
      paper.conclusion.acquiredSkills.length > 0
        ? `
    <h3 class="subsection-heading">${escapeHtml(nineCopy.skillsHeading(isSingleStudentDoc))}</h3>
    <ul class="bullet-list">
      ${paper.conclusion.acquiredSkills
        .map((sk) => `<li>${escapeHtml(sk)}</li>`)
        .join('')}
    </ul>`
        : ''
    }

    <h3 class="subsection-heading">${escapeHtml(nineCopy.recommendationsHeading)}</h3>
    ${
      categorizedRecsRows
        ? `
    <table class="rec-table">
      <thead>
        <tr>
          <th class="rec-cat-cell">${escapeHtml(nineCopy.recColCategory)}</th>
          <th>${escapeHtml(nineCopy.recColPoints)}</th>
        </tr>
      </thead>
      <tbody>
        ${categorizedRecsRows}
      </tbody>
    </table>`
        : ''
    }

    ${
      !categorizedRecsRows && (paper.conclusion.recommendations || []).length > 0
        ? `
    <ul class="bullet-list">
      ${paper.conclusion.recommendations
        .map((r) => `<li>${escapeHtml(r)}</li>`)
        .join('')}
    </ul>`
        : ''
    }
  </section>

  <!-- Part 8: Deduplicated Academic References & Sources -->
  <section id="sec-references" class="page-section references-page">
    <div class="section-banner">
      <h2>${escapeHtml(copy.referencesHeading)}</h2>
    </div>
    <ul class="references-list">
      ${referencesHtml}
    </ul>
  </section>

  <!-- Part 9: Field Study — Printable Student Questionnaire (11 Closed + 2 Blank Open Questions) -->
  <section id="sec-survey" class="page-section">
    <div class="section-banner">
      <h2>${escapeHtml(copy.surveyHeading)}</h2>
    </div>
    <p class="mabhath-intro-note" style="margin-top: 0;">${escapeHtml(survey.instructions)}</p>
    <div class="blue-subheading" style="margin-top: 1.5mm; margin-bottom: 1mm; color: var(--ink);">
      ${escapeHtml(copy.tableSurveyCaption)}
    </div>

    <table class="survey-table">
      <thead>
        <tr>
          <th class="survey-idx">${escapeHtml(copy.surveyColIdx)}</th>
          <th class="survey-stmt">${escapeHtml(copy.surveyColStatement)}</th>
          <th class="survey-choice">${escapeHtml(copy.surveyYes)}</th>
          <th class="survey-choice">${escapeHtml(copy.surveySometimes)}</th>
          <th class="survey-choice">${escapeHtml(copy.surveyNo)}</th>
        </tr>
      </thead>
      <tbody>
        ${surveyRowsHtml}
        ${surveyOpenRowsHtml}
      </tbody>
    </table>
  </section>
</body>
</html>`;
}

let sparticuzPreparePromise: Promise<string> | null = null;

function getSparticuzPackUrl(): string {
  if (process.env.CHROMIUM_PACK_URL && process.env.CHROMIUM_PACK_URL.trim()) {
    return process.env.CHROMIUM_PACK_URL.trim();
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return `https://github.com/Sparticuz/chromium/releases/download/v158.0.1/chromium-v158.0.1-pack.${arch}.tar`;
}

async function ensureSparticuzChromium(): Promise<{
  executablePath: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}> {
  const al2023LibDir = path.join(os.tmpdir(), 'al2023', 'lib');
  const packDir = path.join(os.tmpdir(), 'chromium-pack');
  setupLambdaEnvironment(al2023LibDir);

  if (!sparticuzPreparePromise) {
    sparticuzPreparePromise = (async () => {
      const chromiumBin = path.join(os.tmpdir(), 'chromium');
      const libArchive = path.join(packDir, 'al2023.tar.br');
      const hasLibNs = fs.existsSync(path.join(al2023LibDir, 'libnspr4.so'));

      // If a previous incomplete run left /tmp/chromium without /tmp/chromium-pack,
      // remove /tmp/chromium so @sparticuz/chromium-min fetches the pack cleanly.
      if (fs.existsSync(chromiumBin) && !hasLibNs && !fs.existsSync(libArchive)) {
        fs.rmSync(chromiumBin, { force: true });
      }

      const executablePath = await chromiumPack.executablePath(
        getSparticuzPackUrl()
      );

      // @sparticuz/chromium-min only auto-inflates al2023.tar.br when AWS/Vercel env vars
      // are detected; Cloud Run (Debian/Ubuntu slim) also needs al2023 shared libraries.
      if (
        fs.existsSync(libArchive) &&
        !fs.existsSync(path.join(al2023LibDir, 'libnspr4.so'))
      ) {
        await inflate(libArchive);
      }

      const fontsArchive = path.join(packDir, 'fonts.tar.br');
      if (
        fs.existsSync(fontsArchive) &&
        !fs.existsSync(path.join(os.tmpdir(), 'fonts'))
      ) {
        await inflate(fontsArchive);
      }

      return executablePath;
    })().catch((err) => {
      sparticuzPreparePromise = null;
      throw err;
    });
  }

  const executablePath = await sparticuzPreparePromise;
  return {
    executablePath,
    args: chromiumPack.args,
    env: {
      ...process.env,
      LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH
        ? `${al2023LibDir}:${process.env.LD_LIBRARY_PATH}`
        : al2023LibDir,
      FONTCONFIG_PATH:
        process.env.FONTCONFIG_PATH || path.join(os.tmpdir(), 'fonts'),
      HOME: process.env.HOME || os.tmpdir(),
    },
  };
}

type BrowserInstance = Awaited<ReturnType<typeof puppeteer.launch>>;
let sharedBrowserPromise: Promise<BrowserInstance> | null = null;

const MAX_CONCURRENT_PDF_PAGES = 4;
let activePdfPages = 0;
const pdfSlotWaiters: Array<() => void> = [];

async function acquirePdfRenderSlot(): Promise<void> {
  if (activePdfPages < MAX_CONCURRENT_PDF_PAGES) {
    activePdfPages += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    pdfSlotWaiters.push(resolve);
  });
  activePdfPages += 1;
}

function releasePdfRenderSlot(): void {
  activePdfPages = Math.max(0, activePdfPages - 1);
  const next = pdfSlotWaiters.shift();
  if (next) next();
}

async function getSharedPdfBrowser(): Promise<BrowserInstance> {
  if (sharedBrowserPromise) {
    try {
      const existing = await sharedBrowserPromise;
      if (existing.connected) {
        return existing;
      }
    } catch {
      // Fall through to launch a fresh instance
    }
    sharedBrowserPromise = null;
  }

  sharedBrowserPromise = (async () => {
    const localExecutable = findChromiumExecutable();
    const browser = localExecutable
      ? await puppeteer.launch({
          executablePath: localExecutable,
          headless: true,
          args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        })
      : await (async () => {
          const sparticuz = await ensureSparticuzChromium();
          return puppeteer.launch({
            executablePath: sparticuz.executablePath,
            headless: true,
            args: sparticuz.args,
            env: sparticuz.env,
          });
        })();

    browser.on('disconnected', () => {
      sharedBrowserPromise = null;
    });
    return browser;
  })().catch((err) => {
    sharedBrowserPromise = null;
    throw err;
  });

  return sharedBrowserPromise;
}

export async function renderArabicResearchPdf(
  input: PdfRenderInput
): Promise<PdfRenderResult> {
  fs.mkdirSync(settings.UPLOADS_PDFS_DIR, { recursive: true });

  const langSpec = resolveResearchLanguageSpec(input.subject, {
    studySystem: input.studySystem,
    trackLabel: input.trackLabel,
    schoolName: input.schoolName,
  });
  const lang = langSpec.code;
  const isLtr = langSpec.isLtr;

  // تطبيق التدقيق الإملائي واللغوي وضمان النقاء اللغوي الكامل حسب قواعد اللغة الحاسمة
  const rawExistingWordCount = computeFullPaperWordCount(input.paper);
  const upgradedPaper = upgradePaperToMinistryStandards(
    input.paper,
    {
      referenceCode: input.referenceCode,
      studentName: input.studentName,
      schoolName: preserveLiteralUserText(input.schoolName),
      educationalAdmin: preserveLiteralUserText(input.educationalAdmin),
      subject: input.subject,
      researchTitle: input.researchTitle,
      trackLabel: input.trackLabel,
      studySystem: input.studySystem,
      mainResearchQuestion: input.mainResearchQuestion,
      teamName: input.teamName,
      supervisorName: input.supervisorName,
      participationMode: input.participationMode,
      participants: input.participants,
      questions: (input.questions || []).map((q) =>
        sanitizeResearchTextForLang(q, lang)
      ),
    },
    {
      skipUpperCalibration: rawExistingWordCount > settings.MAX_TARGET_WORDS,
    }
  );
  if (input.teamName?.trim() && upgradedPaper.ministryMeta) {
    upgradedPaper.ministryMeta.teamName = preserveLiteralUserText(
      input.teamName
    );
  }

  const minPages =
    input.targetPagesOverride?.minPages && input.targetPagesOverride.minPages > 0
      ? input.targetPagesOverride.minPages
      : settings.MIN_PAGES;
  const maxPages =
    input.targetPagesOverride?.maxPages && input.targetPagesOverride.maxPages >= minPages
      ? input.targetPagesOverride.maxPages
      : Math.max(minPages + 1, settings.MAX_PAGES);

  const normalizedPdfMembers = getNormalizedResearchParticipants(input, lang);
  const uniqueMemberCount = Math.max(
    1,
    input.participationMode === 'INDIVIDUAL'
      ? 1
      : new Set(
          normalizedPdfMembers
            .map((m) => normalizeTocTitleForCompare(m.name))
            .filter(Boolean)
        ).size || normalizedPdfMembers.length
  );

  await acquirePdfRenderSlot();
  let page: Awaited<ReturnType<BrowserInstance['newPage']>> | null = null;
  try {
    let browser = await getSharedPdfBrowser();
    try {
      page = await browser.newPage();
    } catch {
      sharedBrowserPromise = null;
      browser = await getSharedPdfBrowser();
      page = await browser.newPage();
    }

    type RenderParams = {
      bodyFontPt: number;
      lineHeight: number;
      paragraphGapPt: number;
      pageMarginMm: number;
      breakEachMabhath: boolean;
      compactCards: boolean;
      splitConclusionPage?: boolean;
    };

    const isLargeGroup = uniqueMemberCount >= 4;
    const isMediumGroup = uniqueMemberCount >= 2 && uniqueMemberCount <= 3;

    const current: RenderParams = {
      bodyFontPt: isLargeGroup
        ? isLtr
          ? 11.0
          : 11.8
        : isMediumGroup
          ? isLtr
            ? 11.5
            : 12.3
          : isLtr
            ? 12.2
            : 13.0,
      lineHeight: isLargeGroup ? 1.50 : isMediumGroup ? 1.55 : 1.62,
      paragraphGapPt: isLargeGroup ? 4.8 : isMediumGroup ? 5.4 : 6.0,
      pageMarginMm: isLargeGroup ? 14.5 : isMediumGroup ? 15 : 15.5,
      breakEachMabhath: true,
      compactCards: true,
      splitConclusionPage: false,
    };

    const initialMinRatio = isLargeGroup ? 1.60 : isMediumGroup ? 1.82 : 2.25;
    const initialMaxRatio = isLargeGroup ? 1.92 : isMediumGroup ? 2.28 : 2.70;

    const activePage = page;
    await activePage.setViewport({ width: 673, height: 994, deviceScaleFactor: 1 });

    const withPdfTimeout = async <T,>(
      promise: Promise<T>,
      timeoutMs: number,
      label: string
    ): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error(`PDF render timeout (${label}) after ${timeoutMs}ms`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const renderWithParams = async (
      p: RenderParams,
      targetMinPagesRatio = initialMinRatio,
      targetMaxPagesRatio = initialMaxRatio
    ) => {
      const html = buildResearchHtml(input, upgradedPaper, lang, p, langSpec);
      await withPdfTimeout(
        activePage.setContent(html, { waitUntil: 'load', timeout: 90_000 }),
        90_000,
        'setContent'
      );
      await withPdfTimeout(
        activePage.evaluate(async () => {
          await Promise.allSettled([
            document.fonts.load("400 16px 'Cairo'"),
            document.fonts.load("600 16px 'Cairo'"),
            document.fonts.load("700 16px 'Cairo'"),
            document.fonts.load("400 16px 'Aref Ruqaa'"),
            document.fonts.load("700 16px 'Aref Ruqaa'"),
          ]);
          await document.fonts.ready;
        }),
        30_000,
        'fonts'
      );

      // ضمان احتواء استمارة الفريق (صفحة 1) وكل نموذج عمل فردي في صفحة A4 واحدة فقط + معايرة المباحث
      await withPdfTimeout(
        activePage.evaluate(
          (opts: {
            minRatio: number;
            maxRatio: number;
            idealRatio: number;
            isLtrDoc: boolean;
            baseLeading: number;
          }) => {
            const probe = document.getElementById('__page_probe');
            const pageH = probe ? probe.getBoundingClientRect().height : 994;
            if (!pageH || pageH < 200) return;

            const collective = document.querySelector<HTMLElement>('.collective-project-page');
            if (collective) {
              let colFont = 8.6;
              let colLine = 1.36;
              for (let step = 0; step < 8; step += 1) {
                if (collective.getBoundingClientRect().height <= pageH * 0.97) break;
                colFont = Number((colFont - 0.35).toFixed(2));
                colLine = Number((colLine - 0.04).toFixed(2));
                collective.style.fontSize = `${Math.max(6.8, colFont)}pt`;
                collective.style.lineHeight = `${Math.max(1.18, colLine)}`;
              }
            }

            const individuals = document.querySelectorAll<HTMLElement>('.individual-project-page');
            for (let idx = 0; idx < individuals.length; idx += 1) {
              const ind = individuals[idx];
              let indFont = 8.2;
              let padV = 2.5;
              let padH = 5.0;
              for (let step = 0; step < 10; step += 1) {
                if (ind.getBoundingClientRect().height <= pageH * 0.975) break;
                indFont = Number(Math.max(6.4, indFont - 0.3).toFixed(2));
                padV = Number(Math.max(1.2, padV - 0.25).toFixed(2));
                padH = Number(Math.max(3.0, padH - 0.3).toFixed(2));
                ind.style.fontSize = `${indFont}pt`;
                ind.style.setProperty('--ind-font-pt', `${indFont}pt`);
                ind.style.setProperty('--ind-cell-pad', `${padV}pt ${padH}pt`);
              }
            }

            const minFont = opts.isLtrDoc ? 9.6 : 10.2;
            const maxFont = opts.isLtrDoc ? 13.6 : 14.2;
            const minLead = Math.max(1.36, opts.baseLeading - 0.14);
            const maxLead = Math.min(1.72, opts.baseLeading + 0.12);
            const sections = document.querySelectorAll<HTMLElement>('.mabhath-section');

            for (let i = 0; i < sections.length; i += 1) {
              const sec = sections[i];
              let low = 0.0;
              let high = 1.0;
              let chosenT = 0.5;

              sec.style.setProperty(
                '--mabhath-font-pt',
                `${Number((minFont + chosenT * (maxFont - minFont)).toFixed(2))}pt`
              );
              sec.style.setProperty(
                '--mabhath-leading',
                `${Number((minLead + chosenT * (maxLead - minLead)).toFixed(2))}`
              );
              sec.style.setProperty(
                '--mabhath-p-gap',
                `${Number((3.8 + chosenT * 5.2).toFixed(1))}pt`
              );
              sec.style.setProperty(
                '--mabhath-sub-gap',
                `${Number((1.5 + chosenT * 2.4).toFixed(2))}mm`
              );
              let ratio = sec.getBoundingClientRect().height / pageH;

              if (ratio < opts.minRatio || ratio > opts.maxRatio) {
                for (let iter = 0; iter < 12; iter += 1) {
                  const mid = (low + high) / 2;
                  sec.style.setProperty(
                    '--mabhath-font-pt',
                    `${Number((minFont + mid * (maxFont - minFont)).toFixed(2))}pt`
                  );
                  sec.style.setProperty(
                    '--mabhath-leading',
                    `${Number((minLead + mid * (maxLead - minLead)).toFixed(2))}`
                  );
                  sec.style.setProperty(
                    '--mabhath-p-gap',
                    `${Number((3.8 + mid * 5.2).toFixed(1))}pt`
                  );
                  sec.style.setProperty(
                    '--mabhath-sub-gap',
                    `${Number((1.5 + mid * 2.4).toFixed(2))}mm`
                  );
                  const r = sec.getBoundingClientRect().height / pageH;
                  chosenT = mid;
                  ratio = r;
                  if (r >= opts.minRatio && r <= opts.maxRatio) {
                    if (Math.abs(r - opts.idealRatio) <= 0.08) {
                      break;
                    }
                    if (r < opts.idealRatio) {
                      low = mid;
                    } else {
                      high = mid;
                    }
                  } else if (r < opts.minRatio) {
                    low = mid;
                  } else {
                    high = mid;
                  }
                }

                const finalT = ratio > opts.maxRatio ? low : chosenT;
                sec.style.setProperty(
                  '--mabhath-font-pt',
                  `${Number((minFont + finalT * (maxFont - minFont)).toFixed(2))}pt`
                );
                sec.style.setProperty(
                  '--mabhath-leading',
                  `${Number((minLead + finalT * (maxLead - minLead)).toFixed(2))}`
                );
                sec.style.setProperty(
                  '--mabhath-p-gap',
                  `${Number((3.8 + finalT * 5.2).toFixed(1))}pt`
                );
                sec.style.setProperty(
                  '--mabhath-sub-gap',
                  `${Number((1.5 + finalT * 2.4).toFixed(2))}mm`
                );
              }
            }
          },
          {
            minRatio: targetMinPagesRatio,
            maxRatio: targetMaxPagesRatio,
            idealRatio: (targetMinPagesRatio + targetMaxPagesRatio) / 2,
            isLtrDoc: isLtr,
            baseLeading: p.lineHeight,
          }
        ),
        30_000,
        'calibrate'
      );

      // التمريرة الأولى: حساب أرقام الصفحات الفعلية من /Dests داخل PDF وحقنها في الفهرس ثم التمريرة النهائية
      const pass1Buf = Buffer.from(
        await withPdfTimeout(
          activePage.pdf({
            format: 'A4',
            printBackground: true,
            preferCSSPageSize: true,
            timeout: 90_000,
          }),
          90_000,
          'pdf-pass1'
        )
      );

      const destPageMap = extractDestPageMapFromPdf(pass1Buf);
      let finalBuf = pass1Buf;
      if (Object.keys(destPageMap).length > 0) {
        await withPdfTimeout(
          activePage.evaluate((map: Record<string, number>) => {
            const nodes = document.querySelectorAll<HTMLElement>('[data-toc-target]');
            for (let idx = 0; idx < nodes.length; idx += 1) {
              const el = nodes[idx];
              const target = el.getAttribute('data-toc-target') || '';
              const num = map[target];
              if (typeof num === 'number' && num > 0) {
                el.textContent = String(num);
              }
            }
          }, destPageMap),
          15_000,
          'inject-toc-pages'
        );

        finalBuf = Buffer.from(
          await withPdfTimeout(
            activePage.pdf({
              format: 'A4',
              printBackground: true,
              preferCSSPageSize: true,
              timeout: 90_000,
            }),
            90_000,
            'pdf-pass2'
          )
        );
      }

      return { buf: finalBuf, count: countPdfPagesFromBuffer(finalBuf) };
    };

    let { buf: pdfBuffer, count: pageCount } = await renderWithParams(current);

    if (pageCount > maxPages) {
      const tighter = await renderWithParams(
        {
          ...current,
          bodyFontPt: isLtr ? 10.6 : 11.2,
          lineHeight: 1.44,
          paragraphGapPt: 4.0,
          pageMarginMm: 13.5,
        },
        1.52,
        1.88
      );
      if (tighter.count <= maxPages || tighter.count < pageCount) {
        pdfBuffer = tighter.buf;
        pageCount = tighter.count;
      }
      if (pageCount > maxPages) {
        const ultraTight = await renderWithParams(
          {
            ...current,
            bodyFontPt: isLtr ? 10.0 : 10.6,
            lineHeight: 1.38,
            paragraphGapPt: 3.4,
            pageMarginMm: 12.5,
          },
          1.25,
          1.72
        );
        if (ultraTight.count <= maxPages || ultraTight.count < pageCount) {
          pdfBuffer = ultraTight.buf;
          pageCount = ultraTight.count;
        }
      }
    } else if (pageCount < minPages) {
      const roomier = await renderWithParams(
        {
          ...current,
          bodyFontPt: isLtr ? 13.2 : 14.0,
          lineHeight: 1.72,
          paragraphGapPt: 7.4,
          pageMarginMm: 17,
          splitConclusionPage: pageCount <= minPages - 1,
        },
        2.58,
        2.94
      );
      if (roomier.count >= minPages && roomier.count <= maxPages) {
        pdfBuffer = roomier.buf;
        pageCount = roomier.count;
      } else if (Math.abs(roomier.count - minPages) < Math.abs(pageCount - minPages)) {
        pdfBuffer = roomier.buf;
        pageCount = roomier.count;
      }
    }

    const safeTag =
      input.referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'paper';
    const pdfFilename = `v9form_${safeTag}_${crypto.randomUUID()}.pdf`;
    const targetPath = path.resolve(settings.UPLOADS_PDFS_DIR, pdfFilename);
    if (!targetPath.startsWith(settings.UPLOADS_PDFS_DIR + path.sep)) {
      throw new Error('مسار حفظ ملف PDF غير صالح.');
    }

    fs.writeFileSync(targetPath, pdfBuffer);
    return {
      pdfFilename,
      pageCount,
      wordCount: upgradedPaper.totalWordCount,
      paper: upgradedPaper,
    };
  } finally {
    if (page) {
      await page.close().catch(() => undefined);
    }
    releasePdfRenderSlot();
  }
}

export function isLegacyBrandedPdfFilename(
  pdfFilename: string | null | undefined
): boolean {
  if (!pdfFilename || !pdfFilename.trim()) return false;
  return (
    !pdfFilename.startsWith('v9form_') &&
    !pdfFilename.startsWith('manual_') &&
    !pdfFilename.startsWith('synced_')
  );
}
