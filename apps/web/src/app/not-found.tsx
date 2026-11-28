import Link from 'next/link';
export default function NotFound() {
  return (
    <div className="container section">
      <p className="eyebrow">404</p>
      <h1>Không tìm thấy trang</h1>
      <Link className="button button-primary" href="/">
        Về trang chủ
      </Link>
    </div>
  );
}
