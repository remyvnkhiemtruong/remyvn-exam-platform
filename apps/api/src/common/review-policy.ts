import { advanceDue } from '../../../../packages/exam-core/src/sections.ts';
import type { Paper, SectionPhase } from '../../../../packages/types/src/index.ts';
import type { DbService } from './db.service.ts';

export const ALWAYS_OPEN_CONTEST_CUTOFF = new Date('2090-01-01T00:00:00.000Z');
export const ATTEMPT_SAVE_GRACE_MS = 3_000;

export function isAlwaysOpenContestEnd(endsAt: Date): boolean {
  return endsAt.getTime() >= ALWAYS_OPEN_CONTEST_CUTOFF.getTime();
}

export interface ReviewPolicyExam {
  id: string;
  reviewPolicy: string;
  answersPublished: boolean;
  releaseAt: Date | null;
}

/**
 * Single authoritative answer-review visibility check shared across
 * AttemptService (result/review) and DiscussionService (question doubts).
 */
export async function evaluateCanReviewAttempt(
  db: DbService,
  exam: ReviewPolicyExam,
  contestId: string | null | undefined,
  options: {
    isAdmin?: boolean;
    isStaff?: boolean;
    userId?: string;
    now?: Date;
  } = {},
): Promise<boolean> {
  if (options.isAdmin || options.isStaff) return true;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();

  if (exam.reviewPolicy === 'NEVER') return false;
  if (exam.reviewPolicy === 'AT_TIME') {
    if (!exam.releaseAt || exam.releaseAt.getTime() > nowMs) {
      return false;
    }
  }

  // Never disclose answers/excerpts to a student who still has an active IN_PROGRESS SIMULATION on this exam
  // (including sectioned attempts between sections and attempts still inside the final-flush save grace window)
  if (options.userId) {
    const activeSims = await db.examAttempt.findMany({
      where: {
        userId: options.userId,
        mode: 'SIMULATION',
        status: 'IN_PROGRESS',
        version: { examId: exam.id },
      },
      select: {
        id: true,
        deadline: true,
        hardDeadline: true,
        phase: true,
        version: { select: { paper: true } },
      },
    });
    const graceCutoffMs = nowMs - ATTEMPT_SAVE_GRACE_MS;
    for (const candidate of activeSims) {
      if (candidate.hardDeadline && candidate.hardDeadline.getTime() < graceCutoffMs) {
        continue;
      }
      const paper = (candidate.version?.paper as unknown as Paper | null) ?? null;
      if (candidate.phase && paper?.sectioned) {
        const sectioned = paper.sectioned;
        const projected = advanceDue(
          sectioned,
          candidate.phase as unknown as SectionPhase,
          graceCutoffMs - 1,
          () => sectioned.branches[0]?.id ?? '',
          candidate.hardDeadline?.getTime(),
        );
        if (projected.stage !== 'DONE') {
          return false;
        }
      } else {
        const effMs = candidate.hardDeadline
          ? Math.min(candidate.deadline.getTime(), candidate.hardDeadline.getTime())
          : candidate.deadline.getTime();
        if (effMs >= graceCutoffMs) {
          return false;
        }
      }
    }
  }

  // Block review whenever ANY published fixed-window contest on this exam is active/upcoming with unpublished answers
  const nonEndedUnpublishedContest = await db.contest.findFirst({
    where: {
      examId: exam.id,
      published: true,
      endsAt: { gte: now, lt: ALWAYS_OPEN_CONTEST_CUTOFF },
      answersPublished: false,
    },
    select: { id: true },
  });
  if (nonEndedUnpublishedContest) return false;

  if (contestId) {
    const contest = await db.contest.findUnique({
      where: { id: contestId },
      select: { answersPublished: true, endsAt: true },
    });
    if (contest) {
      if (!contest.answersPublished) return false;
      if (!isAlwaysOpenContestEnd(contest.endsAt) && contest.endsAt.getTime() > nowMs) {
        return false;
      }
      return true;
    }
  }

  // Standalone or deleted-contest attempts strictly follow exam.answersPublished (zero cross-contest leakage)
  return Boolean(exam.answersPublished);
}
