import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import 'katex/dist/katex.min.css';
import './globals.css';
import { Providers } from '@/components/providers';
import { site } from '@/lib/site';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: { default: site.name, template: `%s | ${site.name}` },
  description:
    'Luyện thi V-SAT, HSA và QDA. Chọn đề, làm bài trong phòng thi mô phỏng và xem kết quả.',
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
