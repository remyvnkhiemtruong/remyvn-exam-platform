import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="container section">
      <div className="empty">
        <h1>Không tìm thấy trang</h1>
        <p>Đường dẫn không tồn tại hoặc nội dung hiện không khả dụng.</p>
        <Link className="button button-primary" href="/">
          Quay lại hệ thống
        </Link>
      </div>
    </div>
  );
}
