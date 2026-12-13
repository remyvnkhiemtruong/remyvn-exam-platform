# Đặc tả Chấm điểm (Scoring Specifications)

| Kỳ thi | Rule ID | MCQ | Đúng / Sai (0..4 ý) | Ghép cặp (/ý) | Trả lời ngắn | Tự luận | Ghi chú |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **V-SAT** | `vsat-raw-2026-v1` | 6 | `[0, 1, 2, 3, 6]` | 1.5 | 6 | 30 | Điểm thô tối đa 150 |
| **HSA** | `sectioned-raw-one-point-v1` | 1 | `[0, 0.25, 0.5, 0.75, 1]` | 0.25 | 1 | 0 | Câu `isPilot` không tính điểm |
| **QDA** | `sectioned-raw-one-point-v1` | 1 | `[0, 0.25, 0.5, 0.75, 1]` | 0.25 | 1 | 0 | Câu `isPilot` không tính điểm |
| **V-ACT** | `vact-2026-v1` | 10 | `[0, 2.5, 5, 7.5, 10]` | 2.5 | 10 | 0 | Điểm thô (không giả lập IRT) |
| **H-SCA** | `hsca-2026-v1` | 0.25 | `[0, 0.05, 0.1, 0.15, 0.25]` | 0.0625 | 0.25 | 3 | Thang 10 điểm |
| **THPT Toán** | `thpt-math-2026-v1` | 0.25 | `[0, 0.1, 0.25, 0.5, 1]` | 0.25 | 0.5 | 0 | Thang 10 điểm |
| **THPT KHTN/KHXH** | `thpt-science-2026-v1` | 0.25 | `[0, 0.1, 0.25, 0.5, 1]` | 0.25 | 0.25 | 0 | Thang 10 điểm |
| **THPT Anh/Văn** | `thpt-choice-2026-v1` | 0.25 | `[0, 0.1, 0.25, 0.5, 1]` | 0.25 | 0.25 | 6 | Ngữ văn tự luận chờ chấm tay |

## Quy tắc toàn vẹn điểm
Mọi đề thi trước khi xuất bản phải thỏa mãn `validatePaperIntegrity(paper, declaredMaxPoints)`:
1. Không trùng `question.id` và `question.number`.
2. Tổng `maxPoints` của các câu hỏi không phải `isPilot` trong từng phần phải bằng `section.maxPoints`.
3. Tổng `maxPoints` toàn bài phải bằng `ExamVersion.maxPoints`.
