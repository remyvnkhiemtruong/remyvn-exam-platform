import { redirectToRoleHome } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  await redirectToRoleHome();
}
