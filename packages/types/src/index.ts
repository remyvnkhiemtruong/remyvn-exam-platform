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
