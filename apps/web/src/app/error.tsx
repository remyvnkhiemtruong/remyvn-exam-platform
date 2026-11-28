'use client';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="container section" role="alert">
      <h1>Chưa thể tải nội dung</h1>
      <p>Vui lòng thử lại khi kết nối ổn định.</p>
      <button className="button button-primary" onClick={reset}>
        Thử lại
      </button>
    </div>
  );
}
