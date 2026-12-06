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

export interface PublicConfig {
  platformName: string;
  researchPriceEgp: number;
  packagePriceEgp: number;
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

export type ParticipationMode = 'INDIVIDUAL' | 'GROUP';
export type PaymentMethod = 'VODAFONE_CASH' | 'INSTAPAY';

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
  participationMode: ParticipationMode;
  participants: ParticipantItem[];
  questions: string[];
  paymentMethod: PaymentMethod;
  paymentAmountEgp: number;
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
  participationMode: ParticipationMode;
  participants: ParticipantItem[];
  paymentMethod: PaymentMethod;
  paymentAmountEgp: number;
  proofOriginalName: string;
  proofMimeType: string;
  status: RequestStatus;
  rejectionReason: string | null;
  approvedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  researches: ResearchRequestItem[];
}

export interface SuggestedPackageSubjectItem {
  subject: string;
  researchTitle: string;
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
}
