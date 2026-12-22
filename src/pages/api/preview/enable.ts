// Turns on draft mode for this browser. The Studio's Preview tab opens this
// with a short-lived secret that only a signed-in Studio user can create; see
// src/lib/previewMode.ts. Must stay out of the ISR cache (astro.config.mjs):
// the reply sets a cookie.
import type { APIRoute } from "astro";
import { sanityClient } from "sanity:client";
import { validatePreviewUrl } from "@sanity/preview-url-secret";
import { bypassToken, PREVIEW_COOKIE, readToken } from "../../../lib/previewMode";

export const prerender = false;

const reply = (status: number, text: string) => new Response(text, { status, headers: { "cache-control": "no-store" } });

export const GET: APIRoute = async ({ request, cookies }) => {
  const token = readToken();
  const bypass = bypassToken();
  if (!token || !bypass) {
    console.error("[preview] SANITY_API_READ_TOKEN or ISR_BYPASS_TOKEN is not set.");
    return reply(500, "Preview is not set up on this site");
  }

  let result: Awaited<ReturnType<typeof validatePreviewUrl>>;
  try {
    result = await validatePreviewUrl(sanityClient.withConfig({ token }), request.url);
  } catch (err) {
    console.error("[preview] Could not check the secret:", (err as Error).message);
    return reply(502, "Could not check the preview secret");
  }
  if (!result.isValid) return reply(401, "Open Preview from the Studio");

  cookies.set(PREVIEW_COOKIE, bypass, { httpOnly: true, secure: import.meta.env.PROD, sameSite: "lax", path: "/", maxAge: 60 * 60 * 8 });
  // A path on this site only, never another host.
  const to = `/${(result.redirectTo ?? "/").replace(/^[/\\]+/, "")}`;
  return new Response(null, { status: 307, headers: { location: to, "cache-control": "no-store" } });
};
