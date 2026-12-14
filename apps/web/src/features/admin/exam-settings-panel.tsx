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
    if (
      nextStatus === 'DISABLED' &&
      !window.confirm(`Tắt hiển thị loại kỳ thi ${item.name} trên toàn hệ thống?`)
    ) {
      return;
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
          role="alert"
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
        >
          {notice.text}
        </div>
      )}
      <section className="admin-card">
        <div className="admin-card-head">
          <h2>Hiển thị loại kỳ thi</h2>
          <p>Loại kỳ thi đang tắt sẽ ẩn khỏi thanh điều hướng và danh mục của học sinh.</p>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Mã kỳ thi</th>
                <th>Tên kỳ thi</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {query.isPending && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
                    Đang tải cấu hình kỳ thi...
                  </td>
                </tr>
              )}
              {query.error && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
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
                      <span className={`admin-tag ${active ? 'admin-tag-success' : 'admin-tag-muted'}`}>
                        {active ? 'Đang bật' : 'Đang tắt'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={`button button-small ${active ? 'button-secondary' : 'button-primary'}`}
                        disabled={busyCode === item.code}
                        onClick={() => void toggleStatus(item)}
                      >
                        {active ? 'Tắt kỳ thi' : 'Bật kỳ thi'}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!query.isPending && !query.error && !query.data?.items.length && (
                <tr>
                  <td colSpan={4} className="admin-table-empty">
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
