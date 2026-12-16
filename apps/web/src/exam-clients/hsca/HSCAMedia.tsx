'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, Play, RotateCcw, Square, Upload, Volume2 } from 'lucide-react';
import { api } from '@/lib/api';

/**
 * H-SCA Listening Audio Player with configurable max play count.
 */
export function HSCAListeningPlayer({
  src,
  title,
  maxPlays,
}: {
  src: string;
  title?: string;
  maxPlays?: number;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [plays, setPlays] = useState(0);
  const [playing, setPlaying] = useState(false);

  const exhausted = typeof maxPlays === 'number' && maxPlays > 0 && plays >= maxPlays;

  function handlePlay() {
    if (exhausted || !audioRef.current) return;
    if (audioRef.current.paused) {
      void audioRef.current.play();
    } else {
      audioRef.current.pause();
    }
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
        {typeof maxPlays === 'number' && maxPlays > 0 && (
          <span style={{ color: exhausted ? '#b91c1c' : '#4b5563', fontWeight: 600 }}>
            Lượt nghe: {plays}/{maxPlays}
          </span>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={exhausted}
          onClick={handlePlay}
        >
          <Play size={14} aria-hidden="true" />{' '}
          {exhausted ? 'Đã hết lượt nghe' : playing ? 'Tạm dừng' : 'Nghe đoạn âm thanh'}
        </button>
        <audio
          ref={audioRef}
          src={src}
          controls={!exhausted}
          controlsList="nodownload"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPlays((p) => p + 1);
          }}
          style={{ maxWidth: '100%', height: '36px' }}
        />
      </div>
    </div>
  );
}

/**
 * H-SCA Speaking Recorder backed by real browser MediaRecorder and server upload.
 */
export function HSCASpeakingRecorder({
  value,
  disabled,
  onUploaded,
}: {
  value?: string;
  disabled?: boolean;
  onUploaded: (audioUrl: string) => void;
}) {
  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const [localBlob, setLocalBlob] = useState<Blob | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [recording]);

  useEffect(() => {
    return () => {
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [localUrl]);

  async function startRecording() {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/ogg')
          ? 'audio/ogg'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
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
      setError('Không thể truy cập micro. Vui lòng cấp quyền micro trên trình duyệt và thử lại.');
    }
  }

  function stopRecording() {
    mediaRef.current?.stop();
    setRecording(false);
  }

  async function uploadRecording() {
    if (!localBlob) return;
    setUploading(true);
    setError('');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Không thể đọc tệp ghi âm.'));
        reader.readAsDataURL(localBlob);
      });
      const res = await api<{ url: string }>('/uploads/speaking-audio', {
        method: 'POST',
        body: JSON.stringify({ dataUrl }),
      });
      onUploaded(res.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Tải lên bài ghi âm thất bại. Vui lòng thử lại.');
    } finally {
      setUploading(false);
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
            disabled={disabled || uploading}
            onClick={() => void startRecording()}
          >
            <Mic size={14} aria-hidden="true" /> {localBlob || value ? 'Ghi âm lại' : 'Bắt đầu ghi âm'}
          </button>
        ) : (
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={stopRecording}
          >
            <Square size={14} aria-hidden="true" /> Dừng ghi âm ({seconds}s)
          </button>
        )}

        {localBlob && !recording && (
          <button
            type="button"
            className="button button-primary button-small"
            disabled={disabled || uploading}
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

      {error && (
        <div role="alert" style={{ fontSize: '0.82rem', color: '#b91c1c' }}>
          {error}{' '}
          {localBlob && (
            <button
              type="button"
              className="button button-secondary button-small"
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
