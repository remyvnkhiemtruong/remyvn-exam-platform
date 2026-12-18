'use client';

import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { api, setCsrfToken } from '@/lib/api';
import type { User } from '@/lib/types';

export function GoogleLinkModal({ user }: { user: User }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Show only after first-login password change is complete
  const open = Boolean(!user.mustChangePassword && user.mustLinkGoogle);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const status = sp.get('google_link');
    if (!status) return;
    if (status === 'already_used') {
      setError(
        'Tài khoản Google bạn vừa chọn đã được liên kết với một tài khoản khác. Vui lòng chọn đúng Gmail cá nhân của bạn.',
      );
    } else if (status === 'cancelled') {
      setError(
        'Bạn đã hủy bước liên kết Google. Bạn bắt buộc phải liên kết tài khoản Google để tiếp tục sử dụng hệ thống.',
      );
    } else if (status === 'error') {
      setError(
        'Không thể liên kết tài khoản Google. Vui lòng thử lại hoặc báo cho giáo viên / quản trị viên.',
      );
    }
    sp.delete('google_link');
    const clean = sp.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
  }, []);

  async function handleStartLink() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const fallbackNext =
        user.roles.includes('TEACHER') || user.roles.includes('ADMIN') ? '/admin' : '/contests';
      const next =
        typeof window !== 'undefined' &&
        window.location.pathname &&
        window.location.pathname !== '/login'
          ? window.location.pathname
          : fallbackNext;
      const res = await api<{ url: string }>(
        `/auth/google/link-url?next=${encodeURIComponent(next)}`,
        {
          method: 'POST',
          body: JSON.stringify({ next }),
        },
      );
      window.location.assign(res.url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Không thể khởi tạo liên kết tài khoản Google.',
      );
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      // Ignore logout failure and redirect cleanly
    } finally {
      setCsrfToken('');
      client.clear();
      location.replace('/login');
    }
  }

  return (
    <Dialog.Root open={open}>
      <Dialog.Portal>
        <Dialog.Overlay className="first-login-overlay" />
        <Dialog.Content
          className="portal-shell first-login-modal"
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <div style={{ display: 'grid', gap: '12px' }}>
            <Dialog.Title asChild>
              <h2>Liên kết tài khoản Google</h2>
            </Dialog.Title>
            <Dialog.Description asChild>
              {user.roles.includes('TEACHER') ? (
                <p className="first-login-desc">
                  Tài khoản giáo viên <strong>{user.fullName}</strong> ({user.username}) bắt buộc
                  liên kết tài khoản Google cá nhân để đồng bộ lịch dạy Google Meet, quản lý điểm
                  danh và truy cập bản ghi Google Drive.
                </p>
              ) : (
                <p className="first-login-desc">
                  Tài khoản <strong>{user.fullName}</strong> ({user.username}) bắt buộc liên kết tài
                  khoản Google cá nhân để điểm danh Google Meet, bảo vệ thiết bị và gửi yêu cầu vào
                  lớp đến Quản trị viên phê duyệt.
                </p>
              )}
            </Dialog.Description>

            {user.email?.trim() && (
              <p className="first-login-desc">
                Gmail theo hồ sơ: <strong>{user.email.trim()}</strong>
              </p>
            )}

            {error && (
              <div role="alert" className="notice error">
                <p>{error}</p>
              </div>
            )}

            <div className="first-login-actions">
              <button
                type="button"
                className="button button-primary"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={busy}
                onClick={() => void handleStartLink()}
              >
                {busy ? 'Đang chuyển đến Google...' : 'Liên kết Google'}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => void handleLogout()}
              >
                Đăng xuất
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
