'use client';

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="container section">
      <h1>Đã xảy ra lỗi ngoài ý muốn</h1>
      <p>Hệ thống gặp sự cố tạm thời khi tải trang này. Vui lòng thử lại.</p>
      <button type="button" className="button button-primary" onClick={reset}>
        Thử lại
      </button>
    </div>
  );
}
