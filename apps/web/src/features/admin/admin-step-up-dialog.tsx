'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { KeyRound, Lock, ShieldCheck, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Dialog } from '@/components/ui/dialog';

type StepUpMethod = 'TOTP' | 'RECOVERY_CODE' | 'PASSWORD';

export function AdminStepUpDialog({
  open,
  mfaEnabled,
  reasonLabel,
  onClose,
  onVerified,
}: {
  open: boolean;
  mfaEnabled: boolean;
  reasonLabel?: string;
  onClose: () => void;
  onVerified: (validUntil?: string) => void;
}) {
  const idPrefix = useId();
  const [method, setMethod] = useState<StepUpMethod>(mfaEnabled ? 'TOTP' : 'PASSWORD');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setMethod(mfaEnabled ? 'TOTP' : 'PASSWORD');
    setCode('');
    setPassword('');
    setError('');
  }, [open, mfaEnabled]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');

    let payload: Record<string, string>;
    if (method === 'PASSWORD') {
      if (!password) {
        setError('Vui lòng nhập mật khẩu quản trị hiện tại.');
        return;
      }
      payload = { method: 'PASSWORD', password };
    } else {
      const cleaned = code.trim();
      if (!cleaned) {
        setError(
          method === 'TOTP'
            ? 'Nhập mã xác thực 6 chữ số từ ứng dụng Authenticator.'
            : 'Nhập mã khôi phục dự phòng.',
        );
        return;
      }
      payload = { method, code: cleaned };
    }

    setBusy(true);
    try {
      const res = await api<{
        verified?: boolean;
        stepUpValidUntil?: string;
        validUntil?: string;
      }>('/auth/mfa/step-up', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setCode('');
      setPassword('');
      onVerified(res.stepUpValidUntil ?? res.validUntil);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Xác thực bổ sung chưa thành công.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onClose();
      }}
      size="md"
      hideHeader
      preventDismiss={busy}
      title="Xác thực quản trị nâng cao (Step-up)"
    >
      <div className="admin-modal-head">
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShieldCheck size={19} style={{ color: 'var(--primary)' }} aria-hidden="true" />
            Xác thực bổ sung (Step-up)
          </h2>
          <div className="admin-sub">
            {reasonLabel || 'Thao tác bảo mật nhạy cảm yêu cầu xác minh lại danh tính quản trị viên.'}
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Đóng"
          disabled={busy}
          onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} style={{ display: 'grid', gap: '14px' }}>
        <div className="admin-seg-control" role="tablist" aria-label="Phương thức xác thực bổ sung">
          {mfaEnabled && (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={method === 'TOTP'}
                onClick={() => {
                  setMethod('TOTP');
                  setError('');
                }}
              >
                <KeyRound size={13} aria-hidden="true" style={{ marginRight: '4px' }} />
                Mã TOTP (6 số)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={method === 'RECOVERY_CODE'}
                onClick={() => {
                  setMethod('RECOVERY_CODE');
                  setError('');
                }}
              >
                Mã khôi phục
              </button>
            </>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={method === 'PASSWORD'}
            onClick={() => {
              setMethod('PASSWORD');
              setError('');
            }}
          >
            <Lock size={13} aria-hidden="true" style={{ marginRight: '4px' }} />
            Mật khẩu
          </button>
        </div>

        {method === 'PASSWORD' ? (
          <div className="admin-field">
            <label htmlFor={`${idPrefix}-stepup-password`}>Mật khẩu tài khoản quản trị *</label>
            <input
              id={`${idPrefix}-stepup-password`}
              type="password"
              className="admin-input"
              required
              autoComplete="current-password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        ) : (
          <div className="admin-field">
            <label htmlFor={`${idPrefix}-stepup-code`}>
              {method === 'TOTP'
                ? 'Mã xác thực 6 chữ số (Authenticator) *'
                : 'Mã khôi phục 1 lần (VD: XXXX-XXXX-XXXX) *'}
            </label>
            <input
              id={`${idPrefix}-stepup-code`}
              type="text"
              className="admin-input"
              required
              autoFocus
              inputMode={method === 'TOTP' ? 'numeric' : 'text'}
              autoComplete="one-time-code"
              maxLength={method === 'TOTP' ? 8 : 32}
              placeholder={method === 'TOTP' ? '000000' : 'XXXX-XXXX-XXXX'}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
        )}

        {error && (
          <div role="alert" className="admin-notice admin-notice-error" style={{ marginBottom: 0 }}>
            {error}
          </div>
        )}

        <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={onClose}
          >
            Hủy
          </button>
          <button type="submit" className="button button-primary button-small" disabled={busy}>
            {busy ? 'Đang xác thực...' : 'Xác nhận & Tiếp tục'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
