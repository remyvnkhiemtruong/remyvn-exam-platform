'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { useUser } from '@/components/providers';
import { formatDateTimeShort, isAlwaysOpenIso } from '@/lib/format';
import type { ExamDetail, Mode } from '@/lib/types';
import {
  ATTEMPT_STATUS_LABELS,
  MODE_LABELS,
  formatExamCode,
} from '../../../../../packages/exam-config/src/index';

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hms = [hours, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
  return days > 0 ? `${days} ngày ${hms}` : hms;
}

export function ExamDetailView({ exam }: { exam: ExamDetail }) {
  const router = useRouter();
  const user = useUser();
  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const practiceAvailable = exam.modes.includes('PRACTICE');
  const [mode, setMode] = useState<Mode>(exam.modes[0] ?? 'SIMULATION');
  const code = exam.typeCode ?? 'VSAT';
  const slug = code.toLowerCase();
  const sectioned = code === 'HSA' || code === 'QDA';

  // Server-anchored live clock for countdown before start / before close
  const offsetRef = useRef<number>(exam.serverTime ? Date.parse(exam.serverTime) - Date.now() : 0);
  const [nowMs, setNowMs] = useState<number>(() =>
    exam.serverTime ? Date.parse(exam.serverTime) : Date.now(),
  );
  const refreshedOnUnlockRef = useRef(false);
  const refreshedOnEndRef = useRef(false);

  useEffect(() => {
    if (!exam.serverTime) return;
    const parsed = Date.parse(exam.serverTime);
    if (!Number.isNaN(parsed)) {
      offsetRef.current = parsed - Date.now();
      setNowMs(parsed);
    }
  }, [exam.serverTime]);

  const contest = exam.contest ?? null;
  const startsMs = contest ? Date.parse(contest.startsAt) : null;
  const endsMs = contest ? Date.parse(contest.endsAt) : null;
  const alwaysOpen = Boolean(contest && isAlwaysOpenIso(contest.endsAt));

  const liveStatus: 'UPCOMING' | 'RUNNING' | 'ENDED' | null = contest
    ? startsMs !== null && nowMs < startsMs
      ? 'UPCOMING'
      : alwaysOpen || (endsMs !== null && nowMs <= endsMs)
        ? 'RUNNING'
        : 'ENDED'
    : null;

  const shouldTick = Boolean(
    contest && (liveStatus === 'UPCOMING' || (liveStatus === 'RUNNING' && !alwaysOpen)),
  );

  useEffect(() => {
    if (!contest || !shouldTick) return;
    const id = window.setInterval(() => {
      const nextNow = Date.now() + offsetRef.current;
      setNowMs(nextNow);
      if (
        startsMs !== null &&
        contest.status === 'UPCOMING' &&
        nextNow >= startsMs &&
        !refreshedOnUnlockRef.current
      ) {
        refreshedOnUnlockRef.current = true;
        router.refresh();
      }
      if (
        endsMs !== null &&
        !alwaysOpen &&
        contest.status !== 'ENDED' &&
        nextNow > endsMs &&
        !refreshedOnEndRef.current
      ) {
        refreshedOnEndRef.current = true;
        router.refresh();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [alwaysOpen, contest, endsMs, router, shouldTick, startsMs]);

  const myAttempts = exam.myAttempts ?? [];
  const inProgressAttempt = myAttempts.find((a) => a.status === 'IN_PROGRESS') ?? null;
  const finishedAttempts = myAttempts.filter((a) => a.status !== 'IN_PROGRESS');
  const bestScore = finishedAttempts.reduce<number | null>((best, a) => {
    if (a.score === null) return best;
    return best === null || a.score > best ? a.score : best;
  }, null);

  const canStartExam =
    isStaff ||
    (liveStatus !== 'UPCOMING' &&
      !(liveStatus === 'ENDED' && contest && contest.allowVirtualAfterEnd === false));

  const instructionsParams = new URLSearchParams({ mode: sectioned ? 'SIMULATION' : mode });
  if (contest?.id) instructionsParams.set('contestId', contest.id);
  const instructionsHref = `/${slug}/instructions/${exam.id}?${instructionsParams.toString()}`;

  return (
    <div className="container section">
      <div className="breadcrumb">
        <Link href={isStaff ? '/admin' : '/contests'}>{isStaff ? 'Quản trị' : 'Kỳ thi'}</Link>
        <span>/</span>
        <span>
          {formatExamCode(code)} · {exam.subjectName}
        </span>
        <span>/</span> Chi tiết đề
      </div>

      <div className="detail-grid">
        <article>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              marginBottom: '10px',
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '0.78rem',
              fontWeight: 600,
              background: 'var(--bg-subtle, rgba(56, 189, 248, 0.1))',
              color: 'var(--accent, #38bdf8)',
              border: '1px solid var(--border-subtle, rgba(56, 189, 248, 0.22))',
            }}
          >
            {formatExamCode(code)} · {exam.subjectName}
          </div>
          <h1 style={{ marginTop: 0, marginBottom: '14px', letterSpacing: '-0.02em' }}>
            {contest ? contest.title : exam.title}
          </h1>

          <div
            className="detail-metrics"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              marginBottom: '24px',
            }}
          >
            {[
              `${exam.minutes} phút`,
              `${exam.questionCount} câu hỏi`,
              `${exam.sections.length} phần thi`,
              `Tổng ${exam.maxPoints} điểm`,
              ...(exam.requiresAccessCode && !isStaff ? ['Cần mã truy cập'] : []),
            ].map((label) => (
              <span
                key={label}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  background: 'var(--surface-elevated, rgba(255,255,255,0.04))',
                  border: '1px solid var(--border, rgba(255,255,255,0.1))',
                }}
              >
                {label}
              </span>
            ))}
          </div>

          <h2 style={{ marginBottom: '12px' }}>Cấu trúc đề thi</h2>
          <div
            className="structure-table"
            style={{
              border: '1px solid var(--border, rgba(255,255,255,0.1))',
              borderRadius: '12px',
              overflow: 'hidden',
              background: 'var(--surface-elevated, rgba(255,255,255,0.02))',
            }}
          >
            {exam.sections.map((s, idx) => (
              <div
                key={s.id}
                style={{
                  padding: '14px 16px',
                  alignItems: 'center',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '3px 9px',
                    borderRadius: '6px',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    background: 'rgba(56, 189, 248, 0.12)',
                    color: '#38bdf8',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Phần {idx + 1}
                </span>
                <strong style={{ fontWeight: 500, lineHeight: 1.5 }}>{s.instruction}</strong>
                <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{s.maxPoints} điểm</span>
              </div>
            ))}
          </div>

          <section className="exam-detail-history" aria-label="Lịch sử làm bài của bạn">
            <div className="exam-detail-history-head">
              <h2>Lịch sử làm bài</h2>
              {finishedAttempts.length > 0 && (
                <span className="portal-table-sub">
                  {finishedAttempts.length} lượt đã nộp
                  {bestScore !== null ? ` · Cao nhất: ${bestScore}/${exam.maxPoints} điểm` : ''}
                </span>
              )}
            </div>
            {myAttempts.length === 0 ? (
              <p className="portal-table-sub" style={{ margin: 0 }}>
                Bạn chưa làm đề này lần nào.
              </p>
            ) : (
              <div className="portal-table-wrap">
                <table className="portal-table portal-table-cards">
                  <thead>
                    <tr>
                      <th>Chế độ</th>
                      <th>Thời gian</th>
                      <th>Trạng thái</th>
                      <th>Điểm</th>
                      <th style={{ textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {myAttempts.map((a) => (
                      <tr key={a.id}>
                        <td data-label="Chế độ">{MODE_LABELS[a.mode] ?? a.mode}</td>
                        <td data-label="Thời gian">{formatDateTimeShort(a.startedAt)}</td>
                        <td data-label="Trạng thái">
                          {a.pendingManual ? (
                            <span className="status-badge status-badge-warning">
                              Chờ chấm tự luận
                            </span>
                          ) : (
                            <span
                              className={`status-badge ${
                                a.status === 'IN_PROGRESS'
                                  ? 'status-badge-progress'
                                  : 'status-badge-done'
                              }`}
                            >
                              {ATTEMPT_STATUS_LABELS[a.status] ?? a.status}
                            </span>
                          )}
                        </td>
                        <td data-label="Điểm" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          <strong>{a.score !== null ? `${a.score} / ${a.maxPoints}` : '—'}</strong>
                        </td>
                        <td data-label="Thao tác" style={{ textAlign: 'right' }}>
                          <Link
                            className="button button-secondary button-small"
                            href={`/${slug}/${a.status === 'IN_PROGRESS' ? 'exam-room' : 'results'}/${a.id}`}
                          >
                            {a.status === 'IN_PROGRESS' ? 'Tiếp tục' : 'Xem kết quả'}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </article>

        <aside className="start-panel">
          {contest && liveStatus === 'UPCOMING' && startsMs !== null && (
            <div className="exam-countdown-box">
              <div className="exam-countdown-label">Mở phòng thi sau</div>
              <div className="exam-countdown-time">{formatCountdown(startsMs - nowMs)}</div>
              <div className="portal-table-sub">{formatDateTimeShort(contest.startsAt)}</div>
            </div>
          )}

          {contest && liveStatus === 'RUNNING' && endsMs !== null && (
            <div className="exam-countdown-box">
              {alwaysOpen ? (
                <>
                  <div className="exam-countdown-label">Mở tự do</div>
                  <div className="portal-table-sub" style={{ marginTop: '4px' }}>
                    Mỗi lượt vào thi có trọn {exam.minutes} phút làm bài.
                  </div>
                </>
              ) : (
                <>
                  <div className="exam-countdown-label">Còn lại</div>
                  <div className="exam-countdown-time">{formatCountdown(endsMs - nowMs)}</div>
                  <div className="portal-table-sub">
                    Đóng phòng thi lúc {formatDateTimeShort(contest.endsAt)}
                  </div>
                </>
              )}
            </div>
          )}

          {contest && liveStatus === 'ENDED' && (
            <div className="exam-countdown-box">
              <div className="exam-countdown-label">Kỳ thi đã kết thúc</div>
              <div className="portal-table-sub">
                {contest.answersPublished
                  ? 'Đáp án & lời giải đã được công bố.'
                  : 'Đáp án đang chờ giáo viên công bố.'}
              </div>
            </div>
          )}

          {inProgressAttempt && (
            <Link
              className="button button-primary"
              style={{ width: '100%', justifyContent: 'center', marginBottom: '12px' }}
              href={`/${slug}/exam-room/${inProgressAttempt.id}`}
            >
              Tiếp tục bài đang làm <ArrowRight size={16} aria-hidden="true" />
            </Link>
          )}

          {isStaff && (
            <p className="detail-mode-note" style={{ marginTop: 0 }}>
              Chế độ xem thử cho Quản trị viên / Giáo viên.
            </p>
          )}

          {!sectioned && (
            <fieldset>
              <legend className="sr-only">Chế độ làm bài</legend>
              {exam.modes.map((m) => (
                <label className={mode === m ? 'mode-choice selected' : 'mode-choice'} key={m}>
                  <input
                    type="radio"
                    name="mode"
                    checked={mode === m}
                    onChange={() => setMode(m)}
                  />
                  <span>
                    <strong>{m === 'PRACTICE' ? 'Luyện tập' : 'Thi chính thức'}</strong>
                    <small>
                      {m === 'PRACTICE' ? 'Làm lại và hỏi giáo viên' : 'Tính giờ, hết giờ tự nộp'}
                    </small>
                  </span>
                </label>
              ))}
              {!practiceAvailable && !isStaff && (
                <p className="portal-table-sub" style={{ margin: '6px 0 0' }}>
                  Chế độ luyện tập chỉ mở sau khi kỳ thi kết thúc.
                </p>
              )}
            </fieldset>
          )}

          {sectioned && (
            <p className="portal-table-sub" style={{ margin: '0 0 12px' }}>
              Ba phần thi liên tiếp, đồng hồ riêng cho từng phần.
            </p>
          )}

          <p className="portal-table-sub" style={{ margin: '10px 0 14px' }}>
            Thời gian làm bài: {exam.minutes} phút, tính từ khi bấm bắt đầu.
          </p>

          {canStartExam ? (
            <Link
              className={`button ${inProgressAttempt ? 'button-secondary' : 'button-primary'}`}
              style={{ width: '100%', justifyContent: 'center' }}
              href={instructionsHref}
            >
              {isStaff ? 'Xem thử đề' : 'Vào thi'} <ArrowRight size={16} aria-hidden="true" />
            </Link>
          ) : (
            <button
              type="button"
              className="button button-secondary"
              style={{ width: '100%', justifyContent: 'center' }}
              disabled
            >
              {liveStatus === 'ENDED' ? 'Kỳ thi đã kết thúc' : 'Chờ đến giờ mở phòng thi'}
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
