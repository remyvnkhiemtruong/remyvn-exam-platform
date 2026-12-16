'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ClipboardCheck, FileText, X } from 'lucide-react';
import { api } from '@/lib/api';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import {
  ESSAY_PARAGRAPH_RUBRIC,
  buildRubricComment,
  getEssayRubricBand,
} from '../../../../../packages/exam-config/src/index';
import type {
  EssayRubricItemScore,
  EssayRubricRecord,
} from '../../../../../packages/types/src/index';

type GradingDetail = {
  id: string;
  status: string;
  startedAt: string;
  submittedAt: string | null;
  student: { username: string; fullName: string; className: string };
  exam: { id: string; title: string; typeCode: string };
  grade: {
    autoPoints: number;
    totalPoints: number | null;
    maxPoints: number;
    pendingManual: boolean;
  } | null;
  maxPoints: number;
  essayQuestions: Array<{
    questionId: string;
    number: number;
    promptText: string;
    maxPoints: number;
    studentAnswer: string;
    currentPoints: number | null;
    currentComment?: string;
    currentRubric?: EssayRubricRecord | null;
  }>;
  gradingHistory?: Array<{
    id: string;
    actor: string;
    createdAt: string;
    previousTotalPoints: number | null;
    totalPoints: number | null;
    reason: string;
  }>;
};

type RubricSelections = Record<string, Record<string, 4 | 3 | 2 | 1 | 0>>;

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function buildRubricRecordFromSelections(
  selected: Record<string, 4 | 3 | 2 | 1 | 0> | undefined,
): EssayRubricRecord | null {
  if (!selected) return null;
  const items: EssayRubricItemScore[] = [];
  for (const crit of ESSAY_PARAGRAPH_RUBRIC.criteria) {
    const pickedLevel = selected[crit.id];
    if (pickedLevel === undefined) return null;
    const lvl = crit.levels.find((l) => l.level === pickedLevel);
    if (!lvl) return null;
    items.push({
      criterionId: crit.id,
      criterionTitle: crit.title,
      level: lvl.level,
      levelLabel: lvl.label,
      points: lvl.points,
      maxPoints: crit.maxPoints,
    });
  }
  const totalPoints = items.reduce((sum, i) => sum + i.points, 0);
  const band = getEssayRubricBand(totalPoints);
  return {
    rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
    totalPoints,
    maxPoints: ESSAY_PARAGRAPH_RUBRIC.maxPoints,
    bandLevel: band.level,
    bandLabel: band.label,
    items,
  };
}

export function EssayGradingModal({
  attemptId,
  onClose,
  onGraded,
}: {
  attemptId: string | null;
  onClose: () => void;
  onGraded: () => void;
}) {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [useRubricMap, setUseRubricMap] = useState<Record<string, boolean>>({});
  const [rubricSelections, setRubricSelections] = useState<RubricSelections>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const detailQuery = useQuery({
    queryKey: ['admin-attempt-grade', attemptId],
    queryFn: () => api<GradingDetail>(`/admin/attempts/${attemptId}`),
    enabled: Boolean(attemptId),
  });

  useEffect(() => {
    if (!detailQuery.data) return;
    const initDrafts: Record<string, string> = {};
    const initComments: Record<string, string> = {};
    const initMode: Record<string, boolean> = {};
    const initSel: RubricSelections = {};
    for (const q of detailQuery.data.essayQuestions) {
      initDrafts[q.questionId] = q.currentPoints !== null ? String(q.currentPoints) : '';
      initComments[q.questionId] = q.currentComment ?? '';
      const supportsRubric = q.maxPoints === ESSAY_PARAGRAPH_RUBRIC.maxPoints;
      initMode[q.questionId] = Boolean(q.currentRubric) || supportsRubric;
      if (q.currentRubric?.items?.length) {
        const sel: Record<string, 4 | 3 | 2 | 1 | 0> = {};
        for (const item of q.currentRubric.items) {
          sel[item.criterionId] = item.level;
        }
        initSel[q.questionId] = sel;
      }
    }
    setDrafts(initDrafts);
    setComments(initComments);
    setUseRubricMap(initMode);
    setRubricSelections(initSel);
    setReason('');
    setError('');
  }, [detailQuery.data]);

  useEffect(() => {
    if (!attemptId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [attemptId, busy, onClose]);

  if (!attemptId) return null;

  function handleSelectCriterionLevel(
    questionId: string,
    criterionId: string,
    level: 4 | 3 | 2 | 1 | 0,
  ) {
    setRubricSelections((prev) => {
      const nextForQ = { ...(prev[questionId] ?? {}), [criterionId]: level };
      const sum = ESSAY_PARAGRAPH_RUBRIC.criteria.reduce((acc, c) => {
        const picked = nextForQ[c.id];
        if (picked === undefined) return acc;
        const lvl = c.levels.find((l) => l.level === picked);
        return acc + (lvl?.points ?? 0);
      }, 0);
      setDrafts((d) => ({ ...d, [questionId]: String(sum) }));
      return { ...prev, [questionId]: nextForQ };
    });
  }

  function handleFillCommentFromRubric(questionId: string) {
    const rec = buildRubricRecordFromSelections(rubricSelections[questionId]);
    if (!rec) {
      setError('Vui lòng chọn đủ 4 tiêu chí trong Rubric trước khi tạo nhận xét tự động.');
      return;
    }
    setError('');
    setComments((prev) => ({ ...prev, [questionId]: buildRubricComment(rec) }));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!detailQuery.data) return;
    const scores: Record<string, number> = {};
    const trimmedComments: Record<string, string> = {};
    const rubricsPayload: Record<string, EssayRubricRecord | null> = {};

    for (const q of detailQuery.data.essayQuestions) {
      const raw = (drafts[q.questionId] ?? '').trim();
      if (raw === '') {
        setError(`Vui lòng chọn mức Rubric hoặc nhập điểm cho Câu ${q.number}.`);
        return;
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0 || num > q.maxPoints) {
        setError(`Điểm Câu ${q.number} phải từ 0 đến ${q.maxPoints}.`);
        return;
      }
      scores[q.questionId] = num;
      trimmedComments[q.questionId] = (comments[q.questionId] ?? '').trim();

      if (useRubricMap[q.questionId] && q.maxPoints === ESSAY_PARAGRAPH_RUBRIC.maxPoints) {
        const built = buildRubricRecordFromSelections(rubricSelections[q.questionId]);
        if (built) {
          rubricsPayload[q.questionId] = {
            ...built,
            totalPoints: num,
            bandLevel: getEssayRubricBand(num).level,
            bandLabel: getEssayRubricBand(num).label,
          };
        } else {
          rubricsPayload[q.questionId] = null;
        }
      } else {
        rubricsPayload[q.questionId] = null;
      }
    }

    setBusy(true);
    setError('');
    try {
      await api(`/admin/attempts/${attemptId}/grade`, {
        method: 'PATCH',
        body: JSON.stringify({
          scores,
          comments: trimmedComments,
          rubrics: rubricsPayload,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['admin-attempt-grade', attemptId] });
      onGraded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lưu điểm thất bại.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Chấm bài tự luận"
      className="portal-modal-overlay"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="portal-modal-card rubric-modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="admin-modal-head">
          <div>
            <h2>
              {detailQuery.data
                ? `${detailQuery.data.student.fullName} (${detailQuery.data.student.username})`
                : 'Đang tải bài làm...'}
            </h2>
            {detailQuery.data && (
              <div className="admin-sub">
                {detailQuery.data.exam.title}
                {detailQuery.data.student.className
                  ? ` · Lớp ${detailQuery.data.student.className}`
                  : ''}
                {detailQuery.data.grade
                  ? ` · Trắc nghiệm: ${detailQuery.data.grade.autoPoints} điểm`
                  : ''}
              </div>
            )}
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Đóng"
            disabled={busy}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        {detailQuery.isPending ? (
          <p className="admin-sub">Đang tải nội dung bài làm...</p>
        ) : detailQuery.error ? (
          <div className="admin-notice admin-notice-error">{detailQuery.error.message}</div>
        ) : !detailQuery.data?.essayQuestions.length ? (
          <p className="admin-sub">Đề thi này không có câu hỏi tự luận.</p>
        ) : (
          <form onSubmit={(e) => void handleSave(e)} style={{ display: 'grid', gap: '16px' }}>
            {detailQuery.data.essayQuestions.map((q) => {
              const words = countWords(q.studentAnswer);
              const wordsInRange = words >= 150 && words <= 250;
              const supportsRubric = q.maxPoints === ESSAY_PARAGRAPH_RUBRIC.maxPoints;
              const rubricOn = supportsRubric && Boolean(useRubricMap[q.questionId]);
              const qSel = rubricSelections[q.questionId] ?? {};
              const selectedCount = ESSAY_PARAGRAPH_RUBRIC.criteria.filter(
                (c) => qSel[c.id] !== undefined,
              ).length;
              const numericScore = Number(drafts[q.questionId] ?? '');
              const hasValidScore =
                (drafts[q.questionId] ?? '').trim() !== '' && Number.isFinite(numericScore);
              const band = hasValidScore && supportsRubric ? getEssayRubricBand(numericScore) : null;

              return (
                <div key={q.questionId} className="admin-essay-item">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '10px 12px',
                      marginBottom: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <strong>
                        Câu {q.number}{' '}
                        <span className="admin-sub">(tối đa {q.maxPoints} điểm)</span>
                      </strong>
                      <span
                        className={`admin-tag ${
                          words === 0
                            ? 'admin-tag-muted'
                            : wordsInRange
                              ? 'admin-tag-success'
                              : 'admin-tag-warning'
                        }`}
                        title="Yêu cầu dung lượng đoạn văn: 200 ± 50 chữ (150–250 chữ)"
                      >
                        {words} chữ{words > 0 ? (wordsInRange ? ' · Đạt dung lượng' : ' · Ngoài 150–250') : ''}
                      </span>
                      {band && (
                        <span className="admin-tag admin-tag-info">{band.label}</span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                      {supportsRubric && (
                        <div className="admin-seg-control" role="tablist" aria-label="Chế độ chấm">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={rubricOn}
                            onClick={() =>
                              setUseRubricMap((prev) => ({ ...prev, [q.questionId]: true }))
                            }
                          >
                            <ClipboardCheck size={13} aria-hidden="true" style={{ marginRight: 4 }} />
                            Rubric (30đ)
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={!rubricOn}
                            onClick={() =>
                              setUseRubricMap((prev) => ({ ...prev, [q.questionId]: false }))
                            }
                          >
                            Nhập tay
                          </button>
                        </div>
                      )}
                      <label
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '8px',
                          fontSize: '0.85rem',
                          fontWeight: 600,
                        }}
                      >
                        Tổng điểm:
                        <input
                          className="admin-input"
                          type="number"
                          step="0.25"
                          min={0}
                          max={q.maxPoints}
                          required
                          style={{ width: '92px', fontWeight: 700 }}
                          value={drafts[q.questionId] ?? ''}
                          onChange={(e) =>
                            setDrafts((prev) => ({ ...prev, [q.questionId]: e.target.value }))
                          }
                        />
                      </label>
                    </div>
                  </div>

                  {q.promptText && (
                    <div style={{ fontSize: '0.86rem', color: 'var(--muted)', margin: '0 0 10px' }}>
                      <RichContent content={{ text: q.promptText }} />
                    </div>
                  )}

                  <div className="admin-essay-answer">
                    {q.studentAnswer.trim() ? (
                      q.studentAnswer
                    ) : (
                      <span className="admin-sub">(Học sinh bỏ trống bài làm)</span>
                    )}
                  </div>

                  {rubricOn && (
                    <div className="rubric-panel">
                      <div className="rubric-panel-head">
                        <div>
                          <strong>{ESSAY_PARAGRAPH_RUBRIC.title}</strong>
                          <span className="admin-sub" style={{ marginLeft: '8px' }}>
                            Đã chọn {selectedCount}/{ESSAY_PARAGRAPH_RUBRIC.criteria.length} tiêu chí
                          </span>
                        </div>
                        <button
                          type="button"
                          className="button button-secondary button-small"
                          onClick={() => handleFillCommentFromRubric(q.questionId)}
                        >
                          <FileText size={13} aria-hidden="true" /> Tạo nhận xét từ Rubric
                        </button>
                      </div>

                      <div className="rubric-criteria-list">
                        {ESSAY_PARAGRAPH_RUBRIC.criteria.map((crit) => {
                          const picked = qSel[crit.id];
                          return (
                            <div key={crit.id} className="rubric-criterion">
                              <div className="rubric-criterion-head">
                                <div>
                                  <span className="rubric-criterion-group">{crit.group}</span>
                                  <div className="rubric-criterion-title">
                                    {crit.title} ({crit.maxPoints} điểm)
                                  </div>
                                </div>
                                {picked !== undefined && (
                                  <span className="admin-tag admin-tag-success">
                                    {crit.levels.find((l) => l.level === picked)?.points ?? 0} /{' '}
                                    {crit.maxPoints}đ
                                  </span>
                                )}
                              </div>
                              <div className="rubric-levels">
                                {crit.levels.map((lvl) => {
                                  const isSelected = picked === lvl.level;
                                  return (
                                    <button
                                      key={lvl.level}
                                      type="button"
                                      className={`rubric-level-btn${isSelected ? ' selected' : ''}`}
                                      aria-pressed={isSelected}
                                      onClick={() =>
                                        handleSelectCriterionLevel(
                                          q.questionId,
                                          crit.id,
                                          lvl.level,
                                        )
                                      }
                                    >
                                      <div className="rubric-level-top">
                                        <span className="rubric-level-name">{lvl.label}</span>
                                        <span className="rubric-level-pts">{lvl.points}đ</span>
                                      </div>
                                      <div className="rubric-level-desc">{lvl.description}</div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <label
                    style={{
                      display: 'grid',
                      gap: '5px',
                      marginTop: '12px',
                      fontSize: '0.83rem',
                      fontWeight: 600,
                      color: 'var(--muted)',
                    }}
                  >
                    Nhận xét của giáo viên (học sinh sẽ xem được)
                    <textarea
                      className="admin-input"
                      rows={4}
                      maxLength={4000}
                      style={{ resize: 'vertical', fontWeight: 400, lineHeight: 1.5 }}
                      placeholder="Nhận xét về nội dung, lập luận, hình thức, hoặc bấm 'Tạo nhận xét từ Rubric'..."
                      value={comments[q.questionId] ?? ''}
                      onChange={(e) =>
                        setComments((prev) => ({ ...prev, [q.questionId]: e.target.value }))
                      }
                    />
                  </label>
                </div>
              );
            })}

            {detailQuery.data.grade && !detailQuery.data.grade.pendingManual && (
              <label
                style={{
                  display: 'grid',
                  gap: '5px',
                  fontSize: '0.83rem',
                  fontWeight: 600,
                  color: 'var(--muted)',
                }}
              >
                Lý do điều chỉnh điểm (tùy chọn — lưu vào lịch sử chấm)
                <input
                  className="admin-input"
                  maxLength={500}
                  placeholder="VD: Phúc khảo lại ý 2, bổ sung điểm sáng tạo..."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            )}

            {detailQuery.data.gradingHistory && detailQuery.data.gradingHistory.length > 0 && (
              <details className="admin-disclosure">
                <summary>
                  Lịch sử chấm & sửa điểm ({detailQuery.data.gradingHistory.length})
                </summary>
                <div className="admin-disclosure-body" style={{ display: 'grid', gap: '8px' }}>
                  {detailQuery.data.gradingHistory.map((h) => (
                    <div
                      key={h.id}
                      style={{
                        fontSize: '0.82rem',
                        paddingBottom: '6px',
                        borderBottom: '1px dashed var(--border)',
                      }}
                    >
                      <strong>{h.actor}</strong>{' '}
                      <span className="admin-sub">
                        · {new Date(h.createdAt).toLocaleString('vi-VN')}
                      </span>
                      <div>
                        Tổng điểm:{' '}
                        {h.previousTotalPoints !== null ? `${h.previousTotalPoints} → ` : ''}
                        <strong>{h.totalPoints ?? '—'}</strong>
                        {h.reason ? ` · Lý do: ${h.reason}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            )}

            {error && (
              <div role="alert" className="admin-notice admin-notice-error">
                {error}
              </div>
            )}

            <div
              className="admin-actions-inline"
              style={{ justifyContent: 'flex-end', marginTop: '4px' }}
            >
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={onClose}
              >
                Đóng
              </button>
              <button type="submit" className="button button-primary" disabled={busy}>
                <CheckCircle2 size={15} aria-hidden="true" />{' '}
                {busy ? 'Đang lưu...' : 'Lưu điểm'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
