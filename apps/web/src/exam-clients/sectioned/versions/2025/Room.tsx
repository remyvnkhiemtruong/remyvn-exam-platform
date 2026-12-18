'use client';
import { useCallback, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import {
  PracticeQuestionDoubt,
  type PracticeQuestionThread,
} from '@/components/practice-question-doubt';
import { Content } from '@/exam-clients/sectioned/Content';
import { stripLeadingPrefix } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import { VSATExamRoom } from '@/exam-clients/vsat/versions/2027/VSATExamRoom';
import {
  useSectionSession,
  useRemaining,
  type SectionSession,
} from '@/exam-clients/sectioned/use-session';
import { formatTime } from '../../../../../../../packages/exam-core/src/index.ts';
import { sectionedConfig } from '../../../../../../../packages/exam-config/src/sectioned.ts';
import { ExamWatermark } from '@/exam-clients/shared/exam-watermark';
import './room.css';

const PROMPT_PREFIX_RE = /^\s*(?:(?:câu|bài)\s*(?:hỏi\s*)?\d+\s*[:.)\-–—]\s*|\d+\s*[.)]\s+)/i;
const OPTION_PREFIX_RE = /^\s*(?:[A-Ha-h][.):]|\([A-Ha-h]\)[.:])\s+(?=\S)/i;

function ExamTimer({ session }: { session: SectionSession }) {
  const seconds = useRemaining(session.remaining);
  return (
    <span
      className="sectioned-timer sr-timer"
      role="timer"
      aria-label="Thời gian phần thi còn lại"
      aria-live="off"
    >
      {formatTime(seconds)}
    </span>
  );
}

function PreparationCountdown({ session }: { session: SectionSession }) {
  const seconds = useRemaining(session.remaining);
  return (
    <p className="sectioned-countdown" role="timer" aria-label="Thời gian chờ" aria-live="off">
      {seconds}
    </p>
  );
}

export function HsaQdaExamRenderer({
  attemptId,
  code,
}: {
  attemptId: string;
  code: 'HSA' | 'QDA';
}) {
  const slug = code.toLowerCase();
  const s = useSectionSession(attemptId, code);
  const [confirmedSection, setConfirmedSection] = useState<number | null>(null);
  const [fontSize, setFontSize] = useState(14);
  const finishButton = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();

  const a = s.attempt;
  const phase = a?.phase;
  const questions = a?.paper.questions ?? [];
  const isPracticeMode = a?.mode === 'PRACTICE';

  const practiceDoubtsQuery = useQuery({
    queryKey: ['practice-attempt-doubts', attemptId],
    queryFn: () => api<{ items: PracticeQuestionThread[] }>(`/discussions/attempt/${attemptId}`),
    enabled: Boolean(a && isPracticeMode),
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

  if (s.nonSectioned) {
    return <VSATExamRoom attemptId={attemptId} examCode={code} />;
  }

  const currentSectionMeta = a?.paper.sections.find((section) => section.id === phase?.section);
  const title = currentSectionMeta?.title;
  const totalSections = a?.paper.sections.length || 3;
  const sectionMinutes =
    phase?.section !== undefined
      ? (a?.paper.sectioned?.minutes?.[phase.section - 1] ??
        sectionedConfig[code].minutes[phase.section - 1] ??
        Math.round((a?.exam.minutes ?? 0) / totalSections))
      : undefined;
  const sectionMaxPoints = currentSectionMeta?.maxPoints;
  const sectionQuestionCount =
    phase?.section !== undefined
      ? a?.paper.questions.filter((q) => q.section === phase.section && !q.isPilot).length ||
        (a && a.exam.maxPoints > 0 && sectionMaxPoints !== undefined
          ? Math.round((a.exam.questionCount * sectionMaxPoints) / a.exam.maxPoints)
          : undefined)
      : undefined;

  const introSummaryParts = [
    sectionQuestionCount ? `${sectionQuestionCount} câu tính điểm` : null,
    sectionMinutes ? `${sectionMinutes} phút` : null,
    sectionMaxPoints !== undefined ? `${sectionMaxPoints} điểm` : null,
  ].filter(Boolean);

  const blank = questions.filter((q) => !String(s.answers[q.id]?.value ?? '').trim());
  const inputsDisabled = s.blocked || s.sectionExpired || Boolean(s.controlLock);

  const blocks = questions.flatMap((q, index) => {
    if (q.groupId && questions[index - 1]?.groupId === q.groupId) return [];
    let end = index + 1;
    if (q.groupId) while (end < questions.length && questions[end]?.groupId === q.groupId) end++;
    return [
      {
        key: q.id,
        questions: questions.slice(index, end),
        passage: q.groupId ? a?.paper.passages.find((p) => p.id === q.groupId) : undefined,
      },
    ];
  });

  const renderQuestion = (q: (typeof questions)[number]) => (
    <article
      key={q.id}
      className="sectioned-question sr-question"
      id={q.id}
      tabIndex={-1}
      aria-labelledby={`${q.id}-title`}
    >
      <h2 id={`${q.id}-title`}>
        <span>Câu {q.number}.</span>
      </h2>
      <div className="sectioned-prompt">
        <Content value={stripLeadingPrefix(q.prompt, PROMPT_PREFIX_RE)} />
      </div>
      {q.kind === 'SINGLE_CHOICE' ? (
        <fieldset disabled={inputsDisabled}>
          <legend className="sr-only">Trả lời câu {q.number}</legend>
          {q.options?.map((o) => (
            <label key={o.id}>
              <input
                type="radio"
                name={q.id}
                checked={s.answers[q.id]?.value === o.id}
                onChange={() => s.answer(q.id, o.id)}
              />
              <b>({o.id})</b>
              <Content value={stripLeadingPrefix(o.content, OPTION_PREFIX_RE)} />
            </label>
          ))}
        </fieldset>
      ) : (
        <label className="sectioned-numeric">
          Đáp án câu {q.number}
          <input
            className="sectioned-short"
            type="text"
            inputMode="text"
            disabled={inputsDisabled}
            value={String(s.answers[q.id]?.value ?? '')}
            maxLength={q.input?.maxLength}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => s.answer(q.id, e.target.value)}
          />
          {q.input?.kind === 'NUMBER' && <small>Nhập số hoặc phân số; không nhập đơn vị.</small>}
        </label>
      )}
      <button
        type="button"
        className="sectioned-mark"
        aria-pressed={!!s.answers[q.id]?.flagged}
        disabled={inputsDisabled}
        onClick={() =>
          s.answer(q.id, String(s.answers[q.id]?.value ?? ''), !s.answers[q.id]?.flagged)
        }
      >
        {s.answers[q.id]?.flagged ? 'Bỏ đánh dấu' : 'Đánh dấu xem lại'}
      </button>
      {isPracticeMode && a && (
        <PracticeQuestionDoubt
          attemptId={a.id}
          questionId={q.id}
          questionNumber={q.number}
          existingThread={doubtByQuestionId.get(q.id) ?? null}
          onSent={handleDoubtSent}
        />
      )}
    </article>
  );

  return (
    <div
      className={`sectioned-room ${slug}-room`}
      data-stage={!s.fullscreen || s.interrupted ? 'gate' : phase?.stage}
    >
      <ExamWatermark
        enabled={Boolean(a?.watermark?.enabled)}
        traceCode={a?.watermark?.traceCode}
        insets={{ top: 96, bottom: 16, left: 14, right: 'min(204px, max(12%, 90px))' }}
      />
      <a className="exam-skip" href={`#${slug}-main`}>
        Đến câu hỏi
      </a>
      <header className="sectioned-header sr-header">
        <div className="sectioned-label">
          {code} <span>Phần {phase?.section ?? '—'}</span>
        </div>
        <strong>{a?.exam.title ?? `Phòng thi ${code}`}</strong>
        <span className="sectioned-candidate">{a?.candidate.fullName}</span>
        <div className="sectioned-zoom" role="group" aria-label="Cỡ chữ">
          <button
            type="button"
            onClick={() => setFontSize((v) => Math.max(12, v - 2))}
            aria-label="Thu nhỏ chữ"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((v) => Math.min(24, v + 2))}
            aria-label="Phóng to chữ"
          >
            A+
          </button>
        </div>
        <ExamTimer session={s} />
        <div className="sectioned-section">{title ?? 'Chuẩn bị làm bài'}</div>
        {phase?.stage === 'ANSWER' && (
          <nav className="sectioned-nav" aria-label="Chọn câu">
            {questions.map((q) => (
              <button
                type="button"
                key={q.id}
                onClick={() => s.go(q.number)}
                aria-current={s.current === q.number ? 'step' : undefined}
                aria-label={`Câu ${q.number}, ${String(s.answers[q.id]?.value ?? '').trim() ? 'đã trả lời' : 'chưa trả lời'}${s.answers[q.id]?.flagged ? ', cần xem lại' : ''}`}
                className={String(s.answers[q.id]?.value ?? '').trim() ? 'answered' : ''}
              >
                {q.number}
                {s.answers[q.id]?.flagged ? '*' : ''}
              </button>
            ))}
          </nav>
        )}
      </header>
      <aside className="sectioned-answers sr-answers" aria-label="Đáp án của bạn">
        <h2>Trả lời của bạn</h2>
        {questions.map((q) => (
          <button
            type="button"
            key={q.id}
            onClick={() => s.go(q.number)}
            aria-label={`Đến câu ${q.number}`}
          >
            <span>{q.number}.</span> <b>{String(s.answers[q.id]?.value ?? '') || '−'}</b>
            {s.answers[q.id]?.flagged ? ' *' : ''}
          </button>
        ))}
        <p role="status">{s.sync}</p>
        <p className="sectioned-legend">
          * Cần xem lại
          <br />− Chưa trả lời
        </p>
      </aside>
      <main
        id={`${slug}-main`}
        className="sectioned-main sr-main"
        tabIndex={-1}
        style={{ fontSize: `${fontSize}px` }}
      >
        {s.controlLock && (
          <div className="sectioned-banner sectioned-banner-lock" role="alert">
            <div>
              <p>{s.controlLock.message}</p>
              {!s.controlLock.canSelfResume && (
                <p className="sectioned-banner-sub">
                  Nếu thiết bị cũ gặp sự cố trong kỳ thi chính thức, vui lòng liên hệ giáo viên hoặc
                  giám thị để duyệt yêu cầu chuyển thiết bị. Thời hạn làm bài gốc không thay đổi.
                </p>
              )}
            </div>
            <div className="sectioned-banner-actions">
              {s.controlLock.canSelfResume && (
                <button
                  type="button"
                  className="sectioned-blue"
                  disabled={s.resumingControl}
                  onClick={() => void s.resumeControl()}
                >
                  {s.resumingControl ? 'Đang chuyển phiên…' : 'Tiếp tục làm bài trên máy này'}
                </button>
              )}
              <Link className="sectioned-banner-link" href="/contests">
                Quay lại kỳ thi
              </Link>
            </div>
          </div>
        )}
        {!s.controlLock && s.error && (
          <p className="sectioned-error" role="alert">
            {s.error}
          </p>
        )}
        {!s.controlLock && s.blocked && (
          <button type="button" onClick={() => location.reload()}>
            Tải lại bài đã lưu
          </button>
        )}
        {!s.controlLock && s.multiTab.hasDuplicateTabs && s.multiTab.warningMessage && (
          <div className="sectioned-banner sectioned-banner-warn" role="alert">
            <span>{s.multiTab.warningMessage}</span>
            {!s.multiTab.isPrimaryTab && (
              <button
                type="button"
                className="sectioned-banner-btn"
                onClick={s.multiTab.claimPrimary}
              >
                Dùng tab này
              </button>
            )}
          </div>
        )}
        {!s.controlLock && s.transferNotice && (
          <div className="sectioned-banner sectioned-banner-info" role="status">
            <span>{s.transferNotice}</span>
            <button
              type="button"
              className="sectioned-banner-btn"
              onClick={s.dismissTransferNotice}
            >
              Đã hiểu
            </button>
          </div>
        )}
        {!a ? (
          s.controlLock ? null : (
            <p role="status">
              Đang tải bài…{' '}
              <Link href={`/login?next=/${slug}/exam-room/${attemptId}`}>Đăng nhập</Link>
            </p>
          )
        ) : s.interrupted ? (
          <section className="sectioned-gate sr-center" role="alert">
            <h1>CẢNH BÁO!</h1>
            <p>Bạn đã rời màn hình làm bài. Đồng hồ vẫn tiếp tục chạy.</p>
            <button type="button" className="sectioned-blue" onClick={s.acknowledgeInterruption}>
              TÔI ĐÃ HIỂU
            </button>
          </section>
        ) : !s.fullscreen ? (
          <div className="sectioned-gate sr-center">
            <h1>Yêu cầu chế độ toàn màn hình</h1>
            <p>Bạn cần vào chế độ toàn màn hình để làm bài thi. Đồng hồ vẫn tiếp tục chạy.</p>
            <div
              style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}
            >
              <button
                type="button"
                className="sectioned-blue"
                onClick={() => void s.enterFullscreen()}
              >
                {s.unsupported ? 'Tiếp tục làm bài' : 'VÀO CHẾ ĐỘ TOÀN MÀN HÌNH'}
              </button>
              <button type="button" className="sectioned-window" onClick={s.continueWindowed}>
                Tiếp tục trong cửa sổ
              </button>
            </div>
          </div>
        ) : phase?.stage === 'CHOICE' ? (
          <section className="sectioned-choice sr-choices">
            <h1>Chọn phần thi thứ ba</h1>
            <p>Chọn tổ hợp khoa học hoặc Tiếng Anh. Xác nhận xong không thể đổi tổ hợp.</p>
            <fieldset>
              <legend>Phần tự chọn</legend>
              {a.choices?.map((b) => (
                <label key={b.id}>
                  <input
                    type="radio"
                    name="sectioned-branch"
                    checked={s.branch === b.id}
                    onChange={() => s.setBranch(b.id)}
                  />
                  {b.title}
                </label>
              ))}
            </fieldset>
            <p>Hết thời gian lựa chọn, chế độ luyện tập chọn ngẫu nhiên một phương án.</p>
            <PreparationCountdown session={s} />
            <button
              type="button"
              className="sectioned-green"
              disabled={!s.branch || s.busy}
              onClick={() => void s.advance()}
            >
              XÁC NHẬN
            </button>
          </section>
        ) : phase?.stage === 'INTRO' ? (
          <section className="sectioned-intro">
            <p>
              PHẦN {phase.section} / {totalSections}
            </p>
            <h1>{title}</h1>
            {phase.branch && <h2>{a.choices?.find((b) => b.id === phase.branch)?.title}</h2>}
            {introSummaryParts.length > 0 && <p>{introSummaryParts.join(' · ')}</p>}
            {currentSectionMeta?.instruction && <p>{currentSectionMeta.instruction}</p>}
            <p>Không thể quay lại phần đã kết thúc.</p>
            <p>Phần thi tự bắt đầu khi hết thời gian chờ.</p>
            <PreparationCountdown session={s} />
            <button
              type="button"
              className="sectioned-green"
              disabled={s.busy}
              onClick={() => void s.advance()}
            >
              BẮT ĐẦU
            </button>
          </section>
        ) : phase?.stage === 'ANSWER' ? (
          <>
            {blocks.map((block) => (
              <div
                key={block.key}
                className={block.passage ? 'sectioned-question-group' : undefined}
              >
                {block.passage && (
                  <section className="sectioned-passage" aria-label="Ngữ liệu chung">
                    <p>{block.passage.instruction}</p>
                    <Content value={block.passage.content} />
                  </section>
                )}
                <div>{block.questions.map(renderQuestion)}</div>
              </div>
            ))}
            <div className="sectioned-end">
              <button
                type="button"
                className="sectioned-red"
                ref={finishButton}
                disabled={s.busy || inputsDisabled}
                onClick={() => setConfirmedSection(phase.section)}
              >
                KẾT THÚC
              </button>
            </div>
          </>
        ) : (
          <p role="status">Đang tải kết quả…</p>
        )}
      </main>
      <Dialog.Root
        open={confirmedSection === phase?.section && phase?.stage === 'ANSWER'}
        onOpenChange={(open) => {
          if (!s.busy && !open) setConfirmedSection(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="sectioned-dialog-overlay" />
          <Dialog.Content
            className="sectioned-dialog sr-confirm"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              finishButton.current?.focus();
            }}
          >
            <Dialog.Title className="sr-only">Kết thúc phần thi {code}</Dialog.Title>
            <Dialog.Description>Kết thúc phần này? Bạn không thể quay lại.</Dialog.Description>
            <p>
              {blank.length
                ? `Chưa trả lời: ${blank.map((q) => q.number).join(', ')}.`
                : 'Đã trả lời tất cả câu hỏi.'}
            </p>
            {s.error && <p role="alert">{s.error}</p>}
            <button
              type="button"
              className="sectioned-blue"
              disabled={s.busy || inputsDisabled}
              onClick={() =>
                void s.advance().then((ok) => {
                  if (ok) setConfirmedSection(null);
                })
              }
            >
              Có
            </button>
            <Dialog.Close className="sectioned-blue" disabled={s.busy}>
              Không
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
