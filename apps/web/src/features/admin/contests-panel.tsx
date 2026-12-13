'use client';

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trophy, KeyRound, Trash2, CheckCircle2, PlusCircle } from 'lucide-react';
import { api } from '@/lib/api';

type AdminContest = {
  id: string;
  code: string;
  title: string;
  description: string;
  examId: string | null;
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

export function ContestsPanel() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [examId, setExamId] = useState('');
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

  const listQuery = useQuery({
    queryKey: ['admin-contests'],
    queryFn: () => api<{ items: AdminContest[] }>('/admin/contests'),
  });

  const examsQuery = useQuery({
    queryKey: ['admin-exams-options'],
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string; typeCode: string }> }>('/admin/exams'),
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin-contests'] });
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!startsAt || !endsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian mở và kết thúc kỳ thi.' });
      return;
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api('/admin/contests', {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          title: title.trim(),
          examId: examId || null,
          description: description.trim(),
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          timeLimitMinutes: timeLimitMinutes ? Number(timeLimitMinutes) : null,
          isPrivate,
          accessCode: accessCode.trim() ? accessCode.trim().toUpperCase() : null,
          scoreboardVisibility,
          freezeBeforeEndMinutes: Number(freezeBeforeEndMinutes) || 0,
          allowVirtualAfterEnd,
          published: true,
        }),
      });
      setCode('');
      setTitle('');
      setExamId('');
      setDescription('');
      setAccessCode('');
      setNotice({ kind: 'success', text: 'Đã tạo kỳ thi theo quy tắc VNOJ thành công.' });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không tạo được kỳ thi.',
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
        text: `Đã kết thúc kỳ thi "${item.title}".${item.allowVirtualAfterEnd ? ' Chế độ thi ảo / luyện tập đã sẵn sàng.' : ''}`,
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
      `Nhập mã truy cập (Access Code) cho kỳ thi "${item.title}" (để trống để bỏ mã):`,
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
            <PlusCircle size={18} aria-hidden="true" /> Tạo kỳ thi mới (Quy tắc VNOJ / DMOJ)
          </h2>
          <p>
            Hỗ trợ Cửa sổ thời gian (Time Window), Giới hạn thời gian cá nhân, Mã truy cập riêng tư
            (Access Code), Đóng băng bảng xếp hạng (Scoreboard Freeze) và Thi ảo (Virtual Contest)
            sau khi kết thúc.
          </p>
        </div>
        <form className="admin-form-grid" onSubmit={(e) => void handleCreate(e)}>
          <label>
            Mã kỳ thi (Contest Code) *
            <input
              className="admin-input"
              required
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="VD: VSAT_2026_DOT1"
            />
          </label>
          <label>
            Tên kỳ thi *
            <input
              className="admin-input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Kỳ thi thử V-SAT Đợt 1 - 2026"
            />
          </label>
          <label>
            Đề thi áp dụng
            <select
              className="admin-select"
              value={examId}
              onChange={(e) => setExamId(e.target.value)}
            >
              <option value="">-- Chưa gắn đề thi --</option>
              {examsQuery.data?.items.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  [{ex.typeCode}] {ex.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mở cửa sổ kỳ thi (Starts At) *
            <input
              className="admin-input"
              type="datetime-local"
              required
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </label>
          <label>
            Đóng cửa sổ kỳ thi (Ends At) *
            <input
              className="admin-input"
              type="datetime-local"
              required
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </label>
          <label>
            Thời gian làm bài cá nhân (phút · Window)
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
            Mã truy cập riêng tư (Access Code)
            <input
              className="admin-input"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
              placeholder="VD: REMY2026"
            />
          </label>
          <label>
            Chế độ Bảng xếp hạng (Scoreboard)
            <select
              className="admin-select"
              value={scoreboardVisibility}
              onChange={(e) =>
                setScoreboardVisibility(e.target.value as 'VISIBLE' | 'FROZEN' | 'HIDDEN')
              }
            >
              <option value="FROZEN">Đóng băng cuối giờ (Freeze chuẩn VNOJ)</option>
              <option value="HIDDEN">Ẩn hoàn toàn đến khi kết thúc</option>
              <option value="VISIBLE">Công khai trực tiếp</option>
            </select>
          </label>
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
          <label className="admin-check">
            <input
              type="checkbox"
              checked={isPrivate}
              onChange={(e) => setIsPrivate(e.target.checked)}
            />
            Kỳ thi riêng tư (chỉ học sinh được cấp quyền + có mã)
          </label>
          <label className="admin-check">
            <input
              type="checkbox"
              checked={allowVirtualAfterEnd}
              onChange={(e) => setAllowVirtualAfterEnd(e.target.checked)}
            />
            Mở Thi ảo / Luyện tập (Virtual Contest) sau khi kỳ thi kết thúc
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
          <div className="admin-form-full">
            <button type="submit" className="button button-primary" disabled={busy}>
              <Trophy size={16} aria-hidden="true" /> Tạo kỳ thi
            </button>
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
                <th>Kỳ thi</th>
                <th>Cửa sổ & Thời lượng</th>
                <th>Quy tắc VNOJ</th>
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
              {listQuery.data?.items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.title}</strong>
                    <div className="admin-sub">Mã: {item.code}</div>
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
                          Access: {item.accessCode}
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
                        <span className="admin-tag admin-tag-success">Mở Thi ảo / Luyện tập</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="admin-actions-inline">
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
              ))}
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
