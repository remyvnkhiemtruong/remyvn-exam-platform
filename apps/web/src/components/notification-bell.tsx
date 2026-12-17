'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTimeShort } from '@/lib/format';

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  body: string;
  href: string;
  readAt: string | null;
  createdAt: string;
};

type NotificationListResponse = {
  unreadCount: number;
  items: NotificationItem[];
};

export function NotificationBell({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<NotificationListResponse>('/notifications?limit=20'),
    enabled,
    refetchInterval: 45_000,
    staleTime: 20_000,
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!enabled) return null;

  const unread = query.data?.unreadCount ?? 0;
  const items = query.data?.items ?? [];

  function handleToggle() {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setActionError('');
        void query.refetch();
      }
      return next;
    });
  }

  function handleClickItem(item: NotificationItem) {
    setOpen(false);
    if (!item.readAt) {
      const nowIso = new Date().toISOString();
      client.setQueryData<NotificationListResponse>(['notifications'], (prev) => {
        if (!prev) return prev;
        return {
          unreadCount: Math.max(0, prev.unreadCount - 1),
          items: prev.items.map((n) => (n.id === item.id ? { ...n, readAt: nowIso } : n)),
        };
      });
      void api(`/notifications/${item.id}/read`, { method: 'PATCH', body: '{}' })
        .catch(() => {})
        .finally(() => {
          void client.invalidateQueries({ queryKey: ['notifications'] });
        });
    }
    if (item.href && item.href.startsWith('/') && !item.href.startsWith('//')) {
      router.push(item.href);
    }
  }

  async function handleMarkAllRead() {
    if (markingAll) return;
    setMarkingAll(true);
    setActionError('');
    try {
      await api('/notifications/read-all', { method: 'POST', body: '{}' });
      const nowIso = new Date().toISOString();
      client.setQueryData<NotificationListResponse>(['notifications'], (prev) => {
        if (!prev) return prev;
        return {
          unreadCount: 0,
          items: prev.items.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })),
        };
      });
      void client.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Không thể đánh dấu đã đọc. Vui lòng thử lại.',
      );
    } finally {
      setMarkingAll(false);
    }
  }

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="icon-button notif-trigger"
        aria-label={unread > 0 ? `Thông báo (${unread} chưa đọc)` : 'Thông báo'}
        aria-expanded={open}
        aria-controls="notif-popover"
        aria-haspopup="dialog"
        onClick={handleToggle}
        title="Thông báo"
      >
        <Bell size={18} aria-hidden="true" />
        {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div
          id="notif-popover"
          className="notif-popover"
          role="dialog"
          aria-label="Danh sách thông báo"
        >
          <div className="notif-head">
            <strong>Thông báo</strong>
            {unread > 0 && (
              <button
                type="button"
                className="notif-mark-all"
                disabled={markingAll}
                onClick={() => void handleMarkAllRead()}
              >
                <CheckCheck size={14} aria-hidden="true" />
                {markingAll ? 'Đang xử lý...' : 'Đánh dấu tất cả đã đọc'}
              </button>
            )}
          </div>
          {actionError && (
            <p role="alert" className="notif-action-error">
              {actionError}
            </p>
          )}
          {query.isPending ? (
            <div className="notif-empty" role="status">
              Đang tải thông báo...
            </div>
          ) : query.isError ? (
            <div className="notif-empty notif-error" role="alert">
              <p>Không tải được danh sách thông báo.</p>
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => void query.refetch()}
              >
                <RefreshCw size={14} aria-hidden="true" /> Thử lại
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="notif-empty">Chưa có thông báo mới.</div>
          ) : (
            <ul className="notif-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`notif-item${item.readAt ? '' : ' unread'}`}
                    onClick={() => handleClickItem(item)}
                  >
                    <div className="notif-item-title">{item.title}</div>
                    {item.body && <div className="notif-item-body">{item.body}</div>}
                    <div className="notif-item-time">{formatDateTimeShort(item.createdAt)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
