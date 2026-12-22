// The request board: every ask from Andrew, Shawn, Tulkin and Chris in one
// list, tagged by site and lead-gen impact, with an ETA, who it is waiting on,
// and an append-only history (the paper trail when an ask gets pushed back).
//
//   intake -> draft -> staging -> live      (or pushback, at any point)
//
// Shown as To do -> In progress -> Review -> Done (or Declined). The stored
// values are the original ones, so old tasks and agents keep working.
//
// Rules, enforced here so the dashboard and agents follow the same ones:
//   - leaving intake (except to pushback) needs an ETA
//   - pushback needs a reason (impactWhy)
//   - moving the ETA later needs a reason (saved in history)
//   - the live URL is optional on live: marketing tasks have none
//   - setting "waiting on" starts a clock (waitingSince); after
//     WAIT_DAYS working days it shows red and goes into the digest
//
// Requests come from the Ops form, from on-site feedback pins (source "pin")
// and from agents (POST /api/ops/agent/request). Requesters get one email per
// status change on their own requests when OPS_PEOPLE_EMAILS has their address:
//   OPS_PEOPLE_EMAILS = "Andrew=andrew@example.com,Shawn=shawn@example.com"
import { randomUUID } from "node:crypto";
import { opsClient, logRun, newId, mondayOf, addDays, type Comment } from "./store";
import { HttpError } from "./agent";
import { sendTo, emailWrap } from "./mail";

export const REQUEST_STATUSES = ["intake", "draft", "staging", "live", "pushback"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const IMPACTS = ["high", "medium", "pushback"] as const;
export type LeadImpact = (typeof IMPACTS)[number];
export const REQUEST_PEOPLE = ["Pavel", "Andrew", "Shawn", "Tulkin", "Chris"] as const;
export type RequestPerson = (typeof REQUEST_PEOPLE)[number];
export type RequestSite = "synergy" | "bolder" | "both";
export type RequestSource = "form" | "pin" | "agent" | "slack";

/** Working days a "waiting on" may last before it shows red and goes into the digest. */
export const WAIT_DAYS = 3;

export const STATUS_LABEL: Record<RequestStatus, string> = { intake: "To do", draft: "In progress", staging: "Review", live: "Done", pushback: "Declined" };
/** The names shown on the board, accepted from agents as well as the stored values. */
const STATUS_ALIAS: Record<string, RequestStatus> = { "to do": "intake", "in progress": "draft", review: "staging", done: "live", declined: "pushback" };
export const IMPACT_LABEL: Record<LeadImpact, string> = { high: "High", medium: "Medium", pushback: "Declined" };

export interface RequestEvent {
  _key: string;
  at: string;
  by: string;
  field: "created" | "status" | "eta" | "impact" | "waitingOn" | "owner" | "site" | "title";
  from?: string;
  to?: string;
  note?: string;
}

export interface OpsRequest {
  _id: string;
  _type: "opsRequest";
  number: number;
  title: string;
  details?: string;
  site: RequestSite;
  requester: RequestPerson;
  source: RequestSource;
  sourceUrl?: string;
  /** Pictures on the task: Sanity CDN URLs (uploads, or the pin's screenshot). */
  images?: string[];
  pinId?: string;
  impact: LeadImpact;
  impactWhy?: string;
  status: RequestStatus;
  owner: RequestPerson;
  waitingOn?: RequestPerson;
  waitingSince?: string;
  wantedBy?: string;
  eta?: string;
  stagingUrl?: string;
  liveUrl?: string;
  prUrl?: string;
  createdAt: string;
  createdBy: string;
  liveAt?: string;
  pushedBackAt?: string;
  history: RequestEvent[];
  comments?: Comment[];
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const day = (v: unknown, name: string): string | null => {
  if (v === undefined) return null;
  if (v === null || v === "") return "";
  if (typeof v !== "string" || !DAY_RE.test(v)) throw new HttpError(400, `${name} must be YYYY-MM-DD`);
  return v;
};
const url = (v: unknown, name: string): string | null => {
  if (v === undefined) return null;
  const s = str(v, 2000);
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) throw new HttpError(400, `${name} must be a full URL (https://…)`);
  return s;
};
const today = () => new Date().toISOString().slice(0, 10);
const key = () => randomUUID().slice(0, 12);

/** A person's name as a requester; agents and unknown names count as Pavel's. */
export const asPerson = (v: unknown, fallback: RequestPerson = "Pavel"): RequestPerson => (isIn(REQUEST_PEOPLE, v) ? v : fallback);

/** Monday–Friday days from `fromIso` to now, not counting the start day. */
export function workingDaysSince(fromIso: string, now = new Date()): number {
  const d = new Date(fromIso);
  if (!Number.isFinite(d.getTime())) return 0;
  d.setUTCHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setUTCHours(0, 0, 0, 0);
  let n = 0;
  while (d < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}

export const isLateRequest = (r: Pick<OpsRequest, "eta" | "status">, on = today()) => !!r.eta && r.eta < on && r.status !== "live" && r.status !== "pushback";
export const isStuckWaiting = (r: Pick<OpsRequest, "waitingOn" | "waitingSince" | "status">) =>
  !!r.waitingOn && !!r.waitingSince && r.status !== "live" && r.status !== "pushback" && workingDaysSince(r.waitingSince) >= WAIT_DAYS;

export async function loadRequests(): Promise<OpsRequest[]> {
  return opsClient().fetch<OpsRequest[]>(`*[_type == "opsRequest" && _id in path("ops.**")] | order(number desc)`);
}

const siteOfHost = (host: string): RequestSite => (/bolderapps/i.test(host) ? "bolder" : "synergy");

/**
 * Creates a request in To do ("intake"). `by` is who filed it (a person or an agent);
 * `requester` is whose ask it is (defaults to `by` when that is a person).
 */
/** Only images already uploaded to Sanity's CDN, at most 12, no repeats. */
const cleanImages = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((u): u is string => typeof u === "string" && u.startsWith("https://cdn.sanity.io/")))].slice(0, 12) : [];

export async function createRequest(by: string, body: Record<string, unknown>, opts: { source?: RequestSource; agent?: boolean } = {}): Promise<OpsRequest> {
  const title = str(body.title, 300);
  if (!title) throw new HttpError(400, "title is required");
  const site: RequestSite = isIn(["synergy", "bolder", "both"] as const, body.site) ? (body.site as RequestSite) : "synergy";
  const impact: LeadImpact = isIn(IMPACTS, body.impact) ? body.impact : "medium";
  const impactWhy = str(body.impactWhy, 1000);
  if (impact === "pushback" && !impactWhy) throw new HttpError(400, "Say why it is declined (impactWhy)");
  const source: RequestSource = opts.source ?? (isIn(["form", "pin", "agent", "slack"] as const, body.source) ? (body.source as RequestSource) : "form");
  const wantedBy = day(body.wantedBy, "wantedBy");
  const sourceUrl = url(body.sourceUrl, "sourceUrl");
  const now = new Date().toISOString();
  const c = opsClient();
  const last = await c.fetch<number | null>(`*[_type == "opsRequest" && _id in path("ops.**")] | order(number desc)[0].number`);
  const doc: OpsRequest = {
    _id: newId("opsRequest"),
    _type: "opsRequest",
    number: (last ?? 0) + 1,
    title,
    site,
    requester: asPerson(body.requester, asPerson(by)),
    source,
    impact,
    status: impact === "pushback" ? "pushback" : "intake",
    owner: asPerson(body.owner),
    createdAt: now,
    createdBy: by,
    history: [{ _key: key(), at: now, by, field: "created", note: source === "pin" ? "From an on-site pin" : source === "agent" ? `Filed by ${by}` : undefined }],
    ...(str(body.details, 8000) ? { details: str(body.details, 8000) } : {}),
    ...(impactWhy ? { impactWhy } : {}),
    ...(impact === "pushback" ? { pushedBackAt: now } : {}),
    ...(wantedBy ? { wantedBy } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(typeof body.pinId === "string" && body.pinId.startsWith("ops.feedback.") ? { pinId: body.pinId } : {}),
    ...(cleanImages(body.images).length ? { images: cleanImages(body.images) } : {}),
  };
  doc.history = doc.history.map((e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as RequestEvent);
  const created = await c.create(doc);
  await logRun({ job: "requests", ok: true, by, agent: opts.agent, summary: `${by} filed R-${doc.number}: ${title}`, details: `${doc.requester} · ${site} · ${IMPACT_LABEL[impact]}` });
  return created;
}

/**
 * Changes a request. Only the fields given change; each change of status,
 * ETA, impact, waiting-on, owner or site writes a history event. `note` is
 * the reason for the change (needed for pushback and for a later ETA).
 */
export async function updateRequest(by: string, body: Record<string, unknown>, opts: { agent?: boolean } = {}): Promise<OpsRequest> {
  const id = str(body._id ?? body.id, 200);
  const c = opsClient();
  const r = id.startsWith("ops.request.")
    ? await c.getDocument<OpsRequest>(id)
    : Number.isFinite(Number(body.number))
      ? await c.fetch<OpsRequest | null>(`*[_type == "opsRequest" && _id in path("ops.**") && number == $n][0]`, { n: Number(body.number) })
      : null;
  if (!r || r._type !== "opsRequest") throw new HttpError(404, "No such request (give _id or number)");

  const note = str(body.note, 1000);
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  const events: RequestEvent[] = [];
  const now = new Date().toISOString();
  const event = (field: RequestEvent["field"], from: unknown, to: unknown, n?: string) =>
    events.push(Object.fromEntries(Object.entries({ _key: key(), at: now, by, field, from: from ? String(from) : undefined, to: to ? String(to) : undefined, note: n || undefined }).filter(([, v]) => v !== undefined)) as unknown as RequestEvent);
  const put = (k: string, v: unknown) => (v === "" || v === null ? unset.push(k) : (set[k] = v));

  // Plain fields: no rules, no history.
  for (const k of ["title", "details"] as const) {
    if (k in body) {
      const v = str(body[k], k === "title" ? 300 : 8000);
      if (k === "title" && !v) throw new HttpError(400, "title cannot be empty");
      if (v !== (r[k] ?? "")) put(k, v);
    }
  }
  for (const k of ["sourceUrl", "stagingUrl", "liveUrl", "prUrl"] as const) {
    const v = url(body[k], k);
    if (v !== null && v !== (r[k] ?? "")) put(k, v);
  }
  const wantedBy = day(body.wantedBy, "wantedBy");
  if (wantedBy !== null && wantedBy !== (r.wantedBy ?? "")) put("wantedBy", wantedBy);
  if ("images" in body) {
    const images = cleanImages(body.images);
    if (images.join("\n") !== (r.images ?? []).join("\n")) put("images", images.length ? images : "");
  }
  if ("requester" in body && isIn(REQUEST_PEOPLE, body.requester) && body.requester !== r.requester) put("requester", body.requester);

  if ("site" in body && isIn(["synergy", "bolder", "both"] as const, body.site) && body.site !== r.site) {
    put("site", body.site);
    event("site", r.site, body.site);
  }
  if ("owner" in body && isIn(REQUEST_PEOPLE, body.owner) && body.owner !== r.owner) {
    put("owner", body.owner);
    event("owner", r.owner, body.owner);
  }

  // Impact.
  let impact = r.impact;
  if ("impact" in body && isIn(IMPACTS, body.impact) && body.impact !== r.impact) {
    impact = body.impact;
    const why = str(body.impactWhy, 1000) || note;
    if (impact === "pushback" && !why) throw new HttpError(400, "Say why it is declined");
    put("impact", impact);
    if (impact === "pushback") put("impactWhy", why);
    event("impact", IMPACT_LABEL[r.impact], IMPACT_LABEL[impact], why);
  } else if ("impactWhy" in body && str(body.impactWhy, 1000) !== (r.impactWhy ?? "")) {
    put("impactWhy", str(body.impactWhy, 1000));
  }

  // ETA.
  const eta = day(body.eta, "eta");
  if (eta !== null && eta !== (r.eta ?? "")) {
    if (r.eta && (!eta || eta > r.eta) && !note) throw new HttpError(400, "Say why the ETA moves (note)");
    put("eta", eta);
    event("eta", r.eta, eta || "none", note);
  }
  const etaAfter = eta !== null ? eta : r.eta ?? "";

  // Status. Pushback impact moves the card to Pushback unless a status is given.
  let status: RequestStatus = r.status;
  const asked = typeof body.status === "string" ? STATUS_ALIAS[body.status.trim().toLowerCase().replace(/[-_]/g, " ")] ?? body.status : undefined;
  if (isIn(REQUEST_STATUSES, asked)) status = asked;
  else if (impact === "pushback" && r.impact !== "pushback") status = "pushback";
  if (status !== r.status) {
    if (status === "pushback") {
      const why = str(body.impactWhy, 1000) || note || (impact === "pushback" ? String(set.impactWhy ?? r.impactWhy ?? "") : "");
      if (!why) throw new HttpError(400, "Say why it is declined");
      if (impact !== "pushback") put("impact", "pushback");
      put("impactWhy", why);
      put("pushedBackAt", now);
    }
    if (status !== "intake" && status !== "pushback" && !etaAfter) throw new HttpError(400, "Set an ETA before moving it out of To do");
    if (status === "live") {
      put("liveAt", now);
    } else if (r.status === "live") {
      unset.push("liveAt");
    }
    if (r.status === "pushback" && status !== "pushback" && impact === "pushback") {
      // Reopened: back to a normal impact.
      const back: LeadImpact = isIn(IMPACTS, body.impact) && body.impact !== "pushback" ? body.impact : "medium";
      put("impact", back);
      event("impact", IMPACT_LABEL.pushback, IMPACT_LABEL[back], "Reopened");
    }
    if (status === "live" || status === "pushback") {
      if (r.waitingOn) {
        unset.push("waitingOn", "waitingSince");
        event("waitingOn", r.waitingOn, "nobody");
      }
    }
    put("status", status);
    event("status", STATUS_LABEL[r.status], STATUS_LABEL[status], note || (status === "pushback" ? String(set.impactWhy ?? "") : ""));
  }

  // Waiting on.
  if ("waitingOn" in body && status !== "live" && status !== "pushback") {
    const w = isIn(REQUEST_PEOPLE, body.waitingOn) ? body.waitingOn : "";
    if (w !== (r.waitingOn ?? "")) {
      if (w) {
        set.waitingOn = w;
        set.waitingSince = now;
      } else unset.push("waitingOn", "waitingSince");
      event("waitingOn", r.waitingOn || "nobody", w || "nobody", note);
    }
  }

  const cleanUnset = [...new Set(unset)].filter((k) => !(k in set));
  if (!Object.keys(set).length && !cleanUnset.length) return r;
  let patch = c.patch(r._id).set({ ...set, updatedBy: by }).setIfMissing({ history: [] });
  if (cleanUnset.length) patch = patch.unset(cleanUnset);
  if (events.length) patch = patch.append("history", events);
  const updated = await patch.commit<OpsRequest>();

  const statusEvent = events.find((e) => e.field === "status");
  if (statusEvent) {
    await logRun({ job: "requests", ok: true, by, agent: opts.agent, summary: `${by} moved R-${r.number} to ${statusEvent.to}: ${r.title}`, details: note || undefined });
    await emailRequester(updated, by, statusEvent).catch((e) => console.error("[ops] request email", e));
  }
  return updated;
}

// --- Email to the requester ---------------------------------------------------------

const env = (k: string) => process.env[k] || (import.meta.env as Record<string, string | undefined>)[k] || "";
function personEmail(p: string): string | undefined {
  for (const pair of env("OPS_PEOPLE_EMAILS").split(",")) {
    const i = pair.indexOf("=");
    if (i > 0 && pair.slice(0, i).trim().toLowerCase() === p.toLowerCase()) return pair.slice(i + 1).trim() || undefined;
  }
  return undefined;
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

async function emailRequester(r: OpsRequest, by: string, e: RequestEvent) {
  if (r.requester === by) return;
  const to = personEmail(r.requester);
  if (!to) return;
  const lines = [
    `<p style="margin:16px 0 4px"><b>${esc(e.from)} → ${esc(e.to)}</b>${by ? ` <span style="color:#6b7280">by ${esc(by)}</span>` : ""}</p>`,
    e.note ? `<p style="margin:4px 0">${esc(e.note)}</p>` : "",
    r.status === "pushback" && r.impactWhy && r.impactWhy !== e.note ? `<p style="margin:4px 0">Why: ${esc(r.impactWhy)}</p>` : "",
    r.eta && r.status !== "live" && r.status !== "pushback" ? `<p style="margin:4px 0">ETA: ${esc(r.eta)}</p>` : "",
    r.status === "live" && r.liveUrl ? `<p style="margin:4px 0">Live: <a href="${esc(r.liveUrl)}">${esc(r.liveUrl)}</a></p>` : "",
    r.status === "staging" && r.stagingUrl ? `<p style="margin:4px 0">To review: <a href="${esc(r.stagingUrl)}">${esc(r.stagingUrl)}</a></p>` : "",
  ].join("");
  await sendTo([to], `R-${r.number} is ${String(e.to).toLowerCase()}: ${r.title}`, emailWrap(`R-${r.number} · ${esc(r.title)}`, lines, "#Tasks"));
}

// --- Friday sync ----------------------------------------------------------------------

export interface FridaySummary {
  weekStart: string;
  shipped: OpsRequest[];
  staging: OpsRequest[];
  blocked: { person: string; items: (OpsRequest & { days: number })[] }[];
  late: OpsRequest[];
  added: OpsRequest[];
  pushedBack: OpsRequest[];
  open: number;
  text: string;
}

/** What the Friday sync needs, for the week containing `on` (Monday to now). */
export function fridaySummary(all: OpsRequest[], on = new Date()): FridaySummary {
  const weekStart = mondayOf(on);
  const since = `${weekStart}T00:00:00Z`;
  const open = all.filter((r) => r.status !== "live" && r.status !== "pushback");
  const shipped = all.filter((r) => r.status === "live" && r.liveAt && r.liveAt >= since);
  const staging = all.filter((r) => r.status === "staging");
  const late = open.filter((r) => isLateRequest(r, on.toISOString().slice(0, 10)));
  const added = all.filter((r) => r.createdAt >= since);
  const pushedBack = all.filter((r) => r.status === "pushback" && r.pushedBackAt && r.pushedBackAt >= since);
  const byPerson = new Map<string, (OpsRequest & { days: number })[]>();
  for (const r of open) if (r.waitingOn) byPerson.set(r.waitingOn, [...(byPerson.get(r.waitingOn) ?? []), { ...r, days: r.waitingSince ? workingDaysSince(r.waitingSince, on) : 0 }]);
  const blocked = [...byPerson.entries()].map(([person, items]) => ({ person, items: items.sort((a, b) => b.days - a.days) })).sort((a, b) => b.items.length - a.items.length);

  const site = (r: OpsRequest) => (r.site === "both" ? "Both" : r.site === "bolder" ? "Bolder" : "Synergy");
  const line = (r: OpsRequest, extra = "") => `• R-${r.number} ${r.title} (${site(r)})${extra}`;
  const sec = (title: string, rows: string[]) => (rows.length ? `*${title}*\n${rows.join("\n")}` : "");
  const end = addDays(weekStart, 4);
  const text = [
    `*Tasks · week of ${weekStart} – ${end}*`,
    sec(`Done (${shipped.length})`, shipped.map((r) => line(r, r.liveUrl ? ` ${r.liveUrl}` : ""))),
    sec(`In review (${staging.length})`, staging.map((r) => line(r, r.eta ? `, ETA ${r.eta}` : ""))),
    sec(`Late (${late.length})`, late.map((r) => line(r, `, ETA was ${r.eta}`))),
    ...blocked.map((b) => sec(`Waiting on ${b.person} (${b.items.length})`, b.items.map((r) => line(r, `, ${r.days} working day${r.days === 1 ? "" : "s"}`)))),
    sec(`Declined (${pushedBack.length})`, pushedBack.map((r) => line(r, r.impactWhy ? `: ${r.impactWhy}` : ""))),
    sec(`New this week (${added.length})`, added.map((r) => line(r, ` from ${r.requester}`))),
    `${open.length} open request${open.length === 1 ? "" : "s"} in all.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { weekStart, shipped, staging, blocked, late, added, pushedBack, open: open.length, text };
}

/** Creates the request for a new on-site pin. Best effort: the pin is saved either way. */
export async function requestFromPin(by: string, pin: { _id: string; number: number; title: string; host: string; path: string; screenshot?: string }) {
  try {
    const first = pin.title.split(/\r?\n/)[0].trim();
    return await createRequest(by, {
      title: first.length > 120 ? `${first.slice(0, 117)}…` : first,
      details: pin.title,
      site: siteOfHost(pin.host),
      requester: by,
      sourceUrl: `https://${pin.host}${pin.path}?feedback=${pin.number}`,
      pinId: pin._id,
      // The pin's screenshot becomes the task's first image.
      ...(pin.screenshot ? { images: [pin.screenshot] } : {}),
    }, { source: "pin" });
  } catch (err) {
    console.error("[ops] request from pin", err);
    return null;
  }
}
