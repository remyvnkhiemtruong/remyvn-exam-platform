import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getServerUser } from '@/lib/server-api';
import { AdminDashboard } from '@/features/admin/admin-dashboard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Quản trị hệ thống',
};

export default async function AdminPage() {
  const user = await getServerUser();
  if (!user) {
    redirect('/login?next=/admin');
  }
  const isStaff = user.roles.includes('ADMIN') || user.roles.includes('TEACHER');
  if (!isStaff) {
    redirect('/contests');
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
