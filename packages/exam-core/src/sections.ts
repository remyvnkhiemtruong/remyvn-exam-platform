import type { Paper, SectionPhase, SectionedRules } from '../../types/src/index.ts';

const at = (now: number, seconds: number) => new Date(now + seconds * 1000).toISOString();
export function initialPhase(rules: SectionedRules, now: number): SectionPhase {
  return {
    section: 1,
    stage: rules.code === 'QDA' ? 'CHOICE' : 'INTRO',
    branch: null,
    deadline: at(now, rules.code === 'QDA' ? rules.choiceSeconds : rules.introSeconds),
  };
}
export function stepPhase(
  rules: SectionedRules,
  phase: SectionPhase,
  now: number,
  choice?: string,
): SectionPhase {
  if (phase.stage === 'DONE') return phase;
  if (phase.stage === 'CHOICE') {
    if (!choice || !rules.branches.some((b) => b.id === choice))
      throw new Error('Chọn một tổ hợp hợp lệ.');
    return { ...phase, branch: choice, stage: 'INTRO', deadline: at(now, rules.introSeconds) };
  }
  if (phase.stage === 'INTRO')
    return { ...phase, stage: 'ANSWER', deadline: at(now, rules.minutes[phase.section - 1]! * 60) };
  if (phase.section === 3)
    return { ...phase, stage: 'DONE', deadline: new Date(now).toISOString() };
  const section = phase.section + 1;
  return {
    ...phase,
    section,
    stage: section === 3 && !phase.branch ? 'CHOICE' : 'INTRO',
    deadline: at(now, section === 3 && !phase.branch ? rules.choiceSeconds : rules.introSeconds),
  };
}
export function advanceDue(
  rules: SectionedRules,
  initial: SectionPhase,
  now: number,
  fallback: () => string,
) {
  let phase = initial;
  while (phase.stage !== 'DONE' && Date.parse(phase.deadline) <= now) {
    // Anchor transitions to the expired deadline, never the reconnect time.
    phase = stepPhase(
      rules,
      phase,
      Date.parse(phase.deadline),
      phase.stage === 'CHOICE' ? fallback() : undefined,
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
