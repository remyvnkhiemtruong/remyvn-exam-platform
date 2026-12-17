import { provisionSectioned } from './sectioned-papers.ts';
import { Prisma, PrismaClient } from '@prisma/client';
import { registry, subjects, vsatScoring } from '../../../packages/exam-config/src/index.ts';
import { hashPassword } from '../src/common/security.ts';
import { makePaper } from './fixtures.ts';
const db = new PrismaClient();
const json = (x: unknown) => x as Prisma.InputJsonValue;
async function seed() {
  if (process.env.NODE_ENV === 'production')
    throw new Error(
      'Development seed is forbidden in production. Use a reviewed import and account provisioning workflow.',
    );
  const password = process.env.DEV_STUDENT_PASSWORD,
    other = process.env.DEV_OTHER_PASSWORD;
  if (!password || password.length < 12 || !other || other.length < 12)
    throw new Error(
      'Set DEV_STUDENT_PASSWORD and DEV_OTHER_PASSWORD to distinct passwords of at least 12 characters.',
    );
  if (password === other) throw new Error('Development passwords must differ.');
  for (const type of registry)
    await db.examType.upsert({
      where: { code: type.code },
      create: { code: type.code, slug: type.slug, status: type.status, manifest: json(type) },
      update: { status: type.status, manifest: json(type) },
    });
  for (const s of subjects) {
    await db.subject.upsert({
      where: { slug: s.slug },
      create: { slug: s.slug, name: s.name, typeCode: 'VSAT', config: json(s) },
      update: { config: json(s) },
    });
    const { paper, key } = makePaper(s);
    const id = `vsat-${s.slug}-illustration-2026`;
    await db.exam.upsert({
      where: { id },
      create: {
        id,
        typeCode: 'VSAT',
        subjectSlug: s.slug,
        title: `${s.name} — Đề làm quen V-SAT 01`,
        year: 2026,
        kind: 'ILLUSTRATION',
        difficulty: 'BASIC',
        published: true,
        lifecycleStatus: 'PUBLISHED',
        reviewPolicy: 'AFTER_SUBMISSION',
        answersPublished: false,
        releaseAt: null,
        accessMode: 'OPEN_TO_ALLOWED',
        accessCode: null,
      },
      update: {
        published: true,
        lifecycleStatus: 'PUBLISHED',
        archivedAt: null,
        reviewPolicy: 'AFTER_SUBMISSION',
        answersPublished: false,
        releaseAt: null,
        accessMode: 'OPEN_TO_ALLOWED',
        accessCode: null,
      },
    });
    const existing = await db.examVersion.findUnique({
      where: { examId_version: { examId: id, version: 1 } },
    });
    if (!existing)
      await db.examVersion.create({
        data: {
          id: `${id}-v1`,
          examId: id,
          version: 1,
          structureVersion: '2026-reference-v1',
          uiVersion: '2027-reference-v1',
          minutes: s.minutes,
          maxPoints: s.maxPoints,
          source: 'Tự biên soạn — dữ liệu phát triển, không phải đề thi chính thức.',
          description:
            'Đề làm quen thao tác có đủ bốn phần. Nội dung ở mức cơ bản, chưa thẩm định độ khó hay khả năng đánh giá năng lực.',
          paper: json(paper),
          answerKey: json(key),
          scoringRule: json(vsatScoring),
        },
      });
  }
  await db.$transaction((tx) => provisionSectioned(tx, { resetMetadata: true }), {
    timeout: 30000,
  });
  for (const [username, fullName, pw, googleAccountId, googleEmail] of [
    [
      'student.dev',
      'Học sinh phát triển',
      password,
      'dev-google-student-001',
      'student.dev@local.test',
    ],
    [
      'other.dev',
      'Học sinh kiểm thử quyền truy cập',
      other,
      'dev-google-other-002',
      'other.dev@local.test',
    ],
  ] as const) {
    const passwordHash = await hashPassword(pw);
    await db.user.upsert({
      where: { username },
      create: {
        username,
        fullName,
        passwordHash,
        roles: ['STUDENT'],
        active: true,
        examAccess: true,
        mustChangePassword: false,
        googleAccountId,
        googleEmail,
        googleLinkedAt: new Date(),
      },
      update: {
        fullName,
        passwordHash,
        roles: ['STUDENT'],
        active: true,
        examAccess: true,
        mustChangePassword: false,
        googleAccountId,
        googleEmail,
        googleLinkedAt: new Date(),
      },
    });
  }
  console.log(
    'Seed complete: six exam types, eight subjects, eight introductory papers, two development users. Existing paper snapshots are unchanged.',
  );
}
seed().finally(() => db.$disconnect());
