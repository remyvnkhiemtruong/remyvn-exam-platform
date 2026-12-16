'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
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
  const wrapRef = useRef<HTMLDivElement | null>(null);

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
      if (e.key === 'Escape') setOpen(false);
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

  async function handleClickItem(item: NotificationItem) {
    setOpen(false);
    if (!item.readAt) {
      await api(`/notifications/${item.id}/read`, { method: 'PATCH', body: '{}' }).catch(() => {});
      void client.invalidateQueries({ queryKey: ['notifications'] });
    }
    if (item.href && item.href.startsWith('/') && !item.href.startsWith('//')) {
      router.push(item.href);
    }
  }

  async function handleMarkAllRead() {
    await api('/notifications/read-all', { method: 'POST', body: '{}' }).catch(() => {});
    void client.invalidateQueries({ queryKey: ['notifications'] });
  }

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-button notif-trigger"
        aria-label={unread > 0 ? `Thông báo (${unread} chưa đọc)` : 'Thông báo'}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Thông báo"
      >
        <Bell size={18} aria-hidden="true" />
        {unread > 0 && <span className="notif-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {open && (
        <div className="notif-popover" role="region" aria-label="Danh sách thông báo">
          <div className="notif-head">
            <strong>Thông báo</strong>
            {unread > 0 && (
              <button type="button" className="notif-mark-all" onClick={() => void handleMarkAllRead()}>
                <CheckCheck size={14} aria-hidden="true" /> Đánh dấu đã đọc
              </button>
            )}
          </div>
          {items.length === 0 ? (
            <div className="notif-empty">Chưa có thông báo mới.</div>
          ) : (
            <ul className="notif-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`notif-item${item.readAt ? '' : ' unread'}`}
                    onClick={() => void handleClickItem(item)}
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
