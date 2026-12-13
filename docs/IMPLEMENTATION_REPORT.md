# Báo cáo Triển khai (Implementation Report)

## 1. Các lỗi P0 đã xác minh và sửa chữa

1. **Lỗ hổng leo thang đặc quyền RBAC (`PATCH /admin/users/:id`)**
   - **File:** `apps/api/src/admin/admin.controller.ts`, `apps/api/src/admin/admin.service.ts`
   - **Trước khi sửa:** `AdminGuard` cho phép cả `ADMIN` và `TEACHER`, nhưng `PATCH /admin/users/:id` không kiểm tra quyền khi cập nhật `roles`, mật khẩu hoặc trạng thái `active` của tài khoản `ADMIN`/`TEACHER`.
   - **Sau khi sửa:** Chỉ `ADMIN` mới được thay đổi `roles`; `TEACHER` không được phép sửa tài khoản `ADMIN`/`TEACHER` khác; `ADMIN` không thể tự gỡ quyền `ADMIN` của chính mình.

2. **Không đồng nhất chế độ `PRACTICE` / `SIMULATION` khi bắt đầu lượt thi**
   - **File:** `apps/api/src/exam-attempts/attempt.service.ts`
   - **Trước khi sửa:** `AttemptService.start()` tìm lượt thi `IN_PROGRESS` theo `userId` và `examId` mà không lọc theo `mode`.
   - **Sau khi sửa:** Lọc theo cả `mode` (`PRACTICE` vs `SIMULATION`) để hai chế độ không ghi đè hoặc trả nhầm lượt thi của nhau.

3. **Sai ScoringRule mặc định cho HSA & QDA**
   - **File:** `packages/exam-config/src/index.ts`
   - **Trước khi sửa:** `getScoringRuleForExam('HSA')` và `getScoringRuleForExam('QDA')` rơi về `vsatScoring` (6 điểm/câu).
   - **Sau khi sửa:** Bổ sung `sectionedScoring` (`id: 'sectioned-raw-one-point-v1'`, 1 điểm/câu) và trả về đúng rule cho `HSA` và `QDA`.

4. **Sai lệch tổng điểm đề mẫu (`H-SCA Toán`, `THPT Vật lí`, `THPT Tiếng Anh`)**
   - **File:** `apps/api/prisma/new-exam-papers.ts`
   - **Trước khi sửa:** `hsca-toan` (2,5đ khai báo 10đ), `thpt-vat-li` (3,5đ khai báo 10đ, gắn nhãn `MOCK`), `thpt-tieng-anh` (1,0đ khai báo 10đ, gắn nhãn `MOCK`).
   - **Sau khi sửa:** Cập nhật đúng `kind: 'PRACTICE'`, ghi rõ đề luyện tập nhanh (MINI/PRACTICE), khớp chính xác `maxPoints` của từng phần và toàn đề với tổng điểm câu hỏi thực tế.

5. **Hỗ trợ câu hỏi thử nghiệm (`isPilot`) và kiểm tra toàn vẹn đề thi**
   - **File:** `packages/types/src/index.ts`, `apps/api/src/scoring/vsat/score.ts`, `packages/exam-core/src/index.ts`
   - **Sau khi sửa:** Thêm `isPilot?: boolean` vào `Question`; `gradePaper` bỏ qua điểm câu `isPilot` khỏi `autoPoints` và `maxPoints`; thêm `validatePaperIntegrity()` trong `exam-core`.

6. **Tách Blueprint và 6 Exam Clients độc lập**
   - **File:** `packages/exam-config/src/blueprints.ts`, `apps/web/src/exam-clients/{hsa,qda,vact,hsca,thpt}/*.tsx`, `apps/web/src/app/(exam)/[examCode]/exam-room/[attemptId]/page.tsx`.
