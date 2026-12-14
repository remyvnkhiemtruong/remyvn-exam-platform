'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  CheckCircle2,
  GraduationCap,
  Link2,
  Mail,
  Phone,
  Plus,
  School,
  Trash2,
  Unlink,
  User as UserIcon,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { useUser } from '@/components/providers';
import { ATTEMPT_STATUS_LABELS, formatExamCode } from '../../../../../packages/exam-config/src/index';

type StudentProfileDetail = {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  active: boolean;
  grade: number | null;
  className: string | null;
  dateOfBirth: string | null;
  phone: string | null;
  email: string | null;
  googleLinked?: boolean;
  googleEmail?: string | null;
  googleLinkedAt?: string | null;
  schoolName: string | null;
  note: string | null;
  examAccess: boolean;
  createdAt: string;
  onlineClasses: Array<{
    id: string;
    title: string;
    subjectName: string;
    teacherName: string;
    addedAt: string;
  }>;
  attempts: Array<{
    id: string;
    examTitle: string;
    typeCode: string;
    status: string;
    mode: string;
    score: number | null;
    pendingManual: boolean;
    maxPoints: number;
    startedAt: string;
    submittedAt: string | null;
  }>;
};

type OnlineClassOption = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
};

function validateMultiEmail(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return trimmed
    .split(/[,;\s]+/)
    .filter(Boolean)
    .every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}

export function StudentProfileModal({
  userId,
  onClose,
  onUpdated,
}: {
  userId: string | null;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const actor = useUser();
  const isSuperAdmin = Boolean(actor.data?.roles?.includes('ADMIN'));
  const queryClient = useQueryClient();
  const syncedUserIdRef = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [fullName, setFullName] = useState('');
  const [grade, setGrade] = useState('');
  const [className, setClassName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [schoolName, setSchoolName] = useState('');
  const [note, setNote] = useState('');
  const [addClassId, setAddClassId] = useState('');

  const profileQuery = useQuery({
    queryKey: ['admin-user-profile', userId],
    queryFn: () => api<StudentProfileDetail>(`/admin/users/${userId}`),
    enabled: Boolean(userId),
  });

  const classesQuery = useQuery({
    queryKey: ['admin-online-classes-options'],
    queryFn: () => api<{ items: OnlineClassOption[] }>('/admin/online-classes'),
    enabled: Boolean(userId),
  });

  useEffect(() => {
    syncedUserIdRef.current = null;
    setNotice(null);
    setAddClassId('');
  }, [userId]);

  useEffect(() => {
    const p = profileQuery.data;
    if (!p || syncedUserIdRef.current === p.id) return;
    syncedUserIdRef.current = p.id;
    setFullName(p.fullName);
    setGrade(p.grade ? String(p.grade) : '');
    setClassName(p.className ?? '');
    setDateOfBirth(p.dateOfBirth ?? '');
    setPhone(p.phone ?? '');
    setEmail(p.email ?? '');
    setSchoolName(p.schoolName ?? '');
    setNote(p.note ?? '');
  }, [profileQuery.data]);

  useEffect(() => {
    if (!userId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [userId, busy, onClose]);

  if (!userId) return null;

  const p = profileQuery.data;
  const targetIsStaff = Boolean(p?.roles.includes('ADMIN') || p?.roles.includes('TEACHER'));
  const canEdit = isSuperAdmin || !targetIsStaff;
  const managedClassIds = new Set((classesQuery.data?.items ?? []).map((c) => c.id));
  const availableClasses = (classesQuery.data?.items ?? []).filter(
    (c) => !p?.onlineClasses.some((enrolled) => enrolled.id === c.id),
  );

  function refreshProfile() {
    void queryClient.invalidateQueries({ queryKey: ['admin-user-profile', userId] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-class-members'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-online-classes-filter'] });
    onUpdated();
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    if (!validateMultiEmail(email)) {
      setNotice({
        kind: 'error',
        text: 'Định dạng email không hợp lệ. Nhiều email cách nhau bằng dấu phẩy (VD: a@gmail.com, b@edu.vn).',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: fullName.trim(),
          grade: grade ? Number(grade) : null,
          className: className.trim() || null,
          dateOfBirth: dateOfBirth.trim() || null,
          phone: phone.trim() || null,
          email: email.trim() || null,
          schoolName: schoolName.trim() || null,
          note: note.trim() || null,
        }),
      });
      setNotice({ kind: 'success', text: 'Đã cập nhật thông tin hồ sơ thành công.' });
      refreshProfile();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật hồ sơ thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlinkGoogle() {
    if (!p || !canEdit) return;
    if (
      !window.confirm(
        `Gỡ liên kết Google (${p.googleEmail ?? ''}) của "${p.fullName}"? Học sinh sẽ phải liên kết lại tài khoản Google ở lần đăng nhập tiếp theo.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/users/${userId}/google-link`, { method: 'DELETE' });
      setNotice({
        kind: 'success',
        text: `Đã gỡ liên kết Google của "${p.fullName}".`,
      });
      refreshProfile();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gỡ liên kết Google thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrollClass() {
    if (!p || !addClassId) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${addClassId}/members`, {
        method: 'POST',
        body: JSON.stringify({ username: p.username }),
      });
      setAddClassId('');
      setNotice({ kind: 'success', text: 'Đã thêm học sinh vào lớp học trực tuyến.' });
      refreshProfile();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Thêm vào lớp thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveFromClass(classId: string, classTitle: string) {
    if (!window.confirm(`Gỡ học sinh khỏi "${classTitle}"?`)) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${classId}/members/${userId}`, { method: 'DELETE' });
      setNotice({ kind: 'success', text: `Đã gỡ học sinh khỏi "${classTitle}".` });
      refreshProfile();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gỡ khỏi lớp thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={targetIsStaff ? 'Hồ sơ tài khoản' : 'Hồ sơ học sinh'}
      className="portal-modal-overlay"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="portal-modal-card"
        style={{ maxWidth: '820px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            marginBottom: '16px',
          }}
        >
          <div>
            <span className="eyebrow">
              {targetIsStaff ? 'HỒ SƠ QUẢN TRỊ / GIÁO VIÊN' : 'HỒ SƠ HỌC SINH'}
            </span>
            <h2 style={{ margin: '4px 0 0', fontSize: '1.3rem' }}>
              {p ? p.fullName : 'Đang tải thông tin...'}
            </h2>
            {p && (
              <div className="admin-sub">
                Tài khoản: <strong>{p.username}</strong>
                {p.grade ? ` · Khối ${p.grade}` : ''}
                {p.className ? ` · Lớp ${p.className}` : ''}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>

        {notice && (
          <div
            role="alert"
            className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
            style={{ marginBottom: '16px' }}
          >
            {notice.text}
          </div>
        )}

        {profileQuery.isPending ? (
          <p className="admin-sub">Đang tải hồ sơ...</p>
        ) : profileQuery.error ? (
          <div className="admin-notice admin-notice-error">{profileQuery.error.message}</div>
        ) : p ? (
          <div style={{ display: 'grid', gap: '20px' }}>
            {/* Google account link status */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '10px',
                padding: '12px 14px',
                borderRadius: '10px',
                border: '1px solid var(--border)',
                background: 'var(--surface-muted)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <Link2 size={15} aria-hidden="true" />
                <strong>Tài khoản Google:</strong>
                {p.googleLinked ? (
                  <>
                    <span className="admin-tag admin-tag-success">
                      Đã liên kết ({p.googleEmail})
                    </span>
                    {p.googleLinkedAt && (
                      <span className="admin-sub">
                        lúc {new Date(p.googleLinkedAt).toLocaleString('vi-VN')}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="admin-tag admin-tag-muted">Chưa liên kết</span>
                )}
              </div>
              {p.googleLinked && canEdit && (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={busy}
                  onClick={() => void handleUnlinkGoogle()}
                >
                  <Unlink size={13} aria-hidden="true" /> Gỡ liên kết Google
                </button>
              )}
            </div>

            <form onSubmit={(e) => void handleSaveProfile(e)} style={{ display: 'grid', gap: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <UserIcon size={16} aria-hidden="true" /> Thông tin cá nhân
              </h3>
              {!canEdit && (
                <p className="admin-sub" style={{ margin: 0 }}>
                  Bạn chỉ có quyền xem hồ sơ tài khoản quản trị viên / giáo viên khác.
                </p>
              )}
              <div className="admin-form-grid">
                <div className="admin-field">
                  <label>Họ và tên *</label>
                  <input
                    className="admin-input"
                    required
                    disabled={!canEdit || busy}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label>
                    <Calendar size={13} aria-hidden="true" /> Ngày sinh
                  </label>
                  <input
                    className="admin-input"
                    disabled={!canEdit || busy}
                    placeholder="VD: 15/08/2009"
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                  />
                </div>
                {!targetIsStaff && (
                  <>
                    <div className="admin-field">
                      <label>Khối lớp</label>
                      <select
                        className="admin-select"
                        disabled={!canEdit || busy}
                        value={grade}
                        onChange={(e) => setGrade(e.target.value)}
                      >
                        <option value="">— Chưa gán khối —</option>
                        <option value="10">Khối 10</option>
                        <option value="11">Khối 11</option>
                        <option value="12">Khối 12</option>
                      </select>
                    </div>
                    <div className="admin-field">
                      <label>Đang học lớp</label>
                      <input
                        className="admin-input"
                        disabled={!canEdit || busy}
                        placeholder="VD: 12A1"
                        value={className}
                        onChange={(e) => setClassName(e.target.value)}
                      />
                    </div>
                  </>
                )}
                <div className="admin-field">
                  <label>
                    <Phone size={13} aria-hidden="true" /> Số điện thoại
                  </label>
                  <input
                    className="admin-input"
                    disabled={!canEdit || busy}
                    placeholder="VD: 0912345678"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label>
                    <Mail size={13} aria-hidden="true" /> Email (nhiều email cách nhau bởi dấu phẩy)
                  </label>
                  <input
                    className="admin-input"
                    type="text"
                    disabled={!canEdit || busy}
                    placeholder="VD: a@gmail.com, b@edu.vn"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label>
                    <School size={13} aria-hidden="true" /> Trường học / Đơn vị
                  </label>
                  <input
                    className="admin-input"
                    disabled={!canEdit || busy}
                    placeholder="VD: THPT Nguyễn Thượng Hiền"
                    value={schoolName}
                    onChange={(e) => setSchoolName(e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label>Ghi chú</label>
                  <input
                    className="admin-input"
                    disabled={!canEdit || busy}
                    placeholder="Ghi chú..."
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>
              {canEdit && (
                <div className="admin-actions-inline">
                  <button type="submit" className="button button-primary button-small" disabled={busy}>
                    <CheckCircle2 size={14} aria-hidden="true" /> Lưu thông tin hồ sơ
                  </button>
                </div>
              )}
            </form>

            {!targetIsStaff && (
              <>
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                  <h3 style={{ margin: '0 0 10px', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <GraduationCap size={16} aria-hidden="true" /> Lớp học trực tuyến đang học (
                    {p.onlineClasses.length})
                  </h3>
                  <div className="admin-actions-inline" style={{ marginBottom: '12px' }}>
                    <select
                      className="admin-select"
                      style={{ width: '100%', maxWidth: '340px', minWidth: 0, flex: '1 1 220px' }}
                      value={addClassId}
                      onChange={(e) => setAddClassId(e.target.value)}
                    >
                      <option value="">-- Chọn lớp học trực tuyến để thêm --</option>
                      {availableClasses.map((cls) => (
                        <option key={cls.id} value={cls.id}>
                          {cls.title} ({cls.subjectName} · {cls.teacherName})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="button button-primary button-small"
                      disabled={busy || !addClassId}
                      onClick={() => void handleEnrollClass()}
                    >
                      <Plus size={14} aria-hidden="true" /> Thêm vào lớp
                    </button>
                  </div>
                  {p.onlineClasses.length ? (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Tên lớp</th>
                            <th>Môn &amp; Giáo viên</th>
                            <th>Thao tác</th>
                          </tr>
                        </thead>
                        <tbody>
                          {p.onlineClasses.map((cls) => (
                            <tr key={cls.id}>
                              <td>
                                <strong>{cls.title}</strong>
                              </td>
                              <td>
                                {cls.subjectName} · {cls.teacherName}
                              </td>
                              <td>
                                {isSuperAdmin || managedClassIds.has(cls.id) ? (
                                  <button
                                    type="button"
                                    className="button button-secondary button-small"
                                    disabled={busy}
                                    onClick={() => void handleRemoveFromClass(cls.id, cls.title)}
                                  >
                                    <Trash2 size={13} aria-hidden="true" /> Gỡ khỏi lớp
                                  </button>
                                ) : (
                                  <span className="admin-sub">Lớp giáo viên khác</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="admin-sub">Học sinh chưa ghi danh lớp học trực tuyến nào.</p>
                  )}
                </div>

                <div style={{ borderTop: '1px solid var(--border)', paddingTop: '16px' }}>
                  <h3 style={{ margin: '0 0 10px', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <BookOpen size={16} aria-hidden="true" /> Lịch sử làm bài gần đây ({p.attempts.length})
                  </h3>
                  {p.attempts.length ? (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead>
                          <tr>
                            <th>Đề thi</th>
                            <th>Trạng thái</th>
                            <th>Điểm</th>
                            <th>Thời gian</th>
                          </tr>
                        </thead>
                        <tbody>
                          {p.attempts.map((a) => (
                            <tr key={a.id}>
                              <td>
                                <strong>{a.examTitle}</strong>
                                <div className="admin-sub">{formatExamCode(a.typeCode)}</div>
                              </td>
                              <td>
                                <span className="admin-tag">
                                  {ATTEMPT_STATUS_LABELS[a.status] ?? a.status}
                                </span>
                              </td>
                              <td>
                                <strong>{a.score !== null ? `${a.score} / ${a.maxPoints}` : '—'}</strong>
                                {a.pendingManual && <div className="admin-sub">Chờ chấm tự luận</div>}
                              </td>
                              <td>{new Date(a.startedAt).toLocaleString('vi-VN')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="admin-sub">Học sinh chưa có lượt làm bài nào.</p>
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
