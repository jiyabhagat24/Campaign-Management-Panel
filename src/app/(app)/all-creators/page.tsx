import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { campaignVisibilityWhere, canOperateShortlist, hasCampaignOverride, isAiLogin, isClient } from "@/lib/rbac";
import AllCreatorsClient from "./all-creators-client";

// TBM Creator Database. Data comes from the external Creator API through
// the server proxy at /api/creators (the API key never reaches the browser).
export default async function AllCreatorsPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  if (isClient(user.role)) redirect("/dashboard");

  // Campaigns this user may shortlist into: same role rule as the campaign
  // page's "Add Influencer" button, same visibility as the campaigns list.
  const campaigns = canOperateShortlist(user.role) || isAiLogin(user) || hasCampaignOverride(user)
    ? await prisma.campaign.findMany({ where: { ...campaignVisibilityWhere(user), status: { notIn: ["CANCELLED", "CLOSED"] } }, select: { id: true, name: true, brand: true }, orderBy: { createdAt: "desc" } })
    : [];

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <AllCreatorsClient campaigns={campaigns} />
    </div>
  );
}
