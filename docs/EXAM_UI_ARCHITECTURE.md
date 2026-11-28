# Exam interfaces

28 November 2026. HSA and QDA use a single versioned renderer for the internal room and results screens. Both use the existing HSA layout as the base.

| Boundary                                | Responsibility                                                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `exam-clients/vsat/versions/2027`       | Existing cyan room, fixed header/footer, V-SAT renderers and results flow                                                                 |
| `exam-clients/sectioned/versions/2025`  | Shared HSA/QDA room and results presentation, header navigation, and right answer column                                                  |
| `exam-clients/sectioned/use-session.ts` | Authenticated transport, server state, serialized writes, owner-scoped drafts, conflict/expiry recovery and persisted navigation position |
| `exam-clients/sectioned/use-result.ts`  | Owner-protected result fetch and exam-code validation                                                                                     |
| `exam-clients/sectioned/Content.tsx`    | Escaped text, safe KaTeX and structured image/table content                                                                               |
| `packages/exam-core`                    | UI-independent scoring/validation/phase functions and monotonic deadline calculation                                                      |

HSA and QDA use the same room layout, controls, dialogs, and results table. The exam code selects session data and links. Each exam retains its own timing, choices, and versioned rules. V-SAT imports none of this presentation. Portal tokens are scoped to portal pages.

Countdown components subscribe independently, so HSA/QDA question trees do not render every clock tick. A fresh server timestamp anchors `performance.now()` elapsed time; backend deadlines remain authoritative. Polling still refreshes server state after a failed save, allowing expiry to advance the section. An acknowledgement lost in transit is reconciled only when returned server answers match the pending changes in the same phase. Divergent writes freeze editing.

Navigation and drafts remain scoped to candidate, exam code and attempt. Phase changes quarantine unsent drafts; they are never replayed into a later section. Unsupported or declined fullscreen does not block practice. Fullscreen/visibility events go through the existing audit endpoint and make no claim of proctor intervention.

The result contract gains optional `selectedBranch: {id,title}`, derived from the stored phase after the existing ownership and terminal-state checks. Question count includes the selectable branch instead of only the two common sections. No schema migration, new privilege or answer-key response is introduced.

QDA geometry is explicitly unverified against the official software. The shared layout is the internal practice interface. See exam-research and EXAM_UI_COMPARISON.
