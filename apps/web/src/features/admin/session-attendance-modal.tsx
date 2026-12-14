'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ClipboardCheck,
  Download,
  Link2,
  RefreshCw,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';

type AttendanceItem = {
  attendanceId: string | null;
  userId: string;
  username: string;
  fullName: string;
  className: string;
  grade: number | null;
  email: string;
  googleMeetUserId: string | null;
  meetDisplayName: string;
  durationSeconds: number;
  durationMinutes: number;
  firstJoinedAt: string | null;
  lastLeftAt: string | null;
  joinCount: number;
  status: 'PRESENT' | 'PARTIAL' | 'ABSENT' | 'EXCUSED';
  source: 'GOOGLE_MEET' | 'MANUAL';
  note: string | null;
};

type UnmatchedParticipant = {
  id: string;
  googleUserId: string | null;
  meetDisplayName: string;
  durationSeconds: number;
  durationMinutes: number;
  firstJoinedAt: string | null;
  lastLeftAt: string | null;
  joinCount: number;
  status: string;
};

type SessionAttendanceResponse = {
  session: {
    id: string;
    title: string;
    startsAt: string;
    endsAt: string;
    meetUrl: string;
    minAttendanceMinutes: number;
    attendanceSyncedAt: string | null;
  };
  stats: {
    totalStudents: number;
    presentCount: number;
    partialCount: number;
    excusedCount: number;
    absentCount: number;
    unmatchedCount: number;
    attendanceRate: number;
  };
  items: AttendanceItem[];
  unmatched: UnmatchedParticipant[];
};

function formatDuration(seconds: number): string {
  if (seconds <= 0) return '0 phút';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins === 0) return `${secs} giây`;
  return secs > 0 ? `${mins} phút ${secs} giây` : `${mins} phút`;
}

function formatClock(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

const STATUS_META: Record<
  AttendanceItem['status'],
  { label: string; tagClass: string }
> = {
  PRESENT: { label: 'Có mặt', tagClass: 'admin-tag-success' },
  PARTIAL: { label: 'Chưa đủ giờ', tagClass: 'admin-tag-warning' },
  EXCUSED: { label: 'Có phép', tagClass: 'admin-tag-info' },
  ABSENT: { label: 'Vắng mặt', tagClass: 'admin-tag-muted' },
};

export function SessionAttendanceModal({
  classId,
  sessionId,
  classTitle,
  googleConnected,
  onClose,
  onSynced,
}: {
  classId: string | null;
  sessionId: string | null;
  classTitle: string;
  googleConnected: boolean;
  onClose: () => void;
  onSynced: () => void;
}) {
  const queryClient = useQueryClient();
  const [minMinutesDraft, setMinMinutesDraft] = useState('30');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AttendanceItem['status']>('ALL');
  const [linkTargets, setLinkTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const open = Boolean(classId && sessionId);

  const attendanceQuery = useQuery({
    queryKey: ['admin-session-attendance', classId, sessionId],
    queryFn: () =>
      api<SessionAttendanceResponse>(
        `/admin/online-classes/${classId}/sessions/${sessionId}/attendance`,
      ),
    enabled: open,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    if (attendanceQuery.data?.session.minAttendanceMinutes) {
      setMinMinutesDraft(String(attendanceQuery.data.session.minAttendanceMinutes));
    }
  }, [attendanceQuery.data?.session.id, attendanceQuery.data?.session.minAttendanceMinutes]);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    setSearch('');
    setStatusFilter('ALL');
    setLinkTargets({});
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, busy, onClose]);

  const filteredItems = useMemo(() => {
    const all = attendanceQuery.data?.items ?? [];
    const q = search.trim().toLowerCase();
    return all.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.fullName.toLowerCase().includes(q) ||
        item.username.toLowerCase().includes(q) ||
        item.className.toLowerCase().includes(q) ||
        item.meetDisplayName.toLowerCase().includes(q)
      );
    });
  }, [attendanceQuery.data?.items, search, statusFilter]);

  if (!open || !classId || !sessionId) return null;

  async function refreshAttendance() {
    await queryClient.invalidateQueries({
      queryKey: ['admin-session-attendance', classId, sessionId],
    });
    onSynced();
  }

  async function handleSyncMeet() {
    const parsedMin = Number(minMinutesDraft);
    if (!Number.isInteger(parsedMin) || parsedMin < 1 || parsedMin > 240) {
      setNotice({ kind: 'error', text: 'Ngưỡng thời gian điểm danh phải là số nguyên từ 1 đến 240 phút.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{
        totalStudents: number;
        presentCount: number;
        partialCount: number;
        absentCount: number;
        unmatchedCount: number;
        minAttendanceMinutes: number;
        peopleApiAvailable?: boolean;
      }>(`/admin/online-classes/${classId}/sessions/${sessionId}/google-sync-attendance`, {
        method: 'POST',
        body: JSON.stringify({ minAttendanceMinutes: parsedMin }),
      });
      await refreshAttendance();
      const peopleHint =
        res.peopleApiAvailable === false
          ? ' (Lưu ý: bật Google People API và kết nối lại tài khoản Google để tự động ghép 100% theo email ngay cả khi học sinh đặt biệt danh.)'
          : '';
      const extra =
        res.unmatchedCount > 0
          ? ` Có ${res.unmatchedCount} người dùng Meet chưa tự ghép hồ sơ — kiểm tra mục ghép bên dưới.${peopleHint}`
          : peopleHint;
      setNotice({
        kind: 'success',
        text: `Đã đồng bộ điểm danh Meet (ngưỡng ≥ ${res.minAttendanceMinutes} phút): ${res.presentCount}/${res.totalStudents} học sinh có mặt, ${res.partialCount} chưa đủ giờ.${extra}`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Đồng bộ điểm danh Google Meet thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleManualStatus(
    userId: string,
    status: AttendanceItem['status'],
    studentName: string,
  ) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${classId}/sessions/${sessionId}/attendance`, {
        method: 'PATCH',
        body: JSON.stringify({ userId, status }),
      });
      await refreshAttendance();
      setNotice({
        kind: 'success',
        text: `Đã cập nhật trạng thái "${STATUS_META[status].label}" cho ${studentName}.`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật điểm danh thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkUnmatched(un: UnmatchedParticipant) {
    const targetUserId = linkTargets[un.id];
    if (!targetUserId) {
      setNotice({ kind: 'error', text: 'Vui lòng chọn học sinh tương ứng trước khi ghép.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/online-classes/${classId}/sessions/${sessionId}/attendance/${un.id}/link`, {
        method: 'POST',
        body: JSON.stringify({ userId: targetUserId }),
      });
      await refreshAttendance();
      setNotice({
        kind: 'success',
        text: `Đã ghép "${un.meetDisplayName}" với học sinh và lưu mã Google Meet cho các buổi sau.`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ghép hồ sơ học sinh thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  function handleExportCsv() {
    const data = attendanceQuery.data;
    if (!data) return;
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const header = [
      'STT',
      'Họ và tên',
      'Tài khoản',
      'Lớp',
      'Tên Google Meet',
      'Thời lượng (phút)',
      'Giờ vào đầu tiên',
      'Giờ ra sau cùng',
      'Số lần vào',
      'Trạng thái',
      'Nguồn',
      'Ghi chú',
    ];
    const rows = data.items.map((item, idx) => [
      idx + 1,
      item.fullName,
      item.username,
      item.className,
      item.meetDisplayName,
      Math.round((item.durationSeconds / 60) * 10) / 10,
      formatClock(item.firstJoinedAt),
      formatClock(item.lastLeftAt),
      item.joinCount,
      STATUS_META[item.status].label,
      item.source === 'MANUAL' ? 'Thủ công' : 'Google Meet',
      item.note ?? '',
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = data.session.title.replace(/[^a-zA-Z0-9\u00C0-\u1EF9_-]+/g, '_');
    a.download = `diem_danh_${safeTitle}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const data = attendanceQuery.data;
  const minMins = data?.session.minAttendanceMinutes ?? 30;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Điểm danh buổi học Google Meet"
      className="portal-modal-overlay"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="portal-modal-card"
        style={{ maxWidth: '1040px', width: '96vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            marginBottom: '14px',
          }}
        >
          <div>
            <span className="eyebrow">ĐIỂM DANH GOOGLE MEET · {classTitle}</span>
            <h2 style={{ margin: '4px 0 0', fontSize: '1.2rem' }}>
              {data ? data.session.title : 'Đang tải bảng điểm danh...'}
            </h2>
            {data && (
              <div className="admin-sub">
                {new Date(data.session.startsAt).toLocaleString('vi-VN')} — Ngưỡng tính có mặt:{' '}
                <strong>≥ {minMins} phút</strong>
                {data.session.attendanceSyncedAt
                  ? ` · Đồng bộ gần nhất: ${new Date(data.session.attendanceSyncedAt).toLocaleString('vi-VN')}`
                  : ' · Chưa đồng bộ từ Google Meet'}
              </div>
            )}
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={onClose}
            disabled={busy}
            aria-label="Đóng cửa sổ điểm danh"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* Sync & Export Toolbar */}
        <div
          className="admin-actions-inline"
          style={{
            padding: '12px',
            borderRadius: '10px',
            background: 'var(--surface-muted)',
            border: '1px solid var(--border)',
            marginBottom: '14px',
            justifyContent: 'space-between',
          }}
        >
          <div className="admin-actions-inline">
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '0.88rem',
              }}
            >
              <span>Tối thiểu (phút):</span>
              <input
                type="number"
                min={1}
                max={240}
                className="admin-input"
                style={{ width: '80px', padding: '6px 8px' }}
                value={minMinutesDraft}
                onChange={(e) => setMinMinutesDraft(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="button button-primary button-small"
              disabled={busy || !googleConnected}
              onClick={() => void handleSyncMeet()}
              title={
                googleConnected
                  ? 'Lấy danh sách thời gian tham gia thực tế từ Google Meet REST API'
                  : 'Cần kết nối tài khoản Google trước'
              }
            >
              <RefreshCw size={14} aria-hidden="true" />{' '}
              {busy ? 'Đang đồng bộ...' : 'Đồng bộ điểm danh Meet'}
            </button>
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!data || !data.items.length}
            onClick={handleExportCsv}
          >
            <Download size={14} aria-hidden="true" /> Xuất Excel (CSV)
          </button>
        </div>

        {!googleConnected && (
          <div role="status" className="admin-notice admin-notice-error" style={{ marginBottom: '12px' }}>
            Chưa kết nối tài khoản Google hệ thống. Bạn vẫn có thể chấm điểm danh thủ công bên dưới.
          </div>
        )}

        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`admin-notice admin-notice-${notice.kind}`}
            style={{ marginBottom: '12px' }}
          >
            {notice.text}
          </div>
        )}

        {attendanceQuery.isPending ? (
          <p className="admin-sub">Đang tải dữ liệu điểm danh...</p>
        ) : attendanceQuery.error ? (
          <div role="alert" className="admin-notice admin-notice-error">
            {attendanceQuery.error.message}
          </div>
        ) : data ? (
          <>
            {/* Summary cards */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '10px',
                marginBottom: '16px',
              }}
            >
              <div className="admin-kpi">
                <div className="admin-kpi-label">Có mặt (≥ {minMins} phút)</div>
                <div className="admin-kpi-value" style={{ color: 'var(--portal-success)' }}>
                  {data.stats.presentCount} / {data.stats.totalStudents}
                </div>
                <div className="admin-sub">Chuyên cần: {data.stats.attendanceRate}%</div>
              </div>
              <div className="admin-kpi">
                <div className="admin-kpi-label">Chưa đủ {minMins} phút</div>
                <div className="admin-kpi-value">{data.stats.partialCount}</div>
                <div className="admin-sub">Có vào Meet nhưng dưới ngưỡng</div>
              </div>
              <div className="admin-kpi">
                <div className="admin-kpi-label">Vắng / Có phép</div>
                <div className="admin-kpi-value">
                  {data.stats.absentCount} / {data.stats.excusedCount}
                </div>
                <div className="admin-sub">Vắng mặt / Nghỉ có phép</div>
              </div>
              <div className="admin-kpi">
                <div className="admin-kpi-label">Chưa ghép hồ sơ Meet</div>
                <div className="admin-kpi-value">{data.stats.unmatchedCount}</div>
                <div className="admin-sub">Tên hiển thị khác họ tên</div>
              </div>
            </div>

            {/* Unmatched Google Meet participants */}
            {data.unmatched.length > 0 && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface-muted)',
                  marginBottom: '16px',
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Link2 size={15} aria-hidden="true" /> Người tham gia Meet chưa khớp tên học sinh (
                  {data.unmatched.length})
                </div>
                <p className="admin-sub" style={{ marginBottom: '10px' }}>
                  Chọn đúng học sinh tương ứng rồi bấm &ldquo;Ghép học sinh&rdquo; — hệ thống sẽ ghi nhớ
                  tài khoản Google của bạn đó cho mọi buổi học sau.
                </p>
                <div style={{ display: 'grid', gap: '8px' }}>
                  {data.unmatched.map((un) => (
                    <div
                      key={un.id}
                      className="admin-actions-inline"
                      style={{
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        background: 'var(--surface)',
                        border: '1px solid var(--border)',
                      }}
                    >
                      <div>
                        <strong>{un.meetDisplayName}</strong>
                        <div className="admin-sub">
                          Thời lượng: <strong>{formatDuration(un.durationSeconds)}</strong> ·{' '}
                          {formatClock(un.firstJoinedAt)} – {formatClock(un.lastLeftAt)} ({un.joinCount}{' '}
                          lượt vào)
                        </div>
                      </div>
                      <div className="admin-actions-inline">
                        <select
                          className="admin-select"
                          style={{ minWidth: '220px' }}
                          value={linkTargets[un.id] ?? ''}
                          onChange={(e) =>
                            setLinkTargets((prev) => ({ ...prev, [un.id]: e.target.value }))
                          }
                        >
                          <option value="">-- Chọn học sinh trong lớp --</option>
                          {data.items.map((st) => (
                            <option key={st.userId} value={st.userId}>
                              {st.fullName} ({st.className || st.username})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="button button-primary button-small"
                          disabled={busy || !linkTargets[un.id]}
                          onClick={() => void handleLinkUnmatched(un)}
                        >
                          <UserCheck size={14} aria-hidden="true" /> Ghép học sinh
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Filters */}
            <div
              className="admin-actions-inline"
              style={{ marginBottom: '10px', justifyContent: 'space-between' }}
            >
              <div style={{ position: 'relative', flex: '1 1 240px', maxWidth: '340px' }}>
                <Search
                  size={14}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    opacity: 0.6,
                  }}
                />
                <input
                  className="admin-input"
                  style={{ paddingLeft: '30px' }}
                  placeholder="Tìm theo tên, tài khoản, lớp..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="admin-actions-inline">
                {(
                  [
                    ['ALL', `Tất cả (${data.items.length})`],
                    ['PRESENT', `Có mặt (${data.stats.presentCount})`],
                    ['PARTIAL', `Chưa đủ giờ (${data.stats.partialCount})`],
                    ['ABSENT', `Vắng (${data.stats.absentCount})`],
                    ['EXCUSED', `Có phép (${data.stats.excusedCount})`],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className={`button button-small ${statusFilter === val ? 'button-primary' : 'button-secondary'}`}
                    onClick={() => setStatusFilter(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Roster Table */}
            <div className="admin-table-wrap" style={{ maxHeight: '420px', overflowY: 'auto' }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Học sinh</th>
                    <th>Google Meet</th>
                    <th>Thời lượng học</th>
                    <th>Trạng thái</th>
                    <th>Điều chỉnh</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((item) => {
                    const meta = STATUS_META[item.status];
                    return (
                      <tr key={item.userId}>
                        <td>
                          <strong>{item.fullName}</strong>
                          <div className="admin-sub">
                            {item.username}
                            {item.className ? ` · ${item.className}` : ''}
                          </div>
                        </td>
                        <td>
                          {item.meetDisplayName ? (
                            <>
                              <div>{item.meetDisplayName}</div>
                              <div className="admin-sub">
                                {formatClock(item.firstJoinedAt)} – {formatClock(item.lastLeftAt)} (
                                {item.joinCount} lượt)
                              </div>
                            </>
                          ) : (
                            <span className="admin-sub">Chưa ghi nhận</span>
                          )}
                        </td>
                        <td>
                          <strong>{formatDuration(item.durationSeconds)}</strong>
                          {item.durationSeconds > 0 && item.durationSeconds < minMins * 60 && (
                            <div className="admin-sub">
                              Thiếu {Math.ceil((minMins * 60 - item.durationSeconds) / 60)} phút
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <span className={`admin-tag ${meta.tagClass}`}>{meta.label}</span>
                            {item.source === 'MANUAL' && (
                              <span className="admin-tag admin-tag-muted">Thủ công</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="admin-actions-inline">
                            <button
                              type="button"
                              className={`button button-small ${item.status === 'PRESENT' ? 'button-primary' : 'button-secondary'}`}
                              disabled={busy || item.status === 'PRESENT'}
                              onClick={() =>
                                void handleManualStatus(item.userId, 'PRESENT', item.fullName)
                              }
                            >
                              <CheckCircle2 size={13} aria-hidden="true" /> Có mặt
                            </button>
                            <button
                              type="button"
                              className={`button button-small ${item.status === 'EXCUSED' ? 'button-primary' : 'button-secondary'}`}
                              disabled={busy || item.status === 'EXCUSED'}
                              onClick={() =>
                                void handleManualStatus(item.userId, 'EXCUSED', item.fullName)
                              }
                            >
                              Có phép
                            </button>
                            <button
                              type="button"
                              className={`button button-small ${item.status === 'ABSENT' ? 'button-primary' : 'button-secondary'}`}
                              disabled={busy || item.status === 'ABSENT'}
                              onClick={() =>
                                void handleManualStatus(item.userId, 'ABSENT', item.fullName)
                              }
                            >
                              Vắng
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!filteredItems.length && (
                    <tr>
                      <td colSpan={5} className="admin-table-empty">
                        <ClipboardCheck size={18} aria-hidden="true" /> Không có học sinh phù hợp bộ
                        lọc.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
