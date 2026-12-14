'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';

export type RowMenuAction =
  | {
      kind?: 'action';
      label: string;
      icon?: ReactNode;
      onClick?: () => void;
      href?: string;
      external?: boolean;
      danger?: boolean;
      disabled?: boolean;
      hidden?: boolean;
      dividerBefore?: boolean;
    }
  | {
      kind: 'divider';
      hidden?: boolean;
    };

export function RowActionMenu({
  label = 'Thêm',
  ariaLabel,
  items,
  disabled = false,
}: {
  label?: string;
  ariaLabel?: string;
  items: RowMenuAction[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const visibleItems = items.filter((item) => !item.hidden);
  // Expand dividerBefore and strip leading/trailing/consecutive dividers
  const cleaned: RowMenuAction[] = [];
  for (const item of visibleItems) {
    if (item.kind !== 'divider' && item.dividerBefore && cleaned.length > 0) {
      if (cleaned[cleaned.length - 1]?.kind !== 'divider') {
        cleaned.push({ kind: 'divider' });
      }
    }
    if (item.kind === 'divider') {
      if (cleaned.length === 0 || cleaned[cleaned.length - 1]?.kind === 'divider') continue;
    }
    cleaned.push(item);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1]?.kind === 'divider') {
    cleaned.pop();
  }

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current?.contains(target) ||
        btnRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  if (cleaned.length === 0) return null;

  function toggleMenu() {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const menuWidth = 210;
    const estHeight = cleaned.length * 36 + 16;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow < estHeight && rect.top > estHeight
        ? Math.max(8, rect.top - estHeight - 4)
        : Math.min(window.innerHeight - 48, rect.bottom + 4);
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.right - menuWidth));
    setCoords({ top, left });
    setOpen(true);
  }

  return (
    <div className="admin-row-menu">
      <button
        ref={btnRef}
        type="button"
        className="button button-secondary button-small"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={ariaLabel ?? label}
        title={ariaLabel ?? label}
        disabled={disabled}
        onClick={toggleMenu}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </button>
      {open && coords && (
        <div
          ref={menuRef}
          role="menu"
          className="admin-menu-popover"
          style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
        >
          {cleaned.map((item, idx) => {
            if (item.kind === 'divider') {
              return <div key={`sep-${idx}`} className="admin-menu-sep" role="separator" />;
            }
            if (item.href) {
              return (
                <a
                  key={item.label}
                  role="menuitem"
                  href={item.href}
                  target={item.external ? '_blank' : undefined}
                  rel={item.external ? 'noopener noreferrer' : undefined}
                  className={`admin-menu-item ${item.danger ? 'admin-menu-item-danger' : ''}`}
                  onClick={() => setOpen(false)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </a>
              );
            }
            return (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={disabled || item.disabled}
                className={`admin-menu-item ${item.danger ? 'admin-menu-item-danger' : ''}`}
                onClick={() => {
                  setOpen(false);
                  item.onClick?.();
                }}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
