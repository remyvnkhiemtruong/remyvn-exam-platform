# Ma trận Tính năng 6 Kỳ thi

| Tính năng | V-SAT | HSA | QDA | V-ACT | H-SCA | THPT |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Blueprint riêng (`blueprints.ts`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| ScoringRule riêng (`getScoringRuleForExam`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Client riêng (`apps/web/src/exam-clients/`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Khóa phần theo thứ tự (`SEQUENTIAL_LOCKED_SECTIONS`) | N/A | ✅ | ✅ | N/A | N/A | N/A |
| Câu hỏi thử nghiệm (`isPilot`) | N/A | ✅ | ✅ | N/A | N/A | N/A |
| Kiểm tra toàn vẹn điểm (`validatePaperIntegrity`) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Chấm tự luận thủ công (Rubric / 2 người chấm) | ⏳ Chờ mở rộng | N/A | N/A | N/A | ⏳ Chờ mở rộng | ⏳ Chờ mở rộng |
| Audio Listening / Speaking | N/A | N/A | N/A | N/A | ⏳ Chờ mở rộng | N/A |
| Đề mẫu đầy đủ (FULL/MOCK) đúng số câu quy chế | ✅ (8 môn) | ✅ (150 câu) | ✅ (150 câu) | ⏳ Mini (12 câu) | ⏳ Mini (10 câu) | ✅ Toán / ⏳ Lý, Anh Mini |
