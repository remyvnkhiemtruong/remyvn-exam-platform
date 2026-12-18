import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getServerUser } from '@/lib/server-api';
import { AdminDashboard } from '@/features/admin/admin-dashboard';
import { LoginForm } from '@/features/auth/login-form';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Quản trị hệ thống',
};

export default async function AdminPage() {
  const maintenanceMode = process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
  const user = await getServerUser();
  if (!user) {
    if (maintenanceMode) {
      return (
        <div className="login-page">
          <LoginForm staffOnly />
        </div>
      );
    }
    redirect('/login?next=/admin');
  }
  const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
  if (!isStaff) {
    redirect(maintenanceMode ? '/maintenance' : '/contests');
  }
  return (
    <Suspense
      fallback={
        <div className="container admin-shell">
          <p>Đang tải trang quản trị...</p>
        </div>
      }
    >
      <AdminDashboard initialRoles={user.roles} />
    </Suspense>
  );
}
