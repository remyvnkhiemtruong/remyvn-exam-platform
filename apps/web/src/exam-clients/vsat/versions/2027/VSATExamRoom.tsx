'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useExamStore } from '@/stores/exam-store';
import type { Paper } from '@/lib/types';
import { Dialog } from '@/components/ui/dialog';
import type { PracticeQuestionThread } from '@/components/practice-question-doubt';
import { useExamSession, type ExamRoomCode } from './hooks/use-exam-session';
import { VSATHeader } from './components/header';
import { VSATFooter } from './components/footer';
import { VSATQuestionCard } from './components/question-card';
import { VSATReadingPassage } from './renderers/question-renderers';
import { formatExamCode } from '../../../../../../../packages/exam-config/src/index.ts';
import { progress } from '../../../../../../../packages/exam-core/src/index.ts';
import { ExamWatermark } from '../../../shared/exam-watermark';
import { ExamAntiCheatGuard } from '../../../shared/exam-anti-cheat-guard';
import './styles/tokens.css';
import './styles/vsat.css';

function SubmitConfirmSummary({ paper }: { paper: Paper }) {
  const answers = useExamStore((s) => s.answers);
  const stats = progress(paper, answers);
  return (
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
  );
}

export function VSATExamRoom({
  attemptId,
  examCode = 'VSAT',
}: {
  attemptId: string;
  examCode?: ExamRoomCode;
}) {
  const session = useExamSession(attemptId, examCode);
  const attempt = useExamStore((s) => s.attempt);
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState('');
  const [headerHeight, setHeaderHeight] = useState(74);
  const [viewportHeight, setViewportHeight] = useState(800);
  const roomRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const initialScrolledAttemptRef = useRef<string | null>(null);

  const isPracticeMode = attempt?.mode === 'PRACTICE';
  const isSimulationMode = attempt?.mode === 'SIMULATION';

  const practiceDoubtsQuery = useQuery({
    queryKey: ['practice-attempt-doubts', attemptId],
    queryFn: () => api<{ items: PracticeQuestionThread[] }>(`/discussions/attempt/${attemptId}`),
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

  const handleDoubtSent = useCallback(
    (thread: PracticeQuestionThread) => {
      queryClient.setQueryData<{ items: PracticeQuestionThread[] }>(
        ['practice-attempt-doubts', attemptId],
        (prev) => {
          const list = prev?.items ?? [];
          const idx = list.findIndex(
            (item) =>
              item.id === thread.id ||
              (thread.questionId !== null && item.questionId === thread.questionId),
          );
          if (idx >= 0) {
            const next = [...list];
            next[idx] = thread;
            return { items: next };
          }
          return { items: [...list, thread] };
        },
      );
      void queryClient.invalidateQueries({
        queryKey: ['practice-attempt-doubts', attemptId],
      });
    },
    [attemptId, queryClient],
  );

  const handleOpenLeave = useCallback(() => {
    setLeaveError('');
    setLeaving(true);
  }, []);

  const handleOpenConfirm = useCallback(() => {
    setConfirm(true);
  }, []);

  const slug = examCode.toLowerCase();
  const isStaff = Boolean(
    attempt?.candidate.roles?.includes('ADMIN') || attempt?.candidate.roles?.includes('TEACHER'),
  );
  const backHref = isStaff ? '/admin' : '/student';

  // Measure actual header height into --vsat-header-h so error banner, scroll-margin, and observer stay aligned
  useEffect(() => {
    if (!session.ready || !attempt) return;
    const headerEl = headerRef.current;
    const roomEl = roomRef.current;
    if (!headerEl || !roomEl) return;

    const syncHeight = () => {
      const measured = Math.max(56, Math.ceil(headerEl.getBoundingClientRect().height));
      roomEl.style.setProperty('--vsat-header-h', `${measured}px`);
      setHeaderHeight((prev) => (prev === measured ? prev : measured));
    };

    syncHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncHeight);
      ro.observe(headerEl);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncHeight);
    return () => window.removeEventListener('resize', syncHeight);
  }, [session.ready, attempt]);

  // Track viewport height so IntersectionObserver rootMargin always stays positive-height
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncViewport = () => {
      const nextHeight = window.innerHeight;
      setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  // Track visible question for navigator highlight and restore initial position once
  useEffect(() => {
    if (!session.ready || !attempt) return;
    const topMargin = Math.max(0, Math.min(headerHeight + 12, Math.max(0, viewportHeight - 40)));
    const bottomMargin = Math.max(0, Math.floor((viewportHeight - topMargin) * 0.45));
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) {
          useExamStore
            .getState()
            .setCurrent(Number((visible.target as HTMLElement).dataset.question));
        }
      },
      { rootMargin: `-${topMargin}px 0px -${bottomMargin}px 0px`, threshold: 0 },
    );
    document.querySelectorAll('[data-question]').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [session.ready, attempt, headerHeight, viewportHeight]);

  useEffect(() => {
    if (!session.ready || !attempt) return;
    if (initialScrolledAttemptRef.current === attempt.id) return;
    const firstQuestionNumber = attempt.paper.questions[0]?.number ?? 1;
    const currentQ = useExamStore.getState().current || attempt.currentQuestion;
    if (currentQ <= firstQuestionNumber) {
      initialScrolledAttemptRef.current = attempt.id;
      return;
    }
    const timer = setTimeout(() => {
      initialScrolledAttemptRef.current = attempt.id;
      document.getElementById(`question-${currentQ}`)?.scrollIntoView({ block: 'start' });
    }, 80);
    return () => clearTimeout(timer);
  }, [session.ready, attempt]);

  // Guard browser Back button so students don't accidentally exit mid-exam
  useEffect(() => {
    if (!session.ready || !attempt) return;
    if (!(window.history.state as { examRoomGuard?: boolean } | null)?.examRoomGuard) {
      window.history.pushState({ examRoomGuard: true }, '');
    }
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

  if (!session.ready || !attempt) {
    return (
      <div className="room-loading">
        <h1>Phòng thi {formatExamCode(examCode)}</h1>
        <p role={session.error || session.controlLock ? 'alert' : 'status'}>
          {session.controlLock?.message || session.error || 'Đang tải bài thi...'}
        </p>
        {session.controlLock && !session.controlLock.canSelfResume && (
          <p className="room-lock-hint">
            Nếu thiết bị cũ gặp sự cố trong khi làm bài chính thức, vui lòng liên hệ giáo viên hoặc
            giám thị để duyệt yêu cầu chuyển thiết bị. Thời hạn làm bài gốc không thay đổi.
          </p>
        )}
        {(session.error || session.controlLock) && (
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' }}>
            {session.controlLock?.canSelfResume && (
              <button
                type="button"
                className="button button-primary button-small"
                disabled={session.resumingControl}
                onClick={() => void session.resumeControl()}
              >
                {session.resumingControl ? 'Đang chuyển phiên...' : 'Tiếp tục làm bài trên máy này'}
              </button>
            )}
            <button
              type="button"
              className={
                session.controlLock?.canSelfResume
                  ? 'button button-secondary button-small'
                  : 'button button-primary button-small'
              }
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
  }

  return (
    <div ref={roomRef} className="vsat-room">
      <ExamWatermark
        enabled={Boolean(attempt.watermark?.enabled)}
        traceCode={attempt.watermark?.traceCode}
        insets={{ top: headerHeight + 10, bottom: 64, left: 14, right: 14 }}
      />
      <ExamAntiCheatGuard
        enabled={Boolean(
          !attempt.candidate.roles?.some((r) => r === 'ADMIN' || r === 'TEACHER') &&
          isSimulationMode &&
          session.ready &&
          attempt.status === 'IN_PROGRESS' &&
          !session.controlLock,
        )}
        attemptId={attempt.id}
        candidateLabel={attempt.candidate.fullName || attempt.candidate.username}
        traceCode={attempt.watermark?.traceCode ?? undefined}
      />
      <VSATHeader
        headerRef={headerRef}
        attempt={attempt}
        getRemaining={session.getRemaining}
        onBack={handleOpenLeave}
        onSubmit={handleOpenConfirm}
        disabled={session.submitting || session.expired || Boolean(session.controlLock)}
      />
      {session.controlLock && (
        <div className="room-error room-control-lock" role="alert">
          <span>{session.controlLock.message}</span>
          <div className="room-error-actions">
            {session.controlLock.canSelfResume && (
              <button
                type="button"
                className="button button-primary button-small"
                disabled={session.resumingControl}
                onClick={() => void session.resumeControl()}
              >
                {session.resumingControl ? 'Đang chuyển phiên...' : 'Tiếp tục làm bài trên máy này'}
              </button>
            )}
            <Link className="button button-secondary button-small" href={backHref}>
              Quay lại
            </Link>
          </div>
        </div>
      )}
      {!session.controlLock && (session.error || session.conflict) && (
        <div className="room-error" role="alert">
          <span>{session.error}</span>
          <div className="room-error-actions">
            {session.conflict && (
              <>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  disabled={session.resolvingConflict}
                  onClick={() => void session.resolveUseServer()}
                >
                  {session.resolvingConflict ? 'Đang xử lý...' : 'Tải lại bản trên máy chủ'}
                </button>
                <button
                  type="button"
                  className="button button-primary button-small"
                  disabled={session.resolvingConflict}
                  onClick={() => void session.resolveForceLocal()}
                >
                  {session.resolvingConflict ? 'Đang xử lý...' : 'Gửi đè bản nháp cục bộ'}
                </button>
              </>
            )}
            {session.expired && !session.submitting && (
              <button
                type="button"
                className="button button-danger button-small"
                onClick={() => void session.submit(true)}
              >
                Thử nộp bài lại
              </button>
            )}
          </div>
        </div>
      )}
      {!session.controlLock &&
        session.multiTab.hasDuplicateTabs &&
        session.multiTab.warningMessage && (
          <div className="room-notice room-notice-warn" role="alert">
            <span>{session.multiTab.warningMessage}</span>
            {!session.multiTab.isPrimaryTab && (
              <div className="room-error-actions">
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={session.multiTab.claimPrimary}
                >
                  Dùng tab này
                </button>
              </div>
            )}
          </div>
        )}
      {!session.controlLock && session.transferNotice && (
        <div className="room-notice room-notice-info" role="status">
          <span>{session.transferNotice}</span>
          <div className="room-error-actions">
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={session.dismissTransferNotice}
            >
              Đã hiểu
            </button>
          </div>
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
                    {passage && (
                      <VSATReadingPassage
                        passage={passage}
                        audioContext={{
                          storageKeyPrefix: `${attempt.candidate.id}:${attempt.id}:passage:${passage.id}`,
                          userId: attempt.candidate.id,
                          simulation: isSimulationMode,
                        }}
                      />
                    )}
                    <VSATQuestionCard
                      question={q}
                      attemptId={attempt.id}
                      userId={attempt.candidate.id}
                      controlVersion={attempt.controlVersion}
                      simulation={isSimulationMode}
                      submitting={session.submitting}
                      practiceAttemptId={isPracticeMode ? attempt.id : undefined}
                      existingDoubt={isPracticeMode ? (doubtByQuestionId.get(q.id) ?? null) : null}
                      onDoubtSent={isPracticeMode ? handleDoubtSent : undefined}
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
        {confirm && <SubmitConfirmSummary paper={attempt.paper} />}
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
            disabled={session.submitting || session.conflict || Boolean(session.controlLock)}
            onClick={() => void session.submit(session.expired)}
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
          <button
            type="button"
            className="button button-secondary"
            onClick={() => setLeaving(false)}
          >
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
              if (session.controlLock) {
                router.push(backHref);
                return;
              }
              setLeaveError('');
              void session
                .flush()
                .then((stillActive) => {
                  if (stillActive) router.push(backHref);
                })
                .catch((err) =>
                  setLeaveError(
                    err instanceof Error
                      ? err.message
                      : 'Chưa lưu được lên máy chủ. Kiểm tra kết nối mạng và thử lại.',
                  ),
                );
            }}
          >
            {session.controlLock ? 'Quay lại' : 'Lưu và quay lại'}
          </button>
        </div>
      </Dialog>
    </div>
  );
}
