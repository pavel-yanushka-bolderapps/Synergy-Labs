// What the Website Ops Slack app does when someone uses it (manifest:
// docs/slack-app-manifest.json, setup: docs/slack-bot.md):
//
//   /task <text>              files a task on the request board at once
//   /task                     opens the "New task" form
//   "Send to Ops" (message)   the same form, filled in from the message, with
//                             a link back to it
//   "New Ops task" (global)   the same form, empty
//   @Website Ops <question>   answered in the thread by Claude, from read-only
//   DM the bot                Ops data (tasks, KPIs, forms, blogs, health)
//
// Tasks go through createRequest() with source "slack", the same path the
// agent API's POST /request uses, so cards look the same on the board.
import Anthropic from "@anthropic-ai/sdk";
import { createRequest, loadRequests, isLateRequest, isStuckWaiting, workingDaysSince, IMPACT_LABEL, STATUS_LABEL, type OpsRequest } from "./requests";
import { HttpError } from "./agent";
import { mrkdwn, respond, slackApi, slackPerson, tasksLink } from "./slack";
import { loadAll, loadSiteKpis, opsClient } from "./store";
import { loadSubmissions } from "./submissions";
import { testReason } from "./formtest";
import { buildScorecard, loadWeeklyNotes } from "./scorecard";
import { loadBlogs, blogUrl, refreshDueDate, SOURCE_LABEL } from "./blogs";
import type { Health } from "./health";

const env = (k: string) => process.env[k] || ((import.meta.env ?? {}) as Record<string, string | undefined>)[k] || "";

// --- Filing tasks -------------------------------------------------------------------

export const TASK_MODAL = "ops_new_task";

interface ModalMeta {
  /** Where to answer when the task is filed: a response_url, else a DM. */
  responseUrl?: string;
  sourceUrl?: string;
}

const option = (value: string, text: string) => ({ text: { type: "plain_text", text }, value });
const SITES = [option("synergy", "Synergy"), option("bolder", "Bolder Apps"), option("both", "Both sites")];
const IMPACTS = [option("high", "High: drives leads directly"), option("medium", "Medium")];

/** The "New task" form. `title`/`details` prefill it (from a message). */
export function taskModal(prefill: { title?: string; details?: string }, meta: ModalMeta) {
  return {
    type: "modal",
    callback_id: TASK_MODAL,
    private_metadata: JSON.stringify(meta).slice(0, 3000),
    title: { type: "plain_text", text: "New Ops task" },
    submit: { type: "plain_text", text: "Add task" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      {
        type: "input",
        block_id: "title",
        label: { type: "plain_text", text: "What needs doing?" },
        element: { type: "plain_text_input", action_id: "v", max_length: 300, ...(prefill.title ? { initial_value: prefill.title.slice(0, 300) } : {}) },
      },
      {
        type: "input",
        block_id: "details",
        optional: true,
        label: { type: "plain_text", text: "Details" },
        element: { type: "plain_text_input", action_id: "v", multiline: true, max_length: 3000, ...(prefill.details ? { initial_value: prefill.details.slice(0, 3000) } : {}) },
      },
      {
        type: "input",
        block_id: "site",
        label: { type: "plain_text", text: "Website" },
        element: { type: "static_select", action_id: "v", options: SITES, initial_option: SITES[0] },
      },
      {
        type: "input",
        block_id: "impact",
        label: { type: "plain_text", text: "Lead impact" },
        element: { type: "static_select", action_id: "v", options: IMPACTS, initial_option: IMPACTS[1] },
      },
      {
        type: "input",
        block_id: "wantedBy",
        optional: true,
        label: { type: "plain_text", text: "Wanted by" },
        element: { type: "datepicker", action_id: "v" },
      },
      ...(meta.sourceUrl ? [{ type: "context", elements: [{ type: "mrkdwn", text: `From <${meta.sourceUrl}|this Slack message>` }] }] : []),
    ],
  };
}

const firstLine = (text: string) => {
  const line = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
};

/** Slack's message text with <@U…>, <#C…|name> and <url|label> made readable. */
const plainText = (text: string) =>
  text
    .replace(/<@([A-Z0-9]+)(\|[^>]+)?>/g, (_, id, label) => (label ? `@${label.slice(1)}` : `@${id}`))
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

async function fileTask(userId: string, userName: string, body: Record<string, unknown>): Promise<OpsRequest> {
  const who = await slackPerson(userId, userName);
  // A board person files as themselves; anyone else is recorded by Slack name
  // and their ask counts as Pavel's (createRequest's default requester).
  return createRequest(who.person ?? `${who.name} (Slack)`, { ...body, ...(who.person ? { requester: who.person } : {}) }, { source: "slack" });
}

const filedText = (r: OpsRequest) =>
  `:white_check_mark: Added *<${tasksLink(r.site)}|R-${r.number}>* ${mrkdwn(r.title)} to the Ops board (${r.site === "both" ? "both sites" : r.site === "bolder" ? "Bolder Apps" : "Synergy"}, ${IMPACT_LABEL[r.impact].toLowerCase()} impact, in Intake).`;
const errorText = (err: unknown) => `:warning: Could not add the task: ${err instanceof HttpError ? err.message : "something went wrong on the Ops side. Try again, or add it on the board."}`;

/** `/task …`. Returns the immediate reply; slow work goes into `later`. */
export async function handleCommand(p: URLSearchParams, later: (work: Promise<unknown>) => void): Promise<Record<string, unknown> | null> {
  const text = (p.get("text") ?? "").trim();
  const userId = p.get("user_id") ?? "";
  const responseUrl = p.get("response_url") ?? "";
  if (!text) {
    await slackApi("views.open", { trigger_id: p.get("trigger_id"), view: taskModal({}, { responseUrl }) });
    return null;
  }
  if (/^help$/i.test(text)) {
    return { response_type: "ephemeral", text: "`/task Fix the pricing table on mobile` adds a task straight to the Ops board. `/task` alone opens the form (site, impact, wanted-by date). On any message: ⋮ → *Send to Ops*." };
  }
  later(
    (async () => {
      try {
        const r = await fileTask(userId, p.get("user_name") ?? "", { title: firstLine(plainText(text)), details: text.includes("\n") ? plainText(text) : undefined });
        await respond(responseUrl, { response_type: "ephemeral", replace_original: true, text: filedText(r) });
      } catch (err) {
        if (!(err instanceof HttpError)) console.error("[slack] /task", err);
        await respond(responseUrl, { response_type: "ephemeral", replace_original: true, text: errorText(err) }).catch(() => {});
      }
    })()
  );
  return { response_type: "ephemeral", text: "Adding it to the Ops board…" };
}

/** Shortcuts, modal submissions. Returns the HTTP body for Slack (or null for an empty 200). */
export async function handleInteraction(payload: any, later: (work: Promise<unknown>) => void): Promise<Record<string, unknown> | null> {
  if (payload.type === "shortcut" && payload.callback_id === "new_ops_task") {
    await slackApi("views.open", { trigger_id: payload.trigger_id, view: taskModal({}, {}) });
    return null;
  }

  if (payload.type === "message_action" && payload.callback_id === "send_to_ops") {
    const text = plainText(payload.message?.text ?? "");
    const channel = payload.channel?.id;
    const ts = payload.message?.ts;
    // Open the form first: the trigger_id is only good for 3 seconds.
    const meta: ModalMeta = { responseUrl: payload.response_url };
    const opened = await slackApi<{ view: { id: string; hash: string } }>("views.open", { trigger_id: payload.trigger_id, view: taskModal({ title: firstLine(text), details: text }, meta) });
    later(
      (async () => {
        // Then add the link back to the message (needs the bot to see the channel; skipped if not).
        if (!channel || !ts) return;
        try {
          const { permalink } = await slackApi<{ permalink: string }>("chat.getPermalink", { channel, message_ts: ts });
          await slackApi("views.update", { view_id: opened.view.id, hash: opened.view.hash, view: taskModal({ title: firstLine(text), details: text }, { ...meta, sourceUrl: permalink }) });
        } catch (err) {
          console.error("[slack] permalink", err);
        }
      })()
    );
    return null;
  }

  if (payload.type === "view_submission" && payload.view?.callback_id === TASK_MODAL) {
    const v = payload.view.state?.values ?? {};
    const meta: ModalMeta = (() => {
      try {
        return JSON.parse(payload.view.private_metadata || "{}");
      } catch {
        return {};
      }
    })();
    const title = (v.title?.v?.value ?? "").trim();
    if (!title) return { response_action: "errors", errors: { title: "Say what needs doing" } };
    const body = {
      title,
      details: v.details?.v?.value || undefined,
      site: v.site?.v?.selected_option?.value,
      impact: v.impact?.v?.selected_option?.value,
      wantedBy: v.wantedBy?.v?.selected_date || undefined,
      sourceUrl: meta.sourceUrl,
    };
    const userId = payload.user?.id ?? "";
    later(
      (async () => {
        let text: string;
        try {
          text = filedText(await fileTask(userId, payload.user?.username ?? "", body));
        } catch (err) {
          if (!(err instanceof HttpError)) console.error("[slack] task form", err);
          text = errorText(err);
        }
        try {
          if (meta.responseUrl) await respond(meta.responseUrl, { response_type: "ephemeral", text });
          else await slackApi("chat.postMessage", { channel: userId, text });
        } catch (err) {
          // The response_url can expire (30 min): fall back to a DM.
          await slackApi("chat.postMessage", { channel: userId, text }).catch((e) => console.error("[slack] confirm", err, e));
        }
      })()
    );
    return { response_action: "clear" };
  }
  return null;
}

// --- Questions --------------------------------------------------------------------

const MODEL = () => env("OPS_BOT_MODEL") || "claude-opus-5-5";

const SYSTEM = `You are Website Ops, the Slack bot of the team that runs two marketing websites: Synergy Labs (www.synergylabs.co, custom-built) and Bolder Apps (www.bolderapps.com, Webflow). The team is Pavel (builds the sites), Andrew and Shawn (marketing/leadership), Tulkin and Chris.

You answer questions about the websites' work and numbers using the tools, which read the Ops dashboard's data. Rules:
- Look the answer up with the tools; never guess a number, a date or a task's status. If the tools don't have it, say so.
- Keep answers short: a few lines or a short list, Slack mrkdwn (*bold*, _italic_, • bullets, <url|label> links). No headings, no tables.
- Say which site a number is for, and the week or date range.
- Tasks are "R-<number>". Link the board as <${"{TASKS}"}|Ops board> when you list tasks.
- Form submissions: count only real ones (the tools drop tests unless asked). "MQLs" on the dashboard are real form submissions unless someone says HubSpot.
- You can only read. If someone asks you to change something, tell them to use /task or the Ops board.
Today is {TODAY}.`;

type Tool = Anthropic.Beta.BetaTool;
const obj = (properties: Record<string, unknown>, required: string[] = []): Tool["input_schema"] => ({ type: "object", properties, required, additionalProperties: false });
const SITE_PROP = { type: "string", enum: ["synergy", "bolder"], description: "Which website. Omit for both." };

const TOOLS: Tool[] = [
  {
    name: "list_tasks",
    description: "Tasks on the request board (asks from the team): number, title, site, status (intake/draft/staging/live/pushback), owner, requester, impact, ETA, waiting-on, late/stuck flags, last change.",
    input_schema: obj({
      status: { type: "string", enum: ["intake", "draft", "staging", "live", "pushback"], description: "Only this status." },
      site: SITE_PROP,
      open_only: { type: "boolean", description: "Only tasks not live and not pushed back." },
      search: { type: "string", description: "Words that must appear in the title or details." },
    }),
  },
  {
    name: "weekly_scorecard",
    description: "The weekly KPI scorecard for both sites this quarter, one row per week: Search Console clicks, new users, CTA clicks, real form MQLs per site, HubSpot MQLs/SQLs, blogs posted, weekly pulse notes.",
    input_schema: obj({ weeks: { type: "integer", description: "How many recent weeks (default 6)." } }),
  },
  {
    name: "kpi_snapshots",
    description: "Raw weekly snapshots from GA4, Search Console and HubSpot for one site, newest week first, with any sync errors.",
    input_schema: obj({ site: { type: "string", enum: ["synergy", "bolder"] }, weeks: { type: "integer", description: "Default 4, max 26." } }, ["site"]),
  },
  {
    name: "form_submissions",
    description: "Form submissions (leads) on the websites, newest first: when, site, form, name, email, budget, message excerpt, country, page.",
    input_schema: obj({
      site: SITE_PROP,
      days: { type: "integer", description: "Only the last N days (default 7)." },
      include_tests: { type: "boolean", description: "Also include submissions that look like tests (default false)." },
    }),
  },
  {
    name: "blog_posts",
    description: "Blog posts on the websites, newest first: title, URL, publish date, source (writer/agency), views, search clicks/impressions, when a refresh is due.",
    input_schema: obj({
      site: SITE_PROP,
      since: { type: "string", description: "Only posts published on or after this date (YYYY-MM-DD)." },
      refresh_due_by: { type: "string", description: "Only posts whose 11-month refresh is due on or before this date (YYYY-MM-DD)." },
      limit: { type: "integer", description: "Default 20, max 100." },
    }),
  },
  {
    name: "site_health",
    description: "The latest daily health check of www.synergylabs.co: key pages, forms, scripts, staging. Which checks pass and which fail.",
    input_schema: obj({}),
  },
];

const clampInt = (v: unknown, def: number, min: number, max: number) => Math.min(Math.max(Number.isFinite(Number(v)) ? Math.round(Number(v)) : def, min), max);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

async function runTool(name: string, input: Record<string, any>): Promise<unknown> {
  switch (name) {
    case "list_tasks": {
      const words = String(input.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const list = (await loadRequests())
        .filter((r) => (!input.status || r.status === input.status) && (!input.site || r.site === input.site || r.site === "both") && (!input.open_only || (r.status !== "live" && r.status !== "pushback")))
        .filter((r) => words.every((w) => `${r.title} ${r.details ?? ""}`.toLowerCase().includes(w)))
        .slice(0, 60)
        .map(({ history, comments, images, details, ...r }) => ({
          ...r,
          status: STATUS_LABEL[r.status],
          details: details && details.length > 300 ? `${details.slice(0, 297)}…` : details,
          late: isLateRequest(r),
          waitingDays: r.waitingSince ? workingDaysSince(r.waitingSince) : undefined,
          stuck: isStuckWaiting(r),
          lastChange: history?.[history.length - 1],
        }));
      return { count: list.length, tasks: list };
    }
    case "weekly_scorecard": {
      const [data, bolder, forms, notes, blogs] = await Promise.all([loadAll(), loadSiteKpis("bolder"), loadSubmissions(), loadWeeklyNotes(), loadBlogs()]);
      const { rows, derived } = buildScorecard(data.kpis, bolder, forms.submissions, forms.testRules, notes, blogs);
      const today = new Date().toISOString().slice(0, 10);
      // Rows run to the end of the quarter; drop the weeks that haven't started.
      return { quarterToDate: derived, rows: rows.filter((r) => r.week <= today).slice(-clampInt(input.weeks, 6, 1, 14)) };
    }
    case "kpi_snapshots": {
      const weeks = clampInt(input.weeks, 4, 1, 26);
      const list = input.site === "bolder" ? await loadSiteKpis("bolder") : (await loadAll()).kpis;
      return list.slice(0, weeks);
    }
    case "form_submissions": {
      const { submissions, testRules } = await loadSubmissions();
      const since = daysAgo(clampInt(input.days, 7, 1, 120));
      const list = submissions
        .filter((s) => s.submittedAt >= since && (!input.site || (s.site ?? "synergy") === input.site))
        .map((s) => ({ s, test: testReason(s, testRules) }))
        .filter(({ test }) => input.include_tests || !test);
      return {
        count: list.length,
        submissions: list.slice(0, 50).map(({ s, test }) => ({
          submittedAt: s.submittedAt,
          site: s.site ?? "synergy",
          form: s.formName,
          name: s.name,
          email: s.email,
          budget: s.budget,
          message: s.message && s.message.length > 200 ? `${s.message.slice(0, 197)}…` : s.message,
          country: s.country,
          pageUrl: s.pageUrl,
          ...(test ? { test } : {}),
        })),
      };
    }
    case "blog_posts": {
      const limit = clampInt(input.limit, 20, 1, 100);
      const list = (await loadBlogs())
        .filter((p) => (!input.site || p.site === input.site) && (!input.since || (p.publishedAt ?? "") >= input.since))
        .map((p) => ({ title: p.title, site: p.site, url: blogUrl(p.site, p.path), publishedAt: p.publishedAt, source: p.source ? SOURCE_LABEL[p.source] : undefined, views: p.views, clicks: p.clicks, impressions: p.impressions, refreshDue: refreshDueDate(p), live: p.live }))
        .filter((p) => !input.refresh_due_by || (p.refreshDue && p.refreshDue <= input.refresh_due_by));
      return { count: list.length, posts: list.slice(0, limit) };
    }
    case "site_health": {
      const h = await opsClient().getDocument<Health>("ops.health.latest");
      if (!h) return { error: "No health check has run yet" };
      const failing = h.checks.filter((c) => !c.ok);
      return { checkedAt: h.checkedAt, total: h.checks.length, failing: failing.map(({ _key, ...c }) => c), passing: h.checks.filter((c) => c.ok).map((c) => `${c.group} · ${c.name}`) };
    }
  }
  throw new Error(`Unknown tool ${name}`);
}

/** Turns an API failure into the one line the person sees. */
function claudeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return ":warning: I can't reach Claude: the ANTHROPIC_API_KEY is missing or not valid.";
  // The API reports an empty balance as a 400 with no dedicated error class.
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) return ":warning: I can't answer right now: the Claude API account is out of credit.";
  if (err instanceof Anthropic.RateLimitError) return ":hourglass: Claude is rate-limited right now. Try again in a minute.";
  return ":warning: Something went wrong while I was looking that up. Try again in a minute.";
}

/** Answers a question with Claude over the Ops data. Always returns text to post. */
export async function answerQuestion(question: string, asker: string): Promise<string> {
  if (!env("ANTHROPIC_API_KEY")) return ":warning: I can't answer questions yet: ANTHROPIC_API_KEY is not set for the Ops site.";
  const client = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") });
  const system = SYSTEM.replace("{TASKS}", tasksLink()).replace("{TODAY}", new Date().toISOString().slice(0, 10));
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: `${asker} asks: ${question}` }];
  try {
    for (let turn = 0; turn < 8; turn++) {
      const res = await client.beta.messages.create({
        model: MODEL(),
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "medium" },
        system,
        tools: TOOLS,
        messages,
      });
      if (res.stop_reason === "refusal") return "I can't help with that one.";
      if (res.stop_reason !== "tool_use") {
        const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
        return text || "I couldn't find an answer to that.";
      }
      // Thinking and tool-use blocks go back unchanged.
      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = await Promise.all(
        res.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
          .map(async (b) => {
            try {
              const out = JSON.stringify(await runTool(b.name, (b.input ?? {}) as Record<string, any>));
              return { type: "tool_result" as const, tool_use_id: b.id, content: out.length > 60_000 ? `${out.slice(0, 60_000)}…(cut)` : out };
            } catch (err) {
              console.error(`[slack] tool ${b.name}`, err);
              return { type: "tool_result" as const, tool_use_id: b.id, is_error: true, content: err instanceof Error ? err.message : String(err) };
            }
          })
      );
      messages.push({ role: "user", content: results });
    }
    return "That took too many lookups. Try a narrower question.";
  } catch (err) {
    console.error("[slack] answer", err);
    return claudeError(err);
  }
}

/** app_mention and message.im events. Runs after Slack has been answered. */
export async function handleEvent(event: any): Promise<void> {
  if (!event || event.bot_id || event.subtype) return;
  const isDm = event.type === "message" && event.channel_type === "im";
  if (event.type !== "app_mention" && !isDm) return;
  const question = plainText(String(event.text ?? "").replace(/<@[A-Z0-9]+>/g, "")).trim();
  // Mentions get a thread; DMs answer inline unless the question was in a thread.
  const thread_ts = isDm ? event.thread_ts : event.thread_ts ?? event.ts;
  const post = (text: string) => slackApi("chat.postMessage", { channel: event.channel, text, ...(thread_ts ? { thread_ts } : {}), unfurl_links: false });
  if (!question) {
    await post("Ask me about the websites: open tasks, leads this week, KPIs, blog posts, site health. To add a task, use `/task`.");
    return;
  }
  const who = await slackPerson(event.user ?? "", "");
  await post(await answerQuestion(question, who.person ?? who.name));
}
