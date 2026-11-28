import { PageHeading } from '@/components/common';
export default function Policy() {
  return (
    <article className="container section narrow prose">
      <PageHeading
        eyebrow="QUY ĐỊNH"
        title="Quy định làm bài"
        description="Sử dụng tài khoản của bạn. Không chia sẻ mật khẩu hoặc làm bài hộ."
      />
      <h2>Thời gian và bài nộp</h2>
      <p>
        Chỉ đáp án được nhận trước hạn mới được chấm. Tải lại trang không làm tăng thời gian. Sau
        khi nộp thành công, bạn không thể sửa bài.
      </p>
      <h2>Dữ liệu được lưu</h2>
      <p>
        Trang lưu bài làm, kết quả, lịch sử lưu và thao tác chuyển tab để xử lý sự cố. Chuyển tab
        không tự động bị coi là gian lận. Trang không dùng camera, micro hoặc ghi màn hình.
      </p>
      <p>Bản nháp được giữ trên thiết bị. Không dùng chung hồ sơ trình duyệt khi đang làm bài.</p>
    </article>
  );
}
