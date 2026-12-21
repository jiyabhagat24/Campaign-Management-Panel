"use server";

import { recordViewSnapshot } from "@/lib/viewHistory";
import { recordDeliverableVersion } from "@/lib/versionHistory";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import bcrypt from "bcryptjs";
import { requireUser } from "@/lib/auth";
import { logActivity } from "@/lib/activity";
import { notify } from "@/lib/notify";
import { canApproveCommercialEdit, canSetCommercials, canSeeInternalCost, canManageTeam, canManageClients, canManageClientAccess, canCreateCampaign, canStartNewCampaign, canDeleteCampaign, canOperateShortlist, isAiLogin, isCreatorPOC, isClient, isSuperAdmin, hasCampaignOverride, campaignVisibilityWhere, canViewCampaign, canAssignCreatorPOC } from "@/lib/rbac";
import {
  DEFAULT_SLA,
  type Stage,
  INTERNAL_ROLES,
  type Role,
  SHORTLIST_DELIVERABLE_TYPES,
  SHORTLIST_DELIVERABLE_LABELS,
  SHORTLIST_TO_EXECUTION_PLATFORM,
  type ShortlistDeliverableType,
  MIN_SCOUTING_FOLLOWERS,
  CAMPAIGN_STATUSES,
  INVOICE_STATUSES,
  PAYOUT_PAYMENT_STATUSES,
  FEE_TYPES,
  BUSINESS_TYPES,
  CAMPAIGN_TYPES,
} from "@/lib/constants";
import { extractInstagramUsername } from "@/lib/instagram";
import {
  fetchYoutubeChannelStats,
  fetchYoutubeChannelNiche,
  fetchYoutubeChannelInstagramHandle,
  resolveYoutubeChannelCanonicalUrl,
  normalizeYoutubeChannelUrl,
  searchYoutubeChannels,
  isLikelyIndianChannel,
  YoutubeLookupError,
  parseYoutubeVideoId,
  fetchYoutubeVideoStatsBatch,
  fetchYoutubeVideoPublishedAt,
} from "@/lib/youtube";
import { appendInstagramHandleToSheet } from "@/lib/googleSheets";
import { isValidEmail, isValidName, isValidBrandName, isValidPhone, normalizePhone, isValidUrl } from "@/lib/validation";

// Prisma's unique-constraint-violation error code — checked structurally
// (not via `instanceof Prisma.PrismaClientKnownRequestError`) to avoid
// importing the whole Prisma namespace into this file just for one error
// code. Used wherever a DB-level @unique constraint (see schema.prisma) is
// the real guard and app code just needs to turn the raw error into a
// friendly message.
function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2002";
}

// Clients and internal staff now live in separate tables (User vs Client),
// but a lot of actions below (remarks, activity log, review decisions) can
// be taken by either. These two helpers build the right FK object from the
// current session user so each call site doesn't have to repeat the
// isClient() branch — spread the result into the Prisma `data`.
function actorFields(user: { id: string; role: Role }) {
  return isClient(user.role) ? { actorClientId: user.id } : { actorId: user.id };
}
function authorFields(user: { id: string; role: Role }) {
  return isClient(user.role) ? { authorClientId: user.id } : { authorId: user.id };
}

// Notifies every internal user holding a given role ON THIS CAMPAIGN (via
// CampaignTeamMember), not every user with that role org-wide — matches the
// "assignment grants access" rule everywhere else in this file. Shared by
// every action below that needs to fan a notification out to "the Campaign
// Manager(s)/Brand Solutions/IR Executives/IR Interns on this campaign",
// instead of each call site writing its own campaignTeamMember.findMany.
// excludeUserId skips notifying whoever just performed the action, same as
// the existing instant-notify call sites do individually.
async function notifyCampaignRole(campaignId: string, role: string, title: string, body: string, excludeUserId?: string) {
  const members = await prisma.campaignTeamMember.findMany({
    where: { campaignId, roleOnCampaign: role, ...(excludeUserId ? { userId: { not: excludeUserId } } : {}) },
    select: { userId: true },
  });
  await Promise.all(members.map((m) => notify({ userId: m.userId, channel: "INSTANT", title, body })));
}

// IR Manager and CXO are org-wide (isOrgWide in rbac.ts) — they see every
// campaign without ever being added as a CampaignTeamMember row on it, so
// notifyCampaignRole above would silently find nobody for either role. Every
// real login with the role gets notified instead, same as createCampaign
// already does for IR Managers. Also used for genuinely org-wide events that
// aren't scoped to one campaign at all (e.g. the month lock, Step 30), where
// even a normally campaign-scoped role like Campaign Manager needs every
// Campaign Manager notified, not just one campaign's team.
async function notifyOrgRole(role: Role, title: string, body: string, excludeUserId?: string) {
  const users = await prisma.user.findMany({
    where: { role, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
    select: { id: true },
  });
  await Promise.all(users.map((u) => notify({ userId: u.id, channel: "INSTANT", title, body })));
}

// ---------- Campaign ----------

// Shape PlatformBriefsEditor (New Campaign form / CampaignHeaderEditor)
// sends per platform — budget/creator-count fields arrive as strings since
// they come off plain <input>s.
type RawPlatformBrief = {
  platform: string;
  category: string;
  deliverables: string;
  budgetPerCreatorMin: string;
  budgetPerCreatorMax: string;
  languageRequirements: { language: string; creatorsRequired: string }[];
};

type ParsedPlatformBrief = {
  platform: string;
  category: string | null;
  deliverables: string | null;
  budgetPerCreatorMin: number | null;
  budgetPerCreatorMax: number | null;
  totalCreatorsRequired: number | null;
  languageRequirements: { language: string; creatorsRequired: number }[];
};

// Parses the hidden platformBriefsJson field into clean data, dropping any
// platform with no name and any language row that's blank or non-positive
// (an empty trailing row the user never filled in). Shared by createCampaign
// (reads it off FormData) and updateCampaignDetails (reads it off a plain
// object, same shape).
function parsePlatformBriefsJson(raw: string): ParsedPlatformBrief[] {
  let parsed: RawPlatformBrief[];
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    parsed = [];
  }
  return sanitizePlatformBriefs(parsed);
}

// Shared by parsePlatformBriefsJson (createCampaign, off FormData) and
// updateCampaignDetails (called directly with a plain array — already a
// client component, no FormData/JSON round-trip needed).
function sanitizePlatformBriefs(parsed: RawPlatformBrief[]): ParsedPlatformBrief[] {
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter((p) => p && typeof p.platform === "string" && p.platform.trim())
    .map((p) => {
      const languageRequirements = (Array.isArray(p.languageRequirements) ? p.languageRequirements : [])
        .map((r) => ({
          language: String(r?.language ?? "").trim(),
          creatorsRequired: parseInt(String(r?.creatorsRequired ?? ""), 10),
        }))
        .filter((r) => r.language && Number.isFinite(r.creatorsRequired) && r.creatorsRequired > 0);

      return {
        platform: p.platform.trim(),
        category: String(p.category ?? "").trim() || null,
        deliverables: String(p.deliverables ?? "").trim() || null,
        budgetPerCreatorMin: Number(p.budgetPerCreatorMin) || null,
        budgetPerCreatorMax: Number(p.budgetPerCreatorMax) || null,
        totalCreatorsRequired: languageRequirements.length
          ? languageRequirements.reduce((sum, r) => sum + r.creatorsRequired, 0)
          : null,
        languageRequirements,
      };
    });
}

function toPlatformBriefCreateInput(p: ParsedPlatformBrief) {
  return {
    platform: p.platform,
    category: p.category ?? undefined,
    deliverables: p.deliverables ?? undefined,
    budgetPerCreatorMin: p.budgetPerCreatorMin ?? undefined,
    budgetPerCreatorMax: p.budgetPerCreatorMax ?? undefined,
    totalCreatorsRequired: p.totalCreatorsRequired ?? undefined,
    languageRequirements: p.languageRequirements.length ? { create: p.languageRequirements } : undefined,
  };
}

export async function createCampaign(formData: FormData) {
  const user = await requireUser();
  if (!canStartNewCampaign(user.role) && !isSuperAdmin(user.id)) throw new Error("Only an admin can create a campaign.");

  const name = String(formData.get("name") ?? "").trim();
  const brand = String(formData.get("brand") ?? "").trim();
  const brief = String(formData.get("brief") ?? "").trim() || null;
  const budgetQuoted = Number(formData.get("budgetQuoted") ?? 0) || null;
  if (!name || !brand) throw new Error("Name and brand are required");

  const businessType = String(formData.get("businessType") ?? "").trim() || null;
  const campaignType = String(formData.get("campaignType") ?? "").trim() || null;
  const campaignObjective = String(formData.get("campaignObjective") ?? "").trim() || null;
  const targetAudience = String(formData.get("targetAudience") ?? "").trim() || null;

  // Association Type on the New Campaign form — same field as Fee
  // type/Agency Fee on the Finance tab (FinanceRow.tsx), just entered here
  // instead of later. PERCENTAGE stores a %, RETAINER stores a flat ₹
  // amount, never both.
  const financeFeeTypeRaw = String(formData.get("financeFeeType") ?? "").trim();
  const financeFeeType = (FEE_TYPES as readonly string[]).includes(financeFeeTypeRaw) ? financeFeeTypeRaw : null;
  const financeAgencyFeePercent =
    financeFeeType === "PERCENTAGE" ? Number(formData.get("financeAgencyFeePercent") ?? 0) || null : null;
  const financeRetainerFee = financeFeeType === "RETAINER" ? Number(formData.get("financeRetainerFee") ?? 0) || null : null;

  const productCategory = String(formData.get("productCategory") ?? "").trim() || null;
  const sku = String(formData.get("sku") ?? "").trim() || null;
  const clientWebsiteUrl = String(formData.get("clientWebsiteUrl") ?? "").trim() || null;
  if (clientWebsiteUrl && !isValidUrl(clientWebsiteUrl)) throw new Error("Client website must be a valid URL.");

  // Multiple product links (ProductLinksField serializes its state to this
  // hidden JSON field) — productUrl (singular) is kept in sync with the
  // first one for backward compatibility with CampaignHeaderEditor's
  // existing single-link display/edit.
  let productUrls: string[] = [];
  try {
    const parsed = JSON.parse(String(formData.get("productUrls") ?? "[]"));
    if (Array.isArray(parsed)) productUrls = parsed.map((v) => String(v).trim()).filter(Boolean);
  } catch {
    productUrls = [];
  }
  for (const url of productUrls) {
    if (!isValidUrl(url)) throw new Error("Every product URL must be a valid URL.");
  }
  const productUrl = productUrls[0] ?? null;

  // Shortlisting Deadline (date + time) and Campaign Closure Deadline
  // (date only) — both optional, but if set must be in the future. The
  // form's `min` attribute already blocks this in the native picker; this
  // re-checks it since a typed-in date bypasses `min`.
  const shortlistingDeadlineRaw = String(formData.get("shortlistingDeadline") ?? "").trim();
  const shortlistingDeadline = shortlistingDeadlineRaw ? new Date(shortlistingDeadlineRaw) : null;
  if (shortlistingDeadline && shortlistingDeadline.getTime() < Date.now()) {
    throw new Error("Shortlisting deadline must be in the future.");
  }
  // Date-only field — compared as a calendar date string (not an exact
  // instant), same as the form's own `min`, so picking today doesn't get
  // rejected just because midnight has passed.
  const campaignClosureDeadlineRaw = String(formData.get("campaignClosureDeadline") ?? "").trim();
  const campaignClosureDeadline = campaignClosureDeadlineRaw ? new Date(campaignClosureDeadlineRaw) : null;
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (campaignClosureDeadlineRaw && campaignClosureDeadlineRaw < todayStr) {
    throw new Error("Campaign closure deadline must be in the future.");
  }

  // "Came in" is no longer a manual pick — it's stamped to the moment the
  // campaign is actually created, so it always matches reality instead of
  // whatever date someone happened to type in. goLiveDeadline is no longer
  // set manually either — onboardCreator (further down) computes it once a
  // creator actually gets onboarded.
  const startDate = new Date();

  // One brief per ticked platform (PlatformBriefsFormField serializes its
  // state to this hidden JSON field) — an Instagram brief and a YouTube
  // brief on the same campaign are usually completely different (category,
  // deliverables, budget per creator, languages), so each ticked platform
  // gets its own CampaignPlatformBrief row. platformMix is derived from
  // whichever platforms were ticked, for the summary badge/filters.
  const platformBriefs = parsePlatformBriefsJson(String(formData.get("platformBriefsJson") ?? "[]"));
  const platformMix = platformBriefs.length ? platformBriefs.map((p) => p.platform).join(", ") : null;

  const campaign = await prisma.campaign.create({
    data: {
      name,
      brand,
      brief,
      budgetQuoted: budgetQuoted ?? undefined,
      platformMix: platformMix ?? undefined,
      businessType: businessType ?? undefined,
      campaignType: campaignType ?? undefined,
      campaignObjective: campaignObjective ?? undefined,
      targetAudience: targetAudience ?? undefined,
      financeFeeType: financeFeeType ?? undefined,
      financeAgencyFeePercent: financeAgencyFeePercent ?? undefined,
      financeRetainerFee: financeRetainerFee ?? undefined,
      clientWebsiteUrl: clientWebsiteUrl ?? undefined,
      productUrl: productUrl ?? undefined,
      productCategory: productCategory ?? undefined,
      sku: sku ?? undefined,
      productUrls: productUrls.length ? JSON.stringify(productUrls) : undefined,
      shortlistingDeadline: shortlistingDeadline ?? undefined,
      endDate: campaignClosureDeadline ?? undefined,
      startDate: startDate ?? undefined,
      platformBriefs: platformBriefs.length ? { create: platformBriefs.map(toPlatformBriefCreateInput) } : undefined,
      createdById: user.id,
      slaClientFeedbackHours: DEFAULT_SLA.clientFeedbackHours,
      slaScriptFromCreatorDays: DEFAULT_SLA.scriptFromCreatorDays,
      slaContentFromCreatorDays: DEFAULT_SLA.contentFromCreatorDays,
      slaOnboardToGoLiveDays: DEFAULT_SLA.onboardToGoLiveDays,
      // Spec State Machine: a campaign starts life in Draft (brief
      // published) — status defaults to DRAFT at the schema level too, set
      // explicitly here for clarity.
      status: "DRAFT",
      // Campaign visibility is now scoped to team assignment for everyone
      // except CXO (see campaignVisibilityWhere in rbac.ts) — without this,
      // the creator would immediately lose access to the campaign they just
      // made, since nothing else adds them as a team member automatically.
      teamMembers: { create: [{ userId: user.id, roleOnCampaign: user.role }] },
    },
  });

  await logActivity({
    campaignId: campaign.id,
    actorId: user.id,
    actorName: user.name,
    action: "CAMPAIGN_CREATED",
    entityType: "Campaign",
    entityId: campaign.id,
  });

  // Every IR Manager gets pinged the moment Brand Solutions opens a new
  // campaign — they're org-wide (see isOrgWide in rbac.ts) and already see
  // every campaign automatically, but they still need to know a fresh one
  // just landed so they can staff the team (assignTeamMember).
  const irManagers = await prisma.user.findMany({ where: { role: "IR_MANAGER" }, select: { id: true } });
  // IR Managers sit on every campaign's team, not just see it.
  await prisma.campaignTeamMember.createMany({
    data: irManagers.map((m) => ({ campaignId: campaign.id, userId: m.id, roleOnCampaign: "IR_MANAGER" })),
    skipDuplicates: true,
  });
  await Promise.all(
    irManagers.map((m) =>
      notify({
        userId: m.id,
        channel: "INSTANT",
        title: `New campaign: ${campaign.name}`,
        body: `${user.name} just created "${campaign.name}" (${brand}) — assign the team when ready.`,
      })
    )
  );

  revalidatePath("/campaigns");
  return campaign.id;
}

// Draft/Assigned -> Active, fully automatic: fires the first time a creator
// actually lands on the campaign's shortlist (see addCreator), same spirit
// as the automatic Draft -> Assigned transition in assignTeamMember below.
// A no-op for any campaign already past Assigned (Active/OnHold/Closed/
// Cancelled) — this only ever moves a campaign forward out of the two
// "nothing's happening yet" states, never overrides a status someone set
// deliberately (On Hold, Closed, Cancelled).
async function autoActivateCampaign(campaignId: string, actorId: string, actorName: string) {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { status: true } });
  if (campaign?.status !== "DRAFT" && campaign?.status !== "ASSIGNED") return;

  await prisma.campaign.update({ where: { id: campaignId }, data: { status: "ACTIVE" } });
  await logActivity({
    campaignId,
    actorId,
    actorName,
    action: "CAMPAIGN_STATUS_CHANGED",
    entityType: "Campaign",
    entityId: campaignId,
    meta: { status: "ACTIVE", auto: true, trigger: "first_creator_shortlisted" },
  });
}

// Sets Draft/Assigned/Active/On Hold/Closed/Cancelled on a campaign — used
// by the status dropdown in the dashboard's Campaign Table (and anywhere
// else that needs it later). Task #11: DRAFT -> ASSIGNED is automatic (see
// assignTeamMember below) and never settable here; every other transition
// is manual through this one action, gated per spec State Machine:
// ASSIGNED -> ACTIVE is "brief accepted" (Campaign Manager only), ACTIVE ->
// ON_HOLD is CM or Brand Solutions with a reason, ACTIVE -> CLOSED is
// Campaign Manager only. CANCELLED is reachable by either from any
// non-terminal state, same as before this task (a campaign that's dead is
// dead regardless of exactly which stage it died at). Campaigns are never
// deleted — status is the only way one leaves the active set.
export async function updateCampaignStatus(campaignId: string, status: string, reason?: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot change campaign status");
  if (!(CAMPAIGN_STATUSES as readonly string[]).includes(status)) {
    throw new Error("Invalid status.");
  }
  if ((status === "DRAFT" || status === "ASSIGNED") && !hasCampaignOverride(user)) {
    throw new Error("Draft and Assigned are set automatically as the team is built — they can't be picked manually.");
  }

  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: { status: true } });
  const isCmOrBrandSolutions = user.role === "CAMPAIGN_MANAGER" || user.role === "BRAND_SOLUTIONS" || hasCampaignOverride(user);

  if (status === "ACTIVE") {
    if (campaign.status !== "ASSIGNED" && !hasCampaignOverride(user)) throw new Error("A campaign can only go Active from Assigned (brief accepted).");
    if (user.role !== "CAMPAIGN_MANAGER" && !hasCampaignOverride(user)) throw new Error("Only the Campaign Manager can accept the brief and move this campaign to Active.");
  } else if (status === "ON_HOLD") {
    if (!isCmOrBrandSolutions) throw new Error("Only the Campaign Manager or Brand Solutions can put a campaign on hold.");
    if (!reason || !reason.trim()) throw new Error("A reason is required to put a campaign on hold.");
  } else if (status === "CLOSED") {
    if (user.role !== "CAMPAIGN_MANAGER" && !hasCampaignOverride(user)) throw new Error("Only the Campaign Manager can close a campaign.");
  }

  await prisma.campaign.update({ where: { id: campaignId }, data: { status } });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CAMPAIGN_STATUS_CHANGED",
    entityType: "Campaign",
    entityId: campaignId,
    meta: { status, reason },
  });

  revalidatePath("/dashboard");
  revalidatePath("/campaigns");
  revalidatePath(`/campaigns/${campaignId}`);
}

// Brief is optional at creation (an ops person often kicks off a campaign
// before the full brief doc is ready) — this lets whoever created it, or
// any CXO/Brand Solutions user, fill it in or edit it afterward from the
// campaign page itself. Same gate as who can create a campaign in the
// first place.
export async function updateCampaignBrief(campaignId: string, brief: string) {
  const user = await requireUser();
  if (!canCreateCampaign(user.role) && !hasCampaignOverride(user)) throw new Error("Not authorized to edit the brief.");

  await prisma.campaign.update({
    where: { id: campaignId },
    data: { brief: brief.trim() || null },
  });

  revalidatePath(`/campaigns/${campaignId}`);
}

// Step 24 — the Campaign Manager's narrative on the Report tab (three free-
// text blocks shown above the auto-generated numbers, editable at any time,
// independent of the publish gate below).
export async function saveCampaignReportCommentary(
  campaignId: string,
  fields: { insightCommentary: string | null; campaignLearnings: string | null; recommendation: string | null }
) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can edit the report commentary.");

  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      insightCommentary: fields.insightCommentary?.trim() || null,
      campaignLearnings: fields.campaignLearnings?.trim() || null,
      recommendation: fields.recommendation?.trim() || null,
    } as any,
  });

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath(`/campaigns/${campaignId}/report`);
}

// Step 24's publish gate: "A report cannot be published to the client until
// every live deliverable has had at least one tracking refresh." Blocks
// until every deliverable with a liveLink also has a non-null
// lastTrackedAt — i.e. someone has pulled real numbers at least once,
// rather than the client seeing zeros or stale defaults on day one of going
// live. Once published, the client's own Report tab actually renders the
// numbers instead of a "not published yet" placeholder (see CampaignReport).
export async function publishCampaignReport(campaignId: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can publish the report.");

  const liveNeverTracked = await prisma.deliverable.count({
    where: { creator: { campaignId }, liveLink: { not: null }, lastTrackedAt: null },
  });
  if (liveNeverTracked > 0) {
    throw new Error(
      `${liveNeverTracked} live deliverable${liveNeverTracked === 1 ? "" : "s"} ${liveNeverTracked === 1 ? "hasn't" : "haven't"} had a tracking refresh yet — refresh every live deliverable's numbers before publishing.`
    );
  }

  const campaign = await prisma.campaign.update({
    where: { id: campaignId },
    data: { reportPublished: true, reportPublishedAt: new Date() } as any,
    select: { name: true },
  });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "REPORT_PUBLISHED",
    entityType: "Campaign",
    entityId: campaignId,
  });

  const clientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId } });
  if (clientAccess) {
    await notify({
      clientId: clientAccess.clientId,
      channel: "INSTANT",
      title: `Your report is ready: ${campaign.name}`,
      body: `${user.name} published the campaign report for ${campaign.name}.`,
    });
  }

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath(`/campaigns/${campaignId}/report`);
}

// Pull a published report back to draft — e.g. a mistake was found after
// publishing. No tracking-freshness check on the way back in, only on the
// way out.
export async function unpublishCampaignReport(campaignId: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can unpublish the report.");

  await prisma.campaign.update({ where: { id: campaignId }, data: { reportPublished: false } as any });
  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "REPORT_UNPUBLISHED",
    entityType: "Campaign",
    entityId: campaignId,
  });

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath(`/campaigns/${campaignId}/report`);
}

// Single "edit the whole thing" action backing CampaignHeaderEditor — every
// field shown in the campaign page's hero card (name/brand/structured
// brief/dates/budgets/free-text brief/language breakdown) in one save,
// rather than a separate click-to-edit per field. Same gate as who can
// create a campaign in the first place. Language requirements are a full
// replace (delete all, recreate from what's submitted) — simplest correct
// behavior for an edit form with add/remove rows.
export async function updateCampaignDetails(
  campaignId: string,
  data: {
    name: string;
    brand: string;
    clientWebsiteUrl: string | null;
    productUrls: string[];
    budgetQuoted: number | null;
    startDate: string | null; // "YYYY-MM-DD" or null
    goLiveDeadline: string | null; // "YYYY-MM-DD" or null
    brief: string | null;
    platformBriefs: RawPlatformBrief[];
    // Same field set as the New Campaign form (createCampaign) — kept in
    // sync so editing a campaign isn't stuck on the old, smaller field set
    // it was created with.
    businessType: string | null;
    campaignType: string | null;
    campaignObjective: string | null;
    targetAudience: string | null;
    productCategory: string | null;
    sku: string | null;
    shortlistingDeadline: string | null; // "YYYY-MM-DDTHH:mm" or null
    endDate: string | null; // "YYYY-MM-DD" or null — "Campaign Closure Deadline"
  }
) {
  const user = await requireUser();
  if (!canCreateCampaign(user.role) && !hasCampaignOverride(user)) throw new Error("Not authorized to edit this campaign.");

  const name = data.name.trim();
  const brand = data.brand.trim();
  if (!name || !brand) throw new Error("Name and brand are required.");

  const clientWebsiteUrl = data.clientWebsiteUrl?.trim() || null;
  const productUrls = data.productUrls.map((u) => u.trim()).filter(Boolean);
  if (clientWebsiteUrl && !isValidUrl(clientWebsiteUrl)) throw new Error("Client website must be a valid URL.");
  for (const url of productUrls) {
    if (!isValidUrl(url)) throw new Error("Every product URL must be a valid URL.");
  }
  const productUrl = productUrls[0] ?? null;

  if (data.businessType && !(BUSINESS_TYPES as readonly string[]).includes(data.businessType)) {
    throw new Error("Invalid business type.");
  }
  if (data.campaignType && !(CAMPAIGN_TYPES as readonly string[]).includes(data.campaignType)) {
    throw new Error("Invalid campaign type.");
  }

  const platformBriefs = sanitizePlatformBriefs(data.platformBriefs);
  const platformMix = platformBriefs.length ? platformBriefs.map((p) => p.platform).join(", ") : null;

  // Full replace: drop every existing platform brief (cascades its
  // language rows) and recreate from what was submitted — simplest correct
  // behavior for an edit form where platforms/languages can be added or
  // removed each save.
  await prisma.campaignPlatformBrief.deleteMany({ where: { campaignId } });
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      name,
      brand,
      clientWebsiteUrl,
      productUrl,
      productUrls: productUrls.length ? JSON.stringify(productUrls) : null,
      platformMix,
      budgetQuoted: data.budgetQuoted,
      startDate: data.startDate ? new Date(data.startDate) : null,
      goLiveDeadline: data.goLiveDeadline ? new Date(data.goLiveDeadline) : null,
      brief: data.brief?.trim() || null,
      businessType: data.businessType || null,
      campaignType: data.campaignType || null,
      campaignObjective: data.campaignObjective?.trim() || null,
      targetAudience: data.targetAudience?.trim() || null,
      productCategory: data.productCategory?.trim() || null,
      sku: data.sku?.trim() || null,
      shortlistingDeadline: data.shortlistingDeadline ? new Date(data.shortlistingDeadline) : null,
      endDate: data.endDate ? new Date(data.endDate) : null,
      platformBriefs: platformBriefs.length ? { create: platformBriefs.map(toPlatformBriefCreateInput) } : undefined,
    },
  });

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath("/campaigns");
  revalidatePath("/dashboard");
}

// Hard delete, from the Campaigns Directory — cascades to every Creator/
// deliverable/finance figure/activity log under this campaign (see
// prisma/schema.prisma's onDelete: Cascade chain off Campaign). There's no
// undo; a campaign that just needs to go away without losing its history
// should be set to Cancelled instead (updateCampaignStatus). Deliberately
// leaves InstagramProfileCache/YoutubeChannelCache alone — those are keyed
// by handle/URL, not campaignId, so a creator's reusable profile data still
// auto-fills next time they're added to a different campaign. No
// logActivity here either: the log rows would just cascade-delete along
// with everything else, so there's nothing for it to usefully record.
export async function deleteCampaign(campaignId: string) {
  const user = await requireUser();
  if (!canDeleteCampaign(user.role) && !isSuperAdmin(user.id)) {
    return { error: "Only a CXO or Brand Solutions can delete a campaign." };
  }

  await prisma.campaign.delete({ where: { id: campaignId } });

  revalidatePath("/campaigns");
  revalidatePath("/dashboard");
  return { error: null };
}

// Manual entry for the Finance fields that aren't derivable from data
// tracked elsewhere — Agency Fee (₹ and %) and Client Invoice status. Yet to
// be Invoiced / Yet to be Received / Value of Cleared Due / Creator Payable
// Pending are computed automatically on the dashboard instead (see
// dashboard/page.tsx) from this status plus each creator's payout status.
// Gated the same way internal cost fields are elsewhere (canSeeInternalCost),
// since these are finance-sensitive and clients must never see or set them.
export async function updateCampaignFinance(
  campaignId: string,
  fields: {
    financeAgencyFee?: number | null;
    financeAgencyFeePercent?: number | null;
    financeClientInvoiceStatus?: string | null;
    financeFeeType?: string | null;
    financeRetainerFee?: number | null;
  }
) {
  const user = await requireUser();
  // Page Permissions matrix: Campaign Commercials edit is Campaign-Manager
  // exclusive — Brand Solutions/IR Manager/IR Executive/CXO get view only
  // (canSeeInternalCost, used elsewhere for read access, was wrongly reused
  // here as the write gate too).
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can edit finance figures.");
  if (
    fields.financeClientInvoiceStatus != null &&
    !(INVOICE_STATUSES as readonly string[]).includes(fields.financeClientInvoiceStatus)
  ) {
    throw new Error("Invalid invoice status.");
  }
  if (fields.financeFeeType != null && !(FEE_TYPES as readonly string[]).includes(fields.financeFeeType)) {
    throw new Error("Invalid fee type.");
  }

  await prisma.campaign.update({ where: { id: campaignId }, data: fields });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CAMPAIGN_FINANCE_UPDATED",
    entityType: "Campaign",
    entityId: campaignId,
    meta: fields,
  });

  revalidatePath("/dashboard");
  revalidatePath(`/campaigns/${campaignId}`);
}

// Finance & Invoicing — Creator side payouts (section A of the sheet's
// separate spec). Same gating as updateCampaignFinance: TBM finance/IR eyes
// only, never client-editable. campaignId is only used to know which pages
// to revalidate.
export async function updateCreatorPayout(
  creatorId: string,
  campaignId: string,
  fields: {
    payoutInvoiceRaised?: boolean;
    payoutInvoiceReceived?: boolean;
    payoutPaymentStatus?: string;
    payoutAdvance?: string | null;
    payoutRemark?: string | null;
  }
) {
  const user = await requireUser();
  if (!canSeeInternalCost(user.role)) throw new Error("Not authorized to edit creator payouts.");
  if (
    fields.payoutPaymentStatus != null &&
    !(PAYOUT_PAYMENT_STATUSES as readonly string[]).includes(fields.payoutPaymentStatus)
  ) {
    throw new Error("Invalid payment status.");
  }

  const payoutCreator = await prisma.creator.update({ where: { id: creatorId }, data: fields });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_PAYOUT_UPDATED",
    entityType: "Creator",
    entityId: creatorId,
    meta: fields,
  });

  // Per spec Step 26: invoice-received/agreement-complete is the IR
  // Executive's write — the Campaign Manager needs to know it's in.
  if (fields.payoutInvoiceReceived) {
    await notifyCampaignRole(
      campaignId,
      "CAMPAIGN_MANAGER",
      `Invoice received: ${payoutCreator.name}`,
      `${user.name} marked ${payoutCreator.name}'s creator invoice as received.`
    );
  }
  // Per spec Step 27: payables/payout status is the Campaign Manager's
  // write — Brand Solutions and the IR Manager both need visibility on
  // money going out.
  if (fields.payoutPaymentStatus != null || fields.payoutAdvance != null) {
    const payoutTitle = `Payout updated: ${payoutCreator.name}`;
    const payoutBody = `${user.name} updated the payout status for ${payoutCreator.name}${fields.payoutPaymentStatus ? ` to ${fields.payoutPaymentStatus.replace(/_/g, " ").toLowerCase()}` : ""}.`;
    await notifyCampaignRole(campaignId, "BRAND_SOLUTIONS", payoutTitle, payoutBody);
    await notifyOrgRole("IR_MANAGER", payoutTitle, payoutBody);
  }

  revalidatePath("/dashboard");
  revalidatePath(`/campaigns/${campaignId}`);
}

// ---------- Client Cash (Steps 28/29) ----------
// Brand Solutions' own invoice worklist — see ClientInvoice in schema.prisma
// for why this is a real per-invoice table rather than flat Campaign
// columns. Gated with canManageClients (CXO + Brand Solutions), the same
// permission that already owns client intake and campaign access grants —
// Brand Solutions is the role that actually raises/chases client invoices
// per Step 28.
export type ClientInvoiceInput = {
  invoiceNumber: string | null;
  invoiceRaisedAt: string | null;
  invoiceAmount: number;
  amountReceived: number;
  receivedAt: string | null;
  paymentTerms: string | null;
  remark: string | null;
};

export async function addClientInvoice(campaignId: string, fields: ClientInvoiceInput) {
  const user = await requireUser();
  if (user.role !== "BRAND_SOLUTIONS" && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions can log a client invoice.");
  const negativeError = negativeCostError(fields.invoiceAmount, "Invoice amount") || negativeCostError(fields.amountReceived, "Amount received");
  if (negativeError) throw new Error(negativeError);

  const invoice = await (prisma as any).clientInvoice.create({
    data: {
      campaignId,
      invoiceNumber: fields.invoiceNumber?.trim() || null,
      invoiceRaisedAt: fields.invoiceRaisedAt ? new Date(fields.invoiceRaisedAt) : null,
      invoiceAmount: fields.invoiceAmount,
      amountReceived: fields.amountReceived,
      receivedAt: fields.receivedAt ? new Date(fields.receivedAt) : null,
      paymentTerms: fields.paymentTerms?.trim() || null,
      remark: fields.remark?.trim() || null,
      createdByUserId: user.id,
    },
  });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CLIENT_INVOICE_ADDED",
    entityType: "ClientInvoice",
    entityId: invoice.id,
    meta: { invoiceAmount: fields.invoiceAmount, invoiceNumber: fields.invoiceNumber },
  });

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath("/client-cash");
  return invoice;
}

export async function updateClientInvoice(invoiceId: string, fields: ClientInvoiceInput) {
  const user = await requireUser();
  if (user.role !== "BRAND_SOLUTIONS" && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions can edit a client invoice.");
  const negativeError = negativeCostError(fields.invoiceAmount, "Invoice amount") || negativeCostError(fields.amountReceived, "Amount received");
  if (negativeError) throw new Error(negativeError);

  const existing = await (prisma as any).clientInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  await (prisma as any).clientInvoice.update({
    where: { id: invoiceId },
    data: {
      invoiceNumber: fields.invoiceNumber?.trim() || null,
      invoiceRaisedAt: fields.invoiceRaisedAt ? new Date(fields.invoiceRaisedAt) : null,
      invoiceAmount: fields.invoiceAmount,
      amountReceived: fields.amountReceived,
      receivedAt: fields.receivedAt ? new Date(fields.receivedAt) : null,
      paymentTerms: fields.paymentTerms?.trim() || null,
      remark: fields.remark?.trim() || null,
    },
  });

  await logActivity({
    campaignId: existing.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CLIENT_INVOICE_UPDATED",
    entityType: "ClientInvoice",
    entityId: invoiceId,
    meta: { invoiceAmount: fields.invoiceAmount, amountReceived: fields.amountReceived },
  });

  revalidatePath(`/campaigns/${existing.campaignId}`);
  revalidatePath("/client-cash");
}

export async function deleteClientInvoice(invoiceId: string) {
  const user = await requireUser();
  if (user.role !== "BRAND_SOLUTIONS" && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions can delete a client invoice.");

  const existing = await (prisma as any).clientInvoice.delete({ where: { id: invoiceId } });

  await logActivity({
    campaignId: existing.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CLIENT_INVOICE_DELETED",
    entityType: "ClientInvoice",
    entityId: invoiceId,
  });

  revalidatePath(`/campaigns/${existing.campaignId}`);
  revalidatePath("/client-cash");
}

export async function advanceCampaignStage(campaignId: string, stage: Stage) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot change campaign stage");

  await prisma.campaign.update({ where: { id: campaignId }, data: { stage } });
  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "STAGE_CHANGED",
    entityType: "Campaign",
    entityId: campaignId,
    meta: { stage },
  });
  revalidatePath(`/campaigns/${campaignId}`);
}

// Both TBM team members and existing client contacts can invite another
// client contact onto a campaign (self-service on the client side, so a
// client doesn't have to go through TBM to loop in a colleague). Removing
// access, below, stays TBM-only.
export async function grantClientAccess(campaignId: string, clientEmail: string) {
  await requireUser();

  const client = await prisma.client.findUnique({ where: { email: clientEmail.toLowerCase() } });
  if (!client) {
    throw new Error("No client login found with that email. They need to sign up first at /signup.");
  }
  await prisma.campaignClientAccess.upsert({
    where: { campaignId_clientId: { campaignId, clientId: client.id } },
    update: {},
    create: { campaignId, clientId: client.id },
  });
  revalidatePath(`/campaigns/${campaignId}`);
}

export async function removeClientAccess(clientAccessId: string, campaignId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot remove client access");

  await prisma.campaignClientAccess.delete({ where: { id: clientAccessId } });
  revalidatePath(`/campaigns/${campaignId}`);
}

// Backs the CXO-only /clients page — the single place to review every
// Client login (self-signed-up or added by hand) and flip their access to
// any campaign on/off, keyed by id since both sides are already on screen
// together there. Distinct from grantClientAccess above, which is the
// per-campaign, email-keyed "invite a client contact" flow reachable from a
// campaign's own page and usable by an existing client, not just a CXO.
export async function setClientCampaignAccess(clientId: string, campaignId: string, hasAccess: boolean) {
  const user = await requireUser();
  if (!canManageClientAccess(user.role)) throw new Error("Only a CXO, Brand Solutions or Campaign Manager can manage client campaign access.");
  if (!canManageClients(user.role) && !isSuperAdmin(user.id)) {
    // Campaign Managers: only campaigns they're on.
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { teamMembers: { select: { userId: true } }, clientAccess: { select: { clientId: true } } },
    });
    if (!campaign || !canViewCampaign(user, campaign)) throw new Error("You can only manage client access on campaigns you're on.");
  }

  if (hasAccess) {
    await prisma.campaignClientAccess.upsert({
      where: { campaignId_clientId: { campaignId, clientId } },
      update: {},
      create: { campaignId, clientId },
    });
  } else {
    await prisma.campaignClientAccess.deleteMany({ where: { campaignId, clientId } });
  }

  revalidatePath("/clients");
  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath("/dashboard");
  revalidatePath("/campaigns");
}

// Assigns an internal user to a role on this campaign (Brand Solutions,
// Campaign Manager, IR Manager/Executive) — shown in the team row on the
// campaign detail page. A campaign can have more than one person per role.
// Per spec Field Ownership: Campaign Manager/IR Executive/IR Intern
// assignment is written by the IR Manager exclusively — this is the access
// control key (assignment grants row-level visibility), so it's not left
// open to Brand Solutions/CXO/Campaign Manager the way it was before.
async function isCampaignManagerOnCampaign(userId: string, campaignId: string) {
  const row = await prisma.campaignTeamMember.findFirst({ where: { campaignId, userId }, select: { id: true } });
  return !!row;
}

export async function assignTeamMember(campaignId: string, userId: string, roleOnCampaign: string) {
  const user = await requireUser();
  // A Campaign Manager on this campaign may add IR Executives (only that
  // role); everyone else keeps the IR Manager / Brand Solutions gate.
  if (user.role !== "IR_MANAGER" && user.role !== "BRAND_SOLUTIONS" && !hasCampaignOverride(user)) {
    if (!(user.role === "CAMPAIGN_MANAGER" && roleOnCampaign === "IR_EXECUTIVE" && (await isCampaignManagerOnCampaign(user.id, campaignId)))) {
      throw new Error("Only the IR Manager or Brand Solutions can assign the campaign team.");
    }
  }
  if (roleOnCampaign === "IR_EXECUTIVE" && user.role === "CAMPAIGN_MANAGER") {
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (target?.role !== "IR_EXECUTIVE") throw new Error("Campaign Managers can only add IR Executives.");
  }

  const existing = await prisma.campaignTeamMember.findUnique({
    where: { campaignId_userId_roleOnCampaign: { campaignId, userId, roleOnCampaign } },
  });
  await prisma.campaignTeamMember.upsert({
    where: { campaignId_userId_roleOnCampaign: { campaignId, userId, roleOnCampaign } },
    update: {},
    create: { campaignId, userId, roleOnCampaign },
  });

  // Spec State Machine: DRAFT -> ASSIGNED fires automatically once a
  // Campaign Manager and at least one IR Executive are on the team — it's
  // not a manual status pick (see updateCampaignStatus above).
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { status: true, name: true } });

  // Instant notify: the person just added should know they're on this campaign.
  if (!existing && userId !== user.id) {
    await notify({
      userId,
      channel: "INSTANT",
      title: `Added to ${campaign?.name ?? "a campaign"}`,
      body: `${user.name} added you as ${roleOnCampaign.replace(/_/g, " ").toLowerCase()} on ${campaign?.name ?? "a campaign"}.`,
    });
    // Per spec Step 2: Brand Solutions should know the team's being staffed
    // too, not just the person who was just added.
    await notifyCampaignRole(
      campaignId,
      "BRAND_SOLUTIONS",
      `Team update on ${campaign?.name ?? "a campaign"}`,
      `${user.name} added ${roleOnCampaign.replace(/_/g, " ").toLowerCase()} on ${campaign?.name ?? "a campaign"}.`,
      user.id
    );
  }

  if (campaign?.status === "DRAFT") {
    const team = await prisma.campaignTeamMember.findMany({ where: { campaignId }, select: { roleOnCampaign: true } });
    const hasCM = team.some((t) => t.roleOnCampaign === "CAMPAIGN_MANAGER");
    const hasExecutive = team.some((t) => t.roleOnCampaign === "IR_EXECUTIVE");
    if (hasCM && hasExecutive) {
      await prisma.campaign.update({ where: { id: campaignId }, data: { status: "ASSIGNED" } });
      await logActivity({
        campaignId,
        actorId: user.id,
        actorName: user.name,
        action: "CAMPAIGN_STATUS_CHANGED",
        entityType: "Campaign",
        entityId: campaignId,
        meta: { status: "ASSIGNED", auto: true },
      });
    }
  }

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath("/dashboard");
  revalidatePath("/campaigns");
}

export async function removeTeamMember(teamMemberId: string, campaignId: string) {
  const user = await requireUser();
  if (user.role !== "IR_MANAGER" && user.role !== "BRAND_SOLUTIONS" && !hasCampaignOverride(user)) {
    // A Campaign Manager on this campaign may take off IR Executives they can add.
    const member = await prisma.campaignTeamMember.findUnique({ where: { id: teamMemberId }, select: { campaignId: true, roleOnCampaign: true } });
    const cmAllowed =
      user.role === "CAMPAIGN_MANAGER" &&
      member?.campaignId === campaignId &&
      member.roleOnCampaign === "IR_EXECUTIVE" &&
      (await isCampaignManagerOnCampaign(user.id, campaignId));
    if (!cmAllowed) throw new Error("Only the IR Manager or Brand Solutions can change the campaign team.");
  }

  await prisma.campaignTeamMember.delete({ where: { id: teamMemberId } });
  revalidatePath(`/campaigns/${campaignId}`);
}

// ---------- Creator / Shortlist ----------

// The write-back half of the "static creator directory" round-trip: name,
// location, language and category almost never change for a given
// Instagram username or YouTube channel, so once someone fills them in on
// one Creator row, every other campaign that adds the same profile should
// get them for free instead of re-typing — this upserts whatever was just
// entered into the matching InstagramProfileCache/YoutubeChannelCache row
// (keyed by username/channelUrl, same identity the paste-URL auto-fill
// already reads from), the read half being handleAutoFill/
// handleYoutubeAutoFill in CreatorKanban.tsx via lookupInstagramProfileAction/
// lookupYoutubeChannelAction. Only ever fills a blank on the cache row —
// never overwrites a value already captured there, so one campaign's
// possibly-wrong entry can't clobber data another campaign already
// confirmed. Fire-and-forget from the caller's perspective: failures here
// (e.g. cache row doesn't exist yet for a channel with no prior lookup)
// are swallowed so they never block the actual Creator save.
async function syncCreatorStaticProfileToCache(creator: {
  profileUrl: string | null;
  youtubeUrl: string | null;
  channelHandle: string | null;
  location: string | null;
  language: string | null;
  category: string | null;
}) {
  if (!creator.location && !creator.language && !creator.category) return;

  try {
    const igUsername = extractInstagramUsername(creator.channelHandle || creator.profileUrl || "");
    if (igUsername) {
      const cached = await prisma.instagramProfileCache.findUnique({ where: { username: igUsername } });
      if (cached) {
        await (prisma.instagramProfileCache as any).update({
          where: { username: igUsername },
          data: {
            ...(!( cached as any).location && creator.location ? { location: creator.location } : {}),
            ...(!(cached as any).language && creator.language ? { language: creator.language } : {}),
            ...(!(cached as any).category && creator.category ? { category: creator.category } : {}),
          },
        });
      }
    }

    if (creator.youtubeUrl) {
      const cacheKey = normalizeYoutubeChannelUrl(creator.youtubeUrl);
      const cached = await prisma.youtubeChannelCache.findUnique({ where: { channelUrl: cacheKey } });
      if (cached) {
        await (prisma.youtubeChannelCache as any).update({
          where: { channelUrl: cacheKey },
          data: {
            ...(!(cached as any).location && creator.location ? { location: creator.location } : {}),
            ...(!(cached as any).language && creator.language ? { language: creator.language } : {}),
            ...(!(cached as any).category && creator.category ? { category: creator.category } : {}),
          },
        });
      }
    }
  } catch {
    // Best-effort — never let a cache sync failure block the real save.
  }
}

// Every creator shortlisted by hand also lands in the shared TBM creator
// database (All Creators). POST / on the TBM API merges into an existing
// record for the same handle instead of duplicating it, so re-adding a
// creator that came from All Creators is harmless. Instagram profiles
// only: that's what the TBM database keys on. Best-effort, never blocks
// the shortlist save.
async function pushCreatorToTbm(c: { name: string; profileUrl: string | null; location: string | null; category: string | null; language: string | null }, actorEmail: string) {
  const base = process.env.TBM_CREATOR_API_URL;
  const key = process.env.TBM_CREATOR_API_KEY;
  const username = c.profileUrl ? extractInstagramUsername(c.profileUrl) : null;
  if (!base || !key || !username) return;
  try {
    await fetch(`${base.replace(/\/$/, "")}/`, {
      method: "POST",
      headers: { "X-API-Key": key, "X-Source-App": "campaign_panel", "X-Actor-Email": actorEmail, "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: `@${username}`,
        fullName: c.name,
        ...(c.location ? { city: c.location } : {}),
        ...(c.category ? { category: c.category } : {}),
        ...(c.language ? { languages: [c.language] } : {}),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Best-effort, same as syncCreatorStaticProfileToCache.
  }
}

export async function addCreator(campaignId: string, formData: FormData, force = false) {
  const user = await requireUser();
  if (!canOperateShortlist(user.role) && !isAiLogin(user) && !hasCampaignOverride(user)) throw new Error("Not authorized to add creators to the shortlist.");

  const name = String(formData.get("name") ?? "").trim();
  const channelHandle = String(formData.get("channelHandle") ?? "").trim();
  const profileUrl = String(formData.get("profileUrl") ?? "").trim() || null;
  const youtubeUrl = String(formData.get("youtubeUrl") ?? "").trim() || null;
  const platformPrimary = String(formData.get("platformPrimary") ?? "YOUTUBE_LONG");
  const followers = Number(formData.get("followers") ?? 0) || null;
  const avgViews = Number(formData.get("avgViews") ?? 0) || null;
  const engagementRate = Number(formData.get("engagementRate") ?? 0) || null;
  const internalCost = Number(formData.get("internalCost") ?? 0) || null;
  // Quoted Cost is deliberately never set here, even if a stray form field
  // sent one — it's the cost the Campaign Manager quotes to the client, so
  // it only gets set later from the shortlist table, only by a Campaign
  // Manager (enforced in updateCreatorShortlist above).
  const quotedCost = null;
  // Carried over from lookupYoutubeChannelAction's paste-URL auto-fill (see
  // hidden inputs on the form) — same pattern as the Instagram fields above.
  const youtubeSubscribers = Number(formData.get("youtubeSubscribers") ?? 0) || null;
  const youtubeLongMedianViews = Number(formData.get("youtubeLongMedianViews") ?? 0) || null;
  const youtubeLongMedianERPercent = Number(formData.get("youtubeLongMedianERPercent") ?? 0) || null;
  const youtubeShortsMedianViews = Number(formData.get("youtubeShortsMedianViews") ?? 0) || null;
  const youtubeShortsMedianERPercent = Number(formData.get("youtubeShortsMedianERPercent") ?? 0) || null;
  // Carried over the same way as the YouTube stats above, from whichever
  // platform cache (Instagram/YouTube) already had these static attributes
  // captured for this exact username/channel — see handleAutoFill/
  // handleYoutubeAutoFill's hidden-input population in CreatorKanban.tsx.
  const location = String(formData.get("location") ?? "").trim() || null;
  const language = String(formData.get("language") ?? "").trim() || null;
  const category = String(formData.get("category") ?? "").trim() || null;
  if (!name || !channelHandle) throw new Error("Name and handle are required");
  if (profileUrl && !isValidUrl(profileUrl)) throw new Error("Instagram profile must be a valid URL.");
  if (youtubeUrl && !isValidUrl(youtubeUrl)) throw new Error("YouTube channel must be a valid URL.");
  const negativeError = negativeCostError(internalCost, "Internal cost");
  if (negativeError) throw new Error(negativeError);

  // Which deliverable types this creator is being pitched for — one
  // ShortlistDeliverable row gets created per selection (checkbox group on
  // the Add Influencer form, name="deliverables").
  const deliverableTypes = formData
    .getAll("deliverables")
    .map((v) => String(v))
    .filter((v): v is ShortlistDeliverableType => (SHORTLIST_DELIVERABLE_TYPES as readonly string[]).includes(v));

  // Duplicate guard: someone else may have already shortlisted this exact
  // handle on this campaign (IR Executive/Intern rows aren't scoped from
  // each other here on purpose — the whole point is catching a second
  // person unknowingly re-adding a profile a teammate already pitched).
  // REJECTED rows don't count as a live duplicate.
  const existing = await prisma.creator.findFirst({
    where: { campaignId, status: { not: "REJECTED" }, channelHandle: { equals: channelHandle, mode: "insensitive" } },
    include: {
      shortlistDeliverables: true,
      sourcedBy: { select: { name: true } },
    },
  });

  if (existing && !force) {
    return { duplicate: { id: existing.id, name: existing.name, addedBy: existing.sourcedBy?.name ?? null } };
  }

  if (existing && force) {
    // Force Allow: don't create a second row for the same profile — fold
    // whatever was just submitted into the existing one instead. Optional
    // fields only overwrite when a new value was actually entered, so a
    // blank field on this submission never wipes out data the first person
    // already captured.
    const newDeliverableTypes = deliverableTypes.filter((t) => !existing.shortlistDeliverables.some((l) => l.deliverableType === t));
    const updated = await prisma.creator.update({
      where: { id: existing.id },
      data: {
        name,
        ...(profileUrl ? { profileUrl } : {}),
        ...(youtubeUrl ? { youtubeUrl } : {}),
        platformPrimary,
        ...(followers !== null ? { followers } : {}),
        ...(avgViews !== null ? { avgViews } : {}),
        ...(engagementRate !== null ? { engagementRate } : {}),
        ...(youtubeSubscribers !== null ? { youtubeSubscribers } : {}),
        ...(youtubeLongMedianViews !== null ? { youtubeLongMedianViews } : {}),
        ...(youtubeLongMedianERPercent !== null ? { youtubeLongMedianERPercent } : {}),
        ...(youtubeShortsMedianViews !== null ? { youtubeShortsMedianViews } : {}),
        ...(youtubeShortsMedianERPercent !== null ? { youtubeShortsMedianERPercent } : {}),
        ...(internalCost !== null ? { internalCost } : {}),
        ...(internalCost !== null && !(existing as any).pricingQueueEnteredAt ? { pricingQueueEnteredAt: new Date() } : {}),
        // Only overwrite if this row doesn't already have a value and this
        // submission brought one — never clobber a value someone already
        // set inline on the existing row with a blank from a re-add.
        ...(location && !existing.location ? { location } : {}),
        ...(language && !existing.language ? { language } : {}),
        ...(category && !existing.category ? { category } : {}),
        shortlistDeliverables: newDeliverableTypes.length ? { create: newDeliverableTypes.map((type) => ({ deliverableType: type })) } : undefined,
      } as any,
      include: {
        negotiationRounds: { orderBy: { roundNumber: "asc" } },
        deliverables: true,
        shortlistDeliverables: { orderBy: { createdAt: "asc" } },
        poc: { select: { id: true, name: true } },
      },
    });

    await logActivity({
      campaignId,
      actorId: user.id,
      actorName: user.name,
      action: "CREATOR_FORCE_MERGED",
      entityType: "Creator",
      entityId: updated.id,
      meta: { name, channelHandle },
    });

    await autoActivateCampaign(campaignId, user.id, user.name);
    await syncCreatorStaticProfileToCache(updated);

    revalidatePath(`/campaigns/${campaignId}`);
    return updated;
  }

  // Followers/engagementRate can arrive pre-filled from lookupInstagramProfileAction
  // (paste-URL auto-fill in the shortlist form) — see src/lib/instagram.ts.
  // One shared set of numbers per creator; shortlistDeliverables below is
  // just which deliverable types they're being pitched for (tags), not
  // separate rows with their own numbers.
  const creator = await prisma.creator.create({
    data: {
      campaignId,
      name,
      channelHandle,
      profileUrl,
      youtubeUrl,
      platformPrimary,
      followers,
      avgViews,
      engagementRate,
      youtubeSubscribers,
      youtubeLongMedianViews,
      youtubeLongMedianERPercent,
      youtubeShortsMedianViews,
      youtubeShortsMedianERPercent,
      location,
      language,
      category,
      internalCost,
      quotedCost,
      ...(internalCost !== null ? { pricingQueueEnteredAt: new Date() } : {}),
      // Task #19: who sourced this row, for row-level Shortlisting scope
      // (IR Intern sees only their own rows, IR Executive sees their own +
      // their Interns' — see rbac.filterCreatorsForShortlistScope).
      sourcedByUserId: user.id,
      shortlistDeliverables: {
        create: deliverableTypes.map((type) => ({ deliverableType: type })),
      },
    } as any,
    include: {
      negotiationRounds: { orderBy: { roundNumber: "asc" } },
      deliverables: true,
      shortlistDeliverables: { orderBy: { createdAt: "asc" } },
      poc: { select: { id: true, name: true } },
    },
  });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_ADDED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { name, deliverableTypes },
  });

  // Draft/Assigned -> Active fires automatically the moment real work
  // actually starts on the campaign (the first creator hits the
  // shortlist) — same "automatic per real activity" pattern as Draft ->
  // Assigned in assignTeamMember, so nobody has to remember to flip a
  // dropdown by hand.
  await autoActivateCampaign(campaignId, user.id, user.name);
  await syncCreatorStaticProfileToCache(creator);
  await pushCreatorToTbm({ name, profileUrl, location, category, language }, user.email);

  revalidatePath(`/campaigns/${campaignId}`);
  return creator;
}

// ---------- Shortlist pitch/negotiation (pre-onboarding) ----------

// IR-team-editable shared fields on the creator's shortlist row — everything
// except the client's own decision fields (clientIntent/clientCounterCost/
// clientRemark/clientFinalIntent, see setCreatorClientDecision below).
export async function updateCreatorShortlist(
  creatorId: string,
  fields: Partial<{
    followers: number | null;
    avgViews: number | null;
    engagementRate: number | null;
    youtubeSubscribers: number | null;
    youtubeLongMedianViews: number | null;
    youtubeLongMedianERPercent: number | null;
    youtubeShortsMedianViews: number | null;
    youtubeShortsMedianERPercent: number | null;
    insightsLinks: string[];
    internalCost: number | null;
    quotedCost: number | null;
    finalQuotedCost: number | null;
    rightsOfUsage: boolean;
    usageDurationDays: number | null;
    language: string | null;
    location: string | null;
    category: string | null;
  }>
) {
  const user = await requireUser();

  // Field Ownership: Quoted/Final Cost are Campaign-Manager-exclusive.
  // Everything else here (internal cost, socials, deliverables, insights,
  // rights of usage) is IR Executive/IR Intern territory — not Brand
  // Solutions, not CXO, not Campaign Manager either.
  // Returned (not thrown) on purpose: Next.js's production build strips the
  // .message off errors thrown inside a Server Action before they reach the
  // client (shows up there as an opaque "Minified React error #441"), so a
  // validation message like the margin-floor one below would never actually
  // be visible to whoever tripped it. Returning { error } instead guarantees
  // the real text reaches the UI. Genuinely unexpected failures (DB down,
  // etc.) still throw naturally below and are handled as a hard error.
  const COMMERCIAL_FIELDS = ["quotedCost", "finalQuotedCost"] as const;
  const hasCommercialField = COMMERCIAL_FIELDS.some((f) => fields[f] !== undefined);
  const hasGeneralField = Object.keys(fields).some((k) => !(COMMERCIAL_FIELDS as readonly string[]).includes(k));
  if (hasCommercialField && !canSetCommercials(user.role) && !hasCampaignOverride(user)) {
    return { error: "Only a Campaign Manager can change the Quoted Cost or Final Quoted Cost." };
  }
  if (hasGeneralField && !canOperateShortlist(user.role) && !isAiLogin(user) && !hasCampaignOverride(user)) {
    return { error: "Not authorized to edit shortlist details." };
  }

  const creator = await prisma.creator.findUnique({
    where: { id: creatorId },
    select: { campaignId: true, internalCost: true, profileUrl: true, youtubeUrl: true, channelHandle: true },
  });
  if (!creator) return { error: "Creator not found" };

  // No cost field can go negative — checked before anything else.
  const negativeError =
    negativeCostError(fields.internalCost, "Internal cost") ||
    negativeCostError(fields.quotedCost, "Quoted cost") ||
    negativeCostError(fields.finalQuotedCost, "Final quoted cost");
  if (negativeError) return { error: negativeError };

  const { insightsLinks, ...rest } = fields;
  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      ...rest,
      ...(insightsLinks ? { insightsLinks: JSON.stringify(insightsLinks.filter(Boolean).slice(0, 4)) } : {}),
      // Setting/changing the Quoted Cost here only saves it — it does NOT
      // reach the client until the Campaign Manager explicitly publishes it
      // (see publishQuotedCost below). Any change to the number un-publishes
      // it, so a client never sees a price that's since been edited.
      ...(fields.quotedCost !== undefined ? { quotedCostPublished: false } : {}),
      // Step 7 / Time Analytics: stamp the moment this row first gets an
      // internal cost — that's when it actually entered the Pricing Queue,
      // not whenever the Creator row itself was created.
      ...(fields.internalCost != null && creator.internalCost === null ? { pricingQueueEnteredAt: new Date() } : {}),
    } as any,
  });

  // Whoever just typed a Language/Location/Category value inline on this
  // row feeds the shared Instagram/YouTube cache too — see
  // syncCreatorStaticProfileToCache's docstring for the full round-trip.
  if (fields.language !== undefined || fields.location !== undefined || fields.category !== undefined) {
    await syncCreatorStaticProfileToCache({
      profileUrl: creator.profileUrl,
      youtubeUrl: creator.youtubeUrl,
      channelHandle: creator.channelHandle,
      location: fields.location ?? null,
      language: fields.language ?? null,
      category: fields.category ?? null,
    });
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
  return { error: null };
}

// The explicit "publish" step (spec: Campaign Manager's Shortlisting grant
// is "Vet, price and publish") — a saved Quoted Cost stays TBM-internal
// until this runs, at which point the row becomes visible to the client
// (see serializeCreatorsForClient in rbac.ts) and the ball moves to them.
export async function publishQuotedCost(creatorId: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can publish the Quoted Cost.");

  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, select: { campaignId: true, quotedCost: true, name: true } });
  if (!creator) throw new Error("Creator not found");
  if (creator.quotedCost === null) throw new Error("Set a Quoted Cost before publishing.");

  await prisma.creator.update({ where: { id: creatorId }, data: { quotedCostPublished: true, ballOwner: "CLIENT" } });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "QUOTED_COST_PUBLISHED",
    entityType: "Creator",
    entityId: creatorId,
    meta: { quotedCost: creator.quotedCost },
  });

  const clientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId: creator.campaignId } });
  if (clientAccess) {
    const campaign = await prisma.campaign.findUnique({ where: { id: creator.campaignId }, select: { name: true } });
    await notify({
      clientId: clientAccess.clientId,
      channel: "INSTANT",
      title: `Cost ready for your review`,
      body: `${user.name} published a quoted cost for ${creator.name} on ${campaign?.name ?? "your campaign"}.`,
    });
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Adds/removes which deliverable types a creator is tagged for (e.g. IR
// pitches an extra platform after the initial shortlist).
// Returns { error } instead of throwing (see updateCreatorShortlist above
// for why) — a thrown Error's message gets stripped in a production build,
// showing up client-side as an opaque "Minified React error #441" instead
// of the actual reason.
export async function addShortlistDeliverable(creatorId: string, deliverableType: ShortlistDeliverableType) {
  const user = await requireUser();
  if (isClient(user.role)) return { error: "Clients cannot add deliverables" };

  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, select: { campaignId: true } });
  if (!creator) return { error: "Creator not found" };

  await prisma.shortlistDeliverable.create({ data: { creatorId, deliverableType } });
  revalidatePath(`/campaigns/${creator.campaignId}`);
  return { error: null };
}

export async function deleteShortlistDeliverable(id: string) {
  const user = await requireUser();
  if (isClient(user.role)) return { error: "Clients cannot delete deliverables" };

  const line = await prisma.shortlistDeliverable.findUnique({ where: { id }, select: { creator: { select: { campaignId: true } } } });
  if (!line) return { error: "Shortlist deliverable not found" };

  await prisma.shortlistDeliverable.delete({ where: { id } });
  revalidatePath(`/campaigns/${line.creator.campaignId}`);
  return { error: null };
}

// Client-only decision fields. Selecting ONBOARD on either clientIntent or
// clientFinalIntent promotes the whole creator to Onboarding (matches the
// brief: "if they click onboard then the profile moves to Onboarded
// section") and — the first time that happens — creates one real Deliverable
// per tagged deliverable type, so execution tracking (script/content/live
// link) picks up seamlessly from here.
export async function setCreatorClientDecision(
  creatorId: string,
  fields: Partial<{
    clientIntent: string | null;
    clientCounterCost: number | null;
    clientRemark: string | null;
    clientFinalIntent: string | null;
  }>
) {
  const user = await requireUser();
  if (!isClient(user.role) && !hasCampaignOverride(user)) throw new Error("Only the client can set these fields");

  const negativeError = negativeCostError(fields.clientCounterCost, "Counter cost");
  if (negativeError) throw new Error(negativeError);

  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, include: { shortlistDeliverables: true } });
  if (!creator) throw new Error("Creator not found");

  // Two ways to onboard: accept the published Quoted Cost as-is (Client's
  // Intent = ONBOARD, no negotiation needed — just needs a published
  // quotedCost) or lock in a separately negotiated Final Quoted Cost
  // (Client's Final Intent = ONBOARD, needs finalQuotedCost). Either way
  // commercials must actually be settled before a client can jump straight
  // to onboarded.
  if (fields.clientIntent === "ONBOARD" && creator.quotedCost === null) {
    throw new Error("No quoted cost has been published yet — ask TBM to publish a Quoted Cost before onboarding this creator.");
  }
  if (fields.clientFinalIntent === "ONBOARD" && creator.finalQuotedCost === null) {
    throw new Error("Final costing hasn't been set yet — ask TBM to lock in the Final Quoted Cost before onboarding this creator.");
  }

  // Ball owner comes back to TBM the moment the client sets any decision —
  // same as clientReviewCreator, it's now TBM's move (onboarding kickoff,
  // re-pricing, or nothing further if rejected).
  await prisma.creator.update({ where: { id: creatorId }, data: { ...fields, ballOwner: "TBM" } });

  const wantsOnboard = fields.clientIntent === "ONBOARD" || fields.clientFinalIntent === "ONBOARD";
  const wantsReject = fields.clientIntent === "REJECTED" || fields.clientFinalIntent === "REJECTED";

  if (wantsOnboard && creator.status !== "ONBOARDED") {
    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: creator.campaignId } });
    const defaultDeadline = new Date(Date.now() + campaign.slaOnboardToGoLiveDays * 24 * 60 * 60 * 1000);
    await prisma.creator.update({
      where: { id: creatorId },
      data: {
        status: "ONBOARDED",
        onboardedAt: new Date(),
        commercialsLocked: true,
        goLiveDeadline: defaultDeadline,
        ballOwner: "TBM",
        // Onboarded straight off Client's Intent with no negotiation — the
        // accepted Quoted Cost IS the final cost, so lock it in here rather
        // than leaving Final Quoted Cost blank.
        ...(creator.finalQuotedCost === null ? { finalQuotedCost: creator.quotedCost } : {}),
      },
    });
  } else if (wantsReject && creator.status !== "ONBOARDED") {
    await prisma.creator.update({ where: { id: creatorId }, data: { status: "CLIENT_REJECTED", ballOwner: "TBM" } });
  }

  if (wantsOnboard) {
    for (const line of creator.shortlistDeliverables) {
      if (line.executionDeliverableId) continue;
      const type = line.deliverableType as ShortlistDeliverableType;
      const deliverable = await prisma.deliverable.create({
        data: {
          creatorId,
          platform: SHORTLIST_TO_EXECUTION_PLATFORM[type] ?? "INSTAGRAM_REEL",
          title: SHORTLIST_DELIVERABLE_LABELS[type] ?? line.deliverableType,
        },
      });
      await prisma.shortlistDeliverable.update({ where: { id: line.id }, data: { executionDeliverableId: deliverable.id } });
    }
  }

  await logActivity({
    campaignId: creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: "CLIENT_SHORTLIST_DECISION",
    entityType: "Creator",
    entityId: creatorId,
    meta: fields,
  });

  // Per spec Step 13: Campaign Manager, IR Executive, IR Intern and Brand
  // Solutions all need to know the moment a creator gets onboarded — this
  // is what kicks off SPOC assignment and execution.
  if (wantsOnboard && creator.status !== "ONBOARDED") {
    const onboardCampaign = await prisma.campaign.findUnique({ where: { id: creator.campaignId }, select: { name: true } });
    const title = `${creator.name} onboarded`;
    const body = `${creator.name} was marked Onboard on ${onboardCampaign?.name ?? "a campaign"} — ready for SPOC assignment.`;
    await Promise.all([
      notifyCampaignRole(creator.campaignId, "CAMPAIGN_MANAGER", title, body),
      notifyCampaignRole(creator.campaignId, "IR_EXECUTIVE", title, body),
      notifyCampaignRole(creator.campaignId, "IR_INTERN", title, body),
      notifyCampaignRole(creator.campaignId, "BRAND_SOLUTIONS", title, body),
    ]);
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Called from the "Fetch from Instagram" button in the shortlist add-form —
// paste a profile URL, get followers + engagement rate back to auto-fill the
// form. Database-only by design: this only ever reads InstagramProfileCache
// (populated by your extension → sheet → daily sync), never calls out to
// Instagram's live API. If a profile hasn't been captured yet, that's
// surfaced clearly rather than silently falling back to an external source.
// Auth-gated like every other action; not exposed to clients.
export async function lookupInstagramProfileAction(profileUrl: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot look up creators");

  const username = extractInstagramUsername(profileUrl);
  if (!username) {
    return { ok: false as const, error: "Couldn't find a username in that URL." };
  }

  const cached = await prisma.instagramProfileCache.findUnique({ where: { username } });

  if (!cached) {
    return {
      ok: false as const,
      error: `@${username} hasn't been captured yet — browse their profile with your extension, wait for the next daily sync, or add their stats manually below.`,
    };
  }

  return {
    ok: true as const,
    data: {
      username: cached.username,
      followers: cached.followers ?? 0,
      avgViews: cached.avgViews,
      engagementRate: cached.engagementRate,
      capturedAt: cached.capturedAt,
      // Static attributes (never re-fetched, only ever set by
      // syncCreatorStaticProfileToCache below) — cast since the local dev
      // Prisma client hasn't been regenerated against the new columns yet
      // (see withYtMeta's comment for why).
      location: (cached as any).location ?? null,
      language: (cached as any).language ?? null,
      category: (cached as any).category ?? null,
    },
  };
}

const YOUTUBE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 1 day — stays within the free API's daily quota

// Called from the YouTube channel URL field in the shortlist add-form —
// paste a channel URL, get subscribers + median views/ER (long-form and
// Shorts split separately) to auto-fill the form. Cache-first: reuses a
// result fetched within the last day before hitting the live API, and if
// YOUTUBE_API_KEY isn't set yet, falls back to any stale cache (or a clear
// "not set up yet" message) instead of erroring the whole form.
// Narrows a YoutubeChannelCache row to also carry channelTitle/channelHandle
// for TS purposes. Those columns are real in schema.prisma (and will be real
// in the generated client after the next deploy, since Vercel's postinstall
// runs `prisma generate`) — this cast only covers the local dev client here
// not having been regenerated against them yet (no network to Prisma's
// binary host in this sandbox).
function withYtMeta<T>(
  row: T
): T & { channelTitle: string | null; channelHandle: string | null; location: string | null; language: string | null; category: string | null } {
  return row as T & { channelTitle: string | null; channelHandle: string | null; location: string | null; language: string | null; category: string | null };
}

export async function lookupYoutubeChannelAction(channelUrl: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot look up creators");

  const url = channelUrl.trim();
  if (!url) return { ok: false as const, error: "Enter a YouTube channel URL." };
  const cacheKey = normalizeYoutubeChannelUrl(url);

  const cached = await prisma.youtubeChannelCache.findUnique({ where: { channelUrl: cacheKey } });
  const isFresh = cached && Date.now() - cached.updatedAt.getTime() < YOUTUBE_CACHE_TTL_MS;
  if (isFresh) return { ok: true as const, data: withYtMeta(cached), stale: false };

  try {
    const stats = await fetchYoutubeChannelStats(url);
    const saved = await prisma.youtubeChannelCache.upsert({
      where: { channelUrl: cacheKey },
      create: { channelUrl: cacheKey, ...stats },
      update: { ...stats },
    });
    return { ok: true as const, data: withYtMeta(saved), stale: false };
  } catch (err) {
    if (cached) return { ok: true as const, data: withYtMeta(cached), stale: true };
    const message = err instanceof YoutubeLookupError ? err.message : "Couldn't fetch YouTube data.";
    return { ok: false as const, error: message };
  }
}

type CreatorRecord = Awaited<ReturnType<typeof prisma.creator.findUniqueOrThrow>>;

// Core refresh logic, shared by the manual "Refresh stats" button (one
// creator, triggered by a logged-in user) and the daily cron sweep (every
// creator, no user session). Pulls Followers/Avg Views/Engagement% from
// InstagramProfileCache (kept current by the daily sheet sync) and YouTube
// numbers from the same cache-first/24h-TTL lookup the add-form uses, then
// writes back only the fields that actually have fresher, non-null data —
// never clobbers a manually-entered value with a blank.
async function refreshCreatorStatsCore(creator: CreatorRecord, opts: { forceYoutubeRefresh?: boolean } = {}) {
  const { forceYoutubeRefresh = false } = opts;
  const changes: { field: string; before: number | null; after: number | null }[] = [];
  const data: Record<string, number | null> = {};

  let igCapturedAt: Date | null = null;
  let igError: string | null = null;
  const igLive = false;
  // Extension/sheet cache only for now — live Graph API lookup is built
  // (see lookupInstagramProfile in lib/instagram.ts) but intentionally not
  // wired in here until Meta approves the app for that access.
  const igUsername = extractInstagramUsername(creator.channelHandle || creator.profileUrl || "");
  if (igUsername) {
    const cached = await prisma.instagramProfileCache.findUnique({ where: { username: igUsername } });
    if (cached) {
      igCapturedAt = cached.capturedAt;
      const igFields: [string, number | null, number | null][] = [
        ["followers", creator.followers, cached.followers],
        ["avgViews", creator.avgViews, cached.avgViews],
        ["engagementRate", creator.engagementRate, cached.engagementRate],
      ];
      for (const [field, before, after] of igFields) {
        if (after !== null && after !== before) changes.push({ field, before, after });
        if (after !== null) data[field] = after;
      }
    } else {
      igError = `@${igUsername} hasn't been captured by the daily sync yet.`;
    }
  }

  let ytStale = false;
  let ytError: string | null = null;
  if (creator.youtubeUrl) {
    const cacheKey = normalizeYoutubeChannelUrl(creator.youtubeUrl);
    const cached = await prisma.youtubeChannelCache.findUnique({ where: { channelUrl: cacheKey } });
    const isFresh = !forceYoutubeRefresh && cached && Date.now() - cached.updatedAt.getTime() < YOUTUBE_CACHE_TTL_MS;
    let stats = isFresh ? cached : null;
    if (!stats) {
      try {
        const fresh = await fetchYoutubeChannelStats(creator.youtubeUrl);
        stats = await prisma.youtubeChannelCache.upsert({
          where: { channelUrl: cacheKey },
          create: { channelUrl: cacheKey, ...fresh },
          update: { ...fresh },
        });
      } catch (err) {
        if (cached) {
          stats = cached;
          ytStale = true;
        } else {
          ytError = err instanceof YoutubeLookupError ? err.message : "Couldn't fetch YouTube data.";
        }
      }
    }
    if (stats) {
      const ytFields: [string, number | null, number | null][] = [
        ["youtubeSubscribers", creator.youtubeSubscribers, stats.subscribers],
        ["youtubeLongMedianViews", creator.youtubeLongMedianViews, stats.longMedianViews],
        ["youtubeLongMedianERPercent", creator.youtubeLongMedianERPercent, stats.longMedianERPercent],
        ["youtubeShortsMedianViews", creator.youtubeShortsMedianViews, stats.shortsMedianViews],
        ["youtubeShortsMedianERPercent", creator.youtubeShortsMedianERPercent, stats.shortsMedianERPercent],
      ];
      for (const [field, before, after] of ytFields) {
        if (after !== null && after !== before) changes.push({ field, before, after });
        if (after !== null) data[field] = after;
      }
    }
  }

  if (Object.keys(data).length > 0) {
    await prisma.creator.update({ where: { id: creator.id }, data });
  }

  return {
    changed: changes.length > 0,
    changes,
    igLive,
    igCapturedAt,
    igError,
    ytStale,
    ytError,
  };
}

// Manual, one-creator refresh — the "Refresh stats" button in the Shortlist
// table. Requires a logged-in internal user.
export async function refreshCreatorSocialStats(creatorId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot refresh creator stats");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const result = await refreshCreatorStatsCore(creator);
  if (result.changed) revalidatePath(`/campaigns/${creator.campaignId}`);
  return { ok: true as const, ...result };
}

// Bulk, every-creator refresh — called from the daily cron endpoint after
// the Google Sheet sync, so shortlisted/onboarded creators' stored numbers
// never drift far from what's actually been captured. No user session, so
// no auth check here; the cron route itself is the gate (CRON_SECRET).
export async function refreshAllCreatorsSocialStats() {
  const creators = await prisma.creator.findMany({
    where: { status: { notIn: ["REJECTED", "CLIENT_REJECTED", "DROPPED"] } },
  });

  const campaignIdsToRevalidate = new Set<string>();
  let updated = 0;
  const failedDetails: { creatorId: string; name: string; error: string }[] = [];

  for (const creator of creators) {
    try {
      // forceYoutubeRefresh: this sweep only runs once a day (the cron
      // schedule itself is the rate limit), so always hit the live YouTube
      // API here rather than trusting the 24h cache — otherwise a cache
      // entry written a few hours before today's cron run looks "fresh"
      // and the sweep silently reuses yesterday's numbers.
      const result = await refreshCreatorStatsCore(creator, { forceYoutubeRefresh: true });
      if (result.changed) {
        updated += 1;
        campaignIdsToRevalidate.add(creator.campaignId);
      }
    } catch (err) {
      failedDetails.push({ creatorId: creator.id, name: creator.name, error: err instanceof Error ? err.message : "Unknown error" });
    }
  }

  for (const campaignId of campaignIdsToRevalidate) {
    revalidatePath(`/campaigns/${campaignId}`);
  }

  return {
    ok: true as const,
    totalCreators: creators.length,
    updated,
    failed: failedDetails.length,
    failedDetails: failedDetails.length > 0 ? failedDetails : undefined,
  };
}

export async function rejectCreator(creatorId: string, reason: string) {
  const user = await requireUser();
  // Two distinct spec flows land on this one action: IR Executive/Intern
  // correcting a row before it's submitted, and Campaign Manager's formal
  // Pricing Queue rejection (In Pricing → Rejected). Both allowed here.
  if (!canOperateShortlist(user.role) && !isAiLogin(user) && !canSetCommercials(user.role) && !hasCampaignOverride(user)) {
    throw new Error("Not authorized to remove creators from the shortlist.");
  }
  const creator = await prisma.creator.update({
    where: { id: creatorId },
    data: { status: "REJECTED", rejectionReason: reason },
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_REJECTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { reason },
  });

  // Per spec Step 6: the row goes back to whoever sourced it, with the reason.
  if (creator.sourcedByUserId && creator.sourcedByUserId !== user.id) {
    await notify({
      userId: creator.sourcedByUserId,
      channel: "INSTANT",
      title: `${creator.name} rejected`,
      body: `${user.name} rejected ${creator.name}: ${reason}`,
    });
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Client-side action: like / shortlist / negotiate / reject with a remark.
export async function clientReviewCreator(
  creatorId: string,
  decision: "CLIENT_LIKED" | "CLIENT_NEGOTIATING" | "CLIENT_REJECTED",
  remark?: string
) {
  const user = await requireUser();
  if (!isClient(user.role) && !hasCampaignOverride(user)) throw new Error("Only the client can submit a review decision");

  // Ball owner comes back to TBM the moment the client submits any review
  // decision — they now have to act on it (renegotiate, re-price, etc.).
  const creator = await prisma.creator.update({ where: { id: creatorId }, data: { status: decision, ballOwner: "TBM" } });

  if (remark) {
    await prisma.remark.create({
      data: {
        campaignId: creator.campaignId,
        creatorId: creator.id,
        ...authorFields(user),
        authorRoleSnapshot: user.role,
        body: remark,
        visibility: "CLIENT",
      },
    });
  }

  await logActivity({
    campaignId: creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: `CLIENT_${decision}`,
    entityType: "Creator",
    entityId: creator.id,
  });

  // Per spec Step 8: Campaign Manager on all three decisions; the sourcing
  // IR Executive/Intern too when it's a Negotiate (they're the ones who'll
  // have to go back to the creator with a revised number).
  const campaign = await prisma.campaign.findUnique({ where: { id: creator.campaignId }, select: { name: true } });
  const notifyTitle = `Client responded on ${creator.name}`;
  const notifyBody = `${user.name} marked ${creator.name} as ${decision.replace("CLIENT_", "").toLowerCase()} on ${campaign?.name ?? "a campaign"}.`;
  await notifyCampaignRole(creator.campaignId, "CAMPAIGN_MANAGER", notifyTitle, notifyBody);
  if (decision === "CLIENT_NEGOTIATING" && creator.sourcedByUserId) {
    await notify({ userId: creator.sourcedByUserId, channel: "INSTANT", title: notifyTitle, body: notifyBody });
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// ---------- Negotiation ----------

// Gate G10: negotiation is capped at 3 rounds — a 4th round must be
// escalated to a manager rather than just becoming another back-and-forth.
const NEGOTIATION_ROUND_CAP = 3;

export async function proposeNegotiationRound(creatorId: string, proposedCost: number, note?: string) {
  const user = await requireUser();
  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const lastRound = await prisma.negotiationRound.findFirst({
    where: { creatorId },
    orderBy: { roundNumber: "desc" },
  });
  const roundNumber = (lastRound?.roundNumber ?? 0) + 1;

  if (roundNumber > NEGOTIATION_ROUND_CAP) {
    // Gate G10: a 4th round doesn't just get silently blocked — it raises a
    // real escalation an IR Manager can see and own, per spec Step 12.
    // raiseEscalation already fans out to IR_MANAGER + CXO (see Task #2's
    // notifyOrgRole calls inside it), so no extra notify needed here. Guard
    // against re-raising a duplicate every time someone retries against the
    // same capped creator while the first escalation is still open.
    const alreadyEscalated = await prisma.escalation.findFirst({
      where: { creatorId: creator.id, sitsAt: "PRICING", status: { not: "CLOSED" } },
    });
    if (!alreadyEscalated) {
      await raiseEscalation({
        campaignId: creator.campaignId,
        creatorId: creator.id,
        title: `${creator.name} hit the ${NEGOTIATION_ROUND_CAP}-round negotiation cap`,
        description: `Round ${roundNumber} was blocked — this creator has already gone through ${NEGOTIATION_ROUND_CAP} negotiation rounds without a deal.`,
        sitsAt: "PRICING",
        severity: "HIGH",
      });
    }
    throw new Error(
      `This creator has already hit ${NEGOTIATION_ROUND_CAP} negotiation rounds — this has been escalated to an IR Manager instead of proposing another round.`
    );
  }

  const negativeError = negativeCostError(proposedCost, "Proposed cost");
  if (negativeError) throw new Error(negativeError);

  // Same "Campaign Manager exclusively moves Quoted Cost" rule as every
  // other write path (see updateCreatorShortlist) — only applies to TBM's
  // own proposal below, not the client's counter-offer.
  if (!isClient(user.role)) {
    if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can propose a negotiation round.");
  }

  await prisma.negotiationRound.create({
    data: {
      creatorId,
      roundNumber,
      proposedCost,
      proposedBy: isClient(user.role) ? "CLIENT" : user.id,
      proposedByUserId: isClient(user.role) ? undefined : user.id,
      note,
    },
  });

  // TBM proposing writes the final number to the quoted field ONLY — the
  // internal cost field is never touched by negotiation (margin guardrail,
  // brief slide 07). Ball owner flips to whichever side didn't just move —
  // Client after a TBM proposal, TBM after a client counter-offer.
  if (!isClient(user.role)) {
    // Proposing a round is itself an explicit send-to-client action, so
    // unlike a plain updateCreatorShortlist save this publishes immediately.
    await prisma.creator.update({
      where: { id: creatorId },
      data: { quotedCost: proposedCost, quotedCostPublished: true, status: "CLIENT_NEGOTIATING", ballOwner: "CLIENT" },
    });
  } else {
    await prisma.creator.update({ where: { id: creatorId }, data: { ballOwner: "TBM" } });
  }

  await logActivity({
    campaignId: creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: "NEGOTIATION_ROUND",
    entityType: "Creator",
    entityId: creatorId,
    meta: { roundNumber, proposedCost, by: isClient(user.role) ? "CLIENT" : user.name },
  });

  // Per spec Steps 9-12: every negotiation round should tell whoever's turn
  // it now is. A TBM-side (Campaign Manager) proposal republishes to the
  // client and lets the sourcing IR Executive/Intern know where the number
  // landed; a client counter-offer lets the Campaign Manager know it's back
  // on TBM's side.
  const negotiationTitle = `Round ${roundNumber} on ${creator.name}`;
  if (!isClient(user.role)) {
    const negotiationBody = `${user.name} proposed ₹${proposedCost.toLocaleString("en-IN")} (round ${roundNumber}) for ${creator.name} — republished to the client.`;
    const clientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId: creator.campaignId } });
    if (clientAccess) {
      await notify({ clientId: clientAccess.clientId, channel: "INSTANT", title: negotiationTitle, body: negotiationBody });
    }
    if (creator.sourcedByUserId && creator.sourcedByUserId !== user.id) {
      await notify({ userId: creator.sourcedByUserId, channel: "INSTANT", title: negotiationTitle, body: negotiationBody });
    }
  } else {
    await notifyCampaignRole(
      creator.campaignId,
      "CAMPAIGN_MANAGER",
      negotiationTitle,
      `The client countered ₹${proposedCost.toLocaleString("en-IN")} (round ${roundNumber}) on ${creator.name}.`
    );
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// ---------- Onboarding ----------

export async function onboardCreator(creatorId: string) {
  const user = await requireUser();
  // CXO is locked out of the Onboarding operation itself (spec: view-only,
  // not a day-to-day operator) — clients and every other internal role can
  // still mark onboard as before.
  if (user.role === "CXO" && !hasCampaignOverride(user)) throw new Error("Not authorized to onboard creators.");

  const existing = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: existing.campaignId } });
  const perCreatorDeadline = new Date(Date.now() + campaign.slaOnboardToGoLiveDays * 24 * 60 * 60 * 1000);

  const creator = await prisma.creator.update({
    where: { id: creatorId },
    data: {
      status: "ONBOARDED",
      onboardedAt: new Date(),
      commercialsLocked: true,
      goLiveDeadline: existing.goLiveDeadline ?? perCreatorDeadline,
    },
  });

  const campaignGoLiveDeadline = new Date(Date.now() + campaign.slaOnboardToGoLiveDays * 24 * 60 * 60 * 1000);
  if (!campaign.goLiveDeadline || campaignGoLiveDeadline < campaign.goLiveDeadline) {
    await prisma.campaign.update({ where: { id: campaign.id }, data: { goLiveDeadline: campaignGoLiveDeadline } });
  }

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_ONBOARDED",
    entityType: "Creator",
    entityId: creator.id,
  });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// ---------- Two-person pause (task #10 remainder, spec Gate G6) ----------
// "Blocked on Product" needs two people: an IR SPOC triggers the pause
// (something's stuck on the creator/product side), a Campaign Manager
// confirms it — only then does the row actually go Blocked and the clock
// stop. Resuming (product delivered) is the IR SPOC's call alone, same as
// the trigger side, and rolls the blocked days into pausedDays so the SLA
// clock can exclude them.

export async function triggerPause(creatorId: string, reason: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot trigger a pause.");
  if (!reason.trim()) throw new Error("A reason is required to request a pause.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can request a pause.");
  }
  if (creator.pauseRequestedAt && !creator.pauseConfirmedAt) {
    throw new Error("A pause is already pending confirmation for this creator.");
  }

  await prisma.creator.update({
    where: { id: creatorId },
    data: { pauseRequestedAt: new Date(), pauseRequestedByUserId: user.id, pauseReason: reason.trim() },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "PAUSE_REQUESTED",
    entityType: "Creator",
    entityId: creatorId,
    meta: { reason },
  });

  // Per spec Step 18: a pause never takes effect on the SPOC's word alone —
  // the Campaign Manager needs to know it's waiting on their confirmation,
  // and Brand Solutions/the client need to know why the creator's stalled.
  const pauseTitle = `${creator.name} paused — needs confirmation`;
  const pauseBody = `${user.name} flagged ${creator.name} as blocked: ${reason}`;
  await notifyCampaignRole(creator.campaignId, "CAMPAIGN_MANAGER", pauseTitle, pauseBody);
  await notifyCampaignRole(creator.campaignId, "BRAND_SOLUTIONS", pauseTitle, pauseBody);
  const pauseClientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId: creator.campaignId } });
  if (pauseClientAccess) {
    await notify({ clientId: pauseClientAccess.clientId, channel: "INSTANT", title: pauseTitle, body: pauseBody });
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function confirmPause(creatorId: string) {
  const user = await requireUser();
  if (user.role !== "CAMPAIGN_MANAGER" && !hasCampaignOverride(user)) throw new Error("Only the Campaign Manager can confirm a pause.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (!creator.pauseRequestedAt) throw new Error("No pause has been requested for this creator.");
  if (creator.pauseConfirmedAt) throw new Error("This pause is already confirmed.");

  await prisma.creator.update({
    where: { id: creatorId },
    data: { pauseConfirmedAt: new Date(), pauseConfirmedByUserId: user.id, status: "BLOCKED", ballOwner: "BLOCKED" },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "PAUSE_CONFIRMED",
    entityType: "Creator",
    entityId: creatorId,
  });

  // Per spec Step 19: the IR SPOC who triggered the pause and Brand
  // Solutions both need to know it's now actually in effect.
  const confirmTitle = `${creator.name} pause confirmed`;
  const confirmBody = `${user.name} confirmed the pause on ${creator.name} — the clock is now stopped.`;
  if (creator.pauseRequestedByUserId && creator.pauseRequestedByUserId !== user.id) {
    await notify({ userId: creator.pauseRequestedByUserId, channel: "INSTANT", title: confirmTitle, body: confirmBody });
  }
  await notifyCampaignRole(creator.campaignId, "BRAND_SOLUTIONS", confirmTitle, confirmBody);

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// IR SPOC's call — product delivered, back in execution. Clears the pause
// fields, folds the blocked window into pausedDays (so the go-live SLA
// clock can subtract it), and hands the ball to the Creator per spec
// (State Machine: Blocked on Product -> In Execution).
export async function resumeFromPause(creatorId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot resume a paused creator.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can resume a paused creator.");
  }
  if (!creator.pauseConfirmedAt) throw new Error("This creator isn't in a confirmed pause.");

  const blockedMs = Date.now() - creator.pauseConfirmedAt.getTime();
  const blockedDays = Math.max(0, Math.round(blockedMs / (24 * 60 * 60 * 1000)));

  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      status: "ONBOARDED",
      ballOwner: "CREATOR",
      pausedDays: creator.pausedDays + blockedDays,
      pauseRequestedAt: null,
      pauseRequestedByUserId: null,
      pauseReason: null,
      pauseConfirmedAt: null,
      pauseConfirmedByUserId: null,
    },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "PAUSE_RESOLVED",
    entityType: "Creator",
    entityId: creatorId,
    meta: { blockedDays },
  });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// ---------- Campaign Manager: drop / hold an onboarded creator ----------
// Mid-campaign (after onboarding) a Campaign Manager can take a creator out
// of execution on their own call, always with a reason:
//   * Put on hold: same BLOCKED state as the two-person pause above (so the
//     SLA clock, Onboarding tab and every existing BLOCKED filter treat it
//     identically), but the CM is both the requester and the confirmer.
//   * Resume from hold: CM-side counterpart of resumeFromPause (the POC can
//     still use that one too).
//   * Drop: status DROPPED. The row leaves the live Onboarding list, report
//     and payouts and moves to a "Dropped" list under it; the reason lives
//     in rejectionReason (no schema change). Restore puts it back to
//     ONBOARDED if it was a mistake.

function requireCampaignManager(user: { id: string; role: string }, action: string) {
  if (user.role !== "CAMPAIGN_MANAGER" && !hasCampaignOverride(user)) {
    throw new Error(`Only the Campaign Manager can ${action}.`);
  }
}

async function notifyCreatorStatusChange(
  creator: { campaignId: string; pocUserId: string | null },
  actorId: string,
  title: string,
  body: string,
  opts: { finance?: boolean; clientBody?: string | null } = {}
) {
  if (creator.pocUserId && creator.pocUserId !== actorId) {
    await notify({ userId: creator.pocUserId, channel: "INSTANT", title, body });
  }
  await notifyCampaignRole(creator.campaignId, "BRAND_SOLUTIONS", title, body, actorId);
  await notifyCampaignRole(creator.campaignId, "IR_MANAGER", title, body, actorId);
  if (opts.finance) await notifyCampaignRole(creator.campaignId, "FINANCE", title, body, actorId);
  if (opts.clientBody) {
    const access = await prisma.campaignClientAccess.findFirst({ where: { campaignId: creator.campaignId } });
    if (access) await notify({ clientId: access.clientId, channel: "INSTANT", title, body: opts.clientBody });
  }
}

export async function putCreatorOnHold(creatorId: string, reason: string) {
  const user = await requireUser();
  requireCampaignManager(user, "put a creator on hold");
  if (!reason.trim()) throw new Error("A reason is required to put a creator on hold.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (creator.status !== "ONBOARDED") throw new Error("Only an onboarded creator can be put on hold.");

  const now = new Date();
  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      status: "BLOCKED",
      ballOwner: "BLOCKED",
      pauseRequestedAt: now,
      pauseRequestedByUserId: user.id,
      pauseReason: reason.trim(),
      pauseConfirmedAt: now,
      pauseConfirmedByUserId: user.id,
    },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_PUT_ON_HOLD",
    entityType: "Creator",
    entityId: creatorId,
    meta: { reason: reason.trim() },
  });

  const title = `${creator.name} put on hold`;
  const body = `${user.name} put ${creator.name} on hold: ${reason.trim()}`;
  await notifyCreatorStatusChange(creator, user.id, title, body, { clientBody: body });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function resumeCreatorFromHold(creatorId: string) {
  const user = await requireUser();
  requireCampaignManager(user, "resume a creator from hold");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (creator.status !== "BLOCKED") throw new Error("This creator isn't on hold.");

  const since = creator.pauseConfirmedAt ?? creator.pauseRequestedAt;
  const blockedDays = since ? Math.max(0, Math.round((Date.now() - since.getTime()) / (24 * 60 * 60 * 1000))) : 0;

  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      status: "ONBOARDED",
      ballOwner: "CREATOR",
      pausedDays: creator.pausedDays + blockedDays,
      pauseRequestedAt: null,
      pauseRequestedByUserId: null,
      pauseReason: null,
      pauseConfirmedAt: null,
      pauseConfirmedByUserId: null,
    },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_RESUMED_FROM_HOLD",
    entityType: "Creator",
    entityId: creatorId,
    meta: { blockedDays },
  });

  const title = `${creator.name} resumed`;
  const body = `${user.name} took ${creator.name} off hold — back in execution.`;
  await notifyCreatorStatusChange(creator, user.id, title, body, { clientBody: body });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function dropCreator(creatorId: string, reason: string) {
  const user = await requireUser();
  requireCampaignManager(user, "drop a creator");
  if (!reason.trim()) throw new Error("A reason is required to drop a creator.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (creator.status !== "ONBOARDED" && creator.status !== "BLOCKED") {
    throw new Error("Only an onboarded or on-hold creator can be dropped.");
  }

  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      status: "DROPPED",
      ballOwner: "TBM",
      rejectionReason: reason.trim(),
      pauseRequestedAt: null,
      pauseRequestedByUserId: null,
      pauseReason: null,
      pauseConfirmedAt: null,
      pauseConfirmedByUserId: null,
    },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_DROPPED",
    entityType: "Creator",
    entityId: creatorId,
    meta: { reason: reason.trim(), previousStatus: creator.status },
  });

  // Finance is told too (payout may need stopping). The client hears that
  // the creator is out, but not the internal reason.
  const title = `${creator.name} dropped from campaign`;
  const body = `${user.name} dropped ${creator.name}: ${reason.trim()}`;
  await notifyCreatorStatusChange(creator, user.id, title, body, {
    finance: true,
    clientBody: `${creator.name} has been dropped from this campaign. Your TBM team will share next steps.`,
  });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function restoreDroppedCreator(creatorId: string) {
  const user = await requireUser();
  requireCampaignManager(user, "restore a dropped creator");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (creator.status !== "DROPPED") throw new Error("This creator isn't dropped.");

  await prisma.creator.update({
    where: { id: creatorId },
    data: { status: "ONBOARDED", ballOwner: "CREATOR", rejectionReason: null },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_RESTORED",
    entityType: "Creator",
    entityId: creatorId,
  });

  const title = `${creator.name} restored`;
  const body = `${user.name} brought ${creator.name} back into the campaign.`;
  await notifyCreatorStatusChange(creator, user.id, title, body, { finance: true, clientBody: body });

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// POC = the IR Executive who owns every reminder/flag on this creator once
// onboarded. Internal-only; clients never assign this.
// POC assignment is Campaign-Manager-exclusive (same "one role owns this
// field" pattern as canSetCommercials for Quoted Cost). Whoever's newly put
// on or taken off the POC seat gets notified — both on the very first
// assignment and on every later reassignment.
export async function assignCreatorPOC(creatorId: string, userId: string | null) {
  const user = await requireUser();
  if (!canAssignCreatorPOC(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager or IR Manager can assign the POC.");

  const existing = await prisma.creator.findUnique({
    where: { id: creatorId },
    select: { pocUserId: true, name: true, campaignId: true, campaign: { select: { name: true } } },
  });
  if (!existing) throw new Error("Creator not found");
  const oldPocUserId = existing.pocUserId;

  const creator = await prisma.creator.update({ where: { id: creatorId }, data: { pocUserId: userId } });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_POC_ASSIGNED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { pocUserId: userId },
  });

  if (oldPocUserId !== userId) {
    if (userId) {
      await notify({
        userId,
        channel: "INSTANT",
        title: `You're the POC on ${existing.name}`,
        body: `${user.name} made you the POC for ${existing.name} on ${existing.campaign.name}.`,
      });
    }
    if (oldPocUserId && oldPocUserId !== userId) {
      await notify({
        userId: oldPocUserId,
        channel: "INSTANT",
        title: `POC reassigned on ${existing.name}`,
        body: `${user.name} moved the POC for ${existing.name} on ${existing.campaign.name} to someone else.`,
      });
    }
  }

  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Creator phone/email on the Shortlist. Internal team only: a client login
// can never write these, and they are stripped from every client-facing
// payload by serializeCreatorForClient (CLIENT_HIDDEN_FIELDS in rbac.ts).
export async function updateCreatorContact(creatorId: string, data: { phone?: string | null; email?: string | null }) {
  const user = await requireUser();
  if (isClient(user.role)) return { error: "Only the team can edit creator contact details." };
  const creator = await prisma.creator.findUnique({
    where: { id: creatorId },
    select: {
      id: true,
      campaignId: true,
      campaign: { select: { teamMembers: { select: { userId: true } }, clientAccess: { select: { clientId: true } } } },
    },
  });
  if (!creator) return { error: "Creator not found" };
  if (!hasCampaignOverride(user) && !canViewCampaign(user, creator.campaign)) {
    return { error: "You do not have access to this campaign." };
  }

  const patch: { contactPhone?: string | null; contactEmail?: string | null } = {};
  if (data.phone !== undefined) {
    const phone = (data.phone ?? "").trim().slice(0, 40);
    if (phone && !/^[0-9+()\-\s.]{5,40}$/.test(phone)) return { error: "Enter a valid phone number (digits, spaces, + and - only)." };
    patch.contactPhone = phone || null;
  }
  if (data.email !== undefined) {
    const email = (data.email ?? "").trim().slice(0, 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
    patch.contactEmail = email || null;
  }
  if (Object.keys(patch).length === 0) return { ok: true };

  await prisma.creator.update({ where: { id: creatorId }, data: patch });
  // Log which field changed, not the value itself, so the contact details
  // don't spread into the activity feed.
  await logActivity({
    campaignId: creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: "CREATOR_CONTACT_UPDATED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { fields: Object.keys(patch) },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
  return { ok: true };
}

// Go-live deadline is editable post-onboard only with a logged reason —
// the reason lives in the ActivityLog entry, not a dedicated column.
// Per spec Page Permissions, this is Campaign Manager's own distinct grant
// on the Onboarded table ("Edit deadline, SPOC, pause confirm") — not the
// assigned POC's (see isCreatorPOC / canExecute for execution actions).
export async function updateCreatorDeadline(creatorId: string, newDeadline: string, reason: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Only a Campaign Manager can change the go-live deadline.");
  if (!reason.trim()) throw new Error("A reason is required to change the deadline");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const oldDeadline = creator.goLiveDeadline;

  await prisma.creator.update({ where: { id: creatorId }, data: { goLiveDeadline: new Date(newDeadline) } });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CREATOR_DEADLINE_CHANGED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { oldDeadline, newDeadline, reason },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Commercial edit after lock requires a logged reason + dual approval
// (Campaign Manager + Brand Solutions) per brief slide 11.

// A cost field can never be negative — checked at every write path that
// accepts a raw number from a form/input, not just the ones with a UI
// min="0" hint (that's easily bypassed by typing "-" directly).
function negativeCostError(value: number | null | undefined, label: string): string | null {
  if (value !== null && value !== undefined && value < 0) return `${label} can't be negative.`;
  return null;
}


export async function requestCommercialEdit(creatorId: string, newQuotedCost: number, reason: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Not authorized to edit commercials");
  if (!reason.trim()) throw new Error("A reason is required to change a locked quoted cost");
  const negativeError = negativeCostError(newQuotedCost, "Quoted cost");
  if (negativeError) throw new Error(negativeError);

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      pendingQuotedCostEdit: newQuotedCost,
      pendingQuotedCostEditReason: reason.trim(),
      pendingQuotedCostEditRequestedByUserId: user.id,
    } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "COMMERCIAL_EDIT_REQUESTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { newQuotedCost, reason, requestedBy: user.name },
  });
  // Real two-person approval (Step 13): this only ever writes the pending
  // fields. A different, Brand-Solutions user has to call
  // approveCommercialEditRequest below before quotedCost itself changes —
  // the requesting Campaign Manager can no longer apply their own request.
  await notifyCampaignRole(
    creator.campaignId,
    "BRAND_SOLUTIONS",
    `Quote reopen needs approval: ${creator.name}`,
    `${user.name} wants to change ${creator.name}'s quoted cost to ₹${newQuotedCost.toLocaleString("en-IN")}: ${reason.trim()}`
  );
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function approveCommercialEditRequest(creatorId: string) {
  const user = await requireUser();
  if (!canApproveCommercialEdit(user.role) && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions can approve a quoted cost change.");
  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const c = creator as any;
  if (c.pendingQuotedCostEdit === null || c.pendingQuotedCostEdit === undefined) throw new Error("There's no pending quoted cost request on this creator.");
  if (c.pendingQuotedCostEditRequestedByUserId === user.id && !hasCampaignOverride(user)) {
    throw new Error("A different person has to approve this — you can't approve your own request.");
  }

  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      quotedCost: c.pendingQuotedCostEdit,
      pendingQuotedCostEdit: null,
      pendingQuotedCostEditReason: null,
      pendingQuotedCostEditRequestedByUserId: null,
    } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "COMMERCIAL_EDIT_APPROVED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { newQuotedCost: c.pendingQuotedCostEdit },
  });
  if (c.pendingQuotedCostEditRequestedByUserId) {
    await notify({
      userId: c.pendingQuotedCostEditRequestedByUserId,
      channel: "INSTANT",
      title: `Quote approved: ${creator.name}`,
      body: `${user.name} approved the quoted cost change to ₹${Number(c.pendingQuotedCostEdit).toLocaleString("en-IN")} for ${creator.name}.`,
    });
  }
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function rejectCommercialEditRequest(creatorId: string, note: string) {
  const user = await requireUser();
  if (!canApproveCommercialEdit(user.role) && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions can reject a quoted cost change.");
  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const c = creator as any;
  if (c.pendingQuotedCostEdit === null || c.pendingQuotedCostEdit === undefined) throw new Error("There's no pending quoted cost request on this creator.");

  await prisma.creator.update({
    where: { id: creatorId },
    data: { pendingQuotedCostEdit: null, pendingQuotedCostEditReason: null, pendingQuotedCostEditRequestedByUserId: null } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "COMMERCIAL_EDIT_REJECTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { note },
  });
  if (c.pendingQuotedCostEditRequestedByUserId) {
    await notify({
      userId: c.pendingQuotedCostEditRequestedByUserId,
      channel: "INSTANT",
      title: `Quote change rejected: ${creator.name}`,
      body: `${user.name} rejected the quoted cost change for ${creator.name}${note.trim() ? `: ${note.trim()}` : "."}`,
    });
  }
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Same dual-approval pattern as requestCommercialEdit, but for the FINAL
// closed cost once a creator is onboarded and commercials are locked — this
// is the client-facing number shown on the Onboarding page.
export async function requestFinalCostEdit(creatorId: string, newFinalQuotedCost: number, reason: string) {
  const user = await requireUser();
  if (!canSetCommercials(user.role) && !hasCampaignOverride(user)) throw new Error("Not authorized to edit commercials");
  if (!reason.trim()) throw new Error("A reason is required to change a locked final cost");
  const negativeError = negativeCostError(newFinalQuotedCost, "Final quoted cost");
  if (negativeError) throw new Error(negativeError);

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      pendingFinalCostEdit: newFinalQuotedCost,
      pendingFinalCostEditReason: reason.trim(),
      pendingFinalCostEditRequestedByUserId: user.id,
    } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "FINAL_COST_EDIT_REQUESTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { newFinalQuotedCost, reason, requestedBy: user.name },
  });
  // Real two-person approval (Step 13) — see requestCommercialEdit above for
  // the full rationale. Applies identically to the locked final cost.
  await notifyCampaignRole(
    creator.campaignId,
    "BRAND_SOLUTIONS",
    `Locked cost reopen needs approval: ${creator.name}`,
    `${user.name} wants to change ${creator.name}'s final quoted cost to ₹${newFinalQuotedCost.toLocaleString("en-IN")}: ${reason.trim()}`
  );
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function approveFinalCostEditRequest(creatorId: string) {
  const user = await requireUser();
  // AI-team logins (e.g. Jiya) can also clear a pending final cost change.
  if (!canApproveCommercialEdit(user.role) && !isAiLogin(user) && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions or the AI team can approve a final cost change.");
  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const c = creator as any;
  if (c.pendingFinalCostEdit === null || c.pendingFinalCostEdit === undefined) throw new Error("There's no pending final cost request on this creator.");
  if (c.pendingFinalCostEditRequestedByUserId === user.id && !hasCampaignOverride(user)) {
    throw new Error("A different person has to approve this — you can't approve your own request.");
  }

  await prisma.creator.update({
    where: { id: creatorId },
    data: {
      finalQuotedCost: c.pendingFinalCostEdit,
      pendingFinalCostEdit: null,
      pendingFinalCostEditReason: null,
      pendingFinalCostEditRequestedByUserId: null,
    } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "FINAL_COST_EDIT_APPROVED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { newFinalQuotedCost: c.pendingFinalCostEdit },
  });
  if (c.pendingFinalCostEditRequestedByUserId) {
    await notify({
      userId: c.pendingFinalCostEditRequestedByUserId,
      channel: "INSTANT",
      title: `Final cost approved: ${creator.name}`,
      body: `${user.name} approved the final cost change to ₹${Number(c.pendingFinalCostEdit).toLocaleString("en-IN")} for ${creator.name}.`,
    });
  }
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function rejectFinalCostEditRequest(creatorId: string, note: string) {
  const user = await requireUser();
  // AI-team logins (e.g. Jiya) can also clear a pending final cost change.
  if (!canApproveCommercialEdit(user.role) && !isAiLogin(user) && !hasCampaignOverride(user)) throw new Error("Only Brand Solutions or the AI team can reject a final cost change.");
  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  const c = creator as any;
  if (c.pendingFinalCostEdit === null || c.pendingFinalCostEdit === undefined) throw new Error("There's no pending final cost request on this creator.");

  await prisma.creator.update({
    where: { id: creatorId },
    data: { pendingFinalCostEdit: null, pendingFinalCostEditReason: null, pendingFinalCostEditRequestedByUserId: null } as any,
  });
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "FINAL_COST_EDIT_REJECTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { note },
  });
  if (c.pendingFinalCostEditRequestedByUserId) {
    await notify({
      userId: c.pendingFinalCostEditRequestedByUserId,
      channel: "INSTANT",
      title: `Final cost change rejected: ${creator.name}`,
      body: `${user.name} rejected the final cost change for ${creator.name}${note.trim() ? `: ${note.trim()}` : "."}`,
    });
  }
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// ---------- Deliverables / Product / Script / Content / Go-live ----------

export async function addDeliverable(creatorId: string, formData: FormData) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot add deliverables");

  const platform = String(formData.get("platform") ?? "YOUTUBE_LONG");
  const title = String(formData.get("title") ?? "").trim() || null;

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } });
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can add deliverables.");
  }
  const deliverable = await prisma.deliverable.create({ data: { creatorId, platform, title: title ?? undefined } });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "DELIVERABLE_ADDED",
    entityType: "Deliverable",
    entityId: deliverable.id,
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function updateDeliverableTitle(deliverableId: string, title: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot edit deliverables");

  const owner = await prisma.deliverable.findUnique({ where: { id: deliverableId }, select: { creator: { select: { pocUserId: true } } } });
  if (!owner) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, owner.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can edit deliverables.");
  }

  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: { title: title.trim() || null },
    include: { creator: true },
  });
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

export async function deleteDeliverable(deliverableId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot delete deliverables");

  const deliverable = await prisma.deliverable.findUniqueOrThrow({ where: { id: deliverableId }, include: { creator: true } });
  if (!isCreatorPOC(user.id, deliverable.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can delete deliverables.");
  }
  await prisma.deliverable.delete({ where: { id: deliverableId } });

  await logActivity({
    campaignId: deliverable.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "DELIVERABLE_DELETED",
    entityType: "Deliverable",
    entityId: deliverableId,
    meta: { platform: deliverable.platform, title: deliverable.title },
  });
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

export async function updateProductStatus(deliverableId: string, productStatus: string, productEta?: string) {
  const user = await requireUser();
  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: { productStatus, productEta: productEta ? new Date(productEta) : undefined },
    include: { creator: true },
  });
  await logActivity({
    campaignId: deliverable.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "PRODUCT_STATUS_UPDATED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { productStatus },
  });
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

// Product Status/Date of Delivery are a creator-level concept (one physical
// product being shipped to one creator), not a per-deliverable one — a
// creator pitched on both a YT Dedicated and YT Shorts video still only has
// ONE product order. Applies the same value to every deliverable under this
// creator (still stored per-Deliverable row under the hood — no schema
// change — just always kept in sync) so the UI can show a single dropdown
// instead of one repeated per deliverable.
// Per spec Step 17: the panel's most important automation — ball owner
// moves automatically off whatever status just got selected, not computed
// on render. Still shipping/logistics -> TBM chasing it; delivered/installed
// -> the ball's with the Creator to actually shoot. "Product not delivered"
// itself is handled by the separate two-person pause flow (triggerPause),
// not a status value here, so it isn't in this map.
function ballOwnerForProductStatus(status: string): string | null {
  if (status === "ORDERED" || status === "IN_TRANSIT" || status === "INSTALLATION_PENDING") return "TBM";
  if (status === "DELIVERED" || status === "INSTALLED") return "CREATOR";
  return null;
}

export async function updateCreatorProductStatus(creatorId: string, productStatus: string, productEta?: string) {
  const user = await requireUser();
  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, select: { campaignId: true, pocUserId: true } });
  if (!creator) throw new Error("Creator not found");
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can update execution status.");
  }

  await prisma.deliverable.updateMany({
    where: { creatorId },
    data: { productStatus, ...(productEta ? { productEta: new Date(productEta) } : {}) },
  });
  const productBallOwner = ballOwnerForProductStatus(productStatus);
  if (productBallOwner) {
    await prisma.creator.update({ where: { id: creatorId }, data: { ballOwner: productBallOwner } });
  }
  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "PRODUCT_STATUS_UPDATED",
    entityType: "Creator",
    entityId: creatorId,
    meta: { productStatus },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Per spec Step 17 mapping: "Script sent for approval" -> Client;
// "Concept development" -> TBM (explicit in the spec); everything else is a
// reasonable extrapolation of the same pattern for this dropdown's fuller
// set of stages (Concept approval/Feedback/Revised/Approved don't have
// literal spec names, so they follow the same "whoever needs to act next
// holds the ball" logic the named ones establish).
function ballOwnerForScriptStatus(status: string): string | null {
  if (status === "CONCEPT_DEVELOPMENT") return "TBM";
  if (status === "CONCEPT_APPROVAL" || status === "SENT_FOR_APPROVAL") return "CLIENT";
  if (status === "CONCEPT_APPROVED" || status === "FEEDBACK") return "CREATOR";
  if (status === "REVISED") return "CLIENT";
  if (status === "APPROVED") return "TBM";
  return null;
}

export async function updateScriptStatus(deliverableId: string, scriptStatus: string, scriptDocUrl?: string) {
  const user = await requireUser();
  if (scriptDocUrl && !isValidUrl(scriptDocUrl)) throw new Error("Script link must be a valid URL.");
  const owner = await prisma.deliverable.findUnique({ where: { id: deliverableId }, select: { creator: { select: { pocUserId: true } } } });
  if (!owner) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, owner.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can update script status.");
  }
  const isApproving = scriptStatus === "APPROVED";
  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      scriptStatus,
      scriptDocUrl: scriptDocUrl || undefined,
      // Freeze a timestamped snapshot on approval — the live doc keeps
      // moving, the snapshot is the binding reference (brief slide 12).
      ...(isApproving
        ? { scriptApprovedSnapshotUrl: scriptDocUrl ?? undefined, scriptApprovedAt: new Date() }
        : {}),
    },
    include: { creator: true },
  });
  await recordDeliverableVersion({ deliverableId, kind: "SCRIPT", url: deliverable.scriptDocUrl, statusAtTime: scriptStatus, actorUserId: user.id, actorName: user.name });
  const scriptBallOwner = ballOwnerForScriptStatus(scriptStatus);
  if (scriptBallOwner) {
    await prisma.creator.update({ where: { id: deliverable.creatorId }, data: { ballOwner: scriptBallOwner } });
  }
  await logActivity({
    campaignId: deliverable.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: isApproving ? "SCRIPT_APPROVED" : "SCRIPT_STATUS_UPDATED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { scriptStatus },
  });
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

// Target date for script sign-off — creator level, same reasoning as
// updateCreatorProductStatus above (one date per creator, applied to every
// deliverable underneath, not one per deliverable). Kept as its own setter
// (not bundled into updateScriptStatus) so editing it never re-triggers the
// "just approved" side effects (scriptApprovedAt/snapshot) on a deliverable
// whose script was already approved earlier.
export async function updateScriptApprovalDeadline(creatorId: string, deadline: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot set this deadline");

  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, select: { campaignId: true, pocUserId: true } });
  if (!creator) throw new Error("Creator not found");
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can set this deadline.");
  }

  await prisma.deliverable.updateMany({
    where: { creatorId },
    data: { scriptApprovalDeadline: deadline ? new Date(deadline) : null },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Target date for the video draft — creator level, same reasoning as
// updateScriptApprovalDeadline above (updateContentStatus re-approving/
// re-stamping is a side effect editing a date shouldn't trigger).
export async function updateVideoDraftDeadline(creatorId: string, deadline: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot set this deadline");

  const creator = await prisma.creator.findUnique({ where: { id: creatorId }, select: { campaignId: true, pocUserId: true } });
  if (!creator) throw new Error("Creator not found");
  if (!isCreatorPOC(user.id, creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can set this deadline.");
  }

  await prisma.deliverable.updateMany({
    where: { creatorId },
    data: { videoDraftDeadline: deadline ? new Date(deadline) : null },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

// Per spec Step 17 mapping: "In shoot" -> Creator; "Sent for approval" (the
// spec's "Video sent for approval") -> Client; "Internal quality check" ->
// TBM — all three explicit in the spec. Changes Requested/Approved follow
// the same "whoever acts next" logic (creator redoes it on a change
// request; TBM's turn to add the live link once approved).
function ballOwnerForContentStatus(status: string): string | null {
  if (status === "IN_SHOOT") return "CREATOR";
  if (status === "INTERNAL_APPROVAL") return "TBM";
  if (status === "EXTERNAL_APPROVAL") return "CLIENT";
  if (status === "CHANGES_REQUESTED") return "CREATOR";
  if (status === "APPROVED") return "TBM";
  return null;
}

export async function updateContentStatus(deliverableId: string, contentStatus: string) {
  const user = await requireUser();
  const owner = (await prisma.deliverable.findUnique({ where: { id: deliverableId }, select: { creator: { select: { pocUserId: true } }, ...({ videoSubmittedAt: true } as any) } })) as any;
  if (!owner) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, owner.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can update content status.");
  }
  const isApproving = contentStatus === "APPROVED";
  // First time the video reaches a review stage counts as "video submitted"
  // (turnaround-time milestone); never overwritten once set.
  const isFirstVideoSubmission =
    !owner.videoSubmittedAt && (contentStatus === "INTERNAL_APPROVAL" || contentStatus === "EXTERNAL_APPROVAL");
  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      contentStatus,
      status: isApproving ? "CONTENT_APPROVED" : "PLANNED",
      ...(isApproving ? { contentApprovedAt: new Date() } : {}),
      ...(isFirstVideoSubmission ? { videoSubmittedAt: new Date() } : {}),
    } as any,
    include: { creator: { include: { campaign: true } } },
  });

  // Client is notified only at external approval (brief slide 13).
  if (contentStatus === "EXTERNAL_APPROVAL") {
    const clientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId: deliverable.creator.campaignId } });
    if (clientAccess) {
      await notify({
        clientId: clientAccess.clientId,
        channel: "INSTANT",
        title: `Content ready for your review`,
        body: `${deliverable.creator.name}'s content on ${deliverable.creator.campaign.name} is ready for your approval.`,
      });
    }
  }

  const contentBallOwner = ballOwnerForContentStatus(contentStatus);
  if (contentBallOwner) {
    await prisma.creator.update({ where: { id: deliverable.creatorId }, data: { ballOwner: contentBallOwner } });
  }

  await logActivity({
    campaignId: deliverable.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: isApproving ? "CONTENT_APPROVED" : "CONTENT_STATUS_UPDATED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { contentStatus },
  });
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

// Page Permissions matrix: the client is supposed to be the one who
// approves (or kicks back) a script/video once it's their turn — but
// updateScriptStatus/updateContentStatus above gate on isCreatorPOC, which
// only ever matches a User.id (an internal team member). A Client account
// can never be a creator's pocUserId, so clients had no way to act at all;
// the UI just showed them a read-only badge. These two actions are the
// client-side equivalent: gated on campaign access (CampaignClientAccess)
// instead of POC assignment, and only usable while the ball is actually on
// the client (the exact statuses ballOwnerForScriptStatus/
// ballOwnerForContentStatus already mark CLIENT) so a client can't jump the
// queue and "approve" something still with TBM or the creator.
const CLIENT_SCRIPT_WAITING_STATUSES = new Set(["CONCEPT_APPROVAL", "SENT_FOR_APPROVAL"]);
const CLIENT_CONTENT_WAITING_STATUSES = new Set(["EXTERNAL_APPROVAL"]);

async function assertClientCampaignAccess(user: { id: string; role: Role }, campaignId: string) {
  if (hasCampaignOverride(user)) return;
  const access = await prisma.campaignClientAccess.findFirst({ where: { campaignId, clientId: user.id } });
  if (!access) throw new Error("You do not have access to this campaign.");
}

// Script Notes / Video Notes columns on the onboarding sheet: notes the
// internal team writes FOR the client (shown read-only on the client's view).
// Stored as audit-trail entries (latest CLIENT_SCRIPT_NOTE_UPDATED /
// CLIENT_VIDEO_NOTE_UPDATED per creator wins) rather than new columns, so
// they need no database migration.
export async function setCreatorClientNote(creatorId: string, kind: "SCRIPT" | "VIDEO", note: string | null) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Only the team can write notes for the client.");
  if (kind !== "SCRIPT" && kind !== "VIDEO") throw new Error("Unknown note type.");
  const creator = await prisma.creator.findUnique({
    where: { id: creatorId },
    select: {
      id: true,
      campaignId: true,
      campaign: { select: { teamMembers: { select: { userId: true } }, clientAccess: { select: { clientId: true } } } },
    },
  });
  if (!creator) throw new Error("Creator not found");
  if (!hasCampaignOverride(user) && !canViewCampaign(user, creator.campaign)) {
    throw new Error("You do not have access to this campaign.");
  }
  const text = (note ?? "").trim().slice(0, 2000);
  await logActivity({
    campaignId: creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: kind === "SCRIPT" ? "CLIENT_SCRIPT_NOTE_UPDATED" : "CLIENT_VIDEO_NOTE_UPDATED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { note: text || null },
  });
  revalidatePath(`/campaigns/${creator.campaignId}`);
}

export async function clientRespondToScript(deliverableId: string, decision: "APPROVE" | "CHANGES_REQUESTED", feedback?: string) {
  const user = await requireUser();
  if (!isClient(user.role) && !hasCampaignOverride(user)) throw new Error("Only a client login can respond to a script here.");

  const owner = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { scriptStatus: true, creatorId: true, creator: { select: { campaignId: true, name: true, pocUserId: true } } },
  });
  if (!owner) throw new Error("Deliverable not found");
  await assertClientCampaignAccess(user, owner.creator.campaignId);

  const current = owner.scriptStatus;
  if (!current || !CLIENT_SCRIPT_WAITING_STATUSES.has(current)) {
    throw new Error("This script isn't currently waiting on your review.");
  }

  const isApproving = decision === "APPROVE";
  // Concept approval and final script approval share the same client-facing
  // "waiting on you" state but resolve to different next statuses on
  // approval — CONCEPT_APPROVAL moves to CONCEPT_APPROVED (creator still
  // has to write the full script), SENT_FOR_APPROVAL moves straight to
  // APPROVED (script is locked). A rejection from either always lands on
  // FEEDBACK, same as the internal dropdown's "Feedback marked" option.
  const nextStatus = isApproving ? (current === "CONCEPT_APPROVAL" ? "CONCEPT_APPROVED" : "APPROVED") : "FEEDBACK";

  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      scriptStatus: nextStatus,
      ...(nextStatus === "APPROVED" ? { scriptApprovedAt: new Date() } : {}),
    },
    include: { creator: true },
  });

  const scriptBallOwner = ballOwnerForScriptStatus(nextStatus);
  if (scriptBallOwner) {
    await prisma.creator.update({ where: { id: deliverable.creatorId }, data: { ballOwner: scriptBallOwner } });
  }

  await logActivity({
    campaignId: deliverable.creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: isApproving ? "SCRIPT_APPROVED" : "SCRIPT_CHANGES_REQUESTED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { scriptStatus: nextStatus, feedback: feedback ?? null },
  });

  if (owner.creator.pocUserId) {
    await notify({
      userId: owner.creator.pocUserId,
      channel: "INSTANT",
      title: isApproving ? `Script approved by client` : `Client requested script changes`,
      body: isApproving
        ? `The client approved ${owner.creator.name}'s script.`
        : `The client requested changes on ${owner.creator.name}'s script${feedback ? `: "${feedback}"` : "."}`,
    });
  }

  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

export async function clientRespondToContent(deliverableId: string, decision: "APPROVE" | "CHANGES_REQUESTED", feedback?: string) {
  const user = await requireUser();
  if (!isClient(user.role) && !hasCampaignOverride(user)) throw new Error("Only a client login can respond to content here.");

  const owner = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { contentStatus: true, creatorId: true, creator: { select: { campaignId: true, name: true, pocUserId: true } } },
  });
  if (!owner) throw new Error("Deliverable not found");
  await assertClientCampaignAccess(user, owner.creator.campaignId);

  const current = owner.contentStatus;
  if (!current || !CLIENT_CONTENT_WAITING_STATUSES.has(current)) {
    throw new Error("This content isn't currently waiting on your review.");
  }

  const isApproving = decision === "APPROVE";
  const nextStatus = isApproving ? "APPROVED" : "CHANGES_REQUESTED";

  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      contentStatus: nextStatus,
      status: isApproving ? "CONTENT_APPROVED" : "PLANNED",
      ...(isApproving ? { contentApprovedAt: new Date() } : {}),
    },
    include: { creator: true },
  });

  const contentBallOwner = ballOwnerForContentStatus(nextStatus);
  if (contentBallOwner) {
    await prisma.creator.update({ where: { id: deliverable.creatorId }, data: { ballOwner: contentBallOwner } });
  }

  await logActivity({
    campaignId: deliverable.creator.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: isApproving ? "CONTENT_APPROVED" : "CONTENT_CHANGES_REQUESTED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { contentStatus: nextStatus, feedback: feedback ?? null },
  });

  if (owner.creator.pocUserId) {
    await notify({
      userId: owner.creator.pocUserId,
      channel: "INSTANT",
      title: isApproving ? `Content approved by client` : `Client requested content changes`,
      body: isApproving
        ? `The client approved ${owner.creator.name}'s content.`
        : `The client requested changes on ${owner.creator.name}'s content${feedback ? `: "${feedback}"` : "."}`,
    });
  }

  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

export async function addLiveLink(deliverableId: string, liveLink: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot add live links");
  if (!isValidUrl(liveLink)) throw new Error("Live link must be a valid URL.");

  const owner = await prisma.deliverable.findUnique({ where: { id: deliverableId }, select: { creator: { select: { pocUserId: true } } } });
  if (!owner) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, owner.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can add live links.");
  }

  // Live Date should reflect when the video actually went live on YouTube
  // (its own upload timestamp), not whenever someone happened to paste the
  // link into the panel — those can be days apart if the link is added
  // late. Falls back to "now" for anything that isn't a YouTube URL
  // (Instagram has no equivalent public API for this) or if the lookup
  // fails for any reason (quota, video not found, API not configured).
  const videoId = parseYoutubeVideoId(liveLink);
  const publishedAt = videoId ? await fetchYoutubeVideoPublishedAt(videoId) : null;
  const liveDate = publishedAt ?? new Date();

  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    // A video going live was necessarily submitted; stamp the submission
    // time if no review link ever did (never overwrites an earlier one).
    data: { liveLink, liveDate, status: "LIVE", ...(((await prisma.deliverable.findUnique({ where: { id: deliverableId }, select: { id: true, ...( { videoSubmittedAt: true } as any) } })) as any)?.videoSubmittedAt ? {} : { videoSubmittedAt: new Date() }) } as any,
    include: { creator: true },
  });
  await recordDeliverableVersion({ deliverableId, kind: "LIVE", url: liveLink, statusAtTime: "LIVE", actorUserId: user.id, actorName: user.name });

  // Adding a live link is the trigger for automated tracking (brief slide 14).
  // Wire the real fetch in src/lib/tracking.ts (see README) and call it here
  // or from a scheduled job keyed off deliverables with status LIVE.

  // Ball owner: In Execution -> Live is a Closed state (spec State Machine)
  // once every one of this creator's deliverables is live — not just this one.
  const siblingDeliverables = await prisma.deliverable.findMany({ where: { creatorId: deliverable.creatorId } });
  const allLive = siblingDeliverables.every((d) => d.status === "LIVE");
  if (allLive) {
    await prisma.creator.update({ where: { id: deliverable.creatorId }, data: { ballOwner: "CLOSED" } });
  }

  await logActivity({
    campaignId: deliverable.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "LIVE_LINK_ADDED",
    entityType: "Deliverable",
    entityId: deliverable.id,
    meta: { liveLink },
  });

  // Per spec Step 22: Campaign Manager, Brand Solutions and the client all
  // need to know the moment a deliverable goes live.
  const liveTitle = `${deliverable.creator.name} is live`;
  const liveBody = `${user.name} marked a deliverable live for ${deliverable.creator.name}: ${liveLink}`;
  await notifyCampaignRole(deliverable.creator.campaignId, "CAMPAIGN_MANAGER", liveTitle, liveBody);
  await notifyCampaignRole(deliverable.creator.campaignId, "BRAND_SOLUTIONS", liveTitle, liveBody);
  const liveClientAccess = await prisma.campaignClientAccess.findFirst({ where: { campaignId: deliverable.creator.campaignId } });
  if (liveClientAccess) {
    await notify({ clientId: liveClientAccess.clientId, channel: "INSTANT", title: liveTitle, body: liveBody });
  }

  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

// Undo of addLiveLink above — clears the link and everything that came
// with it (liveDate, and the tracked metrics, since they belonged to a link
// that no longer exists), and moves the deliverable's stage back one step
// to CONTENT_APPROVED rather than leaving it stuck on LIVE with nothing
// live. If removing this was the deliverable that had flipped the
// creator's ball to CLOSED (every deliverable live), that's no longer
// true, so ball owner reverts to TBM.
export async function removeLiveLink(deliverableId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot remove live links");

  const existing = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { liveLink: true, creatorId: true, creator: { select: { campaignId: true, ballOwner: true, pocUserId: true } } },
  });
  if (!existing) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, existing.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can remove live links.");
  }
  if (!existing.liveLink) return;

  await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      liveLink: null,
      liveDate: null,
      views: null,
      likes: null,
      comments: null,
      shares: null,
      lastTrackedAt: null,
      status: "CONTENT_APPROVED",
    },
  });

  if (existing.creator.ballOwner === "CLOSED") {
    await prisma.creator.update({ where: { id: existing.creatorId }, data: { ballOwner: "TBM" } });
  }

  await logActivity({
    campaignId: existing.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "LIVE_LINK_REMOVED",
    entityType: "Deliverable",
    entityId: deliverableId,
    meta: {},
  });
  revalidatePath(`/campaigns/${existing.creator.campaignId}`);
}

// Same undo pattern as removeLiveLink above, for the Script Link field —
// clears scriptDocUrl only. Deliberately leaves scriptStatus and the frozen
// scriptApprovedSnapshotUrl/scriptApprovedAt alone: removing a mistakenly
// pasted link shouldn't also erase an already-recorded approval snapshot.
export async function removeScriptLink(deliverableId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot remove script links");

  const existing = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { scriptDocUrl: true, creator: { select: { campaignId: true, pocUserId: true } } },
  });
  if (!existing) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, existing.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can remove script links.");
  }
  if (!existing.scriptDocUrl) return;

  await prisma.deliverable.update({ where: { id: deliverableId }, data: { scriptDocUrl: null } });

  await logActivity({
    campaignId: existing.creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "SCRIPT_LINK_REMOVED",
    entityType: "Deliverable",
    entityId: deliverableId,
    meta: {},
  });
  revalidatePath(`/campaigns/${existing.creator.campaignId}`);
}

// Draft/review video link — shown on the Onboarding table's Video Link
// column while contentStatus is anything before APPROVED. Deliberately its
// own field and its own action, never touching liveLink/status: pasting a
// review link here must never make the deliverable count as Live in
// reporting, only addLiveLink (called once the video is Approved) does
// that. Same POC gate as every other execution-side setter.
export async function updateReviewLink(deliverableId: string, reviewLink: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot set review links");
  if (reviewLink && !isValidUrl(reviewLink)) throw new Error("Review link must be a valid URL.");

  const existing = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { creator: { select: { campaignId: true, pocUserId: true } }, ...( { reviewLink: true, videoSubmittedAt: true } as any) },
  }) as any;
  if (!existing) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, existing.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can set review links.");
  }

  // videoSubmittedAt stamps once, the first time a real link is saved here
  // (empty -> non-empty), and is never touched again on later edits — the
  // "video submission" turnaround-time milestone.
  const isFirstSubmission = !existing.reviewLink && !!reviewLink && !existing.videoSubmittedAt;

  await prisma.deliverable.update({
    where: { id: deliverableId },
    data: {
      reviewLink: reviewLink || null,
      ...(isFirstSubmission ? { videoSubmittedAt: new Date() } : {}),
    } as any,
  });
  await recordDeliverableVersion({ deliverableId, kind: "VIDEO", url: reviewLink || null, actorUserId: user.id, actorName: user.name });
  revalidatePath(`/campaigns/${existing.creator.campaignId}`);
}

export async function removeReviewLink(deliverableId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot remove review links");

  const existing = await prisma.deliverable.findUnique({
    where: { id: deliverableId },
    select: { creator: { select: { campaignId: true, pocUserId: true } } },
  });
  if (!existing) throw new Error("Deliverable not found");
  if (!isCreatorPOC(user.id, existing.creator) && !hasCampaignOverride(user)) {
    throw new Error("Only this creator's assigned POC can remove review links.");
  }

  await prisma.deliverable.update({ where: { id: deliverableId }, data: { reviewLink: null } as any });
  revalidatePath(`/campaigns/${existing.creator.campaignId}`);
}

// Manual metric refresh stub — production build should call this from a
// scheduled job per deliverable with status LIVE (see src/lib/tracking.ts).
export async function refreshDeliverableMetrics(
  deliverableId: string,
  metrics: { views: number; likes: number; comments: number; shares?: number }
) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot edit tracking metrics");

  const engagementRate =
    metrics.views > 0 ? ((metrics.likes + metrics.comments + (metrics.shares ?? 0)) / metrics.views) * 100 : null;

  const deliverable = await prisma.deliverable.update({
    where: { id: deliverableId },
    data: { ...metrics, engagementRate: engagementRate ?? undefined, lastTrackedAt: new Date(), status: "TRACKING" },
    include: { creator: true },
  });
  await recordViewSnapshot(deliverableId, metrics, "MANUAL");
  revalidatePath(`/campaigns/${deliverable.creator.campaignId}`);
}

// "Refresh stats" button on the Campaign Report: refreshes this campaign's
// live YouTube deliverables right now (same routine the n8n schedule runs,
// scoped to one campaign) and returns once the numbers are saved, so the
// page can show them immediately. Internal roles only.
export async function triggerCampaignStatsRefresh(campaignId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot refresh stats");
  const result = await refreshLiveYoutubeDeliverableMetrics(campaignId);
  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath(`/campaigns/${campaignId}/report`);
  return { ok: true as const, totalTracked: result.totalTracked, updated: result.updated, failed: result.failed };
}

// Daily automated version of refreshDeliverableMetrics above, scoped to
// YouTube only — the official Data API can look up any public video's
// views/likes/comments with no per-creator auth, unlike Instagram (see
// src/lib/tracking.ts for why that side stays manual). Meant to be hit once
// a day by a scheduler (Vercel Cron, n8n's Schedule Trigger + HTTP Request,
// cron-job.org — see /api/cron/refresh-youtube-metrics), so the Campaign
// Report's views/ER% actually move day to day instead of sitting frozen at
// whatever was last typed in.
export async function refreshLiveYoutubeDeliverableMetrics(campaignId?: string) {
  const deliverables = await prisma.deliverable.findMany({
    where: {
      liveLink: { not: null },
      platform: { in: ["YOUTUBE_LONG", "YOUTUBE_SHORTS"] },
      ...(campaignId ? { creator: { campaignId } } : {}),
    },
    include: { creator: { select: { campaignId: true } } },
  });

  const targets = deliverables
    .map((d) => ({ deliverable: d, videoId: d.liveLink ? parseYoutubeVideoId(d.liveLink) : null }))
    .filter((t): t is { deliverable: (typeof deliverables)[number]; videoId: string } => Boolean(t.videoId));

  const campaignIdsToRevalidate = new Set<string>();
  let updated = 0;
  const failedDetails: { deliverableId: string; error: string }[] = [];

  // ponytail: no time-based cutoff on how long a deliverable keeps getting
  // polled — a videos.list call costs 1 quota unit per up-to-50 ids either
  // way, so tracking a long-closed campaign's videos forever is cheap, not
  // wrong. Add a "stop after N days past liveDate" filter here if quota
  // ever actually becomes tight.
  for (let i = 0; i < targets.length; i += 50) {
    const chunk = targets.slice(i, i + 50);
    try {
      const statsByVideoId = await fetchYoutubeVideoStatsBatch(chunk.map((t) => t.videoId));
      for (const { deliverable, videoId } of chunk) {
        const stats = statsByVideoId.get(videoId);
        if (!stats) continue; // video deleted/private since last check — leave last-known numbers in place
        const engagementRate = stats.views > 0 ? ((stats.likes + stats.comments) / stats.views) * 100 : null;
        await prisma.deliverable.update({
          where: { id: deliverable.id },
          data: { views: stats.views, likes: stats.likes, comments: stats.comments, engagementRate: engagementRate ?? undefined, lastTrackedAt: new Date(), status: "TRACKING" },
        });
        await recordViewSnapshot(deliverable.id, stats, "YOUTUBE_API");
        updated += 1;
        campaignIdsToRevalidate.add(deliverable.creator.campaignId);
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : "Unknown error";
      for (const { deliverable } of chunk) failedDetails.push({ deliverableId: deliverable.id, error });
    }
  }

  for (const campaignId of campaignIdsToRevalidate) revalidatePath(`/campaigns/${campaignId}`);

  return {
    ok: true as const,
    totalTracked: targets.length,
    updated,
    failed: failedDetails.length,
    failedDetails: failedDetails.length > 0 ? failedDetails : undefined,
  };
}

// ---------- Communications ----------

export async function addRemark(
  campaignId: string,
  body: string,
  opts?: { creatorId?: string; visibility?: "INTERNAL" | "CLIENT"; mentionUserIds?: string[] }
) {
  const user = await requireUser();
  // Same ownership check as clientRespondToScript/raiseEscalation — a
  // client posting into the communications thread should only ever be able
  // to reach a campaign they actually have clientAccess to.
  if (isClient(user.role)) await assertClientCampaignAccess(user, campaignId);
  const visibility = isClient(user.role) ? "CLIENT" : opts?.visibility ?? "INTERNAL";

  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, select: { name: true } });

  await prisma.remark.create({
    data: {
      campaignId,
      creatorId: opts?.creatorId,
      ...authorFields(user),
      authorRoleSnapshot: user.role,
      body,
      visibility,
    },
  });

  // @-mentions — instant "you were tagged" notification for whoever was
  // picked from the tag-picker while writing the remark (never yourself).
  // The picker's options can include both TBM staff and client contacts
  // (see the mentionable list built in communications/[id]/page.tsx), so
  // each tagged id has to be checked against both tables to notify the
  // right one.
  const mentionIds = Array.from(new Set(opts?.mentionUserIds ?? [])).filter((id) => id !== user.id);
  for (const mentionedId of mentionIds) {
    const notifyTitle = `${user.name} tagged you in ${campaign?.name ?? "a campaign"}`;
    const notifyBody = body.length > 140 ? `${body.slice(0, 140)}…` : body;
    const mentionedUser = await prisma.user.findUnique({ where: { id: mentionedId }, select: { id: true } });
    if (mentionedUser) {
      await notify({ userId: mentionedUser.id, channel: "INSTANT", title: notifyTitle, body: notifyBody });
    } else {
      const mentionedClient = await prisma.client.findUnique({ where: { id: mentionedId }, select: { id: true } });
      if (mentionedClient) {
        await notify({ clientId: mentionedClient.id, channel: "INSTANT", title: notifyTitle, body: notifyBody });
      }
    }
  }

  await logActivity({
    campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: "REMARK_ADDED",
    entityType: "Remark",
    entityId: campaignId,
  });

  revalidatePath(`/campaigns/${campaignId}`);
  revalidatePath("/communications");
}

// ---------- Notifications ----------

export async function getMyNotifications() {
  const user = await requireUser();
  return prisma.notification.findMany({
    where: isClient(user.role) ? { clientId: user.id } : { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
}

export async function markNotificationRead(notificationId: string) {
  const user = await requireUser();
  await prisma.notification.updateMany({
    where: { id: notificationId, ...(isClient(user.role) ? { clientId: user.id } : { userId: user.id }) },
    data: { read: true },
  });
  revalidatePath("/");
}

export async function markAllNotificationsRead() {
  const user = await requireUser();
  await prisma.notification.updateMany({
    where: { read: false, ...(isClient(user.role) ? { clientId: user.id } : { userId: user.id }) },
    data: { read: true },
  });
  revalidatePath("/");
}

// ---------- Creator Intelligence / Scouting ----------
// Discovery source is intentionally abstracted: src/lib/scouting.ts documents
// how to wire an official API or approved data provider. Nothing here scrapes
// or automates against a platform's terms.

export async function addScoutedCreator(formData: FormData) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot use the scouting queue");

  const name = String(formData.get("name") ?? "").trim();
  const handle = String(formData.get("handle") ?? "").trim();
  const platform = String(formData.get("platform") ?? "INSTAGRAM_REEL");
  const followers = Number(formData.get("followers") ?? 0) || null;
  const avgViews = Number(formData.get("avgViews") ?? 0) || null;
  const manualNiche = String(formData.get("niche") ?? "").trim() || null;
  if (!name || !handle) throw new Error("Name and handle required");
  if (followers === null || followers < MIN_SCOUTING_FOLLOWERS) {
    throw new Error(`Followers/subscribers must be at least ${MIN_SCOUTING_FOLLOWERS} to add a creator to the scouting queue.`);
  }

  // Duplicate check now backed by a real unique constraint on
  // handleLower (see schema.prisma) instead of loading every row into JS
  // and scanning — this findUnique is just for a friendly error message
  // naming the existing creator; the constraint itself (caught below) is
  // what actually guarantees no duplicate ever gets in, even under a race.
  const handleLower = handle.toLowerCase();
  const existing = await prisma.scoutedCreator.findUnique({ where: { handleLower }, select: { name: true } });
  if (existing) {
    throw new Error(`${existing.name} (${handle}) is already in the scouting queue.`);
  }

  // For YouTube creators, niche is auto-detected from the channel's own
  // YouTube-assigned topics (topicDetails.topicCategories) instead of
  // relying on manual entry — this runs silently in the background and
  // never blocks creator creation if the lookup fails or isn't configured.
  let niche = manualNiche;
  let instagramHandle: string | null = null;
  if (platform === "YOUTUBE_LONG" || platform === "YOUTUBE_SHORTS") {
    try {
      const detected = await fetchYoutubeChannelNiche(handle);
      if (detected) niche = detected;
    } catch {
      // Swallow — auto-detection is best-effort, falls back to manual/null.
    }
    try {
      instagramHandle = await fetchYoutubeChannelInstagramHandle(handle);
    } catch {
      // Swallow — same as above, this is a bonus find, not a requirement.
    }
  }

  const engagementRate = followers && avgViews ? Math.min(100, (avgViews / followers) * 10) : null;
  const score = scoreCreator({ followers, avgViews, engagementRate });

  try {
    await prisma.scoutedCreator.create({
      data: { name, handle, handleLower, platform, followers, avgViews, engagementRate, niche, instagramHandle, score, source: "MANUAL_IMPORT" },
    });
  } catch (err) {
    // Backstop for the race the findUnique check above can't fully close
    // (two submits landing at the same instant) — the constraint is what
    // actually enforces this, this just turns the raw DB error into the
    // same friendly message as the pre-check.
    if (isUniqueConstraintError(err)) {
      throw new Error(`A creator with the handle "${handle}" is already in the scouting queue.`);
    }
    throw err;
  }
  if (instagramHandle) await appendInstagramHandleToSheet(instagramHandle).catch(() => false);
  revalidatePath("/creators");
}

// On-demand YouTube search from the scouting page itself, as opposed to the
// automatic per-campaign discovery job. Lets someone type a topic plus an
// optional Indian city/state ("Mumbai", "Tier-2", etc.) to search for right
// now, instead of waiting for the scheduled job to get to it. Same
// India-only filtering and duplicate-skipping as the automatic job.
export async function searchYoutubeCreatorsManually(formData: FormData) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot use the scouting queue");

  const topic = String(formData.get("searchQuery") ?? "").trim();
  const location = String(formData.get("searchLocation") ?? "").trim();
  if (!topic) throw new Error("Enter something to search for.");

  const query = location ? `${topic} ${location}` : topic;
  const hits = await searchYoutubeChannels(query, 25, { regionCode: "IN" });

  let added = 0;
  let skippedBelowThreshold = 0;
  const skipped: string[] = [];

  for (const hit of hits) {
    if (!hit.handle) continue;
    if (isLikelyIndianChannel(hit.country) === "no") {
      skipped.push(`${hit.title} (not India-based)`);
      continue;
    }

    const handleLower = hit.handle.toLowerCase();
    const existing = await prisma.scoutedCreator.findUnique({ where: { handleLower } });
    if (existing) continue;

    try {
      const [stats, niche, instagramHandle] = await Promise.all([
        fetchYoutubeChannelStats(hit.handle),
        fetchYoutubeChannelNiche(hit.handle).catch(() => null),
        fetchYoutubeChannelInstagramHandle(hit.handle).catch(() => null),
      ]);

      if (stats.subscribers === null || stats.subscribers < MIN_SCOUTING_FOLLOWERS) {
        skippedBelowThreshold++;
        continue;
      }

      const avgViews = stats.longMedianViews ?? stats.shortsMedianViews;
      const engagementRate = stats.longMedianERPercent ?? stats.shortsMedianERPercent;
      const platform = stats.longMedianViews !== null ? "YOUTUBE_LONG" : "YOUTUBE_SHORTS";
      const score = scoreCreator({ followers: stats.subscribers, avgViews, engagementRate });

      await prisma.scoutedCreator.create({
        data: {
          name: hit.title,
          handle: hit.handle,
          handleLower,
          platform,
          followers: stats.subscribers,
          avgViews,
          engagementRate,
          niche,
          instagramHandle,
          score,
          source: "MANUAL_SEARCH_YOUTUBE",
        },
      });
      added++;
      if (instagramHandle) await appendInstagramHandleToSheet(instagramHandle).catch(() => false);
    } catch {
      // Best-effort — one bad lookup shouldn't stop the rest of the batch.
      // Also silently absorbs the rare case where the handleLower unique
      // constraint rejects this insert as a duplicate (e.g. two overlapping
      // searches racing each other) — correct behavior is just "don't add
      // it twice," no error needed.
    }
  }

  revalidatePath("/creators");
  return { added, found: hits.length, skippedNotIndia: skipped.length, skippedBelowThreshold };
}

// Simple transparent scoring function — swap for real criteria weighting once
// campaign-specific requirements (niche match, budget fit, audience overlap)
// are defined. Kept deterministic and inspectable on purpose.
function scoreCreator(input: { followers: number | null; avgViews: number | null; engagementRate: number | null }) {
  const reachScore = input.avgViews ? Math.min(50, Math.log10(input.avgViews + 1) * 10) : 0;
  const engagementScore = input.engagementRate ? Math.min(50, input.engagementRate * 6) : 0;
  return Math.round(reachScore + engagementScore);
}

// One-off cleanup for the duplicate rows that got in before addScoutedCreator
// had a duplicate check (see that function's comment). Keeps the oldest row
// for each handle (first one added) and deletes any later duplicates.
// Called from a one-time cron-style route, not exposed as a UI button —
// once the existing duplicates are gone, the new check in addScoutedCreator
// prevents this from happening again.
export async function dedupeScoutedCreators(): Promise<{ deleted: number; kept: string[] }> {
  const all = await prisma.scoutedCreator.findMany({ orderBy: { createdAt: "asc" } });
  const seen = new Map<string, string>(); // lowercase handle -> id of the row we're keeping
  const toDelete: string[] = [];

  for (const c of all) {
    const key = c.handle.toLowerCase();
    if (seen.has(key)) {
      toDelete.push(c.id);
    } else {
      seen.set(key, c.id);
    }
  }

  if (toDelete.length > 0) {
    await prisma.scoutedCreator.deleteMany({ where: { id: { in: toDelete } } });
    revalidatePath("/creators");
  }

  return { deleted: toDelete.length, kept: Array.from(seen.values()) };
}

// One-off backfill for ScoutedCreator rows added before handleLower existed
// (its @unique constraint is what now actually prevents duplicates — see
// schema.prisma). Run dedupeScoutedCreators first: if two existing rows are
// already same-handle duplicates in different cases ("GlamNGo" / "glamngo"),
// backfilling both would collide with the same constraint this is trying to
// retrofit. Any row that still collides (dedupe wasn't run, or a genuine
// leftover) is reported in `conflicts` rather than aborting the batch.
export async function backfillScoutedHandleLower(): Promise<{ updated: number; conflicts: string[] }> {
  const rows = await prisma.scoutedCreator.findMany({ where: { handleLower: null }, orderBy: { createdAt: "asc" } });

  let updated = 0;
  const conflicts: string[] = [];

  for (const row of rows) {
    const handleLower = row.handle.toLowerCase();
    try {
      await prisma.scoutedCreator.update({ where: { id: row.id }, data: { handleLower } });
      updated++;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        conflicts.push(`${row.name} (${row.handle})`);
        continue;
      }
      throw err;
    }
  }

  if (updated > 0) revalidatePath("/creators");
  return { updated, conflicts };
}

// One-off backfill for YouTube rows scouted before avgViews/engagementRate
// were calculated (that calculation — median views/ER from recent videos —
// was added after some rows already existed, so those older rows are stuck
// at NULL forever unless something re-fetches them). Re-runs
// fetchYoutubeChannelStats for every YouTube ScoutedCreator row still
// missing either number, updates followers/avgViews/engagementRate/score,
// and moves on if a single channel fails to resolve (deleted/renamed
// channel, API hiccup) rather than aborting the whole batch. Called from a
// one-time cron-style route, same as dedupeScoutedCreators above — safe to
// re-run, it just becomes a no-op once nothing is left to backfill.
export async function backfillYoutubeCreatorStats(): Promise<{
  updated: number;
  skipped: number;
  failed: { handle: string; error: string }[];
}> {
  const rows = await prisma.scoutedCreator.findMany({
    where: {
      platform: { in: ["YOUTUBE_LONG", "YOUTUBE_SHORTS"] },
      OR: [{ avgViews: null }, { engagementRate: null }],
    },
  });

  let updated = 0;
  let skipped = 0;
  const failed: { handle: string; error: string }[] = [];

  for (const row of rows) {
    try {
      const stats = await fetchYoutubeChannelStats(row.handle);
      const avgViews = stats.longMedianViews ?? stats.shortsMedianViews;
      const engagementRate = stats.longMedianERPercent ?? stats.shortsMedianERPercent;

      if (avgViews === null && engagementRate === null) {
        // Channel still has no usable recent videos — nothing new to save.
        skipped++;
        continue;
      }

      const platform = stats.longMedianViews !== null ? "YOUTUBE_LONG" : row.platform;
      const score = scoreCreator({ followers: stats.subscribers ?? row.followers, avgViews, engagementRate });

      await prisma.scoutedCreator.update({
        where: { id: row.id },
        data: {
          followers: stats.subscribers ?? row.followers,
          avgViews,
          engagementRate,
          platform,
          score,
        },
      });
      updated++;
    } catch (err) {
      failed.push({ handle: row.handle, error: err instanceof Error ? err.message : "Unknown error" });
    }
  }

  if (updated > 0) revalidatePath("/creators");

  return { updated, skipped, failed };
}

export async function qualifyScoutedCreator(id: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Not authorized");
  await prisma.scoutedCreator.update({ where: { id }, data: { status: "QUALIFIED" } });
  revalidatePath("/creators");
}

export async function rejectScoutedCreator(id: string, notes?: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Not authorized");
  await prisma.scoutedCreator.update({ where: { id }, data: { status: "REJECTED", notes } });
  revalidatePath("/creators");
}

// Turns whatever a scouted creator's handle looks like (a bare "@handle", a
// raw channel/profile URL someone pasted in manually, or a plain username)
// into a real clickable link for the platform it was scouted on — so the
// Shortlist's Socials column shows a working link the moment a creator is
// promoted, instead of bare text until someone clicks "Refresh stats".
function deriveSocialUrls(platform: string, handle: string): { profileUrl: string | null; youtubeUrl: string | null } {
  const trimmed = handle.trim();
  if (!trimmed) return { profileUrl: null, youtubeUrl: null };

  const isYoutube = platform === "YOUTUBE_LONG" || platform === "YOUTUBE_SHORTS";
  const alreadyUrl = /^https?:\/\//i.test(trimmed);

  if (isYoutube) {
    const youtubeUrl = alreadyUrl ? trimmed : `https://www.youtube.com/${trimmed.startsWith("@") ? trimmed : `@${trimmed}`}`;
    return { profileUrl: null, youtubeUrl };
  }

  // Instagram (or anything else that isn't YouTube)
  const username = trimmed.replace(/^@/, "");
  const profileUrl = alreadyUrl ? trimmed : `https://www.instagram.com/${username}/`;
  return { profileUrl, youtubeUrl: null };
}

// Promotes a scouted creator straight into a campaign's shortlist —
// the hand-off point into the same Campaign Management Panel pipeline
// described in the outreach workflow.
export async function promoteScoutedCreatorToCampaign(scoutedId: string, campaignId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Not authorized");

  const scouted = await prisma.scoutedCreator.findUniqueOrThrow({ where: { id: scoutedId } });
  const { profileUrl: guessedProfileUrl, youtubeUrl: guessedYoutubeUrl } = deriveSocialUrls(scouted.platform, scouted.handle);
  const isYoutube = scouted.platform === "YOUTUBE_LONG" || scouted.platform === "YOUTUBE_SHORTS";

  // For a YouTube-primary creator, deriveSocialUrls never sets profileUrl
  // (it's built for exactly one platform's link). But if an Instagram
  // handle was detected in their YouTube description during scouting, that
  // becomes the profileUrl here — carrying it forward so the Shortlist's
  // Socials cell can show a real "Instagram" link next to their YouTube one.
  const profileUrl = isYoutube
    ? (scouted.instagramHandle ? `https://www.instagram.com/${scouted.instagramHandle}/` : null)
    : guessedProfileUrl;

  // For YouTube, don't just trust a guessed URL built from the handle text —
  // verify the channel actually exists via the API and use its real
  // canonical /channel/UC... link, which always redirects correctly. Only
  // fall back to the guessed @handle URL if verification isn't possible
  // (API not configured, quota hit, or the channel genuinely can't be found).
  const youtubeUrl = isYoutube ? (await resolveYoutubeChannelCanonicalUrl(scouted.handle)) ?? guessedYoutubeUrl : null;

  const creator = await prisma.creator.create({
    data: {
      campaignId,
      name: scouted.name,
      channelHandle: scouted.handle,
      platformPrimary: scouted.platform,
      profileUrl,
      youtubeUrl,
      followers: isYoutube ? null : scouted.followers,
      avgViews: isYoutube ? null : scouted.avgViews,
      engagementRate: isYoutube ? null : scouted.engagementRate,
      youtubeSubscribers: isYoutube ? scouted.followers : null,
      youtubeLongMedianViews: isYoutube && scouted.platform === "YOUTUBE_LONG" ? scouted.avgViews : null,
      youtubeLongMedianERPercent: isYoutube && scouted.platform === "YOUTUBE_LONG" ? scouted.engagementRate : null,
      youtubeShortsMedianViews: isYoutube && scouted.platform === "YOUTUBE_SHORTS" ? scouted.avgViews : null,
      youtubeShortsMedianERPercent: isYoutube && scouted.platform === "YOUTUBE_SHORTS" ? scouted.engagementRate : null,
      category: scouted.niche,
    },
  });
  await prisma.scoutedCreator.update({ where: { id: scoutedId }, data: { status: "PROMOTED", promotedToCreatorId: creator.id } });

  await logActivity({
    campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "SCOUTED_CREATOR_PROMOTED",
    entityType: "Creator",
    entityId: creator.id,
    meta: { fromScoutedId: scoutedId },
  });

  revalidatePath("/creators");
  revalidatePath(`/campaigns/${campaignId}`);
}

// ---------- Team management (CXO only) ----------
// The only place a real login gets created outside prisma/seed.ts. Internal
// roles sign in via Google (restricted to @theboredmonkey.com in
// src/lib/auth.ts) so they never need a usable password — one is still
// generated and hashed to satisfy the schema's required passwordHash
// column, it's just never checked for internal accounts. Clients are a
// separate table entirely (see the Client model) — they don't have a
// company Google account, so their password is real and chosen here, and
// they're managed via the createClientAccount/updateClientAccount/
// deleteClientAccount actions below instead of these.

const INTERNAL_EMAIL_DOMAIN = "theboredmonkey.com";

// Returns { error } instead of throwing: in production Next hides a thrown
// server-action message behind a generic "React error #441", so the Team
// form never showed why adding someone failed.
export async function createTeamUser(input: { name: string; email: string; role: string }): Promise<{ error?: string }> {
  const actor = await requireUser();
  if (!canManageTeam(actor.role)) return { error: "Only a CXO can add team members." };

  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const role = input.role as Role;

  if (!name) return { error: "Name is required." };
  if (!email) return { error: "Email is required." };
  if (!INTERNAL_ROLES.includes(role as Exclude<Role, "CLIENT">)) return { error: "Invalid role." };

  if (!email.endsWith(`@${INTERNAL_EMAIL_DOMAIN}`)) {
    // Matches the domain check in src/lib/auth.ts's Google signIn callback
    // — an internal account with a non-company email could never actually
    // sign in, so refuse to create one rather than create a dead account.
    return { error: `Internal accounts need a @${INTERNAL_EMAIL_DOMAIN} email — that's what Google sign-in checks against.` };
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return { error: "A user with that email already exists." };

  const passwordHash = await bcrypt.hash(crypto.randomUUID(), 10);

  try {
    await prisma.user.create({ data: { name, email, role, passwordHash } });
  } catch (err) {
    if (isUniqueConstraintError(err)) return { error: "A user with that email already exists." };
    return { error: "Couldn't save the team member. Try again." };
  }

  revalidatePath("/team");
  return {};
}

export async function updateTeamUserRole(userId: string, role: string) {
  const actor = await requireUser();
  if (!canManageTeam(actor.role)) throw new Error("Only a CXO can change a team member's role.");
  if (!INTERNAL_ROLES.includes(role as Exclude<Role, "CLIENT">)) throw new Error("Invalid role.");
  if (userId === actor.id && role !== "CXO") {
    throw new Error("You can't demote your own account — have another CXO do it.");
  }

  await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await prisma.user.update({ where: { id: userId }, data: { role } });
  revalidatePath("/team");
}

// Lets a CXO give an internal account a real password so that person can
// sign in with email + password instead of (or in addition to) Google — see
// the ALLOWED_DOMAIN comment in auth.ts for why this is safe: Credentials
// login only ever succeeds for an account that was deliberately given a
// real password here, every other internal account's passwordHash stays the
// unguessable random one createTeamUser set. Pass password: null to revert
// the account back to Google-only.
export async function setTeamUserPassword(userId: string, password: string | null) {
  const actor = await requireUser();
  if (!canManageTeam(actor.role)) throw new Error("Only a CXO can set a team member's password.");

  await prisma.user.findUniqueOrThrow({ where: { id: userId } });

  const passwordHash = password
    ? await (async () => {
        if (password.length < 8) throw new Error("Password needs to be at least 8 characters.");
        return bcrypt.hash(password, 10);
      })()
    : await bcrypt.hash(crypto.randomUUID(), 10);

  await prisma.user.update({ where: { id: userId }, data: { passwordHash } });
  revalidatePath("/team");
}

export async function deleteTeamUser(userId: string) {
  const actor = await requireUser();
  if (!canManageTeam(actor.role)) throw new Error("Only a CXO can remove a team member.");
  if (userId === actor.id) throw new Error("You can't remove your own account.");

  try {
    await prisma.user.delete({ where: { id: userId } });
  } catch (err) {
    // Restrict onDelete on createdCampaigns/remarks/activity (schema.prisma)
    // — deliberately blocks deleting someone who created real business
    // records or audit history, rather than silently orphaning them.
    if (typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2003") {
      throw new Error(
        "This person has created campaigns, remarks, or activity history — they can't be deleted. Change their role instead, or remove them from campaign teams first."
      );
    }
    throw err;
  }
  revalidatePath("/team");
}

// ---------- Client accounts (CXO only) ----------
// Clients live in their own table (Client), not User — see schema.prisma's
// comment on that model. Same admin gate (canManageTeam, CXO-only) as
// internal team management above, just a different table and no role field
// (there's only one kind of client account).

// Public self-serve sign-up from the login page's "Don't have an account?
// Sign up" form — deliberately no requireUser()/canManageTeam gate, unlike
// every other function in this section: there's no logged-in session yet,
// that's the whole point. Creates the Client login row (id + hashed
// password, same shape createClientAccount below produces) and, in the same
// write, a ClientSignup row recording the raw sign-up details (brand name,
// phone) for a CXO to review afterward when deciding which campaign(s) to
// grant this client access to via CampaignClientAccess — sign-up itself
// grants no campaign visibility, only a login. Account creation is instant:
// no approval step blocks them from signing in right after submitting.
export async function signUpClient(input: {
  name: string;
  email: string;
  password: string;
  phone?: string;
  brandName?: string;
}) {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const brandName = input.brandName?.trim() ?? "";
  const rawPhone = input.phone?.trim() ?? "";

  // Same rules the sign-up form checks client-side (src/lib/validation.ts)
  // — re-checked here so a request that bypasses the form can't skip them.
  if (!name || !isValidName(name)) {
    throw new Error("Enter a valid name (letters only, at least 2 characters).");
  }
  if (!email || !isValidEmail(email)) {
    throw new Error("Enter a valid email address.");
  }
  if (!brandName || !isValidBrandName(brandName)) {
    throw new Error("Enter a valid brand/company name (at least 2 characters).");
  }
  if (rawPhone && !isValidPhone(rawPhone)) {
    throw new Error("Phone number must be a valid 10-digit number.");
  }
  if (!input.password || input.password.length < 8) {
    throw new Error("Password needs to be at least 8 characters.");
  }
  const phone = rawPhone ? normalizePhone(rawPhone) : null;

  const existing = await prisma.client.findUnique({ where: { email } });
  if (existing) throw new Error("An account with that email already exists — sign in instead.");

  const passwordHash = await bcrypt.hash(input.password, 10);

  try {
    await prisma.client.create({
      data: {
        name,
        email,
        passwordHash,
        signup: { create: { name, email, phone, brandName } },
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new Error("An account with that email already exists — sign in instead.");
    throw err;
  }

  revalidatePath("/team");
}

export async function createClientAccount(input: { name: string; email: string; password: string }) {
  const actor = await requireUser();
  if (!canManageClientAccess(actor.role)) throw new Error("Only a CXO, Brand Solutions or Campaign Manager can add clients.");

  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();

  if (!name) throw new Error("Name is required.");
  if (!email) throw new Error("Email is required.");
  if (!input.password || input.password.length < 8) {
    throw new Error("Clients need a password of at least 8 characters — they log in with it directly.");
  }

  const existing = await prisma.client.findUnique({ where: { email } });
  if (existing) throw new Error("A client with that email already exists.");

  const passwordHash = await bcrypt.hash(input.password, 10);

  try {
    await prisma.client.create({ data: { name, email, passwordHash } });
  } catch (err) {
    if (isUniqueConstraintError(err)) throw new Error("A client with that email already exists.");
    throw err;
  }

  revalidatePath("/team");
}

export async function updateClientAccount(clientId: string, input: { name?: string; password?: string }) {
  const actor = await requireUser();
  if (!canManageClientAccess(actor.role)) throw new Error("Only a CXO, Brand Solutions or Campaign Manager can edit a client.");

  const data: { name?: string; passwordHash?: string } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new Error("Name is required.");
    data.name = name;
  }
  if (input.password) {
    if (input.password.length < 8) throw new Error("Password needs to be at least 8 characters.");
    data.passwordHash = await bcrypt.hash(input.password, 10);
  }

  await prisma.client.update({ where: { id: clientId }, data });
  revalidatePath("/team");
}

export async function deleteClientAccount(clientId: string) {
  const actor = await requireUser();
  if (!canManageClients(actor.role)) throw new Error("Only a CXO or Brand Solutions can remove a client.");

  try {
    await prisma.client.delete({ where: { id: clientId } });
  } catch (err) {
    // Same Restrict-onDelete reasoning as deleteTeamUser above — a client
    // who's posted remarks or logged activity can't be silently deleted.
    if (typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "P2003") {
      throw new Error(
        "This client has posted remarks or has activity history — they can't be deleted. Remove them from campaign access instead."
      );
    }
    throw err;
  }
  revalidatePath("/team");
}

// ---------- Month lock (task #17 / spec Gate G12) ----------
// Finance figures stay provisional/editable all month; only CXO (or admin,
// same role gate as canManageTeam) can lock a month once the accounts audit
// is done. Once locked there's no unlock action by design — a correction
// after lock goes through auditCorrectionNotes on a fresh review, not by
// reopening the month.

export async function getOrCreateMonth(month: string) {
  await requireUser();
  const existing = await prisma.month.findFirst({ where: { month } });
  if (existing) return existing;
  return prisma.month.create({ data: { month } });
}

export async function listMonths() {
  await requireUser();
  return prisma.month.findMany({ orderBy: { month: "desc" }, include: { lockedBy: { select: { id: true, name: true } } } });
}

export async function lockMonth(month: string, auditCorrectionNotes?: string) {
  const user = await requireUser();
  if (!canManageTeam(user.role)) throw new Error("Only a CXO can lock a month.");

  const existing = await prisma.month.findFirst({ where: { month } });
  const record = existing
    ? await prisma.month.update({
        where: { id: existing.id },
        data: { status: "LOCKED", lockedAt: new Date(), lockedByUserId: user.id, auditCorrectionNotes },
      })
    : await prisma.month.create({
        data: { month, status: "LOCKED", lockedAt: new Date(), lockedByUserId: user.id, auditCorrectionNotes },
      });

  // No logActivity call here — ActivityLog is campaign-scoped (campaignId is
  // required) and a Month lock isn't tied to one campaign. The Month row
  // itself (lockedAt/lockedByUserId) is the audit record for this action.

  // Per spec Step 30: locking a month is org-wide, so it notifies every
  // Brand Solutions, Campaign Manager and IR Manager login, not just one
  // campaign's team.
  const lockTitle = `${month} is now locked`;
  const lockBody = `${user.name} locked ${month} after the accounts audit — figures for that month are no longer provisional.`;
  await Promise.all([
    notifyOrgRole("BRAND_SOLUTIONS", lockTitle, lockBody, user.id),
    notifyOrgRole("CAMPAIGN_MANAGER", lockTitle, lockBody, user.id),
    notifyOrgRole("IR_MANAGER", lockTitle, lockBody, user.id),
  ]);

  revalidatePath("/admin/months");
  revalidatePath("/dashboard");
  return record;
}

// ---------- Escalation (task #14, spec State Machine: Open -> Owned -> Closed) ----------
// Raised by any internal role or the Client, claimed by its proposed owner
// (or the IR Manager, who can claim anything), closed only with a
// resolution note + root cause logged (spec Gate G14).

export async function raiseEscalation(input: {
  campaignId: string;
  creatorId?: string | null;
  title: string;
  description?: string;
  sitsAt: string;
  severity: string;
  proposedOwnerId?: string | null;
}) {
  const user = await requireUser();
  const title = input.title.trim();
  if (!title) throw new Error("Title is required.");
  // Page Permissions matrix: clients get Escalations access to raise on
  // their own campaign, nothing wider — listEscalations already scopes
  // what they can *see* afterward, but without this check a client could
  // still raise against any campaignId, not just one they're on.
  if (isClient(user.role)) await assertClientCampaignAccess(user, input.campaignId);

  const escalation = await prisma.escalation.create({
    data: {
      campaignId: input.campaignId,
      creatorId: input.creatorId || null,
      title,
      description: input.description || null,
      sitsAt: input.sitsAt,
      severity: input.severity,
      proposedOwnerId: input.proposedOwnerId || null,
      ...(isClient(user.role) ? { raisedByClientId: user.id } : { raisedByUserId: user.id }),
    },
  });

  await logActivity({
    campaignId: input.campaignId,
    ...actorFields(user),
    actorName: user.name,
    action: "ESCALATION_RAISED",
    entityType: "Escalation",
    entityId: escalation.id,
    meta: { title, severity: input.severity },
  });

  // Instant-notify the proposed owner — an open escalation with nobody
  // watching it defeats the point.
  if (escalation.proposedOwnerId) {
    await notify({
      userId: escalation.proposedOwnerId,
      channel: "INSTANT",
      title: `New escalation: ${title}`,
      body: `${user.name} raised "${title}" and proposed you as owner.`,
    });
  }

  // Per spec Step 31: the IR Manager and CXO must never learn of an
  // escalation late — both get notified at creation regardless of who was
  // proposed as owner.
  const escalationBody = `${user.name} raised "${title}" (${input.severity}) on this campaign.`;
  await notifyOrgRole("IR_MANAGER", `New escalation: ${title}`, escalationBody, user.id);
  await notifyOrgRole("CXO", `New escalation: ${title}`, escalationBody, user.id);

  revalidatePath(`/campaigns/${input.campaignId}`);
  revalidatePath("/escalations");
  return escalation;
}

export async function claimEscalation(escalationId: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot claim escalations.");

  const escalation = await prisma.escalation.findUniqueOrThrow({ where: { id: escalationId } });
  const isProposedOwner = escalation.proposedOwnerId === user.id;
  if (!isProposedOwner && user.role !== "IR_MANAGER" && !isSuperAdmin(user.id)) {
    throw new Error("Only the proposed owner or the IR Manager can claim this escalation.");
  }

  const updated = await prisma.escalation.update({
    where: { id: escalationId },
    data: { status: "OWNED", ownerId: user.id },
  });

  await logActivity({
    campaignId: escalation.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "ESCALATION_OWNED",
    entityType: "Escalation",
    entityId: escalationId,
  });

  // Per spec Step 32: whoever raised it should know it now has an owner.
  const claimBody = `${user.name} took ownership of "${escalation.title}".`;
  if (escalation.raisedByUserId && escalation.raisedByUserId !== user.id) {
    await notify({ userId: escalation.raisedByUserId, channel: "INSTANT", title: `Escalation owned: ${escalation.title}`, body: claimBody });
  }
  if (escalation.raisedByClientId) {
    await notify({ clientId: escalation.raisedByClientId, channel: "INSTANT", title: `Escalation owned: ${escalation.title}`, body: claimBody });
  }

  revalidatePath(`/campaigns/${escalation.campaignId}`);
  revalidatePath("/escalations");
  return updated;
}

export async function closeEscalation(escalationId: string, resolutionNote: string, rootCauseCategory: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot close escalations.");
  if (!resolutionNote.trim()) throw new Error("A resolution note is required to close an escalation.");

  const escalation = await prisma.escalation.findUniqueOrThrow({ where: { id: escalationId } });
  if (escalation.ownerId !== user.id && user.role !== "IR_MANAGER" && !isSuperAdmin(user.id)) {
    throw new Error("Only the owner or the IR Manager can close this escalation.");
  }

  const updated = await prisma.escalation.update({
    where: { id: escalationId },
    data: { status: "CLOSED", resolutionNote, rootCauseCategory, closedAt: new Date() },
  });

  await logActivity({
    campaignId: escalation.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "ESCALATION_CLOSED",
    entityType: "Escalation",
    entityId: escalationId,
    meta: { rootCauseCategory },
  });

  // Per spec Step 33: the raiser, IR Manager and CXO all need to know it's
  // closed — the raiser especially, since "nobody tells them" was the gap.
  const closeTitle = `Escalation closed: ${escalation.title}`;
  const closeBody = `${user.name} closed "${escalation.title}" — ${resolutionNote}`;
  if (escalation.raisedByUserId && escalation.raisedByUserId !== user.id) {
    await notify({ userId: escalation.raisedByUserId, channel: "INSTANT", title: closeTitle, body: closeBody });
  }
  if (escalation.raisedByClientId) {
    await notify({ clientId: escalation.raisedByClientId, channel: "INSTANT", title: closeTitle, body: closeBody });
  }
  await notifyOrgRole("IR_MANAGER", closeTitle, closeBody, user.id);
  await notifyOrgRole("CXO", closeTitle, closeBody, user.id);

  revalidatePath(`/campaigns/${escalation.campaignId}`);
  revalidatePath("/escalations");
  return updated;
}

export async function listEscalations() {
  const user = await requireUser();
  const where = isClient(user.role) ? { raisedByClientId: user.id } : {};
  return prisma.escalation.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      campaign: { select: { id: true, name: true, brand: true } },
      creator: { select: { id: true, name: true } },
      raisedByUser: { select: { id: true, name: true } },
      raisedByClient: { select: { id: true, name: true } },
      proposedOwner: { select: { id: true, name: true } },
      owner: { select: { id: true, name: true } },
    },
  });
}

// ---------- Action Tracker / chase log (task #16, 7-day client-chase gate) ----------

export async function logChase(creatorId: string, channel: string, note?: string) {
  const user = await requireUser();
  if (isClient(user.role)) throw new Error("Clients cannot log chase attempts.");

  const creator = await prisma.creator.findUniqueOrThrow({ where: { id: creatorId }, select: { campaignId: true } });
  const chase = await prisma.chaseLog.create({
    data: { creatorId, campaignId: creator.campaignId, channel, note: note || null, loggedByUserId: user.id },
  });

  await logActivity({
    campaignId: creator.campaignId,
    actorId: user.id,
    actorName: user.name,
    action: "CHASE_LOGGED",
    entityType: "ChaseLog",
    entityId: chase.id,
    meta: { channel },
  });

  revalidatePath(`/campaigns/${creator.campaignId}`);
  revalidatePath("/action-tracker");
  return chase;
}

// Rows where the last chase (or the row's own creation, if never chased) is
// more than 7 days old and the creator isn't already in a terminal state —
// the trigger the spec's Action Tracker page is built around.
export async function getStaleChaseCandidates() {
  const user = await requireUser();
  // Page Permissions matrix: Action Tracker is "own campaigns" for every
  // role that gets it (not org-wide except for CXO/IR Manager, who are
  // blocked from this page entirely anyway — see action-tracker/page.tsx).
  // This previously queried every creator in the system regardless of who
  // was looking.
  const creators = await prisma.creator.findMany({
    where: { status: { notIn: ["ONBOARDED", "DROPPED", "REJECTED", "CLIENT_REJECTED"] }, campaign: campaignVisibilityWhere(user) },
    include: {
      campaign: { select: { id: true, name: true } },
      chaseLogs: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  return creators
    .map((c) => {
      const lastChaseAt = c.chaseLogs[0]?.createdAt ?? c.createdAt;
      const daysSinceChase = Math.floor((now - lastChaseAt.getTime()) / (24 * 60 * 60 * 1000));
      return { creator: c, lastChaseAt, daysSinceChase };
    })
    .filter((row) => now - row.lastChaseAt.getTime() > sevenDaysMs)
    .sort((a, b) => b.daysSinceChase - a.daysSinceChase);
}
