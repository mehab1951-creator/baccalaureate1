import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import type { ResearchRequestItem } from '../types';

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isLtrSubject(subject: string): boolean {
  const norm = (subject || '').trim().toLowerCase();
  return (
    norm.includes('لغات') ||
    norm.includes('انجليز') ||
    norm.includes('إنجليز') ||
    norm.includes('المان') ||
    norm.includes('ألمان') ||
    norm.includes('فرنس') ||
    /\b(english|german|deutsch|french|français|mathematics|physics|chemistry|biology|integrated\s+sciences|programming|computer\s+science)\b/i.test(
      norm
    )
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v ?? '').trim()).filter(Boolean);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const CLIENT_RESEARCH_CSS = `
  * {
    box-sizing: border-box;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    font-family: 'IBM Plex Sans Arabic', 'Traditional Arabic', 'Tahoma', 'Arial', sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  #measure-root {
    width: 794px;
    padding: 0 46px;
    background: #ffffff;
  }
  .a4-page {
    width: 794px;
    height: 1123px;
    padding: 40px 46px 38px 46px;
    background: #ffffff;
    color: #0f172a;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    position: relative;
  }
  .a4-page-body {
    flex: 1;
    overflow: hidden;
  }
  .a4-page-footer {
    border-top: 1px solid #cbd5e1;
    padding-top: 8px;
    margin-top: 10px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 10.5px;
    color: #64748b;
  }
  .pdf-block {
    margin-bottom: 11px;
  }
  .cover-banner {
    text-align: center;
    border-bottom: 2px solid #0f766e;
    padding-bottom: 14px;
    margin-bottom: 16px;
  }
  .cover-kicker {
    font-size: 13px;
    font-weight: 700;
    color: #0f766e;
    margin-bottom: 4px;
  }
  .cover-ministry {
    font-size: 16px;
    font-weight: 700;
    color: #0f172a;
    margin-bottom: 4px;
  }
  .cover-sub {
    font-size: 12.5px;
    color: #475569;
  }
  .cover-title-box {
    background: #f0fdfa;
    border: 1.5px solid #99f6e4;
    border-radius: 10px;
    padding: 18px 20px;
    text-align: center;
    margin: 14px 0 18px 0;
  }
  .cover-subject-pill {
    display: inline-block;
    background: #0f766e;
    color: #ffffff;
    font-size: 12px;
    font-weight: 700;
    padding: 4px 14px;
    border-radius: 999px;
    margin-bottom: 10px;
  }
  .cover-title {
    font-size: 20px;
    font-weight: 700;
    color: #0f172a;
    line-height: 1.5;
    margin: 0;
  }
  .meta-table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0 14px 0;
    font-size: 12px;
  }
  .meta-table th,
  .meta-table td {
    border: 1px solid #cbd5e1;
    padding: 7px 10px;
    vertical-align: middle;
  }
  .meta-table th {
    background: #f1f5f9;
    color: #0f172a;
    font-weight: 700;
    width: 28%;
  }
  .section-heading {
    font-size: 16.5px;
    font-weight: 700;
    color: #0f766e;
    border-bottom: 1.5px solid #ccfbf1;
    padding-bottom: 5px;
    margin: 6px 0 8px 0;
  }
  .sub-heading {
    font-size: 13.5px;
    font-weight: 700;
    color: #1e293b;
    margin: 8px 0 4px 0;
  }
  .prose-p {
    font-size: 12.6px;
    line-height: 1.75;
    color: #1e293b;
    margin: 0 0 8px 0;
    text-align: justify;
  }
  .callout-box {
    background: #f8fafc;
    border-right: 3px solid #0f766e;
    border-left: 1px solid #e2e8f0;
    border-top: 1px solid #e2e8f0;
    border-bottom: 1px solid #e2e8f0;
    padding: 9px 12px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.65;
    color: #1e293b;
  }
  .callout-box-ltr {
    background: #f8fafc;
    border-left: 3px solid #0f766e;
    border-right: 1px solid #e2e8f0;
    border-top: 1px solid #e2e8f0;
    border-bottom: 1px solid #e2e8f0;
    padding: 9px 12px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.65;
    color: #1e293b;
  }
  .clean-list {
    margin: 4px 0 8px 0;
    padding-inline-start: 20px;
    font-size: 12.2px;
    line-height: 1.65;
    color: #1e293b;
  }
  .clean-list li {
    margin-bottom: 4px;
  }
`;

function buildBlocksHtml(
  request: ResearchRequestItem,
  paperRaw: Record<string, unknown>
): { coverHtml: string; blocks: string[]; isLtr: boolean } {
  const isLtr = isLtrSubject(request.subject);
  const dir = isLtr ? 'ltr' : 'rtl';
  const paper = asRecord(paperRaw);
  const intro = asRecord(paper.introduction);
  const conclusion = asRecord(paper.conclusion);
  const ministryMeta = asRecord(paper.ministryMeta);
  const mabāhith = Array.isArray(paper.mabāhith)
    ? paper.mabāhith.map((m) => asRecord(m))
    : [];
  const fieldSurvey = paper.fieldSurvey ? asRecord(paper.fieldSurvey) : null;
  const curriculumConnection = paper.curriculumConnection
    ? asRecord(paper.curriculumConnection)
    : null;
  const references = Array.isArray(paper.references)
    ? paper.references.map((r) => asRecord(r))
    : [];

  const coverHtml = `
    <div dir="rtl" style="text-align:right;">
      <div class="cover-banner">
        <div class="cover-ministry">جمهورية مصر العربية — وزارة التربية والتعليم والتعليم الفني</div>
        <div class="cover-kicker">منظومة الأبحاث الطلابية — نظام البكالوريا المصرية</div>
        <div class="cover-sub">الرقم المرجعي: ${escapeHtml(request.referenceCode)}</div>
      </div>

      <div class="cover-title-box">
        <div class="cover-subject-pill">${escapeHtml(request.subject)}</div>
        <h1 class="cover-title">${escapeHtml(request.researchTitle)}</h1>
      </div>

      <table class="meta-table">
        <tbody>
          <tr>
            <th>اسم الطالب / مقدم الطلب</th>
            <td>${escapeHtml(request.studentName)}</td>
          </tr>
          <tr>
            <th>المدرسة / الإدارة التعليمية</th>
            <td>${escapeHtml(request.schoolName)} — ${escapeHtml(request.educationalAdmin)}</td>
          </tr>
          ${
            request.teamName
              ? `<tr><th>المجموعة / الفريق</th><td>${escapeHtml(request.teamName)}</td></tr>`
              : ''
          }
          ${
            request.supervisorName
              ? `<tr><th>المعلم / المشرف</th><td>${escapeHtml(request.supervisorName)}</td></tr>`
              : ''
          }
          ${
            request.mainResearchQuestion
              ? `<tr><th>السؤال البحثي الرئيسي</th><td>${escapeHtml(request.mainResearchQuestion)}</td></tr>`
              : ''
          }
        </tbody>
      </table>

      ${
        Array.isArray(request.participants) && request.participants.length > 0
          ? `<div class="sub-heading">الطلاب المشاركون وتوزيع الأسئلة الفرعية</div>
             <table class="meta-table">
               <thead>
                 <tr>
                   <th style="width:8%;">م</th>
                   <th style="width:36%;">اسم الطالب</th>
                   <th>الأسئلة المسندة</th>
                 </tr>
               </thead>
               <tbody>
                 ${request.participants
                   .map(
                     (p, idx) => `
                     <tr>
                       <td style="text-align:center;">${idx + 1}</td>
                       <td>${escapeHtml(p.name)}</td>
                       <td>${escapeHtml(
                         Array.isArray(p.questionNumbers) && p.questionNumbers.length > 0
                           ? p.questionNumbers.map((q) => `س${q}`).join('، ')
                           : 'مشارك في البحث'
                       )}</td>
                     </tr>`
                   )
                   .join('')}
               </tbody>
             </table>`
          : ''
      }
    </div>
  `;

  const blocks: string[] = [];

  const pushProseParagraphs = (paragraphs: string[]) => {
    for (const p of paragraphs) {
      if (p) {
        blocks.push(`<div class="pdf-block" dir="${dir}"><p class="prose-p">${escapeHtml(p)}</p></div>`);
      }
    }
  };

  // Ministry Meta
  const selectionReasons = asStringArray(ministryMeta.selectionReasons);
  const learningOutcomes = asStringArray(ministryMeta.learningOutcomes);
  if (selectionReasons.length > 0 || learningOutcomes.length > 0) {
    blocks.push(
      `<div class="pdf-block" dir="rtl"><div class="section-heading">بيانات المشروع البحثي وأهداف التعلم</div></div>`
    );
    if (selectionReasons.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="rtl">
          <div class="sub-heading">أسباب اختيار البحث</div>
          <ul class="clean-list">${selectionReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
        </div>`
      );
    }
    if (learningOutcomes.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="rtl">
          <div class="sub-heading">نواتج التعلم المستهدفة</div>
          <ul class="clean-list">${learningOutcomes.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
        </div>`
      );
    }
  }

  // Introduction
  blocks.push(
    `<div class="pdf-block" dir="${dir}">
      <div class="section-heading">${escapeHtml(intro.title || (isLtr ? 'Introduction' : 'مقدمة البحث'))}</div>
    </div>`
  );
  pushProseParagraphs(asStringArray(intro.paragraphs));

  const introObjectives = asStringArray(intro.objectives);
  if (introObjectives.length > 0) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="sub-heading">${isLtr ? 'Research Objectives' : 'أهداف البحث'}</div>
        <ul class="clean-list">${introObjectives.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ul>
      </div>`
    );
  }
  if (typeof intro.methodologyNote === 'string' && intro.methodologyNote.trim()) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="${isLtr ? 'callout-box-ltr' : 'callout-box'}">
          <strong>${isLtr ? 'Methodology:' : 'المنهجية المتبعة:'}</strong> ${escapeHtml(intro.methodologyNote)}
        </div>
      </div>`
    );
  }

  // Mabahith
  for (const m of mabāhith) {
    const qNum = Number(m.questionNumber) || '';
    const title = String(m.mabhathTitle || `${isLtr ? 'Section' : 'المبحث'} ${qNum}`);
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="section-heading">${escapeHtml(title)}</div>
        ${
          m.questionText
            ? `<div class="${isLtr ? 'callout-box-ltr' : 'callout-box'}" style="margin-bottom:6px;">
                 <strong>${isLtr ? `Sub-question ${qNum}:` : `السؤال البحثي (${qNum}):`}</strong> ${escapeHtml(m.questionText)}
                 ${
                   m.assignedStudentLabel
                     ? `<div style="margin-top:4px;font-size:11.5px;color:#475569;">${escapeHtml(m.assignedStudentLabel)}</div>`
                     : ''
                 }
               </div>`
            : ''
        }
      </div>`
    );
    if (typeof m.introNote === 'string' && m.introNote.trim()) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}"><p class="prose-p">${escapeHtml(m.introNote)}</p></div>`
      );
    }

    const subsections = Array.isArray(m.subsections)
      ? m.subsections.map((s) => asRecord(s))
      : [];
    for (const sub of subsections) {
      const subHeading = [sub.label, sub.heading]
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .join(' — ');
      if (subHeading) {
        blocks.push(
          `<div class="pdf-block" dir="${dir}"><div class="sub-heading">${escapeHtml(subHeading)}</div></div>`
        );
      }
      pushProseParagraphs(asStringArray(sub.paragraphs));
    }

    const highlights = asStringArray(m.bulletHighlights);
    if (highlights.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <ul class="clean-list">${highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>
        </div>`
      );
    }

    if (typeof m.caseHighlight === 'string' && m.caseHighlight.trim()) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <div class="${isLtr ? 'callout-box-ltr' : 'callout-box'}">${escapeHtml(m.caseHighlight)}</div>
        </div>`
      );
    }

    if (m.comparisonTable && typeof m.comparisonTable === 'object') {
      const tbl = asRecord(m.comparisonTable);
      const headers = Array.isArray(tbl.headers) ? tbl.headers : [];
      const rows = Array.isArray(tbl.rows) ? tbl.rows : [];
      if (headers.length >= 2 && rows.length > 0) {
        blocks.push(
          `<div class="pdf-block" dir="${dir}">
            ${tbl.caption ? `<div class="sub-heading">${escapeHtml(tbl.caption)}</div>` : ''}
            <table class="meta-table">
              <thead>
                <tr>
                  <th>${escapeHtml(headers[0])}</th>
                  <th>${escapeHtml(headers[1])}</th>
                </tr>
              </thead>
              <tbody>
                ${rows
                  .map((rowItem) => {
                    const cells = Array.isArray(rowItem) ? rowItem : [];
                    return `<tr><td>${escapeHtml(cells[0] ?? '')}</td><td>${escapeHtml(cells[1] ?? '')}</td></tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>`
        );
      }
    }

    if (typeof m.keyTakeaway === 'string' && m.keyTakeaway.trim()) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <div class="${isLtr ? 'callout-box-ltr' : 'callout-box'}">
            <strong>${isLtr ? 'Key Takeaway:' : 'خلاصة المبحث:'}</strong> ${escapeHtml(m.keyTakeaway)}
          </div>
        </div>`
      );
    }
  }

  // Field Survey
  if (fieldSurvey && (asStringArray(fieldSurvey.statements).length > 0 || asStringArray(fieldSurvey.openQuestions).length > 0)) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="section-heading">${escapeHtml(fieldSurvey.title || (isLtr ? 'Field Survey' : 'أداة الاستبيان الميداني'))}</div>
        ${fieldSurvey.instructions ? `<p class="prose-p">${escapeHtml(fieldSurvey.instructions)}</p>` : ''}
      </div>`
    );
    const statements = asStringArray(fieldSurvey.statements);
    if (statements.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <ol class="clean-list">${statements.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>
        </div>`
      );
    }
    const openQs = asStringArray(fieldSurvey.openQuestions);
    if (openQs.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <ul class="clean-list">${openQs.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
        </div>`
      );
    }
  }

  // Conclusion
  blocks.push(
    `<div class="pdf-block" dir="${dir}">
      <div class="section-heading">${escapeHtml(conclusion.title || (isLtr ? 'Conclusion & Recommendations' : 'الخاتمة والتوصيات'))}</div>
    </div>`
  );
  pushProseParagraphs(asStringArray(conclusion.paragraphs));

  const findings = asStringArray(conclusion.keyFindings);
  if (findings.length > 0) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="sub-heading">${isLtr ? 'Key Findings' : 'أهم النتائج'}</div>
        <ul class="clean-list">${findings.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
      </div>`
    );
  }

  const recs = asStringArray(conclusion.recommendations);
  if (recs.length > 0) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="sub-heading">${isLtr ? 'Recommendations' : 'التوصيات'}</div>
        <ul class="clean-list">${recs.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
      </div>`
    );
  }

  // Curriculum Connection
  if (curriculumConnection && typeof curriculumConnection.summaryParagraph === 'string') {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="section-heading">${escapeHtml(curriculumConnection.title || (isLtr ? 'Curriculum Connection' : 'ربط البحث بالمنهج الدراسي'))}</div>
        <p class="prose-p">${escapeHtml(curriculumConnection.summaryParagraph)}</p>
      </div>`
    );
    const links = Array.isArray(curriculumConnection.curriculumLinks)
      ? curriculumConnection.curriculumLinks.map((l) => asRecord(l))
      : [];
    if (links.length > 0) {
      blocks.push(
        `<div class="pdf-block" dir="${dir}">
          <ul class="clean-list">${links
            .map(
              (l) =>
                `<li><strong>${escapeHtml(l.curriculumTopic || '')}:</strong> ${escapeHtml(l.researchInsight || '')}</li>`
            )
            .join('')}</ul>
        </div>`
      );
    }
  }

  // References
  if (references.length > 0) {
    blocks.push(
      `<div class="pdf-block" dir="${dir}">
        <div class="section-heading">${isLtr ? 'References & Sources' : 'المصادر والمراجع'}</div>
        <ol class="clean-list">
          ${references
            .map((ref) => {
              const parts = [ref.authorOrSource, ref.title, ref.details]
                .map((x) => String(x ?? '').trim())
                .filter(Boolean);
              return `<li>${escapeHtml(parts.join(' — '))}</li>`;
            })
            .join('')}
        </ol>
      </div>`
    );
  }

  return { coverHtml, blocks, isLtr };
}

export async function buildClientResearchPdfBlob(
  request: ResearchRequestItem,
  paperRaw: Record<string, unknown>,
  filename: string
): Promise<{ blob: Blob; filename: string; pageCount: number }> {
  const { coverHtml, blocks } = buildBlocksHtml(request, paperRaw);

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-10000px';
  iframe.style.top = '0';
  iframe.style.width = '794px';
  iframe.style.height = '1200px';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  try {
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      throw new Error('تعذر تهيئة مستند الطباعة في المتصفح.');
    }

    doc.open();
    doc.write(`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />
<style>${CLIENT_RESEARCH_CSS}</style>
</head>
<body>
  <div id="measure-root">${blocks.join('')}</div>
  <div id="pages-root"></div>
</body>
</html>`);
    doc.close();

    if (doc.fonts?.ready) {
      await Promise.race([
        doc.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 180));

    const measureRoot = doc.getElementById('measure-root');
    const pagesRoot = doc.getElementById('pages-root');
    if (!measureRoot || !pagesRoot) {
      throw new Error('تعذر تجهيز صفحات PDF في المتصفح.');
    }

    const MAX_BODY_HEIGHT_PX = 995;
    const blockNodes = Array.from(measureRoot.children) as HTMLElement[];
    const pagesHtmlList: string[] = [coverHtml];

    let currentGroupHtml: string[] = [];
    let currentHeight = 0;

    for (const node of blockNodes) {
      const style = doc.defaultView?.getComputedStyle(node);
      const marginBottom = style ? Number.parseFloat(style.marginBottom || '0') || 0 : 11;
      const nodeHeight = Math.ceil(node.getBoundingClientRect().height + marginBottom);

      if (currentGroupHtml.length > 0 && currentHeight + nodeHeight > MAX_BODY_HEIGHT_PX) {
        pagesHtmlList.push(currentGroupHtml.join(''));
        currentGroupHtml = [node.outerHTML];
        currentHeight = nodeHeight;
      } else {
        currentGroupHtml.push(node.outerHTML);
        currentHeight += nodeHeight;
      }
    }
    if (currentGroupHtml.length > 0) {
      pagesHtmlList.push(currentGroupHtml.join(''));
    }

    measureRoot.remove();

    const totalPages = pagesHtmlList.length;
    pagesRoot.innerHTML = pagesHtmlList
      .map(
        (pageBodyHtml, idx) => `
        <div class="a4-page" data-page-index="${idx}">
          <div class="a4-page-body">${pageBodyHtml}</div>
          <div class="a4-page-footer" dir="rtl">
            <span>${escapeHtml(request.subject)} — ${escapeHtml(request.referenceCode)}</span>
            <span>صفحة ${idx + 1} من ${totalPages}</span>
          </div>
        </div>`
      )
      .join('');

    await new Promise((resolve) => setTimeout(resolve, 120));

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageNodes = Array.from(pagesRoot.querySelectorAll('.a4-page')) as HTMLElement[];
    for (let i = 0; i < pageNodes.length; i += 1) {
      const pageEl = pageNodes[i];
      const canvas = await html2canvas(pageEl, {
        scale: 1.7,
        useCORS: true,
        backgroundColor: '#ffffff',
        width: 794,
        height: 1123,
        windowWidth: 794,
        windowHeight: 1123,
      });
      const imgData = canvas.toDataURL('image/jpeg', 0.9);
      if (i > 0) {
        pdf.addPage('a4', 'portrait');
      }
      pdf.addImage(imgData, 'JPEG', 0, 0, 210, 297);
    }

    const blob = pdf.output('blob');
    return {
      blob,
      filename: filename || `${request.referenceCode || 'research'}.pdf`,
      pageCount: pageNodes.length,
    };
  } finally {
    iframe.remove();
  }
}
