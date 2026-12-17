'use client';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

export type DialogSize = 'md' | 'lg' | 'xl' | 'video';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  room = false,
  size,
  preventDismiss = false,
  className,
  hideHeader = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  room?: boolean;
  size?: DialogSize;
  preventDismiss?: boolean;
  className?: string;
  hideHeader?: boolean;
}) {
  const contentClasses = [
    room ? 'room-dialog' : 'portal-shell',
    'dialog-content',
    size ? `dialog-size-${size}` : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          className={contentClasses}
          {...(description ? {} : { 'aria-describedby': undefined })}
          {...(preventDismiss
            ? {
                onEscapeKeyDown: (e) => e.preventDefault(),
                onPointerDownOutside: (e) => e.preventDefault(),
                onInteractOutside: (e) => e.preventDefault(),
              }
            : {})}
        >
          {hideHeader ? (
            <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          ) : (
            <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
          )}
          {description &&
            (hideHeader ? (
              <DialogPrimitive.Description className="sr-only">
                {description}
              </DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description>{description}</DialogPrimitive.Description>
            ))}
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
