import { sha256 } from '../js/sha256.js';

export async function onRequest(context) {
  const { env, next } = context;
  const response = await next();
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('text/html')) {
    let html = await response.text();

    const password = env.PASSWORD || '';
    const passwordHash = password ? await sha256(password) : '';

    const adminPassword = env.ADMINPASSWORD || '';
    const adminPasswordHash = adminPassword ? await sha256(adminPassword) : '';

    html = html
      .replaceAll('{{PASSWORD}}', passwordHash)
      .replaceAll('{{ADMINPASSWORD}}', adminPasswordHash);

    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    headers.set('Pragma', 'no-cache');

    return new Response(html, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return response;
}
