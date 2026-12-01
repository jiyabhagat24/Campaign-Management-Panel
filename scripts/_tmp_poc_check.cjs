const { PrismaClient } = require("@prisma/client");
const p = new PrismaClient();
(async () => {
  const users = await p.user.findMany({ where: { OR: [{ name: { contains: "Bini", mode: "insensitive" } }, { email: { contains: "bini", mode: "insensitive" } }] }, select: { id: true, name: true, email: true, role: true } });
  console.log("users", users);
  const camps = await p.campaign.findMany({ where: { OR: [{ name: { contains: "atomberg", mode: "insensitive" } }, { brandName: { contains: "atomberg", mode: "insensitive" } }] }, select: { id: true, name: true, teamMembers: { select: { userId: true, roleOnCampaign: true, user: { select: { name: true } } } }, creators: { select: { name: true, status: true, pocUserId: true, sourcedByUserId: true } } } });
  for (const c of camps) { console.log(c.id, c.name); console.log(c.teamMembers); console.log(c.creators.filter(x=>x.status==="ONBOARDED"||x.status==="BLOCKED")); }
  await p.$disconnect();
})().catch(e => { console.error(e.message); process.exit(1); });
