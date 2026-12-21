'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Fingerprint,
  Laptop,
  LogOut,
  MailWarning,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  User as UserIcon,
  X,
  XCircle,
} from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';
import { Dialog } from '@/components/ui/dialog';
import { AdminStepUpDialog } from './admin-step-up-dialog';
import { SecurityMfaPolicyTab } from './security-mfa-policy-tab';
import type {
  ActiveSessionSummary,
  AdminSecurityOverview,
  DeviceChangeQuotaSummary,
  ExamTransferRequestSummary,
  ExamTransferStatus,
  GoogleEmailAuditResponse,
  SecurityAlertStatus,
  SecurityRiskAlertSummary,
  SecurityRiskSeverity,
  TrustedDeviceSummary,
  WatermarkLookupResult,
} from '@/lib/types';
import {
  formatExamCode,
  MODE_LABELS,
  WATERMARK_RESOURCE_LABELS,
} from '../../../../../packages/exam-config/src/index';

type SecuritySubTab =
  'transfers' | 'sessions' | 'alerts' | 'watermark' | 'google-audit' | 'mfa-policy';

type PaginatedResponse<T> = {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  pendingCount?: number;
};

type AdminUserDevicesResponse = {
  user?: {
    id: string;
    username: string;
    fullName: string;
    className: string | null;
  };
  devices?: TrustedDeviceSummary[];
  items?: TrustedDeviceSummary[];
  quota?: DeviceChangeQuotaSummary;
  activeSessions?: ActiveSessionSummary[];
};

function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

const TRANSFER_STATUS_LABELS: Record<ExamTransferStatus, string> = {
  PENDING: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  EXPIRED: 'Hết hạn',
  CONSUMED: 'Đã sử dụng',
};

const SEVERITY_LABELS: Record<SecurityRiskSeverity, string> = {
  CRITICAL: 'Nghiêm trọng',
  HIGH: 'Cao',
  MEDIUM: 'Trung bình',
  LOW: 'Thấp',
};

const ALERT_STATUS_LABELS: Record<SecurityAlertStatus, string> = {
  OPEN: 'Đang mở',
  ACKNOWLEDGED: 'Đã tiếp nhận',
  RESOLVED: 'Đã xử lý',
  FALSE_POSITIVE: 'Báo nhầm',
};

const CONFIDENCE_LABELS: Record<'LOW' | 'MEDIUM' | 'HIGH', string> = {
  LOW: 'Thấp',
  MEDIUM: 'Trung bình',
  HIGH: 'Cao',
};

function severityTagClass(severity: SecurityRiskSeverity): string {
  if (severity === 'CRITICAL' || severity === 'HIGH') return 'admin-tag-danger';
  if (severity === 'MEDIUM') return 'admin-tag-warning';
  return 'admin-tag-muted';
}

function transferStatusTagClass(status: ExamTransferStatus): string {
  if (status === 'PENDING') return 'admin-tag-warning';
  if (status === 'APPROVED' || status === 'CONSUMED') return 'admin-tag-success';
  if (status === 'REJECTED') return 'admin-tag-danger';
  return 'admin-tag-muted';
}

export function SecurityPanel({
  isSuperAdmin,
  onOpenStudentProfile,
}: {
  isSuperAdmin: boolean;
  onOpenStudentProfile?: (userId: string) => void;
}) {
  const queryClient = useQueryClient();
  const idPrefix = useId();

  const [subTab, setSubTab] = useState<SecuritySubTab>('transfers');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Step-up dialog orchestration
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [stepUpReason, setStepUpReason] = useState('');
  const pendingStepUpRef = useRef<{
    retry: () => Promise<void>;
    cancel: () => void;
  } | null>(null);

  // Sub-tab 1: Transfer queue
  const [transferStatus, setTransferStatus] = useState<
    'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CONSUMED' | 'ALL'
  >('PENDING');
  const [transferSearch, setTransferSearch] = useState('');
  const debouncedTransferSearch = useDebouncedValue(transferSearch, 300);
  const [transferPage, setTransferPage] = useState(1);
  const [transferModal, setTransferModal] = useState<{
    action: 'APPROVE' | 'REJECT';
    item: ExamTransferRequestSummary;
  } | null>(null);
  const [transferNote, setTransferNote] = useState('');
  const [transferModalError, setTransferModalError] = useState('');

  // Sub-tab 2: Active sessions & Device recovery
  const [sessionSearch, setSessionSearch] = useState('');
  const debouncedSessionSearch = useDebouncedValue(sessionSearch, 300);
  const [onlyMultiDevice, setOnlyMultiDevice] = useState(false);
  const [sessionPage, setSessionPage] = useState(1);
  const [revokeSessionModal, setRevokeSessionModal] = useState<
    | { kind: 'SINGLE'; session: ActiveSessionSummary }
    | { kind: 'USER_ALL'; userId: string; displayName: string }
    | null
  >(null);
  const [revokeSessionReason, setRevokeSessionReason] = useState('');
  const [revokeSessionError, setRevokeSessionError] = useState('');

  // Student device recovery modal & offline lookup
  const [recoveryStudentQuery, setRecoveryStudentQuery] = useState('');
  const debouncedRecoveryStudentQuery = useDebouncedValue(recoveryStudentQuery, 300);
  const [recoveryUser, setRecoveryUser] = useState<{
    userId: string;
    fullName: string;
    username?: string;
  } | null>(null);
  const [recoveryAction, setRecoveryAction] = useState<
    'REVOKE_LOST_DEVICE' | 'RESET_ALL_DEVICES' | 'GRANT_RECOVERY_BYPASS'
  >('REVOKE_LOST_DEVICE');
  const [recoveryDeviceId, setRecoveryDeviceId] = useState('');
  const [recoveryReason, setRecoveryReason] = useState('');
  const [recoveryError, setRecoveryError] = useState('');

  // Sub-tab 3: Risk alerts
  const [alertStatus, setAlertStatus] = useState<
    'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE' | 'ALL'
  >('OPEN');
  const [alertSeverity, setAlertSeverity] = useState<'ALL' | SecurityRiskSeverity>('ALL');
  const [alertSearch, setAlertSearch] = useState('');
  const debouncedAlertSearch = useDebouncedValue(alertSearch, 300);
  const [alertPage, setAlertPage] = useState(1);
  const [expandedAlertIds, setExpandedAlertIds] = useState<string[]>([]);
  const [alertActionModal, setAlertActionModal] = useState<{
    alert: SecurityRiskAlertSummary;
    targetStatus: 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE';
  } | null>(null);
  const [alertActionNote, setAlertActionNote] = useState('');
  const [alertActionError, setAlertActionError] = useState('');

  // Sub-tab 4: Watermark lookup
  const [traceCode, setTraceCode] = useState('');
  const [lookupReason, setLookupReason] = useState('');
  const [watermarkResult, setWatermarkResult] = useState<WatermarkLookupResult | null>(null);
  const [watermarkError, setWatermarkError] = useState('');

  // Sub-tab 5: Google email audit (Item 003)
  const [googleFilter, setGoogleFilter] = useState<
    'ALL' | 'MISMATCH' | 'MULTI_EMAIL_PROFILE' | 'UNVERIFIED_ONLY' | 'MISSING_BOTH'
  >('ALL');
  const [googleSearch, setGoogleSearch] = useState('');
  const debouncedGoogleSearch = useDebouncedValue(googleSearch, 300);
  const [googlePage, setGooglePage] = useState(1);

  useEffect(() => {
    if (!isSuperAdmin && subTab !== 'transfers') {
      setSubTab('transfers');
    }
  }, [isSuperAdmin, subTab]);

  // Overview query
  const overviewQuery = useQuery({
    queryKey: ['admin-security-overview'],
    queryFn: () => api<AdminSecurityOverview>('/admin/security/overview'),
    refetchInterval: 30_000,
  });

  // Sub-tab 1 query: Transfer requests
  const transfersQuery = useQuery({
    queryKey: ['admin-security-transfers', transferStatus, debouncedTransferSearch, transferPage],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(transferPage),
        pageSize: '20',
      });
      if (transferStatus !== 'ALL') sp.set('status', transferStatus);
      if (debouncedTransferSearch.trim()) sp.set('q', debouncedTransferSearch.trim());
      return api<PaginatedResponse<ExamTransferRequestSummary>>(
        `/admin/security/transfer-requests?${sp.toString()}`,
      );
    },
    enabled: subTab === 'transfers',
    refetchInterval: 15_000,
  });

  // Sub-tab 2 query: Active sessions
  const sessionsQuery = useQuery({
    queryKey: ['admin-security-sessions', debouncedSessionSearch, onlyMultiDevice, sessionPage],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(sessionPage),
        pageSize: '25',
      });
      if (debouncedSessionSearch.trim()) sp.set('q', debouncedSessionSearch.trim());
      if (onlyMultiDevice) sp.set('onlyMultiDevice', 'true');
      return api<PaginatedResponse<ActiveSessionSummary>>(
        `/admin/security/sessions?${sp.toString()}`,
      );
    },
    enabled: isSuperAdmin && subTab === 'sessions',
    refetchInterval: 30_000,
  });

  // Recovery dialog: fetch student's devices
  const recoveryDevicesQuery = useQuery({
    queryKey: ['admin-security-user-devices', recoveryUser?.userId],
    queryFn: () =>
      api<AdminUserDevicesResponse>(
        `/admin/security/users/${encodeURIComponent(recoveryUser!.userId)}/devices`,
      ),
    enabled: isSuperAdmin && Boolean(recoveryUser?.userId),
  });

  // Offline student lookup for broken/lost device recovery
  const recoveryLookupQuery = useQuery({
    queryKey: ['admin-security-recovery-lookup', debouncedRecoveryStudentQuery],
    queryFn: () => {
      const sp = new URLSearchParams({
        q: debouncedRecoveryStudentQuery.trim(),
        page: '1',
        pageSize: '8',
      });
      return api<{
        items: Array<{
          id: string;
          username: string;
          fullName: string;
          className: string | null;
          roles: string[];
        }>;
      }>(`/admin/users?${sp.toString()}`);
    },
    enabled:
      isSuperAdmin && subTab === 'sessions' && debouncedRecoveryStudentQuery.trim().length >= 2,
  });

  // Sub-tab 3 query: Risk alerts
  const alertsQuery = useQuery({
    queryKey: [
      'admin-security-alerts',
      alertStatus,
      alertSeverity,
      debouncedAlertSearch,
      alertPage,
    ],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(alertPage),
        pageSize: '20',
      });
      if (alertStatus !== 'ALL') sp.set('status', alertStatus);
      if (alertSeverity !== 'ALL') sp.set('severity', alertSeverity);
      if (debouncedAlertSearch.trim()) sp.set('q', debouncedAlertSearch.trim());
      return api<PaginatedResponse<SecurityRiskAlertSummary>>(
        `/admin/security/alerts?${sp.toString()}`,
      );
    },
    enabled: isSuperAdmin && subTab === 'alerts',
    refetchInterval: 30_000,
  });

  // Sub-tab 5 query: Google email audit
  const googleAuditQuery = useQuery({
    queryKey: ['admin-security-google-audit', googleFilter, debouncedGoogleSearch, googlePage],
    queryFn: () => {
      const sp = new URLSearchParams({
        page: String(googlePage),
        pageSize: '25',
      });
      if (googleFilter !== 'ALL') sp.set('filter', googleFilter);
      if (debouncedGoogleSearch.trim()) sp.set('q', debouncedGoogleSearch.trim());
      return api<GoogleEmailAuditResponse>(`/admin/security/google-email-audit?${sp.toString()}`);
    },
    enabled: isSuperAdmin && subTab === 'google-audit',
  });

  const transferTotalPages = Math.max(1, Math.ceil((transfersQuery.data?.total ?? 0) / 20));
  const sessionTotalPages = Math.max(1, Math.ceil((sessionsQuery.data?.total ?? 0) / 25));
  const alertTotalPages = Math.max(1, Math.ceil((alertsQuery.data?.total ?? 0) / 20));
  const googleTotalPages = Math.max(1, Math.ceil((googleAuditQuery.data?.total ?? 0) / 25));

  useEffect(() => {
    if (transfersQuery.data && transferPage > transferTotalPages)
      setTransferPage(transferTotalPages);
  }, [transfersQuery.data, transferPage, transferTotalPages]);

  useEffect(() => {
    if (sessionsQuery.data && sessionPage > sessionTotalPages) setSessionPage(sessionTotalPages);
  }, [sessionsQuery.data, sessionPage, sessionTotalPages]);

  useEffect(() => {
    if (alertsQuery.data && alertPage > alertTotalPages) setAlertPage(alertTotalPages);
  }, [alertsQuery.data, alertPage, alertTotalPages]);

  useEffect(() => {
    if (googleAuditQuery.data && googlePage > googleTotalPages) setGooglePage(googleTotalPages);
  }, [googleAuditQuery.data, googlePage, googleTotalPages]);

  function invalidateAllSecurity() {
    void queryClient.invalidateQueries({ queryKey: ['admin-security-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-badge'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-transfers'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-sessions'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-alerts'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-user-devices'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-security-google-audit'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-mfa-status'] });
  }

  async function runWithStepUp<T>(actionLabel: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STEP_UP_REQUIRED') {
        return new Promise<T | null>((resolve, reject) => {
          pendingStepUpRef.current = {
            retry: async () => {
              try {
                const retryRes = await fn();
                resolve(retryRes);
              } catch (retryErr) {
                reject(retryErr);
              }
            },
            cancel: () => resolve(null),
          };
          setStepUpReason(actionLabel);
          setStepUpOpen(true);
        });
      }
      throw err;
    }
  }

  function handleStepUpClose() {
    setStepUpOpen(false);
    const pending = pendingStepUpRef.current;
    pendingStepUpRef.current = null;
    pending?.cancel();
  }

  function handleStepUpVerified() {
    setStepUpOpen(false);
    void queryClient.invalidateQueries({ queryKey: ['admin-security-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-mfa-status'] });
    const pending = pendingStepUpRef.current;
    pendingStepUpRef.current = null;
    if (pending) {
      void pending.retry();
    } else {
      setNotice({ kind: 'success', text: 'Đã hoàn tất xác thực bổ sung (Step-up).' });
    }
  }

  // Sub-tab 1 handler: Approve / Reject exam transfer
  async function handleConfirmTransferAction(e: FormEvent) {
    e.preventDefault();
    if (!transferModal || busy) return;
    setBusy(true);
    setTransferModalError('');
    setNotice(null);
    const endpoint =
      transferModal.action === 'APPROVE'
        ? `/admin/security/transfer-requests/${encodeURIComponent(transferModal.item.id)}/approve`
        : `/admin/security/transfer-requests/${encodeURIComponent(transferModal.item.id)}/reject`;
    const trimmedNote = transferNote.trim();
    try {
      const res = await runWithStepUp(
        transferModal.action === 'APPROVE'
          ? 'Duyệt yêu cầu chuyển máy thi'
          : 'Từ chối yêu cầu chuyển máy thi',
        () =>
          api(endpoint, {
            method: 'POST',
            body: JSON.stringify({ note: trimmedNote }),
          }),
      );
      if (res === null) return;
      setNotice({
        kind: 'success',
        text:
          transferModal.action === 'APPROVE'
            ? `Đã duyệt chuyển máy thi cho học sinh "${transferModal.item.student.fullName}".`
            : `Đã từ chối yêu cầu chuyển máy thi của học sinh "${transferModal.item.student.fullName}".`,
      });
      setTransferModal(null);
      setTransferNote('');
      invalidateAllSecurity();
    } catch (err) {
      setTransferModalError(
        err instanceof Error ? err.message : 'Xử lý yêu cầu chuyển máy thất bại.',
      );
    } finally {
      setBusy(false);
    }
  }

  // Sub-tab 2 handler: Revoke session(s)
  async function handleConfirmRevokeSession(e: FormEvent) {
    e.preventDefault();
    if (!revokeSessionModal || busy) return;
    setBusy(true);
    setRevokeSessionError('');
    setNotice(null);
    const trimmedReason = revokeSessionReason.trim() || 'Quản trị viên thu hồi phiên hoạt động';
    try {
      if (revokeSessionModal.kind === 'SINGLE') {
        const res = await runWithStepUp('Thu hồi phiên đăng nhập', () =>
          api(
            `/admin/security/sessions/${encodeURIComponent(revokeSessionModal.session.id)}/revoke`,
            {
              method: 'POST',
              body: JSON.stringify({ reason: trimmedReason }),
            },
          ),
        );
        if (res === null) return;
        setNotice({
          kind: 'success',
          text: `Đã thu hồi phiên trên "${revokeSessionModal.session.deviceLabel}".`,
        });
      } else {
        const res = await runWithStepUp('Thu hồi toàn bộ phiên của người dùng', () =>
          api(
            `/admin/security/users/${encodeURIComponent(revokeSessionModal.userId)}/revoke-sessions`,
            {
              method: 'POST',
              body: JSON.stringify({ reason: trimmedReason }),
            },
          ),
        );
        if (res === null) return;
        setNotice({
          kind: 'success',
          text: `Đã thu hồi tất cả phiên đăng nhập của "${revokeSessionModal.displayName}".`,
        });
      }
      setRevokeSessionModal(null);
      setRevokeSessionReason('');
      invalidateAllSecurity();
    } catch (err) {
      setRevokeSessionError(err instanceof Error ? err.message : 'Thu hồi phiên thất bại.');
    } finally {
      setBusy(false);
    }
  }

  // Sub-tab 2 handler: Device recovery for broken/lost device
  async function handleSubmitDeviceRecovery(e: FormEvent) {
    e.preventDefault();
    if (!recoveryUser || busy) return;
    const trimmedReason = recoveryReason.trim();
    if (trimmedReason.length < 5) {
      setRecoveryError('Vui lòng nhập lý do khôi phục tối thiểu 5 ký tự để ghi nhật ký kiểm toán.');
      return;
    }
    if (recoveryAction === 'REVOKE_LOST_DEVICE' && !recoveryDeviceId) {
      setRecoveryError('Vui lòng chọn thiết bị bị hỏng hoặc thất lạc cần thu hồi.');
      return;
    }
    setBusy(true);
    setRecoveryError('');
    setNotice(null);
    try {
      const res = await runWithStepUp('Khôi phục thiết bị hỏng/mất cho học sinh', () =>
        api(`/admin/security/users/${encodeURIComponent(recoveryUser.userId)}/device-recovery`, {
          method: 'POST',
          body: JSON.stringify({
            action: recoveryAction,
            ...(recoveryAction === 'REVOKE_LOST_DEVICE' ? { deviceId: recoveryDeviceId } : {}),
            reason: trimmedReason,
          }),
        }),
      );
      if (res === null) return;
      setNotice({
        kind: 'success',
        text: `Đã hoàn tất khôi phục thiết bị cho học sinh "${recoveryUser.fullName}".`,
      });
      setRecoveryReason('');
      setRecoveryDeviceId('');
      invalidateAllSecurity();
      void recoveryDevicesQuery.refetch();
    } catch (err) {
      setRecoveryError(err instanceof Error ? err.message : 'Khôi phục thiết bị thất bại.');
    } finally {
      setBusy(false);
    }
  }

  // Sub-tab 3 handler: Update risk alert status
  async function handleConfirmAlertAction(e: FormEvent) {
    e.preventDefault();
    if (!alertActionModal || busy) return;
    setBusy(true);
    setAlertActionError('');
    setNotice(null);
    const trimmedNote = alertActionNote.trim();
    try {
      const res = await runWithStepUp('Cập nhật trạng thái cảnh báo rủi ro', () =>
        api(`/admin/security/alerts/${encodeURIComponent(alertActionModal.alert.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: alertActionModal.targetStatus,
            note: trimmedNote,
          }),
        }),
      );
      if (res === null) return;
      setNotice({
        kind: 'success',
        text: `Đã chuyển cảnh báo của "${alertActionModal.alert.student.fullName}" sang trạng thái "${ALERT_STATUS_LABELS[alertActionModal.targetStatus]}".`,
      });
      setAlertActionModal(null);
      setAlertActionNote('');
      invalidateAllSecurity();
    } catch (err) {
      setAlertActionError(err instanceof Error ? err.message : 'Cập nhật cảnh báo thất bại.');
    } finally {
      setBusy(false);
    }
  }

  // Sub-tab 4 handler: Watermark lookup
  async function handleLookupWatermark(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cleanCode = traceCode.trim();
    const cleanReason = lookupReason.trim();
    if (!cleanCode) {
      setWatermarkError('Vui lòng nhập mã watermark cần tra cứu.');
      return;
    }
    if (cleanReason.length < 5) {
      setWatermarkError('Vui lòng nhập lý do tra cứu tối thiểu 5 ký tự (ghi nhật ký kiểm toán).');
      return;
    }
    setBusy(true);
    setWatermarkError('');
    setWatermarkResult(null);
    try {
      const res = await runWithStepUp('Tra cứu mã Watermark truy vết bài thi', () =>
        api<WatermarkLookupResult>('/admin/security/watermark/lookup', {
          method: 'POST',
          body: JSON.stringify({
            traceCode: cleanCode,
            reason: cleanReason,
          }),
        }),
      );
      if (res === null) return;
      setWatermarkResult(res);
    } catch (err) {
      setWatermarkError(err instanceof Error ? err.message : 'Tra cứu mã watermark thất bại.');
    } finally {
      setBusy(false);
    }
  }

  const overview = overviewQuery.data;
  const recoveryDevices =
    recoveryDevicesQuery.data?.devices ?? recoveryDevicesQuery.data?.items ?? [];
  const activeRecoveryDevices = recoveryDevices.filter((d) => d.status === 'ACTIVE');

  const [unlockingAttemptId, setUnlockingAttemptId] = useState<string | null>(null);
  const proctorLocksQuery = useQuery({
    queryKey: ['proctor-locks'],
    queryFn: () =>
      api<
        Array<{
          attemptId: string;
          studentName: string;
          studentUsername: string;
          className: string | null;
          examTitle: string;
          count: number;
          lastReason: string;
          lockedAt: string;
        }>
      >('/attempts/proctor-locks'),
    refetchInterval: 8000,
  });

  async function handleUnlockProctor(attemptId: string) {
    setUnlockingAttemptId(attemptId);
    try {
      await api(`/attempts/${attemptId}/proctor-unlock`, { method: 'POST' });
      await proctorLocksQuery.refetch();
    } finally {
      setUnlockingAttemptId(null);
    }
  }

  return (
    <div className="admin-section" data-testid="admin-security-panel">
      {proctorLocksQuery.data && proctorLocksQuery.data.length > 0 && (
        <div
          className="admin-card"
          style={{
            marginBottom: '16px',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            background: 'rgba(239, 68, 68, 0.06)',
          }}
        >
          <div className="admin-card-head" style={{ marginBottom: '10px' }}>
            <div>
              <h3 style={{ margin: 0, color: '#f87171' }}>
                Bài thi đang bị khóa do vi phạm quy chế ({proctorLocksQuery.data.length})
              </h3>
              <p className="admin-sub" style={{ margin: '4px 0 0' }}>
                Học sinh vi phạm quá 2 lần (chụp màn hình / chuyển tab / thoát toàn màn hình). Chỉ
                Quản trị viên hoặc Giáo viên duyệt mở khóa mới được làm bài tiếp.
              </p>
            </div>
          </div>
          <div style={{ display: 'grid', gap: '10px' }}>
            {proctorLocksQuery.data.map((item) => (
              <div
                key={item.attemptId}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  padding: '12px 14px',
                  borderRadius: '10px',
                  background: 'var(--surface-elevated, rgba(15, 23, 42, 0.55))',
                  border: '1px solid var(--border, rgba(255,255,255,0.1))',
                }}
              >
                <div>
                  <strong>
                    {item.studentName} ({item.studentUsername})
                    {item.className ? ` · ${item.className}` : ''}
                  </strong>
                  <div className="admin-sub" style={{ marginTop: '2px' }}>
                    Vi phạm {item.count} lần · {item.lastReason}
                  </div>
                </div>
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={unlockingAttemptId === item.attemptId}
                  onClick={() => void handleUnlockProctor(item.attemptId)}
                >
                  {unlockingAttemptId === item.attemptId
                    ? 'Đang mở khóa...'
                    : 'Duyệt mở khóa cho làm tiếp'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* Overview Metrics */}
      {overviewQuery.isPending ? (
        <p className="admin-sub">Đang tải tổng quan bảo mật...</p>
      ) : overviewQuery.error ? (
        <div role="alert" className="admin-notice admin-notice-error">
          {overviewQuery.error.message}{' '}
          <button
            type="button"
            className="button button-secondary button-small"
            style={{ marginLeft: '8px' }}
            onClick={() => void overviewQuery.refetch()}
          >
            Thử lại
          </button>
        </div>
      ) : overview ? (
        <section className="admin-metric-strip" aria-label="Chỉ số bảo mật và chống dùng chung">
          <div className="admin-metric-cell">
            <span>Chờ duyệt chuyển máy thi</span>
            <strong
              style={
                overview.pendingTransferCount > 0 ? { color: 'var(--portal-warning)' } : undefined
              }
            >
              {overview.pendingTransferCount.toLocaleString('vi-VN')}
            </strong>
            <small>{isSuperAdmin ? 'Toàn hệ thống' : 'Trong các lớp bạn phụ trách'}</small>
          </div>
          {isSuperAdmin && (
            <>
              <div className="admin-metric-cell">
                <span>Phiên đang hoạt động</span>
                <strong>{overview.activeSessionCount.toLocaleString('vi-VN')}</strong>
                <small>
                  {overview.distinctActiveUsers.toLocaleString('vi-VN')} tài khoản ·{' '}
                  {overview.multiDeviceUserCount.toLocaleString('vi-VN')} tài khoản nhiều máy
                </small>
              </div>
              <div className="admin-metric-cell">
                <span>Cảnh báo rủi ro đang mở</span>
                <strong
                  style={
                    overview.openAlertCounts.high > 0 ? { color: 'var(--portal-error)' } : undefined
                  }
                >
                  {overview.openAlertCounts.total.toLocaleString('vi-VN')}
                </strong>
                <small>
                  {overview.openAlertCounts.high} cao · {overview.openAlertCounts.medium} trung bình
                  · {overview.openAlertCounts.low} thấp
                </small>
              </div>
              <div className="admin-metric-cell">
                <span>Trạng thái bảo vệ</span>
                <strong>{overview.mfaEnabled ? 'MFA: Bật' : 'MFA: Chưa bật'}</strong>
                <small>
                  {overview.policy.devicePolicyEnabled
                    ? 'Khóa thiết bị: Bật'
                    : 'Khóa thiết bị: Tắt'}{' '}
                  · {overview.policy.examLockEnabled ? 'Khóa thi: Bật' : 'Khóa thi: Tắt'}
                </small>
              </div>
            </>
          )}
        </section>
      ) : null}

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
          style={{ marginBottom: 0 }}
        >
          {notice.text}
        </div>
      )}

      {/* Sub-tab navigation */}
      {isSuperAdmin ? (
        <div
          className="admin-subtabs"
          role="tablist"
          aria-label="Chức năng bảo mật và chống dùng chung"
        >
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'transfers'}
            onClick={() => {
              setSubTab('transfers');
              setNotice(null);
            }}
          >
            Duyệt chuyển máy thi
            {(overview?.pendingTransferCount ?? 0) > 0 && (
              <span className="admin-tag admin-tag-danger">{overview?.pendingTransferCount}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'sessions'}
            onClick={() => {
              setSubTab('sessions');
              setNotice(null);
            }}
          >
            Phiên hoạt động &amp; Thiết bị
          </button>
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'alerts'}
            onClick={() => {
              setSubTab('alerts');
              setNotice(null);
            }}
          >
            Cảnh báo rủi ro
            {(overview?.openAlertCounts.total ?? 0) > 0 && (
              <span
                className={`admin-tag ${
                  (overview?.openAlertCounts.high ?? 0) > 0
                    ? 'admin-tag-danger'
                    : 'admin-tag-warning'
                }`}
              >
                {overview?.openAlertCounts.total}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'watermark'}
            onClick={() => {
              setSubTab('watermark');
              setNotice(null);
            }}
          >
            Tra cứu Watermark
          </button>
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'google-audit'}
            onClick={() => {
              setSubTab('google-audit');
              setNotice(null);
            }}
          >
            Rà soát Email Google (003)
          </button>
          <button
            type="button"
            role="tab"
            className="admin-subtab"
            aria-selected={subTab === 'mfa-policy'}
            onClick={() => {
              setSubTab('mfa-policy');
              setNotice(null);
            }}
          >
            MFA &amp; Chính sách
          </button>
        </div>
      ) : (
        <div className="admin-inline-bar">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <ShieldCheck size={16} style={{ color: 'var(--primary)' }} aria-hidden="true" />
            Phạm vi Giáo viên: bạn chỉ xem và duyệt yêu cầu chuyển máy thi của học sinh thuộc các
            lớp bạn phụ trách.
          </span>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 1: EXAM TRANSFER APPROVAL QUEUE (ADMIN & TEACHER)             */}
      {/* ===================================================================== */}
      {subTab === 'transfers' && (
        <section className="admin-panel" style={{ marginBottom: 0 }}>
          <div className="admin-panel-head">
            <h2>
              Hàng đợi duyệt chuyển máy thi{' '}
              {(transfersQuery.data?.pendingCount ?? overview?.pendingTransferCount ?? 0) > 0 && (
                <span className="admin-tag admin-tag-warning">
                  {transfersQuery.data?.pendingCount ?? overview?.pendingTransferCount} chờ duyệt
                </span>
              )}
            </h2>
            <div className="admin-panel-head-actions">
              <div
                className="admin-seg-control"
                role="tablist"
                aria-label="Lọc trạng thái chuyển máy"
              >
                {(
                  [
                    ['PENDING', 'Chờ duyệt'],
                    ['APPROVED', 'Đã duyệt'],
                    ['REJECTED', 'Từ chối'],
                    ['ALL', 'Tất cả'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    role="tab"
                    aria-selected={transferStatus === val}
                    onClick={() => {
                      setTransferStatus(val);
                      setTransferPage(1);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={transfersQuery.isFetching}
                onClick={() => void transfersQuery.refetch()}
              >
                <RefreshCw size={14} aria-hidden="true" /> Làm mới
              </button>
            </div>
          </div>

          <div className="admin-toolbar">
            <input
              className="admin-input"
              style={{ minWidth: '220px', flex: '1 1 240px', maxWidth: '360px' }}
              aria-label="Tìm yêu cầu chuyển máy theo học sinh, tài khoản hoặc đề thi"
              placeholder="Tìm tên học sinh, tài khoản, lớp hoặc tên đề..."
              value={transferSearch}
              onChange={(e) => {
                setTransferSearch(e.target.value);
                setTransferPage(1);
              }}
            />
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Học sinh</th>
                  <th>Bài thi đang làm</th>
                  <th>Lý do &amp; Ngữ cảnh</th>
                  <th>Trạng thái</th>
                  <th>Thời gian</th>
                  <th className="admin-cell-actions">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {transfersQuery.isPending && (
                  <tr>
                    <td colSpan={6} className="admin-table-empty">
                      Đang tải hàng đợi chuyển máy thi...
                    </td>
                  </tr>
                )}
                {transfersQuery.error && (
                  <tr>
                    <td colSpan={6} className="admin-table-empty">
                      {transfersQuery.error.message}{' '}
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => void transfersQuery.refetch()}
                      >
                        Thử lại
                      </button>
                    </td>
                  </tr>
                )}
                {(transfersQuery.data?.items ?? []).map((item) => (
                  <tr key={item.id}>
                    <td>
                      <strong>{item.student.fullName}</strong>
                      <span className="admin-subtext">
                        {item.student.username}
                        {item.student.className ? ` · Lớp ${item.student.className}` : ''}
                        {item.targetClassName ? ` · ${item.targetClassName}` : ''}
                      </span>
                    </td>
                    <td>
                      <strong>{item.examTitle}</strong>
                      <span className="admin-subtext">
                        {[
                          item.examTypeCode ? formatExamCode(item.examTypeCode) : null,
                          MODE_LABELS[item.mode] ?? item.mode,
                          `Hạn nộp: ${formatDateTimeShort(item.attemptDeadline)}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </td>
                    <td>
                      <div style={{ maxWidth: '300px', overflowWrap: 'anywhere' }}>
                        {item.reason}
                      </div>
                      {item.ipPrefix && (
                        <span className="admin-subtext">IP yêu cầu: {item.ipPrefix}</span>
                      )}
                      {item.reviewNote && (
                        <span className="admin-subtext">
                          Ghi chú duyệt: {item.reviewNote}
                          {item.approvedByName ? ` (${item.approvedByName})` : ''}
                        </span>
                      )}
                    </td>
                    <td className="admin-cell-nowrap">
                      <span className={`admin-tag ${transferStatusTagClass(item.status)}`}>
                        {TRANSFER_STATUS_LABELS[item.status] ?? item.status}
                      </span>
                    </td>
                    <td className="admin-cell-nowrap">
                      <div>Gửi: {formatDateTimeShort(item.createdAt)}</div>
                      <span className="admin-subtext">
                        Hết hạn: {formatDateTimeShort(item.expiresAt)}
                      </span>
                    </td>
                    <td className="admin-cell-actions">
                      <div className="admin-actions-inline">
                        {item.status === 'PENDING' ? (
                          <>
                            <button
                              type="button"
                              className="button button-primary button-small"
                              data-testid="admin-transfer-approve-btn"
                              disabled={busy}
                              onClick={() => {
                                setTransferNote('');
                                setTransferModalError('');
                                setTransferModal({ action: 'APPROVE', item });
                              }}
                            >
                              <CheckCircle2 size={14} aria-hidden="true" /> Duyệt
                            </button>
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              data-testid="admin-transfer-reject-btn"
                              disabled={busy}
                              onClick={() => {
                                setTransferNote('');
                                setTransferModalError('');
                                setTransferModal({ action: 'REJECT', item });
                              }}
                            >
                              <XCircle size={14} aria-hidden="true" /> Từ chối
                            </button>
                          </>
                        ) : onOpenStudentProfile ? (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => onOpenStudentProfile(item.student.id)}
                          >
                            <UserIcon size={13} aria-hidden="true" /> Hồ sơ
                          </button>
                        ) : (
                          <span className="admin-sub">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!transfersQuery.isPending &&
                  !transfersQuery.error &&
                  !(transfersQuery.data?.items ?? []).length && (
                    <tr>
                      <td colSpan={6} className="admin-table-empty">
                        {transferStatus === 'PENDING'
                          ? 'Hiện không có yêu cầu chuyển máy thi nào đang chờ duyệt.'
                          : 'Không có yêu cầu chuyển máy phù hợp bộ lọc.'}
                      </td>
                    </tr>
                  )}
              </tbody>
            </table>
          </div>

          {transferTotalPages > 1 && (
            <nav className="pagination" aria-label="Phân trang hàng đợi chuyển máy">
              <button
                type="button"
                disabled={transferPage <= 1}
                onClick={() => setTransferPage((p) => p - 1)}
                aria-label="Trang trước"
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <span>
                Trang {transferPage} / {transferTotalPages}
              </span>
              <button
                type="button"
                disabled={transferPage >= transferTotalPages}
                onClick={() => setTransferPage((p) => p + 1)}
                aria-label="Trang sau"
              >
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </nav>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 2: ACTIVE SESSIONS & DEVICE RECOVERY (ADMIN ONLY)             */}
      {/* ===================================================================== */}
      {isSuperAdmin && subTab === 'sessions' && (
        <div className="admin-section">
          <details className="admin-disclosure" style={{ marginBottom: 0 }}>
            <summary>
              <span>Khôi phục máy hỏng / mất cho học sinh (tra cứu theo tài khoản)</span>
              <span className="admin-tag admin-tag-info">
                Hỗ trợ ngay cả khi học sinh không online
              </span>
            </summary>
            <div className="admin-disclosure-body" style={{ display: 'grid', gap: '10px' }}>
              <div className="admin-toolbar" style={{ marginBottom: 0 }}>
                <input
                  className="admin-input"
                  style={{ minWidth: '240px', flex: '1 1 260px', maxWidth: '400px' }}
                  aria-label="Tìm tài khoản học sinh để khôi phục thiết bị"
                  placeholder="Nhập ít nhất 2 ký tự tên học sinh hoặc tên đăng nhập..."
                  value={recoveryStudentQuery}
                  onChange={(e) => setRecoveryStudentQuery(e.target.value)}
                />
              </div>
              {debouncedRecoveryStudentQuery.trim().length >= 2 &&
                (recoveryLookupQuery.isPending ? (
                  <p className="admin-sub" style={{ margin: 0 }}>
                    Đang tìm tài khoản...
                  </p>
                ) : recoveryLookupQuery.error ? (
                  <div
                    role="alert"
                    className="admin-notice admin-notice-error"
                    style={{ marginBottom: 0 }}
                  >
                    {recoveryLookupQuery.error.message}
                  </div>
                ) : (recoveryLookupQuery.data?.items ?? []).length > 0 ? (
                  <div className="admin-list-stack">
                    {(recoveryLookupQuery.data?.items ?? []).map((u) => (
                      <div className="admin-list-row" key={u.id}>
                        <div>
                          <strong>{u.fullName}</strong>
                          <span className="admin-subtext">
                            {u.username}
                            {u.className ? ` · Lớp ${u.className}` : ''}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => {
                            setRecoveryAction('REVOKE_LOST_DEVICE');
                            setRecoveryDeviceId('');
                            setRecoveryReason('');
                            setRecoveryError('');
                            setRecoveryUser({
                              userId: u.id,
                              fullName: u.fullName,
                              username: u.username,
                            });
                          }}
                        >
                          <Laptop size={13} aria-hidden="true" /> Xem thiết bị &amp; Khôi phục
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="admin-sub" style={{ margin: 0 }}>
                    Không tìm thấy tài khoản khớp từ khóa &ldquo;
                    {debouncedRecoveryStudentQuery.trim()}&rdquo;.
                  </p>
                ))}
            </div>
          </details>

          <section className="admin-panel" style={{ marginBottom: 0 }}>
            <div className="admin-panel-head">
              <h2>
                Phiên hoạt động &amp; Thiết bị{' '}
                {sessionsQuery.data && (
                  <span className="admin-tag admin-tag-muted">
                    {sessionsQuery.data.total} phiên
                  </span>
                )}
              </h2>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={sessionsQuery.isFetching}
                onClick={() => void sessionsQuery.refetch()}
              >
                <RefreshCw size={14} aria-hidden="true" /> Làm mới
              </button>
            </div>

            <div className="admin-toolbar">
              <input
                className="admin-input"
                style={{ minWidth: '220px', flex: '1 1 240px', maxWidth: '360px' }}
                aria-label="Tìm phiên hoạt động theo học sinh, tài khoản, lớp hoặc thiết bị"
                placeholder="Tìm học sinh, tài khoản, lớp, IP hoặc thiết bị..."
                value={sessionSearch}
                onChange={(e) => {
                  setSessionSearch(e.target.value);
                  setSessionPage(1);
                }}
              />
              <label className="admin-checkbox">
                <input
                  type="checkbox"
                  checked={onlyMultiDevice}
                  onChange={(e) => {
                    setOnlyMultiDevice(e.target.checked);
                    setSessionPage(1);
                  }}
                />
                Chỉ hiện tài khoản đang có nhiều máy / nhiều phiên
              </label>
            </div>

            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Tài khoản</th>
                    <th>Thiết bị &amp; Ngữ cảnh</th>
                    <th>Hoạt động</th>
                    <th className="admin-cell-actions">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {sessionsQuery.isPending && (
                    <tr>
                      <td colSpan={4} className="admin-table-empty">
                        Đang tải danh sách phiên hoạt động...
                      </td>
                    </tr>
                  )}
                  {sessionsQuery.error && (
                    <tr>
                      <td colSpan={4} className="admin-table-empty">
                        {sessionsQuery.error.message}{' '}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => void sessionsQuery.refetch()}
                        >
                          Thử lại
                        </button>
                      </td>
                    </tr>
                  )}
                  {(sessionsQuery.data?.items ?? []).map((s) => (
                    <tr key={s.id}>
                      <td>
                        <strong>{s.fullName || s.username || 'Người dùng'}</strong>
                        <span className="admin-subtext">
                          {[s.username, s.className ? `Lớp ${s.className}` : null]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </td>
                      <td>
                        <div className="admin-tag-row">
                          <strong>{s.deviceLabel || 'Trình duyệt web'}</strong>
                          {s.isCurrentSession && (
                            <span className="admin-tag admin-tag-success">Phiên của bạn</span>
                          )}
                          {s.isSharedDevice && (
                            <span className="admin-tag admin-tag-warning">Máy dùng chung</span>
                          )}
                          {s.hasActiveExam && (
                            <span className="admin-tag admin-tag-info">
                              Đang thi{s.activeExamTitle ? `: ${s.activeExamTitle}` : ''}
                            </span>
                          )}
                        </div>
                        <span className="admin-subtext">
                          {s.ipPrefix ? `IP ${s.ipPrefix}` : 'Không rõ IP'}
                          {s.mfaVerifiedAt ? ' · Đã qua MFA' : ''}
                        </span>
                      </td>
                      <td className="admin-cell-nowrap">
                        <div>
                          Gần nhất: {s.lastSeenAt ? formatDateTimeShort(s.lastSeenAt) : '—'}
                        </div>
                        <span className="admin-subtext">
                          Tạo lúc: {formatDateTimeShort(s.createdAt)}
                        </span>
                      </td>
                      <td className="admin-cell-actions">
                        <div className="admin-actions-inline">
                          {s.userId && (
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => {
                                setRecoveryAction('REVOKE_LOST_DEVICE');
                                setRecoveryDeviceId('');
                                setRecoveryReason('');
                                setRecoveryError('');
                                setRecoveryUser({
                                  userId: s.userId!,
                                  fullName: s.fullName || s.username || 'Học sinh',
                                  username: s.username,
                                });
                              }}
                            >
                              <Laptop size={13} aria-hidden="true" /> Khôi phục máy
                            </button>
                          )}
                          {!s.isCurrentSession && (
                            <button
                              type="button"
                              className="button button-secondary button-small"
                              disabled={busy}
                              onClick={() => {
                                setRevokeSessionReason('');
                                setRevokeSessionError('');
                                setRevokeSessionModal({ kind: 'SINGLE', session: s });
                              }}
                            >
                              <LogOut size={13} aria-hidden="true" /> Thu hồi phiên
                            </button>
                          )}
                          {s.userId && !s.isCurrentSession && (
                            <button
                              type="button"
                              className="button button-danger button-small"
                              disabled={busy}
                              onClick={() => {
                                setRevokeSessionReason('');
                                setRevokeSessionError('');
                                setRevokeSessionModal({
                                  kind: 'USER_ALL',
                                  userId: s.userId!,
                                  displayName: s.fullName || s.username || 'người dùng này',
                                });
                              }}
                            >
                              Đăng xuất hết
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!sessionsQuery.isPending &&
                    !sessionsQuery.error &&
                    !(sessionsQuery.data?.items ?? []).length && (
                      <tr>
                        <td colSpan={4} className="admin-table-empty">
                          Không có phiên hoạt động phù hợp bộ lọc.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>

            {sessionTotalPages > 1 && (
              <nav className="pagination" aria-label="Phân trang phiên hoạt động">
                <button
                  type="button"
                  disabled={sessionPage <= 1}
                  onClick={() => setSessionPage((p) => p - 1)}
                  aria-label="Trang trước"
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <span>
                  Trang {sessionPage} / {sessionTotalPages}
                </span>
                <button
                  type="button"
                  disabled={sessionPage >= sessionTotalPages}
                  onClick={() => setSessionPage((p) => p + 1)}
                  aria-label="Trang sau"
                >
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </nav>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 3: EXPLAINABLE RISK ALERTS (ADMIN ONLY)                       */}
      {/* ===================================================================== */}
      {isSuperAdmin && subTab === 'alerts' && (
        <section className="admin-panel" style={{ marginBottom: 0 }}>
          <div className="admin-panel-head">
            <h2>
              Cảnh báo rủi ro chống dùng chung{' '}
              {alertsQuery.data && (
                <span className="admin-tag admin-tag-muted">{alertsQuery.data.total} cảnh báo</span>
              )}
            </h2>
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={alertsQuery.isFetching}
              onClick={() => void alertsQuery.refetch()}
            >
              <RefreshCw size={14} aria-hidden="true" /> Làm mới
            </button>
          </div>

          <div className="admin-toolbar">
            <input
              className="admin-input"
              style={{ minWidth: '220px', flex: '1 1 220px', maxWidth: '320px' }}
              aria-label="Tìm cảnh báo theo học sinh hoặc mô tả"
              placeholder="Tìm tên học sinh, tài khoản, tín hiệu..."
              value={alertSearch}
              onChange={(e) => {
                setAlertSearch(e.target.value);
                setAlertPage(1);
              }}
            />
            <select
              className="admin-select"
              aria-label="Lọc theo trạng thái cảnh báo"
              value={alertStatus}
              onChange={(e) => {
                setAlertStatus(
                  e.target.value as 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'FALSE_POSITIVE' | 'ALL',
                );
                setAlertPage(1);
              }}
            >
              <option value="OPEN">Đang mở</option>
              <option value="ACKNOWLEDGED">Đã tiếp nhận</option>
              <option value="RESOLVED">Đã xử lý</option>
              <option value="FALSE_POSITIVE">Báo nhầm (False positive)</option>
              <option value="ALL">Tất cả trạng thái</option>
            </select>
            <select
              className="admin-select"
              aria-label="Lọc theo mức độ rủi ro"
              value={alertSeverity}
              onChange={(e) => {
                setAlertSeverity(e.target.value as 'ALL' | SecurityRiskSeverity);
                setAlertPage(1);
              }}
            >
              <option value="ALL">Tất cả mức độ</option>
              <option value="CRITICAL">Nghiêm trọng</option>
              <option value="HIGH">Cao</option>
              <option value="MEDIUM">Trung bình</option>
              <option value="LOW">Thấp</option>
            </select>
          </div>

          {alertsQuery.isPending ? (
            <p className="admin-sub">Đang tải danh sách cảnh báo rủi ro...</p>
          ) : alertsQuery.error ? (
            <div role="alert" className="admin-notice admin-notice-error">
              {alertsQuery.error.message}{' '}
              <button
                type="button"
                className="button button-secondary button-small"
                style={{ marginLeft: '8px' }}
                onClick={() => void alertsQuery.refetch()}
              >
                Thử lại
              </button>
            </div>
          ) : alertsQuery.data?.items.length ? (
            <div style={{ display: 'grid', gap: '12px' }}>
              {alertsQuery.data.items.map((alert) => {
                const expanded = expandedAlertIds.includes(alert.id);
                const toggleExpand = () =>
                  setExpandedAlertIds((prev) =>
                    prev.includes(alert.id)
                      ? prev.filter((id) => id !== alert.id)
                      : [...prev, alert.id],
                  );
                return (
                  <article
                    key={alert.id}
                    style={{
                      padding: '14px 16px',
                      borderRadius: '10px',
                      border: '1px solid var(--border)',
                      background: 'var(--background)',
                      display: 'grid',
                      gap: '10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '8px 14px',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 280px', display: 'grid', gap: '4px' }}>
                        <div className="admin-tag-row">
                          <span className={`admin-tag ${severityTagClass(alert.severity)}`}>
                            {SEVERITY_LABELS[alert.severity]}
                          </span>
                          <span className="admin-tag admin-tag-info">
                            +{alert.scoreDelta} điểm rủi ro
                          </span>
                          <span className="admin-tag admin-tag-muted">
                            Độ tin cậy: {CONFIDENCE_LABELS[alert.confidence] ?? alert.confidence}
                          </span>
                          <span
                            className={`admin-tag ${
                              alert.status === 'OPEN'
                                ? 'admin-tag-warning'
                                : alert.status === 'RESOLVED'
                                  ? 'admin-tag-success'
                                  : 'admin-tag-muted'
                            }`}
                          >
                            {ALERT_STATUS_LABELS[alert.status]}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.9rem', fontWeight: 600 }}>
                          {alert.student.fullName}{' '}
                          <span style={{ fontWeight: 400, color: 'var(--muted)' }}>
                            ({alert.student.username}
                            {alert.student.className ? ` · Lớp ${alert.student.className}` : ''})
                          </span>
                        </div>
                        <div style={{ fontSize: '0.86rem', color: 'var(--text)' }}>
                          {alert.explanation}
                        </div>
                        <div className="admin-sub">
                          Ghi nhận: {formatDateTimeShort(alert.createdAt)}
                          {alert.reviewedAt &&
                            ` · Xử lý: ${formatDateTimeShort(alert.reviewedAt)}${
                              alert.reviewedByName ? ` (${alert.reviewedByName})` : ''
                            }`}
                        </div>
                        {alert.reviewNote && (
                          <div className="admin-sub" style={{ color: 'var(--text)' }}>
                            Ghi chú xử lý: {alert.reviewNote}
                          </div>
                        )}
                      </div>

                      <div className="admin-actions-inline">
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          aria-expanded={expanded}
                          onClick={toggleExpand}
                        >
                          {expanded ? (
                            <>
                              <ChevronUp size={14} aria-hidden="true" /> Ẩn giải thích (
                              {alert.reasons.length})
                            </>
                          ) : (
                            <>
                              <ChevronDown size={14} aria-hidden="true" /> Chi tiết tín hiệu (
                              {alert.reasons.length})
                            </>
                          )}
                        </button>
                        {onOpenStudentProfile && (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => onOpenStudentProfile(alert.student.id)}
                          >
                            <UserIcon size={13} aria-hidden="true" /> Hồ sơ
                          </button>
                        )}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => {
                            setRecoveryAction('REVOKE_LOST_DEVICE');
                            setRecoveryDeviceId('');
                            setRecoveryReason('');
                            setRecoveryError('');
                            setRecoveryUser({
                              userId: alert.student.id,
                              fullName: alert.student.fullName,
                              username: alert.student.username,
                            });
                          }}
                        >
                          <Laptop size={13} aria-hidden="true" /> Thiết bị
                        </button>
                      </div>
                    </div>

                    {expanded && (
                      <div
                        style={{
                          padding: '12px',
                          borderRadius: '8px',
                          border: '1px solid var(--border)',
                          background: 'var(--surface)',
                          display: 'grid',
                          gap: '8px',
                        }}
                      >
                        <strong style={{ fontSize: '0.82rem' }}>
                          Các yếu tố đóng góp vào điểm rủi ro:
                        </strong>
                        {alert.reasons.length > 0 ? (
                          <div className="admin-table-wrap">
                            <table className="admin-table" style={{ minWidth: '520px' }}>
                              <thead>
                                <tr>
                                  <th>Tín hiệu</th>
                                  <th>Diễn giải chi tiết</th>
                                  <th className="admin-cell-num">Số lần / Cửa sổ</th>
                                  <th className="admin-cell-num">Điểm</th>
                                  <th>Quan sát gần nhất</th>
                                </tr>
                              </thead>
                              <tbody>
                                {alert.reasons.map((r, idx) => (
                                  <tr key={`${alert.id}-r-${idx}`}>
                                    <td>
                                      <strong>{r.labelVi}</strong>
                                    </td>
                                    <td>{r.detailVi}</td>
                                    <td className="admin-cell-num">
                                      {r.occurrences} lần / {r.windowMinutes} phút
                                    </td>
                                    <td className="admin-cell-num">
                                      <strong>+{r.scoreContribution}</strong>
                                    </td>
                                    <td className="admin-cell-nowrap">
                                      {formatDateTimeShort(r.lastObservedAt)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="admin-sub" style={{ margin: 0 }}>
                            Không có bảng chi tiết yếu tố phụ cho cảnh báo này.
                          </p>
                        )}
                      </div>
                    )}

                    <div
                      className="admin-actions-inline"
                      style={{ paddingTop: '8px', borderTop: '1px solid var(--border)' }}
                    >
                      {alert.status === 'OPEN' && (
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => {
                            setAlertActionNote('');
                            setAlertActionError('');
                            setAlertActionModal({ alert, targetStatus: 'ACKNOWLEDGED' });
                          }}
                        >
                          Tiếp nhận xem xét
                        </button>
                      )}
                      {alert.status !== 'RESOLVED' && (
                        <button
                          type="button"
                          className="button button-primary button-small"
                          disabled={busy}
                          onClick={() => {
                            setAlertActionNote('');
                            setAlertActionError('');
                            setAlertActionModal({ alert, targetStatus: 'RESOLVED' });
                          }}
                        >
                          <CheckCircle2 size={13} aria-hidden="true" /> Đánh dấu đã xử lý
                        </button>
                      )}
                      {alert.status !== 'FALSE_POSITIVE' && (
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          disabled={busy}
                          onClick={() => {
                            setAlertActionNote('');
                            setAlertActionError('');
                            setAlertActionModal({ alert, targetStatus: 'FALSE_POSITIVE' });
                          }}
                        >
                          Đánh dấu báo nhầm
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="admin-table-empty">Không có cảnh báo rủi ro nào phù hợp bộ lọc.</div>
          )}

          {alertTotalPages > 1 && (
            <nav className="pagination" aria-label="Phân trang cảnh báo rủi ro">
              <button
                type="button"
                disabled={alertPage <= 1}
                onClick={() => setAlertPage((p) => p - 1)}
                aria-label="Trang trước"
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </button>
              <span>
                Trang {alertPage} / {alertTotalPages}
              </span>
              <button
                type="button"
                disabled={alertPage >= alertTotalPages}
                onClick={() => setAlertPage((p) => p + 1)}
                aria-label="Trang sau"
              >
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </nav>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 4: WATERMARK TRACE LOOKUP (ADMIN ONLY)                        */}
      {/* ===================================================================== */}
      {isSuperAdmin && subTab === 'watermark' && (
        <section className="admin-panel" style={{ marginBottom: 0 }}>
          <h2>
            <Fingerprint size={18} aria-hidden="true" /> Tra cứu mã Watermark bài thi
          </h2>
          <p className="admin-lead">
            Nhập mã watermark mờ hiển thị trên ảnh chụp màn hình bài thi để xác định chính xác tài
            khoản học sinh, bài thi và thời điểm phát sinh. Mọi lượt tra cứu đều được ghi vào nhật
            ký kiểm toán.
          </p>

          <form
            onSubmit={(e) => void handleLookupWatermark(e)}
            style={{ display: 'grid', gap: '12px', maxWidth: '640px' }}
          >
            <div className="admin-field">
              <label htmlFor={`${idPrefix}-wm-code`}>Mã Watermark (Trace Code) *</label>
              <input
                id={`${idPrefix}-wm-code`}
                className="admin-input"
                required
                spellCheck={false}
                placeholder="VD: WM-8F3A-9C12"
                value={traceCode}
                onChange={(e) => setTraceCode(e.target.value)}
              />
            </div>
            <div className="admin-field">
              <label htmlFor={`${idPrefix}-wm-reason`}>Lý do tra cứu (bắt buộc kiểm toán) *</label>
              <input
                id={`${idPrefix}-wm-reason`}
                className="admin-input"
                required
                minLength={5}
                maxLength={300}
                placeholder="VD: Kiểm tra ảnh chụp đề thi bị chia sẻ trong nhóm lớp ngày 18/12"
                value={lookupReason}
                onChange={(e) => setLookupReason(e.target.value)}
              />
            </div>

            {watermarkError && (
              <div
                role="alert"
                className="admin-notice admin-notice-error"
                style={{ marginBottom: 0 }}
              >
                {watermarkError}
              </div>
            )}

            <div className="admin-actions-inline">
              <button type="submit" className="button button-primary button-small" disabled={busy}>
                <Search size={14} aria-hidden="true" />{' '}
                {busy ? 'Đang tra cứu...' : 'Tra cứu mã Watermark'}
              </button>
            </div>
          </form>

          {watermarkResult && (
            <div style={{ marginTop: '18px' }}>
              {watermarkResult.found && watermarkResult.match ? (
                <div
                  role="status"
                  style={{
                    padding: '16px',
                    borderRadius: '10px',
                    border: '1px solid var(--portal-success-border)',
                    background: 'var(--portal-success-bg)',
                    display: 'grid',
                    gap: '10px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }}
                  >
                    <strong style={{ color: 'var(--portal-success)', fontSize: '0.96rem' }}>
                      Tìm thấy thông tin khớp mã{' '}
                      <code className="admin-code-chip">{watermarkResult.match.traceCode}</code>
                    </strong>
                    {onOpenStudentProfile && (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => onOpenStudentProfile(watermarkResult.match!.student.id)}
                      >
                        <UserIcon size={13} aria-hidden="true" /> Mở hồ sơ học sinh
                      </button>
                    )}
                  </div>
                  <div className="admin-form-grid" style={{ marginBottom: 0 }}>
                    <div>
                      <span className="admin-subtext">Học sinh</span>
                      <strong>{watermarkResult.match.student.fullName}</strong>
                      <span className="admin-subtext">
                        {watermarkResult.match.student.username}
                        {watermarkResult.match.student.className
                          ? ` · Lớp ${watermarkResult.match.student.className}`
                          : ''}
                      </span>
                    </div>
                    <div>
                      <span className="admin-subtext">Đề thi / Tài nguyên</span>
                      <strong>
                        {watermarkResult.match.examTitle || watermarkResult.match.resourceId}
                      </strong>
                      <span className="admin-subtext">
                        Loại:{' '}
                        {WATERMARK_RESOURCE_LABELS[watermarkResult.match.resourceType] ??
                          'Tài liệu hệ thống'}
                        {watermarkResult.match.attemptId
                          ? ` · Mã lượt thi: ${watermarkResult.match.attemptId}`
                          : ''}
                      </span>
                    </div>
                    <div>
                      <span className="admin-subtext">Thời điểm cấp mã</span>
                      <strong>{formatDateTimeShort(watermarkResult.match.issuedAt)}</strong>
                      <span className="admin-subtext">
                        Hết hạn: {formatDateTimeShort(watermarkResult.match.expiresAt)}
                      </span>
                    </div>
                    <div>
                      <span className="admin-subtext">Phiên đăng nhập</span>
                      <strong>{watermarkResult.match.sessionId || '—'}</strong>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  role="status"
                  className="admin-notice admin-notice-error"
                  style={{ marginBottom: 0 }}
                >
                  Không tìm thấy bản ghi khớp với mã Watermark đã nhập (mã có thể sai ký tự hoặc đã
                  hết thời hạn lưu trữ).
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 5: GOOGLE EMAIL AUDIT — ITEM 003 (ADMIN ONLY)                 */}
      {/* ===================================================================== */}
      {isSuperAdmin && subTab === 'google-audit' && (
        <div className="admin-section">
          {googleAuditQuery.data && (
            <>
              <div className="admin-inline-bar">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <MailWarning size={16} style={{ color: 'var(--primary)' }} aria-hidden="true" />
                  Chế độ điểm danh Google Meet (Mục 003):{' '}
                  <strong>
                    {googleAuditQuery.data.strictVerifiedEmailOnly
                      ? 'Chỉ chấp nhận email Google đã xác minh OAuth'
                      : 'Chế độ tương thích chuyển đổi (đang rà soát chuẩn hóa)'}
                  </strong>
                </span>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => setSubTab('mfa-policy')}
                >
                  Chỉnh trong Chính sách
                </button>
              </div>

              <section className="admin-metric-strip" aria-label="Thống kê rà soát email Google">
                <div className="admin-metric-cell">
                  <span>Tổng học sinh</span>
                  <strong>
                    {googleAuditQuery.data.summary.totalStudents.toLocaleString('vi-VN')}
                  </strong>
                  <small>
                    {googleAuditQuery.data.summary.verifiedLinkedCount.toLocaleString('vi-VN')} đã
                    liên kết Google
                  </small>
                </div>
                <div className="admin-metric-cell">
                  <span>Lệch email hồ sơ &amp; Google</span>
                  <strong
                    style={
                      googleAuditQuery.data.summary.mismatchCount > 0
                        ? { color: 'var(--portal-error)' }
                        : undefined
                    }
                  >
                    {googleAuditQuery.data.summary.mismatchCount.toLocaleString('vi-VN')}
                  </strong>
                  <small>Cần xác minh tránh dùng chung Gmail</small>
                </div>
                <div className="admin-metric-cell">
                  <span>Hồ sơ có nhiều email</span>
                  <strong>
                    {googleAuditQuery.data.summary.multiEmailProfileCount.toLocaleString('vi-VN')}
                  </strong>
                  <small>Trường email chứa nhiều địa chỉ</small>
                </div>
                <div className="admin-metric-cell">
                  <span>Chưa xác minh OAuth / Thiếu</span>
                  <strong>
                    {(
                      googleAuditQuery.data.summary.unverifiedOnlyCount +
                      googleAuditQuery.data.summary.missingBothCount
                    ).toLocaleString('vi-VN')}
                  </strong>
                  <small>
                    {googleAuditQuery.data.summary.unverifiedOnlyCount} chưa liên kết ·{' '}
                    {googleAuditQuery.data.summary.missingBothCount} thiếu cả hai
                  </small>
                </div>
              </section>
            </>
          )}

          <section className="admin-panel" style={{ marginBottom: 0 }}>
            <div className="admin-panel-head">
              <h2>
                Danh sách rà soát Email Google (Mục 003){' '}
                {googleAuditQuery.data && (
                  <span className="admin-tag admin-tag-muted">
                    {googleAuditQuery.data.total} tài khoản
                  </span>
                )}
              </h2>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={googleAuditQuery.isFetching}
                onClick={() => void googleAuditQuery.refetch()}
              >
                <RefreshCw size={14} aria-hidden="true" /> Làm mới
              </button>
            </div>

            <div className="admin-toolbar">
              <input
                className="admin-input"
                style={{ minWidth: '220px', flex: '1 1 220px', maxWidth: '340px' }}
                aria-label="Tìm học sinh hoặc email Google"
                placeholder="Tìm tên, tài khoản, lớp hoặc email..."
                value={googleSearch}
                onChange={(e) => {
                  setGoogleSearch(e.target.value);
                  setGooglePage(1);
                }}
              />
              <select
                className="admin-select"
                aria-label="Lọc loại vấn đề email Google"
                value={googleFilter}
                onChange={(e) => {
                  setGoogleFilter(
                    e.target.value as
                      | 'ALL'
                      | 'MISMATCH'
                      | 'MULTI_EMAIL_PROFILE'
                      | 'UNVERIFIED_ONLY'
                      | 'MISSING_BOTH',
                  );
                  setGooglePage(1);
                }}
              >
                <option value="ALL">Tất cả tài khoản cần rà soát</option>
                <option value="MISMATCH">Lệch email hồ sơ &amp; Google</option>
                <option value="MULTI_EMAIL_PROFILE">Hồ sơ ghi nhiều email</option>
                <option value="UNVERIFIED_ONLY">Chỉ có email hồ sơ (chưa liên kết Google)</option>
                <option value="MISSING_BOTH">Chưa có email nào</option>
              </select>
            </div>

            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Học sinh</th>
                    <th>Email hồ sơ</th>
                    <th>Email Google đã liên kết</th>
                    <th>Vấn đề phát hiện</th>
                    <th className="admin-cell-actions">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {googleAuditQuery.isPending && (
                    <tr>
                      <td colSpan={5} className="admin-table-empty">
                        Đang tải dữ liệu rà soát Email Google...
                      </td>
                    </tr>
                  )}
                  {googleAuditQuery.error && (
                    <tr>
                      <td colSpan={5} className="admin-table-empty">
                        {googleAuditQuery.error.message}{' '}
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => void googleAuditQuery.refetch()}
                        >
                          Thử lại
                        </button>
                      </td>
                    </tr>
                  )}
                  {(googleAuditQuery.data?.items ?? []).map((row) => (
                    <tr key={row.userId}>
                      <td>
                        <strong>{row.fullName}</strong>
                        <span className="admin-subtext">
                          {row.username}
                          {row.className ? ` · Lớp ${row.className}` : ''}
                        </span>
                      </td>
                      <td>{row.profileEmail || <span className="admin-sub">—</span>}</td>
                      <td>
                        {row.googleEmail ? (
                          <div>
                            <strong>{row.googleEmail}</strong>
                            {row.googleLinkedAt && (
                              <span className="admin-subtext">
                                Liên kết: {formatDateTimeShort(row.googleLinkedAt)}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="admin-tag admin-tag-muted">Chưa liên kết</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`admin-tag ${
                            row.issue === 'MISMATCH'
                              ? 'admin-tag-danger'
                              : row.issue === 'MULTI_EMAIL_PROFILE'
                                ? 'admin-tag-warning'
                                : 'admin-tag-muted'
                          }`}
                        >
                          {row.issueLabelVi}
                        </span>
                      </td>
                      <td className="admin-cell-actions">
                        {onOpenStudentProfile ? (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            onClick={() => onOpenStudentProfile(row.userId)}
                          >
                            <UserIcon size={13} aria-hidden="true" /> Mở hồ sơ
                          </button>
                        ) : (
                          <span className="admin-sub">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!googleAuditQuery.isPending &&
                    !googleAuditQuery.error &&
                    !(googleAuditQuery.data?.items ?? []).length && (
                      <tr>
                        <td colSpan={5} className="admin-table-empty">
                          Không có tài khoản nào gặp vấn đề Email Google theo bộ lọc này.
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>

            {googleTotalPages > 1 && (
              <nav className="pagination" aria-label="Phân trang rà soát Email Google">
                <button
                  type="button"
                  disabled={googlePage <= 1}
                  onClick={() => setGooglePage((p) => p - 1)}
                  aria-label="Trang trước"
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <span>
                  Trang {googlePage} / {googleTotalPages}
                </span>
                <button
                  type="button"
                  disabled={googlePage >= googleTotalPages}
                  onClick={() => setGooglePage((p) => p + 1)}
                  aria-label="Trang sau"
                >
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
              </nav>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 6: ADMIN MFA & POLICY FEATURE FLAGS (ADMIN ONLY)              */}
      {/* ===================================================================== */}
      {isSuperAdmin && subTab === 'mfa-policy' && (
        <SecurityMfaPolicyTab
          runWithStepUp={runWithStepUp}
          onTriggerStepUp={(reasonLabel) => {
            pendingStepUpRef.current = null;
            setStepUpReason(reasonLabel);
            setStepUpOpen(true);
          }}
          onChanged={invalidateAllSecurity}
        />
      )}

      {/* ===================================================================== */}
      {/* DIALOGS                                                               */}
      {/* ===================================================================== */}

      {/* Dialog: Approve / Reject Exam Transfer */}
      <Dialog
        open={Boolean(transferModal)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setTransferModal(null);
            setTransferModalError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title={
          transferModal?.action === 'APPROVE'
            ? 'Xác nhận duyệt chuyển máy thi'
            : 'Xác nhận từ chối chuyển máy thi'
        }
      >
        {transferModal && (
          <form
            onSubmit={(e) => void handleConfirmTransferAction(e)}
            style={{ display: 'grid', gap: '12px' }}
          >
            <div className="admin-modal-head">
              <div>
                <h2>
                  {transferModal.action === 'APPROVE'
                    ? 'Duyệt yêu cầu chuyển máy thi'
                    : 'Từ chối yêu cầu chuyển máy thi'}
                </h2>
                <div className="admin-sub">
                  {transferModal.item.student.fullName} ({transferModal.item.student.username}) ·{' '}
                  {transferModal.item.examTitle}
                </div>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setTransferModal(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'var(--background)',
                border: '1px solid var(--border)',
                fontSize: '0.84rem',
              }}
            >
              <strong>Lý do học sinh gửi:</strong> {transferModal.item.reason}
            </div>

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-transfer-note`}>
                Ghi chú phản hồi{' '}
                {transferModal.action === 'REJECT' ? '(khuyến nghị nêu lý do)' : '(tùy chọn)'}
              </label>
              <textarea
                id={`${idPrefix}-transfer-note`}
                className="admin-textarea admin-textarea-sm"
                rows={3}
                maxLength={300}
                placeholder={
                  transferModal.action === 'APPROVE'
                    ? 'VD: Đã xác nhận với thí sinh qua phòng thi / cuộc gọi'
                    : 'VD: Không đủ căn cứ xác nhận sự cố thiết bị'
                }
                value={transferNote}
                onChange={(e) => setTransferNote(e.target.value)}
              />
            </div>

            {transferModalError && (
              <div
                role="alert"
                className="admin-notice admin-notice-error"
                style={{ marginBottom: 0 }}
              >
                {transferModalError}
              </div>
            )}

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => setTransferModal(null)}
              >
                Hủy
              </button>
              <button
                type="submit"
                className={`button button-small ${
                  transferModal.action === 'APPROVE' ? 'button-primary' : 'button-danger'
                }`}
                disabled={busy}
              >
                {busy
                  ? 'Đang xử lý...'
                  : transferModal.action === 'APPROVE'
                    ? 'Xác nhận duyệt chuyển máy'
                    : 'Xác nhận từ chối'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Dialog: Revoke Session(s) */}
      <Dialog
        open={Boolean(revokeSessionModal)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setRevokeSessionModal(null);
            setRevokeSessionError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Xác nhận thu hồi phiên đăng nhập"
      >
        {revokeSessionModal && (
          <form
            onSubmit={(e) => void handleConfirmRevokeSession(e)}
            style={{ display: 'grid', gap: '12px' }}
          >
            <div className="admin-modal-head">
              <h2>
                {revokeSessionModal.kind === 'SINGLE'
                  ? 'Thu hồi phiên đăng nhập'
                  : 'Đăng xuất tất cả phiên của người dùng'}
              </h2>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setRevokeSessionModal(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <p className="admin-lead" style={{ marginBottom: 0 }}>
              {revokeSessionModal.kind === 'SINGLE' ? (
                <>
                  Thu hồi ngay phiên trên thiết bị{' '}
                  <strong>{revokeSessionModal.session.deviceLabel}</strong>? Người dùng sẽ bị đăng
                  xuất ngay lập tức.
                </>
              ) : (
                <>
                  Đăng xuất tất cả các thiết bị đang mở của{' '}
                  <strong>{revokeSessionModal.displayName}</strong>?
                </>
              )}
            </p>

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-revoke-session-reason`}>
                Lý do thu hồi (ghi nhật ký)
              </label>
              <input
                id={`${idPrefix}-revoke-session-reason`}
                className="admin-input"
                maxLength={240}
                placeholder="VD: Nghi ngờ dùng chung tài khoản / học sinh báo nhờ đăng xuất"
                value={revokeSessionReason}
                onChange={(e) => setRevokeSessionReason(e.target.value)}
              />
            </div>

            {revokeSessionError && (
              <div
                role="alert"
                className="admin-notice admin-notice-error"
                style={{ marginBottom: 0 }}
              >
                {revokeSessionError}
              </div>
            )}

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => setRevokeSessionModal(null)}
              >
                Hủy
              </button>
              <button type="submit" className="button button-danger button-small" disabled={busy}>
                {busy ? 'Đang thu hồi...' : 'Xác nhận thu hồi'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Dialog: Student Device Recovery (Broken/Lost Device) */}
      <Dialog
        open={Boolean(recoveryUser)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setRecoveryUser(null);
            setRecoveryError('');
          }
        }}
        size="lg"
        hideHeader
        preventDismiss={busy}
        title="Khôi phục máy hỏng / mất cho học sinh"
      >
        {recoveryUser && (
          <div style={{ display: 'grid', gap: '14px' }}>
            <div className="admin-modal-head">
              <div>
                <h2>Khôi phục thiết bị cho học sinh</h2>
                <div className="admin-sub">
                  {recoveryUser.fullName}
                  {recoveryUser.username ? ` (${recoveryUser.username})` : ''}
                </div>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setRecoveryUser(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            {recoveryDevicesQuery.isPending ? (
              <p className="admin-sub">Đang tải danh sách thiết bị của học sinh...</p>
            ) : recoveryDevicesQuery.error ? (
              <div role="alert" className="admin-notice admin-notice-error">
                {recoveryDevicesQuery.error.message}{' '}
                <button
                  type="button"
                  className="button button-secondary button-small"
                  style={{ marginLeft: '8px' }}
                  onClick={() => void recoveryDevicesQuery.refetch()}
                >
                  Thử lại
                </button>
              </div>
            ) : (
              <>
                {recoveryDevicesQuery.data?.quota && (
                  <div className="admin-inline-bar">
                    <span>
                      Hạn mức tự đổi máy ({recoveryDevicesQuery.data.quota.windowDays} ngày):{' '}
                      <strong>
                        đã dùng {recoveryDevicesQuery.data.quota.used} /{' '}
                        {recoveryDevicesQuery.data.quota.limit}
                      </strong>
                    </span>
                    <span className="admin-tag admin-tag-muted">
                      {activeRecoveryDevices.length} thiết bị đang hoạt động
                    </span>
                  </div>
                )}

                {activeRecoveryDevices.length > 0 ? (
                  <div className="admin-table-wrap">
                    <table className="admin-table" style={{ minWidth: '480px' }}>
                      <thead>
                        <tr>
                          <th>Thiết bị tin cậy</th>
                          <th>Trình duyệt / HĐH</th>
                          <th>Hoạt động gần nhất</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeRecoveryDevices.map((d) => (
                          <tr key={d.id}>
                            <td>
                              <strong>{d.label}</strong>
                              <span className="admin-subtext">
                                {d.hasPopKey ? 'Có khóa P-256' : 'Không khóa PoP'}
                                {d.lastIpPrefix ? ` · IP ${d.lastIpPrefix}` : ''}
                              </span>
                            </td>
                            <td>
                              {d.browserName} · {d.osName}
                            </td>
                            <td className="admin-cell-nowrap">
                              {formatDateTimeShort(d.lastSeenAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="admin-sub" style={{ margin: 0 }}>
                    Học sinh hiện chưa có thiết bị tin cậy nào đang hoạt động.
                  </p>
                )}

                <form
                  onSubmit={(e) => void handleSubmitDeviceRecovery(e)}
                  style={{
                    display: 'grid',
                    gap: '12px',
                    paddingTop: '12px',
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  <div className="admin-field">
                    <label htmlFor={`${idPrefix}-recovery-action`}>Hành động khôi phục *</label>
                    <select
                      id={`${idPrefix}-recovery-action`}
                      className="admin-select"
                      value={recoveryAction}
                      onChange={(e) =>
                        setRecoveryAction(
                          e.target.value as
                            'REVOKE_LOST_DEVICE' | 'RESET_ALL_DEVICES' | 'GRANT_RECOVERY_BYPASS',
                        )
                      }
                    >
                      <option value="REVOKE_LOST_DEVICE">
                        Thu hồi 1 thiết bị bị hỏng / thất lạc (không tính quota)
                      </option>
                      <option value="RESET_ALL_DEVICES">
                        Xóa toàn bộ thiết bị tin cậy &amp; đăng xuất tất cả phiên
                      </option>
                      <option value="GRANT_RECOVERY_BYPASS">
                        Cấp quyền khôi phục / bỏ qua giới hạn đổi máy 1 lần
                      </option>
                    </select>
                  </div>

                  {recoveryAction === 'REVOKE_LOST_DEVICE' && (
                    <div className="admin-field">
                      <label htmlFor={`${idPrefix}-recovery-device`}>
                        Chọn thiết bị bị hỏng / thất lạc *
                      </label>
                      <select
                        id={`${idPrefix}-recovery-device`}
                        className="admin-select"
                        required
                        value={recoveryDeviceId}
                        onChange={(e) => setRecoveryDeviceId(e.target.value)}
                      >
                        <option value="">-- Chọn thiết bị --</option>
                        {activeRecoveryDevices.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label} ({d.browserName} · {d.osName})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="admin-field">
                    <label htmlFor={`${idPrefix}-recovery-reason`}>
                      Lý do khôi phục (bắt buộc lưu nhật ký) *
                    </label>
                    <input
                      id={`${idPrefix}-recovery-reason`}
                      className="admin-input"
                      required
                      minLength={5}
                      maxLength={300}
                      placeholder="VD: Phụ huynh/học sinh báo máy tính cũ bị hỏng ổ cứng, chuyển sang máy mới"
                      value={recoveryReason}
                      onChange={(e) => setRecoveryReason(e.target.value)}
                    />
                  </div>

                  {recoveryError && (
                    <div
                      role="alert"
                      className="admin-notice admin-notice-error"
                      style={{ marginBottom: 0 }}
                    >
                      {recoveryError}
                    </div>
                  )}

                  <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => setRecoveryUser(null)}
                    >
                      Đóng
                    </button>
                    <button
                      type="submit"
                      className="button button-danger button-small"
                      disabled={
                        busy ||
                        (recoveryAction === 'REVOKE_LOST_DEVICE' &&
                          activeRecoveryDevices.length === 0)
                      }
                    >
                      <ShieldAlert size={14} aria-hidden="true" />{' '}
                      {busy ? 'Đang khôi phục...' : 'Thực hiện khôi phục'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        )}
      </Dialog>

      {/* Dialog: Update Risk Alert */}
      <Dialog
        open={Boolean(alertActionModal)}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setAlertActionModal(null);
            setAlertActionError('');
          }
        }}
        size="md"
        hideHeader
        preventDismiss={busy}
        title="Cập nhật trạng thái cảnh báo rủi ro"
      >
        {alertActionModal && (
          <form
            onSubmit={(e) => void handleConfirmAlertAction(e)}
            style={{ display: 'grid', gap: '12px' }}
          >
            <div className="admin-modal-head">
              <div>
                <h2>Chuyển sang: {ALERT_STATUS_LABELS[alertActionModal.targetStatus]}</h2>
                <div className="admin-sub">
                  {alertActionModal.alert.student.fullName} (
                  {alertActionModal.alert.student.username})
                </div>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Đóng"
                disabled={busy}
                onClick={() => setAlertActionModal(null)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="admin-field">
              <label htmlFor={`${idPrefix}-alert-note`}>Ghi chú xử lý</label>
              <textarea
                id={`${idPrefix}-alert-note`}
                className="admin-textarea admin-textarea-sm"
                rows={3}
                maxLength={500}
                placeholder="Ghi rõ kết quả xác minh với học sinh / giáo viên..."
                value={alertActionNote}
                onChange={(e) => setAlertActionNote(e.target.value)}
              />
            </div>

            {alertActionError && (
              <div
                role="alert"
                className="admin-notice admin-notice-error"
                style={{ marginBottom: 0 }}
              >
                {alertActionError}
              </div>
            )}

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => setAlertActionModal(null)}
              >
                Hủy
              </button>
              <button type="submit" className="button button-primary button-small" disabled={busy}>
                {busy ? 'Đang lưu...' : 'Xác nhận cập nhật'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Reusable Step-up Dialog */}
      <AdminStepUpDialog
        open={stepUpOpen}
        mfaEnabled={Boolean(overview?.mfaEnabled)}
        reasonLabel={stepUpReason}
        onClose={handleStepUpClose}
        onVerified={handleStepUpVerified}
      />
    </div>
  );
}
