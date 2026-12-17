import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '@/components/common';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Hướng dẫn sử dụng',
  description:
    'Hướng dẫn nhận tài khoản, liên kết Google, làm bài thi và quản lý lớp học trực tuyến cho học sinh và giáo viên.',
};

export default function HelpPage() {
  return (
    <div className="container section narrow">
      <PageHeading
        eyebrow="HƯỚNG DẪN SỬ DỤNG"
        title={`Hướng dẫn sử dụng ${site.name}`}
        description="Quy trình kích hoạt tài khoản, tham gia lớp học trực tuyến Google Meet và làm bài thi mô phỏng cho học sinh và giáo viên."
      />

      <article className="prose">
        <h2>1. Dành cho Học sinh</h2>
        <ol>
          <li>
            <strong>Nhận tài khoản tạm thời:</strong> Nếu chưa có tài khoản, truy cập trang{' '}
            <Link className="text-link" href="/dang-ky">
              Tra cứu &amp; nhận tài khoản
            </Link>
            , nhập đúng họ và tên, tên lớp (ví dụ: <code>12A1</code>) và chọn lớp học trực tuyến để
            nhận tên đăng nhập cùng mật khẩu tạm thời. Hãy sao chép và lưu lại ngay trước khi rời
            trang.
          </li>
          <li>
            <strong>Đổi mật khẩu lần đầu &amp; liên kết Google:</strong> Khi đăng nhập lần đầu, hệ
            thống yêu cầu bạn đổi sang mật khẩu mới (tối thiểu 8 ký tự) và liên kết đúng tài khoản
            Gmail cá nhân. Tài khoản Gmail này được dùng để tự động ghi nhận điểm danh trên Google
            Meet và cấp quyền xem lại video bài giảng.
          </li>
          <li>
            <strong>Chờ duyệt vào lớp:</strong> Sau khi gửi yêu cầu tham gia lớp, bạn có thể theo
            dõi trạng thái duyệt trực tiếp trên giao diện học sinh. Nếu yêu cầu bị từ chối kèm ghi
            chú của quản trị viên, bạn có thể chọn lớp khác và gửi lại yêu cầu ngay trên trang.
          </li>
          <li>
            <strong>Tham gia kỳ thi:</strong> Vào mục <strong>Kỳ thi</strong>, chọn đề thi đang mở
            (nhập mã truy cập nếu giáo viên yêu cầu) và bắt đầu làm bài. Mọi đáp án đều được tự động
            lưu định kỳ; không đóng trình duyệt khi đang nộp bài. Với các đề thi có phần nói (H-SCA),
            hãy cho phép trình duyệt sử dụng micro khi được hỏi.
          </li>
          <li>
            <strong>Lớp học trực tuyến &amp; Trao đổi:</strong> Vào mục <strong>Lớp học</strong> để
            tham gia buổi học Google Meet đúng giờ, kiểm tra kết quả điểm danh và xem lại bản ghi
            video. Khi có câu hỏi về bài tập hoặc đề thi, mở mục <strong>Trao đổi</strong> để gửi
            thắc mắc trực tiếp tới giáo viên.
          </li>
          <li>
            <strong>Đổi mật khẩu chủ động:</strong> Bất cứ lúc nào sau khi đăng nhập, bạn có thể bấm
            biểu tượng chìa khóa trên thanh điều hướng để cập nhật mật khẩu mới.
          </li>
        </ol>

        <h2>2. Dành cho Giáo viên &amp; Quản trị viên</h2>
        <ul>
          <li>
            <strong>Quản lý học sinh &amp; yêu cầu vào lớp:</strong> Truy cập khu vực{' '}
            <strong>Quản trị / Giáo viên</strong> để duyệt hoặc từ chối yêu cầu tham gia lớp, quản lý
            danh sách học sinh và cấp quyền truy cập kỳ thi.
          </li>
          <li>
            <strong>Tổ chức kỳ thi &amp; chấm tự luận:</strong> Quản lý đề thi, mở kỳ thi theo khung
            giờ hoặc mã truy cập, chấm bài tự luận theo thang tiêu chí (rubric) và công bố đáp án,
            bảng điểm khi kết thúc.
          </li>
          <li>
            <strong>Lớp học Google Meet &amp; Google Drive:</strong> Tạo phòng Google Meet cho từng
            buổi học, đồng bộ thời lượng tham gia để chấm điểm danh tự động và gắn video bài giảng
            từ Google Drive cho học sinh xem lại.
          </li>
          <li>
            <strong>Giải đáp học sinh:</strong> Theo dõi thông báo mới trên biểu tượng chuông và trả
            lời các câu hỏi của học sinh trong mục <strong>Trao đổi</strong>.
          </li>
        </ul>

        <h2>3. Câu hỏi thường gặp &amp; Xử lý sự cố</h2>
        <ul>
          <li>
            <strong>Quên mật khẩu:</strong> Liên hệ trực tiếp giáo viên phụ trách lớp hoặc quản trị
            viên để được đặt lại mật khẩu tạm thời.
          </li>
          <li>
            <strong>Báo lỗi &ldquo;Tài khoản Google đã được liên kết với học sinh khác&rdquo;:</strong>{' '}
            Kiểm tra lại xem bạn có đang đăng nhập trình duyệt bằng Gmail của người thân/bạn học hay
            không, sau đó chọn đúng Gmail cá nhân của mình để liên kết.
          </li>
          <li>
            <strong>Không thấy lớp học hoặc kỳ thi của lớp:</strong> Kiểm tra trạng thái yêu cầu
            tham gia lớp (có thể đang chờ quản trị viên duyệt) hoặc liên hệ giáo viên để xác nhận
            bạn đã được thêm vào đúng lớp.
          </li>
        </ul>
      </article>

      <div className="portal-actions">
        <Link className="button button-primary button-small" href="/login">
          Về trang đăng nhập
        </Link>
        <Link className="button button-secondary button-small" href="/policy">
          Chính sách bảo mật
        </Link>
      </div>
    </div>
  );
}
