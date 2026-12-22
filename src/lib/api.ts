import type {
  ActiveQueueStatusSnapshot,
  AdminPromoStat,
  AdminRegisteredUser,
  AdminStats,
  AdminTokenSummary,
  AiPricingSettings,
  AuthUser,
  PptxOrderItem,
  PublicConfig,
  ResearchAiModel,
  ResearchPackageItem,
  ResearchRequestItem,
  ResearchStreamPreview,
  SuggestedPackageSubjectItem,
  VerifiedReceiptResult,
} from '../types';

export class ApiError extends Error {
  status: number;
  needsCookieReauth?: boolean;
  needsPasswordSetup?: boolean;
  suggestedFullName?: string;
  constructor(
    message: string,
    status: number,
    needsCookieReauth = false,
    needsPasswordSetup = false,
    suggestedFullName?: string
  ) {
    super(message);
    this.status = status;
    this.needsCookieReauth = needsCookieReauth;
    this.needsPasswordSetup = needsPasswordSetup;
    this.suggestedFullName = suggestedFullName;
  }
}

async function extractServerErrorSnippet(res: Response): Promise<string> {
  try {
    const raw = await res.text();
    if (!raw) return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const titleMatch = trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const bodyMatch = trimmed.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const candidate = (titleMatch?.[1] && !/^error$/i.test(titleMatch[1].trim())
      ? `${titleMatch[1]} — ${bodyMatch?.[1] || trimmed}`
      : bodyMatch?.[1] || trimmed)
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
    return candidate.length > 220 ? `${candidate.slice(0, 220)}…` : candidate;
  } catch {
    return '';
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null,
  timeoutMs = 45000
): Promise<T> {
  const headers = new Headers(options.headers);
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (
    options.body &&
    !(options.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      credentials: options.credentials || 'same-origin',
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(
        `انتهت مهلة الاتصال بالخادم (${Math.round(timeoutMs / 1000)} ثانية) أثناء طلب ${url.split('?')[0]}.`,
        408
      );
    }

    // Probe server reachability before blaming the user's internet connection
    try {
      const probeCtrl = new AbortController();
      const probeTimer = setTimeout(() => probeCtrl.abort(), 4000);
      const probeRes = await fetch(`/api/config/public?ping=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        signal: probeCtrl.signal,
      });
      clearTimeout(probeTimer);
      const probeCt = probeRes.headers.get('content-type') || '';
      if (probeRes.redirected || probeCt.includes('text/html') || probeRes.status === 401 || probeRes.status === 403) {
        throw new ApiError(
          'انتهت جلسة المتصفح أو تم اعتراض الاتصال الأمني. يرجى تحديث الصفحة أو فتح المنصة في نافذة جديدة ثم إعادة المحاولة.',
          probeRes.status || 401,
          true
        );
      }
      if (probeRes.ok) {
        const reason = err instanceof Error && err.message ? ` (${err.message})` : '';
        throw new ApiError(
          `انقطع الاتصال بالخادم أثناء معالجة الطلب رغم توفر الإنترنت${reason}.`,
          0
        );
      }
    } catch (probeErr) {
      if (probeErr instanceof ApiError) {
        throw probeErr;
      }
    }

    const netMsg = err instanceof Error && err.message ? ` (${err.message})` : '';
    throw new ApiError(
      `تعذر الاتصال بالخادم حالياً${netMsg}. يرجى التحقق من اتصال الإنترنت وإعادة المحاولة.`,
      0
    );
  } finally {
    clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') || '';
  let data: Record<string, unknown> | null = null;
  if (contentType.includes('application/json')) {
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (data && typeof data.error === 'string' && data.error.trim()) {
      throw new ApiError(
        data.error,
        res.status,
        false,
        Boolean(data.needsPasswordSetup),
        typeof data.fullName === 'string' ? data.fullName : undefined
      );
    }
    const serverSnippet = await extractServerErrorSnippet(res);
    const snippetSuffix = serverSnippet ? `: ${serverSnippet}` : '';

    if (res.status === 401) {
      throw new ApiError(
        `انتهت صلاحية جلسة الدخول (HTTP 401)${snippetSuffix}. يرجى تسجيل الخروج والدخول مرة أخرى.`,
        401
      );
    }
    if (res.status === 413) {
      throw new ApiError(
        `حجم البيانات يتجاوز الحد المسموح به في الخادم (HTTP 413)${snippetSuffix}.`,
        413
      );
    }
    if (contentType.includes('text/html')) {
      if (res.status >= 500) {
        throw new ApiError(
          `خطأ من الخادم أو البروكسي (HTTP ${res.status})${snippetSuffix || ' — استجابة HTML غير متوقعة من الخادم'}.`,
          res.status
        );
      }
      if (res.status === 404) {
        throw new ApiError(
          `تعذر العثور على الخدمة المطلوبة على الخادم (HTTP 404)${snippetSuffix}.`,
          404
        );
      }
      throw new ApiError(
        `تم اعتراض الطلب قبل الوصول للـ API (HTTP ${res.status})${snippetSuffix}. يرجى تحديث الصفحة أو فتح المنصة في نافذة جديدة.`,
        res.status || 401,
        true
      );
    }
    throw new ApiError(
      `فشل الطلب من الخادم (HTTP ${res.status})${snippetSuffix}.`,
      res.status
    );
  }

  if (!data) {
    if (contentType.includes('text/html')) {
      throw new ApiError(
        'انتهت جلسة المتصفح أو تم اعتراض الطلب. يرجى تحديث الصفحة أو فتح المنصة في نافذة جديدة ثم إعادة المحاولة.',
        res.status || 401,
        true
      );
    }
    throw new ApiError(
      `استجاب الخادم بصيغة غير متوقعة (${contentType || 'بدون نوع محتوى'}).`,
      res.status
    );
  }

  return data as T;
}

export function fetchPublicConfig(): Promise<PublicConfig> {
  return requestJson<PublicConfig>('/api/config/public');
}

export function fetchAdminStatus(): Promise<{
  adminConfigured: boolean;
  envAdminSet: boolean;
}> {
  return requestJson('/api/auth/admin-status');
}

export function claimInitialAdmin(payload: {
  fullName: string;
  phone: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  return requestJson('/api/auth/claim-admin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function registerStudent(payload: {
  fullName: string;
  phone: string;
  password: string;
}): Promise<{ token: string; user: AuthUser; registeredStudentsCount?: number }> {
  return requestJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function loginUser(payload: {
  phone: string;
  password: string;
}): Promise<{ token: string; user: AuthUser }> {
  return requestJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function firebaseAdminLogin(
  idToken: string
): Promise<{ token: string; user: AuthUser }> {
  return requestJson('/api/auth/firebase-admin-login', {
    method: 'POST',
    body: JSON.stringify({ idToken }),
  });
}

export function fetchCurrentAuthUser(
  token: string
): Promise<{ user: AuthUser }> {
  return requestJson('/api/auth/me', {}, token, 20000);
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

const UPLOAD_CHUNK_BYTES = 384 * 1024; // 384 KB raw (~512 KB base64) to safely traverse any proxy

export async function uploadFileInChunks(
  token: string,
  file: File,
  purpose: 'PROOF' | 'PPTX_SOURCE',
  onProgress?: (percent: number) => void
): Promise<string> {
  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    throw new ApiError(
      'تعذر قراءة الملف المختار من جهازك. يرجى حفظ الملف في ذاكرة الجهاز وإعادة اختياره.',
      400
    );
  }

  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength === 0) {
    throw new ApiError('الملف المختار فارغ ولا يحتوي على بيانات.', 400);
  }

  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / UPLOAD_CHUNK_BYTES));
  const uploadId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;

  let finalToken = '';
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
    const start = chunkIndex * UPLOAD_CHUNK_BYTES;
    const end = Math.min(bytes.byteLength, start + UPLOAD_CHUNK_BYTES);
    const slice = bytes.subarray(start, end);
    const chunkBase64 = uint8ToBase64(slice);

    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const res = await requestJson<{
          complete: boolean;
          uploadToken?: string;
        }>(
          '/api/requests/upload-chunk',
          {
            method: 'POST',
            body: JSON.stringify({
              uploadId,
              purpose,
              chunkIndex,
              totalChunks,
              chunkBase64,
              originalName: file.name,
              mimeType: file.type || '',
            }),
          },
          token,
          30000
        );
        if (res.complete && res.uploadToken) {
          finalToken = res.uploadToken;
        }
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (
          err instanceof ApiError &&
          err.status >= 400 &&
          err.status < 500 &&
          err.status !== 408
        ) {
          throw err;
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 450 * attempt));
        }
      }
    }

    if (lastErr) {
      throw lastErr instanceof Error
        ? lastErr
        : new ApiError('تعذر رفع جزء من الملف للخادم. يرجى المحاولة مرة أخرى.', 0);
    }

    onProgress?.(Math.min(100, Math.round(((chunkIndex + 1) / totalChunks) * 100)));
  }

  if (!finalToken) {
    throw new ApiError('لم تكتمل عملية تجهيز الملف المرفوع على الخادم.', 500);
  }
  return finalToken;
}

export async function verifyPaymentReceipt(
  token: string,
  proofFile: File
): Promise<VerifiedReceiptResult> {
  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await proofFile.arrayBuffer();
  } catch {
    throw new ApiError(
      'تعذر قراءة ملف إيصال الدفع من جهازك. يرجى حفظ الصورة في الجهاز وإعادة اختيارها.',
      400
    );
  }

  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.byteLength === 0) {
    throw new ApiError('ملف إيصال الدفع المختار فارغ.', 400);
  }

  if (bytes.byteLength <= UPLOAD_CHUNK_BYTES) {
    return requestJson<VerifiedReceiptResult>(
      '/api/requests/verify-receipt',
      {
        method: 'POST',
        body: JSON.stringify({
          fileBase64: uint8ToBase64(bytes),
          fileName: proofFile.name,
          mimeType: proofFile.type || 'image/jpeg',
        }),
      },
      token,
      45000
    );
  }

  const uploadToken = await uploadFileInChunks(token, proofFile, 'PROOF');
  return requestJson<VerifiedReceiptResult>(
    '/api/requests/verify-receipt',
    {
      method: 'POST',
      body: JSON.stringify({ uploadToken }),
    },
    token,
    45000
  );
}

export function suggestResearchQuestions(
  token: string,
  payload: {
    subject: string;
    researchTitle: string;
    receiptToken: string;
    schoolName?: string;
    studySystem?: 'ARABIC' | 'LANGUAGES';
  }
): Promise<{
  mainResearchQuestion?: string;
  questions: string[];
  suggestUses?: number;
  maxSuggestUses?: number;
  remainingSuggestUses?: number;
}> {
  return requestJson(
    '/api/requests/suggest-questions',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
    90000
  );
}

export function suggestPackageTopics(
  token: string,
  payload: {
    trackId: string;
    fourthSubject: string;
    receiptToken: string;
    schoolName?: string;
    studySystem?: 'ARABIC' | 'LANGUAGES';
    historySubject?: string;
  }
): Promise<{
  items: SuggestedPackageSubjectItem[];
  suggestUses?: number;
  maxSuggestUses?: number;
  remainingSuggestUses?: number;
}> {
  return requestJson(
    '/api/requests/suggest-package',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
    90000
  );
}

export function submitResearchRequest(
  token: string,
  formData: FormData
): Promise<{ request: ResearchRequestItem }> {
  return requestJson(
    '/api/requests',
    {
      method: 'POST',
      body: formData,
    },
    token
  );
}

export function validatePackagePromo(
  token: string,
  promoCode: string
): Promise<{
  valid: boolean;
  promoCode: string;
  discountEgp: number;
  originalPriceEgp: number;
  finalPriceEgp: number;
  message: string;
}> {
  return requestJson(
    '/api/requests/validate-package-promo',
    {
      method: 'POST',
      body: JSON.stringify({ promoCode }),
    },
    token
  );
}

export function submitPackageRequest(
  token: string,
  formData: FormData
): Promise<{ package: ResearchPackageItem }> {
  return requestJson(
    '/api/requests/package',
    {
      method: 'POST',
      body: formData,
    },
    token
  );
}

export function fetchMyResearches(
  token: string
): Promise<{
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  pptxOrders?: PptxOrderItem[];
}> {
  return requestJson('/api/requests/my', {}, token);
}

export function fetchMyPptxOrders(
  token: string
): Promise<{ pptxOrders: PptxOrderItem[] }> {
  return requestJson('/api/requests/pptx/my', {}, token);
}

export function submitPptxOrder(
  token: string,
  formData: FormData
): Promise<{ pptxOrder: PptxOrderItem }> {
  return requestJson(
    '/api/requests/pptx',
    {
      method: 'POST',
      body: formData,
    },
    token,
    120000
  );
}

export function submitPptxOrderJson(
  token: string,
  payload: {
    sourceType: 'EXISTING_RESEARCH' | 'UPLOADED_FILE';
    slideCount: number;
    studentName: string;
    paymentMethod: string;
    sender_phone?: string;
    senderPhone?: string;
    sourceRequestId?: number;
    subject: string;
    title: string;
    studySystem?: 'ARABIC' | 'LANGUAGES';
    sourceUploadToken?: string;
    receiptToken?: string;
    proofUploadToken?: string;
  }
): Promise<{ pptxOrder: PptxOrderItem }> {
  return requestJson(
    '/api/requests/pptx',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
    60000
  );
}

export function preparePptxDownload(
  token: string,
  pptxOrderId: number
): Promise<{ ticket: string; downloadUrl: string; cloudUrl?: string; filename: string }> {
  return requestJson(
    `/api/requests/pptx/${pptxOrderId}/download-ticket`,
    { method: 'POST' },
    token,
    60000
  );
}

export function prepareCompanionPptxDownload(
  token: string,
  requestId: number
): Promise<{ ticket: string; downloadUrl: string; cloudUrl?: string; filename: string }> {
  return requestJson(
    `/api/requests/${requestId}/pptx-download-ticket`,
    { method: 'POST' },
    token,
    60000
  );
}

export function fetchAdminPptxOrders(
  token: string,
  status?: string,
  q?: string
): Promise<{
  pptxOrders: PptxOrderItem[];
  stats?: {
    total: number;
    pending: number;
    generating: number;
    completed: number;
    rejected: number;
    failed: number;
  };
}> {
  const sp = new URLSearchParams();
  if (status && status !== 'ALL') sp.set('status', status);
  if (q && q.trim()) sp.set('q', q.trim());
  const qs = sp.toString();
  return requestJson(`/api/admin/pptx${qs ? `?${qs}` : ''}`, {}, token, 60000);
}

export function approveAdminPptxOrder(
  token: string,
  pptxOrderId: number
): Promise<{ message: string; pptxOrder: PptxOrderItem }> {
  return requestJson(
    `/api/admin/pptx/${pptxOrderId}/approve-and-generate`,
    { method: 'POST' },
    token
  );
}

export function retryAdminPptxOrder(
  token: string,
  pptxOrderId: number
): Promise<{ message: string; pptxOrder: PptxOrderItem }> {
  return requestJson(
    `/api/admin/pptx/${pptxOrderId}/retry`,
    { method: 'POST' },
    token
  );
}

export function rejectAdminPptxOrder(
  token: string,
  pptxOrderId: number,
  reason: string
): Promise<{ message: string; pptxOrder: PptxOrderItem }> {
  return requestJson(
    `/api/admin/pptx/${pptxOrderId}/reject`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
    token
  );
}

export function uploadAdminManualPptx(
  token: string,
  pptxOrderId: number,
  file: File
): Promise<{ message: string; pptxOrder: PptxOrderItem }> {
  const formData = new FormData();
  formData.append('pptx', file, file.name);
  return requestJson(
    `/api/admin/pptx/${pptxOrderId}/upload-pptx`,
    {
      method: 'POST',
      body: formData,
    },
    token,
    120000
  );
}

export function updateResearchMetadata(
  token: string,
  requestId: number,
  payload: { teamName: string; supervisorName: string }
): Promise<{ request: ResearchRequestItem }> {
  return requestJson(
    `/api/requests/${requestId}/metadata`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    token,
    120000
  );
}

export function updatePackageMetadata(
  token: string,
  packageId: number,
  payload: { teamName: string; supervisorName: string }
): Promise<{ package: ResearchPackageItem }> {
  return requestJson(
    `/api/requests/packages/${packageId}/metadata`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    token,
    120000
  );
}

export function fetchPackageStats(
  token: string
): Promise<{
  packageBuyersCount: number;
  completedPackagesCount: number;
}> {
  return requestJson('/api/requests/package-stats', {}, token);
}

export function fetchAdminRequests(
  token: string,
  status?: string
): Promise<{
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  stats: AdminStats;
  promoStats?: AdminPromoStat[];
  usdToEgpRate?: number;
  aiPricingSettings?: AiPricingSettings;
  tokenSummary?: AdminTokenSummary;
}> {
  const qs = status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : '';
  return requestJson(`/api/admin/requests${qs}`, {}, token, 90000);
}

export function fetchAdminRequestsPage(
  token: string,
  params: {
    status?: string;
    type?: 'ALL' | 'PACKAGES' | 'SINGLES';
    packagesPage?: number;
    requestsPage?: number;
    limit?: number;
    q?: string;
  }
): Promise<{
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  totalFilteredSingles: number;
  totalFilteredPackages: number;
  requestsPage: number;
  totalRequestPages: number;
  packagesPage: number;
  totalPackagePages: number;
  stats: AdminStats;
  promoStats?: AdminPromoStat[];
  usdToEgpRate?: number;
  aiPricingSettings?: AiPricingSettings;
  tokenSummary?: AdminTokenSummary;
}> {
  const sp = new URLSearchParams();
  if (params.status && params.status !== 'ALL') sp.set('status', params.status);
  if (params.type && params.type !== 'ALL') sp.set('type', params.type);
  if (params.packagesPage) sp.set('packagesPage', String(params.packagesPage));
  if (params.requestsPage) sp.set('requestsPage', String(params.requestsPage));
  if (params.limit) sp.set('limit', String(params.limit));
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  const qs = sp.toString();
  return requestJson(`/api/admin/requests/paged${qs ? `?${qs}` : ''}`, {}, token, 60000);
}

export function updateAdminExchangeRate(
  token: string,
  usdToEgpRate: number
): Promise<{
  usdToEgpRate: number;
  aiPricingSettings?: AiPricingSettings;
  tokenSummary: AdminTokenSummary;
  message: string;
}> {
  return requestJson(
    '/api/admin/settings/exchange-rate',
    {
      method: 'PUT',
      body: JSON.stringify({ usdToEgpRate }),
    },
    token
  );
}

export function updateAdminAiPricing(
  token: string,
  payload: Partial<AiPricingSettings>
): Promise<{
  usdToEgpRate: number;
  aiPricingSettings: AiPricingSettings;
  tokenSummary: AdminTokenSummary;
  message: string;
}> {
  return requestJson(
    '/api/admin/settings/ai-pricing',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    token
  );
}

export function fetchAdminGenerationStatus(
  token: string
): Promise<ActiveQueueStatusSnapshot> {
  return requestJson<ActiveQueueStatusSnapshot>(
    '/api/admin/generation-status',
    {},
    token,
    25000
  );
}

export function approveAndGenerateResearch(
  token: string,
  requestId: number,
  options?: { model?: ResearchAiModel; regenerate?: boolean; autoFallback?: boolean }
): Promise<{ message: string; request: ResearchRequestItem }> {
  return requestJson(
    `/api/admin/requests/${requestId}/approve-and-generate`,
    {
      method: 'POST',
      body: JSON.stringify(options || {}),
    },
    token
  );
}

export function retryAllFailedGenerations(
  token: string,
  options?: { model?: ResearchAiModel; autoFallback?: boolean }
): Promise<{ message: string; queuedSingles: number; queuedPackages: number }> {
  return requestJson(
    '/api/admin/requests/retry-all-failed',
    {
      method: 'POST',
      body: JSON.stringify(options || {}),
    },
    token
  );
}

export function rejectResearchRequest(
  token: string,
  requestId: number,
  reason: string
): Promise<{ message: string; request: ResearchRequestItem }> {
  return requestJson(
    `/api/admin/requests/${requestId}/reject`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
    token
  );
}

export function approveAndGeneratePackage(
  token: string,
  packageId: number,
  options?: { model?: ResearchAiModel; regenerate?: boolean; autoFallback?: boolean }
): Promise<{ message: string; package: ResearchPackageItem }> {
  return requestJson(
    `/api/admin/packages/${packageId}/approve-and-generate`,
    {
      method: 'POST',
      body: JSON.stringify(options || {}),
    },
    token
  );
}

export function rejectPackageRequest(
  token: string,
  packageId: number,
  reason: string
): Promise<{ message: string; package: ResearchPackageItem }> {
  return requestJson(
    `/api/admin/packages/${packageId}/reject`,
    {
      method: 'POST',
      body: JSON.stringify({ reason }),
    },
    token
  );
}

export function uploadManualResearchPdf(
  token: string,
  requestId: number,
  pdfFile: File
): Promise<{ message: string; request: ResearchRequestItem }> {
  const formData = new FormData();
  formData.append('pdf', pdfFile);
  return requestJson(
    `/api/admin/requests/${requestId}/upload-pdf`,
    {
      method: 'POST',
      body: formData,
    },
    token,
    120000
  );
}

export function rebuildAdminResearchPdf(
  token: string,
  requestId: number,
  paper?: Record<string, unknown>
): Promise<{
  message: string;
  request: ResearchRequestItem;
  ticket: string;
  downloadUrl: string;
  filename: string;
}> {
  return requestJson(
    `/api/admin/requests/${requestId}/rebuild-pdf`,
    {
      method: 'POST',
      body: JSON.stringify(paper ? { paper } : {}),
    },
    token,
    180000
  );
}


export type AdminBackupExportMode = 'full' | 'light' | 'core';

export async function downloadAdminBackupJson(
  token: string,
  options?: { mode?: AdminBackupExportMode; includeProofs?: boolean },
  onProgress?: (label: string) => void
): Promise<{ filename: string; proofsAttached: number; mode: AdminBackupExportMode }> {
  const mode: AdminBackupExportMode = options?.mode
    ? options.mode
    : options?.includeProofs === false
      ? 'light'
      : 'full';
  const includeProofs = mode === 'full';
  const includeResearchContent = mode !== 'core';

  type BackupChunkResponse = {
    version: number;
    platformName: string;
    exportedAt: string;
    table: 'users' | 'packages' | 'requests' | 'pptxOrders';
    afterId: number;
    nextAfterId: number;
    hasMore: boolean;
    total?: number;
    items: Array<Record<string, unknown>>;
  };

  let version = 1;
  let platformName = 'بكالوريا';
  let exportedAt = new Date().toISOString();

  const fetchTableChunks = async (
    table: 'users' | 'packages' | 'requests' | 'pptxOrders',
    labelAr: string,
    defaultLimit: number,
    onItems: (items: Array<Record<string, unknown>>) => void
  ) => {
    let afterId = 0;
    let hasMore = true;
    let fetchedCount = 0;
    let totalCount: number | undefined;

    while (hasMore) {
      const progressSuffix =
        totalCount !== undefined ? ` (${fetchedCount}/${totalCount})` : ` (${fetchedCount})`;
      onProgress?.(`جاري تصدير ${labelAr}${progressSuffix}...`);

      const chunk = await requestJson<BackupChunkResponse>(
        `/api/admin/backup/export-chunk?table=${table}&afterId=${afterId}&limit=${defaultLimit}&includeResearchContent=${includeResearchContent ? '1' : '0'}`,
        {},
        token,
        90000
      );

      if (typeof chunk.version === 'number') version = chunk.version;
      if (typeof chunk.platformName === 'string' && chunk.platformName) {
        platformName = chunk.platformName;
      }
      if (typeof chunk.exportedAt === 'string' && chunk.exportedAt) {
        exportedAt = chunk.exportedAt;
      }
      if (typeof chunk.total === 'number') {
        totalCount = chunk.total;
      }

      const items = chunk.items || [];
      if (items.length > 0) {
        onItems(items);
        fetchedCount += items.length;
      }

      hasMore = Boolean(chunk.hasMore) && chunk.nextAfterId > afterId;
      afterId = chunk.nextAfterId;
    }
  };

  const parts: BlobPart[] = [];
  let proofsAttached = 0;

  if (!includeProofs) {
    // Stream directly into BlobPart[] chunk-by-chunk to minimize browser memory usage
    const appendTableDirectly = async (
      table: 'users' | 'packages' | 'requests' | 'pptxOrders',
      labelAr: string,
      defaultLimit: number
    ) => {
      let isFirstItem = true;
      await fetchTableChunks(table, labelAr, defaultLimit, (items) => {
        for (const item of items) {
          if (!isFirstItem) parts.push(',');
          parts.push(JSON.stringify(item));
          isFirstItem = false;
        }
      });
    };

    const userPartsTemp: BlobPart[] = [];
    let isFirstUser = true;
    await fetchTableChunks('users', 'العملاء', 1000, (items) => {
      for (const item of items) {
        if (!isFirstUser) userPartsTemp.push(',');
        userPartsTemp.push(JSON.stringify(item));
        isFirstUser = false;
      }
    });

    parts.push(
      `{"version":${JSON.stringify(version)},`,
      `"platformName":${JSON.stringify(platformName)},`,
      `"exportedAt":${JSON.stringify(exportedAt)},`,
      `"users":[`
    );
    for (const up of userPartsTemp) {
      parts.push(up);
    }
    userPartsTemp.length = 0;

    parts.push('],"packages":[');
    await appendTableDirectly('packages', 'الباكدجات', 250);

    parts.push('],"requests":[');
    await appendTableDirectly(
      'requests',
      includeResearchContent ? 'الطلبات ونصوص الأبحاث' : 'بيانات الطلبات الأساسية',
      includeResearchContent ? 80 : 400
    );

    parts.push('],"pptxOrders":[');
    await appendTableDirectly('pptxOrders', 'طلبات الباوربوينت', 250);
    parts.push(']}');
  } else {
    const users: Array<Record<string, unknown>> = [];
    const packages: Array<Record<string, unknown>> = [];
    const requests: Array<Record<string, unknown>> = [];
    const pptxOrders: Array<Record<string, unknown>> = [];

    await fetchTableChunks('users', 'العملاء', 1000, (items) => users.push(...items));
    await fetchTableChunks('packages', 'الباكدجات', 250, (items) => packages.push(...items));
    await fetchTableChunks('requests', 'الطلبات ونصوص الأبحاث', 80, (items) =>
      requests.push(...items)
    );
    await fetchTableChunks('pptxOrders', 'طلبات الباوربوينت', 250, (items) =>
      pptxOrders.push(...items)
    );

    const pkgById = new Map<number, Record<string, unknown>>();
    for (const pkg of packages) {
      const id = Number(pkg.id);
      if (Number.isFinite(id)) pkgById.set(id, pkg);
    }
    const reqById = new Map<number, Record<string, unknown>>();
    for (const reqItem of requests) {
      const id = Number(reqItem.id);
      if (Number.isFinite(id)) reqById.set(id, reqItem);
    }
    const pptxById = new Map<number, Record<string, unknown>>();
    for (const pptxItem of pptxOrders) {
      const id = Number(pptxItem.id);
      if (Number.isFinite(id)) pptxById.set(id, pptxItem);
    }

    const fetchProofBatches = async (
      kind: 'packages' | 'requests' | 'pptx',
      targetMap: Map<number, Record<string, unknown>>
    ) => {
      let offset = 0;
      let hasMore = true;
      while (hasMore) {
        onProgress?.(
          kind === 'packages'
            ? `جاري سحب صور إيصالات الباكدجات (${offset})...`
            : kind === 'pptx'
              ? `جاري سحب صور إيصالات الباوربوينت (${offset})...`
              : `جاري سحب صور إيصالات الطلبات (${offset})...`
        );
        const batch = await requestJson<{
          nextOffset: number;
          hasMore: boolean;
          total: number;
          items: Array<{ id: number; proof_base64: string; proof_mime_type?: string }>;
        }>(
          `/api/admin/backup/export-proofs?kind=${kind}&offset=${offset}&limit=6`,
          {},
          token,
          90000
        );
        for (const item of batch.items || []) {
          const rec = targetMap.get(Number(item.id));
          if (rec && item.proof_base64) {
            rec.proof_base64 = item.proof_base64;
            proofsAttached += 1;
          }
        }
        hasMore = Boolean(batch.hasMore) && batch.nextOffset > offset;
        offset = batch.nextOffset;
      }
    };

    await fetchProofBatches('packages', pkgById);
    await fetchProofBatches('requests', reqById);
    if (pptxById.size > 0) {
      await fetchProofBatches('pptx', pptxById);
    }

    onProgress?.('جاري تجهيز ملف النسخة الاحتياطية للتنزيل...');
    parts.push(
      `{"version":${JSON.stringify(version)},`,
      `"platformName":${JSON.stringify(platformName)},`,
      `"exportedAt":${JSON.stringify(exportedAt)},`,
      `"users":[`
    );
    for (let i = 0; i < users.length; i += 1) {
      if (i > 0) parts.push(',');
      parts.push(JSON.stringify(users[i]));
    }
    parts.push('],"packages":[');
    for (let i = 0; i < packages.length; i += 1) {
      if (i > 0) parts.push(',');
      parts.push(JSON.stringify(packages[i]));
    }
    parts.push('],"requests":[');
    for (let i = 0; i < requests.length; i += 1) {
      if (i > 0) parts.push(',');
      parts.push(JSON.stringify(requests[i]));
    }
    parts.push('],"pptxOrders":[');
    for (let i = 0; i < pptxOrders.length; i += 1) {
      if (i > 0) parts.push(',');
      parts.push(JSON.stringify(pptxOrders[i]));
    }
    parts.push(']}');
  }

  onProgress?.('جاري تجهيز ملف النسخة الاحتياطية للتنزيل...');
  const rawBlob = new Blob(parts, { type: 'application/json; charset=utf-8' });
  const dateTag = new Date().toISOString().slice(0, 10);
  let finalBlob: Blob = rawBlob;
  let filename =
    mode === 'core'
      ? `bakaloria-backup-core-${dateTag}.json`
      : mode === 'light'
        ? `bakaloria-backup-light-${dateTag}.json`
        : `bakaloria-backup-${dateTag}.json`;

  if (
    rawBlob.size > 20 * 1024 * 1024 &&
    typeof CompressionStream !== 'undefined'
  ) {
    onProgress?.('جاري ضغط النسخة الاحتياطية لتناسب مساحة الجهاز...');
    const compressedStream = rawBlob.stream().pipeThrough(new CompressionStream('gzip'));
    finalBlob = await new Response(compressedStream, {
      headers: { 'Content-Type': 'application/gzip' },
    }).blob();
    filename = `${filename}.gz`;
  }

  const objectUrl = URL.createObjectURL(finalBlob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 20000);

  return { filename, proofsAttached, mode };
}

export async function downloadAdminBackupCsv(token: string): Promise<void> {
  const dateTag = new Date().toISOString().slice(0, 10);
  await triggerProtectedDownload(
    token,
    '/api/admin/backup/csv',
    `bakaloria-orders-${dateTag}.csv`
  );
}

export function fetchAdminUsers(
  token: string
): Promise<{ users: AdminRegisteredUser[] }> {
  return requestJson('/api/admin/users', {}, token, 90000);
}

export function fetchAdminUsersPage(
  token: string,
  params: { page?: number; limit?: number; q?: string }
): Promise<{
  users: AdminRegisteredUser[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  cloudUnsyncedCount: number;
}> {
  const sp = new URLSearchParams();
  if (params.page) sp.set('page', String(params.page));
  if (params.limit) sp.set('limit', String(params.limit));
  if (params.q && params.q.trim()) sp.set('q', params.q.trim());
  const qs = sp.toString();
  return requestJson(`/api/admin/users/paged${qs ? `?${qs}` : ''}`, {}, token, 60000);
}

export function fetchAdminCloudSyncBatch(
  token: string,
  options?: { maxUsers?: number; maxOrders?: number }
): Promise<{
  users: AdminRegisteredUser[];
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  pptxOrders?: PptxOrderItem[];
  totalUnsyncedUsers: number;
  totalUnsyncedOrders: number;
  totalUnsyncedCompleted?: number;
}> {
  const sp = new URLSearchParams();
  if (options?.maxUsers) sp.set('maxUsers', String(options.maxUsers));
  if (options?.maxOrders) sp.set('maxOrders', String(options.maxOrders));
  const qs = sp.toString();
  return requestJson(`/api/admin/cloud-sync-batch${qs ? `?${qs}` : ''}`, {}, token, 60000);
}

export function resetAdminUserPassword(
  token: string,
  userId: number,
  newPassword: string
): Promise<{ message: string }> {
  return requestJson(
    `/api/admin/users/${userId}/reset-password`,
    {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    },
    token
  );
}

export async function downloadAdminUsersCsv(token: string): Promise<void> {
  const dateTag = new Date().toISOString().slice(0, 10);
  await triggerProtectedDownload(
    token,
    '/api/admin/users/csv',
    `bakaloria-clients-${dateTag}.csv`
  );
}

export interface AdminCloudPaperBundleItem {
  referenceCode: string;
  packageCode: string | null;
  subject: string;
  researchTitle: string;
  mainResearchQuestion: string | null;
  teamName: string | null;
  supervisorName: string | null;
  questions: string[];
  participants: Array<{
    index: number;
    name: string;
    phone: string;
    role: string;
    questionNumbers: number[];
  }>;
  wordCount: number;
  pageCount: number;
  pdfUrl?: string | null;
  synced?: boolean;
  paper: Record<string, unknown>;
}

export interface CloudStoragePendingReceipt {
  orderKind: 'PACKAGE' | 'SINGLE' | 'PPTX';
  id: number;
  referenceCode: string;
  proofUrl: string;
  proofMimeType: string;
}

export interface CloudStoragePendingPdf {
  id: number;
  referenceCode: string;
  packageCode: string | null;
  subject: string;
  researchTitle: string;
}

export interface CloudStoragePendingPptx {
  id: number;
  referenceCode: string;
  subject: string;
  title: string;
}

export interface CloudStoragePendingResponse {
  receipts: CloudStoragePendingReceipt[];
  pdfs: CloudStoragePendingPdf[];
  pptxFiles?: CloudStoragePendingPptx[];
  totalPendingReceipts: number;
  totalPendingPdfs: number;
  totalPendingPptx?: number;
}

export function fetchAdminCloudStoragePending(
  token: string,
  limit = 15
): Promise<CloudStoragePendingResponse> {
  return requestJson<CloudStoragePendingResponse>(
    `/api/admin/cloud-storage-pending?limit=${Math.min(25, Math.max(1, limit))}`,
    {},
    token,
    60000
  );
}

export function fetchAdminSingleCloudPaper(
  token: string,
  requestId: number
): Promise<{ item: AdminCloudPaperBundleItem | null }> {
  return requestJson<{ item: AdminCloudPaperBundleItem | null }>(
    `/api/admin/requests/${requestId}/paper`,
    {},
    token,
    60000
  );
}

export async function fetchAllAdminCloudPapers(
  token: string,
  options?: { onlyUnsynced?: boolean; maxItems?: number }
): Promise<AdminCloudPaperBundleItem[]> {
  const onlyUnsynced = options?.onlyUnsynced ?? true;
  const maxItems = options?.maxItems ?? 25;
  const allItems: AdminCloudPaperBundleItem[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore && allItems.length < maxItems) {
    const batchLimit = Math.min(25, maxItems - allItems.length);
    const batch = await requestJson<{
      total: number;
      offset: number;
      nextOffset: number;
      hasMore: boolean;
      items: AdminCloudPaperBundleItem[];
    }>(
      `/api/admin/cloud-sync-papers?offset=${offset}&limit=${batchLimit}${onlyUnsynced ? '&onlyUnsynced=1' : ''}`,
      {},
      token,
      120000
    );
    if (Array.isArray(batch.items)) {
      allItems.push(...batch.items);
    }
    hasMore = Boolean(batch.hasMore) && batch.nextOffset > offset;
    offset = batch.nextOffset;
  }

  return allItems;
}

export function markCloudRecordsSynced(
  token: string,
  payload: {
    clientPhones?: string[];
    packageCodes?: string[];
    requestRefs?: string[];
    pptxRefs?: string[];
    paperRefs?: string[];
    receiptUrls?: Record<string, string>;
    pdfUrls?: Record<string, string>;
    pptxUrls?: Record<string, string>;
  }
): Promise<{
  ok: boolean;
  markedClients: number;
  markedPackages: number;
  markedRequests: number;
  markedPptxOrders?: number;
  markedPapers: number;
  markedUrls?: number;
}> {
  return requestJson(
    '/api/admin/cloud-mark-synced',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
    60000
  );
}

export async function restoreCloudSnapshotToServer(
  token: string,
  payload: { clients: unknown[]; orders: unknown[]; papers?: unknown[]; pptxOrders?: unknown[] }
): Promise<{
  message: string;
  restoredUsers: number;
  restoredPackages: number;
  restoredRequests: number;
  restoredPptxOrders?: number;
  restoredPapers: number;
  upgradedToCompleted?: number;
  updatedUrls?: number;
}> {
  const clients = Array.isArray(payload.clients) ? payload.clients : [];
  const orders = Array.isArray(payload.orders) ? payload.orders : [];
  const papers = Array.isArray(payload.papers) ? payload.papers : [];
  const pptxOrders = Array.isArray(payload.pptxOrders) ? payload.pptxOrders : [];

  if (clients.length === 0 && orders.length === 0 && papers.length === 0 && pptxOrders.length === 0) {
    return {
      message: 'لا توجد سجلات جديدة للاستعادة من السحابة.',
      restoredUsers: 0,
      restoredPackages: 0,
      restoredRequests: 0,
      restoredPptxOrders: 0,
      restoredPapers: 0,
      upgradedToCompleted: 0,
      updatedUrls: 0,
    };
  }

  const clientChunks = chunkArrayByByteBudget(clients, 1_200_000, 800);
  const orderChunks = chunkArrayByByteBudget(orders, 1_200_000, 250);
  const pptxChunks = chunkArrayByByteBudget(pptxOrders, 1_200_000, 250);
  const paperChunks = chunkArrayByByteBudget(papers, 1_100_000, 30);

  let restoredUsers = 0;
  let restoredPackages = 0;
  let restoredRequests = 0;
  let restoredPptxOrders = 0;
  let restoredPapers = 0;
  let upgradedToCompleted = 0;
  let updatedUrls = 0;

  const sendRestoreChunk = async (batchPayload: {
    clients?: unknown[];
    orders?: unknown[];
    pptxOrders?: unknown[];
    papers?: unknown[];
  }) => {
    const res = await requestJson<{
      message: string;
      restoredUsers: number;
      restoredPackages: number;
      restoredRequests: number;
      restoredPptxOrders?: number;
      restoredPapers?: number;
      upgradedToCompleted?: number;
      updatedUrls?: number;
    }>(
      '/api/admin/cloud-restore',
      {
        method: 'POST',
        body: JSON.stringify(batchPayload),
      },
      token,
      120000
    );
    restoredUsers += Number(res.restoredUsers) || 0;
    restoredPackages += Number(res.restoredPackages) || 0;
    restoredRequests += Number(res.restoredRequests) || 0;
    restoredPptxOrders += Number(res.restoredPptxOrders) || 0;
    restoredPapers += Number(res.restoredPapers) || 0;
    upgradedToCompleted += Number(res.upgradedToCompleted) || 0;
    updatedUrls += Number(res.updatedUrls) || 0;
  };

  for (const chunk of clientChunks) {
    await sendRestoreChunk({ clients: chunk, orders: [], papers: [] });
  }
  for (const chunk of orderChunks) {
    await sendRestoreChunk({ clients: [], orders: chunk, papers: [] });
  }
  for (const chunk of pptxChunks) {
    await sendRestoreChunk({ clients: [], orders: [], pptxOrders: chunk, papers: [] });
  }
  for (const chunk of paperChunks) {
    await sendRestoreChunk({ clients: [], orders: [], papers: chunk });
  }

  return {
    message: `تمت الاستعادة من السحابة دون المساس بالبيانات الحالية (${restoredUsers} عميل، ${restoredPackages} باكدج، ${restoredRequests} بحث، ${restoredPptxOrders} باوربوينت، ${restoredPapers} محتوى PDF، ${upgradedToCompleted} ترقية لمكتمل، ${updatedUrls} رابط).`,
    restoredUsers,
    restoredPackages,
    restoredRequests,
    restoredPptxOrders,
    restoredPapers,
    upgradedToCompleted,
    updatedUrls,
  };
}

export function syncAdminFromRemoteSite(
  token: string,
  payload: {
    remoteUrl: string;
    phone: string;
    password: string;
    includeProofs?: boolean;
    includePdfs?: boolean;
  }
): Promise<{
  message: string;
  importedUsers: number;
  importedPackages: number;
  updatedPackages: number;
  importedRequests: number;
  updatedRequests: number;
  importedPptxOrders?: number;
  updatedPptxOrders?: number;
  downloadedProofs: number;
  downloadedPdfs: number;
  downloadedPptxFiles?: number;
  remoteSummary: {
    users: number;
    packages: number;
    singles: number;
    pptxOrders?: number;
  };
}> {
  return requestJson(
    '/api/admin/sync-from-remote',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
    300000
  );
}

function chunkArrayByByteBudget<T>(
  items: T[],
  maxBytes = 1_400_000,
  maxItems = 800
): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 2;

  for (const item of items) {
    const serializedLen = JSON.stringify(item).length + 1;
    if (
      current.length > 0 &&
      (current.length >= maxItems || currentBytes + serializedLen > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 2;
    }
    current.push(item);
    currentBytes += serializedLen;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export async function importAdminBackupJson(
  token: string,
  file: File,
  onProgress?: (percent: number, label: string) => void
): Promise<{
  message: string;
  importedUsers: number;
  upgradedPasswords?: number;
  importedPackages: number;
  updatedPackages?: number;
  importedRequests: number;
  updatedRequests?: number;
  importedPptxOrders?: number;
  updatedPptxOrders?: number;
}> {
  let rawText = '';
  try {
    const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const isGzip =
      (magic.length >= 2 && magic[0] === 0x1f && magic[1] === 0x8b) ||
      file.name.toLowerCase().endsWith('.gz');
    if (isGzip) {
      if (typeof DecompressionStream === 'undefined') {
        throw new ApiError(
          'المتصفح لا يدعم فك ضغط ملفات .json.gz مباشرة. يرجى استخدام ملف .json غير مضغوط.',
          400
        );
      }
      const decompressedStream = file.stream().pipeThrough(new DecompressionStream('gzip'));
      rawText = await new Response(decompressedStream).text();
    } else {
      rawText = await file.text();
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('تعذر قراءة ملف النسخة الاحتياطية من الجهاز.', 400);
  }

  let parsed: {
    users?: Array<Record<string, unknown>>;
    packages?: Array<Record<string, unknown>>;
    requests?: Array<Record<string, unknown>>;
    pptxOrders?: Array<Record<string, unknown>>;
  };
  try {
    parsed = JSON.parse(rawText) as {
      users?: Array<Record<string, unknown>>;
      packages?: Array<Record<string, unknown>>;
      requests?: Array<Record<string, unknown>>;
      pptxOrders?: Array<Record<string, unknown>>;
    };
  } catch {
    throw new ApiError('ملف النسخة الاحتياطية غير صالح أو تالف.', 400);
  }

  if (
    !parsed ||
    !Array.isArray(parsed.users) ||
    !Array.isArray(parsed.packages) ||
    !Array.isArray(parsed.requests)
  ) {
    throw new ApiError('تنسيق ملف النسخة الاحتياطية غير مكتمل.', 400);
  }

  const userPhoneById = new Map<number, string>();
  for (const u of parsed.users) {
    const id = Number(u?.id);
    const phone = typeof u?.phone === 'string' ? u.phone : u?.phone != null ? String(u.phone) : '';
    if (Number.isFinite(id) && phone) {
      userPhoneById.set(id, phone);
    }
  }

  const pkgCodeById = new Map<number, string>();
  const enrichedPackages = parsed.packages.map((pkg) => {
    const id = Number(pkg?.id);
    const pkgCode = typeof pkg?.package_code === 'string' ? pkg.package_code : '';
    if (Number.isFinite(id) && pkgCode) {
      pkgCodeById.set(id, pkgCode);
    }
    const userId = Number(pkg?.user_id);
    const ownerPhone = userPhoneById.get(userId);
    return ownerPhone ? { ...pkg, owner_phone: ownerPhone } : pkg;
  });

  const enrichedRequests = parsed.requests.map((reqItem) => {
    const userId = Number(reqItem?.user_id);
    const pkgId = Number(reqItem?.package_id);
    const ownerPhone = userPhoneById.get(userId);
    const pkgCode = Number.isFinite(pkgId) ? pkgCodeById.get(pkgId) : undefined;
    return {
      ...reqItem,
      ...(ownerPhone ? { owner_phone: ownerPhone } : {}),
      ...(pkgCode ? { package_code: pkgCode } : {}),
    };
  });

  const enrichedPptxOrders = Array.isArray(parsed.pptxOrders)
    ? parsed.pptxOrders.map((pptxItem) => {
        const userId = Number(pptxItem?.user_id);
        const ownerPhone = userPhoneById.get(userId);
        return ownerPhone ? { ...pptxItem, owner_phone: ownerPhone } : pptxItem;
      })
    : [];

  const userChunks = chunkArrayByByteBudget(parsed.users, 1_200_000, 1000);
  const pkgChunks = chunkArrayByByteBudget(enrichedPackages, 1_400_000, 20);
  const reqChunks = chunkArrayByByteBudget(enrichedRequests, 1_400_000, 25);
  const pptxChunks = chunkArrayByByteBudget(enrichedPptxOrders, 1_400_000, 25);

  const totalSteps = Math.max(
    1,
    userChunks.length + pkgChunks.length + reqChunks.length + pptxChunks.length
  );
  let doneSteps = 0;

  let importedUsers = 0;
  let upgradedPasswords = 0;
  let importedPackages = 0;
  let updatedPackages = 0;
  let importedRequests = 0;
  let updatedRequests = 0;
  let importedPptxOrders = 0;
  let updatedPptxOrders = 0;

  const sendBatch = async (
    payload: {
      users?: Array<Record<string, unknown>>;
      packages?: Array<Record<string, unknown>>;
      requests?: Array<Record<string, unknown>>;
      pptxOrders?: Array<Record<string, unknown>>;
    },
    label: string
  ) => {
    const res = await requestJson<{
      importedUsers: number;
      upgradedPasswords: number;
      importedPackages: number;
      updatedPackages: number;
      importedRequests: number;
      updatedRequests: number;
      importedPptxOrders?: number;
      updatedPptxOrders?: number;
    }>(
      '/api/admin/backup/import-batch',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token,
      120000
    );
    importedUsers += res.importedUsers || 0;
    upgradedPasswords += res.upgradedPasswords || 0;
    importedPackages += res.importedPackages || 0;
    updatedPackages += res.updatedPackages || 0;
    importedRequests += res.importedRequests || 0;
    updatedRequests += res.updatedRequests || 0;
    importedPptxOrders += res.importedPptxOrders || 0;
    updatedPptxOrders += res.updatedPptxOrders || 0;
    doneSteps += 1;
    onProgress?.(Math.min(100, Math.round((doneSteps / totalSteps) * 100)), label);
  };

  for (const chunk of userChunks) {
    await sendBatch({ users: chunk }, 'العملاء');
  }
  for (const chunk of pkgChunks) {
    await sendBatch({ packages: chunk }, 'الباكدجات');
  }
  for (const chunk of reqChunks) {
    await sendBatch({ requests: chunk }, 'الطلبات والأبحاث');
  }
  for (const chunk of pptxChunks) {
    await sendBatch({ pptxOrders: chunk }, 'طلبات الباوربوينت');
  }

  return {
    message: `تمت استعادة النسخة الاحتياطية بنجاح (${importedPackages} باكدج جديد، ${updatedPackages} باكدج محدّث، ${importedRequests} طلب بحث جديد، ${updatedRequests} طلب بحث محدّث، ${importedPptxOrders} طلب باوربوينت جديد، ${updatedPptxOrders} طلب باوربوينت محدّث، ${importedUsers} عميل جديد، وتفعيل كلمات المرور لـ ${upgradedPasswords} حساب).`,
    importedUsers,
    upgradedPasswords,
    importedPackages,
    updatedPackages,
    importedRequests,
    updatedRequests,
    importedPptxOrders,
    updatedPptxOrders,
  };
}

export async function fetchProtectedBlob(
  token: string,
  url: string
): Promise<{ blob: Blob; mimeType: string }> {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    const contentType = res.headers.get('content-type') || '';
    let errMsg = `فشل تحميل الملف من الخادم (HTTP ${res.status}).`;
    if (contentType.includes('application/json')) {
      try {
        const json = await res.json();
        if (json && typeof json.error === 'string' && json.error.trim()) {
          errMsg = json.error;
        }
      } catch {
        // ignore invalid json
      }
    } else {
      const snippet = await extractServerErrorSnippet(res);
      if (snippet) {
        errMsg = `خطأ من الخادم (HTTP ${res.status}): ${snippet}`;
      }
    }
    throw new ApiError(errMsg, res.status);
  }
  const blob = await res.blob();
  const mimeType = res.headers.get('content-type') || blob.type;
  return { blob, mimeType };
}

export function getSafePdfFilename(subjectOrRef?: string): string {
  const cleaned = (subjectOrRef || 'research-paper')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${cleaned || 'research-paper'}.pdf`;
}

export function getResearchPdfDownloadUrl(
  requestId: number,
  ticket: string
): string {
  return `/api/requests/${requestId}/pdf?ticket=${encodeURIComponent(ticket)}`;
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isInAppOrMobileBrowser(): {
  isMobile: boolean;
  isInApp: boolean;
} {
  if (typeof navigator === 'undefined') {
    return { isMobile: false, isInApp: false };
  }
  const ua = navigator.userAgent || '';
  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const isInApp =
    /FBAN|FBAV|FB_IAB|Instagram|WhatsApp|Telegram|Line|Snapchat|TikTok|BytedanceWebview|\bwv\b/i.test(
      ua
    );
  return { isMobile, isInApp };
}

export function prepareResearchPdfDownload(
  token: string,
  requestId: number
): Promise<{
  ticket: string;
  downloadUrl: string;
  filename: string;
  cloudUrl?: string | null;
  hasSavedContent?: boolean;
}> {
  return requestJson(
    `/api/requests/${requestId}/download-ticket`,
    { method: 'POST' },
    token,
    150000
  );
}

export function rebuildStudentResearchPdf(
  token: string,
  requestId: number,
  paper?: Record<string, unknown>
): Promise<{
  ticket: string;
  downloadUrl: string;
  filename: string;
  cloudUrl?: string | null;
  hasSavedContent?: boolean;
}> {
  return requestJson(
    `/api/requests/${requestId}/rebuild-pdf`,
    {
      method: 'POST',
      body: JSON.stringify(paper ? { paper } : {}),
    },
    token,
    180000
  );
}

export function fetchStudentResearchPaperContent(
  token: string,
  requestId: number
): Promise<{
  request: ResearchRequestItem;
  paper: Record<string, unknown>;
  filename: string;
}> {
  return requestJson(
    `/api/requests/${requestId}/paper-content`,
    {},
    token,
    60000
  );
}

export async function fetchVerifiedResearchPdf(
  token: string,
  requestId: number,
  referenceCode: string
): Promise<{
  blob: Blob | null;
  blobUrl: string | null;
  directDownloadUrl: string;
  directViewUrl: string;
  filename: string;
}> {
  const prepared = await prepareResearchPdfDownload(token, requestId);
  const resolvedCloudUrl =
    typeof prepared.cloudUrl === 'string' && /^https?:\/\//i.test(prepared.cloudUrl)
      ? prepared.cloudUrl
      : /^https?:\/\//i.test(prepared.downloadUrl || '')
        ? prepared.downloadUrl
        : null;
  const directDownloadUrl = resolvedCloudUrl || prepared.downloadUrl;
  const directViewUrl = resolvedCloudUrl
    ? resolvedCloudUrl
    : `${prepared.downloadUrl}&inline=1`;
  const filename = prepared.filename || getSafePdfFilename(referenceCode);

  return {
    blob: null,
    blobUrl: null,
    directDownloadUrl,
    directViewUrl,
    filename,
  };
}

export async function triggerProtectedDownload(
  token: string,
  url: string,
  fallbackFilename: string
): Promise<void> {
  const { blob } = await fetchProtectedBlob(token, url);
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fallbackFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
}

export function buildWhatsAppSupportUrl(
  config: PublicConfig,
  params: {
    referenceCode?: string;
    studentPhone: string;
    participationMode: 'INDIVIDUAL' | 'GROUP';
    participantsCount: number;
    subject: string;
    researchTitle?: string;
    isPackage?: boolean;
    trackLabel?: string;
    amountEgp?: number;
  }
): string {
  const cleanNumber = config.adminWhatsappNumber.replace(/[^\d]/g, '');
  const participationLabel =
    params.participationMode === 'INDIVIDUAL'
      ? 'بحث فردي (طالب واحد)'
      : `بحث جماعي (${params.participantsCount} طلاب)`;

  const price =
    params.amountEgp ??
    (params.isPackage ? config.packagePriceEgp : config.researchPriceEgp);

  const lines = [
    params.isPackage
      ? `السلام عليكم، أستفسر عن طلب باكدج الـ 4 مواد الكامل عبر منصة «${config.platformName}»`
      : `السلام عليكم، أستفسر عن طلب بحث عبر منصة «${config.platformName}»`,
    params.referenceCode ? `الرقم المرجعي: ${params.referenceCode}` : null,
    `رقم هاتف الطالب: ${params.studentPhone}`,
    params.trackLabel ? `المسار الدراسي: ${params.trackLabel}` : null,
    `${params.isPackage ? 'مواد الباكدج' : 'المادة الدراسية'}: ${params.subject || 'غير محددة'}`,
    params.researchTitle ? `عنوان البحث: ${params.researchTitle}` : null,
    `نظام المشاركة: ${participationLabel}`,
    params.referenceCode
      ? `تم سداد الرسوم (${price} ج.م) وإرفاق إثبات الدفع للمراجعة.`
      : 'أحتاج إلى مساعدة بخصوص تجهيز الطلب.',
  ].filter(Boolean);

  return `https://wa.me/${cleanNumber}?text=${encodeURIComponent(lines.join('\n'))}`;
}

export function subscribeToResearchStream(
  token: string,
  requestId: number,
  onUpdate: (preview: ResearchStreamPreview) => void,
  onDone?: (finalStatus: string) => void
): () => void {
  const controller = new AbortController();

  void (async () => {
    try {
      const res = await fetch(`/api/requests/${requestId}/stream`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const payload = JSON.parse(jsonStr) as
              | ResearchStreamPreview
              | { done: true; status?: string };
            if ('done' in payload && payload.done) {
              onDone?.(payload.status || 'COMPLETED');
              return;
            }
            onUpdate(payload as ResearchStreamPreview);
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } catch {
      // ignore aborted or transient SSE disconnect; polling remains active
    }
  })();

  return () => {
    controller.abort();
  };
}

export interface BatchProofreadStatus {
  running: boolean;
  totalEligible: number;
  processed: number;
  succeeded: number;
  failed: number;
  skippedNoJson: number;
  currentRef: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
}

export async function fetchBatchProofreadStatus(
  token: string
): Promise<{ status: BatchProofreadStatus }> {
  return requestJson<{ status: BatchProofreadStatus }>(
    '/api/admin/proofread-status',
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
}

export async function startBatchProofreadCompleted(
  token: string
): Promise<{ started: boolean; status: BatchProofreadStatus; message: string }> {
  return requestJson<{
    started: boolean;
    status: BatchProofreadStatus;
    message: string;
  }>('/api/admin/proofread-completed', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
}
