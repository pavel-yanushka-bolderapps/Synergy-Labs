// The cross-site form check Astro runs when security.checkOrigin is on
// (astro/dist/core/app/middlewares.js), copied here so it can skip the
// routes that are called server-to-server with form-encoded bodies and
// authenticate those callers another way:
//
//   /api/slack/*   Slack slash commands, shortcuts and modals; every request
//                  is checked against SLACK_SIGNING_SECRET instead.
//
// astro.config.mjs turns the built-in check off; src/middleware.ts runs this.
import { defineMiddleware } from "astro:middleware";

const FORM_CONTENT_TYPES = ["application/x-www-form-urlencoded", "multipart/form-data", "text/plain"];
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
const EXEMPT = [/^\/api\/slack\//];

const forbidden = (method: string) => new Response(`Cross-site ${method} form submissions are forbidden`, { status: 403 });

export const originCheck = defineMiddleware((context, next) => {
  const { request, url, isPrerendered } = context;
  if (isPrerendered || SAFE_METHODS.includes(request.method)) return next();
  if (EXEMPT.some((re) => re.test(url.pathname))) return next();
  const sameOrigin = request.headers.get("origin") === url.origin;
  const type = request.headers.get("content-type");
  if (type === null) return sameOrigin ? next() : forbidden(request.method);
  const formLike = FORM_CONTENT_TYPES.some((t) => type.toLowerCase().includes(t));
  return formLike && !sameOrigin ? forbidden(request.method) : next();
});
