'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { formatExamCode } from '../../../../../packages/exam-config/src/index';

type AdminExamTypeRow = {
  code: string;
  slug: string;
  name: string;
  fullName: string;
  status: 'ACTIVE' | 'DISABLED' | string;
  publishedExamCount?: number;
  activeContestCount?: number;
};

export function ExamSettingsPanel() {
  const queryClient = useQueryClient();
  const [busyCode, setBusyCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const query = useQuery({
    queryKey: ['admin-exam-types'],
    queryFn: () => api<{ items: AdminExamTypeRow[] }>('/admin/exam-types'),
  });

  async function toggleStatus(item: AdminExamTypeRow) {
    const nextStatus = item.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    if (nextStatus === 'DISABLED') {
      const activeContests = item.activeContestCount ?? 0;
      const publishedExams = item.publishedExamCount ?? 0;
      const confirmMsg =
        activeContests > 0
          ? `Cảnh báo: Loại kỳ thi ${item.name} hiện có ${activeContests} kỳ thi đang/sắp diễn ra và ${publishedExams} đề công khai. Tắt hiển thị sẽ ẩn toàn bộ kỳ thi và đề thuộc loại này khỏi học sinh. Bạn có chắc chắn muốn tắt?`
          : publishedExams > 0
            ? `Loại kỳ thi ${item.name} đang có ${publishedExams} đề thi công khai. Tắt hiển thị trên toàn hệ thống?`
            : `Tắt hiển thị loại kỳ thi ${item.name} trên toàn hệ thống?`;
      if (!window.confirm(confirmMsg)) {
        return;
      }
    }
    setBusyCode(item.code);
    setNotice(null);
    try {
      await api(`/admin/exam-types/${item.code}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice({
        kind: 'success',
        text: `Đã ${nextStatus === 'ACTIVE' ? 'bật hiển thị' : 'tắt hiển thị'} kỳ thi ${item.name}.`,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-exam-types'] });
      void queryClient.invalidateQueries({ queryKey: ['active-exam-types'] });
      void queryClient.invalidateQueries({ queryKey: ['exams'] });
      void queryClient.invalidateQueries({ queryKey: ['public-contests'] });
      void queryClient.invalidateQueries({ queryKey: ['sectioned-catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-exams'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-contests'] });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái kỳ thi thất bại.',
      });
    } finally {
      setBusyCode(null);
    }
  }

  return (
    <div className="admin-section">
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
        >
          {notice.text}
        </div>
      )}
      <section className="admin-card">
        <p className="admin-sub" style={{ margin: '0 0 12px' }}>
          Loại kỳ thi đang tắt sẽ ẩn khỏi danh mục và phòng thi của học sinh.
        </p>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Mã kỳ thi</th>
                <th>Tên kỳ thi</th>
                <th>Đang sử dụng</th>
                <th>Trạng thái</th>
                <th className="admin-cell-actions">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {query.isPending && (
                <tr>
                  <td colSpan={5} className="admin-table-empty">
                    Đang tải cấu hình kỳ thi...
                  </td>
                </tr>
              )}
              {query.error && (
                <tr>
                  <td colSpan={5} className="admin-table-empty">
                    Không tải được cấu hình kỳ thi.{' '}
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void query.refetch()}
                    >
                      Thử lại
                    </button>
                  </td>
                </tr>
              )}
              {query.data?.items.map((item) => {
                const active = item.status === 'ACTIVE';
                const publishedExams = item.publishedExamCount ?? 0;
                const activeContests = item.activeContestCount ?? 0;
                return (
                  <tr key={item.code}>
                    <td>
                      <strong>{formatExamCode(item.code)}</strong>
                    </td>
                    <td>
                      <strong>{item.name}</strong>
                      <div className="admin-sub">{item.fullName}</div>
                    </td>
                    <td>
                      <div className="admin-tag-row">
                        <span className="admin-tag admin-tag-muted">
                          {publishedExams} đề công khai
                        </span>
                        <span
                          className={`admin-tag ${activeContests > 0 ? 'admin-tag-warning' : 'admin-tag-muted'}`}
                        >
                          {activeContests} kỳ thi đang mở
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className={`admin-tag ${active ? 'admin-tag-success' : 'admin-tag-muted'}`}>
                        {active ? 'Đang bật' : 'Đang tắt'}
                      </span>
                    </td>
                    <td className="admin-cell-actions">
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={Boolean(busyCode)}
                        onClick={() => void toggleStatus(item)}
                      >
                        {busyCode === item.code
                          ? 'Đang cập nhật...'
                          : active
                            ? 'Tắt'
                            : 'Bật'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!query.isPending && !query.error && !query.data?.items.length && (
                <tr>
                  <td colSpan={5} className="admin-table-empty">
                    Chưa có cấu hình loại kỳ thi nào.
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
