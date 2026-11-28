# Screenshot review — 2026-11-27

The final capture test passed on its first attempt after the scrolling fixes. All six images were opened and inspected. The room viewport is 1400 × 754. These are actual application renders with the PostgreSQL test data and a synthetic development account, not design mockups.

| File under `test-results/screenshots/` | Reviewed content                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `home.png`                             | Six registry entries; only V-SAT active; published sample papers from the API |
| `vsat.png`                             | Eight subjects, database counts, timing and raw-score reference information   |
| `true-false.png`                       | Fixed room header/footer, question 1 and Đúng–Sai–Mệnh đề column order        |
| `reading-group.png`                    | Part II, one shared passage, preserved poem lines and left accent             |
| `matching.png`                         | Question 16, two-column matching table and four dropdowns in one desktop row  |
| `essay.png`                            | Part IV, question 21, large textarea, word count and review control           |

The initial capture happened during smooth scrolling. The final capture honors reduced motion and asserts the intended question or passage is in view. Portal scroll padding no longer shifts the room content, and the final essay card ends above the fixed footer. Timer and candidate fields are visible in the delivery images because they contain development-only sample data.

Reference review is qualitative: header/footer geometry, cyan/yellow/red tokens, table layout, dropdowns, passage block and essay dimensions were compared with the supplied images. Question text differs because the repository uses original introductory exercises. No automated 95% pixel-similarity score is asserted, and the separate regression baselines have not been approved or committed.
