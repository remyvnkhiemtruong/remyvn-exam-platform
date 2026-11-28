# THI.TMKHIEM.ID.VN — Online exam platform

Kiểm tra lại và deploy có chặn lỗi: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/check-and-deploy.ps1`. Lệnh chạy bộ kiểm thử đầy đủ bằng Google Chrome, chỉ deploy khi các bước đạt. Build web mới đã qua với một worker; kiểm thử DB/trình duyệt và SSH vẫn bị giới hạn trong phiên hiện tại. Xem [báo cáo kiểm tra lại](docs/DEBUG_RECHECK_2026-11-28.md).

UI/UX 2.0 source update (28 November 2026): portal redesign, a cross-exam `/exams` bank, independent HSA/QDA rooms/results and the owner's explicit logo prohibition are documented in [docs/UI_UX_2.0_PLAN.md](docs/UI_UX_2.0_PLAN.md). Fresh runtime and deployment acceptance remain pending; see [docs/TEST_REPORT.md](docs/TEST_REPORT.md). Earlier successful verification reports do not certify this revision.

Monorepo cho cổng thi nội bộ và luồng luyện thi V-SAT. Next.js + NestJS + PostgreSQL/Prisma; Exam Core tách khỏi giao diện phòng thi. HSA và QDA có giao diện riêng, dùng quy tắc tham chiếu 2026. Bố cục QDA là bản mô phỏng chưa xác minh với phần mềm chính thức. V-ACT, H-SCA và THPT chưa mở.

**HSA/QDA:** đã có mã nguồn và kiểm thử mới; kiểm tra PostgreSQL/trình duyệt của hai phòng thi cần chạy lại. Xem [nghiên cứu và triển khai](docs/exams/SECTIONED.md).

**Trạng thái kiểm tra bản V-SAT trước đó:** migration/seed, lint, định dạng, typecheck toàn bộ, 26 kiểm thử lõi, Vitest, 7 kiểm thử API với PostgreSQL thật, 9 kiểm thử trình duyệt và build API/frontend đã đạt. Sáu ảnh giao diện cuối đã được chụp và xem xét. Xem [báo cáo kiểm tra](docs/VERIFICATION.md) để biết phạm vi xác nhận và việc còn lại.

## Phạm vi hiện có trong mã nguồn

- Trang chủ từ Exam Registry; V-SAT, tám môn, tìm kiếm/lọc/phân trang, chi tiết đề và hướng dẫn.
- Đăng nhập bằng tài khoản cấp sẵn; không đăng ký công khai. Session cookie HttpOnly, kiểm tra Origin và CSRF.
- Phiên bản đề bất biến, lượt thi thuộc chủ tài khoản, deadline máy chủ, lưu đáp án theo revision, IndexedDB, nộp idempotent và chấm điểm phía API.
- Phòng thi riêng theo ảnh V-SAT 2027: cuộn liên tục, header/footer cố định, Đúng/Sai, bốn lựa chọn, ghép dropdown, trả lời ngắn và tự luận.
- Kết quả điểm thô, khóa xem đáp án theo thời điểm công bố, tự luận chờ chấm và danh sách 20 lượt làm bài gần nhất.
- Tám đề làm quen tự biên soạn. Đủ hình dạng đề, nhưng nội dung chỉ ở mức cơ bản; chưa thẩm định chuyên môn hay độ khó.

## Yêu cầu môi trường

Node.js 24 LTS (tối thiểu 24, dưới 27), pnpm 10.26.1, PostgreSQL 17, Redis 7 nếu cấu hình `REDIS_URL`. Docker Compose v2 là cách khởi tạo database được cung cấp. Node 26.13.0 đã chạy được kiểm thử lõi tại máy bàn giao; ứng dụng đầy đủ chưa được xác nhận trên Node 26.

## Chạy development

Thực hiện tại thư mục gốc:

```sh
# Nếu pnpm cài sẵn đang lỗi, dùng npx pnpm@10.26.1 thay cho pnpm ở các lệnh dưới.
node scripts/setup-dev.mjs
pnpm install
pnpm db:generate
docker compose up -d db redis
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Mở `http://localhost:3000`. API: `http://localhost:4000/api/v1`; Swagger development: `http://localhost:4000/api/docs`. Dùng đúng hostname `localhost` để Origin khớp cấu hình.

`setup:dev` tạo `.env` nếu chưa tồn tại, sinh mật khẩu riêng cho database và hai tài khoản. Đọc `.env` trên máy để lấy `DEV_STUDENT_PASSWORD` và `DEV_OTHER_PASSWORD`. Không đưa file này lên git. Seed không chạy khi `NODE_ENV=production` và không thay đổi mật khẩu hay snapshot đã tồn tại.

| Tài khoản development | Mục đích                              |
| --------------------- | ------------------------------------- |
| `student.dev`         | Làm bài và kiểm thử trình duyệt       |
| `other.dev`           | Kiểm tra cách ly quyền sở hữu bài làm |

Sau lần cài đặt thành công đầu tiên, rà soát và commit `pnpm-lock.yaml`. CI cố ý yêu cầu lockfile thật và dùng `--frozen-lockfile`. Không bỏ điều kiện này để làm CI xanh khi chưa xác minh dependency.

Lockfile đã được tạo trong dự án. Cổng host mặc định dành riêng cho PostgreSQL là `55432`, Redis là `56379`; cấu hình trong `.env` và `.env.example`.

Nếu pnpm trên máy đang lỗi, sau khi đã cài dependency có thể dùng các lệnh sau tại thư mục gốc. API được biên dịch bằng TypeScript để giữ metadata của NestJS, rồi mới khởi động server.

```sh
node scripts/prisma.mjs migrate deploy --schema apps/api/prisma/schema.prisma
node scripts/seed.mjs
node scripts/dev.mjs
```

## Kiểm tra và build

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:vitest
pnpm build
```

Kiểm thử API và trình duyệt cần database test riêng, đã migrate/seed và có hai biến mật khẩu development. Không chạy trên dữ liệu production.

```sh
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
```

`pnpm test` dùng Node test runner để kiểm tra lõi ngay cả khi chưa cài dependency. `pnpm test:vitest` bổ sung bộ Vitest; `test:integration` dùng NestJS + Supertest + PostgreSQL thật. Xem [TESTING](docs/TESTING.md) về baseline hình ảnh và kiểm thử tải.

Một lệnh kiểm tra cục bộ không phụ thuộc pnpm toàn cục:

```sh
node scripts/verify-local.mjs --screenshots
```

Lệnh này khởi động hai dịch vụ dữ liệu, dùng database riêng `exam_test`, chạy kiểm tra/build và kiểm thử trình duyệt, rồi lưu báo cáo ở `verification-results/full-verification.json`. Ảnh implementation nằm trong `test-results/screenshots/`; ảnh này cần được xem xét, không tự xác nhận tỷ lệ tương đồng với mẫu. Dừng các server development đang chiếm cổng 3000/4000 trước khi chạy lệnh kiểm tra.

Sau một thay đổi chỉ ở giao diện, `node scripts/verify-local.mjs --browser-only --screenshots` chạy lại build và kiểm thử trình duyệt trên database test đã chuẩn bị, ghi riêng `verification-results/browser-verification.json`.

## Chạy Docker

```sh
node scripts/setup-dev.mjs
docker compose up --build -d
docker compose --profile development run --rm seed
```

Service seed nhận hai mật khẩu development từ `.env` và dùng địa chỉ database trong mạng Docker. Chỉ sử dụng profile này cho development.

Web mặc định chỉ bind loopback. `migrate` chạy trước API. Dockerfile cài dependency bằng `--frozen-lockfile`. Hai container dữ liệu đã chạy; image API/web vẫn cần được build và kiểm tra riêng trước production.

## Cấu hình và tài liệu

Tên nền tảng, trường và liên hệ ở `.env.example`; để trống thông tin chưa cung cấp. Font Be Vietnam Pro và KaTeX được đóng gói từ dependency, không tải CDN khi thi. Nội dung cấu trúc dùng tham chiếu 2026; UI dùng ảnh tham chiếu 2027, không khẳng định là giao diện chính thức thống nhất.

| Tài liệu                             | Nội dung                        |
| ------------------------------------ | ------------------------------- |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Các lớp và luồng xử lý          |
| [REQUIREMENTS](docs/REQUIREMENTS.md) | Phạm vi, phần chưa triển khai   |
| [DATABASE](docs/DATABASE.md)         | ERD và snapshot                 |
| [API](docs/API.md)                   | Endpoint, quyền và lỗi          |
| [V-SAT](docs/exams/VSAT.md)          | Nguồn nghiên cứu, ảnh, giả định |
| [SECURITY](docs/SECURITY.md)         | Biện pháp và giới hạn           |
| [DEPLOYMENT](docs/DEPLOYMENT.md)     | Cấu hình máy chủ và sao lưu     |
| [VERIFICATION](docs/VERIFICATION.md) | Kết quả thực tế và việc còn lại |
| [ROADMAP](docs/ROADMAP.md)           | Các giai đoạn sau               |
| [FILE_INDEX](docs/FILE_INDEX.md)     | Cây thư mục mã nguồn thực tế    |

Chủ dự án đã cho phép triển khai lên VPS sau khi hoàn thiện và nghiệm thu. UI/UX 2.0 hiện chưa được deploy do các kiểm tra runtime còn bị chặn; xem TEST_REPORT để biết điều kiện còn thiếu.
