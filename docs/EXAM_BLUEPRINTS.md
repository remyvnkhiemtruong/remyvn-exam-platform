# Exam Blueprints (2026)

Nguồn sự thật duy nhất (Single Source of Truth) cho blueprint của 6 kỳ thi được định nghĩa tại `packages/exam-config/src/blueprints.ts` và `packages/exam-config/src/sectioned.ts`.

## 1. V-SAT (`vsat-2026-v1`)
- **Môn thi:** 8 môn (`toan`, `ngu-van`, `tieng-anh`, `vat-li`, `hoa-hoc`, `sinh-hoc`, `lich-su`, `dia-li`).
- **Thời gian:** 90 phút (Toán, Ngữ văn) / 60 phút (6 môn còn lại).
- **Điểm tối đa:** 150 điểm thô.
- **Điều hướng:** `CONTINUOUS_SCROLL`.

## 2. HSA (`hsa-2026-v1`)
- **3 phần thi:** 75 phút (50 câu) → 60 phút (50 câu) → 60 phút (50 câu, chọn 1 trong 11 nhánh: 10 tổ hợp 3/5 môn Khoa học hoặc Tiếng Anh).
- **Điều hướng:** `SEQUENTIAL_LOCKED_SECTIONS` (không quay lại phần đã kết thúc).
- **Câu hỏi thử nghiệm:** Hỗ trợ (`isPilot: true`, không tính điểm).

## 3. QDA (`qda-2026-v1`)
- **3 phần thi:** 80 phút (50 câu) → 55 phút (50 câu) → 60 phút (50 câu, chọn 1 trong 5 nhánh: QĐ01 Lý-Hóa, QĐ02 Hóa-Sinh, QĐ03 Lý-Sinh, QĐ04 Sử-Địa, QĐ05 Tiếng Anh).
- **Điều hướng:** `SEQUENTIAL_LOCKED_SECTIONS`.
- **Câu hỏi thử nghiệm:** Hỗ trợ (`isPilot: true`, không tính điểm).

## 4. V-ACT (`vact-2026-v1`)
- **Hình thức nền tảng:** `ONLINE_PRACTICE` (kỳ thi chính thức thi trên giấy).
- **Cấu trúc đầy đủ:** 120 câu / 150 phút / thang 1.200 điểm (Ngôn ngữ 60, Toán 30, Tư duy KH 30).
- **Đề mini:** Phải đánh dấu `kind: 'PRACTICE'` và khai báo đúng tổng điểm thực tế.

## 5. H-SCA (`hsca-2026-v1`)
- **6 môn:** Toán, Vật lí, Hóa học, Sinh học (90p, 40 câu, 10đ), Ngữ văn (90p, 22 câu, 10đ), Tiếng Anh (180p, 4 kỹ năng, 10đ).

## 6. THPT (`thpt-gdpt2018-2026-v1`)
- **Hình thức nền tảng:** `ONLINE_PRACTICE` (kỳ thi chính thức thi trên giấy).
- **Cấu trúc:** Phần I MCQ (0,25đ), Phần II Đúng/Sai 4 ý (0,1/0,25/0,5/1,0đ), Phần III Trả lời ngắn (Toán 0,5đ, môn khác 0,25đ). Ngữ văn tự luận (120p, 10đ).
