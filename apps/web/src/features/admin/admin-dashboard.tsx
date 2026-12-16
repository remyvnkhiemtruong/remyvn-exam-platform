'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Database,
  FileCheck2,
  FileText,
  FileUp,
  GraduationCap,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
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
import { formatDateTimeShort } from '@/lib/format';
import { OnlineClassesPanel } from './online-classes-panel';
import { DiscussionsPanel } from './discussions-panel';
import { ContestsPanel } from './contests-panel';
import { ExamSettingsPanel } from './exam-settings-panel';
import { EssayGradingModal } from './essay-grading-modal';
import { StudentProfileModal } from './student-profile-modal';
import { LatexToolbar, LatexLivePreview } from './latex-toolbar';
import { RowActionMenu } from './row-action-menu';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import { Failure } from '@/components/common';
import {
  ATTEMPT_STATUS_LABELS,
  AUDIT_EVENT_LABELS,
  DIFFICULTY_LABELS,
  formatExamCode,
  getSubjectMatrixPreset,
  MODE_LABELS,
  QUESTION_KIND_LABELS,
  ROLE_LABELS,
} from '../../../../../packages/exam-config/src/index';
import type { QuestionKind, Subject } from '../../../../../packages/types/src/index';
import './admin.css';

type AdminTab =
  | 'overview'
  | 'contests'
  | 'grading'
  | 'exams'
  | 'online-classes'
  | 'discussions'
  | 'exam-settings'
  | 'import'
  | 'bank'
  | 'generator'
  | 'users';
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

const SAMPLE_IMPORT_JSON = JSON.stringify(
  {
    title: 'Đề luyện tập V-SAT mẫu nhập từ trang Quản trị',
    typeCode: 'VSAT',
    subjectSlug: 'toan',
    year: 2026,
    kind: 'PRACTICE',
    difficulty: 'STANDARD',
    minutes: 90,
    published: true,
    alsoSaveToBank: true,
    source: 'Biên soạn nội bộ',
    description: 'Đề mẫu gồm 4 dạng câu hỏi trắc nghiệm V-SAT.',
    questions: [
      {
        kind: 'TRUE_FALSE',
        section: 1,
        maxPoints: 6,
        prompt: { text: 'Xét hàm số y = x^2 - 4x + 3. Khẳng định nào sau đây đúng hay sai?' },
        statements: [
          { text: 'a) Đỉnh của parabol là I(2; -1).' },
          { text: 'b) Hàm số đồng biến trên khoảng (-∞; 2).' },
          { text: 'c) Đồ thị cắt trục hoành tại hai điểm x = 1 và x = 3.' },
          { text: 'd) Giá trị nhỏ nhất của hàm số bằng -1.' },
        ],
        solution: {
          value: [true, false, true, true],
          explanation: 'y = (x - 2)^2 - 1 có đỉnh I(2; -1), nghịch biến trên (-∞; 2), cắt Ox tại 1 và 3.',
        },
      },
      {
        kind: 'SINGLE_CHOICE',
        section: 2,
        maxPoints: 6,
        prompt: { text: 'Đạo hàm của hàm số y = x^3 + 2x tại x = 1 bằng bao nhiêu?' },
        options: [
          { id: 'A', content: { text: '3' } },
          { id: 'B', content: { text: '5' } },
          { id: 'C', content: { text: '6' } },
          { id: 'D', content: { text: '4' } },
        ],
        solution: {
          value: 'B',
          explanation: "y' = 3x^2 + 2 nên y'(1) = 3(1) + 2 = 5.",
        },
      },
      {
        kind: 'MATCHING',
        section: 3,
        maxPoints: 6,
        prompt: { text: 'Ghép mỗi biểu thức ở cột trái với giá trị tương ứng ở cột phải.' },
        items: [
          { text: '1. log2(8)' },
          { text: '2. log3(9)' },
          { text: '3. log10(10000)' },
          { text: '4. log5(1)' },
        ],
        options: [
          { id: 'A', content: { text: '0' } },
          { id: 'B', content: { text: '2' } },
          { id: 'C', content: { text: '3' } },
          { id: 'D', content: { text: '4' } },
        ],
        solution: {
          value: ['C', 'B', 'D', 'A'],
          explanation: 'log2(8)=3, log3(9)=2, log10(10000)=4, log5(1)=0.',
        },
      },
      {
        kind: 'SHORT_ANSWER',
        section: 4,
        maxPoints: 6,
        prompt: { text: 'Tìm nghiệm dương của phương trình x^2 - 5x + 6 = 0 lớn hơn 2.' },
        input: { kind: 'NUMBER', maxLength: 20 },
        solution: {
          value: '3',
          normalization: 'NUMBER',
          explanation: 'Phương trình có hai nghiệm x = 2 và x = 3; nghiệm lớn hơn 2 là 3.',
        },
      },
    ],
  },
  null,
  2,
);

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

type AdminQuestionRow = {
  id: string;
  typeCode: string;
  subjectSlug: string;
  subjectName: string;
  kind: QuestionKind;
  difficulty: string;
  topic: string;
  prompt: { text: string; formula?: string; image?: { src: string; alt: string } };
  maxPoints: number;
  createdAt: string;
};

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
    grades: { grade: number; total: number; allowed: number }[];
    classes: { className: string; grade: number | null; total: number; allowed: number }[];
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

export function AdminDashboard() {
  const router = useRouter();
  const user = useUser();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<AdminTab>('overview');
  const initializedTabRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileDrawerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileDrawerOpen]);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const isSuperAdmin = Boolean(user.data?.roles?.includes('ADMIN'));
  const isAdmin = isSuperAdmin || Boolean(user.data?.roles?.includes('TEACHER'));

  // Teachers land directly on their assigned classes & sessions first; Admins land on Overview
  useEffect(() => {
    if (!user.data || initializedTabRef.current) return;
    initializedTabRef.current = true;
    const sp =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    if (sp?.has('google')) {
      setTab('online-classes');
    } else if (sp?.get('tab') === 'discussions') {
      setTab('discussions');
    } else if (!user.data.roles.includes('ADMIN') && user.data.roles.includes('TEACHER')) {
      setTab('online-classes');
    }
  }, [user.data]);

  useEffect(() => {
    if (!user.isPending && !user.isError && user.data && !isAdmin) {
      router.replace('/contests');
    }
  }, [user.isPending, user.isError, user.data, isAdmin, router]);
  const [accessUserIdsDraft, setAccessUserIdsDraft] = useState<string[]>([]);
  const [gradingAttemptId, setGradingAttemptId] = useState<string | null>(null);

  const [bankType, setBankType] = useState<ContinuousType>('VSAT');
  const [genType, setGenType] = useState<ContinuousType>('VSAT');
  const [confirmDeleteQId, setConfirmDeleteQId] = useState<string | null>(null);

  const subjectsQuery = useQuery({
    queryKey: ['admin-subjects', bankType],
    queryFn: () => api<Subject[]>(`/admin/exam-types/${bankType}/subjects`),
    enabled: isAdmin,
  });

  const genSubjectsQuery = useQuery({
    queryKey: ['admin-subjects', genType],
    queryFn: () => api<Subject[]>(`/admin/exam-types/${genType}/subjects`),
    enabled: isAdmin && tab === 'generator',
  });

  const overviewQuery = useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => api<OverviewResponse>('/admin/overview'),
    enabled: isAdmin && tab === 'overview',
  });

  const discussionsBadgeQuery = useQuery({
    queryKey: ['admin-discussions-badge'],
    queryFn: () =>
      api<{ stats: { openCount: number } }>('/admin/discussions?status=OPEN'),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const openDiscussionsCount = discussionsBadgeQuery.data?.stats?.openCount ?? 0;

  // Exams
  const [examSearch, setExamSearch] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examStatusFilter, setExamStatusFilter] = useState<'ALL' | 'PUBLISHED' | 'DRAFT' | 'ANSWERS'>('ALL');
  const examsQuery = useQuery({
    queryKey: ['admin-exams', examSearch, examSubject],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (examSearch.trim()) sp.set('q', examSearch.trim());
      if (examSubject) sp.set('subject', examSubject);
      return api<{ items: AdminExamRow[] }>(`/admin/exams?${sp.toString()}`);
    },
    enabled: isAdmin && tab === 'exams',
  });

  // Grading & Attempts
  const [gradingFilter, setGradingFilter] = useState<'PENDING' | 'ALL' | 'GRADED' | 'IN_PROGRESS'>('PENDING');
  const [gradingSearch, setGradingSearch] = useState('');
  const [gradingExamFilter, setGradingExamFilter] = useState('');
  const attemptsQuery = useQuery({
    queryKey: ['admin-attempts', gradingFilter],
    queryFn: () =>
      api<{
        items: AdminAttemptRow[];
        stats?: {
          pendingCount: number;
          gradedCount: number;
          inProgressCount: number;
          totalCount: number;
        };
      }>(`/admin/attempts?limit=200&filter=${gradingFilter}`),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });
  const pendingGradingCount =
    attemptsQuery.data?.stats?.pendingCount ??
    (attemptsQuery.data?.items ?? []).filter(
      (a) => a.pendingManual && a.status !== 'IN_PROGRESS',
    ).length;

  // Question bank
  const [bankSubject, setBankSubject] = useState('toan');
  const [bankKind, setBankKind] = useState('');
  const [bankDifficulty, setBankDifficulty] = useState('');
  const [bankSearch, setBankSearch] = useState('');
  const [bankPage, setBankPage] = useState(1);
  const bankQuery = useQuery({
    queryKey: ['admin-questions', bankSubject, bankKind, bankDifficulty, bankSearch, bankPage],
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(bankPage), pageSize: '20' });
      if (bankSubject) sp.set('subject', bankSubject);
      if (bankKind) sp.set('kind', bankKind);
      if (bankDifficulty) sp.set('difficulty', bankDifficulty);
      if (bankSearch.trim()) sp.set('q', bankSearch.trim());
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

  const usersQuery = useQuery({
    queryKey: [
      'admin-users',
      userSearch,
      userGrade,
      userClass,
      userOnlineClassId,
      userAccessFilter,
      userPage,
    ],
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(userPage), pageSize: '25' });
      if (userSearch.trim()) sp.set('q', userSearch.trim());
      if (userGrade) sp.set('grade', userGrade);
      if (userClass) sp.set('className', userClass);
      if (userOnlineClassId) sp.set('onlineClassId', userOnlineClassId);
      if (userAccessFilter) sp.set('examAccess', userAccessFilter);
      return api<UsersResponse>(`/admin/users?${sp.toString()}`);
    },
    enabled: isAdmin && (tab === 'users' || tab === 'exams'),
  });

  // Per-exam access editor
  const [accessExamId, setAccessExamId] = useState<string | null>(null);
  const [accessModeDraft, setAccessModeDraft] = useState<'OPEN_TO_ALLOWED' | 'RESTRICTED'>('OPEN_TO_ALLOWED');
  const [accessGradesDraft, setAccessGradesDraft] = useState<number[]>([]);
  const [accessClassesDraft, setAccessClassesDraft] = useState<string[]>([]);

  // Import Exam
  const [importJson, setImportJson] = useState('');
  const [importSaveBank, setImportSaveBank] = useState(true);

  const importPreview = useMemo(() => {
    if (!importJson.trim()) return null;
    try {
      const parsed = JSON.parse(importJson) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false as const };
      }
      const obj = parsed as {
        title?: string;
        subjectSlug?: string;
        minutes?: number;
        questions?: { kind?: string }[];
        paper?: { questions?: { kind?: string }[] };
      };
      const qs = Array.isArray(obj.questions)
        ? obj.questions
        : Array.isArray(obj.paper?.questions)
          ? obj.paper.questions
          : [];
      const counts: Record<string, number> = {};
      for (const q of qs) {
        const k = q?.kind ?? 'UNKNOWN';
        counts[k] = (counts[k] ?? 0) + 1;
      }
      return {
        valid: true as const,
        title: obj.title ?? '(Chưa có tên đề)',
        subjectSlug: obj.subjectSlug ?? '(Chưa chọn môn)',
        minutes: obj.minutes ?? 90,
        count: qs.length,
        counts,
      };
    } catch {
      return { valid: false as const };
    }
  }, [importJson]);

  // Add single question
  const [newQKind, setNewQKind] = useState<QuestionKind>('SINGLE_CHOICE');
  const [newQSubject, setNewQSubject] = useState('toan');
  const [newQDifficulty, setNewQDifficulty] = useState<'BASIC' | 'STANDARD' | 'ADVANCED'>('STANDARD');
  const [newQTopic, setNewQTopic] = useState('');
  const [newQPrompt, setNewQPrompt] = useState('');
  const [newQImageUrl, setNewQImageUrl] = useState('');
  const [newQPoints, setNewQPoints] = useState(6);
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

  // Random Exam Generator
  const [genTitle, setGenTitle] = useState('Đề luyện tập sinh ngẫu nhiên');
  const [genSubject, setGenSubject] = useState('toan');
  const [genMinutes, setGenMinutes] = useState(90);
  const [genDifficulty, setGenDifficulty] = useState<'BASIC' | 'STANDARD' | 'ADVANCED'>('STANDARD');
  const [genPublished, setGenPublished] = useState(true);
  const [genVariantCount, setGenVariantCount] = useState(1);
  const [genVariantMode, setGenVariantMode] = useState<'SAME_QUESTIONS' | 'DISTINCT'>(
    'SAME_QUESTIONS',
  );
  const [genShuffleOptions, setGenShuffleOptions] = useState(true);
  const [genStartCode, setGenStartCode] = useState(101);
  const [genBlueprint, setGenBlueprint] = useState<
    Record<
      QuestionKind,
      {
        count: number;
        difficulty: 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED';
        topic: string;
        pointsPerQuestion?: number;
        sectionTitle?: string;
      }
    >
  >({
    TRUE_FALSE: { count: 5, difficulty: 'ALL', topic: '' },
    SINGLE_CHOICE: { count: 5, difficulty: 'ALL', topic: '' },
    MATCHING: { count: 2, difficulty: 'ALL', topic: '' },
    SHORT_ANSWER: { count: 3, difficulty: 'ALL', topic: '' },
    ESSAY: { count: 0, difficulty: 'ALL', topic: '' },
  });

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

  function showMsg(kind: 'success' | 'error', text: string) {
    setNotice({ kind, text });
  }

  function refreshAll() {
    void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams-options'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-attempts'] });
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
      const res = await api<{ added: number; skipped: number }>('/admin/questions/sync-from-exams', {
        method: 'POST',
        body: '{}',
      });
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
      showMsg('success', `Đã chuyển trạng thái đề "${exam.title}" sang ${status}.`);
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

  function handleJsonFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImportJson(String(reader.result ?? ''));
      e.target.value = '';
    };
    reader.onerror = () => {
      showMsg('error', 'Không đọc được tệp JSON đã chọn.');
      e.target.value = '';
    };
    reader.readAsText(file, 'utf-8');
  }

  async function handleImportExam(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    let parsed: Record<string, unknown>;
    try {
      const raw = JSON.parse(importJson) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        showMsg('error', 'Nội dung JSON phải là một đối tượng đề thi hợp lệ.');
        return;
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      showMsg('error', 'JSON không hợp lệ. Vui lòng kiểm tra cú pháp hoặc dùng mẫu JSON chuẩn.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{
        id: string;
        title: string;
        questionCount: number;
        savedToBank: number;
      }>('/admin/exams/import', {
        method: 'POST',
        body: JSON.stringify({ ...parsed, alsoSaveToBank: importSaveBank }),
      });
      showMsg(
        'success',
        `Đã nhập đề "${res.title}" (${res.questionCount} câu, lưu ${res.savedToBank} câu vào Ngân hàng).`,
      );
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Nhập đề thất bại.');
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
      showMsg('success', 'Đã xóa câu hỏi khỏi Ngân hàng.');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể xóa câu hỏi.');
    } finally {
      setBusy(false);
    }
  }

  function applyAvailablePreset() {
    const avail = genAvailabilityQuery.data?.availability ?? {};
    setGenBlueprint({
      TRUE_FALSE: { count: Math.min(9, avail.TRUE_FALSE ?? 0), difficulty: 'ALL', topic: '' },
      SINGLE_CHOICE: { count: Math.min(6, avail.SINGLE_CHOICE ?? 0), difficulty: 'ALL', topic: '' },
      MATCHING: { count: Math.min(4, avail.MATCHING ?? 0), difficulty: 'ALL', topic: '' },
      SHORT_ANSWER: { count: Math.min(6, avail.SHORT_ANSWER ?? 0), difficulty: 'ALL', topic: '' },
      ESSAY: { count: Math.min(1, avail.ESSAY ?? 0), difficulty: 'ALL', topic: '' },
    });
  }

  async function handleGenerateExam(e: FormEvent) {
    e.preventDefault();
    setNotice(null);
    const blueprint = ALL_KINDS.map((kind) => ({
      kind,
      count: Number(genBlueprint[kind].count) || 0,
      difficulty: genBlueprint[kind].difficulty,
      ...(genBlueprint[kind].topic.trim() ? { topic: genBlueprint[kind].topic.trim() } : {}),
      ...(genBlueprint[kind].pointsPerQuestion !== undefined
        ? { pointsPerQuestion: genBlueprint[kind].pointsPerQuestion }
        : {}),
      ...(genBlueprint[kind].sectionTitle ? { sectionTitle: genBlueprint[kind].sectionTitle } : {}),
    })).filter((r) => r.count > 0);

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
        variantCount?: number;
        distinctQuestionCount?: number;
        variants?: Array<{ variantCode: number | null }>;
      }>(
        '/admin/exams/generate',
        {
          method: 'POST',
          body: JSON.stringify({
            title: genTitle.trim(),
            typeCode: genType,
            subjectSlug: genSubject,
            year: new Date().getFullYear(),
            difficulty: genDifficulty,
            minutes: Number(genMinutes) || 90,
            published: genPublished,
            variantCount: Math.max(1, Math.min(24, Number(genVariantCount) || 1)),
            variantMode: genVariantMode,
            shuffleOptions: genShuffleOptions,
            startCode: Number(genStartCode) || 101,
            blueprint,
          }),
        },
      );
      const codes = (res.variants ?? [])
        .map((v) => v.variantCode)
        .filter((c): c is number => c !== null);
      showMsg(
        'success',
        codes.length > 1
          ? `Đã sinh ${codes.length} mã đề (${codes.join(', ')}) cho "${res.title}" · ${res.questionCount} câu, ${res.maxPoints} điểm mỗi đề · dùng ${res.distinctQuestionCount ?? res.questionCount} câu khác nhau từ ngân hàng.`
          : `Đã sinh đề "${res.title}" (${res.questionCount} câu, ${res.maxPoints} điểm). Bạn có thể xem và quản lý trong mục Ngân hàng đề thi.`,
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
    setBusy(true);
    try {
      await api('/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          fullName: newFullName.trim(),
          password: newPassword,
          roles: [newRole],
        }),
      });
      showMsg(
        'success',
        `Đã tạo tài khoản "${newUsername.trim()}" (${ROLE_LABELS[newRole] ?? newRole}).`,
      );
      setNewUsername('');
      setNewFullName('');
      setNewPassword('');
      refreshAll();
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không thể tạo tài khoản.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleUserActive(u: AdminUserRow) {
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
      setAccessClassesDraft(cfg.classNames);
      setAccessUserIdsDraft(cfg.users.map((u) => u.id));
    } catch (err) {
      showMsg('error', err instanceof Error ? err.message : 'Không tải được cấu hình phân quyền đề.');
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
          classNames: accessModeDraft === 'RESTRICTED' ? accessClassesDraft : [],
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

  useEffect(() => {
    if (bankQuery.data && bankPage > bankTotalPages) setBankPage(bankTotalPages);
  }, [bankQuery.data, bankPage, bankTotalPages]);

  useEffect(() => {
    if (usersQuery.data && userPage > userTotalPages) setUserPage(userTotalPages);
  }, [usersQuery.data, userPage, userTotalPages]);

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
          Đăng nhập bằng tài khoản Quản trị viên hoặc Giáo viên để quản lý đề thi, ngân hàng câu
          hỏi và tài khoản thí sinh.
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

  const subjects = subjectsQuery.data ?? [];
  const genSubjects = genSubjectsQuery.data ?? subjects;
  const avail = genAvailabilityQuery.data?.availability ?? {};
  const genPresetRules = new Map(
    getSubjectMatrixPreset(genType, genSubject).rules.map((r) => [r.kind, r.pointsPerQuestion]),
  );
  const totalGenQuestions = ALL_KINDS.reduce((sum, k) => sum + (Number(genBlueprint[k].count) || 0), 0);
  const totalGenPoints = Number(
    ALL_KINDS.reduce(
      (sum, k) =>
        sum +
        (Number(genBlueprint[k].count) || 0) *
          (genBlueprint[k].pointsPerQuestion ?? genPresetRules.get(k) ?? KIND_POINTS[k]),
      0,
    ).toFixed(2),
  );
  const hasShortage = ALL_KINDS.some(
    (k) => (Number(genBlueprint[k].count) || 0) > (avail[k] ?? 0),
  );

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
      subtitle: 'Tiếp nhận và giải đáp thắc mắc chung và câu hỏi trong chế độ luyện tập của học sinh',
    },
    'exam-settings': {
      title: 'Hiển thị loại kỳ thi',
      subtitle: 'Bật hoặc tắt hiển thị các loại kỳ thi trên hệ thống',
    },
    import: {
      title: 'Nhập đề thi',
      subtitle: 'Tải lên hoặc dán tệp JSON đề thi',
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
            { id: 'import', label: 'Nhập đề thi', icon: FileUp },
            { id: 'bank', label: 'Ngân hàng câu hỏi', icon: Database },
            { id: 'generator', label: 'Sinh đề ngẫu nhiên', icon: Shuffle },
          ],
        },
        {
          label: 'HỆ THỐNG & PHÂN QUYỀN',
          items: [
            { id: 'users', label: 'Tài khoản & Phân quyền', icon: Users },
            {
              id: 'exam-settings' as const,
              label: 'Hiển thị loại kỳ thi',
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
          ],
        },
        {
          label: 'KHO ĐỀ & NGÂN HÀNG',
          items: [
            { id: 'exams', label: 'Ngân hàng đề thi', icon: FileText },
            { id: 'import', label: 'Nhập đề thi', icon: FileUp },
            { id: 'bank', label: 'Ngân hàng câu hỏi', icon: Database },
            { id: 'generator', label: 'Sinh đề ngẫu nhiên', icon: Shuffle },
          ],
        },
        {
          label: 'QUẢN LÝ & TỔNG QUAN',
          items: [
            { id: 'users', label: 'Học sinh & Phân quyền', icon: Users },
            { id: 'overview', label: 'Tổng quan', icon: BarChart3 },
          ],
        },
      ];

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
            <div>
              <span className="admin-sidebar-brand">
                {isSuperAdmin ? 'Quản trị hệ thống' : 'Không gian Giáo viên'}
              </span>
            </div>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={sidebarCollapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'}
            onClick={() => {
              if (mobileDrawerOpen) setMobileDrawerOpen(false);
              else setSidebarCollapsed((v) => !v);
            }}
          >
            {mobileDrawerOpen ? (
              <X size={18} />
            ) : sidebarCollapsed ? (
              <ChevronRight size={18} />
            ) : (
              <ChevronLeft size={18} />
            )}
          </button>
        </div>
        <nav className="admin-sidebar-nav" role="tablist" aria-label="Chức năng quản trị">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {(!sidebarCollapsed || mobileDrawerOpen) && (
                <div className="admin-nav-group-label">{group.label}</div>
              )}
              <div className="admin-nav-items">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      className="admin-nav-btn"
                      aria-selected={tab === item.id}
                      title={item.label}
                      onClick={() => {
                        setTab(item.id);
                        setNotice(null);
                        setMobileDrawerOpen(false);
                      }}
                    >
                      <Icon size={18} />
                      {(!sidebarCollapsed || mobileDrawerOpen) && (
                        <>
                          <span>{item.label}</span>
                          {item.id === 'grading' && pendingGradingCount > 0 && (
                            <span className="admin-nav-badge">{pendingGradingCount}</span>
                          )}
                          {item.id === 'discussions' && openDiscussionsCount > 0 && (
                            <span className="admin-nav-badge">{openDiscussionsCount}</span>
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
          type="button"
          className="button button-secondary button-small"
          aria-expanded={mobileDrawerOpen}
          onClick={() => setMobileDrawerOpen(true)}
        >
          <Menu size={16} /> Danh mục quản trị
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

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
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
                  <strong>{overviewQuery.data.stats.totalQuestions.toLocaleString('vi-VN')}</strong>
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
                  <strong>{overviewQuery.data.stats.totalAttempts.toLocaleString('vi-VN')}</strong>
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
                  <h2>Nhật ký hoạt động gần đây</h2>
                  <div className="admin-list-stack">
                    {overviewQuery.data.recentLogs.slice(0, 8).map((l) => (
                      <div className="admin-list-row" key={l.id}>
                        <div>
                          <strong>{l.actor}</strong>
                          <span className="admin-subtext">{formatDateTimeShort(l.createdAt)}</span>
                        </div>
                        <span className="admin-tag">
                          {AUDIT_EVENT_LABELS[l.event] ?? l.event}
                        </span>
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
      {tab === 'exams' && (() => {
        const allExams = examsQuery.data?.items ?? [];
        const filteredExams = allExams.filter((ex) => {
          if (examStatusFilter === 'PUBLISHED') return ex.published;
          if (examStatusFilter === 'DRAFT') return !ex.published;
          if (examStatusFilter === 'ANSWERS') return ex.answersPublished;
          return true;
        });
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
                  className="button button-secondary button-small"
                  onClick={() => setTab('generator')}
                >
                  <Shuffle size={14} aria-hidden="true" /> Sinh đề ngẫu nhiên
                </button>
                <button
                  type="button"
                  className="button button-primary button-small"
                  onClick={() => setTab('import')}
                >
                  <FileUp size={14} aria-hidden="true" /> Nhập đề thi
                </button>
              </div>
            </div>
            <div className="admin-toolbar">
              <input
                className="admin-input"
                style={{ minWidth: '240px', flex: '1 1 240px', maxWidth: '360px' }}
                placeholder="Tìm theo tên đề..."
                value={examSearch}
                onChange={(e) => setExamSearch(e.target.value)}
              />
              <select
                className="admin-select"
                value={examSubject}
                onChange={(e) => setExamSubject(e.target.value)}
              >
                <option value="">Tất cả môn học</option>
                {subjects.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                className="admin-select"
                value={examStatusFilter}
                onChange={(e) =>
                  setExamStatusFilter(e.target.value as 'ALL' | 'PUBLISHED' | 'DRAFT' | 'ANSWERS')
                }
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="PUBLISHED">Đã xuất bản</option>
                <option value="DRAFT">Bản nháp</option>
                <option value="ANSWERS">Đã công bố đáp án</option>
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
                  {filteredExams.map((exam) => (
                    <tr key={exam.id}>
                      <td>
                        <strong>{exam.title}</strong>
                        <span className="admin-subtext">
                          Năm {exam.year} · {DIFFICULTY_LABELS[exam.difficulty] ?? exam.difficulty}
                          {exam.accessCode ? ` · Mã: ${exam.accessCode}` : ''}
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
                              exam.published
                                ? 'admin-tag-success'
                                : exam.lifecycleStatus === 'REVIEW'
                                  ? 'admin-tag-warning'
                                  : exam.lifecycleStatus === 'APPROVED'
                                    ? 'admin-tag-info'
                                    : 'admin-tag-muted'
                            }`}
                          >
                            {exam.lifecycleStatus === 'REVIEW'
                              ? 'Chờ duyệt'
                              : exam.lifecycleStatus === 'APPROVED'
                                ? 'Đã duyệt'
                                : exam.lifecycleStatus === 'ARCHIVED'
                                  ? 'Đã lưu trữ'
                                  : exam.published
                                    ? 'Đã xuất bản'
                                    : 'Bản nháp'}
                          </span>
                          <span
                            className={`admin-tag ${exam.answersPublished ? 'admin-tag-info' : 'admin-tag-muted'}`}
                          >
                            {exam.answersPublished ? 'Đáp án: Công bố' : 'Đáp án: Ẩn'}
                          </span>
                          {exam.examEnded && (
                            <span className="admin-tag admin-tag-warning">Luyện tập mở</span>
                          )}
                        </div>
                      </td>
                      <td className="admin-cell-actions">
                        <div className="admin-actions-inline">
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
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => void handleTogglePublish(exam)}
                          >
                            {exam.published ? 'Ẩn đề' : 'Xuất bản'}
                          </button>
                          <RowActionMenu
                            disabled={busy}
                            ariaLabel={`Thao tác khác cho ${exam.title}`}
                            items={[
                              {
                                label: exam.answersPublished ? 'Ẩn đáp án' : 'Công bố đáp án',
                                onClick: () => void handleToggleAnswersPublished(exam),
                              },
                              {
                                label: exam.examEnded ? 'Mở lại kỳ thi' : 'Kết thúc kỳ thi',
                                onClick: () => void handleToggleExamEnded(exam),
                              },
                              {
                                label: exam.accessCode ? 'Đổi mã truy cập' : 'Đặt mã truy cập',
                                onClick: () => void handleSetAccessCode(exam),
                              },
                              {
                                label: 'Phân quyền truy cập',
                                onClick: () => void openExamAccessEditor(exam.id),
                              },
                              ...((exam.lifecycleStatus ?? (exam.published ? 'PUBLISHED' : 'DRAFT')) ===
                              'DRAFT'
                                ? [
                                    {
                                      label: 'Gửi duyệt đề',
                                      onClick: () => void handleTransitionLifecycle(exam, 'REVIEW'),
                                    },
                                  ]
                                : []),
                              ...(isSuperAdmin && exam.lifecycleStatus === 'REVIEW'
                                ? [
                                    {
                                      label: 'Phê duyệt đề',
                                      onClick: () => void handleTransitionLifecycle(exam, 'APPROVED'),
                                    },
                                  ]
                                : []),
                              ...(isSuperAdmin && exam.lifecycleStatus !== 'ARCHIVED'
                                ? [
                                    {
                                      label: 'Lưu trữ đề',
                                      onClick: () => void handleTransitionLifecycle(exam, 'ARCHIVED'),
                                    },
                                  ]
                                : []),
                              {
                                label: 'Nhân bản đề',
                                onClick: () => void handleCloneExam(exam),
                              },
                              {
                                label: 'Xuất JSON đề thi',
                                onClick: () => void handleExportExamJson(exam),
                              },
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!examsQuery.isPending &&
                    !examsQuery.error &&
                    !filteredExams.length && (
                      <tr>
                        <td colSpan={6} className="admin-table-empty">
                          Chưa có đề thi phù hợp trong ngân hàng đề thi.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
            {accessExamId && (
              <div className="admin-access-editor">
                <h3>
                  Phân quyền đề thi:{' '}
                  {(examsQuery.data?.items ?? []).find((ex) => ex.id === accessExamId)?.title ?? ''}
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
                      <label>Chọn Lớp cụ thể ({accessClassesDraft.length} lớp đã chọn)</label>
                      <div className="admin-class-grid">
                        {(usersQuery.data?.summary.classes ?? []).map((c) => {
                          const selected = accessClassesDraft.includes(c.className);
                          return (
                            <button
                              key={c.className}
                              type="button"
                              className="admin-class-chip"
                              aria-pressed={selected}
                              onClick={() =>
                                setAccessClassesDraft(
                                  selected
                                    ? accessClassesDraft.filter((x) => x !== c.className)
                                    : [...accessClassesDraft, c.className],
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
      {tab === 'grading' && (() => {
        const allAttempts = attemptsQuery.data?.items ?? [];
        const stats = attemptsQuery.data?.stats;
        const pendingCount =
          stats?.pendingCount ??
          allAttempts.filter((a) => a.pendingManual && a.status !== 'IN_PROGRESS').length;
        const gradedCount =
          stats?.gradedCount ??
          allAttempts.filter((a) => !a.pendingManual && a.status !== 'IN_PROGRESS').length;
        const inProgressCount =
          stats?.inProgressCount ??
          allAttempts.filter((a) => a.status === 'IN_PROGRESS').length;
        const totalCount = stats?.totalCount ?? allAttempts.length;
        const uniqueExams = Array.from(new Set(allAttempts.map((a) => a.examTitle))).sort();

        const filteredAttempts = allAttempts.filter((a) => {
          if (gradingExamFilter && a.examTitle !== gradingExamFilter) {
            return false;
          }
          if (gradingSearch.trim()) {
            const q = gradingSearch.trim().toLowerCase();
            return (
              a.fullName.toLowerCase().includes(q) ||
              a.username.toLowerCase().includes(q) ||
              a.examTitle.toLowerCase().includes(q)
            );
          }
          return true;
        });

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
                <span className="admin-metric-sub">Cần giáo viên chấm điểm & nhận xét</span>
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
                    onClick={() => setGradingFilter('PENDING')}
                  >
                    Chờ chấm ({pendingCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={gradingFilter === 'ALL'}
                    onClick={() => setGradingFilter('ALL')}
                  >
                    Tất cả ({totalCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={gradingFilter === 'GRADED'}
                    onClick={() => setGradingFilter('GRADED')}
                  >
                    Đã chấm ({gradedCount})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={gradingFilter === 'IN_PROGRESS'}
                    onClick={() => setGradingFilter('IN_PROGRESS')}
                  >
                    Đang làm ({inProgressCount})
                  </button>
                </div>
                <div className="admin-panel-head-actions">
                  <a
                    className="button button-secondary button-small"
                    href={`/api/v1/admin/attempts/export?filter=${gradingFilter}`}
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
                  style={{ minWidth: '240px', flex: '1 1 240px', maxWidth: '360px' }}
                  placeholder="Tìm tên học sinh, tài khoản hoặc tên đề..."
                  value={gradingSearch}
                  onChange={(e) => setGradingSearch(e.target.value)}
                />
                <select
                  className="admin-select"
                  value={gradingExamFilter}
                  onChange={(e) => setGradingExamFilter(e.target.value)}
                >
                  <option value="">Tất cả đề thi</option>
                  {uniqueExams.map((title) => (
                    <option key={title} value={title}>
                      {title}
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
                            <span className="admin-subtext">{a.username}</span>
                          </td>
                          <td>{a.examTitle}</td>
                          <td className="admin-cell-nowrap">{MODE_LABELS[a.mode] ?? a.mode}</td>
                          <td className="admin-cell-nowrap">
                            {a.pendingManual && a.status !== 'IN_PROGRESS' ? (
                              <span className="admin-tag admin-tag-danger">Chờ chấm tự luận</span>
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
            </section>
          </>
        );
      })()}

      {/* TAB 3: IMPORT EXAM */}
      {tab === 'import' && (
        <section className="admin-panel">
          <p className="admin-lead">
            Hỗ trợ đủ 5 dạng câu hỏi: Đúng / Sai, Trắc nghiệm 4 lựa chọn, Ghép cặp, Trả lời ngắn và
            Tự luận. Hệ thống kiểm tra cấu trúc và đáp án trước khi lưu.
          </p>
          <div className="admin-toolbar">
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => setImportJson(SAMPLE_IMPORT_JSON)}
            >
              Điền mẫu JSON chuẩn V-SAT
            </button>
            <label className="button button-secondary button-small admin-file-label">
              <FileUp size={15} /> Chọn tệp .json
              <input
                type="file"
                accept=".json,application/json"
                className="admin-file-input"
                onChange={handleJsonFileUpload}
              />
            </label>
            <label className="admin-checkbox">
              <input
                type="checkbox"
                checked={importSaveBank}
                onChange={(e) => setImportSaveBank(e.target.checked)}
              />
              Lưu kèm câu hỏi vào Ngân hàng câu hỏi
            </label>
          </div>
          <form onSubmit={(e) => void handleImportExam(e)}>
            <textarea
              className="admin-textarea admin-textarea-lg"
              placeholder="Dán nội dung JSON đề thi vào đây hoặc bấm 'Điền mẫu JSON chuẩn V-SAT'..."
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
            />
            {importPreview && (
              <div className="admin-preview-box">
                {importPreview.valid ? (
                  <>
                    <strong>{importPreview.title}</strong>
                    <span>Môn: {importPreview.subjectSlug}</span>
                    <span>Thời gian: {importPreview.minutes} phút</span>
                    <span className="admin-tag admin-tag-success">
                      {importPreview.count} câu hỏi
                    </span>
                    {Object.entries(importPreview.counts).map(([k, v]) => (
                      <span className="admin-tag" key={k}>
                        {KIND_LABELS[k as QuestionKind] ?? k}: {v}
                      </span>
                    ))}
                  </>
                ) : (
                  <span className="admin-tag admin-tag-danger">
                    JSON chưa đúng cú pháp — kiểm tra lại dấu ngoặc hoặc dấu phẩy.
                  </span>
                )}
              </div>
            )}
            <div className="admin-submit-row">
              <button
                type="submit"
                className="button button-primary"
                disabled={busy || !importJson.trim() || importPreview?.valid === false}
              >
                <FileUp size={16} /> Nhập đề thi vào hệ thống
              </button>
            </div>
          </form>
        </section>
      )}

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
                    <label>Kỳ thi</label>
                    <select
                      className="admin-select"
                      value={bankType}
                      onChange={(e) => {
                        const next = e.target.value as ContinuousType;
                        setBankType(next);
                        setNewQSubject(
                          next === 'VACT'
                            ? 'vact-tong-hop'
                            : next === 'HSCA'
                              ? 'hsca-toan'
                              : next === 'THPT'
                                ? 'thpt-toan'
                                : 'toan',
                        );
                      }}
                    >
                      <option value="VSAT">V-SAT</option>
                      <option value="VACT">V-ACT</option>
                      <option value="HSCA">H-SCA</option>
                      <option value="THPT">THPT</option>
                    </select>
                  </div>
                  <div className="admin-field">
                    <label>Môn học</label>
                    <select
                      className="admin-select"
                      value={newQSubject}
                      onChange={(e) => setNewQSubject(e.target.value)}
                    >
                      {subjects.map((s) => (
                        <option key={s.slug} value={s.slug}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="admin-field">
                    <label>Dạng câu hỏi</label>
                    <select
                      className="admin-select"
                      value={newQKind}
                      onChange={(e) => {
                        const nextKind = e.target.value as QuestionKind;
                        setNewQKind(nextKind);
                        setNewQPoints(KIND_POINTS[nextKind]);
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
                    <label>Độ khó</label>
                    <select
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
                    <label>Chủ đề / Chương</label>
                    <input
                      className="admin-input"
                      placeholder="VD: Hàm số, Đạo hàm..."
                      value={newQTopic}
                      onChange={(e) => setNewQTopic(e.target.value)}
                    />
                  </div>
                  <div className="admin-field">
                    <label>Điểm tối đa</label>
                    <input
                      type="number"
                      step="0.25"
                      className="admin-input"
                      min={0.25}
                      max={150}
                      value={newQPoints}
                      onChange={(e) => setNewQPoints(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="admin-field admin-field-block">
                  <label>Nội dung câu hỏi (Hỗ trợ LaTeX: $...$, $$...$$)</label>
                  <LatexToolbar
                    onInsert={(snippet) =>
                      setNewQPrompt((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${snippet}`)
                    }
                  />
                  <textarea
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
                      className="button button-secondary button-small"
                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                    >
                      <FileUp size={14} /> Tải ảnh minh họa (PNG/JPG/WEBP)
                      <input
                        type="file"
                        disabled={busy}
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        style={{ display: 'none' }}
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
                  <div className="admin-form-grid">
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
                          className="admin-input"
                          required
                          value={newQOptions[idx]}
                          onChange={(e) => {
                            const next = [...newQOptions];
                            next[idx] = e.target.value;
                            setNewQOptions(next);
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}

                {newQKind === 'TRUE_FALSE' && (
                  <div className="admin-form-grid">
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
                          className="admin-input"
                          required
                          value={newQStatements[idx]}
                          onChange={(e) => {
                            const next = [...newQStatements];
                            next[idx] = e.target.value;
                            setNewQStatements(next);
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}

                {newQKind === 'MATCHING' && (
                  <div className="admin-form-grid">
                    {[0, 1, 2, 3].map((idx) => (
                      <div className="admin-field" key={idx}>
                        <label>Vế trái {idx + 1} → Khớp phương án</label>
                        <input
                          className="admin-input"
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
                      <label>
                        {newQKind === 'SHORT_ANSWER' ? 'Đáp án đúng' : 'Gợi ý chấm tự luận'}
                      </label>
                      <input
                        className="admin-input"
                        required={newQKind === 'SHORT_ANSWER'}
                        value={newQShortAnswer}
                        onChange={(e) => setNewQShortAnswer(e.target.value)}
                      />
                    </div>
                    {newQKind === 'SHORT_ANSWER' && (
                      <div className="admin-field">
                        <label>Kiểu dữ liệu trả lời</label>
                        <select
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
                  <label>Lời giải / Giải thích</label>
                  <input
                    className="admin-input"
                    placeholder="Giải thích hiển thị sau khi thí sinh nộp bài..."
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
                value={bankSubject}
                onChange={(e) => {
                  setBankSubject(e.target.value);
                  setBankPage(1);
                }}
              >
                <option value="">Tất cả môn học</option>
                {subjects.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                className="admin-select"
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
              <input
                className="admin-input"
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
                    <th>Môn</th>
                    <th>Dạng</th>
                    <th>Độ khó</th>
                    <th>Điểm</th>
                    <th>Xóa</th>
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
                  {(bankQuery.data?.items ?? []).map((item) => (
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
                        {item.topic && <span className="admin-subtext">Chủ đề: {item.topic}</span>}
                      </td>
                      <td>{item.subjectName}</td>
                      <td>
                        <span className="admin-tag">
                          {KIND_LABELS[item.kind] ?? item.kind}
                        </span>
                      </td>
                      <td>{DIFFICULTY_LABELS[item.difficulty] ?? item.difficulty}</td>
                      <td>{item.maxPoints}</td>
                      <td>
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
                          <button
                            type="button"
                            className="icon-button"
                            aria-label="Xóa câu hỏi"
                            disabled={busy}
                            onClick={() => setConfirmDeleteQId(item.id)}
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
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
          <p className="admin-lead">
            {getSubjectMatrixPreset(genType, genSubject).standardNote}
          </p>
          <form onSubmit={(e) => void handleGenerateExam(e)}>
            <div className="admin-form-grid">
              <div className="admin-field">
                <label>Tên đề thi mới</label>
                <input
                  className="admin-input"
                  required
                  value={genTitle}
                  onChange={(e) => setGenTitle(e.target.value)}
                />
              </div>
              <div className="admin-field">
                <label>Kỳ thi</label>
                <select
                  className="admin-select"
                  value={genType}
                  onChange={(e) => {
                    const next = e.target.value as ContinuousType;
                    setGenType(next);
                    setGenSubject(
                      next === 'VACT'
                        ? 'vact-tong-hop'
                        : next === 'HSCA'
                          ? 'hsca-toan'
                          : next === 'THPT'
                            ? 'thpt-toan'
                            : 'toan',
                    );
                  }}
                >
                  <option value="VSAT">V-SAT</option>
                  <option value="VACT">V-ACT</option>
                  <option value="HSCA">H-SCA</option>
                  <option value="THPT">THPT</option>
                </select>
              </div>
              <div className="admin-field">
                <label>Môn học</label>
                <select
                  className="admin-select"
                  value={genSubject}
                  onChange={(e) => setGenSubject(e.target.value)}
                >
                  {genSubjects.map((s) => (
                    <option key={s.slug} value={s.slug}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="admin-field">
                <label>Thời gian làm bài (phút)</label>
                <input
                  type="number"
                  className="admin-input"
                  min={5}
                  max={300}
                  value={genMinutes}
                  onChange={(e) => setGenMinutes(Number(e.target.value))}
                />
              </div>
              <div className="admin-field">
                <label>Mức độ đề</label>
                <select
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
                <label>Số mã đề</label>
                <input
                  type="number"
                  className="admin-input"
                  min={1}
                  max={24}
                  value={genVariantCount}
                  onChange={(e) => setGenVariantCount(Number(e.target.value))}
                />
              </div>
              {genVariantCount > 1 && (
                <>
                  <div className="admin-field">
                    <label>Mã đề bắt đầu</label>
                    <input
                      type="number"
                      className="admin-input"
                      min={1}
                      max={9999}
                      value={genStartCode}
                      onChange={(e) => setGenStartCode(Number(e.target.value))}
                    />
                  </div>
                  <div className="admin-field">
                    <label>Cách tạo mã đề</label>
                    <select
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
                onClick={() => {
                  const preset = getSubjectMatrixPreset(genType, genSubject);
                  setGenMinutes(preset.minutes);
                  const nextBp: Record<
                    QuestionKind,
                    {
                      count: number;
                      difficulty: 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED';
                      topic: string;
                      pointsPerQuestion?: number;
                      sectionTitle?: string;
                    }
                  > = {
                    TRUE_FALSE: { count: 0, difficulty: 'ALL', topic: '' },
                    SINGLE_CHOICE: { count: 0, difficulty: 'ALL', topic: '' },
                    MATCHING: { count: 0, difficulty: 'ALL', topic: '' },
                    SHORT_ANSWER: { count: 0, difficulty: 'ALL', topic: '' },
                    ESSAY: { count: 0, difficulty: 'ALL', topic: '' },
                  };
                  for (const r of preset.rules) {
                    nextBp[r.kind] = {
                      count: r.count,
                      difficulty: 'ALL',
                      topic: '',
                      pointsPerQuestion: r.pointsPerQuestion,
                      sectionTitle: r.sectionTitle,
                    };
                  }
                  setGenBlueprint(nextBp);
                  showMsg('success', `Đã áp dụng: ${preset.standardNote}`);
                }}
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
              <label className="admin-checkbox">
                <input
                  type="checkbox"
                  checked={genPublished}
                  onChange={(e) => setGenPublished(e.target.checked)}
                />
                Xuất bản ngay
              </label>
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
              {ALL_KINDS.map((kind) => {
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
                        max={100}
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
                              difficulty: e.target.value as 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED',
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
          </form>
        </section>
      )}

      {/* TAB 6: USERS & ACCESS CONTROL */}
      {tab === 'contests' && <ContestsPanel />}

      {tab === 'online-classes' && <OnlineClassesPanel />}

      {tab === 'discussions' && <DiscussionsPanel />}

      {isSuperAdmin && tab === 'exam-settings' && <ExamSettingsPanel />}

      {tab === 'users' && (
        <>
          <section className="admin-panel">
            <h2>Phân quyền truy cập đề theo Khối & Lớp</h2>
            <p className="admin-lead">
              Mặc định học sinh mới nhập <strong>chưa có quyền vào phòng thi</strong>. Chọn nhanh
              theo khối, theo lớp hoặc từng học sinh bên dưới để mở hoặc thu hồi quyền làm đề.
            </p>
            <div className="admin-grade-grid">
              {(usersQuery.data?.summary.grades ?? []).map((g) => (
                <div className="admin-grade-card" key={g.grade}>
                  <div className="admin-grade-top">
                    <strong>Khối {g.grade}</strong>
                    <span
                      className={`admin-tag ${g.allowed > 0 ? 'admin-tag-success' : 'admin-tag-muted'}`}
                    >
                      {g.allowed} / {g.total} học sinh được làm đề
                    </span>
                  </div>
                  {isSuperAdmin && (
                    <div className="admin-actions-inline">
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => void handleBulkAccess({ examAccess: true, grade: g.grade })}
                      >
                        Mở quyền
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy || g.allowed === 0}
                        onClick={() => void handleBulkAccess({ examAccess: false, grade: g.grade })}
                      >
                        Thu hồi
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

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
                    <label>Tên đăng nhập</label>
                    <input
                      className="admin-input"
                      required
                      placeholder="vd: hocsinh02"
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                    />
                  </div>
                  <div className="admin-field">
                    <label>Họ và tên</label>
                    <input
                      className="admin-input"
                      required
                      placeholder="Nguyễn Văn A"
                      value={newFullName}
                      onChange={(e) => setNewFullName(e.target.value)}
                    />
                  </div>
                  <div className="admin-field">
                    <label>Mật khẩu (tối thiểu 8 ký tự)</label>
                    <input
                      type="password"
                      className="admin-input"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </div>
                  <div className="admin-field">
                    <label>Vai trò</label>
                    <select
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
                placeholder="Tìm tên, tài khoản, lớp, SĐT, email..."
                value={userSearch}
                onChange={(e) => {
                  setUserSearch(e.target.value);
                  setUserPage(1);
                }}
              />
              <select
                className="admin-select"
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
                          ) : (
                            <span
                              className={`admin-tag ${u.examAccess ? 'admin-tag-success' : 'admin-tag-muted'}`}
                            >
                              {u.examAccess ? 'Được làm đề' : 'Chưa cấp quyền'}
                            </span>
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
                            {!isStaff && (
                              <button
                                type="button"
                                className="button button-secondary button-small"
                                disabled={busy}
                                onClick={() => void handleToggleUserExamAccess(u)}
                              >
                                {u.examAccess ? 'Thu hồi' : 'Cấp quyền'}
                              </button>
                            )}
                            {(!isStaff || isSuperAdmin) && u.id !== user.data?.id && (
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
                          {resetUserId === u.id && (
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
      />
    </div>
  );
}
