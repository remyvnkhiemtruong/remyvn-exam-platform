# Performance report — 28 November 2026

No Lighthouse score, LCP/INP/CLS measurement or 100–1,000-user capacity result is available for this revision.

Source improvements: the portal home remains a server component and fetches registry/paper lists concurrently. Exam code is split by route. The actual room preview is WebP with explicit dimensions and responsive sizes. Fonts are locally bundled. HSA/QDA clock ticks render in small dedicated components; their question/navigation trees do not rerender each second. V-SAT already memoizes question cards. Timers/listeners are cleaned up on unmount; writes are serialized and server refresh remains every five seconds for sectioned attempts.

The new portal stylesheet is scoped; it does not impose transitions on rooms. There is no automatic carousel, heavy animation or external font/image request. No general API caching is added to personalized exam/session requests.

Earlier parallel web builds failed writing generated output with EPERM. The latest one-worker production build completed successfully; no Lighthouse or measured bundle-size baseline is claimed. The API compiled successfully. Runtime performance and memory behavior still need a nonproduction run with realistic data and a long exam session.

Before rollout: build on the normal host/CI, inspect route bundles and duplicate font assets, measure Lighthouse under documented browser/device/network settings, collect real interaction/CLS measurements and exercise synchronized submissions with distinct test users. Existing `tests/performance/submit.js` is a scenario template, not a benchmark result. Do not load-test the production VPS.
