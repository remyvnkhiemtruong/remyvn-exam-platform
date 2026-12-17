'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';
import { RichContent } from '@/exam-clients/vsat/versions/2027/renderers/rich-content';

type AdminDiscussionSummary = {
  id: string;
  title: string;
  status: 'OPEN' | 'ANSWERED' | 'RESOLVED';
  questionId: string | null;
  questionNumber: number | null;
  questionExcerpt: string;
  attemptId: string | null;
  exam: { id: string; title: string; typeCode: string } | null;
  onlineClass: { id: string; title: string; subjectName: string } | null;
  student: {
    id: string;
    username: string;
    fullName: string;
    className: string;
    grade: number | null;
  };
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

type AdminDiscussionDetail = AdminDiscussionSummary & {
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

type AdminDiscussionListResponse = {
  stats: {
    totalCount: number;
    openCount: number;
    answeredCount: number;
    resolvedCount: number;
  };
  items: AdminDiscussionSummary[];
};

const STATUS_META: Record<
  AdminDiscussionSummary['status'],
  { label: string; tagClass: string }
> = {
  OPEN: { label: 'Chờ trả lời', tagClass: 'admin-tag-danger' },
  ANSWERED: { label: 'Đã trả lời', tagClass: 'admin-tag-success' },
  RESOLVED: { label: 'Đã giải quyết', tagClass: 'admin-tag-muted' },
};

function authorRoleLabel(role: 'STUDENT' | 'TEACHER' | 'ADMIN'): string {
  if (role === 'ADMIN') return 'Quản trị viên';
  if (role === 'TEACHER') return 'Giáo viên';
  return 'Học sinh';
}

export function DiscussionsPanel() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'OPEN' | 'ANSWERED' | 'RESOLVED'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'PRACTICE' | 'GENERAL'>('ALL');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const listQuery = useQuery({
    queryKey: ['admin-discussions', statusFilter, sourceFilter, debouncedSearch],
    queryFn: () => {
      const sp = new URLSearchParams();
      if (statusFilter !== 'ALL') sp.set('status', statusFilter);
      if (sourceFilter !== 'ALL') sp.set('source', sourceFilter);
      if (debouncedSearch) sp.set('q', debouncedSearch);
      const qs = sp.toString();
      return api<AdminDiscussionListResponse>(`/admin/discussions${qs ? `?${qs}` : ''}`);
    },
    refetchInterval: 20_000,
  });

  const items = listQuery.data?.items ?? [];
  const stats = listQuery.data?.stats ?? {
    totalCount: 0,
    openCount: 0,
    answeredCount: 0,
    resolvedCount: 0,
  };
  const activeId =
    selectedId && items.some((t) => t.id === selectedId) ? selectedId : (items[0]?.id ?? null);
  const replyDraft = activeId ? (replyDrafts[activeId] ?? '') : '';

  useEffect(() => {
    setNotice(null);
  }, [activeId]);

  const detailQuery = useQuery({
    queryKey: ['admin-discussion-detail', activeId],
    queryFn: () => api<AdminDiscussionDetail>(`/admin/discussions/${activeId}`),
    enabled: Boolean(activeId),
    refetchInterval: 20_000,
  });

  async function refreshAll() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['admin-discussions'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-discussion-detail'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-discussions-badge'] }),
    ]);
  }

  async function handleReply(e: FormEvent) {
    e.preventDefault();
    if (!activeId || !replyDraft.trim()) return;
    setBusy(true);
    setNotice(null);
    const targetId = activeId;
    try {
      await api(`/admin/discussions/${targetId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content: replyDraft.trim() }),
      });
      setReplyDrafts((prev) => ({ ...prev, [targetId]: '' }));
      setNotice({ kind: 'success', text: 'Đã gửi phản hồi cho học sinh.' });
      await refreshAll();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Gửi phản hồi thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleChangeStatus(status: 'OPEN' | 'ANSWERED' | 'RESOLVED') {
    if (!activeId) return;
    setBusy(true);
    setNotice(null);
    try {
      await api(`/admin/discussions/${activeId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice({
        kind: 'success',
        text:
          status === 'RESOLVED'
            ? 'Đã đánh dấu cuộc trao đổi là đã giải quyết.'
            : 'Đã cập nhật trạng thái cuộc trao đổi.',
      });
      await refreshAll();
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Cập nhật trạng thái thất bại.',
      });
    } finally {
      setBusy(false);
    }
  }

  const detail = detailQuery.data ?? null;

  return (
    <div className="admin-section">
      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`admin-notice ${notice.kind === 'success' ? 'admin-notice-success' : 'admin-notice-error'}`}
        >
          {notice.text}
        </div>
      )}

      {/* Filter tabs & search */}
      <div className="admin-subtabs" role="tablist" aria-label="Lọc trạng thái trao đổi">
        {(
          [
            ['ALL', `Tất cả (${stats.totalCount})`],
            ['OPEN', `Chờ trả lời (${stats.openCount})`],
            ['ANSWERED', `Đã trả lời (${stats.answeredCount})`],
            ['RESOLVED', `Đã giải quyết (${stats.resolvedCount})`],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            role="tab"
            aria-selected={statusFilter === val}
            className="admin-subtab"
            onClick={() => setStatusFilter(val)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="admin-toolbar" style={{ marginBottom: 0 }}>
        <div style={{ position: 'relative', flex: '1 1 220px', maxWidth: '300px' }}>
          <Search
            size={14}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '10px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--muted)',
            }}
          />
          <input
            className="admin-input"
            aria-label="Tìm kiếm câu hỏi trao đổi"
            style={{ paddingLeft: '30px' }}
            placeholder="Tìm học sinh, câu hỏi..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="admin-select"
          aria-label="Lọc nguồn thắc mắc"
          style={{ width: 'auto' }}
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value as 'ALL' | 'PRACTICE' | 'GENERAL')}
        >
          <option value="ALL">Mọi nguồn</option>
          <option value="PRACTICE">Từ luyện tập</option>
          <option value="GENERAL">Trao đổi chung</option>
        </select>
        <button
          type="button"
          className="icon-button"
          title="Làm mới"
          aria-label="Làm mới danh sách trao đổi"
          onClick={() => void refreshAll()}
        >
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Split inbox */}
      {listQuery.isPending ? (
        <section className="admin-card">
          <p className="admin-sub">Đang tải danh sách câu hỏi từ học sinh...</p>
        </section>
      ) : listQuery.error ? (
        <div role="alert" className="admin-notice admin-notice-error">
          {listQuery.error.message}{' '}
          <button
            type="button"
            className="button button-secondary button-small"
            style={{ marginLeft: '8px' }}
            onClick={() => void listQuery.refetch()}
          >
            Thử lại
          </button>
        </div>
      ) : !items.length ? (
        <section className="admin-card" style={{ textAlign: 'center', padding: '40px 20px' }}>
          <MessageSquare
            size={30}
            aria-hidden="true"
            style={{ color: 'var(--muted)', marginBottom: '8px' }}
          />
          <h3 style={{ margin: '0 0 6px' }}>Chưa có thắc mắc nào phù hợp</h3>
          <p className="admin-sub" style={{ margin: 0 }}>
            Câu hỏi từ mục Trao đổi với giáo viên hoặc từ chế độ Luyện tập của học sinh sẽ hiển thị
            tại đây.
          </p>
        </section>
      ) : (
        <div className="discussion-split">
          <div className="discussion-list">
            {items.map((t) => {
              const isActive = t.id === activeId;
              const meta = STATUS_META[t.status];
              const subParts = [
                `${t.student.fullName}${t.student.className ? ` (${t.student.className})` : ''}`,
                t.questionNumber !== null ? `Câu ${t.questionNumber}` : '',
              ].filter(Boolean);
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`discussion-list-item ${isActive ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedId(t.id);
                    setNotice(null);
                  }}
                >
                  <div className="discussion-list-head">
                    <span className={`admin-tag ${meta.tagClass}`}>{meta.label}</span>
                    <span className="admin-sub">{formatDateTimeShort(t.lastMessageAt)}</span>
                  </div>
                  <strong className="discussion-list-title">{t.title}</strong>
                  <div className="discussion-list-meta">{subParts.join(' · ')}</div>
                  {t.lastMessage && (
                    <div className="discussion-list-preview">{t.lastMessage.content}</div>
                  )}
                </button>
              );
            })}
          </div>

          <div className="discussion-detail">
            {detailQuery.error ? (
              <div style={{ padding: '20px' }}>
                <div role="alert" className="admin-notice admin-notice-error">
                  {detailQuery.error instanceof Error
                    ? detailQuery.error.message
                    : 'Không tải được chi tiết trao đổi.'}{' '}
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    style={{ marginLeft: '8px' }}
                    onClick={() => void detailQuery.refetch()}
                  >
                    Thử lại
                  </button>
                </div>
              </div>
            ) : detailQuery.isPending ? (
              <div className="admin-sub" style={{ padding: '24px' }}>
                Đang tải chi tiết trao đổi...
              </div>
            ) : !detail ? (
              <div className="admin-sub" style={{ padding: '24px' }}>
                Chọn một cuộc trao đổi để xem chi tiết.
              </div>
            ) : (
              <>
                <div className="discussion-detail-header">
                  <div>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{detail.title}</h2>
                    <div className="discussion-list-meta" style={{ marginTop: '6px' }}>
                      <span className={`admin-tag ${STATUS_META[detail.status].tagClass}`}>
                        {STATUS_META[detail.status].label}
                      </span>
                      <span>
                        {detail.student.fullName} ({detail.student.username})
                        {detail.student.className ? ` · ${detail.student.className}` : ''}
                      </span>
                      {detail.onlineClass && <span>· {detail.onlineClass.title}</span>}
                    </div>
                  </div>
                  <div className="admin-actions-inline">
                    {detail.status !== 'RESOLVED' ? (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => void handleChangeStatus('RESOLVED')}
                      >
                        <CheckCircle2 size={14} aria-hidden="true" /> Đã giải quyết
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => void handleChangeStatus('OPEN')}
                      >
                        <RotateCcw size={14} aria-hidden="true" /> Mở lại
                      </button>
                    )}
                  </div>
                </div>

                {(detail.questionNumber !== null || detail.exam) && (
                  <div className="discussion-question-box">
                    <div
                      className="discussion-question-label"
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '6px',
                      }}
                    >
                      <span>
                        {detail.questionNumber !== null
                          ? `Câu hỏi học sinh thắc mắc khi luyện tập · Câu ${detail.questionNumber}`
                          : 'Đề thi liên quan'}
                        {detail.exam ? ` — ${detail.exam.title}` : ''}
                      </span>
                      {detail.exam && (
                        <Link
                          href={`/exams/${detail.exam.id}`}
                          className="button button-secondary button-small"
                          style={{ textDecoration: 'none' }}
                        >
                          <ExternalLink size={12} aria-hidden="true" /> Xem đề thi
                        </Link>
                      )}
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
                    const isStaff = m.authorRole !== 'STUDENT';
                    return (
                      <div
                        key={m.id}
                        className={`discussion-bubble ${isStaff ? 'teacher' : 'student'}`}
                      >
                        <div className="discussion-bubble-head">
                          <strong>
                            {m.authorName} · {authorRoleLabel(m.authorRole)}
                          </strong>
                          <span>{formatDateTimeShort(m.createdAt)}</span>
                        </div>
                        <div className="discussion-bubble-body">{m.content}</div>
                      </div>
                    );
                  })}
                </div>

                <form className="discussion-reply-form" onSubmit={(e) => void handleReply(e)}>
                  <textarea
                    className="admin-input"
                    aria-label="Nhập nội dung phản hồi học sinh"
                    rows={3}
                    maxLength={4000}
                    disabled={busy}
                    placeholder="Nhập câu trả lời, giải thích chi tiết cho học sinh..."
                    value={replyDraft}
                    onChange={(e) => {
                      if (!activeId) return;
                      const next = e.target.value;
                      setReplyDrafts((prev) => ({ ...prev, [activeId]: next }));
                    }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="submit"
                      className="button button-primary button-small"
                      disabled={busy || !replyDraft.trim()}
                    >
                      <Send size={14} aria-hidden="true" />{' '}
                      {busy ? 'Đang gửi...' : 'Gửi phản hồi'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
