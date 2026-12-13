'use client';

import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { api } from '@/lib/api';
import type { User } from '@/lib/types';

export function FirstLoginPasswordModal({ user }: { user: User }) {
  const client = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!user.mustChangePassword) return null;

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
      const res = await api<{ user: User }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      client.setQueryData(['me'], res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đổi mật khẩu thất bại.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="first-login-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-login-title"
    >
      <form className="first-login-modal" onSubmit={(e) => void handleSubmit(e)}>
        <div className="first-login-icon" aria-hidden="true">
          <KeyRound size={24} />
        </div>
        <h2 id="first-login-title">Đổi mật khẩu lần đầu</h2>
        <p className="first-login-desc">
          Đổi mật khẩu cho tài khoản <strong>{user.username}</strong> trước khi tiếp tục.
        </p>

        <label>
          Mật khẩu hiện tại
          <input
            type="password"
            required
            maxLength={200}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
          />
        </label>
        <label>
          Mật khẩu mới (tối thiểu 8 ký tự)
          <input
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
          />
        </label>
        <label>
          Nhập lại mật khẩu mới
          <input
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
          />
        </label>

        {error && (
          <div role="alert" className="notice error">
            <p>{error}</p>
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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
            onClick={async () => {
              try {
                await api('/auth/logout', { method: 'POST', body: '{}' });
              } finally {
                client.setQueryData(['me'], null);
                location.assign('/login');
              }
            }}
          >
            Đăng xuất
          </button>
        </div>
      </form>
    </div>
  );
}
