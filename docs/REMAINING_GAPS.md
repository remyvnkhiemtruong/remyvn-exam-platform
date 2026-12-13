# Các khoảng trống còn lại (Remaining Gaps)

1. **Hệ thống chấm tự luận (Manual Grading Workflow – P2)**
   - Hiện tại `gradePaper` đã đánh dấu `pendingManual: true` cho câu `ESSAY`, nhưng chưa có đầy đủ bảng/API rubric, phân công chấm lần 1 / lần 2, đối soát, duyệt điểm và phúc khảo.
2. **Môn Tiếng Anh H-SCA (4 kỹ năng Nghe – Nói – Đọc – Viết)**
   - Chưa có trình phát audio có giới hạn lượt nghe và trình ghi âm Speaking lưu trữ server-side.
3. **Ngân hàng đề đầy đủ (FULL/MOCK)**
   - Hiện mới có đề đầy đủ cho V-SAT (8 môn), HSA (150 câu), QDA (150 câu), THPT Toán (22 câu).
   - Các đề `V-ACT`, `H-SCA Toán`, `THPT Vật lí`, `THPT Tiếng Anh` hiện là đề luyện tập nhanh (`PRACTICE` / MINI) với tổng điểm đã khớp chính xác; cần bổ sung ngân hàng câu hỏi đủ số lượng câu theo quy chế nếu muốn xuất bản đề `MOCK` đầy đủ.
4. **Dữ liệu hiệu chuẩn IRT (V-ACT & V-SAT)**
   - Chưa có bộ tham số IRT thực tế từ đơn vị tổ chức thi; hệ thống giữ nguyên báo cáo điểm thô và không giả lập điểm quy đổi.
5. **Kiểm thử Integration & E2E trên môi trường có PostgreSQL**
   - Cần chạy `pnpm test:integration` và `pnpm test:e2e` trên môi trường CI hoặc local có database trước khi triển khai production.
