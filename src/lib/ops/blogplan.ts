// Blog plan: the calendar of upcoming posts on the Plan tab.
// Each planned post is an opsBlogPlan doc (ops.blogplan.<id>) with a date, a
// source (Adaptify, Red Rover or internal) and a status. People add them from
// the calendar; outside syncs (Adaptify's API, the Red Rover sheet, the Slack
// routine) upsert them through the agent API by their own externalId, so a
// repeated sync updates the same post instead of adding a copy.

import { HttpError } from "./agent";
import { newId, opsClient } from "./store";

export const PLAN_SOURCES = ["adaptify", "redrover", "internal"] as const;
export const PLAN_STATUSES = ["planned", "writing", "review", "scheduled", "published"] as const;
export type PlanSource = (typeof PLAN_SOURCES)[number];
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export interface BlogPlan {
  _id: string;
  _type: "opsBlogPlan";
  site: "synergy" | "bolder";
  date: string;
  title: string;
  source: PlanSource;
  status: PlanStatus;
  keyword?: string;
  url?: string;
  notes?: string;
  externalId?: string;
  createdBy?: string;
  updatedBy?: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isIn = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

/** Plans from 3 months back onwards: the calendar never needs older ones. */
export async function loadBlogPlans(): Promise<BlogPlan[]> {
  const from = new Date(Date.now() - 92 * 864e5).toISOString().slice(0, 10);
  return opsClient().fetch<BlogPlan[]>(`*[_type == "opsBlogPlan" && _id in path("ops.**") && date >= $from] | order(date asc, _createdAt asc)`, { from });
}

/**
 * Creates or updates a planned post for an outside sync. With externalId the
 * id is fixed (ops.blogplan.<source>-<externalId>), so sending the same post
 * again updates it.
 */
export async function upsertBlogPlan(by: string, body: Record<string, unknown>): Promise<BlogPlan> {
  const title = String(body.title ?? "").trim().slice(0, 200);
  if (!title) throw new HttpError(400, "title is required");
  if (typeof body.date !== "string" || !DAY.test(body.date)) throw new HttpError(400, "date must be YYYY-MM-DD");
  if (body.site !== "synergy" && body.site !== "bolder") throw new HttpError(400, "site must be synergy or bolder");
  const source = isIn(PLAN_SOURCES, body.source) ? body.source : null;
  if (!source) throw new HttpError(400, `source must be one of ${PLAN_SOURCES.join(", ")}`);
  const status = body.status === undefined ? "planned" : isIn(PLAN_STATUSES, body.status) ? body.status : null;
  if (!status) throw new HttpError(400, `status must be one of ${PLAN_STATUSES.join(", ")}`);
  const ext = body.externalId === undefined ? "" : String(body.externalId).trim().replace(/[^\w-]/g, "-").slice(0, 80);
  const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined;
  if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, "url must be a full URL (https://…)");
  const fields = {
    site: body.site as BlogPlan["site"], date: body.date, title, source, status,
    ...(typeof body.keyword === "string" && body.keyword.trim() ? { keyword: body.keyword.trim().slice(0, 120) } : {}),
    ...(url ? { url } : {}),
    ...(typeof body.notes === "string" && body.notes.trim() ? { notes: body.notes.trim().slice(0, 4000) } : {}),
    ...(ext ? { externalId: ext } : {}),
  };
  const c = opsClient();
  if (!ext) return c.create({ _id: newId("opsBlogPlan"), _type: "opsBlogPlan", ...fields, createdBy: by });
  const _id = newId("opsBlogPlan", `${source}-${ext}`);
  await c.transaction().createIfNotExists({ _id, _type: "opsBlogPlan", ...fields, createdBy: by }).patch(_id, (p) => p.set({ ...fields, updatedBy: by })).commit();
  return (await c.getDocument<BlogPlan>(_id))!;
}
