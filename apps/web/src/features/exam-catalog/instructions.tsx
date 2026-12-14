'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { ExamDetail, Mode } from '@/lib/types';

export function Instructions({ exam, mode }: { exam: ExamDetail; mode: Mode }) {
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
  const effectiveMode: Mode =
    !isStaff && mode === 'PRACTICE' && !exam.modes.includes('PRACTICE') ? 'SIMULATION' : mode;
  const needsCode = Boolean(exam.requiresAccessCode && !isStaff);

  async function checkConnection() {
    setConnection('Đang kiểm tra...');
    try {
      const start = performance.now();
      await api('/ready');
      setConnection(`Đã kết nối · ${Math.round(performance.now() - start)} ms`);
    } catch {
      setConnection('Chưa kết nối được hệ thống. Vui lòng thử lại.');
    }
  }

  async function start(e?: FormEvent) {
    e?.preventDefault();
    if (busy.current || !user.data) return;
    if (!agreed) {
      setError('Vui lòng đánh dấu xác nhận "Tôi đã đọc hướng dẫn" trước khi bắt đầu.');
      return;
    }
    if (needsCode && !accessCode.trim()) {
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
          ...(needsCode ? { accessCode: accessCode.trim() } : {}),
        }),
      });
      const slug = (exam.typeCode ?? 'VSAT').toLowerCase();
      router.push(`/${slug}/exam-room/${attempt.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể bắt đầu bài thi.');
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
          {effectiveMode === 'SIMULATION' ? 'Thi chính thức / Thi thử' : 'Luyện tập'}
        </p>
        <p>
          {isStaff ? 'Người xem thử' : 'Thí sinh'}:{' '}
          {user.data?.fullName ??
            (user.isPending ? 'Đang kiểm tra tài khoản...' : 'Chưa đăng nhập')}
        </p>
      </div>
      {isStaff && (
        <div className="notice notice-warning" role="status" style={{ marginBottom: '16px' }}>
          <div>
            <strong>Chế độ xem thử đề thi (Quản trị viên / Giáo viên)</strong>
            <p>
              Bạn có thể mở phòng thi để kiểm tra hiển thị đề, công thức và câu hỏi. Lượt xem thử
              không được tính vào bảng xếp hạng kỳ thi.
            </p>
          </div>
        </div>
      )}
      <ol className="instructions-list">
        <li>Đọc kỹ yêu cầu của từng phần trước khi trả lời.</li>
        <li>Hết giờ, bài thi tự kết thúc. Tải lại trang không làm tăng thời gian.</li>
        <li>Bài làm được lưu tự động. Kiểm tra trạng thái lưu ở cuối trang.</li>
        <li>
          Khi mất mạng, bản nháp được giữ trên thiết bị và gửi lại khi có mạng. Đáp án gửi sau hạn
          không được tính điểm.
        </li>
        <li>Chỉ mở bài trong một cửa sổ. Khi nộp bài, chờ xác nhận trước khi đóng trang.</li>
        {exam.subjectSlug === 'ngu-van' && (
          <li>Phần tự luận chờ chấm. Tổng điểm chỉ có sau khi giáo viên hoàn tất chấm điểm.</li>
        )}
      </ol>
      <div className="connection-check">
        <Button type="button" variant="secondary" onClick={() => void checkConnection()}>
          Kiểm tra kết nối
        </Button>
        <span role="status">{connection}</span>
      </div>
      <form onSubmit={(e) => void start(e)}>
        {needsCode && (
          <label className="exam-access-code-field">
            <strong>Mã kỳ thi (bắt buộc)</strong>
            <input
              type="text"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
              placeholder="Nhập mã kỳ thi..."
              autoComplete="off"
              maxLength={60}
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
            Không thể kiểm tra tài khoản. Vui lòng kiểm tra mạng rồi tải lại trang.
          </p>
        )}
        {user.data ? (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
            <Button
              type="submit"
              disabled={!agreed || starting || (needsCode && !accessCode.trim())}
            >
              {starting
                ? 'Đang mở phòng thi...'
                : isStaff
                  ? 'Bắt đầu xem thử đề'
                  : 'Bắt đầu thi'}
            </Button>
            {isStaff && (
              <Link className="button button-secondary" href="/admin">
                Quay lại trang quản trị
              </Link>
            )}
          </div>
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
      </form>
    </div>
  );
}
