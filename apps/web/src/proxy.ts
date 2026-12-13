import { NextResponse, type NextRequest } from 'next/server';
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublicAsset = pathname.startsWith('/images/') || pathname.startsWith('/fonts/');
  if (pathname !== '/login' && !isPublicAsset && !request.cookies.has('exam_session')) {
    return NextResponse.redirect(new URL('/login', request.url));
  }
  const nonce = btoa(crypto.randomUUID()),
    dev = process.env.NODE_ENV !== 'production';
  const policy = `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}
export const config = { matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'] };
