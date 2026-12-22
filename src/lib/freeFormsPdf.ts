import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

export interface IndividualFreeFormData {
  studentName: string;
  researchGroupName: string;
  mainResearchQuestion: string;
  assignedSubQuestion: string;
}

export interface GroupFreeFormRow {
  studentName: string;
  subQuestion: string;
}

export interface GroupFreeFormData {
  subject: string;
  teamName: string;
  mainResearchQuestion: string;
  rows: GroupFreeFormRow[];
}

function escapeHtml(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const BASE_MINISTRY_CSS = `
  * {
    box-sizing: border-box;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    direction: rtl;
    font-family: 'IBM Plex Sans Arabic', 'Traditional Arabic', 'Tahoma', 'Arial', sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  #a4-sheet {
    width: 794px;
    min-height: 1123px;
    padding: 36px 46px 34px 46px;
    background: #ffffff;
    color: #1e293b;
    direction: rtl;
    text-align: right;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .ministry-official-header {
    text-align: center;
    margin-bottom: 10px;
    line-height: 1.42;
  }
  .ministry-h1 {
    font-size: 16.5px;
    font-weight: 700;
    color: #1e293b;
  }
  .ministry-h2 {
    font-size: 15px;
    font-weight: 700;
    color: #1e293b;
  }
  .ministry-h3 {
    font-size: 13px;
    color: #64748b;
  }
  .ministry-directive-line {
    margin: 0 0 10px 0;
    padding: 6px 14px;
    border-radius: 6px;
    text-align: center;
    font-size: 13.5px;
    font-weight: 700;
  }
  .ministry-group-banner {
    background: #fce7e9;
    border: 1px solid #eab3b8;
    color: #7f1d1d;
  }
  .ministry-individual-banner {
    background: #e0eef9;
    border: 1px solid #93c5fd;
    color: #0c4a6e;
  }
  .blue-subheading {
    font-size: 15px;
    font-weight: 700;
    color: #0369a1;
    margin: 8px 0 6px 0;
  }
  .cover-flow-fields {
    margin-bottom: 8px;
    font-size: 12.2px;
    line-height: 1.5;
  }
  .cover-pair-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 24px;
    margin-bottom: 6px;
  }
  .cover-pair-start {
    flex: 0 0 42%;
  }
  .cover-pair-end {
    flex: 1;
  }
  .cover-single-line {
    margin-bottom: 7px;
  }
  .cover-field-label {
    font-weight: 700;
    color: #0f172a;
    margin-left: 5px;
  }
  .cover-field-value {
    color: #0f172a;
    font-weight: 500;
    word-break: break-word;
  }
  .cover-list-block {
    margin: 5px 0 8px 0;
  }
  .cover-list-title {
    font-weight: 700;
    color: #0f172a;
    margin-bottom: 3px;
  }
  .cover-numbered-lines {
    list-style: decimal;
    margin: 0;
    padding-right: 18px;
    font-size: 11.5px;
    line-height: 1.4;
    color: #1e293b;
  }
  .cover-numbered-blank li {
    min-height: 20px;
    border-bottom: 1px dotted #64748b;
    margin-bottom: 4px;
  }
  .blank-write-inline {
    display: inline-block;
    min-width: 190px;
    border-bottom: 1.2px dotted #475569;
    height: 15px;
    vertical-align: bottom;
  }
  .blank-write-inline.blank-write-short {
    min-width: 120px;
  }
  .blank-write-inline.blank-write-wide {
    min-width: 260px;
  }
  .blank-write-inline.blank-write-full {
    min-width: 470px;
  }
  .assign-table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 4px;
    margin-bottom: 10px;
    font-size: 12px;
    line-height: 1.45;
  }
  .assign-table th,
  .assign-table td {
    border: 1px solid #1e293b;
    padding: 6px 9px;
    text-align: right;
    vertical-align: middle;
    background: #ffffff;
    color: #0f172a;
    word-break: break-word;
  }
  .assign-table thead th {
    background: #7f1d1d;
    color: #ffffff;
    font-weight: 700;
    text-align: center;
    padding: 7px 9px;
  }
  .assign-table.individual-table thead th {
    background: #0c4a6e;
  }
  .assign-student-cell {
    width: 34%;
    font-weight: 700;
    color: #0f172a;
  }
  .assign-blank-row td {
    height: 33px;
  }
  .plan-row-blank td {
    height: 52px;
    vertical-align: top;
  }
  .plan-row-compact td {
    height: 42px;
    vertical-align: top;
  }
  .timeline-caption {
    margin: 0 0 6px 0;
    font-size: 11.4px;
    color: #475569;
  }
  .timeline-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
    line-height: 1.4;
  }
  .timeline-table th,
  .timeline-table td {
    border: 1px solid #1e293b;
    padding: 6px 7px;
    text-align: center;
    vertical-align: middle;
    background: #ffffff;
    color: #0f172a;
  }
  .timeline-table thead th {
    background: #0c4a6e;
    color: #ffffff;
    font-weight: 700;
    padding: 7px 7px;
  }
  .timeline-blank-row td {
    height: 38px;
  }
  .team-name-banner {
    background: #fce7e9;
    border: 1px solid #eab3b8;
    border-radius: 6px;
    padding: 8px 14px;
    text-align: center;
    font-size: 13.5px;
    font-weight: 700;
    color: #7f1d1d;
    margin-top: 8px;
  }
  .individual-footer-banner {
    background: #e0eef9;
    border: 1px solid #93c5fd;
    border-radius: 6px;
    padding: 7px 14px;
    text-align: center;
    font-size: 12.5px;
    font-weight: 700;
    color: #0c4a6e;
    margin-top: 10px;
  }
`;

export function buildIndividualOfficialFormHtml(
  data: IndividualFreeFormData,
  blankMode: boolean
): string {
  const studentName = blankMode ? '' : data.studentName.trim();
  const groupName = blankMode ? '' : data.researchGroupName.trim();
  const mainQuestion = blankMode ? '' : data.mainResearchQuestion.trim();
  const subQuestion = blankMode ? '' : data.assignedSubQuestion.trim();

  const studentHtml = studentName
    ? `<span class="cover-field-value">${escapeHtml(studentName)}</span>`
    : `<span class="blank-write-inline blank-write-short">&nbsp;</span>`;

  const groupHtml = groupName
    ? `<span class="cover-field-value">${escapeHtml(groupName)}</span>`
    : `<span class="blank-write-inline blank-write-wide">&nbsp;</span>`;

  const mainQuestionHtml = mainQuestion
    ? `<span class="cover-field-value">${escapeHtml(mainQuestion)}</span>`
    : `<span class="blank-write-inline blank-write-full">&nbsp;</span>`;

  const subQuestionCellHtml = subQuestion
    ? `<div style="font-weight: 600; color: #0f172a; line-height: 1.55;">${escapeHtml(subQuestion)}</div>`
    : `&nbsp;`;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>نموذج العمل الفردي</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>${BASE_MINISTRY_CSS}</style>
</head>
<body>
  <div id="a4-sheet">
    <div>
      <div class="ministry-official-header">
        <div class="ministry-h1">أول دفعة لنظام البكالوريا المصرية – الصف الثاني</div>
        <div class="ministry-h2">النشاط التعليمي "المشروع البحثي"</div>
        <div class="ministry-h3">وزارة التربية والتعليم والتعليم الفني</div>
      </div>

      <div class="ministry-directive-line ministry-individual-banner">
        يتم كتابة هذا الجزء بشكل فردي
      </div>

      <div class="cover-flow-fields" style="margin-top: 10px;">
        <div class="cover-pair-row">
          <div class="cover-pair-start">
            <span class="cover-field-label">اسم الطالب:</span>
            ${studentHtml}
          </div>
          <div class="cover-pair-end">
            <span class="cover-field-label">اسم المجموعة البحثية:</span>
            ${groupHtml}
          </div>
        </div>

        <div class="cover-single-line">
          <span class="cover-field-label">السؤال البحثي الرئيسي:</span>
          ${mainQuestionHtml}
        </div>
      </div>

      <div class="blue-subheading" style="margin-top: 10px;">
        المرحلة الأولى: التهيئة واختيار المشروع وإعداد خطة العمل.
      </div>

      <table class="assign-table individual-table">
        <thead>
          <tr>
            <th style="width: 34%;">عنصر خطة العمل الفردي</th>
            <th>بيانات وتفاصيل الطالب</th>
          </tr>
        </thead>
        <tbody>
          <tr class="${subQuestion ? '' : 'plan-row-compact'}">
            <td class="assign-student-cell">السؤال الفرعي المسند إليه</td>
            <td>${subQuestionCellHtml}</td>
          </tr>
          <tr class="plan-row-blank">
            <td class="assign-student-cell">الأدوات التي أرغب في استخدامها في المشروع</td>
            <td>&nbsp;</td>
          </tr>
          <tr class="plan-row-blank">
            <td class="assign-student-cell">مبررات اختيار الأدوات:</td>
            <td>&nbsp;</td>
          </tr>
          <tr class="plan-row-compact">
            <td class="assign-student-cell">العينة أو الفترة الزمنية</td>
            <td>&nbsp;</td>
          </tr>
          <tr class="plan-row-blank">
            <td class="assign-student-cell">المصادر الأولية المقترحة</td>
            <td>&nbsp;</td>
          </tr>
          <tr class="plan-row-blank">
            <td class="assign-student-cell">التحديات المحتملة:</td>
            <td>&nbsp;</td>
          </tr>
        </tbody>
      </table>

      <div class="blue-subheading" style="margin-top: 12px;">
        الخريطة الزمنية للمشروع
      </div>
      <p class="timeline-caption">
        تُحدَّث الخريطة عند الحاجة، مع تسجيل تاريخ التسليم الفعلي وما تم إنجازه.
      </p>

      <table class="timeline-table">
        <thead>
          <tr>
            <th style="width: 15%;">المرحلة</th>
            <th style="width: 31%;">المهام والأنشطة</th>
            <th style="width: 24%;">حالة التنفيذ / ملاحظات</th>
            <th style="width: 15%;">موعد البدء</th>
            <th style="width: 15%;">موعد التسليم</th>
          </tr>
        </thead>
        <tbody>
          <tr class="timeline-blank-row"><td>1</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
          <tr class="timeline-blank-row"><td>2</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
          <tr class="timeline-blank-row"><td>3</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
          <tr class="timeline-blank-row"><td>4</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>
        </tbody>
      </table>
    </div>

    <div class="individual-footer-banner">
      توقيع الطالب: <span class="blank-write-inline blank-write-short">&nbsp;</span>
      &nbsp;&nbsp;&nbsp;&nbsp;
      اعتماد المعلم/المشرف: <span class="blank-write-inline blank-write-short">&nbsp;</span>
    </div>
  </div>
</body>
</html>`;
}

export function buildGroupOfficialFormHtml(
  data: GroupFreeFormData,
  blankMode: boolean
): string {
  const subject = blankMode ? '' : data.subject.trim();
  const teamName = blankMode ? '' : data.teamName.trim();
  const mainQuestion = blankMode ? '' : data.mainResearchQuestion.trim();

  const subjectHtml = subject
    ? `<span class="cover-field-value">${escapeHtml(subject)}</span>`
    : `<span class="blank-write-inline blank-write-short">&nbsp;</span>`;

  const mainQuestionHtml = mainQuestion
    ? `<span class="cover-field-value">${escapeHtml(mainQuestion)}</span>`
    : `<span class="blank-write-inline blank-write-full">&nbsp;</span>`;

  const rows: GroupFreeFormRow[] = Array.from({ length: 5 }, (_, idx) => ({
    studentName: blankMode ? '' : (data.rows[idx]?.studentName ?? '').trim(),
    subQuestion: blankMode ? '' : (data.rows[idx]?.subQuestion ?? '').trim(),
  }));

  const tableRowsHtml = rows
    .map((row, idx) => {
      if (blankMode) {
        return `<tr class="assign-blank-row"><td class="assign-student-cell">&nbsp;</td><td>&nbsp;</td></tr>`;
      }
      const studentText = row.studentName
        ? `${idx + 1}. ${escapeHtml(row.studentName)}`
        : `${idx + 1}. <span class="blank-write-inline blank-write-short">&nbsp;</span>`;
      const questionText = row.subQuestion ? escapeHtml(row.subQuestion) : '&nbsp;';
      return `
        <tr class="${row.subQuestion ? '' : 'assign-blank-row'}">
          <td class="assign-student-cell">${studentText}</td>
          <td>${questionText}</td>
        </tr>
      `;
    })
    .join('');

  const teamBannerHtml = teamName
    ? `اسم مجموعة/الفريق: ${escapeHtml(teamName)}`
    : `اسم مجموعة/الفريق: <span class="blank-write-inline blank-write-wide">&nbsp;</span>`;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>نموذج بيانات المشروع والفريق</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>${BASE_MINISTRY_CSS}</style>
</head>
<body>
  <div id="a4-sheet">
    <div>
      <div class="ministry-official-header">
        <div class="ministry-h1">أول دفعة لنظام البكالوريا المصرية – الصف الثاني</div>
        <div class="ministry-h2">النشاط التعليمي "المشروع البحثي"</div>
        <div class="ministry-h3">وزارة التربية والتعليم والتعليم الفني</div>
      </div>

      <div class="ministry-directive-line ministry-group-banner">
        يتم إدخال بيانات هذا الجزء بشكل جماعي
      </div>

      <div class="blue-subheading">
        بيانات المشروع والفريق
      </div>

      <div class="cover-flow-fields">
        <div class="cover-pair-row">
          <div class="cover-pair-start">
            <span class="cover-field-label">المادة الدراسية:</span>
            ${subjectHtml}
          </div>
          <div class="cover-pair-end">
            <span class="cover-field-label">عنوان المشروع:</span>
            <span class="blank-write-inline blank-write-wide">&nbsp;</span>
          </div>
        </div>

        <div class="cover-single-line">
          <span class="cover-field-label">السؤال البحثي الرئيسي:</span>
          ${mainQuestionHtml}
        </div>

        <div class="cover-list-block">
          <div class="cover-list-title">سبب اختيار المجموعة للسؤال:</div>
          <ol class="cover-numbered-lines cover-numbered-blank">
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
          </ol>
        </div>

        <div class="cover-pair-row">
          <div class="cover-pair-start">
            <span class="cover-field-label">عدد أعضاء الفريق:</span>
            <span class="blank-write-inline blank-write-short">&nbsp;</span>
          </div>
          <div class="cover-pair-end">
            <span class="cover-field-label">اسم المعلم/المشرف:</span>
            <span class="blank-write-inline">&nbsp;</span>
          </div>
        </div>

        <div class="cover-pair-row">
          <div class="cover-pair-start" style="flex: 1;">
            <span class="cover-field-label">المدرسة والإدارة التعليمية:</span>
            <span class="blank-write-inline blank-write-wide">&nbsp;</span>
          </div>
          <div class="cover-pair-end" style="flex: 0 0 auto;">
            <span class="cover-field-label">الموعد النهائي للتسليم:</span>
            <span class="blank-write-inline blank-write-short">&nbsp;</span>
          </div>
        </div>

        <div class="cover-single-line">
          <span class="cover-field-label">تاريخ بدء المشروع:</span>
          <span class="blank-write-inline blank-write-short">&nbsp;</span>
        </div>

        <div class="cover-list-block">
          <div class="cover-list-title">صلة المشروع بالمقرر الدراسي ونواتج التعلم:</div>
          <ol class="cover-numbered-lines cover-numbered-blank">
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
            <li>&nbsp;</li>
          </ol>
        </div>
      </div>

      <div class="blue-subheading" style="margin-top: 8px; margin-bottom: 4px;">
        توزيع الأسئلة الفرعية
      </div>

      <table class="assign-table">
        <thead>
          <tr>
            <th>اسم الطالب</th>
            <th>السؤال الفرعي</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
        </tbody>
      </table>
    </div>

    <div class="team-name-banner">
      ${teamBannerHtml}
    </div>
  </div>
</body>
</html>`;
}

export async function downloadOfficialFormPdf(
  html: string,
  filename: string
): Promise<void> {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.left = '-12000px';
  iframe.style.top = '0';
  iframe.style.width = '794px';
  iframe.style.height = '1200px';
  iframe.style.border = '0';
  iframe.style.background = '#ffffff';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  try {
    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!iframeDoc) {
      throw new Error('تعذر تهيئة مستند الطباعة في المتصفح.');
    }

    iframeDoc.open();
    iframeDoc.write(html);
    iframeDoc.close();

    // Wait briefly for web fonts to settle without blocking offline environments
    await Promise.race([
      iframeDoc.fonts?.ready ?? Promise.resolve(),
      new Promise((resolve) => window.setTimeout(resolve, 1400)),
    ]);

    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));

    const sheet = iframeDoc.getElementById('a4-sheet');
    if (!sheet) {
      throw new Error('تعذر العثور على قالب الورقة A4.');
    }

    // Keep exact A4 aspect without edge clipping even when users enter lengthy questions
    const targetHeightPx = Math.max(1123, sheet.scrollHeight);
    iframe.style.height = `${targetHeightPx + 20}px`;

    const canvas = await html2canvas(sheet, {
      scale: 2.5,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false,
      width: 794,
      height: targetHeightPx,
      windowWidth: 794,
      windowHeight: targetHeightPx,
    });

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    const pageWidthMm = 210;
    const pageHeightMm = 297;
    const imgAspectRatio = canvas.width / canvas.height;
    let renderWidthMm = pageWidthMm;
    let renderHeightMm = renderWidthMm / imgAspectRatio;

    if (renderHeightMm > pageHeightMm) {
      renderHeightMm = pageHeightMm;
      renderWidthMm = renderHeightMm * imgAspectRatio;
    }

    const offsetX = (pageWidthMm - renderWidthMm) / 2;
    const offsetY = 0;

    pdf.addImage(
      imgData,
      'PNG',
      offsetX,
      offsetY,
      renderWidthMm,
      renderHeightMm,
      undefined,
      'FAST'
    );

    const safeFilename = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
    pdf.save(safeFilename);
  } finally {
    iframe.remove();
  }
}
