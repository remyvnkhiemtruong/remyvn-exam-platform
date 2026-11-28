# V-SAT research and UI reference

UI/UX 2.0 update, 28 November 2026: the primary V-SAT description at https://vsat.org.vn/ky-thi-danh-gia-dau-vao-dai-hoc-v-sat/ was rechecked. No question structure, duration, scoring or reference room geometry changed. Only the client countdown moved from a wall-clock offset to server-anchored monotonic elapsed time; this is platform timing behavior, not a new official rule. See ../exam-research/vsat/ and ../TEST_REPORT.md for evidence and current runtime blockers.

Access date: **27 November 2026**. Research applies to the 2025–2026 published reference material. No official 2027 structure is asserted.

## Primary sources

| Source                                                                                                                                  | Applicable material                                    | Access and use                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| [V-SAT introduction](https://vsat.org.vn/ky-thi-danh-gia-dau-vao-dai-hoc-v-sat/)                                                        | Exam description, timing, formats and raw scoring      | Full text retrieved; primary description names the national testing center's role                   |
| [Đại học Cần Thơ introduction](https://vsat.ctu.edu.vn/gioi-thieu)                                                                      | 2026 reference structure                               | Official indexed content retrieved; direct page requests returned 503/timeout during this session   |
| [Đại học Sài Gòn 2026 notice](https://tuyensinh.sgu.edu.vn/images/files/2026/2026_ThongBao-ThiVSAT.pdf)                                 | Organizer notice, structure table, release information | Official four-page PDF retrieved; compare wording with the sources above                            |
| [CTU 2025 literature description](https://vsat.ctu.edu.vn/wp-content/uploads/2025/02/Mo-ta-chi-tiet-bai-thi-mon-Ngu-van_V-SAT-2025.pdf) | Historical literature question examples                | Indexed material found; direct retrieval returned 503. Not used as evidence for a new 2027 template |
| Four user-supplied screenshots                                                                                                          | Visual room reference labeled V-SAT 2027               | Viewed in the conversation at 1400 × 754; not established as a universal official UI                |

## Runtime reference configuration

Eight independent subjects: Toán, Ngữ văn, Tiếng Anh, Vật lí, Hóa học, Sinh học, Lịch sử, Địa lí. Toán/Ngữ văn: 90 minutes; others: 60. Raw maximum: 150.

| Part                            |                         Reference questions | Raw points |
| ------------------------------- | ------------------------------------------: | ---------: |
| True/false                      |                            9 × 4 statements |         54 |
| Four choices                    |                                           6 |         36 |
| Matching                        |                                 5 × 4 items |         30 |
| Short answer / literature essay | 5 short answers / 1 essay in user reference |         30 |

Raw scoring: true/false correct counts 0–4 map to 0, 1, 2, 3, 6. Matching awards 1.5/item. Single choice and short answer award 6 for a correct response. Literature essay maximum 30, manually graded. No IRT transformation is implemented.

The sources' general tables can list five final-part entries alongside the literature label; the supplied room reference explicitly shows one essay at question 21. The current literature template follows that visual reference and labels the assumption. It must be rechecked against the exact subject/year paper before official use. Other subjects have 25 questions. MCQs may share a passage; the UI supports one passage for several independently answered questions.

The active content configuration is `2026-reference-v1`; the separate visual adapter is `2027-reference-v1`. The example papers are authored development exercises, not copied official items, and have not undergone academic validation. Some exercise topics repeat across formats to teach operations rather than measure ability.

## Four supplied images

| Image filename               | Observed state                                              | Implemented interpretation                                                              |
| ---------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `image(20261127-100049).png` | Question 1, true/false, long text, columns Đúng–Sai–Mệnh đề | Cyan question heading, striped table and independent radio groups                       |
| `image(20261127-100058).png` | Part II and shared poetry passage                           | One passage block, pale gray background, left blue accent and preserved newlines        |
| `image(20261127-100110).png` | Question 16 matching with two columns                       | Table followed by per-item dropdowns; no drag/drop                                      |
| `image(20261127-100116).png` | Part IV, question 21 essay                                  | Blue accented section banner, plain heading, large textarea, word count and review icon |

Observed geometry: header ~74px; footer ~54px; main content x≈133–1267 (81% of width). Arial-like room typography; cyan header, brighter cyan navigation/heading, yellow timer and red submit. Initial tokens come from the prompt and visual inspection: header #5BC3DF, cyan #15C5E3, background #EBEFF3, timer #FFC634, submit #E1272E. They have not been calibrated by pixel sampling of locally downloaded originals because file downloads were blocked by DNS.

The responsive portal is independent of this layout. The room remains light even when the portal is dark. Long content scrolls while header/footer remain fixed; on narrow screens the header wraps, question navigation scrolls horizontally and tables have their own overflow regions.

## Unverified and proposed behavior

- No verified 2027 official template, all-subject visual specification or organizer-wide UI standard is available here.
- Completed/partial/flagged/current states and submit/leave dialogs use separate proposed styling, because the images do not establish every state.
- Arrow behavior and completion counter semantics are proposed: move to adjacent question; complete means all required subitems answered.
- Single-choice and short-answer detailed layout are not visible in the four images; the implementation uses restrained conventional controls.
- Word count is whitespace-based, not an official language-specific scoring metric. Essay input preserves Unicode and newlines.
- The in-progress clock/expiry/recovery policies are this platform's implementation policies; they are not presented as official V-SAT regulations.

## Visual verification status

Manual reference review and browser screenshot review completed. The final host-run capture test passed at 1400 × 754 and produced home, V-SAT and four correctly positioned room states under `test-results/screenshots/`. The shared portal scroll offset was removed from the room, the last essay card remains above the fixed footer and reduced-motion capture settles before taking each image. Header/footer, table column order, matching dropdowns, passage styling and essay geometry were inspected against the supplied references. No automated reference pixel comparison or 95% similarity measurement is claimed. The separate snapshot-regression baseline test is supplied but its baselines have not been approved or committed.
