import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAttendanceStatus,
  computeEffectiveSessionStatus,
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

test('matchMeetParticipantToStudent prioritizes verified email over Google nickname, plus subset-token matching', () => {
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
    {
      id: 'u3',
      username: '12a2.nguyendangtrinh',
      fullName: 'Nguyễn Đăng Trình',
      email: 'trinhdmxpl123@gmail.com',
      googleMeetUserId: null,
    },
    {
      id: 'u4',
      username: '12a2.nguyenngongocduyen',
      fullName: 'Nguyễn Ngô Ngọc Duyên',
      email: 'ngocduyend32@gmail.com',
      googleMeetUserId: null,
    },
    {
      id: 't1',
      username: 'gv.lenguyenthebao',
      fullName: 'ThS. Lê Nguyễn Thế Bảo',
      email: 'baole.infor@gmail.com, lngtbao.c3vovankiet@camau.edu.vn',
      googleMeetUserId: null,
    },
    {
      id: 'u5',
      username: '12a1.lebaotram',
      fullName: 'Lê Bảo Trâm',
      email: 'lebaotram@gmail.com',
      googleMeetUserId: null,
    },
  ];

  // 1. Primary: verified email matches even when Google display name is a totally unrelated nickname!
  assert.equal(
    matchMeetParticipantToStudent('users/555666', 'Mèo Con 2009', roster, ['trinhdmxpl123@gmail.com'])?.id,
    'u3',
  );
  // Multi-email teacher match via secondary email ignoring display name
  assert.equal(
    matchMeetParticipantToStudent('users/777888', 'Host GV', roster, ['lngtbao.c3vovankiet@camau.edu.vn'])?.id,
    't1',
  );
  // 2. Exact permanent googleMeetUserId match even when display name is a nickname
  assert.equal(matchMeetParticipantToStudent('users/999888777', 'Minki Cute', roster)?.id, 'u2');
  // 3. Without diacritics, with class prefix, or without academic honorific ("ThS.")
  assert.equal(matchMeetParticipantToStudent(null, '12A6 - Tran Pham Tuong Vy', roster)?.id, 'u1');
  assert.equal(matchMeetParticipantToStudent(null, 'Lê Nguyễn Thế Bảo', roster)?.id, 't1');
  // 4. Reversed name order (Google Western First/Last swap)
  assert.equal(matchMeetParticipantToStudent(null, 'Vy Trần Phạm Tường', roster)?.id, 'u1');
  // 5. Unambiguous 2-token subset (e.g., Google drops middle name: "Trình Nguyễn", "Duyen Ngoc")
  assert.equal(matchMeetParticipantToStudent(null, 'Trình Nguyễn', roster)?.id, 'u3');
  assert.equal(matchMeetParticipantToStudent(null, 'Duyen Ngoc', roster)?.id, 'u4');
  // Ambiguous 2-token subset ("Lê Bảo" matches both teacher "ThS. Lê Nguyễn Thế Bảo" and student "Lê Bảo Trâm") -> returns null!
  assert.equal(matchMeetParticipantToStudent(null, 'Lê Bảo', roster), null);
  // 6. Email local-part display name
  assert.equal(matchMeetParticipantToStudent(null, 'trphtuongvy', roster)?.id, 'u1');
  // 7. Unknown nickname without resolved email returns null for manual linking
  assert.equal(matchMeetParticipantToStudent('users/111222', 'Bé Bo 2009', roster), null);
});

test('computeEffectiveSessionStatus ends session ONLY when BOTH scheduled time ended AND teacher left Meet', () => {
  const startsAt = new Date('2026-12-14T12:30:00Z'); // 19:30 VN
  const endsAt = new Date('2026-12-14T14:00:00Z'); // 21:00 VN
  const meetUrl = 'https://meet.google.com/abc-defg-hij';

  // Before startsAt - 10m -> UPCOMING
  assert.deepEqual(
    computeEffectiveSessionStatus({ startsAt, endsAt, meetUrl, teacherInMeet: false }, Date.parse('2026-12-14T12:15:00Z')),
    { status: 'UPCOMING', isOvertime: false },
  );

  // Within scheduled hours, even if teacher hasn't joined or left early -> LIVE (NOT ended yet!)
  assert.deepEqual(
    computeEffectiveSessionStatus(
      { startsAt, endsAt, meetUrl, teacherInMeet: false, meetCheckedAt: new Date('2026-12-14T13:50:00Z') },
      Date.parse('2026-12-14T13:51:00Z'),
    ),
    { status: 'LIVE', isOvertime: false },
  );

  // Past scheduled endsAt (+45m), teacher STILL in Google Meet -> LIVE (isOvertime: true)!
  assert.deepEqual(
    computeEffectiveSessionStatus(
      {
        startsAt,
        endsAt,
        meetUrl,
        googleEventId: 'evt-1',
        teacherInMeet: true,
        actualEndedAt: null,
        meetCheckedAt: new Date('2026-12-14T14:44:30Z'),
      },
      Date.parse('2026-12-14T14:45:00Z'),
    ),
    { status: 'LIVE', isOvertime: true },
  );

  // Past scheduled endsAt (+1m), awaiting first post-endsAt Meet check -> LIVE grace (no flicker)
  assert.deepEqual(
    computeEffectiveSessionStatus(
      {
        startsAt,
        endsAt,
        meetUrl,
        googleEventId: 'evt-1',
        teacherInMeet: false,
        actualEndedAt: null,
        meetCheckedAt: new Date('2026-12-14T13:59:30Z'),
      },
      Date.parse('2026-12-14T14:01:00Z'),
    ),
    { status: 'LIVE', isOvertime: true },
  );

  // Past scheduled endsAt AND teacher confirmed left (actualEndedAt set) -> ENDED!
  assert.deepEqual(
    computeEffectiveSessionStatus(
      {
        startsAt,
        endsAt,
        meetUrl,
        googleEventId: 'evt-1',
        teacherInMeet: false,
        actualEndedAt: new Date('2026-12-14T14:48:00Z'),
        meetCheckedAt: new Date('2026-12-14T14:48:00Z'),
      },
      Date.parse('2026-12-14T14:48:30Z'),
    ),
    { status: 'ENDED', isOvertime: false },
  );

  // Past scheduled endsAt AND post-end check confirmed teacher not in Meet -> ENDED!
  assert.deepEqual(
    computeEffectiveSessionStatus(
      {
        startsAt,
        endsAt,
        meetUrl,
        googleEventId: 'evt-1',
        teacherInMeet: false,
        actualEndedAt: null,
        meetCheckedAt: new Date('2026-12-14T14:00:30Z'),
      },
      Date.parse('2026-12-14T14:01:00Z'),
    ),
    { status: 'ENDED', isOvertime: false },
  );

  // Fail-safe: if monitor stopped refreshing >15m ago during overtime -> ENDED (never stuck forever)
  assert.deepEqual(
    computeEffectiveSessionStatus(
      {
        startsAt,
        endsAt,
        meetUrl,
        googleEventId: 'evt-1',
        teacherInMeet: true,
        actualEndedAt: null,
        meetCheckedAt: new Date('2026-12-14T14:10:00Z'),
      },
      Date.parse('2026-12-14T14:30:00Z'),
    ),
    { status: 'ENDED', isOvertime: false },
  );

  // Non-Meet session ends strictly at endsAt
  assert.deepEqual(
    computeEffectiveSessionStatus(
      { startsAt, endsAt, meetUrl: 'https://zoom.us/j/123', teacherInMeet: false },
      Date.parse('2026-12-14T14:00:10Z'),
    ),
    { status: 'ENDED', isOvertime: false },
  );
});
