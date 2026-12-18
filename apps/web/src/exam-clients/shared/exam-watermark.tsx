'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';

export type WatermarkCorner = 'top-left' | 'top-right' | 'bottom-right' | 'bottom-left';

export interface WatermarkInsets {
  top?: number | string;
  bottom?: number | string;
  left?: number | string;
  right?: number | string;
}

export interface ExamWatermarkProps {
  /** Feature flag controlling whether the watermark overlay is rendered. */
  enabled?: boolean;
  /** Short pseudonymous trace code issued by the server (8–10 chars, never PII). */
  traceCode?: string | null;
  /** Safe margins to stay clear of fixed headers, footers, and sidebars. */
  insets?: WatermarkInsets;
  /** Interval in ms between subtle corner shifts (default: 50_000ms). */
  shiftIntervalMs?: number;
  /** CSS positioning mode (default: 'fixed'). */
  positioning?: 'fixed' | 'absolute';
}

const CORNERS: readonly WatermarkCorner[] = [
  'top-right',
  'bottom-right',
  'bottom-left',
  'top-left',
];

const DEFAULT_SHIFT_INTERVAL_MS = 50_000;
const VN_PHONE_LIKE_RE = /^(?:\+?84|0)\d{8,10}$/;
const SAFE_TRACE_CODE_RE = /^[A-Z0-9][A-Z0-9-]{4,10}[A-Z0-9]$/;

/**
 * Defense-in-depth sanitizer for server-issued watermark trace codes.
 * Accepts only short pseudonymous tokens (6–12 chars, alphanumeric/hyphen)
 * and rejects email addresses, phone numbers, whitespace, or long strings.
 */
export function sanitizeWatermarkTraceCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('@') || /\s/.test(trimmed)) return null;
  if (VN_PHONE_LIKE_RE.test(trimmed)) return null;
  const normalized = trimmed.toUpperCase();
  if (!SAFE_TRACE_CODE_RE.test(normalized)) return null;
  return normalized;
}

function hashTraceSeed(code: string): number {
  let hash = 0;
  for (let i = 0; i < code.length; i++) {
    hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function toCssLength(value: number | string | undefined, fallbackPx: number): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}px`;
  if (typeof value === 'string' && value.trim()) return value.trim();
  return `${fallbackPx}px`;
}

export function getWatermarkCorner(slotIndex: number): WatermarkCorner {
  const idx = ((slotIndex % CORNERS.length) + CORNERS.length) % CORNERS.length;
  return CORNERS[idx]!;
}

export function getWatermarkCornerStyle(
  slotIndex: number,
  insets?: WatermarkInsets,
  positioning: 'fixed' | 'absolute' = 'fixed',
): CSSProperties {
  const corner = getWatermarkCorner(slotIndex);
  const top = toCssLength(insets?.top, 84);
  const bottom = toCssLength(insets?.bottom, 64);
  const left = toCssLength(insets?.left, 14);
  const right = toCssLength(insets?.right, 14);

  const base: CSSProperties = {
    position: positioning,
    zIndex: 25,
    pointerEvents: 'none',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    opacity: 0.16,
    color: '#334155',
    fontSize: '11px',
    lineHeight: 1,
    fontWeight: 600,
    letterSpacing: '0.12em',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    whiteSpace: 'nowrap',
    padding: '2px 4px',
  };

  if (corner === 'top-left') return { ...base, top, left };
  if (corner === 'top-right') return { ...base, top, right };
  if (corner === 'bottom-left') return { ...base, bottom, left };
  return { ...base, bottom, right };
}

/**
 * Lightweight, unobtrusive exam-room watermark overlay.
 * - Behind `enabled` feature flag (renders null when disabled or traceCode is invalid).
 * - Uses only a short pseudonymous trace code (8–10 chars, zero PII).
 * - Stays in muted corner/edge margins with `pointer-events: none` and `aria-hidden="true"`,
 *   never obscuring exam text, math formulas, or altering layout geometry.
 */
export function ExamWatermark({
  enabled = false,
  traceCode,
  insets,
  shiftIntervalMs = DEFAULT_SHIFT_INTERVAL_MS,
  positioning = 'fixed',
}: ExamWatermarkProps) {
  const safeCode = useMemo(() => sanitizeWatermarkTraceCode(traceCode), [traceCode]);
  const initialSlot = useMemo(
    () => (safeCode ? hashTraceSeed(safeCode) % CORNERS.length : 0),
    [safeCode],
  );
  const [step, setStep] = useState(0);

  useEffect(() => {
    setStep(0);
    if (!enabled || !safeCode) return;
    const intervalMs = Math.max(15_000, shiftIntervalMs);
    const id = setInterval(() => {
      setStep((prev) => (prev + 1) % CORNERS.length);
    }, intervalMs);
    return () => clearInterval(id);
  }, [enabled, safeCode, shiftIntervalMs]);

  if (!enabled || !safeCode) {
    return null;
  }

  const slotIndex = (initialSlot + step) % CORNERS.length;
  const style = getWatermarkCornerStyle(slotIndex, insets, positioning);

  return (
    <div
      aria-hidden="true"
      role="presentation"
      data-testid="exam-watermark"
      data-watermark-corner={getWatermarkCorner(slotIndex)}
      style={style}
    >
      {safeCode}
    </div>
  );
}
