'use client';

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Trophy,
  KeyRound,
  Trash2,
  CheckCircle2,
  PlusCircle,
  Database,
  FileText,
  Pencil,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatExamCode } from '../../../../../packages/exam-config/src/index';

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

type ExamSourceMode = 'EXISTING_EXAM' | 'QUESTION_BANK';

const SUBJECTS_BY_TYPE: Record<string, Array<{ slug: string; label: string }>> = {
  VSAT: [
    { slug: 'ngu-van', label: 'Ngữ văn' },
    { slug: 'toan', label: 'Toán' },
    { slug: 'tieng-anh', label: 'Tiếng Anh' },
    { slug: 'vat-li', label: 'Vật lí' },
    { slug: 'hoa-hoc', label: 'Hóa học' },
    { slug: 'sinh-hoc', label: 'Sinh học' },
    { slug: 'lich-su', label: 'Lịch sử' },
    { slug: 'dia-li', label: 'Địa lí' },
  ],
  THPT: [
    { slug: 'thpt-ngu-van', label: 'Ngữ văn' },
    { slug: 'thpt-toan', label: 'Toán' },
    { slug: 'thpt-tieng-anh', label: 'Tiếng Anh' },
    { slug: 'thpt-vat-li', label: 'Vật lí' },
    { slug: 'thpt-hoa-hoc', label: 'Hóa học' },
    { slug: 'thpt-sinh-hoc', label: 'Sinh học' },
    { slug: 'thpt-lich-su', label: 'Lịch sử' },
    { slug: 'thpt-dia-li', label: 'Địa lí' },
  ],
};

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ContestsPanel() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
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

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin-contests'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-exams-options'] });
  }

  function resetForm() {
    setEditingId(null);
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
  }

  function startEdit(item: AdminContest) {
    setEditingId(item.id);
    setSourceMode('EXISTING_EXAM');
    setCode(item.code);
    setTitle(item.title);
    setExamId(item.examId ?? '');
    setOnlineClassId(item.onlineClassId ?? '');
    setDescription(item.description);
    setStartsAt(toLocalInput(item.startsAt));
    setEndsAt(toLocalInput(item.endsAt));
    setTimeLimitMinutes(item.timeLimitMinutes ? String(item.timeLimitMinutes) : '');
    setIsPrivate(item.isPrivate);
    setAccessCode(item.accessCode ?? '');
    setScoreboardVisibility(item.scoreboardVisibility);
    setFreezeBeforeEndMinutes(String(item.freezeBeforeEndMinutes));
    setAllowVirtualAfterEnd(item.allowVirtualAfterEnd);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleBankTypeChange(nextType: 'VSAT' | 'THPT') {
    setBankTypeCode(nextType);
    const list = SUBJECTS_BY_TYPE[nextType] ?? [];
    const firstSlug = list[0]?.slug ?? 'ngu-van';
    setBankSubjectSlug(firstSlug);
    if (nextType === 'THPT') {
      setCountTrueFalse('4');
      setCountSingleChoice('12');
      setCountMatching('0');
      setCountShortAnswer('6');
      setCountEssay('0');
      setTimeLimitMinutes('50');
    } else {
      setCountTrueFalse('9');
      setCountSingleChoice('6');
      setCountMatching('1');
      setCountShortAnswer('4');
      setCountEssay('1');
      setTimeLimitMinutes('90');
    }
  }

  function handleSubjectChange(nextSlug: string) {
    setBankSubjectSlug(nextSlug);
    if (bankTypeCode === 'VSAT') {
      if (nextSlug === 'ngu-van') {
        setCountTrueFalse('9');
        setCountSingleChoice('6');
        setCountMatching('1');
        setCountShortAnswer('4');
        setCountEssay('1');
      } else {
        setCountTrueFalse('9');
        setCountSingleChoice('6');
        setCountMatching('5');
        setCountShortAnswer('5');
        setCountEssay('0');
      }
      setTimeLimitMinutes('90');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!startsAt || !endsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian bắt đầu và kết thúc kỳ thi.' });
      return;
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.' });
      return;
    }
    if (!editingId && sourceMode === 'EXISTING_EXAM' && !examId) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn một đề thi từ kho đề.' });
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      let resolvedExamId = examId || null;

      if (!editingId && sourceMode === 'QUESTION_BANK') {
        const blueprint = [
          { kind: 'TRUE_FALSE', count: Number(countTrueFalse) || 0, sectionTitle: 'Phần I. Trắc nghiệm Đúng / Sai' },
          { kind: 'SINGLE_CHOICE', count: Number(countSingleChoice) || 0, sectionTitle: 'Phần II. Trắc nghiệm 4 lựa chọn' },
          { kind: 'MATCHING', count: Number(countMatching) || 0, sectionTitle: 'Phần III. Câu hỏi ghép cặp' },
          { kind: 'SHORT_ANSWER', count: Number(countShortAnswer) || 0, sectionTitle: 'Phần IV. Trả lời ngắn' },
          { kind: 'ESSAY', count: Number(countEssay) || 0, sectionTitle: 'Phần V. Tự luận' },
        ]
          .filter((b) => b.count > 0)
          .map((b) => ({
            ...b,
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
            minutes: Number(timeLimitMinutes) || 90,
            published: false,
            description: `Đề nội bộ sinh tự động cho kỳ thi ${code.trim().toUpperCase()}`,
            blueprint,
          }),
        });
        resolvedExamId = generated.examId ?? generated.id ?? null;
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
            code: code.trim().toUpperCase(),
            published: true,
          }),
        });
        setNotice({
          kind: 'success',
          text:
            sourceMode === 'QUESTION_BANK'
              ? 'Đã sinh đề nội bộ từ ngân hàng câu hỏi và tạo kỳ thi thành công.'
              : 'Đã tạo kỳ thi thành công.',
        });
      }

      resetForm();
      refresh();
    } catch (err) {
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
        body: JSON.stringify({ endsAt: new Date().toISOString() }),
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

  async function handleUpdateAccessCode(item: AdminContest) {
    const nextCode = window.prompt(
      `Nhập mã truy cập cho kỳ thi "${item.title}" (để trống để bỏ mã):`,
      item.accessCode ?? '',
    );
    if (nextCode === null) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/contests/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ accessCode: nextCode.trim().toUpperCase() || null }),
      });
      setNotice({ kind: 'success', text: `Đã cập nhật mã truy cập cho "${item.title}".` });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật mã truy cập thất bại.',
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
      if (editingId === item.id) resetForm();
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

  const examMap = new Map((examsQuery.data?.items ?? []).map((ex) => [ex.id, ex]));
  const subjectOptions = SUBJECTS_BY_TYPE[bankTypeCode] ?? [];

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

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>
            <PlusCircle size={18} aria-hidden="true" />{' '}
            {editingId ? 'Chỉnh sửa kỳ thi' : 'Tạo kỳ thi mới'}
          </h2>
          <p>Chọn đề từ kho đề nội bộ hoặc sinh tự động từ ngân hàng câu hỏi.</p>
        </div>

        <form className="admin-form-grid" onSubmit={(e) => void handleSubmit(e)}>
          {!editingId && (
            <div className="admin-form-full" style={{ marginBottom: '4px' }}>
              <div style={{ fontWeight: 600, marginBottom: '8px', fontSize: '0.9rem' }}>
                Nguồn đề thi *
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
                required={!editingId}
                value={examId}
                onChange={(e) => setExamId(e.target.value)}
              >
                <option value="">-- Chọn một đề thi trong kho đề --</option>
                {examsQuery.data?.items.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    [{formatExamCode(ex.typeCode)}] {ex.title}{' '}
                    {ex.published ? '(Công khai)' : '(Kho nội bộ)'}
                  </option>
                ))}
              </select>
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
                      {s.label}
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
                Số câu Đúng / Sai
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
                Số câu Trắc nghiệm 4 lựa chọn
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
                Số câu Ghép cặp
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
                Số câu Trả lời ngắn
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
                Số câu Tự luận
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
            Mã kỳ thi *
            <input
              className="admin-input"
              required
              disabled={Boolean(editingId)}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="VD: VSAT_VAN_DOT1"
            />
          </label>
          <label>
            Tên kỳ thi *
            <input
              className="admin-input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Kỳ thi thử V-SAT Ngữ văn Đợt 1"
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
              {classesQuery.data?.items.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.title} ({cls.subjectName})
                </option>
              ))}
            </select>
          </label>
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
          <label>
            Thời gian làm bài (phút)
            <input
              className="admin-input"
              type="number"
              min={5}
              max={360}
              value={timeLimitMinutes}
              onChange={(e) => setTimeLimitMinutes(e.target.value)}
              placeholder="90"
            />
          </label>
          <label>
            Mã truy cập (tùy chọn)
            <input
              className="admin-input"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
              placeholder="VD: REMY2026"
            />
          </label>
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
              placeholder="Quy định làm bài, cách tính điểm và công bố bảng xếp hạng..."
            />
          </label>
          <div className="admin-form-full admin-actions-inline">
            <button type="submit" className="button button-primary" disabled={busy}>
              <Trophy size={16} aria-hidden="true" />{' '}
              {editingId
                ? 'Lưu thay đổi kỳ thi'
                : sourceMode === 'QUESTION_BANK'
                  ? 'Sinh đề từ ngân hàng & Tạo kỳ thi'
                  : 'Tạo kỳ thi'}
            </button>
            {editingId && (
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={resetForm}
              >
                <X size={16} aria-hidden="true" /> Hủy chỉnh sửa
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>Danh sách kỳ thi ({listQuery.data?.items.length ?? 0})</h2>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Kỳ thi & Đề áp dụng</th>
                <th>Khung giờ & Thời lượng</th>
                <th>Trạng thái & Cấu hình</th>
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
              {listQuery.data?.items.map((item) => {
                const linkedExam = item.examId ? examMap.get(item.examId) : null;
                return (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.title}</strong>
                      <div className="admin-sub">Mã: {item.code}</div>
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
                        {item.timeLimitMinutes ? ` · ${item.timeLimitMinutes} phút/thí sinh` : ''}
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
                          <span className="admin-tag admin-tag-danger">
                            Mã truy cập: {item.accessCode}
                          </span>
                        )}
                        <span
                          className={`admin-tag ${
                            item.scoreboardPublished ? 'admin-tag-success' : 'admin-tag-muted'
                          }`}
                        >
                          {item.scoreboardPublished ? 'BXH: Đã công bố' : 'BXH: Đang ẩn'}
                        </span>
                        {item.virtualAvailable && (
                          <span className="admin-tag admin-tag-success">Mở luyện tập</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="admin-actions-inline">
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
                            <CheckCircle2 size={14} aria-hidden="true" /> Kết thúc ngay
                          </button>
                        )}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy || (!item.scoreboardPublished && item.status !== 'ENDED')}
                          onClick={() => void handleToggleScoreboard(item)}
                        >
                          {item.scoreboardPublished ? 'Ẩn BXH' : 'Công bố BXH'}
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => void handleUpdateAccessCode(item)}
                        >
                          <KeyRound size={14} aria-hidden="true" /> Mã truy cập
                        </button>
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
              {!listQuery.isPending && !listQuery.error && !listQuery.data?.items.length && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Chưa có kỳ thi nào được tạo.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
