'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { api, setCsrfToken } from '@/lib/api';
import { getFriendlyDeviceLabel } from '@/lib/device-crypto';
import { site } from '@/lib/site';
import type { User } from '@/lib/types';

type PublicClassItem = {
  id: string;
  title: string;
  subjectName: string;
  teacherName: string;
};

type RosterLookupResult = {
  rosterId: string;
  fullName: string;
  className: string;
  grade: number | null;
  phone: string;
  suggestedUsername: string;
  onlineClass: PublicClassItem;
};

type RegisterCompleteResult = {
  status: 'AUTHENTICATED';
  user: User;
  csrfToken: string;
  username: string;
  fullName: string;
  className: string;
  grade: number | null;
  phone: string;
  onlineClass: PublicClassItem;
  enrollmentPending: boolean;
};

export default function TempRegisterPage() {
  const queryClient = useQueryClient();
  const [fullName, setFullName] = useState('');
  const [className, setClassName] = useState('');
  const [phone, setPhone] = useState('');
  const [onlineClassId, setOnlineClassId] = useState('');
  const [lookupResult, setLookupResult] = useState<RosterLookupResult | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copiedUsername, setCopiedUsername] = useState(false);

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

  async function handleLookup(e: FormEvent) {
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
    const cleanPhone = phone.trim().replace(/[\s.\-()]/g, '');
    if (!/^(0|\+?84)[35789]\d{8}$/.test(cleanPhone)) {
      setError('Vui lòng nhập đúng số điện thoại di động gồm 10 chữ số (VD: 0912345678).');
      return;
    }
    if (!onlineClassId) {
      setError('Vui lòng chọn lớp học.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<RosterLookupResult>('/auth/lookup-roster', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          className: className.trim(),
          phone: phone.trim(),
          onlineClassId,
        }),
      });
      setLookupResult(res);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tra cứu hồ sơ học sinh lúc này.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteRegistration(e: FormEvent) {
    e.preventDefault();
    if (!lookupResult) return;
    setError('');
    if (password.length < 8) {
      setError('Mật khẩu mới phải có ít nhất 8 ký tự.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp với mật khẩu mới.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<RegisterCompleteResult>('/auth/register-complete', {
        method: 'POST',
        body: JSON.stringify({
          fullName: lookupResult.fullName,
          className: lookupResult.className,
          phone: lookupResult.phone,
          onlineClassId: lookupResult.onlineClass.id,
          password,
          confirmPassword,
          deviceLabel: getFriendlyDeviceLabel(),
        }),
      });
      setCsrfToken(res.csrfToken);
      queryClient.setQueryData(['me'], res.user);
      window.location.replace('/online-class');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể hoàn tất đăng ký lúc này.');
      setBusy(false);
    }
  }

  async function copyUsername(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUsername(true);
      setTimeout(() => setCopiedUsername(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  }

  return (
    <div className="login-page">
      {lookupResult ? (
        <form className="login-panel" onSubmit={(e) => void handleCompleteRegistration(e)}>
          <span
            style={{
              display: 'inline-block',
              alignSelf: 'flex-start',
              padding: '3px 10px',
              borderRadius: '999px',
              fontSize: '0.78rem',
              fontWeight: 600,
              background: 'var(--soft-blue)',
              color: 'var(--primary)',
            }}
          >
            Bước 2 / 3 · Đặt mật khẩu tài khoản
          </span>
          <h1 style={{ margin: '4px 0 2px' }}>Đặt mật khẩu mới</h1>

          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: '8px',
              padding: '12px 14px',
              background: 'var(--background)',
              display: 'grid',
              gap: '8px',
              fontSize: '0.88rem',
            }}
          >
            <div>
              <strong>{lookupResult.fullName}</strong> · Lớp {lookupResult.className}
            </div>
            <div className="portal-table-sub">
              SĐT: {lookupResult.phone} · {lookupResult.onlineClass.title}
            </div>
            <div
              style={{
                borderTop: '1px solid var(--border)',
                paddingTop: '8px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <div>
                <div className="portal-table-sub">Tên đăng nhập của bạn (hãy lưu lại)</div>
                <strong style={{ fontSize: '1rem' }}>{lookupResult.suggestedUsername}</strong>
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void copyUsername(lookupResult.suggestedUsername)}
              >
                {copiedUsername ? (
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

          <label>
            Mật khẩu mới (tối thiểu 8 ký tự)
            <span className="password-input">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                placeholder="Nhập mật khẩu mới..."
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="password-toggle"
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </span>
          </label>

          <label>
            Xác nhận mật khẩu mới
            <span className="password-input">
              <input
                type={showConfirm ? 'text' : 'password'}
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
                placeholder="Nhập lại mật khẩu mới..."
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="password-toggle"
                aria-label={showConfirm ? 'Ẩn mật khẩu xác nhận' : 'Hiện mật khẩu xác nhận'}
                aria-pressed={showConfirm}
                onClick={() => setShowConfirm((v) => !v)}
              >
                {showConfirm ? (
                  <EyeOff size={18} aria-hidden="true" />
                ) : (
                  <Eye size={18} aria-hidden="true" />
                )}
              </button>
            </span>
          </label>

          <p className="portal-table-sub" style={{ margin: 0, lineHeight: 1.5 }}>
            Sau khi đặt mật khẩu và vào hệ thống, bạn cần <strong>liên kết tài khoản Google</strong>{' '}
            cá nhân để Quản trị viên phê duyệt vào lớp.
          </p>

          {error && (
            <div role="alert" className="notice error">
              <p>{error}</p>
            </div>
          )}

          <button
            type="submit"
            className="button button-primary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy}
          >
            {busy ? 'Đang tạo tài khoản...' : 'Tạo tài khoản & Vào hệ thống'}
          </button>

          <button
            type="button"
            className="button button-secondary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy}
            onClick={() => {
              setLookupResult(null);
              setError('');
            }}
          >
            <ArrowLeft size={15} aria-hidden="true" /> Quay lại bước tra cứu
          </button>
        </form>
      ) : (
        <form className="login-panel" onSubmit={(e) => void handleLookup(e)}>
          <span
            style={{
              display: 'inline-block',
              alignSelf: 'flex-start',
              padding: '3px 10px',
              borderRadius: '999px',
              fontSize: '0.78rem',
              fontWeight: 600,
              background: 'var(--soft-blue)',
              color: 'var(--primary)',
            }}
          >
            Bước 1 / 3 · Tra cứu hồ sơ học sinh
          </span>
          <h1 style={{ margin: '4px 0 2px' }}>Đăng ký tài khoản học sinh</h1>
          <label>
            Họ và tên
            <input
              required
              minLength={2}
              maxLength={120}
              placeholder="VD: Nguyễn Văn A"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              disabled={busy}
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
              disabled={busy}
            />
          </label>
          <label>
            Số điện thoại
            <input
              type="tel"
              inputMode="tel"
              required
              minLength={9}
              maxLength={20}
              placeholder="VD: 0912345678"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              disabled={busy}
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
            {busy ? 'Đang tra cứu...' : 'Tra cứu'}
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
