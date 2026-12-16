'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, Menu, Moon, Sun, X, LogOut } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { ApiError, api, setCsrfToken } from '@/lib/api';
import { site } from '@/lib/site';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
import { GoogleLinkModal } from '@/components/google-link-modal';
import { NotificationBell } from '@/components/notification-bell';

export function SiteShell({ children }: { children: ReactNode }) {
  const pathname = usePathname(),
    user = useUser(),
    client = useQueryClient();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const mustChangePassword = Boolean(user.data?.mustChangePassword);
  const mustLinkGoogle = Boolean(!mustChangePassword && user.data?.mustLinkGoogle);
  const onboardingBlocked = mustChangePassword || mustLinkGoogle;

  const onlineAccessQuery = useQuery({
    queryKey: ['nav-online-access', user.data?.id],
    queryFn: () => api<{ permitted: boolean; items: unknown[] }>('/online-classes'),
    enabled: Boolean(user.data) && !isStaff && !onboardingBlocked,
    staleTime: 60000,
  });
  const showOnlineTab = Boolean(onlineAccessQuery.data?.permitted);

  const [menu, setMenu] = useState(false),
    [dark, setDark] = useState(false),
    [loggingOut, setLoggingOut] = useState(false),
    [error, setError] = useState(''),
    [linkSuccess, setLinkSuccess] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('google_link') === 'linked') {
      setLinkSuccess(true);
      void client.invalidateQueries({ queryKey: ['me'] });
      sp.delete('google_link');
      const clean = sp.toString();
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${clean ? `?${clean}` : ''}`,
      );
      const t = setTimeout(() => setLinkSuccess(false), 6000);
      return () => clearTimeout(t);
    }
  }, [client]);

  useEffect(() => {
    const value = localStorage.getItem('theme') === 'dark';
    setDark(value);
    document.documentElement.dataset.theme = value ? 'dark' : 'light';
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setMenu(false);
  }, [pathname]);

  // Close mobile menu on outside click or Escape key
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setMenu(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenu(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  // Auto-redirect stale/expired session cookies to /login preserving ?next=
  useEffect(() => {
    if (pathname === '/login' || pathname === '/dang-ky') return;
    if (!user.isPending && !user.isError && user.data === null) {
      const next = `${pathname}${window.location.search}`;
      const target =
        next && next !== '/' && next !== '/login'
          ? `/login?next=${encodeURIComponent(next)}`
          : '/login';
      window.location.replace(target);
    }
  }, [pathname, user.isPending, user.isError, user.data]);

  function toggleTheme() {
    const value = !dark;
    setDark(value);
    localStorage.setItem('theme', value ? 'dark' : 'light');
    document.documentElement.dataset.theme = value ? 'dark' : 'light';
  }

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError('');
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
      setCsrfToken('');
      client.clear();
      location.replace('/login');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setCsrfToken('');
        client.clear();
        location.replace('/login');
        return;
      }
      setError(e instanceof Error ? e.message : 'Không thể đăng xuất.');
      setLoggingOut(false);
    }
  }

  if (pathname === '/login' || pathname === '/dang-ky' || pathname.includes('/results/')) {
    return (
      <div className="portal-shell">
        <main id="main" tabIndex={-1}>
          {onboardingBlocked ? null : children}
        </main>
        {user.data && <FirstLoginPasswordModal user={user.data} />}
        {user.data && <GoogleLinkModal user={user.data} />}
      </div>
    );
  }

  const loginHref =
    pathname && pathname !== '/' && pathname !== '/login'
      ? `/login?next=${encodeURIComponent(pathname)}`
      : '/login';

  return (
    <div className="portal-shell">
      <a className="skip-link" href="#main">
        Đến nội dung chính
      </a>
      <header className="site-header" ref={headerRef}>
        <div
          className={
            pathname.startsWith('/admin')
              ? 'header-inner header-inner-full'
              : 'container header-inner'
          }
        >
          <Link
            href={user.data ? (isStaff ? '/admin' : '/contests') : '/'}
            className="brand"
            onClick={() => setMenu(false)}
          >
            <BookOpen size={18} aria-hidden="true" />
            <span>
              {site.name}
              {site.school && <small>{site.school}</small>}
            </span>
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className="icon-button mobile-menu"
            aria-label={menu ? 'Đóng danh mục' : 'Mở danh mục'}
            aria-expanded={menu}
            aria-controls="portal-navigation"
            onClick={() => setMenu((v) => !v)}
          >
            {menu ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          </button>
          <nav
            id="portal-navigation"
            aria-label="Điều hướng chính"
            className={menu ? 'site-nav open' : 'site-nav'}
          >
            {user.isPending ? null : isStaff ? (
              <Link
                href="/admin"
                onClick={() => setMenu(false)}
                aria-current={pathname.startsWith('/admin') ? 'page' : undefined}
              >
                {user.data?.roles.includes('ADMIN') ? 'Quản trị' : 'Giáo viên'}
              </Link>
            ) : user.data ? (
              <>
                <Link
                  href="/contests"
                  onClick={() => setMenu(false)}
                  aria-current={pathname.startsWith('/contests') ? 'page' : undefined}
                >
                  Kỳ thi
                </Link>
                {showOnlineTab && (
                  <Link
                    href="/online-class"
                    onClick={() => setMenu(false)}
                    aria-current={pathname.startsWith('/online-class') ? 'page' : undefined}
                  >
                    Lớp học
                  </Link>
                )}
                <Link
                  href="/discussions"
                  onClick={() => setMenu(false)}
                  aria-current={pathname.startsWith('/discussions') ? 'page' : undefined}
                >
                  Trao đổi
                </Link>
                <Link
                  href="/student"
                  className="mobile-only-nav-link"
                  onClick={() => setMenu(false)}
                  aria-current={pathname.startsWith('/student') ? 'page' : undefined}
                >
                  Hồ sơ
                </Link>
              </>
            ) : null}
          </nav>
          <div className="header-actions">
            <NotificationBell enabled={Boolean(user.data) && !onboardingBlocked} />
            <button
              type="button"
              className="icon-button"
              onClick={toggleTheme}
              title={dark ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
              aria-label={dark ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
            >
              {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
            </button>
            {user.isPending ? null : user.data ? (
              <>
                {isStaff ? (
                  <span className="account-name">{user.data.fullName}</span>
                ) : (
                  <Link
                    className="account-name"
                    href="/student"
                    aria-current={pathname.startsWith('/student') ? 'page' : undefined}
                  >
                    {user.data.fullName}
                  </Link>
                )}
                <button
                  type="button"
                  className="icon-button"
                  title="Đăng xuất"
                  aria-label="Đăng xuất"
                  disabled={loggingOut}
                  onClick={() => void logout()}
                >
                  <LogOut size={18} aria-hidden="true" />
                </button>
              </>
            ) : (
              <Link className="button button-secondary button-small" href={loginHref}>
                Đăng nhập
              </Link>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="site-header-alert">
            {error}
          </p>
        )}
        {linkSuccess && (
          <p role="status" className="site-header-notice">
            Đã liên kết tài khoản Google thành công.
          </p>
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {onboardingBlocked ? null : children}
      </main>
      {user.data && <FirstLoginPasswordModal user={user.data} />}
      {user.data && <GoogleLinkModal user={user.data} />}
    </div>
  );
}
