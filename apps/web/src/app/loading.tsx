export default function Loading() {
  return (
    <div
      className="container section"
      role="status"
      aria-live="polite"
      aria-label="Đang tải nội dung"
    >
      <div className="skeleton-list">
        <div className="skeleton-row skeleton-row-sm" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
        <div className="skeleton-row" />
      </div>
    </div>
  );
}
