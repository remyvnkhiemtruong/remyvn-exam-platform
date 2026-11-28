import { PageHeading } from '@/components/common';
export default function Help() {
  return (
    <article className="container section narrow prose">
      <PageHeading
        eyebrow="HƯỚNG DẪN"
        title="Cách làm bài"
        description="Đăng nhập, chọn môn và chọn đề."
      />
      <ol>
        <li>Mở đề, chọn chế độ và đọc hướng dẫn.</li>
        <li>Bấm “Bắt đầu thi” để tính giờ.</li>
        <li>
          Chọn số câu ở thanh dưới để chuyển câu. Bấm biểu tượng bóng đèn để đánh dấu câu cần xem
          lại.
        </li>
        <li>Kiểm tra trạng thái lưu trước khi nộp bài.</li>
        <li>Bấm “Nộp bài” và chờ xác nhận. Đáp án hiển thị khi được công bố.</li>
      </ol>
      <h2 id="question-types">Cách trả lời</h2>
      <ul>
        <li>
          <strong>Đúng/Sai:</strong> chọn một ô cho mỗi ý.
        </li>
        <li>
          <strong>Bốn lựa chọn:</strong> chọn A, B, C hoặc D.
        </li>
        <li>
          <strong>Ghép hợp:</strong> chọn đáp án từ danh sách ở mỗi ý.
        </li>
        <li>
          <strong>Trả lời ngắn:</strong> nhập theo yêu cầu của câu hỏi.
        </li>
        <li>
          <strong>Tự luận:</strong> nhập bài viết. Phần này chờ chấm.
        </li>
      </ul>
      <h2>Mất mạng hoặc lỗi lưu bài</h2>
      <p>
        Kiểm tra trạng thái lưu ở cuối trang. Bản nháp được giữ trên thiết bị và gửi lại khi có
        mạng, nếu bài còn thời gian. Đáp án gửi sau hạn không được tính điểm.
      </p>
      <p>
        Nếu có thông báo xung đột bài lưu, giữ nguyên dữ liệu trình duyệt và liên hệ quản trị viên.
      </p>
      <h2>Quên mật khẩu</h2>
      <p>Liên hệ quản trị viên để được cấp lại.</p>
    </article>
  );
}
