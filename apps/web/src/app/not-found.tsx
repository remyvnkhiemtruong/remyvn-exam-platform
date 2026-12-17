import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="standalone-status-page">
      <div className="standalone-status-card">
        <p className="eyebrow">404</p>
        <h1>Không tìm thấy trang</h1>
        <p>Đường dẫn bạn truy cập không tồn tại hoặc nội dung hiện không khả dụng.</p>
        <div className="standalone-status-actions">
          <Link className="button button-primary" href="/">
            Quay lại trang chủ
          </Link>
        </div>
      </div>
    </div>
  );
}
