'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  FileCheck2,
  FileText,
  FileUp,
  GraduationCap,
  History,
  Menu,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Trash2,
  Trophy,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import {
  exportExamDocument,
  type ExamExportFormat,
  type ExamExportScope,
} from '@/lib/exam-export';
import { formatDateTimeShort } from '@/lib/format';
import { Dialog } from '@/components/ui/dialog';
import { OnlineClassesPanel } from './online-classes-panel';
import { DiscussionsPanel } from './discussions-panel';
import { ContestsPanel } from './contests-panel';
import { ExamSettingsPanel } from './exam-settings-panel';
import { SecurityPanel } from './security-panel';
import { EssayGradingModal } from './essay-grading-modal';
import { StudentProfileModal } from './student-profile-modal';
import { LatexToolbar, LatexLivePreview } from './latex-toolbar';
import { RowActionMenu, type RowMenuAction } from './row-action-menu';
import { EnrollmentRequestsPanel } from './enrollment-requests-panel';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import { Failure } from '@/components/common';
import {
  ATTEMPT_STATUS_LABELS,
  AUDIT_EVENT_LABELS,
  DIFFICULTY_LABELS,
  formatAuditEventLabel,
  formatAuditMetadataSummary,
  formatAuditResourceLabel,
  formatExamCode,
  getScoringRuleForExam,
  getSubjectMatrixPreset,
  LIFECYCLE_STATUS_LABELS,
  MODE_LABELS,
  QUESTION_KIND_LABELS,
  registry,
  ROLE_LABELS,
} from '../../../../../packages/exam-config/src/index';
import type {
  AdminSecurityOverview,
  QuestionKind,
  RichContent as RichContentData,
  Subject,
} from '../../../../../packages/types/src/index';
import './admin.css';

type AdminTab =
  | 'overview'
  | 'contests'
  | 'grading'
  | 'exams'
  | 'online-classes'
  | 'discussions'
  | 'exam-settings'
  | 'bank'
  | 'generator'
  | 'users'
  | 'security';
type ContinuousType = 'VSAT' | 'VACT' | 'HSCA' | 'THPT';

const KIND_LABELS = QUESTION_KIND_LABELS;

const KIND_POINTS: Record<QuestionKind, number> = {
  TRUE_FALSE: 6,
  SINGLE_CHOICE: 6,
  MATCHING: 6,
  SHORT_ANSWER: 6,
  ESSAY: 30,
};

const ALL_KINDS: QuestionKind[] = [
  'TRUE_FALSE',
  'SINGLE_CHOICE',
  'MATCHING',
  'SHORT_ANSWER',
  'ESSAY',
];

const EXAM_TYPE_FILTER_OPTIONS = ['VSAT', 'THPT', 'VACT', 'HSCA', 'HSA', 'QDA'] as const;

type GenBlueprintRule = {
  count: number;
  difficulty: 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED';
  topic: string;
  pointsPerQuestion?: number;
  sectionTitle?: string;
};

type GenBlueprintMap = Record<QuestionKind, GenBlueprintRule>;

function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function defaultPointsForKind(typeCode: string, subjectSlug: string, kind: QuestionKind): number {
  const rule = getScoringRuleForExam(typeCode, subjectSlug);
  if (kind === 'TRUE_FALSE') return rule.trueFalse[rule.trueFalse.length - 1] ?? 6;
  if (kind === 'MATCHING') return Number((rule.matchingItem * 4).toFixed(4));
  if (kind === 'SINGLE_CHOICE') return rule.singleChoice;
  if (kind === 'SHORT_ANSWER') return rule.shortAnswer;
  return rule.essay > 0 ? rule.essay : 30;
}

function buildBlueprintFromPreset(
  typeCode: string,
  subjectSlug: string,
): {
  minutes: number;
  blueprint: GenBlueprintMap;
  standardNote: string;
} {
  const preset = getSubjectMatrixPreset(typeCode, subjectSlug);
  const blueprint: GenBlueprintMap = {
    TRUE_FALSE: { count: 0, difficulty: 'ALL', topic: '' },
    SINGLE_CHOICE: { count: 0, difficulty: 'ALL', topic: '' },
    MATCHING: { count: 0, difficulty: 'ALL', topic: '' },
    SHORT_ANSWER: { count: 0, difficulty: 'ALL', topic: '' },
    ESSAY: { count: 0, difficulty: 'ALL', topic: '' },
  };
  for (const r of preset.rules) {
    blueprint[r.kind] = {
      count: r.count,
      difficulty: 'ALL',
      topic: '',
      pointsPerQuestion: r.pointsPerQuestion,
      sectionTitle: r.sectionTitle,
    };
  }
  return { minutes: preset.minutes, blueprint, standardNote: preset.standardNote };
}

function resolveTabFromSearchParams(
  sp: URLSearchParams | Readonly<URLSearchParams>,
  isSuperAdmin: boolean,
): AdminTab | null {
  if (sp.has('google')) return 'online-classes';
  const raw = sp.get('tab');
  if (!raw) return null;
  switch (raw) {
    case 'overview':
      return isSuperAdmin ? 'overview' : 'online-classes';
    case 'contests':
    case 'grading':
    case 'online-classes':
    case 'discussions':
    case 'exams':
    case 'bank':
    case 'generator':
    case 'users':
    case 'security':
      return raw;
    case 'settings':
    case 'exam-settings':
      return isSuperAdmin ? 'exam-settings' : 'online-classes';
    default:
      return null;
  }
}

function subjectsForTypeFilter(typeFilter: string): Subject[] {
  if (!typeFilter) {
    const seen = new Set<string>();
    const merged: Subject[] = [];
    for (const et of registry) {
      for (const s of et.subjects) {
        if (!seen.has(s.slug)) {
          seen.add(s.slug);
          merged.push(s);
        }
      }
    }
    return merged;
  }
  return registry.find((et) => et.code === typeFilter)?.subjects ?? [];
}

type OverviewResponse = {
  stats: {
    totalUsers: number;
    activeUsers: number;
    allowedUsers: number;
    totalExams: number;
    publishedExams: number;
    draftExams: number;
    totalAttempts: number;
    inProgressAttempts: number;
    totalQuestions: number;
  };
  questionsByKind: { kind: string; count: number }[];
  questionsBySubject: { subjectSlug: string; count: number }[];
  recentLogs: {
    id: string;
    event: string;
    resourceId: string | null;
    createdAt: string;
    actor: string;
  }[];
};

type AdminExamRow = {
  id: string;
  typeCode: string;
  subjectSlug: string;
  subjectName: string;
  title: string;
  year: number;
  kind: string;
  difficulty: string;
  published: boolean;
  lifecycleStatus?: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';
  answersPublished?: boolean;
  accessCode?: string | null;
  hasAccessCode?: boolean;
  releaseAt?: string | null;
  examEnded?: boolean;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  grantCount: number;
  minutes: number;
  maxPoints: number;
  questionCount: number;
  attemptCount: number;
  updatedAt: string;
};

type ExamAnalyticsResponse = {
  examId: string;
  versionId: string;
  title: string;
  maxPoints: number;
  submittedCount: number;
  gradedCount: number;
  pendingManualCount: number;
  avgScore: number | null;
  medianScore: number | null;
  minScore: number | null;
  maxScore: number | null;
  questions: Array<{
    questionId: string;
    number: number;
    kind: string;
    branchId: string | null;
    maxPoints: number;
    attempts: number;
    correctRate: number;
    skipRate: number;
    avgPoints: number;
  }>;
};

type AuditLogsResponse = {
  total: number;
  page: number;
  pageSize: number;
  items: Array<{
    id: string;
    event: string;
    eventLabel?: string;
    resourceId: string | null;
    metadata: Record<string, unknown> | null;
    createdAt: string;
    actor: string;
  }>;
};

type AdminQuestionRow = {
  id: string;
  typeCode: string;
  subjectSlug: string;
  subjectName: string;
  kind: QuestionKind;
  difficulty: string;
  topic: string;
  tags?: string[];
  prompt: RichContentData;
  statements?: RichContentData[] | null;
  options?: Array<{ id: string; content: RichContentData }> | null;
  items?: RichContentData[] | null;
  input?: { kind: 'TEXT' | 'NUMBER' | 'AUDIO'; maxLength: number } | null;
  maxPoints: number;
  solution?: {
    value: unknown;
    explanation?: string;
    normalization?: 'EXACT' | 'TEXT' | 'NUMBER';
    accepted?: string[];
  } | null;
  active?: boolean;
  createdById?: string | null;
  createdAt: string;
};

type EditOptionRow = {
  id: string;
  text: string;
  originalContent?: RichContentData;
};

type EditRichRow = {
  text: string;
  original?: RichContentData;
};

function nextOptionId(existingIds: string[]): string {
  const used = new Set(existingIds);
  for (let i = 0; i < 26; i++) {
    const letter = String.fromCharCode(65 + i);
    if (!used.has(letter)) return letter;
  }
  let n = existingIds.length + 1;
  while (used.has(`O${n}`)) n++;
  return `O${n}`;
}

type AdminUserRow = {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  active: boolean;
  grade: number | null;
  className: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  email?: string | null;
  schoolName?: string | null;
  note?: string | null;
  examAccess: boolean;
  createdAt: string;
  attemptCount: number;
  onlineClasses?: Array<{ id: string; title: string; subjectName: string; teacherName: string }>;
};

type UsersResponse = {
  items: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    totalStudents: number;
    allowedStudents: number;
    grades: { grade: number; total: number; allowed: number; globalAllowed?: number }[];
    classes: {
      className: string;
      grade: number | null;
      total: number;
      allowed: number;
      globalAllowed?: number;
    }[];
  };
};

type ExamAccessConfig = {
  examId: string;
  title: string;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  grades: number[];
  classNames: string[];
  users: { id: string; username: string; fullName: string; className: string | null }[];
};

type AdminAttemptRow = {
  id: string;
  username: string;
  fullName: string;
  className?: string;
  examId?: string;
  examTitle: string;
  typeCode: string;
  mode: string;
  status: string;
  startedAt: string;
  submittedAt?: string | null;
  autoPoints: number | null;
  totalPoints?: number | null;
  pendingManual?: boolean;
  maxPoints: number;
};

function MaintenanceModeCard() {
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const maintenanceQuery = useQuery({
    queryKey: ['system-maintenance-mode'],
    queryFn: () => api<{ enabled: boolean }>('/auth/maintenance'),
  });

  const enabled = Boolean(maintenanceQuery.data?.enabled);

  async function toggleMaintenance() {
    setSaving(true);
    setFeedback(null);
    try {
      const next = !enabled;
      await api<{ enabled: boolean }>('/auth/maintenance', {
        method: 'POST',
        body: JSON.stringify({ enabled: next }),
      });
      await maintenanceQuery.refetch();
      setFeedback(
        next
          ? 'Đã bật chế độ bảo trì. Học sinh tạm thời không thể đăng nhập.'
          : 'Đã tắt chế độ bảo trì. Hệ thống đã mở lại bình thường cho học sinh.',
      );
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : 'Không thể cập nhật chế độ bảo trì.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="admin-card"
      style={{
        border: enabled
          ? '1px solid rgba(245, 158, 11, 0.45)'
          : '1px solid var(--border, rgba(255,255,255,0.1))',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h3 style={{ margin: 0 }}>Chế độ bảo trì hệ thống</h3>
            <span className={`admin-tag ${enabled ? 'admin-tag-warning' : 'admin-tag-success'}`}>
              {maintenanceQuery.isPending
                ? 'Đang kiểm tra...'
                : enabled
                  ? 'Đang bảo trì'
                  : 'Đang hoạt động'}
            </span>
          </div>
          <p className="admin-sub" style={{ margin: '6px 0 0' }}>
            Khi bật, học sinh sẽ thấy màn hình cập nhật hệ thống và không thể đăng nhập. Quản trị
            viên và Giáo viên vẫn truy cập bình thường tại <code>/admin</code>.
          </p>
          {feedback && (
            <p className="admin-sub" style={{ margin: '6px 0 0', color: 'var(--accent, #38bdf8)' }}>
              {feedback}
            </p>
          )}
        </div>
        <button
          type="button"
          className={`button ${enabled ? 'button-primary' : 'button-danger'}`}
          disabled={saving || maintenanceQuery.isPending}
          onClick={() => void toggleMaintenance()}
        >
          {saving
            ? 'Đang cập nhật...'
            : enabled
              ? 'Tắt chế độ bảo trì (Mở lại hệ thống)'
              : 'Bật chế độ bảo trì'}
        </button>
      </div>
    </div>
  );
}

export function AdminDashboard({ initialRoles }: { initialRoles?: string[] } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const user = useUser();
  const queryClient = useQueryClient();
  const idPrefix = useId();

  const effectiveRoles = user.data?.roles ?? initialRoles ?? [];
  const isSuperAdmin = effectiveRoles.includes('ADMIN');
  const isAdmin = isSuperAdmin || effectiveRoles.includes('TEACHER');

  const [tab, setTab] = useState<AdminTab>(() => {
    const initialIsSuperAdmin = Boolean(initialRoles?.includes('ADMIN'));
    const fromUrl = resolveTabFromSearchParams(searchParams, initialIsSuperAdmin);
    if (fromUrl) return fromUrl;
    return initialIsSuperAdmin ? 'overview' : 'online-classes';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasMobileDrawerOpenRef = useRef(false);

  useEffect(() => {
    if (mobileDrawerOpen) {
      wasMobileDrawerOpenRef.current = true;
      requestAnimationFrame(() => drawerCloseBtnRef.current?.focus());
    } else if (wasMobileDrawerOpenRef.current) {
      wasMobileDrawerOpenRef.current = false;
      mobileMenuTriggerRef.current?.focus();
    }
  }, [mobileDrawerOpen]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);

  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Sync tab with URL searchParams (handles notification bell clicks while already on /admin)
  const urlTabParam = searchParams.get('tab');
  const urlGoogleParam = searchParams.get('google');
  useEffect(() => {
    if (urlGoogleParam !== null) {
      setTab('online-classes');
      return;
    }
    if (urlTabParam) {
      const resolved = resolveTabFromSearchParams(
        new URLSearchParams({ tab: urlTabParam }),
        isSuperAdmin,
      );
      if (resolved) {
        setTab(resolved);
        setNotice(null);
      }
    }
  }, [urlTabParam, urlGoogleParam, isSuperAdmin]);

  useEffect(() => {
    if (user.data && !isSuperAdmin) {
      setTab((prev) => (prev === 'overview' || prev === 'exam-settings' ? 'online-classes' : prev));
    }
  }, [user.data, isSuperAdmin]);

  function selectTab(nextTab: AdminTab) {
    setTab(nextTab);
    setNotice(null);
    setMobileDrawerOpen(false);
    const paramVal = nextTab === 'exam-settings' ? 'settings' : nextTab;
    router.replace(`/admin?tab=${paramVal}`, { scroll: false });
  }

  useEffect(() => {
    if (!user.isPending && !user.isError && user.data && !isAdmin) {
      router.replace('/contests');
    }
  }, [user.isPending, user.isError, user.data, isAdmin, router]);

  const [accessUserIdsDraft, setAccessUserIdsDraft] = useState<string[]>([]);
  const [gradingAttemptId, setGradingAttemptId] = useState<string | null>(null);
  const [analyticsExamId, setAnalyticsExamId] = useState<string | null>(null);

  // Overview audit logs viewer modal
  const [auditModalOpen, setAuditModalOpen] = useState(false);
  const [auditEventFilter, setAuditEventFilter] = useState('');
  const [auditPage, setAuditPage] = useState(1);

  const [bankType, setBankType] = useState<ContinuousType>('VSAT');
  const [genType, setGenType] = useState<ContinuousType>('VSAT');
  const [confirmDeleteQId, setConfirmDeleteQId] = useState<string | null>(null);

  const subjectsQuery = useQuery({
    queryKey: ['admin-subjects', bankType],
    queryFn: () => api<Subject[]>(`/admin/exam-types/${bankType}/subjects`),
    enabled: isAdmin && tab === 'bank',
  });

  const genSubjectsQuery = useQuery({
    queryKey: ['admin-subjects', genType],
    queryFn: () => api<Subject[]>(`/admin/exam-types/${genType}/subjects`),
    enabled: isAdmin && tab === 'generator',
  });

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => api<OverviewResponse>('/admin/overview'),
    enabled: isSuperAdmin && tab === 'overview',
  });

  const auditLogsQuery = useQuery({
    queryKey: ['admin-audit-logs', auditEventFilter, auditPage],
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(auditPage), pageSize: '20' });
      if (auditEventFilter) sp.set('event', auditEventFilter);
      return api<AuditLogsResponse>(`/admin/audit-logs?${sp.toString()}`);
    },
    enabled: isSuperAdmin && auditModalOpen,
  });

  const discussionsBadgeQuery = useQuery({
    queryKey: ['admin-discussions-badge'],
    queryFn: () =>
      api<{ openCount: number; answeredCount: number; resolvedCount: number }>(
        '/admin/discussions/stats',
      ),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const openDiscussionsCount = discussionsBadgeQuery.data?.openCount ?? 0;

  const enrollmentBadgeQuery = useQuery({
    queryKey: ['admin-enrollment-badge'],
    queryFn: () => api<{ pendingCount: number }>('/admin/enrollment-requests?status=PENDING'),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const pendingEnrollmentCount = enrollmentBadgeQuery.data?.pendingCount ?? 0;

  const attemptsBadgeQuery = useQuery({
    queryKey: ['admin-attempts-badge'],
    queryFn: () => api<{ pendingManualCount: number; totalCount: number }>('/admin/attempts/stats'),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const pendingGradingCount = attemptsBadgeQuery.data?.pendingManualCount ?? 0;

  const securityBadgeQuery = useQuery({
    queryKey: ['admin-security-badge'],
    queryFn: () => api<AdminSecurityOverview>('/admin/security/overview'),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const securityBadgeCount = isSuperAdmin
    ? (securityBadgeQuery.data?.pendingTransferCount ?? 0) +
      (securityBadgeQuery.data?.openAlertCounts?.high ?? 0)
    : (securityBadgeQuery.data?.pendingTransferCount ?? 0);

  // Exams
  const [examSearch, setExamSearch] = useState('');
  const debouncedExamSearch = useDebouncedValue(examSearch, 300);
  const [examTypeFilter, setExamTypeFilter] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examLifecycleFilter, setExamLifecycleFilter] = useState<
    '' | 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED'
  >('');
  const examsQuery = useQuery({
    queryKey: [
      'admin-exams',
      examTypeFilter,
      examSubject,
      examLifecycleFilter,
      debouncedExamSearch,
    ],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (examTypeFilter) sp.set('type', examTypeFilter);
      if (examSubject) sp.set('subject', examSubject);
      if (examLifecycleFilter) sp.set('lifecycleStatus', examLifecycleFilter);
      if (debouncedExamSearch.trim()) sp.set('q', debouncedExamSearch.trim());
      return api<{ items: AdminExamRow[] }>(`/admin/exams?${sp.toString()}`);
    },
    enabled: isAdmin && tab === 'exams',
  });

  const examAnalyticsQuery = useQuery({
    queryKey: ['admin-exam-analytics', analyticsExamId],
    queryFn: () => api<ExamAnalyticsResponse>(`/admin/exams/${analyticsExamId}/analytics`),
    enabled: isAdmin && Boolean(analyticsExamId),
  });

  // Grading & Attempts (server-side pagination + filtering)
  const [gradingFilter, setGradingFilter] = useState<'PENDING' | 'ALL' | 'GRADED' | 'IN_PROGRESS'>(
    'PENDING',
  );
  const [gradingSearch, setGradingSearch] = useState('');
  const debouncedGradingSearch = useDebouncedValue(gradingSearch, 300);
  const [gradingExamId, setGradingExamId] = useState('');
  const [gradingPage, setGradingPage] = useState(1);

  const gradingExamsQuery = useQuery({
    queryKey: ['admin-exams-options'],
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string; typeCode: string }> }>('/admin/exams'),
    enabled: isAdmin && tab === 'grading',
  });

  const attemptsQuery = useQuery({
    queryKey: ['admin-attempts', gradingFilter, gradingExamId, debouncedGradingSearch, gradingPage],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(gradingPage),
        pageSize: '25',
        filter: gradingFilter,
      });
      if (gradingExamId) sp.set('examId', gradingExamId);
      if (debouncedGradingSearch.trim()) sp.set('q', debouncedGradingSearch.trim());
      return api<{
        items: AdminAttemptRow[];
        total: number;
        page: number;
        pageSize: number;
        stats?: {
          pendingCount: number;
          gradedCount: number;
          inProgressCount: number;
          totalCount: number;
        };
      }>(`/admin/attempts?${sp.toString()}`);
    },
    enabled: isAdmin && tab === 'grading',
    refetchInterval: 30_000,
  });

  // Question bank
  const [bankTypeFilter, setBankTypeFilter] = useState('');
  const [bankStatusFilter, setBankStatusFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [bankSubject, setBankSubject] = useState('');
  const [bankKind, setBankKind] = useState('');
  const [bankDifficulty, setBankDifficulty] = useState('');
  const [bankSearch, setBankSearch] = useState('');
  const debouncedBankSearch = useDebouncedValue(bankSearch, 300);
  const [bankPage, setBankPage] = useState(1);
  const bankQuery = useQuery({
    queryKey: [
      'admin-questions',
      bankTypeFilter,
      bankStatusFilter,
      bankSubject,
      bankKind,
      bankDifficulty,
      debouncedBankSearch,
      bankPage,
    ],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(bankPage),
        pageSize: '20',
        status: bankStatusFilter,
      });
      if (bankTypeFilter) sp.set('type', bankTypeFilter);
      if (bankSubject) sp.set('subject', bankSubject);
      if (bankKind) sp.set('kind', bankKind);
      if (bankDifficulty) sp.set('difficulty', bankDifficulty);
      if (debouncedBankSearch.trim()) sp.set('q', debouncedBankSearch.trim());
      return api<{
        items: AdminQuestionRow[];
        total: number;
        availability: Record<string, number>;
      }>(`/admin/questions?${sp.toString()}`);
    },
    enabled: isAdmin && tab === 'bank',
  });

  // Users & student access control
  const [userSearch, setUserSearch] = useState('');
  const debouncedUserSearch = useDebouncedValue(userSearch, 300);
  const [userGrade, setUserGrade] = useState('');
  const [userClass, setUserClass] = useState('');
  const [userOnlineClassId, setUserOnlineClassId] = useState('');
  const [userAccessFilter, setUserAccessFilter] = useState('');
  const [userPage, setUserPage] = useState(1);
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [profileUserId, setProfileUserId] = useState<string | null>(null);

  const adminOnlineClassesQuery = useQuery({
    queryKey: ['admin-online-classes-filter'],
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string; subjectName: string }> }>(
        '/admin/online-classes',
      ),
    enabled: isAdmin && tab === 'users',
  });

  // Per-exam access editor
  const [accessExamId, setAccessExamId] = useState<string | null>(null);
  const [accessModeDraft, setAccessModeDraft] = useState<'OPEN_TO_ALLOWED' | 'RESTRICTED'>(
    'OPEN_TO_ALLOWED',
  );
  const [accessGradesDraft, setAccessGradesDraft] = useState<number[]>([]);
  const [accessClassesDraft, setAccessClassesDraft] = useState<string[]>([]);

  const usersQuery = useQuery({
    queryKey: [
      'admin-users',
      debouncedUserSearch,
      userGrade,
      userClass,
      userOnlineClassId,
      userAccessFilter,
      userPage,
    ],
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(userPage), pageSize: '25' });
      if (debouncedUserSearch.trim()) sp.set('q', debouncedUserSearch.trim());
      if (userGrade) sp.set('grade', userGrade);
      if (userClass) sp.set('className', userClass);
      if (userOnlineClassId) sp.set('onlineClassId', userOnlineClassId);
      if (userAccessFilter) sp.set('examAccess', userAccessFilter);
      return api<UsersResponse>(`/admin/users?${sp.toString()}`);
    },
    enabled:
      isAdmin && (tab === 'users' || (isSuperAdmin && tab === 'exams' && Boolean(accessExamId))),
  });

  // Add single question
  const [newQKind, setNewQKind] = useState<QuestionKind>('SINGLE_CHOICE');
  const [newQSubject, setNewQSubject] = useState('toan');
  const [newQDifficulty, setNewQDifficulty] = useState<'BASIC' | 'STANDARD' | 'ADVANCED'>(
    'STANDARD',
  );
  const [newQTopic, setNewQTopic] = useState('');
  const [newQPrompt, setNewQPrompt] = useState('');
  const [newQImageUrl, setNewQImageUrl] = useState('');
  const [newQPoints, setNewQPoints] = useState(() =>
    defaultPointsForKind('VSAT', 'toan', 'SINGLE_CHOICE'),
  );
  const [newQExplanation, setNewQExplanation] = useState('');
  const [newQOptions, setNewQOptions] = useState(['', '', '', '']);
  const [newQCorrectOpt, setNewQCorrectOpt] = useState('A');
  const [newQStatements, setNewQStatements] = useState(['', '', '', '']);
  const [newQStmtAnswers, setNewQStmtAnswers] = useState([true, false, true, false]);
  const [newQMatchItems, setNewQMatchItems] = useState(['', '', '', '']);
  const [newQMatchAnswers, setNewQMatchAnswers] = useState(['A', 'B', 'C', 'D']);
  const [newQShortAnswer, setNewQShortAnswer] = useState('');
  const [newQShortType, setNewQShortType] = useState<'TEXT' | 'NUMBER'>('TEXT');
  const [bulkQJson, setBulkQJson] = useState('');

  // Refs for LaTeX cursor insertion on Create Question form
  const newQPromptRef = useRef<HTMLTextAreaElement | null>(null);
  const newQExplanationRef = useRef<HTMLTextAreaElement | null>(null);
  const activeNewOptRef = useRef<HTMLInputElement | null>(null);
  const [activeNewOptIdx, setActiveNewOptIdx] = useState(0);
  const newQOptionElRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);
  const activeNewStmtRef = useRef<HTMLInputElement | null>(null);
  const [activeNewStmtIdx, setActiveNewStmtIdx] = useState(0);
  const newQStatementElRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);

  // Edit existing question modal state
  const [editingQ, setEditingQ] = useState<AdminQuestionRow | null>(null);
  const [editQError, setEditQError] = useState('');
  const [editQDifficulty, setEditQDifficulty] = useState<'BASIC' | 'STANDARD' | 'ADVANCED'>(
    'STANDARD',
  );
  const [editQTopic, setEditQTopic] = useState('');
  const [editQPrompt, setEditQPrompt] = useState('');
  const [editQImageUrl, setEditQImageUrl] = useState('');
  const [editQPoints, setEditQPoints] = useState(6);
  const [editQExplanation, setEditQExplanation] = useState('');
  const [editQOptions, setEditQOptions] = useState<EditOptionRow[]>([]);
  const [editQCorrectOpt, setEditQCorrectOpt] = useState('A');
  const [editQStatements, setEditQStatements] = useState<EditRichRow[]>([]);
  const [editQStmtAnswers, setEditQStmtAnswers] = useState<boolean[]>([]);
  const [editQMatchItems, setEditQMatchItems] = useState<EditRichRow[]>([]);
  const [editQMatchAnswers, setEditQMatchAnswers] = useState<string[]>([]);
  const [editQShortAnswer, setEditQShortAnswer] = useState('');
  const [editQShortType, setEditQShortType] = useState<'EXACT' | 'TEXT' | 'NUMBER'>('TEXT');
  const [editQShortAccepted, setEditQShortAccepted] = useState('');
  const editQPromptRef = useRef<HTMLTextAreaElement | null>(null);
  const editQExplanationRef = useRef<HTMLTextAreaElement | null>(null);
  const activeEditOptRef = useRef<HTMLInputElement | null>(null);
  const [activeEditOptIdx, setActiveEditOptIdx] = useState(0);
  const editQOptionElRefs = useRef<Array<HTMLInputElement | null>>([]);
  const activeEditStmtRef = useRef<HTMLInputElement | null>(null);
  const [activeEditStmtIdx, setActiveEditStmtIdx] = useState(0);
  const editQStatementElRefs = useRef<Array<HTMLInputElement | null>>([]);

  // Random Exam Generator
  const initialGenPreset = useMemo(() => buildBlueprintFromPreset('VSAT', 'toan'), []);
  const [genTitle, setGenTitle] = useState('Đề luyện tập sinh ngẫu nhiên');
  const [genSubject, setGenSubject] = useState('toan');
  const [genMinutes, setGenMinutes] = useState(initialGenPreset.minutes);
  const [genDifficulty, setGenDifficulty] = useState<'BASIC' | 'STANDARD' | 'ADVANCED'>('STANDARD');
  const [genPublished, setGenPublished] = useState(true);
  const [genVariantCount, setGenVariantCount] = useState(1);
  const [genVariantMode, setGenVariantMode] = useState<'SAME_QUESTIONS' | 'DISTINCT'>(
    'SAME_QUESTIONS',
  );
  const [genShuffleOptions, setGenShuffleOptions] = useState(true);
  const [genStartCode, setGenStartCode] = useState(101);
  const [genSeed, setGenSeed] = useState('');
  const [lastGeneratedSeed, setLastGeneratedSeed] = useState<string | null>(null);
  const [copiedSeed, setCopiedSeed] = useState(false);
  const [genBlueprint, setGenBlueprint] = useState<GenBlueprintMap>(initialGenPreset.blueprint);
  const orderedGenKinds = useMemo<QuestionKind[]>(() => {
    const presetKinds = getSubjectMatrixPreset(genType, genSubject).rules.map((r) => r.kind);
    const seen = new Set<QuestionKind>();
    const ordered: QuestionKind[] = [];
    for (const kind of [...presetKinds, ...ALL_KINDS]) {
      if (!seen.has(kind)) {
        seen.add(kind);
        ordered.push(kind);
      }
    }
    return ordered;
  }, [genType, genSubject]);

  const genAvailabilityQuery = useQuery({
    queryKey: ['admin-gen-availability', genType, genSubject],
    queryFn: () =>
      api<{ availability: Record<string, number> }>(
        `/admin/questions?type=${encodeURIComponent(genType)}&subject=${encodeURIComponent(genSubject)}&pageSize=1`,
      ),
    enabled: isAdmin && tab === 'generator',
  });

  // Create user
  const [newUsername, setNewUsername] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'STUDENT' | 'TEACHER' | 'ADMIN'>('STUDENT');
  const [newUserOnlineClassId, setNewUserOnlineClassId] = useState('');
  const [newUserGrade, setNewUserGrade] = useState('');
  const [newUserClassName, setNewUserClassName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');

  // Auto-select teacher's first assigned class in manual user creation form
  useEffect(() => {
    if (!isSuperAdmin && !newUserOnlineClassId && adminOnlineClassesQuery.data?.items[0]?.id) {
      setNewUserOnlineClassId(adminOnlineClassesQuery.data.items[0].id);
    }
  }, [isSuperAdmin, newUserOnlineClassId, adminOnlineClassesQuery.data?.items]);

  function showMsg(kind: 'success' | 'error', text: string) {
    setNotice({ kind, text });
  }

  function refreshAll() {
    void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams-options'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exam-analytics'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attempts'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attempts-badge'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-discussions-badge'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-enrollment-badge'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-questions'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-gen-availability'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes-filter'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-contest-scoreboard'] });
  }

  async function handleSyncFromExams() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ added: number; skipped: number }>(
        '/admin/questions/sync-from-exams',
        {
          method: 'POST',
          body: '{}',
        },
      );
      showMsg(
        'success',
        `Đã đồng bộ ${res.added} câu hỏi mới vào Ngân hàng câu hỏi (bỏ qua ${res.skipped} câu đã có).`,
      );
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Đồng bộ thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleTransitionLifecycle(
    exam: AdminExamRow,
    status: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED',
  ) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/exams/${exam.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      showMsg(
        'success',
        `Đã chuyển trạng thái đề "${exam.title}" sang ${LIFECYCLE_STATUS_LABELS[status] ?? status}.`,
      );
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Chuyển trạng thái thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCloneExam(exam: AdminExamRow) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ id: string; title: string }>(`/admin/exams/${exam.id}/clone`, {
        method: 'POST',
        body: '{}',
      });
      showMsg('success', `Đã nhân bản đề "${res.title}".`);
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Nhân bản đề thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportExamJson(exam: AdminExamRow) {
    try {
      const data = await api<Record<string, unknown>>(`/admin/exams/${exam.id}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${exam.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Xuất JSON thất bại.');
    }
  }

  async function handleExportExamDoc(
    exam: AdminExamRow,
    format: ExamExportFormat,
    scope: ExamExportScope,
  ) {
    try {
      const data = await api<{
        title?: string;
        paper?: Record<string, unknown>;
        answerKey?: Record<string, { value?: unknown; explanation?: string }>;
      }>(`/admin/exams/${exam.id}/export`);
      exportExamDocument(
        {
          title: data.title || exam.title,
          paper: data.paper as Parameters<typeof exportExamDocument>[0]['paper'],
          answerKey: data.answerKey,
        },
        format,
        scope,
      );
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Xuất đề thi thất bại.');
    }
  }

  async function handleTogglePublish(exam: AdminExamRow) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/exams/${exam.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ published: !exam.published }),
      });
      showMsg('success', `Đã ${!exam.published ? 'xuất bản' : 'ẩn'} đề "${exam.title}".`);
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Cập nhật thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleAnswersPublished(exam: AdminExamRow) {
    setBusy(true);
    setNotice(null);
    try {
      const next = !exam.answersPublished;
      await api(`/admin/exams/${exam.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ answersPublished: next }),
      });
      showMsg(
        'success',
        next
          ? `Đã công bố đáp án & lời giải cho đề "${exam.title}".`
          : `Đã ẩn đáp án đề "${exam.title}".`,
      );
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Cập nhật trạng thái đáp án thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSetAccessCode(exam: AdminExamRow) {
    const nextCode = window.prompt(
      `Nhập mã kỳ thi cho "${exam.title}" (để trống để bỏ yêu cầu mã):`,
      exam.accessCode ?? '',
    );
    if (nextCode === null) return;
    setBusy(true);
    setNotice(null);
    try {
      const normalized = nextCode.trim().toUpperCase() || null;
      await api(`/admin/exams/${exam.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ accessCode: normalized }),
      });
      showMsg(
        'success',
        normalized
          ? `Đã đặt mã kỳ thi "${normalized}" cho đề "${exam.title}".`
          : `Đã gỡ mã kỳ thi cho đề "${exam.title}".`,
      );
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Cập nhật mã kỳ thi thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleExamEnded(exam: AdminExamRow) {
    setBusy(true);
    setNotice(null);
    const nextEnded = !exam.examEnded;
    try {
      await api(`/admin/exams/${exam.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ releaseAt: nextEnded ? new Date().toISOString() : null }),
      });
      showMsg(
        'success',
        nextEnded
          ? `Đã kết thúc kỳ thi "${exam.title}" và mở chế độ luyện tập.`
          : `Đã mở lại kỳ thi "${exam.title}" và tắt chế độ luyện tập.`,
      );
      refreshAll();
    } catch (e) {
      showMsg('error', e instanceof Error ? e.message : 'Cập nhật trạng thái kỳ thi thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateQuestion(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const optionIds = ['A', 'B', 'C', 'D'];
      const payload: Record<string, unknown> = {
        typeCode: bankType,
        subjectSlug: newQSubject,
        kind: newQKind,
        difficulty: newQDifficulty,
        topic: newQTopic.trim(),
        prompt: {
          text: newQPrompt.trim(),
          ...(newQImageUrl ? { image: { src: newQImageUrl, alt: 'Hình minh họa câu hỏi' } } : {}),
        },
        maxPoints: Number(newQPoints) || 6,
      };

      if (newQKind === 'SINGLE_CHOICE') {
        payload.options = newQOptions.map((txt, i) => ({
          id: optionIds[i]!,
          content: { text: txt.trim() || `Phương án ${optionIds[i]}` },
        }));
        payload.solution = { value: newQCorrectOpt, explanation: newQExplanation.trim() };
      } else if (newQKind === 'TRUE_FALSE') {
        payload.statements = newQStatements.map((txt, i) => ({
          text: txt.trim() || `Mệnh đề ${i + 1}`,
        }));
        payload.solution = { value: newQStmtAnswers, explanation: newQExplanation.trim() };
      } else if (newQKind === 'MATCHING') {
        payload.items = newQMatchItems.map((txt, i) => ({ text: txt.trim() || `Mục ${i + 1}` }));
        payload.options = newQOptions.map((txt, i) => ({
          id: optionIds[i]!,
          content: { text: txt.trim() || `Phương án ${optionIds[i]}` },
        }));
        payload.solution = { value: newQMatchAnswers, explanation: newQExplanation.trim() };
      } else if (newQKind === 'SHORT_ANSWER') {
        payload.input = { kind: newQShortType, maxLength: 50 };
        payload.solution = {
          value: newQShortAnswer.trim(),
          normalization: newQShortType,
          explanation: newQExplanation.trim(),
        };
      } else {
        payload.solution = {
          value: newQShortAnswer.trim() || 'Chấm tự luận theo hướng dẫn.',
          explanation: newQExplanation.trim(),
        };
      }

      await api('/admin/questions', { method: 'POST', body: JSON.stringify(payload) });
      showMsg('success', 'Đã lưu câu hỏi mới vào Ngân hàng.');
      setNewQPrompt('');
      setNewQImageUrl('');
      setNewQExplanation('');
      setNewQTopic('');
      setNewQOptions(['', '', '', '']);
      setNewQStatements(['', '', '', '']);
      setNewQMatchItems(['', '', '', '']);
      setNewQShortAnswer('');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể thêm câu hỏi.');
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkImportQuestions() {
    setNotice(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(bulkQJson);
    } catch {
      showMsg('error', 'JSON ngân hàng câu hỏi không hợp lệ.');
      return;
    }
    const items = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown[] })?.items;
    if (!Array.isArray(items) || !items.length) {
      showMsg('error', 'Cần nhập mảng JSON các câu hỏi hoặc đối tượng { "items": [...] }.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ imported: number }>('/admin/questions/bulk-import', {
        method: 'POST',
        body: JSON.stringify({ items }),
      });
      showMsg('success', `Đã nhập hàng loạt ${res.imported} câu hỏi vào Ngân hàng.`);
      setBulkQJson('');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Nhập hàng loạt thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteQuestion(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/questions/${id}`, { method: 'DELETE' });
      showMsg('success', 'Đã lưu trữ/xóa câu hỏi khỏi Ngân hàng.');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể xóa câu hỏi.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCloneQuestion(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/questions/${id}/clone`, { method: 'POST', body: '{}' });
      showMsg('success', 'Đã nhân bản câu hỏi thành công.');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể nhân bản câu hỏi.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreQuestion(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/questions/${id}/restore`, { method: 'POST', body: '{}' });
      showMsg('success', 'Đã khôi phục câu hỏi vào Ngân hàng đang hoạt động.');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể khôi phục câu hỏi.');
    } finally {
      setBusy(false);
    }
  }

  function closeEditQuestion() {
    setEditingQ(null);
    setEditQError('');
  }

  function openEditQuestion(item: AdminQuestionRow) {
    setEditingQ(item);
    setEditQError('');
    setEditQDifficulty(
      item.difficulty === 'BASIC' || item.difficulty === 'ADVANCED' ? item.difficulty : 'STANDARD',
    );
    setEditQTopic(item.topic ?? '');
    setEditQPrompt(item.prompt?.text ?? '');
    setEditQImageUrl(item.prompt?.image?.src ?? '');
    setEditQPoints(item.maxPoints);
    setEditQExplanation(item.solution?.explanation ?? '');

    const optRows: EditOptionRow[] =
      item.options && item.options.length > 0
        ? item.options.map((o, i) => ({
            id: o.id || String.fromCharCode(65 + i),
            text: o.content?.text ?? '',
            originalContent: o.content,
          }))
        : ['A', 'B', 'C', 'D'].map((id) => ({ id, text: '' }));
    setEditQOptions(optRows);

    const validOptIds = new Set(optRows.map((o) => o.id));
    const fallbackOptId = optRows[0]?.id ?? 'A';
    setEditQCorrectOpt(
      typeof item.solution?.value === 'string' && validOptIds.has(item.solution.value)
        ? item.solution.value
        : fallbackOptId,
    );

    const stmtRows: EditRichRow[] =
      item.statements && item.statements.length > 0
        ? item.statements.map((st) => ({
            text: st?.text ?? '',
            original: st,
          }))
        : [0, 1, 2, 3].map(() => ({ text: '' }));
    setEditQStatements(stmtRows);

    const solArr = Array.isArray(item.solution?.value) ? item.solution.value : [];
    setEditQStmtAnswers(stmtRows.map((_, i) => Boolean(solArr[i])));

    const matchRows: EditRichRow[] =
      item.items && item.items.length > 0
        ? item.items.map((it) => ({
            text: it?.text ?? '',
            original: it,
          }))
        : [0, 1, 2, 3].map(() => ({ text: '' }));
    setEditQMatchItems(matchRows);
    setEditQMatchAnswers(
      matchRows.map((_, i) => {
        const raw = typeof solArr[i] === 'string' ? String(solArr[i]) : '';
        if (raw && validOptIds.has(raw)) return raw;
        return optRows[i]?.id ?? fallbackOptId;
      }),
    );

    setEditQShortAnswer(typeof item.solution?.value === 'string' ? item.solution.value : '');
    const rawShortType = item.solution?.normalization ?? item.input?.kind;
    setEditQShortType(
      rawShortType === 'NUMBER' ? 'NUMBER' : rawShortType === 'EXACT' ? 'EXACT' : 'TEXT',
    );
    setEditQShortAccepted(
      Array.isArray(item.solution?.accepted)
        ? item.solution.accepted
            .map((v) => String(v).trim())
            .filter(Boolean)
            .join('; ')
        : '',
    );
    setActiveEditOptIdx(0);
    setActiveEditStmtIdx(0);
    editQOptionElRefs.current = [];
    editQStatementElRefs.current = [];
  }

  async function handleUpdateQuestion(e: FormEvent) {
    e.preventDefault();
    if (!editingQ) return;
    setEditQError('');
    if (!editQPrompt.trim()) {
      setEditQError('Nội dung câu hỏi không được để trống.');
      return;
    }
    if (editingQ.kind === 'SINGLE_CHOICE' && editQOptions.length < 2) {
      setEditQError('Câu trắc nghiệm phải có ít nhất 2 phương án.');
      return;
    }
    if (editingQ.kind === 'TRUE_FALSE' && editQStatements.length < 1) {
      setEditQError('Câu Đúng/Sai phải có ít nhất 1 mệnh đề.');
      return;
    }
    if (editingQ.kind === 'MATCHING' && (editQMatchItems.length < 1 || editQOptions.length < 1)) {
      setEditQError('Câu ghép cặp phải có ít nhất 1 vế trái và 1 phương án ghép.');
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const { image: existingPromptImage, ...restPrompt } = editingQ.prompt;
      const nextPrompt: RichContentData = {
        ...restPrompt,
        text: editQPrompt.trim(),
        ...(editQImageUrl
          ? {
              image: {
                src: editQImageUrl,
                alt:
                  existingPromptImage && existingPromptImage.src === editQImageUrl
                    ? existingPromptImage.alt
                    : 'Hình minh họa câu hỏi',
              },
            }
          : {}),
      };
      const payload: Record<string, unknown> = {
        difficulty: editQDifficulty,
        topic: editQTopic.trim(),
        prompt: nextPrompt,
        maxPoints: Number(editQPoints) || editingQ.maxPoints,
      };
      if (editingQ.kind === 'SINGLE_CHOICE') {
        const nextOptions = editQOptions.map((opt) => ({
          id: opt.id,
          content: {
            ...(opt.originalContent ?? {}),
            text: opt.text.trim() || `Phương án ${opt.id}`,
          },
        }));
        const validIds = new Set(nextOptions.map((o) => o.id));
        const resolvedCorrect = validIds.has(editQCorrectOpt)
          ? editQCorrectOpt
          : (nextOptions[0]?.id ?? 'A');
        payload.options = nextOptions;
        payload.solution = {
          value: resolvedCorrect,
          explanation: editQExplanation.trim(),
        };
      } else if (editingQ.kind === 'TRUE_FALSE') {
        payload.statements = editQStatements.map((st, i) => ({
          ...(st.original ?? {}),
          text: st.text.trim() || `Mệnh đề ${i + 1}`,
        }));
        payload.solution = {
          value: editQStatements.map((_, i) => Boolean(editQStmtAnswers[i])),
          explanation: editQExplanation.trim(),
        };
      } else if (editingQ.kind === 'MATCHING') {
        const nextOptions = editQOptions.map((opt) => ({
          id: opt.id,
          content: {
            ...(opt.originalContent ?? {}),
            text: opt.text.trim() || `Phương án ${opt.id}`,
          },
        }));
        const validIds = new Set(nextOptions.map((o) => o.id));
        const fallbackId = nextOptions[0]?.id ?? 'A';
        payload.items = editQMatchItems.map((it, i) => ({
          ...(it.original ?? {}),
          text: it.text.trim() || `Mục ${i + 1}`,
        }));
        payload.options = nextOptions;
        payload.solution = {
          value: editQMatchItems.map((_, i) => {
            const ans = editQMatchAnswers[i] ?? '';
            return validIds.has(ans) ? ans : fallbackId;
          }),
          explanation: editQExplanation.trim(),
        };
      } else if (editingQ.kind === 'SHORT_ANSWER') {
        const preservedAudioInput = editingQ.input?.kind === 'AUDIO';
        payload.input = {
          kind: preservedAudioInput ? 'AUDIO' : editQShortType === 'NUMBER' ? 'NUMBER' : 'TEXT',
          maxLength: editingQ.input?.maxLength ?? 50,
        };
        const parsedAccepted = Array.from(
          new Set(
            editQShortAccepted
              .split(';')
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ).slice(0, 20);
        payload.solution = {
          value: editQShortAnswer.trim(),
          normalization: editQShortType,
          explanation: editQExplanation.trim(),
          ...(parsedAccepted.length > 0 ? { accepted: parsedAccepted } : {}),
        };
      } else {
        if (editingQ.input) {
          payload.input = editingQ.input;
        }
        payload.solution = {
          value: editQShortAnswer.trim() || 'Chấm tự luận theo hướng dẫn.',
          explanation: editQExplanation.trim(),
        };
      }

      await api(`/admin/questions/${editingQ.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      showMsg('success', 'Đã cập nhật câu hỏi thành công.');
      closeEditQuestion();
      refreshAll();
    } catch (err) {
      setEditQError(err instanceof Error ? err.message : 'Cập nhật câu hỏi thất bại.');
    } finally {
      setBusy(false);
    }
  }

  function applyGeneratorMatrixPreset(
    nextType: ContinuousType,
    nextSubject: string,
    announce = false,
  ) {
    const built = buildBlueprintFromPreset(nextType, nextSubject);
    setGenMinutes(built.minutes);
    setGenBlueprint(built.blueprint);
    if (announce) {
      showMsg('success', `Đã áp dụng: ${built.standardNote}`);
    }
  }

  function applyAvailablePreset() {
    const avail = genAvailabilityQuery.data?.availability ?? {};
    const preset = getSubjectMatrixPreset(genType, genSubject);
    const presetByKind = new Map(preset.rules.map((r) => [r.kind, r]));
    setGenMinutes(preset.minutes);
    const nextBp = {} as GenBlueprintMap;
    for (const kind of ALL_KINDS) {
      const rule = presetByKind.get(kind);
      const cap = rule?.count ?? 0;
      nextBp[kind] = {
        count: Math.min(cap, avail[kind] ?? 0),
        difficulty: 'ALL',
        topic: '',
        ...(rule
          ? { pointsPerQuestion: rule.pointsPerQuestion, sectionTitle: rule.sectionTitle }
          : {}),
      };
    }
    setGenBlueprint(nextBp);
  }

  async function handleCopyGeneratedSeed(seedValue: string) {
    try {
      await navigator.clipboard.writeText(seedValue);
      setCopiedSeed(true);
      setTimeout(() => setCopiedSeed(false), 1800);
    } catch {
      showMsg('error', 'Không sao chép được mã hạt giống.');
    }
  }

  async function handleGenerateExam(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    const blueprint = orderedGenKinds
      .map((kind) => ({
        kind,
        count: Number(genBlueprint[kind].count) || 0,
        difficulty: genBlueprint[kind].difficulty,
        ...(genBlueprint[kind].topic.trim() ? { topic: genBlueprint[kind].topic.trim() } : {}),
        ...(genBlueprint[kind].pointsPerQuestion !== undefined
          ? { pointsPerQuestion: genBlueprint[kind].pointsPerQuestion }
          : {}),
        ...(genBlueprint[kind].sectionTitle
          ? { sectionTitle: genBlueprint[kind].sectionTitle }
          : {}),
      }))
      .filter((r) => r.count > 0);

    if (!blueprint.length) {
      showMsg('error', 'Vui lòng chọn ít nhất 1 dạng câu hỏi có số lượng lớn hơn 0.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{
        id: string;
        title: string;
        questionCount: number;
        maxPoints: number;
        seed?: string;
        variantCount?: number;
        distinctQuestionCount?: number;
        variants?: Array<{ variantCode: number | null }>;
      }>('/admin/exams/generate', {
        method: 'POST',
        body: JSON.stringify({
          title: genTitle.trim(),
          typeCode: genType,
          subjectSlug: genSubject,
          year: new Date().getFullYear(),
          difficulty: genDifficulty,
          minutes: Number(genMinutes) || 90,
          published: isSuperAdmin ? genPublished : false,
          variantCount: Math.max(1, Math.min(24, Number(genVariantCount) || 1)),
          variantMode: genVariantMode,
          shuffleOptions: genShuffleOptions,
          startCode: Number(genStartCode) || 101,
          ...(genSeed.trim() ? { seed: genSeed.trim() } : {}),
          blueprint,
        }),
      });
      setLastGeneratedSeed(res.seed ?? null);
      setCopiedSeed(false);
      const codes = (res.variants ?? [])
        .map((v) => v.variantCode)
        .filter((c): c is number => c !== null);
      const draftApprovalNote = !isSuperAdmin
        ? ' Đề được tạo ở trạng thái Bản nháp — vui lòng vào Ngân hàng đề thi để gửi duyệt trước khi sử dụng.'
        : '';
      showMsg(
        'success',
        codes.length > 1
          ? `Đã sinh ${codes.length} mã đề (${codes.join(', ')}) cho "${res.title}" · ${res.questionCount} câu, ${res.maxPoints} điểm mỗi đề · dùng ${res.distinctQuestionCount ?? res.questionCount} câu khác nhau từ ngân hàng.${draftApprovalNote}`
          : `Đã sinh đề "${res.title}" (${res.questionCount} câu, ${res.maxPoints} điểm).${
              isSuperAdmin
                ? ' Bạn có thể xem và quản lý trong mục Ngân hàng đề thi.'
                : draftApprovalNote
            }`,
      );
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Sinh đề thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    if (!isSuperAdmin && !newUserOnlineClassId) {
      showMsg(
        'error',
        'Giáo viên cần chọn lớp học trực tuyến do mình phụ trách khi tạo tài khoản học sinh.',
      );
      return;
    }
    setBusy(true);
    try {
      await api('/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          fullName: newFullName.trim(),
          password: newPassword,
          roles: [newRole],
          ...(newUserOnlineClassId ? { onlineClassId: newUserOnlineClassId } : {}),
          ...(isSuperAdmin && newUserGrade ? { grade: Number(newUserGrade) } : {}),
          ...(isSuperAdmin && newUserClassName.trim()
            ? { className: newUserClassName.trim() }
            : {}),
          ...(newUserEmail.trim() ? { email: newUserEmail.trim() } : {}),
        }),
      });
      showMsg(
        'success',
        `Đã tạo tài khoản "${newUsername.trim()}" (${ROLE_LABELS[newRole] ?? newRole}).`,
      );
      setNewUsername('');
      setNewFullName('');
      setNewPassword('');
      setNewUserGrade('');
      setNewUserClassName('');
      setNewUserEmail('');
      if (isSuperAdmin) setNewUserOnlineClassId('');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể tạo tài khoản.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleUserActive(u: AdminUserRow) {
    if (!isSuperAdmin) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !u.active }),
      });
      showMsg('success', `Đã ${!u.active ? 'mở khóa' : 'khóa'} tài khoản "${u.username}".`);
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Cập nhật thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleUserExamAccess(u: AdminUserRow) {
    if (!isSuperAdmin) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ examAccess: !u.examAccess }),
      });
      showMsg(
        'success',
        `Đã ${!u.examAccess ? 'cấp quyền làm đề' : 'thu hồi quyền làm đề'} cho "${u.fullName}".`,
      );
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Cập nhật quyền thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkAccess(payload: {
    examAccess: boolean;
    grade?: number;
    className?: string;
    allStudents?: boolean;
  }) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ affected: number; examAccess: boolean }>('/admin/users/bulk-access', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showMsg(
        'success',
        `Đã ${res.examAccess ? 'mở quyền làm đề' : 'thu hồi quyền làm đề'} cho ${res.affected} học sinh.`,
      );
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Cập nhật hàng loạt thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function openExamAccessEditor(examId: string) {
    if (accessExamId === examId) {
      setAccessExamId(null);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const cfg = await api<ExamAccessConfig>(`/admin/exams/${examId}/access`);
      setAccessExamId(examId);
      setAccessModeDraft(cfg.accessMode);
      setAccessGradesDraft(cfg.grades);
      setAccessClassesDraft(
        Array.from(new Set(cfg.classNames.map((c) => c.trim().toUpperCase()).filter(Boolean))),
      );
      setAccessUserIdsDraft(cfg.users.map((u) => u.id));
    } catch (err) {
      showMsg(
        'error',
        err instanceof Error ? err.message : 'Không tải được cấu hình phân quyền đề.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveExamAccess() {
    if (!accessExamId) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/exams/${accessExamId}/access`, {
        method: 'POST',
        body: JSON.stringify({
          accessMode: accessModeDraft,
          grades: accessModeDraft === 'RESTRICTED' ? accessGradesDraft : [],
          classNames:
            accessModeDraft === 'RESTRICTED'
              ? Array.from(
                  new Set(accessClassesDraft.map((c) => c.trim().toUpperCase()).filter(Boolean)),
                )
              : [],
          userIds: accessModeDraft === 'RESTRICTED' ? accessUserIdsDraft : [],
        }),
      });
      showMsg('success', 'Đã lưu cấu hình phân quyền truy cập đề thi.');
      setAccessExamId(null);
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không lưu được phân quyền đề.');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetPassword(u: AdminUserRow) {
    if (!isSuperAdmin) return;
    if (resetPasswordVal.length < 8) {
      showMsg('error', 'Mật khẩu mới cần tối thiểu 8 ký tự.');
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ password: resetPasswordVal }),
      });
      showMsg('success', `Đã đặt lại mật khẩu cho "${u.username}".`);
      setResetUserId(null);
      setResetPasswordVal('');
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Đặt lại mật khẩu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  const bankTotalPages = Math.max(1, Math.ceil((bankQuery.data?.total ?? 0) / 20));
  const userTotalPages = Math.max(1, Math.ceil((usersQuery.data?.total ?? 0) / 25));
  const gradingTotalPages = Math.max(1, Math.ceil((attemptsQuery.data?.total ?? 0) / 25));
  const auditTotalPages = Math.max(1, Math.ceil((auditLogsQuery.data?.total ?? 0) / 20));

  useEffect(() => {
    if (bankQuery.data && bankPage > bankTotalPages) setBankPage(bankTotalPages);
  }, [bankQuery.data, bankPage, bankTotalPages]);

  useEffect(() => {
    if (usersQuery.data && userPage > userTotalPages) setUserPage(userTotalPages);
  }, [usersQuery.data, userPage, userTotalPages]);

  useEffect(() => {
    if (attemptsQuery.data && gradingPage > gradingTotalPages) setGradingPage(gradingTotalPages);
  }, [attemptsQuery.data, gradingPage, gradingTotalPages]);

  useEffect(() => {
    if (auditLogsQuery.data && auditPage > auditTotalPages) setAuditPage(auditTotalPages);
  }, [auditLogsQuery.data, auditPage, auditTotalPages]);

  if (user.isPending) {
    return (
      <div className="container admin-shell">
        <p>Đang kiểm tra phiên đăng nhập...</p>
      </div>
    );
  }

  if (user.isError) {
    return (
      <div className="container admin-shell">
        <Failure
          message="Không thể kiểm tra tài khoản. Vui lòng kiểm tra kết nối mạng và thử lại."
          onRetry={() => void user.refetch()}
        />
      </div>
    );
  }

  if (!user.data) {
    return (
      <div className="container admin-shell">
        <h1>Quản trị hệ thống</h1>
        <p className="admin-lead">
          Đăng nhập bằng tài khoản Quản trị viên hoặc Giáo viên để quản lý đề thi, ngân hàng câu hỏi
          và tài khoản thí sinh.
        </p>
        <Link className="button button-primary" href="/login?next=/admin">
          Đăng nhập
        </Link>
      </div>
    );
  }

  if (!isAdmin) {
    return null;
  }

  const subjects = subjectsQuery.data ?? subjectsForTypeFilter(bankType);
  const genSubjects = genSubjectsQuery.data ?? subjectsForTypeFilter(genType);
  const avail = genAvailabilityQuery.data?.availability ?? {};
  const genPresetRules = new Map(
    getSubjectMatrixPreset(genType, genSubject).rules.map((r) => [r.kind, r.pointsPerQuestion]),
  );
  const totalGenQuestions = ALL_KINDS.reduce(
    (sum, k) => sum + (Number(genBlueprint[k].count) || 0),
    0,
  );
  const totalGenPoints = Number(
    ALL_KINDS.reduce(
      (sum, k) =>
        sum +
        (Number(genBlueprint[k].count) || 0) *
          (genBlueprint[k].pointsPerQuestion ?? genPresetRules.get(k) ?? KIND_POINTS[k]),
      0,
    ).toFixed(2),
  );
  const hasShortage = ALL_KINDS.some((k) => (Number(genBlueprint[k].count) || 0) > (avail[k] ?? 0));

  const TAB_TITLES: Record<AdminTab, { title: string; subtitle: string }> = {
    overview: {
      title: 'Tổng quan hệ thống',
      subtitle: 'Thống kê hoạt động hệ thống',
    },
    contests: {
      title: 'Quản lý kỳ thi',
      subtitle: 'Quản lý lịch thi, khung giờ, mã truy cập và bảng xếp hạng',
    },
    grading: {
      title: 'Chấm bài',
      subtitle: 'Chấm điểm tự luận, ghi nhận xét và theo dõi kết quả bài làm của học sinh',
    },
    exams: {
      title: 'Ngân hàng đề thi',
      subtitle: 'Kho lưu trữ đề thi đã nhập và sinh ngẫu nhiên để gắn vào kỳ thi',
    },
    'online-classes': {
      title: isSuperAdmin ? 'Lớp học trực tuyến' : 'Lớp học của tôi',
      subtitle: isSuperAdmin
        ? 'Quản lý lớp học, lịch học, học sinh và video xem lại'
        : 'Danh sách lớp bạn phụ trách và lịch các buổi học',
    },
    discussions: {
      title: 'Trao đổi với giáo viên',
      subtitle:
        'Tiếp nhận và giải đáp thắc mắc chung và câu hỏi trong chế độ luyện tập của học sinh',
    },
    'exam-settings': {
      title: 'Cài đặt hệ thống',
      subtitle: 'Bật/tắt chế độ bảo trì và quản lý hiển thị các loại kỳ thi',
    },
    bank: {
      title: 'Ngân hàng câu hỏi',
      subtitle: 'Quản lý câu hỏi theo môn, dạng bài và độ khó',
    },
    generator: {
      title: 'Sinh đề thi ngẫu nhiên',
      subtitle: 'Tạo đề mới từ ngân hàng câu hỏi theo ma trận',
    },
    users: {
      title: 'Tài khoản & Phân quyền',
      subtitle: 'Quản lý tài khoản và quyền làm đề theo khối, lớp',
    },
    security: {
      title: isSuperAdmin ? 'Bảo mật & Chống dùng chung' : 'Chuyển máy thi',
      subtitle: isSuperAdmin
        ? 'Duyệt chuyển máy thi, giám sát phiên hoạt động, cảnh báo rủi ro, watermark và MFA'
        : 'Duyệt yêu cầu chuyển thiết bị khi đang thi của học sinh thuộc các lớp bạn phụ trách',
    },
  };

  const NAV_GROUPS: Array<{
    label: string;
    items: Array<{ id: AdminTab; label: string; icon: typeof BarChart3 }>;
  }> = isSuperAdmin
    ? [
        {
          label: 'TỔNG QUAN',
          items: [{ id: 'overview', label: 'Tổng quan', icon: BarChart3 }],
        },
        {
          label: 'GIẢNG DẠY & THI CỬ',
          items: [
            { id: 'contests', label: 'Quản lý kỳ thi', icon: Trophy },
            { id: 'grading', label: 'Chấm bài', icon: FileCheck2 },
            { id: 'online-classes', label: 'Lớp học trực tuyến', icon: GraduationCap },
            { id: 'discussions', label: 'Trao đổi với giáo viên', icon: MessageSquare },
          ],
        },
        {
          label: 'KHO ĐỀ & NGÂN HÀNG',
          items: [
            { id: 'exams', label: 'Ngân hàng đề thi', icon: FileText },
            { id: 'bank', label: 'Ngân hàng câu hỏi', icon: Database },
            { id: 'generator', label: 'Sinh đề ngẫu nhiên', icon: Shuffle },
          ],
        },
        {
          label: 'HỆ THỐNG & PHÂN QUYỀN',
          items: [
            { id: 'users', label: 'Tài khoản & Phân quyền', icon: Users },
            { id: 'security', label: 'Bảo mật & Chống dùng chung', icon: ShieldCheck },
            {
              id: 'exam-settings' as const,
              label: 'Cài đặt hệ thống',
              icon: SlidersHorizontal,
            },
          ],
        },
      ]
    : [
        {
          label: 'GIẢNG DẠY & THI CỬ',
          items: [
            { id: 'online-classes', label: 'Lớp học của tôi', icon: GraduationCap },
            { id: 'grading', label: 'Chấm bài', icon: FileCheck2 },
            { id: 'contests', label: 'Quản lý kỳ thi', icon: Trophy },
            { id: 'discussions', label: 'Trao đổi với giáo viên', icon: MessageSquare },
            { id: 'security', label: 'Chuyển máy thi', icon: ShieldCheck },
          ],
        },
        {
          label: 'KHO ĐỀ & NGÂN HÀNG',
          items: [
            { id: 'exams', label: 'Ngân hàng đề thi', icon: FileText },
            { id: 'bank', label: 'Ngân hàng câu hỏi', icon: Database },
            { id: 'generator', label: 'Sinh đề ngẫu nhiên', icon: Shuffle },
          ],
        },
        {
          label: 'QUẢN LÝ HỌC SINH',
          items: [{ id: 'users', label: 'Học sinh & Phân quyền', icon: Users }],
        },
      ];

  const examFilterSubjects = subjectsForTypeFilter(examTypeFilter);
  const bankFilterSubjects = subjectsForTypeFilter(bankTypeFilter);

  return (
    <div className="admin-layout">
      <div
        className={`admin-backdrop ${mobileDrawerOpen ? 'mobile-open' : ''}`}
        onClick={() => setMobileDrawerOpen(false)}
      />
      <aside
        className={`admin-sidebar ${sidebarCollapsed ? 'collapsed' : ''} ${mobileDrawerOpen ? 'mobile-open' : ''}`}
        aria-label="Điều hướng quản trị"
      >
        <div className="admin-sidebar-top">
          {(!sidebarCollapsed || mobileDrawerOpen) && (
            <div style={{ minWidth: 0 }}>
              <span className="admin-sidebar-brand">
                {isSuperAdmin ? 'Quản trị hệ thống' : 'Không gian Giáo viên'}
              </span>
              {mobileDrawerOpen && user.data?.fullName && (
                <span className="admin-subtext" style={{ marginTop: '2px' }}>
                  {user.data.fullName}
                </span>
              )}
            </div>
          )}
          <button
            ref={drawerCloseBtnRef}
            type="button"
            className="icon-button"
            aria-label={
              mobileDrawerOpen
                ? 'Đóng danh mục quản trị'
                : sidebarCollapsed
                  ? 'Mở rộng thanh điều hướng'
                  : 'Thu gọn thanh điều hướng'
            }
            onClick={() => {
              if (mobileDrawerOpen) setMobileDrawerOpen(false);
              else setSidebarCollapsed((v) => !v);
            }}
          >
            {mobileDrawerOpen ? (
              <X size={18} aria-hidden="true" />
            ) : sidebarCollapsed ? (
              <ChevronRight size={18} aria-hidden="true" />
            ) : (
              <ChevronLeft size={18} aria-hidden="true" />
            )}
          </button>
        </div>
        <nav className="admin-sidebar-nav" aria-label="Chức năng quản trị">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {(!sidebarCollapsed || mobileDrawerOpen) && (
                <div className="admin-nav-group-label">{group.label}</div>
              )}
              <div className="admin-nav-items">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="admin-nav-btn"
                      aria-current={isActive ? 'page' : undefined}
                      style={
                        isActive
                          ? {
                              background: 'var(--soft-blue)',
                              color: 'var(--primary)',
                              fontWeight: 600,
                            }
                          : undefined
                      }
                      title={item.label}
                      onClick={() => selectTab(item.id)}
                    >
                      <Icon size={18} aria-hidden="true" />
                      {(!sidebarCollapsed || mobileDrawerOpen) && (
                        <>
                          <span>{item.label}</span>
                          {item.id === 'grading' && pendingGradingCount > 0 && (
                            <span className="admin-nav-badge">{pendingGradingCount}</span>
                          )}
                          {item.id === 'discussions' && openDiscussionsCount > 0 && (
                            <span className="admin-nav-badge">{openDiscussionsCount}</span>
                          )}
                          {item.id === 'users' && pendingEnrollmentCount > 0 && (
                            <span className="admin-nav-badge">{pendingEnrollmentCount}</span>
                          )}
                          {item.id === 'security' && securityBadgeCount > 0 && (
                            <span className="admin-nav-badge">{securityBadgeCount}</span>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      <div className="admin-mobile-bar">
        <button
          ref={mobileMenuTriggerRef}
          type="button"
          className="button button-secondary button-small"
          aria-expanded={mobileDrawerOpen}
          onClick={() => setMobileDrawerOpen(true)}
        >
          <Menu size={16} aria-hidden="true" /> Danh mục quản trị
        </button>
        <strong>{TAB_TITLES[tab].title}</strong>
      </div>

      <div className="admin-main">
        <header className="admin-header">
          <div>
            <h1>{TAB_TITLES[tab].title}</h1>
            <p className="admin-header-sub">{TAB_TITLES[tab].subtitle}</p>
          </div>
          {isSuperAdmin && tab === 'bank' && (
            <div className="admin-actions-inline">
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => void handleSyncFromExams()}
              >
                <RefreshCw size={15} /> Đồng bộ câu hỏi
              </button>
            </div>
          )}
        </header>

        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`admin-notice admin-notice-${notice.kind}`}
          >
            {notice.text}
          </div>
        )}

        {/* TAB 1: OVERVIEW (ADMIN ONLY) */}
        {isSuperAdmin && tab === 'overview' && (
          <>
            {overviewQuery.isPending ? (
              <p>Đang tải thống kê...</p>
            ) : overviewQuery.error ? (
              <Failure message={overviewQuery.error.message} />
            ) : overviewQuery.data ? (
              <>
                <section className="admin-metric-strip" aria-label="Thống kê tổng quan">
                  <div className="admin-metric-cell">
                    <span>Tổng đề thi</span>
                    <strong>{overviewQuery.data.stats.totalExams.toLocaleString('vi-VN')}</strong>
                    <small>
                      {overviewQuery.data.stats.publishedExams} công khai ·{' '}
                      {overviewQuery.data.stats.draftExams} nháp
                    </small>
                  </div>
                  <div className="admin-metric-cell">
                    <span>Ngân hàng câu hỏi</span>
                    <strong>
                      {overviewQuery.data.stats.totalQuestions.toLocaleString('vi-VN')}
                    </strong>
                    <small>Sẵn sàng sinh đề</small>
                  </div>
                  <div className="admin-metric-cell">
                    <span>Tổng tài khoản</span>
                    <strong>{overviewQuery.data.stats.totalUsers.toLocaleString('vi-VN')}</strong>
                    <small>
                      {overviewQuery.data.stats.allowedUsers.toLocaleString('vi-VN')} được làm đề
                    </small>
                  </div>
                  <div className="admin-metric-cell">
                    <span>Lượt làm bài</span>
                    <strong>
                      {overviewQuery.data.stats.totalAttempts.toLocaleString('vi-VN')}
                    </strong>
                    <small>{overviewQuery.data.stats.inProgressAttempts} đang làm</small>
                  </div>
                </section>

                <div className="admin-overview-cols">
                  <section className="admin-panel">
                    <h2>Phân bố Ngân hàng câu hỏi</h2>
                    {overviewQuery.data.questionsByKind.length ? (
                      <div className="admin-list-stack">
                        {overviewQuery.data.questionsByKind.map((x) => (
                          <div className="admin-list-row" key={x.kind}>
                            <strong>{KIND_LABELS[x.kind as QuestionKind] ?? x.kind}</strong>
                            <span className="admin-tag">{x.count} câu</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="admin-lead">
                        Ngân hàng câu hỏi hiện chưa có dữ liệu. Vào mục{' '}
                        <strong>Ngân hàng câu hỏi</strong> để đồng bộ hoặc thêm mới.
                      </p>
                    )}
                  </section>

                  <section className="admin-panel">
                    <div className="admin-panel-head">
                      <h2>Nhật ký hoạt động gần đây</h2>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => {
                          setAuditPage(1);
                          setAuditModalOpen(true);
                        }}
                      >
                        <History size={14} aria-hidden="true" /> Nhật ký hệ thống
                      </button>
                    </div>
                    <div className="admin-list-stack">
                      {overviewQuery.data.recentLogs.slice(0, 8).map((l) => (
                        <div className="admin-list-row" key={l.id}>
                          <div>
                            <strong>{l.actor}</strong>
                            <span className="admin-subtext">
                              {formatDateTimeShort(l.createdAt)}
                            </span>
                          </div>
                          <span className="admin-tag">{formatAuditEventLabel(l.event)}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              </>
            ) : null}
          </>
        )}

        {/* TAB 2: EXAM BANK */}
        {tab === 'exams' &&
          (() => {
            const filteredExams = examsQuery.data?.items ?? [];
            return (
              <>
                <section className="admin-panel">
                  <div className="admin-panel-head">
                    <h2>
                      Kho đề thi{' '}
                      {!examsQuery.isPending && (
                        <span className="admin-tag admin-tag-muted">{filteredExams.length} đề</span>
                      )}
                    </h2>
                    <div className="admin-panel-head-actions">
                      <button
                        type="button"
                        className="button button-primary button-small"
                        onClick={() => selectTab('generator')}
                      >
                        <Shuffle size={14} aria-hidden="true" /> Sinh đề ngẫu nhiên
                      </button>
                    </div>
                  </div>
                  <div className="admin-toolbar">
                    <input
                      className="admin-input"
                      aria-label="Tìm kiếm đề thi theo tên"
                      style={{ minWidth: '220px', flex: '1 1 220px', maxWidth: '320px' }}
                      placeholder="Tìm theo tên đề..."
                      value={examSearch}
                      onChange={(e) => setExamSearch(e.target.value)}
                    />
                    <select
                      className="admin-select"
                      aria-label="Lọc theo loại kỳ thi"
                      value={examTypeFilter}
                      onChange={(e) => {
                        setExamTypeFilter(e.target.value);
                        setExamSubject('');
                      }}
                    >
                      <option value="">Tất cả loại kỳ thi</option>
                      {EXAM_TYPE_FILTER_OPTIONS.map((code) => (
                        <option key={code} value={code}>
                          {formatExamCode(code)}
                        </option>
                      ))}
                    </select>
                    <select
                      className="admin-select"
                      aria-label="Lọc theo môn học"
                      value={examSubject}
                      onChange={(e) => setExamSubject(e.target.value)}
                    >
                      <option value="">Tất cả môn học</option>
                      {examFilterSubjects.map((s) => (
                        <option key={s.slug} value={s.slug}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="admin-select"
                      aria-label="Lọc theo trạng thái vòng đời"
                      value={examLifecycleFilter}
                      onChange={(e) =>
                        setExamLifecycleFilter(
                          e.target.value as
                            '' | 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED',
                        )
                      }
                    >
                      <option value="">Tất cả vòng đời</option>
                      <option value="DRAFT">Bản nháp</option>
                      <option value="REVIEW">Chờ duyệt</option>
                      <option value="APPROVED">Đã duyệt</option>
                      <option value="PUBLISHED">Đã xuất bản</option>
                      <option value="ARCHIVED">Đã lưu trữ</option>
                    </select>
                  </div>
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Đề thi</th>
                          <th>Kỳ thi / Môn</th>
                          <th>Cấu trúc</th>
                          <th className="admin-cell-num">Lượt thi</th>
                          <th>Trạng thái</th>
                          <th className="admin-cell-actions">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {examsQuery.isPending && (
                          <tr>
                            <td colSpan={6} className="admin-table-empty">
                              Đang tải danh sách đề thi...
                            </td>
                          </tr>
                        )}
                        {examsQuery.error && (
                          <tr>
                            <td colSpan={6} className="admin-table-empty">
                              Không tải được danh sách đề thi.{' '}
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => void examsQuery.refetch()}
                              >
                                Thử lại
                              </button>
                            </td>
                          </tr>
                        )}
                        {filteredExams.map((exam) => {
                          const currentLifecycle =
                            exam.lifecycleStatus ?? (exam.published ? 'PUBLISHED' : 'DRAFT');
                          const isRestrictedKind =
                            exam.kind === 'OFFICIAL' || exam.kind === 'INTERNAL';
                          const hasCode = Boolean(exam.accessCode || exam.hasAccessCode);

                          const lifecycleItems: RowMenuAction[] = [];
                          if (currentLifecycle === 'DRAFT') {
                            if (isSuperAdmin || !isRestrictedKind) {
                              lifecycleItems.push({
                                label: 'Gửi duyệt đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'REVIEW'),
                              });
                            }
                            if (isSuperAdmin) {
                              lifecycleItems.push({
                                label: 'Lưu trữ đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'ARCHIVED'),
                              });
                            }
                          } else if (currentLifecycle === 'REVIEW' && isSuperAdmin) {
                            lifecycleItems.push(
                              {
                                label: 'Phê duyệt đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'APPROVED'),
                              },
                              {
                                label: 'Trả về bản nháp',
                                onClick: () => void handleTransitionLifecycle(exam, 'DRAFT'),
                              },
                              {
                                label: 'Lưu trữ đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'ARCHIVED'),
                              },
                            );
                          } else if (currentLifecycle === 'APPROVED' && isSuperAdmin) {
                            lifecycleItems.push(
                              {
                                label: 'Xuất bản đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'PUBLISHED'),
                              },
                              {
                                label: 'Trả về bản nháp',
                                onClick: () => void handleTransitionLifecycle(exam, 'DRAFT'),
                              },
                              {
                                label: 'Lưu trữ đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'ARCHIVED'),
                              },
                            );
                          } else if (currentLifecycle === 'PUBLISHED' && isSuperAdmin) {
                            lifecycleItems.push(
                              {
                                label: 'Chuyển về bản nháp',
                                onClick: () => void handleTransitionLifecycle(exam, 'DRAFT'),
                              },
                              {
                                label: 'Lưu trữ đề',
                                onClick: () => void handleTransitionLifecycle(exam, 'ARCHIVED'),
                              },
                            );
                          } else if (currentLifecycle === 'ARCHIVED' && isSuperAdmin) {
                            lifecycleItems.push({
                              label: 'Khôi phục về bản nháp',
                              onClick: () => void handleTransitionLifecycle(exam, 'DRAFT'),
                            });
                          }

                          const canViewAnalytics = isSuperAdmin || !isRestrictedKind;
                          const canCloneOrExport =
                            isSuperAdmin || (exam.published && !isRestrictedKind);
                          const canOpenExam = isSuperAdmin || (exam.published && !isRestrictedKind);

                          return (
                            <tr key={exam.id}>
                              <td>
                                <strong>{exam.title}</strong>
                                <span className="admin-subtext">
                                  Năm {exam.year} ·{' '}
                                  {DIFFICULTY_LABELS[exam.difficulty] ?? exam.difficulty}
                                  {exam.accessCode
                                    ? ` · Mã: ${exam.accessCode}`
                                    : exam.hasAccessCode
                                      ? ' · Có mã truy cập'
                                      : ''}
                                  {exam.accessMode === 'RESTRICTED'
                                    ? ` · Giới hạn (${exam.grantCount})`
                                    : ''}
                                </span>
                              </td>
                              <td className="admin-cell-nowrap">
                                {formatExamCode(exam.typeCode)} · {exam.subjectName}
                              </td>
                              <td className="admin-cell-nowrap">
                                {exam.questionCount} câu · {exam.minutes} phút · {exam.maxPoints}đ
                              </td>
                              <td className="admin-cell-num">{exam.attemptCount}</td>
                              <td>
                                <div className="admin-tag-row">
                                  <span
                                    className={`admin-tag ${
                                      currentLifecycle === 'PUBLISHED'
                                        ? 'admin-tag-success'
                                        : currentLifecycle === 'REVIEW'
                                          ? 'admin-tag-warning'
                                          : currentLifecycle === 'APPROVED'
                                            ? 'admin-tag-info'
                                            : 'admin-tag-muted'
                                    }`}
                                  >
                                    {currentLifecycle === 'REVIEW'
                                      ? 'Chờ duyệt'
                                      : currentLifecycle === 'APPROVED'
                                        ? 'Đã duyệt'
                                        : currentLifecycle === 'ARCHIVED'
                                          ? 'Đã lưu trữ'
                                          : currentLifecycle === 'PUBLISHED'
                                            ? 'Đã xuất bản'
                                            : 'Bản nháp'}
                                  </span>
                                  <span
                                    className={`admin-tag ${exam.answersPublished ? 'admin-tag-info' : 'admin-tag-muted'}`}
                                  >
                                    {exam.answersPublished ? 'Đáp án: Công bố' : 'Đáp án: Ẩn'}
                                  </span>
                                  {exam.examEnded && (
                                    <span className="admin-tag admin-tag-warning">
                                      Luyện tập mở
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="admin-cell-actions">
                                <div className="admin-actions-inline">
                                  {canOpenExam && (
                                    <Link
                                      className="button button-secondary button-small"
                                      href={
                                        exam.typeCode === 'VSAT'
                                          ? `/vsat/exams/${exam.id}`
                                          : `/exams/${exam.id}`
                                      }
                                    >
                                      Mở đề
                                    </Link>
                                  )}
                                  {isSuperAdmin && currentLifecycle !== 'ARCHIVED' && (
                                    <button
                                      type="button"
                                      className="button button-secondary button-small"
                                      disabled={busy}
                                      onClick={() => void handleTogglePublish(exam)}
                                    >
                                      {exam.published ? 'Ẩn đề' : 'Xuất bản'}
                                    </button>
                                  )}
                                  <RowActionMenu
                                    disabled={busy}
                                    ariaLabel={`Thao tác khác cho ${exam.title}`}
                                    items={[
                                      {
                                        label: 'Thống kê đề',
                                        hidden: !canViewAnalytics,
                                        onClick: () => setAnalyticsExamId(exam.id),
                                      },
                                      { kind: 'divider' as const },
                                      {
                                        label: 'Xuất Word — Đề + Đáp án',
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleExportExamDoc(exam, 'word', 'both'),
                                      },
                                      {
                                        label: 'Xuất Word — Chỉ đề thi',
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleExportExamDoc(exam, 'word', 'exam'),
                                      },
                                      {
                                        label: 'Xuất Word — Chỉ đáp án',
                                        hidden: !canCloneOrExport,
                                        onClick: () =>
                                          void handleExportExamDoc(exam, 'word', 'answers'),
                                      },
                                      {
                                        label: 'Xuất PDF — Đề + Đáp án',
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleExportExamDoc(exam, 'pdf', 'both'),
                                      },
                                      {
                                        label: 'Xuất PDF — Chỉ đề thi',
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleExportExamDoc(exam, 'pdf', 'exam'),
                                      },
                                      {
                                        label: 'Xuất PDF — Chỉ đáp án',
                                        hidden: !canCloneOrExport,
                                        onClick: () =>
                                          void handleExportExamDoc(exam, 'pdf', 'answers'),
                                      },
                                      { kind: 'divider' as const },
                                      {
                                        label: exam.answersPublished
                                          ? 'Ẩn đáp án'
                                          : 'Công bố đáp án',
                                        hidden: !isSuperAdmin,
                                        onClick: () => void handleToggleAnswersPublished(exam),
                                      },
                                      {
                                        label: exam.examEnded ? 'Mở lại kỳ thi' : 'Kết thúc kỳ thi',
                                        hidden: !isSuperAdmin,
                                        onClick: () => void handleToggleExamEnded(exam),
                                      },
                                      {
                                        label: hasCode ? 'Đổi mã truy cập' : 'Đặt mã truy cập',
                                        hidden: !isSuperAdmin,
                                        onClick: () => void handleSetAccessCode(exam),
                                      },
                                      {
                                        label: 'Phân quyền truy cập',
                                        hidden: !isSuperAdmin,
                                        onClick: () => void openExamAccessEditor(exam.id),
                                      },
                                      ...(lifecycleItems.length > 0
                                        ? [{ kind: 'divider' as const }, ...lifecycleItems]
                                        : []),
                                      {
                                        label: 'Nhân bản đề',
                                        dividerBefore: true,
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleCloneExam(exam),
                                      },
                                      {
                                        label: 'Xuất JSON đề thi',
                                        hidden: !canCloneOrExport,
                                        onClick: () => void handleExportExamJson(exam),
                                      },
                                    ]}
                                  />
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {!examsQuery.isPending && !examsQuery.error && !filteredExams.length && (
                          <tr>
                            <td colSpan={6} className="admin-table-empty">
                              Chưa có đề thi phù hợp trong ngân hàng đề thi.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isSuperAdmin && accessExamId && (
                    <div className="admin-access-editor">
                      <h3>
                        Phân quyền đề thi:{' '}
                        {(examsQuery.data?.items ?? []).find((ex) => ex.id === accessExamId)
                          ?.title ?? ''}
                      </h3>
                      <div className="admin-toolbar">
                        <label className="admin-checkbox">
                          <input
                            type="radio"
                            name="examAccessMode"
                            checked={accessModeDraft === 'OPEN_TO_ALLOWED'}
                            onChange={() => setAccessModeDraft('OPEN_TO_ALLOWED')}
                          />
                          Mở cho mọi học sinh đã được cấp quyền làm đề
                        </label>
                        <label className="admin-checkbox">
                          <input
                            type="radio"
                            name="examAccessMode"
                            checked={accessModeDraft === 'RESTRICTED'}
                            onChange={() => setAccessModeDraft('RESTRICTED')}
                          />
                          Chỉ định riêng Khối / Lớp được làm đề này
                        </label>
                      </div>
                      {accessModeDraft === 'RESTRICTED' && (
                        <>
                          <div className="admin-toolbar">
                            <strong>Chọn Khối:</strong>
                            {[10, 11, 12].map((g) => (
                              <label className="admin-checkbox" key={g}>
                                <input
                                  type="checkbox"
                                  checked={accessGradesDraft.includes(g)}
                                  onChange={(e) =>
                                    setAccessGradesDraft(
                                      e.target.checked
                                        ? [...accessGradesDraft, g]
                                        : accessGradesDraft.filter((x) => x !== g),
                                    )
                                  }
                                />
                                Khối {g}
                              </label>
                            ))}
                          </div>
                          <div className="admin-field admin-field-block">
                            <span
                              id={`${idPrefix}-access-classes-label`}
                              style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text)' }}
                            >
                              Chọn Lớp cụ thể ({accessClassesDraft.length} lớp đã chọn)
                            </span>
                            <div
                              className="admin-class-grid"
                              role="group"
                              aria-labelledby={`${idPrefix}-access-classes-label`}
                            >
                              {(usersQuery.data?.summary.classes ?? []).map((c) => {
                                const upperClass = c.className.trim().toUpperCase();
                                const selected = accessClassesDraft.some(
                                  (x) => x.toUpperCase() === upperClass,
                                );
                                return (
                                  <button
                                    key={c.className}
                                    type="button"
                                    className="admin-class-chip"
                                    aria-pressed={selected}
                                    onClick={() =>
                                      setAccessClassesDraft(
                                        selected
                                          ? accessClassesDraft.filter(
                                              (x) => x.toUpperCase() !== upperClass,
                                            )
                                          : [...accessClassesDraft, upperClass],
                                      )
                                    }
                                  >
                                    {c.className}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </>
                      )}
                      <div className="admin-submit-row">
                        <button
                          type="button"
                          className="button button-primary button-small"
                          disabled={busy}
                          onClick={() => void handleSaveExamAccess()}
                        >
                          Lưu phân quyền đề
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => setAccessExamId(null)}
                        >
                          Đóng
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            );
          })()}

        {/* TAB: GRADING (TEACHER & ADMIN) */}
        {tab === 'grading' &&
          (() => {
            const filteredAttempts = attemptsQuery.data?.items ?? [];
            const stats = attemptsQuery.data?.stats;
            const pendingCount = stats?.pendingCount ?? 0;
            const gradedCount = stats?.gradedCount ?? 0;
            const inProgressCount = stats?.inProgressCount ?? 0;
            const totalCount = stats?.totalCount ?? filteredAttempts.length;
            const examOptions = gradingExamsQuery.data?.items ?? [];

            const exportParams = new URLSearchParams({ filter: gradingFilter });
            if (gradingExamId) exportParams.set('examId', gradingExamId);
            if (debouncedGradingSearch.trim()) exportParams.set('q', debouncedGradingSearch.trim());
            const exportHref = `/api/v1/admin/attempts/export?${exportParams.toString()}`;

            return (
              <>
                <div className="admin-metric-strip">
                  <div className="admin-metric-cell">
                    <span className="admin-metric-label">Chờ chấm tự luận</span>
                    <strong
                      className="admin-metric-value"
                      style={pendingCount > 0 ? { color: 'var(--portal-error)' } : undefined}
                    >
                      {pendingCount}
                    </strong>
                    <span className="admin-metric-sub">Cần giáo viên chấm điểm &amp; nhận xét</span>
                  </div>
                  <div className="admin-metric-cell">
                    <span className="admin-metric-label">Đã chấm hoàn tất</span>
                    <strong className="admin-metric-value">{gradedCount}</strong>
                    <span className="admin-metric-sub">Đã có điểm tổng kết</span>
                  </div>
                  <div className="admin-metric-cell">
                    <span className="admin-metric-label">Đang làm bài</span>
                    <strong className="admin-metric-value">{inProgressCount}</strong>
                    <span className="admin-metric-sub">Học sinh chưa nộp bài</span>
                  </div>
                </div>

                <section className="admin-panel">
                  <div className="admin-panel-head">
                    <div className="admin-seg-control" role="tablist" aria-label="Lọc bài làm">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={gradingFilter === 'PENDING'}
                        onClick={() => {
                          setGradingFilter('PENDING');
                          setGradingPage(1);
                        }}
                      >
                        Chờ chấm ({pendingCount})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={gradingFilter === 'ALL'}
                        onClick={() => {
                          setGradingFilter('ALL');
                          setGradingPage(1);
                        }}
                      >
                        Tất cả ({totalCount})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={gradingFilter === 'GRADED'}
                        onClick={() => {
                          setGradingFilter('GRADED');
                          setGradingPage(1);
                        }}
                      >
                        Đã chấm ({gradedCount})
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={gradingFilter === 'IN_PROGRESS'}
                        onClick={() => {
                          setGradingFilter('IN_PROGRESS');
                          setGradingPage(1);
                        }}
                      >
                        Đang làm ({inProgressCount})
                      </button>
                    </div>
                    <div className="admin-panel-head-actions">
                      <a
                        className="button button-secondary button-small"
                        href={exportHref}
                        download
                      >
                        Xuất Excel (CSV)
                      </a>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => void attemptsQuery.refetch()}
                      >
                        Tải lại
                      </button>
                    </div>
                  </div>

                  <div className="admin-toolbar">
                    <input
                      className="admin-input"
                      aria-label="Tìm kiếm bài làm theo tên học sinh, tài khoản hoặc lớp"
                      maxLength={120}
                      style={{ minWidth: '240px', flex: '1 1 240px', maxWidth: '360px' }}
                      placeholder="Tìm tên học sinh, tài khoản hoặc lớp..."
                      value={gradingSearch}
                      onChange={(e) => {
                        setGradingSearch(e.target.value);
                        setGradingPage(1);
                      }}
                    />
                    <select
                      className="admin-select"
                      aria-label="Lọc theo đề thi"
                      value={gradingExamId}
                      onChange={(e) => {
                        setGradingExamId(e.target.value);
                        setGradingPage(1);
                      }}
                    >
                      <option value="">Tất cả đề thi</option>
                      {examOptions.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          [{formatExamCode(ex.typeCode)}] {ex.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Thí sinh</th>
                          <th>Đề thi</th>
                          <th>Chế độ</th>
                          <th>Trạng thái</th>
                          <th className="admin-cell-num">Điểm số</th>
                          <th>Thời gian</th>
                          <th className="admin-cell-actions">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {attemptsQuery.isPending && (
                          <tr>
                            <td colSpan={7} className="admin-table-empty">
                              Đang tải danh sách bài làm...
                            </td>
                          </tr>
                        )}
                        {attemptsQuery.error && (
                          <tr>
                            <td colSpan={7} className="admin-table-empty">
                              Không tải được danh sách bài làm.{' '}
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => void attemptsQuery.refetch()}
                              >
                                Thử lại
                              </button>
                            </td>
                          </tr>
                        )}
                        {filteredAttempts.map((a) => {
                          const shownScore =
                            a.totalPoints !== undefined && a.totalPoints !== null
                              ? a.totalPoints
                              : a.autoPoints;
                          return (
                            <tr key={a.id}>
                              <td>
                                <strong>{a.fullName}</strong>
                                <span className="admin-subtext">
                                  {a.username}
                                  {a.className ? ` · ${a.className}` : ''}
                                </span>
                              </td>
                              <td>{a.examTitle}</td>
                              <td className="admin-cell-nowrap">{MODE_LABELS[a.mode] ?? a.mode}</td>
                              <td className="admin-cell-nowrap">
                                {a.pendingManual && a.status !== 'IN_PROGRESS' ? (
                                  <span className="admin-tag admin-tag-danger">
                                    Chờ chấm tự luận
                                  </span>
                                ) : a.status === 'IN_PROGRESS' ? (
                                  <span className="admin-tag admin-tag-warning">Đang làm</span>
                                ) : (
                                  <span className="admin-tag admin-tag-success">
                                    {ATTEMPT_STATUS_LABELS[a.status] ?? a.status}
                                  </span>
                                )}
                              </td>
                              <td className="admin-cell-num">
                                {shownScore !== null ? (
                                  <strong>
                                    {shownScore} / {a.maxPoints}
                                  </strong>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td className="admin-cell-nowrap">
                                {formatDateTimeShort(a.submittedAt ?? a.startedAt)}
                              </td>
                              <td className="admin-cell-actions">
                                <div className="admin-actions-inline">
                                  {a.status !== 'IN_PROGRESS' ? (
                                    <button
                                      type="button"
                                      className={`button button-small ${
                                        a.pendingManual ? 'button-primary' : 'button-secondary'
                                      }`}
                                      onClick={() => setGradingAttemptId(a.id)}
                                    >
                                      <FileCheck2 size={14} aria-hidden="true" />{' '}
                                      {a.pendingManual ? 'Chấm bài' : 'Xem / Sửa điểm'}
                                    </button>
                                  ) : (
                                    <span className="admin-subtext">Chưa nộp</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                        {!attemptsQuery.isPending &&
                          !attemptsQuery.error &&
                          !filteredAttempts.length && (
                            <tr>
                              <td colSpan={7} className="admin-table-empty">
                                {gradingFilter === 'PENDING'
                                  ? 'Hiện không có bài tự luận nào đang chờ chấm.'
                                  : 'Không có bài làm phù hợp.'}
                              </td>
                            </tr>
                          )}
                      </tbody>
                    </table>
                  </div>

                  {gradingTotalPages > 1 && (
                    <nav className="pagination" aria-label="Phân trang danh sách bài làm">
                      <button
                        type="button"
                        disabled={gradingPage <= 1}
                        onClick={() => setGradingPage((p) => p - 1)}
                        aria-label="Trang trước"
                      >
                        <ArrowLeft size={18} />
                      </button>
                      <span>
                        Trang {gradingPage} / {gradingTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={gradingPage >= gradingTotalPages}
                        onClick={() => setGradingPage((p) => p + 1)}
                        aria-label="Trang sau"
                      >
                        <ArrowRight size={18} />
                      </button>
                    </nav>
                  )}
                </section>
              </>
            );
          })()}

        {/* TAB 4: QUESTION BANK */}
        {tab === 'bank' && (
          <>
            <details className="admin-disclosure">
              <summary>
                <span>+ Thêm câu hỏi mới vào Ngân hàng</span>
                <span className="admin-tag">5 dạng câu hỏi</span>
              </summary>
              <div className="admin-disclosure-body">
                <form onSubmit={(e) => void handleCreateQuestion(e)}>
                  <div className="admin-form-grid">
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-type`}>Kỳ thi</label>
                      <select
                        id={`${idPrefix}-new-q-type`}
                        className="admin-select"
                        value={bankType}
                        onChange={(e) => {
                          const next = e.target.value as ContinuousType;
                          const nextSubj =
                            next === 'VACT'
                              ? 'vact-tong-hop'
                              : next === 'HSCA'
                                ? 'hsca-toan'
                                : next === 'THPT'
                                  ? 'thpt-toan'
                                  : 'toan';
                          setBankType(next);
                          setNewQSubject(nextSubj);
                          setNewQPoints(defaultPointsForKind(next, nextSubj, newQKind));
                        }}
                      >
                        <option value="VSAT">V-SAT</option>
                        <option value="VACT">V-ACT</option>
                        <option value="HSCA">H-SCA</option>
                        <option value="THPT">THPT</option>
                      </select>
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-subject`}>Môn học</label>
                      <select
                        id={`${idPrefix}-new-q-subject`}
                        className="admin-select"
                        value={newQSubject}
                        onChange={(e) => {
                          const nextSubj = e.target.value;
                          setNewQSubject(nextSubj);
                          setNewQPoints(defaultPointsForKind(bankType, nextSubj, newQKind));
                        }}
                      >
                        {subjects.map((s) => (
                          <option key={s.slug} value={s.slug}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-kind`}>Dạng câu hỏi</label>
                      <select
                        id={`${idPrefix}-new-q-kind`}
                        className="admin-select"
                        value={newQKind}
                        onChange={(e) => {
                          const nextKind = e.target.value as QuestionKind;
                          setNewQKind(nextKind);
                          setNewQPoints(defaultPointsForKind(bankType, newQSubject, nextKind));
                        }}
                      >
                        {ALL_KINDS.map((k) => (
                          <option key={k} value={k}>
                            {KIND_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-difficulty`}>Độ khó</label>
                      <select
                        id={`${idPrefix}-new-q-difficulty`}
                        className="admin-select"
                        value={newQDifficulty}
                        onChange={(e) =>
                          setNewQDifficulty(e.target.value as 'BASIC' | 'STANDARD' | 'ADVANCED')
                        }
                      >
                        <option value="BASIC">Cơ bản</option>
                        <option value="STANDARD">Tiêu chuẩn</option>
                        <option value="ADVANCED">Nâng cao</option>
                      </select>
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-topic`}>Chủ đề / Chương</label>
                      <input
                        id={`${idPrefix}-new-q-topic`}
                        className="admin-input"
                        placeholder="VD: Hàm số, Đạo hàm..."
                        value={newQTopic}
                        onChange={(e) => setNewQTopic(e.target.value)}
                      />
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-q-points`}>Điểm tối đa</label>
                      <input
                        id={`${idPrefix}-new-q-points`}
                        type="number"
                        step="any"
                        className="admin-input"
                        min={0.01}
                        max={150}
                        value={newQPoints}
                        onChange={(e) => setNewQPoints(Number(e.target.value))}
                      />
                    </div>
                  </div>

                  <div className="admin-field admin-field-block">
                    <label htmlFor={`${idPrefix}-new-q-prompt`}>
                      Nội dung câu hỏi (Hỗ trợ LaTeX: $...$, $$...$$)
                    </label>
                    <LatexToolbar
                      inputRef={newQPromptRef}
                      value={newQPrompt}
                      onChange={setNewQPrompt}
                    />
                    <textarea
                      id={`${idPrefix}-new-q-prompt`}
                      ref={newQPromptRef}
                      className="admin-textarea admin-textarea-sm"
                      required
                      placeholder="Nhập đề bài... VD: Tính tích phân $\int_0^1 x^2\,dx$"
                      value={newQPrompt}
                      onChange={(e) => setNewQPrompt(e.target.value)}
                    />
                    <div
                      className="admin-actions-inline"
                      style={{ marginTop: '8px', alignItems: 'center' }}
                    >
                      <label
                        className="button button-secondary button-small admin-upload-btn"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                      >
                        <FileUp size={14} aria-hidden="true" /> Tải ảnh minh họa (PNG/JPG/WEBP)
                        <input
                          type="file"
                          className="sr-only"
                          disabled={busy}
                          accept="image/png,image/jpeg,image/webp,image/gif"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            if (file.size > 5 * 1024 * 1024) {
                              showMsg('error', 'Ảnh minh họa vượt quá giới hạn 5 MB.');
                              e.target.value = '';
                              return;
                            }
                            const reader = new FileReader();
                            reader.onerror = () => {
                              showMsg('error', 'Không đọc được tệp hình ảnh đã chọn.');
                              e.target.value = '';
                            };
                            reader.onload = async () => {
                              try {
                                setBusy(true);
                                const res = await api<{ url: string }>('/admin/uploads/image', {
                                  method: 'POST',
                                  body: JSON.stringify({ dataUrl: String(reader.result) }),
                                });
                                setNewQImageUrl(res.url);
                                showMsg('success', 'Đã tải ảnh minh họa câu hỏi thành công.');
                              } catch (err) {
                                showMsg(
                                  'error',
                                  err instanceof Error ? err.message : 'Tải ảnh thất bại.',
                                );
                              } finally {
                                setBusy(false);
                                e.target.value = '';
                              }
                            };
                            reader.readAsDataURL(file);
                          }}
                        />
                      </label>
                      {newQImageUrl && (
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => setNewQImageUrl('')}
                        >
                          <X size={13} /> Gỡ ảnh
                        </button>
                      )}
                    </div>
                    <LatexLivePreview text={newQPrompt} imageSrc={newQImageUrl} />
                  </div>

                  {newQKind === 'SINGLE_CHOICE' && (
                    <div className="admin-field-block">
                      <LatexToolbar
                        inputRef={activeNewOptRef}
                        value={newQOptions[activeNewOptIdx] ?? ''}
                        targetLabel={`Phương án ${(['A', 'B', 'C', 'D'] as const)[activeNewOptIdx]}`}
                        onChange={(nextVal) => {
                          const next = [...newQOptions];
                          next[activeNewOptIdx] = nextVal;
                          setNewQOptions(next);
                        }}
                      />
                      <div className="admin-form-grid" style={{ marginTop: '8px' }}>
                        {(['A', 'B', 'C', 'D'] as const).map((letter, idx) => (
                          <div className="admin-field" key={letter}>
                            <label>
                              Phương án {letter}{' '}
                              <input
                                type="radio"
                                name="singleCorrect"
                                checked={newQCorrectOpt === letter}
                                onChange={() => setNewQCorrectOpt(letter)}
                              />{' '}
                              Đáp án đúng
                            </label>
                            <input
                              ref={(el) => {
                                newQOptionElRefs.current[idx] = el;
                                if (idx === activeNewOptIdx) activeNewOptRef.current = el;
                              }}
                              className="admin-input"
                              aria-label={`Nội dung phương án ${letter}`}
                              required
                              value={newQOptions[idx]}
                              onFocus={(e) => {
                                setActiveNewOptIdx(idx);
                                activeNewOptRef.current = e.currentTarget;
                              }}
                              onChange={(e) => {
                                const next = [...newQOptions];
                                next[idx] = e.target.value;
                                setNewQOptions(next);
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {newQKind === 'TRUE_FALSE' && (
                    <div className="admin-field-block">
                      <LatexToolbar
                        inputRef={activeNewStmtRef}
                        value={newQStatements[activeNewStmtIdx] ?? ''}
                        targetLabel={`Ý ${(['a', 'b', 'c', 'd'] as const)[activeNewStmtIdx]})`}
                        onChange={(nextVal) => {
                          const next = [...newQStatements];
                          next[activeNewStmtIdx] = nextVal;
                          setNewQStatements(next);
                        }}
                      />
                      <div className="admin-form-grid" style={{ marginTop: '8px' }}>
                        {(['a', 'b', 'c', 'd'] as const).map((letter, idx) => (
                          <div className="admin-field" key={letter}>
                            <label>
                              Ý {letter}){' '}
                              <input
                                type="checkbox"
                                checked={newQStmtAnswers[idx]}
                                onChange={(e) => {
                                  const next = [...newQStmtAnswers];
                                  next[idx] = e.target.checked;
                                  setNewQStmtAnswers(next);
                                }}
                              />{' '}
                              {newQStmtAnswers[idx] ? 'Đúng' : 'Sai'}
                            </label>
                            <input
                              ref={(el) => {
                                newQStatementElRefs.current[idx] = el;
                                if (idx === activeNewStmtIdx) activeNewStmtRef.current = el;
                              }}
                              className="admin-input"
                              aria-label={`Nội dung ý ${letter}`}
                              required
                              value={newQStatements[idx]}
                              onFocus={(e) => {
                                setActiveNewStmtIdx(idx);
                                activeNewStmtRef.current = e.currentTarget;
                              }}
                              onChange={(e) => {
                                const next = [...newQStatements];
                                next[idx] = e.target.value;
                                setNewQStatements(next);
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {newQKind === 'MATCHING' && (
                    <div className="admin-form-grid">
                      {[0, 1, 2, 3].map((idx) => (
                        <div className="admin-field" key={idx}>
                          <label htmlFor={`${idPrefix}-new-q-match-item-${idx}`}>
                            Vế trái {idx + 1} → Khớp phương án
                          </label>
                          <input
                            id={`${idPrefix}-new-q-match-item-${idx}`}
                            className="admin-input"
                            aria-label={`Nội dung vế trái ${idx + 1}`}
                            placeholder={`Nội dung vế trái ${idx + 1}`}
                            required
                            value={newQMatchItems[idx]}
                            onChange={(e) => {
                              const next = [...newQMatchItems];
                              next[idx] = e.target.value;
                              setNewQMatchItems(next);
                            }}
                          />
                          <input
                            className="admin-input"
                            aria-label={`Nội dung phương án ${['A', 'B', 'C', 'D'][idx]}`}
                            placeholder={`Phương án ${['A', 'B', 'C', 'D'][idx]}`}
                            required
                            value={newQOptions[idx]}
                            onChange={(e) => {
                              const next = [...newQOptions];
                              next[idx] = e.target.value;
                              setNewQOptions(next);
                            }}
                          />
                          <select
                            className="admin-select"
                            aria-label={`Đáp án khớp cho vế trái ${idx + 1}`}
                            value={newQMatchAnswers[idx]}
                            onChange={(e) => {
                              const next = [...newQMatchAnswers];
                              next[idx] = e.target.value;
                              setNewQMatchAnswers(next);
                            }}
                          >
                            {['A', 'B', 'C', 'D'].map((opt) => (
                              <option key={opt} value={opt}>
                                Đáp án: {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  )}

                  {(newQKind === 'SHORT_ANSWER' || newQKind === 'ESSAY') && (
                    <div className="admin-form-grid">
                      <div className="admin-field">
                        <label htmlFor={`${idPrefix}-new-q-short-answer`}>
                          {newQKind === 'SHORT_ANSWER' ? 'Đáp án đúng' : 'Gợi ý chấm tự luận'}
                        </label>
                        <input
                          id={`${idPrefix}-new-q-short-answer`}
                          className="admin-input"
                          required={newQKind === 'SHORT_ANSWER'}
                          value={newQShortAnswer}
                          onChange={(e) => setNewQShortAnswer(e.target.value)}
                        />
                      </div>
                      {newQKind === 'SHORT_ANSWER' && (
                        <div className="admin-field">
                          <label htmlFor={`${idPrefix}-new-q-short-type`}>
                            Kiểu dữ liệu trả lời
                          </label>
                          <select
                            id={`${idPrefix}-new-q-short-type`}
                            className="admin-select"
                            value={newQShortType}
                            onChange={(e) => setNewQShortType(e.target.value as 'TEXT' | 'NUMBER')}
                          >
                            <option value="TEXT">Văn bản</option>
                            <option value="NUMBER">Số</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="admin-field admin-field-block">
                    <label htmlFor={`${idPrefix}-new-q-explanation`}>
                      Lời giải / Giải thích (Hỗ trợ LaTeX)
                    </label>
                    <LatexToolbar
                      inputRef={newQExplanationRef}
                      value={newQExplanation}
                      onChange={setNewQExplanation}
                    />
                    <textarea
                      id={`${idPrefix}-new-q-explanation`}
                      ref={newQExplanationRef}
                      className="admin-textarea admin-textarea-sm"
                      placeholder="Giải thích chi tiết hiển thị sau khi thí sinh nộp bài..."
                      value={newQExplanation}
                      onChange={(e) => setNewQExplanation(e.target.value)}
                    />
                  </div>

                  <div className="admin-submit-row">
                    <button type="submit" className="button button-primary" disabled={busy}>
                      <Plus size={16} /> Lưu câu hỏi vào Ngân hàng
                    </button>
                  </div>
                </form>
              </div>
            </details>

            <details className="admin-disclosure">
              <summary>
                <span>+ Nhập hàng loạt câu hỏi (mảng JSON)</span>
                <span className="admin-tag">Tối đa 300 câu/lần</span>
              </summary>
              <div className="admin-disclosure-body">
                <textarea
                  className="admin-textarea"
                  aria-label="Nhập mảng JSON câu hỏi hàng loạt"
                  placeholder='Dán mảng JSON: [ { "typeCode": "VSAT", "subjectSlug": "toan", "kind": "SINGLE_CHOICE", ... } ]'
                  value={bulkQJson}
                  onChange={(e) => setBulkQJson(e.target.value)}
                />
                <div className="admin-submit-row">
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={busy || !bulkQJson.trim()}
                    onClick={() => void handleBulkImportQuestions()}
                  >
                    <FileUp size={15} /> Nhập hàng loạt vào Ngân hàng
                  </button>
                </div>
              </div>
            </details>

            <section className="admin-panel">
              <h2>Danh sách câu hỏi ({bankQuery.data?.total ?? 0})</h2>
              <div className="admin-toolbar">
                <select
                  className="admin-select"
                  aria-label="Lọc theo loại kỳ thi"
                  value={bankTypeFilter}
                  onChange={(e) => {
                    setBankTypeFilter(e.target.value);
                    setBankSubject('');
                    setBankPage(1);
                  }}
                >
                  <option value="">Tất cả loại kỳ thi</option>
                  {EXAM_TYPE_FILTER_OPTIONS.map((code) => (
                    <option key={code} value={code}>
                      {formatExamCode(code)}
                    </option>
                  ))}
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc theo môn học"
                  value={bankSubject}
                  onChange={(e) => {
                    setBankSubject(e.target.value);
                    setBankPage(1);
                  }}
                >
                  <option value="">Tất cả môn học</option>
                  {bankFilterSubjects.map((s) => (
                    <option key={s.slug} value={s.slug}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc theo dạng câu hỏi"
                  value={bankKind}
                  onChange={(e) => {
                    setBankKind(e.target.value);
                    setBankPage(1);
                  }}
                >
                  <option value="">Tất cả dạng câu hỏi</option>
                  {ALL_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc theo độ khó"
                  value={bankDifficulty}
                  onChange={(e) => {
                    setBankDifficulty(e.target.value);
                    setBankPage(1);
                  }}
                >
                  <option value="">Tất cả độ khó</option>
                  <option value="BASIC">Cơ bản</option>
                  <option value="STANDARD">Tiêu chuẩn</option>
                  <option value="ADVANCED">Nâng cao</option>
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc trạng thái câu hỏi"
                  value={bankStatusFilter}
                  onChange={(e) => {
                    setBankStatusFilter(e.target.value as 'ACTIVE' | 'ARCHIVED' | 'ALL');
                    setBankPage(1);
                  }}
                >
                  <option value="ACTIVE">Đang hoạt động</option>
                  <option value="ARCHIVED">Đã lưu trữ</option>
                  <option value="ALL">Tất cả trạng thái</option>
                </select>
                <input
                  className="admin-input"
                  aria-label="Tìm kiếm câu hỏi theo nội dung hoặc chủ đề"
                  placeholder="Tìm nội dung hoặc chủ đề..."
                  value={bankSearch}
                  onChange={(e) => {
                    setBankSearch(e.target.value);
                    setBankPage(1);
                  }}
                />
              </div>

              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Nội dung</th>
                      <th>Kỳ thi / Môn</th>
                      <th>Dạng</th>
                      <th>Độ khó</th>
                      <th>Điểm</th>
                      <th className="admin-cell-actions">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bankQuery.isPending && (
                      <tr>
                        <td colSpan={6} className="admin-table-empty">
                          Đang tải ngân hàng câu hỏi...
                        </td>
                      </tr>
                    )}
                    {bankQuery.error && (
                      <tr>
                        <td colSpan={6} className="admin-table-empty">
                          Không tải được danh sách câu hỏi.{' '}
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => void bankQuery.refetch()}
                          >
                            Thử lại
                          </button>
                        </td>
                      </tr>
                    )}
                    {(bankQuery.data?.items ?? []).map((item) => {
                      const isArchived = item.active === false;
                      const canMutate =
                        isSuperAdmin ||
                        (Boolean(user.data?.id) && item.createdById === user.data?.id);
                      return (
                        <tr key={item.id}>
                          <td>
                            <div
                              style={{
                                maxWidth: '420px',
                                maxHeight: '140px',
                                overflow: 'hidden',
                                lineHeight: 1.55,
                              }}
                            >
                              <RichContent content={item.prompt} />
                            </div>
                            <div className="admin-tag-row" style={{ marginTop: '4px' }}>
                              {item.topic && (
                                <span className="admin-sub">Chủ đề: {item.topic}</span>
                              )}
                              {isArchived && (
                                <span className="admin-tag admin-tag-muted">Đã lưu trữ</span>
                              )}
                            </div>
                          </td>
                          <td className="admin-cell-nowrap">
                            {formatExamCode(item.typeCode)} · {item.subjectName}
                          </td>
                          <td>
                            <span className="admin-tag">{KIND_LABELS[item.kind] ?? item.kind}</span>
                          </td>
                          <td>{DIFFICULTY_LABELS[item.difficulty] ?? item.difficulty}</td>
                          <td>{item.maxPoints}</td>
                          <td className="admin-cell-actions">
                            {confirmDeleteQId === item.id ? (
                              <div className="admin-actions-inline">
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  disabled={busy}
                                  onClick={() => {
                                    setConfirmDeleteQId(null);
                                    void handleDeleteQuestion(item.id);
                                  }}
                                >
                                  Xác nhận
                                </button>
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  onClick={() => setConfirmDeleteQId(null)}
                                >
                                  Hủy
                                </button>
                              </div>
                            ) : (
                              <div className="admin-actions-inline">
                                {isArchived
                                  ? canMutate && (
                                      <button
                                        type="button"
                                        className="button button-secondary button-small"
                                        disabled={busy}
                                        onClick={() => void handleRestoreQuestion(item.id)}
                                      >
                                        <RotateCcw size={13} aria-hidden="true" /> Khôi phục
                                      </button>
                                    )
                                  : canMutate && (
                                      <button
                                        type="button"
                                        className="button button-secondary button-small"
                                        disabled={busy}
                                        onClick={() => openEditQuestion(item)}
                                      >
                                        <Pencil size={13} aria-hidden="true" /> Sửa
                                      </button>
                                    )}
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  disabled={busy}
                                  title="Nhân bản câu hỏi"
                                  onClick={() => void handleCloneQuestion(item.id)}
                                >
                                  <Copy size={13} aria-hidden="true" /> Nhân bản
                                </button>
                                {!isArchived && canMutate && (
                                  <button
                                    type="button"
                                    className="icon-button"
                                    aria-label="Xóa câu hỏi"
                                    disabled={busy}
                                    onClick={() => setConfirmDeleteQId(item.id)}
                                  >
                                    <Trash2 size={16} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {!bankQuery.isPending &&
                      !bankQuery.error &&
                      !(bankQuery.data?.items ?? []).length && (
                        <tr>
                          <td colSpan={6} className="admin-table-empty">
                            Chưa có câu hỏi phù hợp trong ngân hàng.
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>

              {bankTotalPages > 1 && (
                <nav className="pagination" aria-label="Phân trang ngân hàng câu hỏi">
                  <button
                    type="button"
                    disabled={bankPage <= 1}
                    onClick={() => setBankPage((p) => p - 1)}
                    aria-label="Trang trước"
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <span>
                    Trang {bankPage} / {bankTotalPages}
                  </span>
                  <button
                    type="button"
                    disabled={bankPage >= bankTotalPages}
                    onClick={() => setBankPage((p) => p + 1)}
                    aria-label="Trang sau"
                  >
                    <ArrowRight size={18} />
                  </button>
                </nav>
              )}
            </section>
          </>
        )}

        {/* TAB 5: RANDOM EXAM GENERATOR */}
        {tab === 'generator' && (
          <section className="admin-panel">
            <p className="admin-lead">{getSubjectMatrixPreset(genType, genSubject).standardNote}</p>
            <form onSubmit={(e) => void handleGenerateExam(e)}>
              <div className="admin-form-grid">
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-title`}>Tên đề thi mới</label>
                  <input
                    id={`${idPrefix}-gen-title`}
                    className="admin-input"
                    required
                    value={genTitle}
                    onChange={(e) => setGenTitle(e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-type`}>Kỳ thi</label>
                  <select
                    id={`${idPrefix}-gen-type`}
                    className="admin-select"
                    value={genType}
                    onChange={(e) => {
                      const next = e.target.value as ContinuousType;
                      const nextSubj =
                        next === 'VACT'
                          ? 'vact-tong-hop'
                          : next === 'HSCA'
                            ? 'hsca-toan'
                            : next === 'THPT'
                              ? 'thpt-toan'
                              : 'toan';
                      setGenType(next);
                      setGenSubject(nextSubj);
                      applyGeneratorMatrixPreset(next, nextSubj);
                    }}
                  >
                    <option value="VSAT">V-SAT</option>
                    <option value="VACT">V-ACT</option>
                    <option value="HSCA">H-SCA</option>
                    <option value="THPT">THPT</option>
                  </select>
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-subject`}>Môn học</label>
                  <select
                    id={`${idPrefix}-gen-subject`}
                    className="admin-select"
                    value={genSubject}
                    onChange={(e) => {
                      const nextSubj = e.target.value;
                      setGenSubject(nextSubj);
                      applyGeneratorMatrixPreset(genType, nextSubj);
                    }}
                  >
                    {genSubjects.map((s) => (
                      <option key={s.slug} value={s.slug}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-minutes`}>Thời gian làm bài (phút)</label>
                  <input
                    id={`${idPrefix}-gen-minutes`}
                    type="number"
                    className="admin-input"
                    min={5}
                    max={300}
                    value={genMinutes}
                    onChange={(e) => setGenMinutes(Number(e.target.value))}
                  />
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-difficulty`}>Mức độ đề</label>
                  <select
                    id={`${idPrefix}-gen-difficulty`}
                    className="admin-select"
                    value={genDifficulty}
                    onChange={(e) =>
                      setGenDifficulty(e.target.value as 'BASIC' | 'STANDARD' | 'ADVANCED')
                    }
                  >
                    <option value="BASIC">Cơ bản</option>
                    <option value="STANDARD">Tiêu chuẩn</option>
                    <option value="ADVANCED">Nâng cao</option>
                  </select>
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-variant-count`}>Số mã đề</label>
                  <input
                    id={`${idPrefix}-gen-variant-count`}
                    type="number"
                    className="admin-input"
                    min={1}
                    max={24}
                    value={genVariantCount}
                    onChange={(e) => setGenVariantCount(Number(e.target.value))}
                  />
                </div>
                <div className="admin-field">
                  <label htmlFor={`${idPrefix}-gen-seed`}>Mã hạt giống (Seed — tùy chọn)</label>
                  <input
                    id={`${idPrefix}-gen-seed`}
                    className="admin-input"
                    maxLength={64}
                    placeholder="Để trống để hệ thống tự sinh..."
                    value={genSeed}
                    onChange={(e) => setGenSeed(e.target.value)}
                  />
                </div>
                {genVariantCount > 1 && (
                  <>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-gen-start-code`}>Mã đề bắt đầu</label>
                      <input
                        id={`${idPrefix}-gen-start-code`}
                        type="number"
                        className="admin-input"
                        min={1}
                        max={9999}
                        value={genStartCode}
                        onChange={(e) => setGenStartCode(Number(e.target.value))}
                      />
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-gen-variant-mode`}>Cách tạo mã đề</label>
                      <select
                        id={`${idPrefix}-gen-variant-mode`}
                        className="admin-select"
                        value={genVariantMode}
                        onChange={(e) =>
                          setGenVariantMode(e.target.value as 'SAME_QUESTIONS' | 'DISTINCT')
                        }
                      >
                        <option value="SAME_QUESTIONS">Cùng bộ câu, đảo thứ tự</option>
                        <option value="DISTINCT">Bốc câu khác nhau từng mã</option>
                      </select>
                    </div>
                  </>
                )}
              </div>

              <div className="admin-toolbar">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => applyGeneratorMatrixPreset(genType, genSubject, true)}
                >
                  Ma trận chuẩn
                </button>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={applyAvailablePreset}
                >
                  Điền theo kho hiện có
                </button>
                {isSuperAdmin && (
                  <label className="admin-checkbox">
                    <input
                      type="checkbox"
                      checked={genPublished}
                      onChange={(e) => setGenPublished(e.target.checked)}
                    />
                    Xuất bản ngay
                  </label>
                )}
                <label className="admin-checkbox">
                  <input
                    type="checkbox"
                    checked={genShuffleOptions}
                    onChange={(e) => setGenShuffleOptions(e.target.checked)}
                  />
                  Đảo phương án A/B/C/D
                </label>
              </div>

              <div className="admin-blueprint-table">
                <div className="admin-blueprint-head" aria-hidden="true">
                  <span>Dạng câu hỏi</span>
                  <span>Số câu</span>
                  <span>Độ khó</span>
                  <span>Lọc chủ đề</span>
                  <span>Trong kho</span>
                </div>
                {orderedGenKinds.map((kind) => {
                  const availableCount = avail[kind] ?? 0;
                  const rule = genBlueprint[kind];
                  return (
                    <div className="admin-blueprint-row" key={kind}>
                      <div>
                        <strong>{KIND_LABELS[kind]}</strong>
                      </div>
                      <div>
                        <input
                          type="number"
                          aria-label={`Số câu dạng ${KIND_LABELS[kind]}`}
                          className="admin-input"
                          min={0}
                          max={200}
                          value={rule.count}
                          onChange={(e) =>
                            setGenBlueprint({
                              ...genBlueprint,
                              [kind]: { ...rule, count: Number(e.target.value) },
                            })
                          }
                        />
                      </div>
                      <div>
                        <select
                          aria-label={`Độ khó dạng ${KIND_LABELS[kind]}`}
                          className="admin-select"
                          value={rule.difficulty}
                          onChange={(e) =>
                            setGenBlueprint({
                              ...genBlueprint,
                              [kind]: {
                                ...rule,
                                difficulty: e.target.value as
                                  'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED',
                              },
                            })
                          }
                        >
                          <option value="ALL">Mọi độ khó</option>
                          <option value="BASIC">Cơ bản</option>
                          <option value="STANDARD">Tiêu chuẩn</option>
                          <option value="ADVANCED">Nâng cao</option>
                        </select>
                      </div>
                      <div>
                        <input
                          aria-label={`Chủ đề dạng ${KIND_LABELS[kind]}`}
                          className="admin-input"
                          placeholder="Chủ đề (tùy chọn)"
                          value={rule.topic}
                          onChange={(e) =>
                            setGenBlueprint({
                              ...genBlueprint,
                              [kind]: { ...rule, topic: e.target.value },
                            })
                          }
                        />
                      </div>
                      <div>
                        <span
                          className={`admin-tag ${
                            rule.count > availableCount
                              ? 'admin-tag-danger'
                              : availableCount > 0
                                ? 'admin-tag-success'
                                : 'admin-tag-muted'
                          }`}
                        >
                          {availableCount} câu
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="admin-blueprint-summary">
                <div className="admin-actions-inline">
                  <strong>Tổng dự kiến: {totalGenQuestions} câu</strong>
                  <span className="admin-tag">{totalGenPoints} điểm</span>
                  {hasShortage && (
                    <span className="admin-tag admin-tag-danger">
                      Có dạng vượt quá số câu trong kho
                    </span>
                  )}
                </div>
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={busy || totalGenQuestions === 0 || hasShortage}
                >
                  <Shuffle size={16} />{' '}
                  {genVariantCount > 1 ? `Sinh ${genVariantCount} mã đề` : 'Sinh đề thi ngẫu nhiên'}
                </button>
              </div>

              {lastGeneratedSeed && (
                <div className="admin-preview-box">
                  <span>
                    Mã hạt giống (Seed) đã dùng để sinh đề: <code>{lastGeneratedSeed}</code>
                  </span>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => void handleCopyGeneratedSeed(lastGeneratedSeed)}
                  >
                    {copiedSeed ? (
                      <>
                        <Check size={13} aria-hidden="true" /> Đã sao chép
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" /> Sao chép Seed
                      </>
                    )}
                  </button>
                </div>
              )}
            </form>
          </section>
        )}

        {/* TAB 6: USERS & ACCESS CONTROL */}
        {tab === 'contests' && <ContestsPanel />}

        {tab === 'online-classes' && <OnlineClassesPanel />}

        {tab === 'discussions' && <DiscussionsPanel />}

        {isSuperAdmin && tab === 'exam-settings' && (
          <div style={{ display: 'grid', gap: '16px' }}>
            <MaintenanceModeCard />
            <ExamSettingsPanel />
          </div>
        )}

        {tab === 'security' && (
          <SecurityPanel
            isSuperAdmin={isSuperAdmin}
            onOpenStudentProfile={(uid) => setProfileUserId(uid)}
          />
        )}

        {tab === 'users' && (
          <>
            <EnrollmentRequestsPanel isSuperAdmin={isSuperAdmin} onChanged={refreshAll} />
            {isSuperAdmin && (
              <section className="admin-panel">
                <h2>Phân quyền truy cập đề theo Khối &amp; Lớp</h2>
                <p className="admin-lead">
                  Mặc định học sinh mới nhập <strong>chưa có quyền vào phòng thi</strong>. Chọn
                  nhanh theo khối, theo lớp hoặc từng học sinh bên dưới để mở hoặc thu hồi quyền làm
                  đề.
                </p>
                <div className="admin-grade-grid">
                  {(usersQuery.data?.summary.grades ?? []).map((g) => {
                    const globalAllowedCount = g.globalAllowed ?? g.allowed;
                    return (
                      <div className="admin-grade-card" key={g.grade}>
                        <div className="admin-grade-top">
                          <strong>Khối {g.grade}</strong>
                          <span
                            className={`admin-tag ${globalAllowedCount > 0 ? 'admin-tag-success' : 'admin-tag-muted'}`}
                          >
                            {globalAllowedCount} / {g.total} học sinh được làm đề
                          </span>
                        </div>
                        <div className="admin-actions-inline">
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() =>
                              void handleBulkAccess({ examAccess: true, grade: g.grade })
                            }
                          >
                            Mở quyền
                          </button>
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy || globalAllowedCount === 0}
                            onClick={() =>
                              void handleBulkAccess({ examAccess: false, grade: g.grade })
                            }
                          >
                            Thu hồi
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <details className="admin-disclosure">
              <summary>
                <span>+ Tạo tài khoản mới thủ công</span>
                <span className="admin-tag">
                  {isSuperAdmin ? 'Học sinh / Giáo viên / Quản trị viên' : 'Tài khoản học sinh'}
                </span>
              </summary>
              <div className="admin-disclosure-body">
                <form onSubmit={(e) => void handleCreateUser(e)}>
                  <div className="admin-form-grid">
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-user-username`}>Tên đăng nhập *</label>
                      <input
                        id={`${idPrefix}-new-user-username`}
                        className="admin-input"
                        required
                        placeholder="vd: hocsinh02"
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                      />
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-user-fullname`}>Họ và tên *</label>
                      <input
                        id={`${idPrefix}-new-user-fullname`}
                        className="admin-input"
                        required
                        placeholder="Nguyễn Văn A"
                        value={newFullName}
                        onChange={(e) => setNewFullName(e.target.value)}
                      />
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-user-password`}>
                        Mật khẩu (tối thiểu 8 ký tự) *
                      </label>
                      <input
                        id={`${idPrefix}-new-user-password`}
                        type="password"
                        className="admin-input"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                    </div>
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-user-role`}>Vai trò</label>
                      <select
                        id={`${idPrefix}-new-user-role`}
                        className="admin-select"
                        value={newRole}
                        onChange={(e) =>
                          setNewRole(e.target.value as 'STUDENT' | 'TEACHER' | 'ADMIN')
                        }
                      >
                        <option value="STUDENT">Học sinh</option>
                        {isSuperAdmin && <option value="TEACHER">Giáo viên</option>}
                        {isSuperAdmin && <option value="ADMIN">Quản trị viên</option>}
                      </select>
                    </div>
                    {newRole === 'STUDENT' && (
                      <>
                        <div className="admin-field">
                          <label htmlFor={`${idPrefix}-new-user-online-class`}>
                            Lớp học trực tuyến {isSuperAdmin ? '(tùy chọn)' : '*'}
                          </label>
                          <select
                            id={`${idPrefix}-new-user-online-class`}
                            className="admin-select"
                            required={!isSuperAdmin}
                            value={newUserOnlineClassId}
                            onChange={(e) => setNewUserOnlineClassId(e.target.value)}
                          >
                            {isSuperAdmin ? (
                              <option value="">-- Không gán lớp trực tuyến --</option>
                            ) : !(adminOnlineClassesQuery.data?.items ?? []).length ? (
                              <option value="">-- Bạn chưa được phân công lớp học nào --</option>
                            ) : null}
                            {(adminOnlineClassesQuery.data?.items ?? []).map((cls) => (
                              <option key={cls.id} value={cls.id}>
                                {cls.title} ({cls.subjectName})
                              </option>
                            ))}
                          </select>
                        </div>
                        {isSuperAdmin && (
                          <>
                            <div className="admin-field">
                              <label htmlFor={`${idPrefix}-new-user-grade`}>Khối (tùy chọn)</label>
                              <select
                                id={`${idPrefix}-new-user-grade`}
                                className="admin-select"
                                value={newUserGrade}
                                onChange={(e) => setNewUserGrade(e.target.value)}
                              >
                                <option value="">— Chưa gán khối —</option>
                                <option value="10">Khối 10</option>
                                <option value="11">Khối 11</option>
                                <option value="12">Khối 12</option>
                              </select>
                            </div>
                            <div className="admin-field">
                              <label htmlFor={`${idPrefix}-new-user-class`}>
                                Lớp ở trường (tùy chọn)
                              </label>
                              <input
                                id={`${idPrefix}-new-user-class`}
                                className="admin-input"
                                placeholder="VD: 12A1"
                                value={newUserClassName}
                                onChange={(e) => setNewUserClassName(e.target.value)}
                              />
                            </div>
                          </>
                        )}
                      </>
                    )}
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-new-user-email`}>Email (tùy chọn)</label>
                      <input
                        id={`${idPrefix}-new-user-email`}
                        className="admin-input"
                        placeholder="VD: hocsinh@gmail.com"
                        value={newUserEmail}
                        onChange={(e) => setNewUserEmail(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="admin-submit-row">
                    <button type="submit" className="button button-primary" disabled={busy}>
                      <Plus size={16} /> Tạo tài khoản
                    </button>
                  </div>
                </form>
              </div>
            </details>

            <section className="admin-panel">
              <h2>Danh sách học sinh & tài khoản ({usersQuery.data?.total ?? 0})</h2>
              <div className="admin-toolbar">
                <input
                  className="admin-input"
                  aria-label="Tìm kiếm tài khoản theo tên, tài khoản, lớp, SĐT hoặc email"
                  placeholder="Tìm tên, tài khoản, lớp, SĐT, email..."
                  value={userSearch}
                  onChange={(e) => {
                    setUserSearch(e.target.value);
                    setUserPage(1);
                  }}
                />
                <select
                  className="admin-select"
                  aria-label="Lọc tài khoản theo khối"
                  value={userGrade}
                  onChange={(e) => {
                    setUserGrade(e.target.value);
                    setUserClass('');
                    setUserPage(1);
                  }}
                >
                  <option value="">Tất cả khối</option>
                  <option value="10">Khối 10</option>
                  <option value="11">Khối 11</option>
                  <option value="12">Khối 12</option>
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc tài khoản theo lớp"
                  value={userClass}
                  onChange={(e) => {
                    setUserClass(e.target.value);
                    setUserPage(1);
                  }}
                >
                  <option value="">Tất cả lớp</option>
                  {(usersQuery.data?.summary.classes ?? [])
                    .filter((c) => !userGrade || String(c.grade ?? '') === userGrade)
                    .map((c) => (
                      <option key={c.className} value={c.className}>
                        Lớp {c.className} ({c.total})
                      </option>
                    ))}
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc tài khoản theo lớp học trực tuyến"
                  value={userOnlineClassId}
                  onChange={(e) => {
                    setUserOnlineClassId(e.target.value);
                    setUserPage(1);
                  }}
                >
                  <option value="">Mọi lớp học trực tuyến</option>
                  {(adminOnlineClassesQuery.data?.items ?? []).map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.title} ({cls.subjectName})
                    </option>
                  ))}
                </select>
                <select
                  className="admin-select"
                  aria-label="Lọc tài khoản theo quyền làm đề"
                  value={userAccessFilter}
                  onChange={(e) => {
                    setUserAccessFilter(e.target.value);
                    setUserPage(1);
                  }}
                >
                  <option value="">Mọi quyền làm đề</option>
                  <option value="true">Đã cấp quyền làm đề</option>
                  <option value="false">Chưa cấp quyền làm đề</option>
                </select>
              </div>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Thông tin học sinh</th>
                      <th>Khối / Lớp & Liên hệ</th>
                      <th>Lớp học trực tuyến</th>
                      <th>Quyền & Trạng thái</th>
                      <th>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usersQuery.isPending && (
                      <tr>
                        <td colSpan={5} className="admin-table-empty">
                          Đang tải danh sách tài khoản...
                        </td>
                      </tr>
                    )}
                    {usersQuery.error && (
                      <tr>
                        <td colSpan={5} className="admin-table-empty">
                          Không tải được danh sách tài khoản.{' '}
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => void usersQuery.refetch()}
                          >
                            Thử lại
                          </button>
                        </td>
                      </tr>
                    )}
                    {(usersQuery.data?.items ?? []).map((u) => {
                      const isStaff = u.roles.includes('ADMIN') || u.roles.includes('TEACHER');
                      return (
                        <tr key={u.id}>
                          <td>
                            <strong>{u.fullName}</strong>
                            <span className="admin-subtext">{u.username}</span>
                            {u.dateOfBirth && (
                              <span className="admin-subtext">Ngày sinh: {u.dateOfBirth}</span>
                            )}
                          </td>
                          <td>
                            <div>
                              {isStaff
                                ? u.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')
                                : [u.grade ? `Khối ${u.grade}` : '', u.className ?? '']
                                    .filter(Boolean)
                                    .join(' · ') || '—'}
                            </div>
                            {(u.phone || u.email) && (
                              <span className="admin-subtext">
                                {[u.phone, u.email].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </td>
                          <td>
                            {u.onlineClasses && u.onlineClasses.length > 0 ? (
                              <span>{u.onlineClasses.map((cls) => cls.title).join(', ')}</span>
                            ) : (
                              <span className="admin-subtext">—</span>
                            )}
                          </td>
                          <td>
                            {!u.active ? (
                              <span className="admin-tag admin-tag-danger">Đã khóa</span>
                            ) : isStaff ? (
                              <span className="admin-tag admin-tag-success">Toàn quyền</span>
                            ) : u.examAccess ? (
                              <span className="admin-tag admin-tag-success">Toàn hệ thống</span>
                            ) : (u.onlineClasses?.length ?? 0) > 0 ? (
                              <span className="admin-tag admin-tag-info">Theo lớp học</span>
                            ) : (
                              <span className="admin-tag admin-tag-muted">Chưa cấp quyền</span>
                            )}
                          </td>
                          <td>
                            <div className="admin-actions-inline">
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                onClick={() => setProfileUserId(u.id)}
                              >
                                <UserIcon size={14} /> Hồ sơ
                              </button>
                              {isSuperAdmin && !isStaff && (
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  disabled={busy}
                                  onClick={() => void handleToggleUserExamAccess(u)}
                                >
                                  {u.examAccess ? 'Thu hồi' : 'Cấp quyền'}
                                </button>
                              )}
                              {isSuperAdmin && u.id !== user.data?.id && (
                                <RowActionMenu
                                  disabled={busy}
                                  ariaLabel={`Thao tác khác cho ${u.fullName}`}
                                  items={[
                                    {
                                      label: 'Đổi mật khẩu',
                                      onClick: () => {
                                        setResetUserId(resetUserId === u.id ? null : u.id);
                                        setResetPasswordVal('');
                                      },
                                    },
                                    {
                                      label: u.active ? 'Khóa tài khoản' : 'Mở khóa tài khoản',
                                      danger: u.active,
                                      dividerBefore: true,
                                      onClick: () => void handleToggleUserActive(u),
                                    },
                                  ]}
                                />
                              )}
                            </div>
                            {isSuperAdmin && resetUserId === u.id && (
                              <form
                                className="admin-reset-row"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleResetPassword(u);
                                }}
                              >
                                <input
                                  type="password"
                                  className="admin-input"
                                  aria-label={`Mật khẩu mới cho ${u.username}`}
                                  minLength={8}
                                  required
                                  placeholder="Mật khẩu mới (≥8 ký tự)"
                                  value={resetPasswordVal}
                                  onChange={(e) => setResetPasswordVal(e.target.value)}
                                />
                                <button
                                  type="submit"
                                  className="button button-primary button-small"
                                  disabled={busy}
                                >
                                  Lưu
                                </button>
                                <button
                                  type="button"
                                  className="button button-secondary button-small"
                                  onClick={() => {
                                    setResetUserId(null);
                                    setResetPasswordVal('');
                                  }}
                                >
                                  Hủy
                                </button>
                              </form>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {!usersQuery.isPending &&
                      !usersQuery.error &&
                      !(usersQuery.data?.items ?? []).length && (
                        <tr>
                          <td colSpan={5} className="admin-table-empty">
                            Không có tài khoản phù hợp bộ lọc.
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
              {(usersQuery.data?.total ?? 0) > 25 && (
                <nav className="pagination" aria-label="Phân trang danh sách tài khoản">
                  <button
                    type="button"
                    disabled={userPage <= 1}
                    onClick={() => setUserPage((p) => p - 1)}
                    aria-label="Trang trước"
                  >
                    <ArrowLeft size={18} />
                  </button>
                  <span>
                    Trang {userPage} / {Math.ceil((usersQuery.data?.total ?? 0) / 25)}
                  </span>
                  <button
                    type="button"
                    disabled={userPage * 25 >= (usersQuery.data?.total ?? 0)}
                    onClick={() => setUserPage((p) => p + 1)}
                    aria-label="Trang sau"
                  >
                    <ArrowRight size={18} />
                  </button>
                </nav>
              )}
            </section>
          </>
        )}
      </div>
      <EssayGradingModal
        attemptId={gradingAttemptId}
        onClose={() => setGradingAttemptId(null)}
        onGraded={() => {
          showMsg('success', 'Đã lưu điểm chấm tự luận thành công.');
          refreshAll();
        }}
      />
      <StudentProfileModal
        userId={profileUserId}
        onClose={() => setProfileUserId(null)}
        onUpdated={() => {
          refreshAll();
        }}
        onOpenAttempt={(attemptId) => {
          setProfileUserId(null);
          setGradingAttemptId(attemptId);
        }}
      />

      {/* Nhật ký hệ thống Modal (ADMIN ONLY) */}
      <Dialog
        open={isSuperAdmin && auditModalOpen}
        onOpenChange={(open) => {
          if (!open) setAuditModalOpen(false);
        }}
        size="xl"
        hideHeader
        title="Nhật ký hệ thống"
      >
        <div className="admin-modal-head">
          <div>
            <h2>Nhật ký hệ thống</h2>
            <div className="admin-sub">
              Theo dõi lịch sử thao tác quản trị và hoạt động hệ thống
              {auditLogsQuery.data
                ? ` · ${auditLogsQuery.data.total.toLocaleString('vi-VN')} bản ghi`
                : ''}
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            onClick={() => setAuditModalOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="admin-toolbar">
          <select
            className="admin-select"
            aria-label="Lọc theo loại sự kiện"
            value={auditEventFilter}
            onChange={(e) => {
              setAuditEventFilter(e.target.value);
              setAuditPage(1);
            }}
          >
            <option value="">Tất cả sự kiện</option>
            {Object.entries(AUDIT_EVENT_LABELS)
              .sort(([, a], [, b]) => a.localeCompare(b, 'vi'))
              .map(([evKey, evLabel]) => (
                <option key={evKey} value={evKey}>
                  {evLabel}
                </option>
              ))}
          </select>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => void auditLogsQuery.refetch()}
          >
            <RefreshCw size={14} aria-hidden="true" /> Tải lại
          </button>
        </div>

        <div className="admin-table-wrap" style={{ maxHeight: '460px', overflowY: 'auto' }}>
          <table className="admin-table">
            <thead>
              <tr>
                <th>Thời gian</th>
                <th>Người thực hiện</th>
                <th>Sự kiện</th>
                <th>Chi tiết / Đối tượng</th>
              </tr>
            </thead>
            <tbody>
              {auditLogsQuery.isPending && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Đang tải nhật ký hệ thống...
                  </td>
                </tr>
              )}
              {auditLogsQuery.error && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Không tải được nhật ký hệ thống.{' '}
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void auditLogsQuery.refetch()}
                    >
                      Thử lại
                    </button>
                  </td>
                </tr>
              )}
              {(auditLogsQuery.data?.items ?? []).map((log) => {
                const detail = formatAuditMetadataSummary(log.event, log.metadata);
                const resourceLabel = formatAuditResourceLabel(log.resourceId);
                return (
                  <tr key={log.id}>
                    <td className="admin-cell-nowrap">{formatDateTimeShort(log.createdAt)}</td>
                    <td>
                      <strong>{log.actor}</strong>
                    </td>
                    <td>
                      <span className="admin-tag">
                        {log.eventLabel || formatAuditEventLabel(log.event)}
                      </span>
                    </td>
                    <td>
                      {detail && <div style={{ fontSize: '0.82rem' }}>{detail}</div>}
                      <span className="admin-sub">{resourceLabel}</span>
                    </td>
                  </tr>
                );
              })}
              {!auditLogsQuery.isPending &&
                !auditLogsQuery.error &&
                !(auditLogsQuery.data?.items ?? []).length && (
                  <tr>
                    <td colSpan={4} className="admin-table-empty">
                      Không có bản ghi nhật ký phù hợp.
                    </td>
                  </tr>
                )}
            </tbody>
          </table>
        </div>

        {auditTotalPages > 1 && (
          <nav className="pagination" aria-label="Phân trang nhật ký hệ thống">
            <button
              type="button"
              disabled={auditPage <= 1}
              onClick={() => setAuditPage((p) => p - 1)}
              aria-label="Trang trước"
            >
              <ArrowLeft size={18} />
            </button>
            <span>
              Trang {auditPage} / {auditTotalPages}
            </span>
            <button
              type="button"
              disabled={auditPage >= auditTotalPages}
              onClick={() => setAuditPage((p) => p + 1)}
              aria-label="Trang sau"
            >
              <ArrowRight size={18} />
            </button>
          </nav>
        )}
      </Dialog>

      {/* Thống kê đề thi Modal */}
      <Dialog
        open={Boolean(analyticsExamId)}
        onOpenChange={(open) => {
          if (!open) setAnalyticsExamId(null);
        }}
        size="xl"
        hideHeader
        title={
          examAnalyticsQuery.data
            ? `Thống kê đề: ${examAnalyticsQuery.data.title}`
            : 'Thống kê đề thi'
        }
      >
        <div className="admin-modal-head">
          <div>
            <h2>{examAnalyticsQuery.data?.title ?? 'Thống kê đề thi'}</h2>
            <div className="admin-sub">
              Phân tích điểm số tổng hợp và tỉ lệ làm đúng từng câu hỏi
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            onClick={() => setAnalyticsExamId(null)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {examAnalyticsQuery.isPending ? (
          <p className="admin-sub">Đang tải thống kê đề thi...</p>
        ) : examAnalyticsQuery.error ? (
          <div role="alert" className="admin-notice admin-notice-error">
            {examAnalyticsQuery.error.message}{' '}
            <button
              type="button"
              className="button button-secondary button-small"
              style={{ marginLeft: '8px' }}
              onClick={() => void examAnalyticsQuery.refetch()}
            >
              Thử lại
            </button>
          </div>
        ) : examAnalyticsQuery.data ? (
          <div style={{ display: 'grid', gap: '16px' }}>
            <div className="admin-metric-strip" style={{ marginBottom: 0 }}>
              <div className="admin-metric-cell">
                <span>Lượt nộp bài</span>
                <strong>{examAnalyticsQuery.data.submittedCount}</strong>
                <small>{examAnalyticsQuery.data.gradedCount} đã có điểm tổng kết</small>
              </div>
              <div className="admin-metric-cell">
                <span>Chờ chấm tự luận</span>
                <strong
                  style={
                    examAnalyticsQuery.data.pendingManualCount > 0
                      ? { color: 'var(--portal-error)' }
                      : undefined
                  }
                >
                  {examAnalyticsQuery.data.pendingManualCount}
                </strong>
                <small>Chưa tính vào điểm trung bình</small>
              </div>
              <div className="admin-metric-cell">
                <span>Điểm trung bình</span>
                <strong>
                  {examAnalyticsQuery.data.avgScore !== null
                    ? `${examAnalyticsQuery.data.avgScore} / ${examAnalyticsQuery.data.maxPoints}`
                    : '—'}
                </strong>
                <small>
                  Trung vị:{' '}
                  {examAnalyticsQuery.data.medianScore !== null
                    ? examAnalyticsQuery.data.medianScore
                    : '—'}
                </small>
              </div>
              <div className="admin-metric-cell">
                <span>Phổ điểm (Thấp – Cao)</span>
                <strong>
                  {examAnalyticsQuery.data.minScore !== null &&
                  examAnalyticsQuery.data.maxScore !== null
                    ? `${examAnalyticsQuery.data.minScore} – ${examAnalyticsQuery.data.maxScore}`
                    : '—'}
                </strong>
                <small>Thang {examAnalyticsQuery.data.maxPoints} điểm</small>
              </div>
            </div>

            <div className="admin-table-wrap" style={{ maxHeight: '420px', overflowY: 'auto' }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Câu</th>
                    <th>Dạng câu hỏi</th>
                    <th className="admin-cell-num">Lượt làm</th>
                    <th className="admin-cell-num">Tỉ lệ đúng</th>
                    <th className="admin-cell-num">Tỉ lệ bỏ trống</th>
                    <th className="admin-cell-num">Điểm TB</th>
                  </tr>
                </thead>
                <tbody>
                  {examAnalyticsQuery.data.questions.map((q) => (
                    <tr key={`${q.questionId}-${q.branchId ?? ''}`}>
                      <td className="admin-cell-nowrap">
                        <strong>Câu {q.number}</strong>
                        {q.branchId && <span className="admin-subtext">{q.branchId}</span>}
                      </td>
                      <td>
                        <span className="admin-tag admin-tag-muted">
                          {KIND_LABELS[q.kind as QuestionKind] ?? q.kind}
                        </span>
                      </td>
                      <td className="admin-cell-num">{q.attempts}</td>
                      <td className="admin-cell-num">
                        <span
                          className={`admin-tag ${
                            q.attempts === 0
                              ? 'admin-tag-muted'
                              : q.correctRate >= 70
                                ? 'admin-tag-success'
                                : q.correctRate < 40
                                  ? 'admin-tag-danger'
                                  : 'admin-tag-warning'
                          }`}
                        >
                          {q.correctRate}%
                        </span>
                      </td>
                      <td className="admin-cell-num">{q.skipRate}%</td>
                      <td className="admin-cell-num">
                        {q.avgPoints} / {q.maxPoints}
                      </td>
                    </tr>
                  ))}
                  {!examAnalyticsQuery.data.questions.length && (
                    <tr>
                      <td colSpan={6} className="admin-table-empty">
                        Chưa có dữ liệu thống kê câu hỏi.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Dialog>

      {/* Edit Bank Question Modal */}
      <Dialog
        open={Boolean(editingQ)}
        onOpenChange={(open) => {
          if (!open && !busy) closeEditQuestion();
        }}
        size="lg"
        hideHeader
        preventDismiss={busy}
        title="Chỉnh sửa câu hỏi ngân hàng"
      >
        <div className="admin-modal-head">
          <div>
            <h2>Chỉnh sửa câu hỏi</h2>
            {editingQ && (
              <div className="admin-sub">
                {formatExamCode(editingQ.typeCode)} · {editingQ.subjectName} ·{' '}
                {KIND_LABELS[editingQ.kind] ?? editingQ.kind}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={closeEditQuestion}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {editingQ && (
          <form
            onSubmit={(e) => void handleUpdateQuestion(e)}
            style={{ display: 'grid', gap: '12px' }}
          >
            <div className="admin-form-grid">
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-edit-q-difficulty`}>Độ khó</label>
                <select
                  id={`${idPrefix}-edit-q-difficulty`}
                  className="admin-select"
                  value={editQDifficulty}
                  onChange={(e) =>
                    setEditQDifficulty(e.target.value as 'BASIC' | 'STANDARD' | 'ADVANCED')
                  }
                >
                  <option value="BASIC">Cơ bản</option>
                  <option value="STANDARD">Tiêu chuẩn</option>
                  <option value="ADVANCED">Nâng cao</option>
                </select>
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-edit-q-topic`}>Chủ đề / Chương</label>
                <input
                  id={`${idPrefix}-edit-q-topic`}
                  className="admin-input"
                  value={editQTopic}
                  onChange={(e) => setEditQTopic(e.target.value)}
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-edit-q-points`}>Điểm tối đa</label>
                <input
                  id={`${idPrefix}-edit-q-points`}
                  type="number"
                  step="any"
                  className="admin-input"
                  min={0.01}
                  max={150}
                  value={editQPoints}
                  onChange={(e) => setEditQPoints(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-edit-q-prompt`}>Nội dung câu hỏi (LaTeX)</label>
              <LatexToolbar
                inputRef={editQPromptRef}
                value={editQPrompt}
                onChange={setEditQPrompt}
              />
              <textarea
                id={`${idPrefix}-edit-q-prompt`}
                ref={editQPromptRef}
                className="admin-textarea admin-textarea-sm"
                required
                value={editQPrompt}
                onChange={(e) => setEditQPrompt(e.target.value)}
              />
              {editQImageUrl && (
                <div className="admin-actions-inline" style={{ marginTop: '6px' }}>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={busy}
                    onClick={() => setEditQImageUrl('')}
                  >
                    <X size={13} aria-hidden="true" /> Gỡ ảnh minh họa
                  </button>
                </div>
              )}
              <LatexLivePreview text={editQPrompt} imageSrc={editQImageUrl} />
            </div>

            {editingQ.kind === 'SINGLE_CHOICE' &&
              (() => {
                const safeOptIdx = Math.min(activeEditOptIdx, Math.max(0, editQOptions.length - 1));
                return (
                  <div>
                    <LatexToolbar
                      inputRef={activeEditOptRef}
                      value={editQOptions[safeOptIdx]?.text ?? ''}
                      targetLabel={`Phương án ${editQOptions[safeOptIdx]?.id ?? 'A'}`}
                      onChange={(nextVal) => {
                        setEditQOptions((prev) =>
                          prev.map((row, i) =>
                            i === safeOptIdx ? { ...row, text: nextVal } : row,
                          ),
                        );
                      }}
                    />
                    <div className="admin-form-grid" style={{ marginTop: '8px' }}>
                      {editQOptions.map((opt, idx) => (
                        <div className="admin-field" key={opt.id}>
                          <div
                            className="admin-actions-inline"
                            style={{ justifyContent: 'space-between' }}
                          >
                            <label>
                              Phương án {opt.id}{' '}
                              <input
                                type="radio"
                                name="editSingleCorrect"
                                checked={editQCorrectOpt === opt.id}
                                onChange={() => setEditQCorrectOpt(opt.id)}
                              />{' '}
                              Đáp án đúng
                            </label>
                            {editQOptions.length > 2 && (
                              <button
                                type="button"
                                className="icon-button"
                                aria-label={`Xóa phương án ${opt.id}`}
                                disabled={busy}
                                onClick={() => {
                                  const next = editQOptions.filter((_, i) => i !== idx);
                                  setEditQOptions(next);
                                  if (editQCorrectOpt === opt.id) {
                                    setEditQCorrectOpt(next[0]?.id ?? 'A');
                                  }
                                  setActiveEditOptIdx((prev) =>
                                    Math.min(prev, Math.max(0, next.length - 1)),
                                  );
                                }}
                              >
                                <X size={14} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <input
                            ref={(el) => {
                              editQOptionElRefs.current[idx] = el;
                              if (idx === safeOptIdx) activeEditOptRef.current = el;
                            }}
                            className="admin-input"
                            aria-label={`Nội dung phương án ${opt.id}`}
                            required
                            value={opt.text}
                            onFocus={(e) => {
                              setActiveEditOptIdx(idx);
                              activeEditOptRef.current = e.currentTarget;
                            }}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditQOptions((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, text: val } : row)),
                              );
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    {editQOptions.length < 12 && (
                      <div className="admin-actions-inline" style={{ marginTop: '8px' }}>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => {
                            const newId = nextOptionId(editQOptions.map((o) => o.id));
                            setEditQOptions((prev) => [...prev, { id: newId, text: '' }]);
                          }}
                        >
                          <Plus size={13} aria-hidden="true" /> Thêm phương án
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

            {editingQ.kind === 'TRUE_FALSE' &&
              (() => {
                const safeStmtIdx = Math.min(
                  activeEditStmtIdx,
                  Math.max(0, editQStatements.length - 1),
                );
                return (
                  <div>
                    <LatexToolbar
                      inputRef={activeEditStmtRef}
                      value={editQStatements[safeStmtIdx]?.text ?? ''}
                      targetLabel={`Ý ${String.fromCharCode(97 + safeStmtIdx)})`}
                      onChange={(nextVal) => {
                        setEditQStatements((prev) =>
                          prev.map((row, i) =>
                            i === safeStmtIdx ? { ...row, text: nextVal } : row,
                          ),
                        );
                      }}
                    />
                    <div className="admin-form-grid" style={{ marginTop: '8px' }}>
                      {editQStatements.map((st, idx) => {
                        const letter = String.fromCharCode(97 + idx);
                        const checked = Boolean(editQStmtAnswers[idx]);
                        return (
                          <div className="admin-field" key={idx}>
                            <div
                              className="admin-actions-inline"
                              style={{ justifyContent: 'space-between' }}
                            >
                              <label>
                                Ý {letter}){' '}
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const val = e.target.checked;
                                    setEditQStmtAnswers((prev) =>
                                      editQStatements.map((_, i) =>
                                        i === idx ? val : Boolean(prev[i]),
                                      ),
                                    );
                                  }}
                                />{' '}
                                {checked ? 'Đúng' : 'Sai'}
                              </label>
                              {editQStatements.length > 1 && (
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={`Xóa ý ${letter}`}
                                  disabled={busy}
                                  onClick={() => {
                                    const nextStmts = editQStatements.filter((_, i) => i !== idx);
                                    setEditQStatements(nextStmts);
                                    setEditQStmtAnswers((prev) => prev.filter((_, i) => i !== idx));
                                    setActiveEditStmtIdx((prev) =>
                                      Math.min(prev, Math.max(0, nextStmts.length - 1)),
                                    );
                                  }}
                                >
                                  <X size={14} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                            <input
                              ref={(el) => {
                                editQStatementElRefs.current[idx] = el;
                                if (idx === safeStmtIdx) activeEditStmtRef.current = el;
                              }}
                              className="admin-input"
                              aria-label={`Nội dung ý ${letter}`}
                              required
                              value={st.text}
                              onFocus={(e) => {
                                setActiveEditStmtIdx(idx);
                                activeEditStmtRef.current = e.currentTarget;
                              }}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEditQStatements((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, text: val } : row)),
                                );
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                    {editQStatements.length < 10 && (
                      <div className="admin-actions-inline" style={{ marginTop: '8px' }}>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => {
                            setEditQStatements((prev) => [...prev, { text: '' }]);
                            setEditQStmtAnswers((prev) => [...prev, false]);
                          }}
                        >
                          <Plus size={13} aria-hidden="true" /> Thêm mệnh đề
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

            {editingQ.kind === 'MATCHING' && (
              <div style={{ display: 'grid', gap: '12px' }}>
                <div>
                  <div
                    className="admin-actions-inline"
                    style={{ justifyContent: 'space-between', marginBottom: '6px' }}
                  >
                    <strong style={{ fontSize: '0.86rem' }}>
                      Vế trái &amp; Đáp án khớp ({editQMatchItems.length})
                    </strong>
                    {editQMatchItems.length < 10 && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => {
                          setEditQMatchItems((prev) => [...prev, { text: '' }]);
                          setEditQMatchAnswers((prev) => [...prev, editQOptions[0]?.id ?? 'A']);
                        }}
                      >
                        <Plus size={13} aria-hidden="true" /> Thêm vế trái
                      </button>
                    )}
                  </div>
                  <div className="admin-form-grid">
                    {editQMatchItems.map((item, idx) => (
                      <div className="admin-field" key={idx}>
                        <div
                          className="admin-actions-inline"
                          style={{ justifyContent: 'space-between' }}
                        >
                          <label htmlFor={`${idPrefix}-edit-q-match-item-${idx}`}>
                            Vế trái {idx + 1} → Khớp phương án
                          </label>
                          {editQMatchItems.length > 1 && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Xóa vế trái ${idx + 1}`}
                              disabled={busy}
                              onClick={() => {
                                setEditQMatchItems((prev) => prev.filter((_, i) => i !== idx));
                                setEditQMatchAnswers((prev) => prev.filter((_, i) => i !== idx));
                              }}
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <input
                          id={`${idPrefix}-edit-q-match-item-${idx}`}
                          className="admin-input"
                          aria-label={`Nội dung vế trái ${idx + 1}`}
                          required
                          placeholder={`Nội dung vế trái ${idx + 1}`}
                          value={item.text}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditQMatchItems((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, text: val } : row)),
                            );
                          }}
                        />
                        <select
                          className="admin-select"
                          aria-label={`Đáp án khớp cho vế trái ${idx + 1}`}
                          value={editQMatchAnswers[idx] ?? editQOptions[0]?.id ?? 'A'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditQMatchAnswers((prev) =>
                              editQMatchItems.map((_, i) =>
                                i === idx ? val : (prev[i] ?? editQOptions[0]?.id ?? 'A'),
                              ),
                            );
                          }}
                        >
                          {editQOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              Đáp án: {opt.id}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div
                    className="admin-actions-inline"
                    style={{ justifyContent: 'space-between', marginBottom: '6px' }}
                  >
                    <strong style={{ fontSize: '0.86rem' }}>
                      Các phương án ghép ({editQOptions.length})
                    </strong>
                    {editQOptions.length < 12 && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => {
                          const newId = nextOptionId(editQOptions.map((o) => o.id));
                          setEditQOptions((prev) => [...prev, { id: newId, text: '' }]);
                        }}
                      >
                        <Plus size={13} aria-hidden="true" /> Thêm phương án
                      </button>
                    )}
                  </div>
                  <div className="admin-form-grid">
                    {editQOptions.map((opt, idx) => (
                      <div className="admin-field" key={opt.id}>
                        <div
                          className="admin-actions-inline"
                          style={{ justifyContent: 'space-between' }}
                        >
                          <label htmlFor={`${idPrefix}-edit-q-match-opt-${opt.id}`}>
                            Phương án {opt.id}
                          </label>
                          {editQOptions.length > 1 && (
                            <button
                              type="button"
                              className="icon-button"
                              aria-label={`Xóa phương án ${opt.id}`}
                              disabled={busy}
                              onClick={() => {
                                const nextOpts = editQOptions.filter((_, i) => i !== idx);
                                const fallbackId = nextOpts[0]?.id ?? 'A';
                                setEditQOptions(nextOpts);
                                setEditQMatchAnswers((prev) =>
                                  prev.map((ans) => (ans === opt.id ? fallbackId : ans)),
                                );
                              }}
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                        <input
                          id={`${idPrefix}-edit-q-match-opt-${opt.id}`}
                          className="admin-input"
                          aria-label={`Nội dung phương án ${opt.id}`}
                          required
                          placeholder={`Nội dung phương án ${opt.id}`}
                          value={opt.text}
                          onChange={(e) => {
                            const val = e.target.value;
                            setEditQOptions((prev) =>
                              prev.map((row, i) => (i === idx ? { ...row, text: val } : row)),
                            );
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {(editingQ.kind === 'SHORT_ANSWER' || editingQ.kind === 'ESSAY') && (
              <div style={{ display: 'grid', gap: '8px' }}>
                <div className="admin-form-grid">
                  <div className="admin-field">
                    <label htmlFor={`${idPrefix}-edit-q-short-answer`}>
                      {editingQ.kind === 'SHORT_ANSWER' ? 'Đáp án đúng' : 'Gợi ý chấm tự luận'}
                    </label>
                    <input
                      id={`${idPrefix}-edit-q-short-answer`}
                      className="admin-input"
                      required={editingQ.kind === 'SHORT_ANSWER'}
                      value={editQShortAnswer}
                      onChange={(e) => setEditQShortAnswer(e.target.value)}
                    />
                  </div>
                  {editingQ.kind === 'SHORT_ANSWER' && (
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-edit-q-short-type`}>
                        Kiểu dữ liệu / Chuẩn hóa đáp án
                      </label>
                      <select
                        id={`${idPrefix}-edit-q-short-type`}
                        className="admin-select"
                        value={editQShortType}
                        onChange={(e) =>
                          setEditQShortType(e.target.value as 'EXACT' | 'TEXT' | 'NUMBER')
                        }
                      >
                        <option value="TEXT">Văn bản (không phân biệt hoa/thường)</option>
                        <option value="EXACT">Văn bản chính xác</option>
                        <option value="NUMBER">Số</option>
                      </select>
                    </div>
                  )}
                </div>
                {editingQ.kind === 'SHORT_ANSWER' && (
                  <div className="admin-field">
                    <label htmlFor={`${idPrefix}-edit-q-short-accepted`}>
                      Đáp án chấp nhận bổ sung (ngăn cách bằng dấu &quot;;&quot;, tối đa 20)
                    </label>
                    <input
                      id={`${idPrefix}-edit-q-short-accepted`}
                      className="admin-input"
                      placeholder="VD: 1.5; 1,5; 3/2 (để trống nếu không có)"
                      value={editQShortAccepted}
                      onChange={(e) => setEditQShortAccepted(e.target.value)}
                    />
                  </div>
                )}
                {editingQ.input?.kind === 'AUDIO' && (
                  <div className="admin-sub">
                    Câu hỏi ghi âm nói (AUDIO) — cấu hình nhập âm thanh sẽ được giữ nguyên khi lưu.
                  </div>
                )}
              </div>
            )}

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-edit-q-explanation`}>
                Lời giải / Giải thích (LaTeX)
              </label>
              <LatexToolbar
                inputRef={editQExplanationRef}
                value={editQExplanation}
                onChange={setEditQExplanation}
              />
              <textarea
                id={`${idPrefix}-edit-q-explanation`}
                ref={editQExplanationRef}
                className="admin-textarea admin-textarea-sm"
                value={editQExplanation}
                onChange={(e) => setEditQExplanation(e.target.value)}
              />
            </div>

            {editQError && (
              <div role="alert" className="admin-notice admin-notice-error">
                {editQError}
              </div>
            )}

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={closeEditQuestion}
              >
                Hủy
              </button>
              <button type="submit" className="button button-primary" disabled={busy}>
                {busy ? 'Đang lưu...' : 'Lưu thay đổi'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
