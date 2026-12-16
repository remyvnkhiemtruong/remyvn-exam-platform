'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ClipboardCheck,
  Download,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';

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
  }, [open, classId, sessionId]);

  useEffect(() => {
    if (!open) return;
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
        style={{ maxWidth: '1000px', width: '96vw' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="admin-modal-head">
          <div>
            <h2>{data ? data.session.title : 'Đang tải bảng điểm danh...'}</h2>
            {data && (
              <div className="admin-sub">
                {classTitle} · {formatDateTimeShort(data.session.startsAt)} · Ngưỡng ≥ {minMins}{' '}
                phút
                {data.session.attendanceSyncedAt
                  ? ` · Đồng bộ ${formatDateTimeShort(data.session.attendanceSyncedAt)}`
                  : ' · Chưa đồng bộ Meet'}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={busy}
            aria-label="Đóng cửa sổ điểm danh"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Sync & Export Toolbar */}
        <div className="admin-inline-bar" style={{ marginBottom: '12px' }}>
          <div className="admin-actions-inline">
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '0.84rem',
                color: 'var(--muted)',
              }}
            >
              <span>Tối thiểu (phút)</span>
              <input
                type="number"
                min={1}
                max={240}
                className="admin-input"
                style={{ width: '72px', padding: '5px 8px' }}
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
              {busy ? 'Đang đồng bộ...' : 'Đồng bộ Meet'}
            </button>
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={!data || !data.items.length}
            onClick={handleExportCsv}
          >
            <Download size={14} aria-hidden="true" /> Xuất CSV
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
            <p className="admin-sub" style={{ margin: '0 0 12px' }}>
              Chuyên cần: <strong style={{ color: 'var(--text)' }}>{data.stats.attendanceRate}%</strong> (
              {data.stats.presentCount}/{data.stats.totalStudents} có mặt)
              {data.stats.unmatchedCount > 0
                ? ` · ${data.stats.unmatchedCount} người chưa khớp hồ sơ`
                : ''}
            </p>

            {/* Unmatched Google Meet participants */}
            {data.unmatched.length > 0 && (
              <div
                style={{
                  borderTop: '1px solid var(--border)',
                  borderBottom: '1px solid var(--border)',
                  padding: '12px 0',
                  marginBottom: '14px',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: '0.88rem', marginBottom: '4px' }}>
                  Chưa khớp hồ sơ ({data.unmatched.length})
                </div>
                <p className="admin-sub" style={{ margin: '0 0 10px' }}>
                  Chọn học sinh tương ứng để lưu ghép Google Meet cho các buổi sau.
                </p>
                <div style={{ display: 'grid', gap: '8px' }}>
                  {data.unmatched.map((un) => (
                    <div
                      key={un.id}
                      className="admin-actions-inline"
                      style={{ justifyContent: 'space-between' }}
                    >
                      <div>
                        <strong>{un.meetDisplayName}</strong>
                        <div className="admin-sub">
                          {formatDuration(un.durationSeconds)} · {formatClock(un.firstJoinedAt)}–
                          {formatClock(un.lastLeftAt)} ({un.joinCount} lượt)
                        </div>
                      </div>
                      <div className="admin-actions-inline">
                        <select
                          className="admin-select"
                          style={{ minWidth: '210px' }}
                          value={linkTargets[un.id] ?? ''}
                          onChange={(e) =>
                            setLinkTargets((prev) => ({ ...prev, [un.id]: e.target.value }))
                          }
                        >
                          <option value="">-- Chọn học sinh --</option>
                          {data.items.map((st) => (
                            <option key={st.userId} value={st.userId}>
                              {st.fullName} ({st.className || st.username})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy || !linkTargets[un.id]}
                          onClick={() => void handleLinkUnmatched(un)}
                        >
                          Ghép
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Filter subtabs + search */}
            <div className="admin-subtabs" role="tablist" aria-label="Lọc trạng thái điểm danh">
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
                  role="tab"
                  aria-selected={statusFilter === val}
                  className="admin-subtab"
                  onClick={() => setStatusFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div style={{ position: 'relative', maxWidth: '300px', marginBottom: '12px' }}>
              <Search
                size={14}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '10px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--muted)',
                }}
              />
              <input
                className="admin-input"
                style={{ paddingLeft: '30px' }}
                placeholder="Tìm tên, tài khoản, lớp..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {/* Roster Table */}
            <div className="admin-table-wrap" style={{ maxHeight: '400px', overflowY: 'auto' }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Học sinh</th>
                    <th>Google Meet</th>
                    <th>Thời lượng</th>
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
                                {formatClock(item.firstJoinedAt)}–{formatClock(item.lastLeftAt)} (
                                {item.joinCount} lượt)
                              </div>
                            </>
                          ) : (
                            <span className="admin-sub">—</span>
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
                          <span className={`admin-tag ${meta.tagClass}`}>{meta.label}</span>
                          {item.source === 'MANUAL' && (
                            <div className="admin-sub">Thủ công</div>
                          )}
                        </td>
                        <td>
                          <div className="admin-seg-control" role="group" aria-label={`Điểm danh ${item.fullName}`}>
                            {(
                              [
                                ['PRESENT', 'Có mặt'],
                                ['EXCUSED', 'Có phép'],
                                ['ABSENT', 'Vắng'],
                              ] as const
                            ).map(([st, lbl]) => (
                              <button
                                key={st}
                                type="button"
                                aria-pressed={item.status === st}
                                disabled={busy || item.status === st}
                                onClick={() => void handleManualStatus(item.userId, st, item.fullName)}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!filteredItems.length && (
                    <tr>
                      <td colSpan={5} className="admin-table-empty">
                        <ClipboardCheck size={16} aria-hidden="true" /> Không có học sinh phù hợp bộ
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
