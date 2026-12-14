import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAttendanceStatus,
  computeMergedDurationSeconds,
  matchMeetParticipantToStudent,
  type ClassStudentCandidate,
} from '../../apps/api/src/google/attendance-utils.ts';

test('computeMergedDurationSeconds merges overlapping multi-device intervals and sums rejoins', () => {
  const base = Date.parse('2026-12-14T12:00:00Z');
  // Student joins on laptop (0-20m) and phone (5-20m) simultaneously -> must be 20m, NOT 35m!
  const overlap = computeMergedDurationSeconds([
    { startMs: base, endMs: base + 20 * 60_000 },
    { startMs: base + 5 * 60_000, endMs: base + 20 * 60_000 },
  ]);
  assert.equal(overlap.durationSeconds, 20 * 60);
  assert.equal(computeAttendanceStatus(overlap.durationSeconds, 30), 'PARTIAL');

  // Student joins 18m, drops out 10m, rejoins 15m -> total 33m -> PRESENT
  const rejoin = computeMergedDurationSeconds([
    { startMs: base, endMs: base + 18 * 60_000 },
    { startMs: base + 28 * 60_000, endMs: base + 43 * 60_000 },
  ]);
  assert.equal(rejoin.durationSeconds, 33 * 60);
  assert.equal(computeAttendanceStatus(rejoin.durationSeconds, 30), 'PRESENT');
});

test('computeAttendanceStatus enforces exact 30-minute threshold', () => {
  assert.equal(computeAttendanceStatus(0, 30), 'ABSENT');
  assert.equal(computeAttendanceStatus(1799, 30), 'PARTIAL');
  assert.equal(computeAttendanceStatus(1800, 30), 'PRESENT');
});

test('matchMeetParticipantToStudent resolves googleUserId, Vietnamese diacritics, reversed tokens, and class prefixes', () => {
  const roster: ClassStudentCandidate[] = [
    {
      id: 'u1',
      username: '12a6.tranphamtuongvy',
      fullName: 'Trần Phạm Tường Vy',
      email: 'trphtuongvy@gmail.com',
      googleMeetUserId: null,
    },
    {
      id: 'u2',
      username: '12c4.nguyenthuyduy',
      fullName: 'Nguyễn Thuý Duy',
      email: 'minki7876@gmail.com',
      googleMeetUserId: 'users/999888777',
    },
  ];

  // Exact permanent googleMeetUserId match even when display name is a nickname
  assert.equal(matchMeetParticipantToStudent('users/999888777', 'Minki Cute', roster)?.id, 'u2');
  // Without diacritics & with class prefix
  assert.equal(matchMeetParticipantToStudent(null, '12A6 - Tran Pham Tuong Vy', roster)?.id, 'u1');
  // Reversed name order (Google Western First/Last swap)
  assert.equal(matchMeetParticipantToStudent(null, 'Vy Trần Phạm Tường', roster)?.id, 'u1');
  // Email local-part display name
  assert.equal(matchMeetParticipantToStudent(null, 'trphtuongvy', roster)?.id, 'u1');
  // Unknown nickname returns null for manual linking
  assert.equal(matchMeetParticipantToStudent('users/111222', 'Bé Bo 2009', roster), null);
});
