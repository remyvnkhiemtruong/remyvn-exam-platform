import type { Paper, SectionPhase, SectionedRules } from '../../types/src/index.ts';

const at = (now: number, seconds: number, hardDeadlineMs?: number) => {
  const target = now + seconds * 1000;
  const clamped = hardDeadlineMs !== undefined ? Math.min(target, hardDeadlineMs) : target;
  return new Date(clamped).toISOString();
};
export function initialPhase(
  rules: SectionedRules,
  now: number,
  hardDeadlineMs?: number,
  fallbackBranch?: string,
): SectionPhase {
  if (hardDeadlineMs !== undefined && now >= hardDeadlineMs) {
    return {
      section: 3,
      stage: 'DONE',
      branch: fallbackBranch ?? rules.branches[0]?.id ?? null,
      deadline: new Date(hardDeadlineMs).toISOString(),
    };
  }
  return {
    section: 1,
    stage: rules.code === 'QDA' ? 'CHOICE' : 'INTRO',
    branch: null,
    deadline: at(now, rules.code === 'QDA' ? rules.choiceSeconds : rules.introSeconds, hardDeadlineMs),
  };
}
export function stepPhase(
  rules: SectionedRules,
  phase: SectionPhase,
  now: number,
  choice?: string,
  hardDeadlineMs?: number,
  fallbackBranch?: string,
): SectionPhase {
  if (phase.stage === 'DONE') return phase;
  if (hardDeadlineMs !== undefined && now >= hardDeadlineMs) {
    return {
      ...phase,
      branch: phase.branch ?? fallbackBranch ?? rules.branches[0]?.id ?? null,
      stage: 'DONE',
      deadline: new Date(hardDeadlineMs).toISOString(),
    };
  }
  if (phase.stage === 'CHOICE') {
    if (!choice || !rules.branches.some((b) => b.id === choice))
      throw new Error('Chọn một tổ hợp hợp lệ.');
    return {
      ...phase,
      branch: choice,
      stage: 'INTRO',
      deadline: at(now, rules.introSeconds, hardDeadlineMs),
    };
  }
  if (phase.stage === 'INTRO')
    return {
      ...phase,
      stage: 'ANSWER',
      deadline: at(now, rules.minutes[phase.section - 1]! * 60, hardDeadlineMs),
    };
  if (phase.section === 3)
    return {
      ...phase,
      stage: 'DONE',
      deadline: new Date(
        hardDeadlineMs !== undefined ? Math.min(now, hardDeadlineMs) : now,
      ).toISOString(),
    };
  const section = phase.section + 1;
  return {
    ...phase,
    section,
    stage: section === 3 && !phase.branch ? 'CHOICE' : 'INTRO',
    deadline: at(
      now,
      section === 3 && !phase.branch ? rules.choiceSeconds : rules.introSeconds,
      hardDeadlineMs,
    ),
  };
}
export function advanceDue(
  rules: SectionedRules,
  initial: SectionPhase,
  now: number,
  fallback: () => string,
  hardDeadlineMs?: number,
) {
  let phase = initial;
  if (hardDeadlineMs !== undefined && now >= hardDeadlineMs && phase.stage !== 'DONE') {
    return {
      ...phase,
      branch: phase.branch ?? fallback(),
      stage: 'DONE' as const,
      deadline: new Date(hardDeadlineMs).toISOString(),
    };
  }
  while (phase.stage !== 'DONE' && Date.parse(phase.deadline) <= now) {
    const anchor = Date.parse(phase.deadline);
    if (hardDeadlineMs !== undefined && anchor >= hardDeadlineMs) {
      return {
        ...phase,
        branch: phase.branch ?? fallback(),
        stage: 'DONE' as const,
        deadline: new Date(hardDeadlineMs).toISOString(),
      };
    }
    // Anchor transitions to the expired deadline, never the reconnect time.
    phase = stepPhase(
      rules,
      phase,
      anchor,
      phase.stage === 'CHOICE' ? fallback() : undefined,
      hardDeadlineMs,
    );
  }
  return phase;
}
export function selectedPaper(paper: Paper, phase: SectionPhase): Paper {
  const branch = paper.sectioned?.branches.find((b) => b.id === phase.branch);
  return {
    ...paper,
    sectioned: undefined,
    questions: [...paper.questions, ...(branch?.questions ?? [])],
    passages: [...paper.passages, ...(branch?.passages ?? [])],
  };
}
export function currentPaper(paper: Paper, phase: SectionPhase): Paper {
  const selected = selectedPaper(paper, phase);
  if (phase.stage === 'DONE') return selected;
  const questions =
    phase.stage === 'ANSWER' ? selected.questions.filter((q) => q.section === phase.section) : [];
  return {
    ...selected,
    questions,
    passages: selected.passages.filter((p) => questions.some((q) => q.groupId === p.id)),
  };
}
