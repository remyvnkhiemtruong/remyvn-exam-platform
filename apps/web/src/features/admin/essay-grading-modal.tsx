'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, X } from 'lucide-react';
import { api } from '@/lib/api';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';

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
  }>;
};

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const detailQuery = useQuery({
    queryKey: ['admin-attempt-grade', attemptId],
    queryFn: () => api<GradingDetail>(`/admin/attempts/${attemptId}`),
    enabled: Boolean(attemptId),
  });

  useEffect(() => {
    if (!detailQuery.data) return;
    const init: Record<string, string> = {};
    const initComments: Record<string, string> = {};
    for (const q of detailQuery.data.essayQuestions) {
      init[q.questionId] = q.currentPoints !== null ? String(q.currentPoints) : '';
      initComments[q.questionId] = q.currentComment ?? '';
    }
    setDrafts(init);
    setComments(initComments);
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

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!detailQuery.data) return;
    const scores: Record<string, number> = {};
    const trimmedComments: Record<string, string> = {};
    for (const q of detailQuery.data.essayQuestions) {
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
      trimmedComments[q.questionId] = (comments[q.questionId] ?? '').trim();
    }

    setBusy(true);
    setError('');
    try {
      await api(`/admin/attempts/${attemptId}/grade`, {
        method: 'PATCH',
        body: JSON.stringify({ scores, comments: trimmedComments }),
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
      <div className="portal-modal-card" onClick={(e) => e.stopPropagation()}>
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
          <form onSubmit={(e) => void handleSave(e)} style={{ display: 'grid', gap: '12px' }}>
            {detailQuery.data.essayQuestions.map((q) => (
              <div key={q.questionId} className="admin-essay-item">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '10px 12px',
                    marginBottom: '8px',
                  }}
                >
                  <strong>
                    Câu {q.number} <span className="admin-sub">(tối đa {q.maxPoints} điểm)</span>
                  </strong>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                    }}
                  >
                    Điểm:
                    <input
                      className="admin-input"
                      type="number"
                      step="0.01"
                      min={0}
                      max={q.maxPoints}
                      required
                      style={{ width: '92px' }}
                      value={drafts[q.questionId] ?? ''}
                      onChange={(e) =>
                        setDrafts((prev) => ({ ...prev, [q.questionId]: e.target.value }))
                      }
                    />
                  </label>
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
                <label
                  style={{
                    display: 'grid',
                    gap: '5px',
                    marginTop: '10px',
                    fontSize: '0.83rem',
                    fontWeight: 600,
                    color: 'var(--muted)',
                  }}
                >
                  Nhận xét (tùy chọn)
                  <textarea
                    className="admin-input"
                    rows={2}
                    maxLength={4000}
                    style={{ resize: 'vertical', fontWeight: 400, lineHeight: 1.5 }}
                    placeholder="Nhận xét về bố cục, lập luận, diễn đạt..."
                    value={comments[q.questionId] ?? ''}
                    onChange={(e) =>
                      setComments((prev) => ({ ...prev, [q.questionId]: e.target.value }))
                    }
                  />
                </label>
              </div>
            ))}

            {error && (
              <div role="alert" className="admin-notice admin-notice-error">
                {error}
              </div>
            )}

            <div className="admin-actions-inline" style={{ justifyContent: 'flex-end', marginTop: '4px' }}>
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
