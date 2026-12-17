import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbService } from '../../apps/api/src/common/db.service';
import {
  ALWAYS_OPEN_CONTEST_CUTOFF,
  ATTEMPT_SAVE_GRACE_MS,
  evaluateCanReviewAttempt,
  isAlwaysOpenContestEnd,
  type ReviewPolicyExam,
} from '../../apps/api/src/common/review-policy';
import { AttemptService } from '../../apps/api/src/exam-attempts/attempt.service';
import { CatalogService } from '../../apps/api/src/exam-catalog/catalog.service';
import { vsatScoring } from '../../packages/exam-config/src/index';
import type {
  AnswerKey,
  EssayRubricRecord,
  Grade,
  Paper,
  SectionPhase,
} from '../../packages/types/src/index';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ConflictException, ForbiddenException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

const NOW = new Date('2026-12-17T10:00:00.000Z');
const ALWAYS_OPEN_END = new Date('2099-12-31T16:59:00.000Z');

interface MockContestRow {
  id: string;
  examId: string;
  published: boolean;
  startsAt: Date;
  endsAt: Date;
  answersPublished: boolean;
}

interface MockSimRow {
  id: string;
  userId: string;
  examId: string;
  mode: string;
  status: string;
  deadline: Date;
  hardDeadline: Date | null;
  phase?: SectionPhase | null;
  paper?: Paper | null;
}

function createReviewPolicyDb(
  seed: {
    contests?: MockContestRow[];
    simulations?: MockSimRow[];
  } = {},
) {
  const contests = seed.contests ?? [];
  const simulations = seed.simulations ?? [];

  const db = {
    examAttempt: {
      findMany: vi.fn(
        async (args: {
          where: {
            userId: string;
            mode: string;
            status: string;
            version: { examId: string };
          };
        }) => {
          const w = args.where;
          return simulations
            .filter(
              (s) =>
                s.userId === w.userId &&
                s.mode === w.mode &&
                s.status === w.status &&
                s.examId === w.version.examId,
            )
            .map((s) => ({
              id: s.id,
              deadline: s.deadline,
              hardDeadline: s.hardDeadline,
              phase: s.phase ?? null,
              version: { paper: s.paper ?? null },
            }));
        },
      ),
    },
    contest: {
      findFirst: vi.fn(
        async (args: {
          where: {
            examId: string;
            published: boolean;
            endsAt: { gte: Date; lt: Date };
            answersPublished: boolean;
          };
        }) => {
          const w = args.where;
          const hit = contests.find(
            (c) =>
              c.examId === w.examId &&
              c.published === w.published &&
              c.answersPublished === w.answersPublished &&
              c.endsAt.getTime() >= w.endsAt.gte.getTime() &&
              c.endsAt.getTime() < w.endsAt.lt.getTime(),
          );
          return hit ? { id: hit.id } : null;
        },
      ),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        const hit = contests.find((c) => c.id === args.where.id);
        return hit ? { answersPublished: hit.answersPublished, endsAt: hit.endsAt } : null;
      }),
    },
  };

  return db;
}

function makePolicyExam(overrides: Partial<ReviewPolicyExam> = {}): ReviewPolicyExam {
  return {
    id: 'exam-1',
    reviewPolicy: 'AFTER_SUBMISSION',
    answersPublished: true,
    releaseAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('evaluateCanReviewAttempt (review-policy.ts)', () => {
  it('always returns true for isAdmin or isStaff without querying DB', async () => {
    const db = createReviewPolicyDb();
    const lockedExam = makePolicyExam({ reviewPolicy: 'NEVER', answersPublished: false });

    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, lockedExam, null, {
        isAdmin: true,
        userId: 'adm-1',
        now: NOW,
      }),
    ).resolves.toBe(true);
    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, lockedExam, null, {
        isStaff: true,
        userId: 'tch-1',
        now: NOW,
      }),
    ).resolves.toBe(true);
    expect(db.examAttempt.findMany).not.toHaveBeenCalled();
    expect(db.contest.findFirst).not.toHaveBeenCalled();
  });

  it('returns false for reviewPolicy NEVER even when exam answersPublished is true', async () => {
    const db = createReviewPolicyDb();
    const exam = makePolicyExam({ reviewPolicy: 'NEVER', answersPublished: true });

    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, exam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(false);
    expect(db.contest.findFirst).not.toHaveBeenCalled();
  });

  it('enforces AT_TIME releaseAt null/future/past semantics cleanly', async () => {
    const db = createReviewPolicyDb();

    // releaseAt: null -> false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ reviewPolicy: 'AT_TIME', releaseAt: null, answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // future releaseAt -> false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({
          reviewPolicy: 'AT_TIME',
          releaseAt: new Date(NOW.getTime() + 60_000),
          answersPublished: true,
        }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // past releaseAt + answersPublished: true -> true
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({
          reviewPolicy: 'AT_TIME',
          releaseAt: new Date(NOW.getTime() - 60_000),
          answersPublished: true,
        }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(true);

    // past releaseAt + answersPublished: false -> false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({
          reviewPolicy: 'AT_TIME',
          releaseAt: new Date(NOW.getTime() - 60_000),
          answersPublished: false,
        }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);
  });

  it('blocks review whenever the same userId has an active IN_PROGRESS SIMULATION on the same exam', async () => {
    const db = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-active',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: new Date(NOW.getTime() + 30 * 60_000),
          hardDeadline: null,
        },
      ],
    });
    const exam = makePolicyExam({ answersPublished: true });

    // Same student with active simulation -> blocked
    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, exam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(false);

    // Different student without active simulation -> allowed
    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, exam, null, {
        userId: 'stu-2',
        now: NOW,
      }),
    ).resolves.toBe(true);
  });

  it('blocks review during expired Section 1 INTRO of a sectioned simulation (R4-04-01)', async () => {
    const sectionedPaper: Paper = {
      sections: [
        { id: 1, title: 'Phần 1', instruction: '', maxPoints: 50 },
        { id: 2, title: 'Phần 2', instruction: '', maxPoints: 50 },
        { id: 3, title: 'Phần 3', instruction: '', maxPoints: 50 },
      ],
      passages: [],
      questions: [],
      sectioned: {
        code: 'HSA',
        minutes: [75, 60, 60],
        introSeconds: 30,
        choiceSeconds: 30,
        branches: [{ id: 'khoa-hoc', title: 'Khoa học', questions: [], passages: [] }],
      },
    };
    const expiredIntroDeadline = new Date(NOW.getTime() - 10_000);
    const db = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-sectioned-intro-expired',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: expiredIntroDeadline,
          hardDeadline: null,
          phase: {
            section: 1,
            stage: 'INTRO',
            branch: null,
            deadline: expiredIntroDeadline.toISOString(),
          },
          paper: sectionedPaper,
        },
      ],
    });

    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // Once Section 3 ANSWER has strictly passed deadline + ATTEMPT_SAVE_GRACE_MS -> review allowed
    const longExpiredS3 = new Date(NOW.getTime() - ATTEMPT_SAVE_GRACE_MS - 1_000);
    const dbDone = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-sectioned-done',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: longExpiredS3,
          hardDeadline: null,
          phase: {
            section: 3,
            stage: 'ANSWER',
            branch: 'khoa-hoc',
            deadline: longExpiredS3.toISOString(),
          },
          paper: sectionedPaper,
        },
      ],
    });
    await expect(
      evaluateCanReviewAttempt(
        dbDone as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(true);
  });

  it('blocks review inside the 3-second ATTEMPT_SAVE_GRACE_MS window and allows strictly past grace (R4-04-01)', async () => {
    expect(ATTEMPT_SAVE_GRACE_MS).toBe(3_000);
    const exam = makePolicyExam({ answersPublished: true });

    // Inside grace: deadline = now - 1500ms -> still blocked
    const dbInsideGrace = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-in-grace',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: new Date(NOW.getTime() - 1_500),
          hardDeadline: null,
        },
      ],
    });
    await expect(
      evaluateCanReviewAttempt(dbInsideGrace as unknown as DbService, exam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(false);

    // Exact 3,000ms boundary -> still blocked (matches save() <= boundary)
    const dbBoundary = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-boundary',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: new Date(NOW.getTime() - ATTEMPT_SAVE_GRACE_MS),
          hardDeadline: null,
        },
      ],
    });
    await expect(
      evaluateCanReviewAttempt(dbBoundary as unknown as DbService, exam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(false);

    // Strictly past grace: deadline = now - 4000ms -> allowed
    const dbPastGrace = createReviewPolicyDb({
      simulations: [
        {
          id: 'sim-past-grace',
          userId: 'stu-1',
          examId: 'exam-1',
          mode: 'SIMULATION',
          status: 'IN_PROGRESS',
          deadline: new Date(NOW.getTime() - 4_000),
          hardDeadline: null,
        },
      ],
    });
    await expect(
      evaluateCanReviewAttempt(dbPastGrace as unknown as DbService, exam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(true);
  });

  it('blocks review when any published fixed-window RUNNING or UPCOMING contest on the exam has answersPublished: false', async () => {
    const olderEndedPublished: MockContestRow = {
      id: 'c-old-published',
      examId: 'exam-1',
      published: true,
      startsAt: new Date('2026-12-01T08:00:00.000Z'),
      endsAt: new Date('2026-12-01T10:00:00.000Z'),
      answersPublished: true,
    };

    // Case 1: Active RUNNING fixed-window contest with answersPublished: false
    const dbRunning = createReviewPolicyDb({
      contests: [
        olderEndedPublished,
        {
          id: 'c-running',
          examId: 'exam-1',
          published: true,
          startsAt: new Date(NOW.getTime() - 30 * 60_000),
          endsAt: new Date(NOW.getTime() + 60 * 60_000),
          answersPublished: false,
        },
      ],
    });

    // Blocks standalone even when exam.answersPublished is true
    await expect(
      evaluateCanReviewAttempt(
        dbRunning as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // Also blocks older ended contest even when that older contest has answersPublished: true
    await expect(
      evaluateCanReviewAttempt(
        dbRunning as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        'c-old-published',
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // Case 2: UPCOMING fixed-window contest with answersPublished: false
    const dbUpcoming = createReviewPolicyDb({
      contests: [
        olderEndedPublished,
        {
          id: 'c-upcoming',
          examId: 'exam-1',
          published: true,
          startsAt: new Date(NOW.getTime() + 2 * 3600_000),
          endsAt: new Date(NOW.getTime() + 4 * 3600_000),
          answersPublished: false,
        },
      ],
    });

    await expect(
      evaluateCanReviewAttempt(
        dbUpcoming as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);
    await expect(
      evaluateCanReviewAttempt(
        dbUpcoming as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        'c-old-published',
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);
  });

  it('does NOT let an always-open contest (2099-12-31) with answersPublished: false block standalone exam review', async () => {
    expect(isAlwaysOpenContestEnd(ALWAYS_OPEN_END)).toBe(true);
    expect(isAlwaysOpenContestEnd(new Date('2026-12-31T23:59:59.000Z'))).toBe(false);

    const db = createReviewPolicyDb({
      contests: [
        {
          id: 'c-always-open',
          examId: 'exam-1',
          published: true,
          startsAt: new Date('2026-01-01T00:00:00.000Z'),
          endsAt: ALWAYS_OPEN_END,
          answersPublished: false,
        },
      ],
    });

    // Standalone exam with answersPublished: true MUST remain reviewable
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(true);

    // Verify cutoff filter was passed to DB query
    expect(db.contest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endsAt: { gte: NOW, lt: ALWAYS_OPEN_CONTEST_CUTOFF },
        }),
      }),
    );

    // Attempt explicitly belonging to the always-open contest still respects its own answersPublished: false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        'c-always-open',
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);
  });

  it('requires BOTH contest.answersPublished AND contest.endsAt <= now for fixed-window contestId, and enforces zero cross-contest leak for standalone attempts', async () => {
    const db = createReviewPolicyDb({
      contests: [
        {
          id: 'c-fixed-ended-published',
          examId: 'exam-1',
          published: true,
          startsAt: new Date(NOW.getTime() - 3 * 3600_000),
          endsAt: new Date(NOW.getTime() - 1000),
          answersPublished: true,
        },
        {
          id: 'c-fixed-running-published',
          examId: 'exam-1',
          published: true,
          startsAt: new Date(NOW.getTime() - 30 * 60_000),
          endsAt: new Date(NOW.getTime() + 30 * 60_000),
          answersPublished: true,
        },
        {
          id: 'c-fixed-ended-unpublished',
          examId: 'exam-1',
          published: true,
          startsAt: new Date(NOW.getTime() - 3 * 3600_000),
          endsAt: new Date(NOW.getTime() - 1000),
          answersPublished: false,
        },
        {
          id: 'c-always-open-published',
          examId: 'exam-1',
          published: true,
          startsAt: new Date('2026-01-01T00:00:00.000Z'),
          endsAt: ALWAYS_OPEN_END,
          answersPublished: true,
        },
      ],
    });

    const unpublishedExam = makePolicyExam({ answersPublished: false });

    // Fixed-window contest: ended + published -> true
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        unpublishedExam,
        'c-fixed-ended-published',
        {
          userId: 'stu-1',
          now: NOW,
        },
      ),
    ).resolves.toBe(true);

    // Fixed-window contest: still running even though answersPublished: true -> false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        unpublishedExam,
        'c-fixed-running-published',
        {
          userId: 'stu-1',
          now: NOW,
        },
      ),
    ).resolves.toBe(false);

    // Fixed-window contest: ended but answersPublished: false -> false
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        'c-fixed-ended-unpublished',
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(false);

    // Always-open contest with answersPublished: true -> true (exempt from endsAt <= now)
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        unpublishedExam,
        'c-always-open-published',
        {
          userId: 'stu-1',
          now: NOW,
        },
      ),
    ).resolves.toBe(true);

    // Standalone contestId: null strictly follows exam.answersPublished (zero cross-contest leak!)
    await expect(
      evaluateCanReviewAttempt(db as unknown as DbService, unpublishedExam, null, {
        userId: 'stu-1',
        now: NOW,
      }),
    ).resolves.toBe(false);
    await expect(
      evaluateCanReviewAttempt(
        db as unknown as DbService,
        makePolicyExam({ answersPublished: true }),
        null,
        { userId: 'stu-1', now: NOW },
      ),
    ).resolves.toBe(true);
  });
});

describe('AttemptService.result() anti-oracle redaction & AttemptService.save() 3s grace window', () => {
  const SAMPLE_PAPER: Paper = {
    sections: [
      { id: 1, title: 'Phần I. Trắc nghiệm', instruction: '', maxPoints: 12 },
      { id: 2, title: 'Phần II. Tự luận', instruction: '', maxPoints: 30 },
    ],
    passages: [],
    questions: [
      {
        id: 'q-sc',
        number: 1,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: '2 + 2 = ?' },
        options: [
          { id: 'A', content: { text: '4' } },
          { id: 'B', content: { text: '5' } },
        ],
        maxPoints: 6,
      },
      {
        id: 'q-tf',
        number: 2,
        section: 1,
        kind: 'TRUE_FALSE',
        prompt: { text: 'Chọn Đúng/Sai' },
        statements: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }],
        maxPoints: 6,
      },
      {
        id: 'q-essay',
        number: 3,
        section: 2,
        kind: 'ESSAY',
        prompt: { text: 'Viết đoạn văn nghị luận.' },
        input: { kind: 'TEXT', maxLength: 5000 },
        maxPoints: 30,
      },
    ],
  };

  const SAMPLE_KEY: AnswerKey = {
    'q-sc': { value: 'A', explanation: '2 + 2 = 4' },
    'q-tf': { value: [true, false, true, false], explanation: 'Đ-S-Đ-S' },
    'q-essay': { value: null, explanation: 'Chấm theo tiêu chí' },
  };

  const SAMPLE_RUBRIC: EssayRubricRecord = {
    rubricId: 'vsat-paragraph-30',
    totalPoints: 25,
    maxPoints: 30,
    bandLevel: 4,
    bandLabel: 'Mức 4 (25 – 30 điểm)',
    items: [
      {
        criterionId: 'topic',
        criterionTitle: 'Xác định đúng vấn đề nghị luận',
        level: 4,
        levelLabel: 'Mức 4',
        points: 3,
        maxPoints: 3,
      },
      {
        criterionId: 'ideas',
        criterionTitle: 'Các ý triển khai',
        level: 2,
        levelLabel: 'Mức 2',
        points: 11,
        maxPoints: 15,
      },
      {
        criterionId: 'argument',
        criterionTitle: 'Kĩ năng phân tích và lập luận',
        level: 4,
        levelLabel: 'Mức 4',
        points: 8,
        maxPoints: 8,
      },
      {
        criterionId: 'form',
        criterionTitle: 'Hình thức, ngôn ngữ và sáng tạo',
        level: 3,
        levelLabel: 'Mức 3',
        points: 3,
        maxPoints: 4,
      },
    ],
  };

  function makeStoredAttempt(overrides: Record<string, unknown> = {}) {
    const rawGrade: Grade = {
      scoringRuleId: vsatScoring.id,
      autoPoints: 9,
      totalPoints: 34,
      maxPoints: 42,
      pendingManual: false,
      sections: [
        { id: 1, points: 9, maxPoints: 12, pendingManual: false },
        { id: 2, points: 25, maxPoints: 30, pendingManual: false },
      ],
      questions: [
        {
          questionId: 'q-sc',
          section: 1,
          points: 6,
          maxPoints: 6,
          answered: true,
          correct: true,
        },
        {
          questionId: 'q-tf',
          section: 1,
          points: 3,
          maxPoints: 6,
          answered: true,
          correct: false,
        },
        {
          questionId: 'q-essay',
          section: 2,
          points: 25,
          maxPoints: 30,
          answered: true,
          correct: false,
          comment: 'Lập luận sắc bén, diễn đạt mạch lạc.',
          rubric: SAMPLE_RUBRIC,
        },
      ],
    };

    return {
      id: 'att-1',
      userId: 'stu-1',
      versionId: 'ver-1',
      contestId: null,
      mode: 'SIMULATION',
      status: 'SUBMITTED',
      startedAt: new Date('2026-12-17T08:00:00.000Z'),
      deadline: new Date('2026-12-17T09:30:00.000Z'),
      hardDeadline: null,
      submittedAt: new Date('2026-12-17T09:15:00.000Z'),
      revision: 4,
      currentQuestion: 1,
      phase: null,
      answers: {
        'q-sc': { value: 'A', updatedAt: '2026-12-17T08:10:00.000Z' },
        'q-tf': { value: [true, false, true, true], updatedAt: '2026-12-17T08:20:00.000Z' },
        'q-essay': { value: 'Đoạn văn của thí sinh...', updatedAt: '2026-12-17T09:00:00.000Z' },
      },
      grade: rawGrade,
      pendingManual: false,
      user: {
        id: 'stu-1',
        username: '12a1.sv1',
        fullName: 'Nguyễn Văn An',
        roles: ['STUDENT'],
        active: true,
        examAccess: true,
        mustChangePassword: false,
        googleAccountId: 'g-1',
        googleEmail: 'an@gmail.com',
        grade: 12,
        className: '12A1',
        dateOfBirth: null,
        phone: null,
        email: null,
        schoolName: null,
      },
      version: {
        id: 'ver-1',
        examId: 'exam-1',
        minutes: 90,
        maxPoints: 42,
        source: 'Sở GD',
        description: 'Đề mẫu',
        structureVersion: '2026-v1',
        uiVersion: '2026-v1',
        paper: SAMPLE_PAPER,
        answerKey: SAMPLE_KEY,
        scoringRule: vsatScoring,
        exam: {
          id: 'exam-1',
          typeCode: 'VSAT',
          title: 'Đề Ngữ văn 01',
          subjectSlug: 'ngu-van',
          year: 2026,
          kind: 'MOCK',
          difficulty: 'STANDARD',
          published: true,
          lifecycleStatus: 'PUBLISHED',
          reviewPolicy: 'AFTER_SUBMISSION',
          answersPublished: false,
          releaseAt: null,
          updatedAt: new Date('2026-12-01T00:00:00.000Z'),
        },
      },
      ...overrides,
    };
  }

  function createAttemptDb(stored: ReturnType<typeof makeStoredAttempt>) {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: stored.id }]),
      examAttempt: {
        findUnique: vi.fn().mockResolvedValue(stored),
        update: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...stored,
          ...data,
        })),
      },
      answerRevision: {
        create: vi.fn().mockResolvedValue({ id: 'rev-1' }),
      },
      submission: {
        create: vi.fn().mockResolvedValue({ id: 'sub-1' }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    const db = {
      $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
      examAttempt: {
        findUnique: vi.fn().mockResolvedValue(stored),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
      subject: {
        findUniqueOrThrow: vi.fn().mockResolvedValue({ slug: 'ngu-van', name: 'Ngữ văn' }),
      },
      contest: {
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    return { db, tx };
  }

  it('result() redacts objective per-question and per-section points and sets correct: null when canReview is false while preserving essayFeedback', async () => {
    const stored = makeStoredAttempt();
    stored.version.exam.answersPublished = false;
    const { db } = createAttemptDb(stored);
    const service = new AttemptService(db as unknown as DbService);

    const res = await service.result('att-1', 'stu-1');

    expect(res.canReview).toBe(false);
    // Top-level objective counts redacted to prevent answer-key oracle
    expect(res.correct).toBe(0);
    expect(res.wrong).toBe(0);
    // Section points zeroed out
    expect(res.grade.sections).toEqual([
      { id: 1, points: 0, maxPoints: 12, pendingManual: false },
      { id: 2, points: 0, maxPoints: 30, pendingManual: false },
    ]);
    // Objective questions have points: 0 and correct: null
    const qSc = res.grade.questions.find((q) => q.questionId === 'q-sc');
    const qTf = res.grade.questions.find((q) => q.questionId === 'q-tf');
    const qEssay = res.grade.questions.find((q) => q.questionId === 'q-essay');
    expect(qSc).toMatchObject({ points: 0, correct: null });
    expect(qTf).toMatchObject({ points: 0, correct: null });
    // Essay question keeps points/comment/rubric while correct is nulled
    expect(qEssay).toMatchObject({
      points: 25,
      correct: null,
      comment: 'Lập luận sắc bén, diễn đạt mạch lạc.',
      rubric: SAMPLE_RUBRIC,
    });
    // essayFeedback payload is fully preserved for the student
    expect(res.essayFeedback).toEqual([
      {
        questionId: 'q-essay',
        number: 3,
        maxPoints: 30,
        points: 25,
        comment: 'Lập luận sắc bén, diễn đạt mạch lạc.',
        studentAnswer: 'Đoạn văn của thí sinh...',
        rubric: SAMPLE_RUBRIC,
      },
    ]);
  });

  it('result() returns unredacted objective points, section points, and correct/wrong counts when canReview is true', async () => {
    const stored = makeStoredAttempt();
    stored.version.exam.answersPublished = true;
    const { db } = createAttemptDb(stored);
    const service = new AttemptService(db as unknown as DbService);

    const res = await service.result('att-1', 'stu-1');

    expect(res.canReview).toBe(true);
    expect(res.correct).toBe(1);
    expect(res.wrong).toBe(2);
    expect(res.grade.sections).toEqual([
      { id: 1, points: 9, maxPoints: 12, pendingManual: false },
      { id: 2, points: 25, maxPoints: 30, pendingManual: false },
    ]);
    expect(res.grade.questions.find((q) => q.questionId === 'q-sc')).toMatchObject({
      points: 6,
      correct: true,
    });
    expect(res.grade.questions.find((q) => q.questionId === 'q-tf')).toMatchObject({
      points: 3,
      correct: false,
    });
    expect(res.essayFeedback?.[0]?.points).toBe(25);
  });

  it('result() rejects IN_PROGRESS attempts with 403 ForbiddenException', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T08:30:00.000Z'));
    const stored = makeStoredAttempt({ status: 'IN_PROGRESS', submittedAt: null, grade: null });
    const { db } = createAttemptDb(stored);
    const service = new AttemptService(db as unknown as DbService);

    await expect(service.result('att-1', 'stu-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('save() accepts late saves within the 3-second SAVE_GRACE_MS window and rejects past 3 seconds', async () => {
    vi.useFakeTimers();
    const deadline = new Date('2026-12-17T10:00:00.000Z');

    // Case 1: 2,500ms past deadline (within 3s grace) -> ACCEPTED
    vi.setSystemTime(new Date(deadline.getTime() + 2_500));
    const inGraceAttempt = makeStoredAttempt({
      status: 'IN_PROGRESS',
      deadline,
      hardDeadline: null,
      submittedAt: null,
      grade: null,
      revision: 2,
      answers: {},
    });
    const { db: db1, tx: tx1 } = createAttemptDb(inGraceAttempt);
    const svc1 = new AttemptService(db1 as unknown as DbService);

    const saved = await svc1.save('att-1', 'stu-1', {
      baseRevision: 2,
      changes: { 'q-sc': { value: 'A', updatedAt: '2026-12-17T10:00:02.500Z' } },
      currentQuestion: 1,
    });
    expect(saved.closed).toBe(false);
    expect(saved.revision).toBe(3);
    expect(tx1.examAttempt.update).toHaveBeenCalledWith({
      where: { id: 'att-1' },
      data: expect.objectContaining({
        revision: 3,
        currentQuestion: 1,
        answers: expect.objectContaining({
          'q-sc': { value: 'A', updatedAt: '2026-12-17T10:00:02.500Z' },
        }),
      }),
    });
    expect(tx1.answerRevision.create).toHaveBeenCalledTimes(1);
    expect(tx1.submission.create).not.toHaveBeenCalled();

    // Case 2: exact 3,000ms boundary -> ACCEPTED
    vi.setSystemTime(new Date(deadline.getTime() + 3_000));
    const exactBoundaryAttempt = makeStoredAttempt({
      status: 'IN_PROGRESS',
      deadline,
      hardDeadline: null,
      submittedAt: null,
      grade: null,
      revision: 3,
      answers: {},
    });
    const { db: dbBoundary, tx: txBoundary } = createAttemptDb(exactBoundaryAttempt);
    const svcBoundary = new AttemptService(dbBoundary as unknown as DbService);

    const savedBoundary = await svcBoundary.save('att-1', 'stu-1', {
      baseRevision: 3,
      changes: { 'q-sc': { value: 'B', updatedAt: '2026-12-17T10:00:03.000Z' } },
    });
    expect(savedBoundary.revision).toBe(4);
    expect(txBoundary.submission.create).not.toHaveBeenCalled();

    // Case 3: 3,001ms past deadline (exceeds 3s grace) -> expires attempt & rejects with 409 Conflict
    vi.setSystemTime(new Date(deadline.getTime() + 3_001));
    const expiredAttempt = makeStoredAttempt({
      status: 'IN_PROGRESS',
      deadline,
      hardDeadline: null,
      submittedAt: null,
      grade: null,
      revision: 4,
      answers: {},
    });
    const { db: db2, tx: tx2 } = createAttemptDb(expiredAttempt);
    const svc2 = new AttemptService(db2 as unknown as DbService);

    await expect(
      svc2.save('att-1', 'stu-1', {
        baseRevision: 4,
        changes: { 'q-sc': { value: 'A', updatedAt: '2026-12-17T10:00:03.001Z' } },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx2.submission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          attemptId: 'att-1',
          reason: 'EXPIRED',
        }),
      }),
    );
    expect(tx2.answerRevision.create).not.toHaveBeenCalled();
  });

  it('save() anchors 3s grace window to hardDeadline when tighter than deadline and rejects invalid answers or stale revisions', async () => {
    vi.useFakeTimers();
    const hardDeadline = new Date('2026-12-17T09:50:00.000Z');
    const deadline = new Date('2026-12-17T10:30:00.000Z');

    // 3,001ms past hardDeadline (even though deadline is 40min in the future) -> 409 Conflict
    vi.setSystemTime(new Date(hardDeadline.getTime() + 3_001));
    const hardExpired = makeStoredAttempt({
      status: 'IN_PROGRESS',
      deadline,
      hardDeadline,
      submittedAt: null,
      grade: null,
      revision: 1,
      answers: {},
    });
    const { db: dbHard } = createAttemptDb(hardExpired);
    const svcHard = new AttemptService(dbHard as unknown as DbService);
    await expect(
      svcHard.save('att-1', 'stu-1', {
        baseRevision: 1,
        changes: { 'q-sc': { value: 'A', updatedAt: '2026-12-17T09:50:03.001Z' } },
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Before hardDeadline: revision mismatch -> 409; invalid option ID -> 400
    vi.setSystemTime(new Date(hardDeadline.getTime() - 60_000));
    const liveAttempt = makeStoredAttempt({
      status: 'IN_PROGRESS',
      deadline,
      hardDeadline,
      submittedAt: null,
      grade: null,
      revision: 5,
      answers: {},
    });
    const { db: dbLive } = createAttemptDb(liveAttempt);
    const svcLive = new AttemptService(dbLive as unknown as DbService);

    await expect(
      svcLive.save('att-1', 'stu-1', {
        baseRevision: 4,
        changes: { 'q-sc': { value: 'A', updatedAt: '2026-12-17T09:49:00.000Z' } },
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      svcLive.save('att-1', 'stu-1', {
        baseRevision: 5,
        changes: { 'q-sc': { value: 'Z_INVALID', updatedAt: '2026-12-17T09:49:00.000Z' } },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('Cross-class fixed-window gating (R4-04-02) & RESTRICTED virtual class parity (R4-04-03)', () => {
  const SIMPLE_PAPER: Paper = {
    sections: [{ id: 1, title: 'Phần I', instruction: '', maxPoints: 6 }],
    passages: [],
    questions: [
      {
        id: 'q-1',
        number: 1,
        section: 1,
        kind: 'SINGLE_CHOICE',
        prompt: { text: '1 + 1 = ?' },
        options: [
          { id: 'A', content: { text: '2' } },
          { id: 'B', content: { text: '3' } },
        ],
        maxPoints: 6,
      },
    ],
  };

  function makeContest(overrides: Record<string, unknown> = {}) {
    return {
      id: 'contest-1',
      code: 'C-01',
      title: 'Kỳ thi lớp A',
      examId: 'exam-1',
      published: true,
      startsAt: new Date(NOW.getTime() - 30 * 60_000),
      endsAt: new Date(NOW.getTime() + 60 * 60_000),
      timeLimitMinutes: null,
      accessCode: null,
      allowVirtualAfterEnd: true,
      answersPublished: false,
      scoreboardPublished: false,
      onlineClassId: null,
      onlineClass: null,
      ...overrides,
    };
  }

  function createStartAndCatalogDb(opts: {
    actor?: Record<string, unknown>;
    exam?: Record<string, unknown>;
    contests?: Array<ReturnType<typeof makeContest>>;
    enrolledClassCount?: number;
  }) {
    const actor = {
      id: 'stu-1',
      active: true,
      roles: ['STUDENT'],
      examAccess: true,
      grade: 12,
      className: '12A1',
      ...opts.actor,
    };
    const exam = {
      id: 'exam-1',
      typeCode: 'VSAT',
      title: 'Đề thi Toán chung',
      subjectSlug: 'toan',
      year: 2026,
      kind: 'MOCK',
      difficulty: 'STANDARD',
      published: true,
      lifecycleStatus: 'PUBLISHED',
      reviewPolicy: 'AFTER_SUBMISSION',
      releaseAt: null,
      accessCode: null,
      accessMode: 'OPEN_TO_ALLOWED',
      updatedAt: NOW,
      subject: { name: 'Toán học' },
      type: { status: 'ACTIVE' },
      accessGrants: [],
      versions: [
        {
          id: 'ver-1',
          minutes: 90,
          maxPoints: 6,
          source: 'Sở GD',
          description: 'Đề mẫu',
          structureVersion: '2026-v1',
          uiVersion: '2026-v1',
          paper: SIMPLE_PAPER,
        },
      ],
      ...opts.exam,
    };
    const contests = opts.contests ?? [];

    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      examAttempt: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'att-created',
          ...data,
        })),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
    };

    const db = {
      $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
      user: {
        findUnique: vi.fn().mockResolvedValue(actor),
      },
      contest: {
        findMany: vi.fn().mockResolvedValue(contests),
      },
      exam: {
        findUnique: vi.fn().mockResolvedValue(exam),
        findFirst: vi.fn().mockResolvedValue(exam),
      },
      onlineClassMember: {
        count: vi.fn().mockResolvedValue(opts.enrolledClassCount ?? 0),
      },
      examAttempt: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    return { db, tx };
  }

  it('R4-04-02: blocks non-member standalone and always-open entry while another class has an upcoming or running fixed-window unpublished contest, while allowing enrolled running fixed-window entry with full duration', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    const otherClassUpcomingFixed = makeContest({
      id: 'c-other-upcoming',
      code: 'CLS-B-UP',
      title: 'Thi chính thức Lớp B',
      startsAt: new Date(NOW.getTime() + 60 * 60_000),
      endsAt: new Date(NOW.getTime() + 150 * 60_000),
      answersPublished: false,
      onlineClassId: 'cls-b',
      onlineClass: {
        id: 'cls-b',
        published: true,
        accessMode: 'RESTRICTED',
        allowedGrades: [],
        allowedClasses: ['12B1'],
        members: [],
      },
    });
    const otherClassRunningFixed = makeContest({
      id: 'c-other-running',
      code: 'CLS-B-RUN',
      title: 'Thi đang diễn ra Lớp B',
      startsAt: new Date(NOW.getTime() - 15 * 60_000),
      endsAt: new Date(NOW.getTime() + 75 * 60_000),
      answersPublished: false,
      onlineClassId: 'cls-b',
      onlineClass: {
        id: 'cls-b',
        published: true,
        accessMode: 'RESTRICTED',
        allowedGrades: [],
        allowedClasses: ['12B1'],
        members: [],
      },
    });
    const alwaysOpenContest = makeContest({
      id: 'c-always-open',
      code: 'OPEN-1',
      title: 'Đề mở tự do',
      startsAt: new Date(NOW.getTime() - 86400_000),
      endsAt: ALWAYS_OPEN_END,
      answersPublished: false,
    });

    // Case 1: Non-member tries standalone start while another class has upcoming fixed-window unpublished contest -> 403 without disclosing Class B
    const { db: dbStandalone } = createStartAndCatalogDb({
      contests: [otherClassUpcomingFixed],
    });
    const attemptStandalone = new AttemptService(dbStandalone as unknown as DbService);
    const catalogStandalone = new CatalogService(dbStandalone as unknown as DbService);

    const standaloneErr = await attemptStandalone
      .start('exam-1', 'stu-1', 'SIMULATION', 'key-1')
      .catch((e: unknown) => e);
    expect(standaloneErr).toBeInstanceOf(ForbiddenException);
    expect((standaloneErr as Error).message).toContain('đang được giữ cho kỳ thi chính thức');
    expect((standaloneErr as Error).message).not.toContain('Lớp B');

    await expect(catalogStandalone.detail('exam-1', false, 'stu-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Case 2: Non-member tries always-open contest entry while another class has running fixed-window unpublished contest -> 403
    const { db: dbAlwaysOpen } = createStartAndCatalogDb({
      contests: [otherClassRunningFixed, alwaysOpenContest],
    });
    const attemptAlwaysOpen = new AttemptService(dbAlwaysOpen as unknown as DbService);
    const catalogAlwaysOpen = new CatalogService(dbAlwaysOpen as unknown as DbService);

    await expect(
      attemptAlwaysOpen.start('exam-1', 'stu-1', 'SIMULATION', 'key-2', undefined, 'c-always-open'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      attemptAlwaysOpen.start('exam-1', 'stu-1', 'SIMULATION', 'key-3'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      catalogAlwaysOpen.detail('exam-1', false, 'stu-1', 'c-always-open'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Case 3: Enrolled member of Class A's running fixed-window contest CAN enter even while Class B has staggered upcoming fixed-window contest
    const ownRunningFixed = makeContest({
      id: 'c-own-running',
      code: 'CLS-A-RUN',
      title: 'Thi chính thức Lớp A',
      startsAt: new Date(NOW.getTime() - 20 * 60_000),
      endsAt: new Date(NOW.getTime() + 10 * 60_000), // ends in 10 min, but attempt keeps full 90 min!
      answersPublished: false,
      onlineClassId: 'cls-a',
      onlineClass: {
        id: 'cls-a',
        published: true,
        accessMode: 'RESTRICTED',
        allowedGrades: [],
        allowedClasses: [],
        members: [{ id: 'mem-a' }],
      },
    });
    const { db: dbStaggered, tx: txStaggered } = createStartAndCatalogDb({
      contests: [otherClassUpcomingFixed, ownRunningFixed],
      enrolledClassCount: 1,
    });
    const attemptStaggered = new AttemptService(dbStaggered as unknown as DbService);
    const catalogStaggered = new CatalogService(dbStaggered as unknown as DbService);

    const detailRes = await catalogStaggered.detail('exam-1', false, 'stu-1');
    expect(detailRes.contest?.id).toBe('c-own-running');

    const started = await attemptStaggered.start('exam-1', 'stu-1', 'SIMULATION', 'key-staggered');
    expect(started.id).toBe('att-created');
    expect(txStaggered.examAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contestId: 'c-own-running',
        hardDeadline: null,
        deadline: new Date(NOW.getTime() + 90 * 60_000),
      }),
    });
  });

  it('R4-04-02: CatalogService.list() applies ALWAYS_OPEN_CONTEST_CUTOFF to both upcoming and running queries', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    const contestFindMany = vi
      .fn()
      .mockResolvedValueOnce([{ examId: 'exam-upcoming-only' }])
      .mockResolvedValueOnce([]);
    const db = {
      contest: { findMany: contestFindMany },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'stu-1',
          active: true,
          examAccess: true,
          grade: 12,
          className: '12A1',
        }),
      },
      onlineClassMember: { count: vi.fn().mockResolvedValue(0) },
      exam: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
      $transaction: vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
    };

    const catalog = new CatalogService(db as unknown as DbService);
    await catalog.list({ page: 1, pageSize: 20 }, false, 'stu-1', false);

    expect(contestFindMany).toHaveBeenNthCalledWith(1, {
      where: {
        published: true,
        startsAt: { gt: NOW },
        endsAt: { lt: ALWAYS_OPEN_CONTEST_CUTOFF },
        answersPublished: false,
        examId: { not: null },
      },
      select: { examId: true },
    });
    expect(contestFindMany).toHaveBeenNthCalledWith(2, {
      where: {
        published: true,
        startsAt: { lte: NOW },
        endsAt: { gte: NOW, lt: ALWAYS_OPEN_CONTEST_CUTOFF },
        examId: { not: null },
      },
      select: { examId: true },
    });
    expect(db.exam.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { notIn: ['exam-upcoming-only'] },
        }),
      }),
    );
  });

  it('R4-04-03: RESTRICTED exam shared between non-member OPEN_TO_ALLOWED always-open class contest and enrolled ended virtual contest does NOT falsely lock out the enrolled student', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);

    const nonMemberOpenClassAlwaysOpen = makeContest({
      id: 'c-other-open-always',
      code: 'CLS-OTHER-OPEN',
      title: 'Lớp khác mở tự do',
      startsAt: new Date(NOW.getTime() - 7 * 86400_000),
      endsAt: ALWAYS_OPEN_END,
      answersPublished: false,
      onlineClassId: 'cls-other',
      onlineClass: {
        id: 'cls-other',
        published: true,
        accessMode: 'OPEN_TO_ALLOWED',
        allowedGrades: [],
        allowedClasses: [],
        members: [],
      },
    });
    const enrolledClassVirtual = makeContest({
      id: 'c-own-virtual',
      code: 'CLS-OWN-VIRT',
      title: 'Kỳ thi lớp mình (luyện tập ảo)',
      startsAt: new Date(NOW.getTime() - 3 * 3600_000),
      endsAt: new Date(NOW.getTime() - 60_000),
      allowVirtualAfterEnd: true,
      answersPublished: true,
      onlineClassId: 'cls-own',
      onlineClass: {
        id: 'cls-own',
        published: true,
        accessMode: 'RESTRICTED',
        allowedGrades: [],
        allowedClasses: [],
        members: [{ id: 'mem-own' }],
      },
    });

    const { db, tx } = createStartAndCatalogDb({
      actor: { id: 'stu-1', examAccess: true, grade: 12, className: '12A1' },
      exam: { accessMode: 'RESTRICTED', accessGrants: [] },
      contests: [nonMemberOpenClassAlwaysOpen, enrolledClassVirtual],
      enrolledClassCount: 1,
    });

    const catalog = new CatalogService(db as unknown as DbService);
    const detail = await catalog.detail('exam-1', false, 'stu-1');
    expect(detail.contest?.id).toBe('c-own-virtual');
    expect(detail.modes).toEqual(['SIMULATION', 'PRACTICE']);

    const attempts = new AttemptService(db as unknown as DbService);
    const started = await attempts.start('exam-1', 'stu-1', 'SIMULATION', 'key-r40403');
    expect(started.id).toBe('att-created');
    expect(tx.examAttempt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contestId: 'c-own-virtual',
      }),
    });
  });
});
