'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, X, Copy, Check, BarChart2, ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '@/lib/api';
import { formatSessionRange, isAlwaysOpenIso } from '@/lib/format';
import { useUser } from '@/components/providers';
import { Dialog } from '@/components/ui/dialog';
import { RowActionMenu } from './row-action-menu';
import {
  formatExamCode,
  getSubjectMatrixPreset,
} from '../../../../../packages/exam-config/src/index';

type AdminContest = {
  id: string;
  code: string;
  title: string;
  description: string;
  examId: string | null;
  onlineClassId?: string | null;
  startsAt: string;
  endsAt: string;
  timeLimitMinutes: number | null;
  isPrivate: boolean;
  accessCode: string | null;
  scoreboardVisibility: 'VISIBLE' | 'FROZEN' | 'HIDDEN';
  scoreboardPublished: boolean;
  answersPublished?: boolean;
  freezeBeforeEndMinutes: number;
  allowVirtualAfterEnd: boolean;
  published: boolean;
  status: 'UPCOMING' | 'RUNNING' | 'ENDED';
  scoreboardFrozen: boolean;
  virtualAvailable: boolean;
};

type ScoreboardResponse = {
  contestId: string;
  title: string;
  status: string;
  scoreboardPublished: boolean;
  entries: Array<{
    rank: number;
    username: string;
    fullName: string;
    className: string;
    score: number;
    maxPoints: number;
    pendingManual?: boolean;
    elapsedSeconds: number;
    submittedAt: string | null;
  }>;
};

type ExamSourceMode = 'EXISTING_EXAM' | 'QUESTION_BANK';

type AdminSubjectOption = {
  slug: string;
  name: string;
};

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function slugifyContestCode(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

function randomAccessCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m} phút ${String(s).padStart(2, '0')} giây`;
}

export function ContestsPanel() {
  const user = useUser();
  const isSuperAdmin = Boolean(user.data?.roles?.includes('ADMIN'));
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // List filters & UI state
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'RUNNING' | 'UPCOMING' | 'ENDED'>('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scoreboardContest, setScoreboardContest] = useState<AdminContest | null>(null);
  const [monitorContest, setMonitorContest] = useState<AdminContest | null>(null);
  const [unlockingMonitorId, setUnlockingMonitorId] = useState<string | null>(null);

  const monitorQuery = useQuery({
    queryKey: ['contest-monitor', monitorContest?.id],
    enabled: Boolean(monitorContest?.id),
    refetchInterval: monitorContest ? 6000 : false,
    queryFn: () =>
      api<{
        contestId: string;
        contestTitle: string;
        summary: {
          total: number;
          inProgress: number;
          locked: number;
          warned: number;
          submitted: number;
          notStarted: number;
        };
        students: Array<{
          userId: string;
          attemptId: string | null;
          fullName: string;
          username: string;
          className: string | null;
          state: 'NOT_STARTED' | 'IN_PROGRESS' | 'WARNED' | 'LOCKED' | 'SUBMITTED';
          answeredCount: number;
          violationCount: number;
          lastReason: string | null;
          startedAt: string | null;
          submittedAt: string | null;
          score: number | null;
        }>;
      }>(`/attempts/contest/${monitorContest!.id}/monitor`),
  });

  async function handleUnlockFromMonitor(attemptId: string) {
    setUnlockingMonitorId(attemptId);
    try {
      await api(`/attempts/${attemptId}/proctor-unlock`, { method: 'POST' });
      await monitorQuery.refetch();
    } finally {
      setUnlockingMonitorId(null);
    }
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // Create / Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [editingOriginalStartsAt, setEditingOriginalStartsAt] = useState<string | null>(null);
  const [editingWasAlwaysOpen, setEditingWasAlwaysOpen] = useState(false);
  const [codeTouched, setCodeTouched] = useState(false);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [isAlwaysOpen, setIsAlwaysOpen] = useState(false);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState('90');
  const [isPrivate, setIsPrivate] = useState(true);
  const [accessCode, setAccessCode] = useState('');
  const [scoreboardVisibility, setScoreboardVisibility] = useState<'VISIBLE' | 'HIDDEN'>('HIDDEN');
  const [allowVirtualAfterEnd, setAllowVirtualAfterEnd] = useState(true);
  const [answersPublished, setAnswersPublished] = useState(false);
  const [onlineClassId, setOnlineClassId] = useState('');

  // Exam source: EXISTING_EXAM vs QUESTION_BANK
  const [sourceMode, setSourceMode] = useState<ExamSourceMode>('EXISTING_EXAM');
  const [examId, setExamId] = useState('');

  // Question Bank generator config
  const [bankTypeCode, setBankTypeCode] = useState<'VSAT' | 'THPT'>('VSAT');
  const [bankSubjectSlug, setBankSubjectSlug] = useState('ngu-van');
  const [bankDifficulty, setBankDifficulty] = useState<'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED'>(
    'ALL',
  );
  const [bankTopic, setBankTopic] = useState('');
  const [countTrueFalse, setCountTrueFalse] = useState('9');
  const [countSingleChoice, setCountSingleChoice] = useState('6');
  const [countMatching, setCountMatching] = useState('1');
  const [countShortAnswer, setCountShortAnswer] = useState('4');
  const [countEssay, setCountEssay] = useState('1');

  const listQuery = useQuery({
    queryKey: ['admin-contests'],
    queryFn: () => api<{ items: AdminContest[] }>('/admin/contests'),
    refetchInterval: 60_000,
  });

  const examsQuery = useQuery({
    queryKey: ['admin-exams-options'],
    queryFn: () =>
      api<{
        items: Array<{
          id: string;
          title: string;
          typeCode: string;
          published: boolean;
          kind?: string;
          lifecycleStatus?: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED';
        }>;
      }>('/admin/exams'),
  });

  const classesQuery = useQuery({
    queryKey: ['admin-online-classes-options'],
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string; subjectName: string }> }>(
        '/admin/online-classes',
      ),
  });

  const subjectsQuery = useQuery({
    queryKey: ['admin-contest-subjects', bankTypeCode],
    queryFn: () => api<AdminSubjectOption[]>(`/admin/exam-types/${bankTypeCode}/subjects`),
    enabled: isSuperAdmin && formOpen && !editingId && sourceMode === 'QUESTION_BANK',
  });

  const bankAvailabilityQuery = useQuery({
    queryKey: ['admin-contest-bank-availability', bankTypeCode, bankSubjectSlug],
    queryFn: () =>
      api<{ availability: Record<string, number> }>(
        `/admin/questions?type=${encodeURIComponent(bankTypeCode)}&subject=${encodeURIComponent(bankSubjectSlug)}&pageSize=1`,
      ),
    enabled:
      isSuperAdmin &&
      formOpen &&
      !editingId &&
      sourceMode === 'QUESTION_BANK' &&
      Boolean(bankSubjectSlug),
  });

  const scoreboardQuery = useQuery({
    queryKey: ['admin-contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

  // Auto-select teacher's first assigned online class when creating a new contest
  useEffect(() => {
    if (
      formOpen &&
      !editingId &&
      !isSuperAdmin &&
      !onlineClassId &&
      classesQuery.data?.items[0]?.id
    ) {
      setOnlineClassId(classesQuery.data.items[0].id);
    }
  }, [formOpen, editingId, isSuperAdmin, onlineClassId, classesQuery.data?.items]);

  useEffect(() => {
    if (!isSuperAdmin && sourceMode !== 'EXISTING_EXAM') {
      setSourceMode('EXISTING_EXAM');
    }
  }, [isSuperAdmin, sourceMode]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin-contests'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-contests-for-class'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams-options'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-contest-scoreboard'] });
  }

  function applyTimePreset(preset: 'NOW' | 'TONIGHT' | 'TOMORROW', explicitDuration?: number) {
    const start = new Date();
    const duration = Math.max(15, explicitDuration ?? (Number(timeLimitMinutes) || 90));
    if (preset === 'TONIGHT') {
      start.setHours(19, 30, 0, 0);
      if (start.getTime() < Date.now()) start.setDate(start.getDate() + 1);
    } else if (preset === 'TOMORROW') {
      start.setDate(start.getDate() + 1);
      start.setHours(8, 0, 0, 0);
    }
    const end = new Date(start.getTime() + duration * 60000);
    setStartsAt(toLocalInput(start));
    setEndsAt(toLocalInput(end));
  }

  function resetForm() {
    setEditingId(null);
    setEditingExamId(null);
    setEditingOriginalStartsAt(null);
    setEditingWasAlwaysOpen(false);
    setCodeTouched(false);
    setCode('');
    setTitle('');
    setExamId('');
    setDescription('');
    setStartsAt('');
    setEndsAt('');
    setIsAlwaysOpen(false);
    setTimeLimitMinutes('90');
    setIsPrivate(true);
    setAccessCode('');
    setScoreboardVisibility('HIDDEN');
    setAllowVirtualAfterEnd(true);
    setAnswersPublished(false);
    setOnlineClassId(!isSuperAdmin ? (classesQuery.data?.items[0]?.id ?? '') : '');
    setSourceMode('EXISTING_EXAM');
    setShowAdvanced(false);
  }

  function openCreateForm() {
    resetForm();
    applyTimePreset('TONIGHT', 90);
    setFormOpen(true);
  }

  function startEdit(item: AdminContest) {
    setEditingId(item.id);
    setEditingExamId(item.examId ?? null);
    setEditingOriginalStartsAt(item.startsAt);
    setCodeTouched(true);
    setSourceMode('EXISTING_EXAM');
    setCode(item.code);
    setTitle(item.title);
    setExamId(item.examId ?? '');
    setOnlineClassId(item.onlineClassId ?? '');
    setDescription(item.description);
    const openFlag = isAlwaysOpenIso(item.endsAt);
    setEditingWasAlwaysOpen(openFlag);
    setIsAlwaysOpen(openFlag);
    setStartsAt(toLocalInput(new Date(item.startsAt)));
    setEndsAt(
      openFlag
        ? toLocalInput(new Date(Date.now() + 90 * 60000))
        : toLocalInput(new Date(item.endsAt)),
    );
    setTimeLimitMinutes(item.timeLimitMinutes ? String(item.timeLimitMinutes) : '');
    setIsPrivate(item.isPrivate);
    setAccessCode(item.accessCode ?? '');
    setScoreboardVisibility(item.scoreboardVisibility === 'VISIBLE' ? 'VISIBLE' : 'HIDDEN');
    setAllowVirtualAfterEnd(item.allowVirtualAfterEnd);
    setAnswersPublished(Boolean(item.answersPublished));
    setShowAdvanced(
      Boolean(
        item.accessCode ||
        item.description ||
        !item.isPrivate ||
        item.scoreboardVisibility === 'VISIBLE' ||
        !item.allowVirtualAfterEnd,
      ),
    );
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function applyCalibratedPreset(nextType: 'VSAT' | 'THPT', nextSlug: string) {
    const preset = getSubjectMatrixPreset(nextType, nextSlug);
    const byKind = new Map(preset.rules.map((r) => [r.kind, r.count]));
    setCountTrueFalse(String(byKind.get('TRUE_FALSE') ?? 0));
    setCountSingleChoice(String(byKind.get('SINGLE_CHOICE') ?? 0));
    setCountMatching(String(byKind.get('MATCHING') ?? 0));
    setCountShortAnswer(String(byKind.get('SHORT_ANSWER') ?? 0));
    setCountEssay(String(byKind.get('ESSAY') ?? 0));
    setTimeLimitMinutes(String(preset.minutes));
  }

  function handleBankTypeChange(nextType: 'VSAT' | 'THPT') {
    setBankTypeCode(nextType);
    const firstSlug = nextType === 'THPT' ? 'thpt-ngu-van' : 'ngu-van';
    setBankSubjectSlug(firstSlug);
    applyCalibratedPreset(nextType, firstSlug);
  }

  function handleSubjectChange(nextSlug: string) {
    setBankSubjectSlug(nextSlug);
    applyCalibratedPreset(bankTypeCode, nextSlug);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (title.trim().length < 3) {
      setNotice({ kind: 'error', text: 'Tên kỳ thi phải có ít nhất 3 ký tự.' });
      return;
    }
    if (!isAlwaysOpen) {
      if (!startsAt || !endsAt) {
        setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian bắt đầu và kết thúc kỳ thi.' });
        return;
      }
      if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
        setNotice({ kind: 'error', text: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.' });
        return;
      }
    }
    if (!isSuperAdmin && !onlineClassId) {
      setNotice({
        kind: 'error',
        text: 'Giáo viên cần chọn lớp học trực tuyến do mình phụ trách trước khi tạo hoặc lưu kỳ thi.',
      });
      return;
    }
    const effectiveSourceMode: ExamSourceMode = isSuperAdmin ? sourceMode : 'EXISTING_EXAM';
    if ((editingId || effectiveSourceMode === 'EXISTING_EXAM') && !examId) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn một đề thi từ kho đề.' });
      return;
    }

    const rawCode = code.trim() || slugifyContestCode(title);
    const finalCode = (
      rawCode.length >= 3 ? rawCode : `KY_THI_${Date.now() % 100000}`
    ).toUpperCase();
    if (!editingId && !/^[A-Z0-9_-]{3,40}$/.test(finalCode)) {
      setNotice({
        kind: 'error',
        text: 'Mã kỳ thi phải gồm 3-40 ký tự chữ in hoa, số, dấu gạch dưới hoặc gạch ngang.',
      });
      return;
    }
    const parsedMinutes = Number(timeLimitMinutes) || 90;
    if (!editingId && effectiveSourceMode === 'QUESTION_BANK' && parsedMinutes > 300) {
      setNotice({
        kind: 'error',
        text: 'Thời gian làm bài khi sinh đề tự động từ ngân hàng tối đa 300 phút.',
      });
      return;
    }

    setBusy(true);
    setNotice(null);
    let generatedExamId: string | null = null;
    try {
      let resolvedExamId = examId || null;

      if (!editingId && effectiveSourceMode === 'QUESTION_BANK') {
        const preset = getSubjectMatrixPreset(bankTypeCode, bankSubjectSlug);
        const pointsByKind = new Map(preset.rules.map((r) => [r.kind, r.pointsPerQuestion]));
        const blueprint = [
          {
            kind: 'TRUE_FALSE',
            count: Number(countTrueFalse) || 0,
            sectionTitle: 'Phần I. Trắc nghiệm Đúng / Sai',
            pointsPerQuestion: pointsByKind.get('TRUE_FALSE'),
          },
          {
            kind: 'SINGLE_CHOICE',
            count: Number(countSingleChoice) || 0,
            sectionTitle: 'Phần II. Trắc nghiệm 4 lựa chọn',
            pointsPerQuestion: pointsByKind.get('SINGLE_CHOICE'),
          },
          {
            kind: 'MATCHING',
            count: Number(countMatching) || 0,
            sectionTitle: 'Phần III. Câu hỏi ghép cặp',
            pointsPerQuestion: pointsByKind.get('MATCHING'),
          },
          {
            kind: 'SHORT_ANSWER',
            count: Number(countShortAnswer) || 0,
            sectionTitle: 'Phần IV. Trả lời ngắn',
            pointsPerQuestion: pointsByKind.get('SHORT_ANSWER'),
          },
          {
            kind: 'ESSAY',
            count: Number(countEssay) || 0,
            sectionTitle: 'Phần V. Tự luận',
            pointsPerQuestion: pointsByKind.get('ESSAY'),
          },
        ]
          .filter((b) => b.count > 0)
          .map((b) => ({
            kind: b.kind,
            count: b.count,
            sectionTitle: b.sectionTitle,
            ...(b.pointsPerQuestion !== undefined
              ? { pointsPerQuestion: b.pointsPerQuestion }
              : {}),
            difficulty: bankDifficulty,
            ...(bankTopic.trim() ? { topic: bankTopic.trim() } : {}),
          }));

        if (!blueprint.length) {
          setNotice({
            kind: 'error',
            text: 'Vui lòng nhập ít nhất 1 câu hỏi khi sinh đề từ ngân hàng câu hỏi.',
          });
          setBusy(false);
          return;
        }

        const generated = await api<{ id?: string; examId?: string }>('/admin/exams/generate', {
          method: 'POST',
          body: JSON.stringify({
            title: `[Đề kỳ thi] ${title.trim()}`.slice(0, 200),
            typeCode: bankTypeCode,
            subjectSlug: bankSubjectSlug,
            year: new Date().getFullYear(),
            difficulty: bankDifficulty === 'ALL' ? 'STANDARD' : bankDifficulty,
            minutes: parsedMinutes,
            published: false,
            description: `Đề nội bộ sinh tự động cho kỳ thi ${finalCode}`,
            blueprint,
          }),
        });
        resolvedExamId = generated.examId ?? generated.id ?? null;
        generatedExamId = resolvedExamId;
        if (!resolvedExamId) {
          throw new Error('Không nhận được mã đề thi sau khi sinh từ ngân hàng câu hỏi.');
        }
      }

      const resolvedStartsAt = isAlwaysOpen
        ? editingId && editingWasAlwaysOpen && editingOriginalStartsAt
          ? editingOriginalStartsAt
          : new Date(Date.now() - 60_000).toISOString()
        : new Date(startsAt).toISOString();
      const resolvedEndsAt = isAlwaysOpen
        ? '2099-12-31T16:59:00.000Z'
        : new Date(endsAt).toISOString();
      const isFixedNotEnded = !isAlwaysOpen && new Date(resolvedEndsAt).getTime() > Date.now();

      const payload = {
        title: title.trim(),
        examId: resolvedExamId,
        onlineClassId: onlineClassId || null,
        description: description.trim(),
        startsAt: resolvedStartsAt,
        endsAt: resolvedEndsAt,
        timeLimitMinutes: timeLimitMinutes ? Number(timeLimitMinutes) : null,
        isPrivate,
        accessCode: accessCode.trim() ? accessCode.trim().toUpperCase() : null,
        scoreboardVisibility,
        allowVirtualAfterEnd,
        answersPublished: isFixedNotEnded ? false : answersPublished,
      };

      if (editingId) {
        await api(`/admin/contests/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice({ kind: 'success', text: `Đã cập nhật kỳ thi "${payload.title}".` });
      } else {
        await api('/admin/contests', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            code: finalCode,
            published: true,
          }),
        });
        setNotice({
          kind: 'success',
          text:
            effectiveSourceMode === 'QUESTION_BANK'
              ? `Đã sinh đề nội bộ và tạo kỳ thi "${payload.title}" thành công.`
              : `Đã tạo kỳ thi "${payload.title}" thành công.`,
        });
      }

      resetForm();
      setFormOpen(false);
      refresh();
    } catch (err) {
      if (generatedExamId) {
        setSourceMode('EXISTING_EXAM');
        setExamId(generatedExamId);
        void queryClient.invalidateQueries({ queryKey: ['admin-exams-options'] });
      }
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu kỳ thi thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleEndNow(item: AdminContest) {
    if (!window.confirm(`Kết thúc kỳ thi "${item.title}" ngay lập tức?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ endNow: true }),
      });
      setNotice({
        kind: 'success',
        text: `Đã kết thúc kỳ thi "${item.title}".${item.allowVirtualAfterEnd ? ' Chế độ luyện tập đã mở.' : ''}`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể kết thúc kỳ thi.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePublished(item: AdminContest) {
    const nextPublished = !item.published;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ published: nextPublished }),
      });
      setNotice({
        kind: 'success',
        text: nextPublished
          ? `Đã bật hiển thị kỳ thi "${item.title}".`
          : `Đã ẩn kỳ thi "${item.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái hiển thị thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleScoreboard(item: AdminContest) {
    const nextPublished = !item.scoreboardPublished;
    if (nextPublished && item.status !== 'ENDED') {
      setNotice({
        kind: 'error',
        text: 'Chỉ được công bố bảng xếp hạng sau khi kỳ thi đã kết thúc.',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ scoreboardPublished: nextPublished }),
      });
      setNotice({
        kind: 'success',
        text: nextPublished
          ? `Đã công bố bảng xếp hạng kỳ thi "${item.title}".`
          : `Đã ẩn bảng xếp hạng kỳ thi "${item.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái bảng xếp hạng thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleAnswers(item: AdminContest) {
    const nextPublished = !item.answersPublished;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ answersPublished: nextPublished }),
      });
      setNotice({
        kind: 'success',
        text: nextPublished
          ? `Đã bật công bố đáp án & lời giải cho kỳ thi "${item.title}".`
          : `Đã ẩn đáp án kỳ thi "${item.title}".`,
      });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái đáp án thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: AdminContest) {
    if (!window.confirm(`Xóa kỳ thi "${item.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã xóa kỳ thi "${item.title}".` });
      if (editingId === item.id) {
        resetForm();
        setFormOpen(false);
      }
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Xóa kỳ thi thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyCode(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setNotice({ kind: 'error', text: 'Không sao chép được mã truy cập.' });
    }
  }

  const allItems = listQuery.data?.items ?? [];
  const filteredItems = allItems.filter((item) => {
    if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return item.title.toLowerCase().includes(q) || item.code.toLowerCase().includes(q);
    }
    return true;
  });

  const runningCount = allItems.filter((c) => c.status === 'RUNNING').length;
  const upcomingCount = allItems.filter((c) => c.status === 'UPCOMING').length;
  const endedCount = allItems.filter((c) => c.status === 'ENDED').length;

  const examMap = new Map((examsQuery.data?.items ?? []).map((ex) => [ex.id, ex]));
  const selectableExams = (examsQuery.data?.items ?? []).filter((ex) => {
    if (isSuperAdmin) return true;
    if (editingId && editingExamId && ex.id === editingExamId) return true;
    return (
      ex.published &&
      ex.kind !== 'OFFICIAL' &&
      ex.kind !== 'INTERNAL' &&
      ex.lifecycleStatus !== 'ARCHIVED'
    );
  });
  const classMap = new Map((classesQuery.data?.items ?? []).map((cls) => [cls.id, cls]));
  const subjectOptions = subjectsQuery.data ?? [];
  const bankAvail = bankAvailabilityQuery.data?.availability ?? {};

  return (
    <div className="admin-section">
      {notice && (
        <div
          role="alert"
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
        >
          {notice.text}
        </div>
      )}

      {/* Collapsible Create / Edit Form */}
      {formOpen && (
        <section className="admin-card">
          <div className="admin-modal-head">
            <div>
              <h2>{editingId ? 'Chỉnh sửa kỳ thi' : 'Tạo kỳ thi mới'}</h2>
              <p className="admin-sub" style={{ margin: '4px 0 0' }}>
                Chọn đề, nhập tên và khung giờ — mã kỳ thi tự động sinh.
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Đóng biểu mẫu"
              onClick={() => {
                resetForm();
                setFormOpen(false);
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <form className="admin-form-grid" onSubmit={(e) => void handleSubmit(e)}>
            {!editingId && isSuperAdmin && (
              <div className="admin-form-full">
                <div style={{ fontWeight: 600, marginBottom: '6px', fontSize: '0.84rem' }}>
                  Nguồn đề thi
                </div>
                <div className="admin-seg-control" role="group" aria-label="Chọn nguồn đề thi">
                  <button
                    type="button"
                    aria-pressed={sourceMode === 'EXISTING_EXAM'}
                    onClick={() => setSourceMode('EXISTING_EXAM')}
                  >
                    Chọn đề có sẵn
                  </button>
                  <button
                    type="button"
                    aria-pressed={sourceMode === 'QUESTION_BANK'}
                    onClick={() => setSourceMode('QUESTION_BANK')}
                  >
                    Sinh từ ngân hàng
                  </button>
                </div>
              </div>
            )}

            {editingId || !isSuperAdmin || sourceMode === 'EXISTING_EXAM' ? (
              <label className="admin-form-full">
                Đề thi áp dụng *
                <select
                  className="admin-select"
                  required
                  value={examId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setExamId(nextId);
                    const picked = examMap.get(nextId);
                    if (picked && !title.trim()) {
                      setTitle(picked.title);
                      if (!codeTouched) setCode(slugifyContestCode(picked.title));
                    }
                  }}
                >
                  <option value="">-- Chọn một đề thi trong kho đề --</option>
                  {editingId && examId && !selectableExams.some((ex) => ex.id === examId) && (
                    <option value={examId}>(Đề thi đang gắn với kỳ thi)</option>
                  )}
                  {selectableExams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      [{formatExamCode(ex.typeCode)}] {ex.title}{' '}
                      {ex.published ? '(Công khai)' : '(Kho nội bộ)'}
                    </option>
                  ))}
                </select>
                {!isSuperAdmin && (
                  <span className="admin-sub" style={{ fontWeight: 400 }}>
                    Vui lòng chọn đề thi đã được duyệt và xuất bản trong kho đề.
                  </span>
                )}
                {examsQuery.error && (
                  <span className="field-error">Không tải được danh sách kho đề.</span>
                )}
              </label>
            ) : (
              <>
                <label>
                  Loại kỳ thi
                  <select
                    className="admin-select"
                    value={bankTypeCode}
                    onChange={(e) => handleBankTypeChange(e.target.value as 'VSAT' | 'THPT')}
                  >
                    <option value="VSAT">V-SAT (Đánh giá đầu vào đại học)</option>
                    <option value="THPT">THPT (Tốt nghiệp THPT)</option>
                  </select>
                </label>
                <label>
                  Môn học *
                  <select
                    className="admin-select"
                    value={bankSubjectSlug}
                    onChange={(e) => handleSubjectChange(e.target.value)}
                  >
                    {subjectOptions.map((s) => (
                      <option key={s.slug} value={s.slug}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Độ khó ưu tiên
                  <select
                    className="admin-select"
                    value={bankDifficulty}
                    onChange={(e) =>
                      setBankDifficulty(e.target.value as 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED')
                    }
                  >
                    <option value="ALL">Tất cả mức độ</option>
                    <option value="BASIC">Cơ bản</option>
                    <option value="STANDARD">Tiêu chuẩn</option>
                    <option value="ADVANCED">Nâng cao</option>
                  </select>
                </label>
                <label>
                  Chủ đề (tùy chọn)
                  <input
                    className="admin-input"
                    value={bankTopic}
                    onChange={(e) => setBankTopic(e.target.value)}
                    placeholder="Để trống để lấy toàn bộ ngân hàng"
                  />
                </label>
                <label>
                  Số câu Đúng / Sai{' '}
                  {bankAvail.TRUE_FALSE !== undefined ? `(có ${bankAvail.TRUE_FALSE})` : ''}
                  <input
                    className="admin-input"
                    type="number"
                    min={0}
                    max={50}
                    value={countTrueFalse}
                    onChange={(e) => setCountTrueFalse(e.target.value)}
                  />
                </label>
                <label>
                  Số câu Trắc nghiệm 4 lựa chọn{' '}
                  {bankAvail.SINGLE_CHOICE !== undefined ? `(có ${bankAvail.SINGLE_CHOICE})` : ''}
                  <input
                    className="admin-input"
                    type="number"
                    min={0}
                    max={50}
                    value={countSingleChoice}
                    onChange={(e) => setCountSingleChoice(e.target.value)}
                  />
                </label>
                <label>
                  Số câu Ghép cặp{' '}
                  {bankAvail.MATCHING !== undefined ? `(có ${bankAvail.MATCHING})` : ''}
                  <input
                    className="admin-input"
                    type="number"
                    min={0}
                    max={30}
                    value={countMatching}
                    onChange={(e) => setCountMatching(e.target.value)}
                  />
                </label>
                <label>
                  Số câu Trả lời ngắn{' '}
                  {bankAvail.SHORT_ANSWER !== undefined ? `(có ${bankAvail.SHORT_ANSWER})` : ''}
                  <input
                    className="admin-input"
                    type="number"
                    min={0}
                    max={30}
                    value={countShortAnswer}
                    onChange={(e) => setCountShortAnswer(e.target.value)}
                  />
                </label>
                <label>
                  Số câu Tự luận {bankAvail.ESSAY !== undefined ? `(có ${bankAvail.ESSAY})` : ''}
                  <input
                    className="admin-input"
                    type="number"
                    min={0}
                    max={10}
                    value={countEssay}
                    onChange={(e) => setCountEssay(e.target.value)}
                  />
                </label>
              </>
            )}

            <label>
              Tên kỳ thi *
              <input
                className="admin-input"
                required
                value={title}
                onChange={(e) => {
                  const v = e.target.value;
                  setTitle(v);
                  if (!editingId && !codeTouched) setCode(slugifyContestCode(v));
                }}
                placeholder="VD: Kỳ thi thử V-SAT Ngữ văn Đợt 1"
              />
            </label>
            <label>
              Mã kỳ thi * (tự động sinh theo tên)
              <input
                className="admin-input"
                required
                minLength={3}
                maxLength={40}
                pattern="[A-Za-z0-9_-]{3,40}"
                disabled={Boolean(editingId)}
                value={code}
                onChange={(e) => {
                  setCodeTouched(true);
                  setCode(e.target.value.toUpperCase());
                }}
                placeholder="VD: VSAT_VAN_DOT1"
              />
            </label>

            <label>
              {isSuperAdmin
                ? 'Gán cho lớp học trực tuyến (tùy chọn)'
                : 'Gán cho lớp học trực tuyến *'}
              <select
                className="admin-select"
                required={!isSuperAdmin}
                value={onlineClassId}
                onChange={(e) => setOnlineClassId(e.target.value)}
              >
                {isSuperAdmin ? (
                  <option value="">-- Không gán lớp cụ thể --</option>
                ) : !(classesQuery.data?.items ?? []).length ? (
                  <option value="">-- Bạn chưa được phân công lớp học nào --</option>
                ) : (
                  <option value="">-- Chọn lớp học trực tuyến --</option>
                )}
                {onlineClassId && !classMap.has(onlineClassId) && (
                  <option value={onlineClassId}>(Lớp đã gán — do giáo viên khác phụ trách)</option>
                )}
                {classesQuery.data?.items.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.title} ({cls.subjectName})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Thời gian làm bài (phút)
              <input
                className="admin-input"
                type="number"
                min={5}
                max={!editingId && isSuperAdmin && sourceMode === 'QUESTION_BANK' ? 300 : 360}
                value={timeLimitMinutes}
                onChange={(e) => setTimeLimitMinutes(e.target.value)}
                placeholder="90"
              />
            </label>

            <div className="admin-form-full">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '8px',
                }}
              >
                <div className="admin-seg-control" role="group" aria-label="Chế độ thời gian mở đề">
                  <button
                    type="button"
                    aria-pressed={!isAlwaysOpen}
                    onClick={() => setIsAlwaysOpen(false)}
                  >
                    Khung giờ cố định
                  </button>
                  <button
                    type="button"
                    aria-pressed={isAlwaysOpen}
                    onClick={() => setIsAlwaysOpen(true)}
                  >
                    Mở tự do (không giới hạn giờ)
                  </button>
                </div>
                {!isAlwaysOpen && (
                  <div className="admin-actions-inline">
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => applyTimePreset('NOW')}
                    >
                      Mở ngay · {timeLimitMinutes || 90}p
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => applyTimePreset('TONIGHT')}
                    >
                      Tối nay 19:30
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => applyTimePreset('TOMORROW')}
                    >
                      Ngày mai 08:00
                    </button>
                  </div>
                )}
              </div>
              {isAlwaysOpen && (
                <p className="admin-sub" style={{ margin: '6px 0 0' }}>
                  Không giới hạn giờ mở/đóng; mỗi lượt vào thi có trọn {timeLimitMinutes || 90}{' '}
                  phút.
                </p>
              )}
            </div>

            {!isAlwaysOpen && (
              <>
                <label>
                  Thời gian bắt đầu *
                  <input
                    className="admin-input"
                    type="datetime-local"
                    required
                    value={startsAt}
                    onChange={(e) => setStartsAt(e.target.value)}
                  />
                </label>
                <label>
                  Thời gian kết thúc *
                  <input
                    className="admin-input"
                    type="datetime-local"
                    required
                    value={endsAt}
                    onChange={(e) => setEndsAt(e.target.value)}
                  />
                </label>
              </>
            )}
            {(() => {
              const fixedWindowActive =
                !isAlwaysOpen && (!endsAt || new Date(endsAt).getTime() > Date.now());
              return (
                <label className="admin-form-full">
                  Công bố đáp án &amp; lời giải
                  <select
                    className="admin-select"
                    disabled={fixedWindowActive}
                    value={fixedWindowActive ? 'LATER' : answersPublished ? 'IMMEDIATE' : 'LATER'}
                    onChange={(e) => setAnswersPublished(e.target.value === 'IMMEDIATE')}
                  >
                    <option value="LATER">
                      Công bố sau (Quản trị viên hoặc giáo viên bật thủ công)
                    </option>
                    {!fixedWindowActive && (
                      <option value="IMMEDIATE">Công bố ngay sau khi thí sinh nộp bài</option>
                    )}
                  </select>
                  {fixedWindowActive && (
                    <span className="admin-sub" style={{ fontWeight: 400 }}>
                      Với kỳ thi theo khung giờ cố định, chỉ có thể công bố đáp án sau khi kỳ thi
                      kết thúc.
                    </span>
                  )}
                </label>
              );
            })()}

            <div className="admin-form-full">
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? (
                  <>
                    <ChevronUp size={14} aria-hidden="true" /> Ẩn tùy chọn nâng cao
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} aria-hidden="true" /> Tùy chọn nâng cao (Mã truy cập,
                    Bảng xếp hạng, Ghi chú)
                  </>
                )}
              </button>
            </div>

            {showAdvanced && (
              <>
                <div className="admin-field">
                  <label htmlFor="contest-access-code">Mã truy cập (tùy chọn)</label>
                  <div className="admin-actions-inline">
                    <input
                      id="contest-access-code"
                      className="admin-input"
                      maxLength={60}
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                      placeholder="VD: VSAT2026"
                    />
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => setAccessCode(randomAccessCode())}
                    >
                      Tạo mã
                    </button>
                  </div>
                </div>
                <label>
                  Hiển thị bảng xếp hạng
                  <select
                    className="admin-select"
                    value={scoreboardVisibility}
                    onChange={(e) =>
                      setScoreboardVisibility(e.target.value as 'VISIBLE' | 'HIDDEN')
                    }
                  >
                    <option value="HIDDEN">Ẩn hoàn toàn đến khi kết thúc</option>
                    <option value="VISIBLE">Công khai trực tiếp</option>
                  </select>
                </label>
                <label className="admin-check">
                  <input
                    type="checkbox"
                    checked={isPrivate}
                    onChange={(e) => setIsPrivate(e.target.checked)}
                  />
                  Kỳ thi riêng tư (chỉ học sinh được cấp quyền)
                </label>
                <label className="admin-check">
                  <input
                    type="checkbox"
                    checked={allowVirtualAfterEnd}
                    onChange={(e) => setAllowVirtualAfterEnd(e.target.checked)}
                  />
                  Mở luyện tập sau khi kỳ thi kết thúc
                </label>
                <label className="admin-form-full">
                  Thể lệ & Ghi chú kỳ thi
                  <textarea
                    className="admin-textarea"
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Quy định làm bài, cách tính điểm..."
                  />
                </label>
              </>
            )}

            <div className="admin-form-full admin-actions-inline">
              <button type="submit" className="button button-primary" disabled={busy}>
                {editingId
                  ? 'Lưu thay đổi'
                  : isSuperAdmin && sourceMode === 'QUESTION_BANK'
                    ? 'Sinh đề & Tạo kỳ thi'
                    : 'Tạo kỳ thi'}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => {
                  resetForm();
                  setFormOpen(false);
                }}
              >
                Hủy
              </button>
            </div>
          </form>
        </section>
      )}

      {/* List-first Contests Table */}
      <section className="admin-card">
        <div className="admin-subtabs" role="tablist" aria-label="Lọc kỳ thi theo trạng thái">
          {(
            [
              ['ALL', `Tất cả (${allItems.length})`],
              ['RUNNING', `Đang diễn ra (${runningCount})`],
              ['UPCOMING', `Sắp diễn ra (${upcomingCount})`],
              ['ENDED', `Đã kết thúc (${endedCount})`],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={statusFilter === val}
              className="admin-subtab"
              onClick={() => setStatusFilter(val)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="admin-toolbar" style={{ justifyContent: 'space-between' }}>
          <input
            className="admin-input"
            style={{ maxWidth: '260px' }}
            aria-label="Tìm kiếm kỳ thi theo tên hoặc mã"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm tên hoặc mã kỳ thi..."
          />
          {!formOpen && (
            <button
              type="button"
              className="button button-primary button-small"
              onClick={openCreateForm}
            >
              <Plus size={15} aria-hidden="true" /> Tạo kỳ thi
            </button>
          )}
        </div>

        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Kỳ thi</th>
                <th>Thời gian</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {listQuery.isPending && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Đang tải danh sách kỳ thi...
                  </td>
                </tr>
              )}
              {listQuery.error && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Không tải được danh sách kỳ thi.{' '}
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void listQuery.refetch()}
                    >
                      Thử lại
                    </button>
                  </td>
                </tr>
              )}
              {filteredItems.map((item) => {
                const linkedExam = item.examId ? examMap.get(item.examId) : null;
                const linkedClass = item.onlineClassId ? classMap.get(item.onlineClassId) : null;
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.title}</strong>
                      <div className="admin-sub">
                        {item.code}
                        {linkedClass ? ` · ${linkedClass.title}` : ''}
                      </div>
                    </td>
                    <td>
                      <div>{formatSessionRange(item.startsAt, item.endsAt)}</div>
                      {item.timeLimitMinutes && (
                        <div className="admin-sub">{item.timeLimitMinutes} phút</div>
                      )}
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        <span
                          className={`admin-tag ${
                            item.status === 'RUNNING' ? 'admin-tag-success' : 'admin-tag-muted'
                          }`}
                        >
                          {item.status === 'RUNNING'
                            ? 'Đang diễn ra'
                            : item.status === 'ENDED'
                              ? 'Đã kết thúc'
                              : 'Sắp diễn ra'}
                        </span>
                        <span
                          className={`admin-tag ${
                            item.published ? 'admin-tag-info' : 'admin-tag-danger'
                          }`}
                        >
                          {item.published ? 'Đang hiển thị' : 'Đang ẩn'}
                        </span>
                        {!isSuperAdmin && !item.onlineClassId && (
                          <span className="admin-tag admin-tag-muted">Chưa gán lớp</span>
                        )}
                        {item.accessCode && (
                          <button
                            type="button"
                            className="admin-code-chip"
                            title="Sao chép mã truy cập"
                            onClick={() => void handleCopyCode(item.id, item.accessCode!)}
                          >
                            {copiedId === item.id ? (
                              <>
                                <Check size={11} aria-hidden="true" /> Đã chép
                              </>
                            ) : (
                              <>
                                <Copy size={11} aria-hidden="true" /> {item.accessCode}
                              </>
                            )}
                          </button>
                        )}
                      </div>
                      <div className="admin-sub">
                        Bảng xếp hạng: {item.scoreboardPublished ? 'Công bố' : 'Đang ẩn'} · Đáp án:{' '}
                        {item.answersPublished ? 'Công bố' : 'Đang ẩn'}
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        {(isSuperAdmin || Boolean(item.onlineClassId)) && (
                          <>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              onClick={() => setMonitorContest(item)}
                            >
                              Giám sát
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              onClick={() => setScoreboardContest(item)}
                            >
                              <BarChart2 size={14} aria-hidden="true" /> Bảng xếp hạng
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => startEdit(item)}
                        >
                          <Pencil size={13} aria-hidden="true" /> Sửa
                        </button>
                        <RowActionMenu
                          disabled={busy}
                          ariaLabel={`Thao tác khác cho ${item.title}`}
                          items={[
                            {
                              label: item.published ? 'Ẩn kỳ thi' : 'Hiển thị kỳ thi',
                              hidden: !isSuperAdmin && !item.onlineClassId && !item.published,
                              onClick: () => void handleTogglePublished(item),
                            },
                            {
                              label: 'Kết thúc ngay',
                              hidden:
                                (!isSuperAdmin && !item.onlineClassId) || item.status !== 'RUNNING',
                              onClick: () => void handleEndNow(item),
                            },
                            {
                              label: item.scoreboardPublished
                                ? 'Ẩn bảng xếp hạng'
                                : 'Công bố bảng xếp hạng',
                              hidden:
                                (!isSuperAdmin && !item.onlineClassId) || item.status !== 'ENDED',
                              onClick: () => void handleToggleScoreboard(item),
                            },
                            {
                              label: item.answersPublished ? 'Ẩn đáp án' : 'Công bố đáp án',
                              hidden:
                                (!isSuperAdmin && !item.onlineClassId) ||
                                (!isAlwaysOpenIso(item.endsAt) && item.status !== 'ENDED'),
                              onClick: () => void handleToggleAnswers(item),
                            },
                            {
                              label: 'Xóa kỳ thi',
                              danger: true,
                              dividerBefore:
                                isSuperAdmin || Boolean(item.onlineClassId) || item.published,
                              onClick: () => void handleDelete(item),
                            },
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!listQuery.isPending && !listQuery.error && !filteredItems.length && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    {allItems.length > 0 ? (
                      'Không tìm thấy kỳ thi phù hợp bộ lọc.'
                    ) : (
                      <>
                        Chưa có kỳ thi nào. Bấm <strong>Tạo kỳ thi</strong> để bắt đầu.
                      </>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Admin Live/Final Scoreboard Modal */}
      <Dialog
        open={Boolean(scoreboardContest)}
        onOpenChange={(open) => {
          if (!open) setScoreboardContest(null);
        }}
        size="lg"
        hideHeader
        title={scoreboardContest ? `Bảng xếp hạng ${scoreboardContest.title}` : 'Bảng xếp hạng'}
      >
        <div className="admin-modal-head">
          <div>
            <h2>{scoreboardContest?.title ?? ''}</h2>
            <div className="admin-sub">Bảng xếp hạng</div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            onClick={() => setScoreboardContest(null)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {scoreboardQuery.isPending ? (
          <p className="admin-sub">Đang tải bảng xếp hạng...</p>
        ) : scoreboardQuery.error ? (
          <div role="alert" className="admin-notice admin-notice-error">
            {scoreboardQuery.error.message}
          </div>
        ) : !scoreboardQuery.data?.entries.length ? (
          <p className="admin-sub">Chưa có thí sinh nào nộp bài trong kỳ thi này.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Hạng</th>
                  <th>Thí sinh</th>
                  <th>Lớp</th>
                  <th>Điểm</th>
                  <th>Thời gian</th>
                </tr>
              </thead>
              <tbody>
                {scoreboardQuery.data.entries.map((row) => (
                  <tr key={`${row.rank}-${row.username}`}>
                    <td>
                      <strong>#{row.rank}</strong>
                    </td>
                    <td>
                      <strong>{row.fullName}</strong>
                      <div className="admin-sub">{row.username}</div>
                    </td>
                    <td>{row.className || '—'}</td>
                    <td>
                      <strong>
                        {row.score} / {row.maxPoints}
                      </strong>
                      {row.pendingManual && (
                        <div style={{ marginTop: '4px' }}>
                          <span className="admin-tag admin-tag-warning">Chờ chấm bài tự luận</span>
                        </div>
                      )}
                    </td>
                    <td>{formatDuration(row.elapsedSeconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(monitorContest)}
        onOpenChange={(open) => {
          if (!open) setMonitorContest(null);
        }}
        size="xl"
        title={monitorContest ? `Giám sát phòng thi: ${monitorContest.title}` : 'Giám sát phòng thi'}
        description="Tự động cập nhật trạng thái học sinh mỗi 6 giây (Đang thi, Cảnh báo, Bị khóa, Đã nộp, Chưa vào thi)."
      >
        {monitorQuery.isPending ? (
          <p className="admin-sub">Đang tải danh sách học sinh...</p>
        ) : monitorQuery.error ? (
          <p className="field-error">Không tải được dữ liệu giám sát.</p>
        ) : monitorQuery.data ? (
          <div style={{ display: 'grid', gap: '14px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <span className="admin-tag admin-tag-info">
                Đang thi: {monitorQuery.data.summary.inProgress}
              </span>
              <span className="admin-tag admin-tag-danger">
                Bị khóa: {monitorQuery.data.summary.locked}
              </span>
              <span className="admin-tag admin-tag-warning">
                Cảnh báo: {monitorQuery.data.summary.warned}
              </span>
              <span className="admin-tag admin-tag-success">
                Đã nộp: {monitorQuery.data.summary.submitted}
              </span>
              <span className="admin-tag admin-tag-muted">
                Chưa vào: {monitorQuery.data.summary.notStarted}
              </span>
            </div>

            <div className="admin-table-wrap" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Học sinh</th>
                    <th>Trạng thái</th>
                    <th>Tiến độ / Điểm</th>
                    <th>Cảnh báo</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {monitorQuery.data.students.map((st) => (
                    <tr key={st.userId}>
                      <td>
                        <strong>{st.fullName}</strong>
                        <div className="admin-sub">
                          {st.username}
                          {st.className ? ` · ${st.className}` : ''}
                        </div>
                      </td>
                      <td>
                        {st.state === 'LOCKED' && (
                          <span className="admin-tag admin-tag-danger">Đang bị khóa</span>
                        )}
                        {st.state === 'WARNED' && (
                          <span className="admin-tag admin-tag-warning">Có cảnh báo</span>
                        )}
                        {st.state === 'IN_PROGRESS' && (
                          <span className="admin-tag admin-tag-info">Đang thi</span>
                        )}
                        {st.state === 'SUBMITTED' && (
                          <span className="admin-tag admin-tag-success">Đã nộp</span>
                        )}
                        {st.state === 'NOT_STARTED' && (
                          <span className="admin-tag admin-tag-muted">Chưa vào thi</span>
                        )}
                      </td>
                      <td>
                        {st.state === 'NOT_STARTED'
                          ? '—'
                          : st.state === 'SUBMITTED'
                            ? st.score !== null
                              ? `${st.score} điểm`
                              : 'Đã nộp'
                            : `${st.answeredCount} câu đã làm`}
                      </td>
                      <td>
                        {st.violationCount > 0 ? (
                          <div>
                            <strong>{st.violationCount} lần</strong>
                            {st.lastReason && <div className="admin-sub">{st.lastReason}</div>}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {st.state === 'LOCKED' && st.attemptId ? (
                          <button
                            type="button"
                            className="button button-primary button-small"
                            disabled={unlockingMonitorId === st.attemptId}
                            onClick={() => void handleUnlockFromMonitor(st.attemptId!)}
                          >
                            {unlockingMonitorId === st.attemptId ? 'Đang mở...' : 'Duyệt mở khóa'}
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
