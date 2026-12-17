'use client';

import Link from 'next/link';

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="standalone-status-page">
      <div className="standalone-status-card" role="alert">
        <p className="eyebrow">SỰ CỐ HỆ THỐNG</p>
        <h1>Đã xảy ra lỗi ngoài ý muốn</h1>
        <p>
          Hệ thống gặp sự cố tạm thời khi tải trang này. Vui lòng thử lại hoặc quay lại trang chủ.
        </p>
        <div className="standalone-status-actions">
          <button type="button" className="button button-primary" onClick={reset}>
            Thử lại
          </button>
          <Link className="button button-secondary" href="/">
            Quay lại trang chủ
          </Link>
        </div>
      </div>
    </div>
  );
}
