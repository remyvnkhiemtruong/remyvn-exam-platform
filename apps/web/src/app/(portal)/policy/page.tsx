import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeading } from '@/components/common';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Chính sách bảo mật',
  description:
    'Chính sách bảo mật thông tin tài khoản, dữ liệu bài thi và quyền truy cập Google OAuth, Google Meet, Google Drive.',
};

export default function PolicyPage() {
  return (
    <div className="container section narrow">
      <PageHeading
        eyebrow="BẢO MẬT & QUYỀN RIÊNG TƯ"
        title="Chính sách bảo mật & Quyền truy cập Google"
        description={`Áp dụng cho học sinh, giáo viên và quản trị viên sử dụng ${site.name}.`}
      />

      <article className="prose">
        <h2>1. Thông tin tài khoản và dữ liệu học tập</h2>
        <p>
          Hệ thống chỉ lưu trữ các thông tin cần thiết phục vụ việc tổ chức lớp học trực tuyến và kỳ
          thi đánh giá năng lực / tốt nghiệp THPT:
        </p>
        <ul>
          <li>Thông tin định danh tài khoản: họ và tên, tên đăng nhập, khối, lớp và trường học (nếu có).</li>
          <li>
            Kết quả học tập: bài làm trắc nghiệm và tự luận, thời gian làm bài, điểm số, nhận xét
            rubric của giáo viên và trao đổi học tập.
          </li>
          <li>
            Dữ liệu điểm danh lớp học trực tuyến: thời lượng tham gia buổi học Google Meet và trạng
            thái điểm danh do giáo viên quản lý.
          </li>
        </ul>

        <h2>2. Quyền truy cập Google OAuth, Google Meet và Google Drive</h2>
        <p>
          Việc tích hợp Google tuân thủ nguyên tắc phân quyền tối thiểu, phân tách rõ giữa tài khoản
          học sinh và tài khoản Google Workspace của nhà trường / quản trị viên:
        </p>
        <ul>
          <li>
            <strong>Đối với Học sinh (liên kết Google OAuth):</strong> Hệ thống chỉ yêu cầu xác thực
            danh tính cơ bản (mã định danh Google và địa chỉ Gmail) nhằm tự động đối chiếu điểm danh
            khi tham gia phòng học Google Meet và cấp quyền xem lại video bài giảng trên Google
            Drive. Hệ thống <strong>không</strong> đọc hộp thư Gmail, <strong>không</strong> xem hay
            chỉnh sửa bất kỳ tệp cá nhân nào trên Google Drive của học sinh.
          </li>
          <li>
            <strong>Đối với Quản trị viên / Giáo viên:</strong> Tài khoản Google Workspace do quản
            trị viên ủy quyền được dùng để tạo liên kết Google Meet cho từng buổi học, đồng bộ báo
            cáo thời lượng tham gia Meet của học sinh trong lớp và chia sẻ bản ghi video buổi học từ
            Google Drive ở chế độ chỉ xem cho đúng thành viên lớp.
          </li>
        </ul>

        <h2>3. Bảo vệ phiên đăng nhập và toàn vẹn bài thi</h2>
        <ul>
          <li>
            Mật khẩu người dùng được băm bằng thuật toán bảo mật một chiều; mật khẩu tạm thời bắt
            buộc phải thay đổi ngay trong lần đăng nhập đầu tiên.
          </li>
          <li>
            Phiên đăng nhập sử dụng cookie <code>HttpOnly</code> kèm mã chống giả mạo yêu cầu
            (CSRF). Khi đổi mật khẩu, tất cả các phiên đăng nhập cũ trên thiết bị khác sẽ tự động bị
            thu hồi.
          </li>
          <li>
            Đáp án trong phòng thi được tự động đồng bộ liên tục về máy chủ kèm nhật ký kiểm toán để
            bảo vệ quyền lợi của thí sinh khi xảy ra sự cố kết nối.
          </li>
        </ul>

        <h2>4. Quyền của người dùng và liên hệ hỗ trợ</h2>
        <p>
          Học sinh và phụ huynh có quyền yêu cầu kiểm tra, cập nhật thông tin hồ sơ hoặc đề nghị
          hủy liên kết tài khoản Google khi thay đổi địa chỉ Gmail bằng cách liên hệ trực tiếp với
          giáo viên phụ trách hoặc quản trị viên hệ thống
          {site.email ? (
            <>
              {' '}
              qua email{' '}
              <a className="text-link" href={`mailto:${site.email}`}>
                {site.email}
              </a>
            </>
          ) : null}
          .
        </p>
      </article>

      <div className="portal-actions">
        <Link className="button button-primary button-small" href="/help">
          Xem hướng dẫn sử dụng
        </Link>
        <Link className="button button-secondary button-small" href="/login">
          Về trang đăng nhập
        </Link>
      </div>
    </div>
  );
}
