// Shows a shared client invoice (one invoice, two campaigns) under the second campaign
// WITHOUT double counting: adds a ₹0 reference row there. The real amount stays on the
// original row. 2026-12-21, PI # 115 = C002 Atomberg JAS IG + C003 Atomberg JAS YT.
// Run from the campaign-management-panel folder:
//   node scripts/import-history/link-shared-invoice.cjs             -> dry run, writes nothing
//   node scripts/import-history/link-shared-invoice.cjs --apply     -> backup, then creates the ₹0 row
//   node scripts/import-history/link-shared-invoice.cjs --rollback  -> deletes the row(s) in the log
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require(path.join(process.cwd(), "node_modules/@prisma/client"));
const p = new PrismaClient();
const DIR = __dirname;
const LOG = path.join(DIR, "link-shared-invoice-log.json");
const BACKUP = path.join(DIR, "client-invoices-backup-2026-12-21.json");
const APPLY = process.argv.includes("--apply");
const ROLLBACK = process.argv.includes("--rollback");
const CREATED_BY_EMAIL = process.env.IMPORT_CREATED_BY_EMAIL || "jiya.bhagat@theboredmonkey.com";
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const LINKS = [
  { invoiceNumber: "PI # 115", fromCode: "C002", fromId: "cmwylrt90003x5te6gw2943b7", toCode: "C003", toId: "cmwylrtjl004e5te6wxrwcg5g" },
];

async function totals() {
  const a = await p.clientInvoice.aggregate({ _sum: { invoiceAmount: true, amountReceived: true }, _count: true });
  return { count: a._count, invoiced: a._sum.invoiceAmount, received: a._sum.amountReceived };
}

async function main() {
  if (ROLLBACK) {
    if (!fs.existsSync(LOG)) return console.log("No log, nothing to roll back.");
    const ids = JSON.parse(fs.readFileSync(LOG, "utf8")).created;
    const r = await p.clientInvoice.deleteMany({ where: { id: { in: ids } } });
    return console.log(`Deleted ${r.count} reference row(s).`);
  }
  const before = await totals();
  console.log("All client invoices before:", before);
  const todo = [];
  for (const l of LINKS) {
    const [from, to] = await Promise.all([
      p.campaign.findUnique({ where: { id: l.fromId }, select: { name: true, brand: true, clientInvoices: true } }),
      p.campaign.findUnique({ where: { id: l.toId }, select: { name: true, brand: true, clientInvoices: true } }),
    ]);
    if (!from || !to) { console.log(`${l.invoiceNumber}: campaign missing (from ${!!from}, to ${!!to}), skip`); continue; }
    const src = from.clientInvoices.find((x) => norm(x.invoiceNumber) === norm(l.invoiceNumber));
    console.log(`${l.fromCode} ${from.brand} · ${from.name}: ${from.clientInvoices.length} invoice(s); ${l.invoiceNumber} ${src ? `₹${src.invoiceAmount} recv ₹${src.amountReceived}` : "NOT FOUND"}`);
    console.log(`${l.toCode} ${to.brand} · ${to.name}: ${to.clientInvoices.length} invoice(s): ${to.clientInvoices.map((x) => `${x.invoiceNumber} ₹${x.invoiceAmount}`).join(", ") || "none"}`);
    if (!src) { console.log("  -> source invoice missing, skip"); continue; }
    if (to.clientInvoices.some((x) => norm(x.invoiceNumber) === norm(l.invoiceNumber))) { console.log("  -> already shown there, skip"); continue; }
    const row = {
      campaignId: l.toId,
      invoiceNumber: src.invoiceNumber,
      invoiceRaisedAt: src.invoiceRaisedAt,
      invoiceAmount: 0,
      amountReceived: 0,
      receivedAt: src.receivedAt,
      paymentTerms: src.paymentTerms,
      remark: `Shared invoice with ${l.fromCode} ${from.name}. Full ₹${src.invoiceAmount.toLocaleString("en-IN")} invoiced (₹${(src.amountReceived ?? 0).toLocaleString("en-IN")} received) is counted under ${l.fromCode} only, so ₹0 here.`,
    };
    console.log("  -> create ₹0 reference row:", row.remark);
    todo.push({ row, backup: { from: from.clientInvoices, to: to.clientInvoices } });
  }
  if (!APPLY) return console.log("DRY RUN ONLY. Nothing written.");
  if (!todo.length) return console.log("Nothing to do.");
  if (fs.existsSync(LOG)) throw new Error("Log exists; roll back or move it first.");
  const all = await p.clientInvoice.findMany();
  fs.writeFileSync(BACKUP, JSON.stringify({ at: new Date().toISOString(), totals: before, clientInvoices: all }, null, 1));
  console.log(`Backup of all ${all.length} client invoices: ${BACKUP}`);
  const user = await p.user.findUnique({ where: { email: CREATED_BY_EMAIL } });
  const created = await p.$transaction(todo.map((t) => p.clientInvoice.create({ data: { ...t.row, createdByUserId: user ? user.id : null }, select: { id: true } })));
  fs.writeFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), created: created.map((x) => x.id) }, null, 1));
  const after = await totals();
  console.log(`Created ${created.length} row(s). Log: ${LOG}`);
  console.log("All client invoices after:", after);
  console.log(after.invoiced === before.invoiced && after.received === before.received ? "TOTALS UNCHANGED (no double counting)" : "WARNING: totals changed");
}
main().finally(() => p.$disconnect());
