'use client';

import type { ReactNode } from 'react';
import { useUser } from '@/components/providers';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
import { GoogleLinkModal } from '@/components/google-link-modal';

export default function ExamLayout({ children }: { children: ReactNode }) {
  const user = useUser();
  const mustChangePassword = Boolean(user.data?.mustChangePassword);
  const mustLinkGoogle = Boolean(!mustChangePassword && user.data?.mustLinkGoogle);
  const onboardingBlocked = mustChangePassword || mustLinkGoogle;

  return (
    <>
      {onboardingBlocked ? null : children}
      {user.data && <FirstLoginPasswordModal user={user.data} />}
      {user.data && <GoogleLinkModal user={user.data} />}
    </>
  );
}
