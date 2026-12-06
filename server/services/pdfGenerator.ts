import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chromiumPack, { inflate, setupLambdaEnvironment } from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { settings } from '../../config/settings.ts';
import type { ParticipantRecord } from '../db.ts';
import {
  detectResearchLanguage,
  type GeneratedResearchPaper,
  type ResearchLanguage,
} from './aiResearch.ts';

export interface PdfRenderInput {
  referenceCode: string;
  studentName: string;
  schoolName: string;
  educationalAdmin: string;
  subject: string;
  researchTitle: string;
  participationMode: 'INDIVIDUAL' | 'GROUP';
  participants: ParticipantRecord[];
  questions: string[];
  paper: GeneratedResearchPaper;
}

export interface PdfRenderResult {
  pdfFilename: string;
  pageCount: number;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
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

function buildFontFaceCss(): string {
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
  return rules.join('\n');
}

function countPdfPagesFromBuffer(pdfBuffer: Buffer): number {
  const text = pdfBuffer.toString('latin1');
  const matches = text.match(/\/Type\s*\/Page\b/g);
  return matches ? matches.length : 0;
}

function getLocaleCopy(lang: ResearchLanguage) {
  if (lang === 'EN') {
    return {
      isLtr: true,
      langAttr: 'en',
      dirAttr: 'ltr',
      locale: 'en-EG',
      ministryLine: 'Arab Republic of Egypt — Ministry of Education and Technical Education',
      adminLabel: 'Educational Administration',
      schoolLabel: 'School',
      brandSubtitle: 'Academic Research Platform — 2nd Baccalaureate',
      brandTag: `${settings.PLATFORM_NAME} · Baccalaureate`,
      stageLabel: 'Academic Research Paper — 2nd Baccalaureate',
      subjectLabel: 'Subject',
      individualLabel: 'Individual Research (1 Student — 5 Questions)',
      groupLabel: (count: number) => `Group Research (${count} Students — 5 Questions)`,
      modeWord: 'Mode',
      wordsLabel: 'Total Word Count',
      wordsUnit: 'words',
      participantsHeading: 'Student / Research Team & Five-Question Assignment:',
      colIndex: '#',
      colName: 'Student Name',
      colRole: 'Role',
      colQuestions: 'Assigned Questions',
      defaultIndividualRole: 'Lead Researcher',
      defaultGroupRole: 'Team Member',
      qPrefix: 'Q',
      qSep: ', ',
      refPrefix: 'Reference',
      issuedBy: `Issued by ${settings.PLATFORM_NAME} Platform`,
      tocTitle: 'Table of Contents',
      tocIntroMeta: 'Background & Methodology',
      tocConclusionMeta: 'Findings & Recommendations',
      tocRefsTitle: 'Academic References & Sources',
      tocRefsMeta: (n: number) => `${n} Verified Sources`,
      sectionKicker: (n: number) => `Section ${n} of ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Research Question (${n}):`,
      takeawayTitle: (n: number) => `Key Analytical Takeaway — Section ${n}`,
      objectivesHeading: 'Key Research Objectives',
      methodologyHeading: 'Research Methodology & Work Plan',
      findingsHeading: 'Key Findings from the Five Research Questions',
      recommendationsHeading: 'Practical Recommendations',
      referencesHeading: 'Academic References & Sources',
      headerTitle: (title: string) => `${settings.PLATFORM_NAME} — English Research : ${title.slice(0, 48)}`,
      footerPageContent: '"Page " counter(page) " of " counter(pages)',
    };
  }

  if (lang === 'FR') {
    return {
      isLtr: true,
      langAttr: 'fr',
      dirAttr: 'ltr',
      locale: 'fr-EG',
      ministryLine: "République Arabe d'Égypte — Ministère de l'Éducation et de l'Enseignement Technique",
      adminLabel: 'Administration scolaire',
      schoolLabel: 'Établissement',
      brandSubtitle: 'Plateforme de recherche académique — 2e Baccalauréat',
      brandTag: `${settings.PLATFORM_NAME} · Baccalauréat`,
      stageLabel: 'Mémoire de recherche académique — 2e Baccalauréat',
      subjectLabel: 'Matière',
      individualLabel: 'Recherche individuelle (1 étudiant — 5 questions)',
      groupLabel: (count: number) => `Recherche collective (${count} étudiants — 5 questions)`,
      modeWord: 'Mode',
      wordsLabel: 'Nombre total de mots',
      wordsUnit: 'mots',
      participantsHeading: 'Étudiant / Équipe de recherche et répartition des 5 questions :',
      colIndex: 'N°',
      colName: "Nom de l'étudiant",
      colRole: 'Rôle',
      colQuestions: 'Questions attribuées',
      defaultIndividualRole: 'Chercheur principal',
      defaultGroupRole: "Membre de l'équipe",
      qPrefix: 'Q',
      qSep: ', ',
      refPrefix: 'Référence',
      issuedBy: `Édité par la plateforme ${settings.PLATFORM_NAME}`,
      tocTitle: 'Table des matières',
      tocIntroMeta: 'Contexte et méthodologie',
      tocConclusionMeta: 'Résultats et recommandations',
      tocRefsTitle: 'Références et sources académiques',
      tocRefsMeta: (n: number) => `${n} sources vérifiées`,
      sectionKicker: (n: number) => `Section ${n} sur ${settings.QUESTIONS_COUNT}`,
      sectionQuestionLabel: (n: number) => `Question de recherche (${n}) :`,
      takeawayTitle: (n: number) => `Synthèse analytique — Section ${n}`,
      objectivesHeading: 'Objectifs principaux de la recherche',
      methodologyHeading: 'Méthodologie et plan de travail',
      findingsHeading: 'Principaux résultats des cinq questions',
      recommendationsHeading: 'Recommandations pratiques',
      referencesHeading: 'Références et sources académiques',
      headerTitle: (title: string) => `${settings.PLATFORM_NAME} — Recherche en français : ${title.slice(0, 44)}`,
      footerPageContent: '"Page " counter(page) " sur " counter(pages)',
    };
  }

  return {
    isLtr: false,
    langAttr: 'ar',
    dirAttr: 'rtl',
    locale: 'ar-EG',
    ministryLine: 'جمهورية مصر العربية — وزارة التربية والتعليم والتعليم الفني',
    adminLabel: 'الإدارة التعليمية',
    schoolLabel: 'المدرسة',
    brandSubtitle: 'للأبحاث الأكاديمية — ثانية بكالوريا',
    brandTag: settings.PLATFORM_NAME,
    stageLabel: 'بحث علمي منهجي لطلاب الصف الثاني بكالوريا',
    subjectLabel: 'المادة الدراسية',
    individualLabel: 'بحث فردي (طالب واحد — 5 أسئلة)',
    groupLabel: (count: number) => `بحث جماعي (${count} طلاب — 5 أسئلة)`,
    modeWord: 'نظام البحث',
    wordsLabel: 'إجمالي الكلمات',
    wordsUnit: 'كلمة',
    participantsHeading: 'بيانات الطالب / فريق البحث وتوزيع الأسئلة الخمسة:',
    colIndex: 'م',
    colName: 'اسم الطالب',
    colRole: 'الدور البحثي',
    colQuestions: 'الأسئلة المكلف بها',
    defaultIndividualRole: 'الباحث الرئيسي',
    defaultGroupRole: 'عضو فريق البحث',
    qPrefix: 'السؤال ',
    qSep: '، ',
    refPrefix: 'الرقم المرجعي للطلب',
    issuedBy: `إصدار منصة ${settings.PLATFORM_NAME}`,
    tocTitle: 'فهرس المحتويات',
    tocIntroMeta: 'تمهيد ومنهجية البحث',
    tocConclusionMeta: 'النتائج والتوصيات',
    tocRefsTitle: 'قائمة المراجع والمصادر العلمية',
    tocRefsMeta: (n: number) => `${n} مراجع معتمدة`,
    sectionKicker: (n: number) => `المبحث ${n} من ${settings.QUESTIONS_COUNT}`,
    sectionQuestionLabel: (n: number) => `السؤال البحثي رقم (${n}):`,
    takeawayTitle: (n: number) => `الخلاصة التحليلية للمبحث ${n}`,
    objectivesHeading: 'أهداف البحث الرئيسية',
    methodologyHeading: 'منهجية البحث وخطة العمل',
    findingsHeading: 'أبرز النتائج المستخلصة من الأسئلة الخمسة',
    recommendationsHeading: 'التوصيات والمقترحات التطبيقية',
    referencesHeading: 'المراجع والمصادر العلمية',
    headerTitle: (title: string) => `${settings.PLATFORM_NAME} — ${title.slice(0, 52)}`,
    footerPageContent: '"صفحة " counter(page) " من " counter(pages)',
  };
}

function buildResearchHtml(
  input: PdfRenderInput,
  lang: ResearchLanguage,
  bodyFontPt: number,
  lineHeight: number,
  paragraphGapPt: number
): string {
  const copy = getLocaleCopy(lang);
  const fontCss = buildFontFaceCss();
  const formattedDate = new Intl.DateTimeFormat(copy.locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date());

  const participantsRows = input.participants
    .map((p, idx) => {
      const qLabels = p.questionNumbers
        .map((q) => `${copy.qPrefix}${q}`)
        .join(copy.qSep);
      const defaultRole =
        input.participationMode === 'INDIVIDUAL'
          ? copy.defaultIndividualRole
          : copy.defaultGroupRole;

      return `
        <tr>
          <td>${idx + 1}</td>
          <td dir="auto">${escapeHtml(p.name)}</td>
          <td dir="auto">${escapeHtml(p.role || defaultRole)}</td>
          <td>${escapeHtml(qLabels)}</td>
        </tr>
      `;
    })
    .join('');

  const tocMabahithRows = input.paper.mabāhith
    .map(
      (m) => `
      <div class="toc-row">
        <div class="toc-title">
          <strong>${escapeHtml(m.mabhathTitle)}</strong>
          <div class="toc-sub">${escapeHtml(m.questionText)}</div>
        </div>
        <div class="toc-meta" dir="auto">${escapeHtml(m.assignedStudentLabel)}</div>
      </div>
    `
    )
    .join('');

  const mabāhithHtml = input.paper.mabāhith
    .map((m) => {
      const subsectionsHtml = m.subsections
        .map(
          (sub) => `
          <div class="subsection">
            <h3 class="subsection-heading">
              <span class="sub-label">${escapeHtml(sub.label)}:</span>
              ${escapeHtml(sub.heading)}
            </h3>
            ${sub.paragraphs
              .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
              .join('')}
          </div>
        `
        )
        .join('');

      return `
        <section class="page-section mabhath-section">
          <div class="mabhath-header">
            <div class="mabhath-kicker">${copy.sectionKicker(m.questionNumber)}</div>
            <h2 class="mabhath-title">${escapeHtml(m.mabhathTitle)}</h2>
            <div class="mabhath-question-box">
              <div class="q-label">${copy.sectionQuestionLabel(m.questionNumber)}</div>
              <div class="q-text">${escapeHtml(m.questionText)}</div>
              <div class="q-student" dir="auto">${escapeHtml(m.assignedStudentLabel)}</div>
            </div>
          </div>

          <p class="mabhath-intro-note">${escapeHtml(m.introNote)}</p>

          ${subsectionsHtml}

          <div class="takeaway-box">
            <div class="takeaway-title">${copy.takeawayTitle(m.questionNumber)}</div>
            <p class="takeaway-text">${escapeHtml(m.keyTakeaway)}</p>
          </div>
        </section>
      `;
    })
    .join('');

  const referencesHtml = input.paper.references
    .map(
      (ref, idx) => `
      <li class="reference-item">
        <strong>[${idx + 1}] ${escapeHtml(ref.title)}</strong>
        — <span>${escapeHtml(ref.authorOrSource)}</span>
        ${ref.details ? `<div class="ref-details">${escapeHtml(ref.details)}</div>` : ''}
      </li>
    `
    )
    .join('');

  const bodyFontFamily = copy.isLtr
    ? "'BkLatin', 'BkNaskh', Georgia, serif"
    : "'BkNaskh', 'Noto Naskh Arabic', serif";
  const headingFontFamily = copy.isLtr
    ? "'BkLatin', 'BkKufi', Arial, sans-serif"
    : "'BkKufi', 'Noto Kufi Arabic', sans-serif";

  const wordCountStr = copy.isLtr
    ? input.paper.totalWordCount.toLocaleString('en-US')
    : input.paper.totalWordCount.toLocaleString('ar-EG');

  return `<!doctype html>
<html lang="${copy.langAttr}" dir="${copy.dirAttr}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(input.researchTitle)} — ${escapeHtml(settings.PLATFORM_NAME)}</title>
  <style>
    ${fontCss}

    :root {
      --body-size: ${bodyFontPt}pt;
      --body-leading: ${lineHeight};
      --p-gap: ${paragraphGapPt}pt;
      --brand-teal: #0f766e;
      --brand-dark: #0f172a;
      --brand-muted: #475569;
      --border-hairline: #cbd5e1;
      --surface-soft: #f8fafc;
    }

    @page {
      size: A4;
      margin: 24mm 20mm 24mm 20mm;
      @top-center {
        content: "${escapeHtml(copy.headerTitle(input.researchTitle))}";
        font-family: ${headingFontFamily};
        font-size: 8.5pt;
        color: #64748b;
        border-bottom: 0.5pt solid #e2e8f0;
        padding-bottom: 4pt;
        margin-bottom: 8pt;
      }
      @bottom-center {
        content: ${copy.footerPageContent};
        font-family: ${headingFontFamily};
        font-size: 9pt;
        color: #475569;
        border-top: 0.5pt solid #e2e8f0;
        padding-top: 4pt;
      }
    }

    @page :first {
      margin: 16mm 18mm 16mm 18mm;
      @top-center { content: none; border: none; }
      @bottom-center { content: none; border: none; }
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 0;
      direction: ${copy.dirAttr};
      font-family: ${bodyFontFamily};
      font-size: var(--body-size);
      line-height: var(--body-leading);
      color: #1e293b;
      text-align: justify;
    }

    h1, h2, h3, h4, .kufi {
      font-family: ${headingFontFamily};
      color: var(--brand-dark);
      line-height: 1.5;
    }

    .cover-page {
      min-height: 256mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      border: 1.5pt solid var(--brand-teal);
      padding: 16mm 14mm;
      background: #ffffff;
      page-break-after: always;
    }

    .cover-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12pt;
      border-bottom: 1pt solid var(--border-hairline);
      padding-bottom: 10mm;
    }

    .cover-ministry {
      font-size: 10pt;
      color: var(--brand-muted);
      line-height: 1.75;
    }

    .cover-brand-box {
      text-align: ${copy.isLtr ? 'right' : 'left'};
      border: 1pt solid var(--brand-teal);
      padding: 5pt 14pt;
      background: #f0fdfa;
      flex-shrink: 0;
    }

    .cover-brand-name {
      font-family: ${headingFontFamily};
      font-size: 15pt;
      font-weight: 700;
      color: var(--brand-teal);
    }

    .cover-brand-sub {
      font-size: 8.5pt;
      color: var(--brand-muted);
    }

    .cover-center {
      text-align: center;
      padding: 12mm 6mm;
    }

    .cover-stage-label {
      font-family: ${headingFontFamily};
      font-size: 11.5pt;
      color: var(--brand-teal);
      font-weight: 700;
      margin-bottom: 6mm;
    }

    .cover-subject {
      font-family: ${headingFontFamily};
      font-size: 13.5pt;
      color: var(--brand-dark);
      margin-bottom: 6mm;
    }

    .cover-title-frame {
      border-top: 2pt solid var(--brand-teal);
      border-bottom: 2pt solid var(--brand-teal);
      background: var(--surface-soft);
      padding: 10mm 8mm;
      margin: 0 auto 10mm auto;
    }

    .cover-research-title {
      font-size: 19pt;
      font-weight: 700;
      margin: 0;
      color: var(--brand-dark);
      line-height: 1.5;
    }

    .cover-meta-line {
      font-size: 10pt;
      color: var(--brand-muted);
      margin-top: 4mm;
    }

    .cover-participants-block {
      margin-top: 6mm;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }

    .cover-section-label {
      font-family: ${headingFontFamily};
      font-size: 10.5pt;
      font-weight: 700;
      color: var(--brand-dark);
      margin-bottom: 3mm;
    }

    .participants-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.5pt;
      font-family: ${headingFontFamily};
    }

    .participants-table th,
    .participants-table td {
      border: 0.75pt solid var(--border-hairline);
      padding: 5pt 8pt;
      text-align: ${copy.isLtr ? 'left' : 'right'};
    }

    .participants-table th {
      background: #f1f5f9;
      color: var(--brand-dark);
      font-weight: 700;
    }

    .cover-footer {
      border-top: 1pt solid var(--border-hairline);
      padding-top: 5mm;
      display: flex;
      justify-content: space-between;
      font-size: 9pt;
      color: var(--brand-muted);
      font-family: ${headingFontFamily};
    }

    .toc-page {
      page-break-after: always;
    }

    .section-banner {
      border-bottom: 1.5pt solid var(--brand-teal);
      padding-bottom: 4mm;
      margin-bottom: 7mm;
    }

    .section-banner h2 {
      margin: 0;
      font-size: 16pt;
      color: var(--brand-teal);
    }

    .toc-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 10pt;
      padding: 6pt 0;
      border-bottom: 0.5pt dashed #cbd5e1;
    }

    .toc-title {
      font-size: 10.5pt;
      line-height: 1.55;
      flex: 1;
    }

    .toc-sub {
      font-size: 9pt;
      color: var(--brand-muted);
      margin-top: 2pt;
    }

    .toc-meta {
      font-family: ${headingFontFamily};
      font-size: 8.5pt;
      color: var(--brand-teal);
      white-space: nowrap;
      padding-top: 2pt;
    }

    .page-section {
      page-break-before: always;
    }

    .mabhath-header {
      margin-bottom: 6mm;
    }

    .mabhath-kicker {
      font-family: ${headingFontFamily};
      font-size: 9.5pt;
      font-weight: 700;
      color: var(--brand-teal);
      margin-bottom: 2mm;
    }

    .mabhath-title {
      font-size: 15.5pt;
      font-weight: 700;
      margin: 0 0 4mm 0;
      color: var(--brand-dark);
    }

    .mabhath-question-box {
      border: 1pt solid var(--border-hairline);
      background: var(--surface-soft);
      padding: 5mm 6mm;
    }

    .q-label {
      font-family: ${headingFontFamily};
      font-size: 9.5pt;
      font-weight: 700;
      color: var(--brand-teal);
      margin-bottom: 2pt;
    }

    .q-text {
      font-family: ${headingFontFamily};
      font-size: 11pt;
      font-weight: 700;
      color: var(--brand-dark);
      line-height: 1.6;
    }

    .q-student {
      font-size: 9.5pt;
      color: var(--brand-muted);
      margin-top: 4pt;
    }

    .mabhath-intro-note {
      font-size: var(--body-size);
      margin: 4mm 0 5mm 0;
      color: #334155;
    }

    .subsection {
      margin-bottom: 5mm;
    }

    .subsection-heading {
      font-size: 12pt;
      font-weight: 700;
      color: var(--brand-dark);
      margin: 5mm 0 3mm 0;
      border-bottom: 0.75pt solid #e2e8f0;
      padding-bottom: 2pt;
      page-break-after: avoid;
    }

    .sub-label {
      color: var(--brand-teal);
      ${copy.isLtr ? 'margin-right: 4pt;' : 'margin-left: 4pt;'}
    }

    .body-paragraph {
      margin: 0 0 var(--p-gap) 0;
      text-indent: 6mm;
    }

    .takeaway-box {
      border: 1pt solid #99f6e4;
      background: #f0fdfa;
      padding: 4.5mm 6mm;
      margin-top: 6mm;
      page-break-inside: avoid;
    }

    .takeaway-title {
      font-family: ${headingFontFamily};
      font-size: 10.5pt;
      font-weight: 700;
      color: var(--brand-teal);
      margin-bottom: 2mm;
    }

    .takeaway-text {
      margin: 0;
      font-size: calc(var(--body-size) - 0.5pt);
    }

    .bullet-list {
      margin: 3mm 0 6mm 0;
      ${copy.isLtr ? 'padding-left: 6mm;' : 'padding-right: 6mm;'}
    }

    .bullet-list li {
      margin-bottom: 3.5mm;
    }

    .references-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .reference-item {
      padding: 4mm 0;
      border-bottom: 0.5pt solid #e2e8f0;
      page-break-inside: avoid;
    }

    .ref-details {
      font-size: 10pt;
      color: var(--brand-muted);
      margin-top: 1.5mm;
    }
  </style>
</head>
<body>
  <div class="cover-page">
    <div class="cover-top">
      <div class="cover-ministry kufi">
        <div>${escapeHtml(copy.ministryLine)}</div>
        <div>${escapeHtml(copy.adminLabel)}: <span dir="auto">${escapeHtml(input.educationalAdmin)}</span></div>
        <div>${escapeHtml(copy.schoolLabel)}: <span dir="auto">${escapeHtml(input.schoolName)}</span></div>
      </div>
      <div class="cover-brand-box">
        <div class="cover-brand-name">${escapeHtml(copy.brandTag)}</div>
        <div class="cover-brand-sub">${escapeHtml(copy.brandSubtitle)}</div>
      </div>
    </div>

    <div class="cover-center">
      <div class="cover-stage-label">${escapeHtml(copy.stageLabel)}</div>
      <div class="cover-subject">${escapeHtml(copy.subjectLabel)}: <span dir="auto">${escapeHtml(input.subject)}</span></div>

      <div class="cover-title-frame">
        <h1 class="cover-research-title" dir="auto">${escapeHtml(input.researchTitle)}</h1>
      </div>

      <div class="cover-meta-line kufi">
        ${escapeHtml(copy.modeWord)}: ${
          input.participationMode === 'INDIVIDUAL'
            ? escapeHtml(copy.individualLabel)
            : escapeHtml(copy.groupLabel(input.participants.length))
        }
        &nbsp;·&nbsp;
        ${escapeHtml(copy.wordsLabel)}: ${escapeHtml(wordCountStr)} ${escapeHtml(copy.wordsUnit)}
      </div>
    </div>

    <div class="cover-participants-block">
      <div class="cover-section-label">${escapeHtml(copy.participantsHeading)}</div>
      <table class="participants-table">
        <thead>
          <tr>
            <th>${escapeHtml(copy.colIndex)}</th>
            <th>${escapeHtml(copy.colName)}</th>
            <th>${escapeHtml(copy.colRole)}</th>
            <th>${escapeHtml(copy.colQuestions)}</th>
          </tr>
        </thead>
        <tbody>
          ${participantsRows}
        </tbody>
      </table>
    </div>

    <div class="cover-footer">
      <span>${escapeHtml(copy.refPrefix)}: ${escapeHtml(input.referenceCode)}</span>
      <span>${escapeHtml(copy.issuedBy)} · ${escapeHtml(formattedDate)}</span>
    </div>
  </div>

  <section class="toc-page">
    <div class="section-banner">
      <h2>${escapeHtml(copy.tocTitle)}</h2>
    </div>

    <div class="toc-row">
      <div class="toc-title"><strong>1. ${escapeHtml(input.paper.introduction.title)}</strong></div>
      <div class="toc-meta">${escapeHtml(copy.tocIntroMeta)}</div>
    </div>

    ${tocMabahithRows}

    <div class="toc-row">
      <div class="toc-title"><strong>${settings.QUESTIONS_COUNT + 2}. ${escapeHtml(input.paper.conclusion.title)}</strong></div>
      <div class="toc-meta">${escapeHtml(copy.tocConclusionMeta)}</div>
    </div>

    <div class="toc-row">
      <div class="toc-title"><strong>${settings.QUESTIONS_COUNT + 3}. ${escapeHtml(copy.tocRefsTitle)}</strong></div>
      <div class="toc-meta">${escapeHtml(copy.tocRefsMeta(input.paper.references.length))}</div>
    </div>
  </section>

  <section class="page-section">
    <div class="section-banner">
      <h2>${escapeHtml(input.paper.introduction.title)}</h2>
    </div>
    ${input.paper.introduction.paragraphs
      .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
      .join('')}

    <h3 class="subsection-heading">${escapeHtml(copy.objectivesHeading)}</h3>
    <ul class="bullet-list">
      ${input.paper.introduction.objectives
        .map((obj) => `<li>${escapeHtml(obj)}</li>`)
        .join('')}
    </ul>

    <div class="takeaway-box">
      <div class="takeaway-title">${escapeHtml(copy.methodologyHeading)}</div>
      <p class="takeaway-text">${escapeHtml(input.paper.introduction.methodologyNote)}</p>
    </div>
  </section>

  ${mabāhithHtml}

  <section class="page-section">
    <div class="section-banner">
      <h2>${escapeHtml(input.paper.conclusion.title)}</h2>
    </div>
    ${input.paper.conclusion.paragraphs
      .map((p) => `<p class="body-paragraph">${escapeHtml(p)}</p>`)
      .join('')}

    <h3 class="subsection-heading">${escapeHtml(copy.findingsHeading)}</h3>
    <ul class="bullet-list">
      ${input.paper.conclusion.keyFindings
        .map((f) => `<li>${escapeHtml(f)}</li>`)
        .join('')}
    </ul>

    <h3 class="subsection-heading">${escapeHtml(copy.recommendationsHeading)}</h3>
    <ul class="bullet-list">
      ${input.paper.conclusion.recommendations
        .map((r) => `<li>${escapeHtml(r)}</li>`)
        .join('')}
    </ul>
  </section>

  <section class="page-section">
    <div class="section-banner">
      <h2>${escapeHtml(copy.referencesHeading)}</h2>
    </div>
    <ul class="references-list">
      ${referencesHtml}
    </ul>
  </section>
</body>
</html>`;
}

let sparticuzPreparePromise: Promise<string> | null = null;

function resolveSparticuzBinDir(): string {
  const cwdBin = path.resolve(
    process.cwd(),
    'node_modules',
    '@sparticuz',
    'chromium',
    'bin'
  );
  if (fs.existsSync(cwdBin)) {
    return cwdBin;
  }
  const entryPath = fileURLToPath(import.meta.resolve('@sparticuz/chromium'));
  return path.resolve(path.dirname(entryPath), '..', 'bin');
}

async function ensureSparticuzChromium(): Promise<{
  executablePath: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}> {
  const al2023LibDir = path.join(os.tmpdir(), 'al2023', 'lib');
  setupLambdaEnvironment(al2023LibDir);

  if (!sparticuzPreparePromise) {
    sparticuzPreparePromise = (async () => {
      const binDir = resolveSparticuzBinDir();

      // @sparticuz/chromium only inflates al2023.tar.br on AWS/Vercel by default;
      // Cloud Run minimal Debian/Ubuntu containers also lack libnspr4.so & libnss3.so,
      // so we always inflate the bundled shared libraries and fonts here.
      const libArchive = path.join(binDir, 'al2023.tar.br');
      if (
        fs.existsSync(libArchive) &&
        !fs.existsSync(path.join(al2023LibDir, 'libnspr4.so'))
      ) {
        await inflate(libArchive);
      }

      const fontsArchive = path.join(binDir, 'fonts.tar.br');
      if (
        fs.existsSync(fontsArchive) &&
        !fs.existsSync(path.join(os.tmpdir(), 'fonts'))
      ) {
        await inflate(fontsArchive);
      }

      return chromiumPack.executablePath(binDir);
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

export async function renderArabicResearchPdf(
  input: PdfRenderInput
): Promise<PdfRenderResult> {
  fs.mkdirSync(settings.UPLOADS_PDFS_DIR, { recursive: true });

  const lang = detectResearchLanguage(input.subject);
  const isLtr = lang === 'EN' || lang === 'FR';
  const localExecutable = findChromiumExecutable();

  let browser;
  if (localExecutable) {
    browser = await puppeteer.launch({
      executablePath: localExecutable,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });
  } else {
    const sparticuz = await ensureSparticuzChromium();
    browser = await puppeteer.launch({
      executablePath: sparticuz.executablePath,
      headless: true,
      args: sparticuz.args,
      env: sparticuz.env,
    });
  }

  try {
    const page = await browser.newPage();

    let bodyFontPt = isLtr ? 12.2 : 13.5;
    let lineHeight = isLtr ? 1.85 : 1.98;
    let paragraphGapPt = isLtr ? 10 : 11;

    let html = buildResearchHtml(
      input,
      lang,
      bodyFontPt,
      lineHeight,
      paragraphGapPt
    );
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    let pdfBuffer = Buffer.from(
      await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
      })
    );
    let pageCount = countPdfPagesFromBuffer(pdfBuffer);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (pageCount >= settings.MIN_PAGES && pageCount <= settings.MAX_PAGES) {
        break;
      }
      if (pageCount < settings.MIN_PAGES) {
        const ratio = settings.MIN_PAGES / Math.max(1, pageCount);
        bodyFontPt = Math.min(15.2, Number((bodyFontPt * Math.sqrt(ratio)).toFixed(2)));
        lineHeight = Math.min(2.28, Number((lineHeight + 0.14).toFixed(2)));
        paragraphGapPt = Math.min(16, paragraphGapPt + 2.5);
      } else if (pageCount > settings.MAX_PAGES) {
        const ratio = settings.MAX_PAGES / Math.max(1, pageCount);
        bodyFontPt = Math.max(10.8, Number((bodyFontPt * Math.sqrt(ratio)).toFixed(2)));
        lineHeight = Math.max(1.62, Number((lineHeight - 0.12).toFixed(2)));
        paragraphGapPt = Math.max(6.5, paragraphGapPt - 2);
      }

      html = buildResearchHtml(
        input,
        lang,
        bodyFontPt,
        lineHeight,
        paragraphGapPt
      );
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      pdfBuffer = Buffer.from(
        await page.pdf({
          format: 'A4',
          printBackground: true,
          preferCSSPageSize: true,
        })
      );
      pageCount = countPdfPagesFromBuffer(pdfBuffer);
    }

    const pdfFilename = `research_${input.referenceCode}_${crypto.randomUUID()}.pdf`;
    const targetPath = path.resolve(settings.UPLOADS_PDFS_DIR, pdfFilename);
    if (!targetPath.startsWith(settings.UPLOADS_PDFS_DIR + path.sep)) {
      throw new Error('مسار حفظ ملف PDF غير صالح.');
    }

    fs.writeFileSync(targetPath, pdfBuffer);
    return {
      pdfFilename,
      pageCount,
    };
  } finally {
    await browser.close();
  }
}
