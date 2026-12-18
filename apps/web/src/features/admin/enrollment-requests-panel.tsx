'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CheckCircle2, Trash2, Upload, X, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';
import { Dialog } from '@/components/ui/dialog';

type EnrollmentRequestRow = {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  note: string;
  createdAt: string;
  reviewedAt: string | null;
  onlineClass: { id: string; title: string; subjectName: string };
  student: {
    id: string;
    username: string;
    fullName: string;
    className: string;
    grade: number | null;
    phone?: string;
    passwordChanged: boolean;
    googleLinked: boolean;
    googleEmail: string | null;
  };
};

type RosterResponse = {
  total: number;
  claimedCount: number;
  unclaimedCount: number;
  page?: number;
  pageSize?: number;
  items: Array<{
    id: string;
    fullName: string;
    className: string;
    grade: number | null;
    claimed: boolean;
    createdAt: string;
  }>;
};

type GoogleSyncSummary = {
  attempted: boolean;
  googleConnected: boolean;
  eligibleEmails: string[];
  skippedUnlinkedUserIds: string[];
  driveVideosTotal: number;
  driveVideosGranted: number;
  driveVideosFailed: number;
  drivePermissionsRevoked?: number;
  driveRevokeFailed?: number;
  meetSessionsTotal: number;
  meetSessionsSynced: number;
  meetSessionsFailed: number;
  warnings: string[];
};

function formatGoogleSyncSuffix(sync?: GoogleSyncSummary): string {
  if (!sync) return '';
  if (!sync.attempted && sync.warnings.length > 0) {
    return ` Lưu ý: ${sync.warnings[0]}`;
  }
  if (!sync.googleConnected) {
    return sync.warnings.length > 0
      ? ` Lưu ý: ${sync.warnings[0]}`
      : ' (Hệ thống chưa kết nối Google Drive/Calendar quản trị).';
  }
  const parts: string[] = [];
  if (sync.driveVideosTotal > 0) {
    parts.push(`cấp quyền xem ${sync.driveVideosGranted}/${sync.driveVideosTotal} video Drive`);
  }
  if ((sync.drivePermissionsRevoked ?? 0) > 0) {
    parts.push(`thu hồi ngay ${sync.drivePermissionsRevoked} quyền ngoài lớp`);
  }
  if (sync.meetSessionsTotal > 0) {
    parts.push(`đồng bộ ${sync.meetSessionsSynced}/${sync.meetSessionsTotal} buổi Google Meet`);
  }
  const emailHint =
    sync.eligibleEmails.length === 1
      ? ` cho ${sync.eligibleEmails[0]}`
      : sync.eligibleEmails.length > 1
        ? ` cho ${sync.eligibleEmails.length} email Google đã xác minh`
        : '';
  const summary =
    parts.length > 0
      ? ` Đã tự động ${parts.join(' và ')}${emailHint}.`
      : ` Tài khoản Google${emailHint} đã sẵn sàng nhận quyền video bài giảng và Google Meet mới của lớp.`;
  const warningText = sync.warnings.length > 0 ? ` Cảnh báo: ${sync.warnings.join(' ')}` : '';
  return `${summary}${warningText}`;
}

type RejectTarget =
  { mode: 'SINGLE'; id: string; studentName: string } | { mode: 'BULK'; ids: string[] };

const HEADER_TOKENS = new Set([
  'stt',
  'tt',
  'no',
  'ho ten',
  'ho va ten',
  'ten',
  'ten hoc sinh',
  'hoc sinh',
  'fullname',
  'full name',
  'name',
  'lop',
  'ten lop',
  'class',
  'classname',
  'class name',
]);

function normalizeHeaderCheck(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripQuotes(cell: string): string {
  return cell
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}

function parseRosterText(raw: string): {
  valid: Array<{ fullName: string; className: string }>;
  skipped: number;
} {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const valid: Array<{ fullName: string; className: string }> = [];
  let skipped = 0;

  for (const line of lines) {
    const rawParts = line.includes('\t') ? line.split('\t') : line.split(/[,;|]+/);
    let parts = rawParts.map(stripQuotes).filter(Boolean);

    if (parts.length < 2) {
      skipped++;
      continue;
    }

    // Auto-skip header rows (e.g. "STT | Họ tên | Lớp", "Họ và tên, Lớp")
    const p0Norm = normalizeHeaderCheck(parts[0]!);
    const p1Norm = normalizeHeaderCheck(parts[1]!);
    const p2Norm = parts[2] ? normalizeHeaderCheck(parts[2]) : '';
    if (
      HEADER_TOKENS.has(p0Norm) ||
      (HEADER_TOKENS.has(p1Norm) && (!p2Norm || HEADER_TOKENS.has(p2Norm)))
    ) {
      skipped++;
      continue;
    }

    // Auto-detect and skip leading numeric STT column (e.g. "1\tNguyễn Văn A\t12A1")
    if (parts.length >= 3 && /^\d+\.?$/.test(parts[0]!)) {
      parts = parts.slice(1);
    }

    const fullName = parts[0] ?? '';
    const className = parts[1] ?? '';
    if (fullName.length < 2 || className.length < 2) {
      skipped++;
      continue;
    }
    valid.push({ fullName, className });
  }

  return { valid, skipped };
}

export function EnrollmentRequestsPanel({
  isSuperAdmin,
  onChanged,
}: {
  isSuperAdmin: boolean;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>(
    'PENDING',
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [rejectTarget, setRejectTarget] = useState<RejectTarget | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectError, setRejectError] = useState('');

  // Roster state (ADMIN only)
  const [rosterText, setRosterText] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [debouncedRosterSearch, setDebouncedRosterSearch] = useState('');
  const [rosterPage, setRosterPage] = useState(1);

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedRosterSearch(rosterSearch.trim());
      setRosterPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [rosterSearch]);

  const reqQuery = useQuery({
    queryKey: ['admin-enrollment-requests', statusFilter],
    queryFn: () =>
      api<{ pendingCount: number; items: EnrollmentRequestRow[] }>(
        `/admin/enrollment-requests?status=${statusFilter}`,
      ),
    refetchInterval: 30_000,
  });

  const rosterQuery = useQuery({
    queryKey: ['admin-roster', debouncedRosterSearch, rosterPage],
    queryFn: () => {
      const sp = new URLSearchParams({ page: String(rosterPage), pageSize: '20' });
      if (debouncedRosterSearch) sp.set('q', debouncedRosterSearch);
      return api<RosterResponse>(`/admin/roster?${sp.toString()}`);
    },
    enabled: isSuperAdmin,
  });

  const items = reqQuery.data?.items ?? [];
  const pendingCount = reqQuery.data?.pendingCount ?? 0;
  const pendingIdsOnPage = useMemo(
    () => items.filter((r) => r.status === 'PENDING').map((r) => r.id),
    [items],
  );
  const selectedPendingIds = useMemo(
    () => selectedIds.filter((id) => pendingIdsOnPage.includes(id)),
    [selectedIds, pendingIdsOnPage],
  );
  const allPendingSelected =
    pendingIdsOnPage.length > 0 && selectedPendingIds.length === pendingIdsOnPage.length;

  const parsedPreview = useMemo(() => parseRosterText(rosterText), [rosterText]);

  const rosterTotalPages = Math.max(1, Math.ceil((rosterQuery.data?.total ?? 0) / 20));
  useEffect(() => {
    if (rosterQuery.data && rosterPage > rosterTotalPages) {
      setRosterPage(rosterTotalPages);
    }
  }, [rosterQuery.data, rosterPage, rosterTotalPages]);

  function invalidateAfterReview() {
    void queryClient.invalidateQueries({ queryKey: ['admin-enrollment-requests'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-enrollment-badge'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    onChanged();
  }

  async function handleApproveSingle(id: string, studentName: string) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{
        id: string;
        status: string;
        googleSync?: GoogleSyncSummary;
      }>(`/admin/enrollment-requests/${id}/approve`, {
        method: 'POST',
        body: '{}',
      });
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      setNotice({
        type: 'success',
        text: `Đã duyệt học sinh "${studentName}" vào lớp học.${formatGoogleSyncSuffix(res.googleSync)}`,
      });
      invalidateAfterReview();
    } catch (e) {
      setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Thao tác thất bại.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkApprove() {
    if (!selectedPendingIds.length) return;
    if (
      !window.confirm(
        `Duyệt ${selectedPendingIds.length} yêu cầu tham gia lớp học đã chọn (chỉ duyệt học sinh đã liên kết Google và tự động cấp quyền video Drive/Meet)?`,
      )
    ) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{
        processed: number;
        skipped: number;
        failed?: Array<{ id: string; reason: string }>;
        googleSync?: GoogleSyncSummary;
      }>('/admin/enrollment-requests/bulk-review', {
        method: 'POST',
        body: JSON.stringify({
          ids: selectedPendingIds,
          action: 'APPROVE',
        }),
      });
      setSelectedIds([]);
      const firstFail = res.failed?.[0]?.reason;
      const skippedText =
        res.skipped > 0
          ? ` (bỏ qua ${res.skipped} yêu cầu${firstFail ? `: ${firstFail}` : ''})`
          : '';
      setNotice({
        type: res.processed > 0 ? 'success' : 'error',
        text: `Đã duyệt ${res.processed} yêu cầu vào lớp${skippedText}.${res.processed > 0 ? formatGoogleSyncSuffix(res.googleSync) : ''}`,
      });
      invalidateAfterReview();
    } catch (e) {
      setNotice({
        type: 'error',
        text: e instanceof Error ? e.message : 'Duyệt hàng loạt thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmReject() {
    if (!rejectTarget) return;
    const trimmedNote = rejectNote.trim();
    setBusy(true);
    setNotice(null);
    setRejectError('');
    try {
      if (rejectTarget.mode === 'SINGLE') {
        await api(`/admin/enrollment-requests/${rejectTarget.id}/reject`, {
          method: 'POST',
          body: JSON.stringify(trimmedNote ? { note: trimmedNote } : {}),
        });
        setSelectedIds((prev) => prev.filter((x) => x !== rejectTarget.id));
        setNotice({
          type: 'success',
          text: `Đã từ chối yêu cầu của học sinh "${rejectTarget.studentName}".`,
        });
      } else {
        const res = await api<{ processed: number; skipped: number }>(
          '/admin/enrollment-requests/bulk-review',
          {
            method: 'POST',
            body: JSON.stringify({
              ids: rejectTarget.ids,
              action: 'REJECT',
              ...(trimmedNote ? { note: trimmedNote } : {}),
            }),
          },
        );
        setSelectedIds([]);
        setNotice({
          type: 'success',
          text: `Đã từ chối ${res.processed} yêu cầu${res.skipped > 0 ? ` (bỏ qua ${res.skipped} yêu cầu)` : ''}.`,
        });
      }
      setRejectTarget(null);
      setRejectNote('');
      setRejectError('');
      invalidateAfterReview();
    } catch (e) {
      setRejectError(e instanceof Error ? e.message : 'Từ chối yêu cầu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleImportRoster() {
    const { valid } = parseRosterText(rosterText);
    if (!valid.length) {
      setNotice({
        type: 'error',
        text: 'Mỗi dòng cần có dạng: Họ và tên, Lớp (VD: Nguyễn Văn A, 12A1 hoặc dán trực tiếp từ Excel).',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ added: number; skipped: number }>('/admin/roster/bulk', {
        method: 'POST',
        body: JSON.stringify({ items: valid }),
      });
      setNotice({
        type: 'success',
        text: `Đã thêm ${res.added} học sinh vào danh sách tra cứu (bỏ qua ${res.skipped} dòng trùng/không hợp lệ).`,
      });
      setRosterText('');
      void queryClient.invalidateQueries({ queryKey: ['admin-roster'] });
    } catch (e) {
      setNotice({
        type: 'error',
        text: e instanceof Error ? e.message : 'Nhập danh sách thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRosterRow(id: string, fullName: string, className: string) {
    if (!window.confirm(`Xóa học sinh "${fullName}" (${className}) khỏi danh sách tra cứu?`)) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/roster/${id}`, { method: 'DELETE' });
      setNotice({
        type: 'success',
        text: `Đã xóa "${fullName}" khỏi danh sách tra cứu.`,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-roster'] });
    } catch (e) {
      setNotice({
        type: 'error',
        text: e instanceof Error ? e.message : 'Xóa bản ghi tra cứu thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-panel">
      <div className="admin-panel-head">
        <h2>
          Duyệt học sinh vào lớp{' '}
          {pendingCount > 0 && (
            <span className="admin-tag admin-tag-danger">{pendingCount} chờ duyệt</span>
          )}
        </h2>
        <div className="admin-seg-control" role="tablist" aria-label="Lọc yêu cầu vào lớp">
          {(
            [
              ['PENDING', `Chờ duyệt (${pendingCount})`],
              ['APPROVED', 'Đã duyệt'],
              ['REJECTED', 'Từ chối'],
              ['ALL', 'Tất cả'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={statusFilter === val}
              onClick={() => {
                setStatusFilter(val);
                setSelectedIds([]);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`admin-notice ${notice.type === 'error' ? 'admin-notice-error' : 'admin-notice-success'}`}
        >
          {notice.text}
        </div>
      )}

      {selectedPendingIds.length > 0 && (
        <div className="admin-inline-bar" style={{ marginBottom: '12px' }}>
          <span>
            Đã chọn <strong>{selectedPendingIds.length}</strong> yêu cầu chờ duyệt
          </span>
          <div className="admin-actions-inline">
            <button
              type="button"
              className="button button-primary button-small"
              disabled={busy}
              onClick={() => void handleBulkApprove()}
            >
              <CheckCircle2 size={14} aria-hidden="true" /> Duyệt đã chọn
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => {
                setRejectNote('');
                setRejectError('');
                setRejectTarget({ mode: 'BULK', ids: selectedPendingIds });
              }}
            >
              <XCircle size={14} aria-hidden="true" /> Từ chối đã chọn
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => setSelectedIds([])}
            >
              Bỏ chọn
            </button>
          </div>
        </div>
      )}

      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th style={{ width: '36px' }}>
                <input
                  type="checkbox"
                  aria-label="Chọn tất cả yêu cầu chờ duyệt"
                  disabled={busy || pendingIdsOnPage.length === 0}
                  checked={allPendingSelected}
                  onChange={(e) => {
                    setSelectedIds(e.target.checked ? pendingIdsOnPage : []);
                  }}
                />
              </th>
              <th>Học sinh</th>
              <th>Lớp học đăng ký</th>
              <th>Trạng thái xác thực</th>
              <th>Thời gian</th>
              <th className="admin-cell-actions">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {reqQuery.isPending && (
              <tr>
                <td colSpan={6} className="admin-table-empty">
                  Đang tải danh sách chờ duyệt...
                </td>
              </tr>
            )}
            {reqQuery.error && (
              <tr>
                <td colSpan={6} className="admin-table-empty">
                  {reqQuery.error instanceof Error
                    ? reqQuery.error.message
                    : 'Không tải được danh sách yêu cầu vào lớp.'}{' '}
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => void reqQuery.refetch()}
                  >
                    Thử lại
                  </button>
                </td>
              </tr>
            )}
            {items.map((r) => {
              const isPending = r.status === 'PENDING';
              const isChecked = isPending && selectedPendingIds.includes(r.id);
              return (
                <tr key={r.id}>
                  <td>
                    {isPending ? (
                      <input
                        type="checkbox"
                        aria-label={`Chọn yêu cầu của ${r.student.fullName}`}
                        disabled={busy}
                        checked={isChecked}
                        onChange={(e) => {
                          setSelectedIds((prev) =>
                            e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                          );
                        }}
                      />
                    ) : null}
                  </td>
                  <td>
                    <strong>{r.student.fullName}</strong>
                    <span className="admin-subtext">
                      {r.student.username}
                      {r.student.className ? ` · Lớp ${r.student.className}` : ''}
                      {r.student.phone ? ` · SĐT ${r.student.phone}` : ''}
                    </span>
                  </td>
                  <td>
                    <div>{r.onlineClass.title}</div>
                    {r.note && <span className="admin-subtext">Ghi chú: {r.note}</span>}
                  </td>
                  <td>
                    <div className="admin-tag-row">
                      <span
                        className={`admin-tag ${r.student.passwordChanged ? 'admin-tag-success' : 'admin-tag-warning'}`}
                      >
                        {r.student.passwordChanged ? 'Đã đặt MK' : 'Chưa đặt MK'}
                      </span>
                      <span
                        className={`admin-tag ${r.student.googleLinked ? 'admin-tag-success' : 'admin-tag-muted'}`}
                      >
                        {r.student.googleLinked
                          ? `Google: ${r.student.googleEmail ?? 'Đã liên kết'}`
                          : 'Chưa liên kết Google'}
                      </span>
                    </div>
                  </td>
                  <td className="admin-cell-nowrap">
                    <div>{formatDateTimeShort(r.createdAt)}</div>
                    {r.reviewedAt && (
                      <span className="admin-subtext">
                        Xử lý: {formatDateTimeShort(r.reviewedAt)}
                      </span>
                    )}
                  </td>
                  <td className="admin-cell-actions">
                    <div className="admin-actions-inline">
                      {isPending ? (
                        <>
                          <button
                            type="button"
                            className="button button-primary button-small"
                            disabled={busy || !r.student.googleLinked}
                            title={
                              r.student.googleLinked
                                ? 'Phê duyệt vào lớp, tự động cấp quyền xem toàn bộ video Drive và Google Meet cho tài khoản Google đã liên kết'
                                : 'Học sinh cần liên kết Google trước khi được phê duyệt và cấp quyền video/Meet'
                            }
                            onClick={() => void handleApproveSingle(r.id, r.student.fullName)}
                          >
                            <CheckCircle2 size={14} aria-hidden="true" />{' '}
                            {r.student.googleLinked ? 'Duyệt vào lớp' : 'Chờ liên kết Google'}
                          </button>
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={busy}
                            onClick={() => {
                              setRejectNote('');
                              setRejectError('');
                              setRejectTarget({
                                mode: 'SINGLE',
                                id: r.id,
                                studentName: r.student.fullName,
                              });
                            }}
                          >
                            <XCircle size={14} aria-hidden="true" /> Từ chối
                          </button>
                        </>
                      ) : (
                        <span
                          className={`admin-tag ${
                            r.status === 'APPROVED' ? 'admin-tag-success' : 'admin-tag-danger'
                          }`}
                        >
                          {r.status === 'APPROVED' ? 'Đã duyệt' : 'Đã từ chối'}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!reqQuery.isPending && !reqQuery.error && items.length === 0 && (
              <tr>
                <td colSpan={6} className="admin-table-empty">
                  Hiện không có yêu cầu duyệt vào lớp nào.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {isSuperAdmin && (
        <details className="admin-disclosure" style={{ marginTop: '14px', marginBottom: 0 }}>
          <summary>
            <span>
              Danh sách tra cứu học sinh (chỉ lưu Tên, Lớp) —{' '}
              {rosterQuery.error
                ? 'Lỗi tải danh sách'
                : rosterQuery.data
                  ? `${rosterQuery.data.total} học sinh (${rosterQuery.data.claimedCount} đã đăng ký, ${rosterQuery.data.unclaimedCount} chưa đăng ký)`
                  : 'Đang tải...'}
            </span>
          </summary>
          <div className="admin-disclosure-body" style={{ display: 'grid', gap: '14px' }}>
            <div style={{ display: 'grid', gap: '8px' }}>
              <p className="admin-sub" style={{ margin: 0 }}>
                Dán danh sách học sinh từ Excel (2 cột: <strong>Họ và tên</strong>,{' '}
                <strong>Lớp</strong>, hoặc 3 cột có <strong>STT</strong> ở đầu — tự bỏ qua dòng tiêu
                đề). Hệ thống chỉ lưu Tên &amp; Lớp để học sinh tự đăng ký trên trang{' '}
                <code>/dang-ky</code>.
              </p>
              <textarea
                className="admin-textarea"
                rows={4}
                aria-label="Danh sách học sinh dán từ Excel để nhập tra cứu"
                placeholder={'STT\tHọ và tên\tLớp\n1\tNguyễn Văn A\t12A1\nTrần Thị B, 12C4'}
                value={rosterText}
                onChange={(e) => setRosterText(e.target.value)}
              />
              <div className="admin-actions-inline" style={{ justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={busy || parsedPreview.valid.length === 0}
                  onClick={() => void handleImportRoster()}
                >
                  <Upload size={14} aria-hidden="true" /> Lưu vào danh sách tra cứu
                </button>
                {rosterText.trim() && (
                  <span className="admin-sub">
                    Nhận diện <strong>{parsedPreview.valid.length}</strong> học sinh hợp lệ
                    {parsedPreview.skipped > 0
                      ? ` (bỏ qua ${parsedPreview.skipped} dòng tiêu đề/không hợp lệ)`
                      : ''}
                  </span>
                )}
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '12px' }}>
              <div className="admin-toolbar">
                <input
                  className="admin-input"
                  style={{ maxWidth: '280px' }}
                  aria-label="Tìm tên hoặc lớp trong danh sách tra cứu"
                  placeholder="Tìm tên hoặc lớp trong danh sách tra cứu..."
                  value={rosterSearch}
                  onChange={(e) => setRosterSearch(e.target.value)}
                />
                {rosterQuery.data && (
                  <span className="admin-sub">
                    Hiển thị {rosterQuery.data.items.length} / {rosterQuery.data.total} bản ghi
                  </span>
                )}
              </div>

              {rosterQuery.error ? (
                <div role="alert" className="admin-notice admin-notice-error">
                  {rosterQuery.error instanceof Error
                    ? rosterQuery.error.message
                    : 'Không tải được danh sách tra cứu học sinh.'}{' '}
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    style={{ marginLeft: '8px' }}
                    onClick={() => void rosterQuery.refetch()}
                  >
                    Thử lại
                  </button>
                </div>
              ) : (
                <>
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Họ và tên</th>
                          <th>Lớp / Khối</th>
                          <th>Trạng thái</th>
                          <th>Ngày thêm</th>
                          <th className="admin-cell-actions">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rosterQuery.isPending && (
                          <tr>
                            <td colSpan={5} className="admin-table-empty">
                              Đang tải danh sách tra cứu...
                            </td>
                          </tr>
                        )}
                        {(rosterQuery.data?.items ?? []).map((item) => (
                          <tr key={item.id}>
                            <td>
                              <strong>{item.fullName}</strong>
                            </td>
                            <td>
                              {item.className}
                              {item.grade ? ` · Khối ${item.grade}` : ''}
                            </td>
                            <td>
                              <span
                                className={`admin-tag ${
                                  item.claimed ? 'admin-tag-success' : 'admin-tag-muted'
                                }`}
                              >
                                {item.claimed ? 'Đã đăng ký' : 'Chưa đăng ký'}
                              </span>
                            </td>
                            <td className="admin-cell-nowrap">
                              {formatDateTimeShort(item.createdAt)}
                            </td>
                            <td className="admin-cell-actions">
                              {!item.claimed ? (
                                <button
                                  type="button"
                                  className="icon-button"
                                  disabled={busy}
                                  aria-label={`Xóa ${item.fullName}`}
                                  title="Xóa bản ghi chưa đăng ký"
                                  onClick={() =>
                                    void handleDeleteRosterRow(
                                      item.id,
                                      item.fullName,
                                      item.className,
                                    )
                                  }
                                >
                                  <Trash2 size={15} aria-hidden="true" />
                                </button>
                              ) : (
                                <span className="admin-sub">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                        {!rosterQuery.isPending &&
                          !rosterQuery.error &&
                          !(rosterQuery.data?.items ?? []).length && (
                            <tr>
                              <td colSpan={5} className="admin-table-empty">
                                Không có bản ghi phù hợp trong danh sách tra cứu.
                              </td>
                            </tr>
                          )}
                      </tbody>
                    </table>
                  </div>

                  {rosterTotalPages > 1 && (
                    <nav className="pagination" aria-label="Phân trang danh sách tra cứu học sinh">
                      <button
                        type="button"
                        disabled={rosterPage <= 1}
                        onClick={() => setRosterPage((p) => p - 1)}
                        aria-label="Trang trước"
                      >
                        <ArrowLeft size={16} />
                      </button>
                      <span>
                        Trang {rosterPage} / {rosterTotalPages}
                      </span>
                      <button
                        type="button"
                        disabled={rosterPage >= rosterTotalPages}
                        onClick={() => setRosterPage((p) => p + 1)}
                        aria-label="Trang sau"
                      >
                        <ArrowRight size={16} />
                      </button>
                    </nav>
                  )}
                </>
              )}
            </div>
          </div>
        </details>
      )}

      <Dialog
        open={Boolean(rejectTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setRejectTarget(null);
            setRejectNote('');
            setRejectError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận từ chối yêu cầu vào lớp"
      >
        <div className="admin-modal-head">
          <div>
            <h2>
              {rejectTarget?.mode === 'BULK'
                ? `Từ chối ${rejectTarget.ids.length} yêu cầu đã chọn`
                : `Từ chối yêu cầu của "${rejectTarget?.studentName ?? ''}"`}
            </h2>
            <div className="admin-sub">
              Học sinh sẽ nhận được thông báo kèm lý do từ chối (nếu có).
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => {
              setRejectTarget(null);
              setRejectNote('');
              setRejectError('');
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleConfirmReject();
          }}
          style={{ display: 'grid', gap: '12px' }}
        >
          {rejectError && (
            <div role="alert" className="admin-notice admin-notice-error">
              {rejectError}
            </div>
          )}
          <div className="admin-field">
            <label htmlFor="reject-enrollment-note">Lý do từ chối (tùy chọn)</label>
            <textarea
              id="reject-enrollment-note"
              className="admin-textarea admin-textarea-sm"
              maxLength={400}
              disabled={busy}
              placeholder="VD: Không đúng lớp học đăng ký, vui lòng chọn đúng lớp..."
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
            />
          </div>
          <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => {
                setRejectTarget(null);
                setRejectNote('');
                setRejectError('');
              }}
            >
              Hủy
            </button>
            <button type="submit" className="button button-primary button-small" disabled={busy}>
              <XCircle size={14} aria-hidden="true" /> {busy ? 'Đang xử lý...' : 'Xác nhận từ chối'}
            </button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
