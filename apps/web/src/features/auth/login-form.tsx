'use client';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { ApiError, api, setCsrfToken } from '@/lib/api';
import {
  getFriendlyDeviceLabel,
  getOrCreateDeviceKey,
  markSharedDeviceSession,
  signChallenge,
} from '@/lib/device-crypto';
import { formatDateTimeShort } from '@/lib/format';
import { useUser } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { site } from '@/lib/site';
import type {
  AuthAuthenticatedResponse,
  AuthChallengeResponse,
  AuthLoginResponse,
  TrustedDeviceSummary,
} from '@/lib/types';
import { MODE_LABELS } from '../../../../../packages/exam-config/src/index';

const schema = z.object({
  username: z.string().trim().min(1, 'Nhập tên đăng nhập.'),
  password: z.string().min(1, 'Nhập mật khẩu.'),
});

const QUICK_TRANSFER_REASONS = [
  'Máy tính bị treo hoặc sập nguồn đột ngột',
  'Mất điện, phải chuyển sang thiết bị dự phòng',
  'Trình duyệt gặp lỗi không thể tiếp tục thao tác',
];

function sanitizeNext(rawNext: string | null, isStaff: boolean): string {
  const fallback = isStaff ? '/admin' : '/contests';
  if (!rawNext) return fallback;
  if (!rawNext.startsWith('/') || rawNext.startsWith('//') || rawNext.includes('\\')) {
    return fallback;
  }
  const pathOnly = rawNext.split('?')[0]?.split('#')[0] ?? '';
  if (!pathOnly || pathOnly === '/' || pathOnly === '/login' || pathOnly === '/login/') {
    return fallback;
  }
  const examRouteRe =
    /^\/(?:exams\/[^/]+|vsat\/exams\/[^/]+|(?:vsat|thpt|vact|hsca|hsa|qda)\/(?:instructions|exam-room|results)\/[^/]+)$/;
  if (isStaff) {
    if (pathOnly === '/admin' || examRouteRe.test(pathOnly)) return rawNext;
    return fallback;
  }
  if (
    pathOnly === '/contests' ||
    pathOnly === '/online-class' ||
    pathOnly === '/discussions' ||
    pathOnly === '/student' ||
    examRouteRe.test(pathOnly)
  ) {
    return rawNext;
  }
  return fallback;
}

function isChallengeResponse(res: AuthLoginResponse): res is AuthChallengeResponse {
  return 'status' in res && res.status === 'CHALLENGE_REQUIRED';
}

function isMobileOs(osName: string): boolean {
  return /ios|iphone|ipad|android/i.test(osName);
}

function cleanChallengeParamsFromUrl(options?: { removeChallenge?: boolean }) {
  if (typeof window === 'undefined') return;
  const sp = new URLSearchParams(window.location.search);
  let changed = false;
  if (sp.has('google_verify')) {
    sp.delete('google_verify');
    changed = true;
  }
  if (options?.removeChallenge && sp.has('challenge')) {
    sp.delete('challenge');
    changed = true;
  }
  if (!changed) return;
  const clean = sp.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
}

export function LoginForm({ staffOnly = false }: { staffOnly?: boolean }) {
  const client = useQueryClient();
  const user = useUser();
  const idPrefix = useId();

  const [error, setError] = useState('');
  const [infoNotice, setInfoNotice] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sharedDevice, setSharedDevice] = useState(false);

  const [challenge, setChallenge] = useState<AuthChallengeResponse | null>(null);
  const [stepBusy, setStepBusy] = useState(false);
  const [loadingChallenge, setLoadingChallenge] = useState(false);

  // Device replace state
  const [selectedRevokeDeviceId, setSelectedRevokeDeviceId] = useState('');

  // Exam transfer request state
  const [transferReason, setTransferReason] = useState('');
  const [lastPolledAt, setLastPolledAt] = useState<string | null>(null);

  // Admin MFA state
  const [mfaMethod, setMfaMethod] = useState<'TOTP' | 'RECOVERY_CODE'>('TOTP');
  const [mfaCode, setMfaCode] = useState('');

  // Device PoP local failure state
  const [popUnsupportedReason, setPopUnsupportedReason] = useState('');

  const callbackHandledRef = useRef(false);
  const autoPopAttemptedKeyRef = useRef<string | null>(null);
  const autoCompleteTransferRef = useRef<string | null>(null);

  const navigateAfterLogin = useCallback((isStaff: boolean, mustEnrollMfa?: boolean) => {
    const next = new URLSearchParams(window.location.search).get('next');
    const target = !next && isStaff && mustEnrollMfa ? '/admin?tab=security' : sanitizeNext(next, isStaff);
    const current = `${window.location.pathname}${window.location.search}`;
    if (target === current) {
      window.location.reload();
      return;
    }
    window.location.replace(target);
  }, []);

  const finishAuthentication = useCallback(
    (result: AuthAuthenticatedResponse) => {
      markSharedDeviceSession(Boolean(result.sharedDevice ?? sharedDevice));
      setCsrfToken(result.csrfToken);
      client.setQueryData(['me'], result.user);
      cleanChallengeParamsFromUrl({ removeChallenge: true });
      const isStaff =
        result.user.roles.includes('ADMIN') || result.user.roles.includes('TEACHER');
      navigateAfterLogin(isStaff, Boolean(result.mustEnrollMfa || result.user.mustEnrollMfa));
    },
    [client, navigateAfterLogin, sharedDevice],
  );

  const applyAuthStepResponse = useCallback(
    (res: AuthLoginResponse) => {
      if (isChallengeResponse(res)) {
        setChallenge(res);
        setSharedDevice(Boolean(res.sharedDevice));
        markSharedDeviceSession(Boolean(res.sharedDevice));
        setPopUnsupportedReason('');
        if (res.nextAction === 'REQUIRE_DEVICE_REPLACE') {
          setSelectedRevokeDeviceId((prev) =>
            res.trustedDevices?.some((d) => d.id === prev) ? prev : '',
          );
        }
        if (res.nextAction === 'REQUIRE_ADMIN_MFA') {
          setMfaCode('');
          if (res.mfaOptions && !res.mfaOptions.totpEnabled && res.mfaOptions.recoveryCodesRemaining > 0) {
            setMfaMethod('RECOVERY_CODE');
          } else {
            setMfaMethod('TOTP');
          }
        }
        return;
      }
      finishAuthentication(res);
    },
    [finishAuthentication],
  );

  const handleStepError = useCallback((e: unknown, fallback: string) => {
    if (e instanceof ApiError && e.code === 'CHALLENGE_EXPIRED') {
      setError(e.message || 'Phiên xác minh đã hết hạn. Vui lòng đăng nhập lại.');
      setChallenge(null);
      cleanChallengeParamsFromUrl({ removeChallenge: true });
      return;
    }
    setError(e instanceof Error ? e.message : fallback);
  }, []);

  useEffect(() => {
    if (!user.data) return;
    const isStaff = user.data.roles.includes('ADMIN') || user.data.roles.includes('TEACHER');
    navigateAfterLogin(isStaff, Boolean(user.data.mustEnrollMfa));
  }, [user.data, navigateAfterLogin]);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  useEffect(() => {
    const presetUser = new URLSearchParams(window.location.search).get('username');
    if (presetUser) setValue('username', presetUser);
  }, [setValue]);

  const handleCompleteChallenge = useCallback(
    async (challengeId: string) => {
      setStepBusy(true);
      setError('');
      try {
        const res = await api<AuthLoginResponse>(
          `/auth/challenges/${encodeURIComponent(challengeId)}/complete`,
          {
            method: 'POST',
            body: '{}',
          },
        );
        applyAuthStepResponse(res);
      } catch (e) {
        handleStepError(e, 'Không thể hoàn tất xác minh đăng nhập.');
      } finally {
        setStepBusy(false);
      }
    },
    [applyAuthStepResponse, handleStepError],
  );

  // Resume challenge when returning from Google verification callback
  useEffect(() => {
    if (typeof window === 'undefined' || callbackHandledRef.current) return;
    const sp = new URLSearchParams(window.location.search);
    const urlChallengeId = sp.get('challenge');
    const googleVerify = sp.get('google_verify');
    if (!urlChallengeId) return;
    callbackHandledRef.current = true;
    cleanChallengeParamsFromUrl({ removeChallenge: false });

    if (googleVerify === 'mismatch') {
      setError('Tài khoản Google không khớp với tài khoản đã liên kết.');
    } else if (googleVerify === 'error') {
      setError('Không thể xác minh tài khoản Google. Vui lòng thử lại.');
    }

    let cancelled = false;
    (async () => {
      setLoadingChallenge(true);
      try {
        const state = await api<AuthLoginResponse>(
          `/auth/challenges/${encodeURIComponent(urlChallengeId)}`,
        );
        if (cancelled) return;
        if (!isChallengeResponse(state)) {
          finishAuthentication(state);
          return;
        }
        if (googleVerify === 'ok') {
          setInfoNotice('Đã xác minh tài khoản Google. Đang hoàn tất đăng nhập...');
          try {
            const completed = await api<AuthLoginResponse>(
              `/auth/challenges/${encodeURIComponent(urlChallengeId)}/complete`,
              {
                method: 'POST',
                body: '{}',
              },
            );
            if (cancelled) return;
            setInfoNotice('');
            applyAuthStepResponse(completed);
          } catch (completeErr) {
            if (cancelled) return;
            setInfoNotice('');
            applyAuthStepResponse(state);
            handleStepError(completeErr, 'Không thể hoàn tất xác minh đăng nhập.');
          }
          return;
        }
        applyAuthStepResponse(state);
      } catch (e) {
        if (cancelled) return;
        setInfoNotice('');
        handleStepError(e, 'Phiên xác minh đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại.');
      } finally {
        if (!cancelled) setLoadingChallenge(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [applyAuthStepResponse, finishAuthentication, handleStepError]);

  // Execute Device Proof-of-Possession signing step
  const runDevicePop = useCallback(
    async (activeChallenge: AuthChallengeResponse) => {
      if (!activeChallenge.popChallenge) {
        setPopUnsupportedReason('Thiếu mã thử thách xác thực thiết bị từ máy chủ.');
        return;
      }
      setStepBusy(true);
      setError('');
      setPopUnsupportedReason('');
      try {
        const signed = await signChallenge(activeChallenge.popChallenge, {
          createIfMissing: false,
        });
        if (signed.status !== 'signed') {
          setPopUnsupportedReason(signed.message);
          return;
        }
        const res = await api<AuthLoginResponse>(
          `/auth/challenges/${encodeURIComponent(activeChallenge.challengeId)}/device-pop`,
          {
            method: 'POST',
            body: JSON.stringify({
              signature: signed.signature,
              publicKeyJwk: signed.publicKeyJwk,
            }),
          },
        );
        applyAuthStepResponse(res);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'DEVICE_POP_INVALID') {
          setPopUnsupportedReason(
            e.message ||
              'Khóa xác thực trên trình duyệt không khớp với thiết bị đã đăng ký. Bạn có thể xác minh lại qua tài khoản Google.',
          );
          return;
        }
        handleStepError(e, 'Xác thực khóa thiết bị không thành công.');
      } finally {
        setStepBusy(false);
      }
    },
    [applyAuthStepResponse, handleStepError],
  );

  useEffect(() => {
    if (!challenge || challenge.nextAction !== 'REQUIRE_DEVICE_POP' || !challenge.popChallenge) {
      return;
    }
    const key = `${challenge.challengeId}:${challenge.popChallenge}`;
    if (autoPopAttemptedKeyRef.current === key) return;
    autoPopAttemptedKeyRef.current = key;
    void runDevicePop(challenge);
  }, [challenge, runDevicePop]);

  // Auto-poll exam transfer status while PENDING, and auto-complete once APPROVED
  const transferStatus = challenge?.activeExamTransfer?.transferStatus;
  const activeChallengeId = challenge?.challengeId;
  const activeNextAction = challenge?.nextAction;

  const pollChallengeState = useCallback(
    async (challengeId: string, manual = false) => {
      if (manual) {
        setStepBusy(true);
        setError('');
      }
      try {
        const res = await api<AuthLoginResponse>(
          `/auth/challenges/${encodeURIComponent(challengeId)}`,
        );
        setLastPolledAt(new Date().toISOString());
        applyAuthStepResponse(res);
      } catch (e) {
        if (manual || (e instanceof ApiError && e.code === 'CHALLENGE_EXPIRED')) {
          handleStepError(e, 'Không thể kiểm tra trạng thái duyệt chuyển máy.');
        }
      } finally {
        if (manual) setStepBusy(false);
      }
    },
    [applyAuthStepResponse, handleStepError],
  );

  useEffect(() => {
    if (
      !activeChallengeId ||
      activeNextAction !== 'REQUIRE_EXAM_TRANSFER_APPROVAL' ||
      transferStatus !== 'PENDING'
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void pollChallengeState(activeChallengeId, false);
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [activeChallengeId, activeNextAction, transferStatus, pollChallengeState]);

  useEffect(() => {
    if (
      !activeChallengeId ||
      activeNextAction !== 'REQUIRE_EXAM_TRANSFER_APPROVAL' ||
      transferStatus !== 'APPROVED'
    ) {
      return;
    }
    if (autoCompleteTransferRef.current === activeChallengeId) return;
    autoCompleteTransferRef.current = activeChallengeId;
    void handleCompleteChallenge(activeChallengeId);
  }, [activeChallengeId, activeNextAction, transferStatus, handleCompleteChallenge]);

  async function submitCredentials(input: z.infer<typeof schema>) {
    setError('');
    setInfoNotice('');
    markSharedDeviceSession(sharedDevice);

    let devicePublicKeyJwk:
      | { kty: 'EC'; crv: 'P-256'; x: string; y: string }
      | undefined;
    if (!sharedDevice) {
      const keyResult = await getOrCreateDeviceKey();
      if (keyResult.status === 'ready') {
        devicePublicKeyJwk = keyResult.publicKeyJwk;
      }
    }

    try {
      const result = await api<AuthLoginResponse>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: input.username,
          password: input.password,
          sharedDevice,
          deviceLabel: getFriendlyDeviceLabel(),
          ...(devicePublicKeyJwk ? { devicePublicKeyJwk } : {}),
        }),
      });
      applyAuthStepResponse(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Đăng nhập chưa thành công.');
    }
  }

  async function handleStartGoogleVerify() {
    if (!challenge || stepBusy) return;
    setStepBusy(true);
    setError('');
    try {
      const res = await api<{ url: string }>('/auth/google/verify-url', {
        method: 'POST',
        body: JSON.stringify({ challengeId: challenge.challengeId }),
      });
      window.location.assign(res.url);
    } catch (e) {
      handleStepError(e, 'Không thể khởi tạo bước xác minh tài khoản Google.');
      setStepBusy(false);
    }
  }

  async function handleReplaceDevice(e: FormEvent) {
    e.preventDefault();
    if (!challenge || !selectedRevokeDeviceId || stepBusy) return;
    setStepBusy(true);
    setError('');
    try {
      const res = await api<AuthLoginResponse>(
        `/auth/challenges/${encodeURIComponent(challenge.challengeId)}/replace-device`,
        {
          method: 'POST',
          body: JSON.stringify({ revokeDeviceId: selectedRevokeDeviceId }),
        },
      );
      applyAuthStepResponse(res);
    } catch (e) {
      handleStepError(e, 'Không thể thay thế thiết bị tin cậy.');
    } finally {
      setStepBusy(false);
    }
  }

  async function handleConfirmTakeover() {
    if (!challenge || stepBusy) return;
    setStepBusy(true);
    setError('');
    try {
      const res = await api<AuthLoginResponse>(
        `/auth/challenges/${encodeURIComponent(challenge.challengeId)}/confirm-takeover`,
        {
          method: 'POST',
          body: '{}',
        },
      );
      applyAuthStepResponse(res);
    } catch (e) {
      handleStepError(e, 'Không thể chuyển phiên đăng nhập sang thiết bị này.');
    } finally {
      setStepBusy(false);
    }
  }

  async function handleRequestExamTransfer(e: FormEvent) {
    e.preventDefault();
    if (!challenge || stepBusy) return;
    const trimmed = transferReason.trim();
    if (trimmed.length < 5) {
      setError('Vui lòng nhập lý do chuyển máy tối thiểu 5 ký tự.');
      return;
    }
    setStepBusy(true);
    setError('');
    try {
      const res = await api<AuthLoginResponse>(
        `/auth/challenges/${encodeURIComponent(challenge.challengeId)}/request-exam-transfer`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: trimmed }),
        },
      );
      setLastPolledAt(new Date().toISOString());
      applyAuthStepResponse(res);
    } catch (e) {
      handleStepError(e, 'Không thể gửi yêu cầu chuyển máy thi.');
    } finally {
      setStepBusy(false);
    }
  }

  async function handleSubmitMfa(e: FormEvent) {
    e.preventDefault();
    if (!challenge || stepBusy) return;
    const trimmed = mfaCode.trim();
    if (!trimmed) {
      setError(
        mfaMethod === 'TOTP'
          ? 'Nhập mã xác thực 6 chữ số từ ứng dụng Authenticator.'
          : 'Nhập mã khôi phục dự phòng.',
      );
      return;
    }
    setStepBusy(true);
    setError('');
    try {
      const res = await api<AuthLoginResponse>(
        `/auth/challenges/${encodeURIComponent(challenge.challengeId)}/mfa`,
        {
          method: 'POST',
          body: JSON.stringify({ method: mfaMethod, code: trimmed }),
        },
      );
      applyAuthStepResponse(res);
    } catch (e) {
      handleStepError(e, 'Mã xác thực không đúng hoặc đã hết hạn.');
    } finally {
      setStepBusy(false);
    }
  }

  async function handleCancelChallenge() {
    const targetId = challenge?.challengeId;
    setStepBusy(true);
    try {
      if (targetId) {
        await api(`/auth/challenges/${encodeURIComponent(targetId)}/cancel`, {
          method: 'POST',
          body: '{}',
        }).catch(() => {});
      }
    } finally {
      setChallenge(null);
      setError('');
      setInfoNotice('');
      setPopUnsupportedReason('');
      setSelectedRevokeDeviceId('');
      setTransferReason('');
      setMfaCode('');
      autoPopAttemptedKeyRef.current = null;
      autoCompleteTransferRef.current = null;
      cleanChallengeParamsFromUrl({ removeChallenge: true });
      setStepBusy(false);
    }
  }

  if (loadingChallenge) {
    return (
      <div className="login-panel" data-testid="login-challenge-panel" role="status">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Loader2 size={20} className="animate-spin" aria-hidden="true" />
          <strong>Đang tải bước xác minh đăng nhập...</strong>
        </div>
        {infoNotice && <p className="login-note">{infoNotice}</p>}
      </div>
    );
  }

  if (challenge) {
    const quota = challenge.deviceChangeQuota;
    const transfer = challenge.activeExamTransfer;
    const currentTransferStatus = transfer?.transferStatus ?? 'NONE';
    const trustedDevices: TrustedDeviceSummary[] = challenge.trustedDevices ?? [];
    const quotaExhausted = Boolean(quota && quota.remaining <= 0);

    return (
      <div className="login-panel" data-testid="login-challenge-panel">
        {staffOnly && (
          <span
            style={{
              display: 'inline-block',
              alignSelf: 'flex-start',
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '0.78rem',
              fontWeight: 600,
              background: 'var(--portal-warning-bg, #fffbeb)',
              color: 'var(--portal-warning, #b45309)',
              border: '1px solid var(--portal-warning-border, #fde68a)',
              marginBottom: '6px',
            }}
          >
            Đang cập nhật hệ thống
          </span>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px' }}>
          <ShieldCheck size={22} style={{ color: 'var(--primary)', flexShrink: 0 }} aria-hidden="true" />
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>
            {challenge.nextAction === 'REQUIRE_GOOGLE_VERIFY' && 'Xác minh thiết bị mới'}
            {challenge.nextAction === 'REQUIRE_DEVICE_POP' && 'Xác thực khóa thiết bị'}
            {challenge.nextAction === 'REQUIRE_DEVICE_REPLACE' && 'Chọn thiết bị thay thế'}
            {challenge.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM' && 'Xác nhận chuyển phiên'}
            {challenge.nextAction === 'REQUIRE_EXAM_TRANSFER_APPROVAL' && 'Yêu cầu chuyển máy thi'}
            {challenge.nextAction === 'REQUIRE_ADMIN_MFA' && 'Xác thực hai bước (MFA)'}
            {challenge.nextAction === 'REQUIRE_ADMIN_RECOVERY' && 'Cần hỗ trợ khôi phục thiết bị'}
          </h1>
        </div>

        {challenge.sharedDevice && (
          <div
            role="status"
            style={{
              padding: '8px 12px',
              borderRadius: '8px',
              fontSize: '0.82rem',
              background: 'var(--soft-blue)',
              color: 'var(--text)',
              border: '1px solid var(--border)',
            }}
          >
            Đang đăng nhập ở chế độ <strong>máy dùng chung</strong>. Nhớ đăng xuất sau khi hoàn tất.
          </div>
        )}

        {challenge.message && challenge.nextAction !== 'REQUIRE_ADMIN_RECOVERY' && (
          <p className="login-description" style={{ margin: '4px 0 0' }}>
            {challenge.message}
          </p>
        )}

        {infoNotice && (
          <div
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: '8px',
              fontSize: '0.85rem',
              background: 'var(--soft-blue)',
              color: 'var(--primary)',
              border: '1px solid var(--border)',
            }}
          >
            {infoNotice}
          </div>
        )}

        {error && (
          <div role="alert" className="notice error">
            <p style={{ margin: 0 }}>{error}</p>
          </div>
        )}

        {/* 1. REQUIRE_GOOGLE_VERIFY */}
        {challenge.nextAction === 'REQUIRE_GOOGLE_VERIFY' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <p className="login-note" style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.55 }}>
              Hệ thống phát hiện lần đăng nhập từ thiết bị mới hoặc phiên cần xác minh bổ sung. Vui
              lòng xác nhận bằng đúng tài khoản Google đã liên kết với hồ sơ của bạn.
            </p>
            <Button
              type="button"
              disabled={stepBusy}
              aria-busy={stepBusy}
              onClick={() => void handleStartGoogleVerify()}
            >
              {stepBusy ? 'Đang chuyển đến Google...' : 'Xác minh bằng tài khoản Google đã liên kết'}
            </Button>
          </div>
        )}

        {/* 2. REQUIRE_DEVICE_POP */}
        {challenge.nextAction === 'REQUIRE_DEVICE_POP' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            {!popUnsupportedReason ? (
              <div
                role="status"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '12px 14px',
                  borderRadius: '8px',
                  background: 'var(--surface-muted)',
                  border: '1px solid var(--border)',
                }}
              >
                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                <span>Đang xác thực bằng chứng sở hữu khóa thiết bị...</span>
              </div>
            ) : (
              <>
                <div role="alert" className="notice-warning" style={{ marginBottom: 0 }}>
                  <AlertTriangle size={18} aria-hidden="true" />
                  <div>
                    <strong>Không thể tự động xác thực khóa thiết bị</strong>
                    <p>{popUnsupportedReason}</p>
                  </div>
                </div>
                <div style={{ display: 'grid', gap: '8px' }}>
                  <Button
                    type="button"
                    disabled={stepBusy}
                    onClick={() => void runDevicePop(challenge)}
                  >
                    <RefreshCw size={15} aria-hidden="true" /> Thử xác thực khóa thiết bị lại
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={stepBusy}
                    onClick={() => void handleStartGoogleVerify()}
                  >
                    Xác minh lại bằng tài khoản Google
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {/* 3. REQUIRE_DEVICE_REPLACE */}
        {challenge.nextAction === 'REQUIRE_DEVICE_REPLACE' && (
          <form onSubmit={(e) => void handleReplaceDevice(e)} style={{ display: 'grid', gap: '12px' }}>
            {quota && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  background: quotaExhausted ? 'var(--portal-warning-bg)' : 'var(--surface-muted)',
                  border: `1px solid ${quotaExhausted ? 'var(--portal-warning-border)' : 'var(--border)'}`,
                  fontSize: '0.84rem',
                  color: 'var(--text)',
                }}
              >
                Hạn mức tự thay thiết bị trong {quota.windowDays} ngày:{' '}
                <strong>
                  đã dùng {quota.used} / {quota.limit} lượt
                </strong>{' '}
                (còn {quota.remaining} lượt).
                {quotaExhausted && quota.nextAvailableAt && (
                  <div style={{ marginTop: '4px', color: 'var(--muted)' }}>
                    Lượt tự thay tiếp theo mở vào {formatDateTimeShort(quota.nextAvailableAt)}.
                  </div>
                )}
              </div>
            )}

            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'grid', gap: '8px' }}>
              <legend
                style={{
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  marginBottom: '6px',
                  color: 'var(--text)',
                }}
              >
                Chọn 1 thiết bị cũ để thu hồi và thay bằng thiết bị hiện tại:
              </legend>
              {trustedDevices.length > 0 ? (
                trustedDevices.map((device) => {
                  const selected = selectedRevokeDeviceId === device.id;
                  const MobileIcon = isMobileOs(device.osName) ? Smartphone : Laptop;
                  return (
                    <label
                      key={device.id}
                      style={{
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: '10px',
                        padding: '12px',
                        borderRadius: '8px',
                        border: `1px solid ${selected ? 'var(--primary)' : 'var(--border)'}`,
                        background: selected ? 'var(--soft-blue)' : 'var(--background)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="radio"
                        name="revokeDeviceId"
                        value={device.id}
                        checked={selected}
                        disabled={stepBusy || quotaExhausted}
                        onChange={() => setSelectedRevokeDeviceId(device.id)}
                        style={{ width: '18px', height: '18px', minHeight: '18px', marginTop: '2px' }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            flexWrap: 'wrap',
                            fontWeight: 600,
                            color: 'var(--text)',
                          }}
                        >
                          <MobileIcon size={15} aria-hidden="true" />
                          <span>{device.label}</span>
                          {device.hasActiveSession && (
                            <span className="status-badge status-badge-progress">Đang hoạt động</span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: '3px' }}>
                          {[
                            device.browserName,
                            device.osName,
                            device.lastIpPrefix ? `IP ${device.lastIpPrefix}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginTop: '2px' }}>
                          Hoạt động gần nhất: {formatDateTimeShort(device.lastSeenAt)}
                        </div>
                      </div>
                    </label>
                  );
                })
              ) : (
                <p className="login-note">Không tìm thấy danh sách thiết bị tin cậy để thay thế.</p>
              )}
            </fieldset>

            <Button
              type="submit"
              disabled={stepBusy || !selectedRevokeDeviceId || quotaExhausted}
              aria-busy={stepBusy}
            >
              {stepBusy ? 'Đang thay thiết bị...' : 'Thu hồi máy đã chọn & đăng nhập'}
            </Button>
          </form>
        )}

        {/* 4. REQUIRE_SESSION_TAKEOVER_CONFIRM */}
        {challenge.nextAction === 'REQUIRE_SESSION_TAKEOVER_CONFIRM' && (
          <div style={{ display: 'grid', gap: '12px' }}>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: '8px',
                border: '1px solid var(--border)',
                background: 'var(--background)',
                display: 'grid',
                gap: '4px',
                fontSize: '0.86rem',
              }}
            >
              <strong style={{ color: 'var(--text)' }}>Phiên đang mở trên thiết bị khác</strong>
              <span>
                Thiết bị: <strong>{challenge.activeSessionSummary?.deviceLabel ?? 'Thiết bị khác'}</strong>
              </span>
              {challenge.activeSessionSummary?.lastSeenAt && (
                <span style={{ color: 'var(--muted)' }}>
                  Hoạt động gần nhất: {formatDateTimeShort(challenge.activeSessionSummary.lastSeenAt)}
                </span>
              )}
              {challenge.activeSessionSummary?.hasPracticeAttempt && (
                <span style={{ color: 'var(--portal-warning)', fontWeight: 500, marginTop: '4px' }}>
                  Lưu ý: Thiết bị kia đang mở một bài luyện tập. Thiết bị kia sẽ bị đăng xuất ngay
                  sau khi bạn xác nhận.
                </span>
              )}
            </div>
            <Button
              type="button"
              disabled={stepBusy}
              aria-busy={stepBusy}
              onClick={() => void handleConfirmTakeover()}
            >
              {stepBusy ? 'Đang chuyển phiên...' : 'Xác nhận chuyển phiên sang máy này'}
            </Button>
          </div>
        )}

        {/* 5. REQUIRE_EXAM_TRANSFER_APPROVAL */}
        {challenge.nextAction === 'REQUIRE_EXAM_TRANSFER_APPROVAL' && (
          <div style={{ display: 'grid', gap: '12px' }} data-testid="login-transfer-status">
            {transfer && (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--portal-warning-border)',
                  background: 'var(--portal-warning-bg)',
                  display: 'grid',
                  gap: '4px',
                  fontSize: '0.86rem',
                }}
              >
                <strong style={{ color: 'var(--text)' }}>Bài thi đang diễn ra trên máy khác</strong>
                <span>
                  Đề thi: <strong>{transfer.examTitle}</strong>
                </span>
                <span>
                  Chế độ: <strong>{MODE_LABELS[transfer.mode] ?? transfer.mode}</strong> · Hạn nộp:{' '}
                  <strong>{formatDateTimeShort(transfer.deadline)}</strong>
                </span>
              </div>
            )}

            {currentTransferStatus === 'NONE' && (
              <form
                onSubmit={(e) => void handleRequestExamTransfer(e)}
                style={{ display: 'grid', gap: '10px' }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {QUICK_TRANSFER_REASONS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className="button button-secondary button-small"
                      style={{ fontSize: '0.78rem', padding: '4px 10px', minHeight: '32px' }}
                      onClick={() => setTransferReason(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <label htmlFor={`${idPrefix}-transfer-reason`}>
                  Lý do cần chuyển máy thi *
                  <textarea
                    id={`${idPrefix}-transfer-reason`}
                    rows={3}
                    required
                    minLength={5}
                    maxLength={500}
                    placeholder="Nêu rõ sự cố thiết bị để giáo viên / quản trị viên xem xét duyệt nhanh..."
                    value={transferReason}
                    onChange={(e) => setTransferReason(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-control)',
                      background: 'var(--surface)',
                      color: 'var(--text)',
                      resize: 'vertical',
                    }}
                  />
                </label>
                <Button type="submit" disabled={stepBusy} aria-busy={stepBusy}>
                  {stepBusy ? 'Đang gửi yêu cầu...' : 'Gửi yêu cầu chuyển máy'}
                </Button>
              </form>
            )}

            {currentTransferStatus === 'PENDING' && (
              <div
                role="status"
                aria-live="polite"
                style={{
                  padding: '14px',
                  borderRadius: '8px',
                  border: '1px solid var(--border)',
                  background: 'var(--surface-muted)',
                  display: 'grid',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Clock3 size={18} style={{ color: 'var(--primary)', flexShrink: 0 }} aria-hidden="true" />
                  <strong style={{ color: 'var(--text)' }}>
                    Đang chờ Giáo viên / Quản trị viên duyệt chuyển máy
                  </strong>
                </div>
                <p style={{ margin: 0, fontSize: '0.84rem' }}>
                  Giữ nguyên màn hình này — hệ thống tự kiểm tra trạng thái duyệt mỗi 4 giây và sẽ
                  tự động chuyển vào phòng thi ngay khi được duyệt.
                </p>
                {transfer?.expiresAt && (
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--muted)' }}>
                    Hiệu lực yêu cầu đến: {formatDateTimeShort(transfer.expiresAt)}
                    {lastPolledAt ? ` · Kiểm tra lúc ${formatDateTimeShort(lastPolledAt)}` : ''}
                  </p>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={stepBusy}
                  onClick={() => void pollChallengeState(challenge.challengeId, true)}
                >
                  <RefreshCw size={14} aria-hidden="true" /> Kiểm tra lại ngay
                </Button>
              </div>
            )}

            {currentTransferStatus === 'APPROVED' && (
              <div
                role="status"
                style={{
                  padding: '14px',
                  borderRadius: '8px',
                  border: '1px solid var(--portal-success-border)',
                  background: 'var(--portal-success-bg)',
                  display: 'grid',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--portal-success)' }}>
                  <CheckCircle2 size={18} aria-hidden="true" />
                  <strong>Yêu cầu chuyển máy đã được duyệt!</strong>
                </div>
                {transfer?.reviewNote && (
                  <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text)' }}>
                    Ghi chú: {transfer.reviewNote}
                  </p>
                )}
                <Button
                  type="button"
                  disabled={stepBusy}
                  aria-busy={stepBusy}
                  onClick={() => void handleCompleteChallenge(challenge.challengeId)}
                >
                  {stepBusy ? 'Đang vào phòng thi...' : 'Vào tiếp phòng thi ngay'}
                </Button>
              </div>
            )}

            {(currentTransferStatus === 'REJECTED' ||
              currentTransferStatus === 'EXPIRED' ||
              currentTransferStatus === 'CONSUMED') && (
              <div role="alert" className="notice error" style={{ display: 'grid', gap: '6px' }}>
                <strong>
                  {currentTransferStatus === 'REJECTED'
                    ? 'Yêu cầu chuyển máy đã bị từ chối'
                    : currentTransferStatus === 'EXPIRED'
                      ? 'Yêu cầu chuyển máy đã hết hạn'
                      : 'Yêu cầu chuyển máy đã được sử dụng'}
                </strong>
                {transfer?.reviewNote && (
                  <p style={{ margin: 0 }}>Ghi chú duyệt: {transfer.reviewNote}</p>
                )}
                <p style={{ margin: 0, fontSize: '0.84rem' }}>
                  Vui lòng tiếp tục làm bài trên thiết bị ban đầu hoặc liên hệ trực tiếp giáo viên
                  coi thi để được hỗ trợ.
                </p>
              </div>
            )}
          </div>
        )}

        {/* 6. REQUIRE_ADMIN_MFA */}
        {challenge.nextAction === 'REQUIRE_ADMIN_MFA' && (
          <form onSubmit={(e) => void handleSubmitMfa(e)} style={{ display: 'grid', gap: '12px' }}>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }} role="tablist" aria-label="Phương thức xác thực hai bước">
              <button
                type="button"
                role="tab"
                aria-selected={mfaMethod === 'TOTP'}
                className={`button button-small ${mfaMethod === 'TOTP' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => {
                  setMfaMethod('TOTP');
                  setMfaCode('');
                  setError('');
                }}
              >
                <KeyRound size={14} aria-hidden="true" /> Mã ứng dụng (6 số)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mfaMethod === 'RECOVERY_CODE'}
                className={`button button-small ${mfaMethod === 'RECOVERY_CODE' ? 'button-primary' : 'button-secondary'}`}
                onClick={() => {
                  setMfaMethod('RECOVERY_CODE');
                  setMfaCode('');
                  setError('');
                }}
              >
                Mã khôi phục 1 lần
                {typeof challenge.mfaOptions?.recoveryCodesRemaining === 'number'
                  ? ` (${challenge.mfaOptions.recoveryCodesRemaining})`
                  : ''}
              </button>
            </div>

            <label htmlFor={`${idPrefix}-mfa-code`}>
              {mfaMethod === 'TOTP'
                ? 'Mã xác thực 6 chữ số (Google Authenticator / Authy)'
                : 'Mã khôi phục dự phòng (VD: ABCD-EFGH-JKLM)'}
              <input
                id={`${idPrefix}-mfa-code`}
                type="text"
                inputMode={mfaMethod === 'TOTP' ? 'numeric' : 'text'}
                autoComplete="one-time-code"
                autoFocus
                spellCheck={false}
                maxLength={mfaMethod === 'TOTP' ? 8 : 32}
                placeholder={mfaMethod === 'TOTP' ? '000000' : 'XXXX-XXXX-XXXX'}
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
              />
            </label>

            <Button type="submit" disabled={stepBusy} aria-busy={stepBusy}>
              {stepBusy ? 'Đang xác thực...' : 'Xác nhận đăng nhập'}
            </Button>
          </form>
        )}

        {/* 7. REQUIRE_ADMIN_RECOVERY */}
        {challenge.nextAction === 'REQUIRE_ADMIN_RECOVERY' && (
          <div role="alert" className="notice-warning" style={{ marginBottom: 0 }}>
            <ShieldAlert size={20} aria-hidden="true" />
            <div>
              <strong>Không thể tự đăng nhập trên thiết bị này</strong>
              <p>
                {challenge.message ||
                  'Tài khoản đã vượt hạn mức tự đổi thiết bị hoặc chưa đủ điều kiện tự xác minh. Vui lòng liên hệ giáo viên hoặc quản trị viên để hỗ trợ khôi phục thiết bị.'}
              </p>
            </div>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            paddingTop: '8px',
            borderTop: '1px solid var(--border)',
          }}
        >
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={stepBusy}
            onClick={() => void handleCancelChallenge()}
          >
            <ArrowLeft size={14} aria-hidden="true" /> Hủy và quay lại đăng nhập
          </button>
          {challenge.expiresAt && (
            <span className="login-note" style={{ margin: 0 }}>
              Hết hạn lúc {formatDateTimeShort(challenge.expiresAt)}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <form className="login-panel" onSubmit={handleSubmit(submitCredentials)}>
      {staffOnly && (
        <span
          style={{
            display: 'inline-block',
            alignSelf: 'flex-start',
            padding: '4px 10px',
            borderRadius: '999px',
            fontSize: '0.78rem',
            fontWeight: 600,
            background: 'var(--portal-warning-bg, #fffbeb)',
            color: 'var(--portal-warning, #b45309)',
            border: '1px solid var(--portal-warning-border, #fde68a)',
            marginBottom: '6px',
          }}
        >
          Đang cập nhật hệ thống
        </span>
      )}
      <h1>{staffOnly ? 'Đăng nhập Quản trị & Giáo viên' : site.name}</h1>
      {staffOnly && (
        <p className="login-note" style={{ marginTop: '-4px', marginBottom: '4px' }}>
          Cổng học sinh đang tạm khóa để bảo trì. Chỉ tài khoản Quản trị viên và Giáo viên được phép
          đăng nhập.
        </p>
      )}
      <label>
        Tên đăng nhập
        <input
          {...register('username')}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!errors.username}
          aria-describedby={errors.username ? 'username-error' : undefined}
        />
        {errors.username && (
          <span id="username-error" className="field-error">
            {errors.username.message}
          </span>
        )}
      </label>
      <label>
        Mật khẩu
        <span className="password-input">
          <input
            type={showPassword ? 'text' : 'password'}
            {...register('password')}
            autoComplete="current-password"
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? 'password-error' : undefined}
          />
          <button
            type="button"
            className="password-toggle"
            aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
            aria-pressed={showPassword}
            onClick={() => setShowPassword(!showPassword)}
          >
            {showPassword ? (
              <EyeOff size={19} aria-hidden="true" />
            ) : (
              <Eye size={19} aria-hidden="true" />
            )}
          </button>
        </span>
        {errors.password && (
          <span id="password-error" className="field-error">
            {errors.password.message}
          </span>
        )}
      </label>

      <label
        htmlFor={`${idPrefix}-shared-device`}
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: '10px',
          padding: '10px 12px',
          borderRadius: '8px',
          border: '1px solid var(--border)',
          background: sharedDevice ? 'var(--portal-warning-bg)' : 'var(--background)',
          cursor: 'pointer',
        }}
      >
        <input
          id={`${idPrefix}-shared-device`}
          data-testid="login-shared-device"
          type="checkbox"
          checked={sharedDevice}
          onChange={(e) => {
            const checked = e.target.checked;
            setSharedDevice(checked);
            markSharedDeviceSession(checked);
          }}
          style={{ width: '18px', height: '18px', minHeight: '18px', marginTop: '2px', flexShrink: 0 }}
        />
        <span style={{ display: 'grid', gap: '2px', fontSize: '0.86rem' }}>
          <strong style={{ color: 'var(--text)', fontWeight: 600 }}>
            Đây là máy dùng chung (quán net / máy trường)
          </strong>
          <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
            Không lưu máy tin cậy và tự động dọn sạch dữ liệu nháp khi đăng xuất.
          </span>
        </span>
      </label>

      {error && (
        <div role="alert" className="notice error">
          <p style={{ margin: 0 }}>{error}</p>
        </div>
      )}
      <Button disabled={isSubmitting} aria-busy={isSubmitting} type="submit">
        {isSubmitting ? 'Đang đăng nhập...' : 'Đăng nhập'}
      </Button>
      {!staffOnly && (
        <p className="login-note">
          Chưa có tài khoản?{' '}
          <Link href="/dang-ky" style={{ color: 'var(--primary)', fontWeight: 600 }}>
            Đăng ký tài khoản học sinh
          </Link>
        </p>
      )}
      <p className="login-note">Quên mật khẩu? Liên hệ quản trị viên.</p>
    </form>
  );
}
