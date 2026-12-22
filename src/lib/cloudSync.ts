import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  where,
  writeBatch,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  auth,
  CLOUD_READ_OK_EVENT,
  db,
  googleAuthProvider,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type { AdminCloudPaperBundleItem } from './api';
import type {
  AdminPromoStat,
  AdminRegisteredUser,
  BlackFridayPromoInfo,
  FormFillMode,
  ParticipantItem,
  PptxOrderItem,
  ReceiptVerificationStatus,
  RequestStatus,
  ResearchPackageItem,
  ResearchRequestItem,
} from '../types';

export interface CloudClientRecord {
  clientId: string;
  ownerUid: string;
  localUserId: number;
  fullName: string;
  phone: string;
  role: 'STUDENT' | 'ADMIN';
  registeredAt: string;
  singleRequestsCount: number;
  packagesCount: number;
  completedResearchesCount: number;
  totalPaidEgp: number;
  lastOrderAt?: string;
  createdAt?: unknown;
}

export interface CloudOrderRecord {
  orderId: string;
  ownerUid: string;
  orderKind: 'SINGLE' | 'PACKAGE' | 'PPTX';
  localId: number;
  referenceCode: string;
  packageCode?: string;
  trackId?: string;
  fourthSubject?: string;
  teamName?: string;
  supervisorName?: string;
  mainResearchQuestion?: string;
  questions?: string[];
  participants?: ParticipantItem[];
  hasResearchPaper?: boolean;
  studentName: string;
  ownerPhone: string;
  senderPhone?: string;
  schoolName: string;
  educationalAdmin: string;
  trackLabel?: string;
  subject: string;
  researchTitle: string;
  participationMode: 'INDIVIDUAL' | 'GROUP';
  paymentMethod: 'VODAFONE_CASH' | 'INSTAPAY';
  paymentAmountEgp: number;
  promoCode?: string;
  discountAmountEgp?: number;
  status: string;
  wordCount: number;
  pageCount: number;
  receiptUrl?: string;
  pdfUrl?: string;
  formFillMode?: FormFillMode;
  includePptx?: boolean;
  sourceType?: 'RESEARCH_ID' | 'FILE_UPLOAD' | 'EXISTING_RESEARCH' | 'UPLOADED_FILE';
  slideCount?: number;
  pptxSlideCount?: number;
  pptxUrl?: string;
  receiptVerificationStatus?: ReceiptVerificationStatus;
  receiptVerificationSummary?: string;
  receiptTxId?: string;
  localCreatedAt: string;
  createdAt?: unknown;
}

export interface CloudPptxOrderRecord {
  pptxOrderId: string;
  ownerUid: string;
  localId: number;
  pptxCode: string;
  studentName: string;
  ownerPhone: string;
  senderPhone?: string;
  subject: string;
  title: string;
  sourceType: 'RESEARCH_ID' | 'FILE_UPLOAD';
  slideCount: number;
  paymentMethod: 'VODAFONE_CASH' | 'INSTAPAY';
  paymentAmountEgp: number;
  status: string;
  receiptUrl?: string;
  pptxUrl?: string;
  receiptVerificationStatus?: ReceiptVerificationStatus;
  receiptVerificationSummary?: string;
  receiptTxId?: string;
  localCreatedAt: string;
  createdAt?: unknown;
}

export interface CloudResearchPaperRecord {
  orderId: string;
  ownerUid: string;
  referenceCode: string;
  packageCode?: string;
  subject: string;
  researchTitle: string;
  mainResearchQuestion?: string;
  teamName?: string;
  supervisorName?: string;
  questions?: string[];
  participants?: ParticipantItem[];
  paper: Record<string, unknown>;
  wordCount: number;
  pageCount: number;
  pdfUrl?: string;
  createdAt?: unknown;
}

export interface CloudAdminCounters {
  clientsCount: number;
  totalOrdersCount: number;
  singleSubjectCount: number;
  package4Count: number;
  pptxCount: number;
  pendingCount: number;
  generatingCount: number;
  completedCount: number;
  rejectedCount: number;
  failedCount: number;
  papersCount: number;
}

export interface ReadOnlyCloudBreakdown {
  totalOrders: number;
  completedOrders: number;
  pendingOrders: number;
  generatingOrders: number;
  failedOrders: number;
  rejectedOrders: number;
  ordersWithPdfUrl: number;
  ordersWithHasPaper: number;
  singleOrders: number;
  packageOrders: number;
  pptxOrders: number;
}

interface ExistingDocMeta {
  existsInCloud?: boolean;
  ownerUid?: string;
  createdAt?: unknown;
  docIdMatches?: boolean;
  status?: string;
  receiptUrl?: string;
  pdfUrl?: string;
}

export const FIRESTORE_UPGRADE_URL =
  'https://console.firebase.google.com/project/utility-buckeye-s1w5c/firestore/databases/ai-studio-1d0dc724-ceda-455a-ab6e-b39f2c141a14/data?openUpgradeDialog=true';

const QUOTA_BLOCKED_STORAGE_KEY = 'bakaloria_cloud_quota_blocked_until';
const ADMIN_VERIFIED_STORAGE_KEY = 'bakaloria_cloud_admin_ok_uid';

export const CLOUD_PAGE_SIZE = 25;

// Lightweight bounded in-memory session cache only (never persisted to localStorage or IndexedDB)
const sessionFingerprintCache = new Map<string, string>();
const MAX_SESSION_FP_ENTRIES = 1500;

export function isFirestoreQuotaError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('free daily') ||
    lower.includes('resource-exhausted') ||
    lower.includes('resource_exhausted') ||
    raw.includes('QUOTA_BLOCKED_TODAY')
  );
}

export function markCloudQuotaBlocked(minutes = 5): void {
  try {
    sessionStorage.setItem(
      QUOTA_BLOCKED_STORAGE_KEY,
      String(Date.now() + minutes * 60 * 1000)
    );
  } catch {
    // Ignore storage unavailability
  }
}

export function clearCloudQuotaBlocked(): void {
  try {
    sessionStorage.removeItem(QUOTA_BLOCKED_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function notifyCloudReadSuccess(): void {
  clearCloudQuotaBlocked();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOUD_READ_OK_EVENT));
  }
}

export function isCloudQuotaBlocked(): boolean {
  try {
    const raw = sessionStorage.getItem(QUOTA_BLOCKED_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (Number.isFinite(until) && until > Date.now()) {
      return true;
    }
    sessionStorage.removeItem(QUOTA_BLOCKED_STORAGE_KEY);
    return false;
  } catch {
    return false;
  }
}

export function formatCloudSyncErrorArabic(error: unknown, fallback: string): string {
  if (isFirestoreQuotaError(error)) {
    markCloudQuotaBlocked(5);
    const raw = error instanceof Error ? error.message : String(error ?? '');
    const lower = raw.toLowerCase();
    const isFreeTierDbLocked =
      lower.includes('free tier database') ||
      lower.includes('free daily') ||
      lower.includes('billing instrument') ||
      raw.includes('QUOTA_BLOCKED_TODAY');

    if (isFreeTierDbLocked) {
      return 'تم بلوغ الحد اليومي المجاني لقاعدة البيانات السحابية (50,000 وحدة قراءة / 40,000 وحدة كتابة يومياً). حتى مع تفعيل الاشتراك أو بطاقة الدفع على حسابك، تُبقي Google هذه القاعدة المدمجة على حد "free tier database" ما لم تتم ترقية قاعدة البيانات نفسها من رابط الترقية المباشر أدناه، أو لحين تصفير الحصة تلقائياً في منتصف الليل بتوقيت Pacific (10:00 صباحاً بتوقيت مصر). عمليات المنصة الأساسية مستمرة بأمان بالكامل.';
    }
    return 'تم بلوغ حد القراءة/الكتابة المؤقت في قاعدة البيانات السحابية (Firestore Quota Exceeded). تتجدد الحصة اليومية تلقائياً في منتصف الليل بتوقيت Pacific، وجميع بيانات المنصة محفوظة وتعمل بأمان.';
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (raw.startsWith('{') && raw.includes('"error"')) {
    try {
      const parsed = JSON.parse(raw) as {
        error?: string;
        operationType?: string;
        path?: string | null;
        authInfo?: { email?: string | null };
      };
      if (parsed?.error) {
        const op = parsed.operationType ? `${parsed.operationType}` : '';
        const path = parsed.path ? ` على ${parsed.path}` : '';
        const signedEmail = parsed.authInfo?.email || auth.currentUser?.email || '';
        const emailSuffix = signedEmail ? ` — الحساب المتصل: ${signedEmail}` : '';
        const detail = op || path || emailSuffix ? ` (${op}${path}${emailSuffix})` : '';
        const adminHint =
          parsed.error.toLowerCase().includes('permission') &&
          signedEmail &&
          signedEmail.toLowerCase() !== 'mehab1951@gmail.com'
            ? ' — يرجى الضغط على «فصل» ثم ربط حساب الإدارة المصرّح له (mehab1951@gmail.com).'
            : '';
        return `تعذر تنفيذ العملية السحابية: ${parsed.error}${detail}${adminHint}`;
      }
    } catch {
      // ignore
    }
  }
  return raw || fallback;
}

function throwCloudOperationError(
  error: unknown,
  operationType: OperationType,
  path: string
): never {
  if (isFirestoreQuotaError(error)) {
    markCloudQuotaBlocked(5);
    console.warn(`[CloudSync] Firestore quota exceeded on ${operationType} (${path})`);
    throw new Error(
      formatCloudSyncErrorArabic(error, 'تم بلوغ حد القراءة/الكتابة في قاعدة بيانات السحابة.')
    );
  }
  handleFirestoreError(error, operationType, path);
}

function loadFingerprintCache(): Record<string, string> {
  return Object.fromEntries(sessionFingerprintCache.entries());
}

function saveFingerprintCache(cache: Record<string, string>): void {
  sessionFingerprintCache.clear();
  const entries = Object.entries(cache);
  const tail =
    entries.length > MAX_SESSION_FP_ENTRIES
      ? entries.slice(entries.length - MAX_SESSION_FP_ENTRIES)
      : entries;
  for (const [k, v] of tail) {
    sessionFingerprintCache.set(k, v);
  }
}

function sanitizeOptionalCloudUrl(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return '';
  if (trimmed.length > 500) return '';
  return trimmed;
}

function sanitizePhone(raw: string | undefined): string {
  const digits = (raw || '').replace(/[^\d]/g, '').slice(0, 15);
  return digits.length >= 8 ? digits : '00000000';
}

function safeSlice(
  raw: string | null | undefined,
  minLen: number,
  maxLen: number,
  fallback: string
): string {
  const cleaned = (raw || '').trim().slice(0, maxLen);
  return cleaned.length >= minLen ? cleaned : fallback;
}

export function safeOrderIdForRef(refCode: string, fallbackId: string): string {
  const clean = (refCode || '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 96);
  const token = clean.length >= 2 ? clean : fallbackId;
  return `req_ref_${token}`.slice(0, 128);
}

function safeDocIdToken(raw: string | undefined, fallback: string): string {
  const clean = (raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 96);
  return clean.length >= 2 ? clean : fallback;
}

function isCloudRecordCompleted(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) return false;
  return (
    data.status === 'COMPLETED' ||
    (typeof data.pdfUrl === 'string' && data.pdfUrl.trim().length > 0) ||
    (typeof data.pptxUrl === 'string' && data.pptxUrl.trim().length > 0) ||
    data.hasResearchPaper === true
  );
}

function resolveProtectedOrderStatus(
  incomingStatus: string | undefined,
  hasCompletedArtifact: boolean,
  existingData?: Record<string, unknown> | null
): RequestStatus {
  const normalizedIncoming: RequestStatus =
    incomingStatus === 'COMPLETED' ||
    incomingStatus === 'GENERATING' ||
    incomingStatus === 'REJECTED' ||
    incomingStatus === 'FAILED'
      ? incomingStatus
      : 'PENDING_PAYMENT_REVIEW';

  if (
    isCloudRecordCompleted(existingData) ||
    hasCompletedArtifact ||
    normalizedIncoming === 'COMPLETED'
  ) {
    return 'COMPLETED';
  }

  const existingStatus = typeof existingData?.status === 'string' ? existingData.status : '';
  if (
    existingStatus &&
    existingStatus !== 'PENDING_PAYMENT_REVIEW' &&
    normalizedIncoming === 'PENDING_PAYMENT_REVIEW'
  ) {
    return existingStatus === 'GENERATING' ||
      existingStatus === 'REJECTED' ||
      existingStatus === 'FAILED'
      ? existingStatus
      : 'FAILED';
  }

  return normalizedIncoming;
}

/**
 * Recursively converts JS objects for Firestore native Map/List storage:
 * - Strips undefined properties
 * - Normalizes NaN/Infinity to 0
 * - Encodes nested arrays (e.g. comparisonTable.rows: Array<[string, string]>)
 *   into `{ __tuple: [...] }` so Firestore never throws "Nested arrays are not supported"
 */
export function sanitizeForFirestore(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' || typeof value === 'boolean') return value;

  if (Array.isArray(value)) {
    return value.map((item) => {
      if (Array.isArray(item)) {
        return { __tuple: item.map((sub) => sanitizeForFirestore(sub)) };
      }
      return sanitizeForFirestore(item);
    });
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = sanitizeForFirestore(v);
    }
    return out;
  }

  return String(value);
}

export function restoreFromFirestore(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        Object.keys(item as Record<string, unknown>).length === 1 &&
        Array.isArray((item as { __tuple?: unknown[] }).__tuple)
      ) {
        return (item as { __tuple: unknown[] }).__tuple.map((sub) =>
          restoreFromFirestore(sub)
        );
      }
      return restoreFromFirestore(item);
    });
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1 && keys[0] === '__tuple' && Array.isArray(obj.__tuple)) {
      return obj.__tuple.map((sub) => restoreFromFirestore(sub));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = restoreFromFirestore(v);
    }
    return out;
  }
  return value;
}

function normalizeParticipantsList(
  participants: ParticipantItem[] | undefined
): Array<Record<string, unknown>> {
  if (!Array.isArray(participants) || participants.length === 0) return [];
  return participants.slice(0, 5).map((p, idx) => ({
    index: Number(p?.index) || idx + 1,
    name: String(p?.name || 'طالب').trim().slice(0, 120),
    phone: String(p?.phone || '').trim().slice(0, 20),
    role: String(p?.role || '').trim().slice(0, 120),
    questionNumbers: Array.isArray(p?.questionNumbers)
      ? p.questionNumbers.map((n) => Number(n)).filter((n) => Number.isFinite(n)).slice(0, 5)
      : [],
  }));
}

function normalizeQuestionsList(questions: string[] | undefined): string[] {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  return questions
    .map((q) => String(q ?? '').trim().slice(0, 800))
    .filter(Boolean)
    .slice(0, 5);
}

export async function connectCloudAdminAccount(): Promise<User> {
  const result = await signInWithPopup(auth, googleAuthProvider);
  const firebaseUser = result.user;

  if (!firebaseUser.emailVerified) {
    throw new Error('يجب أن يكون البريد الإلكتروني السحابي مفعّلاً للمتابعة.');
  }

  let alreadyChecked = false;
  try {
    alreadyChecked = sessionStorage.getItem(ADMIN_VERIFIED_STORAGE_KEY) === firebaseUser.uid;
  } catch {
    alreadyChecked = false;
  }

  if (!alreadyChecked) {
    const adminPath = `admins/${firebaseUser.uid}`;
    try {
      const adminRef = doc(db, 'admins', firebaseUser.uid);
      const snap = await getDoc(adminRef);
      if (!snap.exists()) {
        await setDoc(adminRef, {
          uid: firebaseUser.uid,
          email: (firebaseUser.email || '').slice(0, 200),
          fullName: safeSlice(firebaseUser.displayName, 2, 100, 'مدير منصة بكالوريا'),
          createdAt: serverTimestamp(),
        });
      }
      try {
        sessionStorage.setItem(ADMIN_VERIFIED_STORAGE_KEY, firebaseUser.uid);
      } catch {
        // ignore
      }
    } catch (error) {
      throwCloudOperationError(error, OperationType.WRITE, adminPath);
    }
  }

  return firebaseUser;
}

export async function disconnectCloudAccount(): Promise<void> {
  try {
    sessionStorage.removeItem(ADMIN_VERIFIED_STORAGE_KEY);
  } catch {
    // ignore
  }
  await signOut(auth);
}

function buildClientPayload(
  userRow: AdminRegisteredUser,
  clientId: string,
  ownerUid: string,
  existingCreatedAt?: unknown
): {
  data: Record<string, unknown>;
  updateData: Record<string, unknown>;
  fingerprint: string;
} {
  const cleanPhone = sanitizePhone(userRow.phone);
  const fullName = safeSlice(userRow.fullName, 2, 100, 'مستخدم');
  const role = userRow.role === 'ADMIN' ? 'ADMIN' : 'STUDENT';
  const registeredAt = safeSlice(userRow.createdAt, 4, 40, new Date().toISOString());
  const singleRequestsCount = Math.max(0, Number(userRow.singleRequestsCount) || 0);
  const packagesCount = Math.max(0, Number(userRow.packagesCount) || 0);
  const completedResearchesCount = Math.max(0, Number(userRow.completedResearchesCount) || 0);
  const totalPaidEgp = Math.max(0, Number(userRow.totalPaidEgp) || 0);
  const lastOrderAt = userRow.lastOrderAt?.trim() ? userRow.lastOrderAt.trim().slice(0, 40) : '';

  const updateData: Record<string, unknown> = {
    localUserId: userRow.id,
    fullName,
    phone: cleanPhone,
    role,
    registeredAt,
    singleRequestsCount,
    packagesCount,
    completedResearchesCount,
    totalPaidEgp,
    updatedAt: serverTimestamp(),
  };
  if (lastOrderAt) {
    updateData.lastOrderAt = lastOrderAt;
  }

  const data: Record<string, unknown> = {
    clientId,
    ownerUid,
    ...updateData,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    fullName,
    cleanPhone,
    role,
    singleRequestsCount,
    packagesCount,
    completedResearchesCount,
    totalPaidEgp,
    lastOrderAt,
  ]);
  return { data, updateData, fingerprint };
}

function buildPackageOrderPayload(
  pkg: ResearchPackageItem,
  orderId: string,
  ownerUid: string,
  existingCreatedAt?: unknown
): {
  data: Record<string, unknown>;
  updateData: Record<string, unknown>;
  fingerprint: string;
} {
  const referenceCode = safeSlice(pkg.packageCode, 3, 40, `PKG-${pkg.id}`);
  const studentName = safeSlice(pkg.studentName, 2, 120, 'طالب');
  const ownerPhone = sanitizePhone(pkg.ownerPhone);
  const rawSenderDigits = pkg.senderPhone ? sanitizePhone(pkg.senderPhone) : '';
  const senderPhone = rawSenderDigits.length >= 10 && rawSenderDigits.length <= 20 ? rawSenderDigits : '';
  const schoolName = safeSlice(pkg.schoolName, 2, 160, 'غير محدد');
  const educationalAdmin = safeSlice(pkg.educationalAdmin, 2, 160, 'غير محددة');
  const subject = safeSlice(`باكدج 4 مواد (${pkg.fourthSubject})`, 2, 160, 'باكدج 4 مواد');
  const researchTitle = safeSlice(
    `${pkg.trackLabel} — ${pkg.fourthSubject}`,
    2,
    300,
    'باكدج بكالوريا'
  );
  const participationMode = pkg.participationMode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL';
  const paymentMethod = pkg.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH';
  const paymentAmountEgp = Math.max(0, Number(pkg.paymentAmountEgp) || 0);
  const trackLabel = pkg.trackLabel?.trim() ? pkg.trackLabel.trim().slice(0, 120) : '';
  const trackId = pkg.trackId?.trim() ? pkg.trackId.trim().slice(0, 40) : '';
  const fourthSubject = pkg.fourthSubject?.trim() ? pkg.fourthSubject.trim().slice(0, 160) : '';
  const teamName = pkg.teamName?.trim() ? pkg.teamName.trim().slice(0, 160) : '';
  const supervisorName = pkg.supervisorName?.trim() ? pkg.supervisorName.trim().slice(0, 160) : '';
  const participants = normalizeParticipantsList(pkg.participants);
  const promoCode = pkg.promoCode?.trim() ? pkg.promoCode.trim().toUpperCase().slice(0, 32) : '';
  const discountAmountEgp = promoCode ? Math.max(0, Number(pkg.discountAmountEgp) || 0) : 0;
  const receiptUrl = sanitizeOptionalCloudUrl(pkg.receiptUrl);
  const formFillMode: FormFillMode =
    pkg.formFillMode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO';
  const includePptx = Boolean(pkg.includePptx);
  const pptxSlideCount =
    includePptx &&
    typeof pkg.pptxSlideCount === 'number' &&
    pkg.pptxSlideCount >= 11 &&
    pkg.pptxSlideCount <= 15
      ? Math.round(pkg.pptxSlideCount)
      : null;
  const receiptVerificationStatus =
    pkg.receiptVerificationStatus &&
    ['PENDING', 'GREEN', 'YELLOW', 'RED'].includes(pkg.receiptVerificationStatus)
      ? pkg.receiptVerificationStatus
      : undefined;
  const receiptVerificationSummary = pkg.receiptVerificationSummary?.trim()
    ? pkg.receiptVerificationSummary.trim().slice(0, 500)
    : '';
  const receiptTxId = pkg.receiptTxId?.trim() ? pkg.receiptTxId.trim().slice(0, 120) : '';

  const allChildrenCompleted =
    Array.isArray(pkg.researches) &&
    pkg.researches.length > 0 &&
    pkg.researches.every((r) => r.status === 'COMPLETED');
  const protectedStatus = resolveProtectedOrderStatus(pkg.status, allChildrenCompleted);

  const updateData: Record<string, unknown> = {
    orderKind: 'PACKAGE',
    localId: pkg.id,
    referenceCode,
    studentName,
    ownerPhone,
    schoolName,
    educationalAdmin,
    subject,
    researchTitle,
    participationMode,
    paymentMethod,
    paymentAmountEgp,
    status: protectedStatus,
    wordCount: 0,
    pageCount: 0,
    formFillMode,
    localCreatedAt: safeSlice(pkg.createdAt, 4, 40, new Date().toISOString()),
    updatedAt: serverTimestamp(),
  };
  if (senderPhone) updateData.senderPhone = senderPhone;
  if (trackLabel) updateData.trackLabel = trackLabel;
  if (trackId) updateData.trackId = trackId;
  if (fourthSubject) updateData.fourthSubject = fourthSubject;
  if (teamName) updateData.teamName = teamName;
  if (supervisorName) updateData.supervisorName = supervisorName;
  if (participants.length > 0) updateData.participants = participants;
  if (promoCode) {
    updateData.promoCode = promoCode;
    updateData.discountAmountEgp = discountAmountEgp;
  }
  if (receiptUrl) updateData.receiptUrl = receiptUrl;
  if (includePptx) updateData.includePptx = true;
  if (pptxSlideCount !== null) updateData.pptxSlideCount = pptxSlideCount;
  if (receiptVerificationStatus) updateData.receiptVerificationStatus = receiptVerificationStatus;
  if (receiptVerificationSummary) {
    updateData.receiptVerificationSummary = receiptVerificationSummary;
  }
  if (receiptTxId) updateData.receiptTxId = receiptTxId;

  const data: Record<string, unknown> = {
    orderId,
    ownerUid,
    ...updateData,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    referenceCode,
    studentName,
    ownerPhone,
    paymentAmountEgp,
    promoCode,
    discountAmountEgp,
    protectedStatus,
    teamName,
    supervisorName,
    participants.length,
    receiptUrl,
  ]);
  return { data, updateData, fingerprint };
}

function buildSingleOrderPayload(
  reqItem: ResearchRequestItem,
  orderId: string,
  ownerUid: string,
  existingCreatedAt?: unknown,
  packageCode?: string | null,
  hasResearchPaper?: boolean
): {
  data: Record<string, unknown>;
  updateData: Record<string, unknown>;
  fingerprint: string;
} {
  const referenceCode = safeSlice(reqItem.referenceCode, 3, 40, `BAK-${reqItem.id}`);
  const studentName = safeSlice(reqItem.studentName, 2, 120, 'طالب');
  const ownerPhone = sanitizePhone(reqItem.ownerPhone);
  const rawSenderDigits = reqItem.senderPhone ? sanitizePhone(reqItem.senderPhone) : '';
  const senderPhone = rawSenderDigits.length >= 10 && rawSenderDigits.length <= 20 ? rawSenderDigits : '';
  const schoolName = safeSlice(reqItem.schoolName, 2, 160, 'غير محدد');
  const educationalAdmin = safeSlice(reqItem.educationalAdmin, 2, 160, 'غير محددة');
  const subject = safeSlice(reqItem.subject, 2, 160, 'مادة دراسية');
  const researchTitle = safeSlice(reqItem.researchTitle, 2, 300, 'بحث أكاديمي');
  const participationMode = reqItem.participationMode === 'GROUP' ? 'GROUP' : 'INDIVIDUAL';
  const paymentMethod = reqItem.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH';
  const paymentAmountEgp = Math.max(0, Number(reqItem.paymentAmountEgp) || 0);
  const wordCount = Math.max(0, Number(reqItem.wordCount) || 0);
  const pageCount = Math.max(0, Number(reqItem.pageCount) || 0);
  const trackLabel = reqItem.trackLabel?.trim() ? reqItem.trackLabel.trim().slice(0, 120) : '';
  const pkgCodeClean = packageCode?.trim() ? packageCode.trim().slice(0, 40) : '';
  const teamName = reqItem.teamName?.trim() ? reqItem.teamName.trim().slice(0, 160) : '';
  const supervisorName = reqItem.supervisorName?.trim()
    ? reqItem.supervisorName.trim().slice(0, 160)
    : '';
  const mainResearchQuestion = reqItem.mainResearchQuestion?.trim()
    ? reqItem.mainResearchQuestion.trim().slice(0, 800)
    : '';
  const questions = normalizeQuestionsList(reqItem.questions);
  const participants = normalizeParticipantsList(reqItem.participants);
  const receiptUrl = sanitizeOptionalCloudUrl(reqItem.receiptUrl);
  const pdfUrl = sanitizeOptionalCloudUrl(reqItem.pdfUrl);
  const pptxUrl = sanitizeOptionalCloudUrl(reqItem.pptxUrl);
  const formFillMode: FormFillMode =
    reqItem.formFillMode === 'BLANK_PRINT' ? 'BLANK_PRINT' : 'AI_AUTO';
  const includePptx = Boolean(reqItem.includePptx);
  const pptxSlideCount =
    includePptx &&
    typeof reqItem.pptxSlideCount === 'number' &&
    reqItem.pptxSlideCount >= 11 &&
    reqItem.pptxSlideCount <= 15
      ? Math.round(reqItem.pptxSlideCount)
      : null;
  const receiptVerificationStatus =
    reqItem.receiptVerificationStatus &&
    ['PENDING', 'GREEN', 'YELLOW', 'RED'].includes(reqItem.receiptVerificationStatus)
      ? reqItem.receiptVerificationStatus
      : undefined;
  const receiptVerificationSummary = reqItem.receiptVerificationSummary?.trim()
    ? reqItem.receiptVerificationSummary.trim().slice(0, 500)
    : '';
  const receiptTxId = reqItem.receiptTxId?.trim() ? reqItem.receiptTxId.trim().slice(0, 120) : '';

  const protectedStatus = resolveProtectedOrderStatus(
    reqItem.status,
    Boolean(pdfUrl || pptxUrl || hasResearchPaper || reqItem.hasPdfAvailable === true)
  );

  const updateData: Record<string, unknown> = {
    orderKind: 'SINGLE',
    localId: reqItem.id,
    referenceCode,
    studentName,
    ownerPhone,
    schoolName,
    educationalAdmin,
    subject,
    researchTitle,
    participationMode,
    paymentMethod,
    paymentAmountEgp,
    status: protectedStatus,
    wordCount,
    pageCount,
    formFillMode,
    localCreatedAt: safeSlice(reqItem.createdAt, 4, 40, new Date().toISOString()),
    updatedAt: serverTimestamp(),
  };
  if (senderPhone) updateData.senderPhone = senderPhone;
  if (trackLabel) updateData.trackLabel = trackLabel;
  if (pkgCodeClean.length >= 2) updateData.packageCode = pkgCodeClean;
  if (teamName) updateData.teamName = teamName;
  if (supervisorName) updateData.supervisorName = supervisorName;
  if (mainResearchQuestion) updateData.mainResearchQuestion = mainResearchQuestion;
  if (questions.length > 0) updateData.questions = questions;
  if (participants.length > 0) updateData.participants = participants;
  if (typeof hasResearchPaper === 'boolean') updateData.hasResearchPaper = hasResearchPaper;
  if (receiptUrl) updateData.receiptUrl = receiptUrl;
  if (pdfUrl) updateData.pdfUrl = pdfUrl;
  if (includePptx) updateData.includePptx = true;
  if (pptxSlideCount !== null) updateData.pptxSlideCount = pptxSlideCount;
  if (pptxUrl) updateData.pptxUrl = pptxUrl;
  if (receiptVerificationStatus) updateData.receiptVerificationStatus = receiptVerificationStatus;
  if (receiptVerificationSummary) {
    updateData.receiptVerificationSummary = receiptVerificationSummary;
  }
  if (receiptTxId) updateData.receiptTxId = receiptTxId;

  const data: Record<string, unknown> = {
    orderId,
    ownerUid,
    ...updateData,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    referenceCode,
    pkgCodeClean,
    studentName,
    ownerPhone,
    subject,
    researchTitle,
    paymentAmountEgp,
    protectedStatus,
    wordCount,
    pageCount,
    teamName,
    supervisorName,
    Boolean(hasResearchPaper),
    receiptUrl,
    pdfUrl,
  ]);
  return { data, updateData, fingerprint };
}

function buildPptxOrderPayload(
  item: PptxOrderItem,
  orderId: string,
  ownerUid: string,
  existingCreatedAt?: unknown
): {
  data: Record<string, unknown>;
  updateData: Record<string, unknown>;
  fingerprint: string;
} {
  const referenceCode = safeSlice(item.pptxCode, 3, 40, `PPT-${item.id}`);
  const studentName = safeSlice(item.studentName || item.ownerName, 2, 120, 'طالب');
  const ownerPhone = sanitizePhone(item.ownerPhone);
  const rawSenderDigits = item.senderPhone ? sanitizePhone(item.senderPhone) : '';
  const senderPhone = rawSenderDigits.length >= 10 && rawSenderDigits.length <= 20 ? rawSenderDigits : '';
  const subject = safeSlice(item.subject, 2, 160, 'عرض تقديمي');
  const researchTitle = safeSlice(item.title, 2, 300, 'عرض باوربوينت احترافي');
  const paymentMethod = item.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH';
  const paymentAmountEgp = Math.max(0, Number(item.paymentAmountEgp) || 0);
  const slideCount = Math.min(15, Math.max(11, Math.round(Number(item.slideCount) || 12)));
  const sourceType =
    item.sourceType === 'FILE_UPLOAD' || item.sourceType === 'UPLOADED_FILE'
      ? 'FILE_UPLOAD'
      : 'RESEARCH_ID';
  const receiptUrl = sanitizeOptionalCloudUrl(item.receiptUrl);
  const pptxUrl = sanitizeOptionalCloudUrl(item.pptxUrl);
  const receiptVerificationStatus =
    item.receiptVerificationStatus &&
    ['PENDING', 'GREEN', 'YELLOW', 'RED'].includes(item.receiptVerificationStatus)
      ? item.receiptVerificationStatus
      : undefined;
  const receiptVerificationSummary = item.receiptVerificationSummary?.trim()
    ? item.receiptVerificationSummary.trim().slice(0, 500)
    : '';
  const receiptTxId = item.receiptTxId?.trim() ? item.receiptTxId.trim().slice(0, 120) : '';

  const protectedStatus = resolveProtectedOrderStatus(item.status, Boolean(pptxUrl));

  const updateData: Record<string, unknown> = {
    orderKind: 'PPTX',
    localId: item.id,
    referenceCode,
    studentName,
    ownerPhone,
    schoolName: 'عرض تقديمي (PPTX)',
    educationalAdmin: 'طلب باوربوينت',
    subject,
    researchTitle,
    participationMode: 'INDIVIDUAL',
    paymentMethod,
    paymentAmountEgp,
    status: protectedStatus,
    wordCount: 0,
    pageCount: slideCount,
    sourceType,
    slideCount,
    pptxSlideCount: slideCount,
    localCreatedAt: safeSlice(item.createdAt, 4, 40, new Date().toISOString()),
    updatedAt: serverTimestamp(),
  };
  if (senderPhone) updateData.senderPhone = senderPhone;
  if (receiptUrl) updateData.receiptUrl = receiptUrl;
  if (pptxUrl) updateData.pptxUrl = pptxUrl;
  if (receiptVerificationStatus) updateData.receiptVerificationStatus = receiptVerificationStatus;
  if (receiptVerificationSummary) {
    updateData.receiptVerificationSummary = receiptVerificationSummary;
  }
  if (receiptTxId) updateData.receiptTxId = receiptTxId;

  const data: Record<string, unknown> = {
    orderId,
    ownerUid,
    ...updateData,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    referenceCode,
    studentName,
    ownerPhone,
    subject,
    researchTitle,
    slideCount,
    paymentAmountEgp,
    item.status,
    receiptUrl,
    pptxUrl,
  ]);
  return { data, updateData, fingerprint };
}

function buildResearchPaperPayload(
  bundleItem: AdminCloudPaperBundleItem,
  orderId: string,
  ownerUid: string,
  existingCreatedAt?: unknown
): {
  data: Record<string, unknown>;
  updateData: Record<string, unknown>;
  fingerprint: string;
} {
  const referenceCode = safeSlice(bundleItem.referenceCode, 3, 40, orderId);
  const subject = safeSlice(bundleItem.subject, 2, 160, 'مادة دراسية');
  const researchTitle = safeSlice(bundleItem.researchTitle, 2, 300, 'بحث أكاديمي');
  const wordCount = Math.max(0, Number(bundleItem.wordCount) || 0);
  const pageCount = Math.max(0, Number(bundleItem.pageCount) || 0);
  const packageCode = bundleItem.packageCode?.trim()
    ? bundleItem.packageCode.trim().slice(0, 40)
    : '';
  const mainResearchQuestion = bundleItem.mainResearchQuestion?.trim()
    ? bundleItem.mainResearchQuestion.trim().slice(0, 800)
    : '';
  const teamName = bundleItem.teamName?.trim()
    ? bundleItem.teamName.trim().slice(0, 160)
    : '';
  const supervisorName = bundleItem.supervisorName?.trim()
    ? bundleItem.supervisorName.trim().slice(0, 160)
    : '';
  const questions = normalizeQuestionsList(bundleItem.questions);
  const participants = normalizeParticipantsList(bundleItem.participants);
  const pdfUrl = sanitizeOptionalCloudUrl(
    (bundleItem as AdminCloudPaperBundleItem & { pdfUrl?: string | null }).pdfUrl
  );

  const rawSanitized = sanitizeForFirestore(bundleItem.paper);
  const sanitizedPaper: Record<string, unknown> =
    rawSanitized && typeof rawSanitized === 'object' && !Array.isArray(rawSanitized)
      ? { ...(rawSanitized as Record<string, unknown>) }
      : {};
  if (
    !sanitizedPaper.introduction ||
    typeof sanitizedPaper.introduction !== 'object' ||
    Array.isArray(sanitizedPaper.introduction)
  ) {
    sanitizedPaper.introduction = { title: 'المقدمة', content: '' };
  }
  if (
    !sanitizedPaper.conclusion ||
    typeof sanitizedPaper.conclusion !== 'object' ||
    Array.isArray(sanitizedPaper.conclusion)
  ) {
    sanitizedPaper.conclusion = { title: 'الخاتمة', summary: '', recommendations: [] };
  }
  if (!Array.isArray(sanitizedPaper.references)) {
    sanitizedPaper.references = [];
  } else if (sanitizedPaper.references.length > 40) {
    sanitizedPaper.references = sanitizedPaper.references.slice(0, 40);
  }
  if (
    typeof sanitizedPaper.totalWordCount !== 'number' ||
    !Number.isFinite(sanitizedPaper.totalWordCount) ||
    sanitizedPaper.totalWordCount < 0
  ) {
    sanitizedPaper.totalWordCount = wordCount;
  }

  const updateData: Record<string, unknown> = {
    referenceCode,
    subject,
    researchTitle,
    paper: sanitizedPaper,
    wordCount,
    pageCount,
    updatedAt: serverTimestamp(),
  };
  if (packageCode.length >= 2) updateData.packageCode = packageCode;
  if (mainResearchQuestion) updateData.mainResearchQuestion = mainResearchQuestion;
  if (teamName) updateData.teamName = teamName;
  if (supervisorName) updateData.supervisorName = supervisorName;
  if (questions.length > 0) updateData.questions = questions;
  if (participants.length > 0) updateData.participants = participants;
  if (pdfUrl) updateData.pdfUrl = pdfUrl;

  const data: Record<string, unknown> = {
    orderId,
    ownerUid,
    ...updateData,
    createdAt: existingCreatedAt || serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    referenceCode,
    wordCount,
    pageCount,
    teamName,
    supervisorName,
    pdfUrl,
    Number(sanitizedPaper?.totalWordCount) || 0,
  ]);
  return { data, updateData, fingerprint };
}

export interface DifferentialSyncResult {
  syncedClients: number;
  syncedOrders: number;
  syncedPapers: number;
  syncedPromoStats: number;
  skippedUnchanged: number;
  alreadyExistingMarked: number;
  remainingUnsyncedClients: number;
  remainingUnsyncedOrders: number;
  remainingUnsyncedPapers: number;
  syncedClientPhones: string[];
  syncedPackageCodes: string[];
  syncedRequestRefs: string[];
  syncedPptxRefs: string[];
  syncedPaperRefs: string[];
}

/**
 * Strict differential sync:
 * - Processes ONLY records where `synced !== true` (and not already fingerprinted).
 * - Bounds each sync batch to `maxBatchPerCollection` (default 25) to avoid quota bursts.
 * - NEVER performs full-collection scans (`getDocs` on all 9,400+ rows).
 * - Checks individual docs before writing and NEVER overwrites old records already present in Firestore
 *   (only upgrades a matching order if cloud status wasn't COMPLETED and local IS COMPLETED).
 */
export async function syncAdminDatabaseToCloud(params: {
  users: AdminRegisteredUser[];
  requests: ResearchRequestItem[];
  packages: ResearchPackageItem[];
  pptxOrders?: PptxOrderItem[];
  papers?: AdminCloudPaperBundleItem[];
  promoStats?: AdminPromoStat[];
  existingSnapshot?: {
    clients: CloudClientRecord[];
    orders: CloudOrderRecord[];
    papers?: CloudResearchPaperRecord[];
  } | null;
  forceFull?: boolean;
  skipCollectionScan?: boolean;
  maxClientsPerSync?: number;
  maxOrdersPerSync?: number;
  maxPapersPerSync?: number;
  maxClientChecksPerSync?: number;
  maxOrderChecksPerSync?: number;
  allowBypassQuotaCache?: boolean;
}): Promise<DifferentialSyncResult> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً للمزامنة.');
  }
  if (isCloudQuotaBlocked() && !params.forceFull && !params.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const maxClients = Math.max(1, params.maxClientsPerSync ?? CLOUD_PAGE_SIZE);
  const maxOrders = Math.max(1, params.maxOrdersPerSync ?? CLOUD_PAGE_SIZE);
  const maxPapers = Math.max(1, params.maxPapersPerSync ?? CLOUD_PAGE_SIZE);
  const maxClientChecks = Math.max(
    maxClients,
    params.maxClientChecksPerSync ?? CLOUD_PAGE_SIZE * 6
  );
  const maxOrderChecks = Math.max(
    maxOrders,
    params.maxOrderChecksPerSync ?? CLOUD_PAGE_SIZE * 4
  );

  const fpCache = params.forceFull ? {} : loadFingerprintCache();
  const existingClientsMap = new Map<string, ExistingDocMeta>();
  const existingOrdersMap = new Map<string, ExistingDocMeta>();
  const existingPapersMap = new Map<string, ExistingDocMeta>();

  if (params.existingSnapshot) {
    for (const c of params.existingSnapshot.clients) {
      const idKey = c.clientId || `client_p_${sanitizePhone(c.phone)}`;
      existingClientsMap.set(idKey, {
        existsInCloud: true,
        ownerUid: c.ownerUid,
        createdAt: c.createdAt,
        docIdMatches: c.clientId === idKey,
      });
    }
    for (const o of params.existingSnapshot.orders) {
      const idKey = o.orderId || '';
      if (!idKey) continue;
      existingOrdersMap.set(idKey, {
        existsInCloud: true,
        ownerUid: o.ownerUid,
        createdAt: o.createdAt,
        docIdMatches: o.orderId === idKey,
        status: o.status,
      });
    }
    for (const p of params.existingSnapshot.papers || []) {
      const idKey = p.orderId || '';
      if (!idKey) continue;
      existingPapersMap.set(idKey, {
        existsInCloud: true,
        ownerUid: p.ownerUid,
        createdAt: p.createdAt,
        docIdMatches: p.orderId === idKey,
      });
    }
  }

  interface PendingWriteItem {
    collectionName: 'clients' | 'orders' | 'researchPapers' | 'promoStats';
    docId: string;
    fpKey: string;
    fingerprint: string;
    markToken: string;
    markKind: 'client' | 'package' | 'request' | 'pptx' | 'paper' | 'promo';
    allowUpgradeIfExists?: boolean;
    hasNewReceiptUrl?: boolean;
    hasNewPdfUrl?: boolean;
    hasNewPptxUrl?: boolean;
    buildCreate: (
      ownerUid: string,
      existingCreatedAt?: unknown,
      existingData?: Record<string, unknown> | null
    ) => Record<string, unknown>;
    buildUpdate: () => Record<string, unknown>;
  }

  const existingPaperRefs = new Set<string>(
    (params.papers || []).map((p) => p.referenceCode)
  );

  const syncedClientPhones: string[] = [];
  const syncedPackageCodes: string[] = [];
  const syncedRequestRefs: string[] = [];
  const syncedPptxRefs: string[] = [];
  const syncedPaperRefs: string[] = [];
  let skippedUnchanged = 0;
  let alreadyExistingMarked = 0;

  const markLocalToken = (
    kind: PendingWriteItem['markKind'],
    token: string
  ) => {
    if (!token) return;
    if (kind === 'client') syncedClientPhones.push(token);
    else if (kind === 'package') syncedPackageCodes.push(token);
    else if (kind === 'request') syncedRequestRefs.push(token);
    else if (kind === 'pptx') syncedPptxRefs.push(token);
    else if (kind === 'paper') syncedPaperRefs.push(token);
  };

  // 1. Differential Clients (newest first, synced !== true ONLY)
  const sortedUsers = [...params.users].sort(
    (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0)
  );
  const unsyncedUsers: AdminRegisteredUser[] = [];
  for (const u of sortedUsers) {
    const cleanPhone = sanitizePhone(u.phone);
    if (cleanPhone === '00000000') continue;
    if (u.synced === true && !params.forceFull) {
      skippedUnchanged += 1;
      continue;
    }
    const clientId = `client_p_${cleanPhone}`;
    const fpKey = `c:${clientId}`;
    const preview = buildClientPayload(u, clientId, currentUser.uid);
    if (!params.forceFull && fpCache[fpKey] === preview.fingerprint) {
      syncedClientPhones.push(cleanPhone);
      skippedUnchanged += 1;
      continue;
    }
    if (!params.forceFull && existingClientsMap.has(clientId)) {
      fpCache[fpKey] = preview.fingerprint;
      syncedClientPhones.push(cleanPhone);
      alreadyExistingMarked += 1;
      continue;
    }
    unsyncedUsers.push(u);
  }
  const buildPrioritizedProbeList = <T,>(newestFirstItems: T[]): T[] => {
    if (newestFirstItems.length <= CLOUD_PAGE_SIZE) return newestFirstItems;
    const head = newestFirstItems.slice(0, CLOUD_PAGE_SIZE);
    const tailReversed = newestFirstItems.slice(CLOUD_PAGE_SIZE).reverse();
    return [...head, ...tailReversed];
  };

  const clientCandidates: PendingWriteItem[] = [];
  for (const userRow of buildPrioritizedProbeList(unsyncedUsers)) {
    const cleanPhone = sanitizePhone(userRow.phone);
    const clientId = `client_p_${cleanPhone}`;
    const fpKey = `c:${clientId}`;
    const preview = buildClientPayload(userRow, clientId, currentUser.uid);
    clientCandidates.push({
      collectionName: 'clients',
      docId: clientId,
      fpKey,
      fingerprint: preview.fingerprint,
      markToken: cleanPhone,
      markKind: 'client',
      allowUpgradeIfExists: false,
      buildCreate: (ownerUid, existingCreatedAt) =>
        buildClientPayload(userRow, clientId, ownerUid, existingCreatedAt).data,
      buildUpdate: () => buildClientPayload(userRow, clientId, currentUser.uid).updateData,
    });
  }

  // 2. Differential Orders: Packages + Child Researches + Standalone Singles (newest first, synced !== true ONLY)
  const orderCandidates: PendingWriteItem[] = [];
  const allOrderBuildersByDocId = new Map<string, PendingWriteItem>();

  const sortedPackages = [...params.packages].sort(
    (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0)
  );
  for (const pkg of sortedPackages) {
    const orderId = `pkg_ref_${safeDocIdToken(pkg.packageCode, `pkg_${pkg.id}`)}`;
    const fpKey = `o:${orderId}`;
    const existingCloudMeta = existingOrdersMap.get(orderId);
    const preview = buildPackageOrderPayload(pkg, orderId, currentUser.uid);

    const pkgWriteItem: PendingWriteItem = {
      collectionName: 'orders',
      docId: orderId,
      fpKey,
      fingerprint: preview.fingerprint,
      markToken: pkg.packageCode,
      markKind: 'package',
      allowUpgradeIfExists: pkg.status === 'COMPLETED',
      hasNewReceiptUrl: Boolean(sanitizeOptionalCloudUrl(pkg.receiptUrl)),
      buildCreate: (ownerUid, existingCreatedAt, existingData) => {
        const allChildrenCompleted =
          Array.isArray(pkg.researches) &&
          pkg.researches.length > 0 &&
          pkg.researches.every((r) => r.status === 'COMPLETED');
        const preservedStatus = resolveProtectedOrderStatus(
          pkg.status,
          allChildrenCompleted,
          existingData
        );
        return buildPackageOrderPayload(
          {
            ...pkg,
            status: preservedStatus,
            receiptUrl:
              sanitizeOptionalCloudUrl(pkg.receiptUrl) ||
              (typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : null),
          },
          orderId,
          ownerUid,
          existingCreatedAt
        ).data;
      },
      buildUpdate: () => buildPackageOrderPayload(pkg, orderId, currentUser.uid).updateData,
    };
    allOrderBuildersByDocId.set(orderId, pkgWriteItem);

    if (pkg.synced === true && !params.forceFull) {
      skippedUnchanged += 1;
    } else if (!params.forceFull && fpCache[fpKey] === preview.fingerprint) {
      syncedPackageCodes.push(pkg.packageCode);
      skippedUnchanged += 1;
    } else if (
      !params.forceFull &&
      existingCloudMeta?.existsInCloud &&
      (existingCloudMeta.status === 'COMPLETED' || pkg.status !== 'COMPLETED')
    ) {
      fpCache[fpKey] = preview.fingerprint;
      syncedPackageCodes.push(pkg.packageCode);
      alreadyExistingMarked += 1;
    } else {
      orderCandidates.push(pkgWriteItem);
    }

    for (const child of pkg.researches || []) {
      const childOrderId = safeOrderIdForRef(child.referenceCode, `req_${child.id}`);
      const childFpKey = `o:${childOrderId}`;
      const childCloudMeta = existingOrdersMap.get(childOrderId);
      const enrichedChild: ResearchRequestItem = {
        ...child,
        ownerPhone: child.ownerPhone || pkg.ownerPhone,
        trackLabel: child.trackLabel || pkg.trackLabel,
        teamName: child.teamName ?? pkg.teamName ?? null,
        supervisorName: child.supervisorName ?? pkg.supervisorName ?? null,
        receiptUrl: child.receiptUrl || pkg.receiptUrl || null,
      };
      const hasPaper = existingPaperRefs.has(child.referenceCode) || child.hasPdfAvailable === true;
      const childPreview = buildSingleOrderPayload(
        enrichedChild,
        childOrderId,
        currentUser.uid,
        undefined,
        pkg.packageCode,
        hasPaper
      );

      const childWriteItem: PendingWriteItem = {
        collectionName: 'orders',
        docId: childOrderId,
        fpKey: childFpKey,
        fingerprint: childPreview.fingerprint,
        markToken: child.referenceCode,
        markKind: 'request',
        allowUpgradeIfExists: child.status === 'COMPLETED',
        hasNewReceiptUrl: Boolean(sanitizeOptionalCloudUrl(enrichedChild.receiptUrl)),
        hasNewPdfUrl: Boolean(sanitizeOptionalCloudUrl(enrichedChild.pdfUrl)),
        buildCreate: (ownerUid, existingCreatedAt, existingData) => {
          const nextPdfUrl =
            sanitizeOptionalCloudUrl(enrichedChild.pdfUrl) ||
            (typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : null);
          const preservedStatus = resolveProtectedOrderStatus(
            enrichedChild.status,
            hasPaper || Boolean(nextPdfUrl),
            existingData
          );
          return buildSingleOrderPayload(
            {
              ...enrichedChild,
              status: preservedStatus,
              receiptUrl:
                sanitizeOptionalCloudUrl(enrichedChild.receiptUrl) ||
                (typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : null),
              pdfUrl: nextPdfUrl,
            },
            childOrderId,
            ownerUid,
            existingCreatedAt,
            pkg.packageCode,
            hasPaper || Boolean(existingData?.hasResearchPaper) || Boolean(nextPdfUrl)
          ).data;
        },
        buildUpdate: () =>
          buildSingleOrderPayload(
            enrichedChild,
            childOrderId,
            currentUser.uid,
            undefined,
            pkg.packageCode,
            hasPaper
          ).updateData,
      };
      allOrderBuildersByDocId.set(childOrderId, childWriteItem);

      if (child.synced === true && !params.forceFull) {
        skippedUnchanged += 1;
        continue;
      }
      if (!params.forceFull && fpCache[childFpKey] === childPreview.fingerprint) {
        syncedRequestRefs.push(child.referenceCode);
        skippedUnchanged += 1;
        continue;
      }
      if (
        !params.forceFull &&
        childCloudMeta?.existsInCloud &&
        (childCloudMeta.status === 'COMPLETED' || child.status !== 'COMPLETED')
      ) {
        fpCache[childFpKey] = childPreview.fingerprint;
        syncedRequestRefs.push(child.referenceCode);
        alreadyExistingMarked += 1;
        continue;
      }
      orderCandidates.push(childWriteItem);
    }
  }

  const sortedRequests = [...params.requests].sort(
    (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0)
  );
  for (const reqItem of sortedRequests) {
    const orderId = safeOrderIdForRef(reqItem.referenceCode, `req_${reqItem.id}`);
    const fpKey = `o:${orderId}`;
    const existingCloudMeta = existingOrdersMap.get(orderId);
    const hasPaper = existingPaperRefs.has(reqItem.referenceCode) || reqItem.hasPdfAvailable === true;
    const preview = buildSingleOrderPayload(
      reqItem,
      orderId,
      currentUser.uid,
      undefined,
      null,
      hasPaper
    );

    const singleWriteItem: PendingWriteItem = {
      collectionName: 'orders',
      docId: orderId,
      fpKey,
      fingerprint: preview.fingerprint,
      markToken: reqItem.referenceCode,
      markKind: 'request',
      allowUpgradeIfExists: reqItem.status === 'COMPLETED',
      hasNewReceiptUrl: Boolean(sanitizeOptionalCloudUrl(reqItem.receiptUrl)),
      hasNewPdfUrl: Boolean(sanitizeOptionalCloudUrl(reqItem.pdfUrl)),
      buildCreate: (ownerUid, existingCreatedAt, existingData) => {
        const nextPdfUrl =
          sanitizeOptionalCloudUrl(reqItem.pdfUrl) ||
          (typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : null);
        const preservedStatus = resolveProtectedOrderStatus(
          reqItem.status,
          hasPaper || Boolean(nextPdfUrl),
          existingData
        );
        return buildSingleOrderPayload(
          {
            ...reqItem,
            status: preservedStatus,
            receiptUrl:
              sanitizeOptionalCloudUrl(reqItem.receiptUrl) ||
              (typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : null),
            pdfUrl: nextPdfUrl,
          },
          orderId,
          ownerUid,
          existingCreatedAt,
          null,
          hasPaper || Boolean(existingData?.hasResearchPaper) || Boolean(nextPdfUrl)
        ).data;
      },
      buildUpdate: () =>
        buildSingleOrderPayload(
          reqItem,
          orderId,
          currentUser.uid,
          undefined,
          null,
          hasPaper
        ).updateData,
    };
    allOrderBuildersByDocId.set(orderId, singleWriteItem);

    if (reqItem.synced === true && !params.forceFull) {
      skippedUnchanged += 1;
      continue;
    }
    if (!params.forceFull && fpCache[fpKey] === preview.fingerprint) {
      syncedRequestRefs.push(reqItem.referenceCode);
      skippedUnchanged += 1;
      continue;
    }
    if (
      !params.forceFull &&
      existingCloudMeta?.existsInCloud &&
      (existingCloudMeta.status === 'COMPLETED' || reqItem.status !== 'COMPLETED')
    ) {
      fpCache[fpKey] = preview.fingerprint;
      syncedRequestRefs.push(reqItem.referenceCode);
      alreadyExistingMarked += 1;
      continue;
    }

    orderCandidates.push(singleWriteItem);
  }

  const sortedPptxOrders = [...(params.pptxOrders || [])].sort(
    (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0)
  );
  for (const pptxItem of sortedPptxOrders) {
    const orderId = `pptx_ref_${safeDocIdToken(pptxItem.pptxCode, `pptx_${pptxItem.id}`)}`;
    const fpKey = `o:${orderId}`;
    const existingCloudMeta = existingOrdersMap.get(orderId);
    const preview = buildPptxOrderPayload(pptxItem, orderId, currentUser.uid);

    const pptxWriteItem: PendingWriteItem = {
      collectionName: 'orders',
      docId: orderId,
      fpKey,
      fingerprint: preview.fingerprint,
      markToken: pptxItem.pptxCode,
      markKind: 'pptx',
      allowUpgradeIfExists: pptxItem.status === 'COMPLETED',
      hasNewReceiptUrl: Boolean(sanitizeOptionalCloudUrl(pptxItem.receiptUrl)),
      hasNewPptxUrl: Boolean(sanitizeOptionalCloudUrl(pptxItem.pptxUrl)),
      buildCreate: (ownerUid, existingCreatedAt, existingData) => {
        const nextPptxUrl =
          sanitizeOptionalCloudUrl(pptxItem.pptxUrl) ||
          (typeof existingData?.pptxUrl === 'string' ? existingData.pptxUrl : null);
        const preservedStatus = resolveProtectedOrderStatus(
          pptxItem.status,
          Boolean(nextPptxUrl),
          existingData
        );
        return buildPptxOrderPayload(
          {
            ...pptxItem,
            status: preservedStatus,
            receiptUrl:
              sanitizeOptionalCloudUrl(pptxItem.receiptUrl) ||
              (typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : null),
            pptxUrl: nextPptxUrl,
          },
          orderId,
          ownerUid,
          existingCreatedAt
        ).data;
      },
      buildUpdate: () => buildPptxOrderPayload(pptxItem, orderId, currentUser.uid).updateData,
    };
    allOrderBuildersByDocId.set(orderId, pptxWriteItem);

    if (pptxItem.synced === true && !params.forceFull) {
      skippedUnchanged += 1;
      continue;
    }
    if (!params.forceFull && fpCache[fpKey] === preview.fingerprint) {
      syncedPptxRefs.push(pptxItem.pptxCode);
      skippedUnchanged += 1;
      continue;
    }
    if (
      !params.forceFull &&
      existingCloudMeta?.existsInCloud &&
      (existingCloudMeta.status === 'COMPLETED' || pptxItem.status !== 'COMPLETED')
    ) {
      fpCache[fpKey] = preview.fingerprint;
      syncedPptxRefs.push(pptxItem.pptxCode);
      alreadyExistingMarked += 1;
      continue;
    }

    orderCandidates.push(pptxWriteItem);
  }

  const prioritizedOrderCandidates = buildPrioritizedProbeList(orderCandidates);

  // 3. Differential Research Papers (synced !== true ONLY, capped at maxPapers = 25)
  const paperCandidates: PendingWriteItem[] = [];
  const paperBuildersByDocId = new Map<string, AdminCloudPaperBundleItem>();
  for (const paperItem of params.papers || []) {
    if (!paperItem?.referenceCode || !paperItem?.paper) continue;
    const orderId = safeOrderIdForRef(paperItem.referenceCode, paperItem.referenceCode);
    paperBuildersByDocId.set(orderId, paperItem);
    if (paperItem.synced === true && !params.forceFull) {
      skippedUnchanged += 1;
      continue;
    }
    const fpKey = `rp:${orderId}`;
    const preview = buildResearchPaperPayload(paperItem, orderId, currentUser.uid);
    if (!params.forceFull && fpCache[fpKey] === preview.fingerprint) {
      syncedPaperRefs.push(paperItem.referenceCode);
      skippedUnchanged += 1;
      continue;
    }
    if (!params.forceFull && existingPapersMap.has(orderId)) {
      fpCache[fpKey] = preview.fingerprint;
      syncedPaperRefs.push(paperItem.referenceCode);
      alreadyExistingMarked += 1;
      continue;
    }
    paperCandidates.push({
      collectionName: 'researchPapers',
      docId: orderId,
      fpKey,
      fingerprint: preview.fingerprint,
      markToken: paperItem.referenceCode,
      markKind: 'paper',
      allowUpgradeIfExists: false,
      buildCreate: (ownerUid, existingCreatedAt) =>
        buildResearchPaperPayload(paperItem, orderId, ownerUid, existingCreatedAt).data,
      buildUpdate: () =>
        buildResearchPaperPayload(paperItem, orderId, currentUser.uid).updateData,
    });
  }

  const paperBatch = paperCandidates.slice(0, maxPapers);
  const remainingUnsyncedPapers = Math.max(0, paperCandidates.length - paperBatch.length);

  // 4. Promo Stats (tiny <= 10 docs)
  const promoCandidates: PendingWriteItem[] = [];
  for (const stat of params.promoStats || []) {
    const cleanCode = stat.code.trim().toUpperCase().slice(0, 32);
    if (!/^[A-Z0-9_-]{2,32}$/.test(cleanCode)) continue;
    const fpKey = `p:${cleanCode}`;
    const completedCount = Math.max(0, Number(stat.completedCount) || 0);
    const inProgressCount = Math.max(0, Number(stat.inProgressCount) || 0);
    const rejectedCount = Math.max(0, Number(stat.rejectedCount) || 0);
    const totalDiscountEgp = Math.max(0, Number(stat.totalDiscountEgp) || 0);
    const totalRevenueEgp = Math.max(0, Number(stat.totalRevenueEgp) || 0);
    const fingerprint = JSON.stringify([
      completedCount,
      inProgressCount,
      rejectedCount,
      totalDiscountEgp,
      totalRevenueEgp,
    ]);
    if (!params.forceFull && fpCache[fpKey] === fingerprint) {
      skippedUnchanged += 1;
      continue;
    }
    promoCandidates.push({
      collectionName: 'promoStats',
      docId: cleanCode,
      fpKey,
      fingerprint,
      markToken: cleanCode,
      markKind: 'promo',
      allowUpgradeIfExists: true,
      buildCreate: (_ownerUid, existingCreatedAt) => ({
        code: cleanCode,
        completedCount,
        inProgressCount,
        rejectedCount,
        totalDiscountEgp,
        totalRevenueEgp,
        createdAt: existingCreatedAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
      buildUpdate: () => ({
        completedCount,
        inProgressCount,
        rejectedCount,
        totalDiscountEgp,
        totalRevenueEgp,
        updatedAt: serverTimestamp(),
      }),
    });
  }

  if (
    clientCandidates.length === 0 &&
    prioritizedOrderCandidates.length === 0 &&
    paperBatch.length === 0 &&
    promoCandidates.length === 0
  ) {
    saveFingerprintCache(fpCache);
    return {
      syncedClients: 0,
      syncedOrders: 0,
      syncedPapers: 0,
      syncedPromoStats: 0,
      skippedUnchanged,
      alreadyExistingMarked,
      remainingUnsyncedClients: 0,
      remainingUnsyncedOrders: 0,
      remainingUnsyncedPapers,
      syncedClientPhones,
      syncedPackageCodes,
      syncedRequestRefs,
      syncedPptxRefs,
      syncedPaperRefs,
    };
  }

  let syncedClients = 0;
  let syncedOrders = 0;
  let syncedPapers = 0;
  let syncedPromoStats = 0;

  interface PreparedChunkWrite {
    item: PendingWriteItem;
    existsInCloud: boolean;
    existingSnapData: Record<string, unknown> | null;
  }

  const isValidFirestoreDocId = (val: unknown): val is string =>
    typeof val === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(val);

  const isValidFirestoreTimestamp = (val: unknown): boolean =>
    Boolean(
      val &&
        (val instanceof Date ||
          typeof (val as { toMillis?: unknown })?.toMillis === 'function')
    );

  const hasValidExistingUpdateMeta = (
    item: PendingWriteItem,
    existingSnapData: Record<string, unknown> | null
  ): boolean => {
    if (!existingSnapData) return false;
    if (!isValidFirestoreTimestamp(existingSnapData.createdAt)) return false;
    if (item.collectionName === 'orders') {
      return (
        existingSnapData.orderId === item.docId &&
        isValidFirestoreDocId(existingSnapData.ownerUid)
      );
    }
    if (item.collectionName === 'promoStats') {
      return existingSnapData.code === item.docId;
    }
    return false;
  };

  const commitPreparedEntries = async (
    entries: PreparedChunkWrite[]
  ): Promise<void> => {
    if (entries.length === 0) return;

    const batch = writeBatch(db);
    for (const entry of entries) {
      const { item, existsInCloud, existingSnapData } = entry;
      const ref = doc(db, item.collectionName, item.docId);
      if (existsInCloud) {
        const ownerUid = isValidFirestoreDocId(existingSnapData?.ownerUid)
          ? existingSnapData.ownerUid
          : currentUser.uid;
        // Use full schema-clean setDoc (never partial updateDoc) so any legacy/null fields on old docs are scrubbed to pass hasOnly()
        batch.set(ref, item.buildCreate(ownerUid, existingSnapData?.createdAt, existingSnapData));
      } else {
        batch.set(ref, item.buildCreate(currentUser.uid));
      }
    }

    try {
      await batch.commit();
      notifyCloudReadSuccess();
      for (const { item } of entries) {
        fpCache[item.fpKey] = item.fingerprint;
        markLocalToken(item.markKind, item.markToken);
        if (item.collectionName === 'clients') syncedClients += 1;
        else if (item.collectionName === 'orders') syncedOrders += 1;
        else if (item.collectionName === 'researchPapers') syncedPapers += 1;
        else syncedPromoStats += 1;
      }
      saveFingerprintCache(fpCache);
    } catch (error) {
      if (isFirestoreQuotaError(error)) {
        throwCloudOperationError(
          error,
          OperationType.WRITE,
          `${entries[0].item.collectionName}/${entries[0].item.docId}`
        );
      }
      if (entries.length > 1) {
        const mid = Math.floor(entries.length / 2);
        await commitPreparedEntries(entries.slice(0, mid));
        await commitPreparedEntries(entries.slice(mid));
        return;
      }
      const { item: single, existsInCloud, existingSnapData } = entries[0];
      const ref = doc(db, single.collectionName, single.docId);
      try {
        if (existsInCloud) {
          const ownerUid = isValidFirestoreDocId(existingSnapData?.ownerUid)
            ? existingSnapData.ownerUid
            : currentUser.uid;
          await setDoc(ref, single.buildCreate(ownerUid, existingSnapData?.createdAt, existingSnapData));
        } else {
          await setDoc(ref, single.buildCreate(currentUser.uid));
        }
        notifyCloudReadSuccess();
        fpCache[single.fpKey] = single.fingerprint;
        markLocalToken(single.markKind, single.markToken);
        if (single.collectionName === 'clients') syncedClients += 1;
        else if (single.collectionName === 'orders') syncedOrders += 1;
        else if (single.collectionName === 'researchPapers') syncedPapers += 1;
        else syncedPromoStats += 1;
        saveFingerprintCache(fpCache);
      } catch (retryError) {
        if (isFirestoreQuotaError(retryError)) {
          throwCloudOperationError(
            retryError,
            OperationType.WRITE,
            `${single.collectionName}/${single.docId}`
          );
        }
        const retryMsg =
          retryError instanceof Error ? retryError.message : String(retryError ?? '');
        if (existsInCloud && retryMsg.toLowerCase().includes('permission')) {
          console.warn(
            `[CloudSync] Skipping update of legacy cloud document ${single.collectionName}/${single.docId}; already stored in Firestore.`
          );
          fpCache[single.fpKey] = single.fingerprint;
          markLocalToken(single.markKind, single.markToken);
          alreadyExistingMarked += 1;
          saveFingerprintCache(fpCache);
          return;
        }
        throwCloudOperationError(
          retryError,
          OperationType.WRITE,
          `${single.collectionName}/${single.docId}`
        );
      }
    }
  };

  const probeAndPrepareCandidates = async (
    candidates: PendingWriteItem[],
    maxWrites: number,
    maxProbes: number,
    mustKeepAll = false
  ): Promise<{
    prepared: PreparedChunkWrite[];
    resolvedCount: number;
  }> => {
    const prepared: PreparedChunkWrite[] = [];
    let resolvedCount = 0;
    const probeLimit = mustKeepAll
      ? candidates.length
      : Math.min(candidates.length, Math.max(maxWrites, maxProbes));

    const PROBE_CHUNK = 25;
    for (let offset = 0; offset < probeLimit; offset += PROBE_CHUNK) {
      if (!mustKeepAll && prepared.length >= maxWrites) break;
      const slice = candidates.slice(offset, Math.min(offset + PROBE_CHUNK, probeLimit));

      const snaps = await Promise.all(
        slice.map(async (item) => {
          const ref = doc(db, item.collectionName, item.docId);
          try {
            const snap = await getDoc(ref);
            return { item, snap };
          } catch (error) {
            throwCloudOperationError(
              error,
              OperationType.GET,
              `${item.collectionName}/${item.docId}`
            );
          }
        })
      );
      notifyCloudReadSuccess();

      for (const { item, snap } of snaps) {
        if (!mustKeepAll && prepared.length >= maxWrites) {
          break;
        }
        resolvedCount += 1;
        let existingSnapData: Record<string, unknown> | null = null;
        let existsInCloud = false;
        if (snap.exists()) {
          existsInCloud = true;
          existingSnapData = snap.data() as Record<string, unknown>;
        }

        if (existsInCloud) {
          const isCloudCompleted = isCloudRecordCompleted(existingSnapData);
          const needsReceiptUpgrade =
            Boolean(item.hasNewReceiptUrl) &&
            !(typeof existingSnapData?.receiptUrl === 'string' && existingSnapData.receiptUrl.trim());
          const needsPdfUpgrade =
            Boolean(item.hasNewPdfUrl) &&
            !(typeof existingSnapData?.pdfUrl === 'string' && existingSnapData.pdfUrl.trim());
          const needsPptxUpgrade =
            Boolean(item.hasNewPptxUrl) &&
            !(typeof existingSnapData?.pptxUrl === 'string' && existingSnapData.pptxUrl.trim());
          // NEVER downgrade COMPLETED in Firestore; only upgrade non-COMPLETED -> COMPLETED or fill missing Storage URLs while keeping COMPLETED intact
          const canUpgrade =
            item.collectionName !== 'clients' &&
            item.collectionName !== 'researchPapers' &&
            hasValidExistingUpdateMeta(item, existingSnapData) &&
            ((Boolean(item.allowUpgradeIfExists) && !isCloudCompleted) ||
              needsReceiptUpgrade ||
              needsPdfUpgrade ||
              needsPptxUpgrade);

          if (!canUpgrade) {
            fpCache[item.fpKey] = item.fingerprint;
            markLocalToken(item.markKind, item.markToken);
            alreadyExistingMarked += 1;
            continue;
          }
        }

        prepared.push({
          item,
          existsInCloud,
          existingSnapData,
        });
      }
    }

    return { prepared, resolvedCount };
  };

  const buildFallbackParentOrderFromPaper = (
    paperItem: AdminCloudPaperBundleItem,
    orderId: string
  ): PendingWriteItem => {
    const nowIso = new Date().toISOString();
    const fallbackPdfUrl =
      sanitizeOptionalCloudUrl(
        (paperItem as AdminCloudPaperBundleItem & { pdfUrl?: string | null }).pdfUrl
      ) || null;
    const fallbackReq: ResearchRequestItem = {
      id: Math.max(1, Math.round(Number((paperItem as { id?: number }).id) || Date.now() % 100000000)),
      referenceCode: safeSlice(paperItem.referenceCode, 3, 40, orderId),
      userId: 1,
      studentName: 'طالب',
      ownerPhone: '00000000',
      schoolName: 'غير محدد',
      educationalAdmin: 'غير محددة',
      subject: safeSlice(paperItem.subject, 2, 160, 'مادة دراسية'),
      researchTitle: safeSlice(paperItem.researchTitle, 2, 300, 'بحث أكاديمي'),
      mainResearchQuestion: paperItem.mainResearchQuestion ?? null,
      teamName: paperItem.teamName ?? null,
      supervisorName: paperItem.supervisorName ?? null,
      participationMode:
        Array.isArray(paperItem.participants) && paperItem.participants.length > 1
          ? 'GROUP'
          : 'INDIVIDUAL',
      questions: Array.isArray(paperItem.questions) ? paperItem.questions : [],
      participants: Array.isArray(paperItem.participants) ? paperItem.participants : [],
      paymentMethod: 'VODAFONE_CASH',
      paymentAmountEgp: 0,
      proofOriginalName: 'cloud-synced.jpg',
      proofMimeType: 'image/jpeg',
      status: 'COMPLETED',
      rejectionReason: null,
      generationError: null,
      wordCount: Math.max(0, Number(paperItem.wordCount) || 0),
      pageCount: Math.max(0, Number(paperItem.pageCount) || 0),
      pdfUrl: fallbackPdfUrl,
      hasPdfAvailable: true,
      approvedAt: nowIso,
      completedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const preview = buildSingleOrderPayload(
      fallbackReq,
      orderId,
      currentUser.uid,
      undefined,
      paperItem.packageCode ?? null,
      true
    );
    return {
      collectionName: 'orders',
      docId: orderId,
      fpKey: `o:${orderId}`,
      fingerprint: preview.fingerprint,
      markToken: fallbackReq.referenceCode,
      markKind: 'request',
      allowUpgradeIfExists: true,
      hasNewPdfUrl: Boolean(fallbackReq.pdfUrl),
      buildCreate: (ownerUid, existingCreatedAt, existingData) => {
        const nextPdfUrl =
          sanitizeOptionalCloudUrl(fallbackReq.pdfUrl) ||
          (typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : null);
        return buildSingleOrderPayload(
          {
            ...fallbackReq,
            status: 'COMPLETED',
            receiptUrl:
              typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : null,
            pdfUrl: nextPdfUrl,
          },
          orderId,
          ownerUid,
          existingCreatedAt,
          paperItem.packageCode ?? null,
          true
        ).data;
      },
      buildUpdate: () =>
        buildSingleOrderPayload(
          fallbackReq,
          orderId,
          currentUser.uid,
          undefined,
          paperItem.packageCode ?? null,
          true
        ).updateData,
    };
  };

  // Probe clients & orders (newest first, then oldest unsynced) so each manual sync discovers and uploads truly missing records
  const [clientProbeResult, orderProbeResult, paperProbeResult, promoProbeResult] =
    await Promise.all([
      probeAndPrepareCandidates(clientCandidates, maxClients, maxClientChecks),
      probeAndPrepareCandidates(prioritizedOrderCandidates, maxOrders, maxOrderChecks),
      probeAndPrepareCandidates(paperBatch, maxPapers, maxPapers, true),
      probeAndPrepareCandidates(promoCandidates, promoCandidates.length, promoCandidates.length, true),
    ]);

  const queuedOrderDocIds = new Set<string>(
    orderProbeResult.prepared.map((entry) => entry.item.docId)
  );
  const missingParentOrderItems: PendingWriteItem[] = [];
  for (const paperEntry of paperProbeResult.prepared) {
    if (
      !paperEntry.existsInCloud &&
      !queuedOrderDocIds.has(paperEntry.item.docId) &&
      !existingOrdersMap.has(paperEntry.item.docId)
    ) {
      let parentOrderWrite = allOrderBuildersByDocId.get(paperEntry.item.docId);
      if (!parentOrderWrite) {
        const rawPaper = paperBuildersByDocId.get(paperEntry.item.docId);
        if (rawPaper) {
          parentOrderWrite = buildFallbackParentOrderFromPaper(rawPaper, paperEntry.item.docId);
        }
      }
      if (parentOrderWrite) {
        missingParentOrderItems.push(parentOrderWrite);
        queuedOrderDocIds.add(paperEntry.item.docId);
      }
    }
  }
  const parentOrderProbeResult =
    missingParentOrderItems.length > 0
      ? await probeAndPrepareCandidates(
          missingParentOrderItems,
          missingParentOrderItems.length,
          missingParentOrderItems.length,
          true
        )
      : { prepared: [], resolvedCount: 0 };

  const corePrepared: PreparedChunkWrite[] = [
    ...clientProbeResult.prepared,
    ...orderProbeResult.prepared,
    ...parentOrderProbeResult.prepared,
    ...promoProbeResult.prepared,
  ];

  // Confirm every new researchPaper has its parent /orders/{orderId} either already in Firestore or queued in corePrepared
  const confirmedExistingOrderIds = new Set<string>();
  for (const [docId, meta] of existingOrdersMap.entries()) {
    if (meta.existsInCloud) confirmedExistingOrderIds.add(docId);
  }
  for (const entry of corePrepared) {
    if (entry.item.collectionName === 'orders') {
      confirmedExistingOrderIds.add(entry.item.docId);
    }
  }
  const missingOrderChecks = paperProbeResult.prepared.filter(
    (p) => !p.existsInCloud && !confirmedExistingOrderIds.has(p.item.docId)
  );
  if (missingOrderChecks.length > 0) {
    await Promise.all(
      missingOrderChecks.map(async (p) => {
        try {
          const snap = await getDoc(doc(db, 'orders', p.item.docId));
          if (snap.exists()) {
            confirmedExistingOrderIds.add(p.item.docId);
          } else {
            const rawPaper = paperBuildersByDocId.get(p.item.docId);
            const fallback =
              allOrderBuildersByDocId.get(p.item.docId) ||
              (rawPaper ? buildFallbackParentOrderFromPaper(rawPaper, p.item.docId) : null);
            if (fallback) {
              corePrepared.push({
                item: fallback,
                existsInCloud: false,
                existingSnapData: null,
              });
              confirmedExistingOrderIds.add(p.item.docId);
            }
          }
        } catch {
          // Ignore probe errors; unconfirmed new papers will be skipped below
        }
      })
    );
  }

  const paperPrepared: PreparedChunkWrite[] = paperProbeResult.prepared.filter(
    (p) => p.existsInCloud || confirmedExistingOrderIds.has(p.item.docId)
  );

  if (corePrepared.length === 0 && paperPrepared.length === 0) {
    saveFingerprintCache(fpCache);
  } else {
    // Commit clients & orders BEFORE researchPapers so parent /orders/{orderId} exists
    for (let i = 0; i < corePrepared.length; i += 50) {
      await commitPreparedEntries(corePrepared.slice(i, i + 50));
    }
    for (let i = 0; i < paperPrepared.length; i += 50) {
      await commitPreparedEntries(paperPrepared.slice(i, i + 50));
    }
  }

  const remainingUnsyncedClients = Math.max(
    0,
    clientCandidates.length - clientProbeResult.resolvedCount
  );
  const remainingUnsyncedOrders = Math.max(
    0,
    prioritizedOrderCandidates.length - orderProbeResult.resolvedCount
  );

  return {
    syncedClients,
    syncedOrders,
    syncedPapers,
    syncedPromoStats,
    skippedUnchanged,
    alreadyExistingMarked,
    remainingUnsyncedClients,
    remainingUnsyncedOrders,
    remainingUnsyncedPapers,
    syncedClientPhones,
    syncedPackageCodes,
    syncedRequestRefs,
    syncedPptxRefs,
    syncedPaperRefs,
  };
}

export async function fetchCloudAdminCounters(options?: {
  allowBypassQuotaCache?: boolean;
}): Promise<CloudAdminCounters> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const ordersCol = collection(db, 'orders');

  try {
    const [
      clientsSnap,
      ordersSnap,
      singleSnap,
      packageSnap,
      pptxSnap,
      pendingSnap,
      generatingSnap,
      completedSnap,
      rejectedSnap,
      failedSnap,
      papersSnap,
    ] = await Promise.all([
      getCountFromServer(collection(db, 'clients')),
      getCountFromServer(ordersCol),
      getCountFromServer(query(ordersCol, where('orderKind', '==', 'SINGLE'))),
      getCountFromServer(query(ordersCol, where('orderKind', '==', 'PACKAGE'))),
      getCountFromServer(query(ordersCol, where('orderKind', '==', 'PPTX'))),
      getCountFromServer(query(ordersCol, where('status', '==', 'PENDING_PAYMENT_REVIEW'))),
      getCountFromServer(query(ordersCol, where('status', '==', 'GENERATING'))),
      getCountFromServer(query(ordersCol, where('status', '==', 'COMPLETED'))),
      getCountFromServer(query(ordersCol, where('status', '==', 'REJECTED'))),
      getCountFromServer(query(ordersCol, where('status', '==', 'FAILED'))),
      getCountFromServer(collection(db, 'researchPapers')),
    ]);

    notifyCloudReadSuccess();

    return {
      clientsCount: clientsSnap.data().count,
      totalOrdersCount: ordersSnap.data().count,
      singleSubjectCount: singleSnap.data().count,
      package4Count: packageSnap.data().count,
      pptxCount: pptxSnap.data().count,
      pendingCount: pendingSnap.data().count,
      generatingCount: generatingSnap.data().count,
      completedCount: completedSnap.data().count,
      rejectedCount: rejectedSnap.data().count,
      failedCount: failedSnap.data().count,
      papersCount: papersSnap.data().count,
    };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'orders');
  }
}

export async function fetchCloudCollectionCounts(options?: {
  allowBypassQuotaCache?: boolean;
}): Promise<{
  clientsCount: number;
  ordersCount: number;
  papersCount: number;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  try {
    const [clientsSnap, ordersSnap, papersSnap] = await Promise.all([
      getCountFromServer(collection(db, 'clients')),
      getCountFromServer(collection(db, 'orders')),
      getCountFromServer(collection(db, 'researchPapers')),
    ]);
    notifyCloudReadSuccess();
    return {
      clientsCount: clientsSnap.data().count,
      ordersCount: ordersSnap.data().count,
      papersCount: papersSnap.data().count,
    };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'clients');
  }
}

export async function syncSingleClientRecordToCloud(
  userRow: AdminRegisteredUser
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;

  const cleanPhone = sanitizePhone(userRow.phone);
  if (cleanPhone === '00000000') return false;
  const clientId = `client_p_${cleanPhone}`;
  const path = `clients/${clientId}`;

  try {
    const ref = doc(db, 'clients', clientId);
    const snap = await getDoc(ref);
    const existingData = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    const ownerUid =
      typeof existingData?.ownerUid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.ownerUid)
        ? existingData.ownerUid
        : currentUser.uid;
    const payload = buildClientPayload(userRow, clientId, ownerUid, existingData?.createdAt).data;
    await setDoc(ref, payload);
    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
      return false;
    }
    throwCloudOperationError(error, OperationType.WRITE, path);
  }
}

export async function syncSingleOrderRecordToCloud(
  params:
    | {
        kind: 'SINGLE';
        item: ResearchRequestItem;
        packageCode?: string | null;
        hasResearchPaper?: boolean;
        receiptUrl?: string | null;
        pdfUrl?: string | null;
      }
    | {
        kind: 'PACKAGE';
        item: ResearchPackageItem;
        receiptUrl?: string | null;
      }
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;

  const orderId =
    params.kind === 'PACKAGE'
      ? `pkg_ref_${safeDocIdToken(params.item.packageCode, `pkg_${params.item.id}`)}`
      : safeOrderIdForRef(params.item.referenceCode, `req_${params.item.id}`);
  const path = `orders/${orderId}`;

  try {
    const ref = doc(db, 'orders', orderId);
    const snap = await getDoc(ref);
    const existingData = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    const ownerUid =
      typeof existingData?.ownerUid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.ownerUid)
        ? existingData.ownerUid
        : currentUser.uid;

    const existingReceipt =
      typeof existingData?.receiptUrl === 'string' ? existingData.receiptUrl : undefined;
    const existingPdf =
      typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : undefined;

    if (params.kind === 'PACKAGE') {
      const allChildrenCompleted =
        Array.isArray(params.item.researches) &&
        params.item.researches.length > 0 &&
        params.item.researches.every((r) => r.status === 'COMPLETED');
      const protectedPkgStatus = resolveProtectedOrderStatus(
        params.item.status,
        allChildrenCompleted,
        existingData
      );
      const mergedPkg: ResearchPackageItem = {
        ...params.item,
        status: protectedPkgStatus,
        receiptUrl: params.receiptUrl ?? params.item.receiptUrl ?? existingReceipt ?? null,
      };
      const payload = buildPackageOrderPayload(
        mergedPkg,
        orderId,
        ownerUid,
        existingData?.createdAt
      ).data;
      await setDoc(ref, payload);
    } else {
      const resolvedPdfUrl = params.pdfUrl ?? params.item.pdfUrl ?? existingPdf ?? null;
      const hasCompletedResearchArtifact = Boolean(
        params.hasResearchPaper ||
          params.item.hasPdfAvailable === true ||
          sanitizeOptionalCloudUrl(resolvedPdfUrl) ||
          sanitizeOptionalCloudUrl(params.item.pptxUrl)
      );
      const protectedReqStatus = resolveProtectedOrderStatus(
        params.item.status,
        hasCompletedResearchArtifact,
        existingData
      );
      const mergedReq: ResearchRequestItem = {
        ...params.item,
        status: protectedReqStatus,
        receiptUrl: params.receiptUrl ?? params.item.receiptUrl ?? existingReceipt ?? null,
        pdfUrl: resolvedPdfUrl,
      };
      const payload = buildSingleOrderPayload(
        mergedReq,
        orderId,
        ownerUid,
        existingData?.createdAt,
        params.packageCode ?? null,
        hasCompletedResearchArtifact || Boolean(existingData?.hasResearchPaper)
      ).data;
      await setDoc(ref, payload);
    }

    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
      return false;
    }
    throwCloudOperationError(error, OperationType.WRITE, path);
  }
}

export async function syncSinglePaperAndPdfUrlToCloud(
  bundleItem: AdminCloudPaperBundleItem & { pdfUrl?: string | null },
  pdfUrl?: string | null,
  parentOrderContext?: {
    reqItem?: ResearchRequestItem | null;
    packageCode?: string | null;
  }
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;
  if (!bundleItem?.referenceCode || !bundleItem?.paper) return false;

  const orderId = safeOrderIdForRef(bundleItem.referenceCode, bundleItem.referenceCode);
  const path = `researchPapers/${orderId}`;

  try {
    const paperRef = doc(db, 'researchPapers', orderId);
    const orderRef = doc(db, 'orders', orderId);
    const [snap, orderSnap] = await Promise.all([getDoc(paperRef), getDoc(orderRef)]);

    const existingData = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    const ownerUid =
      typeof existingData?.ownerUid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.ownerUid)
        ? existingData.ownerUid
        : currentUser.uid;
    const effectivePdfUrl =
      sanitizeOptionalCloudUrl(pdfUrl) ||
      sanitizeOptionalCloudUrl(bundleItem.pdfUrl) ||
      (typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : '');

    const mergedBundle: AdminCloudPaperBundleItem & { pdfUrl?: string | null } = {
      ...bundleItem,
      pdfUrl: effectivePdfUrl || null,
    };

    const batch = writeBatch(db);
    let hasBatchWrites = false;

    if (orderSnap.exists()) {
      const orderData = orderSnap.data() as Record<string, unknown>;
      const orderOwnerUid =
        typeof orderData?.ownerUid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(orderData.ownerUid)
          ? orderData.ownerUid
          : ownerUid;
      const needsOrderUpgrade =
        orderData.status !== 'COMPLETED' ||
        orderData.hasResearchPaper !== true ||
        Boolean(effectivePdfUrl && orderData.pdfUrl !== effectivePdfUrl);
      if (needsOrderUpgrade) {
        if (parentOrderContext?.reqItem) {
          const orderPayload = buildSingleOrderPayload(
            {
              ...parentOrderContext.reqItem,
              status: 'COMPLETED',
              receiptUrl:
                sanitizeOptionalCloudUrl(parentOrderContext.reqItem.receiptUrl) ||
                (typeof orderData.receiptUrl === 'string' ? orderData.receiptUrl : null),
              pdfUrl:
                effectivePdfUrl ||
                (typeof orderData.pdfUrl === 'string' ? orderData.pdfUrl : null),
            },
            orderId,
            orderOwnerUid,
            orderData.createdAt,
            parentOrderContext.packageCode ?? bundleItem.packageCode ?? null,
            true
          ).data;
          batch.set(orderRef, orderPayload);
          hasBatchWrites = true;
        } else {
          const nextOrderDoc: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(orderData)) {
            if (v !== null && v !== undefined) {
              nextOrderDoc[k] = v;
            }
          }
          nextOrderDoc.orderId = orderData.orderId || orderId;
          nextOrderDoc.ownerUid = orderOwnerUid;
          nextOrderDoc.status = 'COMPLETED';
          nextOrderDoc.hasResearchPaper = true;
          nextOrderDoc.createdAt = orderData.createdAt || serverTimestamp();
          nextOrderDoc.updatedAt = serverTimestamp();
          if (effectivePdfUrl) {
            nextOrderDoc.pdfUrl = effectivePdfUrl;
          }
          batch.set(orderRef, nextOrderDoc);
          hasBatchWrites = true;
        }
      }
    } else {
      // Parent /orders/{orderId} is missing in Firestore: create it in the SAME atomic writeBatch
      // so firestore.rules `existsAfter(/orders/$(orderId))` passes on researchPapers create.
      const nowIso = new Date().toISOString();
      const sourceReq: ResearchRequestItem = parentOrderContext?.reqItem
        ? {
            ...parentOrderContext.reqItem,
            status: 'COMPLETED',
            pdfUrl: effectivePdfUrl || parentOrderContext.reqItem.pdfUrl || null,
            hasPdfAvailable: true,
          }
        : {
            id: Math.max(1, Math.round(Number((bundleItem as { id?: number }).id) || Date.now() % 100000000)),
            referenceCode: safeSlice(bundleItem.referenceCode, 3, 40, orderId),
            userId: 1,
            studentName: 'طالب',
            ownerPhone: '00000000',
            schoolName: 'غير محدد',
            educationalAdmin: 'غير محددة',
            subject: safeSlice(bundleItem.subject, 2, 160, 'مادة دراسية'),
            researchTitle: safeSlice(bundleItem.researchTitle, 2, 300, 'بحث أكاديمي'),
            mainResearchQuestion: bundleItem.mainResearchQuestion ?? null,
            teamName: bundleItem.teamName ?? null,
            supervisorName: bundleItem.supervisorName ?? null,
            participationMode:
              Array.isArray(bundleItem.participants) && bundleItem.participants.length > 1
                ? 'GROUP'
                : 'INDIVIDUAL',
            questions: Array.isArray(bundleItem.questions) ? bundleItem.questions : [],
            participants: Array.isArray(bundleItem.participants) ? bundleItem.participants : [],
            paymentMethod: 'VODAFONE_CASH',
            paymentAmountEgp: 0,
            proofOriginalName: 'cloud-synced.jpg',
            proofMimeType: 'image/jpeg',
            status: 'COMPLETED',
            rejectionReason: null,
            generationError: null,
            wordCount: Math.max(0, Number(bundleItem.wordCount) || 0),
            pageCount: Math.max(0, Number(bundleItem.pageCount) || 0),
            pdfUrl: effectivePdfUrl || null,
            hasPdfAvailable: true,
            approvedAt: nowIso,
            completedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
      const createdOrderPayload = buildSingleOrderPayload(
        sourceReq,
        orderId,
        ownerUid,
        undefined,
        parentOrderContext?.packageCode ?? bundleItem.packageCode ?? null,
        true
      ).data;
      batch.set(orderRef, createdOrderPayload);
      hasBatchWrites = true;
    }

    const existingHasValidMeta = Boolean(
      existingData &&
        existingData.orderId === orderId &&
        typeof existingData.ownerUid === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.ownerUid) &&
        existingData.createdAt &&
        (existingData.createdAt instanceof Date ||
          typeof (existingData.createdAt as { toMillis?: unknown })?.toMillis === 'function')
    );

    const existingWordCount = Number(existingData?.wordCount) || 0;
    const incomingWordCount = Math.max(0, Number(mergedBundle.wordCount) || 0);
    const existingPdfUrl = typeof existingData?.pdfUrl === 'string' ? existingData.pdfUrl : '';
    const needsPaperWrite =
      !snap.exists() ||
      (existingHasValidMeta &&
        ((Boolean(effectivePdfUrl) && existingPdfUrl !== effectivePdfUrl) ||
          existingWordCount !== incomingWordCount));

    if (needsPaperWrite) {
      const payload = buildResearchPaperPayload(
        mergedBundle,
        orderId,
        ownerUid,
        existingData?.createdAt
      ).data;
      batch.set(paperRef, payload);
      hasBatchWrites = true;
    }

    if (hasBatchWrites) {
      await batch.commit();
    }
    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
      return false;
    }
    throwCloudOperationError(error, OperationType.WRITE, path);
  }
}

export async function fetchCloudClientsPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  searchQuery?: string;
  allowBypassQuotaCache?: boolean;
}): Promise<{
  clients: CloudClientRecord[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(CLOUD_PAGE_SIZE, Math.max(1, options?.pageSize ?? CLOUD_PAGE_SIZE));
  const search = (options?.searchQuery || '').trim();

  try {
    if (search) {
      const byId = new Map<string, CloudClientRecord>();
      const digits = search.replace(/[^\d]/g, '');

      if (digits.length >= 8) {
        const directSnap = await getDoc(doc(db, 'clients', `client_p_${digits.slice(0, 15)}`));
        if (directSnap.exists()) {
          const rec = directSnap.data() as CloudClientRecord;
          byId.set(directSnap.id, { ...rec, clientId: rec.clientId || directSnap.id });
        }
        const phoneSnap = await getDocs(
          query(collection(db, 'clients'), where('phone', '==', digits.slice(0, 15)), limit(pageSize))
        );
        for (const d of phoneSnap.docs) {
          const rec = d.data() as CloudClientRecord;
          byId.set(d.id, { ...rec, clientId: rec.clientId || d.id });
        }
      } else {
        if (/^\d+$/.test(search)) {
          const idSnap = await getDocs(
            query(collection(db, 'clients'), where('localUserId', '==', Number(search)), limit(pageSize))
          );
          for (const d of idSnap.docs) {
            const rec = d.data() as CloudClientRecord;
            byId.set(d.id, { ...rec, clientId: rec.clientId || d.id });
          }
        }
        const nameSnap = await getDocs(
          query(
            collection(db, 'clients'),
            where('fullName', '>=', search),
            where('fullName', '<=', `${search}\uf8ff`),
            limit(pageSize)
          )
        );
        for (const d of nameSnap.docs) {
          const rec = d.data() as CloudClientRecord;
          byId.set(d.id, { ...rec, clientId: rec.clientId || d.id });
        }
      }

      notifyCloudReadSuccess();
      return {
        clients: Array.from(byId.values()).slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }

    const querySize = pageSize + 1;
    const q = options?.cursor
      ? query(
          collection(db, 'clients'),
          orderBy('registeredAt', 'desc'),
          startAfter(options.cursor),
          limit(querySize)
        )
      : query(
          collection(db, 'clients'),
          orderBy('registeredAt', 'desc'),
          limit(querySize)
        );
    const snap = await getDocs(q);
    notifyCloudReadSuccess();

    const hasMore = snap.docs.length > pageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const clients = pageDocs.map((d) => {
      const rec = d.data() as CloudClientRecord;
      return { ...rec, clientId: rec.clientId || d.id };
    });

    return {
      clients,
      lastDoc: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
    };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'clients');
  }
}

export async function fetchCloudOrdersPage(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  searchQuery?: string;
  statusFilter?: string;
  orderKindFilter?: 'ALL' | 'SINGLE' | 'PACKAGE' | 'PPTX';
  allowBypassQuotaCache?: boolean;
}): Promise<{
  orders: CloudOrderRecord[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(CLOUD_PAGE_SIZE, Math.max(1, options?.pageSize ?? CLOUD_PAGE_SIZE));
  const search = (options?.searchQuery || '').trim();
  const statusFilter = options?.statusFilter && options.statusFilter !== 'ALL' ? options.statusFilter : '';
  const kindFilter =
    options?.orderKindFilter && options.orderKindFilter !== 'ALL' ? options.orderKindFilter : '';

  try {
    if (search) {
      const byId = new Map<string, CloudOrderRecord>();
      const upper = search.toUpperCase();
      const digits = search.replace(/[^\d]/g, '');

      const directRefs = [
        safeOrderIdForRef(upper, upper),
        `pkg_ref_${safeDocIdToken(upper, upper)}`,
        `pptx_ref_${safeDocIdToken(upper, upper)}`,
      ];
      const directSnaps = await Promise.all(
        directRefs.map((id) => getDoc(doc(db, 'orders', id)).catch(() => null))
      );
      for (const ds of directSnaps) {
        if (ds && ds.exists()) {
          const rec = ds.data() as CloudOrderRecord;
          byId.set(ds.id, { ...rec, orderId: rec.orderId || ds.id });
        }
      }

      const queryLookups: Promise<void>[] = [
        getDocs(
          query(collection(db, 'orders'), where('referenceCode', '==', upper), limit(pageSize))
        ).then((s) => {
          for (const d of s.docs) {
            const rec = d.data() as CloudOrderRecord;
            byId.set(d.id, { ...rec, orderId: rec.orderId || d.id });
          }
        }),
        getDocs(
          query(
            collection(db, 'orders'),
            where('studentName', '>=', search),
            where('studentName', '<=', `${search}\uf8ff`),
            limit(pageSize)
          )
        ).then((s) => {
          for (const d of s.docs) {
            const rec = d.data() as CloudOrderRecord;
            byId.set(d.id, { ...rec, orderId: rec.orderId || d.id });
          }
        }),
      ];

      if (digits.length >= 8) {
        queryLookups.push(
          getDocs(
            query(
              collection(db, 'orders'),
              where('ownerPhone', '==', digits.slice(0, 15)),
              limit(pageSize)
            )
          ).then((s) => {
            for (const d of s.docs) {
              const rec = d.data() as CloudOrderRecord;
              byId.set(d.id, { ...rec, orderId: rec.orderId || d.id });
            }
          })
        );
      }

      await Promise.all(queryLookups);
      notifyCloudReadSuccess();

      const filtered = Array.from(byId.values()).filter((rec) => {
        if (statusFilter && rec.status !== statusFilter) return false;
        if (kindFilter && rec.orderKind !== kindFilter) return false;
        return true;
      });
      return {
        orders: filtered.slice(0, pageSize),
        lastDoc: null,
        hasMore: false,
      };
    }

    const querySize = pageSize + 1;
    // Use single-field queries only when filtering so Firestore never throws missing composite index errors
    const q = statusFilter
      ? options?.cursor
        ? query(
            collection(db, 'orders'),
            where('status', '==', statusFilter),
            startAfter(options.cursor),
            limit(querySize)
          )
        : query(
            collection(db, 'orders'),
            where('status', '==', statusFilter),
            limit(querySize)
          )
      : kindFilter
        ? options?.cursor
          ? query(
              collection(db, 'orders'),
              where('orderKind', '==', kindFilter),
              startAfter(options.cursor),
              limit(querySize)
            )
          : query(
              collection(db, 'orders'),
              where('orderKind', '==', kindFilter),
              limit(querySize)
            )
        : options?.cursor
          ? query(
              collection(db, 'orders'),
              orderBy('localCreatedAt', 'desc'),
              startAfter(options.cursor),
              limit(querySize)
            )
          : query(
              collection(db, 'orders'),
              orderBy('localCreatedAt', 'desc'),
              limit(querySize)
            );

    const snap = await getDocs(q);
    notifyCloudReadSuccess();

    const hasMore = snap.docs.length > pageSize;
    const pageDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    let orders = pageDocs.map((d) => {
      const rec = d.data() as CloudOrderRecord;
      return { ...rec, orderId: rec.orderId || d.id };
    });
    if (statusFilter && kindFilter) {
      orders = orders.filter((o) => o.orderKind === kindFilter);
    }

    return {
      orders,
      lastDoc: pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null,
      hasMore,
    };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'orders');
  }
}

export async function fetchCloudResearchPapers(options?: {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  allowBypassQuotaCache?: boolean;
}): Promise<CloudResearchPaperRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(CLOUD_PAGE_SIZE, Math.max(1, options?.pageSize ?? CLOUD_PAGE_SIZE));
  try {
    const q = options?.cursor
      ? query(
          collection(db, 'researchPapers'),
          orderBy(documentId()),
          startAfter(options.cursor),
          limit(pageSize)
        )
      : query(
          collection(db, 'researchPapers'),
          orderBy(documentId()),
          limit(pageSize)
        );
    const snap = await getDocs(q);
    notifyCloudReadSuccess();
    const papers: CloudResearchPaperRecord[] = [];
    for (const d of snap.docs) {
      const raw = d.data() as CloudResearchPaperRecord;
      if (!raw || !raw.paper || typeof raw.paper !== 'object') continue;
      papers.push({
        ...raw,
        orderId: raw.orderId || d.id,
        paper: restoreFromFirestore(raw.paper) as Record<string, unknown>,
      });
    }
    return papers;
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'researchPapers');
  }
}

export async function updateCloudOrderMediaUrls(params: {
  orderKind: 'SINGLE' | 'PACKAGE' | 'PPTX';
  referenceCode: string;
  orderId?: string;
  receiptUrl?: string | null;
  pdfUrl?: string | null;
  pptxUrl?: string | null;
  status?: string;
  wordCount?: number;
  pageCount?: number;
  hasResearchPaper?: boolean;
}): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;

  const targetOrderId =
    params.orderId ||
    (params.orderKind === 'PACKAGE'
      ? `pkg_ref_${safeDocIdToken(params.referenceCode, params.referenceCode)}`
      : params.orderKind === 'PPTX'
        ? `pptx_ref_${safeDocIdToken(params.referenceCode, params.referenceCode)}`
        : safeOrderIdForRef(params.referenceCode, params.referenceCode));
  const path = `orders/${targetOrderId}`;

  try {
    const orderRef = doc(db, 'orders', targetOrderId);
    const snap = await getDoc(orderRef);
    if (!snap.exists()) {
      return false;
    }
    const existingData = snap.data() as Record<string, unknown>;
    const ownerUid =
      typeof existingData?.ownerUid === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(existingData.ownerUid)
        ? existingData.ownerUid
        : currentUser.uid;
    const cleanReceiptUrl = sanitizeOptionalCloudUrl(params.receiptUrl);
    const cleanPdfUrl = sanitizeOptionalCloudUrl(params.pdfUrl);
    const cleanPptxUrl = sanitizeOptionalCloudUrl(params.pptxUrl);

    const nextPayload: Record<string, unknown> = {
      ...existingData,
      orderId: existingData.orderId || targetOrderId,
      ownerUid,
      updatedAt: serverTimestamp(),
      createdAt: existingData.createdAt || serverTimestamp(),
    };
    if (cleanReceiptUrl) nextPayload.receiptUrl = cleanReceiptUrl;
    if (cleanPdfUrl) {
      nextPayload.pdfUrl = cleanPdfUrl;
      nextPayload.hasResearchPaper = true;
    }
    if (cleanPptxUrl) {
      nextPayload.pptxUrl = cleanPptxUrl;
    }
    if (typeof params.hasResearchPaper === 'boolean') {
      nextPayload.hasResearchPaper = params.hasResearchPaper || Boolean(cleanPdfUrl) || existingData.hasResearchPaper === true;
    }
    const hasCompletedMedia = Boolean(cleanPdfUrl || cleanPptxUrl || nextPayload.hasResearchPaper === true);
    if (params.status || hasCompletedMedia || isCloudRecordCompleted(existingData)) {
      nextPayload.status = resolveProtectedOrderStatus(
        params.status ?? (typeof existingData.status === 'string' ? existingData.status : undefined),
        hasCompletedMedia,
        existingData
      );
    }
    if (typeof params.wordCount === 'number' && params.wordCount > 0) {
      nextPayload.wordCount = params.wordCount;
    }
    if (typeof params.pageCount === 'number' && params.pageCount > 0) {
      nextPayload.pageCount = params.pageCount;
    }

    await setDoc(orderRef, nextPayload);
    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
      return false;
    }
    throwCloudOperationError(error, OperationType.WRITE, path);
  }
}

export async function fetchCloudPackageChildOrders(
  packageCode: string
): Promise<CloudOrderRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked()) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const cleanCode = packageCode.trim();
  if (!cleanCode) return [];

  try {
    const snap = await getDocs(
      query(
        collection(db, 'orders'),
        where('packageCode', '==', cleanCode),
        limit(10)
      )
    );
    notifyCloudReadSuccess();
    return snap.docs.map((d) => {
      const rec = d.data() as CloudOrderRecord;
      return { ...rec, orderId: rec.orderId || d.id };
    });
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'orders');
  }
}

export async function fetchSingleCloudResearchPaper(
  referenceCode: string,
  orderId?: string
): Promise<CloudResearchPaperRecord | null> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    return null;
  }
  const targetId = orderId || safeOrderIdForRef(referenceCode, referenceCode);
  const path = `researchPapers/${targetId}`;
  try {
    const snap = await getDoc(doc(db, 'researchPapers', targetId));
    notifyCloudReadSuccess();
    if (!snap.exists()) return null;
    const raw = snap.data() as CloudResearchPaperRecord;
    if (!raw?.paper || typeof raw.paper !== 'object') return null;
    return {
      ...raw,
      orderId: raw.orderId || snap.id,
      paper: restoreFromFirestore(raw.paper) as Record<string, unknown>,
    };
  } catch (error) {
    throwCloudOperationError(error, OperationType.GET, path);
  }
}

export async function fetchCloudSavedRecords(options?: {
  allowBypassQuotaCache?: boolean;
  includePapers?: boolean;
  pageSize?: number;
}): Promise<{
  clients: CloudClientRecord[];
  orders: CloudOrderRecord[];
  papers?: CloudResearchPaperRecord[];
  clientsLastDoc: QueryDocumentSnapshot<DocumentData> | null;
  clientsHasMore: boolean;
  ordersLastDoc: QueryDocumentSnapshot<DocumentData> | null;
  ordersHasMore: boolean;
}> {
  const pageSize = Math.min(CLOUD_PAGE_SIZE, Math.max(1, options?.pageSize ?? CLOUD_PAGE_SIZE));
  const [clientsPage, ordersPage] = await Promise.all([
    fetchCloudClientsPage({
      pageSize,
      allowBypassQuotaCache: options?.allowBypassQuotaCache,
    }),
    fetchCloudOrdersPage({
      pageSize,
      allowBypassQuotaCache: options?.allowBypassQuotaCache,
    }),
  ]);

  let papers: CloudResearchPaperRecord[] | undefined;
  if (options?.includePapers) {
    const completedRefs = ordersPage.orders
      .filter((o) => o.orderKind === 'SINGLE' && o.status === 'COMPLETED')
      .slice(0, pageSize);
    const fetchedPapers = await Promise.all(
      completedRefs.map((o) =>
        fetchSingleCloudResearchPaper(o.referenceCode, o.orderId).catch(() => null)
      )
    );
    papers = fetchedPapers.filter(
      (p): p is CloudResearchPaperRecord => p !== null
    );
  }

  return {
    clients: clientsPage.clients,
    orders: ordersPage.orders,
    papers,
    clientsLastDoc: clientsPage.lastDoc,
    clientsHasMore: clientsPage.hasMore,
    ordersLastDoc: ordersPage.lastDoc,
    ordersHasMore: ordersPage.hasMore,
  };
}

function normalizeFirestoreIsoTimestamp(raw: unknown): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  if (raw && typeof raw === 'object') {
    const maybeToDate = (raw as { toDate?: () => Date }).toDate;
    if (typeof maybeToDate === 'function') {
      try {
        return maybeToDate.call(raw).toISOString();
      } catch {
        // ignore
      }
    }
    const sec =
      typeof (raw as { seconds?: unknown }).seconds === 'number'
        ? (raw as { seconds: number }).seconds
        : typeof (raw as { _seconds?: unknown })._seconds === 'number'
          ? (raw as { _seconds: number })._seconds
          : null;
    if (sec !== null && Number.isFinite(sec)) {
      return new Date(sec * 1000).toISOString();
    }
  }
  return new Date().toISOString();
}

export function resolveEffectiveCloudOrderStatus(order: Partial<CloudOrderRecord>): string {
  const rawStatus = typeof order.status === 'string' ? order.status.trim() : '';
  const hasPdfUrl =
    typeof order.pdfUrl === 'string' && /^https?:\/\//i.test(order.pdfUrl.trim());
  const hasPptxUrl =
    typeof order.pptxUrl === 'string' && /^https?:\/\//i.test(order.pptxUrl.trim());
  if (
    rawStatus === 'COMPLETED' ||
    hasPdfUrl ||
    hasPptxUrl ||
    order.hasResearchPaper === true
  ) {
    return 'COMPLETED';
  }
  return rawStatus || 'PENDING_PAYMENT_REVIEW';
}

export async function fetchAllCloudOrdersReadOnly(options?: {
  allowBypassQuotaCache?: boolean;
  pageSize?: number;
  onBatch?: (batch: CloudOrderRecord[], progress: { totalFetched: number }) => Promise<void> | void;
}): Promise<{
  orders: CloudOrderRecord[];
  breakdown: ReadOnlyCloudBreakdown;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(300, Math.max(25, options?.pageSize ?? 200));
  const allOrders: CloudOrderRecord[] = [];
  const breakdown: ReadOnlyCloudBreakdown = {
    totalOrders: 0,
    completedOrders: 0,
    pendingOrders: 0,
    generatingOrders: 0,
    failedOrders: 0,
    rejectedOrders: 0,
    ordersWithPdfUrl: 0,
    ordersWithHasPaper: 0,
    singleOrders: 0,
    packageOrders: 0,
    pptxOrders: 0,
  };

  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const maxPages = 100;

  try {
    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      const q: Query<DocumentData> = cursor
        ? query(
            collection(db, 'orders'),
            orderBy(documentId()),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(collection(db, 'orders'), orderBy(documentId()), limit(pageSize));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      notifyCloudReadSuccess();

      if (snap.docs.length === 0) break;

      const batchOrders: CloudOrderRecord[] = [];
      for (const d of snap.docs) {
        const raw = d.data() as CloudOrderRecord;
        const effectiveStatus = resolveEffectiveCloudOrderStatus(raw);
        const rec: CloudOrderRecord = {
          ...raw,
          orderId: raw.orderId || d.id,
          status: effectiveStatus,
          localCreatedAt:
            typeof raw.localCreatedAt === 'string' && raw.localCreatedAt.trim()
              ? raw.localCreatedAt.trim()
              : normalizeFirestoreIsoTimestamp(raw.createdAt),
        };
        batchOrders.push(rec);
        allOrders.push(rec);

        breakdown.totalOrders += 1;
        if (effectiveStatus === 'COMPLETED') breakdown.completedOrders += 1;
        else if (effectiveStatus === 'PENDING_PAYMENT_REVIEW') breakdown.pendingOrders += 1;
        else if (effectiveStatus === 'GENERATING') breakdown.generatingOrders += 1;
        else if (effectiveStatus === 'FAILED') breakdown.failedOrders += 1;
        else if (effectiveStatus === 'REJECTED') breakdown.rejectedOrders += 1;

        if (typeof rec.pdfUrl === 'string' && /^https?:\/\//i.test(rec.pdfUrl.trim())) {
          breakdown.ordersWithPdfUrl += 1;
        }
        if (rec.hasResearchPaper === true) {
          breakdown.ordersWithHasPaper += 1;
        }
        if (rec.orderKind === 'PACKAGE') breakdown.packageOrders += 1;
        else if (rec.orderKind === 'PPTX') breakdown.pptxOrders += 1;
        else breakdown.singleOrders += 1;
      }

      if (options?.onBatch && batchOrders.length > 0) {
        await options.onBatch(batchOrders, { totalFetched: allOrders.length });
      }

      if (snap.docs.length < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    return { orders: allOrders, breakdown };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'orders');
  }
}

export async function fetchAllCloudClientsReadOnly(options?: {
  allowBypassQuotaCache?: boolean;
  pageSize?: number;
  onBatch?: (batch: CloudClientRecord[], progress: { totalFetched: number }) => Promise<void> | void;
}): Promise<CloudClientRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(500, Math.max(50, options?.pageSize ?? 350));
  const allClients: CloudClientRecord[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const maxPages = 100;

  try {
    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      const q: Query<DocumentData> = cursor
        ? query(
            collection(db, 'clients'),
            orderBy(documentId()),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(collection(db, 'clients'), orderBy(documentId()), limit(pageSize));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      notifyCloudReadSuccess();
      if (snap.docs.length === 0) break;

      const batchClients: CloudClientRecord[] = [];
      for (const d of snap.docs) {
        const raw = d.data() as CloudClientRecord;
        const rec: CloudClientRecord = {
          ...raw,
          clientId: raw.clientId || d.id,
          registeredAt:
            typeof raw.registeredAt === 'string' && raw.registeredAt.trim()
              ? raw.registeredAt.trim()
              : normalizeFirestoreIsoTimestamp(raw.createdAt),
        };
        batchClients.push(rec);
        allClients.push(rec);
      }

      if (options?.onBatch && batchClients.length > 0) {
        await options.onBatch(batchClients, { totalFetched: allClients.length });
      }

      if (snap.docs.length < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    return allClients;
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'clients');
  }
}

export async function fetchAllCloudPapersReadOnly(options?: {
  allowBypassQuotaCache?: boolean;
  pageSize?: number;
  onBatch?: (
    batch: CloudResearchPaperRecord[],
    progress: { totalFetched: number }
  ) => Promise<void> | void;
}): Promise<{ totalFetched: number }> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) {
    throw new Error('يرجى ربط الحساب السحابي المحمي أولاً.');
  }
  if (isCloudQuotaBlocked() && !options?.allowBypassQuotaCache) {
    throw new Error(formatCloudSyncErrorArabic('QUOTA_BLOCKED_TODAY', ''));
  }

  const pageSize = Math.min(30, Math.max(5, options?.pageSize ?? 20));
  let totalFetched = 0;
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const maxPages = 150;

  try {
    for (let pageIdx = 0; pageIdx < maxPages; pageIdx += 1) {
      const q: Query<DocumentData> = cursor
        ? query(
            collection(db, 'researchPapers'),
            orderBy(documentId()),
            startAfter(cursor),
            limit(pageSize)
          )
        : query(collection(db, 'researchPapers'), orderBy(documentId()), limit(pageSize));
      const snap: QuerySnapshot<DocumentData> = await getDocs(q);
      notifyCloudReadSuccess();
      if (snap.docs.length === 0) break;

      const batchPapers: CloudResearchPaperRecord[] = [];
      for (const d of snap.docs) {
        const raw = d.data() as CloudResearchPaperRecord;
        if (!raw || !raw.paper || typeof raw.paper !== 'object') continue;
        batchPapers.push({
          ...raw,
          orderId: raw.orderId || d.id,
          paper: restoreFromFirestore(raw.paper) as Record<string, unknown>,
        });
      }
      totalFetched += batchPapers.length;

      if (options?.onBatch && batchPapers.length > 0) {
        await options.onBatch(batchPapers, { totalFetched });
      }

      if (snap.docs.length < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    return { totalFetched };
  } catch (error) {
    throwCloudOperationError(error, OperationType.LIST, 'researchPapers');
  }
}

export async function fetchPromo48hFromCloud(): Promise<Partial<BlackFridayPromoInfo> | null> {
  if (isCloudQuotaBlocked()) return null;
  try {
    const snap = await getDoc(doc(db, 'platformConfig', 'promo48h'));
    if (!snap.exists()) return null;
    notifyCloudReadSuccess();
    const raw = snap.data() as Record<string, unknown>;
    return {
      active: typeof raw.active === 'boolean' ? raw.active : undefined,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      startsAtMs: typeof raw.startsAtMs === 'number' ? raw.startsAtMs : undefined,
      endsAtMs: typeof raw.endsAtMs === 'number' ? raw.endsAtMs : undefined,
      promoPriceEgp: typeof raw.promoPriceEgp === 'number' ? raw.promoPriceEgp : undefined,
      regularPriceEgp: typeof raw.regularPriceEgp === 'number' ? raw.regularPriceEgp : undefined,
      packagePromoPriceEgp:
        typeof raw.packagePromoPriceEgp === 'number' ? raw.packagePromoPriceEgp : undefined,
      packageRegularPriceEgp:
        typeof raw.packageRegularPriceEgp === 'number' ? raw.packageRegularPriceEgp : undefined,
      pptxPrice11To12Egp:
        typeof raw.pptxPrice11To12Egp === 'number' ? raw.pptxPrice11To12Egp : undefined,
      pptxPrice13To15Egp:
        typeof raw.pptxPrice13To15Egp === 'number' ? raw.pptxPrice13To15Egp : undefined,
    };
  } catch {
    return null;
  }
}

export async function syncPromo48hToCloud(
  promo: BlackFridayPromoInfo
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;
  try {
    const configRef = doc(db, 'platformConfig', 'promo48h');
    await setDoc(configRef, {
      configId: 'promo48h',
      active: Boolean(promo.active),
      title: safeSlice(promo.title, 1, 200, 'عرض بمناسبة وصول المنصة لـ 10000+ مشترك'),
      startsAtMs: Math.max(0, Number(promo.startsAtMs) || 0),
      endsAtMs: Math.max(0, Number(promo.endsAtMs) || 0),
      promoPriceEgp: Math.max(0, Number(promo.promoPriceEgp) || 40),
      regularPriceEgp: Math.max(0, Number(promo.regularPriceEgp) || 50),
      packagePromoPriceEgp: Math.max(0, Number(promo.packagePromoPriceEgp) || 175),
      packageRegularPriceEgp: Math.max(0, Number(promo.packageRegularPriceEgp) || 200),
      pptxPrice11To12Egp: Math.max(0, Number(promo.pptxPrice11To12Egp) || 15),
      pptxPrice13To15Egp: Math.max(0, Number(promo.pptxPrice13To15Egp) || 20),
      updatedAt: serverTimestamp(),
    });
    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
    }
    return false;
  }
}

export async function syncSinglePptxOrderToCloud(
  item: PptxOrderItem
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return false;
  if (isCloudQuotaBlocked()) return false;

  const pptxOrderId = `pptx_ref_${safeDocIdToken(item.pptxCode, `pptx_${item.id}`)}`;
  const path = `orders/${pptxOrderId}`;
  try {
    const unifiedRef = doc(db, 'orders', pptxOrderId);
    const legacyRef = doc(db, 'pptxOrders', pptxOrderId);
    const [unifiedSnap, legacySnap] = await Promise.all([
      getDoc(unifiedRef),
      getDoc(legacyRef).catch(() => null),
    ]);
    const existingUnified = unifiedSnap.exists()
      ? (unifiedSnap.data() as Record<string, unknown>)
      : null;
    const existingLegacy =
      legacySnap && legacySnap.exists() ? (legacySnap.data() as Record<string, unknown>) : null;
    const ownerUid =
      typeof existingUnified?.ownerUid === 'string' &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(existingUnified.ownerUid)
        ? existingUnified.ownerUid
        : typeof existingLegacy?.ownerUid === 'string' &&
            /^[a-zA-Z0-9_-]{1,128}$/.test(existingLegacy.ownerUid)
          ? existingLegacy.ownerUid
          : currentUser.uid;
    const receiptUrl =
      sanitizeOptionalCloudUrl(item.receiptUrl) ||
      (typeof existingUnified?.receiptUrl === 'string' ? existingUnified.receiptUrl : '') ||
      (typeof existingLegacy?.receiptUrl === 'string' ? existingLegacy.receiptUrl : '');
    const pptxUrl =
      sanitizeOptionalCloudUrl(item.pptxUrl) ||
      (typeof existingUnified?.pptxUrl === 'string' ? existingUnified.pptxUrl : '') ||
      (typeof existingLegacy?.pptxUrl === 'string' ? existingLegacy.pptxUrl : '');

    const preservedStatus = resolveProtectedOrderStatus(
      item.status,
      Boolean(pptxUrl),
      isCloudRecordCompleted(existingUnified)
        ? existingUnified
        : isCloudRecordCompleted(existingLegacy)
          ? existingLegacy
          : existingUnified || existingLegacy
    );

    const unifiedPayload = buildPptxOrderPayload(
      {
        ...item,
        status: preservedStatus,
        receiptUrl: receiptUrl || null,
        pptxUrl: pptxUrl || null,
      },
      pptxOrderId,
      ownerUid,
      existingUnified?.createdAt
    ).data;

    const legacyPayload: Record<string, unknown> = {
      pptxOrderId,
      ownerUid,
      localId: item.id,
      pptxCode: safeSlice(item.pptxCode, 3, 40, `PPT-${item.id}`),
      studentName: safeSlice(item.studentName || item.ownerName, 2, 120, 'طالب'),
      ownerPhone: sanitizePhone(item.ownerPhone),
      subject: safeSlice(item.subject, 2, 160, 'مادة دراسية'),
      title: safeSlice(item.title, 2, 300, 'عرض تقديمي'),
      sourceType:
        item.sourceType === 'FILE_UPLOAD' || item.sourceType === 'UPLOADED_FILE'
          ? 'FILE_UPLOAD'
          : 'RESEARCH_ID',
      slideCount: Math.min(15, Math.max(11, Math.round(Number(item.slideCount) || 11))),
      paymentMethod: item.paymentMethod === 'INSTAPAY' ? 'INSTAPAY' : 'VODAFONE_CASH',
      paymentAmountEgp: Math.max(0, Number(item.paymentAmountEgp) || 0),
      status: preservedStatus,
      localCreatedAt: safeSlice(item.createdAt, 4, 40, new Date().toISOString()),
      createdAt: existingLegacy?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (receiptUrl) legacyPayload.receiptUrl = receiptUrl;
    if (pptxUrl) legacyPayload.pptxUrl = pptxUrl;
    if (
      item.receiptVerificationStatus &&
      ['PENDING', 'GREEN', 'YELLOW', 'RED'].includes(item.receiptVerificationStatus)
    ) {
      legacyPayload.receiptVerificationStatus = item.receiptVerificationStatus;
    }
    if (item.receiptVerificationSummary?.trim()) {
      legacyPayload.receiptVerificationSummary = item.receiptVerificationSummary.trim().slice(0, 500);
    }
    if (item.receiptTxId?.trim()) {
      legacyPayload.receiptTxId = item.receiptTxId.trim().slice(0, 120);
    }

    await Promise.all([
      setDoc(unifiedRef, unifiedPayload),
      setDoc(legacyRef, legacyPayload).catch(() => undefined),
    ]);
    notifyCloudReadSuccess();
    return true;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
      return false;
    }
    throwCloudOperationError(error, OperationType.WRITE, path);
  }
}

export async function syncResearchJobsBatchToCloud(
  items: ResearchRequestItem[]
): Promise<number> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.emailVerified) return 0;
  if (isCloudQuotaBlocked() || !Array.isArray(items) || items.length === 0) {
    return 0;
  }

  const relevant = items
    .filter(
      (item) =>
        item &&
        item.referenceCode &&
        (item.status === 'GENERATING' ||
          item.status === 'FAILED' ||
          (item.status === 'COMPLETED' &&
            (Boolean(item.aiModel) ||
              (item.batchUsages?.length ?? 0) > 0 ||
              Number(item.totalCostEgp) > 0)))
    )
    .slice(0, 20);

  if (relevant.length === 0) return 0;

  const fpCache = loadFingerprintCache();
  const candidates: Array<{
    orderId: string;
    fpKey: string;
    fp: string;
    item: ResearchRequestItem;
  }> = [];

  for (const item of relevant) {
    const orderId = safeOrderIdForRef(item.referenceCode, `req_${item.id}`);
    const currentBatch = Math.min(
      3,
      Math.max(1, Math.round(Number(item.batchProgress?.currentBatch) || 1))
    );
    const completedBatches = Array.isArray(item.batchProgress?.completedBatches)
      ? item.batchProgress.completedBatches
          .map((n) => Number(n))
          .filter((n) => n === 1 || n === 2 || n === 3)
          .slice(0, 3)
      : item.status === 'COMPLETED'
        ? [1, 2, 3]
        : [];
    const jobStatus =
      item.status === 'COMPLETED'
        ? 'COMPLETED'
        : item.status === 'FAILED'
          ? 'FAILED'
          : 'GENERATING';
    const model = safeSlice(
      item.batchProgress?.currentModel || item.aiModel || 'gemini-3.8-flash',
      3,
      64,
      'gemini-3.8-flash'
    );
    const totalCostEgp = Math.max(0, Math.round((Number(item.totalCostEgp) || 0) * 10000) / 10000);
    const isOverBudget = Boolean(item.isOverBudget);
    const errorCode = item.errorTelemetry?.errorCode
      ? safeSlice(item.errorTelemetry.errorCode, 1, 40, '')
      : '';
    const fpKey = `rj:${orderId}`;
    const fp = JSON.stringify([
      jobStatus,
      model,
      currentBatch,
      completedBatches,
      totalCostEgp,
      isOverBudget,
      errorCode,
    ]);
    if (fpCache[fpKey] === fp) continue;
    candidates.push({ orderId, fpKey, fp, item });
  }

  if (candidates.length === 0) return 0;

  let syncedCount = 0;
  try {
    const existingSnaps = await Promise.all(
      candidates.map((c) => getDoc(doc(db, 'researchJobs', c.orderId)).catch(() => null))
    );
    const batch = writeBatch(db);

    for (let idx = 0; idx < candidates.length; idx += 1) {
      const { orderId, item } = candidates[idx];
      const existingSnap = existingSnaps[idx];
      const existingData =
        existingSnap && existingSnap.exists()
          ? (existingSnap.data() as Record<string, unknown>)
          : null;

      const currentBatch = Math.min(
        3,
        Math.max(1, Math.round(Number(item.batchProgress?.currentBatch) || 1))
      );
      const completedBatches = Array.isArray(item.batchProgress?.completedBatches)
        ? item.batchProgress.completedBatches
            .map((n) => Number(n))
            .filter((n) => n === 1 || n === 2 || n === 3)
            .slice(0, 3)
        : item.status === 'COMPLETED'
          ? [1, 2, 3]
          : [];
      const jobStatus =
        item.status === 'COMPLETED'
          ? 'COMPLETED'
          : item.status === 'FAILED'
            ? 'FAILED'
            : 'GENERATING';
      const payload: Record<string, unknown> = {
        orderId,
        referenceCode: safeSlice(item.referenceCode, 3, 40, `BAK-${item.id}`),
        status: jobStatus,
        model: safeSlice(
          item.batchProgress?.currentModel || item.aiModel || 'gemini-3.8-flash',
          3,
          64,
          'gemini-3.8-flash'
        ),
        autoFallback: item.autoFallback === true,
        currentBatch,
        completedBatches,
        totalCostEgp: Math.max(0, Math.round((Number(item.totalCostEgp) || 0) * 10000) / 10000),
        isOverBudget: Boolean(item.isOverBudget),
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (item.errorTelemetry?.errorCode?.trim()) {
        payload.errorCode = item.errorTelemetry.errorCode.trim().slice(0, 40);
      }
      const errSummary =
        item.errorTelemetry?.rawMessage?.trim() || item.generationError?.trim() || '';
      if (errSummary) {
        payload.errorSummary = errSummary.slice(0, 500);
      }

      batch.set(doc(db, 'researchJobs', orderId), payload);
      syncedCount += 1;
    }

    await batch.commit();
    notifyCloudReadSuccess();
    for (const c of candidates) {
      fpCache[c.fpKey] = c.fp;
    }
    saveFingerprintCache(fpCache);
    return syncedCount;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markCloudQuotaBlocked(5);
    }
    return 0;
  }
}
