'use client';

import { useCallback, useEffect, useState } from 'react';
import { Maximize2, ShieldAlert } from 'lucide-react';

interface ExamAntiCheatGuardProps {
  /** Enforces mandatory fullscreen, anti-tab-switch, and anti-screenshot deterrence in SIMULATION/Contest exams. */
  enabled: boolean;
}

/**
 * Exam room proctoring & anti-cheat overlay (SIMULATION / Contest mode):
 * 1. Mandatory Fullscreen gate (when browser supports Fullscreen API) — obscures exam content whenever not in fullscreen.
 * 2. Anti-tab-switch & anti-blur blackout shield — hides exam immediately when switching tabs/windows and logs/warns on return.
 * 3. Anti-screenshot / copy / print deterrence — intercepts PrintScreen, Win+Shift+S, Cmd+Shift+3/4/5, Ctrl+P/S/U/Shift+I/F12,
 *    context menu, and copy/cut outside essay textareas, triggering an immediate privacy blackout shield.
 */
export function ExamAntiCheatGuard({ enabled }: ExamAntiCheatGuardProps) {
  const [fsSupported, setFsSupported] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(true);
  const [windowBlurred, setWindowBlurred] = useState(false);
  const [privacyShieldMsg, setPrivacyShieldMsg] = useState<string | null>(null);
  const [violationCount, setViolationCount] = useState(0);
  const [lastViolationReason, setLastViolationReason] = useState<string | null>(null);
  const [fsError, setFsError] = useState('');

  const triggerPrivacyShield = useCallback((msg: string, durationMs = 3000) => {
    setPrivacyShieldMsg(msg);
    setViolationCount((c) => c + 1);
    setLastViolationReason(msg);
    window.setTimeout(() => {
      setPrivacyShieldMsg((cur) => (cur === msg ? null : cur));
    }, durationMs);
  }, []);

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
        setViolationCount((c) => c + 1);
        setLastViolationReason('Thoát chế độ toàn màn hình trong khi đang làm bài.');
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        setWindowBlurred(true);
        setViolationCount((c) => c + 1);
        setLastViolationReason('Chuyển sang tab hoặc ứng dụng khác trong khi đang làm bài.');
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

      // Screenshot keys: PrintScreen, Win+Shift+S, Cmd+Shift+3/4/5
      if (
        key === 'PrintScreen' ||
        (e.shiftKey &&
          (e.metaKey || e.ctrlKey) &&
          (lower === 's' || key === '3' || key === '4' || key === '5'))
      ) {
        e.preventDefault();
        e.stopPropagation();
        try {
          void navigator.clipboard?.writeText?.('').catch(() => undefined);
        } catch {
          // ignore
        }
        triggerPrivacyShield(
          'Cảnh báo: Không được phép chụp màn hình trong phòng thi! Hành vi đã được ghi nhận.',
          3500,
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

    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('copy', onCopyOrCut);
    document.addEventListener('cut', onCopyOrCut);
    document.addEventListener('dragstart', onDragStart);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange as EventListener);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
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
  const showBlackout = Boolean(privacyShieldMsg) || windowBlurred;

  if (!needsFullscreen && !showBlackout) {
    return null;
  }

  return (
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
          {showBlackout ? (
            <ShieldAlert size={28} aria-hidden="true" />
          ) : (
            <Maximize2 size={26} aria-hidden="true" />
          )}
        </div>

        <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700, color: '#ffffff' }}>
          {privacyShieldMsg
            ? 'Cảnh báo vi phạm quy chế phòng thi'
            : windowBlurred
              ? 'Không được phép chuyển tab hoặc rời cửa sổ thi'
              : 'Bắt buộc chế độ toàn màn hình'}
        </h2>

        <p style={{ margin: 0, fontSize: '0.92rem', lineHeight: 1.55, color: '#cbd5e1' }}>
          {privacyShieldMsg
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

        {needsFullscreen && !privacyShieldMsg && (
          <button
            type="button"
            className="button button-primary"
            style={{ width: '100%', justifyContent: 'center', padding: '12px 16px' }}
            onClick={() => void enterFullscreen()}
          >
            <Maximize2 size={16} aria-hidden="true" /> Bật toàn màn hình để tiếp tục làm bài
          </button>
        )}
      </div>
    </div>
  );
}
