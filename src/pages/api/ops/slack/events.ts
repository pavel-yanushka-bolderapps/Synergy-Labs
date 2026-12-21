// Slack Events API endpoint for the @ops bot (see src/lib/ops/slack.ts).
// Slack wants an answer within 3 seconds, so the work runs after the reply.
import type { APIRoute } from "astro";
import { waitUntil } from "@vercel/functions";
import { verifySlack, handleMention } from "../../../../lib/ops/slack";

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const raw = await request.text();
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response("Bad request", { status: 400 }); }
  // Slack checks the URL while the app is being created, before its signing secret can be in Vercel.
  // Echoing the challenge back reveals and does nothing, so it is answered unsigned.
  if (body?.type === "url_verification" && typeof body.challenge === "string") return new Response(JSON.stringify({ challenge: body.challenge.slice(0, 200) }), { headers: { "content-type": "application/json" } });
  if (!verifySlack(raw, request.headers)) return new Response("Bad signature", { status: 401 });
  // Slack retries when it thinks we were slow; the first delivery is already being handled.
  if (request.headers.get("x-slack-retry-num")) return new Response("ok");
  const ev = body.event;
  if (body.type === "event_callback" && ev?.type === "app_mention" && !ev.bot_id) {
    const botUser = body.authorizations?.[0]?.user_id as string | undefined;
    waitUntil(handleMention(ev, botUser));
  }
  return new Response("ok");
};
