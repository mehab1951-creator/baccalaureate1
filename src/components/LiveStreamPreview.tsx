import React from 'react';
import { CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import type {
  RequestStatus,
  ResearchBatchProgress,
  ResearchStreamPreview,
} from '../types';

interface LiveStreamPreviewProps {
  token?: string;
  requestId?: number;
  status: RequestStatus;
  initialPreview?: ResearchStreamPreview;
  batchProgress?: ResearchBatchProgress | null;
  compact?: boolean;
  onFinished?: () => void;
}

const BATCH_LABELS: Array<{ index: 1 | 2 | 3; shortAr: string; fullAr: string }> = [
  { index: 1, shortAr: '1/3', fullAr: 'الدفعة 1 (المقدمة والمبحثين 1-2)' },
  { index: 2, shortAr: '2/3', fullAr: 'الدفعة 2 (المباحث 3-5)' },
  { index: 3, shortAr: '3/3', fullAr: 'الدفعة 3 (الاستبيان والخاتمة والمراجع)' },
];

export const LiveStreamPreview: React.FC<LiveStreamPreviewProps> = ({
  status,
  initialPreview,
  batchProgress,
  compact = false,
}) => {
  if (status !== 'GENERATING') {
    return null;
  }

  const currentBatch =
    batchProgress?.currentBatch === 2 || batchProgress?.currentBatch === 3
      ? batchProgress.currentBatch
      : 1;
  const completedSet = new Set<number>(
    Array.isArray(batchProgress?.completedBatches) ? batchProgress.completedBatches : []
  );

  const stage =
    batchProgress?.stage ||
    initialPreview?.stage ||
    `جاري تنفيذ الدفعة ${currentBatch}/3 الآن...`;
  const rawPercent =
    typeof batchProgress?.progressPercent === 'number'
      ? batchProgress.progressPercent
      : initialPreview?.progressPercent ?? Math.round(((currentBatch - 1) / 3) * 100 + 8);
  const progress = Math.max(5, Math.min(99, Math.round(rawPercent)));
  const currentModel = batchProgress?.currentModel || 'gemini-3.8-flash';
  const elapsedSec = Math.max(0, Math.round(Number(batchProgress?.elapsedSec) || 0));
  const receivedChars = Math.max(0, Math.round(Number(batchProgress?.receivedChars) || 0));
  const fallbackHistory = Array.isArray(batchProgress?.fallbackHistory)
    ? batchProgress.fallbackHistory
    : [];
  const lastFallback =
    fallbackHistory.length > 0 ? fallbackHistory[fallbackHistory.length - 1] : null;
  const previewText = initialPreview?.previewText?.trim() || '';

  return (
    <div
      className={
        compact
          ? 'mt-1.5 p-2 rounded-lg bg-[#0b1118]/80 border border-[#a855f7]/35 space-y-1.5'
          : 'mt-2 p-3 rounded-xl bg-[#0b1118]/80 border border-[#a855f7]/35 space-y-2'
      }
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#e9d5ff] min-w-0">
          <Loader2 className="w-3 h-3 text-[#c084fc] animate-spin shrink-0" />
          <span className="truncate">{stage}</span>
        </span>
        <span className="font-mono-code text-[10px] font-bold text-[#c084fc] tabular-nums shrink-0">
          {progress}%
        </span>
      </div>

      <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className="h-full bg-gradient-to-l from-[#00e5a3] to-[#a855f7] transition-all duration-300"
          style={{ width: `${progress}%` }}
        />
      </div>

      {/* 3-Batch Stepper */}
      <div className="grid grid-cols-3 gap-1">
        {BATCH_LABELS.map((step) => {
          const isDone = completedSet.has(step.index);
          const isActive = !isDone && currentBatch === step.index;
          return (
            <div
              key={step.index}
              title={step.fullAr}
              className={`flex items-center justify-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-mono-code font-bold tabular-nums ${
                isDone
                  ? 'bg-[#00e5a3]/15 border-[#00e5a3]/40 text-[#00e5a3]'
                  : isActive
                    ? 'bg-[#a855f7]/18 border-[#a855f7]/45 text-[#e9d5ff]'
                    : 'bg-white/[0.03] border-white/10 text-[#64748b]'
              }`}
            >
              {isDone ? (
                <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
              ) : isActive ? (
                <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
              ) : null}
              <span>دفعة {step.shortAr}</span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono-code text-[#94a3b8] tabular-nums">
        <span className="px-1.5 py-0.5 rounded bg-[#38bdf8]/10 border border-[#38bdf8]/25 text-[#7dd3fc] font-bold">
          {currentModel}
        </span>
        <div className="flex items-center gap-2">
          <span>{elapsedSec}ث</span>
          {receivedChars > 0 && <span>{receivedChars.toLocaleString('en-US')} حرف</span>}
        </div>
      </div>

      {lastFallback && (
        <div className="flex items-center gap-1 text-[10px] text-[#fbbf24] bg-[#f59e0b]/10 border border-[#f59e0b]/25 rounded px-1.5 py-0.5">
          <RefreshCw className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate">
            تبديل تلقائي (د{lastFallback.batchIndex}): {lastFallback.fromModel} ← {lastFallback.toModel} ({lastFallback.reasonCode})
          </span>
        </div>
      )}

      {!compact && previewText && (
        <div className="max-h-24 overflow-y-auto text-[11px] leading-relaxed text-[#cbd5e1] bg-black/25 rounded-lg px-2.5 py-2 whitespace-pre-wrap">
          {previewText}
        </div>
      )}
    </div>
  );
};
