// The Ops dashboard UI (mounted by src/pages/ops/index.astro). Pick a website
// (Synergy Labs or Bolder Apps) at the top of the sidebar; every tab -- Overview,
// Requests, Plan, Weekly, Blogs, Content, Forms, Feedback, KPIs, Health, Bots -- then shows
// that site's data (forSite() below), all from the single /api/ops/data payload,
// writing through /api/ops/<action>.
import { Fragment, useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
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
}

// ---- Websites ------------------------------------------------------------------

/**
 * Each website's look. The dashboard's accent is the Tailwind theme colour
 * --color-primary-green / --color-secondary-green, so overriding those two on
 * the root re-colours the sidebar, buttons and active states in one place.
 */
const SITES: Record<Site, { name: string; short: string; host: string; url: string; primary: string; secondary: string }> = {
  synergy: { name: "Synergy Labs", short: "Synergy", host: "synergylabs.co", url: "https://www.synergylabs.co", primary: "#0a332c", secondary: "#007244" },
  bolder: { name: "Bolder Apps", short: "Bolder", host: "bolderapps.com", url: "https://www.bolderapps.com", primary: "#c2410c", secondary: "#9a3412" },
};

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

function FeedbackTab({ data, reload }: { data: Data; reload: () => void }) {
  const [status, setStatus] = useState<"active" | Feedback["status"] | "all">("active");
  const [who, setWho] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const list = data.feedback.filter((f) => (status === "all" ? true : status === "active" ? f.status !== "done" : f.status === status) && (!who || f.assignee === who));
  const opened = data.feedback.find((f) => f._id === openId);
  return (
    <Card
      title={`Site feedback (${data.feedback.filter((f) => f.status !== "done").length} open)`}
      action={
        <div className="flex gap-2 text-sm">
          <select className="rounded-lg border border-neutral-300 px-2 py-1" value={status} onChange={(e) => setStatus(e.target.value as any)}>
            <option value="active">Open + in progress</option><option value="open">Open</option><option value="doing">In progress</option><option value="done">Done</option><option value="all">All</option>
          </select>
          <select className="rounded-lg border border-neutral-300 px-2 py-1" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Anyone</option><option>Pavel</option><option>Andrew</option>
          </select>
        </div>
      }
    >
      <p className="mb-4 text-sm text-neutral-600">
        While you are signed in here, every page of the site (production and staging) shows a <b>Feedback</b> bar in the bottom-left corner: click <b>+ Add</b>, click any element, and write what should change. A screenshot is attached automatically.
      </p>
      {!list.length && <Empty>No feedback{status !== "all" ? " in this view" : ""} yet.</Empty>}
      <ul className="divide-y divide-neutral-100">
        {list.map((f) => (
          <li key={f._id}>
            <button onClick={() => setOpenId(f._id)} className="flex w-full items-start gap-4 py-3 text-left hover:bg-neutral-50">
              {f.screenshot ? <img src={`${f.screenshot}?w=240&h=150&fit=crop`} alt="" className="h-[75px] w-[120px] shrink-0 rounded-lg object-cover ring-1 ring-neutral-200" /> : <div className="h-[75px] w-[120px] shrink-0 rounded-lg bg-neutral-100" />}
              <div className="min-w-0 flex-1">
                <p className="text-xs text-neutral-500">#{f.number} · {f.host.startsWith("dev.") ? "staging " : ""}{f.path} · {f.createdBy}, {new Date(f.createdAt).toLocaleDateString()}</p>
                <p className="line-clamp-2 text-sm font-medium">{f.title}</p>
                <p className="mt-1 text-xs text-neutral-500">{f.assignee ? `→ ${f.assignee}` : "Unassigned"}{f.comments?.length ? ` · 💬 ${f.comments.length}` : ""}</p>
              </div>
              <Pill s={f.status === "open" ? "review" : f.status} label={FB_STATUS[f.status]} />
            </button>
          </li>
        ))}
      </ul>
      {opened && <FeedbackPanel key={opened._id} item={opened} onClose={() => setOpenId(null)} onSaved={reload} />}
    </Card>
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

function toCsv(rows: Submission[], rules: string[]): string {
  const extraKeys = [...new Set(rows.flatMap((r) => (r.extra ?? []).map((x) => x.key)))];
  const head = ["Submitted (UTC)", "Website", "Form", "Name", "Email", "Phone", "Budget", "Message", "Domain", ...extraKeys, "Page", "Country", "City", "Referrer", "Email delivered", "Test", "Test reason", "Environment", "ID"];
  const cell = (v: unknown) => {
    const s = v === undefined || v === null ? "" : String(v);
    // Leading = + - @ would run as a formula in Excel/Sheets; phone numbers
    // ("+1 305 ...") are left as they are.
    const safe = /^[=+\-@]/.test(s) && !/^\+[\d\s().-]+$/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = rows.map((r) => {
    const reason = testReason(r, rules);
    const extra = Object.fromEntries((r.extra ?? []).map((x) => [x.key, x.value]));
    return [r.submittedAt.replace("T", " ").slice(0, 19), SITE_LABEL[siteOf(r)], r.formName, r.name, r.email, r.phone, r.budget, r.message, r.domain, ...extraKeys.map((k) => extra[k]), r.pageUrl, r.country, r.city, r.referrer, r.emailSent === false ? "NO" : r.emailSent ? "yes" : "", reason ? "yes" : "no", reason, r.env, r._id].map(cell).join(",");
  });
  return "﻿" + [head.map(cell).join(","), ...lines].join("\r\n");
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
  history?: ReqEvent[]; comments?: Comment[];
}
const REQ_COLS: [ReqStatus, string][] = [["intake", "Intake"], ["draft", "Draft"], ["staging", "Staging"], ["live", "Live"], ["pushback", "Pushback"]];
const REQ_STATUS_LABEL = Object.fromEntries(REQ_COLS) as Record<ReqStatus, string>;
const REQ_PEOPLE: ReqPerson[] = ["Pavel", "Andrew", "Shawn", "Tulkin", "Chris"];
const REQ_IMPACT: Record<ReqImpact, { label: string; cls: string }> = {
  high: { label: "High", cls: "bg-red-50 text-red-800 ring-red-200" },
  medium: { label: "Medium", cls: "bg-amber-50 text-amber-900 ring-amber-200" },
  pushback: { label: "Pushback", cls: "bg-neutral-100 text-neutral-600 ring-neutral-300" },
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
const ImpactChip = ({ impact }: { impact: ReqImpact }) => <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset ${REQ_IMPACT[impact].cls}`}>{REQ_IMPACT[impact].label}</span>;

function RequestCard({ r, onOpen }: { r: OpsRequest; onOpen: () => void }) {
  const late = reqLate(r);
  const stuck = reqStuck(r);
  return (
    <button onClick={onOpen} className="mb-2 block w-full rounded-lg border border-black/[0.08] bg-white p-3 text-left text-sm shadow-[0_1px_0_rgba(0,0,0,0.03)] transition hover:border-neutral-300">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-500">
        <SiteDot site={r.site} /> {REQ_SITE_LABEL[r.site]} <ImpactChip impact={r.impact} />
        {r.source === "pin" && <span title="From an on-site pin">◍ pin</span>}
      </div>
      <p className="mt-1.5 font-medium leading-snug text-neutral-900">R-{r.number} · {r.title}</p>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-neutral-500">
        <span>{r.waitingOn ? <span className={stuck ? "font-semibold text-red-700" : "font-medium text-neutral-800"}>Waiting on {r.waitingOn} · {reqWorkingDays(r.waitingSince ?? r.createdAt)}d</span> : `From ${r.requester}`}</span>
        <span>
          {r.status === "live" ? `Live ${shortDay(r.liveAt?.slice(0, 10))}` : r.status === "pushback" ? "" : late ? <span className="font-semibold text-red-700">Late · ETA {shortDay(r.eta)}</span> : r.eta ? `ETA ${shortDay(r.eta)}` : r.wantedBy ? `Wanted ${shortDay(r.wantedBy)}` : "No ETA"}
        </span>
      </div>
    </button>
  );
}

const reqInput = "w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm";
const historyText = (e: ReqEvent) => {
  const label: Record<string, string> = { status: "Status", eta: "ETA", impact: "Impact", waitingOn: "Waiting on", owner: "Owner", site: "Site" };
  if (e.field === "created") return e.note ?? "Created";
  return `${label[e.field] ?? e.field}: ${e.from ?? "—"} → ${e.to ?? "—"}`;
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
              {move.to === "pushback" && field("Why is it pushed back? (the requester sees this)", <textarea rows={2} className={reqInput} value={move.note} onChange={(e) => setMove({ ...move, note: e.target.value })} placeholder="No lead path; About gets 1% of form starts" />)}
              {move.to === "live" && !r.liveUrl && field("Live URL (required)", <input className={reqInput} value={move.liveUrl} onChange={(e) => setMove({ ...move, liveUrl: e.target.value })} placeholder="https://www.synergylabs.co/…" />)}
              <div className="flex gap-2">
                <Btn disabled={busy || (move.to === "pushback" && !move.note.trim()) || (move.to !== "intake" && move.to !== "pushback" && !r.eta && !move.eta) || (move.to === "live" && !r.liveUrl && !move.liveUrl.trim())} onClick={confirmMove}>Move</Btn>
                <Btn kind="ghost" onClick={() => setMove(null)}>Cancel</Btn>
              </div>
            </div>
          )}
          {r.status === "pushback" && r.impactWhy && <p className="mt-3 rounded-lg bg-neutral-50 px-3 py-2 text-sm"><b>Pushed back:</b> {r.impactWhy}</p>}
          <div className="mt-4">
            {field("Details", <textarea rows={5} className={reqInput} defaultValue={r.details ?? ""} onBlur={(e) => e.target.value !== (r.details ?? "") && save({ details: e.target.value })} />)}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {urlField("sourceUrl", "Page or Slack link")}
            {urlField("stagingUrl", "Staging URL")}
            {urlField("liveUrl", "Live URL")}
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
              <option value="high">High</option><option value="medium">Medium</option><option value="pushback">Pushback</option>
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
    <Modal title="New request" onClose={onClose}>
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
      {err && <p className="mt-3 text-sm text-red-700">{err}</p>}
      <div className="mt-4 flex gap-2"><Btn disabled={busy || !String(v.title ?? "").trim()} onClick={submit}>Add to Intake</Btn><Btn kind="ghost" onClick={onClose}>Cancel</Btn></div>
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
            {[["Shipped", d.shipped.length], ["In staging", d.staging.length], ["Late", d.late.length], ["Open", d.open]].map(([l, n]) => (
              <div key={l as string} className="rounded-xl bg-neutral-50 p-3"><p className="text-xs text-neutral-500">{l}</p><p className={`text-2xl font-semibold ${l === "Late" && n ? "text-red-700" : ""}`}>{n}</p></div>
            ))}
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            {sec(`Shipped this week (${d.shipped.length})`, d.shipped.map((r) => row(r, r.liveUrl ? <a className="underline" href={r.liveUrl} target="_blank" rel="noreferrer">live ↗</a> : undefined)))}
            {sec(`In staging (${d.staging.length})`, d.staging.map((r) => row(r, r.eta ? `ETA ${shortDay(r.eta)}` : undefined)))}
            {sec(`Late (${d.late.length})`, d.late.map((r) => row(r, `ETA was ${shortDay(r.eta)}`)), "text-red-700")}
            {d.blocked.map((b) => <Fragment key={b.person}>{sec(`Waiting on ${b.person} (${b.items.length})`, b.items.map((r) => row(r, <span className={r.days >= REQ_WAIT_DAYS ? "font-semibold text-red-700" : ""}>{r.days} working day{r.days === 1 ? "" : "s"}</span>)))}</Fragment>)}
            {sec(`Pushed back this week (${d.pushedBack.length})`, d.pushedBack.map((r) => row(r, r.impactWhy)))}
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

function RequestsTab({ data, site, user, reload, setToast }: { data: Data; site: Site; user: string; reload: () => void; setToast: (s: string) => void }) {
  const [impact, setImpact] = useState("");
  const [waiting, setWaiting] = useState("");
  const [requester, setRequester] = useState("");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"board" | "table">(() => { try { return localStorage.getItem("ops.requests.view") === "table" ? "table" : "board"; } catch { return "board"; } });
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [friday, setFriday] = useState(false);
  const [showOldLive, setShowOldLive] = useState(false);
  useEffect(() => { try { localStorage.setItem("ops.requests.view", view); } catch {} }, [view]);
  const all = data.requests ?? [];
  const twoWeeksAgo = new Date(Date.now() - 14 * DAY).toISOString();
  const list = all.filter((r) =>
    (!impact || r.impact === impact) && (!waiting || r.waitingOn === waiting) && (!requester || r.requester === requester) &&
    (!q || `${r.number} ${r.title} ${r.details ?? ""}`.toLowerCase().includes(q.toLowerCase())) &&
    (showOldLive || r.status !== "live" || (r.liveAt ?? r.createdAt) >= twoWeeksAgo)
  );
  const opened = all.find((r) => r._id === openId);
  const late = all.filter(reqLate).length;
  const stuck = all.filter(reqStuck).length;
  const sel = "rounded-lg border border-neutral-300 bg-white px-2 py-1.5 text-sm";
  const sortRank: Record<ReqStatus, number> = { intake: 0, draft: 1, staging: 2, live: 4, pushback: 3 };
  const tableRows = [...list].sort((a, b) => sortRank[a.status] - sortRank[b.status] || (a.eta ?? "9").localeCompare(b.eta ?? "9") || b.number - a.number);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Open", all.filter(reqOpen).length, ""],
          ["High impact, open", all.filter((r) => reqOpen(r) && r.impact === "high").length, ""],
          ["Late", late, late ? "text-red-700" : ""],
          [`Waiting ${REQ_WAIT_DAYS}+ working days`, stuck, stuck ? "text-red-700" : ""],
        ].map(([l, n, tone]) => (
          <div key={l as string} className="rounded-xl border border-black/[0.07] bg-white p-4"><p className="text-xs font-medium text-neutral-500">{l}</p><p className={`mt-1 text-2xl font-semibold ${tone}`}>{n}</p></div>
        ))}
      </div>
      <Card
        title={`Requests · ${SITES[site].name} and both sites`}
        sub="Every ask in one place. Pins left on the site land in Intake by themselves; Marky files from Slack through the agent API."
        action={<div className="flex flex-wrap gap-2"><Btn kind="ghost" onClick={() => setFriday(true)}>Friday sync</Btn><Btn onClick={() => setAdding(true)}>New request</Btn></div>}
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input type="search" className={`${sel} min-w-[180px] flex-1`} placeholder="Search requests…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search requests" />
          <select className={sel} value={impact} onChange={(e) => setImpact(e.target.value)} aria-label="Impact"><option value="">Any impact</option><option value="high">High</option><option value="medium">Medium</option><option value="pushback">Pushback</option></select>
          <select className={sel} value={waiting} onChange={(e) => setWaiting(e.target.value)} aria-label="Waiting on"><option value="">Waiting on anyone</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>
          <select className={sel} value={requester} onChange={(e) => setRequester(e.target.value)} aria-label="Requester"><option value="">Any requester</option>{REQ_PEOPLE.map((p) => <option key={p}>{p}</option>)}</select>
          <div role="radiogroup" aria-label="View" className="flex rounded-lg bg-neutral-100 p-0.5 text-sm">
            {(["board", "table"] as const).map((k) => <button key={k} role="radio" aria-checked={view === k} onClick={() => setView(k)} className={`rounded-md px-3 py-1 capitalize ${view === k ? "bg-white shadow-sm" : "text-neutral-600"}`}>{k}</button>)}
          </div>
        </div>
        {!all.length && <Empty>No requests yet. Add one, or leave a pin on the site.</Empty>}
        {!!all.length && view === "board" && (
          <div className="grid gap-3 overflow-x-auto pb-2" style={{ gridTemplateColumns: "repeat(5, minmax(180px, 1fr))" }}>
            {REQ_COLS.map(([k, l]) => {
              const col = list.filter((r) => r.status === k).sort((a, b) => k === "live" ? (b.liveAt ?? "").localeCompare(a.liveAt ?? "") : Number(reqLate(b)) - Number(reqLate(a)) || (a.impact === "high" ? -1 : 0) - (b.impact === "high" ? -1 : 0) || (a.eta ?? "9").localeCompare(b.eta ?? "9"));
              return (
                <div key={k} className="min-h-[160px] rounded-xl bg-neutral-100/70 p-2">
                  <p className="mb-2 flex justify-between px-1 text-xs font-semibold text-neutral-600">{l}<span className="font-normal text-neutral-400">{col.length}</span></p>
                  {col.map((r) => <RequestCard key={r._id} r={r} onOpen={() => setOpenId(r._id)} />)}
                  {k === "live" && !showOldLive && all.some((r) => r.status === "live" && (r.liveAt ?? r.createdAt) < twoWeeksAgo) && (
                    <button className="w-full px-1 text-left text-xs text-neutral-500 hover:text-neutral-800" onClick={() => setShowOldLive(true)}>Show older than 2 weeks</button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!!all.length && view === "table" && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-neutral-200 text-left text-xs text-neutral-500">{["#", "Request", "Site", "Impact", "Status", "Waiting on", "ETA", "From", "Age"].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {tableRows.map((r) => (
                  <tr key={r._id} onClick={() => setOpenId(r._id)} className="cursor-pointer border-b border-neutral-100 hover:bg-neutral-50">
                    <td className="px-2 py-2 text-neutral-500">R-{r.number}</td>
                    <td className="px-2 py-2 font-medium">{r.title}</td>
                    <td className="whitespace-nowrap px-2 py-2"><span className="inline-flex items-center gap-1.5"><SiteDot site={r.site} />{REQ_SITE_LABEL[r.site]}</span></td>
                    <td className="px-2 py-2"><ImpactChip impact={r.impact} /></td>
                    <td className="px-2 py-2">{REQ_STATUS_LABEL[r.status]}</td>
                    <td className={`whitespace-nowrap px-2 py-2 ${reqStuck(r) ? "font-semibold text-red-700" : ""}`}>{r.waitingOn ? `${r.waitingOn} · ${reqWorkingDays(r.waitingSince ?? r.createdAt)}d` : ""}</td>
                    <td className={`whitespace-nowrap px-2 py-2 ${reqLate(r) ? "font-semibold text-red-700" : ""}`}>{shortDay(r.eta)}</td>
                    <td className="px-2 py-2">{r.requester}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-neutral-500">{Math.round((Date.now() - Date.parse(r.createdAt)) / DAY)}d</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-neutral-500">Leaving Intake needs an ETA · pushing back or moving an ETA later needs a reason · Live needs the live URL · “waiting on” turns red after {REQ_WAIT_DAYS} working days. Every change is kept in the request’s history.</p>
      </Card>
      {opened && <RequestPanel key={opened._id} item={opened} onClose={() => setOpenId(null)} onSaved={reload} setToast={setToast} />}
      {adding && <NewRequest site={site} user={user} onClose={() => setAdding(false)} onCreated={(r) => { setAdding(false); reload(); setOpenId(r._id); setToast(`Added R-${r.number}`); }} />}
      {friday && <FridayModal onClose={() => setFriday(false)} onOpen={(id) => { setFriday(false); setOpenId(id); }} />}
    </div>
  );
}

// ---- App -----------------------------------------------------------------------------------

const TABS = ["Overview", "Requests", "Plan", "Weekly", "Blogs", "Content", "Forms", "Feedback", "KPIs", "Health", "Bots"] as const;
type Tab = (typeof TABS)[number];
const TAB_ICON: Record<Tab, string> = { Overview: "◎", Requests: "☰", Plan: "▤", Weekly: "▦", Blogs: "¶", Content: "✎", Forms: "✉", Feedback: "◍", KPIs: "↗", Health: "♥", Bots: "⚙" };
const TAB_SUB: Record<Tab, (host: string) => string> = {
  Overview: (h) => `${h}: MQLs first, every task ties to a key result.`,
  Requests: (h) => `Every ask for ${h} from Andrew, Shawn, Tulkin and Chris: lead-gen impact, ETA, who it's waiting on.`,
  Plan: (h) => `Who does what for ${h}, week by week, through year-end. Tasks without a website show on both.`,
  Weekly: (h) => `The Q4 OKR sheet’s weekly numbers for ${h}, filled in automatically.`,
  Blogs: (h) => `Every post on ${h}: source, traffic since publish, and the 11-month refresh queue.`,
  Content: (h) => `Content calendar for ${h}: topics, drafts, review and scheduled publishing.`,
  Forms: (h) => `Every form submission on ${h}: filter, search, download.`,
  Feedback: (h) => `Pins left on ${h} (live and staging).`,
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
  const tab = (TABS as readonly string[]).includes(b ?? "") ? (b as Tab) : undefined;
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
    <div className="min-h-screen lg:flex" style={{ "--color-primary-green": theme.primary, "--color-secondary-green": theme.secondary } as CSSProperties}>
      <aside className="sticky top-0 z-30 bg-primary-green text-white transition-colors lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-56 lg:flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 lg:block lg:px-5 lg:pb-4 lg:pt-6">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/60">Website Ops</p>
            <p className="font-display text-2xl leading-tight">{theme.name}</p>
          </div>
          <div role="radiogroup" aria-label="Website" className="flex rounded-lg bg-black/20 p-0.5 text-xs font-medium lg:mt-3">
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
          {TABS.map((t) => {
            const badge =
              t === "Requests" ? view?.requests?.filter((r) => reqLate(r) || reqStuck(r)).length
              : t === "Feedback" ? view?.feedback.filter((f) => f.status !== "done").length
              : t === "Health" ? (site === "synergy" ? view?.health?.checks.filter((c) => !c.ok).length : 0)
              : t === "Content" ? view?.content.filter((c) => c.status === "review").length
              : t === "Blogs" && site === "synergy" ? data?.inbox?.newRefresh
              : 0;
            return (
              <button key={t} onClick={() => setTab(t)} className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition ${tab === t ? "bg-white/[0.12] text-white" : "text-white/65 hover:bg-white/[0.06] hover:text-white"}`}>
                <span className="hidden w-4 text-center text-white/60 lg:inline" aria-hidden>{TAB_ICON[t]}</span>
                {t}
                {!!badge && <span className={`ml-auto rounded-full px-1.5 text-[10px] font-semibold ${t === "Health" || t === "Requests" ? "bg-red-500" : "bg-orange-500"} text-white`}>{badge}</span>}
              </button>
            );
          })}
        </nav>
        <div className="hidden border-t border-white/10 px-5 py-4 text-sm lg:block">
          <p className="text-white/80">{user}</p>
          <button className="text-xs text-white/50 hover:text-white" onClick={() => api("logout", {}).then(() => location.reload())}>Sign out</button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 pb-16 sm:px-6 lg:ml-56 lg:px-8">
      <header className="flex flex-wrap items-end justify-between gap-3 pb-5 pt-6">
        <div>
          <h1 className="text-3xl">{tab}</h1>
          <p className="mt-1 text-sm text-neutral-500">{TAB_SUB[tab](theme.host)}</p>
        </div>
      </header>

      {error && <p className="rounded-lg bg-red-50 p-4 text-sm text-red-800">Could not load: {error}</p>}
      {!data && !error && <p className="text-sm text-neutral-500">Loading…</p>}
      {data && view && (
        <>
          {tab === "Overview" && <Overview key={site} data={view} open={open} sync={() => sync(1)} site={site} />}
          {tab === "Requests" && <RequestsTab key={site} data={view} site={site} user={user} reload={load} setToast={setToast} />}
          {tab === "Plan" && <Plan key={site} data={view} open={open} />}
          {tab === "Weekly" && <WeeklyTab key={site} data={view} reload={load} site={site} />}
          {tab === "Blogs" && <BlogsTab key={site} data={view} site={site} setToast={setToast} />}
          {tab === "Content" && (
            <>
              {site === "bolder" && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">bolderapps.com runs on Webflow: plan and track Bolder content here, but AI drafting and scheduled publishing only write to the Synergy Labs site.</p>}
              <Content key={site} data={view} open={open} reload={load} setToast={setToast} />
            </>
          )}
          {tab === "Forms" && <FormsTab key={site} site={site} setToast={setToast} />}
          {tab === "Feedback" && (
            <>
              {site === "bolder" && <p className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">The feedback bar runs on synergylabs.co only (bolderapps.com is on Webflow), so Bolder pins only appear here once it is added there.</p>}
              <FeedbackTab key={site} data={view} reload={load} />
            </>
          )}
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
  );
}
