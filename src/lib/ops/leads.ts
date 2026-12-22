// Leads (the Ops "Leads" tab): everyone who got in touch, who has them, what
// stage they are at and when to follow up.
//
// A lead is not a copy of a form submission. Real (non-test) submissions are
// grouped by website + email when the tab loads, so every form becomes a lead by
// itself and a second form from the same person joins the first. What the team
// decides (stage, owner, follow-up, value, hot, notes) lives in an opsLead
// document, written the first time someone changes that lead. The document id
// comes from the site and email, which is what ties the two together. Leads
// added by hand are opsLead documents with their own contact details.
import { createHash, randomUUID } from "node:crypto";
import { opsClient, logRun } from "./store";
import { loadSubmissions, type Submission, type SiteKey } from "./submissions";
import { testReason } from "./formtest";
import { HttpError } from "./agent";
import { REQUEST_PEOPLE, type RequestPerson } from "./requests";

export const LEAD_STAGES = ["new", "contacted", "call", "proposal", "won", "lost", "spam"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
const CLOSED: LeadStage[] = ["won", "lost", "spam"];

interface LeadEvent { _key: string; at: string; by: string; field: string; from?: string; to?: string }
interface LeadNote { _key: string; at: string; by: string; text: string }

/** What the team keeps on a lead. */
interface LeadDoc {
  _id: string;
  _type: "opsLead";
  site: SiteKey;
  stage?: LeadStage;
  owner?: RequestPerson;
  followUp?: string;
  /** Expected deal value in whole US dollars. */
  value?: number;
  hot?: boolean;
  notes?: LeadNote[];
  history?: LeadEvent[];
  /** Only on leads added by hand. */
  manual?: boolean;
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  wants?: string;
  createdAt?: string;
}

export interface Lead extends Omit<LeadDoc, "_type" | "stage"> {
  stage: LeadStage;
  createdAt: string;
  source: string;
  budget?: string;
  submissions: { id: string; at: string; form: string; message?: string; budget?: string; page?: string }[];
}

const cleanEmail = (e?: string) => (e ?? "").trim().toLowerCase();
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 20);
const leadId = (site: SiteKey, email: string) => `ops.lead.${site}-${hash(email)}`;
const isLeadId = (id: unknown): id is string => typeof id === "string" && /^ops\.lead\.[a-z0-9-]+$/.test(id);

/** Where a submission came from: the ad or campaign in its page URL, else the form's name. */
function sourceOf(s: Submission): string {
  try {
    const p = new URL(s.pageUrl ?? "").searchParams;
    if (p.get("gclid") || p.get("gbraid") || p.get("wbraid")) return "Google Ads";
    const utm = p.get("utm_source") || p.get("source");
    if (utm) return utm.slice(0, 60);
  } catch {}
  return s.formName;
}

export async function loadLeads(): Promise<Lead[]> {
  const [{ submissions, testRules }, docs] = await Promise.all([
    loadSubmissions(),
    opsClient().fetch<LeadDoc[]>(`*[_type == "opsLead" && _id in path("ops.**")][0...10000]`),
  ]);
  const groups = new Map<string, Submission[]>();
  for (const s of submissions) {
    if (testReason(s, testRules)) continue;
    const site = s.site ?? "synergy";
    const email = cleanEmail(s.email);
    const id = email ? leadId(site, email) : `ops.lead.${site}-${hash(s._id)}`;
    groups.set(id, [...(groups.get(id) ?? []), s]);
  }
  const byId = new Map(docs.map((d) => [d._id, d]));
  const out: Lead[] = [];
  for (const [id, subs] of groups) {
    subs.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    const last = <K extends keyof Submission>(k: K) => [...subs].reverse().find((s) => s[k])?.[k];
    const doc = byId.get(id);
    byId.delete(id);
    const { _type, ...kept } = doc ?? ({} as Partial<LeadDoc>);
    out.push({
      ...kept,
      _id: id,
      site: subs[0].site ?? "synergy",
      stage: doc?.stage ?? "new",
      name: last("name") ?? doc?.name,
      email: last("email") ?? doc?.email,
      phone: last("phone") ?? doc?.phone,
      budget: last("budget"),
      wants: last("message") ?? doc?.wants,
      source: doc?.source ?? sourceOf(subs[0]),
      createdAt: doc?.createdAt && doc.createdAt < subs[0].submittedAt ? doc.createdAt : subs[0].submittedAt,
      submissions: subs.map((s) => ({ id: s._id, at: s.submittedAt, form: s.formName, message: s.message, budget: s.budget, page: s.pageUrl })).reverse(),
    });
  }
  // What is left was added by hand. (A lead whose submissions were deleted or marked as tests goes with them.)
  for (const { _type, ...d } of byId.values()) if (d.manual) out.push({ ...d, stage: d.stage ?? "new", source: d.source ?? "Added by hand", createdAt: d.createdAt ?? "", submissions: [] });
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Checks the fields the team may set. `null` clears one. */
function readFields(body: Record<string, unknown>) {
  const f: { stage?: LeadStage; owner?: RequestPerson | null; followUp?: string | null; value?: number | null; hot?: boolean } = {};
  if ("stage" in body) {
    if (!(LEAD_STAGES as readonly unknown[]).includes(body.stage)) throw new HttpError(400, "Unknown stage");
    f.stage = body.stage as LeadStage;
  }
  if ("owner" in body) {
    if (body.owner && !(REQUEST_PEOPLE as readonly unknown[]).includes(body.owner)) throw new HttpError(400, "Unknown owner");
    f.owner = (body.owner as RequestPerson) || null;
  }
  if ("followUp" in body) {
    const d = String(body.followUp ?? "");
    if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)))) throw new HttpError(400, "followUp must be a date (YYYY-MM-DD)");
    f.followUp = d || null;
  }
  if ("value" in body) {
    const empty = body.value === null || body.value === "";
    const n = Number(body.value);
    if (!empty && (!Number.isFinite(n) || n < 0 || n > 100_000_000)) throw new HttpError(400, "Value must be an amount in dollars");
    f.value = empty ? null : Math.round(n);
  }
  if ("hot" in body) f.hot = body.hot === true;
  // Nobody chases a decided lead.
  if (f.stage && CLOSED.includes(f.stage)) f.followUp = null;
  return f;
}

/** Changes one or more leads ({ ids, ...fields, note? }) and returns their documents. */
export async function updateLeads(by: string, body: Record<string, unknown>): Promise<LeadDoc[]> {
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).filter(isLeadId))];
  if (!ids.length) throw new HttpError(400, "No leads selected");
  if (ids.length > 200) throw new HttpError(400, "Change at most 200 leads at a time");
  const fields = readFields(body);
  const note = text(body.note, 4000);
  if (!Object.keys(fields).length && !note) throw new HttpError(400, "Nothing to change");

  const c = opsClient();
  const existing = new Map((await c.fetch<LeadDoc[]>(`*[_id in $ids && _type == "opsLead"]`, { ids })).map((d) => [d._id, d]));
  if (ids.some((id) => !existing.has(id))) {
    // First change to a lead that so far is only form submissions: it must be a real one.
    const known = new Set((await loadLeads()).map((l) => l._id));
    if (ids.some((id) => !existing.has(id) && !known.has(id))) throw new HttpError(404, "No such lead");
  }
  const at = new Date().toISOString();
  const tx = c.transaction();
  for (const id of ids) {
    const old = existing.get(id);
    const set: Record<string, unknown> = { updatedAt: at };
    const unset: string[] = [];
    const events: LeadEvent[] = [];
    for (const [k, v] of Object.entries(fields)) {
      const before = (old as Record<string, unknown> | undefined)?.[k] ?? (k === "stage" ? "new" : k === "hot" ? false : undefined);
      if ((v ?? undefined) === before) continue;
      if (v === null) unset.push(k);
      else set[k] = v;
      events.push({ _key: randomUUID().slice(0, 12), at, by, field: k, ...(before !== undefined ? { from: String(before) } : {}), ...(v !== null ? { to: String(v) } : {}) });
    }
    tx.createIfNotExists({ _id: id, _type: "opsLead", site: id.startsWith("ops.lead.bolder-") ? "bolder" : "synergy" });
    tx.patch(id, (p) => {
      let q = p.set(set).setIfMissing({ history: [], notes: [] });
      if (unset.length) q = q.unset(unset);
      // One patch takes one insert, so notes go in their own patch below.
      return events.length ? q.append("history", events) : q;
    });
    if (note) tx.patch(id, (p) => p.append("notes", [{ _key: randomUUID().slice(0, 12), at, by, text: note }]));
  }
  await tx.commit();
  return c.fetch<LeadDoc[]>(`*[_id in $ids && _type == "opsLead"]`, { ids });
}

/** Adds a lead by hand: someone who called, wrote or was referred. */
export async function createLead(by: string, body: Record<string, unknown>): Promise<{ _id: string }> {
  const site: SiteKey = body.site === "bolder" ? "bolder" : "synergy";
  const name = text(body.name, 200);
  const email = text(body.email, 320);
  const phone = text(body.phone, 50);
  if (!name) throw new HttpError(400, "Add a name");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "That email doesn't look right");
  const fields = Object.fromEntries(Object.entries(readFields(body)).filter(([, v]) => v !== null));
  const _id = email ? leadId(site, cleanEmail(email)) : `ops.lead.${site}-${randomUUID().slice(0, 12)}`;
  if (email && (await loadLeads()).some((l) => l._id === _id)) throw new HttpError(409, `${email} is already a lead`);
  const at = new Date().toISOString();
  const doc = {
    _id, _type: "opsLead" as const, site, manual: true, name, email, phone, stage: "new" as LeadStage,
    source: text(body.source, 60) ?? "Added by hand", wants: text(body.wants, 5000), createdAt: at, notes: [],
    ...fields,
    history: [{ _key: randomUUID().slice(0, 12), at, by, field: "created" }],
  };
  await opsClient().createOrReplace(Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== undefined)) as typeof doc);
  await logRun({ job: "leads", ok: true, by, summary: `${by} added a lead by hand` });
  return { _id };
}
