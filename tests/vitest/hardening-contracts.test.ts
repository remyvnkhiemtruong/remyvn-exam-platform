import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  computeEffectiveSessionStatus,
  matchMeetParticipantDetailed,
  matchMeetParticipantToStudent,
  type ClassStudentCandidate,
} from '../../apps/api/src/google/attendance-utils';
import { ContestService } from '../../apps/api/src/contests/contest.service';
import { DiscussionService } from '../../apps/api/src/discussions/discussion.service';
import type { DbService } from '../../apps/api/src/common/db.service';
import type { NotificationService } from '../../apps/api/src/notifications/notification.service';
import { buildSectionedPaper } from '../../apps/api/prisma/sectioned-papers';
import { initialPhase, selectedPaper, stepPhase } from '../../packages/exam-core/src/sections';
import { sectionTotals } from '../../packages/exam-core/src/index';
import {
  AUDIT_EVENT_LABELS,
  LIFECYCLE_STATUS_LABELS,
  examBlueprints,
  getExamBlueprint,
  getExamType,
  getScoringRuleForExam,
  getSubjectMatrixPreset,
  hsaSubjects,
  hscaSubjects,
  qdaSubjects,
  thptChoiceScoring,
  thptSubjects,
} from '../../packages/exam-config/src/index';
import {
  formatDateTimeShort,
  formatSessionRange,
  formatTimeOnly,
  isAlwaysOpenIso,
} from '../../apps/web/src/lib/format';
import type { Paper, SectionPhase } from '../../packages/types/src/index';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ForbiddenException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

describe('Attendance hardening contracts (attendance-utils.ts)', () => {
  const roster: ClassStudentCandidate[] = [
    {
      id: 'stu-1',
      username: '12a1.nguyenvanan',
      fullName: 'Nguyễn Văn An',
      email: 'nguyenvanan@gmail.com',
      googleMeetUserId: null,
    },
    {
      id: 'stu-2',
      username: '12a1.tranthibinh',
      fullName: 'Trần Thị Bình',
      email: 'tranthibinh@gmail.com',
      googleMeetUserId: 'users/bound-2',
    },
  ];

  it('returns null when a verified email disagrees with the roster (no display-name fallback)', () => {
    expect(
      matchMeetParticipantDetailed(null, 'Nguyễn Văn An', roster, ['imposter@gmail.com']),
    ).toBeNull();
    expect(
      matchMeetParticipantToStudent(null, 'Nguyễn Văn An', roster, ['imposter@gmail.com']),
    ).toBeNull();

    // Confirmed email match still succeeds regardless of nickname
    const verified = matchMeetParticipantDetailed(null, 'Nickname Khác', roster, [
      'nguyenvanan@gmail.com',
    ]);
    expect(verified).toEqual({ candidate: roster[0], source: 'EMAIL' });
  });

  it('rejects display-name spoofing when allowDisplayNameFallback is false', () => {
    expect(
      matchMeetParticipantDetailed(null, 'Nguyễn Văn An', roster, [], {
        allowDisplayNameFallback: false,
      }),
    ).toBeNull();
    expect(
      matchMeetParticipantToStudent(null, 'Nguyễn Văn An', roster, [], {
        allowDisplayNameFallback: false,
      }),
    ).toBeNull();

    // Permanent Google Meet ID binding still matches even with display-name fallback disabled
    expect(
      matchMeetParticipantDetailed('users/bound-2', 'Any Nickname', roster, [], {
        allowDisplayNameFallback: false,
      }),
    ).toEqual({ candidate: roster[1], source: 'GOOGLE_MEET_ID' });

    // Default behavior still permits display-name fallback when no verified email is present
    expect(matchMeetParticipantDetailed(null, 'Nguyễn Văn An', roster, [])).toEqual({
      candidate: roster[0],
      source: 'DISPLAY_NAME',
    });
  });

  it('keeps session ENDED when endedManually is true even if teacherInMeet is true', () => {
    const startsAt = new Date('2026-12-17T12:00:00Z');
    const endsAt = new Date('2026-12-17T13:30:00Z');
    const meetUrl = 'https://meet.google.com/abc-defg-hij';

    // During scheduled class window
    expect(
      computeEffectiveSessionStatus(
        {
          startsAt,
          endsAt,
          meetUrl,
          googleEventId: 'evt-manual-1',
          teacherInMeet: true,
          endedManually: true,
          meetCheckedAt: new Date('2026-12-17T12:20:00Z'),
        },
        Date.parse('2026-12-17T12:25:00Z'),
      ),
    ).toEqual({ status: 'ENDED', isOvertime: false });

    // During overtime while teacherInMeet is still true
    expect(
      computeEffectiveSessionStatus(
        {
          startsAt,
          endsAt,
          meetUrl,
          googleEventId: 'evt-manual-1',
          teacherInMeet: true,
          endedManually: true,
          meetCheckedAt: new Date('2026-12-17T13:45:00Z'),
        },
        Date.parse('2026-12-17T13:46:00Z'),
      ),
    ).toEqual({ status: 'ENDED', isOvertime: false });
  });
});

describe('Sectioned phase hardDeadlineMs fallback branch contract', () => {
  for (const code of ['HSA', 'QDA'] as const) {
    const { paper } = buildSectionedPaper(code);
    const rules = paper.sectioned!;

    it(`${code}: initialPhase hitting hardDeadlineMs always resolves a valid branch (150 questions)`, () => {
      const deadline = Date.parse('2026-12-17T10:00:00Z');
      const pDefault = initialPhase(rules, deadline + 1000, deadline);
      expect(pDefault.stage).toBe('DONE');
      expect(pDefault.branch).toBe(rules.branches[0]!.id);
      expect(selectedPaper(paper, pDefault).questions).toHaveLength(150);

      const customBranch = rules.branches[1]!.id;
      const pCustom = initialPhase(rules, deadline, deadline, customBranch);
      expect(pCustom.stage).toBe('DONE');
      expect(pCustom.branch).toBe(customBranch);
      expect(selectedPaper(paper, pCustom).questions).toHaveLength(150);
    });

    it(`${code}: stepPhase hitting hardDeadlineMs never drops branch to null`, () => {
      const deadline = Date.parse('2026-12-17T10:00:00Z');
      const unchosenPhase: SectionPhase = {
        section: code === 'QDA' ? 1 : 2,
        stage: code === 'QDA' ? 'CHOICE' : 'ANSWER',
        branch: null,
        deadline: new Date(deadline + 60_000).toISOString(),
      };
      const doneDefault = stepPhase(rules, unchosenPhase, deadline, undefined, deadline);
      expect(doneDefault.stage).toBe('DONE');
      expect(doneDefault.branch).toBe(rules.branches[0]!.id);
      expect(selectedPaper(paper, doneDefault).questions).toHaveLength(150);

      const customBranch = rules.branches[rules.branches.length - 1]!.id;
      const doneFallback = stepPhase(
        rules,
        unchosenPhase,
        deadline + 5000,
        undefined,
        deadline,
        customBranch,
      );
      expect(doneFallback.stage).toBe('DONE');
      expect(doneFallback.branch).toBe(customBranch);
      expect(selectedPaper(paper, doneFallback).questions).toHaveLength(150);

      // Existing branch choice is preserved when hitting hardDeadlineMs
      const chosenBranch = rules.branches[1]!.id;
      const chosenPhase: SectionPhase = { ...unchosenPhase, branch: chosenBranch };
      const donePreserved = stepPhase(rules, chosenPhase, deadline, undefined, deadline);
      expect(donePreserved.branch).toBe(chosenBranch);
    });
  }
});

describe('sectionTotals binary floating-point rounding precision', () => {
  it('rounds 1.005 cleanly to 1.01 and avoids IEEE-754 accumulation drift', () => {
    const paper: Paper = {
      sections: [
        { id: 1, title: 'Phần 1', instruction: '', maxPoints: 1.005 },
        { id: 2, title: 'Phần 2', instruction: '', maxPoints: 3 },
      ],
      passages: [],
      questions: [],
    };
    const totals = sectionTotals(
      {
        questions: [
          {
            questionId: 'q1',
            section: 1,
            points: 0.5,
            maxPoints: 0.5,
            answered: true,
            correct: true,
          },
          {
            questionId: 'q2',
            section: 1,
            points: 0.505,
            maxPoints: 0.505,
            answered: true,
            correct: true,
          },
          {
            questionId: 'q3',
            section: 2,
            points: 0.1,
            maxPoints: 1,
            answered: true,
            correct: false,
          },
          {
            questionId: 'q4',
            section: 2,
            points: 0.2,
            maxPoints: 1,
            answered: true,
            correct: false,
          },
          {
            questionId: 'q5',
            section: 2,
            points: null,
            maxPoints: 1,
            answered: true,
            correct: null,
          },
        ],
      },
      paper,
    );

    expect(totals[0]).toEqual({
      id: 1,
      points: 1.01,
      maxPoints: 1.01,
      pendingManual: false,
    });
    expect(totals[1]).toEqual({
      id: 2,
      points: 0.3,
      maxPoints: 3,
      pendingManual: true,
    });
  });
});

describe('Exam configuration & blueprint contracts (exam-config)', () => {
  it('defines thpt-lich-su and thpt-dia-li subjects and matrix presets accurately', () => {
    const lichSu = thptSubjects.find((s) => s.slug === 'thpt-lich-su');
    const diaLi = thptSubjects.find((s) => s.slug === 'thpt-dia-li');
    expect(lichSu).toMatchObject({
      slug: 'thpt-lich-su',
      minutes: 50,
      questionCount: 28,
      maxPoints: 10,
    });
    expect(diaLi).toMatchObject({
      slug: 'thpt-dia-li',
      minutes: 50,
      questionCount: 28,
      maxPoints: 10,
    });

    const lsPreset = getSubjectMatrixPreset('THPT', 'thpt-lich-su');
    expect(lsPreset.minutes).toBe(50);
    expect(lsPreset.maxPoints).toBe(10);
    expect(lsPreset.rules.reduce((sum, r) => sum + r.count, 0)).toBe(28);
    expect(lsPreset.rules.reduce((sum, r) => sum + r.count * r.pointsPerQuestion, 0)).toBe(10);

    const dlPreset = getSubjectMatrixPreset('THPT', 'thpt-dia-li');
    expect(dlPreset.minutes).toBe(50);
    expect(dlPreset.maxPoints).toBe(10);
    expect(dlPreset.rules.reduce((sum, r) => sum + r.count, 0)).toBe(28);
    expect(dlPreset.rules.reduce((sum, r) => sum + r.count * r.pointsPerQuestion, 0)).toBe(10);
  });

  it('defines hsca-tieng-anh as 180 minutes and 60 questions across config and preset', () => {
    const hscaEn = hscaSubjects.find((s) => s.slug === 'hsca-tieng-anh');
    expect(hscaEn).toMatchObject({
      slug: 'hsca-tieng-anh',
      minutes: 180,
      questionCount: 60,
      maxPoints: 10,
    });

    const preset = getSubjectMatrixPreset('HSCA', 'hsca-tieng-anh');
    expect(preset.minutes).toBe(180);
    expect(preset.maxPoints).toBe(10);
    expect(preset.rules.reduce((sum, r) => sum + r.count, 0)).toBe(60);
    expect(
      Math.round(preset.rules.reduce((sum, r) => sum + r.count * r.pointsPerQuestion, 0) * 100) /
        100,
    ).toBe(10);
  });

  it('registers HSA and QDA subjects, VACT 120-question blueprint, and thptChoiceScoring essay points', () => {
    expect(getExamType('HSA')?.subjects).toEqual(hsaSubjects);
    expect(getExamType('QDA')?.subjects).toEqual(qdaSubjects);
    expect(hsaSubjects[0]).toMatchObject({
      slug: 'hsa-tong-hop',
      minutes: 195,
      questionCount: 150,
      maxPoints: 150,
    });
    expect(qdaSubjects[0]).toMatchObject({
      slug: 'qda-tong-hop',
      minutes: 195,
      questionCount: 150,
      maxPoints: 150,
    });

    const vact = getExamBlueprint('VACT');
    expect(vact).toBe(examBlueprints.VACT);
    expect(vact?.totalQuestions).toBe(120);
    expect(vact?.totalMinutes).toBe(150);
    expect(vact?.maxRawPoints).toBe(1200);
    expect(vact?.sections.reduce((sum, s) => sum + s.questionCount, 0)).toBe(120);
    expect(vact?.sections.reduce((sum, s) => sum + s.maxPoints, 0)).toBe(1200);

    expect(thptChoiceScoring.essay).toBe(5);
    expect(getScoringRuleForExam('THPT', 'thpt-ngu-van').essay).toBe(5);
  });
});

describe('Web date/time formatting contracts (Asia/Ho_Chi_Minh)', () => {
  it('detects always-open ISO sentinel timestamps accurately', () => {
    expect(isAlwaysOpenIso('2099-12-31T16:59:00Z')).toBe(true);
    expect(isAlwaysOpenIso('2090-01-01T00:00:00Z')).toBe(true);
    expect(isAlwaysOpenIso('2026-12-17T14:00:00Z')).toBe(false);
    expect(isAlwaysOpenIso('2089-12-31T23:59:59Z')).toBe(false);
    expect(isAlwaysOpenIso(null)).toBe(false);
    expect(isAlwaysOpenIso(undefined)).toBe(false);
    expect(isAlwaysOpenIso('invalid-date')).toBe(false);
  });

  it('formats dates and session ranges deterministically in Asia/Ho_Chi_Minh (UTC+7)', () => {
    expect(formatTimeOnly('2026-12-17T14:00:00Z')).toBe('21:00');
    // 17:30 UTC == 00:30 next calendar day in Asia/Ho_Chi_Minh
    expect(formatDateTimeShort('2026-12-17T17:30:00Z')).toBe('00:30 · 18/12/2026');
    // Same VN calendar day
    expect(formatSessionRange('2026-12-17T17:30:00Z', '2026-12-17T19:00:00Z')).toBe(
      '00:30 – 02:00 · 18/12/2026',
    );
    // Crosses VN midnight (23:30 17/12 -> 00:30 18/12)
    expect(formatSessionRange('2026-12-17T16:30:00Z', '2026-12-17T17:30:00Z')).toBe(
      '23:30 17/12/2026 – 00:30 18/12/2026',
    );
    // Always-open range
    expect(formatSessionRange('2026-12-17T14:00:00Z', '2099-12-31T16:59:00Z')).toBe('Mở tự do');
    // Invalid inputs
    expect(formatTimeOnly('bad')).toBe('—');
    expect(formatDateTimeShort('bad')).toBe('—');
    expect(formatSessionRange('bad', '2026-12-17T14:00:00Z')).toBe('—');
  });
});

describe('Audit event & lifecycle status label contracts (exam-config)', () => {
  it('defines labels for all 5 CLIENT_* telemetry events and all core audit event strings', () => {
    const clientEvents = [
      'CLIENT_HIDDEN',
      'CLIENT_BLUR',
      'CLIENT_FULLSCREEN_EXIT',
      'CLIENT_OFFLINE',
      'CLIENT_ONLINE',
    ] as const;

    const coreAuditEvents = [
      'LOGIN',
      'LOGOUT',
      'LOGIN_FAILED',
      'PASSWORD_CHANGED',
      'ACCOUNT_PROVISIONED',
      'SELF_REGISTER_ROSTER',
      'TEMP_PASSWORD_ISSUED',
      'USER_GOOGLE_LINKED',
      'ADMIN_USER_GOOGLE_UNLINKED',
      'ATTEMPT_STARTED',
      'ATTEMPT_SUBMITTED',
      'ATTEMPT_EXPIRED',
      'SECTION_ADVANCED',
      'SECTION_AUTO_ADVANCED',
      'ACCESS_CODE_FAILED',
      'ADMIN_ATTEMPT_GRADED',
      'ADMIN_ATTEMPTS_EXPORTED',
      'ADMIN_USER_CREATED',
      'ADMIN_USER_UPDATED',
      'ADMIN_BULK_EXAM_ACCESS',
      'ADMIN_EXAM_UPDATED',
      'ADMIN_EXAM_ACCESS_UPDATED',
      'ADMIN_EXAM_IMPORTED',
      'ADMIN_EXAM_GENERATED',
      'ADMIN_EXAM_CLONED',
      'ADMIN_EXAM_EXPORTED',
      'ADMIN_EXAM_LIFECYCLE_CHANGED',
      'ADMIN_EXAM_TYPE_UPDATED',
      'ADMIN_BANK_SYNCED_FROM_EXAMS',
      'ADMIN_BANK_BULK_IMPORT',
      'ADMIN_QUESTION_UPDATED',
      'ADMIN_QUESTION_CLONED',
      'ADMIN_QUESTION_RESTORED',
      'ADMIN_QUESTION_DELETED',
      'ADMIN_IMAGE_UPLOADED',
      'ADMIN_AUDIO_UPLOADED',
      'STUDENT_SPEAKING_AUDIO_UPLOADED',
      'ADMIN_CONTEST_CREATED',
      'ADMIN_CONTEST_UPDATED',
      'ADMIN_CONTEST_DELETED',
      'ADMIN_ONLINE_CLASS_CREATED',
      'ADMIN_ONLINE_CLASS_UPDATED',
      'ADMIN_ONLINE_CLASS_DELETED',
      'ADMIN_ONLINE_CLASS_SESSION_CREATED',
      'ADMIN_ONLINE_CLASS_SESSION_UPDATED',
      'ADMIN_ONLINE_CLASS_SESSION_DELETED',
      'ADMIN_ONLINE_CLASS_CONTEST_ASSIGNED',
      'ADMIN_ONLINE_CLASS_CONTEST_UNASSIGNED',
      'ADMIN_ONLINE_CLASS_MEMBERS_ADDED',
      'ADMIN_ONLINE_CLASS_MEMBER_REMOVED',
      'ADMIN_ONLINE_CLASS_ATTENDANCE_UPDATED',
      'ADMIN_ONLINE_CLASS_ATTENDANCE_LINKED',
      'AUTO_SESSION_ENDED_AFTER_TEACHER_LEFT',
      'ADMIN_GOOGLE_CONNECTED',
      'ADMIN_GOOGLE_DISCONNECTED',
      'ADMIN_GOOGLE_MEET_SYNCED',
      'ADMIN_GOOGLE_DRIVE_RECORDING_SYNCED',
      'ADMIN_GOOGLE_MEET_ATTENDANCE_SYNCED',
      'STUDENT_DISCUSSION_CREATED',
      'ADMIN_DISCUSSION_REPLIED',
      'STUDENT_ENROLLMENT_REQUESTED',
      'ADMIN_ENROLLMENT_APPROVED',
      'ADMIN_ENROLLMENT_REJECTED',
      'ADMIN_ROSTER_BULK_IMPORTED',
      'ADMIN_ROSTER_DELETED',
    ] as const;

    for (const event of [...clientEvents, ...coreAuditEvents]) {
      expect(typeof AUDIT_EVENT_LABELS[event], `Missing AUDIT_EVENT_LABELS.${event}`).toBe(
        'string',
      );
      expect(
        AUDIT_EVENT_LABELS[event]!.trim().length,
        `Empty AUDIT_EVENT_LABELS.${event}`,
      ).toBeGreaterThan(0);
    }
  });

  it('defines all 5 exam lifecycle statuses in LIFECYCLE_STATUS_LABELS', () => {
    const expectedStatuses = ['DRAFT', 'REVIEW', 'APPROVED', 'PUBLISHED', 'ARCHIVED'] as const;
    for (const status of expectedStatuses) {
      expect(
        typeof LIFECYCLE_STATUS_LABELS[status],
        `Missing LIFECYCLE_STATUS_LABELS.${status}`,
      ).toBe('string');
      expect(LIFECYCLE_STATUS_LABELS[status]!.trim().length).toBeGreaterThan(0);
    }
    expect(Object.keys(LIFECYCLE_STATUS_LABELS).sort()).toEqual([...expectedStatuses].sort());
  });
});

describe('ContestService.scoreboard() virtual attempt exclusion contract', () => {
  type MockAttemptRow = {
    id: string;
    contestId: string | null;
    startedAt: Date;
    submittedAt: Date | null;
    deadline: Date;
    grade: { totalPoints: number; autoPoints: number; maxPoints: number; pendingManual: boolean };
    user: { id: string; username: string; fullName: string; className: string };
    version: { examId: string; maxPoints: number };
  };

  type DateFilter = { gte?: Date; lte?: Date };
  type AttemptBranch = {
    contestId?: string | null;
    startedAt?: DateFilter;
    submittedAt?: DateFilter;
    version?: { examId?: string };
  };

  function matchesDateFilter(value: Date | null, filter?: DateFilter): boolean {
    if (!filter) return true;
    if (!value) return false;
    if (filter.gte && value.getTime() < filter.gte.getTime()) return false;
    if (filter.lte && value.getTime() > filter.lte.getTime()) return false;
    return true;
  }

  function matchesAttemptWhere(
    row: MockAttemptRow,
    where: AttemptBranch & { OR?: AttemptBranch[] },
  ): boolean {
    if (!matchesDateFilter(row.startedAt, where.startedAt)) return false;
    if (!matchesDateFilter(row.submittedAt, where.submittedAt)) return false;
    if (where.version?.examId && row.version.examId !== where.version.examId) return false;
    if (!where.OR) return true;
    return where.OR.some((branch) => {
      if (branch.contestId !== undefined && row.contestId !== branch.contestId) return false;
      if (branch.version?.examId && row.version.examId !== branch.version.examId) return false;
      if (!matchesDateFilter(row.startedAt, branch.startedAt)) return false;
      if (!matchesDateFilter(row.submittedAt, branch.submittedAt)) return false;
      return true;
    });
  }

  it('excludes post-contest virtual attempts (startedAt > endsAt) via startedAt <= endsAt while keeping in-window attempts submitted past endsAt', async () => {
    const startsAt = new Date('2026-12-10T08:00:00Z');
    const endsAt = new Date('2026-12-10T10:00:00Z');
    const contest = {
      id: 'contest-1',
      code: 'MOCK-01',
      title: 'Kỳ thi thử số 1',
      examId: 'exam-1',
      onlineClassId: null,
      onlineClass: null,
      createdById: 'adm-1',
      startsAt,
      endsAt,
      isPrivate: false,
      accessCode: null,
      published: true,
      scoreboardPublished: true,
      allowVirtualAfterEnd: true,
    };

    const dataset: MockAttemptRow[] = [
      {
        id: 'att-ontime',
        contestId: contest.id,
        startedAt: new Date('2026-12-10T08:05:00Z'),
        submittedAt: new Date('2026-12-10T09:05:00Z'),
        deadline: new Date('2026-12-10T09:35:00Z'),
        grade: { totalPoints: 110, autoPoints: 110, maxPoints: 150, pendingManual: false },
        user: {
          id: 'u-1',
          username: 'ontime.stu',
          fullName: 'Học sinh đúng giờ',
          className: '12A1',
        },
        version: { examId: 'exam-1', maxPoints: 150 },
      },
      {
        id: 'att-in-window-late-submit',
        contestId: contest.id,
        startedAt: new Date('2026-12-10T09:50:00Z'), // started before endsAt
        submittedAt: new Date('2026-12-10T10:25:00Z'), // submitted after endsAt
        deadline: new Date('2026-12-10T11:20:00Z'),
        grade: { totalPoints: 135, autoPoints: 135, maxPoints: 150, pendingManual: false },
        user: {
          id: 'u-2',
          username: 'late.submit.stu',
          fullName: 'Học sinh nộp sau giờ kết thúc',
          className: '12A2',
        },
        version: { examId: 'exam-1', maxPoints: 150 },
      },
      {
        id: 'att-post-contest-virtual',
        contestId: contest.id,
        startedAt: new Date('2026-12-10T10:15:00Z'), // started AFTER endsAt (virtual)
        submittedAt: new Date('2026-12-10T11:00:00Z'),
        deadline: new Date('2026-12-10T11:45:00Z'),
        grade: { totalPoints: 150, autoPoints: 150, maxPoints: 150, pendingManual: false },
        user: {
          id: 'u-3',
          username: 'virtual.stu',
          fullName: 'Học sinh thi ảo sau kỳ thi',
          className: '12A3',
        },
        version: { examId: 'exam-1', maxPoints: 150 },
      },
    ];

    const db = {
      contest: { findUnique: vi.fn().mockResolvedValue(contest) },
      exam: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'exam-1',
          accessCode: null,
          accessMode: 'OPEN_TO_ALLOWED',
          lifecycleStatus: 'PUBLISHED',
          type: { status: 'ACTIVE' },
          accessGrants: [],
        }),
      },
      examAttempt: {
        findMany: vi
          .fn()
          .mockImplementation(async (args: { where: AttemptBranch & { OR?: AttemptBranch[] } }) =>
            dataset.filter((row) => matchesAttemptWhere(row, args.where)),
          ),
        findFirst: vi.fn(),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new ContestService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    const result = await service.scoreboard(contest.id, 'adm-1', ['ADMIN']);

    // Verify Prisma query filters the contestId branch with startedAt <= endsAt (and does NOT cap submittedAt)
    const whereArg = db.examAttempt.findMany.mock.calls[0]?.[0]?.where as AttemptBranch & {
      OR?: AttemptBranch[];
    };
    const contestBranch = whereArg.OR?.find((branch) => branch.contestId === contest.id);
    const effectiveStartedAt = contestBranch?.startedAt ?? whereArg.startedAt;
    expect(effectiveStartedAt).toEqual(expect.objectContaining({ lte: endsAt }));
    expect(whereArg.submittedAt).toBeUndefined();
    expect(contestBranch?.submittedAt).toBeUndefined();

    // Virtual post-contest attempt (150 pts) is excluded; late-submitted in-window attempt (135 pts) ranks #1
    expect(result.entries).toHaveLength(2);
    expect(
      result.entries.map((entry) => ({
        rank: entry.rank,
        username: entry.username,
        score: entry.score,
      })),
    ).toEqual([
      { rank: 1, username: 'late.submit.stu', score: 135 },
      { rank: 2, username: 'ontime.stu', score: 110 },
    ]);
  });

  it('rejects private scoreboard access when student only has a post-contest virtual attempt', async () => {
    const startsAt = new Date('2026-12-10T08:00:00Z');
    const endsAt = new Date('2026-12-10T10:00:00Z');
    const contest = {
      id: 'contest-private',
      code: 'PRIV-01',
      title: 'Kỳ thi riêng tư',
      examId: 'exam-1',
      onlineClassId: null,
      onlineClass: null,
      createdById: 'adm-1',
      startsAt,
      endsAt,
      isPrivate: true,
      accessCode: 'SECRET99',
      published: true,
      scoreboardPublished: true,
      allowVirtualAfterEnd: true,
    };
    const virtualOnlyAttempt: MockAttemptRow = {
      id: 'att-virtual-only',
      contestId: contest.id,
      startedAt: new Date('2026-12-10T10:30:00Z'),
      submittedAt: new Date('2026-12-10T11:10:00Z'),
      deadline: new Date('2026-12-10T12:00:00Z'),
      grade: { totalPoints: 140, autoPoints: 140, maxPoints: 150, pendingManual: false },
      user: {
        id: 'stu-virtual',
        username: 'stu.virtual',
        fullName: 'HS Thi ảo',
        className: '12A1',
      },
      version: { examId: 'exam-1', maxPoints: 150 },
    };

    const db = {
      contest: { findUnique: vi.fn().mockResolvedValue(contest) },
      exam: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'exam-1',
          accessCode: null,
          accessMode: 'OPEN_TO_ALLOWED',
          lifecycleStatus: 'PUBLISHED',
          type: { status: 'ACTIVE' },
          accessGrants: [],
        }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'stu-virtual',
          active: true,
          examAccess: true,
          grade: 12,
          className: '12A1',
        }),
      },
      examAttempt: {
        findFirst: vi
          .fn()
          .mockImplementation(async (args: { where: AttemptBranch & { OR?: AttemptBranch[] } }) =>
            matchesAttemptWhere(virtualOnlyAttempt, args.where)
              ? { id: virtualOnlyAttempt.id }
              : null,
          ),
        findMany: vi.fn(),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new ContestService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    await expect(service.scoreboard(contest.id, 'stu-virtual', ['STUDENT'])).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(db.examAttempt.findMany).not.toHaveBeenCalled();
  });

  it('rejects ContestService.update(..., { endNow: true }) with BadRequestException on an already-ended contest without mutating endsAt (R4-07-01)', async () => {
    const pastStart = new Date(Date.now() - 4 * 3600_000);
    const pastEnd = new Date(Date.now() - 2 * 3600_000);
    const alreadyEndedContest = {
      id: 'contest-ended',
      code: 'ENDED-01',
      title: 'Kỳ thi đã kết thúc',
      examId: 'exam-1',
      onlineClassId: null,
      createdById: 'adm-1',
      startsAt: pastStart,
      endsAt: pastEnd,
      published: true,
      scoreboardPublished: false,
      answersPublished: false,
      allowVirtualAfterEnd: true,
    };

    const tx = {
      contest: { update: vi.fn() },
      auditLog: { create: vi.fn() },
    };
    const db = {
      $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
      contest: {
        findUnique: vi.fn().mockResolvedValue(alreadyEndedContest),
        update: vi.fn(),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new ContestService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    await expect(
      service.update('adm-1', ['ADMIN'], alreadyEndedContest.id, { endNow: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.contest.update).not.toHaveBeenCalled();
    expect(tx.contest.update).not.toHaveBeenCalled();
  });

  it('forbids TEACHER from re-publishing or mutating a detached (onlineClassId: null) contest until re-attached to an owned class (R5-07-01)', async () => {
    const now = Date.now();
    const detachedContest = {
      id: 'contest-detached',
      code: 'DETACHED-01',
      title: 'Kỳ thi đã gỡ lớp',
      examId: 'exam-1',
      onlineClassId: null,
      createdById: 'tch-1',
      startsAt: new Date(now - 3600_000),
      endsAt: new Date(now + 3600_000),
      published: false,
      scoreboardPublished: false,
      answersPublished: false,
      allowVirtualAfterEnd: false,
    };

    const tx = {
      contest: {
        update: vi.fn().mockResolvedValue({
          ...detachedContest,
          onlineClassId: 'cls-owned',
          published: true,
        }),
      },
      onlineClassMember: { findMany: vi.fn().mockResolvedValue([]) },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
    const db = {
      $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
      contest: {
        findUnique: vi.fn().mockResolvedValue(detachedContest),
      },
      onlineClassTeacher: {
        findUnique: vi.fn().mockResolvedValue({ id: 'oct-1' }),
      },
      onlineClass: {
        findUnique: vi.fn().mockResolvedValue({ id: 'cls-owned' }),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new ContestService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    await expect(
      service.update('tch-1', ['TEACHER'], detachedContest.id, { published: true }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.update('tch-1', ['TEACHER'], detachedContest.id, {
        published: true,
        onlineClassId: null,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.update('tch-1', ['TEACHER'], detachedContest.id, { title: 'Đổi tên khi chưa gán lớp' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // Re-attaching to an owned class succeeds cleanly
    const reattached = await service.update('tch-1', ['TEACHER'], detachedContest.id, {
      onlineClassId: 'cls-owned',
      published: true,
    });
    expect(reattached.onlineClassId).toBe('cls-owned');
    expect(reattached.published).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('forbids TEACHER from viewing the scoreboard of a detached (onlineClassId: null) contest to prevent school-wide PII leak (R5-07-02)', async () => {
    const now = Date.now();
    const detachedContest = {
      id: 'contest-detached-sb',
      code: 'DETACHED-SB',
      title: 'Kỳ thi đã gỡ lớp',
      examId: 'exam-1',
      onlineClassId: null,
      onlineClass: null,
      createdById: 'tch-1',
      startsAt: new Date(now - 7200_000),
      endsAt: new Date(now + 7200_000),
      published: false,
      isPrivate: false,
      scoreboardVisibility: 'VISIBLE',
      scoreboardPublished: false,
      answersPublished: false,
      freezeBeforeEndMinutes: 0,
      allowVirtualAfterEnd: false,
    };

    const db = {
      contest: {
        findUnique: vi.fn().mockResolvedValue(detachedContest),
      },
      exam: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'exam-1',
          accessCode: null,
          accessMode: 'PUBLIC',
          lifecycleStatus: 'PUBLISHED',
          type: { status: 'ACTIVE' },
          accessGrants: [],
        }),
      },
      examAttempt: {
        findMany: vi.fn(),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new ContestService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    await expect(
      service.scoreboard(detachedContest.id, 'tch-1', ['TEACHER']),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.examAttempt.findMany).not.toHaveBeenCalled();
  });
});

describe('DiscussionService.listRecipients() direct ExamAccessGrant contract', () => {
  it('allows a student with examAccess=false and 0 class memberships when a direct ExamAccessGrant (userId) exists, and rejects when absent', async () => {
    const db = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'stu-direct',
          active: true,
          roles: ['STUDENT'],
          examAccess: false,
          grade: 12,
          className: '12A1',
        }),
        findMany: vi.fn().mockResolvedValue([
          { id: 'tch-1', fullName: 'Cô Nguyễn Thị Lan', roles: ['TEACHER'] },
          { id: 'adm-1', fullName: 'Quản trị viên', roles: ['ADMIN'] },
        ]),
      },
      onlineClassMember: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      examAccessGrant: {
        findFirst: vi.fn().mockResolvedValueOnce({ id: 'grant-user-1' }),
      },
      onlineClass: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const notifications = { createForUsers: vi.fn() };
    const service = new DiscussionService(
      db as unknown as DbService,
      notifications as unknown as NotificationService,
    );

    // Direct userId grant exists -> succeeds without leaking open online classes
    const allowed = await service.listRecipients('stu-direct');
    expect(db.examAccessGrant.findFirst).toHaveBeenCalledWith({
      where: { userId: 'stu-direct' },
      select: { id: true },
    });
    expect(allowed).toEqual({
      teachers: [
        { id: 'tch-1', fullName: 'Cô Nguyễn Thị Lan', isAdmin: false },
        { id: 'adm-1', fullName: 'Quản trị viên', isAdmin: true },
      ],
      classes: [],
    });
    expect(db.onlineClass.findMany).not.toHaveBeenCalled();

    // No direct userId grant -> 403 Forbidden
    db.examAccessGrant.findFirst.mockResolvedValueOnce(null);
    await expect(service.listRecipients('stu-direct')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
