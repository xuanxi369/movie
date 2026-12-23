import { sha256 } from './js/sha256.js';

const STATIC_ASSET_EXT = /\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|json|webmanifest|map|txt|xml|mp4|m3u8|ts)$/i;

// Vercel Middleware: 为所有 HTML 路由（含 /player、/watch 等 Clean URLs）注入识别码哈希
export default async function middleware(request) {
  const url = new URL(request.url);

  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/proxy/') ||
    STATIC_ASSET_EXT.test(url.pathname)
  ) {
    return;
  }

  const response = await fetch(request);
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  const originalHtml = await response.text();

  const password = process.env.PASSWORD || '';
  const passwordHash = password ? await sha256(password) : '';

  const adminpassword = process.env.ADMINPASSWORD || '';
  const adminpasswordHash = adminpassword ? await sha256(adminpassword) : '';

  const modifiedHtml = originalHtml
    .replaceAll('{{PASSWORD}}', passwordHash)
    .replaceAll('{{ADMINPASSWORD}}', adminpasswordHash);

  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  headers.set('Pragma', 'no-cache');

  return new Response(modifiedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export const config = {
  matcher: ['/', '/((?!api|_next/static|_vercel|favicon.ico).*)'],
};
