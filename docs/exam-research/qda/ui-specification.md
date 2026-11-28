# QDA practice interface

The current internal practice interface uses the shared HSA/QDA room and results renderer. See [UI architecture](../../EXAM_UI_ARCHITECTURE.md).

## Earlier implementation notes

Visual status: UNVERIFIED against official software. [Official demo access failed](sources.md). Do not label this a 95% reproduction or assume HSA geometry applies.

`exam-clients/qda/versions/2025` owns its header, left phase/question navigator, main reading area, footer action, combination cards, numeric entry, confirmation dialog and result summary. Desktop topology differs from HSA's right answer column and header navigator. On narrow screens the sidebar becomes a compact top region without blocking practice.

Use neutral gray/white surfaces and restrained blue-gray controls. No military motifs, green military theme, ranks, QDA logo or decorative letter mark. The existing reference-version label is retained for compatible attempt behavior; it is not a fidelity certification. Official pixel geometry still requires a verified reference and a fresh comparison.
