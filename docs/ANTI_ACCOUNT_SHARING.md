# Hướng dẫn Vận hành & Triển khai Hệ thống Chống Dùng Chung Tài Khoản (RemyVN)

Tài liệu này mô tả kiến trúc, biến môi trường, quy trình bật thử theo từng đợt, quy trình khôi phục khi học sinh mất máy, chỉ số cần theo dõi và cách hoàn tác an toàn không làm mất bài thi.

---

## 1. Giới hạn kỹ thuật cần công bố rõ

- **Thu hồi phiên trên web không tự đóng quyền Google Meet hoặc Google Drive.** Khi học sinh rời lớp hoặc bị vô hiệu hóa, quản trị viên cần đồng bộ lại quyền Meet/Drive của các buổi học liên quan.
- **Không thể thu hồi chắc chắn tệp đã tải về máy cá nhân hoặc ngăn camera vật lý bên ngoài quay màn hình.**
- **Mã truy vết watermark chỉ xác định bản đã phát hành cho phiên/lượt thi cụ thể, không phải bằng chứng duy nhất để quy kết cá nhân phát tán.** Mọi xử lý phải đối chiếu thêm quyền truy cập, lịch sử phiên và quy trình khiếu nại/giải trình.
- **Hồ sơ trình duyệt (`exam_device`) là mã ngẫu nhiên phía server gắn với trình duyệt và tài khoản**, không phải nhận diện phần cứng tuyệt đối; nếu người dùng xóa cookie hoặc dùng trình duyệt ẩn danh sẽ phải xác minh lại.
- **Giới hạn Google Meet theo gói tài khoản**: Tài khoản Gmail cá nhân / Google AI Pro có thể không hỗ trợ một số thiết lập chỉ có trên Google Workspace (như watermark Meet tích hợp hoặc tắt hoàn toàn quyền xin vào phòng qua API). Hệ thống áp dụng `accessType: RESTRICTED` theo cơ chế best-effort và ghi rõ khi không hỗ trợ.

---

## 2. Biến môi trường & Giá trị mặc định an toàn

Tất cả các cờ cưỡng chế đều mặc định **`false`** để đảm bảo tương thích ngược 100% với môi trường hiện hữu cho tới khi quản trị viên chủ động kích hoạt:

| Biến môi trường | Mặc định | Tác dụng |
|---|---:|---|
| `ANTI_SHARE_MONITORING_ENABLED` | `true` | Bật giám sát và ghi cảnh báo rủi ro (chế độ chỉ cảnh báo `WARN_ONLY`). |
| `ANTI_SHARE_DEVICE_POLICY_ENABLED` | `false` | Bật giới hạn thiết bị tin cậy (2 trình duyệt), xác minh Google trên máy mới, 2 lần tự thay/30 ngày, chế độ máy dùng chung và xác nhận chuyển phiên. |
| `ANTI_SHARE_EXAM_LOCK_ENABLED` | `false` | Bật khóa lượt thi theo phiên/thiết bị/`controlVersion`; giữ nguyên phiên đang thi `SIMULATION`/contest, bắt buộc duyệt `ExamTransferRequest` mới được chuyển máy. |
| `ANTI_SHARE_ADMIN_MFA_ENABLED` | `false` | Bật bắt buộc MFA (TOTP/Passkey) và xác thực lại Step-up (15 phút) cho hành động nhạy cảm của quản trị viên. |
| `ANTI_SHARE_WATERMARK_ENABLED` | `false` | Bật cấp & hiển thị mã truy vết giả danh ngắn (`XXXX-XXXX`, không lộ email/SĐT) trong phòng thi. |
| `ANTI_SHARE_ENFORCE_RISK_ACTIONS` | `false` | **Giữ `false` (chỉ cảnh báo)** trong giai đoạn đầu để đánh giá tỷ lệ cảnh báo nhầm trước khi áp hành động tự động. |
| `ANTI_SHARE_REQUIRE_DEVICE_POP` | `false` | Yêu cầu bằng chứng sở hữu khóa ECDSA P-256 (Web Crypto) trên thiết bị tin cậy đã đăng ký khóa. |
| `ANTI_SHARE_MAX_TRUSTED_DEVICES` | `2` | Số trình duyệt tin cậy tối đa mỗi học sinh (1–10). |
| `ANTI_SHARE_MAX_SELF_REPLACEMENTS_30D` | `2` | Số lần học sinh tự thay thế máy trong cửa sổ trượt 30 ngày (1–20). |
| `ANTI_SHARE_CHALLENGE_TTL_SECONDS` | `600` | Thời hạn mỗi phiên chờ xác minh (10 phút). |
| `ANTI_SHARE_TRANSFER_TTL_SECONDS` | `900` | Thời hạn mỗi yêu cầu duyệt chuyển máy thi (15 phút). |
| `ANTI_SHARE_STEP_UP_TTL_SECONDS` | `900` | Hiệu lực xác thực lại Step-up của quản trị viên (15 phút). |
| `ANTI_SHARE_MONITORING_RETENTION_DAYS` | `90` | Thời hạn lưu giữ `SecurityRiskEvent`, `SecurityAlert`, `ContentWatermarkGrant` (không xóa `AuditLog` hay bài thi). |
| `ANTI_SHARE_LAB_IP_PREFIXES` | *(rỗng)* | Danh sách IP/CIDR phòng máy trường học miễn trừ cảnh báo trùng IP (VD: `203.0.113.0/24,198.51.100.10`). |
| `GOOGLE_STRICT_VERIFIED_EMAIL_ONLY` | `false` | Mục 003: khi `true`, học sinh chỉ dùng `googleEmail` đã xác minh OAuth cho lời mời Meet & quyền Drive. |
| `AUTH_MFA_ENCRYPTION_KEY` | *(rỗng)* | Khóa AES-256-GCM 32 byte hex mã hóa secret TOTP (fallback `GOOGLE_TOKEN_ENCRYPTION_KEY`, fail-closed ở production). |
| `WEBAUTHN_RP_ID` / `WEBAUTHN_RP_NAME` | *(từ `WEB_ORIGIN`)* | Thông số Relying Party cho WebAuthn/Passkey. |

---

## 3. Quy trình bật thử từng bước cho một nhóm nhỏ

1. **Bước 0 — Chuẩn bị dữ liệu & Backup**:
   - Sao lưu đầy đủ database trước khi áp dụng migration `202612180001_anti_account_sharing_foundation` (migration hoàn toàn additive, giữ nguyên mọi bảng và dữ liệu cũ).
   - Chạy `GET /api/v1/admin/security/google-email-audit` (hoặc mở tab **Bảo mật & Chống dùng chung -> Rà soát Email Google**) để xử lý các học sinh chưa liên kết Google hoặc có email hồ sơ lệch `googleEmail`.
   - Cấu hình `ANTI_SHARE_LAB_IP_PREFIXES` cho dải IP Wi-Fi / phòng máy của trường (nếu học sinh thi tại trường).
2. **Bước 1 — Chỉ giám sát (`MONITORING_ENABLED=true`, mọi cờ cưỡng chế = `false`)**:
   - Theo dõi 3–7 ngày trong mục **Cảnh báo rủi ro** để đo tỷ lệ cảnh báo nhầm, đảm bảo không phạt oan đổi Wi-Fi ↔ 4G hay dùng chung mạng trường.
3. **Bước 2 — Bật MFA cho quản trị viên (`ANTI_SHARE_ADMIN_MFA_ENABLED=true`)**:
   - Yêu cầu quản trị viên cài đặt TOTP tại `/admin?tab=security` → sub-tab **MFA & Chính sách**, lưu 10 mã khôi phục 1 lần ở nơi an toàn trước khi bật cưỡng chế.
4. **Bước 3 — Bật thử nghiệm trên 1 lớp (Pilot)**:
   - Bật `ANTI_SHARE_EXAM_LOCK_ENABLED=true` và `ANTI_SHARE_WATERMARK_ENABLED=true` trong khung giờ kiểm tra của 1 lớp (hoặc dùng nút cấu hình runtime tại `/admin?tab=security` → **MFA & Chính sách**).
   - Phân công giáo viên lớp trực sẵn ở tab **Chuyển máy thi** (`/admin?tab=security`) để duyệt kịp thời nếu học sinh gặp sự cố máy trong giờ thi.
5. **Bước 4 — Bật giới hạn 2 thiết bị (`ANTI_SHARE_DEVICE_POLICY_ENABLED=true`) và Mục 003 (`GOOGLE_STRICT_VERIFIED_EMAIL_ONLY=true`)**:
   - Chỉ bật sau khi tỷ lệ học sinh liên kết Google của lớp đạt 100% và đã hoàn tất kiểm thử chuyển máy ở Bước 3.

---

## 4. Các chỉ số cần theo dõi khi vận hành

- **Thời gian duyệt chuyển máy thi**: thời gian từ lúc học sinh gửi yêu cầu (`EXAM_TRANSFER_REQUESTED`) đến lúc giáo viên/admin duyệt (`EXAM_TRANSFER_APPROVED`) và hoàn tất chuyển quyền (`EXAM_CONTROL_TRANSFERRED`).
- **Tỷ lệ ca khôi phục thiết bị (`DEVICE_RECOVERY_ADMIN`) & vượt hạn mức 2 lần/30 ngày**: nếu tăng cao bất thường, kiểm tra trình duyệt tự xóa cookie hoặc học sinh quên chọn **Máy dùng chung**.
- **Tỷ lệ cảnh báo nhầm (`FALSE_POSITIVE` / tổng `SecurityAlert`)**: tinh chỉnh `ANTI_SHARE_LAB_IP_PREFIXES` nếu phát sinh từ phòng máy chung IP.
- **Sự cố đồng bộ Drive/Meet**: kiểm tra `googleSyncError` và `ADMIN_GOOGLE_DRIVE_PUBLIC_SHARE_BLOCKED` để chắc chắn không có bản ghi nào rò rỉ quyền `anyone`/`domain`.
- **Gián đoạn thi do khóa phiên**: xác nhận mọi lỗi `409 ATTEMPT_LOCKED_OTHER_DEVICE` đều là tranh chấp thực sự giữa 2 phiên, không phải do tải lại trang hay đổi mạng.

---

## 5. Quy trình khôi phục khi học sinh mất / hỏng máy

1. **Học sinh vẫn còn truy cập trên máy khác (vd. điện thoại)**:
   - Vào **Hồ sơ học sinh → Thiết bị & Bảo mật** (`/student?section=security`).
   - Bấm **Báo mất máy khẩn cấp** trên thiết bị bị mất → hệ thống thu hồi ngay thiết bị & mọi phiên liên quan (`LOST_DEVICE_REVOKE`) và **không trừ vào hạn mức tự thay máy 30 ngày**.
2. **Học sinh không còn thiết bị nào hoặc đã hết hạn mức 2 lần/30 ngày**:
   - Học sinh liên hệ giáo viên/quản trị viên (kênh đã xác minh danh tính).
   - Quản trị viên vào `/admin?tab=security` → **Phiên & Khôi phục** → tìm học sinh → chọn **Khôi phục thiết bị**:
     - `REVOKE_LOST_DEVICE`: thu hồi riêng thiết bị bị mất/hỏng.
     - `RESET_ALL_DEVICES`: thu hồi toàn bộ thiết bị cũ để học sinh đăng nhập và xác minh Google lại từ đầu.
     - `GRANT_RECOVERY_BYPASS`: ghi nhận ngoại lệ khôi phục có lý do & người duyệt (`AuditLog: DEVICE_RECOVERY_ADMIN`).
3. **Học sinh bị hỏng máy đúng lúc đang thi `SIMULATION` / contest**:
   - Học sinh đăng nhập trên máy dự phòng → xác minh Google → gửi **Yêu cầu chuyển máy** kèm lý do.
   - Giáo viên phụ trách lớp (hoặc Admin) vào `/admin?tab=security` → **Duyệt chuyển máy thi** → kiểm tra đúng học sinh & bấm **Duyệt**.
   - Máy mới tự động tiếp nhận toàn bộ đáp án đã lưu trên server và **giữ nguyên hạn giờ gốc**; máy cũ lập tức bị khóa ghi (`409 ATTEMPT_CONTROL_TRANSFERRED`).

---

## 6. Cách hoàn tác an toàn (Rollback) không làm mất bài thi

- **Hoàn tác tức thì (0 giây downtime, không mất dữ liệu)**:
  - Cách 1 (trong lúc chạy): Admin vào `/admin?tab=security` → **MFA & Chính sách**, tắt `devicePolicyEnabled`, `examLockEnabled`, `watermarkEnabled`, `adminMfaEnabled` (áp dụng ngay lập tức trên runtime, mọi bài thi đang chạy vẫn tiếp tục bình thường và giữ nguyên đáp án/hạn giờ).
  - Cách 2 (qua biến môi trường): đặt lại các biến `ANTI_SHARE_*_ENABLED=false` trong file env và khởi động lại container `api` & `web`.
- **Tuyệt đối KHÔNG chạy `prisma migrate reset` hoặc xóa cột/bảng migration**:
  - Migration `202612180001_anti_account_sharing_foundation` hoàn toàn additive (nullable / default an toàn), nên mã ứng dụng vẫn chạy hoàn toàn ổn định ngay cả khi toàn bộ cờ tính năng ở trạng thái `false`, đồng thời bảo toàn toàn bộ bài thi, lịch sử điểm và `AuditLog`.

---

## 7. Đối chiếu nhanh 12 mục ưu tiên trước

| Mục | Biện pháp | Trạng thái trong mã nguồn |
|---|---|---|
| **003** | Tách email liên hệ & email Google xác minh | Đã cài đặt sau cờ `GOOGLE_STRICT_VERIFIED_EMAIL_ONLY` + báo cáo `GET /admin/security/google-email-audit`. |
| **011** | Một phiên đăng nhập hoạt động (chuyển phiên nguyên tử) | Đã cài đặt qua `SecurityStoreService.createSessionAtomic` + `AuthChallenge` + xác nhận chuyển phiên. |
| **019** | Bảo vệ phiên đang học/đang thi | Máy lạ không đá được bài thi `SIMULATION`/contest; bắt buộc duyệt `ExamTransferRequest`. |
| **025** | Thu hồi khi mất quyền | Thu hồi web session + thiết bị ngay lập tức; Drive reconcile qua hàng đợi retry định kỳ (`google.service.ts`). |
| **032** | Google Meet Restricted | Đã bổ sung best-effort `config.accessType = 'RESTRICTED'` (phụ thuộc gói Google). |
| **033** | Tắt quyền xin vào Meet | Ghi rõ phụ thuộc gói Workspace; tài khoản Gmail cá nhân cần chủ phòng duyệt thủ công. |
| **038** | Chọn chế độ ghi hình / watermark Meet | Ghi rõ Meet tắt watermark tích hợp khi ghi hình; kết hợp bảo vệ Drive bản xem lại. |
| **043** | Kiểm tra quyền kế thừa Drive | Đã đọc `permissionDetails(inherited,inheritedFrom)` khi đồng bộ quyền bản ghi Drive. |
| **047** | Kiểm tra trước khi công bố bản ghi | Fail closed: nếu không thu hồi được quyền `anyone`/`domain`, **không** công bố `youtubeUrl` và ghi lỗi rõ. |
| **049** | Loại bỏ Unlisted YouTube cho bài kín | Bản ghi đồng bộ chuẩn hóa dùng Drive Restricted Viewer (`copyRequiresWriterPermission: true`, `writersCanShare: false`). |
| **053** | Đóng dấu / Watermark truy vết giả danh | Đã cài đặt watermark mã ngắn `XXXX-XXXX` trên phòng thi sau cờ `ANTI_SHARE_WATERMARK_ENABLED` + sổ đối chiếu `ContentWatermarkGrant`. |
| **117** | Khoanh vùng đúng tài nguyên & thu hồi | Admin có nút thu hồi phiên, thu hồi thiết bị, tra cứu watermark có `AuditLog`, và đồng bộ lại quyền Drive theo buổi. |
