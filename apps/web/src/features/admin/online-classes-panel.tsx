'use client';

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Video,
  Youtube,
  Trash2,
  PlusCircle,
  Copy,
  Check,
  Eye,
  EyeOff,
  ExternalLink,
  Pencil,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';

type AdminOnlineClass = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
  description: string;
  startsAt: string;
  endsAt: string;
  meetUrl: string;
  youtubeUrl: string | null;
  accessMode: 'OPEN_TO_ALLOWED' | 'RESTRICTED';
  allowedGrades: number[];
  allowedClasses: string[];
  published: boolean;
  status: 'UPCOMING' | 'LIVE' | 'ENDED';
};

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function OnlineClassesPanel() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED'>('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Inline YouTube editor
  const [youtubeEditId, setYoutubeEditId] = useState<string | null>(null);
  const [youtubeDraft, setYoutubeDraft] = useState('');

  // Create / Edit form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subjectName, setSubjectName] = useState('Ngữ văn');
  const [teacherName, setTeacherName] = useState('');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [meetUrl, setMeetUrl] = useState('');
  const [accessMode, setAccessMode] = useState<'OPEN_TO_ALLOWED' | 'RESTRICTED'>('OPEN_TO_ALLOWED');
  const [allowedGrades, setAllowedGrades] = useState('');
  const [allowedClasses, setAllowedClasses] = useState('');

  const listQuery = useQuery({
    queryKey: ['admin-online-classes'],
    queryFn: () => api<{ items: AdminOnlineClass[] }>('/admin/online-classes'),
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes'] });
  }

  function resetForm() {
    setEditingId(null);
    setTitle('');
    setSubjectName('Ngữ văn');
    setTeacherName('');
    setDescription('');
    setStartsAt('');
    setEndsAt('');
    setMeetUrl('');
    setAccessMode('OPEN_TO_ALLOWED');
    setAllowedGrades('');
    setAllowedClasses('');
  }

  function startEdit(item: AdminOnlineClass) {
    setEditingId(item.id);
    setTitle(item.title);
    setSubjectName(item.subjectName);
    setTeacherName(item.teacherName);
    setDescription(item.description);
    setStartsAt(toLocalInput(item.startsAt));
    setEndsAt(toLocalInput(item.endsAt));
    setMeetUrl(item.meetUrl);
    setAccessMode(item.accessMode);
    setAllowedGrades(item.allowedGrades.join(', '));
    setAllowedClasses(item.allowedClasses.join(', '));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!startsAt || !endsAt) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn thời gian bắt đầu và kết thúc.' });
      return;
    }
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      setNotice({ kind: 'error', text: 'Thời gian kết thúc phải sau thời gian bắt đầu.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const grades = allowedGrades
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => n >= 10 && n <= 12);
      const classes = allowedClasses
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);

      const payload = {
        title: title.trim(),
        subjectName: subjectName.trim(),
        teacherName: teacherName.trim(),
        description: description.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        meetUrl: meetUrl.trim(),
        accessMode,
        allowedGrades: grades,
        allowedClasses: classes,
      };

      if (editingId) {
        await api(`/admin/online-classes/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setNotice({ kind: 'success', text: `Đã cập nhật buổi học "${payload.title}".` });
      } else {
        await api('/admin/online-classes', {
          method: 'POST',
          body: JSON.stringify({ ...payload, published: true }),
        });
        setNotice({ kind: 'success', text: `Đã tạo lịch học online "${payload.title}".` });
      }
      resetForm();
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu lịch học online thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveYoutube(item: AdminOnlineClass) {
    setBusy(true);
    setNotice(null);
    try {
      const url = youtubeDraft.trim() || null;
      await api(`/admin/online-classes/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ youtubeUrl: url }),
      });
      setNotice({
        kind: 'success',
        text: url
          ? `Đã lưu link YouTube xem lại cho "${item.title}".`
          : `Đã gỡ link YouTube cho "${item.title}".`,
      });
      setYoutubeEditId(null);
      setYoutubeDraft('');
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật link YouTube thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePublished(item: AdminOnlineClass) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ published: !item.published }),
      });
      setNotice({
        kind: 'success',
        text: `Đã ${!item.published ? 'hiển thị' : 'ẩn'} buổi học "${item.title}".`,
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

  async function handleDelete(item: AdminOnlineClass) {
    if (!window.confirm(`Xóa buổi học "${item.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã xóa buổi học "${item.title}".` });
      if (editingId === item.id) resetForm();
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Xóa buổi học thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyMeet(item: AdminOnlineClass) {
    try {
      await navigator.clipboard.writeText(item.meetUrl);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setNotice({ kind: 'error', text: 'Không sao chép được link Google Meet.' });
    }
  }

  const allItems = listQuery.data?.items ?? [];
  const filteredItems = allItems.filter((item) => {
    if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        item.subjectName.toLowerCase().includes(q) ||
        item.teacherName.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const liveCount = allItems.filter((i) => i.status === 'LIVE').length;
  const upcomingCount = allItems.filter((i) => i.status === 'UPCOMING').length;
  const replayCount = allItems.filter((i) => Boolean(i.youtubeUrl)).length;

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

      <div className="admin-stats-grid">
        <div className="admin-stat-card">
          <span>Tổng buổi học</span>
          <strong>{allItems.length}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Đang diễn ra (LIVE)</span>
          <strong>{liveCount}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Sắp diễn ra</span>
          <strong>{upcomingCount}</strong>
        </div>
        <div className="admin-stat-card">
          <span>Có video xem lại</span>
          <strong>{replayCount}</strong>
        </div>
      </div>

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>
            <PlusCircle size={18} aria-hidden="true" />{' '}
            {editingId ? 'Chỉnh sửa buổi học online' : 'Tạo lịch học online (Google Meet)'}
          </h2>
          <p>
            Link Google Meet chỉ tự động hiển thị cho học sinh được cấp quyền trước giờ học 10 phút.
          </p>
        </div>
        <form className="admin-form-grid" onSubmit={(e) => void handleSubmit(e)}>
          <label>
            Tiêu đề buổi học *
            <input
              className="admin-input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Lớp Văn thầy Bảo — Nghị luận xã hội"
            />
          </label>
          <label>
            Môn học *
            <input
              className="admin-input"
              required
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
            />
          </label>
          <label>
            Giảng viên *
            <input
              className="admin-input"
              required
              value={teacherName}
              onChange={(e) => setTeacherName(e.target.value)}
              placeholder="VD: ThS. Lê Nguyễn Thế Bảo"
            />
          </label>
          <label>
            Link Google Meet (https://) *
            <input
              className="admin-input"
              type="url"
              required
              value={meetUrl}
              onChange={(e) => setMeetUrl(e.target.value)}
              placeholder="https://meet.google.com/xxx-xxxx-xxx"
            />
          </label>
          <label>
            Giờ bắt đầu *
            <input
              className="admin-input"
              type="datetime-local"
              required
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </label>
          <label>
            Giờ kết thúc *
            <input
              className="admin-input"
              type="datetime-local"
              required
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
            />
          </label>
          <label>
            Phân quyền lớp học
            <select
              className="admin-select"
              value={accessMode}
              onChange={(e) => setAccessMode(e.target.value as 'OPEN_TO_ALLOWED' | 'RESTRICTED')}
            >
              <option value="OPEN_TO_ALLOWED">Tất cả học sinh được cấp quyền</option>
              <option value="RESTRICTED">Giới hạn theo Khối / Lớp</option>
            </select>
          </label>
          {accessMode === 'RESTRICTED' && (
            <>
              <label>
                Khối được phép (VD: 12 hoặc 11, 12)
                <input
                  className="admin-input"
                  value={allowedGrades}
                  onChange={(e) => setAllowedGrades(e.target.value)}
                  placeholder="12"
                />
              </label>
              <label>
                Lớp được phép (VD: 12A1, 12A2)
                <input
                  className="admin-input"
                  value={allowedClasses}
                  onChange={(e) => setAllowedClasses(e.target.value)}
                  placeholder="12A1, 12A2"
                />
              </label>
            </>
          )}
          <label className="admin-form-full">
            Mô tả nội dung
            <textarea
              className="admin-textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Nội dung buổi học, tài liệu cần chuẩn bị..."
            />
          </label>
          <div className="admin-form-full admin-actions-inline">
            <button type="submit" className="button button-primary" disabled={busy}>
              <Video size={16} aria-hidden="true" />{' '}
              {editingId ? 'Lưu thay đổi' : 'Lưu lịch học online'}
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
          <h2>Danh sách lớp học online ({filteredItems.length})</h2>
          <div className="admin-actions-inline" style={{ marginTop: '12px' }}>
            <input
              className="admin-input"
              style={{ maxWidth: '280px' }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Tìm tên lớp, môn học, giảng viên..."
            />
            <select
              className="admin-select"
              style={{ maxWidth: '180px' }}
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'ALL' | 'LIVE' | 'UPCOMING' | 'ENDED')
              }
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="LIVE">Đang học (LIVE)</option>
              <option value="UPCOMING">Sắp diễn ra</option>
              <option value="ENDED">Đã kết thúc</option>
            </select>
          </div>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Buổi học</th>
                <th>Thời gian</th>
                <th>Trạng thái & Phân quyền</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {listQuery.isPending && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Đang tải danh sách lớp học...
                  </td>
                </tr>
              )}
              {listQuery.error && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Không tải được danh sách lớp học.{' '}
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
              {filteredItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.title}</strong>
                    <div className="admin-sub">
                      {item.subjectName} · {item.teacherName}
                    </div>
                    {youtubeEditId === item.id && (
                      <div className="admin-actions-inline" style={{ marginTop: '8px' }}>
                        <input
                          className="admin-input"
                          type="url"
                          value={youtubeDraft}
                          onChange={(e) => setYoutubeDraft(e.target.value)}
                          placeholder="https://www.youtube.com/watch?v=..."
                        />
                        <button
                          type="button"
                          className="button button-primary button-small"
                          disabled={busy}
                          onClick={() => void handleSaveYoutube(item)}
                        >
                          Lưu
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => setYoutubeEditId(null)}
                        >
                          Hủy
                        </button>
                      </div>
                    )}
                  </td>
                  <td>
                    <div>{new Date(item.startsAt).toLocaleString('vi-VN')}</div>
                    <div className="admin-sub">
                      đến{' '}
                      {new Date(item.endsAt).toLocaleTimeString('vi-VN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </td>
                  <td>
                    <div className="admin-actions-inline">
                      <span
                        className={`admin-tag ${
                          item.status === 'LIVE' ? 'admin-tag-success' : 'admin-tag-muted'
                        }`}
                      >
                        {item.status === 'LIVE'
                          ? 'Đang học'
                          : item.status === 'ENDED'
                            ? 'Đã kết thúc'
                            : 'Sắp diễn ra'}
                      </span>
                      {!item.published && <span className="admin-tag admin-tag-danger">Đang ẩn</span>}
                      <span
                        className={`admin-tag ${item.accessMode === 'RESTRICTED' ? 'admin-tag-danger' : 'admin-tag-muted'}`}
                      >
                        {item.accessMode === 'RESTRICTED'
                          ? `Giới hạn (${[...item.allowedGrades.map((g) => `K${g}`), ...item.allowedClasses].join(', ') || 'Chưa chọn'})`
                          : 'Học sinh được phép'}
                      </span>
                      {item.youtubeUrl && (
                        <span className="admin-tag admin-tag-success">Đã có YouTube</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="admin-actions-inline">
                      <a
                        href={item.meetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="button button-secondary button-small"
                      >
                        <ExternalLink size={14} aria-hidden="true" /> Meet
                      </a>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => void handleCopyMeet(item)}
                      >
                        {copiedId === item.id ? (
                          <>
                            <Check size={14} aria-hidden="true" /> Đã chép
                          </>
                        ) : (
                          <>
                            <Copy size={14} aria-hidden="true" /> Copy Meet
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => {
                          setYoutubeEditId(item.id);
                          setYoutubeDraft(item.youtubeUrl ?? '');
                        }}
                      >
                        <Youtube size={14} aria-hidden="true" />{' '}
                        {item.youtubeUrl ? 'Sửa YouTube' : 'Import YouTube'}
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => startEdit(item)}
                      >
                        <Pencil size={14} aria-hidden="true" /> Sửa
                      </button>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => void handleTogglePublished(item)}
                      >
                        {item.published ? (
                          <>
                            <EyeOff size={14} aria-hidden="true" /> Ẩn
                          </>
                        ) : (
                          <>
                            <Eye size={14} aria-hidden="true" /> Hiện
                          </>
                        )}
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
              {!listQuery.isPending && !listQuery.error && !filteredItems.length && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Chưa có lịch học online phù hợp.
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
