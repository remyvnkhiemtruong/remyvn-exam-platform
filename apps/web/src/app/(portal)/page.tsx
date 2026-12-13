'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/components/providers';

export default function RootRedirectPage() {
  const user = useUser();
  const router = useRouter();

  useEffect(() => {
    if (user.isPending) return;
    if (!user.data) {
      router.replace('/login');
      return;
    }
    const isStaff =
      user.data.roles.includes('ADMIN') || user.data.roles.includes('TEACHER');
    router.replace(isStaff ? '/admin' : '/contests');
  }, [user.isPending, user.data, router]);

  return null;
}
