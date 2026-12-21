// API for outside agents (Claude routines). Auth: "Authorization: Bearer <token>"
// with a token from OPS_AGENT_TOKENS (see src/lib/ops/agent.ts). Every write
// shows up in the dashboard's activity feed under the agent's name.
// Full guide for agent authors: docs/ops-agent-api.md
//
//   GET  me                         which agent you are
//   GET  scorecard                  the weekly numbers (both sites) for the KPI tracker
//   GET  kpis?site=&weeks=          raw weekly GA4 / Search Console / HubSpot snapshots
//   GET  blogs?site=&traffic=1      every blog post: date, source, views, search clicks/impressions (+ weekly traffic)
//   GET  blogs-monthly?site=&from=  blog views / search clicks / impressions per month and source
//   GET  refresh-due?days=          posts 11+ months old (or within `days` of it), most viewed first
//   GET  files?kind=&status=        dropped .md files (without their content)
//   GET  file?id=                   one file with its content
//   POST file                       { name, content, kind?, url?, site?, title? } drop a .md file
//   POST file-status                { id, status: new|in-progress|done|skipped, note?, publishedUrl? }
//   POST blog-source                { posts: [{ url | site+slug, source: adaptify|redrover|vineyard|team }] }
//   POST pulse                      { week?, text, site? } the one-line weekly pulse
//                                   (site "synergy" default, or "bolder")
//   POST submissions                { site, source?, items: [{ id, submittedAt, name, email, ... }] }
//   GET  requests?status=&site=&open=1   the request board (open=1: not live or pushed back)
//   GET  friday                     the Friday sync summary (+ Slack-ready text)
//   POST request                    { title, site, impact: high|medium, requester, details?, sourceUrl?, wantedBy? }
//   POST request-update             { number | _id, status?, eta?, waitingOn?, impact?, liveUrl?, note? }
import type { APIRoute } from "astro";
import { json } from "../../../../lib/ops/auth";
import { agentFor, dropFile, setFileStatus, setBlogSources, setPulse, importSubmissions, HttpError } from "../../../../lib/ops/agent";
import { loadBlogs, monthlyBySource, refreshDueDate, blogUrl, SOURCE_LABEL } from "../../../../lib/ops/blogs";
import { opsClient, loadAll, loadSiteKpis, addDays, type InboxFile } from "../../../../lib/ops/store";
import { loadSubmissions } from "../../../../lib/ops/submissions";
import { buildScorecard, loadWeeklyNotes } from "../../../../lib/ops/scorecard";
import { loadBlogPlans, upsertBlogPlan } from "../../../../lib/ops/blogplan";
import { createRequest, fridaySummary, isLateRequest, isStuckWaiting, loadRequests, updateRequest, workingDaysSince } from "../../../../lib/ops/requests";

export const prerender = false;

const fail = (err: unknown) => {
  if (err instanceof HttpError) return json({ error: err.message }, err.status);
  console.error("[ops agent]", err);
  return json({ error: err instanceof Error ? err.message : String(err) }, 500);
};

export const GET: APIRoute = async ({ params, request, url }) => {
  const agent = agentFor(request);
  if (!agent) return json({ error: "Missing or unknown token (Authorization: Bearer <token>)" }, 401);
  const q = (k: string) => url.searchParams.get(k) ?? "";
  try {
    switch (params.action) {
      case "me":
        return json({ agent });

      case "scorecard": {
        const [data, bolder, forms, notes, blogs] = await Promise.all([loadAll(), loadSiteKpis("bolder"), loadSubmissions(), loadWeeklyNotes(), loadBlogs()]);
        return json(buildScorecard(data.kpis, bolder, forms.submissions, forms.testRules, notes, blogs));
      }

      case "kpis": {
        const weeks = Math.min(Math.max(Number(q("weeks")) || 8, 1), 26);
        const list = q("site") === "bolder" ? await loadSiteKpis("bolder") : (await loadAll()).kpis;
        return json(list.slice(0, weeks));
      }

      case "blogs": {
        const site = q("site");
        const posts = (await loadBlogs({ withTraffic: q("traffic") === "1" }))
          .filter((p) => !site || p.site === site)
          .map((p) => ({ ...p, url: blogUrl(p.site, p.path), sourceLabel: p.source ? SOURCE_LABEL[p.source] : null, refreshDue: refreshDueDate(p) }));
        return json({ count: posts.length, posts });
      }

      case "blogs-monthly": {
        const site = q("site");
        const from = q("from");
        const rows = await monthlyBySource({ site: site === "synergy" || site === "bolder" ? site : undefined, from: from && /^\d{4}-\d{2}$/.test(from) ? from : undefined });
        return json({ note: "A week counts in the month its Thursday falls in. clicks/impressions are Google Search Console.", rows: rows.map((r) => ({ ...r, sourceLabel: r.source === "none" ? "Not tagged" : SOURCE_LABEL[r.source] })) });
      }

      case "refresh-due": {
        const days = Math.min(Math.max(Number(q("days")) || 7, 0), 120);
        const horizon = addDays(new Date().toISOString().slice(0, 10), days);
        const open = await opsClient().fetch<{ postPath?: string }[]>(`*[_type == "opsInbox" && _id in path("ops.**") && kind == "blog-refresh" && status in ["new", "in-progress"]]{postPath}`);
        const queued = new Set(open.map((f) => f.postPath));
        const posts = (await loadBlogs())
          .filter((p) => p.live !== false)
          .map((p) => ({ ...p, refreshDue: refreshDueDate(p), url: blogUrl(p.site, p.path), queued: queued.has(p.path) }))
          .filter((p) => p.refreshDue && p.refreshDue <= horizon)
          .sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
        return json({ count: posts.length, posts });
      }

      case "files": {
        const files = await opsClient().fetch<Omit<InboxFile, "content">[]>(
          `*[_type == "opsInbox" && _id in path("ops.**") && ($kind == "" || kind == $kind) && ($status == "" || status == $status)] | order(createdAt desc)[0...200]{..., "content": null}`,
          { kind: q("kind"), status: q("status") }
        );
        return json(files);
      }

      case "requests": {
        const list = (await loadRequests())
          .filter((r) => (!q("status") || r.status === q("status")) && (!q("site") || r.site === q("site") || r.site === "both") && (q("open") !== "1" || (r.status !== "live" && r.status !== "pushback")))
          .map(({ history, ...r }) => ({ ...r, late: isLateRequest(r), waitingDays: r.waitingSince ? workingDaysSince(r.waitingSince) : undefined, stuck: isStuckWaiting(r), lastChange: history?.[history.length - 1] }));
        return json({ count: list.length, requests: list });
      }

      case "friday":
        return json(fridaySummary(await loadRequests()));

      case "blog-plans": {
        const list = (await loadBlogPlans()).filter((p) => (!q("site") || p.site === q("site")) && (!q("source") || p.source === q("source")) && (!q("from") || p.date >= q("from")));
        return json({ count: list.length, plans: list });
      }

      case "file": {
        const id = q("id");
        if (!id.startsWith("ops.inbox.")) return json({ error: "Bad id" }, 400);
        const file = await opsClient().getDocument<InboxFile>(id);
        return file ? json(file) : json({ error: "No such file" }, 404);
      }
    }
  } catch (err) {
    return fail(err);
  }
  return json({ error: "Not found" }, 404);
};

export const POST: APIRoute = async ({ params, request }) => {
  const agent = agentFor(request);
  if (!agent) return json({ error: "Missing or unknown token (Authorization: Bearer <token>)" }, 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "Send a JSON body" }, 400);
  try {
    switch (params.action) {
      case "file":
        return json(await dropFile(agent, body));
      case "file-status":
        return json(await setFileStatus(agent, body, true));
      case "blog-source":
        return json(await setBlogSources(agent, body, true));
      case "pulse":
        return json(await setPulse(agent, body, true));
      case "submissions":
        return json(await importSubmissions(agent, body));
      case "blog-plan":
        return json(await upsertBlogPlan(agent, body));
      case "request":
        // Asks found in Slack keep a "slack" source (Slack tag on the board); anything else an agent files is "agent".
        const fromSlack = body.source === "slack" || /^https:\/\/[\w-]+\.slack\.com\//i.test(String(body.sourceUrl ?? ""));
        return json(await createRequest(agent, body, { source: fromSlack ? "slack" : "agent", agent: true }));
      case "request-update":
        return json(await updateRequest(agent, body, { agent: true }));
    }
  } catch (err) {
    return fail(err);
  }
  return json({ error: "Not found" }, 404);
};
