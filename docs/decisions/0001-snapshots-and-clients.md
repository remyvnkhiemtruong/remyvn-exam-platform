# ADR 0001: immutable paper snapshots, independent room clients

Accepted for the initial source implementation, 2026-11-27.

Use a modular monolith rather than networked microservices. Snapshot each published paper, answer key and scoring rule into ExamVersion; attempts retain the version FK. Enforce immutability at the database layer. Store structured question JSON for this phase instead of implementing an unused normalized question-bank editor.

Keep year-specific room UI in exam-clients/vsat/versions/2027. Separate the 2026 content reference from the supplied 2027 visual reference. Shared types and pure logic do not dictate UI topology. Other exams will introduce their own room layouts.

Consequences: a future bank can publish snapshots without changing active attempts. The API remains the grading authority. Until a second client exists, some generic autosave plumbing remains in the V-SAT hook; extract only after behavior is proven by integration tests. No universal exam layout is introduced.
