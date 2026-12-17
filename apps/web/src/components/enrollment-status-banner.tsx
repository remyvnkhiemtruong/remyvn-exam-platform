'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import type { User } from '@/lib/types';

type PublicClassItem = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
};

export function EnrollmentStatusBanner({ user: propUser }: { user?: User | null } = {}) {
  const meQuery = useUser();
  const client = useQueryClient();
  const user = propUser !== undefined ? propUser : meQuery.data;

  const [showRequestForm, setShowRequestForm] = useState(false);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const isStaff = Boolean(
    user?.roles.includes('ADMIN') || user?.roles.includes('TEACHER'),
  );

  const requests = user?.enrollmentRequests ?? [];
  const pendingRequests = requests.filter((r) => r.status === 'PENDING');
  const rejectedRequests = requests.filter((r) => r.status === 'REJECTED');
  const hasApprovedClasses = (user?.enrolledClassCount ?? 0) > 0;
  const isUnapprovedNoRequests =
    Boolean(user) &&
    !isStaff &&
    user?.accessScope === 'NONE' &&
    pendingRequests.length === 0 &&
    rejectedRequests.length === 0 &&
    !hasApprovedClasses;

  const classesQuery = useQuery({
    queryKey: ['public-classes'],
    queryFn: () => api<{ items: PublicClassItem[] }>('/auth/public-classes'),
    enabled: showRequestForm && Boolean(user) && !isStaff,
    staleTime: 60_000,
  });

  useEffect(() => {
    const items = classesQuery.data?.items ?? [];
    if (!showRequestForm || !items.length || selectedClassId) return;
    const rejectedIds = new Set(rejectedRequests.map((r) => r.classId));
    const preferred = items.find((c) => !rejectedIds.has(c.id)) ?? items[0];
    if (preferred) setSelectedClassId(preferred.id);
  }, [classesQuery.data, showRequestForm, selectedClassId, rejectedRequests]);

  if (!user || isStaff) return null;

  async function handleSubmitRequest(e: FormEvent) {
    e.preventDefault();
    if (!selectedClassId || busy) return;
    setSubmitError('');
    setBusy(true);
    try {
      await api('/auth/enrollment-requests', {
        method: 'POST',
        body: JSON.stringify({ onlineClassId: selectedClassId }),
      });
      setShowRequestForm(false);
      setSelectedClassId('');
      await Promise.all([
        client.invalidateQueries({ queryKey: ['me'] }),
        client.invalidateQueries({ queryKey: ['student-online-classes'] }),
        client.invalidateQueries({ queryKey: ['public-contests'] }),
      ]);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Không thể gửi yêu cầu tham gia lớp lúc này.',
      );
    } finally {
      setBusy(false);
    }
  }

  function renderRequestForm(submitLabel: string) {
    const items = classesQuery.data?.items ?? [];
    return (
      <form className="enrollment-request-form" onSubmit={(e) => void handleSubmitRequest(e)}>
        <label className="enrollment-form-label">
          Chọn lớp học trực tuyến muốn tham gia
          {classesQuery.isPending ? (
            <div className="enrollment-form-status" role="status">
              Đang tải danh sách lớp học...
            </div>
          ) : classesQuery.isError ? (
            <div className="enrollment-form-error-row" role="alert">
              <span>Không tải được danh sách lớp.</span>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void classesQuery.refetch()}
              >
                <RefreshCw size={14} aria-hidden="true" /> Thử lại
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="enrollment-form-status">Hiện chưa có lớp học nào đang mở đăng ký.</div>
          ) : (
            <select
              className="portal-input"
              required
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              disabled={busy}
            >
              {items.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.title} — {cls.subjectName}
                  {cls.teacherName ? ` (${cls.teacherName})` : ''}
                </option>
              ))}
            </select>
          )}
        </label>

        {submitError && (
          <div role="alert" className="notice error">
            <p>{submitError}</p>
          </div>
        )}

        <div className="enrollment-form-actions">
          <button
            type="submit"
            className="button button-primary button-small"
            disabled={busy || classesQuery.isPending || !selectedClassId}
          >
            <Send size={14} aria-hidden="true" />
            {busy ? 'Đang gửi yêu cầu...' : submitLabel}
          </button>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => {
              setShowRequestForm(false);
              setSubmitError('');
            }}
          >
            Hủy
          </button>
        </div>
      </form>
    );
  }

  // 1. Pending enrollment request(s)
  if (pendingRequests.length > 0) {
    const passwordChanged = !user.mustChangePassword;
    const googleLinked = Boolean(user.googleLinked);
    return (
      <section
        className="enrollment-status-banner enrollment-status-info"
        aria-label="Trạng thái yêu cầu tham gia lớp"
      >
        <div className="enrollment-status-head">
          <Clock size={20} aria-hidden="true" />
          <div>
            <h2>Đang chờ Quản trị viên duyệt vào lớp</h2>
            <p className="enrollment-status-copy">
              Yêu cầu tham gia lớp của bạn đã được gửi đến Quản trị viên. Sau khi được duyệt, bạn
              sẽ thấy lịch học Google Meet và kỳ thi của lớp.
            </p>
          </div>
        </div>

        <ul className="enrollment-request-list">
          {pendingRequests.map((req) => (
            <li key={req.id} className="enrollment-request-item">
              <strong>{req.onlineClass.title}</strong>
              <span>
                Môn {req.onlineClass.subjectName}
                {req.onlineClass.teacherName ? ` · GV ${req.onlineClass.teacherName}` : ''}
              </span>
            </li>
          ))}
        </ul>

        <ul className="enrollment-checklist" aria-label="Tiến độ hoàn tất tài khoản">
          <li className={passwordChanged ? 'done' : 'pending'}>
            {passwordChanged ? (
              <CheckCircle2 size={16} aria-hidden="true" />
            ) : (
              <Clock size={16} aria-hidden="true" />
            )}
            <span>Đã đổi mật khẩu {passwordChanged ? '✓' : '(chưa hoàn tất)'}</span>
          </li>
          <li className={googleLinked ? 'done' : 'pending'}>
            {googleLinked ? (
              <CheckCircle2 size={16} aria-hidden="true" />
            ) : (
              <Clock size={16} aria-hidden="true" />
            )}
            <span>
              {googleLinked
                ? `Đã liên kết Google ✓${user.googleEmail ? ` (${user.googleEmail})` : ''}`
                : 'Chưa liên kết Google'}
            </span>
          </li>
        </ul>
      </section>
    );
  }

  // 2. Rejected request (and no approved classes)
  if (rejectedRequests.length > 0 && !hasApprovedClasses) {
    const latestRejected = rejectedRequests[0]!;
    return (
      <section
        className="enrollment-status-banner enrollment-status-warning"
        aria-label="Yêu cầu tham gia lớp bị từ chối"
      >
        <div className="enrollment-status-head">
          <AlertTriangle size={20} aria-hidden="true" />
          <div>
            <h2>Yêu cầu tham gia lớp chưa được duyệt</h2>
            <p className="enrollment-status-copy">
              Yêu cầu vào lớp <strong>{latestRejected.onlineClass.title}</strong> (
              {latestRejected.onlineClass.subjectName}
              {latestRejected.onlineClass.teacherName
                ? ` · GV ${latestRejected.onlineClass.teacherName}`
                : ''}
              ) đã bị từ chối.
            </p>
            {latestRejected.note?.trim() && (
              <p className="enrollment-reject-note">
                <strong>Ghi chú từ Quản trị viên:</strong> {latestRejected.note.trim()}
              </p>
            )}
          </div>
        </div>

        {showRequestForm ? (
          renderRequestForm('Gửi yêu cầu tham gia lớp')
        ) : (
          <div className="enrollment-status-actions">
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => {
                setSubmitError('');
                setShowRequestForm(true);
              }}
            >
              <Send size={14} aria-hidden="true" /> Chọn lớp &amp; gửi lại yêu cầu
            </button>
          </div>
        )}
      </section>
    );
  }

  // 3. Unapproved student (accessScope === 'NONE') with zero requests
  if (isUnapprovedNoRequests) {
    return (
      <section
        className="enrollment-status-banner enrollment-status-info"
        aria-label="Đăng ký tham gia lớp học"
      >
        <div className="enrollment-status-head">
          <Info size={20} aria-hidden="true" />
          <div>
            <h2>Bạn chưa tham gia lớp học nào</h2>
            <p className="enrollment-status-copy">
              Tài khoản của bạn hiện chưa được xếp vào lớp học trực tuyến hoặc cấp quyền truy cập
              kỳ thi. Bạn có thể chọn lớp học để gửi yêu cầu tham gia đến Quản trị viên.
            </p>
          </div>
        </div>

        {showRequestForm ? (
          renderRequestForm('Gửi yêu cầu tham gia lớp')
        ) : (
          <div className="enrollment-status-actions">
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => {
                setSubmitError('');
                setShowRequestForm(true);
              }}
            >
              <Send size={14} aria-hidden="true" /> Gửi yêu cầu tham gia lớp
            </button>
          </div>
        )}
      </section>
    );
  }

  return null;
}
