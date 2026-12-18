import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublicAsset =
    pathname.startsWith('/images/') ||
    pathname.startsWith('/fonts/') ||
    pathname === '/robots.txt' ||
    pathname === '/sitemap.xml' ||
    pathname === '/manifest.webmanifest';
  const isHealthRoute = pathname === '/api/health' || pathname === '/api/health/';
  const hasSessionCookie = Boolean(request.cookies.get('exam_session')?.value?.trim());

  const nonce = btoa(crypto.randomUUID()),
    dev = process.env.NODE_ENV !== 'production';
  const policy = `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://drive.google.com https://docs.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);

  const maintenanceMode = process.env.MAINTENANCE_MODE?.trim().toLowerCase() === 'true';
  if (maintenanceMode && !isPublicAsset && !isHealthRoute) {
    const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
    const isMaintenanceRoute = pathname === '/maintenance' || pathname === '/maintenance/';
    const isStaffExamPreview =
      hasSessionCookie &&
      /^\/(?:exams|vsat|thpt|vact|hsa|qda|hsca)(?:\/|$)/.test(pathname);
    if (!isAdminRoute && !isMaintenanceRoute && !isStaffExamPreview) {
      const maintUrl = request.nextUrl.clone();
      maintUrl.pathname = '/maintenance';
      maintUrl.search = '';
      const rewrite = NextResponse.rewrite(maintUrl, { request: { headers } });
      rewrite.headers.set('Content-Security-Policy', policy);
      return rewrite;
    }
    const response = NextResponse.next({ request: { headers } });
    response.headers.set('Content-Security-Policy', policy);
    return response;
  }

  if (!maintenanceMode && (pathname === '/maintenance' || pathname === '/maintenance/')) {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = '/';
    homeUrl.search = '';
    return NextResponse.redirect(homeUrl);
  }

  const isPublicRoute =
    pathname === '/login' ||
    pathname === '/login/' ||
    pathname === '/dang-ky' ||
    pathname === '/dang-ky/' ||
    pathname === '/policy' ||
    pathname === '/policy/' ||
    pathname === '/help' ||
    pathname === '/help/' ||
    isHealthRoute;
  if (!isPublicRoute && !isPublicAsset && !hasSessionCookie) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.search = '';
    const nextPath = `${pathname}${request.nextUrl.search}`;
    if (nextPath !== '/') loginUrl.searchParams.set('next', nextPath);
    return NextResponse.redirect(loginUrl);
  }
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = { matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'] };
