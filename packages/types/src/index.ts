export type ExamStatus = 'ACTIVE' | 'COMING_SOON' | 'MAINTENANCE' | 'DISABLED';
export type Mode = 'PRACTICE' | 'SIMULATION';
export type AttemptStatus = 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED';
export type QuestionKind = 'TRUE_FALSE' | 'SINGLE_CHOICE' | 'MATCHING' | 'SHORT_ANSWER' | 'ESSAY';
export type RichContent = {
  text: string;
  formula?: string;
  image?: { src: string; alt: string };
  audio?: { src: string; title?: string; maxPlays?: number; durationSec?: number };
  table?: string[][];
};
export interface Question {
  id: string;
  number: number;
  section: number;
  kind: QuestionKind;
  prompt: RichContent;
  groupId?: string;
  statements?: RichContent[];
  options?: { id: string; content: RichContent }[];
  items?: RichContent[];
  input?: { kind: 'TEXT' | 'NUMBER' | 'AUDIO'; maxLength: number };
  maxPoints: number;
  isPilot?: boolean;
}
export interface Passage {
  id: string;
  instruction: string;
  content: RichContent;
  citation?: string;
}
export interface Section {
  id: number;
  title: string;
  instruction: string;
  maxPoints: number;
}
export interface Paper {
  questions: Question[];
  passages: Passage[];
  sections: Section[];
  sectioned?: SectionedRules;
}
export interface SectionedRules {
  code: 'HSA' | 'QDA';
  minutes: [number, number, number];
  introSeconds: number;
  choiceSeconds: number;
  branches: { id: string; title: string; questions: Question[]; passages: Passage[] }[];
}
export interface SectionPhase {
  section: number;
  stage: 'CHOICE' | 'INTRO' | 'ANSWER' | 'DONE';
  branch: string | null;
  deadline: string;
}
export type AnswerValue = string | (boolean | null)[] | (string | null)[] | null;
export interface Answer {
  value: AnswerValue;
  flagged: boolean;
}
export type AnswerMap = Record<string, Answer>;
/** Kept on the server; not part of Paper or an active attempt response. */
export interface Solution {
  value: AnswerValue;
  explanation: string;
  normalization?: 'EXACT' | 'TEXT' | 'NUMBER';
  accepted?: string[];
}
export type AnswerKey = Record<string, Solution>;
export interface ScoringRule {
  id: string;
  trueFalse: number[];
  matchingItem: number;
  singleChoice: number;
  shortAnswer: number;
  essay: number;
}
export interface Subject {
  slug: string;
  name: string;
  minutes: number;
  questionCount: number;
  maxPoints: number;
  icon: string;
  examCount?: number;
}
export interface ExamType {
  code: string;
  slug: string;
  name: string;
  fullName: string;
  description: string;
  status: ExamStatus;
  structureVersion: string | null;
  uiVersion: string | null;
  subjects: Subject[];
  modes: Mode[];
  navigation: string;
  timing: string;
  scoringRuleId: string | null;
}
export interface ExamSummary {
  typeCode?: string;
  id: string;
  title: string;
  subjectSlug: string;
  subjectName: string;
  year: number;
  kind: string;
  difficulty: string;
  minutes: number;
  questionCount: number;
  maxPoints: number;
  updatedAt: string;
  versionId: string;
}
export interface ExamDetail extends ExamSummary {
  source: string;
  description: string;
  structureVersion: string;
  uiVersion: string;
  sections: Section[];
  modes: Mode[];
  reviewPolicy: string;
  releaseAt: string | null;
  requiresAccessCode?: boolean;
  serverTime?: string;
  contest?: {
    id: string;
    code: string;
    title: string;
    startsAt: string;
    endsAt: string;
    status: 'UPCOMING' | 'RUNNING' | 'ENDED';
    allowVirtualAfterEnd?: boolean;
    answersPublished: boolean;
    scoreboardPublished: boolean;
  } | null;
  myAttempts?: Array<{
    id: string;
    mode: Mode;
    status: AttemptStatus;
    startedAt: string;
    submittedAt: string | null;
    score: number | null;
    maxPoints: number;
    pendingManual: boolean;
  }>;
}
export interface StudentEnrollmentRequestSummary {
  id: string;
  classId: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  note: string;
  createdAt: string;
  reviewedAt: string | null;
  onlineClass: {
    id: string;
    title: string;
    subjectName: string;
    teacherName: string;
  };
}
export interface User {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  examAccess?: boolean;
  accessScope?: 'FULL' | 'CLASS_ONLY' | 'NONE';
  enrolledClassCount?: number;
  hasOnlineClassAccess?: boolean;
  enrollmentRequests?: StudentEnrollmentRequestSummary[];
  mustChangePassword?: boolean;
  mustLinkGoogle?: boolean;
  googleLinked?: boolean;
  googleEmail?: string | null;
  grade?: number | null;
  className?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  schoolName?: string | null;
  note?: string | null;
  mfaEnabled?: boolean;
  mustEnrollMfa?: boolean;
  sharedDevice?: boolean;
  currentSessionId?: string;
  currentDeviceId?: string | null;
}
export interface AttemptWatermark {
  enabled: boolean;
  traceCode: string;
}
export interface AttemptTransferNotice {
  transferred: boolean;
  controlVersion: number;
  transferredAt: string | null;
  syncedOnlyNotice: boolean;
}
export interface Attempt {
  phase?: SectionPhase;
  choices?: { id: string; title: string }[];
  id: string;
  exam: ExamDetail;
  mode: Mode;
  status: AttemptStatus;
  startedAt: string;
  deadline: string;
  submittedAt: string | null;
  serverTime: string;
  revision: number;
  controlVersion?: number;
  sharedDevice?: boolean;
  watermark?: AttemptWatermark;
  transferNotice?: AttemptTransferNotice;
  answers: AnswerMap;
  currentQuestion: number;
  paper: Paper;
  candidate: User;
}
export interface EssayRubricItemScore {
  criterionId: string;
  criterionTitle: string;
  level: 4 | 3 | 2 | 1 | 0;
  levelLabel: string;
  points: number;
  maxPoints: number;
}
export interface EssayRubricRecord {
  rubricId: string;
  totalPoints: number;
  maxPoints: number;
  bandLevel: 4 | 3 | 2 | 1;
  bandLabel: string;
  items: EssayRubricItemScore[];
}
export interface QuestionScore {
  questionId: string;
  section: number;
  points: number | null;
  maxPoints: number;
  correct: boolean | null;
  answered: boolean;
  comment?: string;
  rubric?: EssayRubricRecord;
}
export interface EssayFeedbackItem {
  questionId: string;
  number: number;
  maxPoints: number;
  points: number | null;
  comment: string;
  studentAnswer?: string;
  rubric?: EssayRubricRecord;
}
export interface Grade {
  autoPoints: number;
  totalPoints: number | null;
  maxPoints: number;
  pendingManual: boolean;
  questions: QuestionScore[];
  sections: { id: number; points: number; maxPoints: number; pendingManual: boolean }[];
}
export interface Result {
  selectedBranch?: { id: string; title: string };
  attemptId: string;
  exam: ExamDetail;
  status: AttemptStatus;
  submittedAt: string;
  elapsedSeconds: number;
  grade: Grade;
  essayFeedback?: EssayFeedbackItem[];
  completed: number;
  correct: number;
  wrong: number;
  unanswered: number;
  canReview: boolean;
}
export interface AttemptReview {
  paper: Paper;
  answers: AnswerMap;
  solutions: AnswerKey;
  grade: Grade;
}

// ============================================================================
// Anti-Account-Sharing, Device Security, Exam Locking & Monitoring Contracts
// ============================================================================

export type TrustedDeviceStatus = 'ACTIVE' | 'REVOKED';
export type TrustedDeviceVerifyMethod = 'GOOGLE' | 'ADMIN_RECOVERY' | 'LEGACY_GRACE' | 'PASSKEY';
export type AuthChallengePurpose =
  | 'DEVICE_VERIFY'
  | 'SESSION_TAKEOVER'
  | 'DEVICE_REPLACE'
  | 'EXAM_TRANSFER'
  | 'ADMIN_MFA'
  | 'ADMIN_STEP_UP';
export type AuthChallengeStatus = 'PENDING' | 'CONSUMED' | 'EXPIRED' | 'CANCELLED' | 'LOCKED';
export type DeviceChangeEventType =
  | 'SELF_REPLACE'
  | 'ADMIN_RECOVERY'
  | 'LOST_DEVICE_REVOKE'
  | 'LAB_EXEMPT'
  | 'USER_REVOKE';
export type ExamTransferStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CONSUMED';
export type SecurityRiskSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type SecurityAlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE';
export type SessionRevokeReason =
  | 'SESSION_TAKEOVER'
  | 'DEVICE_REVOKED'
  | 'DEVICE_REPLACED'
  | 'EXAM_CONTROL_TRANSFERRED'
  | 'ADMIN_FORCE_LOGOUT'
  | 'PASSWORD_CHANGED'
  | 'LOGOUT';

export type LoginNextAction =
  | 'AUTHENTICATED'
  | 'REQUIRE_GOOGLE_VERIFY'
  | 'REQUIRE_DEVICE_POP'
  | 'REQUIRE_DEVICE_REPLACE'
  | 'REQUIRE_SESSION_TAKEOVER_CONFIRM'
  | 'REQUIRE_EXAM_TRANSFER_APPROVAL'
  | 'REQUIRE_ADMIN_MFA'
  | 'REQUIRE_ADMIN_RECOVERY';

export type SecurityErrorCode =
  | 'ATTEMPT_CONTROL_TRANSFERRED'
  | 'ATTEMPT_LOCKED_OTHER_DEVICE'
  | 'ATTEMPT_REVISION_CONFLICT'
  | 'ATTEMPT_CLOSED'
  | 'STEP_UP_REQUIRED'
  | 'DEVICE_CHANGE_QUOTA_EXCEEDED'
  | 'GOOGLE_ACCOUNT_MISMATCH'
  | 'GOOGLE_NOT_CONFIGURED'
  | 'GOOGLE_NOT_LINKED'
  | 'DEVICE_POP_INVALID'
  | 'MFA_INVALID_CODE'
  | 'EXAM_TRANSFER_REJECTED'
  | 'EXAM_TRANSFER_EXPIRED'
  | 'EXAM_TRANSFER_ALREADY_USED'
  | 'CHALLENGE_EXPIRED'
  | 'SESSION_TAKEN_OVER'
  | 'DEVICE_REVOKED'
  | 'EXAM_CONTROL_TRANSFERRED';

export interface DevicePublicKeyJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  ext?: boolean;
  key_ops?: string[];
}

export interface TrustedDeviceSummary {
  id: string;
  label: string;
  browserName: string;
  osName: string;
  status: TrustedDeviceStatus;
  verifiedVia: TrustedDeviceVerifyMethod;
  isSharedDevice: boolean;
  hasPopKey: boolean;
  isCurrentDevice?: boolean;
  hasActiveSession?: boolean;
  lastIpPrefix?: string | null;
  lastSeenAt: string;
  createdAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface ActiveSessionSummary {
  id: string;
  userId?: string;
  username?: string;
  fullName?: string;
  className?: string | null;
  deviceId: string | null;
  deviceLabel: string;
  isSharedDevice: boolean;
  isCurrentSession?: boolean;
  ipPrefix: string | null;
  hasActiveExam?: boolean;
  activeExamTitle?: string | null;
  mfaVerifiedAt: string | null;
  stepUpVerifiedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface DeviceChangeQuotaSummary {
  used: number;
  limit: number;
  windowDays: number;
  remaining: number;
  nextAvailableAt?: string | null;
}

export interface AuthChallengeResponse {
  status: 'CHALLENGE_REQUIRED';
  nextAction: Exclude<LoginNextAction, 'AUTHENTICATED'>;
  challengeId: string;
  expiresAt: string;
  sharedDevice: boolean;
  errorCode?: SecurityErrorCode;
  message?: string;
  popChallenge?: string;
  trustedDevices?: TrustedDeviceSummary[];
  deviceChangeQuota?: DeviceChangeQuotaSummary;
  activeSessionSummary?: {
    deviceLabel: string;
    lastSeenAt: string;
    hasPracticeAttempt: boolean;
  };
  activeExamTransfer?: {
    attemptId: string;
    examTitle: string;
    mode: Mode;
    contestId: string | null;
    deadline: string;
    transferRequestId?: string | null;
    transferStatus?: 'NONE' | ExamTransferStatus;
    reviewNote?: string | null;
    expiresAt?: string | null;
  };
  mfaOptions?: {
    totpEnabled: boolean;
    passkeyEnabled: boolean;
    recoveryCodesRemaining: number;
    webauthnChallenge?: string;
    allowCredentials?: Array<{ id: string; transports?: string[] }>;
    rpId?: string;
  };
}

export interface AuthAuthenticatedResponse {
  status?: 'AUTHENTICATED';
  nextAction?: 'AUTHENTICATED';
  user: User;
  csrfToken: string;
  sessionId?: string;
  deviceId?: string | null;
  sharedDevice?: boolean;
  mustEnrollMfa?: boolean;
}

export type AuthLoginResponse = AuthAuthenticatedResponse | AuthChallengeResponse;

export interface ExamTransferRequestSummary {
  id: string;
  attemptId: string;
  examTitle: string;
  examTypeCode?: string;
  mode: Mode;
  attemptDeadline: string;
  student: {
    id: string;
    username: string;
    fullName: string;
    className: string | null;
  };
  targetClassId: string | null;
  targetClassName?: string | null;
  status: ExamTransferStatus;
  reason: string;
  reviewNote: string;
  ipPrefix: string | null;
  approvedByName?: string | null;
  approvedAt: string | null;
  consumedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface SecurityRiskReason {
  signalType: string;
  labelVi: string;
  detailVi: string;
  scoreContribution: number;
  occurrences: number;
  windowMinutes: number;
  lastObservedAt: string;
}

export interface SecurityRiskAlertSummary {
  id: string;
  userId: string;
  student: {
    id: string;
    username: string;
    fullName: string;
    className: string | null;
  };
  severity: SecurityRiskSeverity;
  signalType: string;
  scoreDelta: number;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  status: SecurityAlertStatus;
  explanation: string;
  reasons: SecurityRiskReason[];
  reviewNote: string;
  reviewedByName?: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentSecurityHistoryItem {
  id: string;
  event: string;
  titleVi: string;
  detailVi: string;
  ipPrefix?: string | null;
  createdAt: string;
}

export interface StudentSecurityOverview {
  devicePolicyEnabled: boolean;
  examLockEnabled: boolean;
  maxTrustedDevices: number;
  quota: DeviceChangeQuotaSummary;
  currentSessionId: string;
  currentDeviceId: string | null;
  sharedDevice: boolean;
  devices: TrustedDeviceSummary[];
  sessions: ActiveSessionSummary[];
  transferRequests: ExamTransferRequestSummary[];
}

export interface SecurityPolicySnapshot {
  monitoringEnabled: boolean;
  devicePolicyEnabled: boolean;
  examLockEnabled: boolean;
  adminMfaEnabled: boolean;
  watermarkEnabled: boolean;
  enforceRiskActions: boolean;
  requireDevicePop: boolean;
  strictVerifiedGoogleEmailOnly: boolean;
  maxTrustedDevices: number;
  maxSelfReplacements30d: number;
  challengeTtlSeconds: number;
  transferTtlSeconds: number;
  stepUpTtlSeconds: number;
  monitoringRetentionDays: number;
  labIpPrefixes: string[];
}

export interface AdminSecurityOverview {
  isAdmin: boolean;
  pendingTransferCount: number;
  activeSessionCount: number;
  distinctActiveUsers: number;
  multiDeviceUserCount: number;
  openAlertCounts: {
    high: number;
    medium: number;
    low: number;
    total: number;
  };
  mfaEnabled: boolean;
  stepUpValidUntil: string | null;
  policy: SecurityPolicySnapshot;
}

export interface MfaStatusSummary {
  enabled: boolean;
  requiredForRole: boolean;
  verifiedAt: string | null;
  recoveryCodesRemaining: number;
  passkeys: Array<{
    id: string;
    credentialId: string;
    label: string;
    deviceType: string;
    backedUp: boolean;
    lastUsedAt: string | null;
    createdAt: string;
  }>;
  stepUpValidUntil: string | null;
}

export interface WatermarkLookupResult {
  found: boolean;
  match?: {
    traceCode: string;
    resourceType: string;
    resourceId: string;
    attemptId: string | null;
    examTitle?: string | null;
    student: {
      id: string;
      username: string;
      fullName: string;
      className: string | null;
    };
    sessionId: string | null;
    issuedAt: string;
    expiresAt: string;
  };
}

export interface GoogleEmailAuditItem {
  userId: string;
  username: string;
  fullName: string;
  className: string | null;
  roles: string[];
  profileEmail: string | null;
  googleEmail: string | null;
  googleLinkedAt: string | null;
  issue: 'MISMATCH' | 'MULTI_EMAIL_PROFILE' | 'UNVERIFIED_ONLY' | 'MISSING_BOTH';
  issueLabelVi: string;
}

export interface GoogleEmailAuditResponse {
  strictVerifiedEmailOnly: boolean;
  summary: {
    totalStudents: number;
    verifiedLinkedCount: number;
    mismatchCount: number;
    multiEmailProfileCount: number;
    unverifiedOnlyCount: number;
    missingBothCount: number;
  };
  items: GoogleEmailAuditItem[];
  total: number;
  page: number;
  pageSize: number;
}
