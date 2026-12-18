'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';
import { Dialog } from '@/components/ui/dialog';
import type { MfaStatusSummary, SecurityPolicySnapshot } from '@/lib/types';

type TotpSetupPayload = {
  secret: string;
  otpauthUri: string;
  qrDataUrl?: string;
};

type PolicyResponseShape =
  | SecurityPolicySnapshot
  | {
      policy: SecurityPolicySnapshot;
      diagnostics?: {
        enforcementMode?: string;
        hasRuntimeOverrides?: boolean;
        validationWarnings?: string[];
      };
    };

function unwrapPolicy(raw: PolicyResponseShape | undefined): SecurityPolicySnapshot | null {
  if (!raw) return null;
  if ('policy' in raw && raw.policy && typeof raw.policy === 'object') {
    return raw.policy;
  }
  return raw as SecurityPolicySnapshot;
}

const POLICY_FLAG_META: ReadonlyArray<{
  key: keyof Pick<
    SecurityPolicySnapshot,
    | 'monitoringEnabled'
    | 'devicePolicyEnabled'
    | 'examLockEnabled'
    | 'adminMfaEnabled'
    | 'watermarkEnabled'
    | 'enforceRiskActions'
    | 'requireDevicePop'
    | 'strictVerifiedGoogleEmailOnly'
  >;
  label: string;
  description: string;
}> = [
  {
    key: 'monitoringEnabled',
    label: 'Giám sát & ghi nhận sự kiện bảo mật',
    description: 'Thu thập tín hiệu phiên đăng nhập và phân tích rủi ro dùng chung tài khoản.',
  },
  {
    key: 'devicePolicyEnabled',
    label: 'Chính sách giới hạn thiết bị tin cậy',
    description: 'Giới hạn số thiết bị tin cậy của mỗi học sinh và yêu cầu xác minh máy mới.',
  },
  {
    key: 'examLockEnabled',
    label: 'Khóa thiết bị khi đang thi & duyệt chuyển máy',
    description:
      'Một lượt thi chỉ chạy trên 1 thiết bị; muốn đổi máy phải được Giáo viên/Admin duyệt.',
  },
  {
    key: 'adminMfaEnabled',
    label: 'Áp dụng MFA cho Quản trị viên',
    description: 'Bật lớp xác thực hai bước (TOTP / mã khôi phục) cho phiên đăng nhập quản trị.',
  },
  {
    key: 'watermarkEnabled',
    label: 'Hiển thị Watermark truy vết trong phòng thi',
    description: 'Gắn mã truy vết mờ lên màn hình bài thi để tra cứu khi rò rỉ đề.',
  },
  {
    key: 'enforceRiskActions',
    label: 'Tự động thực thi hành động khi rủi ro cao',
    description: 'Khi tắt, hệ thống chỉ sinh cảnh báo để quản trị viên xem xét (chế độ an toàn).',
  },
  {
    key: 'requireDevicePop',
    label: 'Yêu cầu chứng minh khóa thiết bị (Web Crypto P-256)',
    description:
      'Yêu cầu trình duyệt ký thử thách bằng khóa không trích xuất được trong IndexedDB.',
  },
  {
    key: 'strictVerifiedGoogleEmailOnly',
    label: 'Chỉ dùng email Google đã xác minh (Mục 003)',
    description: 'Chỉ đối chiếu bằng Gmail đã xác thực OAuth khi điểm danh Google Meet.',
  },
];

export function SecurityMfaPolicyTab({
  runWithStepUp,
  onTriggerStepUp,
  onChanged,
}: {
  runWithStepUp: <T>(actionLabel: string, fn: () => Promise<T>) => Promise<T | null>;
  onTriggerStepUp: (reasonLabel: string) => void;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const idPrefix = useId();

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // MFA setup state
  const [setupData, setSetupData] = useState<TotpSetupPayload | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Disable MFA / Regenerate confirmation dialogs
  const [disableDialogOpen, setDisableDialogOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [regenDialogOpen, setRegenDialogOpen] = useState(false);

  // Policy draft state
  const [policyDraft, setPolicyDraft] = useState<SecurityPolicySnapshot | null>(null);
  const [labPrefixesText, setLabPrefixesText] = useState('');
  const [confirmSavePolicyOpen, setConfirmSavePolicyOpen] = useState(false);
  const [confirmRetentionOpen, setConfirmRetentionOpen] = useState(false);

  const mfaQuery = useQuery({
    queryKey: ['admin-mfa-status'],
    queryFn: () => api<MfaStatusSummary>('/auth/mfa/status'),
  });

  const policyQuery = useQuery({
    queryKey: ['admin-security-policy'],
    queryFn: () => api<PolicyResponseShape>('/admin/security/policy'),
  });

  const serverPolicy = unwrapPolicy(policyQuery.data);
  const diagnostics =
    policyQuery.data && 'diagnostics' in policyQuery.data
      ? policyQuery.data.diagnostics
      : undefined;

  useEffect(() => {
    if (!serverPolicy) return;
    setPolicyDraft(serverPolicy);
    setLabPrefixesText(serverPolicy.labIpPrefixes.join('\n'));
  }, [serverPolicy]);

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setNotice({
        kind: 'error',
        text: 'Không thể sao chép tự động. Vui lòng chọn và sao chép thủ công.',
      });
    }
  }

  function downloadRecoveryCodes(codes: string[]) {
    const content = [
      'MÃ KHÔI PHỤC MFA (DÙNG MỘT LẦN)',
      `Ngày tạo: ${formatDateTimeShort(new Date().toISOString())}`,
      'Lưu giữ ở nơi an toàn. Mỗi mã chỉ sử dụng được một lần duy nhất.',
      '',
      ...codes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mfa-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleStartTotpSetup() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await runWithStepUp('Thiết lập xác thực hai bước (TOTP)', () =>
        api<TotpSetupPayload>('/auth/mfa/totp/setup', { method: 'POST', body: '{}' }),
      );
      if (!res) return;
      setSetupData(res);
      setConfirmCode('');
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể khởi tạo khóa TOTP.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmTotp(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cleaned = confirmCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleaned)) {
      setNotice({ kind: 'error', text: 'Vui lòng nhập đủ 6 chữ số từ ứng dụng Authenticator.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await api<{ enabled?: boolean; recoveryCodes?: string[] }>(
        '/auth/mfa/totp/confirm',
        {
          method: 'POST',
          body: JSON.stringify({ code: cleaned }),
        },
      );
      setSetupData(null);
      setConfirmCode('');
      if (Array.isArray(res.recoveryCodes) && res.recoveryCodes.length > 0) {
        setRecoveryCodes(res.recoveryCodes);
      }
      setNotice({
        kind: 'success',
        text: 'Đã bật xác thực hai bước (TOTP) thành công. Hãy lưu ngay bộ mã khôi phục bên dưới.',
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-mfa-status'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      onChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Mã TOTP chưa chính xác. Vui lòng thử lại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRegenerateCodes() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await runWithStepUp('Tạo lại bộ mã khôi phục MFA', () =>
        api<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes/regenerate', {
          method: 'POST',
          body: '{}',
        }),
      );
      if (!res) return;
      setRegenDialogOpen(false);
      setRecoveryCodes(res.recoveryCodes ?? []);
      setNotice({
        kind: 'success',
        text: 'Đã tạo bộ mã khôi phục mới. Các mã khôi phục cũ đã bị vô hiệu hóa.',
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-mfa-status'] });
      onChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể tạo lại bộ mã khôi phục.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableMfa(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmed = disableCode.trim();
    if (!disablePassword || trimmed.length < 6) {
      setNotice({
        kind: 'error',
        text: 'Vui lòng nhập mật khẩu hiện tại và mã TOTP 6 số (hoặc mã khôi phục).',
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await runWithStepUp('Tắt xác thực hai bước (TOTP)', () =>
        api<{ enabled: boolean }>('/auth/mfa/disable', {
          method: 'POST',
          body: JSON.stringify({ currentPassword: disablePassword, code: trimmed }),
        }),
      );
      if (!res) return;
      setDisableDialogOpen(false);
      setDisablePassword('');
      setDisableCode('');
      setRecoveryCodes(null);
      setNotice({ kind: 'success', text: 'Đã tắt xác thực hai bước (MFA TOTP) cho tài khoản.' });
      void queryClient.invalidateQueries({ queryKey: ['admin-mfa-status'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      onChanged();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể tắt MFA TOTP.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePolicy() {
    if (!policyDraft || busy) return;
    setBusy(true);
    setNotice(null);
    const parsedLabPrefixes = labPrefixesText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload: Partial<SecurityPolicySnapshot> = {
      ...policyDraft,
      labIpPrefixes: parsedLabPrefixes,
    };
    try {
      const res = await runWithStepUp('Cập nhật chính sách & cờ tính năng bảo mật', () =>
        api<PolicyResponseShape>('/admin/security/policy', {
          method: 'PATCH',
          body: JSON.stringify(payload),
        }),
      );
      if (!res) return;
      setConfirmSavePolicyOpen(false);
      setNotice({
        kind: 'success',
        text: 'Đã lưu cập nhật chính sách bảo mật (áp dụng ngay trên máy chủ).',
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-security-policy'] });
      onChanged();
    } catch (err) {
      setConfirmSavePolicyOpen(false);
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Lưu chính sách bảo mật thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRunRetention() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await runWithStepUp('Dọn dữ liệu giám sát hết hạn', () =>
        api<Record<string, unknown>>('/admin/security/retention/run', {
          method: 'POST',
          body: '{}',
        }),
      );
      if (!res) return;
      setConfirmRetentionOpen(false);
      const deletedCount =
        typeof res.deletedTotal === 'number'
          ? res.deletedTotal
          : typeof res.cleaned === 'number'
            ? res.cleaned
            : null;
      setNotice({
        kind: 'success',
        text:
          deletedCount !== null
            ? `Đã hoàn tất dọn dữ liệu giám sát hết hạn (${deletedCount} bản ghi).`
            : 'Đã hoàn tất chạy tác vụ dọn dữ liệu giám sát hết hạn.',
      });
      onChanged();
    } catch (err) {
      setConfirmRetentionOpen(false);
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Chạy dọn dữ liệu hết hạn thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  const mfa = mfaQuery.data;
  const stepUpActive = Boolean(
    mfa?.stepUpValidUntil && new Date(mfa.stepUpValidUntil).getTime() > Date.now(),
  );

  return (
    <div className="admin-section">
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
          style={{ marginBottom: 0 }}
        >
          {notice.text}
        </div>
      )}

      {/* 1. Admin MFA & Step-up */}
      <section className="admin-panel" style={{ marginBottom: 0 }}>
        <div className="admin-panel-head">
          <div>
            <h2>
              <KeyRound size={17} aria-hidden="true" /> Xác thực hai bước (MFA TOTP) &amp; Step-up
            </h2>
            <p className="admin-sub" style={{ margin: '4px 0 0' }}>
              Bảo vệ tài khoản quản trị khi đăng nhập và khi thực hiện các thao tác bảo mật nhạy
              cảm.
            </p>
          </div>
          <div className="admin-panel-head-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => onTriggerStepUp('Xác thực bổ sung phiên quản trị hiện tại')}
            >
              <ShieldCheck size={14} aria-hidden="true" /> Xác thực Step-up ngay
            </button>
          </div>
        </div>

        {mfaQuery.isPending ? (
          <p className="admin-sub">Đang tải trạng thái MFA...</p>
        ) : mfaQuery.error ? (
          <div role="alert" className="admin-notice admin-notice-error">
            {mfaQuery.error.message}{' '}
            <button
              type="button"
              className="button button-secondary button-small"
              style={{ marginLeft: '8px' }}
              onClick={() => void mfaQuery.refetch()}
            >
              Thử lại
            </button>
          </div>
        ) : mfa ? (
          <div style={{ display: 'grid', gap: '14px' }}>
            <div className="admin-inline-bar">
              <div className="admin-tag-row">
                <span
                  className={`admin-tag ${mfa.enabled ? 'admin-tag-success' : 'admin-tag-warning'}`}
                >
                  {mfa.enabled ? 'MFA TOTP: Đang bật' : 'MFA TOTP: Chưa bật'}
                </span>
                {mfa.requiredForRole && !mfa.enabled && (
                  <span className="admin-tag admin-tag-danger">Bắt buộc thiết lập</span>
                )}
                <span className="admin-tag admin-tag-muted">
                  Mã khôi phục còn lại: {mfa.recoveryCodesRemaining}
                </span>
                <span
                  className={`admin-tag ${stepUpActive ? 'admin-tag-success' : 'admin-tag-muted'}`}
                >
                  {stepUpActive && mfa.stepUpValidUntil
                    ? `Step-up hiệu lực đến ${formatDateTimeShort(mfa.stepUpValidUntil)}`
                    : 'Step-up: Chưa xác thực'}
                </span>
              </div>
              <div className="admin-actions-inline">
                {!mfa.enabled ? (
                  <button
                    type="button"
                    className="button button-primary button-small"
                    disabled={busy}
                    onClick={() => void handleStartTotpSetup()}
                  >
                    <ShieldCheck size={14} aria-hidden="true" /> Thiết lập TOTP
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => setRegenDialogOpen(true)}
                    >
                      <RefreshCw size={14} aria-hidden="true" /> Tạo lại mã khôi phục
                    </button>
                    <button
                      type="button"
                      className="button button-danger button-small"
                      disabled={busy}
                      onClick={() => {
                        setDisablePassword('');
                        setDisableCode('');
                        setDisableDialogOpen(true);
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" /> Tắt MFA
                    </button>
                  </>
                )}
              </div>
            </div>

            {mfa.verifiedAt && (
              <div className="admin-sub">
                Đã kích hoạt TOTP lúc: {formatDateTimeShort(mfa.verifiedAt)}
              </div>
            )}

            {/* TOTP setup wizard */}
            {setupData && (
              <div
                style={{
                  padding: '16px',
                  borderRadius: '10px',
                  border: '1px solid var(--primary)',
                  background: 'var(--background)',
                  display: 'grid',
                  gap: '12px',
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <strong>
                    Bước 1: Quét mã QR hoặc nhập khóa bí mật vào ứng dụng Authenticator
                  </strong>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Hủy thiết lập TOTP"
                    onClick={() => setSetupData(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                {setupData.qrDataUrl && (
                  <div>
                    <img
                      src={setupData.qrDataUrl}
                      alt="Mã QR thiết lập ứng dụng Authenticator TOTP"
                      width={180}
                      height={180}
                      style={{
                        borderRadius: '8px',
                        border: '1px solid var(--border)',
                        background: '#ffffff',
                        padding: '8px',
                      }}
                    />
                  </div>
                )}

                <div style={{ display: 'grid', gap: '8px' }}>
                  <div className="admin-actions-inline">
                    <span className="admin-sub" style={{ margin: 0 }}>
                      Khóa bí mật Base32:
                    </span>
                    <code className="admin-code-chip">{setupData.secret}</code>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void copyText('secret', setupData.secret)}
                    >
                      {copiedKey === 'secret' ? (
                        <>
                          <Check size={13} aria-hidden="true" /> Đã sao chép
                        </>
                      ) : (
                        <>
                          <Copy size={13} aria-hidden="true" /> Sao chép khóa
                        </>
                      )}
                    </button>
                  </div>
                  <div className="admin-actions-inline">
                    <span className="admin-sub" style={{ margin: 0 }}>
                      Đường dẫn cấu hình:
                    </span>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => void copyText('uri', setupData.otpauthUri)}
                    >
                      {copiedKey === 'uri' ? (
                        <>
                          <Check size={13} aria-hidden="true" /> Đã sao chép URI
                        </>
                      ) : (
                        <>
                          <Copy size={13} aria-hidden="true" /> Sao chép otpauth:// URI
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <form
                  onSubmit={(e) => void handleConfirmTotp(e)}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'flex-end' }}
                >
                  <div className="admin-field" style={{ flex: '0 1 240px' }}>
                    <label htmlFor={`${idPrefix}-totp-confirm`}>
                      Bước 2: Nhập mã 6 số từ ứng dụng *
                    </label>
                    <input
                      id={`${idPrefix}-totp-confirm`}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      className="admin-input"
                      placeholder="000000"
                      maxLength={8}
                      required
                      value={confirmCode}
                      onChange={(e) => setConfirmCode(e.target.value)}
                    />
                  </div>
                  <button
                    type="submit"
                    className="button button-primary button-small"
                    disabled={busy}
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />{' '}
                    {busy ? 'Đang kích hoạt...' : 'Xác nhận kích hoạt MFA'}
                  </button>
                </form>
              </div>
            )}

            {/* One-time Recovery codes display */}
            {recoveryCodes && recoveryCodes.length > 0 && (
              <div
                role="status"
                style={{
                  padding: '16px',
                  borderRadius: '10px',
                  border: '1px solid var(--portal-warning-border)',
                  background: 'var(--portal-warning-bg)',
                  display: 'grid',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <ShieldAlert
                    size={18}
                    style={{ color: 'var(--portal-warning)' }}
                    aria-hidden="true"
                  />
                  <strong>Bộ mã khôi phục 1 lần (chỉ hiển thị duy nhất lúc này)</strong>
                </div>
                <p className="admin-sub" style={{ margin: 0, color: 'var(--text)' }}>
                  Hãy lưu lại ngay vào trình quản lý mật khẩu hoặc in cất nơi an toàn. Bạn cần mã
                  này nếu mất điện thoại cài Authenticator.
                </p>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
                    gap: '6px',
                  }}
                >
                  {recoveryCodes.map((rc) => (
                    <code
                      key={rc}
                      className="admin-code-chip"
                      style={{ justifyContent: 'center', padding: '6px 8px' }}
                    >
                      {rc}
                    </code>
                  ))}
                </div>
                <div className="admin-actions-inline">
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => void copyText('recovery', recoveryCodes.join('\n'))}
                  >
                    {copiedKey === 'recovery' ? (
                      <>
                        <Check size={13} aria-hidden="true" /> Đã sao chép tất cả
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" /> Sao chép tất cả
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => downloadRecoveryCodes(recoveryCodes)}
                  >
                    <Download size={13} aria-hidden="true" /> Tải tệp .txt
                  </button>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => setRecoveryCodes(null)}
                  >
                    Tôi đã lưu xong
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* 2. Security Policy & Feature Flags */}
      <section className="admin-panel" style={{ marginBottom: 0 }}>
        <div className="admin-panel-head">
          <div>
            <h2>Chính sách bảo mật &amp; Cờ tính năng</h2>
            <p className="admin-sub" style={{ margin: '4px 0 0' }}>
              Điều chỉnh an toàn các cờ triển khai chống dùng chung tài khoản, ngưỡng thiết bị và
              danh sách IP phòng máy trường học.
            </p>
          </div>
          <div className="admin-panel-head-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={policyQuery.isFetching}
              onClick={() => void policyQuery.refetch()}
            >
              <RefreshCw size={14} aria-hidden="true" /> Tải lại
            </button>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => setConfirmRetentionOpen(true)}
            >
              <Trash2 size={14} aria-hidden="true" /> Dọn dữ liệu hết hạn
            </button>
          </div>
        </div>

        {diagnostics?.validationWarnings?.length ? (
          <div role="status" className="admin-notice admin-notice-error">
            {diagnostics.validationWarnings.join(' ')}
          </div>
        ) : null}

        {policyQuery.isPending ? (
          <p className="admin-sub">Đang tải cấu hình chính sách...</p>
        ) : policyQuery.error ? (
          <div role="alert" className="admin-notice admin-notice-error">
            {policyQuery.error.message}{' '}
            <button
              type="button"
              className="button button-secondary button-small"
              style={{ marginLeft: '8px' }}
              onClick={() => void policyQuery.refetch()}
            >
              Thử lại
            </button>
          </div>
        ) : policyDraft ? (
          <div style={{ display: 'grid', gap: '16px' }}>
            <div style={{ display: 'grid', gap: '8px' }}>
              {POLICY_FLAG_META.map((flag) => (
                <label
                  key={flag.key}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '10px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={policyDraft[flag.key]}
                    disabled={busy}
                    onChange={(e) =>
                      setPolicyDraft((prev) =>
                        prev ? { ...prev, [flag.key]: e.target.checked } : prev,
                      )
                    }
                    style={{ width: '16px', height: '16px', marginTop: '3px', flexShrink: 0 }}
                  />
                  <span style={{ display: 'grid', gap: '2px' }}>
                    <strong style={{ fontSize: '0.86rem' }}>{flag.label}</strong>
                    <span className="admin-sub" style={{ margin: 0 }}>
                      {flag.description}
                    </span>
                  </span>
                </label>
              ))}
            </div>

            <div className="admin-form-grid">
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-max-devices`}>
                  Số thiết bị tin cậy tối đa / tài khoản (1–10)
                </label>
                <input
                  id={`${idPrefix}-max-devices`}
                  type="number"
                  min={1}
                  max={10}
                  className="admin-input"
                  value={policyDraft.maxTrustedDevices}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, maxTrustedDevices: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-max-swaps`}>
                  Lượt tự đổi thiết bị tối đa / 30 ngày (1–20)
                </label>
                <input
                  id={`${idPrefix}-max-swaps`}
                  type="number"
                  min={1}
                  max={20}
                  className="admin-input"
                  value={policyDraft.maxSelfReplacements30d}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, maxSelfReplacements30d: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-challenge-ttl`}>
                  Hạn bước xác minh đăng nhập (giây, 60–3600)
                </label>
                <input
                  id={`${idPrefix}-challenge-ttl`}
                  type="number"
                  min={60}
                  max={3600}
                  className="admin-input"
                  value={policyDraft.challengeTtlSeconds}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, challengeTtlSeconds: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-transfer-ttl`}>
                  Hạn duyệt chuyển máy thi (giây, 60–3600)
                </label>
                <input
                  id={`${idPrefix}-transfer-ttl`}
                  type="number"
                  min={60}
                  max={3600}
                  className="admin-input"
                  value={policyDraft.transferTtlSeconds}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, transferTtlSeconds: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-stepup-ttl`}>
                  Thời hạn hiệu lực Step-up (giây, 60–7200)
                </label>
                <input
                  id={`${idPrefix}-stepup-ttl`}
                  type="number"
                  min={60}
                  max={7200}
                  className="admin-input"
                  value={policyDraft.stepUpTtlSeconds}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, stepUpTtlSeconds: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
              <div className="admin-field">
                <label htmlFor={`${idPrefix}-retention-days`}>
                  Lưu trữ nhật ký giám sát (ngày, 7–365)
                </label>
                <input
                  id={`${idPrefix}-retention-days`}
                  type="number"
                  min={7}
                  max={365}
                  className="admin-input"
                  value={policyDraft.monitoringRetentionDays}
                  onChange={(e) =>
                    setPolicyDraft((prev) =>
                      prev ? { ...prev, monitoringRetentionDays: Number(e.target.value) } : prev,
                    )
                  }
                />
              </div>
            </div>

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-lab-ips`}>
                Danh sách IP / CIDR phòng máy trường học miễn trừ (mỗi dòng 1 mục, tối đa 100)
              </label>
              <textarea
                id={`${idPrefix}-lab-ips`}
                className="admin-textarea admin-textarea-sm"
                placeholder={'VD:\n192.168.10.0/24\n203.113.152.10'}
                value={labPrefixesText}
                onChange={(e) => setLabPrefixesText(e.target.value)}
              />
            </div>

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => {
                  if (serverPolicy) {
                    setPolicyDraft(serverPolicy);
                    setLabPrefixesText(serverPolicy.labIpPrefixes.join('\n'));
                  }
                }}
              >
                Khôi phục giá trị hiện tại
              </button>
              <button
                type="button"
                className="button button-primary button-small"
                disabled={busy}
                onClick={() => setConfirmSavePolicyOpen(true)}
              >
                <CheckCircle2 size={14} aria-hidden="true" /> Lưu chính sách bảo mật
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {/* Dialog: Confirm Regenerate Recovery Codes */}
      <Dialog
        open={regenDialogOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setRegenDialogOpen(false);
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận tạo lại bộ mã khôi phục"
      >
        <div className="admin-modal-head">
          <h2>Tạo lại bộ mã khôi phục MFA</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => setRegenDialogOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="admin-lead">
          Toàn bộ mã khôi phục cũ chưa dùng sẽ bị vô hiệu hóa ngay lập tức và thay bằng bộ mã mới.
          Bạn có chắc muốn tiếp tục?
        </p>
        <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => setRegenDialogOpen(false)}
          >
            Hủy
          </button>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={busy}
            onClick={() => void handleRegenerateCodes()}
          >
            {busy ? 'Đang tạo...' : 'Xác nhận tạo mã mới'}
          </button>
        </div>
      </Dialog>

      {/* Dialog: Disable MFA */}
      <Dialog
        open={disableDialogOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setDisableDialogOpen(false);
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận tắt MFA TOTP"
      >
        <div className="admin-modal-head">
          <h2>Tắt xác thực hai bước (MFA TOTP)</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => setDisableDialogOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={(e) => void handleDisableMfa(e)} style={{ display: 'grid', gap: '12px' }}>
          <p className="admin-lead" style={{ marginBottom: 0 }}>
            Tắt MFA sẽ làm giảm mức độ bảo vệ cho tài khoản quản trị và xóa toàn bộ mã khôi phục
            hiện có.
          </p>
          <div className="admin-field">
            <label htmlFor={`${idPrefix}-disable-mfa-password`}>Mật khẩu hiện tại</label>
            <input
              id={`${idPrefix}-disable-mfa-password`}
              type="password"
              autoComplete="current-password"
              className="admin-input"
              placeholder="Nhập mật khẩu đăng nhập"
              required
              value={disablePassword}
              onChange={(e) => setDisablePassword(e.target.value)}
            />
          </div>
          <div className="admin-field">
            <label htmlFor={`${idPrefix}-disable-mfa-code`}>
              Mã TOTP 6 số hiện tại (hoặc mã khôi phục)
            </label>
            <input
              id={`${idPrefix}-disable-mfa-code`}
              type="text"
              inputMode="numeric"
              className="admin-input"
              placeholder="000000"
              maxLength={32}
              required
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
            />
          </div>
          <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => setDisableDialogOpen(false)}
            >
              Hủy
            </button>
            <button type="submit" className="button button-danger button-small" disabled={busy}>
              {busy ? 'Đang tắt...' : 'Xác nhận tắt MFA'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Dialog: Confirm Save Policy */}
      <Dialog
        open={confirmSavePolicyOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmSavePolicyOpen(false);
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận lưu chính sách bảo mật"
      >
        <div className="admin-modal-head">
          <h2>Xác nhận thay đổi chính sách bảo mật</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => setConfirmSavePolicyOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="admin-lead">
          Thay đổi chính sách sẽ có hiệu lực ngay lập tức đối với các lượt đăng nhập và làm bài mới.
          Bạn có chắc muốn áp dụng?
        </p>
        <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => setConfirmSavePolicyOpen(false)}
          >
            Hủy
          </button>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={busy}
            onClick={() => void handleSavePolicy()}
          >
            {busy ? 'Đang lưu...' : 'Áp dụng chính sách'}
          </button>
        </div>
      </Dialog>

      {/* Dialog: Confirm Retention Cleanup */}
      <Dialog
        open={confirmRetentionOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmRetentionOpen(false);
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận dọn dữ liệu hết hạn"
      >
        <div className="admin-modal-head">
          <h2>Dọn dữ liệu giám sát hết hạn</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => setConfirmRetentionOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="admin-lead">
          Hệ thống sẽ xóa các bản ghi tín hiệu bảo mật, thử thách hết hạn và watermark cũ quá thời
          hạn lưu trữ ({policyDraft?.monitoringRetentionDays ?? 90} ngày). Tiếp tục?
        </p>
        <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy}
            onClick={() => setConfirmRetentionOpen(false)}
          >
            Hủy
          </button>
          <button
            type="button"
            className="button button-primary button-small"
            disabled={busy}
            onClick={() => void handleRunRetention()}
          >
            {busy ? 'Đang dọn...' : 'Chạy dọn dữ liệu'}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
