'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { MessageSquare, Send, ExternalLink, ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '@/lib/api';

export type PracticeQuestionThread = {
  id: string;
  questionId: string | null;
  questionNumber: number | null;
  status: 'OPEN' | 'ANSWERED' | 'RESOLVED';
  messages: Array<{
    id: string;
    authorName: string;
    authorRole: 'STUDENT' | 'TEACHER' | 'ADMIN';
    content: string;
    createdAt: string;
  }>;
};

export function PracticeQuestionDoubt({
  attemptId,
  questionId,
  questionNumber,
  existingThread,
  onSent,
  variant = 'room',
}: {
  attemptId: string;
  questionId: string;
  questionNumber: number;
  existingThread?: PracticeQuestionThread | null;
  onSent: (thread: PracticeQuestionThread) => void;
  variant?: 'room' | 'review';
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentNotice, setSentNotice] = useState('');

  const messages = existingThread?.messages ?? [];
  const hasAnswer = existingThread?.status === 'ANSWERED';
  const isReview = variant === 'review';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const clean = draft.trim();
    if (!clean) {
      setError('Vui lòng nhập nội dung thắc mắc.');
      return;
    }
    setBusy(true);
    setError('');
    setSentNotice('');
    try {
      const saved = await api<PracticeQuestionThread>('/discussions', {
        method: 'POST',
        body: JSON.stringify({
          attemptId,
          questionId,
          content: clean,
        }),
      });
      setDraft('');
      setSentNotice('Đã gửi câu hỏi đến giáo viên.');
      onSent(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể gửi câu hỏi thắc mắc.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="practice-doubt-wrap"
      style={
        isReview
          ? {
              marginTop: '14px',
              paddingTop: '12px',
              borderTop: '1px dashed var(--border)',
            }
          : undefined
      }
    >
      <button
        type="button"
        className={`practice-doubt-toggle ${messages.length > 0 ? 'has-messages' : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setSentNotice('');
          setError('');
        }}
        style={
          isReview
            ? {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                border: `1px solid ${messages.length > 0 ? 'var(--primary)' : 'var(--border)'}`,
                borderRadius: '7px',
                background: messages.length > 0 ? 'var(--soft-blue)' : 'var(--surface-muted)',
                color: messages.length > 0 ? 'var(--primary)' : 'var(--text)',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
              }
            : undefined
        }
      >
        <MessageSquare size={14} aria-hidden="true" />
        <span>
          {messages.length > 0
            ? `Thắc mắc Câu ${questionNumber} (${messages.length})`
            : `Hỏi giáo viên về Câu ${questionNumber}`}
        </span>
        {hasAnswer && (
          <span
            className="practice-doubt-badge"
            style={
              isReview
                ? {
                    padding: '1px 7px',
                    borderRadius: '999px',
                    background: 'var(--portal-success-bg)',
                    color: 'var(--portal-success)',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                  }
                : undefined
            }
          >
            Giáo viên đã trả lời
          </span>
        )}
        {open ? (
          <ChevronUp size={14} aria-hidden="true" />
        ) : (
          <ChevronDown size={14} aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          className="practice-doubt-panel"
          style={
            isReview
              ? {
                  marginTop: '10px',
                  padding: '12px 14px',
                  border: '1px solid var(--border)',
                  borderRadius: '8px',
                  background: 'var(--surface-muted)',
                  display: 'grid',
                  gap: '10px',
                }
              : undefined
          }
        >
          {messages.length > 0 && (
            <div
              className="practice-doubt-history"
              style={
                isReview
                  ? { display: 'grid', gap: '8px', maxHeight: '220px', overflowY: 'auto' }
                  : undefined
              }
            >
              {messages.map((m) => {
                const isStaffMsg = m.authorRole !== 'STUDENT';
                const roleLabel =
                  m.authorRole === 'ADMIN'
                    ? 'Quản trị viên'
                    : m.authorRole === 'TEACHER'
                      ? 'Giáo viên'
                      : 'Bạn';
                return (
                  <div
                    key={m.id}
                    className={`practice-doubt-msg ${isStaffMsg ? 'from-teacher' : 'from-student'}`}
                    style={
                      isReview
                        ? {
                            padding: '8px 10px',
                            borderRadius: '7px',
                            border: '1px solid var(--border)',
                            background: isStaffMsg ? 'var(--soft-blue)' : 'var(--surface)',
                            fontSize: '0.84rem',
                          }
                        : undefined
                    }
                  >
                    <div
                      className="practice-doubt-msg-head"
                      style={
                        isReview
                          ? {
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: '8px',
                              fontSize: '0.75rem',
                              color: 'var(--muted)',
                              marginBottom: '4px',
                            }
                          : undefined
                      }
                    >
                      <strong style={isReview ? { color: 'var(--text)' } : undefined}>
                        {isStaffMsg ? `${roleLabel}: ${m.authorName}` : `${m.authorName} (Bạn)`}
                      </strong>
                      <span>
                        {new Date(m.createdAt).toLocaleString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          day: '2-digit',
                          month: '2-digit',
                        })}
                      </span>
                    </div>
                    <div
                      className="practice-doubt-msg-body"
                      style={
                        isReview
                          ? {
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              color: 'var(--text)',
                              lineHeight: 1.5,
                            }
                          : undefined
                      }
                    >
                      {m.content}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <form
            className="practice-doubt-form"
            style={isReview ? { display: 'grid', gap: '8px' } : undefined}
            onSubmit={(e) => void handleSubmit(e)}
          >
            <label
              htmlFor={`doubt-input-${questionId}`}
              className="practice-doubt-label"
              style={
                isReview
                  ? { fontSize: '0.82rem', fontWeight: 600, color: 'var(--text)' }
                  : undefined
              }
            >
              Nhập thắc mắc về Câu {questionNumber} (tự động đính kèm nội dung câu hỏi cho giáo viên):
            </label>
            <textarea
              id={`doubt-input-${questionId}`}
              className={isReview ? 'portal-input' : 'practice-doubt-textarea'}
              rows={2}
              maxLength={4000}
              disabled={busy}
              placeholder={`Ví dụ: Thầy/Cô giải thích giúp em vì sao đáp án Câu ${questionNumber} lại như vậy ạ?`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            {error && (
              <div
                role="alert"
                className="practice-doubt-error"
                style={isReview ? { fontSize: '0.82rem', color: 'var(--portal-error)' } : undefined}
              >
                {error}
              </div>
            )}
            {sentNotice && (
              <div
                role="status"
                className="practice-doubt-success"
                style={
                  isReview
                    ? { fontSize: '0.82rem', color: 'var(--portal-success)', fontWeight: 600 }
                    : undefined
                }
              >
                {sentNotice}
              </div>
            )}
            <div
              className="practice-doubt-actions"
              style={
                isReview
                  ? {
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                    }
                  : undefined
              }
            >
              <Link
                href={existingThread ? `/discussions?thread=${existingThread.id}` : '/discussions'}
                target="_blank"
                rel="noopener noreferrer"
                className="practice-doubt-link"
                style={
                  isReview
                    ? {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '0.8rem',
                        color: 'var(--primary)',
                        fontWeight: 600,
                      }
                    : undefined
                }
              >
                Mở mục Trao đổi <ExternalLink size={12} aria-hidden="true" />
              </Link>
              <button
                type="submit"
                className={isReview ? 'button button-primary button-small' : 'practice-doubt-send'}
                disabled={busy || !draft.trim()}
              >
                <Send size={13} aria-hidden="true" /> {busy ? 'Đang gửi...' : 'Gửi giáo viên'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
