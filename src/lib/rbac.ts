import { COMMERCIAL_APPROVER_ROLES, INTERNAL_COST_ROLES, type Role } from "@/lib/constants";

// Single build/testing account with every exact-role gate in the app
// bypassed. This app's roles are exclusive, not hierarchical (Campaign
// Manager-only, IR Manager-only, Brand Solutions-only checks don't nest
// under CXO), so a real "above CXO, no restrictions" account needs an
// explicit override rather than a role value — checked by user id (stable
// across name/email edits) at every gate that would otherwise block her.
// jiya.bhagat@theboredmonkey.com, id confirmed via the Users table.
const SUPERADMIN_USER_IDS = new Set<string>(["8d508989-0d07-47e4-a263-f111d7e2052d"]);
export function isSuperAdmin(userId: string | null | undefined): boolean {
  return Boolean(userId && SUPERADMIN_USER_IDS.has(userId));
}

// TEMPORARY (2026-11-20): while Campaign Managers enter all their existing
// campaigns, they get the same campaign-level bypass as the superadmin
// account: every shortlist, pricing, client-side (approve/reject/negotiate,
// script/content approval), onboarding and execution action, plus campaign
// details, team and client invoices. Not deleting campaigns or escalations.
// Flip this to false to switch it off again.
export const CM_FULL_CAMPAIGN_ACCESS = false; // switched off 2026-11-27: back to original CM access

export function hasCampaignOverride(user: { id: string | null | undefined; role: Role | string | null | undefined }): boolean {
  return isSuperAdmin(user.id) || (CM_FULL_CAMPAIGN_ACCESS && user.role === "CAMPAIGN_MANAGER");
}

export function isClient(role: Role) {
  return role === "CLIENT";
}

export function isInternal(role: Role) {
  return !isClient(role);
}

export function canSeeInternalCost(role: Role) {
  return INTERNAL_COST_ROLES.includes(role);
}

// Who can approve a pending locked-quote reopen request (Step 13) — Brand
// Solutions, a different person from the Campaign Manager who requested it
// (see COMMERCIAL_APPROVER_ROLES in constants.ts for why).
export function canApproveCommercialEdit(role: Role) {
  return COMMERCIAL_APPROVER_ROLES.includes(role);
}

export function canEditShortlistAndStatus(role: Role) {
  return role !== "CLIENT";
}

// Per spec Page Permissions: on the Onboarded table, day-to-day execution
// (product/script/content status, deliverables, live links, deadlines,
// requesting/resuming a pause) belongs exclusively to whoever is assigned
// as that specific creator's POC (assignCreatorPOC, Campaign-Manager-set) —
// not to a role in general. Brand Solutions/IR Manager/CXO get "View all"
// on that same page, Campaign Manager's own distinct grant there is
// deadline/SPOC/pause-confirm (see confirmPause, unaffected by this), and a
// creator with no POC assigned yet simply can't be executed on until one is
// — that's a real workflow requirement, not an oversight. superAdmin still
// bypasses this like every other gate in the app.
export function isCreatorPOC(userId: string, creator: { pocUserId: string | null }): boolean {
  return Boolean(creator.pocUserId && creator.pocUserId === userId);
}

// Per spec Page Permissions: Shortlisting row creation/editing (adding a
// creator, its socials/deliverables/internal cost/etc.) belongs to IR
// Executive and IR Intern only — "Create and edit, own rows" / "own and
// Intern rows". Campaign Manager only vets/prices via canSetCommercials
// (their Shortlisting grant is "Vet, price and publish", not row editing).
// Brand Solutions is "View published rows only". CXO is "Not available" —
// locked out entirely, not even read access to this specific page.
export function canOperateShortlist(role: Role) {
  return role === "IR_EXECUTIVE" || role === "IR_INTERN";
}

// AI-team logins carry role "CXO" in the session (auth.ts maps AI -> CXO)
// but keep realRole "AI". They get the IR team's shortlist rights on top of
// the CXO view; real CXOs don't.
export function isAiLogin(user: unknown): boolean {
  return (user as { realRole?: string } | null)?.realRole === "AI";
}

// Campaign Manager exclusively sets/edits Campaign Commercials and Pricing —
// not CXO, Brand Solutions, or IR Manager, even though they can view it (see
// canSeeInternalCost). Narrowed from the earlier 4-role set per spec.
export function canSetCommercials(role: Role) {
  return role === "CAMPAIGN_MANAGER";
}

// Who can assign/reassign a creator's POC (Shortlist and Onboarding tables):
// the Campaign Manager and the IR Manager.
export function canAssignCreatorPOC(role: Role) {
  return role === "CAMPAIGN_MANAGER" || role === "IR_MANAGER";
}

// Who can see the /pricing-queue page (and its Sidebar link) — a read-only
// worklist of rows waiting to be priced, not the pricing action itself.
// Deliberately separate from canSetCommercials: IR Manager needs visibility
// into what's stuck waiting on a Campaign Manager (they own escalations —
// see assignEscalationOwner/claimEscalation — and the SLA sweep already
// pings them when a row sits 48h+ unpriced), but still can't set Quoted/
// Final Cost themselves — that stays Campaign-Manager-exclusive above.
export function canViewPricingQueue(role: Role) {
  return canSetCommercials(role) || role === "IR_MANAGER" || role === "BRAND_SOLUTIONS" || role === "CXO";
}

// Sidebar link to /pricing-queue (added 2026-12-03 from the role wireframes):
// shown only to the Campaign Manager (who prices) and the IR Manager (who
// watches the backlog). Brand Solutions and CXO keep page access by URL
// (canViewPricingQueue) but get no link, as in the wireframes.
export function canSeePricingQueueLink(role: Role) {
  return role === "CAMPAIGN_MANAGER" || role === "IR_MANAGER";
}

// Step 7's Time Analytics page — stage-duration reporting (pricing wait,
// time to onboard, time to go live). Same audience as Pricing Queue (which
// already includes CXO) plus IR Executive, since this is oversight/
// bottleneck reporting rather than a worklist tied to one action a single
// role performs.
export function canViewTimeAnalytics(role: Role) {
  return canViewPricingQueue(role) || role === "IR_EXECUTIVE";
}

// IR Intern: works shortlisting/onboarding rows like an IR Executive, and
// sees full cost/margin same as everyone internal, but never approves or
// sets commercials.
export function isIntern(role: Role) {
  return role === "IR_INTERN";
}

// CXO and IR Manager are the only org-wide, unscoped roles (spec Gate G13 /
// Read Me: "The IR Manager and CXO are the only unscoped logins") — everyone
// else only sees the campaigns they're personally assigned to (a
// CampaignTeamMember row): Brand Solutions sees only the brands/campaigns
// they personally talk to, Campaign Managers see only the campaigns they
// personally run, and IR Executives/Interns each only see the campaigns
// they're personally on. Matches a client only seeing campaigns they have
// clientAccess to.
export function isOrgWide(role: Role) {
  // FINANCE added (sandbox audit): receivables/payables span every campaign.
  return role === "CXO" || role === "IR_MANAGER" || role === "FINANCE";
}

// Prisma `where` fragment for "which campaigns can this user see": clients
// scoped to clientAccess, CXO unscoped (sees everything), every other role
// scoped to campaigns they're a team member on. Spread this into any
// Campaign.findMany/findFirst where clause.
export function campaignVisibilityWhere(user: { id: string; role: Role }) {
  if (isClient(user.role)) return { clientAccess: { some: { clientId: user.id } } };
  if (isOrgWide(user.role)) return {};
  return { teamMembers: { some: { userId: user.id } } };
}

// Same scope, applied to an already-fetched campaign (its teamMembers/
// clientAccess must be included) — used where a single campaign is fetched
// by id and we need a not-found-style access check rather than a query filter.
export function canViewCampaign(
  user: { id: string; role: Role },
  campaign: { teamMembers: { userId: string }[]; clientAccess: { clientId: string }[] }
) {
  if (isClient(user.role)) return campaign.clientAccess.some((a) => a.clientId === user.id);
  if (isOrgWide(user.role)) return true;
  return campaign.teamMembers.some((t) => t.userId === user.id);
}

// Who can add/edit/remove User accounts (the Team admin page). CXO only —
// this is the one place a real login gets created, so it's kept to the
// single org-wide role rather than opened up to every internal role.
export function canManageTeam(role: Role) {
  return role === "CXO";
}

// Who can access the Clients page (add/edit/remove clients, grant campaign
// access). CXO plus Brand Solutions — Brand Solutions owns client intake
// (they create the campaigns those clients belong to), so they need to be
// able to add a client and grant access without going through a CXO.
// Deliberately separate from canManageTeam, which stays CXO-only (Team
// admin page, Month lock).
export function canManageClients(role: Role) {
  return role === "CXO" || role === "BRAND_SOLUTIONS";
}

// Who can open the Clients page to add a client login and grant/revoke
// which campaigns a client sees. canManageClients plus Campaign Managers
// (added 2026-12-01 at the user's request). CMs are scoped to campaigns
// they're on (campaignVisibilityWhere + a server-side check in
// setClientCampaignAccess). Deleting a client login and Client Cash stay
// on canManageClients.
export function canManageClientAccess(role: Role) {
  return canManageClients(role) || role === "CAMPAIGN_MANAGER";
}

// Who can create a new campaign — spec: Brand Solutions exclusively ("Brief
// intake" is their step 1, and Page Permissions gives them "Create and
// edit, own clients" on Campaigns while CXO gets only "View, all"; Read Me
// is explicit that CXO writes the month lock and nothing else). Campaign
// Managers and the IR team work campaigns once they exist, they don't
// originate them. Gates both the "New Campaign"
// button/link and the createCampaign server action itself.
export function canCreateCampaign(role: Role) {
  return role === "BRAND_SOLUTIONS";
}

// TEMPORARY (2026-11-20): Campaign Managers may also create new campaigns
// for now. Flip this to false to switch it off again. It only opens up
// creating a campaign (New Campaign button, /campaigns/new and the
// createCampaign action); editing the brief/header stays canCreateCampaign.
export const CM_CAN_CREATE_CAMPAIGNS = false; // switched off 2026-11-27: back to original CM access

export function canStartNewCampaign(role: Role) {
  return canCreateCampaign(role) || (CM_CAN_CREATE_CAMPAIGNS && role === "CAMPAIGN_MANAGER");
}

// Hard-deleting a campaign is far more destructive than creating one — it
// cascades to every creator, deliverable, and activity log under it, with
// no "Cancelled" undo — so it's opened up to CXO as well as Brand
// Solutions, not narrowed further than canCreateCampaign.
export function canDeleteCampaign(role: Role) {
  return role === "BRAND_SOLUTIONS" || role === "CXO";
}

// Task #19 / Page Permissions: within the Shortlisting page itself, IR
// Intern only sees rows they personally sourced ("Create and edit, own
// rows"), IR Executive sees their own rows plus any sourced by an IR Intern
// on the same campaign team ("own and Intern rows"). Every other role that
// can see the campaign at all (CM, Brand Solutions, IR Manager, CXO, Client)
// sees every row — this only narrows the two sourcing roles. Pass the
// campaign's own IR_INTERN team-member user ids (from CampaignTeamMember),
// not a global lookup, since scope is per-campaign like everything else here.
// A creator's assigned POC always sees that creator too, even if someone
// else sourced it (or it came from the historical import, which has no
// sourcedByUserId) — otherwise the POC couldn't see the onboarded creators
// they're responsible for executing.
export function filterCreatorsForShortlistScope<T extends { sourcedByUserId: string | null; pocUserId?: string | null }>(
  user: { id: string; role: Role },
  creators: T[],
  campaignInternUserIds: string[]
): T[] {
  const isMyPoc = (c: T) => Boolean(c.pocUserId && c.pocUserId === user.id);
  if (user.role === "IR_INTERN") {
    return creators.filter((c) => c.sourcedByUserId === user.id || isMyPoc(c));
  }
  if (user.role === "IR_EXECUTIVE") {
    const internIds = new Set(campaignInternUserIds);
    return creators.filter((c) => c.sourcedByUserId === user.id || (c.sourcedByUserId !== null && internIds.has(c.sourcedByUserId)) || isMyPoc(c));
  }
  return creators;
}

// The margin guardrail (brief slide 07): strip internal cost + rejection
// reasons meant for internal eyes before anything reaches a client-facing
// render, export, or email. Call this at the boundary, not ad hoc in the UI.
// Also strips the Step 13 pending-quote-edit fields (requested amount +
// reason) — that back-and-forth is an internal CM/Brand-Solutions approval
// step, not something a client should see mid-negotiation even though the
// final locked cost itself is client-facing.
const CLIENT_HIDDEN_FIELDS = [
  "pendingQuotedCostEdit",
  "pendingQuotedCostEditReason",
  "pendingQuotedCostEditRequestedByUserId",
  "pendingFinalCostEdit",
  "pendingFinalCostEditReason",
  "pendingFinalCostEditRequestedByUserId",
  // Finance and Invoicing, Section A: the client's reduced view keeps
  // payoutInvoiceRaised/Received/PaymentStatus (per that sheet's own
  // "here client sees" column list) but not the free-text Advance/Remark
  // notes, which are TBM-internal operational notes.
  "payoutAdvance",
  "payoutRemark",
  // Creator phone/email from the Shortlist: TBM-internal, never client-facing.
  "contactPhone",
  "contactEmail",
  // Which IR Executive added the creator: internal team only.
  "sourcedBy",
] as const;

export function serializeCreatorForClient<T extends { internalCost: number | null }>(
  creator: T
): Omit<T, "internalCost"> {
  const { internalCost, ...rest } = creator;
  const out = rest as any;
  for (const field of CLIENT_HIDDEN_FIELDS) delete out[field];
  return out;
}

// Gate G1: a creator row with no vet decision (Campaign Manager never
// published a quotedCost) or that's been internally rejected must never
// reach a client-facing query — filtered out here, not left to each call
// site to remember, so nothing client-facing can accidentally skip this.
export function serializeCreatorsForClient<T extends { internalCost: number | null; quotedCostPublished: boolean; status: string }>(
  creators: T[]
): Omit<T, "internalCost">[] {
  return creators.filter((c) => c.quotedCostPublished && c.status !== "REJECTED").map(serializeCreatorForClient);
}

// ---------- Reporting lines (sandbox audit, Phase 1) ----------
// Who can open the Team & turnaround page: leadership and the IR Manager,
// who oversees their Campaign Managers and IR Executives.
export function canViewTeamTurnaround(role: Role) {
  return role === "CXO" || role === "IR_MANAGER";
}
// Who can change who reports to whom. The workflow spec makes the IR Manager
// the writer of team assignment and reassignment; the CXO login writes only
// the month lock (super admin can still do it).
export function canManageReportingLines(role: Role) {
  return role === "IR_MANAGER";
}

// Money & exposure page (sandbox audit, Phase 1): every role that already
// sees internal cost, except IR Executives (they get their own dashboard).
export function canViewMoneyExposure(role: Role) {
  return canSeeInternalCost(role) && role !== "IR_EXECUTIVE";
}

// Finance ledger (sandbox audit, Phase 1): anyone who already sees internal
// cost. Each action on the page is still gated by role server-side
// (see creatorPaymentActions.ts).
export function canViewFinanceLedger(role: Role) {
  return canSeeInternalCost(role);
}

// Management homes (sandbox audit, Phase 2). New pages beside the existing
// dashboard, which is unchanged.
export function canViewLeadershipHome(role: Role) {
  return role === "CXO";
}
export function canViewIrManagerHome(role: Role) {
  return role === "IR_MANAGER" || role === "CXO";
}

// Role homes (sandbox audit, Phase 3). New pages beside the existing dashboard.
export function canViewRoleHome(role: Role) {
  // IR_EXECUTIVE added (gap build): a home with escalations and the payment
  // pipeline for their own book, beside their existing dashboard.
  return role === "CAMPAIGN_MANAGER" || role === "BRAND_SOLUTIONS" || role === "FINANCE" || role === "BUSINESS_DEVELOPMENT" || role === "IR_EXECUTIVE";
}
export function canViewClientOverview(role: Role) {
  return role === "CLIENT";
}
// Compact creator board: every internal role; cost columns follow canSeeInternalCost.
export function canViewCreatorBoard(role: Role) {
  return role !== "CLIENT" && role !== "BUSINESS_DEVELOPMENT";
}

// ---------- Gap build (role-by-role audit) ----------
// Briefs & strategy. The spec makes Brand Solutions the brief writer; the
// kept Business Development login posts briefs too. CXO reads only.
export function canViewBriefs(role: Role) {
  return role === "BUSINESS_DEVELOPMENT" || role === "BRAND_SOLUTIONS" || role === "CXO";
}
export function canPostBrief(role: Role) {
  return role === "BUSINESS_DEVELOPMENT" || role === "BRAND_SOLUTIONS";
}
export function canWorkBrief(role: Role) {
  return role === "BRAND_SOLUTIONS";
}
// Campaign gates page: internal roles on the campaign (row scope follows
// campaignVisibilityWhere, G13). Clients never see it (G9: no activity trail).
// Business Development is not on the execution side, so it is left out.
export function canViewCampaignGates(role: Role) {
  return role !== "CLIENT" && role !== "BUSINESS_DEVELOPMENT";
}
// Release for shoot / publishing and closing execution: Campaign Manager only
// (and only on campaigns they are assigned to as CM, checked in the action).
export function canReleaseDeliverables(role: Role) {
  return role === "CAMPAIGN_MANAGER";
}
// Financial sign-off before closure: the kept Finance login.
export function canFinanceSignOff(role: Role) {
  return role === "FINANCE";
}
// Cross-campaign Reporting: every login, row scope by campaignVisibilityWhere.
// Clients see published reports only; IR Interns see delivery and performance
// only, never CPV (it is built from quoted cost, G3).
export function canViewReporting(_role: Role) {
  return true;
}
export function reportingShowsCpv(role: Role) {
  return role !== "IR_INTERN";
}
// Activity & notifications page: everyone gets their notifications; the team
// activity trail is never shown to a client (G9).
export function canSeeActivityTrail(role: Role) {
  return role !== "CLIENT";
}
// Client finance view (spec step 29, Client Cash "View, own account").
export function canViewClientInvoices(role: Role) {
  return role === "CLIENT";
}
