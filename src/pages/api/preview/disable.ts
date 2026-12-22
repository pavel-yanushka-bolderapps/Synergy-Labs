// Leaves draft mode (the "Exit preview" link in StudioPreview.astro).
import type { APIRoute } from "astro";
import { PREVIEW_COOKIE } from "../../../lib/previewMode";

export const prerender = false;

export const GET: APIRoute = ({ cookies }) => {
  cookies.delete(PREVIEW_COOKIE, { path: "/" });
  return new Response(null, { status: 307, headers: { location: "/", "cache-control": "no-store" } });
};
