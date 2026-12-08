import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign, canSeeInternalCost, canSetCommercials, canViewCampaign, isClient, serializeCreatorsForClient, filterCreatorsForShortlistScope, isSuperAdmin, hasCampaignOverride, isAiLogin } from "@/lib/rbac";
import CampaignHeaderEditor from "@/components/campaign/CampaignHeaderEditor";
import TeamRow from "@/components/campaign/TeamRow";
import ClientRow from "@/components/campaign/ClientRow";
import FinanceRow from "@/components/campaign/FinanceRow";
import CreatorKanban from "@/components/campaign/CreatorKanban";
import { isGoLiveAtRisk, isGoLiveBreached } from "@/lib/sla";
import { ArrowLeft, MessageSquare } from "lucide-react";

export default async function CampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await currentUser();
  if (!user) redirect("/login");

  const isClientView = isClient(user.role);

  // campaign/internalUsers are independent — run together instead of one-
  // after-another (each router.refresh() after a panel edit re-runs this
  // whole page, so a sequential waterfall here directly adds to how long a
  // save takes to show up).
  const [campaign, internalUsers, clientInvoices] = await Promise.all([
    prisma.campaign.findUnique({
      where: { id },
      include: {
        creators: {
          include: {
            negotiationRounds: { orderBy: { roundNumber: "asc" } },
            deliverables: true,
            shortlistDeliverables: { orderBy: { createdAt: "asc" } },
            poc: { select: { id: true, name: true } },
            sourcedBy: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "desc" },
        },
        clientAccess: { include: { client: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } },
        teamMembers: { include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } },
        platformBriefs: {
          include: { languageRequirements: { orderBy: { createdAt: "asc" } } },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
    // The User table is internal-staff-only now (clients live in their own
    // Client table), so no role filter is needed here anymore.
    isClientView ? Promise.resolve([]) : prisma.user.findMany({ select: { id: true, name: true, role: true }, orderBy: { name: "asc" } }),
    // Steps 28/29 — Client Cash invoices, queried separately (not nested in
    // the include above) since the ClientInvoice model is new and the
    // generated Prisma client hasn't been regenerated against it yet.
    (prisma as any).clientInvoice.findMany({ where: { campaignId: id }, orderBy: { createdAt: "desc" } }) as Promise<any[]>,
  ]);
  if (!campaign) notFound();

  // Clients need clientAccess; CXO sees every campaign; every other
  // internal role needs to be a team member on this specific campaign.
  // Bounced back to their own campaigns list rather than a 404 — the point
  // is that an unassigned campaign just doesn't exist on their pages, not
  // that hitting the URL directly should look like a broken link/error.
  // Checked before the activity-log query below so a blocked visitor costs
  // no further database work.
  if (!canViewCampaign(user, campaign)) redirect("/campaigns");

  // Onboarding tab derives "Last Action" / status-history / overdue-dormant
  // flags entirely from the audit trail — client view doesn't need any of
  // this internal operational detail. Scoped to onboarded/blocked creators
  // and their deliverables specifically (not just "the 50 most recent
  // campaign-wide"): a campaign-wide cap was getting swamped by shortlist-
  // stage churn (creator adds, negotiation rounds, etc. across every
  // shortlisted creator, not just onboarded ones), silently starving older
  // onboarded creators out of the window and making them look dormant-free/
  // flag-free when they actually just had no *recent* logged activity.
  const onboardingCreators = campaign.creators.filter((c) => c.status === "ONBOARDED" || c.status === "BLOCKED");
  // Finance and Invoicing, Section B: "Final Closed Cost" is the sum of
  // each ONBOARDED creator's own Final Quoted Cost (falling back to Quoted
  // Cost) — same computation used in the dashboard's Finance Table, not
  // Campaign.budgetQuoted (an optional top-level estimate, often unset).
  const onboardedOnly = campaign.creators.filter((c) => c.status === "ONBOARDED");
  const finalClosedCost = onboardedOnly.length > 0 ? onboardedOnly.reduce((s, c) => s + (c.finalQuotedCost ?? c.quotedCost ?? 0), 0) : null;
  const onboardingEntityIds = [
    ...onboardingCreators.map((c) => c.id),
    ...onboardingCreators.flatMap((c) => c.deliverables.map((d) => d.id)),
  ];
  const activityLogs =
    isClientView || onboardingEntityIds.length === 0
      ? []
      : await prisma.activityLog.findMany({
          // Script/Video Notes entries are left out so writing a note doesn't
          // count as a Last Action or clear dormancy flags.
          where: {
            campaignId: campaign.id,
            entityId: { in: onboardingEntityIds },
            action: { notIn: ["CLIENT_SCRIPT_NOTE_UPDATED", "CLIENT_VIDEO_NOTE_UPDATED"] },
          },
          orderBy: { createdAt: "desc" },
          take: 300,
        });


  const canSeeCost = canSeeInternalCost(user.role);

  // A Campaign Manager on this campaign can add IR Executives to its team.
  const cmCanAddIrExecutives = user.role === "CAMPAIGN_MANAGER" && campaign.teamMembers.some((t) => t.userId === user.id);

  // serializeCreatorsForClient itself now filters out un-priced/rejected
  // rows (Gate G1) — see rbac.ts. Task #19: row-level Shortlisting scope for
  // IR Intern/Executive is applied on top, internal-side only (a client's
  // creators are already filtered to published rows above and isn't scoped
  // by sourcing — that's an internal-team concept).
  const campaignInternUserIds = campaign.teamMembers.filter((t) => t.user && t.roleOnCampaign === "IR_INTERN").map((t) => t.userId);
  const creators = isClientView
    ? serializeCreatorsForClient(campaign.creators)
    : filterCreatorsForShortlistScope(user, campaign.creators, campaignInternUserIds);

  // Client "Request changes" feedback on a script / content lives only in the
  // audit trail (ActivityLog.meta.feedback). Pull the latest one per
  // deliverable so the Script Status / Content Status cells can show it.
  const allDeliverableIds = campaign.creators.flatMap((c) => c.deliverables.map((d) => d.id));
  const feedbackLogs =
    allDeliverableIds.length === 0
      ? []
      : await prisma.activityLog.findMany({
          where: {
            campaignId: campaign.id,
            entityId: { in: allDeliverableIds },
            action: { in: ["SCRIPT_CHANGES_REQUESTED", "CONTENT_CHANGES_REQUESTED"] },
          },
          orderBy: { createdAt: "desc" },
          select: { entityId: true, action: true, meta: true },
        });
  const scriptFeedbackById = new Map<string, string>();
  const contentFeedbackById = new Map<string, string>();
  for (const log of feedbackLogs) {
    const target = log.action === "SCRIPT_CHANGES_REQUESTED" ? scriptFeedbackById : contentFeedbackById;
    if (target.has(log.entityId)) continue;
    let text: unknown = null;
    try {
      text = log.meta ? JSON.parse(log.meta)?.feedback ?? null : null;
    } catch {
      text = null;
    }
    target.set(log.entityId, typeof text === "string" ? text.trim() : "");
  }
  // Script Notes / Video Notes columns (team -> client): latest note of each
  // kind per creator.
  const creatorIds = campaign.creators.map((c) => c.id);
  const noteLogs =
    creatorIds.length === 0
      ? []
      : await prisma.activityLog.findMany({
          where: {
            campaignId: campaign.id,
            entityId: { in: creatorIds },
            action: { in: ["CLIENT_SCRIPT_NOTE_UPDATED", "CLIENT_VIDEO_NOTE_UPDATED"] },
          },
          orderBy: { createdAt: "desc" },
          select: { entityId: true, action: true, meta: true },
        });
  const scriptNoteById = new Map<string, string | null>();
  const videoNoteById = new Map<string, string | null>();
  for (const log of noteLogs) {
    const target = log.action === "CLIENT_SCRIPT_NOTE_UPDATED" ? scriptNoteById : videoNoteById;
    if (target.has(log.entityId)) continue;
    let text: unknown = null;
    try {
      text = log.meta ? JSON.parse(log.meta)?.note ?? null : null;
    } catch {
      text = null;
    }
    target.set(log.entityId, typeof text === "string" && text.trim() ? text.trim() : null);
  }
  const creatorsWithFeedback = (creators as any[]).map((c) => ({
    ...c,
    scriptNote: scriptNoteById.get(c.id) ?? null,
    videoNote: videoNoteById.get(c.id) ?? null,
    deliverables: Array.isArray(c.deliverables)
      ? c.deliverables.map((d: any) => ({
          ...d,
          scriptFeedback: scriptFeedbackById.get(d.id) || null,
          contentFeedback: contentFeedbackById.get(d.id) || null,
        }))
      : c.deliverables,
  }));

  const atRisk = isGoLiveAtRisk(campaign.goLiveDeadline);
  const breached = isGoLiveBreached(campaign.goLiveDeadline);

  return (
    <div className="p-8 space-y-6 max-w-7xl mx-auto">
      {/* Back button */}
      <div>
        <Link
          href="/campaigns"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-indigo-400 transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Campaigns</span>
        </Link>
      </div>

      {/* Hero Header Card */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card dark:bg-slate-900 dark:border-slate-800">
        <CampaignHeaderEditor
          campaign={{
            id: campaign.id,
            name: campaign.name,
            brand: campaign.brand,
            brandLogoUrl: campaign.brandLogoUrl,
            product: campaign.product,
            clientWebsiteUrl: campaign.clientWebsiteUrl,
            productUrl: campaign.productUrl,
            budgetQuoted: campaign.budgetQuoted,
            startDate: campaign.startDate ? campaign.startDate.toISOString() : null,
            goLiveDeadline: campaign.goLiveDeadline ? campaign.goLiveDeadline.toISOString() : null,
            // Page Permissions matrix: the internal creative brief (and
            // per-platform brief notes) are TBM-internal working notes, not
            // cleared for client eyes — hide them from the client view
            // rather than relying on the client simply not editing them.
            brief: isClientView ? null : campaign.brief,
            platformBriefs: isClientView ? [] : campaign.platformBriefs,
            businessType: campaign.businessType,
            campaignType: campaign.campaignType,
            campaignObjective: campaign.campaignObjective,
            targetAudience: campaign.targetAudience,
            productCategory: campaign.productCategory,
            sku: campaign.sku,
            productUrls: campaign.productUrls,
            shortlistingDeadline: campaign.shortlistingDeadline ? campaign.shortlistingDeadline.toISOString() : null,
            endDate: campaign.endDate ? campaign.endDate.toISOString() : null,
          }}
          canEdit={canCreateCampaign(user.role) || hasCampaignOverride(user)}
          breached={breached}
          atRisk={atRisk}
        />

        {/* Team Members Row */}
        <div className="mt-6 border-t border-slate-100 dark:border-slate-800 pt-4">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">TBM Members</p>
          <TeamRow
            campaignId={campaign.id}
            teamMembers={campaign.teamMembers}
            internalUsers={internalUsers}
            canEdit={user.role === "IR_MANAGER" || user.role === "BRAND_SOLUTIONS" || hasCampaignOverride(user) || cmCanAddIrExecutives}
            allowedRoles={user.role === "IR_MANAGER" || user.role === "BRAND_SOLUTIONS" || hasCampaignOverride(user) ? undefined : ["IR_EXECUTIVE"]}
          />
        </div>

        <div className="mt-4 border-t border-slate-100 dark:border-slate-800 pt-4">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Client</p>
          <ClientRow
            campaignId={campaign.id}
            clientAccess={campaign.clientAccess}
            canAdd={isClientView}
            canRemove={!isClientView}
          />
        </div>

        {/* Agency Fee %/Retainer Fee and Client Invoice status are billing
            terms the client is already being charged under, not internal
            cost/margin data — safe to show read-only (canEdit below already
            excludes clients via canSetCommercials). Previously gated behind
            canSeeCost (canSeeInternalCost), which also excludes clients, so
            this whole row silently never rendered for them. */}
        {(canSeeCost || isClientView) && (
          <div className="mt-4 border-t border-slate-100 dark:border-slate-800 pt-4">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Finance</p>
            <FinanceRow
              campaignId={campaign.id}
              canEdit={canSetCommercials(user.role) || hasCampaignOverride(user)}
              initial={{
                financeAgencyFeePercent: campaign.financeAgencyFeePercent,
                financeClientInvoiceStatus: campaign.financeClientInvoiceStatus,
                financeFeeType: campaign.financeFeeType,
                financeRetainerFee: campaign.financeRetainerFee,
              }}
            />
          </div>
        )}

        {/* Clients get this too, not just internal — the destination page
            (communications/[id]/page.tsx) already scopes what a client sees
            correctly (their own campaign only, remarks filtered to
            visibility: CLIENT), so hiding the entry point here just meant a
            client had no way to reach a page that already worked for them. */}
        <div className="mt-4 flex items-center justify-between border-t border-slate-100 dark:border-slate-800 pt-4">
          <Link
            href={`/communications/${campaign.id}`}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-indigo-50 hover:text-indigo-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-400"
          >
            <MessageSquare className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
            <span>View Campaign Communication Thread & Remarks</span>
          </Link>
        </div>
      </div>

      {/* Creator Kanban Workspace */}
      <CreatorKanban
        campaignId={campaign.id}
        aiLogin={isAiLogin(user)}
        campaignName={campaign.name}
        campaignBrand={campaign.brand}
        campaignStartDate={campaign.startDate}
        creators={creatorsWithFeedback as any}
        role={user.role}
        currentUserId={user.id}
        canSeeCost={canSeeCost}
        isClientView={isClientView}
        internalUsers={internalUsers}
        activityLogs={activityLogs as any}
        reportPublished={Boolean((campaign as any).reportPublished)}
        reportPublishedAt={(campaign as any).reportPublishedAt ? new Date((campaign as any).reportPublishedAt).toISOString() : null}
        insightCommentary={(campaign as any).insightCommentary ?? null}
        campaignLearnings={(campaign as any).campaignLearnings ?? null}
        recommendation={(campaign as any).recommendation ?? null}
        finalClosedCost={finalClosedCost}
        financeFeeType={campaign.financeFeeType}
        financeRetainerFee={campaign.financeRetainerFee}
        financeAgencyFeePercent={campaign.financeAgencyFeePercent}
        clientInvoices={clientInvoices.map((inv) => ({
          id: inv.id,
          invoiceNumber: inv.invoiceNumber,
          invoiceRaisedAt: inv.invoiceRaisedAt ? new Date(inv.invoiceRaisedAt).toISOString() : null,
          invoiceAmount: inv.invoiceAmount,
          amountReceived: inv.amountReceived,
          receivedAt: inv.receivedAt ? new Date(inv.receivedAt).toISOString() : null,
          paymentTerms: inv.paymentTerms,
          remark: inv.remark,
        }))}
      />
    </div>
  );
}
