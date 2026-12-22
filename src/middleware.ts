// Serves the translated site: /es/..., /fr/... and the other languages in
// src/lib/i18n/languages.ts.
//
// There are no translated page files. A request for /es/blog/foo fetches the
// English /blog/foo from this same deployment -- usually straight out of
// Vercel's cache -- translates it (src/lib/i18n/translatePage.ts) and returns
// the result. No route matches /es/blog/foo except the root catch-all in
// [...landing].astro, which is rendered on demand with ISR, so this response
// is cached under /es/blog/foo exactly like any other page, and refreshed by
// the same /api/revalidate webhook (src/lib/revalidate.ts adds the
// translated paths).
import { defineMiddleware } from "astro:middleware";
import { waitUntil } from "@vercel/functions";
import { isTranslatablePath, LIVE_LANGUAGE_CODES, localizedPath, MAX_UNTRANSLATED, splitLangPath } from "./lib/i18n/languages";
import { hasPreviewCookie, PREVIEW_COOKIE, renderPreview } from "./lib/previewMode";
import { translatePage } from "./lib/i18n/translatePage";

/**
 * Where this site is reachable from inside its own function. On Vercel the
 * request URL Astro sees is not the public one (an ISR invocation has no real
 * host, so context.url.origin is "http://localhost" and the fetch fails), so
 * use the host Vercel forwards, or this deployment's own URL.
 */
function selfOrigin(context: { request: Request; url: URL }): string {
  const headers = context.request.headers;
  const host = headers.get("x-forwarded-host") || process.env.VERCEL_URL;
  if (!host) return context.url.origin;
  const proto = headers.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { lang, path } = splitLangPath(context.url.pathname);
  if (!lang) {
    // Someone in the Studio's Preview tab: drafts, never cached.
    if (!context.isPrerendered && !/^\/(api|studio|ops)(\/|$)/.test(path) && hasPreviewCookie(context.cookies.get(PREVIEW_COOKIE)?.value)) {
      return renderPreview(() => next());
    }
    return next();
  }

  // Not launched yet: English, like the vercel.json redirect in front of this.
  if (!LIVE_LANGUAGE_CODES.includes(lang.code)) return context.redirect(path + context.url.search, 302);

  // /es/api/..., /es/images/x.png and the like: nothing to translate.
  if (!isTranslatablePath(path)) return context.redirect(path + context.url.search, 302);

  // A revalidation request (see src/lib/revalidate.ts) refreshes the English
  // page on the way, so the translation is never built from a stale copy.
  const bypass = context.request.headers.get("x-prerender-revalidate");
  const origin = selfOrigin(context);
  const english = await fetch(new URL(path + context.url.search, origin), {
    headers: bypass ? { "x-prerender-revalidate": bypass } : {},
    redirect: "manual",
  });

  // Redirects (legacy URLs, the -2025 -> -2026 renames) keep the language.
  const location = english.headers.get("location");
  if (english.status >= 300 && english.status < 400 && location) {
    const target = new URL(location, origin);
    const local = target.origin === origin && isTranslatablePath(target.pathname);
    return context.redirect(
      local ? localizedPath(target.pathname, lang.code) + target.search : location,
      english.status as 301 | 302 | 307 | 308
    );
  }

  const type = english.headers.get("content-type") ?? "";
  if (!type.includes("text/html")) return english;

  const html = await english.text();
  // The one landing page that is already Arabic, and anything else not written
  // in English, has no translations of its own.
  if (!/<html[^>]*\blang="en"/i.test(html)) return context.redirect(path, 302);

  // Every unknown URL renders the same 404 page; translate it once, not once
  // per URL a bot tries.
  const storePath = english.status === 404 ? "/404" : path;
  const result = await translatePage(html, storePath, lang);

  // Not translated (a page added after the last translation run), or too
  // much of it still English: the English page, rather than English text
  // under a /es/ URL with a Spanish canonical.
  if (english.status !== 404 && (!result.hasPageTranslation || result.untranslated > result.total * MAX_UNTRANSLATED)) {
    console.log(`[translate] ${lang.code}${path}: ${result.hasPageTranslation ? `${result.untranslated}/${result.total} segments untranslated` : "no translation"}; redirecting to English`);
    return context.redirect(path + context.url.search, 302);
  }
  waitUntil(result.save.catch((err) => console.error(`[translate] Saving ${lang.code}${path} failed:`, err)));
  if (result.translated || result.untranslated) {
    const { usage } = result;
    const cost = usage
      ? ` (${usage.inputTokens.toLocaleString("en-US")} in / ${usage.outputTokens.toLocaleString("en-US")} out tokens, $${usage.usd.toFixed(4)})`
      : "";
    console.log(
      `[translate] ${lang.code}${path}: ${result.translated} new from Claude, ${result.untranslated} left in English${cost}`
    );
  }

  return new Response(result.html, {
    status: english.status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
});
