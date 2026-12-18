'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  History,
  KeyRound,
  Laptop,
  LogOut,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { isSharedDeviceSession } from '@/lib/device-crypto';
import { formatDateTimeShort } from '@/lib/format';
import { Empty, Failure } from '@/components/common';
import { Dialog } from '@/components/ui/dialog';
import type {
  ActiveSessionSummary,
  ExamTransferStatus,
  StudentSecurityHistoryItem,
  StudentSecurityOverview,
  TrustedDeviceSummary,
  TrustedDeviceVerifyMethod,
} from '@/lib/types';

type SecurityHistoryResponse = {
  items: StudentSecurityHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
};

type DeviceActionTarget =
  | { kind: 'REVOKE'; device: TrustedDeviceSummary }
  | { kind: 'LOST'; device: TrustedDeviceSummary };

type SessionActionTarget =
  | { kind: 'SINGLE'; session: ActiveSessionSummary }
  | { kind: 'OTHERS'; count: number };

const VERIFY_METHOD_LABELS: Record<TrustedDeviceVerifyMethod, string> = {
  GOOGLE: 'Xác minh Google',
  ADMIN_RECOVERY: 'Quản trị khôi phục',
  LEGACY_GRACE: 'Chuyển đổi hệ thống',
  PASSKEY: 'Khóa truy cập',
};

const TRANSFER_STATUS_LABELS: Record<ExamTransferStatus, string> = {
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  EXPIRED: 'Hết hạn',
  CONSUMED: 'Đã sử dụng',
};

function isMobileOs(osName: string): boolean {
  return /ios|iphone|ipad|android/i.test(osName);
}

export function StudentSecurityPanel() {
  const queryClient = useQueryClient();
  const idPrefix = useId();

  const [historyPage, setHistoryPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Rename device dialog
  const [renameTarget, setRenameTarget] = useState<TrustedDeviceSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');

  // Revoke / Report Lost device dialog
  const [deviceActionTarget, setDeviceActionTarget] = useState<DeviceActionTarget | null>(null);
  const [deviceActionReason, setDeviceActionReason] = useState('');
  const [deviceActionError, setDeviceActionError] = useState('');

  // Revoke session(s) dialog
  const [sessionActionTarget, setSessionActionTarget] = useState<SessionActionTarget | null>(null);
  const [sessionActionError, setSessionActionError] = useState('');

  const overviewQuery = useQuery({
    queryKey: ['student-security-overview'],
    queryFn: () => api<StudentSecurityOverview>('/security/overview'),
  });

  const historyQuery = useQuery({
    queryKey: ['student-security-history', historyPage],
    queryFn: () =>
      api<SecurityHistoryResponse>(`/security/history?page=${historyPage}&pageSize=10`),
  });

  const historyTotalPages = Math.max(1, Math.ceil((historyQuery.data?.total ?? 0) / 10));
  useEffect(() => {
    if (historyQuery.data && historyPage > historyTotalPages) {
      setHistoryPage(historyTotalPages);
    }
  }, [historyQuery.data, historyPage, historyTotalPages]);

  function invalidateSecurity() {
    void queryClient.invalidateQueries({ queryKey: ['student-security-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['student-security-history'] });
  }

  async function handleRenameSubmit(e: FormEvent) {
    e.preventDefault();
    if (!renameTarget || busy) return;
    const trimmed = renameValue.trim();
    if (trimmed.length < 2) {
      setRenameError('Tên thiết bị phải có ít nhất 2 ký tự.');
      return;
    }
    setBusy(true);
    setRenameError('');
    setNotice(null);
    try {
      await api(`/security/devices/${encodeURIComponent(renameTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ label: trimmed }),
      });
      setNotice({ kind: 'success', text: `Đã đổi tên thiết bị thành "${trimmed}".` });
      setRenameTarget(null);
      setRenameValue('');
      invalidateSecurity();
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Đổi tên thiết bị thất bại.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDeviceAction(e: FormEvent) {
    e.preventDefault();
    if (!deviceActionTarget || busy) return;
    const isLost = deviceActionTarget.kind === 'LOST';
    const trimmedReason =
      deviceActionReason.trim() ||
      (isLost ? 'Học sinh báo mất thiết bị khẩn cấp' : 'Học sinh chủ động thu hồi thiết bị');
    setBusy(true);
    setDeviceActionError('');
    setNotice(null);
    try {
      await api(
        `/security/devices/${encodeURIComponent(deviceActionTarget.device.id)}/revoke`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: trimmedReason,
            lostDevice: isLost,
          }),
        },
      );
      setNotice({
        kind: 'success',
        text: isLost
          ? `Đã khóa khẩn cấp thiết bị "${deviceActionTarget.device.label}" và đăng xuất các phiên liên quan. Khuyến nghị đổi mật khẩu ngay.`
          : `Đã thu hồi thiết bị "${deviceActionTarget.device.label}".`,
      });
      setDeviceActionTarget(null);
      setDeviceActionReason('');
      invalidateSecurity();
    } catch (err) {
      setDeviceActionError(
        err instanceof Error ? err.message : 'Không thể thực hiện thao tác với thiết bị.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSessionAction() {
    if (!sessionActionTarget || busy) return;
    setBusy(true);
    setSessionActionError('');
    setNotice(null);
    try {
      if (sessionActionTarget.kind === 'SINGLE') {
        await api(
          `/security/sessions/${encodeURIComponent(sessionActionTarget.session.id)}/revoke`,
          {
            method: 'POST',
            body: '{}',
          },
        );
        setNotice({
          kind: 'success',
          text: `Đã đăng xuất từ xa phiên trên "${sessionActionTarget.session.deviceLabel}".`,
        });
      } else {
        await api('/security/sessions/revoke-others', {
          method: 'POST',
          body: '{}',
        });
        setNotice({
          kind: 'success',
          text: 'Đã đăng xuất toàn bộ phiên hoạt động trên các thiết bị khác.',
        });
      }
      setSessionActionTarget(null);
      invalidateSecurity();
    } catch (err) {
      setSessionActionError(
        err instanceof Error ? err.message : 'Không thể đăng xuất phiên đã chọn.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (overviewQuery.isPending) {
    return (
      <div className="skeleton-list" role="status" aria-label="Đang tải thông tin thiết bị và bảo mật">
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    );
  }

  if (overviewQuery.error) {
    return (
      <Failure
        message={overviewQuery.error.message}
        onRetry={() => void overviewQuery.refetch()}
      />
    );
  }

  const overview = overviewQuery.data;
  if (!overview) return null;

  const activeDevices = overview.devices.filter((d) => d.status === 'ACTIVE');
  const revokedDevices = overview.devices.filter((d) => d.status === 'REVOKED');
  const otherSessions = overview.sessions.filter(
    (s) => !s.isCurrentSession && s.id !== overview.currentSessionId,
  );
  const sharedModeActive = overview.sharedDevice || isSharedDeviceSession();

  return (
    <div style={{ display: 'grid', gap: '20px' }} data-testid="student-security-panel">
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={notice.kind === 'error' ? 'notice error' : 'notice-warning'}
          style={
            notice.kind === 'success'
              ? {
                  background: 'var(--portal-success-bg)',
                  borderColor: 'var(--portal-success-border)',
                  marginBottom: 0,
                }
              : { marginBottom: 0 }
          }
        >
          {notice.kind === 'success' ? (
            <CheckCircle2 size={18} style={{ color: 'var(--portal-success)' }} aria-hidden="true" />
          ) : (
            <AlertTriangle size={18} aria-hidden="true" />
          )}
          <div>
            <p style={{ margin: 0, color: 'var(--text)' }}>{notice.text}</p>
          </div>
        </div>
      )}

      {sharedModeActive && (
        <div role="status" className="notice-warning" style={{ marginBottom: 0 }}>
          <ShieldAlert size={19} aria-hidden="true" />
          <div>
            <strong>Phiên hiện tại đang chạy ở chế độ máy dùng chung</strong>
            <p>
              Thiết bị này không được lưu vào danh sách máy tin cậy. Khi bạn bấm Đăng xuất, hệ
              thống sẽ tự động xóa toàn bộ bản nháp và dữ liệu cục bộ trên trình duyệt này.
            </p>
          </div>
        </div>
      )}

      {/* Summary strip */}
      <section
        aria-label="Tổng quan bảo mật tài khoản"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: '12px',
        }}
      >
        <div
          style={{
            padding: '16px 18px',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
          }}
        >
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>Thiết bị tin cậy đang dùng</div>
          <strong style={{ display: 'block', fontSize: '1.45rem', marginTop: '4px' }}>
            {activeDevices.length} / {overview.maxTrustedDevices}
          </strong>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: '4px' }}>
            {overview.devicePolicyEnabled
              ? 'Bảo vệ giới hạn thiết bị đang bật'
              : 'Chế độ theo dõi thiết bị'}
          </div>
        </div>

        <div
          style={{
            padding: '16px 18px',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
          }}
        >
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>Phiên đang hoạt động</div>
          <strong style={{ display: 'block', fontSize: '1.45rem', marginTop: '4px' }}>
            {overview.sessions.length}
          </strong>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: '4px' }}>
            {otherSessions.length > 0
              ? `Có ${otherSessions.length} phiên trên thiết bị khác`
              : 'Chỉ có phiên hiện tại'}
          </div>
        </div>

        <div
          style={{
            padding: '16px 18px',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
          }}
        >
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
            Hạn mức tự thay máy ({overview.quota.windowDays} ngày)
          </div>
          <strong style={{ display: 'block', fontSize: '1.45rem', marginTop: '4px' }}>
            Còn {overview.quota.remaining} / {overview.quota.limit}
          </strong>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: '4px' }}>
            Báo mất máy khẩn cấp luôn khả dụng, không bị giới hạn.
          </div>
        </div>
      </section>

      {/* 1. Active sessions */}
      <section
        aria-labelledby={`${idPrefix}-sessions-heading`}
        style={{
          padding: '18px 20px',
          borderRadius: 'var(--radius-card)',
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'grid',
          gap: '14px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
          }}
        >
          <div>
            <h2 id={`${idPrefix}-sessions-heading`} style={{ margin: 0, fontSize: '1.05rem' }}>
              Phiên đăng nhập đang hoạt động ({overview.sessions.length})
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '0.84rem' }}>
              Kiểm tra các máy đang đăng nhập tài khoản của bạn và đăng xuất từ xa nếu thấy bất
              thường.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={overviewQuery.isFetching}
              onClick={() => void overviewQuery.refetch()}
            >
              <RefreshCw size={14} aria-hidden="true" /> Làm mới
            </button>
            {otherSessions.length > 0 && (
              <button
                type="button"
                className="button button-danger button-small"
                disabled={busy}
                onClick={() => {
                  setSessionActionError('');
                  setSessionActionTarget({ kind: 'OTHERS', count: otherSessions.length });
                }}
              >
                <LogOut size={14} aria-hidden="true" /> Đăng xuất tất cả thiết bị khác (
                {otherSessions.length})
              </button>
            )}
          </div>
        </div>

        {overview.sessions.length > 0 ? (
          <div style={{ display: 'grid', gap: '10px' }}>
            {overview.sessions.map((session) => {
              const isCurrent =
                Boolean(session.isCurrentSession) || session.id === overview.currentSessionId;
              return (
                <article
                  key={session.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px 14px',
                    padding: '12px 14px',
                    borderRadius: '8px',
                    border: `1px solid ${isCurrent ? 'var(--primary)' : 'var(--border)'}`,
                    background: isCurrent ? 'var(--soft-blue)' : 'var(--background)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 240px', display: 'grid', gap: '4px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <strong>{session.deviceLabel || 'Trình duyệt web'}</strong>
                      {isCurrent && (
                        <span className="status-badge status-badge-done">Máy hiện tại</span>
                      )}
                      {session.isSharedDevice && (
                        <span className="status-badge">Máy dùng chung</span>
                      )}
                      {session.hasActiveExam && (
                        <span className="status-badge status-badge-progress">
                          Đang làm bài{session.activeExamTitle ? `: ${session.activeExamTitle}` : ''}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                      {[
                        session.ipPrefix ? `IP ${session.ipPrefix}` : null,
                        `Đăng nhập: ${formatDateTimeShort(session.createdAt)}`,
                        session.lastSeenAt
                          ? `Hoạt động gần nhất: ${formatDateTimeShort(session.lastSeenAt)}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  {!isCurrent && (
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => {
                        setSessionActionError('');
                        setSessionActionTarget({ kind: 'SINGLE', session });
                      }}
                    >
                      <LogOut size={14} aria-hidden="true" /> Đăng xuất từ xa
                    </button>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <Empty
            title="Chưa có phiên đăng nhập nào"
            description="Danh sách phiên đang hoạt động sẽ xuất hiện tại đây."
          />
        )}
      </section>

      {/* 2. Trusted devices */}
      <section
        aria-labelledby={`${idPrefix}-devices-heading`}
        style={{
          padding: '18px 20px',
          borderRadius: 'var(--radius-card)',
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'grid',
          gap: '14px',
        }}
      >
        <div>
          <h2 id={`${idPrefix}-devices-heading`} style={{ margin: 0, fontSize: '1.05rem' }}>
            Thiết bị tin cậy ({activeDevices.length} / {overview.maxTrustedDevices})
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: '0.84rem' }}>
            Bạn có thể đổi tên dễ nhớ, thu hồi máy cũ hoặc báo mất máy khẩn cấp nếu thiết bị bị
            thất lạc.
          </p>
        </div>

        {activeDevices.length > 0 ? (
          <div style={{ display: 'grid', gap: '10px' }}>
            {activeDevices.map((device) => {
              const isCurrent =
                Boolean(device.isCurrentDevice) || device.id === overview.currentDeviceId;
              const Icon = isMobileOs(device.osName) ? Smartphone : Laptop;
              return (
                <article
                  key={device.id}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px 16px',
                    padding: '14px',
                    borderRadius: '8px',
                    border: `1px solid ${isCurrent ? 'var(--primary)' : 'var(--border)'}`,
                    background: isCurrent ? 'var(--soft-blue)' : 'var(--background)',
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 260px', display: 'grid', gap: '4px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                      <Icon size={16} aria-hidden="true" style={{ color: 'var(--primary)' }} />
                      <strong>{device.label}</strong>
                      {isCurrent && (
                        <span className="status-badge status-badge-done">Máy hiện tại</span>
                      )}
                      {device.hasPopKey && (
                        <span className="status-badge status-badge-progress">
                          <KeyRound size={11} aria-hidden="true" /> Khóa thiết bị P-256
                        </span>
                      )}
                      {device.hasActiveSession && (
                        <span className="status-badge">Đang trực tuyến</span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                      {[
                        device.browserName,
                        device.osName,
                        VERIFY_METHOD_LABELS[device.verifiedVia] ?? device.verifiedVia,
                        device.lastIpPrefix ? `IP ${device.lastIpPrefix}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                      Đăng ký: {formatDateTimeShort(device.createdAt)} · Hoạt động gần nhất:{' '}
                      {formatDateTimeShort(device.lastSeenAt)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => {
                        setRenameTarget(device);
                        setRenameValue(device.label);
                        setRenameError('');
                      }}
                    >
                      <Pencil size={13} aria-hidden="true" /> Đổi tên
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => {
                        setDeviceActionError('');
                        setDeviceActionReason('');
                        setDeviceActionTarget({ kind: 'REVOKE', device });
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" /> Thu hồi thiết bị
                    </button>
                    <button
                      type="button"
                      className="button button-danger button-small"
                      disabled={busy}
                      onClick={() => {
                        setDeviceActionError('');
                        setDeviceActionReason('');
                        setDeviceActionTarget({ kind: 'LOST', device });
                      }}
                    >
                      <ShieldAlert size={13} aria-hidden="true" /> Báo mất máy khẩn cấp
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <Empty
            title="Chưa có thiết bị tin cậy nào được lưu"
            description="Thiết bị cá nhân của bạn sẽ được lưu lại khi đăng nhập không ở chế độ máy dùng chung."
            icon={<ShieldCheck size={30} aria-hidden="true" />}
          />
        )}

        {revokedDevices.length > 0 && (
          <details style={{ marginTop: '4px' }}>
            <summary
              style={{
                cursor: 'pointer',
                fontSize: '0.86rem',
                fontWeight: 600,
                color: 'var(--muted)',
              }}
            >
              Thiết bị đã thu hồi gần đây ({revokedDevices.length})
            </summary>
            <div style={{ display: 'grid', gap: '8px', marginTop: '10px' }}>
              {revokedDevices.map((d) => (
                <div
                  key={d.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    fontSize: '0.82rem',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                    <strong>{d.label}</strong>
                    <span className="status-badge">Đã thu hồi</span>
                    {d.revokedAt && (
                      <span style={{ color: 'var(--muted)' }}>
                        lúc {formatDateTimeShort(d.revokedAt)}
                      </span>
                    )}
                  </div>
                  {d.revokedReason && (
                    <div style={{ color: 'var(--muted)', marginTop: '2px' }}>
                      Lý do: {d.revokedReason}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* 3. Recent exam transfer requests (if any) */}
      {overview.transferRequests.length > 0 && (
        <section
          aria-labelledby={`${idPrefix}-transfers-heading`}
          style={{
            padding: '18px 20px',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'grid',
            gap: '12px',
          }}
        >
          <h2 id={`${idPrefix}-transfers-heading`} style={{ margin: 0, fontSize: '1.05rem' }}>
            Yêu cầu chuyển máy khi đang thi ({overview.transferRequests.length})
          </h2>
          <div style={{ display: 'grid', gap: '8px' }}>
            {overview.transferRequests.map((tr) => (
              <div
                key={tr.id}
                style={{
                  padding: '12px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  background: 'var(--background)',
                  display: 'grid',
                  gap: '4px',
                  fontSize: '0.84rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px',
                  }}
                >
                  <strong>{tr.examTitle}</strong>
                  <span
                    className={`status-badge ${
                      tr.status === 'APPROVED' || tr.status === 'CONSUMED'
                        ? 'status-badge-done'
                        : tr.status === 'PENDING'
                          ? 'status-badge-progress'
                          : ''
                    }`}
                  >
                    {TRANSFER_STATUS_LABELS[tr.status] ?? tr.status}
                  </span>
                </div>
                <div style={{ color: 'var(--muted)' }}>
                  Lý do: {tr.reason} · Gửi lúc {formatDateTimeShort(tr.createdAt)}
                </div>
                {tr.reviewNote && (
                  <div style={{ color: 'var(--text)' }}>
                    Phản hồi duyệt: {tr.reviewNote}
                    {tr.approvedByName ? ` (${tr.approvedByName})` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Security history */}
      <section
        aria-labelledby={`${idPrefix}-history-heading`}
        style={{
          padding: '18px 20px',
          borderRadius: 'var(--radius-card)',
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          display: 'grid',
          gap: '14px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <History size={18} style={{ color: 'var(--primary)' }} aria-hidden="true" />
            <h2 id={`${idPrefix}-history-heading`} style={{ margin: 0, fontSize: '1.05rem' }}>
              Lịch sử bảo mật
              {historyQuery.data ? ` (${historyQuery.data.total})` : ''}
            </h2>
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={historyQuery.isFetching}
            onClick={() => void historyQuery.refetch()}
          >
            <RefreshCw size={14} aria-hidden="true" /> Tải lại
          </button>
        </div>

        {historyQuery.isPending ? (
          <div className="skeleton-list" role="status" aria-label="Đang tải lịch sử bảo mật">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
        ) : historyQuery.error ? (
          <Failure
            message={historyQuery.error.message}
            onRetry={() => void historyQuery.refetch()}
          />
        ) : historyQuery.data?.items.length ? (
          <>
            <div style={{ display: 'grid', gap: '8px' }}>
              {historyQuery.data.items.map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--background)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    gap: '4px 12px',
                  }}
                >
                  <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                    <strong style={{ fontSize: '0.88rem' }}>{item.titleVi}</strong>
                    {item.detailVi && (
                      <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: '2px' }}>
                        {item.detailVi}
                      </div>
                    )}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                    {formatDateTimeShort(item.createdAt)}
                    {item.ipPrefix ? ` · IP ${item.ipPrefix}` : ''}
                  </div>
                </div>
              ))}
            </div>

            {historyTotalPages > 1 && (
              <nav className="pagination" aria-label="Phân trang lịch sử bảo mật">
                <button
                  type="button"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage((p) => p - 1)}
                  aria-label="Trang trước"
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <span>
                  Trang {historyPage} / {historyTotalPages}
                </span>
                <button
                  type="button"
                  disabled={historyPage >= historyTotalPages}
                  onClick={() => setHistoryPage((p) => p + 1)}
                  aria-label="Trang sau"
                >
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </nav>
            )}
          </>
        ) : (
          <Empty
            title="Chưa có sự kiện bảo mật nào"
            description="Các hoạt động đăng nhập, xác minh thiết bị và thu hồi phiên sẽ được ghi nhận tại đây."
          />
        )}
      </section>

      {/* Dialog: Rename device */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setRenameTarget(null);
            setRenameError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Đổi tên thiết bị"
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '12px',
          }}
        >
          <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Đổi tên thiết bị</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={() => setRenameTarget(null)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <form onSubmit={(e) => void handleRenameSubmit(e)} style={{ display: 'grid', gap: '12px' }}>
          <label htmlFor={`${idPrefix}-rename-device`} style={{ display: 'grid', gap: '6px' }}>
            <span style={{ fontSize: '0.86rem', fontWeight: 600 }}>Tên gợi nhớ cho thiết bị</span>
            <input
              id={`${idPrefix}-rename-device`}
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              placeholder="VD: Laptop học tập ở nhà"
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-control)',
                background: 'var(--surface)',
                color: 'var(--text)',
              }}
            />
          </label>
          {renameError && (
            <div role="alert" className="notice error">
              <p style={{ margin: 0 }}>{renameError}</p>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={busy}
              onClick={() => setRenameTarget(null)}
            >
              Hủy
            </button>
            <button type="submit" className="button button-primary button-small" disabled={busy}>
              {busy ? 'Đang lưu...' : 'Lưu tên mới'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Dialog: Revoke or Report Lost device */}
      <Dialog
        open={Boolean(deviceActionTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDeviceActionTarget(null);
            setDeviceActionError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title={
          deviceActionTarget?.kind === 'LOST'
            ? 'Xác nhận báo mất máy khẩn cấp'
            : 'Xác nhận thu hồi thiết bị'
        }
      >
        {deviceActionTarget && (
          <form
            onSubmit={(e) => void handleConfirmDeviceAction(e)}
            style={{ display: 'grid', gap: '12px' }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>
                {deviceActionTarget.kind === 'LOST'
                  ? 'Báo mất máy khẩn cấp'
                  : 'Thu hồi thiết bị tin cậy'}
              </h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setDeviceActionTarget(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <p style={{ margin: 0, fontSize: '0.88rem' }}>
              {deviceActionTarget.kind === 'LOST' ? (
                <>
                  Hệ thống sẽ lập tức thu hồi thiết bị{' '}
                  <strong>{deviceActionTarget.device.label}</strong> và đăng xuất mọi phiên đăng
                  nhập trên máy đó. Thao tác báo mất máy <strong>không tính vào hạn mức tự thay máy</strong>
                  . Sau khi xác nhận, bạn nên đổi mật khẩu tài khoản ngay.
                </>
              ) : (
                <>
                  Bạn có chắc muốn thu hồi thiết bị{' '}
                  <strong>{deviceActionTarget.device.label}</strong>? Các phiên đăng nhập đang mở
                  trên thiết bị này cũng sẽ bị đăng xuất.
                </>
              )}
            </p>

            <label
              htmlFor={`${idPrefix}-device-revoke-reason`}
              style={{ display: 'grid', gap: '6px' }}
            >
              <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                Ghi chú lý do {deviceActionTarget.kind === 'LOST' ? '(khuyến nghị)' : '(tùy chọn)'}
              </span>
              <input
                id={`${idPrefix}-device-revoke-reason`}
                type="text"
                maxLength={240}
                placeholder={
                  deviceActionTarget.kind === 'LOST'
                    ? 'VD: Làm rơi điện thoại / máy bị hỏng màn hình'
                    : 'VD: Không còn sử dụng máy tính này'
                }
                value={deviceActionReason}
                onChange={(e) => setDeviceActionReason(e.target.value)}
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-control)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                }}
              />
            </label>

            {deviceActionError && (
              <div role="alert" className="notice error">
                <p style={{ margin: 0 }}>{deviceActionError}</p>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => setDeviceActionTarget(null)}
              >
                Hủy
              </button>
              <button
                type="submit"
                className={`button button-small ${
                  deviceActionTarget.kind === 'LOST' ? 'button-danger' : 'button-primary'
                }`}
                disabled={busy}
              >
                {busy
                  ? 'Đang xử lý...'
                  : deviceActionTarget.kind === 'LOST'
                    ? 'Xác nhận khóa máy ngay'
                    : 'Xác nhận thu hồi'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Dialog: Revoke remote session(s) */}
      <Dialog
        open={Boolean(sessionActionTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setSessionActionTarget(null);
            setSessionActionError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận đăng xuất từ xa"
      >
        {sessionActionTarget && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <h2 style={{ margin: 0, fontSize: '1.1rem' }}>
                {sessionActionTarget.kind === 'OTHERS'
                  ? 'Đăng xuất tất cả thiết bị khác'
                  : 'Đăng xuất phiên từ xa'}
              </h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setSessionActionTarget(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: '0.88rem' }}>
              {sessionActionTarget.kind === 'OTHERS' ? (
                <>
                  Bạn có chắc muốn đăng xuất ngay <strong>{sessionActionTarget.count}</strong> phiên
                  đang hoạt động trên các thiết bị khác? Phiên hiện tại của bạn vẫn được giữ nguyên.
                </>
              ) : (
                <>
                  Đăng xuất ngay phiên trên{' '}
                  <strong>{sessionActionTarget.session.deviceLabel}</strong>? Nếu thiết bị đó đang
                  mở trang làm bài, phiên sẽ bị ngắt ngay lập tức.
                </>
              )}
            </p>
            {sessionActionError && (
              <div role="alert" className="notice error">
                <p style={{ margin: 0 }}>{sessionActionError}</p>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => setSessionActionTarget(null)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="button button-danger button-small"
                disabled={busy}
                onClick={() => void handleConfirmSessionAction()}
              >
                {busy ? 'Đang đăng xuất...' : 'Xác nhận đăng xuất'}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
