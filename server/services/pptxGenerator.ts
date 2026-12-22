import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PptxGenJS from 'pptxgenjs';
import { settings } from '../../config/settings.ts';
import type { PptxDeckData } from './aiResearch.ts';

export interface RenderPptxInput {
  referenceCode: string;
  studentName: string;
  schoolName?: string | null;
  deck: PptxDeckData;
}

export interface RenderPptxResult {
  pptxFilename: string;
  filePath: string;
  slideCount: number;
}

export async function renderResearchPptxFile(
  input: RenderPptxInput
): Promise<RenderPptxResult> {
  fs.mkdirSync(settings.UPLOADS_PPTX_DIR, { recursive: true });

  const pptx = new PptxGenJS();
  const lang = input.deck.language;
  const isRtl = lang === 'AR';
  pptx.layout = 'LAYOUT_16x9';
  pptx.rtlMode = isRtl;
  pptx.title = input.deck.deckTitle;
  pptx.subject = input.deck.subjectLabel;
  pptx.author = input.studentName;

  const fontFace = isRtl || lang === 'ZH' || lang === 'FOREIGN' ? 'Arial' : 'Calibri';
  const textAlign: 'right' | 'left' = isRtl ? 'right' : 'left';
  const totalSlides = input.deck.slides.length;

  const BG_DARK = '0B1118';
  const BG_CARD = '111A24';
  const ACCENT = '00E5A3';
  const ACCENT_SOFT = '103B33';
  const SKY = '38BDF8';
  const TEXT_PRIMARY = 'F8FAFC';
  const TEXT_MUTED = 'CBD5E1';
  const BORDER = '1E293B';

  for (const slideData of input.deck.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: BG_DARK };

    if (slideData.speakerNotes) {
      slide.addNotes(slideData.speakerNotes);
    }

    if (slideData.kind === 'cover') {
      // Top emerald accent bar
      slide.addShape(pptx.ShapeType.rect, {
        x: 0,
        y: 0,
        w: 10,
        h: 0.14,
        fill: { color: ACCENT },
      });

      // Subject badge
      slide.addShape(pptx.ShapeType.roundRect, {
        x: isRtl ? 5.6 : 0.7,
        y: 0.75,
        w: 3.7,
        h: 0.45,
        fill: { color: ACCENT_SOFT },
        line: { color: ACCENT, width: 1 },
        rectRadius: 0.08,
      });
      slide.addText(input.deck.subjectLabel, {
        x: isRtl ? 5.75 : 0.85,
        y: 0.8,
        w: 3.4,
        h: 0.35,
        fontFace,
        fontSize: 13,
        bold: true,
        color: ACCENT,
        align: 'center',
        rtlMode: isRtl,
      });

      // Main Title
      slide.addText(input.deck.deckTitle, {
        x: 0.7,
        y: 1.5,
        w: 8.6,
        h: 1.5,
        fontFace,
        fontSize: 28,
        bold: true,
        color: TEXT_PRIMARY,
        align: textAlign,
        valign: 'top',
        rtlMode: isRtl,
      });

      // Info Card
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 0.7,
        y: 3.25,
        w: 8.6,
        h: 1.7,
        fill: { color: BG_CARD },
        line: { color: BORDER, width: 1.2 },
        rectRadius: 0.1,
      });

      const preparedByPrefix =
        lang === 'AR'
          ? 'إعداد الطالب / الفريق: '
          : lang === 'FR'
            ? 'Préparé par : '
            : lang === 'DE'
              ? 'Erstellt von: '
              : lang === 'IT'
                ? 'A cura di: '
                : lang === 'ES'
                  ? 'Elaborado por: '
                  : lang === 'ZH'
                    ? '作者 / 小组：'
                    : 'Prepared by: ';
      const schoolPrefix =
        lang === 'AR'
          ? 'المدرسة: '
          : lang === 'FR'
            ? 'Établissement : '
            : lang === 'DE'
              ? 'Schule: '
              : lang === 'IT'
                ? 'Istituto: '
                : lang === 'ES'
                  ? 'Centro educativo: '
                  : lang === 'ZH'
                    ? '学校：'
                    : 'School: ';

      const metaLines = [
        `${preparedByPrefix}${input.studentName}`,
        ...(input.schoolName ? [`${schoolPrefix}${input.schoolName}`] : []),
        ...(slideData.bullets.slice(0, 2)),
      ];

      slide.addText(
        metaLines.map((line) => ({
          text: line,
          options: {
            bullet: false,
            breakLine: true,
            paraSpaceAfter: 6,
          },
        })),
        {
          x: 0.95,
          y: 3.45,
          w: 8.1,
          h: 1.35,
          fontFace,
          fontSize: 14,
          color: TEXT_MUTED,
          align: textAlign,
          valign: 'top',
          rtlMode: isRtl,
        }
      );

      slide.addText(`${slideData.slideNumber} / ${totalSlides}`, {
        x: 0.7,
        y: 5.15,
        w: 8.6,
        h: 0.3,
        fontFace,
        fontSize: 10,
        color: TEXT_MUTED,
        align: isRtl ? 'left' : 'right',
      });
      continue;
    }

    // Header band for content/intro/findings/conclusion slides
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: 10,
      h: 0.92,
      fill: { color: BG_CARD },
    });
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0.92,
      w: 10,
      h: 0.04,
      fill: { color: slideData.kind === 'findings' || slideData.kind === 'conclusion' ? SKY : ACCENT },
    });

    // Slide Number Badge
    slide.addShape(pptx.ShapeType.roundRect, {
      x: isRtl ? 0.55 : 8.75,
      y: 0.22,
      w: 0.7,
      h: 0.48,
      fill: { color: ACCENT_SOFT },
      line: { color: ACCENT, width: 1 },
      rectRadius: 0.08,
    });
    slide.addText(`${slideData.slideNumber}`, {
      x: isRtl ? 0.55 : 8.75,
      y: 0.25,
      w: 0.7,
      h: 0.42,
      fontFace,
      fontSize: 14,
      bold: true,
      color: ACCENT,
      align: 'center',
    });

    // Slide Title
    slide.addText(slideData.title, {
      x: isRtl ? 1.4 : 0.6,
      y: 0.18,
      w: 8.0,
      h: 0.58,
      fontFace,
      fontSize: 20,
      bold: true,
      color: TEXT_PRIMARY,
      align: textAlign,
      valign: 'middle',
      rtlMode: isRtl,
    });

    const hasHighlight = Boolean(slideData.highlightBox && slideData.highlightBox.trim());
    const contentCardHeight = hasHighlight ? 3.15 : 4.0;

    // Main bullets container card
    slide.addShape(pptx.ShapeType.roundRect, {
      x: 0.55,
      y: 1.15,
      w: 8.9,
      h: contentCardHeight,
      fill: { color: BG_CARD },
      line: { color: BORDER, width: 1 },
      rectRadius: 0.1,
    });

    const bulletItems = slideData.bullets.map((b) => ({
      text: b,
      options: {
        bullet: true,
        paraSpaceAfter: 10,
        color: TEXT_PRIMARY,
      },
    }));

    slide.addText(bulletItems, {
      x: 0.85,
      y: 1.32,
      w: 8.3,
      h: contentCardHeight - 0.34,
      fontFace,
      fontSize: slideData.bullets.length >= 5 ? 14 : 15.5,
      color: TEXT_PRIMARY,
      align: textAlign,
      valign: 'top',
      rtlMode: isRtl,
    });

    if (hasHighlight && slideData.highlightBox) {
      slide.addShape(pptx.ShapeType.roundRect, {
        x: 0.55,
        y: 4.42,
        w: 8.9,
        h: 0.72,
        fill: { color: ACCENT_SOFT },
        line: { color: ACCENT, width: 1 },
        rectRadius: 0.08,
      });
      slide.addText(slideData.highlightBox, {
        x: 0.8,
        y: 4.48,
        w: 8.4,
        h: 0.6,
        fontFace,
        fontSize: 12.5,
        bold: true,
        color: ACCENT,
        align: textAlign,
        valign: 'middle',
        rtlMode: isRtl,
      });
    }

    // Subtle footer
    slide.addText(
      `${input.deck.subjectLabel}  •  ${slideData.slideNumber} / ${totalSlides}`,
      {
        x: 0.55,
        y: 5.25,
        w: 8.9,
        h: 0.25,
        fontFace,
        fontSize: 9.5,
        color: TEXT_MUTED,
        align: isRtl ? 'left' : 'right',
      }
    );
  }

  const safeRef =
    input.referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'deck';
  const pptxFilename = `pptx_${safeRef}_${crypto.randomUUID()}.pptx`;
  const filePath = path.resolve(settings.UPLOADS_PPTX_DIR, pptxFilename);

  await pptx.writeFile({ fileName: filePath });

  return {
    pptxFilename,
    filePath,
    slideCount: totalSlides,
  };
}
