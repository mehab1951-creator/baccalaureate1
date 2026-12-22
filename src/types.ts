export type UserRole = 'STUDENT' | 'ADMIN';

export interface AuthUser {
  id: number;
  fullName: string;
  phone: string;
  role: UserRole;
}

export type BaccalaureateTrackId = 'ENGINEERING' | 'MEDICINE' | 'ARTS' | 'BUSINESS';

export interface BaccalaureateTrackConfig {
  id: BaccalaureateTrackId;
  label: string;
  description: string;
  fourthSubjectOptions: string[];
}

export interface BlackFridayPromoInfo {
  active: boolean;
  expired?: boolean;
  title: string;
  startsAtMs: number;
  endsAtMs: number;
  promoPriceEgp: number;
  regularPriceEgp: number;
  packagePromoPriceEgp?: number;
  packageRegularPriceEgp?: number;
  packagePromoWithCodePriceEgp?: number;
  pptxPrice11To12Egp?: number;
  pptxPrice13To15Egp?: number;
  pptxAddon11To12Egp?: number;
  pptxAddon13To15Egp?: number;
  regularPptxAddon11To12Egp?: number;
  regularPptxAddon13To15Egp?: number;
}

export interface PublicConfig {
  platformName: string;
  researchPriceEgp: number;
  regularResearchPriceEgp?: number;
  serverNowMs?: number;
  blackFridayPromo?: BlackFridayPromoInfo;
  promo48h?: BlackFridayPromoInfo;
  packagePriceEgp: number;
  regularPackagePriceEgp?: number;
  pptxPrice11To12Egp?: number;
  pptxPrice13To15Egp?: number;
  pptxAddon11To12Egp?: number;
  pptxAddon13To15Egp?: number;
  regularPptxAddon11To12Egp?: number;
  regularPptxAddon13To15Egp?: number;
  nonSpecializationSubjects?: readonly string[];
  packagePromoEnabled?: boolean;
  packagePromoDiscountEgp?: number;
  packageBuyersCount?: number;
  registeredStudentsCount?: number;
  vodafoneCashNumber: string;
  instapayHandle: string;
  instapayAlias: string;
  adminWhatsappNumber: string;
  questionsCount: number;
  maxGroupStudents: number;
  targetWords: number;
  minTargetWords: number;
  maxTargetWords: number;
  minPages: number;
  maxPages: number;
  commonSubjects: string[];
  packageMandatorySubjects: string[];
  baccalaureateTracks: BaccalaureateTrackConfig[];
}

export interface ParticipantItem {
  index: number;
  name: string;
  phone: string;
  role: string;
  questionNumbers: number[];
}

export type RequestStatus =
  | 'PENDING_PAYMENT_REVIEW'
  | 'GENERATING'
  | 'COMPLETED'
  | 'REJECTED'
  | 'FAILED';

export type FormFillMode = 'AI_AUTO' | 'BLANK_PRINT';
export type PptxStatus = 'NONE' | 'PENDING_PAYMENT_REVIEW' | 'GENERATING' | 'COMPLETED' | 'REJECTED' | 'FAILED';
export type ReceiptVerificationStatus = 'PENDING' | 'GREEN' | 'YELLOW' | 'RED';

export type ParticipationMode = 'INDIVIDUAL' | 'GROUP';
export type PaymentMethod = 'VODAFONE_CASH' | 'INSTAPAY';

export interface ResearchStreamPreview {
  requestId: number;
  stage: string;
  previewText: string;
  progressPercent: number;
  updatedAt: string;
}

export interface ResearchRequestItem {
  id: number;
  referenceCode: string;
  userId: number;
  packageId?: number | null;
  trackLabel?: string | null;
  ownerPhone?: string;
  ownerName?: string;
  studentName: string;
  schoolName: string;
  educationalAdmin: string;
  subject: string;
  researchTitle: string;
  mainResearchQuestion?: string | null;
  teamName?: string | null;
  supervisorName?: string | null;
  participationMode: ParticipationMode;
  formFillMode?: FormFillMode;
  includePptx?: boolean;
  pptxSlideCount?: number | null;
  pptxStatus?: PptxStatus;
  hasPptxAvailable?: boolean;
  pptxUrl?: string | null;
  pptxDownloadTicket?: string;
  participants: ParticipantItem[];
  questions: string[];
  paymentMethod: PaymentMethod;
  paymentAmountEgp: number;
  senderPhone?: string | null;
  proofOriginalName: string;
  proofMimeType: string;
  status: RequestStatus;
  rejectionReason: string | null;
  generationError: string | null;
  wordCount: number;
  pageCount: number;
  approvedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  hasPdfAvailable?: boolean;
  receiptUrl?: string | null;
  pdfUrl?: string | null;
  receiptVerificationStatus?: ReceiptVerificationStatus;
  receiptVerificationSummary?: string | null;
  receiptTxId?: string | null;
  synced?: boolean;
  downloadTicket?: string;
  aiModel?: string | null;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  streamPreview?: ResearchStreamPreview;
  autoFallback?: boolean;
  batchProgress?: ResearchBatchProgress | null;
  batchUsages?: BatchUsageEntry[];
  errorTelemetry?: ResearchGenerationErrorTelemetry | null;
  totalCostEgp?: number;
  isOverBudget?: boolean;
}

export interface ResearchPackageItem {
  id: number;
  packageCode: string;
  userId: number;
  ownerPhone?: string;
  ownerName?: string;
  studentName: string;
  schoolName: string;
  educationalAdmin: string;
  trackId: string;
  trackLabel: string;
  fourthSubject: string;
  teamName?: string | null;
  supervisorName?: string | null;
  participationMode: ParticipationMode;
  formFillMode?: FormFillMode;
  includePptx?: boolean;
  pptxSlideCount?: number | null;
  participants: ParticipantItem[];
  paymentMethod: PaymentMethod;
  paymentAmountEgp: number;
  senderPhone?: string | null;
  promoCode?: string | null;
  discountAmountEgp?: number;
  proofOriginalName: string;
  proofMimeType: string;
  status: RequestStatus;
  rejectionReason: string | null;
  approvedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  receiptUrl?: string | null;
  receiptVerificationStatus?: ReceiptVerificationStatus;
  receiptVerificationSummary?: string | null;
  receiptTxId?: string | null;
  synced?: boolean;
  researches: ResearchRequestItem[];
}

export interface PptxOrderItem {
  id: number;
  pptxCode: string;
  userId: number;
  ownerPhone?: string;
  ownerName?: string;
  studentName: string;
  subject: string;
  title: string;
  sourceType: 'EXISTING_RESEARCH' | 'UPLOADED_FILE' | 'RESEARCH_ID' | 'FILE_UPLOAD';
  sourceRequestId?: number | null;
  sourceOriginalName?: string | null;
  slideCount: number;
  paymentMethod: PaymentMethod;
  paymentAmountEgp: number;
  senderPhone?: string | null;
  proofOriginalName: string;
  proofMimeType: string;
  receiptUrl?: string | null;
  status: RequestStatus;
  rejectionReason: string | null;
  generationError: string | null;
  hasPptxAvailable: boolean;
  pptxUrl?: string | null;
  downloadTicket?: string;
  receiptVerificationStatus?: ReceiptVerificationStatus;
  receiptVerificationSummary?: string | null;
  receiptTxId?: string | null;
  synced?: boolean;
  approvedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SuggestedPackageSubjectItem {
  subject: string;
  researchTitle: string;
  mainResearchQuestion?: string;
  questions: string[];
}

export interface AdminStats {
  total: number;
  pending: number;
  generating: number;
  completed: number;
  rejected: number;
  failed: number;
  singleTotal?: number;
  packagesTotal?: number;
  usersCount?: number;
  allOrdersTotal?: number;
  allCompletedTotal?: number;
  allPendingTotal?: number;
  completedMissingContentCount?: number;
}

export type ResearchAiModel =
  | 'gemini-3.8-flash'
  | 'gemini-3.5-flash-lite'
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon';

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

export interface ResearchBatchProgress {
  currentBatch: 1 | 2 | 3;
  completedBatches: number[];
  currentModel: ResearchAiModel;
  targetModel?: ResearchAiModel;
  progressPercent: number;
  elapsedSec: number;
  receivedChars: number;
  stage: string;
  autoFallback: boolean;
  fallbackHistory?: Array<{
    batchIndex: 1 | 2 | 3;
    fromModel: ResearchAiModel;
    toModel: ResearchAiModel;
    reasonCode: string;
    at: string;
  }>;
  updatedAt: string;
}

export type ResearchErrorCode =
  | '429'
  | '503'
  | 'Timeout'
  | 'JSON Error'
  | '402'
  | '403'
  | 'API Error';

export interface ResearchGenerationErrorTelemetry {
  errorCode: ResearchErrorCode;
  rawMessage: string;
  elapsedSec: number;
  receivedChars: number;
  modelUsed: string;
  batchIndex: number;
  occurredAt: string;
}

export interface ActiveQueueJobSnapshot {
  requestId: number;
  referenceCode: string;
  studentName: string;
  subject: string;
  state: 'ACTIVE' | 'QUEUED';
  currentBatch: 1 | 2 | 3;
  completedBatches: number[];
  currentModel: ResearchAiModel;
  progressPercent: number;
  elapsedSec: number;
  receivedChars: number;
  stage: string;
  autoFallback: boolean;
}

export interface ActiveQueueStatusSnapshot {
  baseConcurrency: number;
  effectiveConcurrency: number;
  throttledUntilMs: number | null;
  throttleReason: string | null;
  activeCount: number;
  queuedCount: number;
  jobs: ActiveQueueJobSnapshot[];
}

export interface AiPricingSettings {
  usdToEgpRate: number;
  flash38InputUsdPer1M: number;
  flash38OutputUsdPer1M: number;
}

export interface AdminTokenSummary {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  totalCostEgp: number;
  usdToEgpRate: number;
  flash38InputUsdPer1M?: number;
  flash38OutputUsdPer1M?: number;
  measuredRequestsCount: number;
}

export interface AdminPromoRecentUser {
  packageCode: string;
  studentName: string;
  ownerPhone: string;
  paymentAmountEgp: number;
  discountAmountEgp: number;
  confirmedAt: string;
}

export interface AdminPromoStat {
  code: string;
  completedCount: number;
  inProgressCount: number;
  rejectedCount: number;
  totalDiscountEgp: number;
  totalRevenueEgp: number;
  recentUsers: AdminPromoRecentUser[];
}

export interface AdminRegisteredUser {
  id: number;
  fullName: string;
  phone: string;
  role: UserRole;
  createdAt: string;
  hasPassword?: boolean;
  synced?: boolean;
  singleRequestsCount: number;
  packagesCount: number;
  completedResearchesCount: number;
  totalPaidEgp: number;
  lastOrderAt: string | null;
}

export interface VerifiedReceiptResult {
  receiptToken: string;
  suggestUses: number;
  maxSuggestUses: number;
  remainingSuggestUses: number;
}
