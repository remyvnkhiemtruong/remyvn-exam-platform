'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useUser } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatDateTimeShort, isAlwaysOpenIso } from '@/lib/format';
import type { ExamDetail, Mode } from '@/lib/types';

export function Instructions({
  exam,
  mode,
  contestId: propContestId,
}: {
  exam: ExamDetail;
  mode: Mode;
  contestId?: string;
}) {
  const user = useUser();
  const router = useRouter();
  const searchParams = useSearchParams();
  const key = useRef<string | null>(null);
  const busy = useRef(false);
  const [agreed, setAgreed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [accessCode, setAccessCode] = useState('');
  const [error, setError] = useState('');

  const queryContestId = searchParams.get('contestId')?.trim() || undefined;
  const resolvedContestId = propContestId?.trim() || queryContestId || exam.contest?.id;

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const effectiveMode: Mode =
    !isStaff && mode === 'PRACTICE' && !exam.modes.includes('PRACTICE') ? 'SIMULATION' : mode;
  const needsCode = Boolean(exam.requiresAccessCode && !isStaff);

  const contest = exam.contest ?? null;
  const nowMs = exam.serverTime ? Date.parse(exam.serverTime) : Date.now();
  const contestAlwaysOpen = Boolean(contest && isAlwaysOpenIso(contest.endsAt));
  const contestStatus: 'UPCOMING' | 'RUNNING' | 'ENDED' | null = contest
    ? nowMs < Date.parse(contest.startsAt)
      ? 'UPCOMING'
      : contestAlwaysOpen || nowMs <= Date.parse(contest.endsAt)
        ? 'RUNNING'
        : 'ENDED'
    : null;

  const contestUpcomingBlocked = !isStaff && contestStatus === 'UPCOMING';
  const contestEndedBlocked =
    !isStaff && contestStatus === 'ENDED' && contest?.allowVirtualAfterEnd === false;
  const contestBlocked = contestUpcomingBlocked || contestEndedBlocked;

  const slug = (exam.typeCode ?? 'VSAT').toLowerCase();
  const nextParams = new URLSearchParams({ mode: effectiveMode });
  if (resolvedContestId) nextParams.set('contestId', resolvedContestId);
  const backDetailHref = resolvedContestId
    ? `/exams/${exam.id}?contestId=${encodeURIComponent(resolvedContestId)}`
    : `/exams/${exam.id}`;

  async function start(e?: FormEvent) {
    e?.preventDefault();
    if (busy.current || !user.data || contestBlocked) return;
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
          ...(resolvedContestId ? { contestId: resolvedContestId } : {}),
          ...(needsCode ? { accessCode: accessCode.trim() } : {}),
        }),
      });
      router.push(`/${slug}/exam-room/${attempt.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể bắt đầu bài thi.');
      busy.current = false;
      setStarting(false);
    }
  }

  return (
    <div className="container section narrow">
      <h1>Hướng dẫn làm bài</h1>
      <div className="instruction-summary">
        <h2>{contest ? contest.title : exam.title}</h2>
        <p>
          {exam.subjectName} · {exam.minutes} phút · {exam.questionCount} câu ·{' '}
          {effectiveMode === 'SIMULATION' ? 'Thi chính thức' : 'Luyện tập'}
        </p>
        <p>
          {isStaff ? 'Người xem thử' : 'Thí sinh'}:{' '}
          {user.data?.fullName ?? (user.isPending ? 'Đang tải...' : 'Chưa đăng nhập')}
        </p>
        {isStaff && (
          <p className="portal-table-sub">Chế độ xem thử — không tính vào bảng xếp hạng.</p>
        )}
      </div>
      <ol className="instructions-list">
        <li>Hết giờ, hệ thống tự nộp bài; tải lại trang không tăng thời gian.</li>
        <li>Bài làm được tự động lưu trong quá trình thi.</li>
        <li>Chỉ mở bài thi trên một tab trình duyệt duy nhất.</li>
        {exam.subjectSlug.endsWith('ngu-van') && (
          <li>Phần tự luận được giáo viên chấm sau khi nộp bài.</li>
        )}
      </ol>

      {contestBlocked && (
        <div role="alert" className="notice error" style={{ marginBottom: '16px' }}>
          <div>
            <strong>
              {contestUpcomingBlocked ? 'Kỳ thi chưa đến giờ mở phòng thi' : 'Kỳ thi đã kết thúc'}
            </strong>
            <p>
              {contestUpcomingBlocked && contest
                ? `Phòng thi sẽ mở lúc ${formatDateTimeShort(contest.startsAt)}. Vui lòng quay lại phòng chờ để theo dõi đếm ngược.`
                : 'Kỳ thi này đã đóng và không mở chế độ luyện tập sau giờ thi.'}
            </p>
          </div>
        </div>
      )}

      <form onSubmit={(e) => void start(e)}>
        {!contestBlocked && needsCode && (
          <label className="exam-access-code-field">
            <strong>Mã kỳ thi</strong>
            <input
              type="text"
              value={accessCode}
              onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
              placeholder="Nhập mã kỳ thi"
              autoComplete="off"
              maxLength={60}
            />
          </label>
        )}
        {!contestBlocked && (
          <label className="agreement">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            Tôi đã đọc hướng dẫn.
          </label>
        )}
        {error && (
          <div role="alert" className="notice error">
            <p>{error}</p>
          </div>
        )}
        {user.error && (
          <p role="alert" className="field-error">
            Không thể kiểm tra tài khoản. Vui lòng tải lại trang.
          </p>
        )}
        {user.data ? (
          contestBlocked ? (
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <Button type="button" disabled>
                {contestUpcomingBlocked ? 'Chờ đến giờ mở phòng thi' : 'Kỳ thi đã kết thúc'}
              </Button>
              <Link className="button button-secondary" href={backDetailHref}>
                Quay lại chi tiết đề
              </Link>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <Button
                type="submit"
                disabled={!agreed || starting || (needsCode && !accessCode.trim())}
              >
                {starting ? 'Đang mở...' : isStaff ? 'Xem thử đề' : 'Bắt đầu thi'}
              </Button>
              {isStaff && (
                <Link className="button button-secondary" href="/admin">
                  Quay lại
                </Link>
              )}
            </div>
          )
        ) : (
          !user.isPending && (
            <Link
              className="button button-primary"
              href={`/login?next=${encodeURIComponent(`/${slug}/instructions/${exam.id}?${nextParams.toString()}`)}`}
            >
              Đăng nhập để bắt đầu
            </Link>
          )
        )}
      </form>
    </div>
  );
}
