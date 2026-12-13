'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { BookOpen, Menu, Moon, Sun, X, LogOut, ChevronDown } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useUser } from '@/components/providers';
import { api } from '@/lib/api';
import { site } from '@/lib/site';
import { FirstLoginPasswordModal } from '@/components/first-login-password-modal';
const navigation = [['/contests', 'Kỳ thi']];
export function SiteShell({ children }: { children: ReactNode }) {
  const pathname = usePathname(),
    user = useUser(),
    client = useQueryClient();
  const activeExamsQuery = useQuery({
    queryKey: ['active-exam-types'],
    queryFn: () => api<Array<{ code: string; slug: string; name: string }>>('/exam-types'),
    staleTime: 30000,
  });
  const isStaff = Boolean(
    user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER'),
  );
  const onlineAccessQuery = useQuery({
    queryKey: ['nav-online-access', user.data?.id],
    queryFn: () => api<{ permitted: boolean; items: unknown[] }>('/online-classes'),
    enabled: Boolean(user.data) && !isStaff,
    staleTime: 60000,
  });
  const showOnlineTab = Boolean(onlineAccessQuery.data?.permitted);
  const activeExamMenu =
    activeExamsQuery.data?.map((e) => [e.slug, e.name] as const) ??
    ([
      ['vsat', 'V-SAT'],
      ['thpt', 'THPT'],
    ] as const);
  const [menu, setMenu] = useState(false),
    [dark, setDark] = useState(false),
    [examsOpen, setExamsOpen] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    const value = localStorage.getItem('theme') === 'dark';
    setDark(value);
    document.documentElement.dataset.theme = value ? 'dark' : 'light';
  }, []);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!(event.target as Element).closest('.exam-menu')) setExamsOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  function toggleTheme() {
    const value = !dark;
    setDark(value);
    localStorage.setItem('theme', value ? 'dark' : 'light');
    document.documentElement.dataset.theme = value ? 'dark' : 'light';
  }
  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST', body: '{}' });
      client.setQueryData(['me'], null);
      location.assign('/login');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không thể đăng xuất.');
    }
  }
  if (pathname === '/login' || pathname.includes('/results/')) {
    return (
      <div className="portal-shell">
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
    );
  }
  return (
    <div className="portal-shell">
      <a className="skip-link" href="#main">
        Đến nội dung chính
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <Link href={isStaff ? '/admin' : '/contests'} className="brand">
            <span className="brand-icon">
              <BookOpen size={23} />
            </span>
            <span>
              {site.name}
              {site.school && <small>{site.school}</small>}
            </span>
          </Link>
          <button
            className="icon-button mobile-menu"
            aria-label={menu ? 'Đóng danh mục' : 'Mở danh mục'}
            aria-expanded={menu}
            aria-controls="portal-navigation"
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X /> : <Menu />}
          </button>
          <nav
            id="portal-navigation"
            aria-label="Điều hướng chính"
            className={menu ? 'site-nav open' : 'site-nav'}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setMenu(false);
                setExamsOpen(false);
              }
            }}
          >
            {user.data?.roles.includes('ADMIN') || user.data?.roles.includes('TEACHER') ? (
              <Link
                href="/admin"
                onClick={() => setMenu(false)}
                aria-current={pathname.startsWith('/admin') ? 'page' : undefined}
              >
                Quản trị
              </Link>
            ) : (
              <>
                {navigation.map(([href, label]) =>
                  href === '/#exam-types' ? (
                    <details
                      className="exam-menu"
                      key={href}
                      open={examsOpen}
                      onToggle={(event) => setExamsOpen(event.currentTarget.open)}
                    >
                      <summary>
                        Kỳ thi <ChevronDown size={14} />
                      </summary>
                      <div className="exam-menu-panel">
                        {activeExamMenu.map(([slug, name]) => (
                          <Link
                            key={slug}
                            href={`/${slug}`}
                            aria-current={pathname.startsWith(`/${slug}`) ? 'page' : undefined}
                            onClick={() => {
                              setMenu(false);
                              setExamsOpen(false);
                            }}
                          >
                            <span>{name}</span>
                            <small>Vào thi</small>
                          </Link>
                        ))}
                      </div>
                    </details>
                  ) : (
                    <Link
                      key={href}
                      href={href!}
                      onClick={() => setMenu(false)}
                      aria-current={pathname === href ? 'page' : undefined}
                    >
                      {label}
                    </Link>
                  ),
                )}
                {user.data && showOnlineTab && (
                  <Link
                    href="/online-class"
                    onClick={() => setMenu(false)}
                    aria-current={pathname.startsWith('/online-class') ? 'page' : undefined}
                  >
                    Lớp học trực tuyến
                  </Link>
                )}
              </>
            )}
          </nav>
          <div className="header-actions">
            <button
              className="icon-button"
              onClick={toggleTheme}
              aria-label={dark ? 'Chuyển giao diện sáng' : 'Chuyển giao diện tối'}
            >
              {dark ? <Sun size={19} /> : <Moon size={19} />}
            </button>
            {user.data ? (
              <>
                {isStaff ? (
                  <span className="account-name">{user.data.fullName}</span>
                ) : (
                  <Link className="account-name" href="/student">
                    {user.data.fullName}
                  </Link>
                )}
                <button
                  className="icon-button"
                  aria-label="Đăng xuất"
                  onClick={() => void logout()}
                >
                  <LogOut size={18} />
                </button>
              </>
            ) : (
              <Link className="button button-secondary button-small" href="/login">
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
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      {user.data && <FirstLoginPasswordModal user={user.data} />}
    </div>
  );
}
