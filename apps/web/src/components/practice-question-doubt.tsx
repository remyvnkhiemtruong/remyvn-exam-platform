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
}: {
  attemptId: string;
  questionId: string;
  questionNumber: number;
  existingThread?: PracticeQuestionThread | null;
  onSent: (thread: PracticeQuestionThread) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentNotice, setSentNotice] = useState('');

  const messages = existingThread?.messages ?? [];
  const hasAnswer = existingThread?.status === 'ANSWERED';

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
    <div className="practice-doubt-wrap">
      <button
        type="button"
        className={`practice-doubt-toggle ${messages.length > 0 ? 'has-messages' : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          setSentNotice('');
          setError('');
        }}
      >
        <MessageSquare size={14} aria-hidden="true" />
        <span>
          {messages.length > 0
            ? `Thắc mắc Câu ${questionNumber} (${messages.length})`
            : `Hỏi giáo viên về Câu ${questionNumber}`}
        </span>
        {hasAnswer && <span className="practice-doubt-badge">GV đã trả lời</span>}
        {open ? (
          <ChevronUp size={14} aria-hidden="true" />
        ) : (
          <ChevronDown size={14} aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="practice-doubt-panel">
          {messages.length > 0 && (
            <div className="practice-doubt-history">
              {messages.map((m) => {
                const isTeacher = m.authorRole !== 'STUDENT';
                return (
                  <div
                    key={m.id}
                    className={`practice-doubt-msg ${isTeacher ? 'from-teacher' : 'from-student'}`}
                  >
                    <div className="practice-doubt-msg-head">
                      <strong>
                        {m.authorName} {isTeacher ? '(Giáo viên)' : '(Bạn)'}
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
                    <div className="practice-doubt-msg-body">{m.content}</div>
                  </div>
                );
              })}
            </div>
          )}

          <form className="practice-doubt-form" onSubmit={(e) => void handleSubmit(e)}>
            <label htmlFor={`doubt-input-${questionId}`} className="practice-doubt-label">
              Nhập thắc mắc về Câu {questionNumber} (tự động đính kèm nội dung câu hỏi cho giáo viên):
            </label>
            <textarea
              id={`doubt-input-${questionId}`}
              className="practice-doubt-textarea"
              rows={2}
              maxLength={4000}
              disabled={busy}
              placeholder={`Ví dụ: Thầy/Cô giải thích giúp em vì sao đáp án Câu ${questionNumber} lại như vậy ạ?`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            {error && (
              <div role="alert" className="practice-doubt-error">
                {error}
              </div>
            )}
            {sentNotice && (
              <div role="status" className="practice-doubt-success">
                {sentNotice}
              </div>
            )}
            <div className="practice-doubt-actions">
              <Link
                href={existingThread ? `/discussions?thread=${existingThread.id}` : '/discussions'}
                target="_blank"
                rel="noopener noreferrer"
                className="practice-doubt-link"
              >
                Mở mục Trao đổi <ExternalLink size={12} aria-hidden="true" />
              </Link>
              <button
                type="submit"
                className="practice-doubt-send"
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
