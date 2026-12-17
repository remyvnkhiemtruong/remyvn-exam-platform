'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { site } from '@/lib/site';

type PublicClassItem = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
};

type RegisterTempResult = {
  username: string;
  password: string;
  fullName: string;
  className: string;
  grade: number | null;
  onlineClass: PublicClassItem;
  enrollmentPending?: boolean;
};

export default function TempRegisterPage() {
  const [fullName, setFullName] = useState('');
  const [className, setClassName] = useState('');
  const [onlineClassId, setOnlineClassId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<RegisterTempResult | null>(null);
  const [copiedField, setCopiedField] = useState<'username' | 'password' | null>(null);

  const classesQuery = useQuery({
    queryKey: ['public-classes'],
    queryFn: () => api<{ items: PublicClassItem[] }>('/auth/public-classes'),
  });
  const classItems = classesQuery.data?.items ?? [];

  useEffect(() => {
    const items = classesQuery.data?.items ?? [];
    if (!items.length || onlineClassId) return;
    const preferred =
      items.find((c) => {
        const t = c.title.toLowerCase();
        return t.includes('văn') && t.includes('bảo');
      }) ?? items[0];
    if (preferred) setOnlineClassId(preferred.id);
  }, [classesQuery.data, onlineClassId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (fullName.trim().length < 2) {
      setError('Vui lòng nhập họ và tên.');
      return;
    }
    if (className.trim().length < 2) {
      setError('Vui lòng nhập tên lớp (VD: 12A1).');
      return;
    }
    if (!onlineClassId) {
      setError('Vui lòng chọn lớp học.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<RegisterTempResult>('/auth/register-temp', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          className: className.trim(),
          onlineClassId,
        }),
      });
      setCreated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể cấp tài khoản lúc này.');
    } finally {
      setBusy(false);
    }
  }

  async function copyText(field: 'username' | 'password', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  }

  return (
    <div className="login-page">
      {created ? (
        <div className="login-panel" style={{ display: 'grid', gap: '14px' }}>
          <h1 style={{ margin: 0 }}>Đã cấp tài khoản</h1>
          <p className="portal-table-sub" style={{ margin: 0, textAlign: 'center' }}>
            {created.fullName} · Lớp {created.className} · {created.onlineClass.title}
          </p>

          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: '8px',
              padding: '12px 14px',
              background: 'var(--background)',
              display: 'grid',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <div className="portal-table-sub">Tên đăng nhập</div>
                <strong style={{ fontSize: '1.02rem' }}>{created.username}</strong>
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void copyText('username', created.username)}
              >
                {copiedField === 'username' ? (
                  <>
                    <Check size={13} aria-hidden="true" /> Đã chép
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" /> Sao chép
                  </>
                )}
              </button>
            </div>
            <div
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: '10px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <div>
                <div className="portal-table-sub">Mật khẩu tạm thời</div>
                <strong style={{ fontSize: '1.02rem', fontFamily: 'monospace' }}>
                  {created.password}
                </strong>
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void copyText('password', created.password)}
              >
                {copiedField === 'password' ? (
                  <>
                    <Check size={13} aria-hidden="true" /> Đã chép
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" /> Sao chép
                  </>
                )}
              </button>
            </div>
          </div>

          {created.enrollmentPending ? (
            <div className="enrollment-register-note" role="status">
              <strong>Yêu cầu tham gia lớp đang chờ duyệt</strong>
              <p className="portal-table-sub" style={{ margin: '4px 0 0', lineHeight: 1.55 }}>
                Lưu lại thông tin trên trước khi rời trang. Hãy đăng nhập, đổi mật khẩu mới và liên
                kết tài khoản Google — yêu cầu tham gia lớp{' '}
                <strong>{created.onlineClass.title}</strong> đã được gửi đến Quản trị viên. Sau khi
                được duyệt, bạn sẽ thấy lịch học Google Meet và kỳ thi của lớp.
              </p>
            </div>
          ) : (
            <p className="portal-table-sub" style={{ margin: 0, lineHeight: 1.55 }}>
              Lưu lại thông tin trên trước khi rời trang. Hãy đăng nhập, đổi mật khẩu mới và liên
              kết tài khoản Google để bắt đầu tham gia lớp{' '}
              <strong>{created.onlineClass.title}</strong> và làm bài thi ngay.
            </p>
          )}

          <Link
            className="button button-primary"
            style={{ justifyContent: 'center' }}
            href={`/login?username=${encodeURIComponent(created.username)}`}
          >
            Đăng nhập ngay
          </Link>
        </div>
      ) : (
        <form className="login-panel" onSubmit={(e) => void handleSubmit(e)}>
          <h1>Tra cứu &amp; nhận tài khoản</h1>
          <label>
            Họ và tên đã đăng ký
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="VD: Nguyễn Văn A"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </label>
          <label>
            Lớp
            <input
              required
              minLength={2}
              maxLength={40}
              placeholder="VD: 12A1"
              value={className}
              onChange={(e) => setClassName(e.target.value)}
            />
          </label>
          <label>
            Lớp học trực tuyến
            {classesQuery.isPending ? (
              <div className="enrollment-form-status" role="status">
                Đang tải danh sách lớp...
              </div>
            ) : classesQuery.isError ? (
              <div className="enrollment-form-error-row" role="alert">
                <span>Không thể tải danh sách lớp học. Vui lòng thử lại.</span>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  style={{ width: 'auto' }}
                  disabled={classesQuery.isFetching}
                  onClick={() => void classesQuery.refetch()}
                >
                  <RefreshCw size={14} aria-hidden="true" /> Thử lại
                </button>
              </div>
            ) : classItems.length === 0 ? (
              <div className="enrollment-form-status">
                Hiện chưa có lớp học nào đang mở đăng ký. Vui lòng liên hệ giáo viên hoặc quản trị
                viên.
              </div>
            ) : (
              <select
                className="portal-input"
                required
                value={onlineClassId}
                onChange={(e) => setOnlineClassId(e.target.value)}
                disabled={busy}
              >
                {classItems.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.title} ({cls.subjectName})
                  </option>
                ))}
              </select>
            )}
          </label>

          {error && (
            <div role="alert" className="notice error">
              <p>{error}</p>
            </div>
          )}

          <button
            type="submit"
            className="button button-primary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy || classesQuery.isPending || classesQuery.isError || !onlineClassId}
          >
            {busy ? 'Đang tra cứu...' : 'Nhận tài khoản'}
          </button>

          <p className="login-note">
            Đã có tài khoản {site.name}?{' '}
            <Link href="/login" style={{ color: 'var(--primary)', fontWeight: 600 }}>
              Đăng nhập
            </Link>
          </p>
        </form>
      )}
    </div>
  );
}
