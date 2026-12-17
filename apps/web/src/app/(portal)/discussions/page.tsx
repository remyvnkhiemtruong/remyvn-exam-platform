'use client';

import { Suspense, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  Lock,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { Empty, Failure, PageHeading } from '@/components/common';
import { EnrollmentStatusBanner } from '@/components/enrollment-status-banner';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';
import { formatDateTimeShort } from '@/lib/format';

type DiscussionSummary = {
  id: string;
  title: string;
  status: 'OPEN' | 'ANSWERED' | 'RESOLVED';
  questionId: string | null;
  questionNumber: number | null;
  questionExcerpt: string;
  attemptId: string | null;
  exam: { id: string; title: string; typeCode: string } | null;
  onlineClass: { id: string; title: string; subjectName: string } | null;
  teacher: { id: string; username: string; fullName: string } | null;
  messageCount: number;
  lastMessage: {
    id: string;
    content: string;
    authorName: string;
    authorRole: string;
    createdAt: string;
  } | null;
  lastMessageAt: string;
  createdAt: string;
};

type DiscussionDetail = DiscussionSummary & {
  messages: Array<{
    id: string;
    authorId: string;
    authorName: string;
    authorUsername: string;
    authorRole: 'STUDENT' | 'TEACHER' | 'ADMIN';
    content: string;
    createdAt: string;
  }>;
};

type RecipientsResponse = {
  teachers: Array<{ id: string; fullName: string; isAdmin: boolean }>;
  classes: Array<{ id: string; title: string; subjectName: string; teacherName: string }>;
};

const STATUS_META: Record<
  DiscussionSummary['status'],
  { label: string; badgeClass: string }
> = {
  OPEN: { label: 'Chờ trả lời', badgeClass: 'status-badge-progress' },
  ANSWERED: { label: 'Giáo viên đã trả lời', badgeClass: 'status-badge-done' },
  RESOLVED: { label: 'Đã giải quyết', badgeClass: '' },
};

function DiscussionsContent() {
  const user = useUser();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const threadParam = searchParams.get('thread')?.trim() || null;

  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'ANSWERED' | 'RESOLVED'>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(threadParam);
  const [composerOpen, setComposerOpen] = useState(false);

  // Composer fields
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [onlineClassId, setOnlineClassId] = useState('');

  // Reply state keyed per thread ID so drafts never leak across threads
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const isUnapproved = Boolean(user.data && !isStaff && user.data.accessScope === 'NONE');

  useEffect(() => {
    if (isStaff) router.replace('/admin?tab=discussions');
  }, [isStaff, router]);

  useEffect(() => {
    if (threadParam) setSelectedId(threadParam);
  }, [threadParam]);

  const enabledStudent =
    Boolean(user.data) &&
    !isStaff &&
    !user.data?.mustChangePassword &&
    !user.data?.mustLinkGoogle;

  const recipientsQuery = useQuery({
    queryKey: ['student-discussion-recipients'],
    queryFn: () => api<RecipientsResponse>('/discussions/recipients'),
    enabled: enabledStudent && !isUnapproved,
    staleTime: 60_000,
  });

  const listQuery = useQuery({
    queryKey: ['student-discussions', statusFilter],
    queryFn: () => {
      const qs = statusFilter !== 'ALL' ? `?status=${statusFilter}` : '';
      return api<{ items: DiscussionSummary[] }>(`/discussions${qs}`);
    },
    enabled: enabledStudent,
    refetchInterval: 20_000,
  });

  const items = listQuery.data?.items ?? [];
  const activeId = selectedId ?? items[0]?.id ?? null;

  const detailQuery = useQuery({
    queryKey: ['student-discussion-detail', activeId],
    queryFn: () => api<DiscussionDetail>(`/discussions/${activeId}`),
    enabled: enabledStudent && Boolean(activeId),
    refetchInterval: 20_000,
    retry: false,
  });

  if (isStaff) return null;

  const currentReplyDraft = activeId ? (replyDrafts[activeId] ?? '') : '';

  async function refreshAll(nextSelectedId?: string) {
    if (nextSelectedId) setSelectedId(nextSelectedId);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['student-discussions'] }),
      queryClient.invalidateQueries({ queryKey: ['student-discussion-detail'] }),
    ]);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (title.trim().length < 3) {
      setNotice({ kind: 'error', text: 'Tiêu đề cần tối thiểu 3 ký tự.' });
      return;
    }
    if (!content.trim()) {
      setNotice({ kind: 'error', text: 'Vui lòng nhập nội dung câu hỏi thắc mắc.' });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const created = await api<DiscussionDetail>('/discussions', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          content: content.trim(),
          teacherId: teacherId || null,
          onlineClassId: onlineClassId || null,
        }),
      });
      setTitle('');
      setContent('');
      setTeacherId('');
      setOnlineClassId('');
      setComposerOpen(false);
      setStatusFilter('ALL');
      setNotice({ kind: 'success', text: 'Đã gửi câu hỏi đến giáo viên.' });
      router.replace(`/discussions?thread=${encodeURIComponent(created.id)}`, { scroll: false });
      await refreshAll(created.id);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể gửi câu hỏi.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleReply(e: FormEvent) {
    e.preventDefault();
    if (!activeId) return;
    const text = (replyDrafts[activeId] ?? '').trim();
    if (!text) return;
    const threadId = activeId;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/discussions/${threadId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: text }),
      });
      setReplyDrafts((prev) => {
        const next = { ...prev };
        delete next[threadId];
        return next;
      });
      await refreshAll(threadId);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể gửi tin nhắn.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleStatus(nextStatus: 'OPEN' | 'RESOLVED') {
    if (!activeId) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/discussions/${activeId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice({
        kind: 'success',
        text:
          nextStatus === 'RESOLVED'
            ? 'Đã đánh dấu thắc mắc là đã giải quyết.'
            : 'Đã mở lại cuộc trao đổi.',
      });
      await refreshAll(activeId);
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể cập nhật trạng thái.',
      });
    } finally {
      setBusy(false);
    }
  }

  const detail = detailQuery.data ?? null;
  const typeSlug = (detail?.exam?.typeCode || 'VSAT').toLowerCase();
  const hasContextBox = Boolean(
    detail && (detail.questionNumber !== null || detail.exam || detail.attemptId),
  );

  return (
    <div className="container section">
      <div className="portal-page-bar">
        <PageHeading title="Trao đổi với giáo viên" />
        {user.data && !isUnapproved && (
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => {
              setComposerOpen((v) => !v);
              setNotice(null);
            }}
          >
            {composerOpen ? (
              <>
                <X size={15} aria-hidden="true" /> Đóng
              </>
            ) : (
              <>
                <Plus size={15} aria-hidden="true" /> Đặt câu hỏi
              </>
            )}
          </button>
        )}
      </div>

      {user.data && <EnrollmentStatusBanner user={user.data} />}

      {notice && (
        <div
          role="alert"
          className={
            notice.kind === 'error'
              ? 'discussion-notice discussion-notice-error'
              : 'discussion-notice'
          }
        >
          {notice.text}
        </div>
      )}

      {user.isPending ? (
        <div className="skeleton-list" role="status">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : user.isError ? (
        <Failure
          message="Không thể kiểm tra tài khoản. Vui lòng kiểm tra kết nối mạng và thử lại."
          onRetry={() => void user.refetch()}
        />
      ) : !user.data ? (
        <Empty
          icon={<Lock size={32} aria-hidden="true" />}
          title="Đăng nhập để trao đổi với giáo viên"
          description="Gửi thắc mắc bài học hoặc câu hỏi trong đề luyện tập để nhận giải đáp từ giáo viên."
          action={
            <Link className="button button-primary" href="/login?next=/discussions">
              Đăng nhập ngay
            </Link>
          }
        />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '20px' }}>
          {isUnapproved && (items.length > 0 || Boolean(activeId)) && (
            <p className="detail-mode-note" style={{ margin: 0 }}>
              Tính năng đặt câu hỏi mới sẽ mở sau khi Quản trị viên duyệt yêu cầu tham gia lớp của
              bạn.
            </p>
          )}
          {composerOpen && !isUnapproved && (
            <section
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: '12px',
                padding: '20px',
              }}
            >
              <h2 style={{ margin: '0 0 14px', fontSize: '1.05rem' }}>Gửi câu hỏi mới</h2>
              <form
                onSubmit={(e) => void handleCreate(e)}
                style={{ display: 'grid', gap: '12px' }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '12px',
                  }}
                >
                  <label style={{ display: 'grid', gap: '6px', fontSize: '0.86rem', fontWeight: 600 }}>
                    Giáo viên
                    <select
                      className="portal-input"
                      value={teacherId}
                      onChange={(e) => setTeacherId(e.target.value)}
                    >
                      <option value="">Giáo viên phụ trách (chung)</option>
                      {(recipientsQuery.data?.teachers ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.fullName}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(recipientsQuery.data?.classes.length ?? 0) > 0 && (
                    <label style={{ display: 'grid', gap: '6px', fontSize: '0.86rem', fontWeight: 600 }}>
                      Lớp học (tùy chọn)
                      <select
                        className="portal-input"
                        value={onlineClassId}
                        onChange={(e) => setOnlineClassId(e.target.value)}
                      >
                        <option value="">Không gắn lớp</option>
                        {(recipientsQuery.data?.classes ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title} ({c.subjectName})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <label style={{ display: 'grid', gap: '6px', fontSize: '0.86rem', fontWeight: 600 }}>
                  Tiêu đề *
                  <input
                    className="portal-input"
                    required
                    minLength={3}
                    maxLength={200}
                    placeholder="VD: Thắc mắc cách lập dàn ý nghị luận xã hội..."
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>

                <label style={{ display: 'grid', gap: '6px', fontSize: '0.86rem', fontWeight: 600 }}>
                  Nội dung *
                  <textarea
                    className="portal-input"
                    required
                    rows={4}
                    maxLength={4000}
                    style={{ resize: 'vertical', lineHeight: 1.55 }}
                    placeholder="Trình bày câu hỏi hoặc đoạn kiến thức đang vướng mắc..."
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={busy}
                    onClick={() => setComposerOpen(false)}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    className="button button-primary button-small"
                    disabled={busy}
                  >
                    <Send size={14} aria-hidden="true" />{' '}
                    {busy ? 'Đang gửi...' : 'Gửi giáo viên'}
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* Filter tabs */}
          <div className="portal-tabs" role="tablist" aria-label="Lọc cuộc trao đổi">
            {(
              [
                ['ALL', 'Tất cả'],
                ['OPEN', 'Chờ trả lời'],
                ['ANSWERED', 'Giáo viên đã trả lời'],
                ['RESOLVED', 'Đã giải quyết'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="tab"
                aria-selected={statusFilter === val}
                className="portal-tab"
                onClick={() => {
                  setStatusFilter(val);
                  setSelectedId(null);
                  router.replace('/discussions', { scroll: false });
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {listQuery.isPending ? (
            <div className="skeleton-list" role="status">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </div>
          ) : listQuery.error ? (
            <Failure message={listQuery.error.message} onRetry={() => void listQuery.refetch()} />
          ) : !items.length && !activeId ? (
            <Empty
              icon={<MessageSquare size={32} aria-hidden="true" />}
              title={
                isUnapproved
                  ? 'Tính năng trao đổi mở sau khi được duyệt vào lớp'
                  : 'Chưa có cuộc trao đổi nào'
              }
              description={
                isUnapproved
                  ? 'Bạn sẽ có thể đặt câu hỏi và trao đổi trực tiếp với giáo viên ngay sau khi Quản trị viên duyệt yêu cầu tham gia lớp.'
                  : 'Bấm «Đặt câu hỏi» hoặc dùng nút «Hỏi giáo viên» ngay trên từng câu hỏi khi luyện tập hoặc xem lại bài làm.'
              }
              action={
                isUnapproved ? undefined : (
                  <button
                    type="button"
                    className="button button-primary button-small"
                    onClick={() => setComposerOpen(true)}
                  >
                    <Plus size={15} aria-hidden="true" /> Đặt câu hỏi
                  </button>
                )
              }
            />
          ) : (
            <div className="discussion-split">
              {/* Thread list */}
              <div className="discussion-list">
                {items.length === 0 ? (
                  <div className="portal-table-sub" style={{ padding: '14px' }}>
                    Không có cuộc trao đổi nào ở mục lọc hiện tại.
                  </div>
                ) : (
                  items.map((t) => {
                    const isActive = t.id === activeId;
                    const meta = STATUS_META[t.status];
                    const metaParts = [
                      t.questionNumber !== null ? `Câu ${t.questionNumber}` : '',
                      t.teacher?.fullName ?? '',
                      t.onlineClass?.title ?? '',
                    ].filter(Boolean);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={`discussion-list-item ${isActive ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedId(t.id);
                          router.replace(`/discussions?thread=${encodeURIComponent(t.id)}`, {
                            scroll: false,
                          });
                        }}
                      >
                        <div className="discussion-list-head">
                          <span className={`status-badge ${meta.badgeClass}`}>{meta.label}</span>
                          <span className="portal-table-sub">
                            {formatDateTimeShort(t.lastMessageAt)}
                          </span>
                        </div>
                        <strong className="discussion-list-title">{t.title}</strong>
                        {metaParts.length > 0 && (
                          <div className="discussion-list-meta">{metaParts.join(' · ')}</div>
                        )}
                        {t.lastMessage && (
                          <div className="discussion-list-preview">{t.lastMessage.content}</div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>

              {/* Active conversation */}
              <div className="discussion-detail">
                {detailQuery.isPending ? (
                  <div className="portal-table-sub" style={{ padding: '24px' }}>
                    Đang tải cuộc trao đổi...
                  </div>
                ) : detailQuery.error ? (
                  <div style={{ padding: '16px' }}>
                    <Failure
                      message={detailQuery.error.message}
                      onRetry={() => void detailQuery.refetch()}
                    />
                  </div>
                ) : !detail ? (
                  <div className="portal-table-sub" style={{ padding: '24px' }}>
                    Chọn một cuộc trao đổi để xem chi tiết.
                  </div>
                ) : (
                  <>
                    <div className="discussion-detail-header">
                      <div>
                        <h2 style={{ margin: 0, fontSize: '1.08rem' }}>{detail.title}</h2>
                        <div className="discussion-list-meta" style={{ marginTop: '6px' }}>
                          <span className={`status-badge ${STATUS_META[detail.status].badgeClass}`}>
                            {STATUS_META[detail.status].label}
                          </span>
                          {detail.teacher && <span>Giáo viên: {detail.teacher.fullName}</span>}
                          {detail.onlineClass && <span>· {detail.onlineClass.title}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() =>
                          void handleToggleStatus(
                            detail.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED',
                          )
                        }
                      >
                        {detail.status === 'RESOLVED' ? (
                          <>
                            <RotateCcw size={14} aria-hidden="true" /> Mở lại
                          </>
                        ) : (
                          <>
                            <CheckCircle2 size={14} aria-hidden="true" /> Đã hiểu / Đóng
                          </>
                        )}
                      </button>
                    </div>

                    {hasContextBox && (
                      <div className="discussion-question-box">
                        <div
                          className="discussion-question-label"
                          style={{
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                          }}
                        >
                          <span>
                            {detail.questionNumber !== null
                              ? `Ngữ cảnh câu hỏi · Câu ${detail.questionNumber}`
                              : 'Ngữ cảnh bài thi'}
                            {detail.exam ? ` — ${detail.exam.title}` : ''}
                          </span>
                          <span style={{ display: 'inline-flex', gap: '10px', flexWrap: 'wrap' }}>
                            {detail.attemptId && (
                              <Link
                                href={`/${typeSlug}/results/${detail.attemptId}`}
                                className="text-link"
                                style={{ fontSize: '0.8rem' }}
                              >
                                Xem kết quả bài làm <ExternalLink size={12} aria-hidden="true" />
                              </Link>
                            )}
                            {detail.exam && (
                              <Link
                                href={`/exams/${detail.exam.id}`}
                                className="text-link"
                                style={{ fontSize: '0.8rem' }}
                              >
                                Xem đề thi <ExternalLink size={12} aria-hidden="true" />
                              </Link>
                            )}
                          </span>
                        </div>
                        {detail.questionExcerpt && (
                          <div className="discussion-question-excerpt">
                            <RichContent content={{ text: detail.questionExcerpt }} />
                          </div>
                        )}
                      </div>
                    )}

                    <div className="discussion-messages">
                      {detail.messages.map((m) => {
                        const isStaffAuthor = m.authorRole !== 'STUDENT';
                        const staffRoleLabel =
                          m.authorRole === 'ADMIN' ? 'Quản trị viên' : 'Giáo viên';
                        return (
                          <div
                            key={m.id}
                            className={`discussion-bubble ${isStaffAuthor ? 'teacher' : 'student'}`}
                          >
                            <div className="discussion-bubble-head">
                              <strong>
                                {isStaffAuthor
                                  ? `${m.authorName} · ${staffRoleLabel}`
                                  : 'Bạn'}
                              </strong>
                              <span>{formatDateTimeShort(m.createdAt)}</span>
                            </div>
                            <div className="discussion-bubble-body">{m.content}</div>
                          </div>
                        );
                      })}
                    </div>

                    <form
                      className="discussion-reply-form"
                      onSubmit={(e) => void handleReply(e)}
                    >
                      <textarea
                        className="portal-input"
                        aria-label="Nhập nội dung phản hồi cho giáo viên"
                        rows={3}
                        maxLength={4000}
                        disabled={busy}
                        placeholder="Nhập câu hỏi tiếp theo hoặc phản hồi cho giáo viên..."
                        value={currentReplyDraft}
                        onChange={(e) => {
                          if (!activeId) return;
                          const val = e.target.value;
                          setReplyDrafts((prev) => ({ ...prev, [activeId]: val }));
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="submit"
                          className="button button-primary button-small"
                          disabled={busy || !currentReplyDraft.trim()}
                        >
                          <Send size={14} aria-hidden="true" />{' '}
                          {busy ? 'Đang gửi...' : 'Gửi tin nhắn'}
                        </button>
                      </div>
                    </form>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function DiscussionsPage() {
  return (
    <Suspense
      fallback={
        <div className="container section">
          <div className="skeleton-list" role="status">
            <div className="skeleton-row" />
            <div className="skeleton-row" />
          </div>
        </div>
      }
    >
      <DiscussionsContent />
    </Suspense>
  );
}
