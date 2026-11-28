import type { ReactNode } from 'react';
import { SiteShell } from '@/components/layout/site-shell';
import '@/design-system/tokens.css';
import '@/design-system/portal.css';
export default function PortalLayout({ children }: { children: ReactNode }) {
  return <SiteShell>{children}</SiteShell>;
}
