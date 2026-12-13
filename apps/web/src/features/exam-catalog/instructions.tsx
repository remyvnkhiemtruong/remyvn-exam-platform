'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { ExamDetail, Mode } from '@/lib/types';
export function Instructions({ exam, mode }: { exam: ExamDetail; mode: Mode }) {
  const effectiveMode: Mode =
    mode === 'PRACTICE' && !exam.modes.includes('PRACTICE') ? 'SIMULATION' : mode;
  const user = useUser(),
    router = useRouter(),
    key = useRef<string | null>(null),
    busy = useRef(false);
  const [agreed, setAgreed] = useState(false),
    [starting, setStarting] = useState(false),
    [accessCode, setAccessCode] = useState(''),
    [error, setError] = useState(''),
    [connection, setConnection] = useState('');
  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  async function checkConnection() {
    setConnection('Đang kiểm tra...');
    try {
      const start = performance.now();
      await api('/ready');
      setConnection(`Đã kết nối · ${Math.round(performance.now() - start)} ms`);
    } catch {
      setConnection('Chưa kết nối được hệ thống. Thử lại.');
    }
  }
  async function start() {
    if (busy.current || !agreed || !user.data || isStaff) return;
    if (exam.requiresAccessCode && !accessCode.trim()) {
      setError('Vui lòng nhập mã kỳ thi do giáo viên hoặc quản trị viên cung cấp.');
      return;
    }
    busy.current = true;
    setStarting(true);
    setError('');
    key.current ??= crypto.randomUUID();
    try {
      const attempt = await api<{ id: string }>(`/exams/${exam.id}/attempts`, {
        method: 'POST',
        body: JSON.stringify({
          mode: effectiveMode,
          idempotencyKey: key.current,
          ...(exam.requiresAccessCode ? { accessCode: accessCode.trim() } : {}),
        }),
      });
      const slug = (exam.typeCode ?? 'VSAT').toLowerCase();
      router.push(`/${slug}/exam-room/${attempt.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không thể bắt đầu bài thi.');
      busy.current = false;
      setStarting(false);
    }
  }
  return (
    <div className="container section narrow">
      <p className="eyebrow">TRƯỚC KHI BẮT ĐẦU</p>
      <h1>Hướng dẫn làm bài</h1>
      <div className="instruction-summary">
        <h2>{exam.title}</h2>
        <p>
          {exam.subjectName} · {exam.minutes} phút · {exam.questionCount} câu ·{' '}
          {effectiveMode === 'SIMULATION' ? 'Thi thử' : 'Luyện tập'}
        </p>
        <p>
          Thí sinh:{' '}
          {user.data?.fullName ??
            (user.isPending ? 'Đang kiểm tra tài khoản...' : 'Chưa đăng nhập')}
        </p>
      </div>
      <ol className="instructions-list">
        <li>Đọc yêu cầu của từng phần trước khi trả lời.</li>
        <li>Hết giờ, bài tự kết thúc. Tải lại trang không làm tăng thời gian.</li>
        <li>Bài làm được lưu tự động. Kiểm tra trạng thái lưu ở cuối trang.</li>
        <li>
          Khi mất mạng, bản nháp được giữ trên thiết bị và gửi lại khi có mạng. Đáp án gửi sau hạn
          không được tính điểm.
        </li>
        <li>Chỉ mở bài trong một cửa sổ. Khi nộp bài, chờ xác nhận trước khi đóng trang.</li>
        {exam.subjectSlug === 'ngu-van' && (
          <li>Phần tự luận chờ chấm. Tổng điểm chỉ có sau khi chấm xong.</li>
        )}
      </ol>
      <div className="connection-check">
        <Button variant="secondary" onClick={() => void checkConnection()}>
          Kiểm tra kết nối
        </Button>
        <span role="status">{connection}</span>
      </div>
      {exam.requiresAccessCode && !isStaff && (
        <label className="exam-access-code-field">
          <strong>Mã kỳ thi (bắt buộc)</strong>
          <input
            type="text"
            value={accessCode}
            onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
            placeholder="Nhập mã kỳ thi..."
            autoComplete="off"
          />
        </label>
      )}
      <label className="agreement">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        Tôi đã đọc hướng dẫn.
      </label>
      {error && (
        <div role="alert" className="notice error">
          <p>{error}</p>
        </div>
      )}
      {user.error && (
        <p role="alert" className="field-error">
          Không thể kiểm tra tài khoản. Kiểm tra mạng rồi tải lại trang.
        </p>
      )}
      {isStaff ? (
        <div className="notice notice-warning" role="status">
          <div>
            <strong>Tài khoản quản trị / giáo viên</strong>
            <p>Tài khoản của bạn chỉ dùng cho Dashboard Quản trị, không tham gia làm bài thi.</p>
            <Link className="button button-primary button-small" href="/admin">
              Mở Dashboard Quản trị
            </Link>
          </div>
        </div>
      ) : user.data ? (
        <Button
          disabled={!agreed || starting || (exam.requiresAccessCode && !accessCode.trim())}
          onClick={() => void start()}
        >
          {starting ? 'Đang mở bài...' : 'Bắt đầu thi'}
        </Button>
      ) : (
        !user.isPending && (
          <Link
            className="button button-primary"
            href={`/login?next=${encodeURIComponent(`/${(exam.typeCode ?? 'VSAT').toLowerCase()}/instructions/${exam.id}?mode=${effectiveMode}`)}`}
          >
            Đăng nhập để bắt đầu
          </Link>
        )
      )}
    </div>
  );
}
