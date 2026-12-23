// Moves 4 creators to the campaign the sheet now lists them under (user OK 2026-12-23).
// node scripts/import-history/move-creators-2026-12-23.cjs [--apply | --rollback]
const path = require("path"), fs = require("fs");
const { PrismaClient } = require(path.join(process.cwd(), "node_modules/@prisma/client"));
const p = new PrismaClient();
const LOG = path.join(__dirname, "move-creators-2026-12-23-log.json");
const ids = { ...Object.fromEntries(require("./import-log.json").created.map((c) => [c.code, c.id])), C019: "cmwow5mqv0001w250zq7uticy" };
const MOVES = [["Invention Destroy", "C019", "C018"], ["UtsavTechie", "C017", "C018"], ["ElectronicsVala", "C015", "C016"], ["Urban Rasoi", "C015", "C016"]];
const CHILD = ["escalation", "chaseLog", "remark", "creatorInvoice"];
(async () => {
  if (process.argv.includes("--rollback")) {
    const log = JSON.parse(fs.readFileSync(LOG, "utf8"));
    await p.$transaction(log.flatMap((m) => [p.creator.update({ where: { id: m.creatorId }, data: { campaignId: m.from } }), ...CHILD.map((k) => p[k].updateMany({ where: { creatorId: m.creatorId }, data: { campaignId: m.from } }))]));
    return console.log("Rolled back", log.length);
  }
  const plan = [];
  for (const [name, fromC, toC] of MOVES) {
    const from = ids[fromC], to = ids[toC];
    const cs = await p.creator.findMany({ where: { campaignId: from, name: { equals: name, mode: "insensitive" } }, select: { id: true, name: true } });
    const clash = await p.creator.count({ where: { campaignId: to, name: { equals: name, mode: "insensitive" } } });
    if (cs.length !== 1 || clash) { console.log(`SKIP ${name}: found ${cs.length} on ${fromC}, ${clash} already on ${toC}`); continue; }
    const counts = {}; for (const k of CHILD) counts[k] = await p[k].count({ where: { creatorId: cs[0].id } }).catch(() => "n/a");
    plan.push({ name, creatorId: cs[0].id, from, to, fromC, toC, counts });
  }
  console.log(JSON.stringify(plan, null, 1));
  if (!process.argv.includes("--apply")) return console.log("DRY RUN");
  await p.$transaction(plan.flatMap((m) => [p.creator.update({ where: { id: m.creatorId }, data: { campaignId: m.to } }), ...CHILD.map((k) => p[k].updateMany({ where: { creatorId: m.creatorId }, data: { campaignId: m.to } }))]));
  fs.writeFileSync(LOG, JSON.stringify(plan, null, 1)); console.log("Moved", plan.length);
})().finally(() => p.$disconnect());
