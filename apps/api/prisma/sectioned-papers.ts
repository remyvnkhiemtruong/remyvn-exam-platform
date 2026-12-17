import type { AnswerKey, Paper, Question, ScoringRule } from '../../../packages/types/src/index.ts';
import { sectionedScoring } from '../../../packages/exam-config/src/index.ts';
import { sectionedConfig, branchChoices } from '../../../packages/exam-config/src/sectioned.ts';
import { content } from './fixtures.ts';
import { banks } from './additional-papers.ts';
import { Prisma } from '@prisma/client';

export const sectionScoring: ScoringRule = sectionedScoring;
export function buildSectionedPaper(code: 'HSA' | 'QDA') {
  const key: AnswerKey = {};
  const questions: Question[] = [];
  const passages: Paper['passages'] = [];
  const choice = (
    id: string,
    number: number,
    section: number,
    prompt: string,
    options: string[],
    correct: string,
    explanation: string,
  ): Question => {
    const shift = number % 4;
    const ordered = [...options.slice(shift), ...options.slice(0, shift)];
    key[id] = { value: String.fromCharCode(65 + ordered.indexOf(correct)), explanation };
    return {
      id,
      number,
      section,
      kind: 'SINGLE_CHOICE',
      prompt: { text: prompt },
      options: ordered.map((text, i) => ({ id: String.fromCharCode(65 + i), content: { text } })),
      maxPoints: 1,
    };
  };
  for (let n = 1; n <= 50; n++) {
    const id = `${code}-math-${n}`;
    const a = n + 1,
      b = (n % 7) + 2;
    const value = n % 3 === 0 ? a * b : n % 3 === 1 ? 2 * a + b : a * a;
    const prompt =
      n % 3 === 0
        ? `Hình hộp chữ nhật có các cạnh ${a}, ${b} và 1. Tính thể tích.`
        : n % 3 === 1
          ? `Cho f(x) = 2x + ${b}. Tính f(${a}).`
          : `Một hình vuông có cạnh ${a}. Tính diện tích.`;
    const explanation =
      n % 3 === 0
        ? `V = ${a} × ${b} × 1 = ${value}.`
        : n % 3 === 1
          ? `Thay x = ${a}: 2 × ${a} + ${b} = ${value}.`
          : `S = ${a}² = ${value}.`;
    if (n > 35) {
      questions.push({
        id,
        number: n,
        section: 1,
        kind: 'SHORT_ANSWER',
        prompt: { text: prompt + ' Không nhập đơn vị.' },
        input: { kind: 'NUMBER', maxLength: 40 },
        maxPoints: 1,
      });
      key[id] = { value: String(value), explanation, normalization: 'NUMBER' };
    } else
      questions.push(
        choice(
          id,
          n,
          1,
          prompt,
          [value, value + 1, value - 1, value + 2].map(String),
          String(value),
          explanation,
        ),
      );
  }
  const facts = content['ngu-van']!;
  for (let n = 51; n <= 100; n++) {
    const fact = facts[(n - 51) % facts.length]!;
    const q = choice(
      `${code}-language-${n}`,
      n,
      2,
      `Chọn cách hiểu đúng về ${fact.term.toLocaleLowerCase('vi-VN')}.`,
      [fact.definition, fact.wrong, 'Chỉ là số thứ tự trang sách', 'Chỉ là giá bán của tác phẩm'],
      fact.definition,
      fact.definition,
    );
    // Five self-authored contexts, each followed by five questions.
    if (n >= 76) {
      const group = Math.floor((n - 76) / 5);
      q.groupId = `${code}-reading-${group}`;
      if ((n - 76) % 5 === 0)
        passages.push({
          id: q.groupId,
          instruction: `Câu ${n}–${n + 4}`,
          content: {
            text: `Nhóm học tập ${group + 1} đọc một văn bản rồi thảo luận về cách tác giả diễn đạt. Mỗi bạn ghi lại thuật ngữ cần tìm hiểu, đối chiếu định nghĩa và dùng một ví dụ của mình để giải thích. Cả nhóm thống nhất rằng ghi nhớ tên gọi cần đi cùng việc hiểu ý nghĩa.`,
          },
          citation: 'Ngữ liệu tự biên soạn.',
        });
    }
    questions.push(q);
  }
  const branches = branchChoices(code).map((branch) => {
    const items: Question[] = [];
    branch.subjects.forEach((slug, index) => {
      const count =
        branch.subjects.length === 1
          ? 50
          : branch.subjects.length === 2
            ? 25
            : index === 2
              ? 16
              : 17;
      const bank =
        banks[slug]?.map(([term, definition, wrong, answer, a, b, c]) => ({
          term,
          definition,
          wrong,
          answer,
          alternatives: [a, b, c],
        })) ?? content[slug]!;
      for (let n = 0; n < count; n++) {
        const number = 101 + items.length;
        const fact = bank[n % bank.length]!;
        const id = `${code}-${branch.id}-${number}`;
        const numeric =
          slug !== 'tieng-anh' &&
          slug !== 'lich-su' &&
          slug !== 'dia-li' &&
          /^-?\d+(?:,\d+)?$/.test(fact.answer);
        if (numeric && n === 3) {
          items.push({
            id,
            number,
            section: 3,
            kind: 'SHORT_ANSWER',
            prompt: { text: `${fact.term}. Nhập kết quả, không nhập đơn vị.` },
            input: { kind: 'NUMBER', maxLength: 40 },
            maxPoints: 1,
          });
          key[id] = { value: fact.answer, normalization: 'NUMBER', explanation: fact.definition };
        } else
          items.push(
            choice(
              id,
              number,
              3,
              `${fact.term}: chọn phương án phù hợp.`,
              [fact.answer, ...fact.alternatives],
              fact.answer,
              fact.definition,
            ),
          );
      }
    });
    return { id: branch.id, title: branch.title, questions: items, passages: [] };
  });
  const cfg = sectionedConfig[code];
  const paper: Paper = {
    questions,
    passages,
    sections: [
      {
        id: 1,
        title: 'TOÁN HỌC VÀ XỬ LÍ SỐ LIỆU',
        instruction: '35 câu trắc nghiệm và 15 câu điền đáp án.',
        maxPoints: 50,
      },
      { id: 2, title: 'VĂN HỌC – NGÔN NGỮ', instruction: '50 câu trắc nghiệm.', maxPoints: 50 },
      {
        id: 3,
        title: 'KHOA HỌC HOẶC TIẾNG ANH',
        instruction: 'Chọn phần thi theo hướng dẫn.',
        maxPoints: 50,
      },
    ],
    sectioned: {
      code,
      minutes: [...cfg.minutes],
      introSeconds: cfg.introSeconds,
      choiceSeconds: cfg.choiceSeconds,
      branches,
    },
  };
  return { code, paper, key };
}
export async function provisionSectioned(
  tx: Prisma.TransactionClient,
  options?: { resetMetadata?: boolean },
) {
  const resetMetadata = options?.resetMetadata ?? process.env.NODE_ENV !== 'production';
  for (const code of ['HSA', 'QDA'] as const) {
    const { paper, key } = buildSectionedPaper(code);
    const slug = `${code.toLowerCase()}-tong-hop`;
    await tx.subject.upsert({
      where: { slug },
      create: { slug, name: code, typeCode: code, config: {} },
      update: {},
    });
    const id = `${code.toLowerCase()}-practice-2026-01`;
    await tx.exam.upsert({
      where: { id },
      create: {
        id,
        typeCode: code,
        subjectSlug: slug,
        title: `${code} – Đề làm quen 01`,
        year: 2026,
        kind: 'PRACTICE',
        difficulty: 'BASIC',
        published: true,
        lifecycleStatus: 'PUBLISHED',
        reviewPolicy: 'NEVER',
        answersPublished: false,
        releaseAt: null,
        accessMode: 'OPEN_TO_ALLOWED',
        accessCode: null,
      },
      update: resetMetadata
        ? {
            published: true,
            lifecycleStatus: 'PUBLISHED',
            archivedAt: null,
            reviewPolicy: 'NEVER',
            answersPublished: false,
            releaseAt: null,
            accessMode: 'OPEN_TO_ALLOWED',
            accessCode: null,
          }
        : {},
    });
    const existing = await tx.examVersion.findUnique({
      where: { examId_version: { examId: id, version: 1 } },
    });
    if (!existing)
      await tx.examVersion.create({
        data: {
          id: `${id}-v1`,
          examId: id,
          version: 1,
          structureVersion: '2026-reference-v1',
          uiVersion: '2025-screenshot-v1',
          minutes: 195,
          maxPoints: 150,
          source: 'Tự biên soạn ngày 27/11/2026.',
          description:
            'Đề cơ bản để làm quen giao diện và chuyển phần. Một số dạng bài lặp lại. Không phải đề thi chính thức; không có câu thử nghiệm.',
          paper: paper as unknown as Prisma.InputJsonValue,
          answerKey: key as unknown as Prisma.InputJsonValue,
          scoringRule: sectionScoring as unknown as Prisma.InputJsonValue,
        },
      });
  }
}
