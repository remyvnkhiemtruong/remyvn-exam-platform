'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Trophy,
  Trash2,
  CheckCircle2,
  Plus,
  Database,
  FileText,
  Pencil,
  X,
  Copy,
  Check,
  Sparkles,
  Clock3,
  BarChart2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatExamCode, getSubjectMatrixPreset } from '../../../../../packages/exam-config/src/index';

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

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!scoreboardContest) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setScoreboardContest(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [scoreboardContest]);

  // Create / Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [codeTouched, setCodeTouched] = useState(false);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [timeLimitMinutes, setTimeLimitMinutes] = useState('90');
  const [isPrivate, setIsPrivate] = useState(true);
  const [accessCode, setAccessCode] = useState('');
  const [scoreboardVisibility, setScoreboardVisibility] = useState<'VISIBLE' | 'FROZEN' | 'HIDDEN'>(
    'HIDDEN',
  );
  const [freezeBeforeEndMinutes, setFreezeBeforeEndMinutes] = useState('30');
  const [allowVirtualAfterEnd, setAllowVirtualAfterEnd] = useState(true);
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
  });

  const examsQuery = useQuery({
    queryKey: ['admin-exams-options'],
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string; typeCode: string; published: boolean }> }>(
        '/admin/exams',
      ),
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
    enabled: formOpen && !editingId && sourceMode === 'QUESTION_BANK',
  });

  const bankAvailabilityQuery = useQuery({
    queryKey: ['admin-contest-bank-availability', bankTypeCode, bankSubjectSlug],
    queryFn: () =>
      api<{ availability: Record<string, number> }>(
        `/admin/questions?type=${encodeURIComponent(bankTypeCode)}&subject=${encodeURIComponent(bankSubjectSlug)}&pageSize=1`,
      ),
    enabled: formOpen && !editingId && sourceMode === 'QUESTION_BANK' && Boolean(bankSubjectSlug),
  });

  const scoreboardQuery = useQuery({
    queryKey: ['admin-contest-scoreboard', scoreboardContest?.id],
    queryFn: () => api<ScoreboardResponse>(`/contests/${scoreboardContest!.id}/scoreboard`),
    enabled: Boolean(scoreboardContest?.id),
  });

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
    setCodeTouched(false);
    setCode('');
    setTitle('');
    setExamId('');
    setDescription('');
    setStartsAt('');
    setEndsAt('');
    setTimeLimitMinutes('90');
    setIsPrivate(true);
    setAccessCode('');
    setScoreboardVisibility('HIDDEN');
    setFreezeBeforeEndMinutes('30');
    setAllowVirtualAfterEnd(true);
    setOnlineClassId('');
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
    setCodeTouched(true);
    setSourceMode('EXISTING_EXAM');
    setCode(item.code);
    setTitle(item.title);
    setExamId(item.examId ?? '');
    setOnlineClassId(item.onlineClassId ?? '');
    setDescription(item.description);
    setStartsAt(toLocalInput(new Date(item.startsAt)));
    setEndsAt(toLocalInput(new Date(item.endsAt)));
    setTimeLimitMinutes(item.timeLimitMinutes ? String(item.timeLimitMinutes) : '');
    setIsPrivate(item.isPrivate);
    setAccessCode(item.accessCode ?? '');
    setScoreboardVisibility(item.scoreboardVisibility);
    setFreezeBeforeEndMinutes(String(item.freezeBeforeEndMinutes));
    setAllowVirtualAfterEnd(item.allowVirtualAfterEnd);
    setShowAdvanced(
      Boolean(
        item.accessCode ||
          item.description ||
          !item.isPrivate ||
          item.scoreboardVisibility !== 'HIDDEN' ||
          item.freezeBeforeEndMinutes !== 30 ||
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
    if (!startsAt || !endsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian bắt đầu và kết thúc kỳ thi.' });
      return;
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.' });
      return;
    }
    if ((editingId || sourceMode === 'EXISTING_EXAM') && !examId) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn một đề thi từ kho đề.' });
      return;
    }

    const rawCode = code.trim() || slugifyContestCode(title);
    const finalCode = (rawCode.length >= 3 ? rawCode : `KY_THI_${Date.now() % 100000}`).toUpperCase();
    if (!editingId && !/^[A-Z0-9_-]{3,40}$/.test(finalCode)) {
      setNotice({
        kind: 'error',
        text: 'Mã kỳ thi phải gồm 3-40 ký tự chữ in hoa, số, dấu gạch dưới hoặc gạch ngang.',
      });
      return;
    }
    const parsedMinutes = Number(timeLimitMinutes) || 90;
    if (!editingId && sourceMode === 'QUESTION_BANK' && parsedMinutes > 300) {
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

      if (!editingId && sourceMode === 'QUESTION_BANK') {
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
            ...(b.pointsPerQuestion !== undefined ? { pointsPerQuestion: b.pointsPerQuestion } : {}),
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

      const payload = {
        title: title.trim(),
        examId: resolvedExamId,
        onlineClassId: onlineClassId || null,
        description: description.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        timeLimitMinutes: timeLimitMinutes ? Number(timeLimitMinutes) : null,
        isPrivate,
        accessCode: accessCode.trim() ? accessCode.trim().toUpperCase() : null,
        scoreboardVisibility,
        freezeBeforeEndMinutes: Number(freezeBeforeEndMinutes) || 0,
        allowVirtualAfterEnd,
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
            sourceMode === 'QUESTION_BANK'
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
      const safeEndIso = new Date(
        Math.max(Date.now(), new Date(item.startsAt).getTime() + 1000),
      ).toISOString();
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ endsAt: safeEndIso }),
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

      {/* KPI Row */}
      <div className="admin-stats-grid">
        <div className="admin-stat-card">
          <span>Tổng kỳ thi</span>
          <strong>{allItems.length}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Đang diễn ra</span>
          <strong>{runningCount}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Sắp diễn ra</span>
          <strong>{upcomingCount}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Đã kết thúc</span>
          <strong>{endedCount}</strong>
        </div>
      </div>

      {/* Collapsible Create / Edit Form */}
      {formOpen && (
        <section className="admin-card">
          <div
            className="admin-card-head"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              gap: '12px',
            }}
          >
            <div>
              <h2>
                <Trophy size={18} aria-hidden="true" />{' '}
                {editingId ? 'Chỉnh sửa kỳ thi' : 'Tạo kỳ thi mới'}
              </h2>
              <p>Chọn đề, nhập tên và chọn khung giờ nhanh — mã kỳ thi sẽ tự động sinh.</p>
            </div>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => {
                resetForm();
                setFormOpen(false);
              }}
            >
              <X size={14} aria-hidden="true" /> Đóng
            </button>
          </div>

          <form className="admin-form-grid" onSubmit={(e) => void handleSubmit(e)}>
            {!editingId && (
              <div className="admin-form-full">
                <div style={{ fontWeight: 600, marginBottom: '8px', fontSize: '0.85rem' }}>
                  1. Nguồn đề thi *
                </div>
                <div className="admin-actions-inline">
                  <button
                    type="button"
                    className={`button button-small ${
                      sourceMode === 'EXISTING_EXAM' ? 'button-primary' : 'button-secondary'
                    }`}
                    onClick={() => setSourceMode('EXISTING_EXAM')}
                  >
                    <FileText size={14} aria-hidden="true" /> Chọn đề có sẵn từ kho đề
                  </button>
                  <button
                    type="button"
                    className={`button button-small ${
                      sourceMode === 'QUESTION_BANK' ? 'button-primary' : 'button-secondary'
                    }`}
                    onClick={() => setSourceMode('QUESTION_BANK')}
                  >
                    <Database size={14} aria-hidden="true" /> Sinh đề từ ngân hàng câu hỏi
                  </button>
                </div>
              </div>
            )}

            {editingId || sourceMode === 'EXISTING_EXAM' ? (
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
                  {examsQuery.data?.items.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      [{formatExamCode(ex.typeCode)}] {ex.title}{' '}
                      {ex.published ? '(Công khai)' : '(Kho nội bộ)'}
                    </option>
                  ))}
                </select>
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
                      setBankDifficulty(
                        e.target.value as 'ALL' | 'BASIC' | 'STANDARD' | 'ADVANCED',
                      )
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
                  Số câu Đúng / Sai {bankAvail.TRUE_FALSE !== undefined ? `(có ${bankAvail.TRUE_FALSE})` : ''}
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
                  Số câu Trắc nghiệm 4 lựa chọn {bankAvail.SINGLE_CHOICE !== undefined ? `(có ${bankAvail.SINGLE_CHOICE})` : ''}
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
                  Số câu Ghép cặp {bankAvail.MATCHING !== undefined ? `(có ${bankAvail.MATCHING})` : ''}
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
                  Số câu Trả lời ngắn {bankAvail.SHORT_ANSWER !== undefined ? `(có ${bankAvail.SHORT_ANSWER})` : ''}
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
              Gán cho lớp học trực tuyến (tùy chọn)
              <select
                className="admin-select"
                value={onlineClassId}
                onChange={(e) => setOnlineClassId(e.target.value)}
              >
                <option value="">-- Không gán lớp cụ thể --</option>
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
                max={!editingId && sourceMode === 'QUESTION_BANK' ? 300 : 360}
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
                <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>
                  <Clock3 size={14} aria-hidden="true" /> Chọn nhanh khung giờ:
                </span>
                <div className="admin-actions-inline">
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => applyTimePreset('NOW')}
                  >
                    Mở ngay · {timeLimitMinutes || 90} phút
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
              </div>
            </div>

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
                      placeholder="VD: REMY2026"
                    />
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => setAccessCode(randomAccessCode())}
                    >
                      <Sparkles size={14} aria-hidden="true" /> Tạo mã
                    </button>
                  </div>
                </div>
                <label>
                  Hiển thị bảng xếp hạng
                  <select
                    className="admin-select"
                    value={scoreboardVisibility}
                    onChange={(e) =>
                      setScoreboardVisibility(e.target.value as 'VISIBLE' | 'FROZEN' | 'HIDDEN')
                    }
                  >
                    <option value="HIDDEN">Ẩn hoàn toàn đến khi kết thúc</option>
                    <option value="FROZEN">Đóng băng cuối giờ</option>
                    <option value="VISIBLE">Công khai trực tiếp</option>
                  </select>
                </label>
                {scoreboardVisibility === 'FROZEN' && (
                  <label>
                    Đóng băng trước giờ kết thúc (phút)
                    <input
                      className="admin-input"
                      type="number"
                      min={0}
                      max={180}
                      value={freezeBeforeEndMinutes}
                      onChange={(e) => setFreezeBeforeEndMinutes(e.target.value)}
                    />
                  </label>
                )}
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
                <Trophy size={16} aria-hidden="true" />{' '}
                {editingId
                  ? 'Lưu thay đổi kỳ thi'
                  : sourceMode === 'QUESTION_BANK'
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
        <div
          className="admin-card-head"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <h2>Danh sách kỳ thi ({filteredItems.length})</h2>
          <div className="admin-actions-inline">
            <input
              className="admin-input"
              style={{ maxWidth: '220px' }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm tên hoặc mã kỳ thi..."
            />
            <select
              className="admin-select"
              style={{ maxWidth: '170px' }}
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'ALL' | 'RUNNING' | 'UPCOMING' | 'ENDED')
              }
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="RUNNING">Đang diễn ra</option>
              <option value="UPCOMING">Sắp diễn ra</option>
              <option value="ENDED">Đã kết thúc</option>
            </select>
            {!formOpen && (
              <button type="button" className="button button-primary button-small" onClick={openCreateForm}>
                <Plus size={15} aria-hidden="true" /> Tạo kỳ thi mới
              </button>
            )}
          </div>
        </div>

        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Kỳ thi & Đề áp dụng</th>
                <th>Khung giờ & Thời lượng</th>
                <th>Trạng thái & Mã truy cập</th>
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
                        Mã: {item.code}
                        {linkedClass ? ` · Lớp: ${linkedClass.title}` : ''}
                      </div>
                      {linkedExam && (
                        <div className="admin-sub">
                          Đề: [{formatExamCode(linkedExam.typeCode)}] {linkedExam.title}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{new Date(item.startsAt).toLocaleString('vi-VN')}</div>
                      <div className="admin-sub">
                        đến {new Date(item.endsAt).toLocaleString('vi-VN')}
                        {item.timeLimitMinutes ? ` · ${item.timeLimitMinutes} phút` : ''}
                      </div>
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
                        {item.accessCode && (
                          <button
                            type="button"
                            className="admin-tag admin-tag-danger"
                            style={{ cursor: 'pointer', border: 0 }}
                            title="Bấm để sao chép mã truy cập"
                            onClick={() => void handleCopyCode(item.id, item.accessCode!)}
                          >
                            {copiedId === item.id ? (
                              <>
                                <Check size={12} aria-hidden="true" /> Đã sao chép
                              </>
                            ) : (
                              <>
                                <Copy size={12} aria-hidden="true" /> Mã: {item.accessCode}
                              </>
                            )}
                          </button>
                        )}
                        <span
                          className={`admin-tag ${
                            item.scoreboardPublished ? 'admin-tag-success' : 'admin-tag-muted'
                          }`}
                        >
                          {item.scoreboardPublished
                            ? 'Bảng xếp hạng: Công bố'
                            : 'Bảng xếp hạng: Đang ẩn'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => setScoreboardContest(item)}
                        >
                          <BarChart2 size={14} aria-hidden="true" /> Bảng xếp hạng
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => startEdit(item)}
                        >
                          <Pencil size={14} aria-hidden="true" /> Sửa
                        </button>
                        {item.status === 'RUNNING' && (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => void handleEndNow(item)}
                          >
                            <CheckCircle2 size={14} aria-hidden="true" /> Kết thúc
                          </button>
                        )}
                        {item.status === 'ENDED' && (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => void handleToggleScoreboard(item)}
                          >
                            {item.scoreboardPublished
                              ? 'Ẩn bảng xếp hạng'
                              : 'Công bố bảng xếp hạng'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 size={14} aria-hidden="true" /> Xóa
                        </button>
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
                        Chưa có kỳ thi nào. Bấm <strong>Tạo kỳ thi mới</strong> để bắt đầu.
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
      {scoreboardContest && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Bảng xếp hạng ${scoreboardContest.title}`}
          className="portal-modal-overlay"
          onClick={() => setScoreboardContest(null)}
        >
          <div className="portal-modal-card" onClick={(e) => e.stopPropagation()}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '16px',
              }}
            >
              <div>
                <span className="eyebrow">BẢNG XẾP HẠNG KỲ THI</span>
                <h2 style={{ margin: '4px 0 0' }}>{scoreboardContest.title}</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                onClick={() => setScoreboardContest(null)}
              >
                <X size={20} />
              </button>
            </div>
            {scoreboardQuery.isPending ? (
              <p className="admin-sub">Đang tải bảng xếp hạng...</p>
            ) : scoreboardQuery.error ? (
              <div className="admin-notice admin-notice-error">{scoreboardQuery.error.message}</div>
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
                        </td>
                        <td>{formatDuration(row.elapsedSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
