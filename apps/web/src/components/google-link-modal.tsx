'use client';

import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Link2, LogOut } from 'lucide-react';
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
        'Tài khoản Google bạn vừa chọn đã được liên kết với một tài khoản học sinh khác. Vui lòng chọn đúng Gmail cá nhân của bạn.',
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
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${clean ? `?${clean}` : ''}`,
    );
  }, []);

  async function handleStartLink() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next =
        typeof window !== 'undefined' &&
        window.location.pathname &&
        window.location.pathname !== '/login'
          ? window.location.pathname
          : '/contests';
      const res = await api<{ url: string }>(
        `/auth/google/link-url?next=${encodeURIComponent(next)}`,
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
          className="first-login-modal"
          style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 1000,
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <div style={{ display: 'grid', gap: '12px' }}>
            <div className="first-login-icon" aria-hidden="true">
              <Link2 size={24} />
            </div>
            <Dialog.Title asChild>
              <h2 id="google-link-title" style={{ margin: 0 }}>
                Liên kết tài khoản Google bắt buộc
              </h2>
            </Dialog.Title>
            <Dialog.Description asChild>
              <p className="first-login-desc" style={{ margin: 0 }}>
                Tài khoản <strong>{user.fullName}</strong> ({user.username}) cần liên kết tài khoản
                Google cá nhân trước khi vào hệ thống để xác thực học sinh, điểm danh Google Meet
                chính xác và mở quyền xem lại video bài giảng.
              </p>
            </Dialog.Description>

            {user.email?.trim() && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface-muted)',
                  fontSize: '0.86rem',
                  lineHeight: 1.5,
                  color: 'var(--text)',
                }}
              >
                Gợi ý: hãy đăng nhập đúng Gmail trong hồ sơ của bạn là{' '}
                <strong>{user.email.trim()}</strong>.
              </div>
            )}

            {error && (
              <div role="alert" className="notice error">
                <p>{error}</p>
              </div>
            )}

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
              <button
                type="button"
                className="button button-primary"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={busy}
                onClick={() => void handleStartLink()}
              >
                <Link2 size={16} aria-hidden="true" />{' '}
                {busy ? 'Đang chuyển đến Google...' : 'Liên kết tài khoản Google'}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => void handleLogout()}
              >
                <LogOut size={15} aria-hidden="true" /> Đăng xuất
              </button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
