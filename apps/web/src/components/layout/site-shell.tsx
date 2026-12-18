'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, KeyRound, Menu, Moon, Sun, X, LogOut } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { ApiError, api, setCsrfToken } from '@/lib/api';
import {
  clearSharedDeviceLocalState,
  isSharedDeviceSession,
  markSharedDeviceSession,
} from '@/lib/device-crypto';
import { clearUserDrafts } from '@/exam-clients/shared/draft-storage';
import { site } from '@/lib/site';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
import { GoogleLinkModal } from '@/components/google-link-modal';
import { ChangePasswordModal } from '@/components/change-password-modal';
import { NotificationBell } from '@/components/notification-bell';

export function SiteShell({
  children,
  maintenanceMode = false,
  initialAuthenticated = false,
}: {
  children: ReactNode;
  maintenanceMode?: boolean;
  initialAuthenticated?: boolean;
}) {
  const pathname = usePathname(),
    user = useUser(),
    client = useQueryClient();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const passwordNoticeTimerRef = useRef<number | null>(null);

  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const mustChangePassword = Boolean(user.data?.mustChangePassword);
  const mustLinkGoogle = Boolean(!mustChangePassword && user.data?.mustLinkGoogle);
  const onboardingBlocked = mustChangePassword || mustLinkGoogle;

  const isAuthRoute =
    pathname === '/login' ||
    pathname === '/login/' ||
    pathname === '/dang-ky' ||
    pathname === '/dang-ky/';
  const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
  const isAuthed = user.isPending ? initialAuthenticated : Boolean(user.data);
  const isMaintenanceAdminLogin = maintenanceMode && isAdminRoute && !isAuthed;
  const isPublicInfoRoute =
    pathname === '/policy' ||
    pathname === '/policy/' ||
    pathname === '/help' ||
    pathname === '/help/';
  const isResultsRoute = pathname.includes('/results/');

  const hasActionableEnrollmentRequest = Boolean(
    user.data?.enrollmentRequests?.some(
      (r) => r.status === 'PENDING' || r.status === 'REJECTED',
    ),
  );
  const showOnlineTab = Boolean(
    user.data?.hasOnlineClassAccess ||
      (user.data?.enrolledClassCount ?? 0) > 0 ||
      hasActionableEnrollmentRequest,
  );
  // Only render the mobile hamburger menu when user is loaded and has multiple nav links
  // (omit for Staff on /admin where .admin-mobile-bar controls the sidebar drawer).
  const showMobileMenu = Boolean(user.data && !isStaff);

  const [menu, setMenu] = useState(false),
    [dark, setDark] = useState(false),
    [loggingOut, setLoggingOut] = useState(false),
    [error, setError] = useState(''),
    [linkSuccess, setLinkSuccess] = useState(false),
    [passwordChangedNotice, setPasswordChangedNotice] = useState(false),
    [changePasswordOpen, setChangePasswordOpen] = useState(false),
    [sharedDeviceActive, setSharedDeviceActive] = useState(false);

  useEffect(() => {
    const active = Boolean(user.data?.sharedDevice) || isSharedDeviceSession();
    setSharedDeviceActive(active);
    if (user.data?.sharedDevice) {
      markSharedDeviceSession(true);
    }
  }, [user.data?.sharedDevice]);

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
    let isDark = false;
    try {
      const stored = localStorage.getItem('theme');
      if (stored === 'dark' || stored === 'light') {
        isDark = stored === 'dark';
      } else {
        isDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
      }
    } catch {
      isDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    }
    setDark(isDark);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }, []);

  useEffect(() => {
    return () => {
      if (passwordNoticeTimerRef.current !== null) {
        window.clearTimeout(passwordNoticeTimerRef.current);
      }
    };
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
    if (isAuthRoute || isPublicInfoRoute) return;
    if (!user.isPending && !user.isError && user.data === null) {
      if (maintenanceMode) {
        if (isAdminRoute) {
          if (initialAuthenticated) {
            window.location.replace('/admin');
          }
          return;
        }
        window.location.replace('/maintenance');
        return;
      }
      const next = `${pathname}${window.location.search}`;
      const target =
        next && next !== '/' && next !== '/login'
          ? `/login?next=${encodeURIComponent(next)}`
          : '/login';
      window.location.replace(target);
    }
  }, [
    initialAuthenticated,
    isAdminRoute,
    isAuthRoute,
    isPublicInfoRoute,
    maintenanceMode,
    pathname,
    user.isPending,
    user.isError,
    user.data,
  ]);

  function toggleTheme() {
    const value = !dark;
    setDark(value);
    try {
      localStorage.setItem('theme', value ? 'dark' : 'light');
    } catch {
      // Ignore storage access errors (private browsing / restricted storage)
    }
    document.documentElement.dataset.theme = value ? 'dark' : 'light';
  }

  function handlePasswordChanged() {
    setPasswordChangedNotice(true);
    if (passwordNoticeTimerRef.current !== null) {
      window.clearTimeout(passwordNoticeTimerRef.current);
    }
    passwordNoticeTimerRef.current = window.setTimeout(() => {
      setPasswordChangedNotice(false);
      passwordNoticeTimerRef.current = null;
    }, 5000);
  }

  async function cleanupAfterLogout(currentUserId?: string) {
    const isShared = Boolean(user.data?.sharedDevice) || isSharedDeviceSession();
    try {
      if (isShared) {
        await clearSharedDeviceLocalState();
      } else if (currentUserId) {
        await clearUserDrafts(currentUserId);
      }
    } catch {
      // Never block logout redirect when browser storage is restricted
    }
  }

  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError('');
    const currentUserId = user.data?.id;
    const logoutTarget = maintenanceMode ? '/admin' : '/login';
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
      setCsrfToken('');
      client.clear();
      await cleanupAfterLogout(currentUserId);
      location.replace(logoutTarget);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 503)) {
        setCsrfToken('');
        client.clear();
        await cleanupAfterLogout(currentUserId);
        location.replace(logoutTarget);
        return;
      }
      setError(e instanceof Error ? e.message : 'Không thể đăng xuất.');
      setLoggingOut(false);
    }
  }

  if (isResultsRoute) {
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

  if (isAuthRoute || isMaintenanceAdminLogin) {
    return (
      <div className="portal-shell auth-shell">
        <div className="auth-theme-bar">
          <button
            type="button"
            className="icon-button"
            onClick={toggleTheme}
            title={dark ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
            aria-label={dark ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
          >
            {dark ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
          </button>
        </div>
        <main id="main" tabIndex={-1} className="auth-shell-main">
          {onboardingBlocked ? null : children}
        </main>
        {!maintenanceMode && (
          <footer className="portal-mini-footer auth-mini-footer">
            <nav aria-label="Thông tin và hỗ trợ" className="portal-mini-footer-links">
              <Link href="/policy">Chính sách bảo mật</Link>
              <span aria-hidden="true">·</span>
              <Link href="/help">Hướng dẫn</Link>
            </nav>
          </footer>
        )}
        {user.data && <FirstLoginPasswordModal user={user.data} />}
        {user.data && <GoogleLinkModal user={user.data} />}
      </div>
    );
  }

  const loginHref = maintenanceMode
    ? '/admin'
    : pathname && pathname !== '/' && pathname !== '/login'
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
            href={user.data ? (isStaff ? '/admin' : '/contests') : '/login'}
            className="brand"
            onClick={() => setMenu(false)}
          >
            <BookOpen size={18} aria-hidden="true" />
            <span>
              {site.name}
              {site.school && <small>{site.school}</small>}
            </span>
          </Link>
          {showMobileMenu && (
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
          )}
          {user.data && (
            <nav
              id="portal-navigation"
              aria-label="Điều hướng chính"
              className={menu ? 'site-nav open' : 'site-nav'}
            >
              {isStaff ? (
                <Link
                  href="/admin"
                  onClick={() => setMenu(false)}
                  aria-current={pathname.startsWith('/admin') ? 'page' : undefined}
                >
                  {user.data.roles.includes('ADMIN') ? 'Quản trị' : 'Giáo viên'}
                </Link>
              ) : (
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
              )}
            </nav>
          )}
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
                {sharedDeviceActive && (
                  <span
                    className="status-badge"
                    data-testid="shared-device-badge"
                    title="Đang đăng nhập ở chế độ máy dùng chung — dữ liệu nháp sẽ được xóa khi đăng xuất"
                    style={{
                      background: 'var(--portal-warning-bg)',
                      color: 'var(--portal-warning)',
                      borderColor: 'var(--portal-warning-border)',
                      fontSize: '0.72rem',
                    }}
                  >
                    Máy dùng chung
                  </span>
                )}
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
                {!onboardingBlocked && (
                  <button
                    type="button"
                    className="icon-button"
                    title="Đổi mật khẩu"
                    aria-label="Đổi mật khẩu"
                    onClick={() => setChangePasswordOpen(true)}
                  >
                    <KeyRound size={17} aria-hidden="true" />
                  </button>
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
        {passwordChangedNotice && (
          <p role="status" className="site-header-notice">
            Đã đổi mật khẩu thành công.
          </p>
        )}
      </header>
      <main id="main" tabIndex={-1}>
        {onboardingBlocked ? null : children}
      </main>
      <footer className="portal-mini-footer">
        <div
          className={
            pathname.startsWith('/admin')
              ? 'portal-mini-footer-inner portal-mini-footer-full'
              : 'container portal-mini-footer-inner'
          }
        >
          <span>{site.name}</span>
          {!maintenanceMode && (
            <nav aria-label="Thông tin và hỗ trợ" className="portal-mini-footer-links">
              <Link href="/policy" aria-current={pathname === '/policy' ? 'page' : undefined}>
                Chính sách bảo mật
              </Link>
              <span aria-hidden="true">·</span>
              <Link href="/help" aria-current={pathname === '/help' ? 'page' : undefined}>
                Hướng dẫn
              </Link>
            </nav>
          )}
        </div>
      </footer>
      {user.data && <FirstLoginPasswordModal user={user.data} />}
      {user.data && <GoogleLinkModal user={user.data} />}
      {user.data && !onboardingBlocked && (
        <ChangePasswordModal
          open={changePasswordOpen}
          onOpenChange={setChangePasswordOpen}
          username={user.data.username}
          onSuccess={handlePasswordChanged}
        />
      )}
    </div>
  );
}
