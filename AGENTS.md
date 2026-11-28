# THI.TMKHIEM.ID.VN

Build the internal exam platform in stages. The public portal and V-SAT are active. The owner authorized HSA and QDA clients on 27 November 2026; keep their rules and shared layout independent of V-SAT.

- Keep the modular monolith, the UI-independent Exam Core, and versioned exam clients with separate rules per exam.
- Do not change V-SAT structure without recording a dated primary source in docs/exams/VSAT.md.
- Do not change the reference room UI outside the requested scope. HSA and QDA share one versioned renderer, room layout, and results layout. Keep their timing, combination rules, and attempt versions independent. Other exam clients retain their independent layouts.
- No AI product features, public registration, payments, advertising, fake APIs, fake success messages, or invented statistics.
- Owner update, 28 November 2026: do not use HSA or QDA logos, institutional emblems or decorative letter-block substitutes. Use plain exam names only, including introductions, rooms, results and portal assets.
- Correct answers and grading stay on the server. Enforce ownership, server deadlines and immutable exam versions.
- Never commit secrets, local drafts, downloaded user content, or database volumes.
- Run relevant checks and document failures or environment blockers honestly. Update architecture documentation when changing boundaries.
