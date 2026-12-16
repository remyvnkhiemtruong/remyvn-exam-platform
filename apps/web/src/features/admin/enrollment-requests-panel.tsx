'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Upload, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';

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
    passwordChanged: boolean;
    googleLinked: boolean;
    googleEmail: string | null;
  };
};

type RosterResponse = {
  total: number;
  claimedCount: number;
  unclaimedCount: number;
  items: Array<{
    id: string;
    fullName: string;
    className: string;
    grade: number | null;
    claimed: boolean;
    createdAt: string;
  }>;
};

export function EnrollmentRequestsPanel({
  isSuperAdmin,
  onChanged,
}: {
  isSuperAdmin: boolean;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const [rosterText, setRosterText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const reqQuery = useQuery({
    queryKey: ['admin-enrollment-requests', statusFilter],
    queryFn: () =>
      api<{ pendingCount: number; items: EnrollmentRequestRow[] }>(
        `/admin/enrollment-requests?status=${statusFilter}`,
      ),
    refetchInterval: 30_000,
  });

  const rosterQuery = useQuery({
    queryKey: ['admin-roster'],
    queryFn: () => api<RosterResponse>('/admin/roster?page=1&pageSize=10'),
    enabled: isSuperAdmin,
  });

  async function handleReview(id: string, decision: 'approve' | 'reject', studentName: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/enrollment-requests/${id}/${decision}`, {
        method: 'POST',
        body: '{}',
      });
      setNotice({
        type: 'success',
        text:
          decision === 'approve'
            ? `Đã duyệt học sinh "${studentName}" vào lớp học.`
            : `Đã từ chối yêu cầu của học sinh "${studentName}".`,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-enrollment-requests'] });
      onChanged();
    } catch (e) {
      setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Thao tác thất bại.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleImportRoster() {
    const lines = rosterText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed: Array<{ fullName: string; className: string }> = [];
    for (const line of lines) {
      const parts = line.split(/[\t,|;]+/).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        parsed.push({ fullName: parts[0]!, className: parts[1]! });
      }
    }
    if (!parsed.length) {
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
        body: JSON.stringify({ items: parsed }),
      });
      setNotice({
        type: 'success',
        text: `Đã thêm ${res.added} học sinh vào danh sách tra cứu (bỏ qua ${res.skipped} dòng trùng/không hợp lệ).`,
      });
      setRosterText('');
      void queryClient.invalidateQueries({ queryKey: ['admin-roster'] });
    } catch (e) {
      setNotice({ type: 'error', text: e instanceof Error ? e.message : 'Nhập danh sách thất bại.' });
    } finally {
      setBusy(false);
    }
  }

  const items = reqQuery.data?.items ?? [];
  const pendingCount = reqQuery.data?.pendingCount ?? 0;

  return (
    <section className="admin-panel">
      <div className="admin-panel-head">
        <h2>
          Duyệt học sinh vào lớp{' '}
          {pendingCount > 0 && <span className="admin-tag admin-tag-danger">{pendingCount} chờ duyệt</span>}
        </h2>
        <div className="admin-seg-control" role="tablist" aria-label="Lọc yêu cầu vào lớp">
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'PENDING'}
            onClick={() => setStatusFilter('PENDING')}
          >
            Chờ duyệt ({pendingCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'APPROVED'}
            onClick={() => setStatusFilter('APPROVED')}
          >
            Đã duyệt
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'REJECTED'}
            onClick={() => setStatusFilter('REJECTED')}
          >
            Từ chối
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === 'ALL'}
            onClick={() => setStatusFilter('ALL')}
          >
            Tất cả
          </button>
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

      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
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
                <td colSpan={5} className="admin-table-empty">
                  Đang tải danh sách chờ duyệt...
                </td>
              </tr>
            )}
            {items.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong>{r.student.fullName}</strong>
                  <span className="admin-subtext">
                    {r.student.username}
                    {r.student.className ? ` · Lớp ${r.student.className}` : ''}
                  </span>
                </td>
                <td>{r.onlineClass.title}</td>
                <td>
                  <div className="admin-tag-row">
                    <span
                      className={`admin-tag ${r.student.passwordChanged ? 'admin-tag-success' : 'admin-tag-warning'}`}
                    >
                      {r.student.passwordChanged ? 'Đã đổi MK' : 'Chưa đổi MK'}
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
                <td className="admin-cell-nowrap">{formatDateTimeShort(r.createdAt)}</td>
                <td className="admin-cell-actions">
                  <div className="admin-actions-inline">
                    {r.status === 'PENDING' ? (
                      <>
                        <button
                          type="button"
                          className="button button-primary button-small"
                          disabled={busy}
                          onClick={() => void handleReview(r.id, 'approve', r.student.fullName)}
                        >
                          <CheckCircle2 size={14} aria-hidden="true" /> Duyệt vào lớp
                        </button>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => void handleReview(r.id, 'reject', r.student.fullName)}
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
            ))}
            {!reqQuery.isPending && items.length === 0 && (
              <tr>
                <td colSpan={5} className="admin-table-empty">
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
            Danh sách tra cứu học sinh (chỉ lưu Tên, Lớp) —{' '}
            {rosterQuery.data
              ? `${rosterQuery.data.total} học sinh (${rosterQuery.data.claimedCount} đã đăng ký, ${rosterQuery.data.unclaimedCount} chưa đăng ký)`
              : 'Đang tải...'}
          </summary>
          <div className="admin-disclosure-body" style={{ display: 'grid', gap: '10px' }}>
            <p className="admin-sub" style={{ margin: 0 }}>
              Dán danh sách học sinh từ Excel (2 cột: <strong>Họ và tên</strong>, <strong>Lớp</strong> — mỗi dòng 1 học sinh). Hệ thống chỉ lưu Tên &amp; Lớp để học sinh tự đăng ký trên trang <code>/dang-ky</code>.
            </p>
            <textarea
              className="admin-textarea"
              rows={5}
              placeholder={'Nguyễn Văn A\t12A1\nTrần Thị B, 12C4'}
              value={rosterText}
              onChange={(e) => setRosterText(e.target.value)}
            />
            <div>
              <button
                type="button"
                className="button button-primary button-small"
                disabled={busy || !rosterText.trim()}
                onClick={() => void handleImportRoster()}
              >
                <Upload size={14} aria-hidden="true" /> Lưu vào danh sách tra cứu
              </button>
            </div>
          </div>
        </details>
      )}
    </section>
  );
}
