import { Flame, Clock } from 'lucide-react';
import type { BlackFridayPromoInfo } from '../types';

interface BlackFridayBannerProps {
  promo: BlackFridayPromoInfo;
  remainingMs: number;
  packagePromoEnabled?: boolean;
}

function padTwo(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export function BlackFridayBanner({
  promo,
  remainingMs,
  packagePromoEnabled = false,
}: BlackFridayBannerProps) {
  if (!promo.active || remainingMs <= 0) {
    return null;
  }

  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const packagePromoPrice = promo.packagePromoPriceEgp ?? 175;
  const packageRegularPrice = promo.packageRegularPriceEgp ?? 200;
  const packageWithCodePrice = promo.packagePromoWithCodePriceEgp ?? 150;
  const pptxAddon11To12 = promo.pptxAddon11To12Egp ?? 10;

  return (
    <section
      aria-label={promo.title}
      className="rounded-xl border border-[#ef4444]/60 bg-gradient-to-l from-[#450a0a]/95 via-[#25090f]/95 to-[#160a12]/95 px-4 py-3.5 sm:px-6 sm:py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-[0_12px_32px_-12px_rgba(239,68,68,0.5)]"
    >
      <div className="flex items-start sm:items-center gap-3.5 min-w-0">
        <div className="w-10 h-10 rounded-lg bg-[#dc2626]/25 border border-[#ef4444]/60 text-[#f87171] flex items-center justify-center shrink-0">
          <Flame className="w-5 h-5" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-extrabold tracking-wide text-[#fca5a5]">
              {promo.title} · لمدة 12 ساعة فقط
            </span>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#dc2626] text-white">
              خصم خاص لفترة محدودة
            </span>
          </div>
          <p className="text-xs sm:text-sm text-[#f8fafc] leading-relaxed mt-1">
            بحث المادة الواحدة بـ{' '}
            <strong className="text-[#ff4d4d] text-base font-extrabold tabular-nums">
              {promo.promoPriceEgp} ج.م
            </strong>{' '}
            <del className="text-[#fca5a5]/70 text-xs tabular-nums">
              {promo.regularPriceEgp} ج.م
            </del>{' '}
            <span className="text-[#fca5a5]/50 mx-1">|</span>
            وباكدج البكالوريا (4 مواد) بـ{' '}
            <strong className="text-[#ff4d4d] text-base font-extrabold tabular-nums">
              {packagePromoPrice} ج.م
            </strong>{' '}
            <del className="text-[#fca5a5]/70 text-xs tabular-nums">
              {packageRegularPrice} ج.م
            </del>
            {packagePromoEnabled && (
              <>
                {' '}
                <span className="text-[#fecaca] font-semibold">
                  (وبـ <strong className="text-white tabular-nums">{packageWithCodePrice} ج.م</strong> مع كود الخصم)
                </span>
              </>
            )}
            <span className="text-[#fca5a5]/50 mx-1">|</span>
            <span>
              وباوربوينت التخصص من{' '}
              <strong className="text-[#00e5a3] tabular-nums">+{pptxAddon11To12} ج.م</strong>
            </span>
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 pt-2 lg:pt-0 border-t border-[#ef4444]/25 lg:border-t-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#fca5a5]">
          <Clock className="w-4 h-4 text-[#ef4444] shrink-0" />
          <span>ينتهي العرض خلال</span>
        </div>

        <div
          dir="ltr"
          className="flex items-center gap-1.5 font-mono-code tabular-nums"
          aria-live="off"
        >
          <div className="min-w-[50px] px-2.5 py-1.5 rounded-lg bg-[#2b090d]/95 border border-[#ef4444]/65 text-center shadow-[0_0_14px_-4px_rgba(239,68,68,0.5)]">
            <div className="text-base sm:text-lg font-extrabold text-[#ff4d4d] leading-none">
              {padTwo(hours)}
            </div>
            <div className="text-[10px] text-[#fca5a5] mt-1 font-sans">ساعة</div>
          </div>
          <span className="text-lg font-bold text-[#ef4444]">:</span>
          <div className="min-w-[50px] px-2.5 py-1.5 rounded-lg bg-[#2b090d]/95 border border-[#ef4444]/65 text-center shadow-[0_0_14px_-4px_rgba(239,68,68,0.5)]">
            <div className="text-base sm:text-lg font-extrabold text-[#ff4d4d] leading-none">
              {padTwo(minutes)}
            </div>
            <div className="text-[10px] text-[#fca5a5] mt-1 font-sans">دقيقة</div>
          </div>
          <span className="text-lg font-bold text-[#ef4444]">:</span>
          <div className="min-w-[50px] px-2.5 py-1.5 rounded-lg bg-[#2b090d]/95 border border-[#ef4444]/65 text-center shadow-[0_0_14px_-4px_rgba(239,68,68,0.5)]">
            <div className="text-base sm:text-lg font-extrabold text-[#ff4d4d] leading-none">
              {padTwo(seconds)}
            </div>
            <div className="text-[10px] text-[#fca5a5] mt-1 font-sans">ثانية</div>
          </div>
        </div>
      </div>
    </section>
  );
}
