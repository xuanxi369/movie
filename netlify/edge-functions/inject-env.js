const STATIC_ASSET_EXT = /\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|json|webmanifest|map|txt|xml|mp4|m3u8|ts)$/i;

async function sha256(message) {
  const msgUint8 = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgUint8);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Netlify Edge Function: 为所有 HTML 页面（含 Clean URLs /player、/watch 等）注入识别码与管理员密码哈希
export default async (request, context) => {
  const url = new URL(request.url);

  if (
    url.pathname.startsWith('/proxy/') ||
    url.pathname.startsWith('/.netlify/') ||
    STATIC_ASSET_EXT.test(url.pathname)
  ) {
    return;
  }

  const response = await context.next();
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  const originalHtml = await response.text();

  const password = Netlify.env.get('PASSWORD') || '';
  const passwordHash = password ? await sha256(password) : '';

  const adminPassword = Netlify.env.get('ADMINPASSWORD') || '';
  const adminPasswordHash = adminPassword ? await sha256(adminPassword) : '';

  const modifiedHtml = originalHtml
    .replaceAll('{{PASSWORD}}', passwordHash)
    .replaceAll('{{ADMINPASSWORD}}', adminPasswordHash);

  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  headers.set('Pragma', 'no-cache');

  return new Response(modifiedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
};

export const config = {
  path: ['/*']
};
