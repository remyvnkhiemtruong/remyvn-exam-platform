import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_EVENT_LABELS,
  formatAuditEventLabel,
  formatAuditMetadataSummary,
  formatAuditResourceLabel,
  WATERMARK_RESOURCE_LABELS,
} from '../../packages/exam-config/src/index.ts';

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectTsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('Vietnamese audit log localization coverage', () => {
  it('maps 100% of backend AuditLog event codes in apps/api/src to Vietnamese labels', () => {
    const apiSrcDir = path.resolve(process.cwd(), 'apps/api/src');
    const files = collectTsFiles(apiSrcDir);
    const eventRegex = /\bevent:\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g;
    const discovered = new Set<string>();

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      for (const match of content.matchAll(eventRegex)) {
        if (match[1]) discovered.add(match[1]);
      }
    }

    // Also include dynamically constructed events (CLIENT_* and ternary/helper events)
    for (const dyn of [
      'CLIENT_TAB_HIDDEN',
      'CLIENT_OFFLINE',
      'CLIENT_RECONNECTED',
      'CLIENT_FULLSCREEN_EXIT',
      'CLIENT_MULTI_TAB_DETECTED',
      'CLIENT_HIDDEN',
      'CLIENT_BLUR',
      'CLIENT_ONLINE',
      'ADMIN_ENROLLMENT_APPROVED',
      'ADMIN_ENROLLMENT_REJECTED',
      'SESSION_TAKEOVER_CONFIRMED',
      'ATTEMPT_SUBMITTED',
      'ATTEMPT_EXPIRED',
      'ADMIN_GOOGLE_DRIVE_PUBLIC_SHARE_BLOCKED',
      'ADMIN_GOOGLE_DRIVE_RECORDING_SYNCED',
      'DEVICE_LOST_REPORTED',
      'DEVICE_REVOKED',
      'ADMIN_AUDIO_UPLOADED',
      'STUDENT_SPEAKING_AUDIO_UPLOADED',
      'SELF_REGISTER_TEMP',
      'ADMIN_QUESTION_CREATED',
      'ACCOUNT_PROVISIONED',
      'ADMIN_TEACHERS_GOOGLE_EMAIL_WIPED',
      'ADMIN_RESET_ALL_STUDENT_GOOGLE_LINKS',
      'ADMIN_BULK_RESET_ALL_STUDENTS',
    ]) {
      discovered.add(dyn);
    }

    const missing = Array.from(discovered).filter((code) => !AUDIT_EVENT_LABELS[code]);
    expect(missing).toEqual([]);
  });

  it('has unique non-empty Vietnamese labels and never leaks raw UPPER_SNAKE_CASE for unknown events', () => {
    const seenLabels = new Map<string, string>();
    for (const [code, label] of Object.entries(AUDIT_EVENT_LABELS)) {
      expect(label.trim().length).toBeGreaterThan(2);
      expect(label).not.toMatch(/^[A-Z0-9_]+$/);
      expect(seenLabels.get(label)).toBeUndefined();
      seenLabels.set(label, code);
    }

    for (const unknown of [
      'CLIENT_SOME_FUTURE_EVENT',
      'ADMIN_GOOGLE_FUTURE_SYNC',
      'ADMIN_CUSTOM_ACTION',
      'SECURITY_NEW_CHECK',
      'DEVICE_NEW_SIGNAL',
      'COMPLETELY_UNKNOWN_CODE',
    ]) {
      const label = formatAuditEventLabel(unknown);
      expect(label).not.toBe(unknown);
      expect(label).not.toMatch(/^[A-Z0-9_]+$/);
    }
  });

  it('formats literal resource IDs, watermark resource types, and metadata summaries in Vietnamese', () => {
    expect(formatAuditResourceLabel('default')).toBe('Cấu hình hệ thống mặc định');
    expect(formatAuditResourceLabel('security-policy')).toBe('Chính sách bảo mật');
    expect(formatAuditResourceLabel('security-retention')).toBe('Dọn dữ liệu bảo mật');
    expect(formatAuditResourceLabel(null)).toBe('—');

    expect(WATERMARK_RESOURCE_LABELS.EXAM_ATTEMPT).toBe('Lượt làm bài thi');
    expect(WATERMARK_RESOURCE_LABELS.ONLINE_CLASS_SESSION).toBe('Buổi học trực tuyến');

    expect(
      formatAuditMetadataSummary('ADMIN_GOOGLE_MEET_SYNCED', {
        invitedCount: 20,
        newlyInvitedCount: 1,
        removedCount: 0,
        skippedNoChange: false,
        automated: true,
      }),
    ).toBe('Mời mới 1 email · Tổng 20 thành viên · Tự động');

    expect(
      formatAuditMetadataSummary('ADMIN_GOOGLE_MEET_SYNCED', {
        invitedCount: 19,
        skippedNoChange: true,
      }),
    ).toBe('Không thay đổi (19 thành viên)');
  });
});
