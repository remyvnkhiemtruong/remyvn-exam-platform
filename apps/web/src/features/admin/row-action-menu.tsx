'use client';

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

  useLayoutEffect(() => {
    if (!open || !menuRef.current || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const menuRect = menuRef.current.getBoundingClientRect();
    const menuHeight = menuRect.height;
    const menuWidth = menuRect.width || 210;
    const spaceBelow = window.innerHeight - rect.bottom;
    const rawTop =
      spaceBelow < menuHeight + 8 && rect.top > menuHeight + 8
        ? rect.top - menuHeight - 4
        : rect.bottom + 4;
    const maxTop = Math.max(8, window.innerHeight - menuHeight - 8);
    const clampedTop = Math.max(8, Math.min(maxTop, rawTop));
    const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
    const clampedLeft = Math.max(8, Math.min(maxLeft, rect.right - menuWidth));
    setCoords((prev) =>
      prev && Math.abs(prev.top - clampedTop) < 1 && Math.abs(prev.left - clampedLeft) < 1
        ? prev
        : { top: clampedTop, left: clampedLeft },
    );
  }, [open, cleaned.length]);

  useEffect(() => {
    if (!open) return;

    // Focus first enabled menuitem when opened
    const rafId = requestAnimationFrame(() => {
      const firstFocusable = menuRef.current?.querySelector<HTMLElement>(
        '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])',
      );
      firstFocusable?.focus();
    });

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || btnRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        btnRef.current?.focus();
        return;
      }
      if (e.key === 'Tab') {
        setOpen(false);
        return;
      }
      if (
        e.key === 'ArrowDown' ||
        e.key === 'ArrowUp' ||
        e.key === 'Home' ||
        e.key === 'End'
      ) {
        const focusables = Array.from(
          menuRef.current?.querySelectorAll<HTMLElement>(
            '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])',
          ) ?? [],
        );
        if (!focusables.length) return;
        e.preventDefault();
        const currentIdx = focusables.indexOf(document.activeElement as HTMLElement);
        if (e.key === 'Home') {
          focusables[0]?.focus();
        } else if (e.key === 'End') {
          focusables[focusables.length - 1]?.focus();
        } else if (e.key === 'ArrowDown') {
          focusables[(currentIdx + 1 + focusables.length) % focusables.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          focusables[currentIdx <= 0 ? focusables.length - 1 : currentIdx - 1]?.focus();
        }
      }
    };

    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onResize = () => setOpen(false);

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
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
    const estHeight = Math.min(window.innerHeight - 16, cleaned.length * 36 + 16);
    const spaceBelow = window.innerHeight - rect.bottom;
    const rawTop =
      spaceBelow < estHeight && rect.top > estHeight
        ? rect.top - estHeight - 4
        : rect.bottom + 4;
    const top = Math.max(8, Math.min(Math.max(8, window.innerHeight - estHeight - 8), rawTop));
    const left = Math.max(8, Math.min(Math.max(8, window.innerWidth - menuWidth - 8), rect.right - menuWidth));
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
              const isDisabled = disabled || item.disabled;
              return (
                <a
                  key={item.label}
                  role="menuitem"
                  href={isDisabled ? undefined : item.href}
                  aria-disabled={isDisabled || undefined}
                  tabIndex={isDisabled ? -1 : 0}
                  target={item.external ? '_blank' : undefined}
                  rel={item.external ? 'noopener noreferrer' : undefined}
                  className={`admin-menu-item ${item.danger ? 'admin-menu-item-danger' : ''}`}
                  onClick={(e) => {
                    if (isDisabled) {
                      e.preventDefault();
                      return;
                    }
                    setOpen(false);
                  }}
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
