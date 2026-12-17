import { provisionSectioned } from './sectioned-papers.ts';
import { newExamPapers, provisionNewExams } from './new-exam-papers.ts';
import { Prisma, PrismaClient } from '@prisma/client';
import { registry, subjects, vsatScoring } from '../../../packages/exam-config/src/index.ts';
import { validAnswer } from '../../../packages/exam-core/src/index.ts';
import { hashPassword, verifyPassword } from '../src/common/security.ts';
import { launchPapers } from './launch-papers.ts';

const json = (value: unknown) => value as Prisma.InputJsonValue;
async function main() {
  if (process.env.NODE_ENV !== 'production')
    throw new Error('Production provisioning requires NODE_ENV=production.');
  const accounts = [
    {
      username: process.env.STUDENT_USERNAME ?? 'hocsinh',
      fullName: 'Học sinh dùng thử',
      password: process.env.STUDENT_PASSWORD,
      role: 'STUDENT',
    },
    {
      username: process.env.TEACHER_USERNAME ?? 'giaovien',
      fullName: 'Giáo viên dùng thử',
      password: process.env.TEACHER_PASSWORD,
      role: 'TEACHER',
    },
  ];
  for (const account of accounts) {
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(account.username))
      throw new Error('Invalid provisioning username.');
    if (!account.password || account.password.length < 16)
      throw new Error('Provisioning passwords must have at least 16 characters.');
  }
  if (
    accounts[0]!.username === accounts[1]!.username ||
    accounts[0]!.password === accounts[1]!.password
  )
    throw new Error('Provisioning accounts and passwords must differ.');
  for (const item of launchPapers) {
    const subject = subjects.find((s) => s.slug === item.slug)!;
    if (
      item.paper.questions.length !== subject.questionCount ||
      item.paper.questions.reduce((sum, q) => sum + q.maxPoints, 0) !== 150
    )
      throw new Error('Invalid authored paper capacity.');
    for (const q of item.paper.questions)
      if (!item.key[q.id] || !validAnswer(q, item.key[q.id]!.value))
        throw new Error('Invalid authored answer key.');
  }
  const hashed = await Promise.all(
    accounts.map(async (account) => ({
      ...account,
      passwordHash: await hashPassword(account.password!),
    })),
  );
  const db = new PrismaClient();
  try {
    await db.$transaction(
      async (tx) => {
        // Preserve existing accounts (including after forced password rotation); only reject role mismatches.
        for (const account of hashed) {
          const current = await tx.user.findUnique({ where: { username: account.username } });
          if (!current) continue;
          if (!current.roles.includes(account.role)) {
            throw new Error(
              `Existing account ${account.username} does not have expected role ${account.role}; no changes made.`,
            );
          }
          if (!current.active) {
            console.warn(
              `Existing account ${account.username} is inactive; preserving current account state.`,
            );
          } else if (!(await verifyPassword(account.password!, current.passwordHash))) {
            console.warn(
              `Existing account ${account.username} has a rotated password; preserving existing credentials.`,
            );
          }
        }
        for (const type of registry)
          await tx.examType.upsert({
            where: { code: type.code },
            create: { code: type.code, slug: type.slug, status: type.status, manifest: json(type) },
            update: { status: type.status, manifest: json(type) },
          });
        for (const subject of subjects)
          await tx.subject.upsert({
            where: { slug: subject.slug },
            create: {
              slug: subject.slug,
              name: subject.name,
              typeCode: 'VSAT',
              config: json(subject),
            },
            update: {},
          });
        for (const item of launchPapers) {
          const id = `vsat-${item.slug}-original-01-2026`;
          await tx.exam.upsert({
            where: { id },
            create: {
              id,
              typeCode: 'VSAT',
              subjectSlug: item.slug,
              title: item.title,
              year: 2026,
              kind: 'PRACTICE',
              difficulty: 'BASIC',
              published: true,
              lifecycleStatus: 'PUBLISHED',
            },
            update: {},
          });
          const snapshot = {
            structureVersion: '2026-reference-v1',
            uiVersion: '2027-reference-v1',
            minutes: item.minutes,
            maxPoints: 150,
            source:
              'Tự biên soạn ngày 27/11/2026. Không phải đề minh họa chính thức hay bản sao của Tuyensinh247.',
            description:
              item.slug === 'ngu-van' || item.slug === 'lich-su'
                ? 'Đề luyện tập nguyên gốc theo cấu trúc V-SAT tham khảo. Chưa được chuẩn hóa độ khó. Ngữ văn có bài tự luận chấm tay; chức năng chấm của giáo viên sẽ được bổ sung ở giai đoạn tiếp theo.'
                : 'Đề luyện tập cơ bản tự biên soạn, gồm bốn phần theo cấu trúc V-SAT tham khảo. Có đáp án và giải thích sau khi nộp bài. Chưa được chuẩn hóa độ khó.',
            paper: json(item.paper),
            answerKey: json(item.key),
            scoringRule: json(vsatScoring),
          };
          const existing = await tx.examVersion.findUnique({
            where: { examId_version: { examId: id, version: 1 } },
          });
          if (existing) {
            const stable = (value: unknown): string =>
              JSON.stringify(value, (_key, v) =>
                v && typeof v === 'object' && !Array.isArray(v)
                  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
                  : v,
              );
            for (const field of Object.keys(snapshot) as (keyof typeof snapshot)[])
              if (stable(existing[field]) !== stable(snapshot[field]))
                throw new Error(
                  'Published snapshot differs. Create a new version; never overwrite it.',
                );
          } else
            await tx.examVersion.create({
              data: { id: `${id}-v1`, examId: id, version: 1, ...snapshot },
            });
        }
        await provisionSectioned(tx);
        await provisionNewExams(tx);
        const provisionedExamIds = [
          ...launchPapers.map((item) => `vsat-${item.slug}-original-01-2026`),
          'hsa-practice-2026-01',
          'qda-practice-2026-01',
          ...newExamPapers.map((item) => item.id),
        ];
        await tx.exam.updateMany({
          where: {
            id: { in: provisionedExamIds },
            published: true,
            lifecycleStatus: 'DRAFT',
          },
          data: { lifecycleStatus: 'PUBLISHED' },
        });
        for (const account of hashed) {
          const current = await tx.user.findUnique({ where: { username: account.username } });
          if (!current) {
            const created = await tx.user.create({
              data: {
                username: account.username,
                fullName: account.fullName,
                passwordHash: account.passwordHash,
                roles: [account.role],
              },
            });
            await tx.auditLog.create({
              data: {
                userId: created.id,
                event: 'ACCOUNT_PROVISIONED',
                resourceId: created.id,
                metadata: { role: account.role, source: 'production-bootstrap' },
              },
            });
          }
        }
      },
      { timeout: 30000 },
    );
    console.log(
      `Provisioning verified: student, teacher, ${launchPapers.length} original papers. No development accounts were seeded.`,
    );
  } finally {
    await db.$disconnect();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Provisioning failed.');
  process.exitCode = 1;
});
