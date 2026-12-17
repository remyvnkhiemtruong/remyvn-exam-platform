import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminController } from '../../apps/api/src/admin/admin.controller';
import {
  AdminService,
  validateAndCanonicalizeRubric,
  type ManualRubricInput,
} from '../../apps/api/src/admin/admin.service';
import type { AuthRequest } from '../../apps/api/src/auth/auth.service';
import type { DbService } from '../../apps/api/src/common/db.service';
import { ESSAY_PARAGRAPH_RUBRIC } from '../../packages/exam-config/src/index';
import type { EssayRubricRecord, Grade, Paper, Question } from '../../packages/types/src/index';

const requireApi = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { BadRequestException, ConflictException, ForbiddenException } = requireApi(
  '@nestjs/common',
) as typeof import('@nestjs/common');

function makeEssayQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q-essay-1',
    number: 21,
    section: 2,
    kind: 'ESSAY',
    prompt: { text: 'Viết đoạn văn nghị luận xã hội.' },
    input: { kind: 'TEXT', maxLength: 5000 },
    maxPoints: 30,
    ...overrides,
  };
}

function makeValidRubricInput(overrides: Partial<ManualRubricInput> = {}): ManualRubricInput {
  return {
    rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
    items: [
      { criterionId: 'form', level: 4, points: 4 },
      { criterionId: 'argument', level: 4, points: 8 },
      { criterionId: 'ideas', level: 3, points: 13 },
      { criterionId: 'topic', level: 4, points: 3 },
    ],
    ...overrides,
  };
}

function createMockDb() {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'att-1' }]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    examAttempt: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({ id: 'att-1' }),
    },
    auditLog: {
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
    },
    notification: {
      create: vi.fn().mockResolvedValue({ id: 'notif-1' }),
    },
    classEnrollmentRequest: {
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    onlineClassMember: {
      upsert: vi.fn().mockResolvedValue({ id: 'mem-1' }),
      create: vi.fn().mockResolvedValue({ id: 'mem-new' }),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({ active: true }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({
        id: 'stu-new',
        username: 'stu.new',
        fullName: 'Học sinh mới',
        roles: ['STUDENT'],
        active: true,
        grade: null,
        className: null,
        examAccess: false,
        createdAt: new Date('2026-12-17T00:00:00Z'),
      }),
    },
    exam: {
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'exam-created-1',
        ...data,
      })),
      update: vi.fn().mockResolvedValue({
        id: 'exam-1',
        title: 'Đề luyện tập cập nhật',
        published: false,
        difficulty: 'STANDARD',
        accessCode: null,
        releaseAt: null,
        updatedAt: new Date('2026-12-17T00:00:00Z'),
      }),
    },
    examVersion: {
      create: vi.fn().mockResolvedValue({ id: 'ver-created-1' }),
    },
    questionBankItem: {
      create: vi.fn().mockResolvedValue({ id: 'qbi-1' }),
      createMany: vi
        .fn()
        .mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
    },
  };

  const db = {
    $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
    onlineClassTeacher: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue({ id: 'oct-1' }),
    },
    user: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    subject: {
      findUnique: vi.fn().mockResolvedValue({
        slug: 'toan',
        name: 'Toán học',
        typeCode: 'VSAT',
      }),
    },
    exam: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    questionBankItem: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    contest: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    examAttempt: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    classEnrollmentRequest: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    studentRoster: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  };

  return { db, tx };
}

function makeStoredAttempt(
  opts: {
    id?: string;
    typeCode?: string;
    gradeRevision?: number;
    existingRubric?: EssayRubricRecord;
    includeSecondEssay?: boolean;
    essay1Points?: number | null;
    essay2Points?: number | null;
  } = {},
) {
  const q1: Question = {
    id: 'q-sc-1',
    number: 1,
    section: 1,
    kind: 'SINGLE_CHOICE',
    prompt: { text: '1 + 1 = ?' },
    options: [
      { id: 'A', content: { text: '2' } },
      { id: 'B', content: { text: '3' } },
    ],
    maxPoints: 6,
  };
  const qEssay1 = makeEssayQuestion({ id: 'q-essay-1', number: 21, section: 2, maxPoints: 30 });
  const qEssay2 = makeEssayQuestion({ id: 'q-essay-2', number: 22, section: 2, maxPoints: 10 });

  const questions: Question[] = opts.includeSecondEssay ? [q1, qEssay1, qEssay2] : [q1, qEssay1];
  const paper: Paper = {
    sections: [
      { id: 1, title: 'Phần I', instruction: '', maxPoints: 6 },
      {
        id: 2,
        title: 'Phần II',
        instruction: '',
        maxPoints: opts.includeSecondEssay ? 40 : 30,
      },
    ],
    passages: [],
    questions,
  };

  const essay1Pts = opts.essay1Points !== undefined ? opts.essay1Points : null;
  const essay2Pts = opts.essay2Points !== undefined ? opts.essay2Points : null;
  const gradeQuestions: Grade['questions'] = [
    {
      questionId: 'q-sc-1',
      section: 1,
      points: 6,
      maxPoints: 6,
      answered: true,
      correct: true,
    },
    {
      questionId: 'q-essay-1',
      section: 2,
      points: essay1Pts,
      maxPoints: 30,
      answered: true,
      correct: essay1Pts === 30 ? true : null,
      ...(opts.existingRubric ? { rubric: opts.existingRubric } : {}),
    },
    ...(opts.includeSecondEssay
      ? [
          {
            questionId: 'q-essay-2',
            section: 2,
            points: essay2Pts,
            maxPoints: 10,
            answered: true,
            correct: null,
          },
        ]
      : []),
  ];

  const pendingManual = gradeQuestions.some((gq) => gq.points === null);
  const grade: Grade & { gradeRevision?: number } = {
    scoringRuleId: 'vsat-raw-2026-v1',
    autoPoints: 6,
    totalPoints: pendingManual
      ? null
      : gradeQuestions.reduce((sum, gq) => sum + (gq.points ?? 0), 0),
    maxPoints: opts.includeSecondEssay ? 46 : 36,
    pendingManual,
    sections: [
      { id: 1, points: 6, maxPoints: 6, pendingManual: false },
      {
        id: 2,
        points: (essay1Pts ?? 0) + (opts.includeSecondEssay ? (essay2Pts ?? 0) : 0),
        maxPoints: opts.includeSecondEssay ? 40 : 30,
        pendingManual,
      },
    ],
    questions: gradeQuestions,
    ...(opts.gradeRevision !== undefined ? { gradeRevision: opts.gradeRevision } : {}),
  };

  return {
    id: opts.id ?? 'att-1',
    userId: 'stu-1',
    status: 'SUBMITTED',
    phase: null,
    grade,
    version: {
      paper,
      exam: {
        id: 'exam-1',
        title: 'Đề thi Ngữ văn mẫu',
        typeCode: opts.typeCode ?? 'VSAT',
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validateAndCanonicalizeRubric', () => {
  it('canonicalizes a valid 4-criteria 30-point rubric order, titles, labels, maxPoints, and band', () => {
    const q = makeEssayQuestion({ maxPoints: 30 });
    const raw: ManualRubricInput = {
      rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
      // Intentionally spoofed client labels/totals and scrambled criterion order
      totalPoints: 999,
      maxPoints: 999,
      bandLevel: 1,
      bandLabel: 'Spoofed Band',
      items: [
        {
          criterionId: 'form',
          criterionTitle: 'Spoofed Form',
          level: 4,
          levelLabel: 'Fake',
          points: 4,
          maxPoints: 99,
        },
        { criterionId: 'argument', level: 4, points: 8 },
        { criterionId: 'ideas', level: 3, points: 13 },
        { criterionId: 'topic', level: 4, points: 3 },
      ],
    };

    const result = validateAndCanonicalizeRubric(q, raw, 28);
    expect(result).toEqual({
      rubricId: 'vsat-paragraph-30',
      totalPoints: 28,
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
          level: 3,
          levelLabel: 'Mức 3',
          points: 13,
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
          level: 4,
          levelLabel: 'Mức 4',
          points: 4,
          maxPoints: 4,
        },
      ],
    });

    // Also accepts level 0 ("Không đạt", 0 points) on 'ideas'
    const zeroResult = validateAndCanonicalizeRubric(
      q,
      {
        rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
        items: [
          { criterionId: 'topic', level: 1, points: 0 },
          { criterionId: 'ideas', level: 0, points: 0 },
          { criterionId: 'argument', level: 1, points: 0 },
          { criterionId: 'form', level: 1, points: 0 },
        ],
      },
      0,
    );
    expect(zeroResult.totalPoints).toBe(0);
    expect(zeroResult.bandLevel).toBe(1);
    expect(zeroResult.items[1]?.levelLabel).toBe('Không đạt');
  });

  it('rejects non-30pt essay, invalid rubricId, missing/duplicate/unknown criteria, invalid level, level-points mismatch (R2-05-005), and sum mismatch', () => {
    const q30 = makeEssayQuestion({ maxPoints: 30 });

    // Non-30pt essay question
    expect(() =>
      validateAndCanonicalizeRubric(
        makeEssayQuestion({ maxPoints: 5 }),
        makeValidRubricInput(),
        28,
      ),
    ).toThrow(BadRequestException);

    // Invalid rubricId
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        makeValidRubricInput({ rubricId: 'unknown-rubric-id' }),
        28,
      ),
    ).toThrow(BadRequestException);

    // Missing criterion (only 3 items)
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'ideas', level: 3, points: 13 },
            { criterionId: 'argument', level: 4, points: 8 },
          ],
        },
        24,
      ),
    ).toThrow(BadRequestException);

    // Duplicate criterionId
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'ideas', level: 3, points: 13 },
            { criterionId: 'argument', level: 4, points: 8 },
          ],
        },
        27,
      ),
    ).toThrow(BadRequestException);

    // Unknown criterionId
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'ideas', level: 3, points: 13 },
            { criterionId: 'argument', level: 4, points: 8 },
            { criterionId: 'creativity_extra', level: 4, points: 4 },
          ],
        },
        28,
      ),
    ).toThrow(BadRequestException);

    // Invalid level for criterion ('topic' only defines levels 1..4, not 0)
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 0, points: 0 },
            { criterionId: 'ideas', level: 3, points: 13 },
            { criterionId: 'argument', level: 4, points: 8 },
            { criterionId: 'form', level: 4, points: 4 },
          ],
        },
        25,
      ),
    ).toThrow(BadRequestException);

    // R2-05-005: item.points !== lvl.points even when within [0, maxPoints]
    // 'ideas' Mức 3 strictly equals 13 points; passing 14 must be rejected!
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'ideas', level: 3, points: 14 },
            { criterionId: 'argument', level: 4, points: 8 },
            { criterionId: 'form', level: 4, points: 4 },
          ],
        },
        29,
      ),
    ).toThrow(/không khớp với Mức 3/i);

    // R2-05-005: 'argument' Mức 3 strictly equals 4 points; passing 6 must be rejected!
    expect(() =>
      validateAndCanonicalizeRubric(
        q30,
        {
          rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
          items: [
            { criterionId: 'topic', level: 4, points: 3 },
            { criterionId: 'ideas', level: 3, points: 13 },
            { criterionId: 'argument', level: 3, points: 6 },
            { criterionId: 'form', level: 4, points: 4 },
          ],
        },
        26,
      ),
    ).toThrow(BadRequestException);

    // Sum mismatch vs enteredScore (rubric sums to 28, enteredScore is 27)
    expect(() => validateAndCanonicalizeRubric(q30, makeValidRubricInput(), 27)).toThrow(
      /Tổng điểm các tiêu chí.*không khớp với điểm đã nhập/i,
    );
  });
});

describe('AdminService.gradeAttemptManual', () => {
  it('rejects expectedRevision mismatch with 409 Conflict (both stored gradeRevision and auditLog fallback)', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    // Case 1: gradeRevision stored in grade JSON = 3, client sends expectedRevision = 2
    tx.examAttempt.findUnique.mockResolvedValueOnce(makeStoredAttempt({ gradeRevision: 3 }));
    await expect(
      service.gradeAttemptManual(
        'adm-1',
        ['ADMIN'],
        'att-1',
        { 'q-essay-1': 25 },
        {},
        {},
        undefined,
        2,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.examAttempt.update).not.toHaveBeenCalled();

    // Case 2: gradeRevision absent in legacy grade JSON -> falls back to auditLog.count (= 2)
    tx.examAttempt.findUnique.mockResolvedValueOnce(makeStoredAttempt());
    tx.auditLog.count.mockResolvedValueOnce(2);
    await expect(
      service.gradeAttemptManual(
        'adm-1',
        ['ADMIN'],
        'att-1',
        { 'q-essay-1': 25 },
        {},
        {},
        undefined,
        1,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.examAttempt.update).not.toHaveBeenCalled();
  });

  it('updates ExamAttempt.pendingManual and emits dynamic Vietnamese notification without English "Rubric"', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    // Two essay questions: grading only the first leaves pendingManual = true and sends no notification
    tx.examAttempt.findUnique.mockResolvedValueOnce(
      makeStoredAttempt({
        id: 'att-thpt',
        typeCode: 'THPT',
        includeSecondEssay: true,
        gradeRevision: 0,
      }),
    );
    const partial = await service.gradeAttemptManual(
      'adm-1',
      ['ADMIN'],
      'att-thpt',
      { 'q-essay-1': 28 },
      { 'q-essay-1': 'Bài viết tốt.' },
      { 'q-essay-1': makeValidRubricInput() },
      'Chấm câu 21',
      0,
    );

    expect(partial.gradeRevision).toBe(1);
    expect(partial.grade.pendingManual).toBe(true);
    expect(partial.grade.totalPoints).toBeNull();
    expect(tx.examAttempt.update).toHaveBeenCalledWith({
      where: { id: 'att-thpt' },
      data: expect.objectContaining({ pendingManual: true }),
    });
    expect(tx.notification.create).not.toHaveBeenCalled();

    // Now grade the second essay question -> pendingManual becomes false and emits /thpt/results/att-thpt
    tx.examAttempt.findUnique.mockResolvedValueOnce(
      makeStoredAttempt({
        id: 'att-thpt',
        typeCode: 'THPT',
        includeSecondEssay: true,
        essay1Points: 28,
        essay2Points: null,
        gradeRevision: 1,
      }),
    );
    const complete = await service.gradeAttemptManual(
      'adm-1',
      ['ADMIN'],
      'att-thpt',
      { 'q-essay-2': 8.5 },
      {},
      {},
      undefined,
      1,
    );

    expect(complete.gradeRevision).toBe(2);
    expect(complete.grade.pendingManual).toBe(false);
    expect(complete.grade.totalPoints).toBe(42.5);
    expect(tx.examAttempt.update).toHaveBeenLastCalledWith({
      where: { id: 'att-thpt' },
      data: expect.objectContaining({ pendingManual: false }),
    });
    expect(tx.notification.create).toHaveBeenCalledTimes(1);
    const notif = (
      tx.notification.create.mock.calls[0]?.[0] as {
        data: { userId: string; type: string; title: string; body: string; href: string };
      }
    ).data;
    expect(notif.userId).toBe('stu-1');
    expect(notif.type).toBe('ESSAY_GRADED');
    expect(notif.href).toBe('/thpt/results/att-thpt');
    expect(notif.title).not.toMatch(/rubric/i);
    expect(notif.body).not.toMatch(/rubric/i);
    expect(notif.body).toContain('tiêu chí chấm điểm');
    expect(notif.body).toContain('42.5');
  });

  it('clears stale rubric when rubrics[qId] is null or omitted during score update', async () => {
    const existingRubric = validateAndCanonicalizeRubric(
      makeEssayQuestion(),
      makeValidRubricInput(),
      28,
    );

    // Case 1: rubrics['q-essay-1'] is explicitly null
    const { db: db1, tx: tx1 } = createMockDb();
    const svc1 = new AdminService(db1 as unknown as DbService);
    tx1.examAttempt.findUnique.mockResolvedValueOnce(
      makeStoredAttempt({
        id: 'att-vsat',
        typeCode: 'VSAT',
        essay1Points: 28,
        existingRubric,
        gradeRevision: 1,
      }),
    );
    const resNull = await svc1.gradeAttemptManual(
      'adm-1',
      ['ADMIN'],
      'att-vsat',
      { 'q-essay-1': 24 },
      {},
      { 'q-essay-1': null },
      'Điều chỉnh thủ công',
      1,
    );
    const qAfterNull = resNull.grade.questions.find((gq) => gq.questionId === 'q-essay-1');
    expect(qAfterNull?.points).toBe(24);
    expect(qAfterNull?.rubric).toBeUndefined();
    expect(tx1.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        href: '/vsat/results/att-vsat',
        title: 'Điểm bài tự luận của bạn đã được cập nhật',
      }),
    });

    // Case 2: rubrics omitted ({}) when updating score
    const { db: db2, tx: tx2 } = createMockDb();
    const svc2 = new AdminService(db2 as unknown as DbService);
    tx2.examAttempt.findUnique.mockResolvedValueOnce(
      makeStoredAttempt({
        id: 'att-hsca',
        typeCode: 'HSCA',
        essay1Points: 28,
        existingRubric,
        gradeRevision: 2,
      }),
    );
    const resOmitted = await svc2.gradeAttemptManual(
      'adm-1',
      ['ADMIN'],
      'att-hsca',
      { 'q-essay-1': 20 },
      {},
      {},
      undefined,
      2,
    );
    const qAfterOmitted = resOmitted.grade.questions.find((gq) => gq.questionId === 'q-essay-1');
    expect(qAfterOmitted?.points).toBe(20);
    expect(qAfterOmitted?.rubric).toBeUndefined();
    expect(tx2.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        href: '/hsca/results/att-hsca',
      }),
    });
  });

  it('forbids TEACHER from grading attempts outside their assigned classes (403)', async () => {
    const { db } = createMockDb();
    const service = new AdminService(db as unknown as DbService);
    db.onlineClassTeacher.findMany.mockResolvedValueOnce([]);

    await expect(
      service.gradeAttemptManual('tch-1', ['TEACHER'], 'att-other', { 'q-essay-1': 20 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe('AdminService.reviewEnrollmentRequest & bulkReviewEnrollmentRequests', () => {
  function makeReqRow(
    overrides: Partial<{
      id: string;
      userId: string;
      classId: string;
      active: boolean;
      teacherIds: string[];
    }> = {},
  ) {
    return {
      id: overrides.id ?? 'req-1',
      userId: overrides.userId ?? 'stu-1',
      classId: overrides.classId ?? 'cls-1',
      status: 'PENDING',
      user: {
        id: overrides.userId ?? 'stu-1',
        username: '12a1.sv1',
        fullName: 'Học sinh 1',
        active: overrides.active ?? true,
      },
      onlineClass: {
        id: overrides.classId ?? 'cls-1',
        title: 'Lớp Toán 12',
        teachers: (overrides.teacherIds ?? ['tch-owner']).map((userId) => ({ userId })),
      },
    };
  }

  it('throws 409 Conflict when atomic PENDING CAS fails on double-review', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(makeReqRow());
    tx.user.findUnique.mockResolvedValueOnce({ active: true });
    tx.classEnrollmentRequest.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.reviewEnrollmentRequest('adm-1', ['ADMIN'], 'req-1', 'APPROVE'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(tx.classEnrollmentRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'req-1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', reviewedById: 'adm-1' }),
    });
    expect(tx.onlineClassMember.upsert).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('blocks approving an inactive student with 400 BadRequestException while allowing rejection', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(makeReqRow({ active: false }));
    tx.user.findUnique.mockResolvedValueOnce({ active: false });

    await expect(
      service.reviewEnrollmentRequest('adm-1', ['ADMIN'], 'req-1', 'APPROVE'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.classEnrollmentRequest.updateMany).not.toHaveBeenCalled();

    // Rejecting an inactive student is still permitted
    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(makeReqRow({ active: false }));
    tx.classEnrollmentRequest.updateMany.mockResolvedValueOnce({ count: 1 });
    const rejected = await service.reviewEnrollmentRequest(
      'adm-1',
      ['ADMIN'],
      'req-1',
      'REJECT',
      'Tài khoản đã ngưng hoạt động',
    );
    expect(rejected).toEqual({ id: 'req-1', status: 'REJECTED' });
    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'stu-1',
        type: 'SYSTEM',
        body: 'Tài khoản đã ngưng hoạt động',
      }),
    });
  });

  it('enforces TEACHER class ownership (403 for non-owner, allows assigned teacher)', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    // Non-owner TEACHER -> 403
    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(
      makeReqRow({ teacherIds: ['tch-other'] }),
    );
    await expect(
      service.reviewEnrollmentRequest('tch-intruder', ['TEACHER'], 'req-1', 'APPROVE'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.classEnrollmentRequest.updateMany).not.toHaveBeenCalled();

    // Assigned TEACHER -> succeeds
    tx.classEnrollmentRequest.findUnique.mockResolvedValueOnce(
      makeReqRow({ teacherIds: ['tch-owner'] }),
    );
    tx.user.findUnique.mockResolvedValueOnce({ active: true });
    tx.classEnrollmentRequest.updateMany.mockResolvedValueOnce({ count: 1 });

    const approved = await service.reviewEnrollmentRequest(
      'tch-owner',
      ['TEACHER'],
      'req-1',
      'APPROVE',
    );
    expect(approved).toEqual({ id: 'req-1', status: 'APPROVED' });
    expect(tx.onlineClassMember.upsert).toHaveBeenCalledWith({
      where: { classId_userId: { classId: 'cls-1', userId: 'stu-1' } },
      create: { classId: 'cls-1', userId: 'stu-1' },
      update: {},
    });
  });

  it('bulkReviewEnrollmentRequests enforces TEACHER ownership (403) and aggregates partial CAS conflicts cleanly', async () => {
    // Part 1: TEACHER requesting bulk approval that includes an unowned class -> 403 upfront
    const { db: dbTeacher } = createMockDb();
    const teacherSvc = new AdminService(dbTeacher as unknown as DbService);
    dbTeacher.onlineClassTeacher.findMany.mockResolvedValueOnce([{ classId: 'cls-owned' }]);
    dbTeacher.classEnrollmentRequest.findMany.mockResolvedValueOnce([
      { id: 'r1', classId: 'cls-owned' },
      { id: 'r2', classId: 'cls-foreign' },
    ]);

    await expect(
      teacherSvc.bulkReviewEnrollmentRequests('tch-1', ['TEACHER'], ['r1', 'r2'], 'APPROVE'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(dbTeacher.$transaction).not.toHaveBeenCalled();

    // Part 2: ADMIN bulk review with duplicate IDs, one succeeding and one failing CAS 409
    const { db: dbAdmin, tx: txAdmin } = createMockDb();
    const adminSvc = new AdminService(dbAdmin as unknown as DbService);

    txAdmin.classEnrollmentRequest.findUnique
      .mockResolvedValueOnce(makeReqRow({ id: 'r1', userId: 'stu-1' }))
      .mockResolvedValueOnce(makeReqRow({ id: 'r2', userId: 'stu-2' }));
    txAdmin.user.findUnique.mockResolvedValue({ active: true });
    txAdmin.classEnrollmentRequest.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const bulkRes = await adminSvc.bulkReviewEnrollmentRequests(
      'adm-1',
      ['ADMIN'],
      ['r1', 'r1', 'r2'],
      'APPROVE',
    );
    expect(bulkRes).toEqual({
      action: 'APPROVE',
      processed: 1,
      skipped: 1,
      succeededIds: ['r1'],
      failed: [{ id: 'r2', reason: 'Yêu cầu này đã được xử lý trước đó.' }],
    });
  });
});

describe('Admin-only RBAC boundaries (bulkSetExamAccess & listRoster)', () => {
  it('AdminService.bulkSetExamAccess strictly rejects TEACHER with 403 and updates only pure students for ADMIN', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    await expect(
      service.bulkSetExamAccess('tch-1', ['TEACHER'], { examAccess: true, grade: 12 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    tx.user.updateMany.mockResolvedValueOnce({ count: 15 });
    const ok = await service.bulkSetExamAccess('adm-1', ['ADMIN'], {
      examAccess: true,
      className: '12a1',
    });
    expect(ok).toEqual({ affected: 15, examAccess: true });
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: {
        roles: { has: 'STUDENT' },
        NOT: { roles: { hasSome: ['ADMIN', 'TEACHER'] } },
        className: { equals: '12A1', mode: 'insensitive' },
      },
      data: { examAccess: true },
    });
  });

  it('AdminController.bulkSetExamAccess and listRoster strictly reject TEACHER with 403 without invoking AdminService', () => {
    const stubService = {
      bulkSetExamAccess: vi.fn().mockResolvedValue({ affected: 3, examAccess: true }),
      listStudentRoster: vi.fn().mockResolvedValue({ total: 0, items: [] }),
    };
    const controller = new AdminController(stubService as unknown as AdminService);

    const teacherReq = {
      user: { id: 'tch-1', roles: ['TEACHER'] },
    } as unknown as AuthRequest;
    const adminReq = {
      user: { id: 'adm-1', roles: ['ADMIN'] },
    } as unknown as AuthRequest;

    expect(() =>
      controller.bulkSetExamAccess(teacherReq, { examAccess: true, allStudents: true }),
    ).toThrow(ForbiddenException);
    expect(() => controller.listRoster(teacherReq, { page: '1', pageSize: '30' })).toThrow(
      ForbiddenException,
    );
    expect(stubService.bulkSetExamAccess).not.toHaveBeenCalled();
    expect(stubService.listStudentRoster).not.toHaveBeenCalled();

    // ADMIN calls succeed and forward normalized inputs
    void controller.bulkSetExamAccess(adminReq, { examAccess: true, className: '12a1' });
    expect(stubService.bulkSetExamAccess).toHaveBeenCalledWith('adm-1', ['ADMIN'], {
      examAccess: true,
      className: '12A1',
    });

    void controller.listRoster(adminReq, { q: 'An', page: '2', pageSize: '20' });
    expect(stubService.listStudentRoster).toHaveBeenCalledWith({
      q: 'An',
      page: 2,
      pageSize: 20,
    });
  });

  it('AdminService.createUser rejects TEACHER assigning grade or className with 403 while permitting plain class student creation', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    const baseInput = {
      username: 'stu.new',
      fullName: 'Học sinh mới',
      password: 'Password123!',
      roles: ['STUDENT'],
      onlineClassId: 'cls-owned',
    };

    // TEACHER passing grade -> 403
    await expect(
      service.createUser('tch-1', ['TEACHER'], { ...baseInput, grade: 12 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER passing className -> 403
    await expect(
      service.createUser('tch-1', ['TEACHER'], { ...baseInput, className: '12A1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER passing both grade & className -> 403
    await expect(
      service.createUser('tch-1', ['TEACHER'], {
        ...baseInput,
        grade: 12,
        className: '12A1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER creating a plain student inside their owned class without grade/className succeeds
    const created = await service.createUser('tch-1', ['TEACHER'], baseInput);
    expect(created.username).toBe('stu.new');
    expect(created.examAccess).toBe(false);
    expect(tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        grade: null,
        className: null,
        examAccess: false,
      }),
    });
  });

  it('AdminService.updateExam rejects TEACHER changing reviewPolicy or mutating published/non-DRAFT exams with 403', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    const makeExamRow = (
      overrides: Partial<{
        id: string;
        title: string;
        kind: string;
        difficulty: string;
        published: boolean;
        lifecycleStatus: string;
        answersPublished: boolean;
        reviewPolicy: string;
        releaseAt: Date | null;
        accessCode: string | null;
        updatedAt: Date;
      }> = {},
    ) => ({
      id: 'exam-1',
      title: 'Đề luyện tập Toán',
      kind: 'PRACTICE',
      difficulty: 'STANDARD',
      published: false,
      lifecycleStatus: 'DRAFT',
      answersPublished: false,
      reviewPolicy: 'AFTER_SUBMISSION',
      releaseAt: null,
      accessCode: null,
      updatedAt: new Date('2026-12-17T00:00:00Z'),
      ...overrides,
    });

    // TEACHER updating reviewPolicy on a DRAFT exam -> 403
    db.exam.findUnique.mockResolvedValueOnce(makeExamRow());
    await expect(
      service.updateExam('tch-1', ['TEACHER'], 'exam-1', { reviewPolicy: 'NEVER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER updating title on a published exam -> 403
    db.exam.findUnique.mockResolvedValueOnce(
      makeExamRow({ published: true, lifecycleStatus: 'PUBLISHED' }),
    );
    await expect(
      service.updateExam('tch-1', ['TEACHER'], 'exam-1', { title: 'Đổi tên đề đã phát hành' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER updating title on a non-DRAFT exam (REVIEW / APPROVED) -> 403
    for (const lifecycleStatus of ['REVIEW', 'APPROVED', 'ARCHIVED'] as const) {
      db.exam.findUnique.mockResolvedValueOnce(makeExamRow({ published: false, lifecycleStatus }));
      await expect(
        service.updateExam('tch-1', ['TEACHER'], 'exam-1', { title: `Sửa đề ${lifecycleStatus}` }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(db.$transaction).not.toHaveBeenCalled();

    // TEACHER updating metadata on an unpublished DRAFT exam succeeds
    db.exam.findUnique.mockResolvedValueOnce(makeExamRow());
    const draftUpdated = await service.updateExam('tch-1', ['TEACHER'], 'exam-1', {
      title: 'Đề luyện tập cập nhật',
    });
    expect(draftUpdated.id).toBe('exam-1');
    expect(tx.exam.update).toHaveBeenCalledTimes(1);

    // ADMIN updating reviewPolicy on a published exam succeeds
    db.exam.findUnique.mockResolvedValueOnce(
      makeExamRow({ published: true, lifecycleStatus: 'PUBLISHED' }),
    );
    tx.exam.update.mockResolvedValueOnce(
      makeExamRow({
        published: true,
        lifecycleStatus: 'PUBLISHED',
        reviewPolicy: 'AT_TIME',
      }),
    );
    const adminUpdated = await service.updateExam('adm-1', ['ADMIN'], 'exam-1', {
      reviewPolicy: 'AT_TIME',
    });
    expect(adminUpdated.published).toBe(true);
    expect(tx.exam.update).toHaveBeenCalledTimes(2);
  });
});

describe('Question Bank confidentiality & pilot-question isolation (R4-03-001)', () => {
  const scoredQ: Question = {
    id: 'q-scored',
    number: 1,
    section: 1,
    kind: 'SINGLE_CHOICE',
    prompt: { text: '2 + 2 bằng bao nhiêu?' },
    options: [
      { id: 'A', content: { text: '4' } },
      { id: 'B', content: { text: '5' } },
    ],
    maxPoints: 6,
  };

  const pilotQ: Question = {
    id: 'q-pilot',
    number: 2,
    section: 1,
    kind: 'SINGLE_CHOICE',
    prompt: { text: 'Câu hỏi thử nghiệm (không tính điểm).' },
    options: [
      { id: 'A', content: { text: 'Đúng' } },
      { id: 'B', content: { text: 'Sai' } },
    ],
    maxPoints: 6,
    isPilot: true,
  };

  const zeroPointQ: Question = {
    id: 'q-zero',
    number: 3,
    section: 1,
    kind: 'SINGLE_CHOICE',
    prompt: { text: 'Câu hỏi 0 điểm.' },
    options: [
      { id: 'A', content: { text: 'Có' } },
      { id: 'B', content: { text: 'Không' } },
    ],
    maxPoints: 0,
  };

  const zeroPilotQ: Question = {
    ...zeroPointQ,
    isPilot: true,
  };

  const mixedPaper: Paper = {
    sections: [{ id: 1, title: 'Phần I', instruction: '', maxPoints: 6 }],
    passages: [],
    questions: [scoredQ, pilotQ, zeroPointQ],
  };

  const importablePaper: Paper = {
    sections: [{ id: 1, title: 'Phần I', instruction: '', maxPoints: 6 }],
    passages: [],
    questions: [scoredQ, pilotQ, zeroPilotQ],
  };

  const mixedKey = {
    'q-scored': { value: 'A', explanation: '2 + 2 = 4' },
    'q-pilot': { value: 'A', explanation: 'Câu thử nghiệm' },
    'q-zero': { value: 'A', explanation: '0 điểm' },
  };

  it('syncBankFromExistingExams queries only published non-archived non-confidential exams and skips pilot/0-point questions', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    db.exam.findMany.mockResolvedValueOnce([
      {
        id: 'exam-practice-pub',
        typeCode: 'VSAT',
        subjectSlug: 'toan',
        title: 'Đề luyện tập công khai',
        difficulty: 'STANDARD',
        versions: [
          {
            id: 'ver-1',
            paper: mixedPaper,
            answerKey: mixedKey,
          },
        ],
      },
    ]);

    const result = await service.syncBankFromExistingExams('adm-1');

    expect(db.exam.findMany).toHaveBeenCalledWith({
      where: {
        published: true,
        lifecycleStatus: { not: 'ARCHIVED' },
        kind: { notIn: ['OFFICIAL', 'INTERNAL'] },
      },
      include: {
        versions: { orderBy: { version: 'desc' }, take: 1 },
      },
    });
    expect(result).toEqual({ added: 1, skipped: 2 });
    expect(tx.questionBankItem.create).toHaveBeenCalledTimes(1);
    expect(tx.questionBankItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subjectSlug: 'toan',
        maxPoints: 6,
        prompt: scoredQ.prompt,
      }),
    });
  });

  it('importExam never writes QuestionBankItem rows for OFFICIAL, INTERNAL, or unpublished exams and skips pilot/0-point questions for published PRACTICE', async () => {
    const { db, tx } = createMockDb();
    const service = new AdminService(db as unknown as DbService);

    const baseImport = {
      title: 'Đề kiểm tra bảo mật',
      typeCode: 'VSAT',
      subjectSlug: 'toan',
      year: 2026,
      difficulty: 'STANDARD',
      minutes: 90,
      alsoSaveToBank: true,
      paper: importablePaper,
      answerKey: mixedKey,
    };

    // OFFICIAL published exam -> 0 savedToBank, createMany not called
    const officialRes = await service.importExam('adm-1', ['ADMIN'], {
      ...baseImport,
      kind: 'OFFICIAL',
      published: true,
    });
    expect(officialRes.savedToBank).toBe(0);
    expect(tx.questionBankItem.createMany).not.toHaveBeenCalled();

    // INTERNAL published exam -> 0 savedToBank, createMany not called
    const internalRes = await service.importExam('adm-1', ['ADMIN'], {
      ...baseImport,
      kind: 'INTERNAL',
      published: true,
    });
    expect(internalRes.savedToBank).toBe(0);
    expect(tx.questionBankItem.createMany).not.toHaveBeenCalled();

    // Unpublished PRACTICE exam -> 0 savedToBank, createMany not called
    const draftPracticeRes = await service.importExam('adm-1', ['ADMIN'], {
      ...baseImport,
      kind: 'PRACTICE',
      published: false,
    });
    expect(draftPracticeRes.savedToBank).toBe(0);
    expect(tx.questionBankItem.createMany).not.toHaveBeenCalled();

    // Published PRACTICE exam with alsoSaveToBank: true -> only scoredQ is saved (pilot & 0-point skipped)
    const publishedPracticeRes = await service.importExam('adm-1', ['ADMIN'], {
      ...baseImport,
      kind: 'PRACTICE',
      published: true,
    });
    expect(publishedPracticeRes.savedToBank).toBe(1);
    expect(tx.questionBankItem.createMany).toHaveBeenCalledTimes(1);
    const createdRows = (
      tx.questionBankItem.createMany.mock.calls[0]?.[0] as {
        data: Array<{ prompt: { text: string }; maxPoints: number }>;
      }
    ).data;
    expect(createdRows).toHaveLength(1);
    expect(createdRows[0]?.prompt.text).toBe(scoredQ.prompt.text);
    expect(createdRows[0]?.maxPoints).toBe(6);
  });

  it('AdminController.importExam defaults alsoSaveToBank to false when omitted', () => {
    const stubService = {
      importExam: vi.fn().mockResolvedValue({ id: 'exam-1', savedToBank: 0 }),
    };
    const controller = new AdminController(stubService as unknown as AdminService);
    const adminReq = {
      user: { id: 'adm-1', roles: ['ADMIN'] },
    } as unknown as AuthRequest;

    void controller.importExam(adminReq, {
      title: 'Đề chính thức mặc định an toàn',
      subjectSlug: 'toan',
      kind: 'OFFICIAL',
      published: true,
      paper: mixedPaper,
      answerKey: mixedKey,
    });

    expect(stubService.importExam).toHaveBeenCalledWith(
      'adm-1',
      ['ADMIN'],
      expect.objectContaining({
        kind: 'OFFICIAL',
        alsoSaveToBank: false,
      }),
    );
  });
});
