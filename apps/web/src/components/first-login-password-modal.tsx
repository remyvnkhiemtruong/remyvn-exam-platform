'use client';

import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { api, setCsrfToken } from '@/lib/api';
import type { User } from '@/lib/types';

export function FirstLoginPasswordModal({ user }: { user: User }) {
  const client = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const open = Boolean(user.mustChangePassword);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('Mật khẩu mới phải có ít nhất 8 ký tự.');
      return;
    }
    if (newPassword === currentPassword) {
      setError('Mật khẩu mới không được trùng mật khẩu hiện tại.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ user: User; csrfToken?: string }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (res.csrfToken) setCsrfToken(res.csrfToken);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      client.setQueryData(['me'], res.user);
      await client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đổi mật khẩu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (busy) return;
    setBusy(true);
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
    } catch {
      // Ignore error on logout and force redirect to login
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
          <form onSubmit={(e) => void handleSubmit(e)}>
            <div className="first-login-icon" aria-hidden="true">
              <KeyRound size={24} />
            </div>
            <Dialog.Title asChild>
              <h2 id="first-login-title">Đổi mật khẩu lần đầu</h2>
            </Dialog.Title>
            <Dialog.Description asChild>
              <p className="first-login-desc">
                Đổi mật khẩu cho tài khoản <strong>{user.username}</strong> trước khi tiếp tục.
              </p>
            </Dialog.Description>

            <label>
              Mật khẩu hiện tại
              <span className="password-input">
                <input
                  type={showCurrent ? 'text' : 'password'}
                  required
                  maxLength={200}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showCurrent ? 'Ẩn mật khẩu hiện tại' : 'Hiện mật khẩu hiện tại'}
                  aria-pressed={showCurrent}
                  onClick={() => setShowCurrent((v) => !v)}
                >
                  {showCurrent ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </span>
            </label>

            <label>
              Mật khẩu mới (tối thiểu 8 ký tự)
              <span className="password-input">
                <input
                  type={showNew ? 'text' : 'password'}
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showNew ? 'Ẩn mật khẩu mới' : 'Hiện mật khẩu mới'}
                  aria-pressed={showNew}
                  onClick={() => setShowNew((v) => !v)}
                >
                  {showNew ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </span>
            </label>

            <label>
              Nhập lại mật khẩu mới
              <span className="password-input">
                <input
                  type={showConfirm ? 'text' : 'password'}
                  required
                  minLength={8}
                  maxLength={128}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showConfirm ? 'Ẩn mật khẩu xác nhận' : 'Hiện mật khẩu xác nhận'}
                  aria-pressed={showConfirm}
                  onClick={() => setShowConfirm((v) => !v)}
                >
                  {showConfirm ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </span>
            </label>

            {error && (
              <div role="alert" className="notice error">
                <p>{error}</p>
              </div>
            )}

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '14px' }}>
              <button
                type="submit"
                className="button button-primary"
                style={{ flex: 1 }}
                disabled={busy}
              >
                {busy ? 'Đang cập nhật...' : 'Xác nhận đổi mật khẩu'}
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
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
