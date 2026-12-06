'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useExamStore } from '@/stores/exam-store';
import { Dialog } from '@/components/ui/dialog';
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
    router = useRouter();
  const [confirm, setConfirm] = useState(false),
    [leaving, setLeaving] = useState(false);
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
    const timer = setTimeout(
      () =>
        document
          .getElementById(`question-${attempt.currentQuestion}`)
          ?.scrollIntoView({ block: 'start' }),
      80,
    );
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [session.ready, attempt]);
  if (!session.ready || !attempt)
    return (
      <div className="room-loading">
        <h1>Phòng thi {formatExamCode(examCode)}</h1>
        <p role={session.error ? 'alert' : 'status'}>{session.error || 'Đang tải bài...'}</p>
        <Link href="/login">Đăng nhập</Link>
        <Link href={`/${examCode.toLowerCase()}`}>Về {formatExamCode(examCode)}</Link>
      </div>
    );
  const stats = progress(attempt.paper, answers);
  return (
    <div className="vsat-room">
      <VSATHeader
        attempt={attempt}
        seconds={session.seconds}
        onBack={() => setLeaving(true)}
        onSubmit={() => setConfirm(true)}
        disabled={session.submitting || session.seconds === 0}
      />
      {session.error && (
        <div className="room-error" role="alert">
          {session.error}
        </div>
      )}
      <main className="vsat-content" aria-label="Nội dung đề thi">
        {attempt.paper.sections.map((section) => {
          const groupIds = new Set<string>();
          return (
            <section key={section.id}>
              <div className={`section-banner ${section.id === 4 ? 'essay-banner' : ''}`}>
                <h2>{section.title}</h2>
                <p>{section.instruction}</p>
              </div>
              {attempt.paper.questions
                .filter((q) => q.section === section.id)
                .map((q) => {
                  const passage =
                    q.groupId && !groupIds.has(q.groupId)
                      ? attempt.paper.passages.find((p) => p.id === q.groupId)
                      : undefined;
                  if (q.groupId) groupIds.add(q.groupId);
                  return (
                    <div key={q.id}>
                      {passage && <VSATReadingPassage passage={passage} />}
                      <VSATQuestionCard question={q} submitting={session.submitting} />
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
            className="button button-secondary"
            disabled={session.submitting}
            onClick={() => setConfirm(false)}
          >
            Tiếp tục làm bài
          </button>
          <button
            className="button button-danger"
            disabled={session.submitting}
            onClick={() => void session.submit()}
          >
            {session.submitting ? 'Đang xác nhận...' : 'Xác nhận nộp bài'}
          </button>
        </div>
      </Dialog>
      <Dialog
        open={leaving}
        onOpenChange={setLeaving}
        title="Rời phòng thi?"
        description="Đồng hồ vẫn tiếp tục chạy. Bạn có thể mở lại lượt thi từ trang tài khoản; đáp án chưa đồng bộ có thể không được nhận sau thời hạn."
        room
      >
        <div className="dialog-actions">
          <button className="button button-secondary" onClick={() => setLeaving(false)}>
            Tiếp tục làm bài
          </button>
          <button
            className="button button-primary"
            onClick={() => {
              void session
                .flush()
                .then(() => router.push('/student'))
                .catch(() => setLeaving(false));
            }}
          >
            Lưu và quay lại
          </button>
        </div>
      </Dialog>
    </div>
  );
}
