// Client invoices from the historical sheet (Client Invoices tab), 2026-12-18.
// Run from the campaign-management-panel folder:
//   node scripts/import-history/import-invoices.cjs             -> dry run, writes nothing
//   node scripts/import-history/import-invoices.cjs --apply     -> creates ClientInvoice rows, logs ids
//   node scripts/import-history/import-invoices.cjs --rollback  -> deletes the rows listed in the log
const path = require("path");
const fs = require("fs");
const { PrismaClient } = require(path.join(process.cwd(), "node_modules/@prisma/client"));
const p = new PrismaClient();
const DIR = __dirname;
const plan = JSON.parse(fs.readFileSync(path.join(DIR, "invoices-plan.json"), "utf8"));
const LOG = path.join(DIR, "invoices-log.json");
const APPLY = process.argv.includes("--apply");
const ROLLBACK = process.argv.includes("--rollback");
const CREATED_BY_EMAIL = process.env.IMPORT_CREATED_BY_EMAIL || "jiya.bhagat@theboredmonkey.com";
const d = (s) => (s ? new Date(s + "T00:00:00+05:30") : null);
const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function main() {
  if (ROLLBACK) {
    if (!fs.existsSync(LOG)) return console.log("No invoices-log.json, nothing to roll back.");
    const ids = JSON.parse(fs.readFileSync(LOG, "utf8")).created;
    const r = await p.clientInvoice.deleteMany({ where: { id: { in: ids } } });
    return console.log(`Deleted ${r.count} imported invoices.`);
  }
  const camps = await p.campaign.findMany({
    where: { id: { in: [...new Set(plan.invoices.map((i) => i.campaignId))] } },
    select: { id: true, name: true, clientInvoices: { select: { invoiceNumber: true } } },
  });
  const byId = new Map(camps.map((c) => [c.id, c]));
  const todo = [];
  for (const i of plan.invoices) {
    const c = byId.get(i.campaignId);
    const dupe = c && c.clientInvoices.some((x) => norm(x.invoiceNumber) === norm(i.invoiceNumber));
    const tag = !c ? "MISSING CAMPAIGN" : dupe ? "already there, skip" : "create";
    console.log(`${i.code} ${c ? c.name : i.campaignId} | ${i.invoiceNumber} ${i.invoiceRaisedAt} ₹${i.invoiceAmount} recv ₹${i.amountReceived} -> ${tag}`);
    if (tag === "create") todo.push(i);
  }
  console.log(`\n${todo.length} to create. Skipped in plan: ${plan.skipped.join("; ")}`);
  if (!APPLY) return console.log("DRY RUN ONLY. Nothing written.");
  if (fs.existsSync(LOG)) throw new Error("invoices-log.json exists; roll back or move it first.");
  const user = await p.user.findUnique({ where: { email: CREATED_BY_EMAIL } });
  const created = await p.$transaction(
    todo.map((i) =>
      p.clientInvoice.create({
        data: {
          campaignId: i.campaignId, invoiceNumber: i.invoiceNumber, invoiceRaisedAt: d(i.invoiceRaisedAt),
          invoiceAmount: i.invoiceAmount, amountReceived: i.amountReceived, receivedAt: d(i.receivedAt),
          paymentTerms: i.paymentTerms, remark: i.remark, createdByUserId: user ? user.id : null,
        },
        select: { id: true },
      })
    )
  );
  fs.writeFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), created: created.map((x) => x.id) }, null, 1));
  console.log(`Created ${created.length} invoices. Log: ${LOG}`);
}
main().finally(() => p.$disconnect());
