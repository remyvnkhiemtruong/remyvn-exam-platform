'use client';

import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Video, Youtube, Trash2, PlusCircle } from 'lucide-react';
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

export function OnlineClassesPanel() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [title, setTitle] = useState('');
  const [subjectName, setSubjectName] = useState('Toán');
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

  async function handleCreate(e: FormEvent) {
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

      await api('/admin/online-classes', {
        method: 'POST',
        body: JSON.stringify({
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
          published: true,
        }),
      });
      setTitle('');
      setDescription('');
      setMeetUrl('');
      setNotice({ kind: 'success', text: 'Đã tạo lịch học online mới.' });
      refresh();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không tạo được lịch học online.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleImportYoutube(item: AdminOnlineClass) {
    const url = window.prompt(
      `Nhập link YouTube xem lại cho buổi học "${item.title}" (để trống để xóa):`,
      item.youtubeUrl ?? '',
    );
    if (url === null) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ youtubeUrl: url.trim() || null }),
      });
      setNotice({
        kind: 'success',
        text: url.trim()
          ? `Đã cập nhật link YouTube xem lại cho "${item.title}".`
          : `Đã gỡ link YouTube cho "${item.title}".`,
      });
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

  async function handleDelete(item: AdminOnlineClass) {
    if (!window.confirm(`Xóa buổi học "${item.title}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${item.id}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã xóa buổi học "${item.title}".` });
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
            <PlusCircle size={18} aria-hidden="true" /> Tạo lịch học online (Google Meet)
          </h2>
          <p>Link Google Meet chỉ tự động hiển thị cho học sinh được cấp quyền khi đến giờ học.</p>
        </div>
        <form className="admin-form-grid" onSubmit={(e) => void handleCreate(e)}>
          <label>
            Tiêu đề buổi học *
            <input
              className="admin-input"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Ôn tập Hàm số & Tích phân V-SAT"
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
            Link Google Meet *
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
          <div className="admin-form-full">
            <button type="submit" className="button button-primary" disabled={busy}>
              <Video size={16} aria-hidden="true" /> Lưu lịch học online
            </button>
          </div>
        </form>
      </section>

      <section className="admin-card">
        <div className="admin-card-head">
          <h2>Danh sách lớp học online ({listQuery.data?.items.length ?? 0})</h2>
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
              {listQuery.data?.items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.title}</strong>
                    <div className="admin-sub">
                      {item.subjectName} · {item.teacherName}
                    </div>
                  </td>
                  <td>
                    <div>{new Date(item.startsAt).toLocaleString('vi-VN')}</div>
                    <div className="admin-sub">
                      đến {new Date(item.endsAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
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
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => void handleImportYoutube(item)}
                      >
                        <Youtube size={14} aria-hidden="true" />{' '}
                        {item.youtubeUrl ? 'Đổi link YouTube' : 'Import YouTube'}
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
                    Chưa có lịch học online nào.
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
