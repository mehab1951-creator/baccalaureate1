export const SUPPORTED_RESEARCH_AI_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export type ResearchAiModel = (typeof SUPPORTED_RESEARCH_AI_MODELS)[number];

export const DEFAULT_RESEARCH_AI_MODEL: ResearchAiModel = 'gemini-3.8-flash';

export const GEMINI_3_5_FLASH_LITE_INPUT_USD_PER_1M = 0.3;
export const GEMINI_3_5_FLASH_LITE_OUTPUT_USD_PER_1M = 2.5;

export const GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M = 0.75;
export const GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M = 3.75;
export const GEMINI_3_8_FLASH_PROMO_DEADLINE_AR = '31 ديسمبر 2026';
export const GEMINI_3_8_FLASH_MIN_WORDS = 4500;
export const GEMINI_3_8_FLASH_TARGET_WORDS = 4750;
export const GEMINI_3_8_FLASH_MAX_WORDS = 5000;
export const GEMINI_3_8_FLASH_MAX_COST_EGP = 5.0;

export const GEMINI_4_HYDROGEN_INPUT_USD_PER_1M = 1.5;
export const GEMINI_4_HYDROGEN_OUTPUT_USD_PER_1M = 7.5;

export const GEMINI_4_NEON_INPUT_USD_PER_1M = 3.0;
export const GEMINI_4_NEON_OUTPUT_USD_PER_1M = 15.0;

export const GEMINI_4_CARBON_INPUT_USD_PER_1M = 4.0;
export const GEMINI_4_CARBON_OUTPUT_USD_PER_1M = 20.0;

export const DEFAULT_USD_TO_EGP_RATE = 54.25;

// Per-research safety budget ceiling (NOT a target to reach; shorter natural papers cost less)
export const RESEARCH_BUDGET_SOFT_EGP = 4.5;
export const RESEARCH_BUDGET_ALERT_EGP = 5.0;
export const RESEARCH_SOFT_MAX_OUTPUT_TOKENS = 10_660;
export const RESEARCH_ALERT_OUTPUT_TOKENS = 11_889;
export const RESEARCH_SOFT_MAX_TOTAL_TOKENS = 12_660;
export const RESEARCH_ALERT_TOTAL_TOKENS = 13_889;

// Safe automatic fallback chain (never falls back into paid-only 4-neon / 4-carbon models)
export const SAFE_AUTO_FALLBACK_ORDER: readonly ResearchAiModel[] = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
] as const;

export interface AiModelCatalogEntry {
  id: ResearchAiModel;
  labelAr: string;
  badgeAr: string;
  descriptionAr: string;
  paidOnly: boolean;
  thinkingLevel: 'MINIMAL' | 'LOW';
  supportsTemperature: boolean;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
}

export const AI_MODEL_CATALOG: readonly AiModelCatalogEntry[] = [
  {
    id: 'gemini-3.8-flash',
    labelAr: 'Gemini 3.8 Flash',
    badgeAr: 'الافتراضي السريع',
    descriptionAr:
      'توازن ممتاز بين السرعة وجودة الكتابة الأكاديمية (4,500–5,000 كلمة · حد أقصى 5 ج.م للبحث · تفكير LOW).',
    paidOnly: false,
    thinkingLevel: 'LOW',
    supportsTemperature: false,
    inputUsdPer1M: GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
    outputUsdPer1M: GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
  },
  {
    id: 'gemini-3.5-flash-lite',
    labelAr: 'Gemini 3.5 Flash-Lite',
    badgeAr: 'الأوفر والأخف',
    descriptionAr: 'أسرع استجابة وأقل تكلفة للدفعات تحت الضغط (تفكير أدنى MINIMAL).',
    paidOnly: false,
    thinkingLevel: 'MINIMAL',
    supportsTemperature: true,
    inputUsdPer1M: GEMINI_3_5_FLASH_LITE_INPUT_USD_PER_1M,
    outputUsdPer1M: GEMINI_3_5_FLASH_LITE_OUTPUT_USD_PER_1M,
  },
  {
    id: 'gemini-4-hydrogen',
    labelAr: 'Gemini 4 Hydrogen',
    badgeAr: 'دقة علمية عالية',
    descriptionAr: 'ممتاز للأبحاث المتخصصة واللغات الأجنبية (تفكير منخفض LOW).',
    paidOnly: false,
    thinkingLevel: 'LOW',
    supportsTemperature: false,
    inputUsdPer1M: GEMINI_4_HYDROGEN_INPUT_USD_PER_1M,
    outputUsdPer1M: GEMINI_4_HYDROGEN_OUTPUT_USD_PER_1M,
  },
  {
    id: 'gemini-4-neon',
    labelAr: 'Gemini 4 Neon',
    badgeAr: 'مدفوع فقط',
    descriptionAr: 'يتطلب مفتاح API مدفوع — أسلوب تحليلي عميق جداً للمواد المعقدة.',
    paidOnly: true,
    thinkingLevel: 'LOW',
    supportsTemperature: false,
    inputUsdPer1M: GEMINI_4_NEON_INPUT_USD_PER_1M,
    outputUsdPer1M: GEMINI_4_NEON_OUTPUT_USD_PER_1M,
  },
  {
    id: 'gemini-4-carbon',
    labelAr: 'Gemini 4 Carbon',
    badgeAr: 'مدفوع فقط',
    descriptionAr: 'يتطلب مفتاح API مدفوع — أعلى فئة بحثية متقدمة للموضوعات الدقيقة.',
    paidOnly: true,
    thinkingLevel: 'LOW',
    supportsTemperature: false,
    inputUsdPer1M: GEMINI_4_CARBON_INPUT_USD_PER_1M,
    outputUsdPer1M: GEMINI_4_CARBON_OUTPUT_USD_PER_1M,
  },
] as const;

export interface AiPricingSettings {
  usdToEgpRate: number;
  flash38InputUsdPer1M: number;
  flash38OutputUsdPer1M: number;
}

export interface BatchUsageEntry {
  batchIndex: 1 | 2 | 3;
  model: ResearchAiModel;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  totalCostEgp: number;
  durationMs?: number;
}

export interface AiCostBreakdown {
  model: ResearchAiModel;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  totalCostEgp: number;
  usdToEgpRate: number;
}

export interface BatchListAiCostSummary {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  totalCostEgp: number;
  usdToEgpRate: number;
  isOverBudget: boolean;
  batches: BatchUsageEntry[];
}

export function sanitizeResearchAiModel(rawModel: unknown): ResearchAiModel {
  const cleaned = typeof rawModel === 'string' ? rawModel.trim().toLowerCase() : '';
  for (const model of SUPPORTED_RESEARCH_AI_MODELS) {
    if (cleaned === model) {
      return model;
    }
  }
  return DEFAULT_RESEARCH_AI_MODEL;
}

export function isPaidOnlyAiModel(rawModel: unknown): boolean {
  const resolved = sanitizeResearchAiModel(rawModel);
  return resolved === 'gemini-4-neon' || resolved === 'gemini-4-carbon';
}

export function getModelCatalogEntry(rawModel?: unknown): AiModelCatalogEntry {
  const resolved = sanitizeResearchAiModel(rawModel);
  return (
    AI_MODEL_CATALOG.find((entry) => entry.id === resolved) ||
    AI_MODEL_CATALOG[0]
  );
}

export function getNextFallbackAiModel(
  currentModel: ResearchAiModel,
  triedModels: Iterable<ResearchAiModel>
): ResearchAiModel | null {
  const tried = new Set(triedModels);
  tried.add(currentModel);
  for (const candidate of SAFE_AUTO_FALLBACK_ORDER) {
    if (!tried.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function sanitizeUsdToEgpRate(rawRate: unknown): number {
  const num = Number(rawRate);
  if (!Number.isFinite(num) || num <= 0 || num > 1000) {
    return DEFAULT_USD_TO_EGP_RATE;
  }
  return Math.round(num * 10000) / 10000;
}

export function sanitizeModelUsdPer1MRate(rawRate: unknown, fallback: number): number {
  const num = Number(rawRate);
  if (!Number.isFinite(num) || num < 0 || num > 1000) {
    return fallback;
  }
  return Math.round(num * 10000) / 10000;
}

export function getModelUsdPer1MRates(
  modelName?: string | null,
  pricing?: Partial<AiPricingSettings> | null
): {
  model: ResearchAiModel;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
} {
  const resolved = sanitizeResearchAiModel(modelName);
  if (resolved === 'gemini-3.5-flash-lite') {
    return {
      model: 'gemini-3.5-flash-lite',
      inputUsdPer1M: GEMINI_3_5_FLASH_LITE_INPUT_USD_PER_1M,
      outputUsdPer1M: GEMINI_3_5_FLASH_LITE_OUTPUT_USD_PER_1M,
    };
  }
  if (resolved === 'gemini-4-hydrogen') {
    return {
      model: 'gemini-4-hydrogen',
      inputUsdPer1M: GEMINI_4_HYDROGEN_INPUT_USD_PER_1M,
      outputUsdPer1M: GEMINI_4_HYDROGEN_OUTPUT_USD_PER_1M,
    };
  }
  if (resolved === 'gemini-4-neon') {
    return {
      model: 'gemini-4-neon',
      inputUsdPer1M: GEMINI_4_NEON_INPUT_USD_PER_1M,
      outputUsdPer1M: GEMINI_4_NEON_OUTPUT_USD_PER_1M,
    };
  }
  if (resolved === 'gemini-4-carbon') {
    return {
      model: 'gemini-4-carbon',
      inputUsdPer1M: GEMINI_4_CARBON_INPUT_USD_PER_1M,
      outputUsdPer1M: GEMINI_4_CARBON_OUTPUT_USD_PER_1M,
    };
  }
  return {
    model: 'gemini-3.8-flash',
    inputUsdPer1M: sanitizeModelUsdPer1MRate(
      pricing?.flash38InputUsdPer1M,
      GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M
    ),
    outputUsdPer1M: sanitizeModelUsdPer1MRate(
      pricing?.flash38OutputUsdPer1M,
      GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M
    ),
  };
}

export function resolveResearchWordRangeForModel(
  modelName?: string | null,
  defaults?: { minWords?: number; targetWords?: number; maxWords?: number }
): { minWords: number; targetWords: number; maxWords: number } {
  const resolved = sanitizeResearchAiModel(modelName);
  if (resolved === 'gemini-3.8-flash') {
    return {
      minWords: GEMINI_3_8_FLASH_MIN_WORDS,
      targetWords: GEMINI_3_8_FLASH_TARGET_WORDS,
      maxWords: GEMINI_3_8_FLASH_MAX_WORDS,
    };
  }
  const minWords = Math.max(
    3000,
    Math.round(defaults?.minWords ?? GEMINI_3_8_FLASH_MIN_WORDS)
  );
  const maxWords = Math.max(
    minWords + 100,
    Math.round(defaults?.maxWords ?? GEMINI_3_8_FLASH_MAX_WORDS)
  );
  const targetWords = Math.min(
    maxWords,
    Math.max(
      minWords,
      Math.round(defaults?.targetWords ?? Math.round((minWords + maxWords) / 2))
    )
  );
  return { minWords, targetWords, maxWords };
}

export function estimatePromptTokensConservative(text: string): number {
  const cleanLen = String(text || '').length;
  return Math.max(250, Math.ceil(cleanLen / 2.2) + 250);
}

export function computeRemainingBudgetOutputTokenCap(params: {
  model?: string | null;
  spentCostEgp: number;
  estimatedPromptTokens: number;
  budgetCapEgp?: number;
  reserveInputEgp?: number;
  shareOfRemainingBudget?: number;
  hardMaxTokens?: number;
  usdToEgpRate?: number | null;
  flash38InputUsdPer1M?: number | null;
  flash38OutputUsdPer1M?: number | null;
}): {
  maxOutputTokens: number;
  totalAffordableOutputTokens: number;
  remainingEgpBeforeOutput: number;
  budgetExceeded: boolean;
} {
  const resolved = sanitizeResearchAiModel(params.model);
  const budgetCapEgp =
    typeof params.budgetCapEgp === 'number' && params.budgetCapEgp > 0
      ? params.budgetCapEgp
      : resolved === 'gemini-3.8-flash'
        ? GEMINI_3_8_FLASH_MAX_COST_EGP
        : RESEARCH_BUDGET_ALERT_EGP;

  const rate = sanitizeUsdToEgpRate(params.usdToEgpRate);
  const rates = getModelUsdPer1MRates(resolved, {
    flash38InputUsdPer1M:
      params.flash38InputUsdPer1M ?? GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
    flash38OutputUsdPer1M:
      params.flash38OutputUsdPer1M ?? GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
  });

  const promptCostEgp =
    (Math.max(0, params.estimatedPromptTokens) / 1_000_000) * rates.inputUsdPer1M * rate;
  const reserveInputEgp = Math.max(0, params.reserveInputEgp ?? 0);
  const safetyCushionEgp = 0.05;
  const remainingEgpBeforeOutput = Math.max(
    0,
    budgetCapEgp - Math.max(0, params.spentCostEgp) - promptCostEgp - reserveInputEgp - safetyCushionEgp
  );

  const egpPerOutputToken = (rates.outputUsdPer1M * rate) / 1_000_000;
  const totalAffordableOutputTokens =
    egpPerOutputToken > 0
      ? Math.max(0, Math.floor(remainingEgpBeforeOutput / egpPerOutputToken))
      : 65536;

  const share = Math.min(1, Math.max(0.1, params.shareOfRemainingBudget ?? 1));
  const allocated = Math.floor(totalAffordableOutputTokens * share);
  const hardMax =
    typeof params.hardMaxTokens === 'number' && params.hardMaxTokens > 0
      ? Math.round(params.hardMaxTokens)
      : 65536;

  const maxOutputTokens =
    totalAffordableOutputTokens <= 0
      ? 0
      : Math.min(
          hardMax,
          totalAffordableOutputTokens,
          Math.max(Math.min(256, totalAffordableOutputTokens), allocated)
        );

  return {
    maxOutputTokens,
    totalAffordableOutputTokens,
    remainingEgpBeforeOutput,
    budgetExceeded: remainingEgpBeforeOutput <= 0,
  };
}

export function isResearchOverBudget(
  costOrEgp: Pick<AiCostBreakdown, 'totalCostEgp'> | number | null | undefined
): boolean {
  const rawEgp =
    typeof costOrEgp === 'number'
      ? costOrEgp
      : costOrEgp && typeof costOrEgp.totalCostEgp === 'number'
        ? costOrEgp.totalCostEgp
        : 0;
  if (!Number.isFinite(rawEgp) || rawEgp <= 0) return false;
  return Math.round(rawEgp * 100) / 100 > RESEARCH_BUDGET_ALERT_EGP;
}

export function calculateResearchAiCost(params: {
  model?: string | null;
  promptTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  usdToEgpRate?: number | null;
  flash38InputUsdPer1M?: number | null;
  flash38OutputUsdPer1M?: number | null;
}): AiCostBreakdown {
  const promptTokens = Math.max(0, Math.round(Number(params.promptTokens) || 0));
  const outputTokens = Math.max(0, Math.round(Number(params.outputTokens) || 0));
  const totalTokens = Math.max(
    promptTokens + outputTokens,
    Math.round(Number(params.totalTokens) || 0)
  );
  const rate = sanitizeUsdToEgpRate(params.usdToEgpRate);
  const modelRates = getModelUsdPer1MRates(params.model, {
    flash38InputUsdPer1M:
      params.flash38InputUsdPer1M ?? GEMINI_3_8_FLASH_DEFAULT_INPUT_USD_PER_1M,
    flash38OutputUsdPer1M:
      params.flash38OutputUsdPer1M ?? GEMINI_3_8_FLASH_DEFAULT_OUTPUT_USD_PER_1M,
  });

  const inputCostUsd = (promptTokens / 1_000_000) * modelRates.inputUsdPer1M;
  const outputCostUsd = (outputTokens / 1_000_000) * modelRates.outputUsdPer1M;
  const totalCostUsd = inputCostUsd + outputCostUsd;
  const totalCostEgp = totalCostUsd * rate;

  return {
    model: modelRates.model,
    inputUsdPer1M: modelRates.inputUsdPer1M,
    outputUsdPer1M: modelRates.outputUsdPer1M,
    promptTokens,
    outputTokens,
    totalTokens,
    inputCostUsd,
    outputCostUsd,
    totalCostUsd,
    totalCostEgp,
    usdToEgpRate: rate,
  };
}

export function calculateBatchListAiCost(params: {
  batches?: ReadonlyArray<Partial<BatchUsageEntry>> | null;
  fallbackModel?: string | null;
  fallbackPromptTokens?: number | null;
  fallbackOutputTokens?: number | null;
  fallbackTotalTokens?: number | null;
  usdToEgpRate?: number | null;
  flash38InputUsdPer1M?: number | null;
  flash38OutputUsdPer1M?: number | null;
}): BatchListAiCostSummary {
  const rate = sanitizeUsdToEgpRate(params.usdToEgpRate);
  const validBatches = Array.isArray(params.batches)
    ? params.batches.filter(
        (b) =>
          b &&
          (b.batchIndex === 1 || b.batchIndex === 2 || b.batchIndex === 3) &&
          (Number(b.totalTokens) > 0 || Number(b.promptTokens) > 0 || Number(b.outputTokens) > 0)
      )
    : [];

  if (validBatches.length === 0) {
    const legacy = calculateResearchAiCost({
      model: params.fallbackModel,
      promptTokens: params.fallbackPromptTokens,
      outputTokens: params.fallbackOutputTokens,
      totalTokens: params.fallbackTotalTokens,
      usdToEgpRate: rate,
      flash38InputUsdPer1M: params.flash38InputUsdPer1M,
      flash38OutputUsdPer1M: params.flash38OutputUsdPer1M,
    });
    return {
      promptTokens: legacy.promptTokens,
      outputTokens: legacy.outputTokens,
      totalTokens: legacy.totalTokens,
      inputCostUsd: legacy.inputCostUsd,
      outputCostUsd: legacy.outputCostUsd,
      totalCostUsd: legacy.totalCostUsd,
      totalCostEgp: legacy.totalCostEgp,
      usdToEgpRate: rate,
      isOverBudget: isResearchOverBudget(legacy.totalCostEgp),
      batches: [],
    };
  }

  let promptTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let inputCostUsd = 0;
  let outputCostUsd = 0;
  let totalCostUsd = 0;
  let totalCostEgp = 0;
  const computedBatches: BatchUsageEntry[] = [];

  for (const item of validBatches) {
    const bCost = calculateResearchAiCost({
      model: item.model ?? params.fallbackModel,
      promptTokens: item.promptTokens,
      outputTokens: item.outputTokens,
      totalTokens: item.totalTokens,
      usdToEgpRate: rate,
      flash38InputUsdPer1M: params.flash38InputUsdPer1M,
      flash38OutputUsdPer1M: params.flash38OutputUsdPer1M,
    });
    promptTokens += bCost.promptTokens;
    outputTokens += bCost.outputTokens;
    totalTokens += bCost.totalTokens;
    inputCostUsd += bCost.inputCostUsd;
    outputCostUsd += bCost.outputCostUsd;
    totalCostUsd += bCost.totalCostUsd;
    totalCostEgp += bCost.totalCostEgp;
    computedBatches.push({
      batchIndex: item.batchIndex as 1 | 2 | 3,
      model: bCost.model,
      promptTokens: bCost.promptTokens,
      outputTokens: bCost.outputTokens,
      totalTokens: bCost.totalTokens,
      inputCostUsd: bCost.inputCostUsd,
      outputCostUsd: bCost.outputCostUsd,
      totalCostUsd: bCost.totalCostUsd,
      totalCostEgp: bCost.totalCostEgp,
      durationMs: typeof item.durationMs === 'number' ? item.durationMs : undefined,
    });
  }

  computedBatches.sort((a, b) => a.batchIndex - b.batchIndex);

  return {
    promptTokens,
    outputTokens,
    totalTokens,
    inputCostUsd,
    outputCostUsd,
    totalCostUsd,
    totalCostEgp,
    usdToEgpRate: rate,
    isOverBudget: isResearchOverBudget(totalCostEgp),
    batches: computedBatches,
  };
}

export function calculateGemini4HydrogenCost(params: {
  promptTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  usdToEgpRate?: number | null;
}): AiCostBreakdown {
  return calculateResearchAiCost({
    ...params,
    model: 'gemini-4-hydrogen',
  });
}
