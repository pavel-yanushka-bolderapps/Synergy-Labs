// The @ops Slack bot. Someone writes "@ops fix the pricing table on mobile" in a
// channel or thread; Slack sends an app_mention event to /api/ops/slack/events,
// and this files a task (with the message's images) and answers in the thread.
//
// "@ops" alone (or "@ops add this") in a thread files the thread's first message.
// "@ops help" explains the bot.
//
// Env (Vercel): SLACK_BOT_TOKEN (xoxb-…), SLACK_SIGNING_SECRET.
import { createHmac, timingSafeEqual } from "node:crypto";
import { opsClient, logRun } from "./store";
import { createRequest, REQUEST_PEOPLE, type OpsRequest, type RequestPerson } from "./requests";
import { SITE } from "./health";

const env = (k: string) => process.env[k] || (import.meta.env as Record<string, string | undefined>)[k] || "";

/** True when the request really comes from Slack (signed with our signing secret, under 5 minutes old). */
export function verifySlack(raw: string, headers: Headers): boolean {
  const secret = env("SLACK_SIGNING_SECRET");
  const ts = headers.get("x-slack-request-timestamp") ?? "";
  const sig = headers.get("x-slack-signature") ?? "";
  if (!secret || !/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = Buffer.from(`v0=${createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex")}`);
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

async function slack<T = any>(method: string, body: Record<string, unknown>, get = false): Promise<T> {
  const token = env("SLACK_BOT_TOKEN");
  const res = get
    ? await fetch(`https://slack.com/api/${method}?${new URLSearchParams(body as Record<string, string>)}`, { headers: { authorization: `Bearer ${token}` } })
    : await fetch(`https://slack.com/api/${method}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!out.ok) throw new Error(`Slack ${method}: ${out.error}`);
  return out;
}

const names = new Map<string, string>();
/** "Pavel Yanushka" for a Slack user id (cached for the function's life). */
async function nameOf(user: string): Promise<string> {
  if (!names.has(user)) {
    try {
      const { user: u } = await slack("users.info", { user }, true);
      names.set(user, u.profile?.real_name || u.real_name || u.profile?.display_name || u.name || "Someone");
    } catch {
      names.set(user, "Someone");
    }
  }
  return names.get(user)!;
}

/** The Ops person for a Slack name ("Andrew Smith" -> "Andrew"), or null. */
const personOf = (name: string): RequestPerson | null => REQUEST_PEOPLE.find((p) => name.toLowerCase().split(/\s+/)[0] === p.toLowerCase()) ?? null;

/** Slack's markup to plain text: <@U1> -> @Name, <url|label> -> label (url), <#C1|chan> -> #chan, entities. */
async function plain(text: string, botUser?: string): Promise<string> {
  let t = text;
  if (botUser) t = t.split(`<@${botUser}>`).join(" ");
  for (const id of [...new Set([...t.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))].slice(0, 8)) {
    t = t.replace(new RegExp(`<@${id}(?:\\|[^>]*)?>`, "g"), `@${(await nameOf(id)).split(" ")[0]}`);
  }
  return t
    .replace(/<#C[A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .trim();
}

interface SlackFile { id: string; mimetype?: string; size?: number; name?: string; url_private_download?: string; url_private?: string }
interface SlackMessage { ts: string; thread_ts?: string; user?: string; text?: string; files?: SlackFile[] }

/** Copies a message's images to Sanity (where task images live). Skips anything that fails. */
async function copyImages(files: SlackFile[] = []): Promise<string[]> {
  const c = opsClient();
  const out: string[] = [];
  for (const f of files.filter((f) => f.mimetype?.startsWith("image/") && (f.size ?? 0) < 15_000_000).slice(0, 12)) {
    try {
      const res = await fetch(f.url_private_download || f.url_private || "", { headers: { authorization: `Bearer ${env("SLACK_BOT_TOKEN")}` } });
      // Without files:read Slack answers with its login page instead of the file.
      if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) throw new Error(`HTTP ${res.status} ${res.headers.get("content-type")}`);
      const asset = await c.assets.upload("image", Buffer.from(await res.arrayBuffer()), { filename: `ops-slack-${f.id}-${f.name ?? "image"}` });
      out.push(asset.url);
    } catch (err) {
      console.error("[ops slack] image", f.id, err);
    }
  }
  return out;
}

const HELP = [
  "*@ops files a task on the Website Ops board.*",
  "• `@ops <what needs doing>`: files your message as a task. Images attached to it come along.",
  "• `@ops` alone in a thread (or `@ops add this`): files the thread's first message.",
  "• Mention *Bolder* for bolderapps.com (default is synergylabs.co), and *urgent* or *ASAP* for high impact.",
  "I reply here with the task number and a link.",
].join("\n");

const taskLink = (r: OpsRequest) => `${SITE()}/ops#${r.site === "bolder" ? "bolder" : "synergy"}/Tasks/R-${r.number}`;

/** Handles one app_mention event: file the task and answer in the thread. */
export async function handleMention(ev: SlackMessage & { channel: string }, botUser?: string): Promise<void> {
  const thread = ev.thread_ts ?? ev.ts;
  const reply = (text: string) => slack("chat.postMessage", { channel: ev.channel, thread_ts: thread, text, unfurl_links: false });
  try {
    const own = await plain(ev.text ?? "", botUser);
    if (/^help\??$/i.test(own)) return void (await reply(HELP));

    // "@ops" alone (or "add this", "file this", "task") in a thread: the thread's first message is the task.
    let msg: SlackMessage = ev;
    let text = own;
    const pointer = !own || /^(please\s+)?(add|file|log|track|create|make)?\s*(this|it|that)?(\s+(as\s+a\s+)?task)?(\s+please)?[.!]?$/i.test(own);
    if (pointer && ev.thread_ts && ev.thread_ts !== ev.ts) {
      const { messages } = await slack<{ messages: SlackMessage[] }>("conversations.replies", { channel: ev.channel, ts: ev.thread_ts, limit: "1", inclusive: "true" }, true);
      if (messages?.[0]) {
        msg = messages[0];
        text = await plain(msg.text ?? "", botUser);
      }
    }
    if (!text && !msg.files?.length) return void (await reply("Tell me what needs doing: `@ops fix the pricing table on mobile`. Or write `@ops` in a thread to file its first message. `@ops help` for more."));

    const { permalink } = await slack<{ permalink: string }>("chat.getPermalink", { channel: ev.channel, message_ts: msg.ts }, true);
    const c = opsClient();
    const existing = await c.fetch<OpsRequest | null>(`*[_type == "opsRequest" && _id in path("ops.**") && sourceUrl == $u][0]{_id, number, title, site}`, { u: permalink });
    if (existing) return void (await reply(`Already on the board as *R-${existing.number}*: ${existing.title}\n<${taskLink(existing)}|Open R-${existing.number}>`));

    const author = msg.user ? await nameOf(msg.user) : "Someone";
    const tagger = ev.user ? await nameOf(ev.user) : author;
    const images = await copyImages(msg.files);
    const first = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim() || `Images from ${author.split(" ")[0]} in Slack`;
    const bolder = /\bbolder\b/i.test(text);
    const synergy = /\bsynergy\b/i.test(text);
    const r = await createRequest(
      `${tagger.split(" ")[0]} via Slack`,
      {
        title: first.length > 120 ? `${first.slice(0, 117)}…` : first,
        details: [text, `Filed from Slack by ${tagger}${tagger !== author ? ` (message by ${author})` : ""}.`].filter(Boolean).join("\n\n"),
        site: bolder && synergy ? "both" : bolder ? "bolder" : "synergy",
        impact: /\b(urgent|asap|critical|blocker|broken|down)\b/i.test(text) ? "high" : "medium",
        requester: personOf(author) ?? personOf(tagger) ?? "Pavel",
        sourceUrl: permalink,
        images,
      },
      { source: "slack" }
    );
    await reply(`:white_check_mark: Filed *R-${r.number}*: ${r.title}${images.length ? ` (${images.length} image${images.length === 1 ? "" : "s"})` : ""}\n<${taskLink(r)}|Open R-${r.number} on the Tasks board>`);
    try { await slack("reactions.add", { channel: ev.channel, timestamp: ev.ts, name: "white_check_mark" }); } catch {}
  } catch (err) {
    console.error("[ops slack]", err);
    await logRun({ job: "slack-bot", ok: false, by: "Slack bot", summary: "Could not file a task from Slack", details: err instanceof Error ? err.message : String(err) });
    try { await reply(`:warning: I couldn't file that: ${err instanceof Error ? err.message : String(err)}. Try again, or add it on the board.`); } catch {}
  }
}
