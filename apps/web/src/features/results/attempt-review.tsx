'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Minus, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Failure } from '@/components/common';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import type {
  AnswerValue,
  AttemptReview as AttemptReviewData,
  Question,
  QuestionScore,
  Result,
  Solution,
} from '@/lib/types';
import {
  ESSAY_PARAGRAPH_RUBRIC,
  QUESTION_KIND_LABELS,
} from '../../../../../packages/exam-config/src/index';

function getRubricDescriptor(criterionId: string, level: number): string {
  const crit = ESSAY_PARAGRAPH_RUBRIC.criteria.find((c) => c.id === criterionId);
  return crit?.levels.find((l) => l.level === level)?.description ?? '';
}

type ReviewFilter = 'ALL' | 'CORRECT' | 'WRONG' | 'UNANSWERED';

type QuestionOutcome = 'CORRECT' | 'PARTIAL' | 'WRONG' | 'UNANSWERED' | 'PENDING';

function getOutcome(q: Question, score?: QuestionScore): QuestionOutcome {
  if (!score) return 'UNANSWERED';
  if (!score.answered) return 'UNANSWERED';
  if (score.points === null) return 'PENDING';
  if (score.correct === true) return 'CORRECT';
  if (score.points > 0 && score.points < score.maxPoints) return 'PARTIAL';
  return 'WRONG';
}

function outcomeLabel(outcome: QuestionOutcome): { text: string; badgeClass: string } {
  switch (outcome) {
    case 'CORRECT':
      return { text: 'Đúng', badgeClass: 'status-badge-done' };
    case 'PARTIAL':
      return { text: 'Đúng một phần', badgeClass: 'status-badge-warning' };
    case 'WRONG':
      return { text: 'Sai', badgeClass: 'review-badge-wrong' };
    case 'PENDING':
      return { text: 'Chờ chấm tự luận', badgeClass: 'status-badge-progress' };
    default:
      return { text: 'Chưa trả lời', badgeClass: '' };
  }
}

function formatBool(v: boolean | null | undefined): string {
  if (v === true) return 'Đúng';
  if (v === false) return 'Sai';
  return 'Bỏ trống';
}

export function AttemptReview({
  attemptId,
  result,
  onBack,
  exitHref,
}: {
  attemptId: string;
  result: Result;
  onBack: () => void;
  exitHref: string;
}) {
  const [filter, setFilter] = useState<ReviewFilter>('ALL');

  const reviewQuery = useQuery({
    queryKey: ['attempt-review', attemptId],
    queryFn: () => api<AttemptReviewData>(`/attempts/${attemptId}/review`),
    retry: false,
  });

  const rows = useMemo(() => {
    const data = reviewQuery.data;
    if (!data) return [];
    const scoreById = new Map(data.grade.questions.map((g) => [g.questionId, g]));
    const passageById = new Map(data.paper.passages.map((p) => [p.id, p]));
    const seenPassages = new Set<string>();

    return data.paper.questions
      .filter((q) => !q.isPilot)
      .map((q) => {
        const score = scoreById.get(q.id);
        const answer = data.answers[q.id]?.value ?? null;
        const solution = data.solutions[q.id];
        const outcome = getOutcome(q, score);
        const passage =
          q.groupId && passageById.has(q.groupId) && !seenPassages.has(q.groupId)
            ? passageById.get(q.groupId)
            : undefined;
        if (q.groupId && passage) seenPassages.add(q.groupId);
        return { q, score, answer, solution, outcome, passage };
      });
  }, [reviewQuery.data]);

  const counts = useMemo(() => {
    let correct = 0;
    let wrong = 0;
    let unanswered = 0;
    for (const r of rows) {
      if (r.outcome === 'CORRECT') correct++;
      else if (r.outcome === 'WRONG' || (r.outcome === 'PARTIAL' && r.q.kind !== 'ESSAY')) {
        wrong++;
      } else if (r.outcome === 'UNANSWERED') unanswered++;
    }
    return { all: rows.length, correct, wrong, unanswered };
  }, [rows]);

  const visibleRows = useMemo(() => {
    if (filter === 'ALL') return rows;
    if (filter === 'CORRECT') return rows.filter((r) => r.outcome === 'CORRECT');
    if (filter === 'WRONG')
      return rows.filter(
        (r) => r.outcome === 'WRONG' || (r.outcome === 'PARTIAL' && r.q.kind !== 'ESSAY'),
      );
    return rows.filter((r) => r.outcome === 'UNANSWERED');
  }, [rows, filter]);

  const finalScore = result.grade.totalPoints ?? result.grade.autoPoints ?? 0;

  return (
    <div className="portal-shell review-shell">
      <header className="review-topbar">
        <div className="container review-topbar-inner">
          <div className="review-topbar-left">
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={onBack}
            >
              <ArrowLeft size={15} aria-hidden="true" /> Điểm thi
            </button>
            <div style={{ minWidth: 0 }}>
              <h1 className="review-title">{result.exam.title}</h1>
              <div className="portal-table-sub">
                {result.grade.pendingManual
                  ? `Trắc nghiệm: ${result.grade.autoPoints} điểm · Chờ chấm tự luận`
                  : `Điểm thi: ${finalScore} / ${result.grade.maxPoints} điểm`}
                {' · '}Đúng {counts.correct} · Sai {counts.wrong} · Chưa làm {counts.unanswered}
              </div>
            </div>
          </div>
          <Link className="button button-secondary button-small" href={exitHref}>
            Thoát
          </Link>
        </div>
      </header>

      <div className="container section">
        {reviewQuery.isPending ? (
          <div className="skeleton-list" role="status">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
        ) : reviewQuery.error ? (
          <Failure
            message={reviewQuery.error.message}
            onRetry={() => void reviewQuery.refetch()}
          />
        ) : (
          <>
            <div className="portal-tabs" role="tablist" aria-label="Lọc câu hỏi">
              {(
                [
                  ['ALL', `Tất cả (${counts.all})`],
                  ['CORRECT', `Làm đúng (${counts.correct})`],
                  ['WRONG', `Làm sai (${counts.wrong})`],
                  ['UNANSWERED', `Chưa làm (${counts.unanswered})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  className="portal-tab"
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {visibleRows.length > 0 && (
              <nav className="review-jump-bar" aria-label="Chuyển nhanh câu hỏi">
                {visibleRows.map(({ q, outcome }) => (
                  <a
                    key={q.id}
                    href={`#review-q-${q.number}`}
                    className={`review-jump-pill review-jump-${outcome.toLowerCase()}`}
                  >
                    {q.number}
                  </a>
                ))}
              </nav>
            )}

            {visibleRows.length === 0 ? (
              <p className="detail-mode-note">Không có câu hỏi nào ở mục lọc này.</p>
            ) : (
              <div className="review-list">
                {visibleRows.map(({ q, score, answer, solution, outcome, passage }) => {
                  const badge = outcomeLabel(outcome);
                  return (
                    <div key={q.id}>
                      {passage && (
                        <aside className="review-passage" aria-label="Ngữ liệu đọc hiểu">
                          {passage.instruction && (
                            <div className="review-passage-head">{passage.instruction}</div>
                          )}
                          <div className="review-passage-body">
                            <RichContent content={passage.content} />
                          </div>
                          {passage.citation && (
                            <div className="portal-table-sub" style={{ marginTop: '8px' }}>
                              {passage.citation}
                            </div>
                          )}
                        </aside>
                      )}

                      <article id={`review-q-${q.number}`} className="review-card">
                        <div className="review-card-head">
                          <div className="portal-table-badges">
                            <strong>Câu {q.number}</strong>
                            <span className="portal-table-sub">
                              {QUESTION_KIND_LABELS[q.kind] ?? q.kind}
                            </span>
                            <span className={`status-badge ${badge.badgeClass}`}>{badge.text}</span>
                          </div>
                          <span className="review-score-pill">
                            {score?.points !== null && score?.points !== undefined
                              ? `${score.points} / ${q.maxPoints} điểm`
                              : q.kind === 'ESSAY'
                                ? `Chờ chấm / ${q.maxPoints} điểm`
                                : `0 / ${q.maxPoints} điểm`}
                          </span>
                        </div>

                        <div className="review-prompt">
                          <RichContent content={q.prompt} />
                        </div>

                        <ReviewQuestionBody q={q} answer={answer} solution={solution} />

                        {score?.rubric && score.rubric.items.length > 0 && (
                          <div className="student-rubric-breakdown" style={{ marginTop: '10px' }}>
                            <div className="student-rubric-band">
                              <span>Chi tiết chấm Rubric</span>
                              <strong>{score.rubric.bandLabel}</strong>
                            </div>
                            <ul className="student-rubric-rows">
                              {score.rubric.items.map((ri) => {
                                const desc = getRubricDescriptor(ri.criterionId, ri.level);
                                return (
                                  <li key={ri.criterionId} className="student-rubric-row-item">
                                    <div className="student-rubric-row-top">
                                      <span>{ri.criterionTitle}</span>
                                      <span>
                                        {ri.levelLabel} ·{' '}
                                        <strong>
                                          {ri.points}/{ri.maxPoints}đ
                                        </strong>
                                      </span>
                                    </div>
                                    {desc && <div className="student-rubric-row-desc">{desc}</div>}
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        )}

                        {score?.comment?.trim() && (
                          <div className="review-teacher-comment">
                            <div className="review-section-label">Nhận xét của giáo viên</div>
                            <div className="review-explanation-text">{score.comment}</div>
                          </div>
                        )}

                        {solution?.explanation?.trim() && (
                          <div className="review-explanation">
                            <div className="review-section-label">Giải thích chi tiết</div>
                            <div className="review-explanation-text">{solution.explanation}</div>
                          </div>
                        )}
                      </article>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ReviewQuestionBody({
  q,
  answer,
  solution,
}: {
  q: Question;
  answer: AnswerValue;
  solution?: Solution;
}) {
  if (q.kind === 'SINGLE_CHOICE' && q.options) {
    const picked = typeof answer === 'string' ? answer : null;
    const correct = typeof solution?.value === 'string' ? solution.value : null;
    return (
      <div className="review-options">
        {q.options.map((opt) => {
          const isPicked = picked === opt.id;
          const isCorrect = correct === opt.id;
          const stateClass = isCorrect
            ? 'review-option-correct'
            : isPicked
              ? 'review-option-wrong'
              : '';
          return (
            <div key={opt.id} className={`review-option ${stateClass}`}>
              <span className="review-option-letter">{opt.id}</span>
              <div className="review-option-content">
                <RichContent content={opt.content} />
              </div>
              <div className="review-option-markers">
                {isPicked && (
                  <span
                    className={`status-badge ${isCorrect ? 'status-badge-done' : 'review-badge-wrong'}`}
                  >
                    Bạn chọn
                  </span>
                )}
                {isCorrect && !isPicked && (
                  <span className="status-badge status-badge-done">Đáp án đúng</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (q.kind === 'TRUE_FALSE' && q.statements) {
    const pickedArr = Array.isArray(answer) ? (answer as (boolean | null)[]) : [];
    const correctArr = Array.isArray(solution?.value) ? (solution.value as boolean[]) : [];
    const letters = ['a', 'b', 'c', 'd', 'e'];
    return (
      <div className="portal-table-wrap">
        <table className="portal-table review-subtable">
          <thead>
            <tr>
              <th>Mệnh đề</th>
              <th>Bạn chọn</th>
              <th>Đáp án đúng</th>
              <th style={{ textAlign: 'center' }}>KQ</th>
            </tr>
          </thead>
          <tbody>
            {q.statements.map((stmt, idx) => {
              const pVal = pickedArr[idx] ?? null;
              const cVal = correctArr[idx];
              const isRight = pVal !== null && cVal !== undefined && pVal === cVal;
              return (
                <tr key={idx}>
                  <td>
                    <span className="review-stmt-letter">{letters[idx] ?? idx + 1})</span>{' '}
                    <RichContent content={stmt} />
                  </td>
                  <td>
                    <span
                      className={
                        pVal === null
                          ? 'portal-table-sub'
                          : isRight
                            ? 'review-text-correct'
                            : 'review-text-wrong'
                      }
                    >
                      {formatBool(pVal)}
                    </span>
                  </td>
                  <td>
                    <strong>{cVal !== undefined ? formatBool(cVal) : '—'}</strong>
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {pVal === null ? (
                      <Minus size={15} className="portal-table-sub" aria-label="Bỏ trống" />
                    ) : isRight ? (
                      <Check size={16} className="review-text-correct" aria-label="Đúng" />
                    ) : (
                      <X size={16} className="review-text-wrong" aria-label="Sai" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  if (q.kind === 'MATCHING' && q.items) {
    const pickedArr = Array.isArray(answer) ? (answer as (string | null)[]) : [];
    const correctArr = Array.isArray(solution?.value) ? (solution.value as string[]) : [];
    const optMap = new Map((q.options ?? []).map((o) => [o.id, o.content.text]));

    return (
      <div className="portal-table-wrap">
        <table className="portal-table review-subtable">
          <thead>
            <tr>
              <th>Ý cần ghép</th>
              <th>Bạn ghép</th>
              <th>Đáp án đúng</th>
              <th style={{ textAlign: 'center' }}>KQ</th>
            </tr>
          </thead>
          <tbody>
            {q.items.map((item, idx) => {
              const pId = pickedArr[idx] ?? null;
              const cId = correctArr[idx] ?? null;
              const isRight = Boolean(pId && cId && pId === cId);
              return (
                <tr key={idx}>
                  <td>
                    <RichContent content={item} />
                  </td>
                  <td>
                    {pId ? (
                      <span className={isRight ? 'review-text-correct' : 'review-text-wrong'}>
                        <strong>{pId}</strong>
                        {optMap.get(pId) ? ` — ${optMap.get(pId)}` : ''}
                      </span>
                    ) : (
                      <span className="portal-table-sub">Bỏ trống</span>
                    )}
                  </td>
                  <td>
                    {cId ? (
                      <span>
                        <strong>{cId}</strong>
                        {optMap.get(cId) ? ` — ${optMap.get(cId)}` : ''}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {!pId ? (
                      <Minus size={15} className="portal-table-sub" aria-label="Bỏ trống" />
                    ) : isRight ? (
                      <Check size={16} className="review-text-correct" aria-label="Đúng" />
                    ) : (
                      <X size={16} className="review-text-wrong" aria-label="Sai" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  if (q.kind === 'SHORT_ANSWER') {
    const picked = typeof answer === 'string' && answer.trim() ? answer.trim() : null;
    const correct = typeof solution?.value === 'string' ? solution.value : '';
    const accepted = (solution?.accepted ?? []).filter((a) => a && a !== correct);
    return (
      <div className="review-short-grid">
        <div>
          <div className="review-section-label">Câu trả lời của bạn</div>
          <div className="review-short-value">
            {picked ?? <span className="portal-table-sub">Bỏ trống</span>}
          </div>
        </div>
        <div>
          <div className="review-section-label">Đáp án đúng</div>
          <div className="review-short-value review-text-correct">
            <strong>{correct || '—'}</strong>
            {accepted.length > 0 && (
              <span className="portal-table-sub"> (hoặc: {accepted.join(', ')})</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ESSAY
  const essayText = typeof answer === 'string' && answer.trim() ? answer : '';
  return (
    <div className="review-essay-block">
      <div className="review-section-label">Bài làm của bạn</div>
      <div className="review-essay-answer">
        {essayText ? essayText : <span className="portal-table-sub">(Bỏ trống)</span>}
      </div>
    </div>
  );
}
