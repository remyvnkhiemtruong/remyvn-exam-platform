import { describe, it, expect } from 'vitest';
import { subjects, vsatScoring } from '../../packages/exam-config/src/index.ts';
import { makePaper } from '../../apps/api/prisma/fixtures.ts';
import { gradePaper } from '../../apps/api/src/scoring/vsat/score.ts';
describe('unanswered paper', () => {
  it('preserves manual grading as pending and gives no points for blank objective answers', () => {
    const { paper, key } = makePaper(subjects.find((s) => s.slug === 'ngu-van')!);
    const grade = gradePaper(paper, key, {}, vsatScoring);
    expect(grade.autoPoints).toBe(0);
    expect(grade.totalPoints).toBeNull();
    expect(grade.sections[3]?.pendingManual).toBe(true);
  });
});
