'use client';

import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, X } from 'lucide-react';
import { api, setCsrfToken } from '@/lib/api';
import type { User } from '@/lib/types';

export function ChangePasswordModal({
  open,
  onOpenChange,
  username,
  onSuccess,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  username?: string;
  onSuccess?: () => void;
}) {
  const client = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function resetForm() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrent(false);
    setShowNew(false);
    setShowConfirm(false);
    setError('');
  }

  function handleOpenChange(nextOpen: boolean) {
    if (busy) return;
    if (!nextOpen) resetForm();
    onOpenChange(nextOpen);
  }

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
      client.setQueryData(['me'], res.user);
      void client.invalidateQueries({ queryKey: ['me'] });
      resetForm();
      onOpenChange(false);
      onSuccess?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đổi mật khẩu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="first-login-overlay" />
        <Dialog.Content
          className="portal-shell first-login-modal"
          onEscapeKeyDown={busy ? (e) => e.preventDefault() : undefined}
          onPointerDownOutside={busy ? (e) => e.preventDefault() : undefined}
          onInteractOutside={busy ? (e) => e.preventDefault() : undefined}
        >
          <form onSubmit={(e) => void handleSubmit(e)}>
            <div className="first-login-head">
              <Dialog.Title asChild>
                <h2>Đổi mật khẩu</h2>
              </Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Đóng hộp thoại đổi mật khẩu"
                  disabled={busy}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <Dialog.Description asChild>
              <p className="first-login-desc">
                {username ? (
                  <>
                    Cập nhật mật khẩu cho tài khoản <strong>{username}</strong>. Các phiên đăng
                    nhập cũ trên thiết bị khác sẽ tự động đăng xuất.
                  </>
                ) : (
                  'Cập nhật mật khẩu tài khoản của bạn. Các phiên đăng nhập cũ sẽ tự động đăng xuất.'
                )}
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
                  {showCurrent ? (
                    <EyeOff size={18} aria-hidden="true" />
                  ) : (
                    <Eye size={18} aria-hidden="true" />
                  )}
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
                  {showNew ? (
                    <EyeOff size={18} aria-hidden="true" />
                  ) : (
                    <Eye size={18} aria-hidden="true" />
                  )}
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
                  {showConfirm ? (
                    <EyeOff size={18} aria-hidden="true" />
                  ) : (
                    <Eye size={18} aria-hidden="true" />
                  )}
                </button>
              </span>
            </label>

            {error && (
              <div role="alert" className="notice error">
                <p>{error}</p>
              </div>
            )}

            <div className="first-login-actions">
              <button
                type="submit"
                className="button button-primary"
                style={{ flex: 1 }}
                disabled={busy}
              >
                {busy ? 'Đang cập nhật...' : 'Cập nhật mật khẩu'}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => handleOpenChange(false)}
              >
                Hủy
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
