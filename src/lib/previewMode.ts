// Draft mode for the Studio's Preview tab, per request.
//
// Opening Preview makes the Studio call /api/preview/enable with a one-time
// secret it wrote to Sanity. If the secret is valid, that browser gets a cookie
// and from then on its page loads show drafts with click-to-edit markers.
// Everyone else keeps getting the cached, published pages.
//
// The cookie is Vercel's own: `__prerender_bypass` holding the ISR bypass token
// makes Vercel skip the page cache for that request, both reading and writing.
// So a draft page is never stored where a visitor could be served it.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, timingSafeEqual } from "node:crypto";

export const PREVIEW_COOKIE = "__prerender_bypass";

const env = (k: string) => process.env[k] || (import.meta.env as Record<string, string | undefined>)[k] || "";
/** Sanity Viewer token: reads drafts. Server only. */
export const readToken = () => env("SANITY_API_READ_TOKEN");
export const bypassToken = () => env("ISR_BYPASS_TOKEN");

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Whether this browser was let in by /api/preview/enable. */
export function hasPreviewCookie(value: string | undefined): boolean {
  const token = bypassToken();
  return !!value && !!token && !!readToken() && timingSafeEqual(digest(value), digest(token));
}

const store = new AsyncLocalStorage<true>();
/** True while rendering a page for someone in the Studio's Preview tab. */
export const isPreview = () => store.getStore() === true;

/**
 * Renders a page in draft mode. The body is read to the end in here because
 * Astro streams: components rendered after the first byte would otherwise run
 * outside the draft context and show published content.
 */
export function renderPreview(next: () => Promise<Response>): Promise<Response> {
  return store.run(true, async () => {
    const res = await next();
    const headers = new Headers(res.headers);
    headers.set("cache-control", "private, no-store");
    if (!(headers.get("content-type") ?? "").includes("text/html")) {
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    headers.delete("content-length");
    return new Response(await res.text(), { status: res.status, statusText: res.statusText, headers });
  });
}
