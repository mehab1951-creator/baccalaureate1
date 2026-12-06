import type {
  AdminStats,
  AuthUser,
  PublicConfig,
  ResearchPackageItem,
  ResearchRequestItem,
  SuggestedPackageSubjectItem,
} from '../types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  url: string,
  options: RequestInit = {},
  token?: string | null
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

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json()
    : null;

  if (!res.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      'حدث خطأ في الاتصال بالخادم.';
    throw new ApiError(message, res.status);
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
}): Promise<{ token: string; user: AuthUser }> {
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

export function suggestResearchQuestions(
  token: string,
  payload: { subject: string; researchTitle: string }
): Promise<{ questions: string[] }> {
  return requestJson(
    '/api/requests/suggest-questions',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token
  );
}

export function suggestPackageTopics(
  token: string,
  payload: { trackId: string; fourthSubject: string }
): Promise<{ items: SuggestedPackageSubjectItem[] }> {
  return requestJson(
    '/api/requests/suggest-package',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token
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
}> {
  return requestJson('/api/requests/my', {}, token);
}

export function fetchAdminRequests(
  token: string,
  status?: string
): Promise<{
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  stats: AdminStats;
}> {
  const qs = status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : '';
  return requestJson(`/api/admin/requests${qs}`, {}, token);
}

export function approveAndGenerateResearch(
  token: string,
  requestId: number
): Promise<{ message: string; request: ResearchRequestItem }> {
  return requestJson(
    `/api/admin/requests/${requestId}/approve-and-generate`,
    { method: 'POST' },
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
  packageId: number
): Promise<{ message: string; package: ResearchPackageItem }> {
  return requestJson(
    `/api/admin/packages/${packageId}/approve-and-generate`,
    { method: 'POST' },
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
    let errMsg = 'تعذر تحميل الملف المطلوب.';
    try {
      const json = await res.json();
      if (json && typeof json.error === 'string') {
        errMsg = json.error;
      }
    } catch {
      // ignore non-json
    }
    throw new ApiError(errMsg, res.status);
  }
  const blob = await res.blob();
  const mimeType = res.headers.get('content-type') || blob.type;
  return { blob, mimeType };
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
    `تم سداد الرسوم (${price} ج.م) وإرفاق إثبات الدفع للمراجعة.`,
  ].filter(Boolean);

  return `https://wa.me/${cleanNumber}?text=${encodeURIComponent(lines.join('\n'))}`;
}
