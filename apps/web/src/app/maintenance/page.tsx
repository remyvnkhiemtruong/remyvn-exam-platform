import type { Metadata } from 'next';
import { Wrench } from 'lucide-react';
import { site } from '@/lib/site';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: `Đang cập nhật hệ thống · ${site.name}`,
  robots: { index: false, follow: false },
};

export default function MaintenancePage() {
  return (
    <main
      style={{
        minHeight: '100dvh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        background: 'var(--background, #fafafa)',
        color: 'var(--text, #111827)',
      }}
    >
      <section
        aria-labelledby="maintenance-title"
        style={{
          width: '100%',
          maxWidth: '520px',
          background: 'var(--surface, #ffffff)',
          border: '1px solid var(--border, #e5e7eb)',
          borderRadius: '16px',
          padding: '40px 32px',
          textAlign: 'center',
          boxShadow: 'var(--shadow-modal, 0 12px 32px rgba(15, 23, 42, 0.1))',
        }}
      >
        <div
          aria-hidden="true"
          style={{
            width: '56px',
            height: '56px',
            borderRadius: '14px',
            margin: '0 auto 20px',
            display: 'grid',
            placeItems: 'center',
            background: 'var(--soft-blue, #f1f5f9)',
            color: 'var(--primary, #1e3a5f)',
          }}
        >
          <Wrench size={26} />
        </div>

        <span
          style={{
            display: 'inline-block',
            padding: '5px 12px',
            borderRadius: '999px',
            fontSize: '0.8125rem',
            fontWeight: 600,
            letterSpacing: '0.01em',
            background: 'var(--portal-warning-bg, #fffbeb)',
            color: 'var(--portal-warning, #b45309)',
            border: '1px solid var(--portal-warning-border, #fde68a)',
            marginBottom: '16px',
          }}
        >
          Đang bảo trì &amp; nâng cấp
        </span>

        <h1
          id="maintenance-title"
          style={{
            margin: '0 0 12px',
            fontSize: '1.5rem',
            lineHeight: 1.3,
            fontWeight: 700,
          }}
        >
          Đang thực hiện cập nhật hệ thống
        </h1>

        <p
          style={{
            margin: '0 0 16px',
            fontSize: '0.975rem',
            lineHeight: 1.65,
            color: 'var(--muted, #475569)',
          }}
        >
          {site.name} hiện đang tạm khóa đăng nhập dành cho học sinh để cập nhật ngân hàng câu hỏi và tối ưu hiệu năng.
        </p>

        <p
          style={{
            margin: 0,
            fontSize: '0.9rem',
            lineHeight: 1.6,
            color: 'var(--muted, #64748b)',
          }}
        >
          Vui lòng quay lại sau khi quá trình cập nhật hoàn tất. Xin cảm ơn sự thông cảm của bạn.
        </p>
      </section>
    </main>
  );
}
