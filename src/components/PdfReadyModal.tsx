import { CheckCircle2, Download, ExternalLink, X } from 'lucide-react';
import { isInAppOrMobileBrowser } from '../lib/api';

export interface ReadyPdfPayload {
  directDownloadUrl?: string;
  directViewUrl?: string;
  filename: string;
  title: string;
  subject: string;
  referenceCode: string;
  pageCount: number;
}

interface PdfReadyModalProps {
  readyPdf: ReadyPdfPayload | null;
  onClose: () => void;
}

export function PdfReadyModal({ readyPdf, onClose }: PdfReadyModalProps) {
  if (!readyPdf) return null;

  const { isInApp } = isInAppOrMobileBrowser();

  // Permanent signed HTTP URLs served directly by the backend from persistent research data
  // work reliably across desktop, Android DownloadManager, iOS Safari, and embedded frames.
  const saveHref = readyPdf.directDownloadUrl || '#';
  const viewHref = readyPdf.directViewUrl || readyPdf.directDownloadUrl || '#';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#111a24] rounded-xl border border-white/15 max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#00e5a3]/15 border border-[#00e5a3]/30 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5 text-[#00e5a3]" />
            </div>
            <div>
              <h3 className="font-bold text-white text-base">
                ملف PDF جاهز للحفظ والقراءة
              </h3>
              <p className="text-xs text-[#94a3b8] tabular-nums mt-0.5">
                {readyPdf.subject} · <span className="font-mono-code text-[#38bdf8]">{readyPdf.referenceCode}</span> ({readyPdf.pageCount} صفحة)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-md text-[#94a3b8] hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 rounded-lg bg-[#162230] border border-white/12 text-xs text-[#cbd5e1] leading-relaxed space-y-1.5">
          <div className="font-semibold text-white line-clamp-2">
            {readyPdf.title}
          </div>
          <div>
            تم التحقق من ملف البحث بنجاح. إذا لم يبدأ التنزيل تلقائياً على جهازك، اضغط على زر الحفظ أو الفتح بالمتصفح أدناه:
          </div>
          {isInApp && (
            <div className="text-[#fde68a] pt-1">
              ملاحظة: إذا كنت تتصفح من داخل تطبيق (مثل واتساب أو فيسبوك) وتعذّر الحفظ، اضغط «فتح وقراءة الملف في المتصفح» أو افتح المنصة في متصفح Chrome أو Safari.
            </div>
          )}
        </div>

        <div className="space-y-2.5">
          <a
            href={saveHref}
            download={readyPdf.filename}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#0b1118] bg-[#00e5a3] hover:bg-[#00cca0] rounded-lg transition-colors"
          >
            <Download className="w-4 h-4" />
            <span>حفظ ملف PDF على الجهاز</span>
          </a>

          <a
            href={viewHref}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold text-[#00e5a3] bg-[#162230] border border-[#00e5a3]/30 hover:bg-[#00e5a3]/10 rounded-lg transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            <span>فتح وقراءة الملف في المتصفح</span>
          </a>
        </div>
      </div>
    </div>
  );
}
