import type { EssayRubricRecord } from '../../types/src/index.ts';

export interface EssayRubricLevel {
  level: 4 | 3 | 2 | 1 | 0;
  label: string;
  points: number;
  description: string;
}

export interface EssayRubricCriterion {
  id: string;
  group: string;
  title: string;
  maxPoints: number;
  levels: EssayRubricLevel[];
}

export interface EssayRubricDefinition {
  id: string;
  title: string;
  maxPoints: number;
  bands: Array<{ level: 4 | 3 | 2 | 1; label: string; min: number; max: number }>;
  criteria: EssayRubricCriterion[];
}

/**
 * Rubric chấm đoạn văn nghị luận V-SAT Ngữ văn (Câu 21 — 30 điểm)
 * Theo biểu mẫu chuẩn rubric đoạn văn.
 */
export const ESSAY_PARAGRAPH_RUBRIC: EssayRubricDefinition = {
  id: 'vsat-paragraph-30',
  title: 'Rubric chấm đoạn văn nghị luận (30 điểm)',
  maxPoints: 30,
  bands: [
    { level: 4, label: 'Mức 4 (25 – 30 điểm)', min: 25, max: 30 },
    { level: 3, label: 'Mức 3 (15 – 24 điểm)', min: 15, max: 24 },
    { level: 2, label: 'Mức 2 (11 – 14 điểm)', min: 11, max: 14 },
    { level: 1, label: 'Mức 1 (0 – 10 điểm)', min: 0, max: 10 },
  ],
  criteria: [
    {
      id: 'topic',
      group: 'I. Nội dung kiến thức (18 điểm)',
      title: 'Xác định đúng vấn đề nghị luận',
      maxPoints: 3,
      levels: [
        {
          level: 4,
          label: 'Mức 4',
          points: 3,
          description: 'Xác định đúng vấn đề nghị luận.',
        },
        {
          level: 3,
          label: 'Mức 3',
          points: 3,
          description: 'Xác định đúng vấn đề nhưng chưa đầy đủ.',
        },
        {
          level: 2,
          label: 'Mức 2',
          points: 3,
          description: 'Xác định được một phần vấn đề, còn chung chung.',
        },
        {
          level: 1,
          label: 'Mức 1',
          points: 0,
          description: 'Không xác định được hoặc xác định sai vấn đề nghị luận.',
        },
      ],
    },
    {
      id: 'ideas',
      group: 'I. Nội dung kiến thức (18 điểm)',
      title: 'Các ý triển khai',
      maxPoints: 15,
      levels: [
        {
          level: 4,
          label: 'Mức 4',
          points: 15,
          description:
            'Nêu đủ 03 ý trong ý 1 (ý 1.1, 1.2, 1.3) và nêu được 01 ý trong ý 2 (ý 2.1, 2.2, 2.3) ở mục “b. Yêu cầu cụ thể” của Đáp án.',
        },
        {
          level: 3,
          label: 'Mức 3',
          points: 13,
          description: 'Nêu được 02 ý trong ý 1 và 01 ý trong ý 2.',
        },
        {
          level: 2,
          label: 'Mức 2',
          points: 11,
          description:
            'Nêu được 01 ý trong ý 1 và 01 ý trong ý 2; hoặc nêu được 03 ý trong ý 1; hoặc nêu được 03 ý trong ý 2.',
        },
        {
          level: 1,
          label: 'Mức 1',
          points: 10,
          description:
            'Nêu được 01 ý trong ý 1; hoặc nêu được 01 ý trong ý 2; hoặc nêu được 02 ý trong ý 2.',
        },
        {
          level: 0,
          label: 'Không đạt',
          points: 0,
          description: 'Bỏ trống, lạc đề hoặc không nêu được ý triển khai nào theo yêu cầu.',
        },
      ],
    },
    {
      id: 'argument',
      group: 'II. Kĩ năng phân tích và lập luận (8 điểm)',
      title: 'Kĩ năng phân tích và lập luận',
      maxPoints: 8,
      levels: [
        {
          level: 4,
          label: 'Mức 4',
          points: 8,
          description:
            'Trình bày được quan điểm của bản thân; lựa chọn được thao tác nghị luận phù hợp; lập luận chặt chẽ, logic, có 01 bằng chứng thuyết phục.',
        },
        {
          level: 3,
          label: 'Mức 3',
          points: 4,
          description: 'Đáp ứng được 02 trong 03 yêu cầu như Mức 4.',
        },
        {
          level: 2,
          label: 'Mức 2',
          points: 0,
          description: 'Đáp ứng được 01 trong 03 yêu cầu như Mức 4.',
        },
        {
          level: 1,
          label: 'Mức 1',
          points: 0,
          description: 'Không đáp ứng được yêu cầu nào như Mức 4.',
        },
      ],
    },
    {
      id: 'form',
      group: 'III. Hình thức, ngôn ngữ và sáng tạo (4 điểm)',
      title: 'Hình thức, ngôn ngữ và sáng tạo',
      maxPoints: 4,
      levels: [
        {
          level: 4,
          label: 'Mức 4',
          points: 4,
          description:
            'Bảo đảm cách thức trình bày đoạn văn; dung lượng 200 ± 50 chữ; hành văn trong sáng, giàu cảm xúc, đúng ngữ pháp, không lỗi chính tả, trình bày sạch đẹp; sáng tạo (ý đột phá, thuyết phục, diễn đạt tinh tế, độc đáo).',
        },
        {
          level: 3,
          label: 'Mức 3',
          points: 4,
          description: 'Thí sinh đáp ứng được 03 trong 04 yêu cầu như Mức 4.',
        },
        {
          level: 2,
          label: 'Mức 2',
          points: 0,
          description: 'Thí sinh đáp ứng được 02 trong 04 yêu cầu như Mức 4.',
        },
        {
          level: 1,
          label: 'Mức 1',
          points: 0,
          description: 'Thí sinh đáp ứng được 01 trong 04 yêu cầu như Mức 4.',
        },
      ],
    },
  ],
};

export function getEssayRubricBand(
  totalPoints: number,
  rubric: EssayRubricDefinition = ESSAY_PARAGRAPH_RUBRIC,
): { level: 4 | 3 | 2 | 1; label: string } {
  const safe = Number.isFinite(totalPoints)
    ? Math.max(0, Math.min(rubric.maxPoints, totalPoints))
    : 0;
  const sortedDesc = [...rubric.bands].sort((a, b) => b.min - a.min);
  const matched =
    sortedDesc.find((b) => safe >= b.min) ??
    sortedDesc[sortedDesc.length - 1]!;
  return { level: matched.level, label: matched.label };
}

export function buildRubricComment(
  record: EssayRubricRecord,
  rubric: EssayRubricDefinition = ESSAY_PARAGRAPH_RUBRIC,
): string {
  const lines = record.items.map((item) => {
    const crit = rubric.criteria.find((c) => c.id === item.criterionId);
    const lvl = crit?.levels.find((l) => l.level === item.level);
    const title = crit?.title ?? item.criterionTitle;
    const lvlLabel = lvl?.label ?? item.levelLabel;
    return `- ${title}: ${lvlLabel} (${item.points}/${item.maxPoints}đ)${lvl ? ` — ${lvl.description}` : ''}`;
  });
  return `Đánh giá theo Rubric — Tổng ${record.totalPoints}/${record.maxPoints} điểm (${record.bandLabel}):\n${lines.join('\n')}`;
}
