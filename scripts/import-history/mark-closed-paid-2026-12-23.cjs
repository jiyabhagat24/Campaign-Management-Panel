// User OK 2026-12-23: creators onboarded on CLOSED campaigns are paid, except those the sheet's
// Creator Payouts tab marks otherwise (Not started / Advance paid). Sets payoutPaymentStatus PAID
// only where the panel still has the default NOT_STARTED.
//   node scripts/import-history/mark-closed-paid-2026-12-23.cjs <csvDir> [--apply | --rollback]
const path = require("path"), fs = require("fs");
const { PrismaClient } = require(path.join(process.cwd(), "node_modules/@prisma/client"));
const p = new PrismaClient();
const LOG = path.join(__dirname, "mark-closed-paid-2026-12-23-log.json");
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const MANUAL = { C005: "cmwucwrld00011to82617wvpu", C009: "cmwvz6rut0001fddb4wwiu25m", C013: "cmww51aa80001qq0cumamdxtn", C014: "cmww5e41c000131qpyjpgcn9d", C019: "cmwow5mqv0001w250zq7uticy" };
const codeToId = { ...Object.fromEntries(require("./import-log.json").created.map((c) => [c.code, c.id])), ...MANUAL };
(async () => {
  if (process.argv.includes("--rollback")) {
    const ids = JSON.parse(fs.readFileSync(LOG, "utf8")).ids;
    const r = await p.creator.updateMany({ where: { id: { in: ids } }, data: { payoutPaymentStatus: "NOT_STARTED" } });
    return console.log("Rolled back", r.count);
  }
  const s = fs.readFileSync(path.join(process.argv[2], "payouts.csv"), "utf8");
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; } else if (c !== "\r") f += c; }
  const keep = new Set(rows.slice(3).filter((r) => r[0] && !/^paid$/i.test((r[6] || "").trim()) && codeToId[r[0].trim()]).map((r) => codeToId[r[0].trim()] + "|" + norm(r[1])));
  const cs = await p.creator.findMany({ where: { status: "ONBOARDED", payoutPaymentStatus: "NOT_STARTED", campaign: { status: "CLOSED" } }, select: { id: true, name: true, channelHandle: true, internalCost: true, campaignId: true, campaign: { select: { name: true } } } });
  const kept = cs.filter((c) => keep.has(c.campaignId + "|" + norm(c.name)) || keep.has(c.campaignId + "|" + norm(c.channelHandle)));
  const todo = cs.filter((c) => !kept.includes(c));
  console.log(`Closed-campaign creators still NOT_STARTED: ${cs.length}. Kept unpaid per sheet: ${kept.length} (₹${kept.reduce((a, c) => a + (c.internalCost || 0), 0)}): ${kept.map((c) => c.campaign.name + " " + c.name).join("; ")}`);
  console.log(`To mark PAID: ${todo.length} (₹${todo.reduce((a, c) => a + (c.internalCost || 0), 0)})`);
  if (!process.argv.includes("--apply")) return console.log("DRY RUN");
  if (fs.existsSync(LOG)) throw new Error("log exists");
  await p.creator.updateMany({ where: { id: { in: todo.map((c) => c.id) } }, data: { payoutPaymentStatus: "PAID" } });
  fs.writeFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ids: todo.map((c) => c.id) }, null, 1));
  console.log("Marked PAID:", todo.length);
})().finally(() => p.$disconnect());
