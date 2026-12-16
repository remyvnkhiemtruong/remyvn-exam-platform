import { describe, expect, it } from 'vitest';
import {
  ESSAY_PARAGRAPH_RUBRIC,
  buildRubricComment,
  getEssayRubricBand,
} from '../../packages/exam-config/src/index';

describe('ESSAY_PARAGRAPH_RUBRIC (30-point Vietnamese essay rubric)', () => {
  it('sums criteria maxPoints to exactly 30 and covers contiguous bands 0..30', () => {
    const sum = ESSAY_PARAGRAPH_RUBRIC.criteria.reduce((acc, c) => acc + c.maxPoints, 0);
    expect(sum).toBe(30);
    expect(ESSAY_PARAGRAPH_RUBRIC.maxPoints).toBe(30);
    expect(ESSAY_PARAGRAPH_RUBRIC.criteria).toHaveLength(4);
  });

  it('maps boundary scores to the exact rubric band (Mức 1..4)', () => {
    expect(getEssayRubricBand(0).level).toBe(1);
    expect(getEssayRubricBand(10).level).toBe(1);
    expect(getEssayRubricBand(11).level).toBe(2);
    expect(getEssayRubricBand(14).level).toBe(2);
    expect(getEssayRubricBand(15).level).toBe(3);
    expect(getEssayRubricBand(24).level).toBe(3);
    expect(getEssayRubricBand(25).level).toBe(4);
    expect(getEssayRubricBand(30).level).toBe(4);
  });

  it('builds a structured Vietnamese teacher comment from a rubric record', () => {
    const comment = buildRubricComment({
      rubricId: ESSAY_PARAGRAPH_RUBRIC.id,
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
    expect(comment).toContain('28/30 điểm');
    expect(comment).toContain('Mức 4 (25 – 30 điểm)');
    expect(comment).toContain('Xác định đúng vấn đề nghị luận: Mức 4 (3/3đ)');
    expect(comment).toContain('Các ý triển khai: Mức 3 (13/15đ)');
  });
});
