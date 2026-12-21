'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Lock, Maximize2, RefreshCw, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api';

interface ExamAntiCheatGuardProps {
  /** Enforces mandatory fullscreen, anti-tab-switch, and anti-screenshot deterrence in SIMULATION/Contest exams. */
  enabled: boolean;
  /** Attempt ID for server-enforced >2 violation lock & Admin/Teacher unlock approval. */
  attemptId?: string;
  /** Student identity label rendered in the moving forensic anti-OBS watermark. */
  candidateLabel?: string;
  /** Session trace code rendered in the moving forensic anti-OBS watermark. */
  traceCode?: string;
}

/**
 * Maximum browser-level exam room anti-cheat & anti-capture guard (SIMULATION / Contest mode):
 * 1. Mandatory Fullscreen gate (when browser supports Fullscreen API) — obscures exam content whenever not in fullscreen.
 * 2. Anti-tab-switch & anti-blur blackout shield — hides exam immediately when switching tabs/windows/monitors.
 * 3. Anti-print hardening — blocks Ctrl+P / Cmd+P, overrides window.print(), hides body on beforeprint, plus @media print.
 * 4. Anti-screenshot & anti-recording — blocks PrintScreen, Win+Shift+S, Win+G, Win+Alt+R, Cmd+Shift+3/4/5,
 *    blocks navigator.mediaDevices.getDisplayMedia, clears clipboard, detects DevTools resize anomalies.
 * 5. High-density moving forensic watermark — deters OBS / external screen recorders & phone cameras.
 */
export function ExamAntiCheatGuard({
  enabled,
  attemptId,
  candidateLabel,
  traceCode,
}: ExamAntiCheatGuardProps) {
  const [fsSupported, setFsSupported] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(true);
  const [windowBlurred, setWindowBlurred] = useState(false);
  const [privacyShieldMsg, setPrivacyShieldMsg] = useState<string | null>(null);
  const [violationCount, setViolationCount] = useState(0);
  const [proctorLocked, setProctorLocked] = useState(false);
  const [checkingUnlock, setCheckingUnlock] = useState(false);
  const [lastViolationReason, setLastViolationReason] = useState<string | null>(null);
  const [fsError, setFsError] = useState('');
  const [wmShift, setWmShift] = useState(0);
  const lastReportAtRef = useRef(0);

  const checkProctorState = useCallback(async () => {
    if (!attemptId) return;
    setCheckingUnlock(true);
    try {
      const state = await api<{
        count: number;
        locked: boolean;
        lastReason: string | null;
      }>(`/attempts/${attemptId}/proctor-state`);
      setViolationCount(state.count);
      setProctorLocked(state.locked);
      if (state.lastReason) setLastViolationReason(state.lastReason);
    } catch {
      // ignore transient network error
    } finally {
      setCheckingUnlock(false);
    }
  }, [attemptId]);

  const reportViolationToServer = useCallback(
    (reason: string) => {
      const now = Date.now();
      if (now - lastReportAtRef.current < 1500) return;
      lastReportAtRef.current = now;
      setViolationCount((c) => c + 1);
      setLastViolationReason(reason);
      if (!attemptId) return;
      void api<{ count: number; locked: boolean; lastReason: string | null }>(
        `/attempts/${attemptId}/proctor-violation`,
        {
          method: 'POST',
          body: JSON.stringify({ reason }),
        },
      )
        .then((res) => {
          setViolationCount(res.count);
          if (res.locked) setProctorLocked(true);
        })
        .catch(() => undefined);
    },
    [attemptId],
  );

  const triggerPrivacyShield = useCallback(
    (msg: string, durationMs = 3000) => {
      setPrivacyShieldMsg(msg);
      reportViolationToServer(msg);
      window.setTimeout(() => {
        setPrivacyShieldMsg((cur) => (cur === msg ? null : cur));
      }, durationMs);
    },
    [reportViolationToServer],
  );

  // Sync initial proctor lock state on mount & poll every 5s while locked
  useEffect(() => {
    if (!enabled || !attemptId) return;
    void checkProctorState();
  }, [enabled, attemptId, checkProctorState]);

  useEffect(() => {
    if (!enabled || !attemptId || !proctorLocked) return;
    const timer = window.setInterval(() => {
      void checkProctorState();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [enabled, attemptId, proctorLocked, checkProctorState]);

  const enterFullscreen = useCallback(async () => {
    setFsError('');
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
      } else if (typeof el.webkitRequestFullscreen === 'function') {
        await el.webkitRequestFullscreen();
      }
      setIsFullscreen(Boolean(document.fullscreenElement));
    } catch {
      setFsError(
        'Trình duyệt chưa bật được toàn màn hình. Vui lòng bấm lại nút bên dưới hoặc nhấn phím F11.',
      );
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitFullscreenEnabled?: boolean;
    };
    const supported = Boolean(
      doc.fullscreenEnabled ||
      doc.webkitFullscreenEnabled ||
      typeof document.documentElement.requestFullscreen === 'function',
    );
    setFsSupported(supported);
    setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));

    const onFullscreenChange = () => {
      const active = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      setIsFullscreen(active);
      if (!active && supported) {
        reportViolationToServer('Thoát chế độ toàn màn hình trong khi đang làm bài.');
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        setWindowBlurred(true);
        reportViolationToServer('Chuyển sang tab hoặc ứng dụng khác trong khi đang làm bài.');
      }
    };

    const onWindowBlur = () => {
      setWindowBlurred(true);
    };

    const onWindowFocus = () => {
      // Keep warning visible until student acknowledges if violation occurred, or clear blur
      if (!document.hidden) {
        setWindowBlurred(false);
      }
    };

    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'TEXTAREA' || tag === 'INPUT' || target.isContentEditable;
    };

    const onContextMenu = (e: MouseEvent) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    };

    const onCopyOrCut = (e: ClipboardEvent) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
        triggerPrivacyShield('Không được phép sao chép nội dung đề thi.', 2200);
      }
    };

    const onDragStart = (e: DragEvent) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      const lower = key.toLowerCase();

      // Screenshot & screen-recording keys: PrintScreen, Win+Shift+S, Win+G, Win+Alt+R, Cmd+Shift+3/4/5/6
      if (
        key === 'PrintScreen' ||
        (e.metaKey && lower === 'g') ||
        (e.metaKey && e.altKey && lower === 'r') ||
        (e.shiftKey &&
          (e.metaKey || e.ctrlKey) &&
          (lower === 's' || key === '3' || key === '4' || key === '5' || key === '6'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        try {
          void navigator.clipboard?.writeText?.('').catch(() => undefined);
        } catch {
          // ignore
        }
        triggerPrivacyShield(
          'Cảnh báo: Không được phép chụp ảnh hoặc quay màn hình trong phòng thi! Hành vi đã được ghi nhận.',
          4000,
        );
        return;
      }

      // Block Print, Save, View Source, DevTools, New Tab/Window shortcuts
      if (
        key === 'F12' ||
        ((e.ctrlKey || e.metaKey) &&
          (lower === 'p' ||
            lower === 's' ||
            lower === 'u' ||
            lower === 't' ||
            lower === 'n' ||
            (e.shiftKey && (lower === 'i' || lower === 'j' || lower === 'c'))))
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (lower === 'p' || lower === 's') {
          triggerPrivacyShield('Không được phép in hoặc lưu đề thi trong phòng thi.', 2500);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        try {
          void navigator.clipboard?.writeText?.('').catch(() => undefined);
        } catch {
          // ignore
        }
        triggerPrivacyShield(
          'Cảnh báo: Không được phép chụp màn hình trong phòng thi! Hành vi đã được ghi nhận.',
          3500,
        );
      }
    };

    // Override window.print & beforeprint
    const originalPrint = window.print;
    try {
      window.print = () => {
        triggerPrivacyShield('Không được phép in đề thi (Ctrl+P) trong phòng thi.', 3500);
      };
    } catch {
      // ignore read-only print in strict browsers
    }

    const onBeforePrint = () => {
      document.body.style.visibility = 'hidden';
      triggerPrivacyShield('Không được phép in đề thi (Ctrl+P) trong phòng thi.', 3500);
    };
    const onAfterPrint = () => {
      document.body.style.visibility = '';
    };

    // Block browser-level Screen Capture API (getDisplayMedia)
    const mediaDevices = navigator.mediaDevices as
      (MediaDevices & { getDisplayMedia?: MediaDevices['getDisplayMedia'] }) | undefined;
    const originalGetDisplayMedia = mediaDevices?.getDisplayMedia?.bind(mediaDevices);
    if (mediaDevices && typeof mediaDevices.getDisplayMedia === 'function') {
      try {
        mediaDevices.getDisplayMedia = () => {
          triggerPrivacyShield(
            'Cảnh báo: Đã chặn yêu cầu quay/chia sẻ màn hình trong phòng thi!',
            4000,
          );
          return Promise.reject(
            new DOMException('Screen capture disabled during exam', 'NotAllowedError'),
          );
        };
      } catch {
        // ignore if non-writable
      }
    }

    // Periodic watermark drift (anti-OBS / anti-camera) + DevTools size check
    const driftTimer = window.setInterval(() => {
      setWmShift((s) => (s + 1) % 6);
      if (
        Boolean(doc.fullscreenElement || doc.webkitFullscreenElement) &&
        (window.outerWidth - window.innerWidth > 180 ||
          window.outerHeight - window.innerHeight > 180)
      ) {
        triggerPrivacyShield(
          'Phát hiện mở công cụ nhà phát triển (DevTools). Vui lòng đóng lại để tiếp tục làm bài.',
          3500,
        );
      }
    }, 4500);

    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('copy', onCopyOrCut);
    document.addEventListener('cut', onCopyOrCut);
    document.addEventListener('dragstart', onDragStart);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    return () => {
      window.clearInterval(driftTimer);
      try {
        window.print = originalPrint;
      } catch {
        // ignore
      }
      if (mediaDevices && originalGetDisplayMedia) {
        try {
          mediaDevices.getDisplayMedia = originalGetDisplayMedia;
        } catch {
          // ignore
        }
      }
      document.body.style.visibility = '';
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('copy', onCopyOrCut);
      document.removeEventListener('cut', onCopyOrCut);
      document.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [enabled, triggerPrivacyShield]);

  if (!enabled) return null;

  const needsFullscreen = fsSupported && !isFullscreen;
  const showBlackout = proctorLocked || Boolean(privacyShieldMsg) || windowBlurred;
  const wmText = [candidateLabel, traceCode, 'KHÔNG CHỤP / QUAY MÀN HÌNH']
    .filter(Boolean)
    .join(' · ');

  const forensicWatermark = wmText ? (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9990,
        pointerEvents: 'none',
        userSelect: 'none',
        overflow: 'hidden',
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gridTemplateRows: 'repeat(4, 1fr)',
        alignItems: 'center',
        justifyItems: 'center',
        transform: `translate(${(wmShift % 3) * 14 - 14}px, ${Math.floor(wmShift / 3) * 12 - 6}px)`,
        transition: 'transform 1.2s ease',
      }}
    >
      {Array.from({ length: 12 }).map((_, idx) => (
        <span
          key={idx}
          style={{
            transform: 'rotate(-24deg)',
            fontSize: '12px',
            fontWeight: 700,
            letterSpacing: '0.06em',
            color: 'rgba(15, 23, 42, 0.09)',
            whiteSpace: 'nowrap',
          }}
        >
          {wmText}
        </span>
      ))}
    </div>
  ) : null;

  if (!needsFullscreen && !showBlackout) {
    return forensicWatermark;
  }

  return (
    <>
      {forensicWatermark}
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Bảo vệ phòng thi"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          background: showBlackout ? 'rgba(9, 13, 22, 0.98)' : 'rgba(15, 23, 42, 0.88)',
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
          color: '#f8fafc',
        }}
      >
        <div
          style={{
            maxWidth: '480px',
            width: '100%',
            background: '#111827',
            border: '1px solid rgba(255,255,255,0.14)',
            borderRadius: '14px',
            padding: '28px 24px',
            textAlign: 'center',
            boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
            display: 'grid',
            gap: '14px',
          }}
        >
          <div
            style={{
              margin: '0 auto',
              width: '52px',
              height: '52px',
              borderRadius: '999px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: showBlackout ? 'rgba(239,68,68,0.18)' : 'rgba(59,130,246,0.18)',
              color: showBlackout ? '#f87171' : '#60a5fa',
            }}
          >
            {proctorLocked ? (
              <Lock size={28} aria-hidden="true" />
            ) : showBlackout ? (
              <ShieldAlert size={28} aria-hidden="true" />
            ) : (
              <Maximize2 size={26} aria-hidden="true" />
            )}
          </div>

          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#ffffff' }}>
            {proctorLocked
              ? 'Bài thi đã bị tạm khóa do vi phạm quy chế'
              : privacyShieldMsg
                ? 'Cảnh báo vi phạm quy chế phòng thi'
                : windowBlurred
                  ? 'Không được phép chuyển tab hoặc rời cửa sổ thi'
                  : 'Bắt buộc chế độ toàn màn hình'}
          </h2>

          <p style={{ margin: 0, fontSize: '0.92rem', lineHeight: 1.55, color: '#cbd5e1' }}>
            {proctorLocked
              ? 'Bạn đã vi phạm quy chế phòng thi quá 2 lần. Hệ thống đã khóa bài thi và gửi thông báo đến Quản trị viên và Giáo viên. Chỉ khi được duyệt mở khóa bạn mới có thể tiếp tục làm bài.'
              : privacyShieldMsg
                ? privacyShieldMsg
                : windowBlurred
                  ? 'Hệ thống đã tạm che nội dung đề thi khi bạn rời khỏi cửa sổ làm bài. Vui lòng quay lại phòng thi ngay.'
                  : 'Kỳ thi yêu cầu bật toàn màn hình, không chuyển tab và không chụp màn hình trong suốt thời gian làm bài.'}
          </p>

          {violationCount > 0 && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '8px',
                background: 'rgba(239,68,68,0.14)',
                border: '1px solid rgba(239,68,68,0.35)',
                fontSize: '0.84rem',
                color: '#fecaca',
              }}
            >
              Đã ghi nhận <strong>{violationCount} lần</strong> cảnh báo giám sát
              {lastViolationReason ? `: ${lastViolationReason}` : '.'}
            </div>
          )}

          {fsError && (
            <p style={{ margin: 0, fontSize: '0.84rem', color: '#fca5a5' }} role="alert">
              {fsError}
            </p>
          )}

          {proctorLocked ? (
            <button
              type="button"
              className="button button-secondary"
              style={{ width: '100%', justifyContent: 'center', padding: '12px 16px' }}
              disabled={checkingUnlock}
              onClick={() => void checkProctorState()}
            >
              <RefreshCw size={16} aria-hidden="true" />{' '}
              {checkingUnlock ? 'Đang kiểm tra...' : 'Kiểm tra trạng thái duyệt mở khóa'}
            </button>
          ) : (
            needsFullscreen &&
            !privacyShieldMsg && (
              <button
                type="button"
                className="button button-primary"
                style={{ width: '100%', justifyContent: 'center', padding: '12px 16px' }}
                onClick={() => void enterFullscreen()}
              >
                <Maximize2 size={16} aria-hidden="true" /> Bật toàn màn hình để tiếp tục làm bài
              </button>
            )
          )}
        </div>
      </div>
    </>
  );
}
