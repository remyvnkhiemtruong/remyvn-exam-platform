import type { ReactNode } from 'react';
import { SiteShell } from '@/components/layout/site-shell';
import { getServerUser } from '@/lib/server-api';
import '@/design-system/tokens.css';
import '@/design-system/portal.css';

export const dynamic = 'force-dynamic';

async function resolveMaintenanceMode(): Promise<boolean> {
  const envFallback = process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
  try {
    const base = (process.env.API_INTERNAL_URL || 'http://api:4000').replace(/\/$/, '');
    const res = await fetch(`${base}/api/v1/auth/maintenance`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const data = (await res.json()) as { enabled?: boolean };
      if (typeof data.enabled === 'boolean') return data.enabled;
    }
  } catch {
    // fallback to env
  }
  return envFallback;
}

export default async function PortalLayout({ children }: { children: ReactNode }) {
  const maintenanceMode = await resolveMaintenanceMode();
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
