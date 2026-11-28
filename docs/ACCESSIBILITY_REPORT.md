# Accessibility report — 28 November 2026

Status: source review and selected palette calculation only; no WCAG AA/AAA certification.

## Changes in source

- Scoped larger portal typography, 16px form inputs, visible focus and 44px primary controls.
- Explicit login accessible names; linked validation errors; keyboard password-visibility control.
- Semantic exam navigation with details/summary and Escape handling.
- Separate Radix HSA/QDA confirmation dialogs with labelled descriptions, focus containment and cancellation focus restoration. Failed advancement retains the dialog/error.
- HSA's larger answer-column buttons provide an alternative to compact reference navigation; radio labels have 44px targets. QDA navigation targets are enlarged.
- Question states have spoken labels and review markers, rather than color alone.
- Timer regions use `aria-live="off"`; questions do not announce every tick.
- Reduced motion retained; room-specific increased-contrast media styles added. Tables/formulas scroll locally, images retain aspect ratio, and plain text remains escaped.

## Selected contrast calculations

Computed from sRGB luminance for flat foreground colors on white. These are token calculations, not rendered-page audits.

| Foreground                 | Ratio on white |
| -------------------------- | -------------: |
| Portal primary `#183D74`   |        10.72:1 |
| Portal secondary `#475569` |         7.58:1 |
| Portal success `#176238`   |         7.39:1 |
| QDA secondary `#526075`    |         6.39:1 |

The last token meets the ordinary-text AA ratio but not the AAA 7:1 ratio. Reference-room colors, images, states, dark mode, focus against every background and small controls need a full audit. Increased-contrast styles are supporting options, not proof of compliance.

## Required runtime work

Run the added responsive/keyboard tests, then manually check screen readers, zoom to 200%/400%, focus order/return, forced colors, reduced motion, mobile touch behavior and all dialog/error states. Nine viewport sizes are encoded in `tests/e2e/portal-ui2.spec.ts`. Browser startup was blocked by unavailable PostgreSQL; direct native localhost viewing timed out. None of these runtime items is marked passed.
