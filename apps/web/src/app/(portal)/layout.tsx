import type { ReactNode } from 'react';
import { SiteShell } from '@/components/layout/site-shell';
import { getServerUser } from '@/lib/server-api';
import '@/design-system/tokens.css';
import '@/design-system/portal.css';

export const dynamic = 'force-dynamic';

export default async function PortalLayout({ children }: { children: ReactNode }) {
  const maintenanceMode = process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
  const initialUser = maintenanceMode ? await getServerUser().catch(() => null) : null;
  return (
    <SiteShell
      maintenanceMode={maintenanceMode}
      initialAuthenticated={Boolean(initialUser)}
    >
      {children}
    </SiteShell>
  );
}
