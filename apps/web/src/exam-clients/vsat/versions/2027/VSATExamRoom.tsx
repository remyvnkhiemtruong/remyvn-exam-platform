'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useExamStore } from '@/stores/exam-store';
import { Dialog } from '@/components/ui/dialog';
import type { PracticeQuestionThread } from '@/components/practice-question-doubt';
import { useExamSession } from './hooks/use-exam-session';
import { VSATHeader } from './components/header';
import { VSATFooter } from './components/footer';
import { VSATQuestionCard } from './components/question-card';
import { VSATReadingPassage } from './renderers/question-renderers';
import { formatExamCode } from '../../../../../../../packages/exam-config/src/index.ts';
import { progress } from '../../../../../../../packages/exam-core/src/index.ts';
import './styles/tokens.css';
import './styles/vsat.css';

export function VSATExamRoom({
  attemptId,
  examCode = 'VSAT',
}: {
  attemptId: string;
  examCode?: 'VSAT' | 'VACT' | 'HSCA' | 'THPT';
}) {
  const session = useExamSession(attemptId, examCode),
    attempt = useExamStore((s) => s.attempt),
    answers = useExamStore((s) => s.answers),
    router = useRouter(),
    queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false),
    [leaving, setLeaving] = useState(false),
    [leaveError, setLeaveError] = useState('');

  const isPracticeMode = attempt?.mode === 'PRACTICE';
  const practiceDoubtsQuery = useQuery({
    queryKey: ['practice-attempt-doubts', attemptId],
    queryFn: () =>
      api<{ items: PracticeQuestionThread[] }>(`/discussions/attempt/${attemptId}`),
    enabled: Boolean(session.ready && attempt && isPracticeMode),
    staleTime: 30_000,
  });

  const doubtByQuestionId = useMemo(() => {
    const map = new Map<string, PracticeQuestionThread>();
    for (const item of practiceDoubtsQuery.data?.items ?? []) {
      if (item.questionId) map.set(item.questionId, item);
    }
    return map;
  }, [practiceDoubtsQuery.data?.items]);

  const slug = examCode.toLowerCase();
  const isStaff = Boolean(
    attempt?.candidate.roles?.includes('ADMIN') || attempt?.candidate.roles?.includes('TEACHER'),
  );
  const backHref = isStaff ? '/admin' : '/student';

  useEffect(() => {
    if (!session.ready || !attempt) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible)
          useExamStore
            .getState()
            .setCurrent(Number((visible.target as HTMLElement).dataset.question));
      },
      { rootMargin: '-85px 0px -55% 0px', threshold: 0 },
    );
    document.querySelectorAll('[data-question]').forEach((el) => observer.observe(el));
    const currentQ = useExamStore.getState().current || attempt.currentQuestion;
    const timer = setTimeout(
      () => document.getElementById(`question-${currentQ}`)?.scrollIntoView({ block: 'start' }),
      80,
    );
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [session.ready, attempt]);

  // Guard browser Back button so students don't accidentally exit mid-exam
  useEffect(() => {
    if (!session.ready || !attempt) return;
    window.history.pushState({ examRoomGuard: true }, '');
    const onPopState = () => {
      const st = useExamStore.getState();
      if (st.attempt?.status === 'IN_PROGRESS' && !st.locked) {
        window.history.pushState({ examRoomGuard: true }, '');
        setLeaveError('');
        setLeaving(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [session.ready, attempt]);

  if (!session.ready || !attempt)
    return (
      <div className="room-loading">
        <h1>Phòng thi {formatExamCode(examCode)}</h1>
        <p role={session.error ? 'alert' : 'status'}>{session.error || 'Đang tải bài thi...'}</p>
        {session.error && (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' }}>
            <button
              type="button"
              className="button button-primary button-small"
              onClick={() => window.location.reload()}
            >
              Thử lại
            </button>
            <Link
              className="button button-secondary button-small"
              href={`/login?next=${encodeURIComponent(`/${slug}/exam-room/${attemptId}`)}`}
            >
              Đăng nhập
            </Link>
            <Link className="button button-secondary button-small" href="/contests">
              Quay lại kỳ thi
            </Link>
          </div>
        )}
      </div>
    );

  const stats = progress(attempt.paper, answers);

  return (
    <div className="vsat-room">
      <VSATHeader
        attempt={attempt}
        seconds={session.seconds}
        onBack={() => {
          setLeaveError('');
          setLeaving(true);
        }}
        onSubmit={() => setConfirm(true)}
        disabled={session.submitting || session.seconds === 0}
      />
      {session.error && (
        <div
          className="room-error"
          role="alert"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}
        >
          <span>{session.error}</span>
          {session.seconds === 0 && !session.submitting && (
            <button
              type="button"
              className="button button-danger button-small"
              onClick={() => void session.submit(true)}
            >
              Thử nộp bài lại
            </button>
          )}
        </div>
      )}
      <main className="vsat-content" aria-label="Nội dung đề thi">
        {attempt.paper.sections.map((section) => {
          const groupIds = new Set<string>();
          const sectionQuestions = attempt.paper.questions.filter((q) => q.section === section.id);
          const isEssaySection = sectionQuestions.some((q) => q.kind === 'ESSAY');
          return (
            <section key={section.id}>
              <div className={`section-banner ${isEssaySection ? 'essay-banner' : ''}`}>
                <h2>{section.title}</h2>
                <p>{section.instruction}</p>
              </div>
              {sectionQuestions.map((q) => {
                const passage =
                  q.groupId && !groupIds.has(q.groupId)
                    ? attempt.paper.passages.find((p) => p.id === q.groupId)
                    : undefined;
                if (q.groupId) groupIds.add(q.groupId);
                return (
                  <div key={q.id}>
                    {passage && <VSATReadingPassage passage={passage} />}
                    <VSATQuestionCard
                      question={q}
                      submitting={session.submitting}
                      practiceAttemptId={isPracticeMode ? attempt.id : undefined}
                      existingDoubt={isPracticeMode ? (doubtByQuestionId.get(q.id) ?? null) : null}
                      onDoubtSent={() => {
                        void queryClient.invalidateQueries({
                          queryKey: ['practice-attempt-doubts', attemptId],
                        });
                      }}
                    />
                  </div>
                );
              })}
            </section>
          );
        })}
      </main>
      <VSATFooter sync={session.sync} />
      <Dialog
        open={confirm}
        onOpenChange={(value) => {
          if (!session.submitting) setConfirm(value);
        }}
        title="Xác nhận nộp bài"
        description="Sau khi nộp thành công, bạn không thể sửa bài."
        room
      >
        <dl className="submit-summary">
          <div>
            <dt>Tổng số câu</dt>
            <dd>{stats.total}</dd>
          </div>
          <div>
            <dt>Đã hoàn thành</dt>
            <dd>{stats.completed}</dd>
          </div>
          <div>
            <dt>Chưa hoàn thành</dt>
            <dd>{stats.total - stats.completed}</dd>
          </div>
          <div>
            <dt>Đánh dấu xem lại</dt>
            <dd>{stats.flagged}</dd>
          </div>
        </dl>
        {session.error && (
          <p role="alert" className="field-error">
            {session.error}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="button button-secondary"
            disabled={session.submitting}
            onClick={() => setConfirm(false)}
          >
            Tiếp tục làm bài
          </button>
          <button
            type="button"
            className="button button-danger"
            disabled={session.submitting}
            onClick={() => void session.submit(session.seconds === 0)}
          >
            {session.submitting ? 'Đang xác nhận...' : 'Xác nhận nộp bài'}
          </button>
        </div>
      </Dialog>
      <Dialog
        open={leaving}
        onOpenChange={(open) => {
          setLeaving(open);
          if (!open) setLeaveError('');
        }}
        title="Rời phòng thi?"
        description="Đồng hồ vẫn tiếp tục chạy. Bạn có thể mở lại lượt thi sau; đáp án chưa đồng bộ có thể không được ghi nhận sau thời hạn."
        room
      >
        {leaveError && (
          <p role="alert" className="field-error" style={{ marginBottom: '12px' }}>
            {leaveError}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="button button-secondary" onClick={() => setLeaving(false)}>
            Tiếp tục làm bài
          </button>
          {leaveError && (
            <button
              type="button"
              className="button button-danger"
              onClick={() => router.push(backHref)}
            >
              Rời phòng không đồng bộ
            </button>
          )}
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              setLeaveError('');
              void session
                .flush()
                .then(() => router.push(backHref))
                .catch((err) =>
                  setLeaveError(
                    err instanceof Error
                      ? err.message
                      : 'Chưa lưu được lên máy chủ. Kiểm tra kết nối mạng và thử lại.',
                  ),
                );
            }}
          >
            Lưu và quay lại
          </button>
        </div>
      </Dialog>
    </div>
  );
}
