// The Website Ops Slack app: the Web API client, request signatures, and the
// updates Ops posts to a channel. The bot's own handlers (slash command,
// shortcuts, questions) are in slackbot.ts; setup is in docs/slack-bot.md.
//
//   SLACK_SIGNING_SECRET  verifies every request Slack sends to /api/slack/*
//   SLACK_BOT_TOKEN       xoxb-… token the bot posts and reads users with
//   SLACK_OPS_CHANNEL     channel ID (C…) updates go to; unset = no updates
//
// Everything that posts updates is best effort: with the env vars unset it
// does nothing, and it never throws into the code that called it.
import { createHmac, timingSafeEqual } from "node:crypto";
import { STATUS_LABEL, type OpsRequest, type RequestEvent, type RequestPerson } from "./requests";
import type { Check } from "./health";
import type { Submission } from "./submissions";

const env = (k: string) => process.env[k] || ((import.meta.env ?? {}) as Record<string, string | undefined>)[k] || "";

/** Public origin of the Ops dashboard, for links in Slack. */
export const OPS_URL = () => `${(env("OPS_SITE_URL") || "https://www.synergylabs.co").replace(/\/$/, "")}/ops`;
export const tasksLink = (site: string = "synergy") => `${OPS_URL()}#${site === "bolder" ? "bolder" : "synergy"}/Tasks`;

// --- Signatures -------------------------------------------------------------

/**
 * Slack's v0 request signature: HMAC-SHA256 of "v0:<timestamp>:<raw body>"
 * with the signing secret. Requests older than five minutes are refused so a
 * captured request cannot be replayed.
 */
export function verifySlackSignature(rawBody: string, timestamp: string | null, signature: string | null, secret = env("SLACK_SIGNING_SECRET"), now = Date.now()): boolean {
  if (!secret || !timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 60 * 5) return false;
  const expected = Buffer.from(`v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`);
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// --- Web API ----------------------------------------------------------------

export const slackConfigured = () => Boolean(env("SLACK_BOT_TOKEN"));

/** Calls a Slack Web API method with the bot token. Throws on `ok: false`. */
export async function slackApi<T = Record<string, any>>(method: string, body: Record<string, unknown>): Promise<T> {
  const token = env("SLACK_BOT_TOKEN");
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set");
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))) as { ok: boolean; error?: string };
  if (!data.ok) throw new Error(`Slack ${method}: ${data.error ?? "failed"}`);
  return data as T;
}

/** Answers through a response_url (slash commands, shortcuts). */
export async function respond(responseUrl: string, body: Record<string, unknown>) {
  const res = await fetch(responseUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Slack response_url: HTTP ${res.status}`);
}

/** Slack mrkdwn needs &, < and > escaped in anything a person typed. */
export const mrkdwn = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// --- People ---------------------------------------------------------------------

/** Slack member IDs of the people on the request board (Bolder Apps workspace). */
const SLACK_PEOPLE: Record<string, RequestPerson> = {
  U09SVFNKQ72: "Pavel",
  U09RRQJEFJP: "Andrew",
  U09SWL3NNQ1: "Shawn",
  U09SATZASSV: "Tulkin",
  U09CPHN7A76: "Chris",
};

export interface SlackPerson {
  /** Name on the request board, when the Slack user is one of them. */
  person?: RequestPerson;
  /** Their Slack name, for "filed by" when they are not on the board. */
  name: string;
}

/**
 * Who a Slack user is on the board: by member ID, else by their Slack email
 * matched against OPS_PEOPLE_EMAILS, else just their Slack name.
 */
export async function slackPerson(userId: string, fallbackName = ""): Promise<SlackPerson> {
  if (SLACK_PEOPLE[userId]) return { person: SLACK_PEOPLE[userId], name: SLACK_PEOPLE[userId] };
  try {
    const { user } = await slackApi<{ user: { real_name?: string; name?: string; profile?: { email?: string; display_name?: string } } }>("users.info", { user: userId });
    const email = user.profile?.email?.toLowerCase();
    const name = user.profile?.display_name || user.real_name || user.name || fallbackName || userId;
    if (email) {
      for (const pair of env("OPS_PEOPLE_EMAILS").split(",")) {
        const i = pair.indexOf("=");
        if (i > 0 && pair.slice(i + 1).trim().toLowerCase() === email) {
          const p = pair.slice(0, i).trim();
          const match = Object.values(SLACK_PEOPLE).find((x) => x.toLowerCase() === p.toLowerCase());
          if (match) return { person: match, name: match };
        }
      }
    }
    return { name };
  } catch (err) {
    console.error("[slack] users.info", err);
    return { name: fallbackName || userId };
  }
}

// --- Updates to the Ops channel ---------------------------------------------------

/** Posts to SLACK_OPS_CHANNEL. A no-op when Slack is not set up; never throws. */
export async function postToOps(text: string, blocks?: unknown[]): Promise<boolean> {
  const channel = env("SLACK_OPS_CHANNEL");
  if (!channel || !slackConfigured()) return false;
  try {
    await slackApi("chat.postMessage", { channel, text, ...(blocks ? { blocks } : {}), unfurl_links: false, unfurl_media: false });
    return true;
  } catch (err) {
    console.error("[slack] postToOps", err);
    return false;
  }
}

const SITE_NAME: Record<string, string> = { synergy: "Synergy", bolder: "Bolder Apps", both: "Both sites" };
const STATUS_EMOJI: Record<string, string> = { staging: ":construction:", live: ":white_check_mark:", pushback: ":leftwards_arrow_with_hook:" };

/** A task moved to Staging, Live or Pushback. Other moves stay quiet. */
export async function notifyRequestStatus(r: OpsRequest, by: string, e: RequestEvent) {
  try {
    if (r.status !== "staging" && r.status !== "live" && r.status !== "pushback") return false;
    const url = r.status === "live" ? r.liveUrl : r.status === "staging" ? r.stagingUrl : undefined;
    const lines = [
      `${STATUS_EMOJI[r.status]} *<${tasksLink(r.site)}|R-${r.number}>* ${mrkdwn(r.title)} → *${STATUS_LABEL[r.status]}*`,
      `${SITE_NAME[r.site] ?? r.site} · asked by ${r.requester} · moved by ${mrkdwn(by)}`,
      url ? `<${url}|${mrkdwn(url)}>` : "",
      r.status === "pushback" && r.impactWhy ? `Why: ${mrkdwn(r.impactWhy)}` : e.note ? mrkdwn(e.note) : "",
    ].filter(Boolean);
    return await postToOps(`R-${r.number} ${r.title} → ${STATUS_LABEL[r.status]}`, [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }]);
  } catch (err) {
    console.error("[slack] notifyRequestStatus", err);
    return false;
  }
}

/** A real (not test) form submission came in. The caller decides it is real. */
export async function notifySubmission(s: Pick<Submission, "site" | "formName" | "name" | "email" | "budget" | "message" | "pageUrl" | "country" | "domain">) {
  try {
    const site = s.site ?? "synergy";
    const who = [s.name, s.email].filter(Boolean).map(mrkdwn).join(" · ") || "No name";
    const msg = s.message ? mrkdwn(s.message.length > 300 ? `${s.message.slice(0, 297)}…` : s.message) : "";
    const lines = [
      `:incoming_envelope: *New lead* on ${SITE_NAME[site] ?? site} · ${mrkdwn(s.formName)}`,
      who,
      [s.budget ? `Budget: ${mrkdwn(s.budget)}` : "", s.domain ? mrkdwn(s.domain) : "", s.country ?? ""].filter(Boolean).join(" · "),
      msg ? `> ${msg.replace(/\n/g, "\n> ")}` : "",
      `<${OPS_URL()}#${site}/Forms|Open in Ops>`,
    ].filter(Boolean);
    return await postToOps(`New lead on ${SITE_NAME[site] ?? site}: ${s.name ?? s.email ?? s.formName}`, [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }]);
  } catch (err) {
    console.error("[slack] notifySubmission", err);
    return false;
  }
}

/** Health checks that just started failing (same set the alert email gets). */
export async function notifyHealth(broken: Check[]) {
  try {
    if (!broken.length) return false;
    const lines = [`:rotating_light: *${broken.length} site health check${broken.length > 1 ? "s" : ""} started failing*`, ...broken.map((c) => `• *${mrkdwn(c.group)} · ${mrkdwn(c.name)}*: ${mrkdwn(c.detail)}`), `<${OPS_URL()}#synergy/Health|Open Health>`];
    return await postToOps(`${broken.length} health check(s) failing`, [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n").slice(0, 2900) } }]);
  } catch (err) {
    console.error("[slack] notifyHealth", err);
    return false;
  }
}

/** The Monday digest, as a pointer: the subject line and the open-task summary. */
export async function notifyDigest(subject: string, requestsText?: string) {
  try {
    const text = [`:spiral_calendar_pad: *${mrkdwn(subject)}*`, requestsText ?? "", `<${OPS_URL()}|Open Website Ops>`].filter(Boolean).join("\n\n");
    return await postToOps(subject, [{ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2900) } }]);
  } catch (err) {
    console.error("[slack] notifyDigest", err);
    return false;
  }
}
