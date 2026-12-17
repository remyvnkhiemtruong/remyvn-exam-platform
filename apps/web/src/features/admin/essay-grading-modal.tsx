'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ClipboardCheck, FileText, RefreshCw, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Dialog } from '@/components/ui/dialog';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import type { RichContent as RichContentData } from '@/lib/types';
import {
  ESSAY_PARAGRAPH_RUBRIC,
  QUESTION_KIND_LABELS,
  buildRubricComment,
  getEssayRubricBand,
} from '../../../../../packages/exam-config/src/index';
import type {
  EssayRubricItemScore,
  EssayRubricRecord,
  QuestionKind,
} from '../../../../../packages/types/src/index';

type GradingPassage = {
  id: string;
  instruction: string;
  content: RichContentData;
  citation?: string;
};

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
  gradeRevision?: number;
  maxPoints: number;
  essayQuestions: Array<{
    questionId: string;
    number: number;
    promptText: string;
    prompt?: RichContentData;
    passage?: GradingPassage | null;
    markingGuide?: string;
    maxPoints: number;
    studentAnswer: string;
    currentPoints: number | null;
    currentComment?: string;
    currentRubric?: EssayRubricRecord | null;
  }>;
  objectiveSummary?: Array<{
    questionId: string;
    number: number;
    kind: string;
    promptExcerpt: string;
    studentAnswerSummary: string;
    points: number | null;
    maxPoints: number;
    correct: boolean | null;
  }>;
  gradingHistory?: Array<{
    id: string;
    actor: string;
    createdAt: string;
    previousTotalPoints: number | null;
    totalPoints: number | null;
    scores?: Record<string, number>;
    previousScores?: Record<string, number | null>;
    rubricChanged?: boolean;
    reason: string;
  }>;
};

type RubricSelections = Record<string, Record<string, 4 | 3 | 2 | 1 | 0>>;

const SPEAKING_AUDIO_URL_RE = /^\/api\/v1\/uploads\/[a-zA-Z0-9._-]+\.(?:mp3|wav|ogg|webm|m4a)$/i;

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function sumSelectedRubricPoints(selected: Record<string, 4 | 3 | 2 | 1 | 0> | undefined): number {
  if (!selected) return 0;
  return ESSAY_PARAGRAPH_RUBRIC.criteria.reduce((acc, c) => {
    const picked = selected[c.id];
    if (picked === undefined) return acc;
    const lvl = c.levels.find((l) => l.level === picked);
    return acc + (lvl?.points ?? 0);
  }, 0);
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
  const syncedMetaRef = useRef<{
    attemptId: string;
    revision: number | undefined;
    dataUpdatedAt: number;
  } | null>(null);
  const isDirtyRef = useRef(false);
  const [loadedRevision, setLoadedRevision] = useState<number | undefined>(undefined);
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
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  function syncFormFromDetail(detail: GradingDetail, dataUpdatedAt = Date.now()) {
    syncedMetaRef.current = {
      attemptId: detail.id,
      revision: detail.gradeRevision,
      dataUpdatedAt,
    };
    isDirtyRef.current = false;
    setLoadedRevision(detail.gradeRevision);

    const initDrafts: Record<string, string> = {};
    const initComments: Record<string, string> = {};
    const initMode: Record<string, boolean> = {};
    const initSel: RubricSelections = {};
    for (const q of detail.essayQuestions) {
      initDrafts[q.questionId] = q.currentPoints !== null ? String(q.currentPoints) : '';
      initComments[q.questionId] = q.currentComment ?? '';
      const supportsRubric = q.maxPoints === ESSAY_PARAGRAPH_RUBRIC.maxPoints;
      initMode[q.questionId] =
        Boolean(q.currentRubric) || (supportsRubric && q.currentPoints === null);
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
  }

  useEffect(() => {
    syncedMetaRef.current = null;
    isDirtyRef.current = false;
    setLoadedRevision(undefined);
    setError('');
    setReason('');
  }, [attemptId]);

  useEffect(() => {
    const data = detailQuery.data;
    if (!data || data.id !== attemptId) return;
    const prev = syncedMetaRef.current;
    if (!prev || prev.attemptId !== data.id) {
      syncFormFromDetail(data, detailQuery.dataUpdatedAt);
      return;
    }
    if (
      !isDirtyRef.current &&
      (prev.revision !== data.gradeRevision || prev.dataUpdatedAt !== detailQuery.dataUpdatedAt)
    ) {
      syncFormFromDetail(data, detailQuery.dataUpdatedAt);
    }
  }, [attemptId, detailQuery.data, detailQuery.dataUpdatedAt]);

  function handleSelectCriterionLevel(
    questionId: string,
    criterionId: string,
    level: 4 | 3 | 2 | 1 | 0,
  ) {
    isDirtyRef.current = true;
    setRubricSelections((prev) => {
      const nextForQ = { ...(prev[questionId] ?? {}), [criterionId]: level };
      const sum = sumSelectedRubricPoints(nextForQ);
      setDrafts((d) => ({ ...d, [questionId]: String(sum) }));
      return { ...prev, [questionId]: nextForQ };
    });
  }

  function handleSwitchRubricMode(questionId: string, enableRubric: boolean) {
    isDirtyRef.current = true;
    setUseRubricMap((prev) => ({ ...prev, [questionId]: enableRubric }));
    if (enableRubric) {
      const qSel = rubricSelections[questionId];
      const selectedCount = ESSAY_PARAGRAPH_RUBRIC.criteria.filter(
        (c) => qSel?.[c.id] !== undefined,
      ).length;
      if (selectedCount > 0) {
        setDrafts((d) => ({ ...d, [questionId]: String(sumSelectedRubricPoints(qSel)) }));
      }
    }
  }

  function handleFillCommentFromRubric(questionId: string) {
    const rec = buildRubricRecordFromSelections(rubricSelections[questionId]);
    if (!rec) {
      setError('Vui lòng chọn đủ 4 tiêu chí trong Rubric trước khi tạo nhận xét tự động.');
      return;
    }
    isDirtyRef.current = true;
    setError('');
    setComments((prev) => ({ ...prev, [questionId]: buildRubricComment(rec) }));
  }

  async function handleReloadLatest() {
    setError('');
    const refetched = await detailQuery.refetch();
    if (refetched.data) {
      syncFormFromDetail(refetched.data, refetched.dataUpdatedAt);
    } else if (refetched.error) {
      setError(
        refetched.error instanceof Error
          ? refetched.error.message
          : 'Không tải lại được bản mới nhất.',
      );
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!detailQuery.data) return;
    const scores: Record<string, number> = {};
    const trimmedComments: Record<string, string> = {};
    const rubricsPayload: Record<string, EssayRubricRecord | null> = {};

    for (const q of detailQuery.data.essayQuestions) {
      const supportsRubric = q.maxPoints === ESSAY_PARAGRAPH_RUBRIC.maxPoints;
      const rubricOn = supportsRubric && Boolean(useRubricMap[q.questionId]);

      if (rubricOn) {
        const qSel = rubricSelections[q.questionId] ?? {};
        const selectedCount = ESSAY_PARAGRAPH_RUBRIC.criteria.filter(
          (c) => qSel[c.id] !== undefined,
        ).length;
        if (selectedCount > 0 && selectedCount < ESSAY_PARAGRAPH_RUBRIC.criteria.length) {
          setError(
            `Câu ${q.number}: Bạn mới chọn ${selectedCount}/${ESSAY_PARAGRAPH_RUBRIC.criteria.length} tiêu chí Rubric. Vui lòng chọn đủ 4 tiêu chí hoặc chuyển sang chế độ "Nhập tay".`,
          );
          return;
        }
        const built = buildRubricRecordFromSelections(qSel);
        if (built) {
          scores[q.questionId] = built.totalPoints;
          rubricsPayload[q.questionId] = built;
        } else {
          const raw = (drafts[q.questionId] ?? '').trim();
          if (raw === '') {
            setError(
              `Câu ${q.number}: Vui lòng chọn đủ 4 tiêu chí Rubric hoặc chuyển sang "Nhập tay" để nhập điểm.`,
            );
            return;
          }
          const num = Number(raw);
          if (!Number.isFinite(num) || num < 0 || num > q.maxPoints) {
            setError(`Điểm Câu ${q.number} phải từ 0 đến ${q.maxPoints}.`);
            return;
          }
          scores[q.questionId] = num;
          rubricsPayload[q.questionId] = null;
        }
      } else {
        const raw = (drafts[q.questionId] ?? '').trim();
        if (raw === '') {
          setError(`Vui lòng nhập điểm cho Câu ${q.number}.`);
          return;
        }
        const num = Number(raw);
        if (!Number.isFinite(num) || num < 0 || num > q.maxPoints) {
          setError(`Điểm Câu ${q.number} phải từ 0 đến ${q.maxPoints}.`);
          return;
        }
        scores[q.questionId] = num;
        rubricsPayload[q.questionId] = null;
      }

      trimmedComments[q.questionId] = (comments[q.questionId] ?? '').trim();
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
          ...(typeof loadedRevision === 'number'
            ? { expectedRevision: loadedRevision }
            : {}),
        }),
      });
      syncedMetaRef.current = null;
      isDirtyRef.current = false;
      await queryClient.invalidateQueries({ queryKey: ['admin-attempt-grade', attemptId] });
      onGraded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lưu điểm thất bại.');
    } finally {
      setBusy(false);
    }
  }

  const data = detailQuery.data;
  const questionNumberById = new Map(
    (data?.essayQuestions ?? []).map((q) => [q.questionId, q.number]),
  );
  const objectiveRows = data?.objectiveSummary ?? [];

  return (
    <Dialog
      open={Boolean(attemptId)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) onClose();
      }}
      size="xl"
      hideHeader
      preventDismiss={busy}
      title={
        data
          ? `Chấm bài: ${data.student.fullName} (${data.student.username})`
          : 'Chấm bài tự luận'
      }
    >
      <div className="admin-modal-head">
        <div>
          <h2>
            {data
              ? `${data.student.fullName} (${data.student.username})`
              : 'Đang tải bài làm...'}
          </h2>
          {data && (
            <div className="admin-sub">
              {data.exam.title}
              {data.student.className ? ` · Lớp ${data.student.className}` : ''}
              {data.grade ? ` · Trắc nghiệm: ${data.grade.autoPoints} điểm` : ''}
              {data.grade && data.grade.totalPoints !== null
                ? ` · Tổng hiện tại: ${data.grade.totalPoints} / ${data.maxPoints}`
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
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      {detailQuery.isPending ? (
        <p className="admin-sub">Đang tải nội dung bài làm...</p>
      ) : detailQuery.error ? (
        <div role="alert" className="admin-notice admin-notice-error">
          {detailQuery.error.message}{' '}
          <button
            type="button"
            className="button button-secondary button-small"
            style={{ marginLeft: '8px' }}
            onClick={() => void detailQuery.refetch()}
          >
            Thử lại
          </button>
        </div>
      ) : data && !data.essayQuestions.length ? (
        <div style={{ display: 'grid', gap: '14px' }}>
          <div className="admin-inline-bar">
            <span>
              Bài thi trắc nghiệm tự động chấm · Điểm tổng kết:{' '}
              <strong>
                {data.grade?.totalPoints ?? data.grade?.autoPoints ?? 0} / {data.maxPoints}
              </strong>
            </span>
            <span className="admin-tag admin-tag-success">
              {objectiveRows.filter((q) => q.correct).length}/{objectiveRows.length} câu đúng
            </span>
          </div>

          {objectiveRows.length > 0 ? (
            <div className="admin-table-wrap" style={{ maxHeight: '460px', overflowY: 'auto' }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Câu</th>
                    <th>Dạng</th>
                    <th>Nội dung trích đoạn</th>
                    <th>Bài làm</th>
                    <th className="admin-cell-num">Điểm</th>
                  </tr>
                </thead>
                <tbody>
                  {objectiveRows.map((row) => (
                    <tr key={row.questionId}>
                      <td className="admin-cell-nowrap">
                        <strong>Câu {row.number}</strong>
                      </td>
                      <td className="admin-cell-nowrap">
                        <span className="admin-tag admin-tag-muted">
                          {QUESTION_KIND_LABELS[row.kind as QuestionKind] ?? row.kind}
                        </span>
                      </td>
                      <td>
                        <div style={{ maxWidth: '360px', fontSize: '0.84rem' }}>
                          {row.promptExcerpt || '—'}
                        </div>
                      </td>
                      <td>
                        <div>{row.studentAnswerSummary || 'Chưa trả lời'}</div>
                      </td>
                      <td className="admin-cell-num">
                        <span
                          className={`admin-tag ${
                            row.correct === true
                              ? 'admin-tag-success'
                              : row.correct === false
                                ? 'admin-tag-danger'
                                : 'admin-tag-muted'
                          }`}
                        >
                          {row.points !== null ? row.points : '—'} / {row.maxPoints}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="admin-sub">Đề thi này chưa có dữ liệu chi tiết câu hỏi.</p>
          )}

          <div className="admin-actions-inline" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="button button-secondary" onClick={onClose}>
              Đóng
            </button>
          </div>
        </div>
      ) : data ? (
        <form onSubmit={(e) => void handleSave(e)} style={{ display: 'grid', gap: '16px' }}>
          {data.essayQuestions.map((q) => {
            const trimmedAnswer = q.studentAnswer.trim();
            const isAudioAnswer = SPEAKING_AUDIO_URL_RE.test(trimmedAnswer);
            const words = isAudioAnswer ? 0 : countWords(q.studentAnswer);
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
                    {isAudioAnswer ? (
                      <span className="admin-tag admin-tag-info">Bài ghi âm nói</span>
                    ) : supportsRubric ? (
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
                        {words} chữ
                        {words > 0 ? (wordsInRange ? ' · Đạt dung lượng' : ' · Ngoài 150–250') : ''}
                      </span>
                    ) : (
                      <span className="admin-tag admin-tag-muted">{words} chữ</span>
                    )}
                    {band && <span className="admin-tag admin-tag-info">{band.label}</span>}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                    {supportsRubric && (
                      <div className="admin-seg-control" role="tablist" aria-label="Chế độ chấm">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={rubricOn}
                          onClick={() => handleSwitchRubricMode(q.questionId, true)}
                        >
                          <ClipboardCheck size={13} aria-hidden="true" style={{ marginRight: 4 }} />
                          Rubric (30đ)
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={!rubricOn}
                          onClick={() => handleSwitchRubricMode(q.questionId, false)}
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
                        step="0.01"
                        min={0}
                        max={q.maxPoints}
                        required={!rubricOn}
                        readOnly={rubricOn}
                        title={
                          rubricOn
                            ? 'Điểm tự động tính theo Rubric — chọn "Nhập tay" nếu muốn nhập tự do'
                            : undefined
                        }
                        style={{
                          width: '92px',
                          fontWeight: 700,
                          ...(rubricOn ? { background: 'var(--surface-muted)' } : {}),
                        }}
                        value={drafts[q.questionId] ?? ''}
                        onChange={(e) => {
                          if (rubricOn) return;
                          isDirtyRef.current = true;
                          setDrafts((prev) => ({ ...prev, [q.questionId]: e.target.value }));
                        }}
                      />
                    </label>
                  </div>
                </div>

                {(q.prompt || q.promptText) && (
                  <div style={{ fontSize: '0.88rem', color: 'var(--text)', margin: '0 0 10px' }}>
                    <RichContent content={q.prompt ?? { text: q.promptText }} />
                  </div>
                )}

                {q.passage && (
                  <details className="admin-disclosure" style={{ margin: '0 0 8px' }}>
                    <summary>Ngữ liệu liên quan</summary>
                    <div className="admin-disclosure-body" style={{ display: 'grid', gap: '8px' }}>
                      {q.passage.instruction && (
                        <div className="admin-sub" style={{ fontWeight: 600 }}>
                          {q.passage.instruction}
                        </div>
                      )}
                      <RichContent content={q.passage.content} />
                      {q.passage.citation && (
                        <div className="admin-sub" style={{ fontStyle: 'italic' }}>
                          {q.passage.citation}
                        </div>
                      )}
                    </div>
                  </details>
                )}

                {q.markingGuide?.trim() && (
                  <details className="admin-disclosure" style={{ margin: '0 0 8px' }}>
                    <summary>Hướng dẫn chấm / Đáp án tham khảo</summary>
                    <div className="admin-disclosure-body">
                      <RichContent content={{ text: q.markingGuide }} />
                    </div>
                  </details>
                )}

                <div className="admin-essay-answer">
                  {isAudioAnswer ? (
                    <div style={{ display: 'grid', gap: '6px' }}>
                      <span className="admin-sub">Bản ghi âm bài nói của học sinh:</span>
                      <audio controls src={trimmedAnswer} style={{ width: '100%' }}>
                        Trình duyệt của bạn không hỗ trợ phát tệp âm thanh.
                      </audio>
                    </div>
                  ) : trimmedAnswer ? (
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
                    onChange={(e) => {
                      isDirtyRef.current = true;
                      setComments((prev) => ({ ...prev, [q.questionId]: e.target.value }));
                    }}
                  />
                </label>
              </div>
            );
          })}

          {data.grade && !data.grade.pendingManual && (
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
                onChange={(e) => {
                  isDirtyRef.current = true;
                  setReason(e.target.value);
                }}
              />
            </label>
          )}

          {data.gradingHistory && data.gradingHistory.length > 0 && (
            <details className="admin-disclosure">
              <summary>Lịch sử chấm &amp; sửa điểm ({data.gradingHistory.length})</summary>
              <div className="admin-disclosure-body" style={{ display: 'grid', gap: '8px' }}>
                {data.gradingHistory.map((h) => {
                  const scoreEntries = Object.entries(h.scores ?? {});
                  return (
                    <div
                      key={h.id}
                      style={{
                        fontSize: '0.82rem',
                        paddingBottom: '8px',
                        borderBottom: '1px dashed var(--border)',
                        display: 'grid',
                        gap: '4px',
                      }}
                    >
                      <div className="admin-actions-inline" style={{ justifyContent: 'space-between' }}>
                        <div>
                          <strong>{h.actor}</strong>{' '}
                          <span className="admin-sub">
                            · {new Date(h.createdAt).toLocaleString('vi-VN')}
                          </span>
                        </div>
                        {h.rubricChanged && (
                          <span className="admin-tag admin-tag-info">Có cập nhật Rubric</span>
                        )}
                      </div>
                      <div>
                        Tổng điểm:{' '}
                        {h.previousTotalPoints !== null ? `${h.previousTotalPoints} → ` : ''}
                        <strong>{h.totalPoints ?? '—'}</strong>
                        {h.reason ? ` · Lý do: ${h.reason}` : ''}
                      </div>
                      {scoreEntries.length > 0 && (
                        <div className="admin-sub">
                          Chi tiết:{' '}
                          {scoreEntries
                            .map(([qId, pts]) => {
                              const prevPts = h.previousScores?.[qId];
                              const num = questionNumberById.get(qId);
                              const label = num !== undefined ? `Câu ${num}` : qId;
                              return prevPts !== undefined && prevPts !== null
                                ? `${label}: ${prevPts} → ${pts}đ`
                                : `${label}: ${pts}đ`;
                            })
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </details>
          )}

          {error && (
            <div
              role="alert"
              className="admin-notice admin-notice-error"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <span>{error}</span>
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={busy}
                onClick={() => void handleReloadLatest()}
              >
                <RefreshCw size={13} aria-hidden="true" /> Tải lại bản mới nhất
              </button>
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
      ) : null}
    </Dialog>
  );
}
