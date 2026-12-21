"use client";

import { useState } from "react";
import { Loader2, Search } from "lucide-react";
import { addCreator, updateCreatorContact } from "@/lib/actions";

// Search the TBM creator database (via the /api/creators proxy), tick
// results and add them to this campaign's shortlist. Each pick goes through
// the same addCreator action as the manual form below it, so role checks,
// the duplicate-handle guard and activity logging all stay identical.
type TbmCreator = Record<string, any>;

const handleOf = (c: TbmCreator) => String(c.handle ?? c.username ?? "").replace(/^@/, "");
const compact = (v: any) => (Number(v) ? Intl.NumberFormat("en-IN", { notation: "compact" }).format(Number(v)) : "—");

export function toShortlistFormData(c: TbmCreator) {
  const handle = handleOf(c);
  const fd = new FormData();
  fd.set("name", c.fullName || c.name || handle);
  fd.set("channelHandle", `@${handle}`);
  fd.set("profileUrl", c.profileUrl || `https://www.instagram.com/${handle}/`);
  fd.set("platformPrimary", "INSTAGRAM_REEL");
  fd.set("deliverables", "REEL");
  if (Number(c.followersCount)) fd.set("followers", String(Number(c.followersCount)));
  if (c.city) fd.set("location", c.city);
  if (c.category) fd.set("category", c.category);
  if (c.languages?.[0]) fd.set("language", c.languages[0]);
  // Insights (added 2026-12-21). The TBM API's names for these were never
  // confirmed, so the usual spellings are tried; a missing one is skipped.
  const avgViews = firstNumber(c, ["avgViews", "averageViews", "avgReelViews", "medianViews", "avg_views"]);
  if (avgViews) fd.set("avgViews", String(avgViews));
  const er = firstNumber(c, ["engagementRate", "engagementRatePct", "engagement_rate", "er", "erPercent"]);
  if (er) fd.set("engagementRate", String(er));
  return fd;
}

function firstNumber(c: TbmCreator, keys: string[]): number | null {
  for (const k of keys) {
    const v = c[k] ?? c.instagramInsights?.[k] ?? c.stats?.[k] ?? c.metrics?.[k];
    const n = Number(v);
    if (v != null && v !== "" && Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

// Adds one TBM creator to a campaign shortlist with everything the creator
// database has on them: profile and insights (Audience Size, Median Views, Median ER%), plus WhatsApp/email into the
// Shortlist's Phone/Email columns. Returns addCreator's result unchanged.
export async function addTbmCreatorToShortlist(campaignId: string, c: TbmCreator) {
  const r: any = await addCreator(campaignId, toShortlistFormData(c));
  const phone = c.whatsappNumber || c.phone || c.phoneNumber;
  const email = c.primaryEmail || c.email;
  if (r?.id && !r.duplicate && (phone || email)) {
    try {
      await updateCreatorContact(r.id, {
        ...(phone ? { phone: String(phone) } : {}),
        ...(email ? { email: String(email) } : {}),
      });
    } catch {
      // Contact details are a bonus; the creator is already on the shortlist.
    }
  }
  return r;
}

export default function TbmCreatorSearch({ campaignId, onAdded }: { campaignId: string; onAdded: (created: unknown[]) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<TbmCreator[]>([]);
  const [picked, setPicked] = useState<Record<string, TbmCreator>>({});
  const [busy, setBusy] = useState<"search" | "add" | null>(null);
  const [msg, setMsg] = useState<{ type: "error" | "success"; text: string } | null>(null);

  async function search() {
    if (!q.trim()) return;
    setBusy("search");
    setMsg(null);
    try {
      const res = await fetch(`/api/creators?search=${encodeURIComponent(q.trim())}&limit=20`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? body?.message ?? `Search failed (${res.status})`);
      const list: TbmCreator[] = body?.creators ?? [];
      setResults(list);
      if (!list.length) setMsg({ type: "error", text: "No creators found." });
    } catch (e: any) {
      setMsg({ type: "error", text: e.message });
    } finally {
      setBusy(null);
    }
  }

  async function addPicked() {
    const list = Object.values(picked);
    if (!list.length) return;
    setBusy("add");
    setMsg(null);
    const created: unknown[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];
    for (const c of list) {
      try {
        const r = await addTbmCreatorToShortlist(campaignId, c);
        if (r && "duplicate" in r && r.duplicate) skipped.push(`@${handleOf(c)}`);
        else created.push(r);
      } catch {
        failed.push(`@${handleOf(c)}`);
      }
    }
    setBusy(null);
    setPicked({});
    const parts = [`Added ${created.length}`];
    if (skipped.length) parts.push(`already on shortlist: ${skipped.join(", ")}`);
    if (failed.length) parts.push(`failed: ${failed.join(", ")}`);
    setMsg({ type: failed.length ? "error" : "success", text: parts.join(" · ") });
    if (created.length) onAdded(created);
  }

  const count = Object.keys(picked).length;

  return (
    <div className="mt-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
      <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Search creator database</p>
      <div className="mt-2 flex gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); search(); } }}
          placeholder="Name, @handle, category or city"
          className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:placeholder:text-slate-500"
        />
        <button
          type="button"
          onClick={search}
          disabled={busy !== null}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:border-indigo-500 hover:text-indigo-600 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300"
        >
          {busy === "search" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Search
        </button>
      </div>

      {results.length > 0 && (
        <ul className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100 dark:divide-slate-800 dark:border-slate-800">
          {results.map((c) => {
            const key = handleOf(c) || String(c.id);
            return (
              <li key={key}>
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-xs hover:bg-indigo-50/50 dark:hover:bg-indigo-950/40">
                  <input
                    type="checkbox"
                    checked={!!picked[key]}
                    onChange={(e) => setPicked((p) => { const n = { ...p }; if (e.target.checked) n[key] = c; else delete n[key]; return n; })}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-slate-900 dark:text-white">{c.fullName || c.name || handleOf(c)}</span>
                    <span className="block truncate text-indigo-600 dark:text-indigo-400">@{handleOf(c)}</span>
                  </span>
                  <span className="shrink-0 text-right text-slate-500 dark:text-slate-400">
                    <span className="block font-semibold text-slate-700 dark:text-slate-200">{compact(c.followersCount)}</span>
                    <span className="block">{[c.category, c.city].filter(Boolean).join(" · ") || "—"}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {msg && <p className={`mt-2 text-xs font-medium ${msg.type === "error" ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>{msg.text}</p>}

      {results.length > 0 && (
        <button
          type="button"
          onClick={addPicked}
          disabled={!count || busy !== null}
          className="mt-3 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy === "add" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Add {count || ""} selected to shortlist
        </button>
      )}

      <p className="mt-3 text-[11px] text-slate-400 dark:text-slate-500">Or add one manually below.</p>
    </div>
  );
}
