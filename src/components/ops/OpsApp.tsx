// The Ops dashboard UI (mounted by src/pages/ops/index.astro). Pick a website
// (Synergy Labs or Bolder Apps) at the top of the sidebar; every tab -- Overview,
// Tasks (the request board), Plan, Weekly, Blogs, Content, Forms, Feedback, KPIs, Health, Bots -- then shows
// that site's data (forSite() below), all from the single /api/ops/data payload,
// writing through /api/ops/<action>.
import { Fragment, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent as ReactDragEvent, type ReactNode } from "react";
import { HBars, Legend, LineChart, Sparkline, StackedBars, compact, type Series } from "./charts";
import { testReason } from "../../lib/ops/formtest";

// ---- Types (mirrors src/lib/ops/store.ts; that file imports node modules) ----

type Owner = "Pavel" | "Andrew" | "Shawn" | "Bot";
interface Comment { _key: string; by: string; at: string; text: string }
interface Check { _key: string; name: string; group: string; ok: boolean; detail: string }
interface Health { checkedAt: string; checks: Check[] }
interface Feedback { _id: string; _type: "opsFeedback"; number: number; title: string; status: "open" | "doing" | "done"; assignee?: Owner; createdBy: string; createdAt: string; host: string; path: string; viewport: string; userAgent?: string; elementText?: string; screenshot?: string; comments?: Comment[] }
type Site = "synergy" | "bolder";
interface KeyResult { _id: string; _type: "opsKeyResult"; site?: Site; title: string; objective: string; metric?: string; baseline?: number; target?: number; current?: number; unit?: string; dueDate?: string; owner?: Owner; order?: number; code?: string; stretch?: number; andrewKr?: string; kind?: "metric" | "milestone" | "count"; cumulative?: boolean; targetDate?: string; comments?: Comment[] }
interface Task { _id: string; _type: "opsTask"; site?: Site; title: string; owner: Owner; keyResult?: string; status: "todo" | "doing" | "done" | "blocked"; startWeek: string; endWeek: string; recurring?: boolean; notes?: string; dueDate?: string; andrewKr?: string; comments?: Comment[] }
interface ScoreRow { week: string; gscClicks?: number; gscClicksSynergy?: number; gscClicksBolder?: number; newUsers?: number; ctaClicks?: number; formStartRateBolder?: number; mqlsBolder: number; mqlsSynergy: number; abWinners?: number; notes?: string; blogsBolder?: number; blogsSynergy?: number; mqlHubspot?: number; mqlHubspotBolder?: number; mqlHubspotSynergy?: number; sqlHubspot?: number; pulse?: string; pulseBy?: string; newUsersSynergy?: number; newUsersBolder?: number; ctaClicksSynergy?: number; ctaClicksBolder?: number; formStartRateSynergy?: number; sqlHubspotBolder?: number; sqlHubspotSynergy?: number; abWinnersBolder?: number; notesBolder?: string; pulseBolder?: string; pulseByBolder?: string }
interface ContentItem { _id: string; _type: "opsContent"; site?: Site; title: string; kind: "new" | "refresh" | "location" | "backlink"; keyword?: string; brief?: string; week: string; status: string; keyResult?: string; postId?: string; slug?: string; targetPath?: string; publishAt?: string; publishedAt?: string; approvedBy?: string; notes?: string; comments?: Comment[] }
interface BotRun { _id: string; job: string; startedAt: string; ok: boolean; summary: string; details?: string; costUsd?: number; by?: string; agent?: boolean }
interface ListRow { label: string; value: number; change?: number }
interface Kpi { _id: string; weekStart: string; weekEnd: string; metrics: Record<string, number>; lists?: Record<string, ListRow[]>; errors?: Record<string, string>; syncedAt: string }
interface MetricDef { label: string; better?: "up" | "down"; format?: "pct" | "dec" }
interface Data {
  user: string;
  keyResults: KeyResult[];
  tasks: Task[];
  content: ContentItem[];
  runs: BotRun[];
  kpis: Kpi[];
  metrics: Record<string, MetricDef>;
  sources: Record<string, boolean>;
  kpisBolder?: Kpi[];
  sourcesBolder?: Record<string, boolean>;
  health: Health | null;
  feedback: Feedback[];
  digestTo: string;
  inbox?: { newRefresh: number };
  scorecard: { rows: ScoreRow[]; derived: Record<string, { value: number; from?: string } | undefined> };
  requests?: OpsRequest[];
  blogPlans?: BlogPlan[];
}

// ---- Websites ------------------------------------------------------------------

/**
 * Each website's look. The dashboard's accent is the Tailwind theme colour
 * --color-primary-green / --color-secondary-green, so overriding those two on
 * the root re-colours the sidebar, buttons and active states in one place.
 */
const SITES: Record<Site, { name: string; short: string; host: string; url: string; primary: string; secondary: string; sidebar: string; accent: string; logo: string }> = {
  synergy: { name: "Synergy Labs", short: "Synergy", host: "synergylabs.co", url: "https://www.synergylabs.co", primary: "#0a332c", secondary: "#007244", sidebar: "#0a332c", accent: "#6ee7b7", logo: "/images/synergy-labs-logo.webp" },
  bolder: { name: "Bolder Apps", short: "Bolder", host: "bolderapps.com", url: "https://www.bolderapps.com", primary: "#e3261f", secondary: "#c11f19", sidebar: "#0b0b0b", accent: "#ff3b30", logo: "/images/bolder-wordmark-white.png" },
};
/** Which website's look the page is in: Bolder gets the black-and-red board, Synergy the green one. */
const SiteCtx = createContext<Site>("synergy");
const useBolder = () => useContext(SiteCtx) === "bolder";

/**
 * The payload as one website sees it. HubSpot is one account for both brands
 * (synced into Synergy's snapshots), so each site's "MQLs" / "SQLs" become its
 * own brand's numbers; the all-brand totals stay under hubspot.mql.all /
 * hubspot.sql.all for the side-by-side charts. Tasks and key results without a
 * site belong to both; content without one is Synergy's.
 */
function forSite(data: Data, site: Site): Data {
  const hubspotByWeek = new Map(data.kpis.map((k) => [k.weekStart, k]));
  const base = site === "bolder" ? data.kpisBolder ?? [] : data.kpis;
  const kpis = base.map((k) => {
    const hs = hubspotByWeek.get(k.weekStart)?.metrics ?? {};
    const m: Record<string, number> = { ...k.metrics };
    for (const [key, v] of Object.entries(hs)) if (key.startsWith("hubspot.")) m[key] = v;
    for (const stage of ["mql", "sql"]) {
      if (m[`hubspot.${stage}`] !== undefined) m[`hubspot.${stage}.all`] = m[`hubspot.${stage}`];
      if (m[`hubspot.${stage}.${site}`] !== undefined) m[`hubspot.${stage}`] = m[`hubspot.${stage}.${site}`];
      else delete m[`hubspot.${stage}`];
    }
    return { ...k, metrics: m };
  });
  // Bolder snapshots only exist for weeks Google has synced; add HubSpot-only weeks too.
  if (site === "bolder") {
    for (const k of data.kpis) if (!kpis.some((x) => x.weekStart === k.weekStart) && k.metrics?.[`hubspot.mql.${site}`] !== undefined) {
      const m: Record<string, number> = {};
      for (const [key, v] of Object.entries(k.metrics)) if (key.startsWith("hubspot.")) m[key] = v;
      m["hubspot.mql.all"] = m["hubspot.mql"]; m["hubspot.sql.all"] = m["hubspot.sql"];
      m["hubspot.mql"] = m["hubspot.mql.bolder"]; m["hubspot.sql"] = m["hubspot.sql.bolder"];
      kpis.push({ ...k, metrics: m, errors: {} });
    }
    kpis.sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  }
  const name = SITES[site].name;
  return {
    ...data,
    kpis,
    sources: site === "bolder" ? { ...(data.sourcesBolder ?? {}), hubspot: !!data.sources.hubspot, claude: !!data.sources.claude } : data.sources,
    metrics: {
      ...data.metrics,
      "hubspot.mql": { label: `MQLs · ${name}` },
      "hubspot.sql": { label: `SQLs · ${name}` },
      "hubspot.mql.all": { label: "MQLs · both brands" },
      "hubspot.sql.all": { label: "SQLs · both brands" },
      "hubspot.newContacts": { label: "New contacts · both brands" },
      "hubspot.newContactsOrganic": { label: "New contacts from organic · both brands" },
    },
    tasks: data.tasks.filter((t) => !t.site || t.site === site),
    keyResults: data.keyResults.filter((k) => !k.site || k.site === site),
    content: data.content.filter((c) => (c.site ?? "synergy") === site),
    feedback: data.feedback.filter((f) => (/bolderapps/.test(f.host) ? "bolder" : "synergy") === site),
    requests: (data.requests ?? []).filter((r) => r.site === site || r.site === "both"),
    blogPlans: (data.blogPlans ?? []).filter((p) => p.site === site),
  };
}

// ---- Helpers -------------------------------------------------------------------

async function api<T = any>(action: string, body?: object): Promise<T> {
  const res = await fetch(`/api/ops/${action}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) location.reload();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const DAY = 86_400_000;
const toDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => iso(new Date(toDate(s).getTime() + n * DAY));
const mondayOf = (d: Date | string) => {
  const x = typeof d === "string" ? toDate(d) : new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  return iso(new Date(x.getTime() - ((x.getUTCDay() + 6) % 7) * DAY));
};
const THIS_WEEK = mondayOf(new Date());
const weekLabel = (s: string) => toDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const weeksBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) out.push(w);
  return out;
};
const fmt = (v: number | undefined, def?: MetricDef) => {
  if (v === undefined || v === null || Number.isNaN(v)) return "–";
  if (def?.format === "pct") return `${(v * 100).toFixed(1)}%`;
  if (def?.format === "dec") return v.toFixed(1);
  return Math.round(v).toLocaleString();
};

// Chart + identity colours. Categorical slots (owners, series) and the one-hue
// ramp for ordered pipeline stages were run through the dataviz palette
// validator (CVD-safe adjacent pairs; ramp monotone with a visible light end).
const C = { blue: "#2a78d6", orange: "#eb6834", aqua: "#1baf7a", violet: "#7c5cc4", grey: "#c3c2b7", good: "#0ca30c", critical: "#d03b3b" };
const OWNER_COLOR: Record<Owner, string> = { Pavel: C.blue, Andrew: C.orange, Shawn: C.violet, Bot: C.aqua };
const STAGES = ["idea", "planned", "drafting", "review", "approved", "published"] as const;
const STAGE_COLOR: Record<string, string> = { idea: "#c6dcf7", planned: "#86b6ef", drafting: "#5598e7", review: "#2a78d6", approved: "#1c5cab", published: "#104281" };
const STATUS_STYLE: Record<string, string> = {
  idea: "bg-neutral-100 text-neutral-600",
  planned: "bg-sky-50 text-sky-800 ring-sky-200",
  drafting: "bg-amber-50 text-amber-800 ring-amber-200",
  review: "bg-orange-50 text-orange-800 ring-orange-200",
  approved: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  published: "bg-[#0a332c] text-white ring-[#0a332c]",
  rejected: "bg-red-50 text-red-700 ring-red-200",
  todo: "bg-neutral-100 text-neutral-600",
  doing: "bg-sky-50 text-sky-800 ring-sky-200",
  done: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  blocked: "bg-red-50 text-red-700 ring-red-200",
};
const KIND_LABEL = { new: "New post", refresh: "Refresh", location: "Location page", backlink: "Backlink" };

/** A key result's live value: its metric from the newest snapshot that has it, else the manual value. */
function krValue(kr: KeyResult, kpis: Kpi[], derived: Data["scorecard"]["derived"] = {}): { value?: number; from?: string } {
  if (kr.metric?.startsWith("derived.")) return derived[kr.metric] ?? { value: kr.current };
  if (kr.metric) {
    const snap = kpis.find((k) => k.metrics?.[kr.metric!] !== undefined);
    if (snap) return { value: snap.metrics[kr.metric], from: snap.weekStart };
  }
  return { value: kr.current };
}

/** Q4 2026, as in the OKR sheet. */
const Q4 = { start: "2026-10-01", end: "2026-12-31" };
const q4Elapsed = () => Math.min(1, Math.max(0, (Date.now() - Date.parse(`${Q4.start}T00:00:00Z`)) / (Date.parse(`${Q4.end}T23:59:59Z`) - Date.parse(`${Q4.start}T00:00:00Z`))));
const TODAY = iso(new Date());
const isLate = (t: Task) => t.status !== "done" && !!t.dueDate && t.dueDate < TODAY;

/**
 * A key result's value and status, the way the OKR sheet grades it:
 * milestones are Done when every linked task is done and Late after their
 * date; counts are linked tasks done; metrics compare against the target --
 * pro-rated by the quarter elapsed when they add up over the quarter.
 */
function krStatus(kr: KeyResult, data: Data): { value?: number; from?: string; status: "done" | "on track" | "behind" | "late" | "open" | "no data"; pct?: number } {
  const linked = data.tasks.filter((t) => t.keyResult === kr._id);
  if (kr.kind === "milestone") {
    const done = linked.length > 0 && linked.every((t) => t.status === "done");
    return { value: linked.filter((t) => t.status === "done").length, status: done ? "done" : kr.targetDate && kr.targetDate < TODAY ? "late" : "open", pct: linked.length ? linked.filter((t) => t.status === "done").length / linked.length : 0 };
  }
  const { value, from } = kr.kind === "count" ? { value: linked.filter((t) => t.status === "done").length, from: undefined } : krValue(kr, data.kpis, data.scorecard?.derived);
  if (value === undefined || kr.target === undefined) return { value, from, status: "no data" };
  const pct = Math.max(0, value / kr.target);
  if (value >= kr.target) return { value, from, status: "done", pct };
  const bar = kr.cumulative || kr.kind === "count" ? kr.target * q4Elapsed() : kr.target;
  return { value, from, status: value >= bar ? "on track" : "behind", pct };
}
const KR_TONE: Record<string, string> = { done: "bg-emerald-50 text-emerald-800", "on track": "bg-sky-50 text-sky-800", behind: "bg-amber-50 text-amber-900", late: "bg-red-50 text-red-800", open: "bg-neutral-100 text-neutral-700", "no data": "bg-neutral-50 text-neutral-400" };
const fmtKr = (kr: KeyResult, v?: number) => (v === undefined ? "–" : kr.unit === "%" ? `${(v * 100).toFixed(1)}%` : fmt(v));

// ---- Small UI pieces --------------------------------------------------------------

const Pill = ({ s, label }: { s: string; label?: string }) => <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium capitalize ring-1 ring-inset ring-black/5 ${STATUS_STYLE[s] ?? "bg-neutral-100"}`}>{label ?? s}</span>;
const Card = ({ title, sub, action, children, className = "" }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`min-w-0 rounded-xl border border-black/[0.07] bg-white p-5 ${className}`}>
    {(title || action) && (
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-sans text-[15px] font-semibold text-neutral-900">{title}</h2>
          {sub && <p className="mt-0.5 text-xs text-neutral-500">{sub}</p>}
        </div>
        {action}
      </div>
    )}
    {children}
  </section>
);
const Btn = ({ children, onClick, kind = "primary", disabled, type = "button" }: { children: ReactNode; onClick?: () => void; kind?: "primary" | "ghost" | "danger"; disabled?: boolean; type?: "button" | "submit" }) => (
  <button
    type={type}
    onClick={onClick}
    disabled={disabled}
    className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${
      kind === "primary" ? "bg-primary-green text-white hover:bg-secondary-green" : kind === "danger" ? "text-red-700 hover:bg-red-50" : "bg-white text-neutral-700 ring-1 ring-neutral-200 hover:bg-neutral-50"
    }`}
  >
    {children}
  </button>
);
const Empty = ({ children }: { children: ReactNode }) => <p className="py-4 text-sm text-neutral-500">{children}</p>;
const Dot = ({ color }: { color: string }) => <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />;

/** Not-connected placeholder used inside a chart card. */
const Waiting = ({ what }: { what: string }) => (
  <div className="flex h-[180px] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-neutral-200 bg-neutral-50/60 text-center">
    <p className="text-sm font-medium text-neutral-600">Waiting for {what}</p>
    <p className="max-w-xs text-xs text-neutral-500">Fills in on the next KPI sync once access is granted.</p>
  </div>
);

/** A KPI tile: latest value, change vs previous week, 12-week sparkline. */
function Stat({ label, metric, data, color = C.blue, source }: { label: string; metric: string; data: Data; color?: string; source: string }) {
  const def = data.metrics[metric];
  const snaps = [...data.kpis].slice(0, 12).reverse();
  const values = snaps.map((s) => s.metrics?.[metric]);
  const latestI = values.map((v, i) => (v === undefined ? -1 : i)).filter((i) => i >= 0).pop();
  const v = latestI === undefined ? undefined : values[latestI];
  const prev = latestI === undefined ? undefined : values[latestI - 1];
  const ch = v !== undefined && prev ? (v - prev) / prev : undefined;
  const good = ch !== undefined && (def?.better === "down" ? ch < 0 : ch > 0);
  return (
    <div className="min-w-0 rounded-xl border border-black/[0.07] bg-white p-4">
      <p className="truncate text-xs font-medium text-neutral-500">{label}</p>
      {v === undefined ? (
        <>
          <p className="mt-1.5 text-2xl font-semibold text-neutral-300">–</p>
          <p className="mt-2 text-[11px] text-neutral-400">{data.sources[source] ? "Waiting for first sync" : "Not connected yet"}</p>
        </>
      ) : (
        <>
          <div className="mt-1 flex items-baseline gap-2">
            <p className="text-2xl font-semibold text-neutral-900">{fmt(v, def)}</p>
            {ch !== undefined && Math.abs(ch) >= 0.005 && (
              <span className={`text-xs font-medium ${good ? "text-[#006300]" : "text-[#b42727]"}`}>{ch > 0 ? "▲" : "▼"} {Math.abs(ch * 100).toFixed(0)}%</span>
            )}
          </div>
          <div className="mt-1"><Sparkline values={values} color={color} /></div>
          <p className="text-[11px] text-neutral-400">week of {weekLabel(snaps[latestI!].weekStart)} · vs prior week</p>
        </>
      )}
    </div>
  );
}

/** Content items per week, stacked by pipeline stage. */
function PipelineChart({ data, weeks }: { data: Data; weeks: string[] }) {
  const series: Series[] = STAGES.map((s) => ({ key: s, label: s[0].toUpperCase() + s.slice(1), color: STAGE_COLOR[s], values: weeks.map((w) => data.content.filter((c) => c.status === s && mondayOf(c.week) === w).length) }));
  return (
    <>
      <Legend items={series} />
      <StackedBars x={weeks.map(weekLabel)} series={series} height={170} highlight={weeks.indexOf(THIS_WEEK)} format={(v) => String(Math.round(v))} />
    </>
  );
}

/** Open tasks per week, stacked by owner (recurring tasks count every week). */
function WorkloadChart({ data, weeks }: { data: Data; weeks: string[] }) {
  const series: Series[] = (["Pavel", "Andrew", "Shawn", "Bot"] as Owner[]).map((o) => ({
    key: o,
    label: o,
    color: OWNER_COLOR[o],
    values: weeks.map((w) => data.tasks.filter((t) => t.owner === o && t.status !== "done" && mondayOf(t.startWeek) <= w && mondayOf(t.endWeek) >= w).length),
  }));
  return (
    <>
      <Legend items={series} />
      <StackedBars x={weeks.map(weekLabel)} series={series} height={170} highlight={weeks.indexOf(THIS_WEEK)} format={(v) => String(Math.round(v))} />
    </>
  );
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 p-4 sm:p-10" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`w-full ${wide ? "max-w-5xl" : "max-w-xl"} rounded-2xl bg-white p-6 shadow-xl`}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <h3 className="text-2xl">{title}</h3>
          <button onClick={onClose} className="text-2xl leading-none text-neutral-400 hover:text-neutral-700" aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

type FieldDef = { k: string; label: string; type?: "text" | "textarea" | "number" | "date" | "week" | "datetime" | "select" | "checkbox"; options?: [string, string][] };

/** Every Monday from 8 weeks ago to the end of next year, plus `current` if it is outside that. */
function weekOptions(current?: string): [string, string][] {
  const weeks = weeksBetween(addDays(THIS_WEEK, -56), `${new Date().getFullYear() + 1}-12-31`);
  if (current && !weeks.includes(mondayOf(current))) weeks.unshift(mondayOf(current));
  const fmtDay = (s: string) => toDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return weeks.map((w) => [w, `${fmtDay(w)} – ${fmtDay(addDays(w, 6))}${w.slice(0, 4) !== String(new Date().getFullYear()) ? `, ${w.slice(0, 4)}` : ""}${w === THIS_WEEK ? "  (this week)" : ""}`]);
}

function Form({ fields, value, onChange }: { fields: FieldDef[]; value: Record<string, any>; onChange: (v: Record<string, any>) => void }) {
  const set = (k: string, v: any) => {
    const next = { ...value, [k]: v };
    // Keep a task's range valid: moving one end past the other moves both.
    if (k === "startWeek" && next.endWeek && v > next.endWeek) next.endWeek = v;
    if (k === "endWeek" && next.startWeek && v < next.startWeek) next.startWeek = v;
    onChange(next);
  };
  const cls = "w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm";
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((f) => (
        <label key={f.k} className={`block text-sm ${f.type === "textarea" || f.k === "title" ? "sm:col-span-2" : ""}`}>
          <span className="mb-1 block text-neutral-600">{f.label}</span>
          {f.type === "week" ? (
            <select className={cls} value={value[f.k] ? mondayOf(value[f.k]) : ""} onChange={(e) => set(f.k, e.target.value)}>
              {!value[f.k] && <option value="">Choose a week…</option>}
              {weekOptions(value[f.k]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          ) : f.type === "textarea" ? (
            <textarea rows={3} className={cls} value={value[f.k] ?? ""} onChange={(e) => set(f.k, e.target.value)} />
          ) : f.type === "select" ? (
            <select className={cls} value={value[f.k] ?? ""} onChange={(e) => set(f.k, e.target.value)}>
              {f.options!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          ) : f.type === "checkbox" ? (
            <input type="checkbox" checked={Boolean(value[f.k])} onChange={(e) => set(f.k, e.target.checked)} />
          ) : (
            <input
              className={cls}
              type={f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "datetime" ? "datetime-local" : "text"}
              value={f.type === "datetime" && value[f.k] ? toLocalInput(value[f.k]) : value[f.k] ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                set(f.k, f.type === "number" ? (v === "" ? "" : Number(v)) : f.type === "datetime" && v ? new Date(v).toISOString() : v);
              }}
            />
          )}
        </label>
      ))}
    </div>
  );
}
const toLocalInput = (isoStr: string) => {
  const d = new Date(isoStr);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

// ---- Comments ---------------------------------------------------------------------

function Comments({ doc, onSaved }: { doc: { _id?: string; comments?: Comment[] }; onSaved: () => void }) {
  const [list, setList] = useState<Comment[]>(doc.comments ?? []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (!doc._id) return null;
  const post = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const updated = await api("comment", { _id: doc._id, text });
      setList(updated.comments ?? []);
      setText("");
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-6 border-t border-neutral-100 pt-4">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-500">Discussion</p>
      <ul className="mb-3 space-y-2">
        {list.map((c) => (
          <li key={c._key} className="rounded-lg bg-neutral-50 px-3 py-2 text-sm">
            <p className="text-xs text-neutral-500"><b className="text-neutral-700">{c.by}</b> · {new Date(c.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
            <p className="whitespace-pre-wrap">{c.text}</p>
          </li>
        ))}
        {!list.length && <li className="text-sm text-neutral-400">No comments yet.</li>}
      </ul>
      <div className="flex gap-2">
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && post()} placeholder="Write a comment… (⌘↵ to send)" className="flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <Btn onClick={post} disabled={busy || !text.trim()}>Send</Btn>
      </div>
    </div>
  );
}

// ---- Editors ------------------------------------------------------------------------

const ownerOptions: [string, string][] = [["Pavel", "Pavel"], ["Andrew", "Andrew"], ["Shawn", "Shawn"], ["Bot", "Bot (automated)"]];

function krOptions(krs: KeyResult[]): [string, string][] {
  return [["", "— none —"], ...krs.map((k) => [k._id, k.title] as [string, string])];
}

function Editor({ doc, data, onClose, onSaved }: { doc: Record<string, any>; data: Data; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(doc);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fields: FieldDef[] =
    doc._type === "opsTask"
      ? [
          { k: "title", label: "Task" },
          { k: "owner", label: "Owner", type: "select", options: ownerOptions },
          { k: "status", label: "Status", type: "select", options: ["todo", "doing", "done", "blocked"].map((s) => [s, s]) },
          { k: "startWeek", label: "From week", type: "week" },
          { k: "endWeek", label: "To week", type: "week" },
          { k: "keyResult", label: "Drives key result", type: "select", options: krOptions(data.keyResults) },
          { k: "dueDate", label: "Due (late after this date)", type: "date" },
          { k: "andrewKr", label: "Andrew's KR (e.g. O5 KR2)" },
          { k: "site", label: "Website", type: "select", options: [["", "Both websites"], ["synergy", "Synergy Labs"], ["bolder", "Bolder Apps"]] },
          { k: "recurring", label: "Repeats every week", type: "checkbox" },
          { k: "notes", label: "Notes", type: "textarea" },
        ]
      : doc._type === "opsKeyResult"
        ? [
            { k: "code", label: "Number (e.g. 1.1, K2)" },
            { k: "title", label: "Key result" },
            { k: "objective", label: "Objective" },
            { k: "andrewKr", label: "Andrew's KR (e.g. O5 KR2)" },
            { k: "site", label: "Website", type: "select", options: [["", "Both websites"], ["synergy", "Synergy Labs"], ["bolder", "Bolder Apps"]] },
            { k: "kind", label: "Graded as", type: "select", options: [["metric", "A number vs target"], ["milestone", "Milestone: done when all linked tasks are done"], ["count", "Count of linked tasks done"]] },
            ...(v.kind === "milestone"
              ? [{ k: "targetDate", label: "Target date", type: "date" } as FieldDef]
              : [
                  ...(v.kind === "count" ? [] : [{ k: "metric", label: "Tracked automatically by", type: "select", options: [["", "— manual value —"], ...Object.entries(data.metrics).map(([k, m]) => [k, m.label] as [string, string])] } as FieldDef, { k: "cumulative", label: "Adds up over the quarter (judge against pro-rated target)", type: "checkbox" } as FieldDef]),
                  { k: "baseline", label: "Q3 / baseline", type: "number" } as FieldDef,
                  { k: "target", label: "Target", type: "number" } as FieldDef,
                  { k: "stretch", label: "Stretch", type: "number" } as FieldDef,
                  ...(v.kind === "count" || v.metric ? [] : [{ k: "current", label: "Current (manual)", type: "number" } as FieldDef]),
                  { k: "unit", label: "Unit (% for rates stored as 0.02)" } as FieldDef,
                ]),
            { k: "owner", label: "Owner", type: "select", options: ownerOptions },
            { k: "order", label: "Order", type: "number" },
          ]
        : [
            { k: "title", label: "Title / topic" },
            { k: "kind", label: "Type", type: "select", options: Object.entries(KIND_LABEL) },
            { k: "site", label: "Website", type: "select", options: [["synergy", "Synergy Labs"], ["bolder", "Bolder Apps"]] },
            { k: "week", label: "Planned week", type: "week" },
            { k: "keyword", label: "Target keyword" },
            { k: "status", label: "Status", type: "select", options: ["idea", "planned", "drafting", "review", "approved", "published", "rejected"].map((s) => [s, s]) },
            { k: "keyResult", label: "Drives key result", type: "select", options: krOptions(data.keyResults) },
            ...(v.kind === "refresh" ? [{ k: "targetPath", label: "Existing post path (/blog/...)" } as FieldDef] : []),
            { k: "brief", label: "Brief for the writer (angle, audience, must-cover points)", type: "textarea" },
            { k: "notes", label: "Notes", type: "textarea" },
          ];

  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      await api("save", v);
      onSaved();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm("Delete this?")) return;
    await api("delete", { _id: doc._id });
    onSaved();
    onClose();
  };
  return (
    <Modal title={doc._id ? "Edit" : "New"} onClose={onClose}>
      <Form fields={fields} value={v} onChange={setV} />
      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}
      <div className="mt-5 flex justify-between">
        {doc._id ? <Btn kind="danger" onClick={remove}>Delete</Btn> : <span />}
        <div className="flex gap-2">
          <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
          <Btn onClick={save} disabled={busy || !v.title}>{busy ? "Saving…" : "Save"}</Btn>
        </div>
      </div>
      <Comments doc={doc} onSaved={onSaved} />
    </Modal>
  );
}

// ---- Content review ------------------------------------------------------------------

function ContentPanel({ item, data, onClose, onSaved }: { item: ContentItem; data: Data; onClose: () => void; onSaved: () => void }) {
  const [post, setPost] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [publishAt, setPublishAt] = useState(item.publishAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString());
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (item.postId) api(`post?id=${encodeURIComponent(item.postId)}`).then(setPost).catch(() => {});
  }, [item.postId, item.status]);

  const act = async (action: string, body: object = {}) => {
    setBusy(action);
    setErr("");
    try {
      await api(action, { _id: item._id, ...body });
      onSaved();
      if (action !== "draft") onClose();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  };

  if (editing) return <Editor doc={item} data={data} onClose={() => setEditing(false)} onSaved={onSaved} />;
  const canDraft = (item.kind === "new" || item.kind === "refresh") && ["idea", "planned", "rejected", "review"].includes(item.status);

  return (
    <Modal title={item.title} onClose={onClose} wide>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
        <Pill s={item.status} />
        <span>{KIND_LABEL[item.kind]}</span>
        <span>· week of {weekLabel(item.week)}</span>
        {item.keyword && <span>· keyword “{item.keyword}”</span>}
        {item.publishAt && item.status === "approved" && <span>· publishes {new Date(item.publishAt).toLocaleString()}</span>}
        {item.approvedBy && <span>· approved by {item.approvedBy}</span>}
      </div>
      {item.brief && <p className="mb-4 whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-sm">{item.brief}</p>}

      <div className="mb-4 flex flex-wrap gap-2">
        <Btn kind="ghost" onClick={() => setEditing(true)}>Edit details</Btn>
        {canDraft && (
          <Btn onClick={() => act("draft")} disabled={!!busy || !data.sources.claude}>
            {busy === "draft" ? "Writing… (1–3 min)" : item.postId ? "Rewrite draft with AI" : "Write draft with AI"}
          </Btn>
        )}
        {item.postId && item.status !== "published" && (
          <a className="rounded-lg px-3 py-1.5 text-sm font-medium text-neutral-700 ring-1 ring-neutral-300 hover:bg-neutral-50" href={`/studio/intent/edit/id=${encodeURIComponent(item.postId)};type=blogPost`} target="_blank" rel="noreferrer">
            Edit in Studio ↗
          </a>
        )}
        {item.status === "published" && item.slug && (
          <a className="rounded-lg px-3 py-1.5 text-sm font-medium text-neutral-700 ring-1 ring-neutral-300 hover:bg-neutral-50" href={`/blog/${item.slug}`} target="_blank" rel="noreferrer">View live ↗</a>
        )}
      </div>
      {!data.sources.claude && canDraft && <p className="mb-3 text-sm text-amber-800">AI drafting needs ANTHROPIC_API_KEY on this deployment.</p>}

      {(item.status === "review" || item.status === "approved") && item.postId && (
        <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl bg-orange-50 p-4">
          <label className="text-sm">
            <span className="mb-1 block text-neutral-700">Publish at (your time)</span>
            <input type="datetime-local" className="rounded-lg border border-neutral-300 px-3 py-1.5" value={toLocalInput(publishAt)} onChange={(e) => e.target.value && setPublishAt(new Date(e.target.value).toISOString())} />
          </label>
          <Btn onClick={() => act("approve", { publishAt })} disabled={!!busy}>{item.status === "approved" ? "Reschedule" : "Approve & schedule"}</Btn>
          <Btn kind="ghost" onClick={() => confirm("Publish this post to the live site now?") && act("publish")} disabled={!!busy}>{busy === "publish" ? "Publishing…" : "Publish now"}</Btn>
          <Btn kind="danger" onClick={() => act("reject", { notes: prompt("What should change? (saved to notes)") ?? item.notes })} disabled={!!busy}>Send back</Btn>
        </div>
      )}
      {(item.status === "idea" || item.status === "rejected") && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-sky-50 p-4 text-sm">
          <span className="flex-1">Topic idea{item.notes ? ` — ${item.notes}` : ""}. Approve it and the bot drafts it when its week starts.</span>
          <Btn onClick={() => act("save", { _type: "opsContent", status: "planned" })} disabled={!!busy}>Approve topic</Btn>
          {item.status === "idea" && <Btn kind="danger" onClick={() => act("save", { _type: "opsContent", status: "rejected" })} disabled={!!busy}>Reject</Btn>}
        </div>
      )}
      {err && <p className="mb-3 text-sm text-red-700">{err}</p>}

      {post ? (
        <article className="ops-article rounded-xl border border-neutral-200 p-6">
          <p className="text-xs text-neutral-500">/blog/{post.slug} · {post.readingMinutes} min · {post.author}</p>
          <h1 className="mt-2 text-3xl">{post.title}</h1>
          {post.previewText && <p className="mt-2 text-neutral-600">{post.previewText}</p>}
          <div className="prose-ops mt-6" dangerouslySetInnerHTML={{ __html: post.articleHtml ?? "" }} />
        </article>
      ) : item.postId ? (
        <Empty>Loading draft…</Empty>
      ) : (
        <Empty>No draft yet.</Empty>
      )}
      <Comments doc={item} onSaved={onSaved} />
    </Modal>
  );
}

// ---- Tabs ------------------------------------------------------------------------------

function Overview({ data, open, sync, site }: { data: Data; open: (d: any) => void; sync: () => void; site: Site }) {
  const week = data.tasks.filter((t) => t.startWeek <= THIS_WEEK && t.endWeek >= THIS_WEEK && t.status !== "done");
  const review = data.content.filter((c) => c.status === "review");
  const upcoming = data.content.filter((c) => c.status === "approved").sort((a, b) => (a.publishAt ?? "").localeCompare(b.publishAt ?? ""));
  const latest = data.kpis[0];
  const missing = Object.entries(latest?.errors ?? {});

  const leadsKr = data.keyResults.find((k) => k.metric?.startsWith("hubspot.") && k.target !== undefined);
  const trend = [...data.kpis].slice(0, 12).reverse();
  const around = weeksBetween(addDays(THIS_WEEK, -21), addDays(THIS_WEEK, 56));
  const doneCount = data.tasks.filter((t) => t.status === "done").length;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="grid grid-cols-2 gap-4 lg:col-span-3 xl:grid-cols-4">
        <Stat label={`MQLs · ${SITES[site].short} (HubSpot)`} metric="hubspot.mql" source="hubspot" data={data} color={C.blue} />
        <Stat label="Organic users" metric="ga4.organicUsers" source="ga4" data={data} color={C.blue} />
        <Stat label="Search clicks" metric="gsc.clicks" source="gsc" data={data} color={C.blue} />
        <Stat label="Avg. search position" metric="gsc.position" source="gsc" data={data} color={C.blue} />
      </div>

      <Card title={`Form submissions per week · ${SITES[site].host}`} sub="Real form submissions this quarter (Forms tab, tests excluded)" className="lg:col-span-3">
        <StackedBars
          x={data.scorecard.rows.map((r) => weekLabel(r.week))}
          series={[{ key: site, label: SITES[site].host, color: C.blue, values: data.scorecard.rows.map((r) => (r.week > THIS_WEEK ? undefined : site === "bolder" ? r.mqlsBolder : r.week < "2026-10-12" ? undefined : r.mqlsSynergy)) }]}
          highlight={data.scorecard.rows.findIndex((r) => r.week === THIS_WEEK)}
        />
        {site === "synergy" && <p className="mt-2 text-xs text-neutral-500">Counted from the Oct 12 launch (Synergy was on Webflow before).</p>}
      </Card>

      <Card title="MQLs by brand (HubSpot)" sub="Both brands side by side: contacts that became MQL that week, by the website they first arrived on" className="lg:col-span-2">
        {!trend.some((k) => k.metrics?.["hubspot.mql.all"] !== undefined) ? (
          <Waiting what="HubSpot access" />
        ) : (
          <>
            <StackedBars
              x={trend.map((k) => weekLabel(k.weekStart))}
              series={[
                { key: "b", label: "Bolder Apps", color: C.blue, values: trend.map((k) => k.metrics?.["hubspot.mql.bolder"]) },
                { key: "s", label: "Synergy Labs", color: C.orange, values: trend.map((k) => k.metrics?.["hubspot.mql.synergy"]) },
                { key: "o", label: "Other / unknown", color: C.grey, values: trend.map((k) => k.metrics?.["hubspot.mql.all"] === undefined ? undefined : Math.max(0, k.metrics["hubspot.mql.all"] - (k.metrics["hubspot.mql.bolder"] ?? 0) - (k.metrics["hubspot.mql.synergy"] ?? 0))) },
              ]}
              format={(v) => String(Math.round(v))}
            />
            <div className="mt-2"><Legend items={[{ label: "Bolder Apps", color: C.blue }, { label: "Synergy Labs", color: C.orange }, { label: "Other / unknown", color: C.grey }]} /></div>
          </>
        )}
      </Card>
      <Card title="MQL split, year to date" sub="Share of HubSpot MQLs by brand, weeks synced so far">
        {(() => {
          const sum = (key: string) => data.kpis.filter((k) => k.weekStart >= `${THIS_WEEK.slice(0, 4)}-01-01`).reduce((s, k) => s + (k.metrics?.[key] ?? 0), 0);
          const total = sum("hubspot.mql.all");
          if (!total) return <Waiting what="HubSpot access" />;
          const rows = [{ label: "Bolder Apps", value: sum("hubspot.mql.bolder") }, { label: "Synergy Labs", value: sum("hubspot.mql.synergy") }];
          rows.push({ label: "Other / unknown", value: Math.max(0, total - rows[0].value - rows[1].value) });
          return (
            <>
              <p className="mb-3 text-sm text-neutral-600"><b>{fmt(total)}</b> MQLs · <b>{fmt(sum("hubspot.sql.all"))}</b> SQLs, both brands</p>
              <HBars rows={rows.map((r) => ({ label: `${r.label} · ${Math.round((r.value / total) * 100)}%`, value: r.value }))} color={C.blue} />
            </>
          );
        })()}
      </Card>

      <Card title={`MQLs and SQLs per week · ${SITES[site].name} (HubSpot)`} sub={leadsKr ? `Dashed line: key result target (${leadsKr.title})` : "Contacts that reached each lifecycle stage that week"} className="lg:col-span-3">
        {!trend.some((k) => k.metrics?.["hubspot.mql"] !== undefined) ? (
          <Waiting what="HubSpot access" />
        ) : (
          <>
            <Legend items={[{ label: "MQLs", color: C.blue }, { label: "SQLs", color: C.orange }]} />
            <LineChart
              x={trend.map((k) => weekLabel(k.weekStart))}
              series={[
                { key: "mql", label: "MQLs", color: C.blue, values: trend.map((k) => k.metrics?.["hubspot.mql"]) },
                { key: "sql", label: "SQLs", color: C.orange, values: trend.map((k) => k.metrics?.["hubspot.sql"]) },
              ]}
              target={leadsKr && (leadsKr.metric === "hubspot.mql" || leadsKr.metric === "hubspot.sql") ? { value: leadsKr.target!, label: `Target ${fmt(leadsKr.target)}` } : undefined}
              height={220}
            />
          </>
        )}
      </Card>

      <Card
        title="Q4 2026 key results"
        sub={`Q4 elapsed ${(q4Elapsed() * 100).toFixed(1)}% · numbers update from Forms, GA4 and Search Console; milestones from the Plan tab`}
        className="lg:col-span-3"
        action={<Btn kind="ghost" onClick={() => open({ _type: "opsKeyResult", kind: "metric", objective: data.keyResults[0]?.objective ?? "", owner: "Pavel" })}>+ Add</Btn>}
      >
        {data.keyResults.length === 0 && <Empty>No key results yet.</Empty>}
        <div className="-mx-5 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500">
              <tr><th className="py-2 pl-5 pr-2 text-left font-medium">#</th><th className="py-2 pr-3 text-left font-medium">Key result</th><th className="px-2 py-2 text-right font-medium">Q3</th><th className="px-2 py-2 text-right font-medium">Target</th><th className="px-2 py-2 text-right font-medium">Stretch</th><th className="px-2 py-2 text-right font-medium">Q4 so far</th><th className="px-2 py-2 text-left font-medium">Status</th><th className="py-2 pl-2 pr-5 text-left font-medium">Andrew's KR</th></tr>
            </thead>
            {[...new Set(data.keyResults.map((k) => k.objective))].map((obj) => (
              <tbody key={obj} className="divide-y divide-neutral-100">
                <tr><td colSpan={8} className="pb-1 pl-5 pt-4 text-xs font-semibold uppercase tracking-wider text-neutral-500">{obj}</td></tr>
                {data.keyResults.filter((k) => k.objective === obj).map((kr) => {
                  const st = krStatus(kr, data);
                  const linked = data.tasks.filter((t) => t.keyResult === kr._id);
                  return (
                    <tr key={kr._id} onClick={() => open(kr)} className="cursor-pointer hover:bg-neutral-50">
                      <td className="py-2.5 pl-5 pr-2 align-top tabular-nums text-neutral-500">{kr.code}</td>
                      <td className="py-2.5 pr-3 align-top">
                        <p className="font-medium leading-snug">{kr.title}</p>
                        <p className="mt-0.5 text-[11px] text-neutral-500">
                          {kr.kind === "milestone" ? `${st.value}/${linked.length} linked tasks done` : kr.kind === "count" ? `linked tasks done` : kr.metric ? (st.from ? `auto, week of ${weekLabel(st.from)}` : kr.metric.startsWith("derived.forms") || kr.metric === "derived.abWinnersQtd" ? "auto" : "auto, waiting for data") : "manual"}
                        </p>
                      </td>
                      <td className="px-2 py-2.5 text-right align-top tabular-nums text-neutral-500">{kr.kind === "milestone" ? "—" : fmtKr(kr, kr.baseline)}</td>
                      <td className="px-2 py-2.5 text-right align-top tabular-nums">{kr.kind === "milestone" ? (kr.targetDate ? new Date(`${kr.targetDate}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "—") : fmtKr(kr, kr.target)}</td>
                      <td className="px-2 py-2.5 text-right align-top tabular-nums text-neutral-500">{kr.stretch !== undefined ? fmtKr(kr, kr.stretch) : ""}</td>
                      <td className="px-2 py-2.5 text-right align-top font-semibold tabular-nums">{kr.kind === "milestone" ? "" : fmtKr(kr, st.value)}</td>
                      <td className="px-2 py-2.5 align-top"><span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium capitalize ${KR_TONE[st.status]}`}>{st.status}</span></td>
                      <td className="py-2.5 pl-2 pr-5 align-top text-xs text-neutral-500">{kr.andrewKr}</td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      </Card>

      <Card title={`This week · ${weekLabel(THIS_WEEK)}`} sub={`${week.length} open · ${doneCount} of ${data.tasks.length} tasks done overall`} className="lg:col-span-2" action={<Btn kind="ghost" onClick={() => open({ _type: "opsTask", owner: "Pavel", status: "todo", startWeek: THIS_WEEK, endWeek: THIS_WEEK })}>+ Task</Btn>}>
        {week.length === 0 && <Empty>Nothing open this week.</Empty>}
        <div className={`grid gap-x-6 gap-y-3 ${new Set(week.map((t) => t.owner)).size > 1 ? "md:grid-cols-2" : ""}`}>
          {(["Pavel", "Andrew", "Shawn", "Bot"] as Owner[]).map((o) => {
            const mine = week.filter((t) => t.owner === o);
            if (!mine.length) return null;
            return (
              <div key={o}>
                <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-neutral-500"><Dot color={OWNER_COLOR[o]} />{o} · {mine.length}</p>
                <ul className="divide-y divide-neutral-100">
                  {mine.map((t) => (
                    <li key={t._id} className="flex items-center justify-between gap-3 py-2">
                      <button className="text-left text-sm hover:underline" onClick={() => open(t)}>{t.title}{!!t.comments?.length && <span className="ml-1.5 text-xs text-neutral-500">💬 {t.comments.length}</span>}</button>
                      <Pill s={t.status} />
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </Card>

      <div className="space-y-4 lg:row-span-2">
        <Card title={`Needs review (${review.length})`}>
          {review.length === 0 ? <Empty>Nothing waiting.</Empty> : (
            <ul className="space-y-2">{review.map((c) => <li key={c._id}><button className="text-left text-sm font-medium hover:underline" onClick={() => open(c)}>{c.title}</button></li>)}</ul>
          )}
        </Card>
        <Card title="Scheduled">
          {upcoming.length === 0 ? <Empty>Nothing scheduled.</Empty> : (
            <ul className="space-y-2 text-sm">{upcoming.map((c) => <li key={c._id}><button className="text-left hover:underline" onClick={() => open(c)}>{c.title}</button><span className="block text-xs text-neutral-500">{c.publishAt && new Date(c.publishAt).toLocaleString()}</span></li>)}</ul>
          )}
        </Card>
        <HealthSummary data={data} />
        <Card title="Data sources" action={<Btn kind="ghost" onClick={sync}>Sync now</Btn>}>
          <ul className="space-y-1.5 text-sm">
            {[["ga4", "Google Analytics 4"], ["gsc", "Search Console"], ["hubspot", "HubSpot"], ["claude", "Claude (AI drafts)"], ["email", "Email digest"]].map(([k, l]) => {
              const state = data.sources[k] ? (latest?.errors?.[k] ? "error" : "connected") : "not connected";
              return (
                <li key={k} className="flex items-center justify-between gap-2">
                  <span>{l}</span>
                  <span className={`flex items-center gap-1.5 text-xs font-medium ${state === "connected" ? "text-[#006300]" : state === "error" ? "text-[#b42727]" : "text-neutral-500"}`}>
                    {state === "connected" ? "✓" : state === "error" ? "✕" : "○"} {state}
                  </span>
                </li>
              );
            })}
          </ul>
          {missing.length > 0 && <details className="mt-2 text-xs text-neutral-500"><summary>Details</summary>{missing.map(([k, e]) => <p key={k}>{k}: {e}</p>)}</details>}
          {latest && <p className="mt-2 text-xs text-neutral-500">Last sync {new Date(latest.syncedAt).toLocaleString()}</p>}
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:col-span-2">
        <Card title="Content pipeline" sub="Items per planned week, by stage"><PipelineChart data={data} weeks={around} /></Card>
        <Card title="Workload" sub="Open tasks per week, by owner"><WorkloadChart data={data} weeks={around} /></Card>
      </div>

      <Card title="Recent activity" sub="Bots, people and outside agents (e.g. Andrew’s Claude)" className="lg:col-span-3"><RunList runs={data.runs.slice(0, 8)} /></Card>
    </div>
  );
}

function HealthSummary({ data }: { data: Data }) {
  const failing = data.health?.checks.filter((c) => !c.ok) ?? [];
  return (
    <Card title="Site health" action={<a href="#Health" onClick={() => window.dispatchEvent(new HashChangeEvent("hashchange"))} className="text-sm text-primary-green hover:underline">Details</a>}>
      {!data.health ? (
        <Empty>Not checked yet.</Empty>
      ) : failing.length ? (
        <ul className="space-y-1 text-sm">{failing.map((c) => <li key={c._key} className="text-red-800">✕ {c.group} · {c.name}</li>)}</ul>
      ) : (
        <p className="text-sm text-emerald-700">✓ All {data.health.checks.length} checks pass</p>
      )}
      {data.health && <p className="mt-2 text-xs text-neutral-500">Checked {new Date(data.health.checkedAt).toLocaleString()}</p>}
    </Card>
  );
}

/** One square per recent health run (from the activity log), oldest first. */
function HealthHistory({ runs }: { runs: BotRun[] }) {
  const list = runs.filter((r) => r.job === "health").slice(0, 30).reverse();
  if (!list.length) return null;
  const bad = list.filter((r) => !r.ok).length;
  return (
    <div className="mb-5 rounded-lg bg-neutral-50 p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-neutral-600">
        <span className="font-medium">Last {list.length} runs</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: C.good }} />✓ all pass</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: C.critical }} />✕ something failed ({bad})</span>
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        {list.map((r) => (
          <span
            key={r._id}
            title={`${new Date(r.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · ${r.summary}`}
            className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-bold text-white"
            style={{ background: r.ok ? C.good : C.critical }}
          >
            {r.ok ? "" : "✕"}
          </span>
        ))}
      </div>
    </div>
  );
}

function HealthTab({ data, reload, setToast }: { data: Data; reload: () => void; setToast: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setToast("Running health checks (about 20 seconds)…");
    try {
      await api("health", {});
      setToast("Health checks done");
      reload();
    } catch (e: any) {
      setToast(`Health check failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };
  const groups = [...new Set(data.health?.checks.map((c) => c.group) ?? [])];
  return (
    <Card title="Site health" action={<Btn onClick={run} disabled={busy}>{busy ? "Checking…" : "Run checks now"}</Btn>}>
      <p className="mb-4 text-sm text-neutral-600">
        Runs daily at 07:00 UTC against the live site. When a check starts failing, everyone on the digest list gets an email.
        {data.health && <> Last run {new Date(data.health.checkedAt).toLocaleString()}.</>}
      </p>
      {!data.health && <Empty>Not checked yet — click “Run checks now”.</Empty>}
      <HealthHistory runs={data.runs} />
      <div className="grid gap-5 md:grid-cols-2">
        {groups.map((g) => (
          <div key={g}>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-neutral-500">{g}</p>
            <ul className="divide-y divide-neutral-100">
              {data.health!.checks.filter((c) => c.group === g).map((c) => (
                <li key={c._key} className="flex items-start gap-2 py-1.5 text-sm">
                  <span className={c.ok ? "text-emerald-600" : "text-red-600"}>{c.ok ? "✓" : "✕"}</span>
                  <span className="min-w-0 flex-1"><b className="font-medium">{c.name}</b> <span className="text-neutral-500">— {c.detail}</span></span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  );
}

const FB_STATUS: Record<Feedback["status"], string> = { open: "Open", doing: "In progress", done: "Done" };
const fbLink = (f: Feedback) => `https://${f.host}${f.path}?feedback=${f.number}`;
const browserOf = (ua = "") => (/Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "") + (/Mobile|iPhone|Android/.test(ua) ? " mobile" : "");

function FeedbackPanel({ item, onClose, onSaved }: { item: Feedback; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(item);
  const save = async (fields: Partial<Feedback>) => {
    setF(await api("save", { _id: f._id, _type: "opsFeedback", ...fields }));
    onSaved();
  };
  return (
    <Modal title={`#${f.number} · ${f.path}`} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[1fr_320px]">
        <div>
          <p className="whitespace-pre-wrap text-base">{f.title}</p>
          {f.screenshot && (
            <a href={f.screenshot} target="_blank" rel="noreferrer" className="mt-4 block overflow-hidden rounded-xl ring-1 ring-neutral-200">
              <img src={`${f.screenshot}?w=1200`} alt="Screenshot" className="w-full" />
            </a>
          )}
          <Comments doc={f} onSaved={onSaved} />
        </div>
        <div className="space-y-3 text-sm">
          <label className="block">
            <span className="mb-1 block text-neutral-600">Status</span>
            <select className="w-full rounded-lg border border-neutral-300 px-3 py-2" value={f.status} onChange={(e) => save({ status: e.target.value as Feedback["status"] })}>
              {Object.entries(FB_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-neutral-600">Assignee</span>
            <select className="w-full rounded-lg border border-neutral-300 px-3 py-2" value={f.assignee ?? ""} onChange={(e) => save({ assignee: (e.target.value || "") as Owner })}>
              <option value="">Unassigned</option><option>Pavel</option><option>Andrew</option>
            </select>
          </label>
          <a href={fbLink(f)} target="_blank" rel="noreferrer" className="block rounded-lg bg-primary-green px-3 py-2 text-center font-medium text-white hover:bg-secondary-green">Open on the page ↗</a>
          <dl className="space-y-1 text-neutral-600">
            <div><dt className="inline text-neutral-400">By </dt><dd className="inline">{f.createdBy}, {new Date(f.createdAt).toLocaleString()}</dd></div>
            <div><dt className="inline text-neutral-400">Site </dt><dd className="inline">{f.host}</dd></div>
            <div><dt className="inline text-neutral-400">Screen </dt><dd className="inline">{f.viewport} {browserOf(f.userAgent)}</dd></div>
            {f.elementText && <div><dt className="inline text-neutral-400">Element </dt><dd className="inline">“{f.elementText.slice(0, 120)}”</dd></div>}
          </dl>
          <Btn kind="danger" onClick={async () => { if (confirm("Delete this feedback?")) { await api("delete", { _id: f._id }); onSaved(); onClose(); } }}>Delete</Btn>
        </div>
      </div>
    </Modal>
  );
}

/** Opens a page of the live site in "place a pin" mode (ops-feedback.js reads ?feedback=add). */
function AddPin({ site }: { site: Site }) {
  const [path, setPath] = useState("/");
  const live = site === "synergy";
  const open = (close: () => void) => {
    const p = path.trim() || "/";
    const url = /^https?:\/\//i.test(p) ? new URL(p) : new URL(p.startsWith("/") ? p : `/${p}`, SITES.synergy.url);
    url.searchParams.set("feedback", "add");
    window.open(url.toString(), "_blank", "noopener");
    close();
  };
  if (!live) return <span className="rounded-xl bg-neutral-100 px-3.5 py-2 text-sm text-neutral-500" title="The feedback bar runs on synergylabs.co only">Pins: synergylabs.co only</span>;
  return (
    <Popover label="Add a pin" button={() => <button className="inline-flex items-center gap-2 rounded-xl bg-primary-green px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-secondary-green"><Ic n="plus" />Add a pin</button>}>
      {(close) => (
        <form className="w-80 space-y-2.5 p-2" onSubmit={(e) => { e.preventDefault(); open(close); }}>
          <p className="text-sm font-semibold text-neutral-900">Which page?</p>
          <input autoFocus className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/ or /services/ai or a full URL" aria-label="Page" />
          <div className="flex flex-wrap gap-1.5">
            {["/", "/contact", "/blog", "/services"].map((p) => <button type="button" key={p} onClick={() => setPath(p)} className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs text-neutral-700 hover:bg-neutral-200">{p}</button>)}
          </div>
          <p className="text-xs text-neutral-500">Opens the page in a new tab, ready to click the element your note is about. A screenshot is attached automatically.</p>
          <button type="submit" className="w-full rounded-lg bg-primary-green px-3 py-2 text-sm font-medium text-white hover:bg-secondary-green">Open page and place a pin</button>
        </form>
      )}
    </Popover>
  );
}

const FB_TONE: Record<Feedback["status"], { dot: string; cls: string }> = {
  open: { dot: "#ea580c", cls: "bg-orange-50 text-orange-700" },
  doing: { dot: "#2563eb", cls: "bg-blue-50 text-blue-700" },
  done: { dot: "#16a34a", cls: "bg-emerald-50 text-emerald-700" },
};

function FeedbackTab({ data, reload, site }: { data: Data; reload: () => void; site: Site }) {
  const bolder = useBolder();
  const [status, setStatus] = useState<"active" | Feedback["status"] | "all">("active");
  const [who, setWho] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const list = data.feedback.filter((f) => (status === "all" ? true : status === "active" ? f.status !== "done" : f.status === status) && (!who || f.assignee === who));
  const opened = data.feedback.find((f) => f._id === openId);
  const count = (s: Feedback["status"]) => data.feedback.filter((f) => f.status === s).length;
  const tabs: [typeof status, string, number][] = [["active", "Open + in progress", count("open") + count("doing")], ["open", "Open", count("open")], ["doing", "In progress", count("doing")], ["done", "Done", count("done")], ["all", "All", data.feedback.length]];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        {(["open", "doing", "done"] as const).map((s) => (
          <div key={s} className="rounded-2xl border border-black/[0.07] bg-white px-4 py-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-neutral-500"><span className="h-2 w-2 rounded-full" style={{ background: FB_TONE[s].dot }} />{FB_STATUS[s]}</p>
            <p className={`mt-0.5 text-2xl ${bolder ? "font-extrabold tracking-tight" : "font-semibold"}`}>{count(s)}</p>
          </div>
        ))}
      </div>
      <section className="rounded-2xl border border-black/[0.07] bg-white">
        <div className="flex flex-wrap items-center gap-3 border-b border-neutral-100 px-5 py-4">
          <div role="radiogroup" aria-label="Status" className="flex flex-wrap gap-1">
            {tabs.map(([k, l, n]) => (
              <button key={k} role="radio" aria-checked={status === k} onClick={() => setStatus(k)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition ${status === k ? (bolder ? "bg-neutral-900 text-white" : "bg-neutral-900/[0.06] text-neutral-900") : "text-neutral-500 hover:text-neutral-800"}`}>
                {l}<span className={`text-xs font-normal ${status === k && bolder ? "text-white/60" : "text-neutral-400"}`}>{n}</span>
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <select className="rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Assignee">
              <option value="">Anyone</option><option>Pavel</option><option>Andrew</option><option>Shawn</option>
            </select>
            <AddPin site={site} />
          </div>
        </div>
        <div className="p-5">
          {!list.length ? (
            <div className="flex flex-col items-center rounded-2xl border-2 border-dashed border-neutral-200 px-6 py-12 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-neutral-100 text-neutral-500"><Ic n="comment" className="h-6 w-6" /></span>
              <p className="mt-3 font-semibold text-neutral-900">No feedback{status !== "all" ? " in this view" : ""} yet</p>
              <p className="mt-1 max-w-md text-sm text-neutral-500">{site === "synergy" ? <>Use <b>Add a pin</b> to open a page of synergylabs.co, click any element and write what should change. Pins also land on the Tasks board.</> : <>The feedback bar runs on synergylabs.co only (bolderapps.com is on Webflow), so Bolder pins appear here once it is added there.</>}</p>
            </div>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {list.map((f) => (
                <li key={f._id}>
                  <button onClick={() => setOpenId(f._id)} className="flex w-full gap-4 rounded-2xl border border-black/[0.07] bg-white p-3 text-left transition hover:border-neutral-300 hover:shadow-md">
                    {f.screenshot ? <img src={`${f.screenshot}?w=280&h=180&fit=crop`} alt="" className="h-[90px] w-[140px] shrink-0 rounded-xl object-cover ring-1 ring-neutral-200" /> : <div className="flex h-[90px] w-[140px] shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-400"><Ic n="comment" className="h-6 w-6" /></div>}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="truncate text-xs text-neutral-500">#{f.number} · {f.host.startsWith("dev.") ? "staging · " : ""}{f.path}</span>
                        <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${FB_TONE[f.status].cls}`}><span className="h-1.5 w-1.5 rounded-full" style={{ background: FB_TONE[f.status].dot }} />{FB_STATUS[f.status]}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-sm font-medium text-neutral-900">{f.title}</p>
                      <div className="mt-2 flex items-center gap-2 text-xs text-neutral-500">
                        <Avatar name={f.createdBy} size={20} />
                        <span>{f.createdBy} · {shortDay(f.createdAt.slice(0, 10))}</span>
                        <span className="ml-auto">{f.assignee ? `→ ${f.assignee}` : "Unassigned"}</span>
                        {!!f.comments?.length && <span className="inline-flex items-center gap-1"><Ic n="comment" className="h-3.5 w-3.5" />{f.comments.length}</span>}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      {opened && <FeedbackPanel key={opened._id} item={opened} onClose={() => setOpenId(null)} onSaved={reload} />}
    </div>
  );
}

// ---- Forms (every submission from the site's forms) ------------------------------

interface Submission {
  _id: string; site?: "synergy" | "bolder"; form: "contact" | "lead" | "builder" | "webflow" | "import"; formName: string; submittedAt: string;
  name?: string; email?: string; phone?: string; budget?: string; message?: string; domain?: string;
  extra?: { _key: string; key: string; value: string }[];
  pageUrl?: string; country?: string; city?: string; referrer?: string; userAgent?: string;
  env: string; emailSent?: boolean; emailError?: string; test?: boolean;
}

const FORM_LABEL: Record<Submission["form"], string> = { contact: "Contact", lead: "Ambassador / pilot", builder: "App builder", webflow: "Webflow form", import: "Imported" };
const SITE_LABEL = { synergy: "Synergy Labs", bolder: "Bolder Apps" } as const;
const siteOf = (s: Submission) => s.site ?? "synergy";
const pathOf = (u?: string) => {
  if (!u) return "";
  try { const x = new URL(u); return x.pathname + x.search; } catch { return u; }
};
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** One CSV cell, quoted, and safe to open in Excel or Sheets. */
const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : String(v);
  // Leading = + - @ would run as a formula in Excel/Sheets; phone numbers
  // ("+1 305 ...") are left as they are.
  const safe = /^[=+\-@]/.test(s) && !/^\+[\d\s().-]+$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
function toCsv(rows: Submission[], rules: string[]): string {
  const extraKeys = [...new Set(rows.flatMap((r) => (r.extra ?? []).map((x) => x.key)))];
  const head = ["Submitted (UTC)", "Website", "Form", "Name", "Email", "Phone", "Budget", "Message", "Domain", ...extraKeys, "Page", "Country", "City", "Referrer", "Email delivered", "Test", "Test reason", "Environment", "ID"];
  const lines = rows.map((r) => {
    const reason = testReason(r, rules);
    const extra = Object.fromEntries((r.extra ?? []).map((x) => [x.key, x.value]));
    return [r.submittedAt.replace("T", " ").slice(0, 19), SITE_LABEL[siteOf(r)], r.formName, r.name, r.email, r.phone, r.budget, r.message, r.domain, ...extraKeys.map((k) => extra[k]), r.pageUrl, r.country, r.city, r.referrer, r.emailSent === false ? "NO" : r.emailSent ? "yes" : "", reason ? "yes" : "no", reason, r.env, r._id].map(csvCell).join(",");
  });
  return "﻿" + [head.map(csvCell).join(","), ...lines].join("\r\n");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SubmissionPanel({ s, rules, onClose, act }: { s: Submission; rules: string[]; onClose: () => void; act: (action: "submission-mark" | "submission-delete", ids: string[], test?: boolean | null) => Promise<void> }) {
  const reason = testReason(s, rules);
  const rows: [string, ReactNode][] = [
    ["Website", SITE_LABEL[siteOf(s)]],
    ["Form", s.formName],
    ["Submitted", when(s.submittedAt)],
    ["Name", s.name],
    ["Email", s.email && <a className="text-secondary-green underline" href={`mailto:${s.email}`}>{s.email}</a>],
    ["Phone", s.phone && <a className="text-secondary-green underline" href={`tel:${s.phone.replace(/[^\d+]/g, "")}`}>{s.phone}</a>],
    ["Budget", s.budget],
    ["Domain", s.domain],
    ...(s.extra ?? []).map((x) => [x.key, x.value] as [string, ReactNode]),
    ["Page", s.pageUrl && <a className="break-all text-secondary-green underline" href={s.pageUrl} target="_blank" rel="noreferrer">{pathOf(s.pageUrl)}</a>],
    ["Location", [s.city, s.country].filter(Boolean).join(", ")],
    ["Came from", s.referrer],
    ["Browser", s.userAgent && browserOf(s.userAgent)],
    ["Email to team", s.emailSent === false ? <span className="text-red-700">Not delivered{s.emailError ? `: ${s.emailError}` : ""}</span> : s.emailSent ? "Delivered" : ""],
    ["Environment", s.env],
  ];
  return (
    <Modal title={s.name || s.email || "Submission"} onClose={onClose}>
      {reason && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Counted as a test: {reason}</p>}
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 text-sm">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents"><dt className="text-neutral-500">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>
        ))}
      </dl>
      {s.message && <div className="mt-4 whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-sm">{s.message}</div>}
      <div className="mt-5 flex flex-wrap gap-2">
        {s.email && <a className="rounded-lg bg-primary-green px-3 py-1.5 text-sm font-medium text-white hover:bg-secondary-green" href={`mailto:${s.email}?subject=${encodeURIComponent("Re: your Synergy Labs enquiry")}`}>Reply</a>}
        {reason ? <Btn kind="ghost" onClick={() => act("submission-mark", [s._id], false)}>Not a test</Btn> : <Btn kind="ghost" onClick={() => act("submission-mark", [s._id], true)}>Mark as test</Btn>}
        {s.test !== undefined && <Btn kind="ghost" onClick={() => act("submission-mark", [s._id], null)}>Back to automatic</Btn>}
        <span className="flex-1" />
        <Btn kind="danger" onClick={() => confirm("Delete this submission for good?") && act("submission-delete", [s._id]).then(onClose)}>Delete</Btn>
      </div>
    </Modal>
  );
}

function RulesEditor({ rules, onClose, onSaved }: { rules: string[]; onClose: () => void; onSaved: (r: string[]) => void }) {
  const [text, setText] = useState(rules.join("\n"));
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Test-submission rules" onClose={onClose}>
      <p className="mb-3 text-sm text-neutral-600">
        One per line. A plain word flags a submission when it appears as a whole word in any field (<b>test</b> catches “Test”, “test2”, but not “testimonial”). Anything with <b>@</b> or a dot is matched inside the email or domain, e.g. <b>@bolderapps.com</b> or <b>example.com</b>. Submissions from staging always count as tests. Nothing is deleted: tests are only hidden from the default view.
      </p>
      <textarea className="h-64 w-full rounded-lg border border-neutral-300 p-2 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="mt-3 flex justify-end gap-2">
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        <Btn disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            const r = await api<{ testRules: string[] }>("form-rules", { rules: text.split("\n") });
            onSaved(r.testRules);
            onClose();
          } catch (e: any) { alert(e.message); } finally { setBusy(false); }
        }}>Save rules</Btn>
      </div>
    </Modal>
  );
}

function FormsTab({ site, setToast }: { site: Site; setToast: (s: string) => void }) {
  const [subs, setSubs] = useState<Submission[] | null>(null);
  const [rules, setRules] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [form, setForm] = useState("");
  const [range, setRange] = useState("90");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [show, setShow] = useState<"real" | "test" | "all">("real");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [editRules, setEditRules] = useState(false);

  const load = useCallback(() => api<{ submissions: Submission[]; testRules: string[] }>("submissions").then((d) => { setSubs(d.submissions); setRules(d.testRules); }).catch((e) => setErr(e.message)), []);
  useEffect(() => void load(), [load]);

  const act = async (action: "submission-mark" | "submission-delete", ids: string[], test?: boolean | null) => {
    try {
      await api(action, { ids, test });
      setToast(action === "submission-delete" ? `Deleted ${ids.length}` : test === true ? `Marked ${ids.length} as test` : test === false ? `Marked ${ids.length} as real` : "Back to automatic detection");
      setSelected(new Set());
      await load();
    } catch (e: any) { setToast(e.message); }
  };

  const withReason = useMemo(() => (subs ?? []).map((s) => ({ s, reason: testReason(s, rules) })), [subs, rules]);
  const inRange = useMemo(() => {
    const min = range === "custom" ? (from ? `${from}T00:00:00` : "") : range === "all" ? "" : new Date(Date.now() - Number(range) * DAY).toISOString();
    const max = range === "custom" && to ? `${to}T23:59:59.999` : "";
    return withReason.filter(({ s }) => siteOf(s) === site && (!min || s.submittedAt >= min) && (!max || s.submittedAt <= max));
  }, [withReason, range, from, to, site]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return inRange.filter(({ s, reason }) =>
      (!form || s.formName === form) &&
      (show === "all" || (show === "test" ? !!reason : !reason)) &&
      (!needle || [s.name, s.email, s.phone, s.message, s.domain, s.budget, s.pageUrl, s.formName, s.country, s.city].some((v) => v?.toLowerCase().includes(needle)))
    );
  }, [inRange, form, show, q]);

  if (err) return <p className="rounded-lg bg-red-50 p-4 text-sm text-red-800">Could not load submissions: {err}</p>;
  if (!subs) return <p className="text-sm text-neutral-500">Loading submissions…</p>;

  const real = inRange.filter((x) => !x.reason);
  const failed = inRange.filter((x) => x.s.emailSent === false && !x.reason).length;
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(THIS_WEEK, (i - 11) * 7));
  const perWeek = (pred: (x: { reason: string }) => boolean) => weeks.map((w) => withReason.filter((x) => siteOf(x.s) === site && pred(x) && mondayOf(x.s.submittedAt) === w).length);
  const pages = Object.entries(real.reduce<Record<string, number>>((m, { s }) => { const p = pathOf(s.pageUrl).split("?")[0] || "(unknown)"; m[p] = (m[p] ?? 0) + 1; return m; }, {}))
    .map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 6);
  const allSelected = list.length > 0 && list.every(({ s }) => selected.has(s._id));
  const opened = subs.find((s) => s._id === openId);
  const sel = "rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm";

  return (
    <div className="space-y-4">
      {site === "bolder" && !subs.some((s) => siteOf(s) === "bolder") && <p className="text-xs text-amber-800">Waiting for the Webflow webhook / CSV import</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Real submissions", real.length, "in the selected dates"],
          ["Contact form submissions", real.filter((x) => x.s.form === "contact").length, "the ones with a project brief"],
          ["Tests filtered out", inRange.length - real.length, "by your rules or marked by hand"],
          ["Emails not delivered", failed, failed ? "check these by hand: the team never got them" : "every notification went out"],
        ].map(([label, n, sub]) => (
          <div key={label as string} className={`rounded-xl border bg-white p-4 ${label === "Emails not delivered" && failed ? "border-red-300" : "border-black/[0.07]"}`}>
            <p className="text-xs font-medium text-neutral-500">{label}</p>
            <p className="mt-1 text-3xl font-semibold tabular-nums">{n}</p>
            <p className="mt-0.5 text-xs text-neutral-500">{sub}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Submissions per week" sub="Last 12 weeks, all forms" className="lg:col-span-2">
          <StackedBars x={weeks.map(weekLabel)} series={[
            { key: "real", label: "Real", color: C.blue, values: perWeek((x) => !x.reason) },
            { key: "test", label: "Test", color: C.grey, values: perWeek((x) => !!x.reason) },
          ]} highlight={11} />
          <div className="mt-2"><Legend items={[{ label: "Real", color: C.blue }, { label: "Test", color: C.grey }]} /></div>
        </Card>
        <Card title="Top pages" sub="Where real submissions came from">
          {pages.length ? <HBars rows={pages} color={C.aqua} /> : <Empty>Nothing in these dates.</Empty>}
        </Card>
      </div>

      <Card
        title={`Submissions (${list.length.toLocaleString()})`}
        sub="Every form on the site: contact, ambassador / 1-week pilot, app builder. Stored from the moment this tab went live; older ones can be imported from a Webflow CSV."
        action={
          <div className="flex flex-wrap gap-2">
            <Btn kind="ghost" onClick={() => setEditRules(true)}>Test rules ({rules.length})</Btn>
            <Btn kind="ghost" disabled={!list.length} onClick={() => download(`${site}-form-submissions-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(list.map((x) => x.s), rules))}>Download CSV</Btn>
          </div>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input className={`${sel} min-w-[14rem] flex-1`} placeholder="Search name, email, phone, message, page…" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className={sel} value={form} onChange={(e) => setForm(e.target.value)}>
            <option value="">All forms</option>
            {[...new Set(inRange.map((x) => x.s.formName))].sort().map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <select className={sel} value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option><option value="all">All time</option><option value="custom">Custom dates…</option>
          </select>
          {range === "custom" && (<>
            <input type="date" className={sel} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <span className="text-sm text-neutral-400">–</span>
            <input type="date" className={sel} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          </>)}
          <div className="flex overflow-hidden rounded-lg ring-1 ring-neutral-300">
            {(["real", "test", "all"] as const).map((v) => (
              <button key={v} onClick={() => setShow(v)} className={`px-3 py-1.5 text-sm ${show === v ? "bg-primary-green text-white" : "bg-white text-neutral-700 hover:bg-neutral-50"}`}>{v === "real" ? "Real" : v === "test" ? "Tests" : "All"}</button>
            ))}
          </div>
        </div>

        {selected.size > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-sm">
            <b>{selected.size} selected</b>
            <Btn kind="ghost" onClick={() => act("submission-mark", [...selected], true)}>Mark as test</Btn>
            <Btn kind="ghost" onClick={() => act("submission-mark", [...selected], false)}>Mark as real</Btn>
            <Btn kind="ghost" onClick={() => download(`${site}-form-submissions-selected.csv`, toCsv(subs.filter((s) => selected.has(s._id)), rules))}>Download selected</Btn>
            <span className="flex-1" />
            <Btn kind="danger" onClick={() => confirm(`Delete ${selected.size} submission(s) for good?`) && act("submission-delete", [...selected])}>Delete</Btn>
          </div>
        )}

        {!list.length ? (
          <Empty>{subs.length ? "No submissions match these filters." : "No submissions stored yet. New ones appear here as soon as someone sends a form on the live site."}</Empty>
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500">
                <tr>
                  <th className="w-10 py-2 pl-5 pr-2"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(list.map((x) => x.s._id)))} aria-label="Select all" /></th>
                  <th className="py-2 pr-3 font-medium">Date</th>
                  <th className="py-2 pr-3 font-medium">Form</th>
                  <th className="py-2 pr-3 font-medium">Name / email</th>
                  <th className="py-2 pr-3 font-medium">Phone</th>
                  <th className="py-2 pr-3 font-medium">Budget</th>
                  <th className="py-2 pr-3 font-medium">Message</th>
                  <th className="py-2 pr-5 font-medium">Page</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {list.slice(0, 500).map(({ s, reason }) => (
                  <tr key={s._id} onClick={() => setOpenId(s._id)} className={`cursor-pointer align-top hover:bg-neutral-50 ${reason ? "text-neutral-400" : ""}`}>
                    <td className="py-2.5 pl-5 pr-2" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={selected.has(s._id)} onChange={() => setSelected((prev) => { const n = new Set(prev); n.has(s._id) ? n.delete(s._id) : n.add(s._id); return n; })} aria-label="Select" />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 tabular-nums">{when(s.submittedAt)}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3">
                      
                      {s.formName}
                      {reason && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[10px] font-semibold uppercase text-amber-800" title={reason}>test</span>}
                      {s.emailSent === false && <span className="ml-1.5 rounded bg-red-100 px-1 text-[10px] font-semibold uppercase text-red-700" title={s.emailError}>email failed</span>}
                    </td>
                    <td className="max-w-[14rem] py-2.5 pr-3"><p className="truncate font-medium">{s.name || s.domain || "—"}</p><p className="truncate text-xs text-neutral-500">{s.email}</p></td>
                    <td className="whitespace-nowrap py-2.5 pr-3">{s.phone}</td>
                    <td className="whitespace-nowrap py-2.5 pr-3">{s.budget}</td>
                    <td className="max-w-[20rem] py-2.5 pr-3"><p className="line-clamp-2">{s.message}</p></td>
                    <td className="max-w-[12rem] truncate py-2.5 pr-5 text-xs text-neutral-500">{pathOf(s.pageUrl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.length > 500 && <p className="px-5 pt-3 text-xs text-neutral-500">Showing the newest 500 of {list.length.toLocaleString()} — narrow the filters, or download the CSV for all of them.</p>}
          </div>
        )}
      </Card>
      {opened && <SubmissionPanel key={opened._id + String(opened.test)} s={opened} rules={rules} onClose={() => setOpenId(null)} act={act} />}
      {editRules && <RulesEditor rules={rules} onClose={() => setEditRules(false)} onSaved={setRules} />}
    </div>
  );
}

function Plan({ data, open }: { data: Data; open: (d: any) => void }) {
  const start = useMemo(() => {
    const first = data.tasks.reduce((m, t) => (t.startWeek < m ? t.startWeek : m), THIS_WEEK);
    return first < addDays(THIS_WEEK, -21) ? addDays(THIS_WEEK, -21) : first;
  }, [data.tasks]);
  const end = useMemo(() => {
    const yearEnd = mondayOf(`${new Date().getFullYear()}-12-31`);
    return data.tasks.reduce((m, t) => (t.endWeek > m ? t.endWeek : m), yearEnd);
  }, [data.tasks]);
  const weeks = weeksBetween(start, end);
  const groups = [...data.keyResults.map((k) => ({ id: k._id, title: k.code ? `${k.code} · ${k.title}` : k.title })), { id: "", title: "Not linked to a key result" }];
  const [ownerFilter, setOwnerFilter] = useState<string>("");
  const byStatus = (["todo", "doing", "blocked", "done"] as const).map((s) => [s, data.tasks.filter((t) => t.status === s).length] as const);
  const total = data.tasks.length || 1;
  const STATUS_BAR: Record<string, string> = { done: C.blue, doing: "#86b6ef", todo: "#e1e0d9", blocked: C.critical };

  return (
    <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Progress" sub={`${byStatus[3][1]} of ${data.tasks.length} tasks done`}>
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full">
          {byStatus.filter(([, n]) => n).map(([s, n]) => <div key={s} title={`${s}: ${n}`} style={{ width: `${(n / total) * 100}%`, background: STATUS_BAR[s] }} />)}
        </div>
        <ul className="mt-4 grid grid-cols-2 gap-2 text-sm">
          {byStatus.map(([s, n]) => (
            <li key={s} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: STATUS_BAR[s] }} /><span className="capitalize text-neutral-600">{s}</span><b className="ml-auto font-semibold tabular-nums">{n}</b></li>
          ))}
        </ul>
      </Card>
      <Card title="Workload" sub="Open tasks per week, by owner" className="lg:col-span-2"><WorkloadChart data={data} weeks={weeks.slice(0, 16)} /></Card>
    </div>
    <Card
      title="Plan through year-end"
      action={
        <div className="flex items-center gap-2">
          <select className="rounded-lg border border-neutral-300 px-2 py-1 text-sm" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)}>
            <option value="">Everyone</option><option>Pavel</option><option>Andrew</option><option>Bot</option>
          </select>
          <Btn onClick={() => open({ _type: "opsTask", owner: "Bot", status: "todo", startWeek: THIS_WEEK, endWeek: addDays(THIS_WEEK, 7 * 3), recurring: true })}>+ Task</Btn>
        </div>
      }
    >
      <p className="mb-3 text-sm text-neutral-600">
        Each row is a task, grouped under the key result it moves. The bar covers the weeks it runs; striped bars repeat every week.
        <b> Click a task or its bar</b> to change its weeks, owner or status, or to comment.
      </p>
      <div className="mb-3 flex gap-4 text-xs text-neutral-600">
        {(Object.keys(OWNER_COLOR) as Owner[]).map((o) => <span key={o} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded" style={{ background: OWNER_COLOR[o] }} />{o}</span>)}
        <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded bg-neutral-300" />done</span>
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-[860px]" style={{ display: "grid", gridTemplateColumns: `minmax(220px, 300px) repeat(${weeks.length}, minmax(56px, 1fr))` }}>
          <div className="sticky left-0 bg-white" />
          {weeks.map((w) => (
            <div key={w} className={`border-l border-neutral-100 px-1 pb-2 text-center text-[11px] ${w === THIS_WEEK ? "font-semibold text-primary-green" : "text-neutral-500"}`}>{weekLabel(w)}</div>
          ))}
          {groups.map((g) => {
            const rows = data.tasks.filter((t) => (t.keyResult ?? "") === g.id && (!ownerFilter || t.owner === ownerFilter));
            if (!rows.length) return null;
            return [
              <div key={`${g.id}-h`} className="sticky left-0 col-span-1 bg-white pb-1 pt-4 text-xs font-semibold uppercase tracking-wider text-neutral-500">{g.title}</div>,
              <div key={`${g.id}-hs`} style={{ gridColumn: `span ${weeks.length}` }} className="pt-4" />,
              ...rows.flatMap((t) => {
                const s = Math.max(0, weeks.indexOf(mondayOf(t.startWeek)));
                const e = weeks.indexOf(mondayOf(t.endWeek));
                // Ended before the visible weeks: a stub in the first column.
                const endIdx = e === -1 ? (mondayOf(t.endWeek) < weeks[0] ? 0 : weeks.length - 1) : e;
                return [
                  <button key={`${t._id}-l`} onClick={() => open(t)} className={`sticky left-0 truncate bg-white py-1.5 pr-3 text-left text-sm hover:underline ${t.status === "done" ? "text-neutral-400 line-through decoration-neutral-300" : ""}`} title={`${t.title}${t.dueDate ? ` · due ${t.dueDate}` : ""}${t.andrewKr ? ` · ${t.andrewKr}` : ""}`}>
                    {isLate(t) && <span className="mr-1.5 rounded bg-red-100 px-1 text-[10px] font-semibold uppercase text-red-700">late</span>}
                    {t.title}
                  </button>,
                  <div key={`${t._id}-b`} className="relative py-1" style={{ gridColumn: `span ${weeks.length}`, display: "grid", gridTemplateColumns: `repeat(${weeks.length}, 1fr)` }}>
                    {weeks.map((w) => <div key={w} className={`border-l ${w === THIS_WEEK ? "border-primary-green/40" : "border-neutral-100"}`} style={{ gridRow: 1, gridColumn: weeks.indexOf(w) + 1 }} />)}
                    <button
                      onClick={() => open(t)}
                      title={`${t.owner} · ${t.status}${t.notes ? ` · ${t.notes}` : ""}`}
                      className={`z-10 mx-0.5 h-6 truncate rounded-md px-2 text-left text-[11px] font-medium text-white transition hover:brightness-110 ${t.status === "blocked" ? "ring-2 ring-red-500 ring-offset-1" : ""} ${t.recurring ? "bg-[length:12px_12px] bg-[linear-gradient(45deg,rgba(255,255,255,.18)_25%,transparent_25%,transparent_50%,rgba(255,255,255,.18)_50%,rgba(255,255,255,.18)_75%,transparent_75%)]" : ""}`}
                      style={{ gridRow: 1, gridColumn: `${s + 1} / ${endIdx + 2}`, backgroundColor: t.status === "done" ? C.grey : OWNER_COLOR[t.owner] }}
                    >
                      {t.owner}{t.recurring ? " · weekly" : ""}
                    </button>
                  </div>,
                ];
              }),
            ];
          })}
        </div>
      </div>
      {data.tasks.length === 0 && <Empty>No tasks yet.</Empty>}
    </Card>
    </div>
  );
}

function Content({ data, open, reload, setToast }: { data: Data; open: (d: any) => void; reload: () => void; setToast: (s: string) => void }) {
  const [suggesting, setSuggesting] = useState(false);
  const suggest = async () => {
    setSuggesting(true);
    setToast("Claude is reading the search data and planning topics (about a minute)…");
    try {
      const ideas = await api("suggest", { count: 6 });
      setToast(`${ideas.length} topic ideas added — open one to approve or reject it`);
      reload();
    } catch (e: any) {
      setToast(`Suggestions failed: ${e.message}`);
    } finally {
      setSuggesting(false);
    }
  };
  const end = mondayOf(`${new Date().getFullYear()}-12-31`);
  const first = data.content.reduce((m, c) => (c.week < m ? c.week : m), THIS_WEEK);
  const weeks = weeksBetween(first < addDays(THIS_WEEK, -14) ? addDays(THIS_WEEK, -14) : first, end);
  const counts = data.content.reduce<Record<string, number>>((m, c) => ((m[c.status] = (m[c.status] ?? 0) + 1), m), {});
  const total = data.content.length || 1;
  return (
    <div className="space-y-4">
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Pipeline" sub={`${data.content.length} items · ${counts.published ?? 0} published`}>
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full">
          {STAGES.filter((s) => counts[s]).map((s) => <div key={s} title={`${s}: ${counts[s]}`} style={{ width: `${(counts[s] / total) * 100}%`, background: STAGE_COLOR[s] }} />)}
        </div>
        <ul className="mt-4 grid grid-cols-2 gap-2 text-sm">
          {[...STAGES, "rejected"].map((s) => (
            <li key={s} className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: STAGE_COLOR[s] ?? "#e1e0d9" }} /><span className="capitalize text-neutral-600">{s}</span><b className="ml-auto font-semibold tabular-nums">{counts[s] ?? 0}</b></li>
          ))}
        </ul>
      </Card>
      <Card title="Content per week" sub="By stage; current week highlighted" className="lg:col-span-2"><PipelineChart data={data} weeks={weeks.slice(0, 16)} /></Card>
    </div>
    <Card
      title="Content calendar"
      action={
        <div className="flex gap-2">
          <Btn kind="ghost" onClick={suggest} disabled={suggesting || !data.sources.claude}>{suggesting ? "Thinking…" : "✨ Suggest topics"}</Btn>
          <Btn onClick={() => open({ _type: "opsContent", kind: "new", status: "planned", week: THIS_WEEK })}>+ Content</Btn>
        </div>
      }
    >
      <div className="flex gap-3 overflow-x-auto pb-2">
        {weeks.map((w) => {
          const items = data.content.filter((c) => mondayOf(c.week) === w);
          return (
            <div key={w} className={`w-60 shrink-0 rounded-xl p-2 ${w === THIS_WEEK ? "bg-[#eef7f8] ring-1 ring-[#007244]/25" : "bg-neutral-50"}`}>
              <div className="mb-2 flex items-center justify-between px-1">
                <p className={`text-xs font-semibold ${w === THIS_WEEK ? "text-primary-green" : "text-neutral-500"}`}>Week of {weekLabel(w)}</p>
                <button className="text-lg leading-none text-neutral-400 hover:text-neutral-700" onClick={() => open({ _type: "opsContent", kind: "new", status: "planned", week: w })} aria-label="Add">+</button>
              </div>
              <div className="space-y-2">
                {items.map((c) => (
                  <button key={c._id} onClick={() => open(c)} className="block w-full rounded-lg bg-white p-2.5 text-left shadow-sm ring-1 ring-black/5 hover:ring-primary-green">
                    <div className="mb-1 flex items-center justify-between gap-1"><span className="text-[10px] uppercase tracking-wide text-neutral-500">{KIND_LABEL[c.kind]}</span><Pill s={c.status} /></div>
                    <p className="text-sm font-medium leading-snug">{c.title}</p>
                    {c.keyword && <p className="mt-1 truncate text-xs text-neutral-500">🔑 {c.keyword}</p>}
                    {!!c.comments?.length && <p className="mt-1 text-xs text-neutral-500">💬 {c.comments.length}</p>}
                  </button>
                ))}
                {!items.length && <p className="px-1 py-3 text-xs text-neutral-400">—</p>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-neutral-500">
        Ideas (from “Suggest topics” or the Monday bot) need a person to approve them. Then the bot drafts “New post” and “Refresh” items automatically on weekdays once their week starts (or click one → “Write draft with AI”). Drafts are private until someone approves them; approved posts publish at their scheduled time.
      </p>
    </Card>
    </div>
  );
}

/** One editable cell of the Weekly tab (saved when it loses focus). */
/** The row's value for a typed-in Weekly column of one website ("notes" is Synergy's, "notesBolder" Bolder's). */
const weeklyKey = (field: "abWinners" | "notes" | "pulse" | "pulseBy", site: Site) => (site === "bolder" ? (`${field}Bolder` as const) : field);

function WeeklyInput({ row, field, site, reload, wide }: { row: ScoreRow; field: "abWinners" | "notes" | "pulse"; site: Site; reload: () => void; wide?: boolean }) {
  const own = (f: "abWinners" | "notes" | "pulse" | "pulseBy") => row[weeklyKey(f, site)];
  const initial = own(field) === undefined ? "" : String(own(field));
  const [v, setV] = useState(initial);
  const [state, setState] = useState<"" | "saving" | "saved" | "error">("");
  useEffect(() => setV(initial), [initial]);
  const save = async () => {
    if (v === initial) return;
    setState("saving");
    try {
      if (field === "pulse") await api("pulse", { week: row.week, text: v, site });
      else await api("weekly-save", { week: row.week, site, abWinners: field === "abWinners" ? v : own("abWinners") ?? "", notes: field === "notes" ? v : own("notes") ?? "" });
      setState("saved");
      reload();
    } catch {
      setState("error");
    }
  };
  return (
    <input
      value={v}
      onChange={(e) => setV(field === "abWinners" ? e.target.value.replace(/[^\d]/g, "") : e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      inputMode={field === "abWinners" ? "numeric" : undefined}
      className={`w-full rounded border bg-transparent px-1.5 py-1 text-sm ${state === "error" ? "border-red-400" : state === "saved" ? "border-emerald-300" : "border-transparent hover:border-neutral-200 focus:border-neutral-300"} ${wide ? "min-w-[14rem]" : "text-right"}`}
      placeholder={field === "notes" ? "Add a note…" : field === "pulse" ? "What moved? Worth a look?" : "–"}
      title={field === "pulse" && own("pulseBy") ? `Written by ${own("pulseBy")}` : undefined}
    />
  );
}

/** Pavel's Q4 OKR "Weekly" sheet for one website: one row per week, filled from the data where it exists. */
function WeeklyTab({ data, reload, site }: { data: Data; reload: () => void; site: Site }) {
  const rows = data.scorecard.rows;
  const bolder = site === "bolder";
  const pct = (v?: number) => (v === undefined ? "–" : `${(v * 100).toFixed(1)}%`);
  const num = (v?: number) => (v === undefined ? "–" : v.toLocaleString());
  const past = rows.filter((r) => r.week <= THIS_WEEK);
  // This website's value in each column.
  const col = (r: ScoreRow) => ({
    clicks: bolder ? r.gscClicksBolder : r.gscClicksSynergy,
    newUsers: bolder ? r.newUsersBolder : r.newUsersSynergy,
    cta: bolder ? r.ctaClicksBolder : r.ctaClicksSynergy,
    formStart: bolder ? r.formStartRateBolder : r.formStartRateSynergy,
    // Synergy moved off Webflow on Oct 12; its earlier forms are not in the Forms tab.
    forms: r.week > THIS_WEEK ? undefined : bolder ? r.mqlsBolder : r.week < "2026-10-12" ? undefined : r.mqlsSynergy,
    mql: bolder ? r.mqlHubspotBolder : r.mqlHubspotSynergy,
    sql: bolder ? r.sqlHubspotBolder : r.sqlHubspotSynergy,
    blogs: r.week > THIS_WEEK ? undefined : bolder ? r.blogsBolder : r.blogsSynergy,
    ab: r[weeklyKey("abWinners", site)] as number | undefined,
  });
  const total = (k: "forms" | "mql" | "sql" | "blogs" | "ab") => {
    const vals = past.map((r) => col(r)[k]);
    return vals.some((v) => v !== undefined) ? vals.reduce<number>((a, v) => a + (v ?? 0), 0) : undefined;
  };
  // The OKR sheet itself has both websites side by side, so the CSV keeps both.
  const csv = () => {
    const head = ["Week of", "Organic search clicks (Search Console)", "  synergylabs.co", "  bolderapps.com", "New users (GA4)", "  synergylabs.co", "  bolderapps.com", "CTA clicks", "Form start rate, bolderapps.com", "Form start rate, synergylabs.co", "Form MQLs, Bolder", "Form MQLs, Synergy", "MQLs (HubSpot)", "  Bolder", "  Synergy", "SQLs (HubSpot)", "  Bolder", "  Synergy", "Blogs posted, Bolder", "Blogs posted, Synergy", "A/B tests with a winner, Synergy", "A/B tests with a winner, Bolder", "Pulse, Synergy", "Pulse, Bolder", "Notes, Synergy", "Notes, Bolder"];
    const cell = (x: unknown) => { const t = x === undefined || x === null ? "" : String(x); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const rate = (v?: number) => (v === undefined ? "" : `${(v * 100).toFixed(2)}%`);
    const body = rows.map((r) => [weekLabel(r.week), r.gscClicks, r.gscClicksSynergy, r.gscClicksBolder, r.newUsers, r.newUsersSynergy, r.newUsersBolder, r.ctaClicks, rate(r.formStartRateBolder), rate(r.formStartRateSynergy), r.week <= THIS_WEEK ? r.mqlsBolder : "", r.week <= THIS_WEEK ? r.mqlsSynergy : "", r.mqlHubspot, r.mqlHubspotBolder, r.mqlHubspotSynergy, r.sqlHubspot, r.sqlHubspotBolder, r.sqlHubspotSynergy, r.week <= THIS_WEEK ? r.blogsBolder : "", r.week <= THIS_WEEK ? r.blogsSynergy : "", r.abWinners, r.abWinnersBolder, r.pulse, r.pulseBolder, r.notes, r.notesBolder].map(cell).join(","));
    download(`q4-2026-weekly-${TODAY}.csv`, "﻿" + [head.map(cell).join(","), ...body].join("\r\n"));
  };
  const missing = [
    !rows.some((r) => col(r).clicks !== undefined) && "Search Console",
    !rows.some((r) => col(r).newUsers !== undefined) && `Google Analytics (${bolder ? "BOLDER_GA4_PROPERTY_ID" : "GA4_PROPERTY_ID"}, and the service account as Viewer on the property)`,
    !rows.some((r) => col(r).cta !== undefined) && "CTA clicks (GA4 event name, GA4_CTA_EVENT)",
    !rows.some((r) => col(r).mql !== undefined) && "HubSpot (HUBSPOT_TOKEN)",
  ].filter(Boolean);
  const th = "px-2 py-2 text-right font-medium align-bottom";
  return (
    <Card
      title={`Q4 2026 weekly · ${SITES[site].host}`}
      sub="Monday–Sunday weeks, same columns as the OKR sheet. Grey numbers fill in automatically; A/B tests, pulse and notes are typed here, separately for each website."
      action={<Btn kind="ghost" onClick={csv}>Download OKR sheet CSV (both sites)</Btn>}
    >
      {missing.length > 0 && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Waiting for: {missing.join(" · ")}. Those columns stay empty until access is granted (see KPIs → Google access).</p>}
      <div className="-mx-5 overflow-x-auto">
        <table className="w-full min-w-[1200px] text-sm">
          <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500">
            <tr>
              <th className="py-2 pl-5 pr-2 text-left font-medium align-bottom">Week of</th>
              <th className={th}>Organic search clicks<br /><span className="font-normal">Search Console</span></th>
              <th className={th}>New users<br /><span className="font-normal">GA4</span></th>
              <th className={th}>CTA clicks</th>
              <th className={th}>Form start rate</th>
              <th className={th} title="“Form MQLs” in the OKR sheet">Form subs</th>
              <th className={th}>MQLs<br /><span className="font-normal">HubSpot</span></th>
              <th className={th}>SQLs<br /><span className="font-normal">HubSpot</span></th>
              <th className={th}>Blogs posted</th>
              <th className={th}>A/B tests<br /><span className="font-normal">with a winner</span></th>
              <th className="px-2 py-2 text-left font-medium align-bottom">Pulse<br /><span className="font-normal">what moved, worth a look?</span></th>
              <th className="py-2 pl-2 pr-5 text-left font-medium align-bottom">Notes</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {rows.map((r) => {
              const future = r.week > THIS_WEEK;
              const c = col(r);
              return (
                <tr key={r.week} className={r.week === THIS_WEEK ? "bg-neutral-50" : future ? "text-neutral-300" : ""}>
                  <td className="whitespace-nowrap py-1.5 pl-5 pr-2 font-medium">{weekLabel(r.week)}{r.week === THIS_WEEK && <span className="ml-1.5 text-[10px] font-semibold uppercase text-primary-green">now</span>}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(c.clicks)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(c.newUsers)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(c.cta)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{pct(c.formStart)}</td>
                  <td className="px-2 py-1.5 text-right font-medium tabular-nums" title={!bolder && r.week < "2026-10-12" ? "Synergy was still on Webflow: not in the Forms tab" : undefined}>{future ? "" : num(c.forms)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(c.mql)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{num(c.sql)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{future ? "" : num(c.blogs)}</td>
                  <td className="w-24 px-1 py-1"><WeeklyInput row={r} field="abWinners" site={site} reload={reload} /></td>
                  <td className="px-1 py-1">{!future && <WeeklyInput row={r} field="pulse" site={site} reload={reload} wide />}</td>
                  <td className="py-1 pl-1 pr-5"><WeeklyInput row={r} field="notes" site={site} reload={reload} wide /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="border-t border-neutral-200 text-sm font-semibold">
            <tr>
              <td className="py-2 pl-5 pr-2">Q4 so far</td>
              <td colSpan={4} />
              <td className="px-2 py-2 text-right tabular-nums">{num(total("forms"))}</td>
              <td className="px-2 py-2 text-right tabular-nums">{num(total("mql"))}</td>
              <td className="px-2 py-2 text-right tabular-nums">{num(total("sql"))}</td>
              <td className="px-2 py-2 text-right tabular-nums">{num(total("blogs"))}</td>
              <td className="px-2 py-2 text-right tabular-nums">{num(total("ab"))}</td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-3 text-xs text-neutral-500">Form subs = real form submissions (the OKR sheet’s “Form MQLs”; tests excluded{bolder ? "" : "; counted from the Oct 12 launch"}). MQLs / SQLs = HubSpot lifecycle stage, contacts who first arrived on {SITES[site].host}.</p>
    </Card>
  );
}

/** One website's numbers: its form leads (live), then GA4 / Search Console / HubSpot from the weekly sync. */
function SiteKpis({ data, site, sync, open }: { data: Data; site: Site; sync: (weeks?: number) => void; open: (d: any) => void }) {
  const [subs, setSubs] = useState<Submission[] | null>(null);
  const [rules, setRules] = useState<string[]>([]);
  useEffect(() => {
    api<{ submissions: Submission[]; testRules: string[] }>("submissions").then((d) => { setSubs(d.submissions); setRules(d.testRules); }).catch(() => setSubs([]));
  }, []);

  const mine = (subs ?? []).filter((s) => siteOf(s) === site);
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(THIS_WEEK, (i - 11) * 7));
  const marked = mine.map((s) => ({ s, test: !!testReason(s, rules) }));
  const per = (test: boolean) => weeks.map((w) => marked.filter((x) => x.test === test && mondayOf(x.s.submittedAt) === w).length);
  const real = per(false);
  const last4 = real.slice(7, 11).reduce((a, n) => a + n, 0);
  const prev4 = real.slice(3, 7).reduce((a, n) => a + n, 0);
  const pages = Object.entries(marked.filter((x) => !x.test && x.s.submittedAt >= `${weeks[0]}`).reduce<Record<string, number>>((m, { s }) => { const p = (s.pageUrl ?? "").replace(/^https?:\/\/[^/]+/, "").split("?")[0] || "(unknown)"; m[p] = (m[p] ?? 0) + 1; return m; }, {}))
    .map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value).slice(0, 8);
  const oldest = mine.reduce<string | undefined>((m, s) => (!m || s.submittedAt < m ? s.submittedAt : m), undefined);
  const tile = (label: string, n: number, sub: string) => (
    <div className="rounded-xl border border-black/[0.07] bg-white p-4">
      <p className="text-xs font-medium text-neutral-500">{label}</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums">{subs ? n : "…"}</p>
      <p className="mt-0.5 text-xs text-neutral-500">{sub}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {tile("Form submissions this week", real[11], `${real[10]} last week`)}
        {tile("Form submissions, last 4 weeks", last4, `${prev4} in the 4 weeks before`)}
        {tile("All-time real submissions", marked.filter((x) => !x.test).length, oldest ? `since ${new Date(oldest).toLocaleDateString("en-US", { month: "short", year: "numeric" })}` : "—")}
        {tile("Tests filtered out", marked.filter((x) => x.test).length, site === "bolder" ? "test words, webflow.io staging" : "test words, staging")}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Form submissions per week" sub={`${site === "bolder" ? "Webflow forms" : "Site forms"} on ${SITES[site].host}, last 12 weeks`} className="lg:col-span-2">
          <StackedBars x={weeks.map(weekLabel)} series={[{ key: "real", label: "Real", color: C.blue, values: real }, { key: "test", label: "Test", color: C.grey, values: per(true) }]} highlight={11} />
          <div className="mt-2"><Legend items={[{ label: "Real", color: C.blue }, { label: "Test", color: C.grey }]} /></div>
        </Card>
        <Card title="Pages that convert" sub="Real form submissions, last 12 weeks">
          {pages.length ? <HBars rows={pages} color={C.aqua} /> : <Empty>No submissions in this period.</Empty>}
        </Card>
      </div>
      <Kpis data={data} sync={sync} open={open} site={site} />
    </div>
  );
}

/** Which GA4 properties and Search Console sites the Ops service account can read. */
function GoogleAccess({ site }: { site: Site }) {
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try { setRes(await api("google-access")); } catch (e: any) { setRes({ error: e.message }); } finally { setBusy(false); }
  };
  return (
    <Card
      title="Google access"
      sub="Which GA4 properties and Search Console sites this dashboard is allowed to read."
      action={<Btn kind="ghost" disabled={busy} onClick={check}>{busy ? "Checking…" : "Check Google access"}</Btn>}
    >
      {!res ? (
        <p className="text-sm text-neutral-500">To connect a website, give the service account read access to its GA4 property (Viewer) and Search Console property (Restricted user), then check here.</p>
      ) : res.error ? (
        <p className="text-sm text-red-700">Could not sign in to Google: {res.error}</p>
      ) : (
        <div className="grid gap-4 text-sm md:grid-cols-2">
          <p className="md:col-span-2 text-neutral-600">Service account: <code className="rounded bg-neutral-100 px-1">{res.serviceAccount}</code> · {SITES[site].host} reads GA4 <b>{res.configured[site]?.ga4Property ?? "not set"}</b>, Search Console <b>{res.configured[site]?.gscSite}</b></p>
          {res.configured[site]?.ga4Property && !res.ga4.error && !res.ga4.properties.some((p: any) => p.id === String(res.configured[site].ga4Property)) && (
            <p className="md:col-span-2 rounded-lg bg-red-50 px-3 py-2 text-red-800">
              The service account cannot read GA4 property <b>{res.configured[site].ga4Property}</b>. In Google Analytics → Admin → Property access management for that property, add <code className="rounded bg-white px-1">{res.serviceAccount}</code> as <b>Viewer</b> (not a preview or report link). Then click “Sync now” here.
            </p>
          )}
          <div>
            <p className="mb-1 font-medium">GA4 properties</p>
            {res.ga4.error ? <p className="text-red-700">{res.ga4.error}</p> : !res.ga4.properties.length ? <p className="text-amber-800">None yet: nobody has added the service account to a GA4 property.</p> : (
              <ul className="space-y-1">{res.ga4.properties.map((p: any) => <li key={p.id}><code className="rounded bg-neutral-100 px-1">{p.id}</code> {p.name} <span className="text-neutral-500">({p.account})</span></li>)}</ul>
            )}
          </div>
          <div>
            <p className="mb-1 font-medium">Search Console sites</p>
            {res.gsc.error ? <p className="text-red-700">{res.gsc.error}</p> : !res.gsc.sites.length ? <p className="text-amber-800">None yet: nobody has added the service account in Search Console.</p> : (
              <ul className="space-y-1">{res.gsc.sites.map((s: any) => <li key={s.url}><code className="rounded bg-neutral-100 px-1">{s.url}</code> <span className="text-neutral-500">{s.permission}</span></li>)}</ul>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

function Kpis({ data, sync, open, site }: { data: Data; sync: (weeks?: number) => void; open: (d: any) => void; site: Site }) {
  const snaps = data.kpis.slice(0, 8);
  const keys = Object.keys(data.metrics).filter((k) => snaps.some((s) => s.metrics?.[k] !== undefined));
  const latest = snaps[0];
  const lists: [string, string, string][] = [
    ["gsc.opportunities", "Search opportunities (position 7–20)", "impressions · avg. position"],
    ["ga4.topOrganicPages", "Top organic landing pages", "organic users"],
    ["gsc.gainers", "Pages gaining clicks", "clicks · change vs prior week"],
    ["gsc.losers", "Pages losing clicks", "clicks · change vs prior week"],
  ];
  const trend = [...data.kpis].slice(0, 26).reverse();
  const xs = trend.map((k) => weekLabel(k.weekStart));
  const m = (key: string) => trend.map((k) => k.metrics?.[key]);
  const hasAny = (...keys: string[]) => keys.some((key) => m(key).some((v) => v !== undefined));
  const chart = (title: string, sub: string, keys: [string, string, string][], source: string, opts: { zero?: boolean; invert?: boolean; format?: (v: number) => string } = {}) => (
    <Card title={title} sub={sub}>
      {!hasAny(...keys.map((k) => k[0])) ? (
        <Waiting what={source} />
      ) : (
        <>
          {keys.length > 1 && <Legend items={keys.map(([, label, color]) => ({ label, color }))} />}
          <LineChart x={xs} series={keys.map(([key, label, color]) => ({ key, label, color, values: m(key) }))} height={190} {...opts} />
        </>
      )}
    </Card>
  );
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-neutral-600">
          {latest ? <>Weekly snapshots of {SITES[site].host}, Monday–Sunday. Last sync {new Date(latest.syncedAt).toLocaleString()}.</> : `No data yet for ${SITES[site].host}. Once the service account can read its GA4 and Search Console (see Google access), click “Backfill 12 weeks”.`}
        </p>
        <div className="flex gap-2"><Btn kind="ghost" onClick={() => sync(12)}>Backfill 12 weeks</Btn><Btn onClick={() => sync(1)}>Sync now</Btn></div>
      </div>
      <GoogleAccess site={site} />
      {latest && Object.keys(latest.errors ?? {}).length > 0 && (
        <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-medium">Last sync of {SITES[site].host} could not read:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {Object.entries(latest.errors ?? {}).map(([k, e]) => (
              <li key={k}>
                <b>{k === "ga4" ? "Google Analytics" : k === "gsc" ? "Search Console" : k === "hubspot" ? "HubSpot" : k}</b>:{" "}
                {/sufficient permissions/i.test(e) ? "the service account is not a Viewer on this GA4 property (see Google access above)." : e}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label={`MQLs · ${SITES[site].short}`} metric="hubspot.mql" source="hubspot" data={data} />
        <Stat label={`SQLs · ${SITES[site].short}`} metric="hubspot.sql" source="hubspot" data={data} />
        <Stat label="Organic users" metric="ga4.organicUsers" source="ga4" data={data} />
        <Stat label="Search clicks" metric="gsc.clicks" source="gsc" data={data} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {chart(`MQLs and SQLs · ${SITES[site].name}`, `Contacts who first arrived on ${SITES[site].host} and became MQL / SQL that week`, [["hubspot.mql", "MQLs", C.blue], ["hubspot.sql", "SQLs", C.orange]], "HubSpot access")}
        {chart("MQLs by brand", "Both brands side by side, by the website the contact first arrived on", [["hubspot.mql.bolder", "Bolder Apps", C.blue], ["hubspot.mql.synergy", "Synergy Labs", C.orange]], "HubSpot access")}
        {chart("New contacts · both brands", "New HubSpot contacts per week (before MQL); HubSpot does not split these by website", [["hubspot.newContacts", "All contacts", C.blue], ["hubspot.newContactsOrganic", "From organic search", C.orange]], "HubSpot access")}
        {chart("Website users", "GA4, per week", [["ga4.users", "All users", C.blue], ["ga4.organicUsers", "Organic users", C.orange]], "Google Analytics access")}
        {chart("Sessions", "GA4, per week", [["ga4.sessions", "All sessions", C.blue], ["ga4.organicSessions", "Organic sessions", C.orange]], "Google Analytics access")}
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {chart("Search clicks", "Google Search Console", [["gsc.clicks", "Clicks", C.blue]], "Search Console access")}
        {chart("Impressions", "Google Search Console", [["gsc.impressions", "Impressions", C.blue]], "Search Console access")}
        {chart("Click-through rate", "Clicks ÷ impressions", [["gsc.ctr", "CTR", C.blue]], "Search Console access", { zero: false, format: pct })}
        {chart("Avg. position", "Lower is better (axis flipped)", [["gsc.position", "Position", C.blue]], "Search Console access", { zero: false, invert: true, format: (v) => v.toFixed(1) })}
      </div>

      {latest && (
        <div className="grid gap-4 md:grid-cols-2">
          {lists.map(([key, title, unit]) => (
            <Card key={key} title={title} sub={`Week of ${weekLabel(latest.weekStart)} · ${unit}`}>
              {!latest.lists?.[key]?.length ? <Empty>No data.</Empty> : (
                <HBars
                  rows={latest.lists[key].slice(0, 10)}
                  color={key === "gsc.losers" ? C.orange : C.blue}
                  format={compact}
                  note={(r) => r.change !== undefined && <span className="w-12 text-right text-neutral-500">{key === "gsc.opportunities" ? `#${r.change}` : `${r.change > 0 ? "+" : ""}${r.change}`}</span>}
                  action={(r) =>
                    key === "gsc.opportunities" ? (
                      <button className="rounded px-1.5 text-xs text-primary-green ring-1 ring-primary-green/30 hover:bg-neutral-50" onClick={() => open({ _type: "opsContent", kind: "new", status: "planned", week: addDays(THIS_WEEK, 7), title: r.label, keyword: r.label })}>+ plan</button>
                    ) : key === "gsc.losers" && r.label.startsWith("/blog/") ? (
                      <button className="rounded px-1.5 text-xs text-primary-green ring-1 ring-primary-green/30 hover:bg-neutral-50" onClick={() => open({ _type: "opsContent", kind: "refresh", status: "planned", week: addDays(THIS_WEEK, 7), title: `Refresh ${r.label}`, targetPath: r.label })}>+ refresh</button>
                    ) : null
                  }
                />
              )}
            </Card>
          ))}
        </div>
      )}

      <Card title="All numbers" sub="Last 8 weeks, with change vs the week before">
        {!snaps.length ? (
          <Empty>No data yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-xs text-neutral-500">
                  <th className="py-2 pr-4 font-medium">Metric</th>
                  {snaps.map((s) => <th key={s.weekStart} className="px-2 py-2 text-right font-medium">{weekLabel(s.weekStart)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {keys.map((k) => {
                  const def = data.metrics[k];
                  return (
                    <tr key={k}>
                      <td className="py-2 pr-4">{def.label}</td>
                      {snaps.map((s, i) => {
                        const v = s.metrics?.[k];
                        const prev = snaps[i + 1]?.metrics?.[k];
                        const ch = v !== undefined && prev ? (v - prev) / prev : undefined;
                        const good = ch !== undefined && (def.better === "down" ? ch < 0 : ch > 0);
                        return (
                          <td key={s.weekStart} className="px-2 py-2 text-right tabular-nums">
                            {fmt(v, def)}
                            {ch !== undefined && Math.abs(ch) >= 0.005 && <span className={`ml-1 text-[10px] ${good ? "text-emerald-700" : "text-red-700"}`}>{ch > 0 ? "▲" : "▼"}{Math.abs(ch * 100).toFixed(0)}%</span>}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Runs per day over the last 14 days, split into succeeded / failed. */
function ActivityChart({ runs }: { runs: BotRun[] }) {
  const days = Array.from({ length: 14 }, (_, i) => iso(new Date(Date.now() - (13 - i) * DAY)));
  const count = (ok: boolean) => days.map((d) => runs.filter((r) => r.ok === ok && r.startedAt.slice(0, 10) === d).length);
  const series: Series[] = [
    { key: "ok", label: "✓ Succeeded", color: C.blue, values: count(true) },
    { key: "fail", label: "✕ Failed", color: C.critical, values: count(false) },
  ];
  return (
    <>
      <Legend items={series} />
      <StackedBars x={days.map((d) => toDate(d).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }))} series={series} height={160} highlight={13} format={(v) => String(Math.round(v))} />
      <p className="mt-1 text-[11px] text-neutral-400">The log keeps the latest 60 entries, so older days may be incomplete.</p>
    </>
  );
}

function RunList({ runs }: { runs: BotRun[] }) {
  if (!runs.length) return <Empty>No activity yet.</Empty>;
  return (
    <ul className="divide-y divide-neutral-100 text-sm">
      {runs.map((r) => (
        <li key={r._id} className="flex items-start gap-3 py-2">
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.ok ? "bg-emerald-500" : "bg-red-500"}`} />
          <div className="min-w-0 flex-1">
            <p>{r.agent && <span className="mr-1.5 rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-violet-800">agent</span>}{r.summary}</p>
            {r.details && <p className="truncate text-xs text-neutral-500" title={r.details}>{r.details}</p>}
          </div>
          <div className="shrink-0 text-right text-xs text-neutral-500">
            <p>{r.job}{r.by ? ` · ${r.by}` : ""}</p>
            <p>{new Date(r.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}{r.costUsd ? ` · $${r.costUsd.toFixed(2)}` : ""}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---- Blogs: tracker, refresh queue, agent files ------------------------------------------

type BlogSource = "adaptify" | "redrover" | "vineyard" | "team";
const SOURCE_LABEL: Record<BlogSource, string> = { adaptify: "Adaptify", redrover: "Red Rover", vineyard: "Vineyard", team: "Team-sourced" };
const SOURCE_COLOR: Record<BlogSource | "none", string> = { adaptify: C.blue, redrover: C.orange, vineyard: C.violet, team: C.aqua, none: C.grey };
interface BlogPost { _id: string; site: "synergy" | "bolder"; slug: string; path: string; title: string; publishedAt?: string; source?: BlogSource; sourceBy?: string; refreshedAt?: string; views?: number; clicks?: number; impressions?: number; live?: boolean; refreshDue?: string; recent?: { week: string; views: number; clicks?: number }[] }
interface MonthBySource { site: "synergy" | "bolder"; month: string; source: BlogSource | "none"; views: number; clicks: number; impressions: number; posts: number }
type BlogMetric = "views" | "clicks" | "impressions";
const BLOG_METRIC: Record<BlogMetric, string> = { views: "Views (GA4)", clicks: "Search clicks", impressions: "Search impressions" };
interface InboxFile { _id: string; name: string; kind: string; content?: string | null; by: string; createdAt: string; status: "new" | "in-progress" | "done" | "skipped"; site?: "synergy" | "bolder"; postPath?: string; title?: string; handledBy?: string; handledAt?: string; note?: string; publishedUrl?: string }
const SITE_HOST = { synergy: "https://www.synergylabs.co", bolder: "https://www.bolderapps.com" } as const;
const SITE_NAME = { synergy: "Synergy", bolder: "Bolder" } as const;
const FILE_STATUS: Record<InboxFile["status"], string> = { new: "bg-orange-100 text-orange-800", "in-progress": "bg-blue-100 text-blue-800", done: "bg-emerald-100 text-emerald-800", skipped: "bg-neutral-100 text-neutral-600" };

function BlogsTab({ data, site, setToast }: { data: Data; site: Site; setToast: (s: string) => void }) {
  const [view, setView] = useState<"Tracker" | "Refresh queue" | "Files">(() => (location.hash.includes("refresh") ? "Refresh queue" : "Tracker"));
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [files, setFiles] = useState<InboxFile[]>([]);
  const [monthly, setMonthly] = useState<MonthBySource[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<{ posts: BlogPost[]; monthly?: MonthBySource[]; files: InboxFile[] }>("blogs").then((d) => { setPosts(d.posts.filter((p) => p.site === site)); setMonthly((d.monthly ?? []).filter((r) => r.site === site)); setFiles(d.files.filter((f) => (f.site ?? "synergy") === site)); }).catch((e) => setErr(e.message)), [site]);
  useEffect(() => void load(), [load]);

  const sync = async (weeks: number | "ytd") => {
    setBusy(true);
    setToast(weeks === "ytd" ? "Backfilling 2026 traffic in the background — reload in a couple of minutes…" : "Syncing the blog list and last week’s traffic…");
    try {
      const r = await api("blog-sync", { weeks });
      if (!r.started) {
        const failed = (r.traffic ?? []).filter((t: any) => !t.ok).map((t: any) => t.message);
        setToast(`${r.list.synergy} Synergy + ${r.list.bolder} Bolder posts${r.list.added ? ` (${r.list.added} new)` : ""}${failed.length ? ` · traffic: ${failed.join("; ")}` : " · traffic synced"}`);
      }
    } catch (e: any) {
      setToast(`Sync failed: ${e.message}`);
    }
    setBusy(false);
    load();
  };

  if (err) return <p className="rounded-lg bg-red-50 p-4 text-sm text-red-800">Could not load: {err}</p>;
  if (!posts) return <p className="text-sm text-neutral-500">Loading…</p>;
  const openFiles = files.filter((f) => f.kind === "blog-refresh" && (f.status === "new" || f.status === "in-progress")).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg bg-white p-1 ring-1 ring-black/[0.07]">
          {(["Tracker", "Refresh queue", "Files"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${view === v ? "bg-primary-green text-white" : "text-neutral-600 hover:bg-neutral-50"}`}>
              {v}{v === "Refresh queue" && openFiles > 0 && <span className="ml-1.5 rounded-full bg-orange-500 px-1.5 text-[10px] text-white">{openFiles}</span>}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Btn kind="ghost" disabled={busy} onClick={() => sync("ytd")}>Backfill 2026 traffic</Btn>
          <Btn disabled={busy} onClick={() => sync(1)}>Sync now</Btn>
        </div>
      </div>
      {!data.sources.ga4 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">Per-article traffic for {SITES[site].host} is waiting for GA4 access ({site === "bolder" ? "BOLDER_GA4_PROPERTY_ID" : "GA4_PROPERTY_ID"} in Vercel, and the service account as Viewer on that property). The post list and source tags work now.</p>}
      {view === "Tracker" && <BlogTracker site={site} posts={posts} monthly={monthly} reload={load} setToast={setToast} />}
      {view === "Refresh queue" && <RefreshQueue posts={posts} files={files} reload={load} setToast={setToast} />}
      {view === "Files" && <FilesList files={files} reload={load} setToast={setToast} />}
    </div>
  );
}

type TrafficPeriod = "all" | "4w" | "3m" | "ytd" | "custom";
const TRAFFIC_PERIOD: Record<TrafficPeriod, string> = { all: "All time", "4w": "Last 4 weeks", "3m": "Last 3 months", ytd: "This year", custom: "Custom dates…" };

function BlogTracker({ site, posts, monthly, reload, setToast }: { site: Site; posts: BlogPost[]; monthly: MonthBySource[]; reload: () => void; setToast: (s: string) => void }) {
  const year = THIS_WEEK.slice(0, 4);
  // Which weeks the Views / Clicks / Impressions columns add up.
  const [traffic, setTraffic] = useState<TrafficPeriod>("all");
  const [customFrom, setCustomFrom] = useState(addDays(TODAY, -28));
  const [customTo, setCustomTo] = useState(TODAY);
  const [totals, setTotals] = useState<Record<string, { views: number; clicks: number; impressions: number }> | null>(null);
  const [detail, setDetail] = useState<BlogPost | null>(null);
  const range: [string, string] | null =
    traffic === "4w" ? [addDays(THIS_WEEK, -28), TODAY]
    : traffic === "3m" ? [addDays(THIS_WEEK, -91), TODAY]
    : traffic === "ytd" ? [`${year}-01-01`, TODAY]
    : traffic === "custom" ? [customFrom, customTo]
    : null;
  useEffect(() => {
    setTotals(null);
    if (!range || range[0] > range[1]) return;
    api<{ totals: Record<string, { views: number; clicks: number; impressions: number }> }>(`blog-period?site=${site}&from=${range[0]}&to=${range[1]}`)
      .then((d) => setTotals(d.totals))
      .catch((e) => setToast(`Could not load that period: ${e.message}`));
  }, [site, range?.[0], range?.[1]]);
  const val = (p: BlogPost, k: BlogMetric): number | undefined => (range ? totals?.[p._id]?.[k] : p[k]);
  const [source, setSource] = useState<"" | BlogSource | "none">("");
  const [period, setPeriod] = useState<"year" | "all">("year");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(100);
  const [sort, setSort] = useState<"date" | BlogMetric>("date");
  const [metric, setMetric] = useState<BlogMetric>("clicks");

  const live = posts.filter((p) => p.live !== false);
  const shown = live
    .filter((p) => (!source || (source === "none" ? !p.source : p.source === source)) && (period === "all" || (p.publishedAt ?? "") >= `${year}-01-01`))
    .filter((p) => !q || `${p.title} ${p.path}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (sort === "date" ? (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") : (val(b, sort) ?? 0) - (val(a, sort) ?? 0)));
  const thisYear = live.filter((p) => (p.publishedAt ?? "") >= `${year}-01-01`);

  // Posts per month this year, stacked by source.
  const months = Array.from({ length: Number(THIS_WEEK.slice(5, 7)) }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const inScope = thisYear;
  const series: Series[] = ([...(Object.keys(SOURCE_LABEL) as BlogSource[]), "none"] as const).map((s) => ({
    key: s,
    label: s === "none" ? "Not tagged" : SOURCE_LABEL[s],
    color: SOURCE_COLOR[s],
    values: months.map((m) => inScope.filter((p) => p.publishedAt?.startsWith(m) && (s === "none" ? !p.source : p.source === s)).length),
  }));
  // Traffic per month by source (all posts, whenever published), for the chosen metric.
  const SOURCES = [...(Object.keys(SOURCE_LABEL) as BlogSource[]), "none"] as const;
  const trafficMonths = months.filter((m) => monthly.some((r) => r.month === m));
  const cellOf = (m: string, s: BlogSource | "none") => monthly.find((r) => r.month === m && r.source === s)?.[metric] ?? 0;
  const monthTotal = (m: string) => SOURCES.reduce((a, s) => a + cellOf(m, s), 0);
  const trafficSeries: Series[] = SOURCES.map((s) => ({ key: s, label: s === "none" ? "Not tagged" : SOURCE_LABEL[s], color: SOURCE_COLOR[s], values: trafficMonths.map((m) => cellOf(m, s)) }));
  const shownSources = SOURCES.filter((s) => trafficMonths.some((m) => cellOf(m, s) > 0));
  const change = (now: number, before: number) => (before ? (now - before) / before : undefined);
  const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const hasSearch = monthly.some((r) => r.impressions > 0);
  const monthlyCsv = () => {
    const head = ["Month", ...SOURCES.flatMap((s) => (["views", "clicks", "impressions"] as BlogMetric[]).map((k) => `${s === "none" ? "Not tagged" : SOURCE_LABEL[s]} ${BLOG_METRIC[k]}`))];
    const body = trafficMonths.map((m) => [m, ...SOURCES.flatMap((s) => (["views", "clicks", "impressions"] as BlogMetric[]).map((k) => monthly.find((r) => r.month === m && r.source === s)?.[k] ?? 0))].join(","));
    download(`blogs-by-source-monthly-${TODAY}.csv`, "\ufeff" + [head.map((h) => `"${h}"`).join(","), ...body].join("\r\n"));
  };

  const tag = async (p: BlogPost, value: string) => {
    try {
      await api("blog-source", { posts: [{ site: p.site, slug: p.slug, source: value || null }] });
      reload();
    } catch (e: any) {
      setToast(`Could not tag: ${e.message}`);
    }
  };
  const csv = () => {
    const cell = (x: unknown) => { const t = x === undefined || x === null ? "" : String(x); return /[",\n]/.test(t) || /^[=+\-@]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const when = range ? ` ${range[0]} to ${range[1]}` : "";
    const head = ["Site", "Title", "URL", "Published", "Source", `Views${when || " (tracked)"}`, `Search clicks${when}`, `Search impressions${when}`, "Refresh due"];
    const body = shown.map((p) => [SITE_NAME[p.site], p.title, SITE_HOST[p.site] + p.path, p.publishedAt, p.source ? SOURCE_LABEL[p.source] : "", val(p, "views") ?? "", val(p, "clicks") ?? "", val(p, "impressions") ?? "", p.refreshDue].map(cell).join(","));
    download(`blogs-${TODAY}.csv`, "﻿" + [head.join(","), ...body].join("\r\n"));
  };
  const tile = (label: string, value: ReactNode, sub: string) => (
    <div className="rounded-xl border border-black/[0.07] bg-white p-4"><p className="text-xs font-medium text-neutral-500">{label}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p><p className="text-xs text-neutral-500">{sub}</p></div>
  );

  return (
    <>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {tile(`Posts in ${year}`, thisYear.length, `${thisYear.filter((p) => p.source).length} tagged with a source`)}
        {tile("This month", thisYear.filter((p) => p.publishedAt?.startsWith(months[months.length - 1])).length, "published so far")}
        {tile("Not tagged", thisYear.filter((p) => !p.source).length, `of ${thisYear.length} posts this year`)}
        {tile("All posts", live.length, "live on the site")}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={`Posts per month, ${year}`} sub="By source" className="lg:col-span-2">
          <Legend items={series} />
          <StackedBars x={months.map((m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }))} series={series} height={180} format={(v) => String(Math.round(v))} />
        </Card>
        <Card title={`${BLOG_METRIC[metric]} by source, ${year}`} sub="All blog posts, whenever published">
          {trafficMonths.length ? (
            <HBars rows={shownSources.map((s) => ({ label: s === "none" ? "Not tagged" : SOURCE_LABEL[s], value: trafficMonths.reduce((a, m) => a + cellOf(m, s), 0) }))} color={C.blue} />
          ) : <Empty>No traffic yet: run “Backfill 2026 traffic”.</Empty>}
        </Card>
      </div>
      <Card
        title="Month over month, by source"
        sub={`Blog traffic each month by where the post came from. Views from GA4; clicks and impressions from Google Search Console. A week counts in the month its Thursday falls in.${hasSearch ? "" : " Search numbers appear after “Backfill 2026 traffic”."}`}
        action={
          <div className="flex gap-2">
            <div className="flex gap-1 rounded-lg bg-neutral-100 p-0.5 text-xs">
              {(Object.keys(BLOG_METRIC) as BlogMetric[]).map((k) => (
                <button key={k} onClick={() => setMetric(k)} className={`rounded-md px-2 py-1 font-medium ${metric === k ? "bg-white shadow-sm" : "text-neutral-600"}`}>{BLOG_METRIC[k]}</button>
              ))}
            </div>
            <Btn kind="ghost" onClick={monthlyCsv}>CSV</Btn>
          </div>
        }
      >
        {!trafficMonths.length ? <Empty>No traffic yet: run “Backfill 2026 traffic”.</Empty> : (
          <>
            <Legend items={trafficSeries.filter((s) => shownSources.includes(s.key as any))} />
            <StackedBars x={trafficMonths.map((m) => monthLabel(m).split(" ")[0])} series={trafficSeries.filter((s) => shownSources.includes(s.key as any))} height={180} />
            <div className="-mx-5 mt-4 overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500">
                  <tr>
                    <th className="py-2 pl-5 pr-2 text-left font-medium">Month</th>
                    {shownSources.map((s) => <th key={s} className="px-2 text-right font-medium">{s === "none" ? "Not tagged" : SOURCE_LABEL[s]}</th>)}
                    <th className="px-2 text-right font-medium">Total</th>
                    <th className="py-2 pl-2 pr-5 text-right font-medium">vs prev. month</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {[...trafficMonths].reverse().map((m) => {
                    const i = trafficMonths.indexOf(m);
                    const prev = i > 0 ? trafficMonths[i - 1] : undefined;
                    const ch = prev ? change(monthTotal(m), monthTotal(prev)) : undefined;
                    const partial = m === THIS_WEEK.slice(0, 7);
                    return (
                      <tr key={m}>
                        <td className="whitespace-nowrap py-1.5 pl-5 pr-2">{monthLabel(m)}{partial && <span className="ml-1 text-xs text-neutral-400">so far</span>}</td>
                        {shownSources.map((s) => {
                          const v = cellOf(m, s);
                          const c = prev ? change(v, cellOf(prev, s)) : undefined;
                          return (
                            <td key={s} className="px-2 text-right tabular-nums">
                              {v.toLocaleString()}
                              {c !== undefined && !partial && <span className={`ml-1 text-[11px] ${c >= 0 ? "text-emerald-700" : "text-red-700"}`}>{c >= 0 ? "+" : ""}{Math.round(c * 100)}%</span>}
                            </td>
                          );
                        })}
                        <td className="px-2 text-right font-medium tabular-nums">{monthTotal(m).toLocaleString()}</td>
                        <td className={`py-1.5 pl-2 pr-5 text-right tabular-nums ${ch === undefined || partial ? "text-neutral-400" : ch >= 0 ? "text-emerald-700" : "text-red-700"}`}>{ch === undefined || partial ? "–" : `${ch >= 0 ? "+" : ""}${Math.round(ch * 100)}%`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
      {detail && <PostDetail post={detail} onClose={() => setDetail(null)} />}
      <Card title="Every post" sub="Click a post for its numbers day by day, any dates, and the searches it shows up for. Source tags save as you pick them." action={<Btn kind="ghost" onClick={csv}>Download CSV</Btn>}>
        <div className="mb-3 flex flex-wrap gap-2 text-sm">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles…" className="min-w-[12rem] flex-1 rounded-lg border border-neutral-300 px-3 py-1.5" />
          <select value={source} onChange={(e) => setSource(e.target.value as any)} className="rounded-lg border border-neutral-300 px-2 py-1.5"><option value="">Any source</option>{Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="none">Not tagged</option></select>
          <select value={period} onChange={(e) => setPeriod(e.target.value as any)} className="rounded-lg border border-neutral-300 px-2 py-1.5"><option value="year">Published {year}</option><option value="all">All time</option></select>
          <select value={sort} onChange={(e) => setSort(e.target.value as any)} className="rounded-lg border border-neutral-300 px-2 py-1.5"><option value="date">Newest first</option><option value="views">Most viewed</option><option value="clicks">Most search clicks</option><option value="impressions">Most impressions</option></select>
          <select value={traffic} onChange={(e) => setTraffic(e.target.value as TrafficPeriod)} title="Which weeks the Views, Clicks and Impressions columns add up" className="rounded-lg border border-neutral-300 px-2 py-1.5">{(Object.keys(TRAFFIC_PERIOD) as TrafficPeriod[]).map((k) => <option key={k} value={k}>Traffic: {TRAFFIC_PERIOD[k]}</option>)}</select>
          {traffic === "custom" && (
            <span className="flex items-center gap-1">
              <input type="date" value={customFrom} max={customTo} onChange={(e) => e.target.value && setCustomFrom(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1" />
              <span className="text-neutral-400">to</span>
              <input type="date" value={customTo} min={customFrom} max={TODAY} onChange={(e) => e.target.value && setCustomTo(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1" />
            </span>
          )}
        </div>
        {range && <p className="mb-2 text-xs text-neutral-500">Views, clicks and impressions for the weeks of {range[0]} to {range[1]} (whole weeks, up to the last weekly sync).{!totals && " Loading…"}</p>}
        {!posts.length ? (
          <Empty>No posts yet. Click “Sync now” to load both sites’ blogs.</Empty>
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full min-w-[960px] text-sm">
              <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500">
                <tr><th className="py-2 pl-5 pr-2 text-left font-medium">Post</th><th className="px-2 text-left font-medium">Site</th><th className="px-2 text-left font-medium">Published</th><th className="px-2 text-left font-medium">Source</th><th className="px-2 text-right font-medium">Views</th><th className="px-2 text-right font-medium">Clicks</th><th className="px-2 text-right font-medium">Impressions</th><th className="px-2 font-medium">Clicks, last 4 wks</th><th className="py-2 pl-2 pr-5 text-left font-medium">Refresh due</th></tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {shown.slice(0, limit).map((p) => (
                  <tr key={p._id}>
                    <td className="max-w-[26rem] py-1.5 pl-5 pr-2">
                      <button onClick={() => setDetail(p)} className="line-clamp-2 text-left hover:text-primary-green hover:underline">{p.title}</button>
                      <a href={SITE_HOST[p.site] + p.path} target="_blank" rel="noreferrer" className="text-xs text-neutral-400 hover:underline">open post ↗</a>
                    </td>
                    <td className="px-2 text-xs text-neutral-600">{SITE_NAME[p.site]}</td>
                    <td className="whitespace-nowrap px-2 tabular-nums text-neutral-600">{p.publishedAt ?? "–"}</td>
                    <td className="px-2">
                      <select value={p.source ?? ""} onChange={(e) => tag(p, e.target.value)} title={p.sourceBy ? `Tagged by ${p.sourceBy}` : undefined} className={`rounded border px-1.5 py-0.5 text-xs ${p.source ? "border-neutral-200" : "border-dashed border-amber-400 text-amber-800"}`}>
                        <option value="">Not tagged</option>
                        {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </td>
                    <td className="px-2 text-right tabular-nums">{val(p, "views")?.toLocaleString() ?? "–"}</td>
                    <td className="px-2 text-right tabular-nums">{val(p, "clicks")?.toLocaleString() ?? "–"}</td>
                    <td className="px-2 text-right tabular-nums text-neutral-600">{val(p, "impressions")?.toLocaleString() ?? "–"}</td>
                    <td className="px-2">{p.recent?.some((r) => r.clicks != null) ? <Sparkline values={p.recent.map((r) => r.clicks ?? 0)} color={C.blue} /> : null}</td>
                    <td className={`whitespace-nowrap py-1.5 pl-2 pr-5 tabular-nums ${p.refreshDue && p.refreshDue <= TODAY ? "font-medium text-orange-700" : "text-neutral-500"}`}>{p.refreshDue ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length > limit && <div className="px-5 pt-3"><Btn kind="ghost" onClick={() => setLimit(limit + 200)}>Show more ({shown.length - limit} left)</Btn></div>}
            {!shown.length && <Empty>No posts match.</Empty>}
          </div>
        )}
      </Card>
    </>
  );
}

interface PostDetailData {
  days: { date: string; views?: number; users?: number; clicks?: number; impressions?: number; position?: number }[];
  queries: { query: string; clicks: number; impressions: number; position: number }[];
  sources: { gsc: boolean; ga4: boolean };
  errors: string[];
  weeks: { week: string; views?: number; clicks?: number; impressions?: number }[];
}

// Search Console keeps 16 months.
const GSC_OLDEST = addDays(TODAY, -480);

/** One post's numbers for any dates, live from Search Console and GA4. */
function PostDetail({ post, onClose }: { post: BlogPost; onClose: () => void }) {
  const published = post.publishedAt && post.publishedAt > GSC_OLDEST ? post.publishedAt : GSC_OLDEST;
  const clampFrom = (d: string) => (d < published ? published : d);
  const [from, setFrom] = useState(clampFrom(addDays(TODAY, -90)));
  const [to, setTo] = useState(TODAY);
  const [data, setData] = useState<PostDetailData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    setData(null);
    setErr("");
    if (from > to) return;
    const q = new URLSearchParams({ site: post.site, id: post._id, path: post.path, from, to });
    api<PostDetailData>(`blog-post?${q}`).then(setData).catch((e) => setErr(e.message));
  }, [from, to]);

  const presets: [string, string][] = [
    ["Last 28 days", clampFrom(addDays(TODAY, -28))],
    ["3 months", clampFrom(addDays(TODAY, -91))],
    ["6 months", clampFrom(addDays(TODAY, -182))],
    ["12 months", clampFrom(addDays(TODAY, -365))],
    ["Since published", published],
  ];
  // Short-lived posts clip several presets to the same start: light up one.
  const activePreset = to === TODAY ? presets.findIndex(([, start]) => start === from) : -1;

  // Live data when Google answered; otherwise the stored weekly numbers.
  const live = data && (data.sources.gsc || data.sources.ga4);
  const span = Math.round((toDate(to).getTime() - toDate(from).getTime()) / DAY) + 1;
  const weekly = !live || span > 120;
  type Row = { key: string; views: number; clicks: number; impressions: number; posImpr: number };
  const rows: Row[] = [];
  if (data) {
    const bucket = new Map<string, Row>();
    const put = (key: string, r: { views?: number; clicks?: number; impressions?: number; position?: number }) => {
      const b = bucket.get(key) ?? { key, views: 0, clicks: 0, impressions: 0, posImpr: 0 };
      b.views += r.views ?? 0;
      b.clicks += r.clicks ?? 0;
      b.impressions += r.impressions ?? 0;
      b.posImpr += (r.position ?? 0) * (r.impressions ?? 0);
      bucket.set(key, b);
    };
    // Every day / week in the range gets a row, so quiet days show as 0.
    // Search Console runs 2-3 days behind: stop at its last day.
    const last = live ? data.days.reduce((m, d) => (d.date > m ? d.date : m), from) : to;
    for (let d = from; d <= last; d = addDays(d, weekly ? 7 : 1)) bucket.set(weekly ? mondayOf(d) : d, { key: weekly ? mondayOf(d) : d, views: 0, clicks: 0, impressions: 0, posImpr: 0 });
    if (live) for (const d of data.days) put(weekly ? mondayOf(d.date) : d.date, d);
    else for (const w of data.weeks) if (w.week >= mondayOf(from) && w.week <= to) put(w.week, w);
    rows.push(...[...bucket.values()].sort((a, b) => a.key.localeCompare(b.key)));
  }
  const sum = (k: "views" | "clicks" | "impressions") => rows.reduce((a, r) => a + r[k], 0);
  const impressions = sum("impressions");
  const clicks = sum("clicks");
  const position = impressions ? rows.reduce((a, r) => a + r.posImpr, 0) / impressions : undefined;
  const label = (k: string) => new Date(`${k}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  const csv = () => {
    const head = [weekly ? "Week of" : "Date", "Views", "Search clicks", "Search impressions", "Avg position"];
    const body = rows.map((r) => [r.key, r.views, r.clicks, r.impressions, r.impressions ? (r.posImpr / r.impressions).toFixed(1) : ""].join(","));
    const qs = data?.queries.length ? ["", "Search query,Clicks,Impressions,Avg position", ...data.queries.map((q) => `"${q.query.replace(/"/g, '""')}",${q.clicks},${q.impressions},${q.position.toFixed(1)}`)] : [];
    download(`${post.slug}-${from}-to-${to}.csv`, "﻿" + [head.join(","), ...body, ...qs].join("\r\n"));
  };

  const tile = (name: string, value: string, sub?: string) => (
    <div className="rounded-xl border border-black/[0.07] p-3"><p className="text-xs text-neutral-500">{name}</p><p className="text-xl font-semibold tabular-nums">{value}</p>{sub && <p className="text-[11px] text-neutral-400">{sub}</p>}</div>
  );

  return (
    <Modal title={post.title} onClose={onClose} wide>
      <div className="-mt-2 mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500">
        <span>{SITE_NAME[post.site]}</span>
        <span>Published {post.publishedAt ?? "–"}</span>
        <span>{post.source ? SOURCE_LABEL[post.source] : "Not tagged"}</span>
        <a href={SITE_HOST[post.site] + post.path} target="_blank" rel="noreferrer" className="hover:underline">{post.path} ↗</a>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {presets.map(([name, start], i) => (
          <button key={name} onClick={() => { setFrom(start); setTo(TODAY); }} className={`rounded-lg px-2.5 py-1 ${i === activePreset ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200"}`}>{name}</button>
        ))}
        <span className="ml-auto flex items-center gap-1">
          <input type="date" value={from} min={GSC_OLDEST} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1" />
          <span className="text-neutral-400">to</span>
          <input type="date" value={to} min={from} max={TODAY} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg border border-neutral-300 px-2 py-1" />
          <Btn kind="ghost" onClick={csv} disabled={!rows.length}>CSV</Btn>
        </span>
      </div>
      {err && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{err}</p>}
      {!data && !err && <Empty>Asking Google…</Empty>}
      {data && (
        <>
          {!!data.errors.length && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{data.errors.join(" · ")}{!live && " — showing the stored weekly numbers instead."}</p>}
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {tile("Views", sum("views").toLocaleString(), data.sources.ga4 || !live ? "GA4" : "GA4 not available")}
            {tile("Search clicks", clicks.toLocaleString(), "Search Console")}
            {tile("Impressions", impressions.toLocaleString(), "Search Console")}
            {tile("Click rate", impressions ? `${((clicks / impressions) * 100).toFixed(1)}%` : "–", "clicks ÷ impressions")}
            {tile("Avg position", position ? position.toFixed(1) : "–", "in Google results")}
          </div>
          {rows.length ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <p className="mb-1 text-xs font-medium text-neutral-500">Impressions {weekly ? "per week" : "per day"}</p>
                <LineChart x={rows.map((r) => label(r.key))} series={[{ key: "impressions", label: "Impressions", color: C.violet, values: rows.map((r) => r.impressions) }]} height={170} />
              </div>
              <div>
                <p className="mb-1 text-xs font-medium text-neutral-500">Clicks and views {weekly ? "per week" : "per day"}</p>
                <Legend items={[{ label: "Search clicks", color: C.blue }, { label: "Views", color: C.aqua }]} />
                <LineChart x={rows.map((r) => label(r.key))} series={[{ key: "clicks", label: "Search clicks", color: C.blue, values: rows.map((r) => r.clicks) }, { key: "views", label: "Views", color: C.aqua, values: rows.map((r) => r.views) }]} height={150} />
              </div>
            </div>
          ) : <Empty>No numbers for these dates.</Empty>}
          {live && (
            <div className="mt-5">
              <p className="mb-2 text-sm font-medium">Searches it showed up for <span className="font-normal text-neutral-500">({data.queries.length === 100 ? "top 100" : data.queries.length}; Google hides rare searches)</span></p>
              {data.queries.length ? (
                <div className="max-h-80 overflow-y-auto rounded-lg border border-neutral-100">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-neutral-50 text-xs text-neutral-500"><tr><th className="py-1.5 pl-3 text-left font-medium">Search</th><th className="px-2 text-right font-medium">Clicks</th><th className="px-2 text-right font-medium">Impressions</th><th className="px-2 text-right font-medium">Click rate</th><th className="py-1.5 pl-2 pr-3 text-right font-medium">Position</th></tr></thead>
                    <tbody className="divide-y divide-neutral-100">
                      {data.queries.map((q) => (
                        <tr key={q.query}><td className="py-1 pl-3">{q.query}</td><td className="px-2 text-right tabular-nums">{q.clicks}</td><td className="px-2 text-right tabular-nums">{q.impressions.toLocaleString()}</td><td className="px-2 text-right tabular-nums text-neutral-600">{q.impressions ? `${((q.clicks / q.impressions) * 100).toFixed(1)}%` : "–"}</td><td className="py-1 pl-2 pr-3 text-right tabular-nums text-neutral-600">{q.position.toFixed(1)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty>No searches with enough volume for Google to report.</Empty>}
            </div>
          )}
          <p className="mt-4 text-xs text-neutral-400">{live ? "Live from Google: Search Console (all versions of the URL) and GA4. Search Console runs 2–3 days behind." : "Stored weekly numbers from the Monday sync."}{weekly && live ? " Ranges over 4 months are shown by week." : ""}</p>
        </>
      )}
    </Modal>
  );
}

function RefreshQueue({ posts, files, reload, setToast }: { posts: BlogPost[]; files: InboxFile[]; reload: () => void; setToast: (s: string) => void }) {
  const [openFile, setOpenFile] = useState<InboxFile | null>(null);
  const soon = iso(new Date(Date.now() + 7 * DAY));
  const briefs = files.filter((f) => f.kind === "blog-refresh");
  const queued = new Set(briefs.filter((f) => f.status === "new" || f.status === "in-progress").map((f) => f.postPath));
  const due = posts.filter((p) => p.live !== false && p.refreshDue && p.refreshDue <= soon).sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  const newThisWeek = due.filter((p) => p.refreshDue! > iso(new Date(Date.now() - 7 * DAY)));

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Refresh briefs" sub="Dropped as .md files by Andrew’s Claude (or added by hand). Mark done when the refresh is live — that resets the post’s 11-month clock." className="lg:col-span-2">
          {!briefs.length ? <Empty>No briefs yet. They arrive here as blog-refresh-*.md files.</Empty> : (
            <ul className="divide-y divide-neutral-100">
              {briefs.map((f) => <FileRow key={f._id} f={f} onOpen={() => setOpenFile(f)} reload={reload} setToast={setToast} />)}
            </ul>
          )}
        </Card>
        <Card title="Hitting 11 months" sub="Published or last refreshed 11+ months ago (or within the next 7 days), most viewed first">
          <p className="mb-2 text-sm text-neutral-600"><b>{due.length}</b> due · <b>{newThisWeek.length}</b> new this week · <b>{due.filter((p) => queued.has(p.path)).length}</b> have a brief</p>
          <ul className="max-h-[32rem] divide-y divide-neutral-100 overflow-y-auto text-sm">
            {due.slice(0, 150).map((p) => (
              <li key={p._id} className="flex items-start gap-2 py-1.5">
                <span className="min-w-0 flex-1">
                  <a className="line-clamp-2 hover:underline" href={SITE_HOST[p.site] + p.path} target="_blank" rel="noreferrer">{p.title}</a>
                  <span className="text-xs text-neutral-500">{SITE_NAME[p.site]} · due {p.refreshDue}{p.views != null ? ` · ${p.views.toLocaleString()} views` : ""}</span>
                </span>
                {queued.has(p.path) && <span className="shrink-0 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-800">brief</span>}
              </li>
            ))}
            {!due.length && <Empty>Nothing due.</Empty>}
          </ul>
        </Card>
      </div>
      {openFile && <FileModal f={openFile} onClose={() => setOpenFile(null)} />}
    </>
  );
}

function FileRow({ f, onOpen, reload, setToast }: { f: InboxFile; onOpen: () => void; reload: () => void; setToast: (s: string) => void }) {
  const set = async (status: InboxFile["status"]) => {
    let note: string | null = "";
    let publishedUrl = "";
    if (status === "done" && f.kind === "blog-refresh") publishedUrl = prompt("Link to the refreshed post (optional)", f.postPath ? `${SITE_HOST[f.site ?? "synergy"]}${f.postPath}` : "") ?? "";
    if (status === "skipped") {
      note = prompt("Why skip it? (optional)");
      if (note === null) return;
    }
    try {
      await api("file-status", { id: f._id, status, note, publishedUrl });
      reload();
    } catch (e: any) {
      setToast(`Could not update: ${e.message}`);
    }
  };
  return (
    <li className="flex flex-wrap items-center gap-3 py-2 text-sm">
      <button className="min-w-0 flex-1 text-left" onClick={onOpen}>
        <span className="font-medium hover:underline">{f.title || f.name}</span>
        <span className="block text-xs text-neutral-500">{f.name} · {f.by} · {new Date(f.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}{f.postPath ? ` · ${f.postPath}` : ""}{f.handledBy && f.status !== "new" ? ` · ${f.status} by ${f.handledBy}` : ""}{f.note ? ` · “${f.note}”` : ""}</span>
      </button>
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${FILE_STATUS[f.status]}`}>{f.status}</span>
      <select value="" onChange={(e) => e.target.value && set(e.target.value as InboxFile["status"])} className="rounded border border-neutral-200 px-1.5 py-0.5 text-xs" aria-label="Change status">
        <option value="">Move to…</option>
        {(["new", "in-progress", "done", "skipped"] as const).filter((s) => s !== f.status).map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
    </li>
  );
}

function FileModal({ f, onClose }: { f: InboxFile; onClose: () => void }) {
  const [content, setContent] = useState<string | null>(f.content ?? null);
  useEffect(() => {
    if (content === null) api<InboxFile>(`file?id=${encodeURIComponent(f._id)}`).then((d) => setContent(d.content ?? "")).catch((e) => setContent(`Could not load: ${e.message}`));
  }, [f._id]);
  return (
    <Modal title={f.title || f.name} onClose={onClose} wide>
      <p className="mb-3 text-xs text-neutral-500">{f.name} · dropped by {f.by} on {new Date(f.createdAt).toLocaleString()}{f.postPath && <> · <a className="underline" href={`${SITE_HOST[f.site ?? "synergy"]}${f.postPath}`} target="_blank" rel="noreferrer">{f.postPath}</a></>}</p>
      <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-4 font-mono text-[13px] leading-relaxed text-neutral-800">{content ?? "Loading…"}</pre>
      <div className="mt-3 flex justify-end"><Btn kind="ghost" onClick={() => content && download(f.name.endsWith(".md") ? f.name : `${f.name}.md`, content)}>Download .md</Btn></div>
    </Modal>
  );
}

function FilesList({ files, reload, setToast }: { files: InboxFile[]; reload: () => void; setToast: (s: string) => void }) {
  const [openFile, setOpenFile] = useState<InboxFile | null>(null);
  const upload = async (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      try {
        await api("file", { name: file.name, content: await file.text() });
      } catch (e: any) {
        setToast(`${file.name}: ${e.message}`);
      }
    }
    reload();
  };
  return (
    <Card
      title="Files from agents"
      sub="Every .md file dropped through the agent API (or added here). Blog refresh briefs also show in the Refresh queue."
      action={<label className="cursor-pointer rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 ring-1 ring-neutral-200 hover:bg-neutral-50">Add .md<input type="file" accept=".md,text/markdown,text/plain" multiple className="hidden" onChange={(e) => upload(e.target.files)} /></label>}
    >
      {!files.length ? <Empty>No files yet.</Empty> : <ul className="divide-y divide-neutral-100">{files.map((f) => <FileRow key={f._id} f={f} onOpen={() => setOpenFile(f)} reload={reload} setToast={setToast} />)}</ul>}
      {openFile && <FileModal f={openFile} onClose={() => setOpenFile(null)} />}
    </Card>
  );
}

// ---- Requests (the request board) ---------------------------------------------------

type ReqStatus = "intake" | "draft" | "staging" | "live" | "pushback";
type ReqImpact = "high" | "medium" | "pushback";
type ReqPerson = "Pavel" | "Andrew" | "Shawn" | "Tulkin" | "Chris";
type ReqSite = "synergy" | "bolder" | "both";
interface ReqEvent { _key: string; at: string; by: string; field: string; from?: string; to?: string; note?: string }
interface OpsRequest {
  _id: string; _type: "opsRequest"; number: number; title: string; details?: string; site: ReqSite; requester: ReqPerson; source: "form" | "pin" | "agent" | "slack";
  sourceUrl?: string; pinId?: string; impact: ReqImpact; impactWhy?: string; status: ReqStatus; owner: ReqPerson; waitingOn?: ReqPerson; waitingSince?: string;
  wantedBy?: string; eta?: string; stagingUrl?: string; liveUrl?: string; prUrl?: string; createdAt: string; createdBy: string; liveAt?: string; pushedBackAt?: string;
  history?: ReqEvent[]; comments?: Comment[]; images?: string[];
}
const REQ_COLS: [ReqStatus, string][] = [["intake", "To do"], ["draft", "In progress"], ["staging", "Review"], ["live", "Done"], ["pushback", "Declined"]];
/** History written before the stages were renamed (Dec 2026) still has the old names. */
const OLD_STAGE: Record<string, string> = { Intake: "To do", Draft: "In progress", Staging: "Review", Live: "Done", Pushback: "Declined" };
const REQ_STATUS_LABEL = Object.fromEntries(REQ_COLS) as Record<ReqStatus, string>;
const REQ_PEOPLE: ReqPerson[] = ["Pavel", "Andrew", "Shawn", "Tulkin", "Chris"];
const REQ_IMPACT: Record<ReqImpact, { label: string; cls: string }> = {
  high: { label: "High", cls: "bg-red-50 text-red-800 ring-red-200" },
  medium: { label: "Medium", cls: "bg-amber-50 text-amber-900 ring-amber-200" },
  pushback: { label: "Declined", cls: "bg-neutral-100 text-neutral-600 ring-neutral-300" },
};
const REQ_SITE_LABEL: Record<ReqSite, string> = { synergy: "Synergy", bolder: "Bolder", both: "Both sites" };
const REQ_WAIT_DAYS = 3;
const reqWorkingDays = (fromIso: string) => {
  const d = new Date(fromIso); d.setUTCHours(0, 0, 0, 0);
  const end = new Date(); end.setUTCHours(0, 0, 0, 0);
  let n = 0;
  while (d < end) { d.setUTCDate(d.getUTCDate() + 1); if (d.getUTCDay() % 6 !== 0) n++; }
  return n;
};
const reqOpen = (r: OpsRequest) => r.status !== "live" && r.status !== "pushback";
const reqLate = (r: OpsRequest) => reqOpen(r) && !!r.eta && r.eta < TODAY;
const reqStuck = (r: OpsRequest) => reqOpen(r) && !!r.waitingOn && !!r.waitingSince && reqWorkingDays(r.waitingSince) >= REQ_WAIT_DAYS;
const shortDay = (s?: string) => (s ? toDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "");
const SiteDot = ({ site }: { site: ReqSite }) =>
  site === "both"
    ? <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: `linear-gradient(90deg, ${SITES.synergy.secondary} 50%, ${SITES.bolder.primary} 50%)` }} />
    : <Dot color={site === "bolder" ? SITES.bolder.primary : SITES.synergy.secondary} />;
/** Board colours per status. Live uses the site's own green/orange. */
const REQ_STATUS_META: Record<ReqStatus, { color: string; tint: string; text: string }> = {
  intake: { color: "#ea580c", tint: "bg-orange-50", text: "text-orange-800" },
  draft: { color: "#2563eb", tint: "bg-blue-50", text: "text-blue-800" },
  staging: { color: "#7c3aed", tint: "bg-violet-50", text: "text-violet-800" },
  live: { color: "var(--color-secondary-green)", tint: "bg-emerald-50", text: "text-emerald-800" },
  pushback: { color: "#737373", tint: "bg-neutral-100", text: "text-neutral-700" },
};
/** One colour per team member: solid on avatars and the legend, a light tint on the tasks they own. */
const PERSON_COLOR: Record<ReqPerson, string> = { Pavel: "#4f46e5", Andrew: "#15803d", Shawn: "#b45309", Tulkin: "#be185d", Chris: "#0e7490" };
const personTint = (p: string, pct: number) => `color-mix(in srgb, ${PERSON_COLOR[p as ReqPerson] ?? "#737373"} ${pct}%, white)`;

/** Small stroke icons (24px grid), so the board needs no icon library. */
const ICONS: Record<string, ReactNode> = {
  kanban: <><rect x="3" y="4" width="7" height="15" rx="1.5" /><rect x="14" y="4" width="7" height="9" rx="1.5" /></>,
  list: <><path d="M8 6h13M8 12h13M8 18h13" /><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></>,
  table: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M3 15h18M9 10v10" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
  comment: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />,
  sort: <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />,
  filter: <path d="M3 5h18l-7 8.5V19l-4 2v-7.5L3 5Z" />,
  dots: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  flag: <path d="M5 21V4m0 0h11l-2 4 2 4H5" />,
  grip: <><circle cx="9" cy="6" r=".8" /><circle cx="15" cy="6" r=".8" /><circle cx="9" cy="12" r=".8" /><circle cx="15" cy="12" r=".8" /><circle cx="9" cy="18" r=".8" /><circle cx="15" cy="18" r=".8" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  sync: <path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></>,
};
const Ic = ({ n, className = "h-4 w-4" }: { n: keyof typeof ICONS; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden="true">{ICONS[n]}</svg>
);

/** A symbol per stage, so each column reads at a glance: inbox, pencil, eye, check, undo. */
const STATUS_GLYPH: Record<ReqStatus, ReactNode> = {
  intake: <><path d="M3 13h5l1.5 3h5L16 13h5" /><path d="M5 5h14l2 8v6H3v-6l2-8Z" /></>,
  draft: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />,
  staging: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  live: <path d="m5 12.5 4.5 4.5L19 7" />,
  pushback: <><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></>,
};
/** Bolder's board marks a status with a plain dot instead of a flag. */
const BOLDER_STATUS_DOT: Record<ReqStatus, string> = { intake: "#111111", draft: "#a3a3a3", staging: "#f97316", live: "#22c55e", pushback: "#d4d4d4" };

/** The round coloured flag that marks a status (column headers, list groups, pills); a dot on Bolder. */
const StatusIcon = ({ s, size = 20 }: { s: ReqStatus; size?: number }) => useBolder() ? (
  <span className="inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}><span className="h-2.5 w-2.5 rounded-full" style={{ background: BOLDER_STATUS_DOT[s] }} /></span>
) : (
  <span className="inline-flex shrink-0 items-center justify-center rounded-full text-white" style={{ background: REQ_STATUS_META[s].color, width: size, height: size }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" className="h-[58%] w-[58%]" aria-hidden="true">{STATUS_GLYPH[s]}</svg>
  </span>
);
function StatusPill({ s }: { s: ReqStatus }) {
  const bolder = useBolder();
  return (
  <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${bolder ? "bg-neutral-100 text-neutral-800" : `${REQ_STATUS_META[s].tint} ${REQ_STATUS_META[s].text}`}`}>
    <span className="h-1.5 w-1.5 rounded-full" style={{ background: bolder ? BOLDER_STATUS_DOT[s] : REQ_STATUS_META[s].color }} />{REQ_STATUS_LABEL[s]}
  </span>
  );
}
/** A soft pill with a leading dot, as on the cards. */
const Tag = ({ cls, dot, children, title }: { cls: string; dot?: string | ReactNode; children: ReactNode; title?: string }) => (
  <span title={title} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>
    {typeof dot === "string" ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} /> : dot}{children}
  </span>
);
const IMPACT_TAG: Record<ReqImpact, { cls: string; dot: string }> = {
  high: { cls: "bg-red-50 text-red-700", dot: "#dc2626" },
  medium: { cls: "bg-amber-50 text-amber-800", dot: "#d97706" },
  pushback: { cls: "bg-neutral-100 text-neutral-600", dot: "#a3a3a3" },
};
const ImpactChip = ({ impact }: { impact: ReqImpact }) => <Tag cls={IMPACT_TAG[impact].cls} dot={IMPACT_TAG[impact].dot} title="Lead-gen impact">{REQ_IMPACT[impact].label}</Tag>;
const SiteTag = ({ site }: { site: ReqSite }) => (
  <Tag cls={useBolder() ? "bg-neutral-100 text-neutral-800" : site === "bolder" ? "bg-orange-50 text-orange-800" : site === "synergy" ? "bg-emerald-50 text-emerald-800" : "bg-neutral-100 text-neutral-700"} dot={<SiteDot site={site} />}>{REQ_SITE_LABEL[site]}</Tag>
);

function Avatar({ name, role, size = 26 }: { name: string; role?: string; size?: number }) {
  return (
    <span title={role ? `${role}: ${name}` : name} className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ring-2 ring-white" style={{ background: PERSON_COLOR[name as ReqPerson] ?? "#525252", width: size, height: size, fontSize: size * 0.4 }}>
      {name[0]}
    </span>
  );
}
/** Owner, requester and whoever it waits on, once each. */
function People({ r, size }: { r: OpsRequest; size?: number }) {
  const seen = new Map<string, string[]>();
  for (const [p, role] of [[r.owner, "Owner"], [r.requester, "Asked by"], [r.waitingOn, "Waiting on"]] as const) if (p) seen.set(p, [...(seen.get(p) ?? []), role]);
  return <span className="flex -space-x-1">{[...seen].map(([p, roles]) => <Avatar key={p} name={p} role={roles.join(", ")} size={size} />)}</span>;
}

const reqDueText = (r: OpsRequest) =>
  r.status === "live" ? `Done ${shortDay(r.liveAt?.slice(0, 10))}` : r.status === "pushback" ? "Declined" : r.eta ? `Due ${shortDay(r.eta)}` : r.wantedBy ? `Wanted ${shortDay(r.wantedBy)}` : "No ETA";

/** A small menu that closes on an outside click or Escape. */
function Popover({ button, children, align = "right", label }: { button: (open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <div onClick={(e) => { e.stopPropagation(); setOpen(!open); }} aria-label={label} aria-expanded={open}>{button(open)}</div>
      {open && <div onClick={(e) => e.stopPropagation()} className={`absolute top-full z-30 mt-1.5 min-w-[200px] rounded-xl border border-black/[0.08] bg-white p-1.5 shadow-lg ${align === "right" ? "right-0" : "left-0"}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
const menuItem = "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-neutral-700 hover:bg-neutral-100 disabled:opacity-40";

/** "Move to…" menu: the keyboard and touch way to do what dragging does. */
const MoveMenu = ({ r, onMove, onOpen }: { r: OpsRequest; onMove: (to: ReqStatus) => void; onOpen: () => void }) => (
  <Popover label={`Actions for R-${r.number}`} button={() => <button className="-mr-1 rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700" aria-label={`Actions for R-${r.number}`}><Ic n="dots" className="h-5 w-5" /></button>}>
    {(close) => (
      <>
        <button className={menuItem} onClick={() => { close(); onOpen(); }}>Open</button>
        <p className="px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Move to</p>
        {REQ_COLS.map(([k, l]) => <button key={k} className={menuItem} disabled={k === r.status} onClick={() => { close(); onMove(k); }}><StatusIcon s={k} size={16} />{l}</button>)}
      </>
    )}
  </Popover>
);

type DragProps = { dragging: boolean; onDragStart: () => void; onDragEnd: () => void };

function RequestCard({ r, onOpen, onMove, drag }: { r: OpsRequest; onOpen: () => void; onMove: (to: ReqStatus) => void; drag: DragProps }) {
  const late = reqLate(r);
  const stuck = reqStuck(r);
  const comments = r.comments?.length ?? 0;
  return (
    <div
      draggable
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", r._id); e.dataTransfer.effectAllowed = "move"; drag.onDragStart(); }}
      onDragEnd={drag.onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), onOpen())}
      tabIndex={0}
      role="button"
      aria-label={`R-${r.number} ${r.title}`}
      style={{ background: personTint(r.owner, 9), borderColor: late || stuck ? undefined : personTint(r.owner, 26) }}
      className={`group cursor-grab rounded-xl border text-left shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-primary-green active:cursor-grabbing ${drag.dragging ? "rotate-1 opacity-40" : ""} ${late || stuck ? "border-red-300" : ""}`}
    >
      {!!r.images?.length && <img src={`${r.images[0]}?w=600&h=300&fit=crop`} alt="" loading="lazy" draggable={false} className="h-32 w-full rounded-t-xl object-cover" />}
      <div className="p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="font-semibold leading-snug text-neutral-900">{r.title}</p>
          <MoveMenu r={r} onMove={onMove} onOpen={onOpen} />
        </div>
        {r.details?.trim() && <p className="mt-1 line-clamp-2 text-sm text-neutral-600">{r.details.trim()}</p>}
        <div className="mt-3 flex flex-wrap gap-1.5">
          <ImpactChip impact={r.impact} />
          <SiteTag site={r.site} />
          {r.source === "pin" && <Tag cls="bg-sky-50 text-sky-700" dot="#0284c7" title="From an on-site pin">Pin</Tag>}
          {r.source === "slack" && <Tag cls="bg-fuchsia-50 text-fuchsia-700" dot="#a21caf">Slack</Tag>}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-neutral-600">
          <span className={`inline-flex items-center gap-1.5 ${late ? "font-semibold text-red-700" : ""}`}><Ic n="calendar" />{late ? `Late · was ${shortDay(r.eta)}` : reqDueText(r)}</span>
          {r.waitingOn && <span className={`inline-flex items-center gap-1 text-xs ${stuck ? "font-semibold text-red-700" : "text-neutral-500"}`}><Ic n="clock" className="h-3.5 w-3.5" />{r.waitingOn} · {reqWorkingDays(r.waitingSince ?? r.createdAt)}d</span>}
        </div>
      </div>
      <div className="flex items-center justify-between border-t border-black/[0.06] px-4 py-2.5">
        <People r={r} />
        <span className="flex items-center gap-3 text-sm text-neutral-500">
          <span className="text-xs text-neutral-500">R-{r.number}</span>
          {(r.images?.length ?? 0) > 1 && <span className="inline-flex items-center gap-1" title="Images"><Ic n="image" />{r.images!.length}</span>}
          {(r.prUrl || r.stagingUrl || r.liveUrl) && <span title="Has links"><Ic n="link" /></span>}
          {!!comments && <span className="inline-flex items-center gap-1"><Ic n="comment" />{comments}</span>}
        </span>
      </div>
    </div>
  );
}

/** Shrinks big pictures in the browser (longest side 2000px, JPEG) so uploads stay under Vercel's body limit. */
async function imageDataUrl(file: File): Promise<string> {
  const read = () => new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = bad; r.readAsDataURL(file); });
  if (/^image\/(png|jpeg|webp|gif)$/.test(file.type) && file.size < 2_500_000) return read();
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** Pictures on a task: pick files, paste or drop them; click one to open it full size. */
function ImagesField({ images, onChange, disabled }: { images: string[]; onChange: (next: string[]) => Promise<unknown> | void; disabled?: boolean }) {
  const [uploading, setUploading] = useState(0);
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const add = async (files: FileList | File[] | null) => {
    const list = [...(files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    setErr(""); setUploading(list.length);
    try {
      const urls: string[] = [];
      for (const f of list) urls.push((await api<{ url: string }>("image", { dataUrl: await imageDataUrl(f) })).url);
      await onChange([...images, ...urls].slice(0, 12));
    } catch (e: any) { setErr(e.message); } finally { setUploading(0); }
  };
  return (
    <div
      onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); void add(f); } }}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}
      className={`rounded-xl border-2 border-dashed p-3 transition ${over ? "border-primary-green/50 bg-primary-green/[0.04]" : "border-neutral-200"}`}
    >
      <div className="flex flex-wrap gap-2">
        {images.map((u) => (
          <div key={u} className="group relative">
            <a href={u} target="_blank" rel="noreferrer"><img src={`${u}?w=240&h=160&fit=crop`} alt="" className="h-20 w-[120px] rounded-lg object-cover ring-1 ring-neutral-200" /></a>
            {!disabled && <button onClick={() => void onChange(images.filter((x) => x !== u))} className="absolute -right-1.5 -top-1.5 hidden h-6 w-6 items-center justify-center rounded-full bg-neutral-900 text-sm text-white shadow group-hover:flex" aria-label="Remove image">×</button>}
          </div>
        ))}
        {uploading > 0 && Array.from({ length: uploading }, (_, i) => <div key={i} className="h-20 w-[120px] animate-pulse rounded-lg bg-neutral-100" />)}
        <label className={`flex h-20 w-[120px] cursor-pointer flex-col items-center justify-center gap-1 rounded-lg bg-neutral-50 text-xs text-neutral-500 ring-1 ring-neutral-200 hover:bg-neutral-100 ${disabled || images.length >= 12 ? "pointer-events-none opacity-50" : ""}`}>
          <Ic n="plus" className="h-4 w-4" />Add images
          <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      <p className="mt-2 text-xs text-neutral-400">Pick, paste (⌘V) or drop images here. Pins bring their screenshot automatically.</p>
      {err && <p className="mt-1 text-xs text-red-700">{err}</p>}
    </div>
  );
}

const reqInput = "w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm";
const historyText = (e: ReqEvent) => {
  const label: Record<string, string> = { status: "Status", eta: "ETA", impact: "Impact", waitingOn: "Waiting on", owner: "Owner", site: "Site" };
  if (e.field === "created") return e.note ?? "Created";
  const name = (v?: string) => (e.field === "status" || e.field === "impact" ? OLD_STAGE[v ?? ""] ?? v : v) ?? "—";
  return `${label[e.field] ?? e.field}: ${name(e.from)} → ${name(e.to)}`;
};

/** A status change that needs something first: an ETA, a reason or the live URL. */
type ReqMove = { to: ReqStatus; eta: string; note: string; liveUrl: string };

function RequestPanel({ item, onClose, onSaved, setToast }: { item: OpsRequest; onClose: () => void; onSaved: () => void; setToast: (s: string) => void }) {
  const [r, setR] = useState(item);
  const [busy, setBusy] = useState(false);
  const [move, setMove] = useState<ReqMove | null>(null);
  const [etaDraft, setEtaDraft] = useState<{ eta: string; note: string } | null>(null);
  const [waitDraft, setWaitDraft] = useState<{ who: string; note: string } | null>(null);
  const save = async (fields: Record<string, unknown>) => {
    setBusy(true);
    try {
      setR(await api<OpsRequest>("request-update", { _id: r._id, ...fields }));
      onSaved();
      return true;
    } catch (e: any) {
      setToast(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const startMove = (to: ReqStatus) => {
    if (to === r.status) return;
    const needsEta = to !== "intake" && to !== "pushback" && !r.eta;
    const needs = needsEta || to === "pushback" || (to === "live" && !r.liveUrl);
    if (!needs) return void save({ status: to });
    setMove({ to, eta: r.eta ?? "", note: "", liveUrl: r.liveUrl ?? (r.sourceUrl && !/feedback=/.test(r.sourceUrl) && !/slack\.com/.test(r.sourceUrl) ? r.sourceUrl : "") });
  };
  const confirmMove = async () => {
    if (!move) return;
    const ok = await save({ status: move.to, ...(move.eta && move.eta !== r.eta ? { eta: move.eta } : {}), ...(move.note ? { note: move.note, ...(move.to === "pushback" ? { impactWhy: move.note } : {}) } : {}), ...(move.liveUrl ? { liveUrl: move.liveUrl } : {}) });
    if (ok) setMove(null);
  };
  const history = [...(r.history ?? [])].reverse();
  const field = (label: string, child: ReactNode) => <label className="block text-sm"><span className="mb-1 block text-neutral-600">{label}</span>{child}</label>;
  const urlField = (k: "sourceUrl" | "stagingUrl" | "liveUrl" | "prUrl", label: string) =>
    field(label, <input className={reqInput} defaultValue={r[k] ?? ""} placeholder="https://…" onBlur={(e) => e.target.value.trim() !== (r[k] ?? "") && save({ [k]: e.target.value.trim() })} />);

  return (
    <Modal title={`R-${r.number}`} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[1fr_300px]">
        <div className="min-w-0">
          <input className="w-full rounded-lg border border-transparent px-2 py-1 font-display text-2xl hover:border-neutral-200 focus:border-neutral-300" defaultValue={r.title} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== r.title && save({ title: e.target.value.trim() })} aria-label="Title" />
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Status">
            {REQ_COLS.map(([k, l]) => (
              <button key={k} disabled={busy} onClick={() => startMove(k)} className={`rounded-lg px-3 py-1.5 text-sm font-medium ring-1 transition ${r.status === k ? "bg-primary-green text-white ring-primary-green" : "bg-white text-neutral-700 ring-neutral-200 hover:bg-neutral-50"}`}>{l}</button>
            ))}
          </div>
          {move && (
            <div className="mt-3 space-y-2 rounded-xl bg-amber-50 p-3 text-sm">
              <p className="font-medium text-amber-900">Move to {REQ_STATUS_LABEL[move.to]}</p>
              {move.to !== "intake" && move.to !== "pushback" && !r.eta && field("ETA (required)", <input type="date" className={reqInput} value={move.eta} onChange={(e) => setMove({ ...move, eta: e.target.value })} />)}
              {move.to === "pushback" && field("Why are we not doing it? (the requester sees this)", <textarea rows={2} className={reqInput} value={move.note} onChange={(e) => setMove({ ...move, note: e.target.value })} placeholder="No lead path; About gets 1% of form starts" />)}
              {move.to === "live" && !r.liveUrl && field("Live link (optional: add it for website changes)", <input className={reqInput} value={move.liveUrl} onChange={(e) => setMove({ ...move, liveUrl: e.target.value })} placeholder="https://www.synergylabs.co/…" />)}
              <div className="flex gap-2">
                <Btn disabled={busy || (move.to === "pushback" && !move.note.trim()) || (move.to !== "intake" && move.to !== "pushback" && !r.eta && !move.eta)} onClick={confirmMove}>Move</Btn>
                <Btn kind="ghost" onClick={() => setMove(null)}>Cancel</Btn>
              </div>
            </div>
          )}
          {r.status === "pushback" && r.impactWhy && <p className="mt-3 rounded-lg bg-neutral-50 px-3 py-2 text-sm"><b>Declined:</b> {r.impactWhy}</p>}
          <div className="mt-4">
            {field("Details", <textarea rows={5} className={reqInput} defaultValue={r.details ?? ""} onBlur={(e) => e.target.value !== (r.details ?? "") && save({ details: e.target.value })} />)}
          </div>
          <div className="mt-3 text-sm"><span className="mb-1 block text-neutral-600">Images</span><ImagesField images={r.images ?? []} disabled={busy} onChange={(images) => save({ images })} /></div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {urlField("sourceUrl", "Page or Slack link")}
            {urlField("stagingUrl", "Review link (staging page or document)")}
            {urlField("liveUrl", "Live link")}
            {urlField("prUrl", "Pull request")}
          </div>
          <Comments doc={r} onSaved={onSaved} />
          <div className="mt-6 border-t border-neutral-100 pt-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-500">History</p>
            <ol className="space-y-2 border-l-2 border-neutral-100 pl-4 text-sm">
              {history.map((e) => (
                <li key={e._key}>
                  <p>{historyText(e)}{e.note && e.field !== "created" ? <span className="text-neutral-600">: {e.note}</span> : null}</p>
                  <p className="text-xs text-neutral-400">{new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} · {e.by}</p>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <div className="space-y-3">
          {field("Lead-gen impact",
            <select className={reqInput} value={r.impact} disabled={busy} onChange={(e) => (e.target.value === "pushback" ? startMove("pushback") : save({ impact: e.target.value }))}>
              <option value="high">High</option><option value="medium">Medium</option><option value="pushback">Declined</option>
            </select>)}
          {field("Site",
            <select className={reqInput} value={r.site} disabled={busy} onChange={(e) => save({ site: e.target.value })}>
              <option value="synergy">Synergy</option><option value="bolder">Bolder</option><option value="both">Both sites</option>
            </select>)}
          {field("ETA", etaDraft ? (
            <div className="space-y-2 rounded-lg bg-amber-50 p-2">
              <input type="date" className={reqInput} value={etaDraft.eta} onChange={(e) => setEtaDraft({ ...etaDraft, eta: e.target.value })} />
              {r.eta && (!etaDraft.eta || etaDraft.eta > r.eta) && <input className={reqInput} placeholder="Why does it move? (required)" value={etaDraft.note} onChange={(e) => setEtaDraft({ ...etaDraft, note: e.target.value })} />}
              <div className="flex gap-2">
                <Btn disabled={busy || (!!r.eta && (!etaDraft.eta || etaDraft.eta > r.eta) && !etaDraft.note.trim())} onClick={async () => (await save({ eta: etaDraft.eta, note: etaDraft.note })) && setEtaDraft(null)}>Save</Btn>
                <Btn kind="ghost" onClick={() => setEtaDraft(null)}>Cancel</Btn>
              </div>
            </div>
          ) : (
            <button className={`${reqInput} text-left ${reqLate(r) ? "font-semibold text-red-700" : ""}`} onClick={() => setEtaDraft({ eta: r.eta ?? "", note: "" })}>{r.eta ? `${shortDay(r.eta)}${reqLate(r) ? " · late" : ""}` : "Set an ETA…"}</button>
          ))}
          {field("Waiting on", waitDraft ? (
            <div className="space-y-2 rounded-lg bg-neutral-50 p-2">
              <select className={reqInput} value={waitDraft.who} onChange={(e) => setWaitDraft({ ...waitDraft, who: e.target.value })}>
                <option value="">Nobody</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}
              </select>
              <input className={reqInput} placeholder="For what? (optional)" value={waitDraft.note} onChange={(e) => setWaitDraft({ ...waitDraft, note: e.target.value })} />
              <div className="flex gap-2">
                <Btn disabled={busy} onClick={async () => (await save({ waitingOn: waitDraft.who, note: waitDraft.note })) && setWaitDraft(null)}>Save</Btn>
                <Btn kind="ghost" onClick={() => setWaitDraft(null)}>Cancel</Btn>
              </div>
            </div>
          ) : (
            <button disabled={!reqOpen(r)} className={`${reqInput} text-left disabled:text-neutral-400 ${reqStuck(r) ? "font-semibold text-red-700" : ""}`} onClick={() => setWaitDraft({ who: r.waitingOn ?? "", note: "" })}>
              {r.waitingOn ? `${r.waitingOn} · ${reqWorkingDays(r.waitingSince ?? r.createdAt)} working day(s)` : "Nobody"}
            </button>
          ))}
          {field("Requester", <select className={reqInput} value={r.requester} disabled={busy} onChange={(e) => save({ requester: e.target.value })}>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>)}
          {field("Owner", <select className={reqInput} value={r.owner} disabled={busy} onChange={(e) => save({ owner: e.target.value })}>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>)}
          {field("Wanted by", <input type="date" className={reqInput} defaultValue={r.wantedBy ?? ""} onBlur={(e) => e.target.value !== (r.wantedBy ?? "") && save({ wantedBy: e.target.value })} />)}
          {r.sourceUrl && <a href={r.sourceUrl} target="_blank" rel="noreferrer" className="block rounded-lg bg-primary-green px-3 py-2 text-center text-sm font-medium text-white hover:bg-secondary-green">{r.source === "pin" ? "Open the pin on the page ↗" : "Open link ↗"}</a>}
          <p className="text-xs text-neutral-500">Filed by {r.createdBy} {new Date(r.createdAt).toLocaleDateString()} · from {r.source}</p>
          <Btn kind="danger" onClick={async () => { if (confirm(`Delete R-${r.number}? Its history goes too.`)) { await api("delete", { _id: r._id }); onSaved(); onClose(); } }}>Delete</Btn>
        </div>
      </div>
    </Modal>
  );
}

function NewRequest({ site, user, onClose, onCreated }: { site: Site; user: string; onClose: () => void; onCreated: (r: OpsRequest) => void }) {
  const [v, setV] = useState<Record<string, any>>({ site, impact: "high", requester: REQ_PEOPLE.includes(user as ReqPerson) ? user : "Pavel" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const submit = async () => {
    setBusy(true); setErr("");
    try { onCreated(await api<OpsRequest>("request-create", v)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="New task" onClose={onClose}>
      <Form
        value={v}
        onChange={setV}
        fields={[
          { k: "title", label: "What's needed" },
          { k: "site", label: "Site", type: "select", options: [["synergy", "Synergy"], ["bolder", "Bolder"], ["both", "Both sites"]] },
          { k: "impact", label: "Lead-gen impact", type: "select", options: [["high", "High: brings leads"], ["medium", "Medium"]] },
          { k: "requester", label: "Whose ask", type: "select", options: REQ_PEOPLE.map((p) => [p, p] as [string, string]) },
          { k: "wantedBy", label: "Needed by", type: "date" },
          { k: "sourceUrl", label: "Page or Slack link (https://…)" },
          { k: "details", label: "Details", type: "textarea" },
        ]}
      />
      <div className="mt-3 text-sm"><span className="mb-1 block text-neutral-600">Images</span><ImagesField images={v.images ?? []} onChange={(images) => setV((cur) => ({ ...cur, images }))} /></div>
      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}
      <div className="mt-4 flex gap-2"><Btn disabled={busy || !String(v.title ?? "").trim()} onClick={submit}>Add task</Btn><Btn kind="ghost" onClick={onClose}>Cancel</Btn></div>
    </Modal>
  );
}

interface FridayData { weekStart: string; shipped: OpsRequest[]; staging: OpsRequest[]; blocked: { person: string; items: (OpsRequest & { days: number })[] }[]; late: OpsRequest[]; added: OpsRequest[]; pushedBack: OpsRequest[]; open: number; text: string }

function FridayModal({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const [d, setD] = useState<FridayData | null>(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => void api<FridayData>("friday").then(setD).catch((e) => setErr(e.message)), []);
  const row = (r: OpsRequest, extra?: ReactNode) => (
    <li key={r._id}><button className="text-left hover:underline" onClick={() => onOpen(r._id)}><SiteDot site={r.site} /> R-{r.number} {r.title}</button>{extra && <span className="text-neutral-500"> · {extra}</span>}</li>
  );
  const sec = (title: string, items: ReactNode[], tone = "") => items.length ? (
    <div><p className={`mb-1 text-sm font-semibold ${tone}`}>{title}</p><ul className="space-y-1 text-sm">{items}</ul></div>
  ) : null;
  return (
    <Modal title={d ? `Friday sync · week of ${shortDay(d.weekStart)}` : "Friday sync"} onClose={onClose} wide>
      {err && <p className="text-sm text-red-700">{err}</p>}
      {!d && !err && <p className="text-sm text-neutral-500">Loading…</p>}
      {d && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[["Done", d.shipped.length], ["In review", d.staging.length], ["Late", d.late.length], ["Open", d.open]].map(([l, n]) => (
              <div key={l as string} className="rounded-xl bg-neutral-50 p-3"><p className="text-xs text-neutral-500">{l}</p><p className={`text-2xl font-semibold ${l === "Late" && n ? "text-red-700" : ""}`}>{n}</p></div>
            ))}
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            {sec(`Done this week (${d.shipped.length})`, d.shipped.map((r) => row(r, r.liveUrl ? <a className="underline" href={r.liveUrl} target="_blank" rel="noreferrer">live ↗</a> : undefined)))}
            {sec(`In review (${d.staging.length})`, d.staging.map((r) => row(r, r.eta ? `ETA ${shortDay(r.eta)}` : undefined)))}
            {sec(`Late (${d.late.length})`, d.late.map((r) => row(r, `ETA was ${shortDay(r.eta)}`)), "text-red-700")}
            {d.blocked.map((b) => <Fragment key={b.person}>{sec(`Waiting on ${b.person} (${b.items.length})`, b.items.map((r) => row(r, <span className={r.days >= REQ_WAIT_DAYS ? "font-semibold text-red-700" : ""}>{r.days} working day{r.days === 1 ? "" : "s"}</span>)))}</Fragment>)}
            {sec(`Declined this week (${d.pushedBack.length})`, d.pushedBack.map((r) => row(r, r.impactWhy)))}
            {sec(`New this week (${d.added.length})`, d.added.map((r) => row(r, `from ${r.requester}`)))}
          </div>
          {!d.shipped.length && !d.staging.length && !d.late.length && !d.blocked.length && !d.added.length && <Empty>Nothing on the board this week yet.</Empty>}
          <div className="mt-6 border-t border-neutral-100 pt-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500">For Slack</p>
              <Btn kind="ghost" onClick={async () => { try { await navigator.clipboard.writeText(d.text); setCopied(true); } catch { setCopied(false); } }}>{copied ? "Copied" : "Copy"}</Btn>
            </div>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-neutral-50 p-3 text-xs">{d.text}</pre>
          </div>
        </>
      )}
    </Modal>
  );
}

/** What to ask for on a status change. The server enforces the ETA and the reason; the live link is optional. */
const moveNeeds = (r: OpsRequest, to: ReqStatus) => ({
  eta: to !== "intake" && to !== "pushback" && !r.eta,
  note: to === "pushback",
  liveUrl: to === "live" && !r.liveUrl,
});
const guessLiveUrl = (r: OpsRequest) => r.liveUrl ?? (r.sourceUrl && !/feedback=/.test(r.sourceUrl) && !/slack\.com/.test(r.sourceUrl) ? r.sourceUrl : "");

/** Asks for the ETA, reason or live URL a dropped card needs, then moves it. */
function MoveDialog({ r, to, onClose, onDone }: { r: OpsRequest; to: ReqStatus; onClose: () => void; onDone: () => void }) {
  const need = moveNeeds(r, to);
  const [m, setM] = useState({ eta: r.eta ?? "", note: "", liveUrl: guessLiveUrl(r) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ok = (!need.eta || !!m.eta) && (!need.note || !!m.note.trim());
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      await api("request-update", { _id: r._id, status: to, ...(need.eta ? { eta: m.eta } : {}), ...(m.note.trim() ? { note: m.note.trim(), ...(to === "pushback" ? { impactWhy: m.note.trim() } : {}) } : {}), ...(need.liveUrl && m.liveUrl.trim() ? { liveUrl: m.liveUrl.trim() } : {}) });
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={`Move R-${r.number} to ${REQ_STATUS_LABEL[to]}`} onClose={onClose}>
      <div className="mb-4 flex items-center gap-2 text-sm text-neutral-600"><StatusPill s={r.status} /><span>→</span><StatusPill s={to} /><span className="truncate">{r.title}</span></div>
      <div className="space-y-3">
        {need.eta && <label className="block text-sm"><span className="mb-1 block text-neutral-600">ETA (needed to leave To do)</span><input type="date" autoFocus className={reqInput} value={m.eta} onChange={(e) => setM({ ...m, eta: e.target.value })} /></label>}
        {need.note && <label className="block text-sm"><span className="mb-1 block text-neutral-600">Why are we not doing it? (the requester sees this)</span><textarea rows={2} autoFocus className={reqInput} value={m.note} onChange={(e) => setM({ ...m, note: e.target.value })} placeholder="No lead path; About gets 1% of form starts" /></label>}
        {need.liveUrl && <label className="block text-sm"><span className="mb-1 block text-neutral-600">Live link (optional: add it for website changes)</span><input autoFocus={!need.eta} className={reqInput} value={m.liveUrl} onChange={(e) => setM({ ...m, liveUrl: e.target.value })} placeholder="https://www.synergylabs.co/…" /></label>}
      </div>
      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}
      <div className="mt-5 flex gap-2"><Btn disabled={busy || !ok} onClick={submit}>Move</Btn><Btn kind="ghost" onClick={onClose}>Cancel</Btn></div>
    </Modal>
  );
}

type ReqView = "kanban" | "list" | "table";
type ReqSort = "priority" | "eta" | "newest" | "oldest" | "waiting";
const REQ_SORTS: [ReqSort, string][] = [["priority", "Priority (late, high impact, ETA)"], ["eta", "ETA, soonest first"], ["waiting", "Waiting longest"], ["newest", "Newest first"], ["oldest", "Oldest first"]];
const byPriority = (a: OpsRequest, b: OpsRequest) =>
  Number(reqLate(b)) - Number(reqLate(a)) || Number(reqStuck(b)) - Number(reqStuck(a)) || Number(b.impact === "high") - Number(a.impact === "high") || (a.eta ?? "9").localeCompare(b.eta ?? "9") || b.number - a.number;
const REQ_SORTERS: Record<ReqSort, (a: OpsRequest, b: OpsRequest) => number> = {
  priority: byPriority,
  eta: (a, b) => (a.eta ?? "9").localeCompare(b.eta ?? "9") || byPriority(a, b),
  waiting: (a, b) => (a.waitingOn ? a.waitingSince ?? a.createdAt : "9").localeCompare(b.waitingOn ? b.waitingSince ?? b.createdAt : "9") || byPriority(a, b),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
};
type TableCol = "number" | "title" | "status" | "impact" | "site" | "owner" | "waitingOn" | "eta" | "requester" | "age";
const TABLE_COLS: [TableCol, string][] = [["number", "#"], ["title", "Task"], ["status", "Status"], ["impact", "Impact"], ["site", "Site"], ["owner", "Owner"], ["waitingOn", "Waiting on"], ["eta", "ETA"], ["requester", "Asked by"], ["age", "Age"]];
const STATUS_RANK: Record<ReqStatus, number> = { intake: 0, draft: 1, staging: 2, pushback: 3, live: 4 };
const IMPACT_RANK: Record<ReqImpact, number> = { high: 0, medium: 1, pushback: 2 };
const tableValue = (r: OpsRequest, c: TableCol): string | number =>
  c === "status" ? STATUS_RANK[r.status] : c === "impact" ? IMPACT_RANK[r.impact] : c === "age" ? -Date.parse(r.createdAt) : c === "eta" ? r.eta ?? "9" : c === "number" ? r.number : String(r[c] ?? "~");

function RequestsTab({ data, site, user, reload, setToast }: { data: Data; site: Site; user: string; reload: () => void; setToast: (s: string) => void }) {
  const bolder = site === "bolder";
  const stored = <T extends string>(k: string, ok: readonly T[], def: T): T => { try { const v = localStorage.getItem(k) as T; return ok.includes(v) ? v : def; } catch { return def; } };
  const [view, setView] = useState<ReqView>(() => { const v = stored("ops.requests.view", ["kanban", "list", "table", "board"] as const, "kanban"); return v === "board" ? "kanban" : v; });
  const [sort, setSort] = useState<ReqSort>(() => stored("ops.requests.sort", REQ_SORTS.map(([k]) => k), "priority"));
  const [status, setStatus] = useState<ReqStatus | "">("");
  const [f, setF] = useState({ impact: "", site: "", owner: "", waiting: "", requester: "" });
  const [q, setQ] = useState("");
  // "#synergy/Tasks/R-52" (links from the Slack bot and emails) opens that task.
  const [openId, setOpenId] = useState<string | null>(() => {
    const m = /\/Tasks\/R-(\d+)$/i.exec(decodeURIComponent(location.hash));
    return m ? (data.requests ?? []).find((r) => r.number === Number(m[1]))?._id ?? null : null;
  });
  const [adding, setAdding] = useState<ReqStatus | null>(null);
  const [friday, setFriday] = useState(false);
  const [showOldLive, setShowOldLive] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<ReqStatus | null>(null);
  const [moving, setMoving] = useState<{ r: OpsRequest; to: ReqStatus } | null>(null);
  const [moved, setMoved] = useState<Record<string, ReqStatus>>({});
  const [collapsed, setCollapsed] = useState<Partial<Record<ReqStatus, boolean>>>({ pushback: true });
  const [tableSort, setTableSort] = useState<{ c: TableCol; dir: 1 | -1 } | null>(null);
  useEffect(() => { try { localStorage.setItem("ops.requests.view", view); localStorage.setItem("ops.requests.sort", sort); } catch {} }, [view, sort]);
  // Fresh data from the server replaces the optimistic moves.
  useEffect(() => setMoved({}), [data.requests]);

  const all = (data.requests ?? []).map((r) => (moved[r._id] ? { ...r, status: moved[r._id] } : r));
  const twoWeeksAgo = new Date(Date.now() - 14 * DAY).toISOString();
  // Everything but the owner filter, so the team legend can count each person's tasks.
  const anyOwner = all.filter((r) =>
    (!f.impact || r.impact === f.impact) && (!f.site || r.site === f.site) && (!f.waiting || r.waitingOn === f.waiting) && (!f.requester || r.requester === f.requester) &&
    (!q || `r-${r.number} ${r.number} ${r.title} ${r.details ?? ""}`.toLowerCase().includes(q.toLowerCase())) &&
    (showOldLive || status === "live" || r.status !== "live" || (r.liveAt ?? r.createdAt) >= twoWeeksAgo)
  );
  const filtered = anyOwner.filter((r) => !f.owner || r.owner === f.owner);
  const list = filtered.filter((r) => !status || r.status === status);
  const inCol = (k: ReqStatus) => list.filter((r) => r.status === k).sort(k === "live" && sort === "priority" ? (a, b) => (b.liveAt ?? "").localeCompare(a.liveAt ?? "") : REQ_SORTERS[sort]);
  const cols = REQ_COLS.filter(([k]) => !status || k === status);
  const opened = all.find((r) => r._id === openId);
  const late = all.filter(reqLate).length;
  const stuck = all.filter(reqStuck).length;
  const activeFilters = Object.values(f).filter(Boolean).length + Number(showOldLive);
  const hasOldLive = all.some((r) => r.status === "live" && (r.liveAt ?? r.createdAt) < twoWeeksAgo);

  /** Drag, menu and column "+" all land here. Moves that need nothing else happen at once. */
  const move = async (r: OpsRequest, to: ReqStatus) => {
    if (r.status === to) return;
    const need = moveNeeds(r, to);
    if (need.eta || need.note || need.liveUrl) return setMoving({ r, to });
    setMoved((m) => ({ ...m, [r._id]: to }));
    try {
      await api("request-update", { _id: r._id, status: to });
      setToast(`R-${r.number} → ${REQ_STATUS_LABEL[to]}`);
      reload();
    } catch (e: any) {
      setMoved((m) => { const { [r._id]: _, ...rest } = m; return rest; });
      setToast(e.message);
    }
  };
  const dropOn = (k: ReqStatus) => ({
    onDragOver: (e: ReactDragEvent) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (overCol !== k) setOverCol(k); },
    onDragLeave: (e: ReactDragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOverCol((c) => (c === k ? null : c)); },
    onDrop: (e: ReactDragEvent) => {
      e.preventDefault();
      const r = all.find((x) => x._id === (e.dataTransfer.getData("text/plain") || dragId));
      setOverCol(null); setDragId(null);
      if (r) void move(r, k);
    },
  });
  const drag = (r: OpsRequest): DragProps => ({ dragging: dragId === r._id, onDragStart: () => setDragId(r._id), onDragEnd: () => { setDragId(null); setOverCol(null); } });
  const card = (r: OpsRequest) => <RequestCard key={r._id} r={r} onOpen={() => setOpenId(r._id)} onMove={(to) => void move(r, to)} drag={drag(r)} />;

  const sel = "w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-1.5 text-sm";
  const toolBtn = (on: boolean) => `inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-medium transition ${on ? "border-primary-green/40 bg-primary-green/[0.06] text-primary-green" : "border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"}`;
  const tableRows = [...list].sort(tableSort ? (a, b) => { const x = tableValue(a, tableSort.c), y = tableValue(b, tableSort.c); return (x < y ? -1 : x > y ? 1 : 0) * tableSort.dir || byPriority(a, b); } : (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || REQ_SORTERS[sort](a, b));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([
          ["Open", all.filter(reqOpen).length, "", "intake"],
          ["High impact, open", all.filter((r) => reqOpen(r) && r.impact === "high").length, bolder ? "text-primary-green" : "", "draft"],
          ["Late", late, late ? "text-red-700" : "", "staging"],
          [`Waiting ${REQ_WAIT_DAYS}+ working days`, stuck, stuck ? "text-red-700" : "", "pushback"],
        ] as [string, number, string, ReqStatus][]).map(([l, n, tone]) => (
          <div key={l} className={`rounded-2xl border border-black/[0.07] bg-white ${bolder ? "px-5 py-4" : "px-4 py-3"}`}><p className={`font-medium text-neutral-500 ${bolder ? "text-sm" : "text-xs"}`}>{l}</p><p className={`mt-0.5 ${bolder ? "text-3xl font-extrabold tracking-tight" : "text-2xl font-semibold"} ${tone}`}>{n}</p></div>
        ))}
      </div>

      <section className="rounded-2xl border border-black/[0.07] bg-white">
        {/* Views and actions */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-100 px-5 pt-3">
          <div role="tablist" aria-label="View" className="flex gap-1">
            {([["kanban", "Kanban"], ["list", "List"], ["table", "Table"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`-mb-px inline-flex items-center gap-2 border-b-2 px-3 pb-3 pt-2 text-sm font-medium transition ${view === k ? "border-primary-green text-neutral-900" : "border-transparent text-neutral-500 hover:text-neutral-800"}`}>
                <Ic n={k} className={`h-4 w-4 ${view === k ? "text-primary-green" : ""}`} />{l}
              </button>
            ))}
          </div>
          <div className="flex gap-2 pb-3">
            <button className={toolBtn(false)} onClick={() => setFriday(true)}><Ic n="sync" />Friday sync</button>
            <button className="inline-flex items-center gap-2 rounded-xl bg-primary-green px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-secondary-green" onClick={() => setAdding("intake")}><Ic n="plus" />Add task</button>
          </div>
        </div>

        {/* Who has which colour; click a name to see only their tasks */}
        <div role="group" aria-label="Task colours by owner" className="flex flex-wrap items-center gap-2 border-b border-neutral-100 px-5 py-3">
          <span className="mr-1 text-xs font-medium text-neutral-500">Owner</span>
          {REQ_PEOPLE.map((p) => {
            const on = f.owner === p;
            return (
              <button key={p} aria-pressed={on} title={on ? "Show everyone's tasks" : `Show only ${p}'s tasks`} onClick={() => setF({ ...f, owner: on ? "" : p })}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium text-neutral-800 transition hover:shadow-sm ${f.owner && !on ? "opacity-50" : ""}`}
                style={{ background: personTint(p, on ? 20 : 9), borderColor: on ? PERSON_COLOR[p] : personTint(p, 26) }}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: PERSON_COLOR[p] }} />{p}
                <span className="text-xs font-normal text-neutral-600">{anyOwner.filter((r) => r.owner === p && (!status || r.status === status)).length}</span>
              </button>
            );
          })}
        </div>

        {/* Search, status pills, sort, filter */}
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <label className="relative min-w-[200px] flex-1 sm:max-w-xs">
            <Ic n="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
            <input type="search" className={`w-full rounded-xl border py-2 pl-9 pr-3 text-sm ${bolder ? "border-transparent bg-neutral-100" : "border-neutral-200 bg-white"} placeholder:text-neutral-400 focus:border-primary-green/50 focus:outline-none focus:ring-2 focus:ring-primary-green/10`} placeholder="Search tasks…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search tasks" />
          </label>
          <span className="hidden h-6 w-px bg-neutral-200 sm:block" />
          <div role="radiogroup" aria-label="Status" className="flex flex-wrap gap-1">
            {([["", "All tasks"], ...REQ_COLS] as [ReqStatus | "", string][]).map(([k, l]) => {
              const n = k ? filtered.filter((r) => r.status === k).length : filtered.length;
              return (
                <button key={k || "all"} role="radio" aria-checked={status === k} onClick={() => setStatus(k)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition ${status === k ? (bolder ? "bg-neutral-900 text-white" : "bg-neutral-900/[0.06] text-neutral-900") : "text-neutral-500 hover:text-neutral-800"}`}>
                  {l}<span className={`text-xs font-normal ${status === k && bolder ? "text-white/60" : "text-neutral-400"}`}>{n}</span>
                </button>
              );
            })}
          </div>
          <div className="ml-auto flex gap-2">
            <Popover label="Sort by" button={() => <button className={toolBtn(sort !== "priority")}><Ic n="sort" />Sort by</button>}>
              {(close) => REQ_SORTS.map(([k, l]) => <button key={k} className={`${menuItem} ${sort === k ? "font-semibold text-neutral-900" : ""}`} onClick={() => { setSort(k); setTableSort(null); close(); }}><span className="w-3">{sort === k ? "✓" : ""}</span>{l}</button>)}
            </Popover>
            <Popover label="Filter" button={() => <button className={toolBtn(activeFilters > 0)}><Ic n="filter" />Filter{activeFilters > 0 && <span className="rounded-full bg-primary-green px-1.5 text-[11px] text-white">{activeFilters}</span>}</button>}>
              {() => (
                <div className="w-64 space-y-2.5 p-1.5">
                  {([
                    ["impact", "Impact", [["high", "High"], ["medium", "Medium"], ["pushback", "Declined"]]],
                    ["site", "Site", [["synergy", "Synergy"], ["bolder", "Bolder"], ["both", "Both sites"]]],
                    ["owner", "Owner", REQ_PEOPLE.map((p) => [p, p])],
                    ["waiting", "Waiting on", REQ_PEOPLE.map((p) => [p, p])],
                    ["requester", "Asked by", REQ_PEOPLE.map((p) => [p, p])],
                  ] as [keyof typeof f, string, [string, string][]][]).map(([k, l, opts]) => (
                    <label key={k} className="block text-xs font-medium text-neutral-500">{l}
                      <select className={`${sel} mt-1`} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}><option value="">Any</option>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
                    </label>
                  ))}
                  {hasOldLive && <label className="flex items-center gap-2 pt-1 text-sm text-neutral-700"><input type="checkbox" checked={showOldLive} onChange={(e) => setShowOldLive(e.target.checked)} />Show Live older than 2 weeks</label>}
                  {activeFilters > 0 && <button className="text-sm font-medium text-primary-green hover:underline" onClick={() => { setF({ impact: "", site: "", owner: "", waiting: "", requester: "" }); setShowOldLive(false); }}>Clear filters</button>}
                </div>
              )}
            </Popover>
          </div>
        </div>

        <div className="px-5 pb-5">
          {!all.length && <Empty>No tasks yet. Add one, or leave a pin on the site.</Empty>}
          {!!all.length && !list.length && <Empty>Nothing matches. Clear the search or filters.</Empty>}

          {!!list.length && view === "kanban" && (
            <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
              {cols.map(([k, l]) => {
                const col = inCol(k);
                const over = overCol === k && dragId && all.find((r) => r._id === dragId)?.status !== k;
                return (
                  <div key={k} {...dropOn(k)} className={`flex min-h-[220px] min-w-[236px] flex-1 flex-col rounded-2xl p-2 transition ${over ? "bg-primary-green/[0.07] ring-2 ring-primary-green/30" : bolder ? "bg-neutral-100/80" : "bg-neutral-50"}`}>
                    <div className={`mb-2 flex items-center gap-2.5 px-3.5 py-3 ${bolder ? "" : "rounded-xl border border-black/[0.06] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]"}`}>
                      <StatusIcon s={k} />
                      <span className="font-semibold text-neutral-900">{l}</span>
                      {bolder
                        ? <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-white px-1.5 text-xs font-medium text-neutral-700">{col.length}</span>
                        : <span className="rounded-md bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-600">{col.length} {col.length === 1 ? "task" : "tasks"}</span>}
                      <button onClick={() => setAdding(k)} className="ml-auto rounded-md p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800" aria-label={`Add a task to ${l}`}><Ic n="plus" /></button>
                    </div>
                    <div className="flex flex-1 flex-col gap-2.5">
                      {col.map(card)}
                      {over && <div className="h-16 rounded-xl border-2 border-dashed border-primary-green/30" />}
                      {!col.length && !over && (bolder
                        ? <div className="flex flex-1 items-center justify-center rounded-xl border-2 border-dashed border-neutral-200 text-sm text-neutral-400">Drop a card here</div>
                        : <p className="px-2 py-6 text-center text-xs text-neutral-400">Drop a card here</p>)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!!list.length && view === "list" && (
            <div className="space-y-3">
              {cols.map(([k, l]) => {
                const col = inCol(k);
                const over = overCol === k && dragId && all.find((r) => r._id === dragId)?.status !== k;
                const shut = collapsed[k] && !over;
                return (
                  <div key={k} {...dropOn(k)} className={`overflow-hidden rounded-2xl border transition ${over ? "border-primary-green/40 ring-2 ring-primary-green/20" : "border-black/[0.07]"}`}>
                    <div className="flex items-center gap-2.5 bg-neutral-50 px-4 py-2.5">
                      <button onClick={() => setCollapsed({ ...collapsed, [k]: !collapsed[k] })} className="flex items-center gap-2.5" aria-expanded={!shut}>
                        <Ic n="chevron" className={`h-4 w-4 text-neutral-400 transition ${shut ? "-rotate-90" : ""}`} />
                        <StatusIcon s={k} />
                        <span className="font-semibold text-neutral-900">{l}</span>
                        <span className="rounded-md bg-white px-1.5 py-0.5 text-xs text-neutral-600 ring-1 ring-neutral-200">{col.length}</span>
                      </button>
                      <button onClick={() => setAdding(k)} className="ml-auto rounded-md p-1 text-neutral-400 hover:bg-white hover:text-neutral-800" aria-label={`Add a task to ${l}`}><Ic n="plus" /></button>
                    </div>
                    {!shut && (
                      <ul className="divide-y divide-neutral-100">
                        {col.map((r) => {
                          const d = drag(r);
                          return (
                            <li key={r._id} draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", r._id); d.onDragStart(); }} onDragEnd={d.onDragEnd} onClick={() => setOpenId(r._id)}
                              style={{ background: personTint(r.owner, 7), boxShadow: `inset 3px 0 0 ${PERSON_COLOR[r.owner] ?? "#737373"}` }}
                              className={`group grid cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 hover:brightness-[0.98] md:grid-cols-[16px_minmax(0,1fr)_auto_140px_90px_28px] ${d.dragging ? "opacity-40" : ""}`}>
                              <span className="cursor-grab text-neutral-300 group-hover:text-neutral-500"><Ic n="grip" /></span>
                              <div className="min-w-0">
                                <p className="truncate font-medium text-neutral-900"><span className="mr-2 text-xs font-normal text-neutral-400">R-{r.number}</span>{r.title}</p>
                                {r.details?.trim() && <p className="truncate text-sm text-neutral-500">{r.details.trim()}</p>}
                              </div>
                              <div className="hidden flex-wrap justify-end gap-1.5 md:flex"><ImpactChip impact={r.impact} /><SiteTag site={r.site} /></div>
                              <span className={`hidden items-center gap-1.5 text-sm md:inline-flex ${reqLate(r) ? "font-semibold text-red-700" : "text-neutral-600"}`}><Ic n="calendar" />{reqLate(r) ? `Late · ${shortDay(r.eta)}` : reqDueText(r)}</span>
                              <span className="hidden items-center gap-2 md:flex"><People r={r} size={24} />{!!r.comments?.length && <span className="inline-flex items-center gap-1 text-xs text-neutral-500"><Ic n="comment" className="h-3.5 w-3.5" />{r.comments.length}</span>}</span>
                              <MoveMenu r={r} onMove={(to) => void move(r, to)} onOpen={() => setOpenId(r._id)} />
                            </li>
                          );
                        })}
                        {!col.length && <li className="px-4 py-4 text-sm text-neutral-400">{over ? "Drop to move here" : "Nothing here."}</li>}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {!!list.length && view === "table" && (
            <div className="overflow-x-auto rounded-2xl border border-black/[0.07]">
              <table className="w-full text-sm">
                <thead className="bg-neutral-50">
                  <tr className="text-left text-xs text-neutral-500">
                    {TABLE_COLS.map(([c, h]) => (
                      <th key={c} className="px-3 py-2.5 font-medium" aria-sort={tableSort?.c === c ? (tableSort.dir === 1 ? "ascending" : "descending") : undefined}>
                        <button className="inline-flex items-center gap-1 hover:text-neutral-900" onClick={() => setTableSort(tableSort?.c === c ? (tableSort.dir === 1 ? { c, dir: -1 } : null) : { c, dir: 1 })}>
                          {h}<span className="w-2 text-[10px]">{tableSort?.c === c ? (tableSort.dir === 1 ? "▲" : "▼") : ""}</span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {tableRows.map((r) => (
                    <tr key={r._id} onClick={() => setOpenId(r._id)} style={{ background: personTint(r.owner, 7) }} className="cursor-pointer hover:brightness-[0.98]">
                      <td className="whitespace-nowrap px-3 py-2.5 text-neutral-500">R-{r.number}</td>
                      <td className="min-w-[220px] px-3 py-2.5 font-medium text-neutral-900">{r.title}</td>
                      <td className="px-3 py-2.5"><StatusPill s={r.status} /></td>
                      <td className="px-3 py-2.5"><ImpactChip impact={r.impact} /></td>
                      <td className="px-3 py-2.5"><SiteTag site={r.site} /></td>
                      <td className="px-3 py-2.5"><span className="inline-flex items-center gap-2 whitespace-nowrap"><Avatar name={r.owner} size={22} />{r.owner}</span></td>
                      <td className={`whitespace-nowrap px-3 py-2.5 ${reqStuck(r) ? "font-semibold text-red-700" : ""}`}>{r.waitingOn ? `${r.waitingOn} · ${reqWorkingDays(r.waitingSince ?? r.createdAt)}d` : <span className="text-neutral-300">—</span>}</td>
                      <td className={`whitespace-nowrap px-3 py-2.5 ${reqLate(r) ? "font-semibold text-red-700" : ""}`}>{r.eta ? shortDay(r.eta) : <span className="text-neutral-300">—</span>}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">{r.requester}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-neutral-500">{Math.round((Date.now() - Date.parse(r.createdAt)) / DAY)}d</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-4 text-xs text-neutral-500">Drag a card to change its status, or use its ··· menu. Leaving To do needs an ETA · declining or moving an ETA later needs a reason · “waiting on” turns red after {REQ_WAIT_DAYS} working days. Every change is kept in the task’s history.</p>
        </div>
      </section>
      {opened && <RequestPanel key={opened._id} item={opened} onClose={() => setOpenId(null)} onSaved={reload} setToast={setToast} />}
      {adding && <NewRequest site={site} user={user} onClose={() => setAdding(null)} onCreated={(r) => { const to = adding; setAdding(null); reload(); setToast(`Added R-${r.number}`); if (to !== r.status) void move(r, to); else setOpenId(r._id); }} />}
      {moving && <MoveDialog r={moving.r} to={moving.to} onClose={() => setMoving(null)} onDone={() => { setToast(`R-${moving.r.number} → ${REQ_STATUS_LABEL[moving.to]}`); setMoving(null); reload(); }} />}
      {friday && <FridayModal onClose={() => setFriday(false)} onOpen={(id) => { setFriday(false); setOpenId(id); }} />}
    </div>
  );
}

// ---- Blog plan (the Plan tab: calendar of planned and published posts) -------------------

type PlanSource = "adaptify" | "redrover" | "internal";
type PlanStatus = "planned" | "writing" | "review" | "scheduled" | "published";
interface BlogPlan { _id: string; _type: "opsBlogPlan"; site: Site; date: string; title: string; source: PlanSource; status: PlanStatus; keyword?: string; url?: string; notes?: string; externalId?: string; createdBy?: string; updatedBy?: string }
/** One card on the calendar: a planned post, or a published one from the blog tracker. */
type PlanEntry = { key: string; date: string; title: string; source: PlanSource | "vineyard" | "none"; status: PlanStatus; keyword?: string; url?: string; plan?: BlogPlan };

const PLAN_SOURCE: Record<PlanEntry["source"], { label: string; cls: string; dot: string }> = {
  adaptify: { label: "Adaptify", cls: "bg-indigo-50 text-indigo-700", dot: "#4f46e5" },
  redrover: { label: "Red Rover", cls: "bg-rose-50 text-rose-700", dot: "#e11d48" },
  internal: { label: "Internal", cls: "bg-emerald-50 text-emerald-800", dot: "#059669" },
  vineyard: { label: "Vineyard", cls: "bg-purple-50 text-purple-700", dot: "#9333ea" },
  none: { label: "Untagged", cls: "bg-neutral-100 text-neutral-600", dot: "#a3a3a3" },
};
const PLAN_STATUS: Record<PlanStatus, { label: string; cls: string }> = {
  planned: { label: "Planned", cls: "bg-orange-50 text-orange-700 ring-orange-200" },
  writing: { label: "Writing", cls: "bg-blue-50 text-blue-700 ring-blue-200" },
  review: { label: "Review", cls: "bg-amber-50 text-amber-800 ring-amber-200" },
  scheduled: { label: "Scheduled", cls: "bg-violet-50 text-violet-700 ring-violet-200" },
  published: { label: "Published", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
};
const PLAN_SOURCES: PlanSource[] = ["adaptify", "redrover", "internal"];
const monthStart = (s: string) => `${s.slice(0, 7)}-01`;
const addMonths = (s: string, n: number) => { const d = toDate(monthStart(s)); d.setUTCMonth(d.getUTCMonth() + n); return iso(d); };
const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function PlanCard({ e, onOpen }: { e: PlanEntry; onOpen: () => void }) {
  const src = PLAN_SOURCE[e.source];
  return (
    <button onClick={onOpen} className="block w-full rounded-xl border border-black/[0.07] bg-white p-2.5 text-left shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-neutral-300 hover:shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${src.cls}`}><span className="h-1.5 w-1.5 rounded-full" style={{ background: src.dot }} />{src.label}</span>
        <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${PLAN_STATUS[e.status].cls}`}>{PLAN_STATUS[e.status].label}</span>
      </div>
      <p className="mt-1.5 line-clamp-3 text-[13px] font-medium leading-snug text-neutral-900">{e.title}</p>
      {e.keyword && <p className="mt-1.5 truncate rounded-md bg-neutral-50 px-1.5 py-1 text-[11px] text-neutral-500">{e.keyword}</p>}
    </button>
  );
}

function PlanEditor({ item, site, onClose, onSaved, setToast }: { item: Partial<BlogPlan>; site: Site; onClose: () => void; onSaved: () => void; setToast: (s: string) => void }) {
  const [v, setV] = useState<Record<string, any>>({ site, source: "internal", status: "planned", ...item });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api("save", { _type: "opsBlogPlan", ...(item._id ? { _id: item._id } : {}), site: v.site, date: v.date, title: String(v.title ?? "").trim(), source: v.source, status: v.status, keyword: v.keyword ?? "", url: v.url ?? "", notes: v.notes ?? "" });
      setToast(item._id ? "Saved" : `Planned for ${shortDay(v.date)}`);
      onSaved(); onClose();
    } catch (e: any) { setToast(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={item._id ? "Planned post" : "Plan a blog post"} onClose={onClose}>
      <Form
        value={v}
        onChange={setV}
        fields={[
          { k: "title", label: "Title" },
          { k: "date", label: "Publish date", type: "date" },
          { k: "source", label: "Source", type: "select", options: PLAN_SOURCES.map((s) => [s, PLAN_SOURCE[s].label] as [string, string]) },
          { k: "status", label: "Status", type: "select", options: (Object.keys(PLAN_STATUS) as PlanStatus[]).map((s) => [s, PLAN_STATUS[s].label] as [string, string]) },
          { k: "keyword", label: "Target keyword" },
          { k: "site", label: "Website", type: "select", options: [["synergy", "Synergy Labs"], ["bolder", "Bolder Apps"]] },
          { k: "url", label: "Post or draft link (https://…)" },
          { k: "notes", label: "Notes", type: "textarea" },
        ]}
      />
      {item.externalId && <p className="mt-3 text-xs text-neutral-500">Synced from {PLAN_SOURCE[item.source ?? "internal"].label} (id {item.externalId}): the next sync may overwrite changes made here.</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Btn disabled={busy || !String(v.title ?? "").trim() || !v.date} onClick={save}>{item._id ? "Save" : "Add to plan"}</Btn>
        <Btn kind="ghost" onClick={onClose}>Cancel</Btn>
        {item._id && <Btn kind="danger" onClick={async () => { if (confirm("Remove this post from the plan?")) { await api("delete", { _id: item._id }); onSaved(); onClose(); } }}>Delete</Btn>}
      </div>
    </Modal>
  );
}

function BlogPlanTab({ data, site, reload, setToast }: { data: Data; site: Site; reload: () => void; setToast: (s: string) => void }) {
  const bolder = useBolder();
  const [month, setMonth] = useState(monthStart(TODAY));
  const [sources, setSources] = useState<PlanEntry["source"][]>([]);
  const [showPublished, setShowPublished] = useState(true);
  const [weekends, setWeekends] = useState(false);
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [editing, setEditing] = useState<Partial<BlogPlan> | null>(null);
  useEffect(() => void api<{ posts: BlogPost[] }>("blogs").then((d) => setPosts(d.posts.filter((p) => p.site === site))).catch(() => setPosts([])), [site]);

  // Calendar rows: every week that touches the month, Monday first.
  const first = mondayOf(month);
  const lastDay = addDays(addMonths(month, 1), -1);
  const weeks: string[] = [];
  for (let w = first; w <= lastDay; w = addDays(w, 7)) weeks.push(w);
  const rangeEnd = addDays(weeks[weeks.length - 1], 6);

  const plans = data.blogPlans ?? [];
  const planned: PlanEntry[] = plans.map((p) => ({ key: p._id, date: p.date, title: p.title, source: p.source, status: p.status, keyword: p.keyword, url: p.url, plan: p }));
  const planUrls = new Set(plans.map((p) => p.url?.replace(/\/$/, "")).filter(Boolean));
  const published: PlanEntry[] = showPublished
    ? (posts ?? []).filter((p) => p.publishedAt && !planUrls.has(`${SITE_HOST[p.site]}${p.path}`.replace(/\/$/, ""))).map((p) => ({
        key: p._id, date: p.publishedAt!.slice(0, 10), title: p.title, status: "published" as PlanStatus, url: `${SITE_HOST[p.site]}${p.path}`,
        source: p.source === "team" ? "internal" : p.source === "adaptify" || p.source === "redrover" || p.source === "vineyard" ? p.source : "none",
      }))
    : [];
  const all = [...planned, ...published].filter((e) => e.date >= first && e.date <= rangeEnd && (!sources.length || sources.includes(e.source)));
  const byDay = new Map<string, PlanEntry[]>();
  for (const e of all) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const showWeekend = weekends || all.some((e) => toDate(e.date).getUTCDay() % 6 === 0);
  const days = showWeekend ? 7 : 5;
  const inMonth = all.filter((e) => e.date.slice(0, 7) === month.slice(0, 7));
  const monthLabel = toDate(month).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const toggleSource = (s: PlanEntry["source"]) => setSources(sources.includes(s) ? sources.filter((x) => x !== s) : [...sources, s]);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {([["Planned this month", inMonth.filter((e) => e.status !== "published").length], ...PLAN_SOURCES.map((s) => [`${PLAN_SOURCE[s].label} this month`, inMonth.filter((e) => e.source === s).length])] as [string, number][]).map(([l, n]) => (
          <div key={l} className="rounded-2xl border border-black/[0.07] bg-white px-4 py-3"><p className="text-xs font-medium text-neutral-500">{l}</p><p className={`mt-0.5 text-2xl ${bolder ? "font-extrabold tracking-tight" : "font-semibold"}`}>{n}</p></div>
        ))}
      </div>
      <section className="rounded-2xl border border-black/[0.07] bg-white">
        <div className="flex flex-wrap items-center gap-3 border-b border-neutral-100 px-5 py-4">
          <div className="flex items-center gap-1">
            <button className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><Ic n="chevron" className="h-4 w-4 rotate-90" /></button>
            <button className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900" onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month"><Ic n="chevron" className="h-4 w-4 -rotate-90" /></button>
            <p className="ml-1 min-w-[150px] text-lg font-semibold text-neutral-900">{monthLabel}</p>
            {month !== monthStart(TODAY) && <button className="rounded-lg px-2.5 py-1 text-sm font-medium text-neutral-600 ring-1 ring-neutral-200 hover:bg-neutral-50" onClick={() => setMonth(monthStart(TODAY))}>Today</button>}
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Source">
            {(["adaptify", "redrover", "internal"] as const).map((s) => (
              <button key={s} aria-pressed={sources.includes(s)} onClick={() => toggleSource(s)} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium transition ${sources.includes(s) ? (bolder ? "bg-neutral-900 text-white" : "bg-neutral-900/[0.07] text-neutral-900 ring-1 ring-neutral-300") : "text-neutral-500 hover:text-neutral-800"}`}>
                <span className="h-2 w-2 rounded-full" style={{ background: PLAN_SOURCE[s].dot }} />{PLAN_SOURCE[s].label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-3 text-sm text-neutral-600">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={showPublished} onChange={(e) => setShowPublished(e.target.checked)} />Published posts</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={weekends} onChange={(e) => setWeekends(e.target.checked)} />Weekends</label>
            <button className="inline-flex items-center gap-2 rounded-xl bg-primary-green px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-secondary-green" onClick={() => setEditing({ date: TODAY >= first && TODAY <= rangeEnd ? TODAY : month })}><Ic n="plus" />Plan post</button>
          </div>
        </div>
        <div className="overflow-x-auto p-4">
          <div className="grid min-w-[860px] gap-2.5" style={{ gridTemplateColumns: `repeat(${days}, minmax(0, 1fr))` }}>
            {weeks.flatMap((w) => Array.from({ length: days }, (_, i) => {
              const d = addDays(w, i);
              const list = byDay.get(d) ?? [];
              const out = d.slice(0, 7) !== month.slice(0, 7);
              const past = d < TODAY;
              return (
                <div key={d} className={`group flex min-h-[150px] flex-col rounded-2xl border p-2 ${d === TODAY ? "border-primary-green/50 bg-primary-green/[0.03]" : "border-black/[0.06] bg-neutral-50/70"} ${out ? "opacity-50" : ""}`}>
                  <div className="mb-1.5 flex items-center gap-1 px-1">
                    <span className={`text-sm font-semibold ${d === TODAY ? "text-primary-green" : past ? "text-neutral-400" : "text-neutral-800"}`}>{shortDay(d)}</span>
                    <span className="text-xs text-neutral-400">{WEEKDAY[i]}</span>
                    <button onClick={() => setEditing({ date: d })} className="ml-auto rounded-md p-0.5 text-neutral-400 opacity-60 transition hover:bg-white hover:text-neutral-900 group-hover:opacity-100" aria-label={`Plan a post on ${shortDay(d)}`}><Ic n="plus" className="h-4 w-4" /></button>
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5">
                    {list.map((e) => <PlanCard key={e.key} e={e} onOpen={() => (e.plan ? setEditing(e.plan) : e.url && window.open(e.url, "_blank", "noreferrer"))} />)}
                  </div>
                </div>
              );
            }))}
          </div>
          <p className="mt-3 text-xs text-neutral-500">Use + on a day to plan a post. Published posts come from the blog tracker (its source tags; "team" shows as Internal) and open the live post. Adaptify and Red Rover will fill in by themselves once their sync is connected.</p>
        </div>
      </section>
      {editing && <PlanEditor item={editing} site={site} onClose={() => setEditing(null)} onSaved={reload} setToast={setToast} />}
    </div>
  );
}

// ---- Leads (everyone who got in touch) ---------------------------------------------------

type LeadStage = "new" | "contacted" | "call" | "proposal" | "won" | "lost" | "spam";
interface Lead {
  _id: string; site: Site; stage: LeadStage; owner?: ReqPerson; followUp?: string; value?: number; hot?: boolean; manual?: boolean;
  name?: string; email?: string; phone?: string; budget?: string; wants?: string; source: string; createdAt: string;
  submissions: { id: string; at: string; form: string; message?: string; budget?: string; page?: string }[];
  notes?: { _key: string; at: string; by: string; text: string }[];
  history?: { _key: string; at: string; by: string; field: string; from?: string; to?: string }[];
}
type LeadFields = Partial<{ stage: LeadStage; owner: string; followUp: string; value: number | null; hot: boolean; note: string }>;
const LEAD_STAGES: { k: LeadStage; label: string; color: string; closed?: boolean }[] = [
  { k: "new", label: "New", color: "#737373" },
  { k: "contacted", label: "Contacted", color: "#0891b2" },
  { k: "call", label: "Call booked", color: "#7c3aed" },
  { k: "proposal", label: "Proposal sent", color: "#d97706" },
  { k: "won", label: "Won", color: "#059669", closed: true },
  { k: "lost", label: "Lost", color: "#dc2626", closed: true },
  { k: "spam", label: "Not a lead", color: "#a3a3a3", closed: true },
];
const leadStage = (k: string) => LEAD_STAGES.find((s) => s.k === k) ?? LEAD_STAGES[0];
const leadOpen = (l: Lead) => !leadStage(l.stage).closed;
const leadLate = (l: Lead) => leadOpen(l) && !!l.followUp && l.followUp < TODAY;
const leadName = (l: Lead) => l.name || l.email || l.phone || "No name";
const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const followWords = (d?: string) => (!d ? "Not set" : d === TODAY ? "Today" : d === addDays(TODAY, 1) ? "Tomorrow" : d < TODAY ? `Late · ${shortDay(d)}` : shortDay(d));

function LeadStagePicker({ l, onChange }: { l: Lead; onChange: (s: LeadStage) => void }) {
  const s = leadStage(l.stage);
  return (
    <span className="relative inline-flex">
      <span className="pointer-events-none absolute left-2.5 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full" style={{ background: s.color }} />
      <select aria-label={`Stage of ${leadName(l)}`} value={l.stage} onChange={(e) => onChange(e.target.value as LeadStage)} className="rounded-lg border py-1 pl-6 pr-7 text-sm font-medium text-neutral-800"
        style={{ backgroundColor: `color-mix(in srgb, ${s.color} 9%, white)`, borderColor: `color-mix(in srgb, ${s.color} 30%, white)` }}>
        {LEAD_STAGES.map((x) => <option key={x.k} value={x.k}>{x.label}</option>)}
      </select>
    </span>
  );
}
const LeadOwnerPicker = ({ l, onChange }: { l: Lead; onChange: (p: string) => void }) => (
  <span className="inline-flex items-center gap-1.5">
    {l.owner && <Avatar name={l.owner} role="Owner" size={22} />}
    <select aria-label={`Owner of ${leadName(l)}`} value={l.owner ?? ""} onChange={(e) => onChange(e.target.value)} className={`rounded-lg border border-transparent bg-transparent py-1 pl-1 pr-7 text-sm hover:border-neutral-200 ${l.owner ? "text-neutral-800" : "text-neutral-500"}`}>
      <option value="">Assign…</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}
    </select>
  </span>
);
/** Shows the follow-up in words; clicking it opens quick days and a date field. */
const LeadFollowUp = ({ l, onChange }: { l: Lead; onChange: (d: string) => void }) => !leadOpen(l) ? <span className="text-sm text-neutral-400">—</span> : (
  <Popover align="left" label={`Follow-up with ${leadName(l)}`} button={() => (
    <button className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-1.5 py-1 text-sm hover:bg-black/[0.04] ${leadLate(l) ? "font-semibold text-red-700" : l.followUp ? "text-neutral-800" : "text-neutral-500"}`}><Ic n="calendar" />{followWords(l.followUp)}</button>
  )}>
    {(close) => (
      <>
        {([["Today", 0], ["Tomorrow", 1], ["In 3 days", 3], ["Next week", 7]] as [string, number][]).map(([t, n]) => <button key={t} className={menuItem} onClick={() => { onChange(addDays(TODAY, n)); close(); }}>{t}</button>)}
        <label className="block px-2.5 py-1.5 text-xs text-neutral-500">Pick a day<input type="date" className="mt-1 w-full rounded-lg border border-neutral-200 px-2 py-1 text-sm text-neutral-800" defaultValue={l.followUp ?? ""} onChange={(e) => { if (/^20\d\d-/.test(e.target.value)) { onChange(e.target.value); close(); } }} /></label>
        {l.followUp && <button className={menuItem} onClick={() => { onChange(""); close(); }}>Clear</button>}
      </>
    )}
  </Popover>
);

function LeadPanel({ l, onClose, save }: { l: Lead; onClose: () => void; save: (ids: string[], f: LeadFields) => Promise<boolean> }) {
  const [value, setValue] = useState(l.value === undefined ? "" : String(l.value));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const one = (f: LeadFields) => save([l._id], f);
  const box = (label: string, node: ReactNode) => <div><p className="mb-1 text-xs font-medium text-neutral-500">{label}</p>{node}</div>;
  const words: Record<string, string> = { stage: "Stage", owner: "Owner", followUp: "Follow-up", value: "Value", hot: "Hot" };
  const show = (f: string, v?: string) => (v === undefined ? "none" : f === "stage" ? leadStage(v).label : f === "value" ? money(Number(v)) : f === "hot" ? (v === "true" ? "yes" : "no") : f === "followUp" ? shortDay(v) : v);
  const saveValue = () => { const n = value.trim() === "" ? null : Number(value.replace(/[$,\s]/g, "")); if ((n ?? undefined) !== l.value) void one({ value: n }); };
  return (
    <Modal wide title={leadName(l)} onClose={onClose}>
      <div className="grid gap-6 md:grid-cols-[1fr_17rem]">
        <div className="min-w-0 space-y-5">
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {l.email && <a className="text-secondary-green underline" href={`mailto:${l.email}`}>{l.email}</a>}
            {l.phone && <a className="text-secondary-green underline" href={`tel:${l.phone.replace(/[^\d+]/g, "")}`}>{l.phone}</a>}
            <span className="text-neutral-500">Came in {when(l.createdAt)} · {l.source}</span>
          </div>
          {!l.submissions.length && l.wants && <div className="whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-3 text-sm">{l.wants}</div>}
          {!!l.submissions.length && (
            <div className="space-y-2">
              <p className="text-sm font-semibold">{l.submissions.length === 1 ? "What they sent" : `What they sent (${l.submissions.length} forms)`}</p>
              {l.submissions.map((s) => (
                <div key={s.id} className="rounded-lg bg-neutral-50 p-3 text-sm">
                  <p className="text-xs text-neutral-500">{when(s.at)} · {s.form}{s.page ? ` · ${pathOf(s.page).split("?")[0]}` : ""}{s.budget ? ` · Budget: ${s.budget}` : ""}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words">{s.message || <span className="text-neutral-400">No message</span>}</p>
                </div>
              ))}
            </div>
          )}
          <div>
            <p className="mb-2 text-sm font-semibold">Notes</p>
            {(l.notes ?? []).map((n) => <div key={n._key} className="mb-2 flex gap-2 text-sm"><Avatar name={n.by} size={22} /><div className="min-w-0"><p className="text-xs text-neutral-500">{n.by} · {when(n.at)}</p><p className="whitespace-pre-wrap break-words">{n.text}</p></div></div>)}
            <form className="flex items-start gap-2" onSubmit={async (e) => { e.preventDefault(); if (!note.trim()) return; setBusy(true); if (await one({ note })) setNote(""); setBusy(false); }}>
              <textarea className={reqInput} rows={2} placeholder="What was said, what's next…" value={note} onChange={(e) => setNote(e.target.value)} aria-label="New note" />
              <Btn type="submit" disabled={busy || !note.trim()}>Add</Btn>
            </form>
          </div>
        </div>
        <div className="space-y-4 rounded-xl bg-neutral-50 p-4">
          {box("Stage", <LeadStagePicker l={l} onChange={(stage) => void one({ stage })} />)}
          {box("Owner", <LeadOwnerPicker l={l} onChange={(owner) => void one({ owner })} />)}
          {box("Follow-up", <LeadFollowUp l={l} onChange={(followUp) => void one({ followUp })} />)}
          {box("Value (USD)", <input className={`${reqInput} bg-white`} inputMode="numeric" placeholder="Not set" value={value} onChange={(e) => setValue(e.target.value)} onBlur={saveValue} onKeyDown={(e) => e.key === "Enter" && saveValue()} aria-label="Value in US dollars" />)}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!l.hot} onChange={(e) => void one({ hot: e.target.checked })} />Hot lead</label>
          {!!l.history?.length && (
            <details className="text-xs text-neutral-500"><summary className="cursor-pointer font-medium">History ({l.history.length})</summary>
              <ul className="mt-2 space-y-1.5">{[...l.history].reverse().map((h) => <li key={h._key}>{h.field === "created" ? "Added by hand" : `${words[h.field] ?? h.field}: ${show(h.field, h.from)} → ${show(h.field, h.to)}`}<br />{h.by} · {when(h.at)}</li>)}</ul>
            </details>
          )}
        </div>
      </div>
    </Modal>
  );
}

function NewLead({ site, onClose, onCreated }: { site: Site; onClose: () => void; onCreated: () => void }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const input = (k: string, label: string, props: Record<string, unknown> = {}) => (
    <label className="block text-sm font-medium text-neutral-700">{label}<input className={`${reqInput} mt-1 font-normal`} value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...props} /></label>
  );
  return (
    <Modal title="Add a lead" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(""); try { await api("lead-create", { ...v, site }); onCreated(); } catch (x: any) { setErr(x.message); setBusy(false); } }}>
        <p className="text-sm text-neutral-500">For someone who called, wrote or was referred. Website forms for {SITES[site].name} come in by themselves.</p>
        {input("name", "Name", { required: true, autoFocus: true })}
        <div className="grid gap-3 sm:grid-cols-2">{input("email", "Email", { type: "email" })}{input("phone", "Phone", { type: "tel" })}</div>
        <label className="block text-sm font-medium text-neutral-700">What they want<textarea className={`${reqInput} mt-1 font-normal`} rows={3} value={v.wants ?? ""} onChange={(e) => setV({ ...v, wants: e.target.value })} /></label>
        <div className="grid gap-3 sm:grid-cols-2">
          {input("source", "Where they came from", { placeholder: "Referral, call, event…" })}
          {input("value", "Value (USD)", { type: "number", min: 0 })}
          <label className="block text-sm font-medium text-neutral-700">Owner<select className={`${reqInput} mt-1 font-normal`} value={v.owner ?? ""} onChange={(e) => setV({ ...v, owner: e.target.value })}><option value="">Nobody yet</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select></label>
          {input("followUp", "Follow up on", { type: "date" })}
        </div>
        {err && <p className="text-sm text-red-700">{err}</p>}
        <div className="flex justify-end gap-2"><Btn kind="ghost" onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy}>Add lead</Btn></div>
      </form>
    </Modal>
  );
}

type LeadSort = "name" | "createdAt" | "stage" | "followUp" | "value";
function LeadsTab({ site, setToast }: { site: Site; setToast: (s: string) => void }) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [err, setErr] = useState("");
  const [view, setView] = useState<"list" | "pipeline" | "followups">("list");
  const [q, setQ] = useState("");
  const [stage, setStage] = useState<LeadStage | "open" | "">("");
  const [owner, setOwner] = useState("");
  const [source, setSource] = useState("");
  const [range, setRange] = useState("90");
  const [sort, setSort] = useState<{ k: LeadSort; dir: 1 | -1 }>({ k: "createdAt", dir: -1 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<LeadStage | null>(null);
  const load = useCallback(() => api<{ leads: Lead[] }>("leads").then((d) => setLeads(d.leads)).catch((e) => setErr(e.message)), []);
  useEffect(() => void load(), [load]);

  const save = async (ids: string[], f: LeadFields) => {
    try {
      const { leads: docs } = await api<{ leads: Lead[] }>("lead-update", { ids, ...f });
      const byId = new Map(docs.map((d) => [d._id, d]));
      setLeads((ls) => (ls ?? []).map((l) => {
        const d = byId.get(l._id);
        return d ? { ...l, stage: d.stage ?? "new", owner: d.owner, followUp: d.followUp, value: d.value, hot: d.hot, notes: d.notes, history: d.history } : l;
      }));
      if (ids.length > 1) setToast(`Changed ${ids.length} leads`);
      return true;
    } catch (e: any) { setToast(e.message); return false; }
  };

  const mine = useMemo(() => (leads ?? []).filter((l) => l.site === site), [leads, site]);
  // Someone with a follow-up date always shows, however long ago they wrote.
  const inRange = useMemo(() => {
    const min = range === "all" ? "" : new Date(Date.now() - Number(range) * DAY).toISOString();
    return mine.filter((l) => l.createdAt >= min || (leadOpen(l) && !!l.followUp));
  }, [mine, range]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const val = (l: Lead): string | number => sort.k === "name" ? leadName(l).toLowerCase() : sort.k === "stage" ? LEAD_STAGES.findIndex((s) => s.k === l.stage) : sort.k === "value" ? l.value ?? -1 : sort.k === "followUp" ? l.followUp ?? (sort.dir === 1 ? "9" : "") : l.createdAt;
    return inRange.filter((l) =>
      (stage === "" ? l.stage !== "spam" : stage === "open" ? leadOpen(l) : l.stage === stage) &&
      (!owner || (owner === "none" ? !l.owner : l.owner === owner)) && (!source || l.source === source) &&
      (!needle || [l.name, l.email, l.phone, l.wants, l.source, l.budget].some((x) => x?.toLowerCase().includes(needle)))
    ).sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || b.createdAt.localeCompare(a.createdAt); });
  }, [inRange, q, stage, owner, source, sort]);

  if (err) return <p className="rounded-lg bg-red-50 p-4 text-sm text-red-800">Could not load leads: {err}</p>;
  if (!leads) return <p className="text-sm text-neutral-500">Loading leads…</p>;

  const real = mine.filter((l) => l.stage !== "spam");
  const weeks = Array.from({ length: 12 }, (_, i) => addDays(THIS_WEEK, (i - 11) * 7));
  const perWeek = weeks.map((w) => real.filter((l) => mondayOf(l.createdAt) === w).length);
  const open = inRange.filter(leadOpen);
  const pipeline = open.reduce((s, l) => s + (l.value ?? 0), 0);
  const won = inRange.filter((l) => l.stage === "won");
  const late = mine.filter(leadLate).length;
  const chosen = list.filter((l) => picked.has(l._id)).map((l) => l._id);
  const opened = leads.find((l) => l._id === openId);
  const ctl = "rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-700";
  const exportCsv = () => {
    const rows = [["Name", "Email", "Phone", "Came in (UTC)", "Source", "Stage", "Owner", "Follow-up", "Value (USD)", "Hot", "Budget", "What they want"], ...list.map((l) => [l.name, l.email, l.phone, l.createdAt.replace("T", " ").slice(0, 19), l.source, leadStage(l.stage).label, l.owner, l.followUp, l.value, l.hot ? "yes" : "", l.budget, l.wants])];
    download(`${site}-leads-${TODAY}.csv`, "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n"));
  };
  const card = (l: Lead, extra?: ReactNode) => (
    <div key={l._id} role="button" tabIndex={0} aria-label={leadName(l)} draggable={view === "pipeline"} onDragStart={(e) => { e.dataTransfer.setData("text/plain", l._id); setDragId(l._id); }} onDragEnd={() => { setDragId(null); setOver(null); }}
      onClick={() => setOpenId(l._id)} onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && setOpenId(l._id)}
      className={`cursor-pointer rounded-xl border bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:shadow-md ${leadLate(l) ? "border-red-300" : "border-black/[0.07]"} ${dragId === l._id ? "opacity-40" : ""}`}>
      <div className="flex items-start justify-between gap-2"><p className="min-w-0 truncate font-semibold text-neutral-900">{leadName(l)}</p>{l.hot && <Tag cls="bg-orange-50 text-orange-800" dot="#ea580c">Hot</Tag>}</div>
      {l.wants && <p className="mt-1 line-clamp-2 break-words text-sm text-neutral-600">{l.wants}</p>}
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-neutral-500"><span className="truncate">{shortDay(l.createdAt)} · {l.source}</span>{l.owner && <Avatar name={l.owner} role="Owner" size={22} />}</div>
      <div className="mt-1 flex items-center justify-between gap-2 text-sm" onClick={(e) => e.stopPropagation()}><LeadFollowUp l={l} onChange={(followUp) => void save([l._id], { followUp })} />{l.value !== undefined && <b className="tabular-nums">{money(l.value)}</b>}</div>
      {extra}
    </div>
  );
  const head = (k: LeadSort, label: string) => (
    <th className="py-2.5 pr-3 font-medium" aria-sort={sort.k === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button className="inline-flex items-center gap-1 hover:text-neutral-900" onClick={() => setSort({ k, dir: sort.k === k ? (sort.dir === 1 ? -1 : 1) : k === "createdAt" || k === "value" ? -1 : 1 })}>{label}<span className="w-2 text-[10px]">{sort.k === k ? (sort.dir === 1 ? "▲" : "▼") : ""}</span></button>
    </th>
  );
  const piles: [string, Lead[]][] = (() => {
    const o = list.filter((l) => leadOpen(l)).sort((a, b) => (a.followUp ?? "9").localeCompare(b.followUp ?? "9") || b.createdAt.localeCompare(a.createdAt));
    return [["Late", o.filter(leadLate)], ["Today", o.filter((l) => l.followUp === TODAY)], ["Coming up", o.filter((l) => !!l.followUp && l.followUp > TODAY)], ["No date set", o.filter((l) => !l.followUp)]];
  })();

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {([
          ["New this week", String(perWeek[11]), `${perWeek[10]} last week`, "", perWeek],
          ["Open pipeline", money(pipeline), `${open.length} open${won.length ? ` · ${won.length} won` : ""}${pipeline ? "" : " · no values set yet"}`, "", null],
          ["Follow-ups late", String(late), late ? "someone is waiting on us" : "nobody is waiting", late ? "text-red-700" : "", null],
        ] as [string, string, string, string, number[] | null][]).map(([label, n, sub, tone, spark]) => (
          <div key={label} className="rounded-2xl border border-black/[0.07] bg-white px-5 py-4">
            <p className="text-sm font-medium text-neutral-500">{label}</p>
            <div className="flex items-end justify-between gap-4"><p className={`mt-0.5 text-3xl font-semibold tabular-nums ${tone}`}>{n}</p>{spark && <div className="w-28"><Sparkline values={spark} color={C.blue} /></div>}</div>
            <p className={`mt-0.5 text-xs ${tone || "text-neutral-500"}`}>{sub}</p>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-black/[0.07] bg-white">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-neutral-100 px-5 pt-3">
          <div role="tablist" aria-label="View" className="flex gap-1">
            {([["list", "List", "list"], ["pipeline", "Pipeline", "kanban"], ["followups", "Follow-ups", "clock"]] as const).map(([k, l, icon]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`-mb-px inline-flex items-center gap-2 border-b-2 px-3 pb-3 pt-2 text-sm font-medium transition ${view === k ? "border-primary-green text-neutral-900" : "border-transparent text-neutral-500 hover:text-neutral-800"}`}>
                <Ic n={icon} className={`h-4 w-4 ${view === k ? "text-primary-green" : ""}`} />{l}{k === "followups" && late > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[11px] text-white">{late}</span>}
              </button>
            ))}
          </div>
          <div className="flex gap-2 pb-3">
            <Btn kind="ghost" disabled={!list.length} onClick={exportCsv}>Export</Btn>
            <button className="inline-flex items-center gap-2 rounded-xl bg-primary-green px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-secondary-green" onClick={() => setAdding(true)}><Ic n="plus" />Add a lead</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 py-4">
          <input type="search" className={`${ctl} min-w-[12rem] flex-1 sm:max-w-xs`} placeholder="Search leads…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search leads" />
          <select className={ctl} value={stage} onChange={(e) => setStage(e.target.value as typeof stage)} aria-label="Stage"><option value="">All stages</option><option value="open">Open only</option>{LEAD_STAGES.map((s) => <option key={s.k} value={s.k}>{s.label}</option>)}</select>
          <select className={ctl} value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Owner"><option value="">Everyone's</option><option value="none">Nobody's yet</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>
          <select className={`${ctl} max-w-[14rem]`} value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source"><option value="">Every source</option>{[...new Set(inRange.map((l) => l.source))].sort().map((s) => <option key={s}>{s}</option>)}</select>
          <select className={ctl} value={range} onChange={(e) => setRange(e.target.value)} aria-label="Came in"><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option><option value="all">All time</option></select>
          <span className="ml-auto text-sm text-neutral-500">{list.length} {list.length === 1 ? "lead" : "leads"}</span>
        </div>

        <div className="px-5 pb-5">
          {view === "list" && chosen.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 text-sm">
              <b>{chosen.length} selected</b>
              <select className={ctl} value="" aria-label="Move selected to" onChange={(e) => void save(chosen, { stage: e.target.value as LeadStage }).then((ok) => ok && setPicked(new Set()))}><option value="" disabled>Move to…</option>{LEAD_STAGES.map((s) => <option key={s.k} value={s.k}>{s.label}</option>)}</select>
              <select className={ctl} value="" aria-label="Assign selected to" onChange={(e) => void save(chosen, { owner: e.target.value }).then((ok) => ok && setPicked(new Set()))}><option value="" disabled>Assign to…</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>
              <button className="text-neutral-500 hover:underline" onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          )}
          {!list.length && <Empty>{mine.length ? "No leads match these filters." : "No leads yet. Website forms appear here by themselves."}</Empty>}

          {!!list.length && view === "list" && (
            <div className="-mx-5 overflow-x-auto pb-44">
              <table className="w-full min-w-[60rem] text-left text-sm">
                <thead className="border-y border-neutral-100 bg-neutral-50/70 text-xs text-neutral-500"><tr>
                  <th className="w-10 py-2.5 pl-5 pr-2"><input type="checkbox" aria-label="Select all" checked={list.slice(0, 200).every((l) => picked.has(l._id))} onChange={(e) => setPicked(e.target.checked ? new Set(list.slice(0, 200).map((l) => l._id)) : new Set())} /></th>
                  {head("name", "Lead")}{head("createdAt", "Came in")}<th className="py-2.5 pr-3 font-medium">Owner</th>{head("stage", "Stage")}{head("followUp", "Follow-up")}{head("value", "Value")}
                </tr></thead>
                <tbody className="divide-y divide-neutral-100">
                  {list.slice(0, 200).map((l) => (
                    <tr key={l._id} className="hover:bg-neutral-50/70">
                      <td className="py-2.5 pl-5 pr-2"><input type="checkbox" aria-label={`Select ${leadName(l)}`} checked={picked.has(l._id)} onChange={() => setPicked((p) => { const n = new Set(p); n.has(l._id) ? n.delete(l._id) : n.add(l._id); return n; })} /></td>
                      <td className="max-w-[20rem] py-2.5 pr-3"><button className="block w-full min-w-0 text-left" onClick={() => setOpenId(l._id)}><span className="flex items-center gap-2"><span className="truncate font-medium text-neutral-900">{leadName(l)}</span>{l.hot && <Tag cls="bg-orange-50 text-orange-800" dot="#ea580c">Hot</Tag>}{l.submissions.length > 1 && <span className="whitespace-nowrap text-xs text-neutral-500">{l.submissions.length} forms</span>}</span><span className="block truncate text-xs text-neutral-500">{[l.budget && `Budget: ${l.budget}`, l.wants].filter(Boolean).join(" · ") || l.email}</span></button></td>
                      <td className="max-w-[12rem] py-2.5 pr-3"><p className="whitespace-nowrap">{shortDay(l.createdAt)}</p><p className="truncate text-xs text-neutral-500">{l.source}</p></td>
                      <td className="py-2.5 pr-3"><LeadOwnerPicker l={l} onChange={(p) => void save([l._id], { owner: p })} /></td>
                      <td className="py-2.5 pr-3"><LeadStagePicker l={l} onChange={(s) => void save([l._id], { stage: s })} /></td>
                      <td className="py-2.5 pr-3"><LeadFollowUp l={l} onChange={(followUp) => void save([l._id], { followUp })} /></td>
                      <td className="whitespace-nowrap py-2.5 pr-5 tabular-nums">{l.value === undefined ? <span className="text-neutral-300">—</span> : money(l.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {list.length > 200 && <p className="px-5 pt-3 text-xs text-neutral-500">Showing the first 200 of {list.length}. Narrow the filters, or export for all of them.</p>}
            </div>
          )}

          {!!list.length && view === "pipeline" && (
            <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
              {LEAD_STAGES.filter((s) => (stage === "" ? s.k !== "spam" : stage === "open" ? !s.closed : s.k === stage)).map((s) => {
                const col = list.filter((l) => l.stage === s.k);
                const sum = col.reduce((t, l) => t + (l.value ?? 0), 0);
                return (
                  <div key={s.k} onDragOver={(e) => { if (!dragId) return; e.preventDefault(); setOver(s.k); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
                    onDrop={(e) => { e.preventDefault(); const l = leads.find((x) => x._id === (e.dataTransfer.getData("text/plain") || dragId)); setOver(null); setDragId(null); if (l && l.stage !== s.k) void save([l._id], { stage: s.k }); }}
                    className={`flex min-h-[220px] min-w-[230px] flex-1 flex-col gap-2.5 rounded-2xl p-2 ${over === s.k ? "bg-primary-green/[0.07] ring-2 ring-primary-green/30" : "bg-neutral-50"}`}>
                    <div className="flex items-center gap-2 px-2 py-1.5"><Dot color={s.color} /><span className="font-semibold">{s.label}</span><span className="text-xs text-neutral-500">{col.length}</span>{sum > 0 && <span className="ml-auto text-xs font-medium tabular-nums text-neutral-600">{money(sum)}</span>}</div>
                    {col.slice(0, 50).map((l) => card(l))}
                    {col.length > 50 && <p className="px-2 text-xs text-neutral-500">+{col.length - 50} more in the list</p>}
                    {!col.length && <p className="px-2 py-6 text-center text-xs text-neutral-400">Drop a lead here</p>}
                  </div>
                );
              })}
            </div>
          )}

          {!!list.length && view === "followups" && (
            <div className="space-y-5">
              {piles.map(([label, ls]) => (
                <div key={label}>
                  <p className={`mb-2 font-semibold ${label === "Late" && ls.length ? "text-red-700" : "text-neutral-900"}`}>{label} <span className="text-sm font-normal text-neutral-500">{ls.length}</span></p>
                  {ls.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{ls.slice(0, 30).map((l) => card(l))}</div> : <p className="text-sm text-neutral-400">Nobody.</p>}
                  {ls.length > 30 && <p className="mt-2 text-xs text-neutral-500">+{ls.length - 30} more in the list</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      {opened && <LeadPanel key={opened._id} l={opened} onClose={() => setOpenId(null)} save={save} />}
      {adding && <NewLead site={site} onClose={() => setAdding(false)} onCreated={() => { setAdding(false); setToast("Lead added"); void load(); }} />}
    </div>
  );
}

// ---- App -----------------------------------------------------------------------------------

const TABS = ["Overview", "Tasks", "Plan", "Weekly", "Blogs", "Content", "Leads", "Forms", "Feedback", "KPIs", "Health", "Bots"] as const;
type Tab = (typeof TABS)[number];
/** The sidebar: tabs, and groups that fold open (Blogs = the plan calendar and the post tracker). */
// Content is hidden for now (its tab still opens from an old #…/Content link).
const NAV: (Tab | { group: string; icon: ReactNode; tabs: Tab[] })[] = [
  "Overview", "Tasks", "Leads", "Forms",
  { group: "Blogs", icon: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>, tabs: ["Plan", "Blogs"] },
  "Feedback",
  { group: "KPIs & OKRs", icon: <path d="m3 17 6-6 4 4 8-8M15 7h6v6" />, tabs: ["KPIs", "Weekly", "Health"] },
  "Bots",
];
/** Names inside a group, and page titles that differ from the tab's name. */
const TAB_LABEL: Partial<Record<Tab, string>> = { Plan: "Plan", Blogs: "All posts", Weekly: "Weekly OKRs" };
const TAB_TITLE: Partial<Record<Tab, string>> = { Plan: "Blog plan", Weekly: "Weekly OKRs" };
const TAB_ICON: Record<Tab, ReactNode> = {
  Overview: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /></>,
  Tasks: ICONS.kanban,
  Plan: ICONS.calendar,
  Weekly: ICONS.calendar,
  Blogs: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>,
  Content: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4" />,
  Leads: <><circle cx="9" cy="8" r="4" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6" /></>,
  Forms: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>,
  Feedback: ICONS.comment,
  KPIs: <path d="m3 17 6-6 4 4 8-8M15 7h6v6" />,
  Health: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  Bots: <><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M12 8V4M9 14h.01M15 14h.01M2 14h2M20 14h2" /></>,
};
const TAB_SUB: Record<Tab, (host: string) => string> = {
  Overview: (h) => `${h}: MQLs first, every task ties to a key result.`,
  Tasks: (h) => `Every ask for ${h} from Andrew, Shawn, Tulkin and Chris: lead-gen impact, ETA, who it's waiting on.`,
  Plan: (h) => `Blog posts planned for ${h}: Adaptify, Red Rover and our own, day by day. Use + on a day to add one.`,
  Weekly: (h) => `The Q4 OKR sheet’s weekly numbers for ${h}, filled in automatically.`,
  Blogs: (h) => `Every post on ${h}: source, traffic since publish, and the 11-month refresh queue.`,
  Content: (h) => `Content calendar for ${h}: topics, drafts, review and scheduled publishing.`,
  Leads: (h) => `Everyone who got in touch through ${h}: who has them, what stage they are at, and when to follow up.`,
  Forms: (h) => `Every form submission on ${h}: filter, search, download.`,
  Feedback: (h) => `Pins left on ${h} (live and staging). Add one from here, or from the bar at the bottom-left of any page.`,
  KPIs: (h) => `${h}: form leads, GA4, Search Console and HubSpot, synced every Monday.`,
  Health: (h) => `Daily checks against ${h}.`,
  Bots: () => "Everything the automations and agents did on both websites, and what it cost.",
};

/** "#bolder/KPIs" -> Bolder Apps, KPIs. Old links ("#KPIs", "#Bolder Apps") still work. */
function parseHash(): { site?: Site; tab?: Tab } {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === "Bolder Apps") return { site: "bolder", tab: "KPIs" };
  const [a, b] = h.includes("/") ? h.split("/") : [undefined, h];
  const site = a === "bolder" || a === "synergy" ? a : undefined;
  const name = b === "Requests" ? "Tasks" : b; // the tab was called Requests until Dec 2026
  const tab = (TABS as readonly string[]).includes(name ?? "") ? (name as Tab) : undefined;
  return { site, tab };
}

export default function OpsApp({ user }: { user: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>(() => parseHash().tab ?? "Overview");
  const [site, setSite] = useState<Site>(() => {
    const fromHash = parseHash().site;
    if (fromHash) return fromHash;
    try { return localStorage.getItem("ops.site") === "bolder" ? "bolder" : "synergy"; } catch { return "synergy"; }
  });
  useEffect(() => { try { localStorage.setItem("ops.site", site); } catch {} }, [site]);
  const view = useMemo(() => (data ? forSite(data, site) : null), [data, site]);
  const theme = SITES[site];
  const [editing, setEditing] = useState<any>(null);
  const [toast, setToast] = useState("");
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});

  const load = useCallback(() => api<Data>("data").then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => void load(), [load]);
  useEffect(() => void history.replaceState(null, "", `#${site}/${tab}`), [site, tab]);
  useEffect(() => { document.title = `${theme.short} · Website Ops`; }, [theme]);
  useEffect(() => {
    const onHash = () => {
      const h = parseHash();
      if (h.tab) setTab(h.tab);
      if (h.site) setSite(h.site);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const sync = async (weeks = 1) => {
    setToast(weeks > 1 ? `Syncing ${weeks} weeks of ${theme.name} — the newest shows now, the rest fill in over a minute…` : `Syncing ${theme.name}…`);
    try {
      const snap = await api("sync", { weeks, site });
      const errs = Object.keys(snap.errors ?? {});
      setToast(errs.length ? `${theme.name} synced; not connected or failed: ${errs.join(", ")}` : `${theme.name} synced`);
    } catch (e: any) {
      setToast(`Sync failed: ${e.message}`);
    }
    load();
  };

  const current = editing && data ? (editing._type === "opsContent" && editing._id ? data.content.find((c) => c._id === editing._id) ?? editing : editing) : null;
  // New tasks and content start on the website being viewed; key results stay shared.
  const open = (d: any) => setEditing(d && !d._id && (d._type === "opsTask" || d._type === "opsContent") && !d.site ? { ...d, site } : d);

  return (
    <SiteCtx.Provider value={site}>
    <div data-site={site} className="min-h-screen lg:flex" style={{ "--color-primary-green": theme.primary, "--color-secondary-green": theme.secondary } as CSSProperties}>
      {/* Bolder's look is all sans: its headings drop the serif display face. */}
      <style>{`[data-site=bolder] :is(h1,h2,h3,h4,.font-display){font-family:var(--font-sans);font-weight:700;letter-spacing:-0.02em}
[data-site] select:not([multiple]){appearance:none;-webkit-appearance:none;padding-right:2.25rem;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23737373' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right .7rem center;background-size:15px}`}</style>
      <aside className="sticky top-0 z-30 text-white transition-colors lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-56 lg:flex-col" style={{ background: theme.sidebar }}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 lg:block lg:px-5 lg:pb-4 lg:pt-6">
          <div>
            <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/55">{site === "bolder" && <span className="h-1.5 w-1.5 rounded-full" style={{ background: theme.accent }} />}Website Ops</p>
            {site === "synergy"
              ? <span className="mt-2 inline-flex rounded-lg bg-white px-2.5 py-1.5"><img src={theme.logo} alt={theme.name} className="h-7 w-auto" /></span>
              : <img src={theme.logo} alt={theme.name} className="mt-2.5 h-6 w-auto" />}
          </div>
          <div role="radiogroup" aria-label="Website" className={`flex rounded-lg p-0.5 text-xs font-medium lg:mt-4 ${site === "bolder" ? "bg-white/[0.08]" : "bg-black/20"}`}>
            {(Object.keys(SITES) as Site[]).map((k) => (
              <button
                key={k}
                role="radio"
                aria-checked={site === k}
                onClick={() => { setSite(k); setEditing(null); }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 transition ${site === k ? "bg-white text-neutral-900 shadow-sm" : "text-white/75 hover:text-white"}`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: SITES[k].secondary }} aria-hidden />
                {SITES[k].short}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-sm lg:hidden">
            <span className="text-white/70">{user}</span>
            <button className="text-white/60 hover:text-white" onClick={() => api("logout", {}).then(() => location.reload())}>Sign out</button>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 lg:flex-1 lg:flex-col lg:overflow-visible lg:px-3">
          {NAV.map((item) => {
            const navBtn = (t: Tab, child = false) => {
              const badge =
                t === "Tasks" ? view?.requests?.filter((r) => reqLate(r) || reqStuck(r)).length
                : t === "Feedback" ? view?.feedback.filter((f) => f.status !== "done").length
                : t === "Health" ? (site === "synergy" ? view?.health?.checks.filter((c) => !c.ok).length : 0)
                : t === "Content" ? view?.content.filter((c) => c.status === "review").length
                : t === "Blogs" && site === "synergy" ? data?.inbox?.newRefresh
                : 0;
              return (
                <button key={t} onClick={() => setTab(t)} aria-current={tab === t ? "page" : undefined} className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition ${child ? "lg:py-1.5 lg:pl-10" : ""} ${tab === t ? (site === "bolder" ? "bg-white/[0.09] text-white" : "bg-white/[0.12] text-white") : "text-white/65 hover:bg-white/[0.06] hover:text-white"}`}>
                  {!child && <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="hidden h-[18px] w-[18px] shrink-0 lg:block" style={{ color: tab === t ? theme.accent : undefined }} aria-hidden="true">{TAB_ICON[t]}</svg>}
                  {child && <span className="hidden h-1.5 w-1.5 shrink-0 rounded-full lg:block" style={{ background: tab === t ? theme.accent : "rgba(255,255,255,0.3)" }} aria-hidden />}
                  {child ? TAB_LABEL[t] ?? t : t}
                  {!!badge && <span className={`ml-auto rounded-full px-1.5 text-[10px] font-semibold ${t === "Health" || t === "Tasks" ? "bg-red-500" : "bg-orange-500"} text-white`}>{badge}</span>}
                </button>
              );
            };
            if (typeof item === "string") return navBtn(item);
            const active = item.tabs.includes(tab);
            const shut = groupOpen[item.group] === false && !active;
            return (
              <Fragment key={item.group}>
                {/* On wide screens the group folds; on phones its tabs sit in the row like any other. */}
                <button onClick={() => setGroupOpen({ ...groupOpen, [item.group]: shut })} aria-expanded={!shut} className={`hidden items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition lg:flex ${active ? "text-white" : "text-white/65 hover:bg-white/[0.06] hover:text-white"}`}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px] shrink-0" style={{ color: active ? theme.accent : undefined }} aria-hidden="true">{item.icon}</svg>
                  {item.group}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`ml-auto h-4 w-4 text-white/50 transition ${shut ? "-rotate-90" : ""}`} aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
                <div className={`contents lg:flex lg:flex-col lg:gap-0.5 ${shut ? "lg:hidden" : ""}`}>{item.tabs.map((t) => navBtn(t, true))}</div>
              </Fragment>
            );
          })}
        </nav>
        <div className="hidden items-center gap-3 border-t border-white/10 px-5 py-4 text-sm lg:flex">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 font-semibold text-white">{user.slice(0, 1)}</span>
          <div>
            <p className="font-medium text-white/90">{user}</p>
            <button className="text-xs text-white/50 hover:text-white" onClick={() => api("logout", {}).then(() => location.reload())}>Sign out</button>
          </div>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 pb-16 sm:px-6 lg:ml-56 lg:px-8">
      <header className="flex flex-wrap items-end justify-between gap-3 pb-5 pt-6">
        <div>
          <h1 className={site === "bolder" ? "text-4xl" : "text-3xl"}>{TAB_TITLE[tab] ?? tab}{site === "bolder" && <span style={{ color: theme.accent }}>.</span>}</h1>
          <p className="mt-1 text-sm text-neutral-500">{TAB_SUB[tab](theme.host)}</p>
        </div>
      </header>

      {error && <p className="rounded-lg bg-red-50 p-4 text-sm text-red-800">Could not load: {error}</p>}
      {!data && !error && <p className="text-sm text-neutral-500">Loading…</p>}
      {data && view && (
        <>
          {tab === "Overview" && <Overview key={site} data={view} open={open} sync={() => sync(1)} site={site} />}
          {tab === "Tasks" && <RequestsTab key={site} data={view} site={site} user={user} reload={load} setToast={setToast} />}
          {tab === "Plan" && <BlogPlanTab key={site} data={view} site={site} reload={load} setToast={setToast} />}
          {tab === "Weekly" && <WeeklyTab key={site} data={view} reload={load} site={site} />}
          {tab === "Blogs" && <BlogsTab key={site} data={view} site={site} setToast={setToast} />}
          {tab === "Content" && (
            <>
              {site === "bolder" && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">bolderapps.com runs on Webflow: plan and track Bolder content here, but AI drafting and scheduled publishing only write to the Synergy Labs site.</p>}
              <Content key={site} data={view} open={open} reload={load} setToast={setToast} />
            </>
          )}
          {tab === "Leads" && <LeadsTab key={site} site={site} setToast={setToast} />}
          {tab === "Forms" && <FormsTab key={site} site={site} setToast={setToast} />}
          {tab === "Feedback" && <FeedbackTab key={site} data={view} reload={load} site={site} />}
          {tab === "Health" && (site === "synergy" ? <HealthTab data={view} reload={load} setToast={setToast} /> : <Card title="Not monitored yet"><p className="text-sm text-neutral-600">The daily health checks (pages, forms, sitemap, redirects, schema) run against synergylabs.co. bolderapps.com is hosted by Webflow and is not checked yet.</p></Card>)}
          {tab === "KPIs" && <SiteKpis key={site} data={view} site={site} sync={sync} open={open} />}
          {tab === "Bots" && (
            <div className="space-y-4">
            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Runs per day" sub="Last 14 days" className="lg:col-span-2"><ActivityChart runs={data.runs} /></Card>
              <Card title="By job" sub="Entries in the log">
                <HBars
                  rows={Object.entries(data.runs.reduce<Record<string, number>>((m, r) => ((m[r.job] = (m[r.job] ?? 0) + 1), m), {}))
                    .map(([label, value]) => ({ label, value }))
                    .sort((a, b) => b.value - a.value)}
                  color={C.blue}
                />
                {!data.runs.length && <Empty>No activity yet.</Empty>}
              </Card>
            </div>
            <Card title="Activity">
              <p className="mb-3 text-sm text-neutral-600">
                A log of everything the automations did (KPI syncs, blog tracker, health checks, drafts, publishing, digests), what outside agents wrote through the agent API (marked “agent”), and key actions by people.{" "}
                {data.sources.agents ? "Agent tokens are set." : <span className="text-amber-800">No agent tokens yet (OPS_AGENT_TOKENS in Vercel).</span>}
                <br />
                Schedules (UTC): Mondays 06:00 KPI sync, 06:15 blog tracker, 06:30 topic ideas, 08:00 digest email · daily 07:00 health checks · weekdays 09:00 &amp; 13:00 drafting · hourly publishing. Claude spend in this list:{" "}
                <b>${data.runs.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)}</b>
              </p>
              <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl bg-neutral-50 p-3 text-sm">
                <span className="flex-1">Weekly digest → {data.digestTo || <span className="text-amber-800">no recipients (set OPS_DIGEST_TO)</span>}</span>
                <a className="rounded-lg px-3 py-1.5 font-medium text-neutral-700 ring-1 ring-neutral-300 hover:bg-white" href="/api/ops/digest" target="_blank" rel="noreferrer">Preview</a>
                <Btn
                  disabled={!data.sources.email}
                  onClick={async () => {
                    if (!confirm(`Send the digest to ${data.digestTo} now?`)) return;
                    try {
                      const r = await api("digest", {});
                      setToast(`Sent: ${r.subject}`);
                    } catch (e: any) {
                      setToast(`Send failed: ${e.message}`);
                    }
                  }}
                >
                  Send now
                </Btn>
              </div>
              <RunList runs={data.runs} />
            </Card>
            </div>
          )}
          {current && current._type === "opsContent" && current._id ? (
            <ContentPanel key={current._id + current.status} item={current} data={view} onClose={() => setEditing(null)} onSaved={load} />
          ) : current ? (
            <Editor doc={current} data={view} onClose={() => setEditing(null)} onSaved={load} />
          ) : null}
        </>
      )}
      </main>
      {toast && <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-900 px-4 py-2 text-sm text-white shadow-lg">{toast}</div>}
      <style>{`
        .prose-ops h2 { font-size: 1.5rem; margin: 1.75rem 0 .75rem; }
        .prose-ops h3 { font-size: 1.2rem; margin: 1.25rem 0 .5rem; }
        .prose-ops p { margin: .6rem 0; line-height: 1.65; }
        .prose-ops ul { list-style: disc; padding-left: 1.4rem; margin: .6rem 0; }
        .prose-ops ol { list-style: decimal; padding-left: 1.4rem; margin: .6rem 0; }
        .prose-ops li { margin: .25rem 0; }
        .prose-ops a { color: #007244; text-decoration: underline; }
        .prose-ops table { border-collapse: collapse; margin: 1rem 0; font-size: .9rem; width: 100%; }
        .prose-ops th, .prose-ops td { border: 1px solid #e5e5e5; padding: .4rem .6rem; text-align: left; vertical-align: top; }
        .prose-ops th { background: #fafafa; }
      `}</style>
    </div>
    </SiteCtx.Provider>
  );
}
