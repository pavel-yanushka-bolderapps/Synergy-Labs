// Slack calls these (Request URLs in docs/slack-app-manifest.json):
//
//   POST /api/slack/commands     /task
//   POST /api/slack/interactive  shortcuts ("Send to Ops", "New Ops task"), the task form
//   POST /api/slack/events       Events API: url_verification, app_mention, message.im
//
// Every request must carry a valid Slack signature (SLACK_SIGNING_SECRET).
// Slack wants an answer within 3 seconds, so slow work (Sanity writes, Claude)
// runs after the response through waitUntil. Astro's cross-site form check
// skips this route (src/lib/originCheck.ts): the signature is the check here.
// Handlers: src/lib/ops/slackbot.ts. Setup: docs/slack-bot.md.
import type { APIRoute } from "astro";
import { waitUntil } from "@vercel/functions";
import { verifySlackSignature } from "../../../lib/ops/slack";
import { handleCommand, handleEvent, handleInteraction } from "../../../lib/ops/slackbot";

export const prerender = false;

const reply = (body: unknown, status = 200) =>
  new Response(body === null ? "" : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const later = (work: Promise<unknown>) => waitUntil(work.catch((err) => console.error("[slack] background", err)));

export const POST: APIRoute = async ({ params, request }) => {
  const raw = await request.text();
  if (!verifySlackSignature(raw, request.headers.get("x-slack-request-timestamp"), request.headers.get("x-slack-signature"))) {
    return reply({ error: "Bad signature" }, 401);
  }

  try {
    switch (params.kind) {
      case "commands":
        return reply(await handleCommand(new URLSearchParams(raw), later));

      case "interactive": {
        const payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}");
        return reply(await handleInteraction(payload, later));
      }

      case "events": {
        const body = JSON.parse(raw || "{}");
        if (body.type === "url_verification") return reply({ challenge: body.challenge });
        // Slack retries when we were slow; the first delivery is already being handled.
        if (request.headers.get("x-slack-retry-num")) return reply(null);
        if (body.type === "event_callback") later(handleEvent(body.event));
        return reply(null);
      }
    }
  } catch (err) {
    console.error(`[slack] ${params.kind}`, err);
    // A slash command shows this text to the person; elsewhere Slack shows its own error.
    if (params.kind === "commands") return reply({ response_type: "ephemeral", text: ":warning: Website Ops hit an error. Try again, or add the task on the Ops board." });
    return reply({ error: "Failed" }, 500);
  }
  return reply({ error: "Not found" }, 404);
};
