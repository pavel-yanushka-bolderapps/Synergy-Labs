/**
 * Where this site is reachable from inside its own function. Never use
 * `url.origin` for that: Astro only trusts the request's host when
 * `allowedDomains` is configured, and otherwise reports "http://localhost" on
 * Vercel, so every fetch to it fails. That silently stopped publishes from
 * refreshing the live site (new posts kept a cached 404 for up to a day).
 *
 * Uses the host Vercel forwards, or this deployment's own URL.
 */
export function selfOrigin(context: { request: Request; url: URL }): string {
  const headers = context.request.headers;
  const host = headers.get("x-forwarded-host") || process.env.VERCEL_URL;
  if (!host) return context.url.origin;
  const proto = headers.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
