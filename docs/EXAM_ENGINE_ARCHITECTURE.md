# Kiến trúc Exam Core & 6 Hệ thống Thi Độc lập

## Nguyên tắc: One Exam Core – Six Independent Exam Systems

1. **Shared Types (`packages/types/src/index.ts`)**: Định nghĩa `Paper`, `Question` (bao gồm `isPilot?: boolean`), `Section`, `SectionedRules`, `SectionPhase`, `ScoringRule`, `Grade`, `Result`.
2. **Exam Config & Blueprints (`packages/exam-config/src/`)**:
   - `index.ts`: Registry 6 kỳ thi, danh mục môn học, và `getScoringRuleForExam(typeCode, subjectSlug)` trả về đúng rule cho từng kỳ thi (bao gồm `sectionedScoring` cho HSA và QDA).
   - `blueprints.ts`: Blueprint độc lập cho V-SAT, HSA, QDA, V-ACT, H-SCA, THPT.
   - `sectioned.ts`: Cấu hình thời gian và tổ hợp riêng biệt cho HSA (75/60/60, 11 nhánh) và QDA (80/55/60, 5 nhánh).
3. **Exam Core (`packages/exam-core/src/`)**:
   - `index.ts`: Clock/monotonic timer, answer validation, text/numeric normalization, offline draft recovery, section totals, và `validatePaperIntegrity()` kiểm tra toàn vẹn điểm số đề thi.
   - `sections.ts`: State machine chuyển phần cho các kỳ thi khóa phần (HSA, QDA).
4. **Scoring Engine (`apps/api/src/scoring/vsat/score.ts`)**:
   - Chấm điểm server-side bằng `answerKey` lưu riêng trên server.
   - Hỗ trợ câu hỏi thử nghiệm (`isPilot: true`) với `points = 0`, `maxPoints = 0`, không cộng vào tổng điểm.
   - Hỗ trợ `ESSAY` ở trạng thái `pendingManual: true`.
5. **Exam Clients (`apps/web/src/exam-clients/`)**:
   - 6 client độc lập: `VSATExamRoom`, `HSAExamClient`, `QDAExamClient`, `VACTPracticeClient`, `HSCAExamClient`, `THPTPracticeClient`.
   - Route `apps/web/src/app/(exam)/[examCode]/exam-room/[attemptId]/page.tsx` điều phối riêng từng kỳ thi.
