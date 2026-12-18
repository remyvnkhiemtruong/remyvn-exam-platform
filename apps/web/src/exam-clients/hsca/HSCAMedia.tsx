'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play, RotateCcw, Square, Upload, Volume2 } from 'lucide-react';
import { api } from '@/lib/api';
import { buildControlVersionHeaders } from '@/exam-clients/shared/attempt-lock';

const MAX_RECORDING_SECONDS = 300; // 5 minutes
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB
const CANDIDATE_AUDIO_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const;

function resolveAudioPlaysStorageKey(storageKey?: string, userId?: string): string | undefined {
  if (!storageKey) return undefined;
  const trimmedKey = storageKey.trim();
  if (!trimmedKey) return undefined;
  const trimmedUser = userId?.trim();
  if (trimmedUser && !trimmedKey.startsWith(`${trimmedUser}:`)) {
    return `hsca-audio-plays:${trimmedUser}:${trimmedKey}`;
  }
  return `hsca-audio-plays:${trimmedKey}`;
}

function readStoredPlays(storageKey?: string, userId?: string): number {
  const resolved = resolveAudioPlaysStorageKey(storageKey, userId);
  if (!resolved || typeof window === 'undefined') return 0;
  try {
    const raw = window.sessionStorage.getItem(resolved);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeStoredPlays(storageKey: string | undefined, count: number, userId?: string): void {
  const resolved = resolveAudioPlaysStorageKey(storageKey, userId);
  if (!resolved || typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(resolved, String(count));
  } catch {
    // Ignore storage quota or private-mode restriction
  }
}

function formatAudioClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * H-SCA Listening Audio Player with configurable max play count, session persistence,
 * and anti-scrubbing simulation mode.
 */
export function HSCAListeningPlayer({
  src,
  title,
  maxPlays,
  storageKey,
  userId,
  simulation = false,
}: {
  src: string;
  title?: string;
  maxPlays?: number;
  storageKey?: string;
  userId?: string;
  simulation?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [plays, setPlays] = useState<number>(() => readStoredPlays(storageKey, userId));
  const playsRef = useRef(plays);
  const activePlayRef = useRef(false);
  const [activeSession, setActiveSession] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const initial = readStoredPlays(storageKey, userId);
    playsRef.current = initial;
    setPlays(initial);
    activePlayRef.current = false;
    setActiveSession(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError('');
  }, [storageKey, userId, src]);

  const hasLimit = typeof maxPlays === 'number' && maxPlays > 0;
  const exhausted = hasLimit && !activeSession && plays >= maxPlays;
  const progressPercent =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  function handleTogglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (exhausted) return;
    setError('');
    if (audio.paused) {
      if (!activePlayRef.current && hasLimit && playsRef.current >= maxPlays) {
        return;
      }
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch(() => {
          setPlaying(false);
          setError('Không thể phát tệp âm thanh. Kiểm tra âm lượng hoặc thử lại.');
        });
      }
    } else {
      audio.pause();
    }
  }

  function handleRetryLoad() {
    setError('');
    audioRef.current?.load();
  }

  return (
    <div
      style={{
        display: 'grid',
        gap: '8px',
        padding: '12px 14px',
        border: '1px solid var(--border, #e5e7eb)',
        borderRadius: '8px',
        background: 'var(--surface-muted, #f4f4f5)',
        marginBlock: '10px',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          flexWrap: 'wrap',
          fontSize: '0.86rem',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
          <Volume2 size={16} aria-hidden="true" />
          {title || 'Tệp nghe (Listening)'}
        </span>
        {hasLimit && (
          <span style={{ color: exhausted ? '#b91c1c' : '#4b5563', fontWeight: 600 }}>
            Lượt nghe: {Math.min(plays, maxPlays)}/{maxPlays}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={exhausted}
          onClick={handleTogglePlay}
        >
          {playing ? (
            <>
              <Pause size={14} aria-hidden="true" /> Tạm dừng
            </>
          ) : (
            <>
              <Play size={14} aria-hidden="true" />{' '}
              {exhausted
                ? 'Đã hết lượt nghe'
                : activeSession
                  ? 'Tiếp tục nghe'
                  : 'Nghe đoạn âm thanh'}
            </>
          )}
        </button>

        {simulation && (
          <div
            style={{
              flex: '1 1 180px',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              minWidth: '140px',
            }}
          >
            <div
              role="progressbar"
              aria-label="Tiến độ đoạn âm thanh"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration || 0)}
              aria-valuenow={Math.round(currentTime)}
              style={{
                flex: 1,
                height: '8px',
                borderRadius: '999px',
                background: 'var(--border, #d4d4d8)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${progressPercent}%`,
                  height: '100%',
                  background: '#1d4ed8',
                  transition: 'width 150ms linear',
                }}
              />
            </div>
            <span
              style={{
                fontSize: '0.78rem',
                fontVariantNumeric: 'tabular-nums',
                color: '#4b5563',
                whiteSpace: 'nowrap',
              }}
            >
              {formatAudioClock(currentTime)} / {formatAudioClock(duration)}
            </span>
          </div>
        )}

        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          controls={!simulation && !exhausted}
          controlsList="nodownload"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onPlay={(e) => {
            if (!activePlayRef.current) {
              if (hasLimit && playsRef.current >= maxPlays) {
                e.currentTarget.pause();
                e.currentTarget.currentTime = 0;
                return;
              }
              activePlayRef.current = true;
              setActiveSession(true);
              const next = playsRef.current + 1;
              playsRef.current = next;
              setPlays(next);
              writeStoredPlays(storageKey, next, userId);
            }
            setError('');
            setPlaying(true);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            activePlayRef.current = false;
            setActiveSession(false);
            setPlaying(false);
          }}
          onError={() => {
            setPlaying(false);
            setError('Không thể tải tệp âm thanh. Kiểm tra kết nối mạng và thử lại.');
          }}
          style={simulation ? { display: 'none' } : { maxWidth: '100%', height: '36px' }}
        />
      </div>

      {error && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
            fontSize: '0.82rem',
            color: '#b91c1c',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={handleRetryLoad}
          >
            <RotateCcw size={13} aria-hidden="true" /> Tải lại âm thanh
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * H-SCA Speaking Recorder backed by real browser MediaRecorder and server upload.
 */
export function HSCASpeakingRecorder({
  attemptId,
  questionId,
  controlVersion,
  value,
  disabled,
  maxDurationSec = MAX_RECORDING_SECONDS,
  onUploaded,
}: {
  attemptId?: string;
  questionId?: string;
  controlVersion?: number;
  value?: string;
  disabled?: boolean;
  maxDurationSec?: number;
  onUploaded: (audioUrl: string) => void;
}) {
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mountedRef = useRef(true);
  const startingRef = useRef(false);
  const disabledRef = useRef(Boolean(disabled));
  const [starting, setStarting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localBlob, setLocalBlob] = useState<Blob | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const stopStreamTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
  }, []);

  const stopRecording = useCallback(() => {
    const recorder = mediaRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        stopStreamTracks();
      }
    } else {
      stopStreamTracks();
    }
    setRecording(false);
  }, [stopStreamTracks]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const recorder = mediaRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.onstop = null;
          recorder.ondataavailable = null;
          recorder.stop();
        } catch {
          // Ignore teardown errors
        }
      }
      stopStreamTracks();
    };
  }, [stopStreamTracks]);

  useEffect(() => {
    disabledRef.current = Boolean(disabled);
  }, [disabled]);

  useEffect(() => {
    if (disabled && recording) {
      stopRecording();
    }
  }, [disabled, recording, stopRecording]);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => {
      setSeconds((s) => (s < maxDurationSec ? s + 1 : s));
    }, 1000);
    return () => clearInterval(t);
  }, [recording, maxDurationSec]);

  useEffect(() => {
    if (!recording || seconds < maxDurationSec) return;
    setNotice(
      `Đã đạt thời lượng ghi âm tối đa (${Math.floor(maxDurationSec / 60)} phút). Vui lòng kiểm tra và lưu bài nói.`,
    );
    stopRecording();
  }, [recording, seconds, maxDurationSec, stopRecording]);

  useEffect(() => {
    return () => {
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [localUrl]);

  async function startRecording() {
    if (disabledRef.current || uploading || startingRef.current || recording) return;
    setError('');
    setNotice('');
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Trình duyệt của bạn không hỗ trợ ghi âm trực tiếp.');
      return;
    }

    startingRef.current = true;
    setStarting(true);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current || disabledRef.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const prevRecorder = mediaRef.current;
      if (prevRecorder && prevRecorder.state !== 'inactive') {
        try {
          prevRecorder.onstop = null;
          prevRecorder.ondataavailable = null;
          prevRecorder.onerror = null;
          prevRecorder.stop();
        } catch {
          // Ignore teardown errors
        }
      }
      mediaRef.current = null;
      stopStreamTracks();
      streamRef.current = stream;
      const selectedMime =
        typeof MediaRecorder.isTypeSupported === 'function'
          ? (CANDIDATE_AUDIO_MIMES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '')
          : '';
      const recorder = selectedMime
        ? new MediaRecorder(stream, { mimeType: selectedMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onerror = () => {
        stopStreamTracks();
        if (!mountedRef.current) return;
        setRecording(false);
        setError('Ghi âm gặp lỗi kỹ thuật. Vui lòng thử ghi âm lại.');
      };
      recorder.onstop = () => {
        stopStreamTracks();
        if (!mountedRef.current) return;
        const rawMime = recorder.mimeType || selectedMime || 'audio/webm';
        const safeMime = rawMime.split(';')[0]?.trim() || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: safeMime });
        chunksRef.current = [];
        if (blob.size === 0) {
          setError('Không ghi nhận được âm thanh. Vui lòng kiểm tra micro và thử lại.');
          return;
        }
        setLocalBlob(blob);
        setLocalUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
      };

      mediaRef.current = recorder;
      setSeconds(0);
      recorder.start();
      setRecording(true);
    } catch {
      if (stream) stream.getTracks().forEach((tr) => tr.stop());
      mediaRef.current = null;
      stopStreamTracks();
      if (!mountedRef.current) return;
      setRecording(false);
      setError('Không thể truy cập micro. Vui lòng cấp quyền micro trên trình duyệt và thử lại.');
    } finally {
      startingRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  }

  async function uploadRecording() {
    if (disabled || !localBlob || uploading || startingRef.current || !mountedRef.current) return;
    if (localBlob.size > MAX_UPLOAD_BYTES) {
      setNotice('');
      setError(
        'Tệp ghi âm vượt quá dung lượng cho phép (tối đa 12 MB). Vui lòng ghi âm ngắn hơn và thử lại.',
      );
      return;
    }
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Không thể đọc tệp ghi âm.'));
        reader.readAsDataURL(localBlob);
      });
      if (!mountedRef.current) return;
      const res = await api<{ url: string }>('/uploads/speaking-audio', {
        method: 'POST',
        headers: buildControlVersionHeaders(controlVersion),
        signal:
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(60_000)
            : undefined,
        body: JSON.stringify({
          dataUrl,
          ...(attemptId ? { attemptId } : {}),
          ...(questionId ? { questionId } : {}),
        }),
      });
      if (!mountedRef.current) return;
      onUploaded(res.url);
      setLocalBlob(null);
      setLocalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof Error ? e.message : 'Tải lên bài ghi âm thất bại. Vui lòng thử lại.');
    } finally {
      if (mountedRef.current) setUploading(false);
    }
  }

  return (
    <div
      style={{
        display: 'grid',
        gap: '10px',
        padding: '12px 14px',
        border: '1px solid var(--border, #e5e7eb)',
        borderRadius: '8px',
        background: 'var(--surface, #ffffff)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        {!recording ? (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={disabled || uploading || starting}
            onClick={() => void startRecording()}
          >
            <Mic size={14} aria-hidden="true" />{' '}
            {starting ? 'Đang mở micro...' : localBlob || value ? 'Ghi âm lại' : 'Bắt đầu ghi âm'}
          </button>
        ) : (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={stopRecording}
          >
            <Square size={14} aria-hidden="true" /> Dừng ghi âm ({formatAudioClock(seconds)} /{' '}
            {formatAudioClock(maxDurationSec)})
          </button>
        )}

        {localBlob && !recording && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={disabled || uploading || starting}
            onClick={() => void uploadRecording()}
          >
            <Upload size={14} aria-hidden="true" /> {uploading ? 'Đang tải lên...' : 'Lưu bài nói'}
          </button>
        )}

        {value && !localBlob && (
          <span style={{ fontSize: '0.82rem', color: '#15803d', fontWeight: 600 }}>
            Đã lưu bài ghi âm trên máy chủ
          </span>
        )}
      </div>

      {(localUrl || value) && (
        <audio controls src={localUrl ?? value} style={{ width: '100%', height: '38px' }} />
      )}

      {notice && (
        <div role="status" style={{ fontSize: '0.82rem', color: '#92400e' }}>
          {notice}
        </div>
      )}

      {error && (
        <div role="alert" style={{ fontSize: '0.82rem', color: '#b91c1c' }}>
          {error}{' '}
          {localBlob && (
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={disabled || uploading || starting}
              onClick={() => void uploadRecording()}
            >
              <RotateCcw size={13} aria-hidden="true" /> Thử tải lại
            </button>
          )}
        </div>
      )}
    </div>
  );
}
