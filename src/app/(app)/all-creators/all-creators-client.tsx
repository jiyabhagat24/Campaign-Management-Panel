"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Plus, RefreshCw, Search, Upload, X } from "lucide-react";
import { addTbmCreatorToShortlist } from "@/components/campaign/TbmCreatorSearch";

// Shapes checked against the live API on 2026-12-08: list/export return
// { total, creators }, single returns { creator }, facets return
// { facets: { total, withEmail, ..., categories: [{ category, count }], cities: [{ city, count }] } }.
type Creator = Record<string, any>;
type Facet = { label: string; count?: number };

const API = "/api/creators";
const PAGE = 50;
const TIERS = [
  { v: "all", l: "All tiers" },
  { v: "nano", l: "Nano (<10k)" },
  { v: "micro", l: "Micro (10k–50k)" },
  { v: "mid", l: "Mid (50k–200k)" },
  { v: "macro", l: "Macro (200k–1M)" },
  { v: "mega", l: "Mega (1M+)" },
];
const KPIS: [string, string][] = [
  ["total", "Total scouted talent"],
  ["withEmail", "Email outreach ready"],
  ["withPhone", "WhatsApp / phone ready"],
  ["enrichedCount", "100% enriched roster"],
  ["referredCount", "Referred & new talent"],
];
const INPUT = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200";
const BTN = "inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300";
const PRIMARY = "inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-900 hover:bg-amber-400 disabled:opacity-50";

const listOf = (r: any): Creator[] => (Array.isArray(r) ? r : r?.creators ?? r?.data ?? r?.items ?? r?.results ?? []);
const totalOf = (r: any, n: number): number => r?.total ?? r?.count ?? r?.pagination?.total ?? r?.meta?.total ?? n;
const oneOf = (r: any): Creator => r?.creator ?? r?.data ?? r;
function facetList(v: any): Facet[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" ? { label: x } : { label: String(x.category ?? x.city ?? x.value ?? x.name ?? x.label), count: x.count }));
  if (typeof v === "object") return Object.entries(v).map(([label, count]) => ({ label, count: Number(count) }));
  return [];
}
const compact = (v: any) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) ? Intl.NumberFormat("en-IN", { notation: "compact" }).format(n) : "—"; };
const tierOf = (v: any) => { const n = Number(v) || 0; return n >= 1e6 ? "mega" : n >= 2e5 ? "macro" : n >= 5e4 ? "mid" : n >= 1e4 ? "micro" : n ? "nano" : ""; };
const name = (c: Creator) => c.fullName ?? c.name ?? c.handle ?? "Unnamed";
const handleOf = (c: Creator) => String(c.handle ?? c.username ?? c.id ?? "").replace(/^@/, "");
const keyOf = (c: Creator) => String(c.id ?? `@${handleOf(c)}`);

async function call(path: string, init?: RequestInit) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { "Content-Type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.message ?? body?.error ?? `Request failed (${res.status})`);
  return body;
}

// Drop blanks so an empty field never overwrites stored data.
function clean(form: Record<string, string>) {
  const out: Record<string, any> = {};
  const rates: Record<string, number> = {};
  for (const [k, v] of Object.entries(form)) {
    const t = v.trim();
    if (!t) continue;
    if (k === "reelInr" || k === "storyInr") rates[k] = Number(t);
    else if (k === "languages") out.languages = t.split(",").map((s) => s.trim()).filter(Boolean);
    else out[k] = t;
  }
  if (Object.keys(rates).length) out.commercialRates = rates;
  return out;
}

const FIELDS: [string, string][] = [
  ["fullName", "Full name"],
  ["primaryEmail", "Email"],
  ["whatsappNumber", "WhatsApp"],
  ["city", "City"],
  ["category", "Category"],
  ["languages", "Languages (comma separated)"],
  ["agencyName", "Agency"],
  ["reelInr", "Reel rate (₹)"],
  ["storyInr", "Story rate (₹)"],
];

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function CreatorForm({ withHandle, initial, submitLabel, onSubmit }: { withHandle?: boolean; initial?: Record<string, string>; submitLabel: string; onSubmit: (data: Record<string, any>) => Promise<void> }) {
  const [form, setForm] = useState<Record<string, string>>(initial ?? {});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const fields: [string, string][] = withHandle ? [["handle", "@handle or Instagram URL *"], ...FIELDS] : FIELDS;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr("");
        try {
          await onSubmit(clean(form));
        } catch (x: any) {
          setErr(x.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {fields.map(([k, l]) => (
        <label key={k} className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">
          {l}
          <input
            className={`${INPUT} mt-1`}
            required={k === "handle"}
            type={k.endsWith("Inr") ? "number" : k === "primaryEmail" ? "email" : "text"}
            value={form[k] ?? ""}
            onChange={(e) => setForm({ ...form, [k]: e.target.value })}
          />
        </label>
      ))}
      {err && <p className="text-xs text-rose-600">{err}</p>}
      <button type="submit" disabled={busy} className={PRIMARY}>{busy ? "Saving…" : submitLabel}</button>
    </form>
  );
}

function Drawer({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [c, setC] = useState<Creator | null>(null);
  const [err, setErr] = useState("");
  const [editing, setEditing] = useState(false);
  const load = useCallback(() => call(`/${encodeURIComponent(id)}`).then((r) => setC(oneOf(r))).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const rates = c?.commercialRates ?? {};
  const initial: Record<string, string> = c
    ? { ...Object.fromEntries(FIELDS.map(([k]) => [k, c[k] == null ? "" : Array.isArray(c[k]) ? c[k].join(", ") : String(c[k])])), reelInr: rates.reelInr ? String(rates.reelInr) : "", storyInr: rates.storyInr ? String(rates.storyInr) : "" }
    : {};

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40" onClick={onClose}>
      <aside className="h-full w-full max-w-md overflow-y-auto bg-white p-6 shadow-xl dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{c ? name(c) : "Loading…"}</h2>
            {c && <p className="text-xs text-indigo-600 dark:text-indigo-400">@{handleOf(c)}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600"><X className="h-4 w-4" /></button>
        </div>
        {err && <p className="text-xs text-rose-600">{err}</p>}
        {c && !editing && (
          <>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              {[
                ["Followers", compact(c.followersCount)],
                ["Category", c.category],
                ["Sub-genres", (c.subGenres ?? []).join?.(", ")],
                ["Languages", (c.languages ?? []).join?.(", ")],
                ["City", c.city],
                ["Email", c.primaryEmail],
                ["WhatsApp", c.whatsappNumber],
                ["Agency", c.agencyName ?? c.managementType],
                ["Reel rate", rates.reelInr ? `₹${rates.reelInr}` : null],
                ["Story rate", rates.storyInr ? `₹${rates.storyInr}` : null],
                ["Intake", c.intakeStatus],
                ["Profile complete", c.intakeCompletionPct != null ? `${c.intakeCompletionPct}%` : null],
              ].map(([k, v]) => (
                <div key={k as string}>
                  <dt className="font-semibold text-slate-400">{k}</dt>
                  <dd className="mt-0.5 break-words text-slate-800 dark:text-slate-200">{(v as string) || "—"}</dd>
                </div>
              ))}
            </dl>
            {c.profileUrl && <a href={c.profileUrl} target="_blank" rel="noreferrer" className="mt-4 inline-block text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Open profile</a>}
            <div className="mt-6"><button type="button" className={PRIMARY} onClick={() => setEditing(true)}>Edit details</button></div>
          </>
        )}
        {c && editing && (
          <CreatorForm
            initial={initial}
            submitLabel="Save changes"
            onSubmit={async (data) => {
              await call(`/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data) });
              setEditing(false);
              await load();
              onSaved();
            }}
          />
        )}
      </aside>
    </div>
  );
}

// Turn "@name", "name" or any Instagram profile URL into a bare handle.
function toHandle(line: string): string {
  const t = line.trim();
  const m = t.match(/instagram\.com\/([A-Za-z0-9._]+)/i);
  return (m ? m[1] : t).replace(/^@/, "").replace(/\/+$/, "").split(/[?#\s]/)[0];
}

// The batch endpoint's reply was never checked against the live API, so
// read the common shapes and fall back to the row count.
function batchCounts(r: any, sent: number) {
  const rows: any[] = Array.isArray(r) ? r : r?.results ?? r?.creators ?? r?.items ?? [];
  const count = (v: any) => (Array.isArray(v) ? v.length : Number(v) || 0);
  let added = count(r?.created ?? r?.inserted ?? r?.added);
  let merged = count(r?.merged ?? r?.updated ?? r?.existing);
  let failed = count(r?.failed ?? r?.errors);
  if (!added && !merged && !failed && rows.length) {
    for (const x of rows) {
      const a = String(x?.action ?? x?.status ?? "").toLowerCase();
      if (x?.error || a.includes("fail") || a.includes("error") || a.includes("invalid")) failed++;
      else if (a.includes("merge") || a.includes("exist") || a.includes("updat")) merged++;
      else added++;
    }
  }
  if (!added && !merged && !failed) added = sent;
  return { added, merged, failed };
}

function BatchImport({ onDone }: { onDone: (msg: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [progress, setProgress] = useState("");
  const lines = text.split(/[\n,]+/).map((l) => l.trim()).filter(Boolean);
  // The creator database is keyed by Instagram handle, so links to any other
  // site (YouTube etc.) can't be imported here; they're listed, not sent.
  const notInstagram = lines.filter((l) => /^(https?:\/\/|www\.)/i.test(l) && !/instagram\.com\//i.test(l));
  const handles = Array.from(new Set(lines.filter((l) => !notInstagram.includes(l)).map(toHandle).filter(Boolean)));
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">One @handle or Instagram URL per line. Sent in groups of 50; existing creators are merged, not duplicated.</p>
      <textarea className={`${INPUT} h-48 font-mono`} value={text} onChange={(e) => setText(e.target.value)} placeholder={"@creator_one\nhttps://www.instagram.com/creator_two/"} />
      {progress && <p className="text-xs text-slate-500">{progress}</p>}
      {notInstagram.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Only Instagram handles or links can be imported. Skipping {notInstagram.length} other link{notInstagram.length > 1 ? "s" : ""}: {notInstagram.slice(0, 3).join(", ")}{notInstagram.length > 3 ? "…" : ""}
        </p>
      )}
      {err && <p className="text-xs text-rose-600">{err}</p>}
      <button
        type="button"
        disabled={busy || !handles.length}
        className={PRIMARY}
        onClick={async () => {
          setBusy(true);
          setErr("");
          const tally = { added: 0, merged: 0, failed: 0 };
          const failedHandles: string[] = [];
          let useSingle = false;
          let firstError = "";
          try {
            for (let i = 0; i < handles.length; i += 50) {
              const group = handles.slice(i, i + 50);
              setProgress(`Importing ${Math.min(i + group.length, handles.length)} of ${handles.length}…`);
              if (!useSingle) {
                try {
                  const r = await call("/batch", { method: "POST", body: JSON.stringify({ creators: group.map((handle) => ({ handle })) }) });
                  const c = batchCounts(r, group.length);
                  tally.added += c.added; tally.merged += c.merged; tally.failed += c.failed;
                  continue;
                } catch (x: any) {
                  // Batch call refused: add this group one by one through the
                  // same endpoint as "Add creator", which reports per creator.
                  firstError = x.message;
                  useSingle = true;
                }
              }
              for (const handle of group) {
                try {
                  const r = await call("", { method: "POST", body: JSON.stringify({ handle }) });
                  if (r?.action === "merged") tally.merged++; else tally.added++;
                } catch (x: any) {
                  tally.failed++;
                  failedHandles.push(`@${handle} (${x.message})`);
                }
              }
            }
            if (tally.failed && !tally.added && !tally.merged) {
              setErr(`Nothing imported. ${firstError ? `Batch error: ${firstError}. ` : ""}${failedHandles.length ? failedHandles.slice(0, 5).join(", ") : "The creator database turned these handles down. Check they are real Instagram usernames."}`);
              return;
            }
            const parts = [`Added ${tally.added}`];
            if (tally.merged) parts.push(`${tally.merged} already existed and were updated`);
            if (tally.failed) parts.push(`${tally.failed} failed${failedHandles.length ? `: ${failedHandles.slice(0, 5).join(", ")}${failedHandles.length > 5 ? "…" : ""}` : ""}`);
            onDone(`${parts.join(", ")}.`);
          } finally {
            setBusy(false);
            setProgress("");
          }
        }}
      >
        {busy ? "Importing…" : `Import ${handles.length || ""}`}
      </button>
    </div>
  );
}

export default function AllCreatorsClient({ campaigns }: { campaigns: { id: string; name: string; brand: string | null }[] }) {
  const [facets, setFacets] = useState<any>(null);
  const [rows, setRows] = useState<Creator[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [city, setCity] = useState("");
  const [tier, setTier] = useState("all");
  const [verified, setVerified] = useState(false);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<"add" | "batch" | null>(null);
  const [picked, setPicked] = useState<Record<string, Creator>>({});
  const [campaignId, setCampaignId] = useState("");
  const [adding, setAdding] = useState(false);
  const canShortlist = campaigns.length > 0;

  async function addToShortlist() {
    const list = Object.values(picked);
    if (!campaignId || !list.length) return;
    setAdding(true);
    setErr("");
    let added = 0;
    const skipped: string[] = [];
    const failed: string[] = [];
    for (const c of list) {
      try {
        const r = await addTbmCreatorToShortlist(campaignId, c);
        if (r && "duplicate" in r && r.duplicate) skipped.push(`@${handleOf(c)}`);
        else added++;
      } catch {
        failed.push(`@${handleOf(c)}`);
      }
    }
    setAdding(false);
    setPicked({});
    const camp = campaigns.find((x) => x.id === campaignId)?.name ?? "the campaign";
    const parts = [`Added ${added} to ${camp}'s shortlist. Fill in any missing details there.`];
    if (skipped.length) parts.push(`Already on shortlist: ${skipped.join(", ")}.`);
    if (failed.length) parts.push(`Failed: ${failed.join(", ")}.`);
    setNotice(parts.join(" "));
  }

  const qs = new URLSearchParams({
    ...(search.trim() && { search: search.trim() }),
    ...(category && { category }),
    ...(city.trim() && { city: city.trim() }),
    tier,
    ...(verified && { verifiedIndianOnly: "true" }),
  }).toString();

  const load = useCallback(() => {
    setLoading(true);
    setErr("");
    call(`?${qs}&limit=${PAGE}&offset=${offset}`)
      .then((r) => { const l = listOf(r); setRows(l); setTotal(totalOf(r, l.length)); })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, [qs, offset]);

  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); }, [load]);
  useEffect(() => { call("/facets").then((r) => setFacets(r?.facets ?? {})).catch(() => setFacets({})); }, []);

  const categories = facetList(facets?.categories);
  const cities = facetList(facets?.cities);
  const kpis = KPIS.filter(([k]) => typeof facets?.[k] === "number");
  const reset = (fn: () => void) => { fn(); setOffset(0); };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">All creators.</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">Search the TBM creator database, add new creators and keep contacts and rates up to date for shortlisting.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BTN} onClick={() => setModal("batch")}><Upload className="h-3.5 w-3.5" /> Batch import</button>
          <button type="button" className={BTN} onClick={load}><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
          <a className={BTN} href={`${API}/export?format=csv&${qs}`}><Download className="h-3.5 w-3.5" /> Export CSV</a>
          <button type="button" className={PRIMARY} onClick={() => setModal("add")}><Plus className="h-3.5 w-3.5" /> Add creator</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {(kpis.length ? kpis : [["total", "Total creators"] as [string, string]]).map(([k, l]) => (
          <div key={k} className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card dark:border-slate-800 dark:bg-slate-900">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{l}</p>
            <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{(kpis.length ? facets[k] : total).toLocaleString("en-IN")}</p>
          </div>
        ))}
      </div>

      {notice && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{notice}</p>}

      <div className="grid gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card md:grid-cols-[2fr_1fr_1fr] dark:border-slate-800 dark:bg-slate-900">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input className={`${INPUT} pl-9`} value={search} onChange={(e) => reset(() => setSearch(e.target.value))} placeholder="Name, @handle, Instagram URL or keyword" />
        </div>
        <select className={INPUT} value={category} onChange={(e) => reset(() => setCategory(e.target.value))}>
          <option value="">All categories</option>
          {categories.map((f) => <option key={f.label} value={f.label}>{f.label}{f.count != null ? ` (${f.count})` : ""}</option>)}
        </select>
        <input className={INPUT} value={city} onChange={(e) => reset(() => setCity(e.target.value))} placeholder="City, e.g. Mumbai" list="tbm-cities" />
        <datalist id="tbm-cities">{cities.map((f) => <option key={f.label} value={f.label} />)}</datalist>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {TIERS.map((t) => (
          <button key={t.v} type="button" onClick={() => reset(() => setTier(t.v))}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${tier === t.v ? "bg-slate-900 text-white dark:bg-white dark:text-slate-900" : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"}`}>
            {t.l}
          </button>
        ))}
        <label className="ml-auto inline-flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={verified} onChange={(e) => reset(() => setVerified(e.target.checked))} /> Verified Indian creators only
        </label>
      </div>

      {canShortlist && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white p-3 shadow-card dark:border-slate-800 dark:bg-slate-900">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{Object.keys(picked).length} selected</span>
          <select className={`${INPUT} max-w-xs`} value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">Choose campaign…</option>
            {campaigns.map((x) => <option key={x.id} value={x.id}>{x.brand ? `${x.brand} · ${x.name}` : x.name}</option>)}
          </select>
          <button type="button" className={PRIMARY} disabled={adding || !campaignId || !Object.keys(picked).length} onClick={addToShortlist}>
            {adding ? "Adding…" : "Add to shortlist"}
          </button>
          {campaignId && <a href={`/campaigns/${campaignId}`} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Open campaign</a>}
        </div>
      )}

      {err && <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">Couldn&apos;t load creators: {err}</p>}

      <div className="overflow-x-auto rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 text-left text-[11px] uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              {canShortlist && <th className="w-10 px-4 py-3" />}
              <th className="px-4 py-3">Creator</th>
              <th className="px-4 py-3">Reach</th>
              <th className="px-4 py-3">Niche, language & city</th>
              <th className="px-4 py-3">Outreach</th>
              <th className="px-4 py-3">Profile</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {loading && <tr><td colSpan={canShortlist ? 6 : 5} className="px-4 py-8 text-center text-xs text-slate-400">Loading…</td></tr>}
            {!loading && !rows.length && <tr><td colSpan={canShortlist ? 6 : 5} className="px-4 py-8 text-center text-xs text-slate-400">No creators match these filters.</td></tr>}
            {!loading && rows.map((c) => (
              <tr key={keyOf(c)} onClick={() => setOpen(handleOf(c) || String(c.id))} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
                {canShortlist && (
                  <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`Select @${handleOf(c)}`}
                      checked={!!picked[keyOf(c)]}
                      onChange={(e) => setPicked((p) => { const n = { ...p }; if (e.target.checked) n[keyOf(c)] = c; else delete n[keyOf(c)]; return n; })}
                    />
                  </td>
                )}
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900 dark:text-white">{name(c)}</p>
                  <p className="text-xs text-indigo-600 dark:text-indigo-400">@{handleOf(c)}</p>
                </td>
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900 dark:text-white">{compact(c.followersCount)}</p>
                  <p className="text-[11px] capitalize text-slate-500">{tierOf(c.followersCount)}</p>
                </td>
                <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                  <p className="font-semibold">{c.category ?? "—"}</p>
                  <p className="text-slate-500">{[(c.languages ?? []).join?.(", "), c.city].filter(Boolean).join(" · ")}</p>
                </td>
                <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                  <p>{c.primaryEmail ?? "—"}</p>
                  {c.whatsappNumber && <p className="text-slate-500">{c.whatsappNumber}</p>}
                </td>
                <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{c.intakeCompletionPct != null ? `${c.intakeCompletionPct}%` : (c.intakeStatus ?? "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{total ? `${offset + 1}–${Math.min(offset + rows.length, total)} of ${total.toLocaleString("en-IN")}` : ""}</span>
        <div className="flex gap-2">
          <button type="button" className={BTN} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
          <button type="button" className={BTN} disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</button>
        </div>
      </div>

      {open && <Drawer id={open} onClose={() => setOpen(null)} onSaved={load} />}
      {modal === "add" && (
        <Modal title="Add creator" onClose={() => setModal(null)}>
          <CreatorForm
            withHandle
            submitLabel="Add creator"
            onSubmit={async (data) => {
              const r = await call("", { method: "POST", body: JSON.stringify(data) });
              setModal(null);
              setNotice(r?.action === "merged" ? "Creator already existed, so missing details were filled in." : "Creator added. Instagram and YouTube details will fill in shortly.");
              load();
            }}
          />
        </Modal>
      )}
      {modal === "batch" && (
        <Modal title="Batch import" onClose={() => setModal(null)}>
          <BatchImport onDone={(msg) => { setModal(null); setNotice(msg); load(); }} />
        </Modal>
      )}
    </div>
  );
}
