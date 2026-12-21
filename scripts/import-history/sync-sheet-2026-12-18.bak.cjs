// Sync the "Campaign Panel Historical" sheet into the panel. Adds what is missing and fills
// panel fields that are blank. Never overwrites a panel value that differs: those are listed
// as conflicts in the plan for a person to decide.
// Run from the campaign-management-panel folder:
//   node scripts/import-history/sync-sheet.cjs <csvDir>           -> dry run: writes sync-plan.md + sync-ops.json
//   node scripts/import-history/sync-sheet.cjs <csvDir> --apply   -> runs the ops, logs created ids and old values
//   node scripts/import-history/sync-sheet.cjs --rollback          -> undoes the logged run
// <csvDir> holds the tabs exported as CSV: newcampaign, briefs, shortlist, onboarding, team, payouts.
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require(path.join(process.cwd(), "node_modules/@prisma/client"));
const p = new PrismaClient();
const DIR = __dirname;
const LOG = path.join(DIR, "sync-log.json");
const APPLY = process.argv.includes("--apply");
const ROLLBACK = process.argv.includes("--rollback");
const CSV_DIR = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : null;
const CREATED_BY_EMAIL = process.env.IMPORT_CREATED_BY_EMAIL || "jiya.bhagat@theboredmonkey.com";
// Campaigns created in the panel directly (not by the 27 Nov import). C019 is matched on shared creators.
const MANUAL = { C005: "cmwucwrld00011to82617wvpu", C009: "cmwvz6rut0001fddb4wwiu25m", C013: "cmww51aa80001qq0cumamdxtn", C014: "cmww5e41c000131qpyjpgcn9d", C019: "cmwow5mqv0001w250zq7uticy" };

function csv(name) {
  const s = fs.readFileSync(path.join(CSV_DIR, name + ".csv"), "utf8");
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; } else if (c !== "\r") f += c;
  }
  row.push(f); rows.push(row);
  return rows.slice(3).map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean) && !(r[0] || "").startsWith("SAMPLE"));
}
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const blank = (v) => v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));
const num = (s) => { if (!s) return null; const n = Number(String(s).replace(/[₹,%\s]/g, "")); return Number.isFinite(n) ? n : null; };
const date = (s) => { if (!s) return null; const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/); return m ? new Date(`${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T00:00:00+05:30`) : null; };
const yes = (s) => /^y(es)?$/i.test(s || "");
const enumOf = (s, opts) => { const k = norm(s); return opts.find((o) => norm(o) === k || norm(o).startsWith(k) && k.length > 3) || null; };
const DTYPE = { reel: "REEL", collabreel: "COLLAB_REEL", ytdedicated: "YT_DEDICATED", ytintegrated: "YT_INTEGRATED", ytconceptual: "YT_CONCEPTUAL", ytshorts: "YT_SHORTS" };
const EXEC = { REEL: "INSTAGRAM_REEL", COLLAB_REEL: "INSTAGRAM_REEL", YT_DEDICATED: "YOUTUBE_LONG", YT_INTEGRATED: "YOUTUBE_LONG", YT_CONCEPTUAL: "YOUTUBE_LONG", YT_SHORTS: "YOUTUBE_SHORTS" };
const LABEL = { REEL: "Reel", COLLAB_REEL: "Collab Reel", YT_DEDICATED: "YT Dedicated", YT_INTEGRATED: "YT Integrated", YT_CONCEPTUAL: "YT Conceptual", YT_SHORTS: "YT Shorts" };
const dtype = (s) => DTYPE[norm(s)] || null;
const unq = (v) => String(v).replace(/\?[^",\s]*/g, '').replace(/\/(?=[",]|$)/g, '');
const sameVal = (a, b) => typeof a === 'string' && /https?:/.test(a) ? norm(unq(a)) === norm(unq(b)) : (a instanceof Date || b instanceof Date) ? +new Date(a) === +new Date(b) : typeof a === "number" || typeof b === "number" ? Number(a) === Number(b) : norm(String(a)) === norm(String(b));
const show = (v) => v instanceof Date ? v.toISOString().slice(0, 10) : v;

async function rollback() {
  if (!fs.existsSync(LOG)) return console.log("No sync-log.json, nothing to roll back.");
  const log = JSON.parse(fs.readFileSync(LOG, "utf8"));
  for (const u of [...log.updates].reverse()) await p[u.model].update({ where: { id: u.id }, data: u.before });
  for (const c of [...log.created].reverse()) await p[c.model].deleteMany({ where: { id: c.id } });
  console.log(`Rolled back ${log.updates.length} updates and ${log.created.length} created rows.`);
  fs.renameSync(LOG, LOG.replace(".json", `-rolledback-${Date.now()}.json`));
}

async function main() {
  if (ROLLBACK) return rollback();
  if (!CSV_DIR) throw new Error("Give the CSV folder as the first argument.");
  const log = JSON.parse(fs.readFileSync(path.join(DIR, "import-log.json"), "utf8"));
  const codeToId = { ...Object.fromEntries(log.created.map((c) => [c.code, c.id])), ...MANUAL };
  const users = await p.user.findMany({ select: { id: true, name: true, email: true, role: true } });
  const findUser = (ref) => {
    const r = (ref || "").trim().toLowerCase(); if (!r) return null;
    const byMail = users.filter((u) => u.email.toLowerCase() === r || (r.includes("@") && u.email.toLowerCase().split("@")[0] === r.split("@")[0]));
    if (byMail.length === 1) return byMail[0];
    const parts = r.split(/\s+/);
    const m = users.filter((u) => u.role !== "CLIENT" && parts.every((w) => u.name.toLowerCase().split(/\s+/).includes(w)));
    return m.length === 1 ? m[0] : null;
  };
  const camps = await p.campaign.findMany({
    where: { id: { in: Object.values(codeToId) } },
    include: {
      platformBriefs: { include: { languageRequirements: true } }, teamMembers: true,
      creators: { include: { deliverables: true, shortlistDeliverables: true } },
    },
  });
  const byId = new Map(camps.map((c) => [c.id, c]));
  const camp = (code) => byId.get(codeToId[code]);

  const ops = [];       // { kind, model, id?, data, label, ref? }
  const conflicts = []; // panel value differs from sheet, not touched
  const unplaced = [];  // sheet rows that can't be placed
  const fill = (model, row, fields, label) => {
    const data = {};
    for (const [k, v] of Object.entries(fields)) {
      if (blank(v) || v === false) continue;
      if (blank(row[k]) || row[k] === false) data[k] = v;
      else if (!sameVal(row[k], v)) conflicts.push({ label, field: k === 'pocUserId' ? 'POC' : k, panel: k === 'pocUserId' ? (users.find((u) => u.id === row[k]) || {}).name : show(row[k]), sheet: k === 'pocUserId' ? (users.find((u) => u.id === v) || {}).name : show(v) });
    }
    if (Object.keys(data).length) ops.push({ kind: 'update', model, id: row.id, data, label });
  };

  // ---------- Campaigns ----------
  for (const r of csv("newcampaign")) {
    const c = camp(r[0]);
    if (!c) { unplaced.push(`New Campaign ${r[0]} "${r[1]}": no panel campaign`); continue; }
    const fee = num(r[12]); const retainer = /retainer/i.test(r[11]);
    const urls = r[10] && !/^(na|-)$/i.test(r[10]) ? r[10].split(/\s*,\s*/).filter((u) => /^https?:/.test(u)) : [];
    fill("campaign", c, {
      businessType: enumOf(r[3], ["NEW", "EXISTING"]), campaignType: /onboard/i.test(r[4]) ? "ONBOARDED" : /pitch/i.test(r[4]) ? "PITCHING" : null,
      campaignObjective: r[5] || null, targetAudience: r[6] || null, clientWebsiteUrl: r[7] || null, productCategory: r[8] || null,
      sku: r[9] && r[9] !== "-" ? r[9] : null, productUrls: urls.length ? JSON.stringify(urls) : null, productUrl: urls[0] || null,
      financeFeeType: /retainer/i.test(r[11]) ? "RETAINER" : /project/i.test(r[11]) ? "PERCENTAGE" : null,
      financeAgencyFeePercent: fee != null && fee <= 100 ? fee : null, financeRetainerFee: retainer && fee > 100 ? fee : null,
      shortlistingDeadline: date(r[13]), endDate: date(r[14]), budgetQuoted: num(r[15]), brief: r[16] || null, startDate: date(r[17]),
    }, `Campaign ${r[0]} ${c.name}`);
  }

  // ---------- Platform briefs ----------
  for (const r of csv("briefs")) {
    const c = camp(r[0]);
    if (!c) { unplaced.push(`Platform Brief ${r[0]} ${r[1]}: no panel campaign`); continue; }
    const langs = (r[6] || "").split(/\s*,\s*/).map((x) => x.match(/^([A-Za-z]+)\s*[:\-]\s*(\d+)$/)).filter(Boolean).map((m) => ({ language: m[1], creatorsRequired: Number(m[2]) }));
    const fields = { category: r[2] || null, deliverables: r[3] || null, budgetPerCreatorMin: num(r[4]), budgetPerCreatorMax: num(r[5]) };
    const b = c.platformBriefs.find((x) => norm(x.platform) === norm(r[1]));
    const label = `Brief ${r[0]} ${r[1]}`;
    if (!b) {
      ops.push({ kind: "create", model: "campaignPlatformBrief", label, data: { campaignId: c.id, platform: r[1], ...fields, totalCreatorsRequired: langs.reduce((s, l) => s + l.creatorsRequired, 0) || null, languageRequirements: { create: langs } } });
    } else {
      fill("campaignPlatformBrief", b, { ...fields, totalCreatorsRequired: langs.reduce((s, l) => s + l.creatorsRequired, 0) || null }, label);
      if (!b.languageRequirements.length && langs.length) for (const l of langs) ops.push({ kind: "create", model: "campaignPlatformLanguageRequirement", label: `${label} language ${l.language}`, data: { platformBriefId: b.id, ...l } });
    }
  }

  // ---------- Shortlist (merge repeated rows per creator) ----------
  const sl = new Map();
  for (const r of csv("shortlist")) {
    if (!r[1]) continue;
    if (!r[0]) { unplaced.push(`Shortlist "${r[1]}": no campaign code`); continue; }
    const key = r[0] + "|" + norm(r[1]);
    const prev = sl.get(key);
    const types = (r[3] || "").split(/\s*,\s*/).map(dtype).filter(Boolean);
    if (prev) { prev.types.push(...types); for (let i = 0; i < r.length; i++) if (!prev.r[i] && r[i]) prev.r[i] = r[i]; } else sl.set(key, { r: [...r], types });
  }
  const onb = new Map();
  for (const r of csv("onboarding")) {
    if (!r[1]) continue;
    if (!r[0]) { unplaced.push(`Onboarding "${r[1]}" ${r[2]}: no campaign code`); continue; }
    const key = r[0] + "|" + norm(r[1]);
    (onb.get(key) || onb.set(key, []).get(key)).push(r);
  }
  const pay = new Map();
  for (const r of csv("payouts")) if (r[0] && r[1]) pay.set(r[0] + "|" + norm(r[1]), r);

  const intent = (s) => enumOf(s, ["PENDING", "INTERESTED", "NEGOTIATING", "ONBOARD", "REJECTED"]);
  const payStatus = (s) => ({ notstarted: "NOT_STARTED", advancepaid: "ADVANCE_PAID", inprocess: "IN_PROCESS", paid: "PAID" }[norm(s)] || null);
  const delivFields = (o) => {
    const t = dtype(o[2]);
    const product = { ordered: "ORDERED", intransit: "IN_TRANSIT", delivered: "DELIVERED" }[norm(o[3])] || null;
    const script = { sentforapproval: "SENT_FOR_APPROVAL", feedback: "FEEDBACK", revised: "REVISED", approved: "APPROVED" }[norm(o[5])] || null;
    const content = { inshoot: "IN_SHOOT", internalapproval: "INTERNAL_APPROVAL", externalapproval: "EXTERNAL_APPROVAL", changes: "CHANGES", approved: "APPROVED" }[norm(o[9])] || null;
    return {
      type: t, platform: t ? EXEC[t] : null, title: t ? LABEL[t] : o[2] || null,
      productStatus: product, productEta: date(o[4]), scriptStatus: script, scriptDocUrl: o[6] || null, scriptApprovalDeadline: date(o[8]),
      contentStatus: content, reviewLink: o[10] || null, videoDraftDeadline: date(o[12]), liveLink: o[13] || null, liveDate: date(o[14]),
      views: num(o[16]), likes: num(o[17]), comments: num(o[18]),
    };
  };
  const delivStatus = (f) => f.liveLink ? "LIVE" : f.contentStatus === "APPROVED" ? "CONTENT_APPROVED" : f.scriptStatus === "APPROVED" ? "SCRIPT_APPROVED" : f.productStatus === "DELIVERED" ? "PRODUCT_DELIVERED" : "PLANNED";
  const delivData = (f) => {
    const d = { platform: f.platform, title: f.title, status: delivStatus(f) };
    for (const k of ["productStatus", "productEta", "scriptStatus", "scriptDocUrl", "scriptApprovalDeadline", "contentStatus", "reviewLink", "videoDraftDeadline", "liveLink", "liveDate", "views", "likes", "comments"]) if (!blank(f[k])) d[k] = f[k];
    return d;
  };

  for (const [key, { r, types }] of sl) {
    const c = camp(r[0]);
    if (!c) { unplaced.push(`Shortlist ${r[0]} ${r[1]}: no panel campaign`); continue; }
    const finalIntent = intent(r[22]);
    const status = finalIntent === "ONBOARD" ? "ONBOARDED" : finalIntent === "REJECTED" ? "CLIENT_REJECTED" : intent(r[18]) === "NEGOTIATING" ? "CLIENT_NEGOTIATING" : intent(r[18]) === "INTERESTED" ? "CLIENT_LIKED" : "SHORTLISTED";
    const poc = findUser(r[15]);
    const py = pay.get(key); pay.delete(key);
    const isYt = /youtu/i.test(r[2]);
    const fields = {
      category: r[11] || null, language: r[9] || null, location: r[10] && r[10] !== "NA" ? r[10] : null, contactPhone: r[12] || null, contactEmail: r[13] || null,
      internalCost: num(r[14]) ?? (py ? num(py[3]) : null), quotedCost: num(r[16]), clientIntent: intent(r[18]), clientCounterCost: num(r[19]), clientRemark: r[20] || null,
      finalQuotedCost: num(r[21]), clientFinalIntent: finalIntent, pocUserId: poc ? poc.id : null,
      usageDurationDays: num(r[4]) || null, rightsOfUsage: num(r[4]) > 0,
      payoutInvoiceRaised: py ? yes(py[4]) : false, payoutInvoiceReceived: py ? yes(py[5]) : false,
      payoutPaymentStatus: py ? payStatus(py[6]) : null, payoutAdvance: py ? py[7] || null : null, payoutRemark: py ? py[8] || null : null,
    };
    if (r[15] && !poc) unplaced.push(`Shortlist ${r[0]} ${r[1]}: POC "${r[15]}" has no panel login`);
    const rows = (onb.get(key) || []).map(delivFields); onb.delete(key);
    const x = c.creators.find((x) => norm(x.channelHandle) === norm(r[1]) || norm(x.name) === norm(r[1]));
    const label = `Creator ${r[0]} ${r[1]}`;
    if (!x) {
      const data = { campaignId: c.id, name: r[1].replace(/^@\s*/, ""), channelHandle: r[1].replace(/^@\s*/, "").replace(/\/$/, ""), profileUrl: isYt ? null : r[2] || null, youtubeUrl: isYt ? r[2] : null,
        platformPrimary: types[0] ? EXEC[types[0]] : isYt ? "YOUTUBE_LONG" : "INSTAGRAM_REEL", status, quotedCostPublished: yes(r[17]) || status === "ONBOARDED",
        commercialsLocked: status === "ONBOARDED", onboardedAt: status === "ONBOARDED" ? c.startDate : null, pricingQueueEnteredAt: fields.internalCost != null ? c.startDate : null };
      for (const [k, v] of Object.entries(fields)) if (!blank(v)) data[k] = v;
      if (!data.payoutPaymentStatus) delete data.payoutPaymentStatus;
      ops.push({ kind: "createCreator", label, data, types, deliverables: rows.filter((f) => f.platform).map((f) => ({ type: f.type, ...delivData(f) })) });
      for (const f of rows) if (!f.platform) unplaced.push(`${label}: Onboarding deliverable "${f.title}" is not a known type`);
      continue;
    }
    if (fields.payoutPaymentStatus && x.payoutPaymentStatus === "NOT_STARTED" && fields.payoutPaymentStatus !== "NOT_STARTED") { x.payoutPaymentStatus = null; }
    fill("creator", x, fields, label);
    // shortlist deliverable types the panel doesn't have yet
    const have = x.shortlistDeliverables.map((s) => s.deliverableType);
    for (const t of types) { const i = have.indexOf(t); if (i >= 0) have.splice(i, 1); else ops.push({ kind: "create", model: "shortlistDeliverable", label: `${label} shortlist type ${LABEL[t]}`, data: { creatorId: x.id, deliverableType: t } }); }
    // onboarding rows: match by live link, else by an unlinked deliverable of the same platform
    const pool = [...x.deliverables];
    for (const f of rows) {
      if (!f.platform) { unplaced.push(`${label}: Onboarding deliverable "${f.title}" is not a known type`); continue; }
      let d = f.liveLink && pool.find((d) => (d.liveLink || "").trim() === f.liveLink);
      if (!d) d = pool.find((d) => d.platform === f.platform && !d.liveLink) || (!f.liveLink && pool.find((d) => d.platform === f.platform));
      if (d) { pool.splice(pool.indexOf(d), 1); const { status, platform, title, ...rest } = delivData(f); fill("deliverable", d, rest, `${label} ${f.title}${f.liveLink ? " " + f.liveLink : ""}`); }
      else ops.push({ kind: "create", model: "deliverable", label: `${label} new ${f.title}${f.liveLink ? " " + f.liveLink : ""}`, data: { creatorId: x.id, ...delivData(f) } });
    }
  }
  for (const [key, rows] of onb) unplaced.push(`Onboarding ${key.split("|")[0]} ${rows[0][1]} (${rows.length} rows): creator not on the Shortlist tab`);
  for (const [, r] of pay) unplaced.push(`Creator Payouts ${r[0]} ${r[1]} ₹${r[3] || "?"}: creator not on the Shortlist tab for that campaign`);

  // ---------- Team ----------
  const ROLE = { campaignmanager: "CAMPAIGN_MANAGER", irmanager: "IR_MANAGER", irexecutive: "IR_EXECUTIVE", irintern: "IR_INTERN", brandsolutions: "BRAND_SOLUTIONS", finance: "FINANCE", cxo: "CXO", ai: "AI", businessdevelopment: "BUSINESS_DEVELOPMENT" };
  const seen = new Set();
  for (const r of csv("team")) {
    const c = camp(r[0]); const u = findUser(r[1]); const role = ROLE[norm(r[3])];
    if (!c || !u || !role) { unplaced.push(`Team ${r[0]} ${r[1]} ${r[3]}: ${!c ? "no panel campaign" : !u ? "no panel login found" : "unknown role"}`); continue; }
    const k = c.id + u.id + role;
    if (seen.has(k) || c.teamMembers.some((t) => t.userId === u.id && t.roleOnCampaign === role)) continue;
    seen.add(k);
    ops.push({ kind: "create", model: "campaignTeamMember", label: `Team ${r[0]} ${u.name} (${r[3]})`, data: { campaignId: c.id, userId: u.id, roleOnCampaign: role } });
  }

  // ---------- Report ----------
  const count = (k, m) => ops.filter((o) => o.kind === k && (!m || o.model === m)).length;
  let md = `# Sheet → panel sync plan (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)\n\nOnly adds missing rows and fills blank panel fields. Panel values that differ are listed under Conflicts and left alone.\n\n`;
  md += `| Change | Count |\n|---|---|\n| New creators (with their deliverables) | ${count("createCreator")} |\n| New deliverables on existing creators | ${count("create", "deliverable")} |\n| New shortlist deliverable types | ${count("create", "shortlistDeliverable")} |\n| New team assignments | ${count("create", "campaignTeamMember")} |\n| New platform briefs / language rows | ${count("create", "campaignPlatformBrief")} / ${count("create", "campaignPlatformLanguageRequirement")} |\n| Campaigns with blank fields filled | ${count("update", "campaign")} |\n| Briefs with blank fields filled | ${count("update", "campaignPlatformBrief")} |\n| Creators with blank fields filled | ${count("update", "creator")} |\n| Deliverables with blank fields filled | ${count("update", "deliverable")} |\n| Conflicts (not changed) | ${conflicts.length} |\n| Sheet rows that can't be placed | ${unplaced.length} |\n\n`;
  const fmt = (o) => o.kind === "createCreator" ? `${o.label}: ${o.data.status}, internal ${o.data.internalCost ?? "—"}, final ${o.data.finalQuotedCost ?? "—"}, ${o.deliverables.length} deliverables` : o.kind === "update" ? `${o.label}: ${Object.entries(o.data).map(([k, v]) => `${k}=${String(show(v)).slice(0, 60)}`).join(", ")}` : o.label;
  md += `## Changes\n\n${ops.map((o) => "- " + fmt(o)).join("\n")}\n\n## Conflicts (panel kept)\n\n${conflicts.map((c) => `- ${c.label}: ${c.field} panel "${String(c.panel).slice(0, 60)}" vs sheet "${String(c.sheet).slice(0, 60)}"`).join("\n") || "None"}\n\n## Can't be placed\n\n${unplaced.map((u) => "- " + u).join("\n") || "None"}\n`;
  fs.writeFileSync(path.join(DIR, "sync-plan.md"), md);
  fs.writeFileSync(path.join(DIR, "sync-ops.json"), JSON.stringify(ops, null, 1));
  console.log(md.split("## Changes")[0]);
  if (!APPLY) return console.log("DRY RUN ONLY. Nothing written. Plan: scripts/import-history/sync-plan.md");

  if (fs.existsSync(LOG)) throw new Error("sync-log.json exists; roll back or move it first.");
  const done = { at: new Date().toISOString(), created: [], updates: [] };
  const save = () => fs.writeFileSync(LOG, JSON.stringify(done, null, 1));
  for (const o of ops) {
    if (o.kind === "update") {
      const before = await p[o.model].findUnique({ where: { id: o.id }, select: Object.fromEntries(Object.keys(o.data).map((k) => [k, true])) });
      await p[o.model].update({ where: { id: o.id }, data: o.data });
      done.updates.push({ model: o.model, id: o.id, before });
    } else if (o.kind === "create") {
      const row = await p[o.model].create({ data: o.data, select: { id: true } });
      done.created.push({ model: o.model, id: row.id });
    } else {
      const cr = await p.$transaction(async (tx) => {
        const cr = await tx.creator.create({ data: o.data, select: { id: true } });
        const made = [];
        for (const { type, ...d } of o.deliverables) made.push({ type, id: (await tx.deliverable.create({ data: { creatorId: cr.id, ...d }, select: { id: true } })).id });
        for (const t of o.types) { const m = made.find((r) => r.type === t && !r.used); if (m) m.used = true; await tx.shortlistDeliverable.create({ data: { creatorId: cr.id, deliverableType: t, executionDeliverableId: m ? m.id : null } }); }
        return cr;
      });
      done.created.push({ model: "creator", id: cr.id });
    }
    save();
  }
  console.log(`Applied ${ops.length} changes. Log: ${LOG}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => p.$disconnect());
