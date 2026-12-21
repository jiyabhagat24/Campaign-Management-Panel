"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Role } from "@/lib/constants";
import { canSetCommercials, canApproveCommercialEdit, canOperateShortlist, canManageClients, canAssignCreatorPOC, isSuperAdmin, hasCampaignOverride } from "@/lib/rbac";
import { FEE_TYPE_LABELS, type FeeType, PLATFORM_SHORT_LABELS, PAYOUT_PAYMENT_STATUS_LABELS, type PayoutPaymentStatus, type Platform } from "@/lib/constants";
import {
  PLATFORM_LABELS,
  creatorKanbanColumn,
  SHORTLIST_DELIVERABLE_TYPES,
  SHORTLIST_DELIVERABLE_LABELS,
  SHORTLIST_DELIVERABLE_SOCIAL,
  SHORTLIST_TO_EXECUTION_PLATFORM,
  CLIENT_INTENT_LABELS,
  type ShortlistDeliverableType,
} from "@/lib/constants";
import StatusBadge from "@/components/StatusBadge";
import CampaignReport from "@/components/campaign/CampaignReport";
import ClientInvoicesPanel from "@/components/campaign/ClientInvoicesPanel";
import CreatorPayoutsTable, { type PayoutCreatorRow } from "@/components/finance/CreatorPayoutsTable";
import { INDIAN_LANGUAGES, CONTENT_CATEGORIES, MAJOR_INDIAN_CITIES } from "@/components/campaign/PlatformBriefsEditor";
import MultiSelectBox from "@/components/campaign/MultiSelectBox";
import TbmCreatorSearch from "@/components/campaign/TbmCreatorSearch";
import {
  addCreator,
  addDeliverable,
  updateDeliverableTitle,
  updateCreatorProductStatus,
  updateScriptStatus,
  updateScriptApprovalDeadline,
  updateContentStatus,
  clientRespondToScript,
  setCreatorClientNote,
  clientRespondToContent,
  updateVideoDraftDeadline,
  deleteDeliverable,
  addLiveLink,
  removeLiveLink,
  updateReviewLink,
  removeReviewLink,
  removeScriptLink,
  lookupInstagramProfileAction,
  lookupYoutubeChannelAction,
  refreshCreatorSocialStats,
  updateCreatorShortlist,
  publishQuotedCost,
  addShortlistDeliverable,
  deleteShortlistDeliverable,
  setCreatorClientDecision,
  assignCreatorPOC,
  updateCreatorContact,
  updateCreatorDeadline,
  requestFinalCostEdit,
  approveFinalCostEditRequest,
  rejectFinalCostEditRequest,
  rejectCreator,
  triggerPause,
  confirmPause,
  resumeFromPause,
  putCreatorOnHold,
  resumeCreatorFromHold,
  dropCreator,
  restoreDroppedCreator,
  saveCampaignReportCommentary,
  publishCampaignReport,
  unpublishCampaignReport,
  addClientInvoice,
  updateClientInvoice,
  deleteClientInvoice,
} from "@/lib/actions";
import {
  UserPlus,
  Users,
  CheckCircle2,
  FileSpreadsheet,
  Download,
  ExternalLink,
  RefreshCw,
  X,
  Plus,
  Minus,
  Tv,
  Camera,
  Video,
  Wand2,
  Loader2,
  Image as ImageIcon,
  ChevronLeft,
  ChevronRight,
  Pencil,
  History,
  AlertTriangle,
  Clock,
  Trash2,
} from "lucide-react";

export type Deliverable = {
  id: string;
  platform: string;
  title: string | null;
  status: string;
  productStatus: string | null;
  productEta?: string | Date | null;
  scriptStatus: string | null;
  scriptDocUrl: string | null;
  scriptApprovedAt?: string | Date | null;
  scriptApprovalDeadline?: string | Date | null;
  // Latest client "Request changes" note, attached server-side from the audit trail.
  scriptFeedback?: string | null;
  contentFeedback?: string | null;
  contentStatus: string | null;
  videoDraftDeadline?: string | Date | null;
  reviewLink?: string | null;
  liveLink: string | null;
  liveDate: string | Date | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares?: number | null;
  engagementRate: number | null;
  lastTrackedAt?: string | Date | null;
};

export type ActivityLogEntry = {
  id: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  meta: string | null;
  createdAt: string | Date;
};

type NegotiationRound = { id: string; roundNumber: number; proposedCost: number; proposedBy: string; note: string | null; createdAt: Date };

// Steps 28/29 — one row per invoice raised to the client. Entirely client-
// safe (no creator-level cost/margin fields) — see ClientInvoice in
// schema.prisma.
export type ClientInvoiceRow = {
  id: string;
  invoiceNumber: string | null;
  invoiceRaisedAt: string | Date | null;
  invoiceAmount: number;
  amountReceived: number;
  receivedAt: string | Date | null;
  paymentTerms: string | null;
  remark: string | null;
};

// Just a tag: which deliverable type a creator is being pitched for. The
// actual numbers/costs/client decision live once on Creator (shared, not
// per deliverable) — see the fields added below.
type ShortlistDeliverableRow = {
  id: string;
  deliverableType: string;
  executionDeliverableId: string | null;
};

// Same type pitched more than once (e.g. 3x YT Shorts) is 3 separate rows in
// the DB — collapse them into one group per type, in first-seen order, so
// the UI can show one chip with a quantity instead of one chip per unit.
function groupShortlistDeliverables(lines: ShortlistDeliverableRow[]): { type: string; ids: string[] }[] {
  const groups: { type: string; ids: string[] }[] = [];
  for (const line of lines) {
    const existing = groups.find((g) => g.type === line.deliverableType);
    if (existing) existing.ids.push(line.id);
    else groups.push({ type: line.deliverableType, ids: [line.id] });
  }
  return groups;
}

// internalCost/insightsLinks etc. are optional because the client-facing
// serializer strips internalCost, and older records may predate these fields.
export type Creator = {
  id: string;
  name: string;
  channelHandle: string;
  profileUrl: string | null;
  youtubeUrl: string | null;
  platformPrimary: string;
  followers: number | null;
  avgViews: number | null;
  engagementRate: number | null;
  youtubeSubscribers?: number | null;
  youtubeLongMedianViews?: number | null;
  youtubeLongMedianERPercent?: number | null;
  youtubeShortsMedianViews?: number | null;
  youtubeShortsMedianERPercent?: number | null;
  internalCost?: number | null;
  quotedCost: number | null;
  quotedCostPublished?: boolean;
  status: string;
  rejectionReason: string | null;
  commercialsLocked: boolean;
  insightsLinks: string | null;
  clientIntent: string | null;
  clientCounterCost: number | null;
  clientRemark: string | null;
  // Team-written notes shown to the client (Script Notes / Video Notes columns).
  scriptNote?: string | null;
  videoNote?: string | null;
  finalQuotedCost: number | null;
  clientFinalIntent: string | null;
  // Step 13 dual-approval — a pending request set by requestFinalCostEdit,
  // cleared once a (different) Brand Solutions user approves/rejects it.
  pendingFinalCostEdit?: number | null;
  pendingFinalCostEditReason?: string | null;
  pendingFinalCostEditRequestedByUserId?: string | null;
  // Finance and Invoicing, Section A (creator payouts) — payoutInvoiceRaised/
  // Received/PaymentStatus are client-visible per that sheet's reduced
  // client-facing columns; payoutAdvance/payoutRemark are TBM-only and
  // stripped in serializeCreatorForClient (rbac.ts).
  payoutInvoiceRaised?: boolean;
  payoutInvoiceReceived?: boolean;
  payoutPaymentStatus?: string;
  payoutAdvance?: string | null;
  payoutRemark?: string | null;
  rightsOfUsage: boolean;
  usageDurationDays: number | null;
  onboardedAt: string | Date | null;
  goLiveDeadline: string | Date | null;
  pocUserId: string | null;
  poc: { id: string; name: string } | null;
  // Who added this creator to the shortlist (the IR Executive / Intern who
  // sourced it, Creator.sourcedByUserId). Internal only: stripped from
  // client payloads server-side (CLIENT_HIDDEN_FIELDS).
  sourcedBy?: { id: string; name: string } | null;
  // Shortlist contact details. Internal only: stripped from client payloads
  // server-side (CLIENT_HIDDEN_FIELDS), and the columns aren't rendered for
  // a client view either.
  contactPhone?: string | null;
  contactEmail?: string | null;
  // Whose move it is next — "CLIENT" while TBM waits on a client intent
  // decision, "TBM" while the client waits on TBM's team (see ballOwner
  // writes in actions.ts: set to CLIENT when a Quoted Cost is published,
  // back to TBM the moment the client sets any decision). Drives the
  // Shortlist summary strip's pending-on counts below.
  ballOwner?: string | null;
  pauseRequestedAt?: string | Date | null;
  pauseConfirmedAt?: string | Date | null;
  pauseReason?: string | null;
  // Targeting metadata, editable inline from the Shortlist/Onboarding
  // tables — combobox of common values that also takes free text (see
  // TagDropdownCell below).
  language?: string | null;
  location?: string | null;
  category?: string | null;
  negotiationRounds: NegotiationRound[];
  deliverables: Deliverable[];
  shortlistDeliverables: ShortlistDeliverableRow[];
};

export default function CreatorKanban({
  campaignId,
  campaignName,
  campaignBrand,
  campaignStartDate,
  creators,
  role,
  currentUserId,
  aiLogin = false,
  canSeeCost,
  isClientView,
  internalUsers,
  activityLogs,
  reportPublished,
  reportPublishedAt,
  insightCommentary,
  campaignLearnings,
  recommendation,
  finalClosedCost,
  financeFeeType,
  financeRetainerFee,
  financeAgencyFeePercent,
  clientInvoices,
}: {
  campaignId: string;
  campaignName: string;
  campaignBrand: string;
  campaignStartDate: string | Date | null;
  creators: Creator[];
  role: Role;
  currentUserId?: string;
  aiLogin?: boolean;
  canSeeCost: boolean;
  isClientView: boolean;
  internalUsers: { id: string; name: string; role: string }[];
  activityLogs: ActivityLogEntry[];
  // Step 24 — Report tab commentary + publish gate. Optional so this
  // component doesn't break anywhere it's rendered without them yet.
  reportPublished?: boolean;
  reportPublishedAt?: string | null;
  insightCommentary?: string | null;
  campaignLearnings?: string | null;
  recommendation?: string | null;
  // Step 29 / Finance and Invoicing Section B — client-facing billing terms
  // (what the client pays TBM) — distinct from Creator.internalCost/
  // quotedCost, which never reach this component's client-visible props.
  // finalClosedCost is the sum of onboarded creators' Final Quoted Cost
  // (computed in campaigns/[id]/page.tsx), not Campaign.budgetQuoted.
  // clientInvoices is the Step 28 Client Cash ledger, also entirely
  // client-safe (invoice number/dates/amounts only).
  finalClosedCost?: number | null;
  financeFeeType?: string | null;
  financeRetainerFee?: number | null;
  financeAgencyFeePercent?: number | null;
  clientInvoices?: ClientInvoiceRow[];
}) {
  const [addingCreator, setAddingCreator] = useState(false);
  // Page Permissions matrix: Shortlisting is Not available (RED) for CXO —
  // they oversee via Pipeline/Reports, not by working the shortlist. Land
  // CXO on Onboarded instead of a tab they can't see.
  const [tab, setTab] = useState<"SHORTLIST" | "ONBOARDING" | "REPORT" | "FINANCE" | "FINANCE_INVOICING">(
    role === "CXO" && !isSuperAdmin(currentUserId) ? "ONBOARDING" : "SHORTLIST"
  );
  const [creatorList, setCreatorList] = useState(creators);

  useEffect(() => {
    setCreatorList(creators);
  }, [creators]);

  const handleCreatorAdded = (newCreator: Creator) => {
    setCreatorList((prev) => [newCreator, ...prev.filter((c) => c.id !== newCreator.id)]);
  };

  const handleCreatorRemoved = (id: string) => {
    setCreatorList((prev) => prev.filter((c) => c.id !== id));
  };

  // Build/testing account with every UI gate bypassed too, not just the
  // server actions — see isSuperAdmin in rbac.ts.
  const superAdmin = hasCampaignOverride({ id: currentUserId, role });

  // Step 24 — Report tab commentary + publish gate.
  const reportRouter = useRouter();
  const canEditReport = canSetCommercials(role) || superAdmin;
  const [editingReport, setEditingReport] = useState(false);
  const [insightDraft, setInsightDraft] = useState(insightCommentary ?? "");
  const [learningsDraft, setLearningsDraft] = useState(campaignLearnings ?? "");
  const [recommendationDraft, setRecommendationDraft] = useState(recommendation ?? "");
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    setInsightDraft(insightCommentary ?? "");
    setLearningsDraft(campaignLearnings ?? "");
    setRecommendationDraft(recommendation ?? "");
  }, [insightCommentary, campaignLearnings, recommendation]);

  async function saveReportCommentary() {
    setReportBusy(true);
    setReportError(null);
    try {
      await saveCampaignReportCommentary(campaignId, {
        insightCommentary: insightDraft,
        campaignLearnings: learningsDraft,
        recommendation: recommendationDraft,
      });
      setEditingReport(false);
      reportRouter.refresh();
    } catch (err: any) {
      setReportError(err?.message ?? "Failed to save.");
    } finally {
      setReportBusy(false);
    }
  }

  async function handlePublishReport() {
    setReportBusy(true);
    setReportError(null);
    try {
      await publishCampaignReport(campaignId);
      reportRouter.refresh();
    } catch (err: any) {
      setReportError(err?.message ?? "Failed to publish.");
    } finally {
      setReportBusy(false);
    }
  }

  async function handleUnpublishReport() {
    setReportBusy(true);
    setReportError(null);
    try {
      await unpublishCampaignReport(campaignId);
      reportRouter.refresh();
    } catch (err: any) {
      setReportError(err?.message ?? "Failed to unpublish.");
    } finally {
      setReportBusy(false);
    }
  }

  // A creator removed via the trash icon below gets status REJECTED
  // (see rejectCreator) — kept in the DB for history, just dropped off
  // this board. CLIENT_REJECTED is left visible since the team may still
  // need to act on/negotiate a client's rejection.
  // Page Permissions matrix: Brand Solutions gets "View published rows
  // only" on Shortlisting — an unvetted row IR just submitted (no
  // Quoted Cost published yet) isn't theirs to see. Campaign Manager/IR
  // Manager/IR Executive/IR Intern/superAdmin still see every row,
  // published or not (that's the whole point of the pricing workflow).
  const shortlist = creatorList.filter(
    (c) =>
      creatorKanbanColumn(c.status) === "SHORTLIST" &&
      c.status !== "REJECTED" &&
      c.status !== "DROPPED" &&
      (role !== "BRAND_SOLUTIONS" || superAdmin || c.quotedCostPublished)
  );
  // BLOCKED (paused-in-execution, Gate G6) stays on the Onboarding tab
  // alongside ONBOARDED — see creatorKanbanColumn in constants.ts.
  const onboarding = creatorList.filter((c) => c.status === "ONBOARDED" || c.status === "BLOCKED");
  // Dropped mid-campaign by a Campaign Manager — kept out of the live
  // Onboarding list/report/payouts, shown in their own list under it.
  const dropped = creatorList.filter((c) => c.status === "DROPPED");
  // creatorList above is local state seeded from the server props, so a
  // router.refresh() (e.g. the Report's "Refresh stats" button) doesn't
  // reach it. Overlay just the YouTube/tracking numbers from the latest
  // server props so the report updates instantly, without replacing any
  // other local edits.
  const reportOnboarding = onboarding.map((c) => {
    const fresh = creators.find((x) => x.id === c.id);
    if (!fresh) return c;
    return {
      ...c,
      deliverables: c.deliverables.map((d) => {
        const fd = fresh.deliverables.find((x) => x.id === d.id);
        return fd
          ? { ...d, views: fd.views, likes: fd.likes, comments: fd.comments, shares: fd.shares, engagementRate: fd.engagementRate, lastTrackedAt: fd.lastTrackedAt }
          : d;
      }),
    };
  });

  // Finance and Invoicing, Section A — same PayoutCreatorRow shape used
  // everywhere else, scoped to this one campaign's onboarded/blocked
  // creators.
  const payoutRows: PayoutCreatorRow[] = onboarding.map((c) => ({
    id: c.id,
    campaignId,
    name: c.name,
    deliverables: c.deliverables.map((d) => PLATFORM_SHORT_LABELS[d.platform as Platform] ?? d.platform),
    live: c.deliverables.some((d) => Boolean(d.liveLink)),
    payoutAmount: c.internalCost ?? null,
    payoutInvoiceRaised: c.payoutInvoiceRaised ?? false,
    payoutInvoiceReceived: c.payoutInvoiceReceived ?? false,
    payoutPaymentStatus: c.payoutPaymentStatus ?? "NOT_STARTED",
    payoutAdvance: c.payoutAdvance ?? null,
    payoutRemark: c.payoutRemark ?? null,
  }));

  // Shortlisting Stage sheet tab's own summary strip.
  const creatorsShared = shortlist.length;
  // "Shortlisted" = every creator the client has ever leaned positive on —
  // cumulative, so it still counts a creator once they've converted to
  // Onboarded and left the shortlist pool (an onboarded creator's
  // clientIntent stays whatever it was mid-negotiation, e.g. "NEGOTIATING",
  // since only clientFinalIntent actually triggers the ONBOARD transition —
  // so both fields are checked, plus status directly as the clearest signal
  // once they've converted). Computed over creatorList (not `shortlist`,
  // which excludes onboarded creators) so nobody drops out of the count on
  // conversion; internally REJECTED rows are excluded either way.
  const creatorsShortlisted = creatorList.filter(
    (c) =>
      c.status !== "REJECTED" &&
      (c.status === "ONBOARDED" ||
        c.status === "BLOCKED" ||
        c.clientIntent === "ONBOARD" ||
        c.clientIntent === "NEGOTIATING" ||
        c.clientFinalIntent === "ONBOARD")
  ).length;
  const quotedPrices = shortlist.map((c) => c.quotedCost).filter((n): n is number => n != null);
  const averageQuotedPrice = quotedPrices.length > 0 ? quotedPrices.reduce((s, n) => s + n, 0) / quotedPrices.length : null;
  const onboardedFromList = onboarding.length;
  // ballOwner is TBM's own bookkeeping of whose move it is next — reuse it
  // rather than re-deriving a second "who's waiting" rule from clientIntent.
  const clientIntentPending = shortlist.filter((c) => c.ballOwner === "CLIENT").length;
  const tbmInputPending = shortlist.filter((c) => c.ballOwner === "TBM").length;

  return (
    <div className="mt-8 space-y-6">
      {/* Tab Navigation */}
      <div className="flex items-center gap-2 border-b border-slate-200/80 dark:border-slate-800 pb-0.5">
        {/* Page Permissions matrix: Shortlisting is Not available (RED) for
            CXO — they don't work the shortlist, only oversee post-onboard. */}
        {(role !== "CXO" || superAdmin) && (
          <TabButton active={tab === "SHORTLIST"} onClick={() => setTab("SHORTLIST")} label="Shortlist" count={shortlist.length} />
        )}
        <TabButton active={tab === "ONBOARDING"} onClick={() => setTab("ONBOARDING")} label="Onboarded" count={onboarding.length} />
        <TabButton active={tab === "REPORT"} onClick={() => setTab("REPORT")} label="Campaign Report" />
        {/* Finance and Invoicing (TheBoredMonkey eyes only) — restricted to
            Campaign Manager + Brand Solutions only, not every canSeeCost
            role (CXO/IR Manager/IR Executive could see internal cost
            elsewhere but not this tab specifically). Never shown to a
            client. */}
        {!isClientView && (role === "CAMPAIGN_MANAGER" || role === "BRAND_SOLUTIONS" || superAdmin) && (
          <TabButton active={tab === "FINANCE_INVOICING"} onClick={() => setTab("FINANCE_INVOICING")} label="Finance and Invoicing" />
        )}
        {/* Client's own read-only Finance view (Step 29) — separate tab so
            it never mixes with the internal one above. */}
        {isClientView && <TabButton active={tab === "FINANCE"} onClick={() => setTab("FINANCE")} label="Finance" />}
      </div>

      <div className="py-2">
        {tab === "SHORTLIST" && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: "Creators Shortlisting Shared", value: String(creatorsShared) },
                { label: "Creators Shortlisted", value: String(creatorsShortlisted) },
                { label: "Average Quoted Price", value: averageQuotedPrice != null ? `₹${Math.round(averageQuotedPrice).toLocaleString("en-IN")}` : "—" },
                { label: "Onboarded from the list", value: String(onboardedFromList) },
                { label: "Client Intent Pending on", value: String(clientIntentPending) },
                { label: "TBM's Team input pending on", value: String(tbmInputPending) },
              ].map((s) => (
                <div key={s.label}>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{s.label}</p>
                  <p className="mt-1 text-base font-extrabold text-slate-900 dark:text-white">{s.value}</p>
                </div>
              ))}
            </div>
            {/* Only IR Executive/IR Intern add creators to Shortlisting per
                spec — not Campaign Manager, Brand Solutions, or CXO (see
                rbac.ts canOperateShortlist). */}
            {(canOperateShortlist(role) || superAdmin || aiLogin) && (
              <div>
                {!addingCreator ? (
                  <button
                    onClick={() => setAddingCreator(true)}
                    className="inline-flex items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 shadow-xs transition-all hover:border-indigo-500 hover:bg-indigo-50/50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-500 dark:hover:bg-indigo-950/40 dark:hover:text-indigo-400"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>+ Add Influencer to Shortlist</span>
                  </button>
                ) : (
                  <AddCreatorForm
                    campaignId={campaignId}
                    onDone={() => setAddingCreator(false)}
                    onCreatorAdded={handleCreatorAdded}
                  />
                )}
              </div>
            )}

            <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900">
              <div className="max-h-[70vh] overflow-auto scrollbar-x-hidden">
                <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                    <tr>
                      <th className="sticky left-0 top-0 z-40 w-[200px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Username</th>
                      <th className="sticky left-[200px] top-0 z-40 w-[230px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Socials</th>
                      <th className="sticky left-[430px] top-0 z-40 w-[260px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Deliverables</th>
                      <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Rights of Usage</th>
                      <th className="sticky top-0 z-30 w-[160px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Audience Size</th>
                      <th className="sticky top-0 z-30 w-[180px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Median Views</th>
                      <th className="sticky top-0 z-30 w-[150px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Median ER%</th>
                      <th className="sticky top-0 z-30 w-[120px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Insights</th>
                      <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Language</th>
                      <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Location</th>
                      <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Category</th>
                      {/* POC + contact details: internal team only, never
                          rendered for a client login (and stripped from the
                          client's data server-side). */}
                      {!isClientView && (
                        <>
                          <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Added By (IR)</th>
                          <th className="sticky top-0 z-30 w-[160px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">POC</th>
                          <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Phone</th>
                          <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Email</th>
                        </>
                      )}
                      {canSeeCost && <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Internal Cost</th>}
                      {/* Quoted Cost is the price quoted to the client, so
                          clients do see this column — only IR Intern is
                          excluded (Gate G3), not the client. */}
                      {role !== "IR_INTERN" && (
                        <th className="sticky top-0 z-30 w-[150px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Quoted Cost</th>
                      )}
                      {/* Not shown to the client — their rows are already
                          filtered to published-only, so this column would be
                          all-"Published" noise for them. */}
                      {!isClientView && role !== "IR_INTERN" && (
                        <th className="sticky top-0 z-30 w-[130px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Publish</th>
                      )}
                      <th className="sticky top-0 z-30 w-[190px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Client&apos;s Intent</th>
                      <th className="sticky top-0 z-30 w-[230px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Client&apos;s Counter Cost</th>
                      <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Client&apos;s Remark</th>
                      <th className="sticky top-0 z-30 w-[190px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Final Quoted Cost</th>
                      <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Client&apos;s Final Intent</th>
                      {canOperateShortlist(role) || canSetCommercials(role) || superAdmin || aiLogin ? (
                        <th className="sticky top-0 z-30 w-[100px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Remove</th>
                      ) : (
                        <th className="sticky top-0 z-30 w-6 border-b border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800" aria-hidden />
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium dark:divide-slate-800">
                    {shortlist.map((c) => (
                      <ShortlistCreatorRow
                        key={c.id}
                        creator={c}
                        canSeeCost={canSeeCost}
                        isClientView={isClientView}
                        role={role}
                        superAdmin={superAdmin}
                        aiLogin={aiLogin}
                        onRemove={handleCreatorRemoved}
                        internalUsers={internalUsers}
                      />
                    ))}
                    {shortlist.length === 0 && (
                      <tr>
                        <td colSpan={(canSeeCost ? 19 : 18) + (isClientView ? 0 : 4)} className="px-5 py-12 text-center text-slate-400 dark:text-slate-500">
                          <Users className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600 mb-2" />
                          <p className="text-sm font-medium">No influencers shortlisted yet.</p>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "ONBOARDING" && (
          <div className="space-y-4">
            <OnboardingSummaryStrip creators={onboarding} activityLogs={activityLogs} />
            <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900">
            <div className="max-h-[70vh] overflow-auto scrollbar-x-visible">
              <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  <tr>
                    <th className="sticky left-0 top-0 z-40 w-[200px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Username</th>
                    <th className="sticky left-[200px] top-0 z-40 w-[230px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Socials</th>
                    <th className="sticky left-[430px] top-0 z-40 w-[260px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Deliverables</th>
                    <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Rights of Usage</th>
                    <th className="sticky top-0 z-30 w-[160px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Audience Size</th>
                    <th className="sticky top-0 z-30 w-[180px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Median Views</th>
                    <th className="sticky top-0 z-30 w-[150px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Median ER%</th>
                    <th className="sticky top-0 z-30 w-[120px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Insights</th>
                    <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Language</th>
                    <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Location</th>
                    <th className="sticky top-0 z-30 w-[140px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Category</th>
                    {/* IR team/TBM eyes only — never shown to the client, see
                        canSeeCost gating on the cell below. */}
                    {canSeeCost && <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Internal Cost</th>}
                    <th className="sticky top-0 z-30 w-[190px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Final Quoted Cost</th>
                    <th className="sticky top-0 z-30 w-[160px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">POC</th>
                    <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Product Status</th>
                    <th className="sticky top-0 z-30 w-[190px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Date of Delivery</th>
                    <th className="sticky top-0 z-30 w-[280px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Script Status</th>
                    <th className="sticky top-0 z-30 w-[150px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Script Link</th>
                    <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Script Notes</th>
                    <th className="sticky top-0 z-30 w-[260px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Deadline for Script Approval</th>
                    <th className="sticky top-0 z-30 w-[270px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Video Status</th>
                    <th className="sticky top-0 z-30 w-[150px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Video Link</th>
                    <th className="sticky top-0 z-30 w-[220px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Video Notes</th>
                    <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Live Link</th>
                    <th className="sticky top-0 z-30 w-[250px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Deadline for Video Draft</th>
                    <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Deadline</th>
                    <th className="sticky top-0 z-30 w-[170px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Time Remaining</th>
                    <th className="sticky top-0 z-30 w-[190px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Last Action</th>
                    <th className="sticky top-0 z-30 w-[260px] whitespace-nowrap border-b border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800">Flag / Alert</th>
                    <th className="sticky top-0 z-30 w-6 border-b border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800" aria-hidden />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium dark:divide-slate-800">
                  {onboarding.map((c) => (
                    <OnboardingCreatorRow
                      key={c.id}
                      creator={c}
                      isClientView={isClientView}
                      internalUsers={internalUsers}
                      activityLogs={activityLogs}
                      canApproveCost={canApproveCommercialEdit(role) || superAdmin || aiLogin}
                      canSetCost={canSetCommercials(role) || superAdmin}
                      canSeeCost={canSeeCost}
                      role={role}
                      superAdmin={superAdmin}
                      canExecute={superAdmin || (!!currentUserId && c.pocUserId === currentUserId)}
                      currentUserId={currentUserId}
                    />
                  ))}
                  {onboarding.length === 0 && (
                    <tr>
                      <td colSpan={canSeeCost ? 26 : 25} className="px-5 py-12 text-center text-slate-400 dark:text-slate-500">
                        <Users className="mx-auto h-8 w-8 text-slate-300 dark:text-slate-600 mb-2" />
                        <p className="text-sm font-medium">No influencers onboarded yet.</p>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            </div>
            {dropped.length > 0 && (
              <DroppedCreatorsList creators={dropped} isClientView={isClientView} canManage={!isClientView && (role === "CAMPAIGN_MANAGER" || superAdmin)} />
            )}
          </div>
        )}

        {tab === "REPORT" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Auto-updating. Every number is pulled from what's tracked on the Onboarding page and refreshes as soon as that data changes.
              </p>
              {!isClientView && (
                <a
                  href={`/api/campaigns/${campaignId}/report`}
                  className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download CSV</span>
                </a>
              )}
            </div>

            {/* Step 24 — publish status + gate. Internal staff always see the
                live draft below regardless of publish state; a client only
                ever sees it once published. */}
            {!isClientView && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-white p-4 shadow-card dark:bg-slate-900 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      reportPublished
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {reportPublished ? "Published to client" : "Draft — not visible to client"}
                  </span>
                  {reportPublished && reportPublishedAt && (
                    <span className="text-[11px] text-slate-400 dark:text-slate-500">
                      since {new Date(reportPublishedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  )}
                </div>
                {canEditReport && (
                  <div className="flex items-center gap-2">
                    {reportError && <span className="text-xs font-medium text-rose-600 dark:text-rose-400">{reportError}</span>}
                    {reportPublished ? (
                      <button
                        onClick={handleUnpublishReport}
                        disabled={reportBusy}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:text-rose-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                      >
                        Unpublish
                      </button>
                    ) : (
                      <button
                        onClick={handlePublishReport}
                        disabled={reportBusy}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        title="Blocked until every live deliverable has had at least one tracking refresh"
                      >
                        Publish to client
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Commentary — internal always editable (Campaign Manager) /
                viewable, client only sees it once the report is published. */}
            {(!isClientView || reportPublished) && (
              <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-card dark:bg-slate-900 dark:border-slate-800">
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-sm font-bold text-slate-900 dark:text-white">Commentary</p>
                  {!isClientView && canEditReport && !editingReport && (
                    <button
                      onClick={() => setEditingReport(true)}
                      className="text-xs font-semibold text-slate-400 hover:text-indigo-600 dark:text-slate-500 dark:hover:text-indigo-400"
                    >
                      Edit
                    </button>
                  )}
                </div>
                {editingReport ? (
                  <div className="space-y-3">
                    <div>
                      <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Insight Commentary</label>
                      <textarea
                        value={insightDraft}
                        onChange={(e) => setInsightDraft(e.target.value)}
                        rows={3}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Campaign Learnings</label>
                      <textarea
                        value={learningsDraft}
                        onChange={(e) => setLearningsDraft(e.target.value)}
                        rows={3}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Recommendation</label>
                      <textarea
                        value={recommendationDraft}
                        onChange={(e) => setRecommendationDraft(e.target.value)}
                        rows={3}
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                      />
                    </div>
                    {reportError && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{reportError}</p>}
                    <div className="flex gap-2">
                      <button
                        onClick={saveReportCommentary}
                        disabled={reportBusy}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        Save
                      </button>
                      <button
                        onClick={() => {
                          setEditingReport(false);
                          setInsightDraft(insightCommentary ?? "");
                          setLearningsDraft(campaignLearnings ?? "");
                          setRecommendationDraft(recommendation ?? "");
                        }}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Insight Commentary</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{insightCommentary || "—"}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Campaign Learnings</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{campaignLearnings || "—"}</p>
                    </div>
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Recommendation</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{recommendation || "—"}</p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {isClientView && !reportPublished ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200/80 bg-white p-10 text-center shadow-card dark:bg-slate-900 dark:border-slate-800">
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">Your report isn't published yet</p>
                <p className="mt-1 max-w-xs text-xs text-slate-400 dark:text-slate-500">
                  Your Campaign Manager is still finalizing this — check back soon.
                </p>
              </div>
            ) : (
              <CampaignReport
                campaignName={campaignName}
                campaignBrand={campaignBrand}
                campaignStartDate={campaignStartDate}
                onboarding={reportOnboarding}
                campaignId={campaignId}
                canRefreshStats={!isClientView}
              />
            )}
          </div>
        )}

        {tab === "FINANCE" && (
          <div className="space-y-4">
            {/* Reduced payout status table — the "here client sees" columns
                from the Finance and Invoicing sheet: Creator / Deliverables
                / Content Status / Invoice Raised / Invoice Received /
                Payment Status, deliberately no Payout Amount, Advance, or
                Remark (those stay TBM-only). */}
            <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-card dark:bg-slate-900 dark:border-slate-800">
              <p className="px-5 pt-5 pb-3 text-sm font-bold text-slate-900 dark:text-white">Creator Payment Status</p>
              <div className="overflow-x-auto scrollbar-x-hidden">
                <table className="w-full text-left text-sm">
                  <thead className="border-t border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-400">
                    <tr>
                      {["Creator", "Deliverables", "Content Status", "Invoice Raised", "Invoice Received", "Payment Status"].map((h) => (
                        <th key={h} className="whitespace-nowrap px-5 py-2.5">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-medium dark:divide-slate-800">
                    {payoutRows.map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap px-5 py-3 font-semibold text-slate-800 dark:text-slate-200">{r.name}</td>
                        <td className="whitespace-nowrap px-5 py-3">{r.deliverables.length > 0 ? r.deliverables.join(", ") : "—"}</td>
                        <td className="whitespace-nowrap px-5 py-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                              r.live
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                                : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {r.live ? "Live" : "Not live"}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-5 py-3">{r.payoutInvoiceRaised ? "Yes" : "No"}</td>
                        <td className="whitespace-nowrap px-5 py-3">{r.payoutInvoiceReceived ? "Yes" : "No"}</td>
                        <td className="whitespace-nowrap px-5 py-3">
                          {PAYOUT_PAYMENT_STATUS_LABELS[r.payoutPaymentStatus as PayoutPaymentStatus] ?? r.payoutPaymentStatus}
                        </td>
                      </tr>
                    ))}
                    {payoutRows.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400 dark:text-slate-500">No onboarded creators yet.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <ClientInvoicesPanel
              campaignId={campaignId}
              canEdit={false}
              invoices={clientInvoices ?? []}
              finalClosedCost={finalClosedCost ?? null}
              financeFeeType={financeFeeType ?? null}
              financeRetainerFee={financeRetainerFee ?? null}
              financeAgencyFeePercent={financeAgencyFeePercent ?? null}
            />
          </div>
        )}

        {tab === "FINANCE_INVOICING" && !isClientView && (role === "CAMPAIGN_MANAGER" || role === "BRAND_SOLUTIONS" || superAdmin) && (
          <div className="space-y-6">
            <div>
              <p className="mb-2 text-sm font-bold text-slate-900 dark:text-white">
                Section A — Creator Payouts (money out)
              </p>
              <CreatorPayoutsTable rows={payoutRows} />
            </div>
            <div>
              <p className="mb-2 text-sm font-bold text-slate-900 dark:text-white">
                Section B — Client Invoicing (money in)
              </p>
              <ClientInvoicesPanel
                campaignId={campaignId}
                // Page Permissions matrix: Brand Solutions edits, CXO is
                // view-only here — canManageClients covers both roles, so
                // narrow to Brand-Solutions-only for the write right.
                canEdit={role === "BRAND_SOLUTIONS" || superAdmin}
                invoices={clientInvoices ?? []}
                finalClosedCost={finalClosedCost ?? null}
                financeFeeType={financeFeeType ?? null}
                financeRetainerFee={financeRetainerFee ?? null}
                financeAgencyFeePercent={financeAgencyFeePercent ?? null}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Small labeled number input used inside the Add Influencer dialog — keeps
// every stat field (Audience Size / Median Views / Median ER% / costs)
// visually consistent between the Instagram section and the YouTube dialog.
function NumField({
  name,
  label,
  step,
  prefix,
  onValueChange,
}: {
  name: string;
  label: string;
  step?: string;
  prefix?: string;
  onValueChange?: (raw: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">{label}</span>
      <div className="relative">
        {prefix && <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400 dark:text-slate-500">{prefix}</span>}
        <input
          name={name}
          type="number"
          step={step}
          min={0}
          onChange={onValueChange ? (e) => onValueChange(e.target.value) : undefined}
          onKeyDown={(e) => {
            // Up/Down would silently increment/decrement the value — block
            // just those, leave Left/Right (cursor movement) untouched.
            if (e.key === "ArrowUp" || e.key === "ArrowDown") e.preventDefault();
          }}
          onWheel={(e) => e.currentTarget.blur()}
          className={`w-full rounded-xl border border-slate-200 py-2 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${prefix ? "pl-6 pr-3" : "px-3"}`}
        />
      </div>
    </label>
  );
}

// Add Influencer dialog. Instagram URL auto-fills Audience Size / Median
// Views / Median ER% from the Instagram Graph API (Business Discovery) right
// in this dialog — budget given and internal cost are deal terms, not
// profile data, so those always stay manual. YouTube channel details live in
// a separate nested dialog opened via "+ Add YouTube Channel", since a
// creator may only have one of the two platforms.
function AddCreatorForm({
  campaignId,
  onDone,
  onCreatorAdded,
}: {
  campaignId: string;
  onDone: () => void;
  onCreatorAdded?: (creator: Creator) => void;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<{ id: string; name: string; addedBy: string | null } | null>(null);
  const lastFormData = useRef<FormData | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchMsg, setFetchMsg] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const lastFetchedUrl = useRef<string>("");

  const [ytFetching, setYtFetching] = useState(false);
  const [ytFetchMsg, setYtFetchMsg] = useState<{ type: "error" | "success"; text: string } | null>(null);
  const lastFetchedYoutubeUrl = useRef<string>("");

  const [showYoutubeModal, setShowYoutubeModal] = useState(false);
  const [youtubeAdded, setYoutubeAdded] = useState(false);

  const [showInstagramModal, setShowInstagramModal] = useState(false);
  const [instagramAdded, setInstagramAdded] = useState(false);

  async function handleAutoFill(rawUrl: string) {
    const url = rawUrl.trim();
    const form = formRef.current;
    if (!form || !url || url === lastFetchedUrl.current) return;
    lastFetchedUrl.current = url;

    setFetching(true);
    setFetchMsg(null);

    // Always live/cache, never a snapshot off an old campaign's Creator row
    // — Audience Size/Median Views/Median ER% change over time, so a
    // number pulled from whenever this creator was last shortlisted
    // elsewhere would just be stale. InstagramProfileCache is itself kept
    // current by the daily sync, so this is already "fetch from the real
    // source, then persist" — see lookupInstagramProfileAction.
    const result = await lookupInstagramProfileAction(url);
    setFetching(false);

    if (!result.ok) {
      setFetchMsg({ type: "error", text: result.error });
      return;
    }

    const { data } = result;
    (form.elements.namedItem("followers") as HTMLInputElement).value = String(data.followers);
    if (data.engagementRate !== null && data.engagementRate !== undefined) {
      (form.elements.namedItem("engagementRate") as HTMLInputElement).value = String(data.engagementRate);
    }
    if (data.avgViews !== null && data.avgViews !== undefined) {
      (form.elements.namedItem("avgViews") as HTMLInputElement).value = String(data.avgViews);
    }
    const handleInput = form.elements.namedItem("channelHandle") as HTMLInputElement;
    if (!handleInput.value.trim()) handleInput.value = `@${data.username}`;
    const nameInput = form.elements.namedItem("name") as HTMLInputElement;
    if (!nameInput.value.trim()) nameInput.value = data.username;
    setInstagramAdded(true);

    // Static attributes (location/language/category) — pulled from your
    // creator database the same way followers/engagement above are, filled
    // only if this form doesn't already have a value (e.g. the YouTube
    // lookup already set one first).
    const setStatic = (name: string, value: string | null | undefined) => {
      if (!value) return;
      const el = form.elements.namedItem(name) as HTMLInputElement | null;
      if (el && !el.value.trim()) el.value = value;
    };
    setStatic("location", data.location);
    setStatic("language", data.language);
    setStatic("category", data.category);

    const parts = [`${data.followers.toLocaleString("en-IN")} followers`];
    if (data.engagementRate !== null && data.engagementRate !== undefined) parts.push(`${data.engagementRate}% engagement`);
    if (data.avgViews !== null && data.avgViews !== undefined) parts.push(`${data.avgViews.toLocaleString("en-IN")} avg views`);
    const capturedLabel = data.capturedAt ? ` (captured ${new Date(data.capturedAt).toLocaleDateString("en-IN")})` : "";

    setFetchMsg({
      type: "success",
      text: `Pulled @${data.username} from your database: ${parts.join(", ")}${capturedLabel}.`,
    });
  }

  async function handleYoutubeAutoFill(rawUrl: string) {
    const url = rawUrl.trim();
    const form = formRef.current;
    if (!url) return;
    if (url === lastFetchedYoutubeUrl.current) return;
    lastFetchedYoutubeUrl.current = url;
    if (!form) return;

    setYtFetching(true);
    setYtFetchMsg(null);

    // Always live API (cached 24h, refreshed after that) — same reasoning
    // as Instagram above: subscriber/median-view numbers move, so a number
    // carried over from whenever this channel was last shortlisted on a
    // different campaign would be stale by the time it's shown here.
    // lookupYoutubeChannelAction fetches fresh and upserts the one cache
    // row for this channel — it never creates a second entry for it.
    const result = await lookupYoutubeChannelAction(url);
    setYtFetching(false);

    if (!result.ok) {
      setYtFetchMsg({ type: "error", text: result.error });
      return;
    }

    const { data } = result;
    // Auto-fill Creator Name/handle from the channel's own title/@handle —
    // same as the Instagram lookup already does — but only if the user
    // hasn't already typed something in, same rule as every other field
    // here.
    const nameInput = form.elements.namedItem("name") as HTMLInputElement | null;
    if (nameInput && !nameInput.value.trim() && data.channelTitle) nameInput.value = data.channelTitle;
    const handleInput = form.elements.namedItem("channelHandle") as HTMLInputElement | null;
    if (handleInput && !handleInput.value.trim() && data.channelHandle) handleInput.value = data.channelHandle;

    const setHidden = (name: string, value: number | null | undefined) => {
      if (value === null || value === undefined) return;
      (form.elements.namedItem(name) as HTMLInputElement).value = String(value);
    };
    setHidden("youtubeSubscribers", data.subscribers);
    setHidden("youtubeLongMedianViews", data.longMedianViews);
    setHidden("youtubeLongMedianERPercent", data.longMedianERPercent);
    setHidden("youtubeShortsMedianViews", data.shortsMedianViews);
    setHidden("youtubeShortsMedianERPercent", data.shortsMedianERPercent);
    setYoutubeAdded(true);

    // Static attributes — same "fill only if this form doesn't already have
    // a value" rule as the Instagram lookup, so whichever platform's cache
    // gets looked up first wins and the second lookup doesn't clobber it.
    const setStaticYt = (name: string, value: string | null | undefined) => {
      if (!value) return;
      const el = form.elements.namedItem(name) as HTMLInputElement | null;
      if (el && !el.value.trim()) el.value = value;
    };
    setStaticYt("location", data.location);
    setStaticYt("language", data.language);
    setStaticYt("category", data.category);

    const parts: string[] = [];
    if (data.subscribers !== null && data.subscribers !== undefined) parts.push(`${data.subscribers.toLocaleString("en-IN")} subscribers`);
    if (data.longMedianViews !== null && data.longMedianViews !== undefined) parts.push(`${data.longMedianViews.toLocaleString("en-IN")} long-form median views`);
    if (data.shortsMedianViews !== null && data.shortsMedianViews !== undefined) parts.push(`${data.shortsMedianViews.toLocaleString("en-IN")} Shorts median views`);

    setYtFetchMsg({
      type: "success",
      text: parts.length
        ? `Pulled from YouTube${(result as { stale?: boolean }).stale ? " (cached)" : ""}: ${parts.join(", ")}.`
        : "Fetched the channel, but it has no recent uploads to estimate median views/ER from yet.",
    });
  }

  function clearInstagramFields() {
    const form = formRef.current;
    if (form) {
      ["profileUrl", "followers", "avgViews", "engagementRate"].forEach((n) => {
        const el = form.elements.namedItem(n) as HTMLInputElement | null;
        if (el) el.value = "";
      });
    }
    lastFetchedUrl.current = "";
    setFetchMsg(null);
    setInstagramAdded(false);
  }

  function clearYoutubeFields() {
    const form = formRef.current;
    if (form) {
      ["youtubeUrl", "youtubeSubscribers", "youtubeLongMedianViews", "youtubeLongMedianERPercent", "youtubeShortsMedianViews", "youtubeShortsMedianERPercent"].forEach((n) => {
        const el = form.elements.namedItem(n) as HTMLInputElement | null;
        if (el) el.value = "";
      });
    }
    lastFetchedYoutubeUrl.current = "";
    setYtFetchMsg(null);
    setYoutubeAdded(false);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 dark:bg-black/60" onClick={onDone}>
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 dark:bg-slate-900 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Add Influencer to Shortlist</h3>
          <button type="button" onClick={onDone} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <TbmCreatorSearch
          campaignId={campaignId}
          onAdded={(created) => {
            created.forEach((c) => onCreatorAdded?.(c as Creator));
            router.refresh();
          }}
        />

        <form
          ref={formRef}
          onSubmit={async (e) => {
            e.preventDefault();
            if (saving) return;
            const form = formRef.current;
            if (!form) return;
            const fd = new FormData(form);
            if (!fd.get("platformPrimary")) {
              const pitchedTypes = fd.getAll("deliverables") as ShortlistDeliverableType[];
              const primaryType = pitchedTypes[0];
              fd.set("platformPrimary", primaryType ? SHORTLIST_TO_EXECUTION_PLATFORM[primaryType] : "INSTAGRAM_REEL");
            }
            // No more manual @handle box — derive it instead of asking for
            // it twice. The Instagram auto-fill lookup already writes a
            // real handle into the hidden field on success; if that never
            // ran (no Instagram URL, or the paste didn't match a known
            // pattern), fall back to pulling it straight out of whichever
            // profile URL was pasted, and only as a last resort — no URL
            // entered at all — slugify the creator's name.
            if (!String(fd.get("channelHandle") ?? "").trim()) {
              const igHandle = String(fd.get("profileUrl") ?? "").match(/instagram\.com\/([^/?#]+)/i)?.[1];
              const ytHandle = String(fd.get("youtubeUrl") ?? "").match(/youtube\.com\/@([^/?#]+)/i)?.[1];
              const nameSlug = String(fd.get("name") ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
              fd.set("channelHandle", igHandle ? `@${igHandle}` : ytHandle ? `@${ytHandle}` : nameSlug ? `@${nameSlug}` : "");
            }
            lastFormData.current = fd;
            setSaving(true);
            setSaveError(null);
            setDuplicate(null);
            try {
              const result = await addCreator(campaignId, fd);
              if (result && "duplicate" in result && result.duplicate) {
                setDuplicate(result.duplicate);
                return;
              }
              if (result && onCreatorAdded) {
                onCreatorAdded(result as unknown as Creator);
              }
              router.refresh();
              onDone();
            } catch (err: any) {
              setSaveError(err?.message || "Couldn't save influencer. Please try again.");
            } finally {
              setSaving(false);
            }
          }}
          className="mt-4 space-y-5"
        >
          <div>
            <input name="name" placeholder="Creator Name" required className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:placeholder:text-slate-500" />
          </div>
          {/* No manual @handle box — derived at submit time from the
              Instagram/YouTube URL pasted below (or the name, as a last
              resort). See the onSubmit handler above. */}
          <input type="hidden" name="channelHandle" />
          {/* Static profile attributes (name/location/language/category) —
              never shown as inputs on this form itself, just carried
              through from whichever cache (Instagram/YouTube) already had
              them captured for this exact username/channel, so a creator
              who's been shortlisted on an earlier campaign doesn't need
              these re-typed here. Populated by handleAutoFill/
              handleYoutubeAutoFill below; if neither cache has them yet,
              these stay blank and get filled in the normal way afterward
              from the Shortlist table's Language/Location/Category
              dropdowns, which then feed back into the cache for next time
              (see syncCreatorStaticProfileToCache in actions.ts). */}
          <input type="hidden" name="location" />
          <input type="hidden" name="language" />
          <input type="hidden" name="category" />

          {/* Budget given (quotedCost) removed from this form on purpose —
              that's the cost the Campaign Manager quotes to the client, so
              it's only ever set from the shortlist table, and only by a
              Campaign Manager (see updateCreatorShortlist in actions.ts). */}
          <NumField name="internalCost" label="Internal cost" prefix="₹" />

          <div>
            <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Deliverables to pitch</p>
            <div className="flex flex-wrap gap-2">
              {SHORTLIST_DELIVERABLE_TYPES.map((type) => (
                <label key={type} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer hover:border-indigo-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
                  <input type="checkbox" name="deliverables" value={type} className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 dark:border-slate-600" />
                  <span>{SHORTLIST_DELIVERABLE_LABELS[type]}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-dashed border-slate-300 p-4 dark:border-slate-700">
            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-pink-600 dark:text-pink-400">
                <Camera className="h-3.5 w-3.5" />
                <span>Instagram</span>
              </p>
              {instagramAdded ? (
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Profile added</span>
                  </span>
                  <button type="button" onClick={() => setShowInstagramModal(true)} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Edit</button>
                  <button type="button" onClick={clearInstagramFields} className="text-xs font-semibold text-rose-600 hover:underline dark:text-rose-400">Remove</button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowInstagramModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Instagram Profile</span>
                </button>
              )}
            </div>
          </div>

          {/* Nested Instagram dialog — same collapsed/expand-into-modal
              pattern as YouTube below. Fields stay mounted (hidden via CSS,
              never unmounted) so values survive closing/reopening and still
              submit as part of the outer form. */}
          <div
            className={`fixed inset-0 z-[60] items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 dark:bg-black/60 ${showInstagramModal ? "flex" : "hidden"}`}
            onClick={() => setShowInstagramModal(false)}
          >
            <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 dark:bg-slate-900 dark:border-slate-800" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
                <h4 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                  <Camera className="h-4 w-4 text-pink-600 dark:text-pink-400" />
                  <span>Instagram Profile</span>
                </h4>
                <button type="button" onClick={() => setShowInstagramModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-4 space-y-3">
                <div className="relative">
                  <input
                    name="profileUrl"
                    placeholder="Paste Instagram profile URL"
                    onChange={(e) => { if (e.target.value.trim()) setInstagramAdded(true); }}
                    onBlur={(e) => handleAutoFill(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAutoFill((e.target as HTMLInputElement).value);
                      }
                    }}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 pr-8 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:placeholder:text-slate-500"
                  />
                  {fetching && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-indigo-500" />}
                  {!fetching && (
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2" title="Auto-fills on blur from Instagram">
                      <Wand2 className="h-3.5 w-3.5 text-slate-300 dark:text-slate-600" />
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <NumField name="followers" label="Audience Size" onValueChange={(v) => v.trim() && setInstagramAdded(true)} />
                  <NumField name="avgViews" label="Median Views" onValueChange={(v) => v.trim() && setInstagramAdded(true)} />
                  <NumField name="engagementRate" label="Median ER%" step="0.01" onValueChange={(v) => v.trim() && setInstagramAdded(true)} />
                </div>
                {fetchMsg && (
                  <p className={`text-xs ${fetchMsg.type === "error" ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                    {fetchMsg.text}
                  </p>
                )}
              </div>
              <div className="mt-5 flex justify-end">
                <button type="button" onClick={() => setShowInstagramModal(false)} className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700">Done</button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-dashed border-slate-300 p-4 dark:border-slate-700">
            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                <Tv className="h-3.5 w-3.5" />
                <span>YouTube</span>
              </p>
              {youtubeAdded ? (
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Channel added</span>
                  </span>
                  <button type="button" onClick={() => setShowYoutubeModal(true)} className="text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400">Edit</button>
                  <button type="button" onClick={clearYoutubeFields} className="text-xs font-semibold text-rose-600 hover:underline dark:text-rose-400">Remove</button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowYoutubeModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add YouTube Channel</span>
                </button>
              )}
            </div>
          </div>

          {/* Nested YouTube dialog. Its fields stay mounted (just hidden via
              CSS, never unmounted) so values survive closing/reopening and
              still submit as part of the outer form. */}
          <div
            className={`fixed inset-0 z-[60] items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 dark:bg-black/60 ${showYoutubeModal ? "flex" : "hidden"}`}
            onClick={() => setShowYoutubeModal(false)}
          >
            <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 dark:bg-slate-900 dark:border-slate-800" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
                <h4 className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-white">
                  <Tv className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                  <span>YouTube Channel</span>
                </h4>
                <button type="button" onClick={() => setShowYoutubeModal(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-4 space-y-3">
                <div className="relative">
                  <input
                    name="youtubeUrl"
                    placeholder="Paste YouTube channel URL"
                    onChange={(e) => { if (e.target.value.trim()) setYoutubeAdded(true); }}
                    onBlur={(e) => handleYoutubeAutoFill(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleYoutubeAutoFill((e.target as HTMLInputElement).value);
                      }
                    }}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 pr-8 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:placeholder:text-slate-500"
                  />
                  {ytFetching && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-indigo-500" />}
                  {!ytFetching && (
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2" title="Auto-fills on blur from YouTube">
                      <Wand2 className="h-3.5 w-3.5 text-slate-300 dark:text-slate-600" />
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <NumField name="youtubeSubscribers" label="Audience Size" onValueChange={(v) => v.trim() && setYoutubeAdded(true)} />
                  <NumField name="youtubeLongMedianViews" label="Median Views (Long)" onValueChange={(v) => v.trim() && setYoutubeAdded(true)} />
                  <NumField name="youtubeLongMedianERPercent" label="Median ER% (Long)" step="0.01" onValueChange={(v) => v.trim() && setYoutubeAdded(true)} />
                  <NumField name="youtubeShortsMedianViews" label="Median Views (Shorts)" onValueChange={(v) => v.trim() && setYoutubeAdded(true)} />
                  <NumField name="youtubeShortsMedianERPercent" label="Median ER% (Shorts)" step="0.01" onValueChange={(v) => v.trim() && setYoutubeAdded(true)} />
                </div>
                {ytFetchMsg && (
                  <p className={`text-xs ${ytFetchMsg.type === "error" ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                    {ytFetchMsg.text}
                  </p>
                )}
              </div>
              <div className="mt-5 flex justify-end">
                <button type="button" onClick={() => setShowYoutubeModal(false)} className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700">Done</button>
              </div>
            </div>
          </div>

          {saveError && (
            <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">{saveError}</p>
          )}

          {duplicate && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800 dark:bg-amber-950/40">
              <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                <strong>{duplicate.name}</strong> is already on this campaign&apos;s shortlist
                {duplicate.addedBy ? ` (added by ${duplicate.addedBy})` : ""} — this looks like a duplicate.
              </p>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  if (!lastFormData.current) return;
                  setSaving(true);
                  setSaveError(null);
                  try {
                    const result = await addCreator(campaignId, lastFormData.current, true);
                    if (result && onCreatorAdded) {
                      onCreatorAdded(result as unknown as Creator);
                    }
                    router.refresh();
                    onDone();
                  } catch (err: any) {
                    setSaveError(err?.message || "Couldn't save influencer. Please try again.");
                  } finally {
                    setSaving(false);
                  }
                }}
                className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Force Allow
              </button>
            </div>
          )}

          <div className="flex items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving Influencer...</span>
                </>
              ) : (
                <span>Save Influencer</span>
              )}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onDone}
              className="rounded-xl px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function TabButton({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <button
      onClick={onClick}
      className={`relative flex items-center gap-2 px-4 py-3 text-xs font-bold transition-all ${
        active ? "text-indigo-600 dark:text-indigo-400 font-bold" : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
      }`}
    >
      <span>{label}</span>
      {typeof count === "number" && (
        <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${active ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300" : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"}`}>
          {count}
        </span>
      )}
      {active && <span className="absolute bottom-0 left-0 right-0 h-0.5 rounded-t-full bg-indigo-600" />}
    </button>
  );
}

// Short label for stacking multiple deliverables' controls in one cell
// (e.g. Production/Scripting columns) — mirrors the IG/YT labels already
// used for Audience Size / Median Views in the Shortlist table.
function platformShortLabel(platform: string): string {
  if (platform === "YOUTUBE_SHORTS") return "YTS";
  if (platform.startsWith("YOUTUBE")) return "YT";
  if (platform.startsWith("INSTAGRAM")) return "IG";
  return platform.slice(0, 3).toUpperCase();
}

// When href is given, the badge is a clickable link out to the creator's
// actual profile (Instagram/YouTube) instead of a static label.
function PlatformBadge({ platform, href }: { platform: string; href?: string | null }) {
  const p = platform.toUpperCase();
  const Wrapper = href ? "a" : "span";
  const linkProps = href ? { href, target: "_blank", rel: "noreferrer" } : {};

  if (p.includes("YOUTUBE")) {
    return (
      <Wrapper {...linkProps} className={`inline-flex items-center gap-1.5 rounded-lg bg-rose-50 border border-rose-200/80 px-2.5 py-1 text-xs font-bold text-rose-700 dark:bg-rose-950/50 dark:border-rose-800/80 dark:text-rose-300 ${href ? "hover:border-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/60 cursor-pointer" : ""}`}>
        <Tv className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" />
        <span>YouTube</span>
      </Wrapper>
    );
  }
  if (p.includes("INSTAGRAM")) {
    return (
      <Wrapper {...linkProps} className={`inline-flex items-center gap-1.5 rounded-lg bg-pink-50 border border-pink-200/80 px-2.5 py-1 text-xs font-bold text-pink-700 dark:bg-pink-950/50 dark:border-pink-800/80 dark:text-pink-300 ${href ? "hover:border-pink-400 hover:bg-pink-100 dark:hover:bg-pink-900/60 cursor-pointer" : ""}`}>
        <Camera className="h-3.5 w-3.5 text-pink-600 dark:text-pink-400" />
        <span>Instagram</span>
      </Wrapper>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300">
      <Video className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
      <span>{PLATFORM_LABELS[platform as keyof typeof PLATFORM_LABELS] ?? platform}</span>
    </span>
  );
}

// Renders every deliverable pitch row for one creator, one <tr> per
// ShortlistDeliverable (or a single "no deliverables yet" row for creators
// added before this feature existed, so nothing silently disappears).
// One row per creator. Deliverables (Reel/YT Shorts/etc.) render as removable
// tags in a single cell rather than separate rows — Audience Size/Median
// Views/Median ER%/costs/client decision are one shared set of numbers per
// creator, not broken out per deliverable type.
function ShortlistCreatorRow({
  creator,
  canSeeCost,
  isClientView,
  role,
  superAdmin = false,
  aiLogin = false,
  onRemove,
  internalUsers = [],
}: {
  creator: Creator;
  canSeeCost: boolean;
  isClientView: boolean;
  role: Role;
  superAdmin?: boolean;
  aiLogin?: boolean;
  onRemove?: (id: string) => void;
  internalUsers?: { id: string; name: string; role: string }[];
}) {
  const [showInsights, setShowInsights] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const router = useRouter();

  // Optimistic local copy of the deliverable tags, so the +/- stepper below
  // reflects a click immediately instead of waiting on a full-page
  // router.refresh() round trip (that round trip refetches the entire
  // campaign — every creator's every field — just to show one row's count
  // change, which was the actual source of the "takes forever" lag).
  // Re-synced whenever the server's own copy changes (a real refresh, or
  // another edit on this row).
  const [localDeliverables, setLocalDeliverables] = useState<ShortlistDeliverableRow[]>(creator.shortlistDeliverables);
  useEffect(() => {
    setLocalDeliverables(creator.shortlistDeliverables);
  }, [creator.shortlistDeliverables]);

  // Same optimistic-first pattern as the deliverable stepper above — clicking
  // Publish should flip to the "Published" badge immediately, not after a
  // full-page router.refresh() round trip. Resets once the server's own
  // quotedCostPublished value actually changes, so it never gets stuck
  // showing a stale optimistic state.
  const [publishedOverride, setPublishedOverride] = useState<boolean | null>(null);
  useEffect(() => {
    setPublishedOverride(null);
  }, [creator.quotedCostPublished]);
  const isPublished = publishedOverride ?? creator.quotedCostPublished;

  async function handlePublish() {
    setPublishedOverride(true);
    try {
      const result: any = await publishQuotedCost(creator.id);
      if (result?.error) {
        window.alert(result.error);
        setPublishedOverride(null);
      }
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to publish this cost.");
      setPublishedOverride(null);
    }
  }

  // Every inline edit below saves via a server action directly (not a <form
  // action>), so Next.js won't auto-refresh this page's data on its own even
  // though the action revalidates the path server-side — wrap every save so
  // the row reflects the change immediately instead of needing a manual
  // browser refresh. Preserves the resolved value (callers check .error).
  function withRefresh<T>(p: Promise<T>): Promise<T> {
    return p
      .then((r: any) => {
        if (r && typeof r === "object" && r.error) {
          window.alert(r.error);
        } else {
          router.refresh();
        }
        return r;
      })
      .catch((err: any) => {
        // Most withRefresh(...) call sites are fire-and-forget (an onChange
        // handler that doesn't await/catch), so a rejected promise here
        // would otherwise vanish silently. Alerting inside withRefresh
        // itself guarantees it's seen regardless of whether the caller
        // bothers to catch it too.
        window.alert(err?.message ?? "Something went wrong — that didn't save.");
        throw err;
      });
  }

  // Optimistic +1/-1 on the deliverable stepper — updates localDeliverables
  // immediately, then saves in the background. No router.refresh() on the
  // happy path (that's the whole point); only a genuine error triggers one,
  // to resync local state with whatever's actually in the database.
  async function bumpDeliverable(type: ShortlistDeliverableType, delta: 1 | -1) {
    if (delta === 1) {
      const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setLocalDeliverables((prev) => [...prev, { id: tempId, deliverableType: type, executionDeliverableId: null }]);
      try {
        const result: any = await addShortlistDeliverable(creator.id, type);
        if (result?.error) {
          window.alert(result.error);
          setLocalDeliverables((prev) => prev.filter((l) => l.id !== tempId));
        }
      } catch (err: any) {
        window.alert(err?.message ?? "Failed to add this deliverable.");
        setLocalDeliverables((prev) => prev.filter((l) => l.id !== tempId));
      }
    } else {
      const group = groupShortlistDeliverables(localDeliverables).find((g) => g.type === type);
      const idToRemove = group?.ids[group.ids.length - 1];
      if (!idToRemove) return;
      setLocalDeliverables((prev) => prev.filter((l) => l.id !== idToRemove));
      if (idToRemove.startsWith("temp-")) return; // never persisted — nothing to delete server-side
      try {
        const result: any = await deleteShortlistDeliverable(idToRemove);
        if (result?.error) {
          window.alert(result.error);
          router.refresh();
        }
      } catch (err: any) {
        window.alert(err?.message ?? "Failed to remove this deliverable.");
        router.refresh();
      }
    }
  }

  async function handleRefreshStats() {
    setRefreshing(true);
    setRefreshMsg(null);
    const result = await refreshCreatorSocialStats(creator.id);
    setRefreshing(false);
    if (!result.changed) {
      // YouTube creators: the real YouTube error beats the IG-cache miss on their channel name.
      const err = creator.youtubeUrl ? (result.ytError ?? result.igError) : (result.igError ?? result.ytError);
      setRefreshMsg(err ?? "Already up to date.");
      return;
    }
    const summary = result.changes
      .map((c) => {
        const delta = (c.after ?? 0) - (c.before ?? 0);
        const arrow = delta > 0 ? "↑" : delta < 0 ? "↓" : "→";
        return `${c.field}: ${(c.before ?? 0).toLocaleString("en-IN")} ${arrow} ${(c.after ?? 0).toLocaleString("en-IN")}`;
      })
      .join(", ");
    setRefreshMsg(summary);
    router.refresh();
  }

  // Only show the social that's actually relevant — i.e. the creator has at
  // least one tagged deliverable on that platform. A creator pitched only
  // for YT Shorts shouldn't show their Instagram handle here, even though
  // channelHandle is always stored.
  const hasInstagramDeliverable = creator.shortlistDeliverables.some(
    (d) => SHORTLIST_DELIVERABLE_SOCIAL[d.deliverableType as keyof typeof SHORTLIST_DELIVERABLE_SOCIAL] === "INSTAGRAM"
  );
  // YouTube long-form (Dedicated/Integrated/Conceptual) and Shorts have
  // different median views/ER — tracked separately — but share the same
  // subscriber count, so they're split for that purpose only.
  const hasYoutubeLongDeliverable = creator.shortlistDeliverables.some((d) => d.deliverableType === "YT_DEDICATED" || d.deliverableType === "YT_INTEGRATED" || d.deliverableType === "YT_CONCEPTUAL");
  const hasYoutubeShortsDeliverable = creator.shortlistDeliverables.some((d) => d.deliverableType === "YT_SHORTS");
  const hasYoutubeDeliverable = hasYoutubeLongDeliverable || hasYoutubeShortsDeliverable;
  // No deliverables tagged yet — fall back to showing whatever's filled in,
  // so the column isn't empty while someone's still setting the creator up.
  const noDeliverablesYet = creator.shortlistDeliverables.length === 0;
  const showInstagram = noDeliverablesYet ? Boolean(creator.channelHandle) : hasInstagramDeliverable;
  const showYoutube = noDeliverablesYet ? Boolean(creator.youtubeUrl) : hasYoutubeDeliverable;
  const showYoutubeLong = noDeliverablesYet ? Boolean(creator.youtubeUrl) : hasYoutubeLongDeliverable;
  const showYoutubeShorts = noDeliverablesYet ? false : hasYoutubeShortsDeliverable;

  // Usage Expiry Date = Content Live Date + Usage Duration. Content Live
  // Date is the earliest go-live date across this creator's tracked
  // deliverables (there's one shared Rights of Usage per creator, not per
  // deliverable) — null until at least one deliverable has actually gone
  // live, since there's nothing to count the usage window from yet.
  const liveDates = creator.deliverables.map((d) => d.liveDate).filter((d): d is string | Date => Boolean(d)).map((d) => new Date(d));
  const earliestLiveDate = liveDates.length ? new Date(Math.min(...liveDates.map((d) => d.getTime()))) : null;
  let usageExpiry: Date | null = null;
  if (creator.rightsOfUsage && creator.usageDurationDays && earliestLiveDate) {
    usageExpiry = new Date(earliestLiveDate);
    usageExpiry.setDate(usageExpiry.getDate() + creator.usageDurationDays);
  }
  const usageExpired = usageExpiry ? usageExpiry.getTime() < Date.now() : false;

  let links: string[] = [];
  try {
    links = creator.insightsLinks ? JSON.parse(creator.insightsLinks) : [];
  } catch {
    links = [];
  }

  return (
    <tr className="group hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
      <td className="sticky left-0 z-10 w-[200px] min-w-[200px] max-w-[200px] whitespace-nowrap overflow-hidden text-ellipsis border-b border-slate-100 bg-white px-5 py-4 font-bold text-slate-900 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-white dark:group-hover:bg-slate-800">
        <span className="block truncate">{creator.name}</span>
        <div className="truncate text-xs text-slate-400 dark:text-slate-500 font-medium">{creator.channelHandle}</div>
      </td>
      <td className="sticky left-[200px] z-10 w-[230px] min-w-[230px] max-w-[230px] border-b border-slate-100 bg-white px-5 py-4 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:group-hover:bg-slate-800">
        <div className="flex flex-col gap-1">
          {/* Same two-line format for every creator: top line is "@handle"
              linking to the Instagram profile, bottom line is "YouTube"
              linking to the YouTube channel — like mrbeast's row. For a
              YouTube-primary creator whose Instagram was detected from their
              YT description (a different handle than channelHandle), the
              top line shows that real Instagram handle instead of
              channelHandle, so the displayed @text always matches where it
              actually links. */}
          {(() => {
            const isYoutubePrimary = creator.platformPrimary === "YOUTUBE_LONG" || creator.platformPrimary === "YOUTUBE_SHORTS";
            const instagramHandleFromUrl = creator.profileUrl?.match(/instagram\.com\/([^/?#]+)/i)?.[1] ?? null;
            const topLineHandle = isYoutubePrimary ? (instagramHandleFromUrl ? `@${instagramHandleFromUrl}` : null) : creator.channelHandle;
            return (
              <>
                {topLineHandle &&
                  (creator.profileUrl ? (
                    <a href={creator.profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                      <span>{topLineHandle}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{topLineHandle}</span>
                  ))}
                {isYoutubePrimary && !instagramHandleFromUrl && (
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.channelHandle}</span>
                )}
                {showYoutube &&
                  (creator.youtubeUrl ? (
                    <a href={creator.youtubeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                      <span>YouTube</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-xs text-slate-400 dark:text-slate-500">YouTube (no link yet)</span>
                  ))}
              </>
            );
          })()}
          {!creator.channelHandle && !showYoutube && <span className="text-xs text-slate-400 dark:text-slate-500">—</span>}
          {!isClientView && (
            <button
              type="button"
              onClick={handleRefreshStats}
              disabled={refreshing}
              title="Pull the latest captured Followers/Subscribers/etc. into this row"
              className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-indigo-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-indigo-400"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              <span>{refreshing ? "Refreshing…" : "Refresh stats"}</span>
            </button>
          )}
          {refreshMsg && <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{refreshMsg}</span>}
        </div>
      </td>
      <td className="sticky left-[430px] z-10 w-[260px] min-w-[260px] max-w-[260px] border-b border-slate-100 bg-white px-5 py-4 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:group-hover:bg-slate-800">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Same deliverable type pitched more than once (e.g. 3x YT
              Shorts) collapses into one chip with a quantity + a +/-
              stepper, instead of one identical chip per unit. */}
          {groupShortlistDeliverables(localDeliverables).map((group) => (
            <span key={group.type} className="inline-flex items-center gap-1 rounded-lg bg-slate-100 border border-slate-200 px-2 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300">
              {SHORTLIST_DELIVERABLE_LABELS[group.type as keyof typeof SHORTLIST_DELIVERABLE_LABELS] ?? group.type}
              {group.ids.length > 1 && <span className="text-indigo-600 dark:text-indigo-400">×{group.ids.length}</span>}
              {!isClientView && (
                <span className="flex items-center">
                  <button
                    onClick={() => bumpDeliverable(group.type as (typeof SHORTLIST_DELIVERABLE_TYPES)[number], -1)}
                    title={`Remove one ${SHORTLIST_DELIVERABLE_LABELS[group.type as keyof typeof SHORTLIST_DELIVERABLE_LABELS] ?? group.type}`}
                    className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => bumpDeliverable(group.type as (typeof SHORTLIST_DELIVERABLE_TYPES)[number], 1)}
                    title={`Add one more ${SHORTLIST_DELIVERABLE_LABELS[group.type as keyof typeof SHORTLIST_DELIVERABLE_LABELS] ?? group.type}`}
                    className="text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </span>
              )}
            </span>
          ))}
          {localDeliverables.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">—</span>}
          {!isClientView && (
            <select
              defaultValue=""
              onChange={(e) => {
                const value = e.target.value;
                if (!value) return;
                e.target.value = "";
                bumpDeliverable(value as (typeof SHORTLIST_DELIVERABLE_TYPES)[number], 1);
              }}
              className="rounded-lg border border-dashed border-slate-300 bg-white px-1.5 py-1 text-xs font-semibold text-indigo-600 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-indigo-400"
            >
              <option value="">+ Add</option>
              {SHORTLIST_DELIVERABLE_TYPES.filter((type) => !localDeliverables.some((l) => l.deliverableType === type)).map((type) => (
                <option key={type} value={type}>{SHORTLIST_DELIVERABLE_LABELS[type]}</option>
              ))}
            </select>
          )}
        </div>
      </td>
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {isClientView ? (
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            <div>{creator.rightsOfUsage ? `Yes${creator.usageDurationDays ? ` (${creator.usageDurationDays}d)` : ""}` : "No"}</div>
            {creator.rightsOfUsage && creator.usageDurationDays && (
              <div className={`mt-0.5 text-[11px] font-medium ${usageExpired ? "text-rose-600 dark:text-rose-400" : "text-slate-400 dark:text-slate-500"}`}>
                {usageExpiry
                  ? `${usageExpired ? "Expired" : "Expires"} ${usageExpiry.toLocaleDateString("en-IN")}`
                  : "Expiry pending go-live"}
              </div>
            )}
          </div>
        ) : (
          <div>
            <div className="flex items-center gap-1.5">
              <select
                defaultValue={creator.rightsOfUsage ? "YES" : "NO"}
                onChange={(e) => withRefresh(updateCreatorShortlist(creator.id, { rightsOfUsage: e.target.value === "YES" }))}
                className="w-28 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="NO">No</option>
                <option value="YES">Yes</option>
              </select>
              {creator.rightsOfUsage && (
                <input
                  type="number"
                  defaultValue={creator.usageDurationDays ?? ""}
                  placeholder="days"
                  onBlur={(e) => withRefresh(updateCreatorShortlist(creator.id, { usageDurationDays: e.target.value === "" ? null : Number(e.target.value) }))}
                  className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                />
              )}
            </div>
            {creator.rightsOfUsage && creator.usageDurationDays && (
              <div className={`mt-1 text-[11px] font-medium ${usageExpired ? "text-rose-600 dark:text-rose-400" : "text-slate-400 dark:text-slate-500"}`}>
                {usageExpiry
                  ? `${usageExpired ? "Expired" : "Expires"} ${usageExpiry.toLocaleDateString("en-IN")}`
                  : "Expiry pending go-live"}
              </div>
            )}
          </div>
        )}
      </td>
      <EditableDualNumberCell
        showA={showInstagram}
        valueA={creator.followers}
        labelA="IG"
        onSaveA={(v) => updateCreatorShortlist(creator.id, { followers: v })}
        showB={showYoutube}
        valueB={creator.youtubeSubscribers}
        labelB="YT"
        onSaveB={(v) => updateCreatorShortlist(creator.id, { youtubeSubscribers: v })}
        editable={false}
      />
      <EditableMultiNumberCell
        editable={false}
        items={[
          { show: showInstagram, value: creator.avgViews, label: "IG", onSave: (v) => updateCreatorShortlist(creator.id, { avgViews: v }) },
          { show: showYoutubeLong, value: creator.youtubeLongMedianViews, label: "YTL", onSave: (v) => updateCreatorShortlist(creator.id, { youtubeLongMedianViews: v }) },
          { show: showYoutubeShorts, value: creator.youtubeShortsMedianViews, label: "YTS", onSave: (v) => updateCreatorShortlist(creator.id, { youtubeShortsMedianViews: v }) },
        ]}
      />
      <EditableMultiNumberCell
        editable={false}
        suffix="%"
        step="0.01"
        items={[
          { show: showInstagram, value: creator.engagementRate, label: "IG", onSave: (v) => updateCreatorShortlist(creator.id, { engagementRate: v }) },
          { show: showYoutubeLong, value: creator.youtubeLongMedianERPercent, label: "YTL", onSave: (v) => updateCreatorShortlist(creator.id, { youtubeLongMedianERPercent: v }) },
          { show: showYoutubeShorts, value: creator.youtubeShortsMedianERPercent, label: "YTS", onSave: (v) => updateCreatorShortlist(creator.id, { youtubeShortsMedianERPercent: v }) },
        ]}
      />
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <button
          onClick={() => setShowInsights(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
        >
          <ImageIcon className="h-3.5 w-3.5" />
          <span>{links.length}</span>
        </button>
        {showInsights && (
          <InsightsPopup
            links={links}
            editable={!isClientView}
            onClose={() => setShowInsights(false)}
            onSave={(newLinks) => withRefresh(updateCreatorShortlist(creator.id, { insightsLinks: newLinks }))}
          />
        )}
      </td>
      <TagDropdownCell
        value={creator.language}
        options={INDIAN_LANGUAGES}
        placeholder="Select language…"
        otherOption
        editable={!isClientView && (canOperateShortlist(role) || superAdmin || aiLogin)}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { language: v }))}
      />
      <TagDropdownCell
        value={creator.location}
        options={MAJOR_INDIAN_CITIES}
        placeholder="Select location…"
        editable={!isClientView && (canOperateShortlist(role) || superAdmin || aiLogin)}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { location: v }))}
      />
      <TagDropdownCell
        value={creator.category}
        options={CONTENT_CATEGORIES}
        placeholder="Select category…"
        editable={!isClientView && (canOperateShortlist(role) || superAdmin || aiLogin)}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { category: v }))}
        multiple
      />
      {/* POC + creator phone/email — internal team only. A client login
          never gets these cells, and the values are stripped from its data
          server-side. POC is assigned by the Campaign Manager or IR Manager;
          contact details are editable by any internal role. */}
      {!isClientView && (
        <>
          {/* Added By: the IR Executive (or Intern) who put this creator on
              the shortlist. Read-only, so the Campaign Manager can see whose
              row it is. */}
          <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.sourcedBy?.name ?? "—"}</span>
          </td>
          <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            {canAssignCreatorPOC(role) || superAdmin ? (
              <select
                key={creator.pocUserId ?? "none"}
                defaultValue={creator.pocUserId ?? ""}
                onChange={(e) => withRefresh(assignCreatorPOC(creator.id, e.target.value || null))}
                className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="">Unassigned</option>
                {internalUsers.map((u) => (
                  <option key={u.id} value={u.id}>{u.name}</option>
                ))}
              </select>
            ) : (
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.poc?.name ?? "—"}</span>
            )}
          </td>
          <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            <ContactCell
              value={creator.contactPhone ?? null}
              type="tel"
              placeholder="Phone number"
              href={creator.contactPhone ? `tel:${creator.contactPhone.replace(/\s+/g, "")}` : null}
              onSave={(v) => withRefresh(updateCreatorContact(creator.id, { phone: v }))}
            />
          </td>
          <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            <ContactCell
              value={creator.contactEmail ?? null}
              type="email"
              placeholder="Email address"
              href={creator.contactEmail ? `mailto:${creator.contactEmail}` : null}
              onSave={(v) => withRefresh(updateCreatorContact(creator.id, { email: v }))}
            />
          </td>
        </>
      )}
      {canSeeCost && (
        <EditableNumberCell
          value={creator.internalCost ?? null}
          prefix="₹"
          editable={canOperateShortlist(role) || superAdmin || aiLogin}
          onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { internalCost: v }))}
          textClassName="text-indigo-600 dark:text-indigo-400"
        />
      )}
      {role !== "IR_INTERN" && (
        <EditableNumberCell
          value={creator.quotedCost}
          prefix="₹"
          editable={role === "CAMPAIGN_MANAGER" || superAdmin}
          onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { quotedCost: v }))}
          textClassName="font-bold text-slate-900 dark:text-white"
        />
      )}
      {!isClientView && role !== "IR_INTERN" && (
        <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          {isPublished ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-1 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-300">
              Published
            </span>
          ) : role === "CAMPAIGN_MANAGER" || superAdmin ? (
            <button
              type="button"
              disabled={creator.quotedCost === null}
              onClick={handlePublish}
              title={creator.quotedCost === null ? "Set a Quoted Cost first" : "Show this Quoted Cost to the client"}
              className="rounded-lg bg-brand px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Publish
            </button>
          ) : (
            <span className="text-xs text-slate-400 dark:text-slate-500">Not published</span>
          )}
        </td>
      )}
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {isClientView || superAdmin ? (
          <select
            defaultValue={creator.clientIntent ?? ""}
            onChange={(e) => withRefresh(setCreatorClientDecision(creator.id, { clientIntent: e.target.value || null }))}
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="">—</option>
            {/* Accepting the published Quoted Cost as-is (no negotiation)
                onboards directly off that number — Client's Final Intent
                below is only needed once they've actually negotiated a
                separate Final Quoted Cost. */}
            <option value="ONBOARD" disabled={creator.quotedCost === null}>
              {creator.quotedCost === null ? "Onboard (awaiting quoted cost)" : "Onboard"}
            </option>
            <option value="REJECTED">Reject</option>
            <option value="NEGOTIATING">Negotiate To</option>
          </select>
        ) : (
          <StatusBadge status={creator.clientIntent ?? "PENDING"} />
        )}
      </td>
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {isClientView || superAdmin ? (
          <input
            type="number"
            min={0}
            defaultValue={creator.clientCounterCost ?? ""}
            placeholder="₹"
            onBlur={async (e) => {
              const next = e.target.value === "" ? null : Number(e.target.value);
              try {
                await withRefresh(setCreatorClientDecision(creator.id, { clientCounterCost: next }));
              } catch (err: any) {
                window.alert(err?.message ?? "Failed to save — value was not stored.");
                e.target.value = creator.clientCounterCost != null ? String(creator.clientCounterCost) : "";
              }
            }}
            className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          />
        ) : (
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.clientCounterCost ? `₹${creator.clientCounterCost.toLocaleString("en-IN")}` : "—"}</span>
        )}
      </td>
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <RemarkCell
          value={creator.clientRemark}
          editable={isClientView || superAdmin}
          onSave={(v) => withRefresh(setCreatorClientDecision(creator.id, { clientRemark: v }))}
        />
      </td>
      <EditableNumberCell
        value={creator.finalQuotedCost}
        prefix="₹"
        editable={!isClientView}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { finalQuotedCost: v }))}
        textClassName="font-bold text-slate-900 dark:text-white"
      />
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {isClientView || superAdmin ? (
          <select
            defaultValue={creator.clientFinalIntent ?? ""}
            onChange={(e) => withRefresh(setCreatorClientDecision(creator.id, { clientFinalIntent: e.target.value || null }))}
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="">—</option>
            {(["ONBOARD", "REJECTED"] as const).map((o) => (
              <option key={o} value={o} disabled={o === "ONBOARD" && creator.finalQuotedCost === null}>
                {o === "ONBOARD" && creator.finalQuotedCost === null ? "Onboard (awaiting final costing)" : CLIENT_INTENT_LABELS[o]}
              </option>
            ))}
          </select>
        ) : (
          <StatusBadge status={creator.clientFinalIntent ?? "PENDING"} />
        )}
      </td>
      {(canOperateShortlist(role) || canSetCommercials(role) || superAdmin || aiLogin) && (
        <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          <button
            type="button"
            onClick={async () => {
              if (confirm(`Remove ${creator.name} from the shortlist? This marks them as rejected — they'll drop off the board but their history is kept.`)) {
                // Only remove it from the visible list after the server
                // confirms — doing it optimistically (old behavior) made a
                // failed removal (e.g. an auth error) look like it worked,
                // since the row vanished from screen regardless of whether
                // the actual rejectCreator call succeeded.
                try {
                  await rejectCreator(creator.id, "Removed from shortlist");
                  onRemove?.(creator.id);
                } catch (err: any) {
                  window.alert(err?.message ?? "Failed to remove this creator.");
                }
              }
            }}
            title="Remove from shortlist"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:text-slate-500 dark:hover:bg-red-950/40 dark:hover:text-red-400"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </td>
      )}
    </tr>
  );
}

// ---------- Onboarding page ----------

const DEFAULT_GO_LIVE_DAYS = 15;

// Script/Content statuses that mean "sent to the client, waiting on them" —
// everything else not-yet-live is presumed to need TBM's own next action.
// Matches the exact option lists in the Script Status / Video Status
// dropdowns further down this file.
const CLIENT_WAITING_SCRIPT_STATUSES = new Set(["CONCEPT_APPROVAL", "SENT_FOR_APPROVAL"]);
const CLIENT_WAITING_CONTENT_STATUSES = new Set(["EXTERNAL_APPROVAL"]);

function deliverableNeedsClientAction(d: Deliverable): boolean {
  return (
    !d.liveLink &&
    ((d.scriptStatus != null && CLIENT_WAITING_SCRIPT_STATUSES.has(d.scriptStatus)) ||
      (d.contentStatus != null && CLIENT_WAITING_CONTENT_STATUSES.has(d.contentStatus)))
  );
}

function deliverableNeedsTBMAction(d: Deliverable): boolean {
  return !d.liveLink && !deliverableNeedsClientAction(d);
}

// Same breach/dormant math as the per-row Flag/Alert badge below (kept as a
// duplicate rather than a shared export, matching this file's existing
// pattern of small structural checks living next to each caller) — used for
// this campaign-wide "Flagged Rows" count above the table.
function isCreatorFlagged(creator: Creator, activityLogs: ActivityLogEntry[]): boolean {
  const onboardedAt = creator.onboardedAt ? new Date(creator.onboardedAt) : null;
  const effectiveDeadline = creator.goLiveDeadline
    ? new Date(creator.goLiveDeadline)
    : onboardedAt
    ? new Date(onboardedAt.getTime() + DEFAULT_GO_LIVE_DAYS * 24 * 60 * 60 * 1000)
    : null;

  const relevantEntityIds = new Set([creator.id, ...creator.deliverables.map((d) => d.id)]);
  const creatorLogs = activityLogs.filter((l) => relevantEntityIds.has(l.entityId));
  const lastAction = creatorLogs[0] ?? null;

  const now = Date.now();
  const hoursSinceLastAction = lastAction ? (now - new Date(lastAction.createdAt).getTime()) / (60 * 60 * 1000) : null;
  const deadlineBreached = effectiveDeadline ? now > effectiveDeadline.getTime() : false;
  const dormant = hoursSinceLastAction !== null && hoursSinceLastAction >= 48;

  return deadlineBreached || dormant;
}

function creatorEffectiveDeadline(creator: Creator): Date | null {
  const onboardedAt = creator.onboardedAt ? new Date(creator.onboardedAt) : null;
  return creator.goLiveDeadline
    ? new Date(creator.goLiveDeadline)
    : onboardedAt
    ? new Date(onboardedAt.getTime() + DEFAULT_GO_LIVE_DAYS * 24 * 60 * 60 * 1000)
    : null;
}

// The Onboarded sheet tab's own campaign-level summary strip, shown above
// the creator table: Onboarded Creators, Deliverables Live/Total, Action
// needed at TBM / at Client (deliverable-level), Creator level action
// (creator-level, any pending deliverable), Flagged Rows, Deadline this
// week, Total Quoted Cost (sum of Final Quoted Cost across every onboarded
// creator), and Project Deadline (the latest effective deadline across every
// onboarded creator — same value Campaign.goLiveDeadline is kept in sync
// with elsewhere).
function OnboardingSummaryStrip({ creators, activityLogs }: { creators: Creator[]; activityLogs: ActivityLogEntry[] }) {
  const allDeliverables = creators.flatMap((c) => c.deliverables);
  const liveCount = allDeliverables.filter((d) => Boolean(d.liveLink)).length;
  const actionAtTBM = allDeliverables.filter(deliverableNeedsTBMAction).length;
  const actionAtClient = allDeliverables.filter(deliverableNeedsClientAction).length;
  const creatorLevelAction = creators.filter((c) => c.deliverables.some((d) => !d.liveLink)).length;
  const flaggedRows = creators.filter((c) => isCreatorFlagged(c, activityLogs)).length;

  const now = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const deadlines = creators.map(creatorEffectiveDeadline).filter((d): d is Date => d !== null);
  const deadlineThisWeek = deadlines.filter((d) => d.getTime() >= now && d.getTime() - now <= sevenDaysMs).length;
  const projectDeadline = deadlines.length > 0 ? new Date(Math.max(...deadlines.map((d) => d.getTime()))) : null;
  const totalQuotedCost = creators.reduce((sum, c) => sum + (c.finalQuotedCost ?? 0), 0);

  const stats: { label: string; value: string }[] = [
    { label: "Onboarded Creators", value: String(creators.length) },
    { label: "Deliverables Live/Total", value: `${liveCount}/${allDeliverables.length}` },
    { label: "Action needed at TBM", value: String(actionAtTBM) },
    { label: "Action needed at Client", value: String(actionAtClient) },
    { label: "Creator level action", value: String(creatorLevelAction) },
    { label: "Flagged Rows", value: String(flaggedRows) },
    { label: "Deadline this week", value: String(deadlineThisWeek) },
    { label: "Total Quoted Cost", value: `₹${Math.round(totalQuotedCost).toLocaleString("en-IN")}` },
    {
      label: "Project Deadline",
      value: projectDeadline ? projectDeadline.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-card dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3 lg:grid-cols-9">
      {stats.map((s) => (
        <div key={s.label}>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{s.label}</p>
          <p className="mt-1 text-base font-extrabold text-slate-900 dark:text-white">{s.value}</p>
        </div>
      ))}
    </div>
  );
}

function prettyAction(action: string): string {
  return action
    .split("_")
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(" ");
}

function formatDateTime(d: Date): string {
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

// Small popup listing every logged action for one creator (creator-level +
// every deliverable under them) — the audit trail the brief calls for,
// openable from the Last Action cell.
function ActivityHistoryPopup({ logs, onClose }: { logs: ActivityLogEntry[]; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 dark:bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 dark:bg-slate-900 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">Activity history</h4>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3 max-h-96 space-y-2 overflow-y-auto">
          {logs.length === 0 && <p className="py-6 text-center text-xs text-slate-400 dark:text-slate-500">No logged actions yet.</p>}
          {logs.map((l) => (
            <div key={l.id} className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/50">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">{prettyAction(l.action)}</span>
                <span className="text-slate-400 dark:text-slate-500">{formatDateTime(new Date(l.createdAt))}</span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">by {l.actorName}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DroppedCreatorsList({ creators, isClientView, canManage }: { creators: Creator[]; isClientView: boolean; canManage: boolean }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  async function handleRestore(c: Creator) {
    if (!window.confirm(`Bring ${c.name} back into this campaign?`)) return;
    setBusyId(c.id);
    try {
      await restoreDroppedCreator(c.id);
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't restore this creator.");
    } finally {
      setBusyId(null);
    }
  }
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
        Dropped creators ({creators.length})
      </div>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {creators.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-800 dark:text-slate-200">{c.name}</span>
                <span className="text-xs text-slate-500 dark:text-slate-400">{c.channelHandle}</span>
                <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">Dropped</span>
              </div>
              {!isClientView && c.rejectionReason && (
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Reason: {c.rejectionReason}</p>
              )}
            </div>
            {canManage && (
              <button
                type="button"
                onClick={() => handleRestore(c)}
                disabled={busyId === c.id}
                className="text-xs font-semibold text-indigo-600 hover:underline disabled:opacity-50 dark:text-indigo-400"
              >
                {busyId === c.id ? "Restoring…" : "Restore"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function OnboardingCreatorRow({
  creator,
  isClientView,
  internalUsers,
  activityLogs,
  canApproveCost,
  canSetCost,
  canSeeCost,
  role,
  superAdmin = false,
  canExecute,
  currentUserId,
}: {
  creator: Creator;
  isClientView: boolean;
  internalUsers: { id: string; name: string; role: string }[];
  activityLogs: ActivityLogEntry[];
  canApproveCost: boolean;
  canSetCost: boolean;
  canSeeCost: boolean;
  role: Role;
  superAdmin?: boolean;
  currentUserId?: string;
  // Per spec Page Permissions: day-to-day execution on this table (status
  // selects, deliverables, live/script links, script/video deadlines,
  // pause request/resume) is this creator's assigned POC only — see
  // isCreatorPOC in rbac.ts, enforced server-side in every action below;
  // this just keeps the UI honest so a non-POC internal user sees disabled
  // controls instead of a surprise error on submit. Deadline/SPOC/pause
  // confirm stay Campaign-Manager-gated separately (canSetCost below),
  // unaffected by this.
  canExecute: boolean;
}) {
  const [showInsights, setShowInsights] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  // Which deliverable's Video Link is currently in edit mode — keyed by
  // deliverable id since a creator can have more than one live deliverable
  // (e.g. multiple Shorts) each needing its own independent edit toggle.
  const [editingLiveLinkIds, setEditingLiveLinkIds] = useState<Set<string>>(new Set());
  const [editingScriptLinkIds, setEditingScriptLinkIds] = useState<Set<string>>(new Set());
  const [editingReviewLinkIds, setEditingReviewLinkIds] = useState<Set<string>>(new Set());
  const router = useRouter();

  // Every inline edit below saves via a server action directly (not a <form
  // action>), so Next.js won't auto-refresh this page's data on its own even
  // though the action revalidates the path server-side — wrap every save so
  // the row reflects the change immediately instead of needing a manual
  // browser refresh. Preserves the resolved value (callers check .error).
  function withRefresh<T>(p: Promise<T>): Promise<T> {
    return p
      .then((r: any) => {
        if (r && typeof r === "object" && r.error) {
          window.alert(r.error);
        } else {
          router.refresh();
        }
        return r;
      })
      .catch((err: any) => {
        window.alert(err?.message ?? "Something went wrong — that didn't save.");
        throw err;
      });
  }

  // Two-person pause (spec Gate G6): an IR role triggers it with a reason,
  // the Campaign Manager confirms before the row actually goes Blocked, and
  // an IR role resumes it once the product's actually delivered. Simple
  // window.prompt for the reason — same pattern as the campaign On Hold
  // reason prompt — rather than a new modal for one field.
  async function handleTriggerPause() {
    const reason = window.prompt("Why is this creator blocked on product?");
    if (!reason || !reason.trim()) return;
    setPauseBusy(true);
    try {
      await triggerPause(creator.id, reason.trim());
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't request a pause.");
    } finally {
      setPauseBusy(false);
    }
  }

  async function handleConfirmPause() {
    setPauseBusy(true);
    try {
      await confirmPause(creator.id);
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't confirm the pause.");
    } finally {
      setPauseBusy(false);
    }
  }

  async function handleResumeFromPause() {
    setPauseBusy(true);
    try {
      await resumeFromPause(creator.id);
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Couldn't resume this creator.");
    } finally {
      setPauseBusy(false);
    }
  }

  // Campaign Manager's own mid-campaign controls (no POC step needed).
  async function runCmAction(fn: () => Promise<unknown>, fallback: string) {
    setPauseBusy(true);
    try {
      await fn();
      router.refresh();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : fallback);
    } finally {
      setPauseBusy(false);
    }
  }
  function handlePutOnHold() {
    const reason = window.prompt(`Why is ${creator.name} going on hold?`);
    if (!reason || !reason.trim()) return;
    runCmAction(() => putCreatorOnHold(creator.id, reason.trim()), "Couldn't put this creator on hold.");
  }
  function handleResumeFromHold() {
    runCmAction(() => resumeCreatorFromHold(creator.id), "Couldn't resume this creator.");
  }
  function handleDrop() {
    const reason = window.prompt(`Why is ${creator.name} being dropped from this campaign?`);
    if (!reason || !reason.trim()) return;
    runCmAction(() => dropCreator(creator.id, reason.trim()), "Couldn't drop this creator.");
  }
  const [editingDeadline, setEditingDeadline] = useState(false);
  const [deadlineDraft, setDeadlineDraft] = useState("");
  const [deadlineReason, setDeadlineReason] = useState("");
  const [editingCost, setEditingCost] = useState(false);
  const [costDraft, setCostDraft] = useState("");
  const [costReason, setCostReason] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [, forceTick] = useState(0);

  // Re-render once a minute so Time Remaining / Flag keep counting down
  // without needing a full page reload.
  useEffect(() => {
    const interval = setInterval(() => forceTick((t) => t + 1), 60000);
    return () => clearInterval(interval);
  }, []);

  async function handleRefreshStats() {
    setRefreshing(true);
    setRefreshMsg(null);
    const result = await refreshCreatorSocialStats(creator.id);
    setRefreshing(false);
    if (!result.changed) {
      // YouTube creators: the real YouTube error beats the IG-cache miss on their channel name.
      const err = creator.youtubeUrl ? (result.ytError ?? result.igError) : (result.igError ?? result.ytError);
      setRefreshMsg(err ?? "Already up to date.");
      return;
    }
    const summary = result.changes
      .map((c) => {
        const delta = (c.after ?? 0) - (c.before ?? 0);
        const arrow = delta > 0 ? "↑" : delta < 0 ? "↓" : "→";
        return `${c.field}: ${(c.before ?? 0).toLocaleString("en-IN")} ${arrow} ${(c.after ?? 0).toLocaleString("en-IN")}`;
      })
      .join(", ");
    setRefreshMsg(summary);
  }

  const hasInstagramDeliverable = creator.shortlistDeliverables.some(
    (d) => SHORTLIST_DELIVERABLE_SOCIAL[d.deliverableType as keyof typeof SHORTLIST_DELIVERABLE_SOCIAL] === "INSTAGRAM"
  );
  const hasYoutubeLongDeliverable = creator.shortlistDeliverables.some((d) => d.deliverableType === "YT_DEDICATED" || d.deliverableType === "YT_INTEGRATED" || d.deliverableType === "YT_CONCEPTUAL");
  const hasYoutubeShortsDeliverable = creator.shortlistDeliverables.some((d) => d.deliverableType === "YT_SHORTS");
  const hasYoutubeDeliverable = hasYoutubeLongDeliverable || hasYoutubeShortsDeliverable;
  const noDeliverablesYet = creator.shortlistDeliverables.length === 0;
  const showInstagram = noDeliverablesYet ? Boolean(creator.channelHandle) : hasInstagramDeliverable;
  const showYoutube = noDeliverablesYet ? Boolean(creator.youtubeUrl) : hasYoutubeDeliverable;
  const showYoutubeLong = noDeliverablesYet ? Boolean(creator.youtubeUrl) : hasYoutubeLongDeliverable;
  const showYoutubeShorts = noDeliverablesYet ? false : hasYoutubeShortsDeliverable;

  let links: string[] = [];
  try {
    links = creator.insightsLinks ? JSON.parse(creator.insightsLinks) : [];
  } catch {
    links = [];
  }

  // Deadline: per-creator override if set, else onboard date + the default
  // window — always something to show, never a bare "—".
  const onboardedAt = creator.onboardedAt ? new Date(creator.onboardedAt) : null;
  const effectiveDeadline = creator.goLiveDeadline
    ? new Date(creator.goLiveDeadline)
    : onboardedAt
    ? new Date(onboardedAt.getTime() + DEFAULT_GO_LIVE_DAYS * 24 * 60 * 60 * 1000)
    : null;

  const relevantEntityIds = new Set([creator.id, ...creator.deliverables.map((d) => d.id)]);
  const creatorLogs = activityLogs.filter((l) => relevantEntityIds.has(l.entityId));
  const lastAction = creatorLogs[0] ?? null; // activityLogs arrives sorted newest-first

  const now = Date.now();
  const hoursSinceLastAction = lastAction ? (now - new Date(lastAction.createdAt).getTime()) / (60 * 60 * 1000) : null;
  const deadlineBreached = effectiveDeadline ? now > effectiveDeadline.getTime() : false;
  const deadlineApproaching = effectiveDeadline ? effectiveDeadline.getTime() - now < 3 * 24 * 60 * 60 * 1000 && !deadlineBreached : false;
  const dormant = hoursSinceLastAction !== null && hoursSinceLastAction >= 48;

  let flag: { label: string; tone: "emerald" | "amber" | "rose" };
  if (deadlineBreached) flag = { label: "Go-live deadline breached", tone: "rose" };
  else if (dormant) flag = { label: "No action in 48h, creator unattended", tone: "rose" };
  else if (deadlineApproaching) flag = { label: "Deadline approaching", tone: "amber" };
  else flag = { label: "On track", tone: "emerald" };

  const flagClasses: Record<string, string> = {
    emerald: "bg-emerald-50 text-emerald-700 border-emerald-200/60 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/60",
    amber: "bg-amber-50 text-amber-700 border-amber-200/60 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/60",
    rose: "bg-rose-50 text-rose-700 border-rose-200/60 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/60",
  };

  let timeRemainingText = "—";
  let timeRemainingTone = "text-slate-500 dark:text-slate-400";
  if (effectiveDeadline) {
    const diffMs = effectiveDeadline.getTime() - now;
    const diffDays = Math.ceil(Math.abs(diffMs) / (24 * 60 * 60 * 1000));
    if (diffMs < 0) {
      timeRemainingText = `Overdue by ${diffDays}d`;
      timeRemainingTone = "text-rose-600 dark:text-rose-400 font-semibold";
    } else if (diffDays <= 3) {
      timeRemainingText = `${diffDays}d left`;
      timeRemainingTone = "text-amber-600 dark:text-amber-400 font-semibold";
    } else {
      timeRemainingText = `${diffDays}d left`;
    }
  }

  function openDeadlineEditor() {
    setDeadlineDraft(effectiveDeadline ? effectiveDeadline.toISOString().slice(0, 10) : "");
    setDeadlineReason("");
    setEditingDeadline(true);
  }

  async function saveDeadline() {
    if (!deadlineDraft || !deadlineReason.trim()) return;
    try {
      await updateCreatorDeadline(creator.id, deadlineDraft, deadlineReason.trim());
      setEditingDeadline(false);
      router.refresh();
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to save the deadline change.");
    }
  }

  function openCostEditor() {
    setCostDraft(creator.finalQuotedCost != null ? String(creator.finalQuotedCost) : "");
    setCostReason("");
    setEditingCost(true);
  }

  async function saveCost() {
    const value = Number(costDraft);
    if (!costDraft || Number.isNaN(value) || value < 0 || !costReason.trim()) return;
    try {
      await requestFinalCostEdit(creator.id, value, costReason.trim());
      setEditingCost(false);
      router.refresh();
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to submit the request — nothing was changed.");
    }
  }

  const [costApprovalBusy, setCostApprovalBusy] = useState(false);
  async function approvePendingCost() {
    setCostApprovalBusy(true);
    try {
      await approveFinalCostEditRequest(creator.id);
      router.refresh();
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to approve.");
    } finally {
      setCostApprovalBusy(false);
    }
  }

  async function rejectPendingCost() {
    const note = window.prompt("Reason for rejecting this cost change (optional):") ?? "";
    setCostApprovalBusy(true);
    try {
      await rejectFinalCostEditRequest(creator.id, note);
      router.refresh();
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to reject.");
    } finally {
      setCostApprovalBusy(false);
    }
  }

  return (
    <tr className="group hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
      <td className="sticky left-0 z-10 w-[200px] min-w-[200px] max-w-[200px] whitespace-nowrap overflow-hidden text-ellipsis border-b border-slate-100 bg-white px-5 py-4 font-bold text-slate-900 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-white dark:group-hover:bg-slate-800">
        <span className="block truncate">{creator.name}</span>
        <div className="truncate text-xs text-slate-400 dark:text-slate-500 font-medium">{creator.channelHandle}</div>
      </td>
      <td className="sticky left-[200px] z-10 w-[230px] min-w-[230px] max-w-[230px] border-b border-slate-100 bg-white px-5 py-4 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:group-hover:bg-slate-800">
        <div className="flex flex-col gap-1">
          {/* Same two-line format for every creator: top line is "@handle"
              linking to the Instagram profile, bottom line is "YouTube"
              linking to the YouTube channel — like mrbeast's row. For a
              YouTube-primary creator whose Instagram was detected from their
              YT description (a different handle than channelHandle), the
              top line shows that real Instagram handle instead of
              channelHandle, so the displayed @text always matches where it
              actually links. */}
          {(() => {
            const isYoutubePrimary = creator.platformPrimary === "YOUTUBE_LONG" || creator.platformPrimary === "YOUTUBE_SHORTS";
            const instagramHandleFromUrl = creator.profileUrl?.match(/instagram\.com\/([^/?#]+)/i)?.[1] ?? null;
            const topLineHandle = isYoutubePrimary ? (instagramHandleFromUrl ? `@${instagramHandleFromUrl}` : null) : creator.channelHandle;
            return (
              <>
                {topLineHandle &&
                  (creator.profileUrl ? (
                    <a href={creator.profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                      <span>{topLineHandle}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{topLineHandle}</span>
                  ))}
                {isYoutubePrimary && !instagramHandleFromUrl && (
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.channelHandle}</span>
                )}
                {showYoutube &&
                  (creator.youtubeUrl ? (
                    <a href={creator.youtubeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                      <span>YouTube</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-xs text-slate-400 dark:text-slate-500">YouTube (no link yet)</span>
                  ))}
              </>
            );
          })()}
          {!creator.channelHandle && !showYoutube && <span className="text-xs text-slate-400 dark:text-slate-500">—</span>}
          {!isClientView && (
            <button
              type="button"
              onClick={handleRefreshStats}
              disabled={refreshing}
              title="Pull the latest captured Followers/Subscribers/etc. into this row"
              className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-indigo-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-indigo-400"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              <span>{refreshing ? "Refreshing…" : "Refresh stats"}</span>
            </button>
          )}
          {refreshMsg && <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">{refreshMsg}</span>}
          {!isClientView && canExecute && creator.status !== "BLOCKED" && !creator.pauseRequestedAt && (
            <button
              type="button"
              onClick={handleTriggerPause}
              disabled={pauseBusy}
              title="Flag this creator as blocked on product — needs Campaign Manager confirmation"
              className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-amber-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-amber-400"
            >
              <span>Flag blocked on product</span>
            </button>
          )}
          {!isClientView && creator.pauseRequestedAt && !creator.pauseConfirmedAt && (
            <div className="flex flex-col gap-0.5">
              <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">Pause pending confirmation</span>
              {(role === "CAMPAIGN_MANAGER" || superAdmin) && (
                <button
                  type="button"
                  onClick={handleConfirmPause}
                  disabled={pauseBusy}
                  className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-amber-600 hover:text-amber-700 disabled:opacity-50 dark:text-amber-400"
                >
                  <span>Confirm pause</span>
                </button>
              )}
            </div>
          )}
          {!isClientView && canExecute && creator.status === "BLOCKED" && creator.pauseConfirmedAt && (
            <button
              type="button"
              onClick={handleResumeFromPause}
              disabled={pauseBusy}
              title="Product delivered — resume execution"
              className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-50 dark:text-rose-400"
            >
              <span>Resume (product delivered)</span>
            </button>
          )}
          {creator.status === "BLOCKED" && (
            <span className="inline-flex w-fit items-center gap-1 rounded-md bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 dark:bg-orange-950/60 dark:text-orange-300">
              On hold{!isClientView && creator.pauseReason ? `: ${creator.pauseReason}` : ""}
            </span>
          )}
          {!isClientView && (role === "CAMPAIGN_MANAGER" || superAdmin) && (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5">
              {creator.status === "ONBOARDED" && !creator.pauseRequestedAt && (
                <button
                  type="button"
                  onClick={handlePutOnHold}
                  disabled={pauseBusy}
                  title="Put this creator on hold (stops their clock)"
                  className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-orange-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-orange-400"
                >
                  <span>Put on hold</span>
                </button>
              )}
              {creator.status === "BLOCKED" && (
                <button
                  type="button"
                  onClick={handleResumeFromHold}
                  disabled={pauseBusy}
                  title="Take this creator off hold and back into execution"
                  className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-emerald-600 hover:text-emerald-700 disabled:opacity-50 dark:text-emerald-400"
                >
                  <span>Resume from hold</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleDrop}
                disabled={pauseBusy}
                title="Drop this creator from the campaign"
                className="inline-flex w-fit items-center gap-1 text-[10px] font-semibold text-slate-400 hover:text-rose-600 disabled:opacity-50 dark:text-slate-500 dark:hover:text-rose-400"
              >
                <span>Drop creator</span>
              </button>
            </div>
          )}
        </div>
      </td>
      <td className="sticky left-[430px] z-10 w-[260px] min-w-[260px] max-w-[260px] border-b border-slate-100 bg-white px-5 py-4 group-hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:group-hover:bg-slate-800">
        <div className="flex flex-col items-start gap-1">
          {creator.deliverables.map((d) => (
            <span key={d.id} className="inline-flex w-full items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {isClientView || !canExecute ? (
                <span className="min-w-0 flex-1 truncate">{d.title || (PLATFORM_LABELS[d.platform as keyof typeof PLATFORM_LABELS] ?? d.platform)}</span>
              ) : (
                <input
                  defaultValue={d.title ?? ""}
                  placeholder={PLATFORM_LABELS[d.platform as keyof typeof PLATFORM_LABELS] ?? d.platform}
                  onBlur={(e) => {
                    if (e.target.value !== (d.title ?? "")) withRefresh(updateDeliverableTitle(d.id, e.target.value));
                  }}
                  className="min-w-0 flex-1 border-none bg-transparent p-0 text-[11px] font-semibold text-slate-700 placeholder:text-slate-500 focus:outline-none dark:text-slate-300 dark:placeholder:text-slate-400"
                />
              )}
              {!isClientView && canExecute && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirm("Delete this deliverable? This can't be undone.")) withRefresh(deleteDeliverable(d.id));
                  }}
                  className="text-slate-400 hover:text-rose-600 dark:hover:text-rose-400"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          ))}
          {creator.deliverables.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">—</span>}
          {!isClientView && canExecute && (
            <select
              value=""
              onChange={(e) => {
                const platform = e.target.value;
                if (!platform) return;
                const fd = new FormData();
                fd.set("platform", platform);
                withRefresh(addDeliverable(creator.id, fd));
                e.target.value = "";
              }}
              className="w-full rounded-lg border border-dashed border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-500 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400"
            >
              <option value="">+ Add</option>
              {Object.entries(PLATFORM_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          )}
        </div>
      </td>

      {/* Rights of Usage — display-only here, carried from Shortlist */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          <div>{creator.rightsOfUsage ? `Yes${creator.usageDurationDays ? ` (${creator.usageDurationDays}d)` : ""}` : "No"}</div>
        </div>
      </td>

      <EditableDualNumberCell
        showA={showInstagram}
        valueA={creator.followers}
        labelA="IG"
        onSaveA={() => {}}
        showB={showYoutube}
        valueB={creator.youtubeSubscribers}
        labelB="YT"
        onSaveB={() => {}}
        editable={false}
      />
      <EditableMultiNumberCell
        editable={false}
        items={[
          { show: showInstagram, value: creator.avgViews, label: "IG", onSave: () => {} },
          { show: showYoutubeLong, value: creator.youtubeLongMedianViews, label: "YTL", onSave: () => {} },
          { show: showYoutubeShorts, value: creator.youtubeShortsMedianViews, label: "YTS", onSave: () => {} },
        ]}
      />
      <EditableMultiNumberCell
        editable={false}
        suffix="%"
        items={[
          { show: showInstagram, value: creator.engagementRate, label: "IG", onSave: () => {} },
          { show: showYoutubeLong, value: creator.youtubeLongMedianERPercent, label: "YTL", onSave: () => {} },
          { show: showYoutubeShorts, value: creator.youtubeShortsMedianERPercent, label: "YTS", onSave: () => {} },
        ]}
      />

      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <button
          onClick={() => setShowInsights(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
        >
          <ImageIcon className="h-3.5 w-3.5" />
          <span>{links.length}</span>
        </button>
        {showInsights && (
          <InsightsPopup
            links={links}
            editable={!isClientView}
            onClose={() => setShowInsights(false)}
            onSave={(newLinks) => withRefresh(updateCreatorShortlist(creator.id, { insightsLinks: newLinks }))}
          />
        )}
      </td>

      {/* Language/Location/Category — carried over from Shortlist, but
          locked once a creator's onboarded: only editable from the
          Shortlist tab (see canOperateShortlist gate there), static text
          here. */}
      <TagDropdownCell
        value={creator.language}
        options={INDIAN_LANGUAGES}
        placeholder="Select language…"
        otherOption
        editable={false}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { language: v }))}
      />
      <TagDropdownCell
        value={creator.location}
        options={MAJOR_INDIAN_CITIES}
        placeholder="Select location…"
        editable={false}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { location: v }))}
      />
      <TagDropdownCell
        value={creator.category}
        options={CONTENT_CATEGORIES}
        placeholder="Select category…"
        editable={false}
        onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { category: v }))}
      />

      {/* Internal Cost — IR team/TBM eyes only, same field carried over
          from Shortlisting (one source of truth for what a creator costs).
          Never rendered for a client (canSeeCost is false for them). */}
      {canSeeCost && (
        <EditableNumberCell
          value={creator.internalCost ?? null}
          prefix="₹"
          editable={canOperateShortlist(role) || superAdmin}
          onSave={(v) => withRefresh(updateCreatorShortlist(creator.id, { internalCost: v }))}
          textClassName="text-indigo-600 dark:text-indigo-400"
        />
      )}

      {/* Final Quoted Cost — locked. Editing after lock requires a reason +
          dual CM/Brand-Solutions approval (requestFinalCostEdit). */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.pendingFinalCostEdit != null ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-bold text-slate-900 dark:text-white">
              {creator.finalQuotedCost != null ? `₹${creator.finalQuotedCost.toLocaleString("en-IN")}` : "—"}
              <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500"> (closed)</span>
            </span>
            <span className="inline-flex w-fit items-center rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
              Pending: ₹{Number(creator.pendingFinalCostEdit).toLocaleString("en-IN")}
            </span>
            {creator.pendingFinalCostEditReason && (
              <span className="text-[10px] text-slate-400 dark:text-slate-500">{creator.pendingFinalCostEditReason}</span>
            )}
            {!isClientView && canApproveCost && creator.pendingFinalCostEditRequestedByUserId !== currentUserId ? (
              <div className="flex gap-1">
                <button
                  onClick={approvePendingCost}
                  disabled={costApprovalBusy}
                  className="rounded-lg bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Approve
                </button>
                <button
                  onClick={rejectPendingCost}
                  disabled={costApprovalBusy}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-500 hover:text-rose-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400"
                >
                  Reject
                </button>
              </div>
            ) : (
              !isClientView && (
                <span className="text-[10px] text-slate-400 dark:text-slate-500">
                  Awaiting a different Brand Solutions approval.
                </span>
              )
            )}
          </div>
        ) : !editingCost ? (
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-bold text-slate-900 dark:text-white">
              {creator.finalQuotedCost != null ? `₹${creator.finalQuotedCost.toLocaleString("en-IN")}` : "—"}
            </span>
            <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500">(closed)</span>
            {!isClientView && canSetCost && (
              <button onClick={openCostEditor} className="text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400" title="Request a cost change">
                <Pencil className="h-3 w-3" />
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <input
              type="number"
              min={0}
              value={costDraft}
              onChange={(e) => setCostDraft(e.target.value)}
              placeholder="New cost"
              className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
            <input
              value={costReason}
              onChange={(e) => setCostReason(e.target.value)}
              placeholder="Reason (required)"
              className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
            <div className="flex gap-1">
              <button onClick={saveCost} className="rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-indigo-700">
                Request
              </button>
              <button onClick={() => setEditingCost(false)} className="rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400">
                Cancel
              </button>
            </div>
            <span className="text-[10px] text-slate-400 dark:text-slate-500">Needs a different Brand Solutions user to approve before it applies.</span>
          </div>
        )}
      </td>

      {/* POC — Campaign Manager or IR Manager assigns/reassigns this
          (everyone else gets a read-only name). */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {isClientView || !(canAssignCreatorPOC(role) || superAdmin) ? (
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{creator.poc?.name ?? "—"}</span>
        ) : (
          <select
            defaultValue={creator.pocUserId ?? ""}
            onChange={(e) => withRefresh(assignCreatorPOC(creator.id, e.target.value || null))}
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="">Unassigned</option>
            {internalUsers.map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
          </select>
        )}
      </td>

      {/* Product Status — creator level, one dropdown regardless of how
          many deliverables this creator has (a creator on both YT Dedicated
          and YT Shorts still only has one product order). The first
          deliverable's value represents the creator; changing it applies to
          every deliverable underneath via updateCreatorProductStatus. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : isClientView || !canExecute ? (
          <StatusBadge status={creator.deliverables[0].productStatus ?? "—"} />
        ) : (
          <select
            defaultValue={creator.deliverables[0].productStatus ?? ""}
            onChange={(e) => withRefresh(updateCreatorProductStatus(creator.id, e.target.value))}
            className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="">—</option>
            <option value="ORDERED">Order placed</option>
            <option value="IN_TRANSIT">In transit</option>
            <option value="DELIVERED">Delivered</option>
            <option value="INSTALLATION_PENDING">Installation pending</option>
            <option value="INSTALLED">Installed</option>
          </select>
        )}
      </td>

      {/* Date of Delivery — creator level, paired with Product Status
          above. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : isClientView || !canExecute ? (
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {creator.deliverables[0].productEta ? new Date(creator.deliverables[0].productEta).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}
          </span>
        ) : (
          <input
            type="date"
            defaultValue={creator.deliverables[0].productEta ? new Date(creator.deliverables[0].productEta).toISOString().slice(0, 10) : ""}
            onChange={(e) => withRefresh(updateCreatorProductStatus(creator.id, creator.deliverables[0].productStatus ?? "", e.target.value || undefined))}
            className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          />
        )}
      </td>

      {/* Script Status — per deliverable */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : (
          <div className="flex flex-col gap-1">
            {creator.deliverables.map((d) => (
              <div key={d.id} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1">
                {creator.deliverables.length > 1 && (
                  <span className="w-7 shrink-0 text-[10px] font-bold uppercase text-slate-400 dark:text-slate-500">{platformShortLabel(d.platform)}</span>
                )}
                {isClientView ? (
                  <div className="flex flex-col gap-1">
                    <StatusBadge status={d.scriptStatus ?? "—"} />
                    {(d.scriptStatus === "CONCEPT_APPROVAL" || d.scriptStatus === "SENT_FOR_APPROVAL") && (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => withRefresh(clientRespondToScript(d.id, "APPROVE"))}
                          className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white hover:bg-emerald-500"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => {
                            const feedback = window.prompt("What needs to change?") ?? undefined;
                            withRefresh(clientRespondToScript(d.id, "CHANGES_REQUESTED", feedback));
                          }}
                          className="rounded-md border border-slate-300 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          Request changes
                        </button>
                      </div>
                    )}
                  </div>
                ) : !canExecute ? (
                  <StatusBadge status={d.scriptStatus ?? "—"} />
                ) : (
                  <select
                    defaultValue={d.scriptStatus ?? ""}
                    onChange={(e) => withRefresh(updateScriptStatus(d.id, e.target.value, d.scriptDocUrl ?? undefined))}
                    className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <option value="">—</option>
                    <option value="CONCEPT_DEVELOPMENT">Concept development</option>
                    <option value="CONCEPT_APPROVAL">Concept approval</option>
                    <option value="CONCEPT_APPROVED">Concept approved</option>
                    <option value="SENT_FOR_APPROVAL">Script sent for approval</option>
                    <option value="FEEDBACK">Feedback marked</option>
                    <option value="REVISED">Revised</option>
                    <option value="APPROVED">Script approved</option>
                  </select>
                )}
              </div>
              {d.scriptStatus === "FEEDBACK" && d.scriptFeedback && (
                <p className="max-w-[220px] whitespace-pre-wrap break-words text-[10px] text-amber-700 dark:text-amber-400" title={d.scriptFeedback}>
                  Client feedback: {d.scriptFeedback}
                </p>
              )}
              </div>
            ))}
          </div>
        )}
      </td>

      {/* Script Link — per deliverable. Mirrors the Video Link cell's
          pattern above: a set link shows read-only as an "Open" link with a
          pencil to switch that one row into an editable input, plus a
          trash icon to clear it outright — was previously always a bare
          editable input with no delete affordance. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : (
          <div className="flex flex-col gap-1">
            {creator.deliverables.map((d) =>
              isClientView || !canExecute || (d.scriptDocUrl && !editingScriptLinkIds.has(d.id)) ? (
                <div key={d.id} className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5">
                    {d.scriptDocUrl ? (
                      <a href={d.scriptDocUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                        <span>Open</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
                    )}
                    {!isClientView && canExecute && d.scriptDocUrl && (
                      <button
                        onClick={() => setEditingScriptLinkIds((prev) => new Set(prev).add(d.id))}
                        className="text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400"
                        title="Edit script link"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}
                    {!isClientView && canExecute && d.scriptDocUrl && (
                      <button
                        onClick={() => {
                          if (confirm("Remove this script link?")) withRefresh(removeScriptLink(d.id));
                        }}
                        className="text-slate-300 hover:text-rose-600 dark:text-slate-600 dark:hover:text-rose-400"
                        title="Delete script link"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  {/* Script's own frozen approval timestamp (updateScriptStatus
                      stamps scriptApprovedAt the moment scriptStatus becomes
                      APPROVED) — shown under the link so it's clear when
                      sign-off actually happened, not just that it did. */}
                  {d.scriptStatus === "APPROVED" && d.scriptApprovedAt && (
                    <span className="text-[10px] text-slate-400 dark:text-slate-500">
                      Approved {new Date(d.scriptApprovedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  )}
                </div>
              ) : (
                <input
                  key={d.id}
                  type="url"
                  autoFocus={editingScriptLinkIds.has(d.id)}
                  defaultValue={d.scriptDocUrl ?? ""}
                  placeholder="Drive link"
                  onBlur={async (e) => {
                    const next = e.target.value.trim();
                    setEditingScriptLinkIds((prev) => {
                      const copy = new Set(prev);
                      copy.delete(d.id);
                      return copy;
                    });
                    if (next === (d.scriptDocUrl ?? "")) return;
                    try {
                      await withRefresh(updateScriptStatus(d.id, d.scriptStatus ?? "", next));
                    } catch (err: any) {
                      window.alert(err?.message ?? "Failed to save — value was not stored.");
                      e.target.value = d.scriptDocUrl ?? "";
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                />
              )
            )}
          </div>
        )}
      </td>

      {/* Script Notes — the team writes a script note for the client; the client sees it
          read-only. Saved via setCreatorClientNote. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <RemarkCell
          value={creator.scriptNote ?? null}
          editable={!isClientView}
          onSave={(v) => withRefresh(setCreatorClientNote(creator.id, "SCRIPT", v))}
        />
      </td>

      {/* Deadline for Script Approval — creator level, one date regardless
          of how many deliverables this creator has. Own setter so editing
          it never re-triggers the approval snapshot/timestamp. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : isClientView || !canExecute ? (
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {creator.deliverables[0].scriptApprovalDeadline ? new Date(creator.deliverables[0].scriptApprovalDeadline).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}
          </span>
        ) : (
          <input
            type="date"
            defaultValue={creator.deliverables[0].scriptApprovalDeadline ? new Date(creator.deliverables[0].scriptApprovalDeadline).toISOString().slice(0, 10) : ""}
            onChange={(e) => withRefresh(updateScriptApprovalDeadline(creator.id, e.target.value))}
            className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          />
        )}
      </td>

      {/* Video / Content Status — per deliverable */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : (
          <div className="flex flex-col gap-1">
            {creator.deliverables.map((d) => (
              <div key={d.id} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1">
                {creator.deliverables.length > 1 && (
                  <span className="w-7 shrink-0 text-[10px] font-bold uppercase text-slate-400 dark:text-slate-500">{platformShortLabel(d.platform)}</span>
                )}
                {isClientView ? (
                  <div className="flex flex-col gap-1">
                    <StatusBadge status={d.status === "LIVE" ? "LIVE" : d.contentStatus ?? "—"} />
                    {d.contentStatus === "EXTERNAL_APPROVAL" && (
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => withRefresh(clientRespondToContent(d.id, "APPROVE"))}
                          className="rounded-md bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white hover:bg-emerald-500"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => {
                            const feedback = window.prompt("What needs to change?") ?? undefined;
                            withRefresh(clientRespondToContent(d.id, "CHANGES_REQUESTED", feedback));
                          }}
                          className="rounded-md border border-slate-300 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          Request changes
                        </button>
                      </div>
                    )}
                  </div>
                ) : !canExecute ? (
                  <StatusBadge status={d.status === "LIVE" ? "LIVE" : d.contentStatus ?? "—"} />
                ) : (
                  <select
                    defaultValue={d.contentStatus ?? ""}
                    onChange={async (e) => {
                      // Approving no longer prompts for the live link here —
                      // that now lives in its own "Live Link" column, which
                      // only opens up for pasting once the deliverable is
                      // Approved. Keeps the two ideas (approval vs. going
                      // live) visually and functionally separate.
                      await withRefresh(updateContentStatus(d.id, e.target.value));
                    }}
                    className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <option value="">—</option>
                    <option value="IN_SHOOT">In shoot</option>
                    <option value="INTERNAL_APPROVAL">Internal quality check</option>
                    <option value="EXTERNAL_APPROVAL">Sent for approval</option>
                    <option value="CHANGES_REQUESTED">Changes requested</option>
                    <option value="APPROVED">Approved</option>
                  </select>
                )}
              </div>
              {d.contentStatus === "CHANGES_REQUESTED" && d.contentFeedback && (
                <p className="max-w-[220px] whitespace-pre-wrap break-words text-[10px] text-amber-700 dark:text-amber-400" title={d.contentFeedback}>
                  Client feedback: {d.contentFeedback}
                </p>
              )}
              </div>
            ))}
          </div>
        )}
      </td>

      {/* Video Link — per deliverable. Always the draft/review link
          (reviewLink), independent of approval or live status. This is the
          working link the team shares while the content is being made and
          reviewed; it never turns into "Live" on its own — going live is
          now entirely the separate Live Link column's job. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : (
          <div className="flex flex-col gap-1">
            {creator.deliverables.map((d) =>
              isClientView || !canExecute || (d.reviewLink && !editingReviewLinkIds.has(d.id)) ? (
                <div key={d.id} className="flex items-center gap-1.5">
                  {d.reviewLink ? (
                    <a href={d.reviewLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                      <span>Video Link</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
                  )}
                  {!isClientView && canExecute && d.reviewLink && (
                    <button
                      onClick={() => setEditingReviewLinkIds((prev) => new Set(prev).add(d.id))}
                      className="text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400"
                      title="Edit video link"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                  {!isClientView && canExecute && d.reviewLink && (
                    <button
                      onClick={() => {
                        if (confirm("Remove this video link?")) withRefresh(removeReviewLink(d.id));
                      }}
                      className="text-slate-300 hover:text-rose-600 dark:text-slate-600 dark:hover:text-rose-400"
                      title="Delete video link"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ) : (
                <input
                  key={d.id}
                  type="url"
                  autoFocus={editingReviewLinkIds.has(d.id)}
                  defaultValue={d.reviewLink ?? ""}
                  placeholder="Paste video link"
                  onBlur={async (e) => {
                    const next = e.target.value.trim();
                    setEditingReviewLinkIds((prev) => {
                      const copy = new Set(prev);
                      copy.delete(d.id);
                      return copy;
                    });
                    if (next === (d.reviewLink ?? "")) return;
                    try {
                      await withRefresh(updateReviewLink(d.id, next));
                    } catch (err: any) {
                      window.alert(err?.message ?? "Failed to save — value was not stored.");
                      e.target.value = d.reviewLink ?? "";
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                />
              )
            )}
          </div>
        )}
      </td>

      {/* Video Notes — the team writes a video note for the client; the client sees it
          read-only. Saved via setCreatorClientNote. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <RemarkCell
          value={creator.videoNote ?? null}
          editable={!isClientView}
          onSave={(v) => withRefresh(setCreatorClientNote(creator.id, "VIDEO", v))}
        />
      </td>

      {/* Live Link — per deliverable, its own column beside Video Link.
          Pasting a link here is what actually marks the deliverable Live
          (status: LIVE) so it shows as live on the panel and in reporting.
          Only usable once the deliverable is Approved — before that it's a
          disabled placeholder, since there's nothing to go live yet. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : (
          <div className="flex flex-col gap-1">
            {creator.deliverables.map((d) => {
              if (d.liveLink) {
                return isClientView || !canExecute || !editingLiveLinkIds.has(d.id) ? (
                  <div key={d.id} className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <a href={d.liveLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
                        <span>Live</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                      {!isClientView && canExecute && (
                        <button
                          onClick={() => setEditingLiveLinkIds((prev) => new Set(prev).add(d.id))}
                          className="text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400"
                          title="Edit live link"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      {!isClientView && canExecute && (
                        <button
                          onClick={() => {
                            if (confirm("Remove this live link? The deliverable drops back to Content Approved and its tracked views/likes/comments are cleared.")) {
                              withRefresh(removeLiveLink(d.id));
                            }
                          }}
                          className="text-slate-300 hover:text-rose-600 dark:text-slate-600 dark:hover:text-rose-400"
                          title="Delete live link"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {/* liveDate — the video's actual YouTube upload
                        timestamp (see addLiveLink in actions.ts), not when
                        the link happened to be pasted in. */}
                    {d.liveDate && (
                      <span className="text-[10px] text-slate-400 dark:text-slate-500">
                        {new Date(d.liveDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                      </span>
                    )}
                  </div>
                ) : (
                  <input
                    key={d.id}
                    type="url"
                    autoFocus
                    defaultValue={d.liveLink ?? ""}
                    placeholder="Paste live URL"
                    onBlur={async (e) => {
                      const next = e.target.value.trim();
                      setEditingLiveLinkIds((prev) => {
                        const copy = new Set(prev);
                        copy.delete(d.id);
                        return copy;
                      });
                      if (!next || next === (d.liveLink ?? "")) return;
                      try {
                        await withRefresh(addLiveLink(d.id, next));
                      } catch (err: any) {
                        window.alert(err?.message ?? "Failed to save — value was not stored.");
                        e.target.value = d.liveLink ?? "";
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  />
                );
              }

              if (d.contentStatus === "APPROVED") {
                // Approved and no live link yet — open for pasting.
                // Pasting here goes Live immediately via addLiveLink.
                return (
                  <input
                    key={d.id}
                    type="url"
                    defaultValue=""
                    placeholder="Paste live URL"
                    disabled={isClientView || !canExecute}
                    onBlur={async (e) => {
                      const next = e.target.value.trim();
                      if (!next) return;
                      try {
                        await withRefresh(addLiveLink(d.id, next));
                      } catch (err: any) {
                        window.alert(err?.message ?? "Failed to save — value was not stored.");
                        e.target.value = "";
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  />
                );
              }

              // Not yet approved — nothing to go live yet.
              return (
                <span key={d.id} className="text-xs text-slate-400 dark:text-slate-500" title="Available once this deliverable is Approved">
                  —
                </span>
              );
            })}
          </div>
        )}
      </td>

      {/* Deadline for Video Draft — creator level, one date regardless of
          how many deliverables this creator has. Own setter so editing it
          never re-triggers the content-approval side effects. */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {creator.deliverables.length === 0 ? (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        ) : isClientView || !canExecute ? (
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {creator.deliverables[0].videoDraftDeadline ? new Date(creator.deliverables[0].videoDraftDeadline).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}
          </span>
        ) : (
          <input
            type="date"
            defaultValue={creator.deliverables[0].videoDraftDeadline ? new Date(creator.deliverables[0].videoDraftDeadline).toISOString().slice(0, 10) : ""}
            onChange={(e) => withRefresh(updateVideoDraftDeadline(creator.id, e.target.value))}
            className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          />
        )}
      </td>

      {/* Deadline */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {!editingDeadline ? (
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {effectiveDeadline ? effectiveDeadline.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—"}
            </span>
            {!isClientView && (role === "CAMPAIGN_MANAGER" || superAdmin) && (
              <button onClick={openDeadlineEditor} className="text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400" title="Change deadline (reason required)">
                <Pencil className="h-3 w-3" />
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <input
              type="date"
              value={deadlineDraft}
              onChange={(e) => setDeadlineDraft(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
            <input
              value={deadlineReason}
              onChange={(e) => setDeadlineReason(e.target.value)}
              placeholder="Reason (required)"
              className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            />
            <div className="flex gap-1">
              <button onClick={saveDeadline} className="rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-indigo-700">
                Save
              </button>
              <button onClick={() => setEditingDeadline(false)} className="rounded-lg border border-slate-200 px-2 py-1 text-[10px] font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400">
                Cancel
              </button>
            </div>
          </div>
        )}
      </td>

      {/* Time Remaining */}
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <span className={`text-xs ${timeRemainingTone}`}>{timeRemainingText}</span>
      </td>

      {/* Last Action */}
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        {lastAction ? (
          <button onClick={() => setShowHistory(true)} className="flex items-center gap-1.5 text-left hover:text-indigo-600 dark:hover:text-indigo-400">
            <History className="h-3 w-3 flex-shrink-0 text-slate-400" />
            <span className="text-xs text-slate-600 dark:text-slate-400">
              {formatDateTime(new Date(lastAction.createdAt))}, {lastAction.actorName}
            </span>
          </button>
        ) : (
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
        )}
        {showHistory && <ActivityHistoryPopup logs={creatorLogs} onClose={() => setShowHistory(false)} />}
      </td>

      {/* Flag / Alert */}
      <td className="w-[260px] whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <span
          className={`inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold ${flagClasses[flag.tone]}`}
        >
          {flag.tone === "rose" && <AlertTriangle className="h-3 w-3 flex-shrink-0" />}
          {flag.tone === "amber" && <Clock className="h-3 w-3 flex-shrink-0" />}
          {flag.tone === "emerald" && <CheckCircle2 className="h-3 w-3 flex-shrink-0" />}
          <span className="whitespace-nowrap">{flag.label}</span>
        </span>
      </td>

      <td className="w-6 border-b border-slate-100 dark:border-slate-800" aria-hidden />
    </tr>
  );
}

// Plain-text display when not editable, an inline number input (save on
// blur) when it is — used for every IR-entered numeric field in the
// shortlist table so those cells don't need a form/submit round trip.
// Combobox (native input+datalist) cell for the per-creator
// Language/Location fields (Shortlist + Onboarding tables) — one box to
// pick a suggestion from or type straight into, same pattern as
// LanguageField in PlatformBriefsEditor.tsx, adapted to a compact table
// cell that saves on blur (matches every other inline-editable cell in
// this file). `multiple` (used for Category — see CategoryField in
// PlatformBriefsEditor.tsx for the same multi-pick behavior on the brief
// form) swaps the input for a MultiSelectBox instead, since a comma-
// separated value is a pick-many field, not a type-one field.
function TagDropdownCell({
  value,
  options,
  placeholder,
  editable,
  onSave,
  multiple,
  otherOption,
}: {
  value: string | null | undefined;
  options: readonly string[];
  placeholder: string;
  editable: boolean;
  onSave: (value: string | null) => void | Promise<any>;
  multiple?: boolean;
  // Dropdown of the options plus an "Other…" entry that opens a text box
  // for typing a value that isn't in the list (used for Language).
  otherOption?: boolean;
}) {
  const router = useRouter();
  const listId = useId();
  const current = value ?? "";
  const isCustom = current !== "" && !options.includes(current);
  const [typingOther, setTypingOther] = useState(isCustom);

  if (!editable) {
    return (
      <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-300">
        {current || "—"}
      </td>
    );
  }

  const save = async (next: string) => {
    try {
      const result: any = await onSave(next === "" ? null : next);
      if (result && typeof result === "object" && result.error) {
        window.alert(result.error);
      } else {
        router.refresh();
      }
    } catch (err: any) {
      window.alert(err?.message ?? "Failed to save — value was not stored.");
    }
  };

  if (multiple) {
    return (
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <MultiSelectBox
          options={options}
          value={current}
          onChange={save}
          allowOther
          placeholder={placeholder}
          className="w-28 truncate rounded-lg border border-slate-200 px-2 py-1 text-left text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        />
      </td>
    );
  }

  if (otherOption) {
    const cls = "w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200";
    return (
      <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <div className="flex flex-col gap-1">
          <select
            key={current}
            defaultValue={typingOther ? "__other__" : current}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "__other__") {
                setTypingOther(true);
                return;
              }
              setTypingOther(false);
              save(v);
            }}
            className={cls}
          >
            <option value="">{placeholder}</option>
            {options.map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
            <option value="__other__">Other…</option>
          </select>
          {typingOther && (
            <input
              autoFocus={!isCustom}
              defaultValue={isCustom ? current : ""}
              placeholder="Type language…"
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next && next !== current) save(next);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              className={cls}
            />
          )}
        </div>
      </td>
    );
  }

  return (
    <td className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
      <input
        list={listId}
        defaultValue={current}
        placeholder={placeholder}
        onBlur={(e) => save(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
      />
      <datalist id={listId}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </td>
  );
}

// Splits free text on URLs (http(s):// or bare www.) and renders the URL
// portions as real clickable links, leaving everything else as plain text.
// Used by RemarkCell so a client's typed-in remark ("see brief here:
// https://...") doesn't just sit there as dead text for the IR team.
function linkifyText(text: string): React.ReactNode[] {
  const urlRegex = /((?:https?:\/\/|www\.)\S+)/gi;
  return text.split(urlRegex).map((part, i) => {
    if (!part) return null;
    if (/^(?:https?:\/\/|www\.)/i.test(part)) {
      // Trailing punctuation (a period/comma ending the sentence, a closing
      // paren) shouldn't be swallowed into the link itself.
      const trailingMatch = part.match(/[.,)\]]+$/);
      const trailing = trailingMatch ? trailingMatch[0] : "";
      const urlPart = trailing ? part.slice(0, -trailing.length) : part;
      const href = /^https?:\/\//i.test(urlPart) ? urlPart : `https://${urlPart}`;
      return (
        <span key={i}>
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="text-indigo-600 underline decoration-indigo-300 hover:decoration-indigo-600 dark:text-indigo-400 dark:decoration-indigo-700"
          >
            {urlPart}
          </a>
          {trailing}
        </span>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

// Client's Remark — free text that often has a link pasted into it (a brief,
// a moodboard, a reference video). View mode renders it with linkifyText so
// any URL is clickable; edit mode (client only — see setCreatorClientDecision
// permission gate) is a plain text input, same save-on-blur pattern as every
// other inline-editable cell in this file.
// Inline-editable phone/email cell for the Shortlist (internal only). Same
// click-pencil-to-edit pattern as RemarkCell; the saved value is a tel:/mailto:
// link so the team can call or email the creator straight from the row.
function ContactCell({
  value,
  type,
  placeholder,
  href,
  onSave,
}: {
  value: string | null;
  type: "tel" | "email";
  placeholder: string;
  href: string | null;
  onSave: (value: string | null) => void | Promise<any>;
}) {
  const [editing, setEditing] = useState(false);

  if (editing) {
    return (
      <input
        autoFocus
        type={type}
        defaultValue={value ?? ""}
        placeholder={placeholder}
        onBlur={(e) => {
          const next = e.target.value.trim() || null;
          if (next !== value) onSave(next);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setEditing(false);
        }}
        className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
      />
    );
  }

  return (
    <div className="flex items-start gap-1.5">
      {value && href ? (
        <a href={href} className="block max-w-[180px] break-all text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
          {value}
        </a>
      ) : (
        <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
      )}
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="shrink-0 text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400"
        title={type === "tel" ? "Edit phone number" : "Edit email"}
      >
        <Pencil className="h-3 w-3" />
      </button>
    </div>
  );
}

function RemarkCell({
  value,
  editable,
  onSave,
}: {
  value: string | null;
  editable: boolean;
  onSave: (value: string | null) => void | Promise<any>;
}) {
  const [editing, setEditing] = useState(false);

  if (editable && editing) {
    return (
      <input
        autoFocus
        defaultValue={value ?? ""}
        placeholder="Remark — paste a link and it'll be clickable"
        onBlur={(e) => {
          onSave(e.target.value.trim() || null);
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="w-40 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
      />
    );
  }

  return (
    <div className="flex items-start gap-1.5">
      <span className="block max-w-[200px] whitespace-pre-wrap break-words text-xs text-slate-600 dark:text-slate-400">
        {value ? linkifyText(value) : "—"}
      </span>
      {editable && (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="shrink-0 text-slate-300 hover:text-indigo-600 dark:text-slate-600 dark:hover:text-indigo-400"
          title="Edit remark"
        >
          <Pencil className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

function EditableNumberCell({
  value,
  editable,
  onSave,
  prefix,
  suffix,
  step,
  textClassName,
}: {
  value: number | null | undefined;
  editable: boolean;
  onSave: (value: number | null) => void | Promise<any>;
  prefix?: string;
  suffix?: string;
  step?: string;
  textClassName?: string;
}) {
  const router = useRouter();
  if (!editable) {
    return (
      <td className={`whitespace-nowrap border-b border-slate-100 px-5 py-4 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-300 ${textClassName ?? ""}`}>
        {value !== null && value !== undefined ? `${prefix ?? ""}${value.toLocaleString("en-IN")}${suffix ?? ""}` : "—"}
      </td>
    );
  }
  return (
    <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
      <input
        type="number"
        step={step}
        min={0}
        defaultValue={value ?? ""}
        onBlur={async (e) => {
          const next = e.target.value === "" ? null : Number(e.target.value);
          try {
            const result: any = await onSave(next);
            if (result && typeof result === "object" && result.error) {
              window.alert(result.error);
              e.target.value = value !== null && value !== undefined ? String(value) : "";
            } else {
              // Match the refresh-on-success behavior every other editable
              // field in this file already has (withRefresh) — without this,
              // Quoted/Internal/Final Cost saves sat there until the next
              // AutoRefresh tick or a manual page reload.
              router.refresh();
            }
          } catch (err: any) {
            window.alert(err?.message ?? "Failed to save — value was not stored.");
            // Revert the visible input to the last known-good value so it
            // doesn't keep showing a number that never actually saved.
            e.target.value = value !== null && value !== undefined ? String(value) : "";
          }
        }}
        className={`w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 ${textClassName ?? ""}`}
      />
    </td>
  );
}

// Like EditableNumberCell, but for cells that can hold both an Instagram and
// a YouTube number in the same row — shows both stacked with a small label
// when a creator is pitched on both platforms, or just the one number
// (unlabeled) when they're only pitched on one.
function EditableDualNumberCell({
  showA,
  valueA,
  labelA,
  onSaveA,
  showB,
  valueB,
  labelB,
  onSaveB,
  editable,
  prefix,
  suffix,
  step,
}: {
  showA: boolean;
  valueA: number | null | undefined;
  labelA: string;
  onSaveA: (value: number | null) => void;
  showB: boolean;
  valueB: number | null | undefined;
  labelB: string;
  onSaveB: (value: number | null) => void;
  editable: boolean;
  prefix?: string;
  suffix?: string;
  step?: string;
}) {
  if (!showA && !showB) {
    return <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 text-xs text-slate-400 dark:border-slate-800 dark:text-slate-500">—</td>;
  }

  const showBoth = showA && showB;

  const renderValue = (value: number | null | undefined, label: string, onSave: (value: number | null) => void) => (
    <div className="flex items-center gap-1">
      {showBoth && <span className="w-6 text-[10px] font-bold uppercase text-slate-400 dark:text-slate-500">{label}</span>}
      {editable ? (
        <input
          type="number"
          step={step}
          defaultValue={value ?? ""}
          onBlur={(e) => onSave(e.target.value === "" ? null : Number(e.target.value))}
          className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        />
      ) : (
        <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
          {value !== null && value !== undefined ? `${prefix ?? ""}${value.toLocaleString("en-IN")}${suffix ?? ""}` : "—"}
        </span>
      )}
    </div>
  );

  return (
    <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
      <div className="flex flex-col gap-1">
        {showA && renderValue(valueA, labelA, onSaveA)}
        {showB && renderValue(valueB, labelB, onSaveB)}
      </div>
    </td>
  );
}

// Like EditableDualNumberCell but for up to 3 values in one cell — used for
// Median Views/ER%, which split into Instagram, YouTube long-form, and
// YouTube Shorts (each performs differently, unlike Audience Size which is
// just one shared subscriber count for YouTube regardless of format).
function EditableMultiNumberCell({
  items,
  editable,
  prefix,
  suffix,
  step,
}: {
  items: { show: boolean; value: number | null | undefined; label: string; onSave: (value: number | null) => void }[];
  editable: boolean;
  prefix?: string;
  suffix?: string;
  step?: string;
}) {
  const visible = items.filter((item) => item.show);
  if (visible.length === 0) {
    return <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 text-xs text-slate-400 dark:border-slate-800 dark:text-slate-500">—</td>;
  }
  const showLabels = visible.length > 1;

  return (
    <td className="whitespace-nowrap border-b border-slate-100 px-5 py-4 dark:border-slate-800">
      <div className="flex flex-col gap-1">
        {visible.map((item, i) => (
          <div key={i} className="flex items-center gap-1">
            {showLabels && <span className="w-8 text-[10px] font-bold uppercase text-slate-400 dark:text-slate-500">{item.label}</span>}
            {editable ? (
              <input
                type="number"
                step={step}
                defaultValue={item.value ?? ""}
                onBlur={(e) => item.onSave(e.target.value === "" ? null : Number(e.target.value))}
                className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              />
            ) : (
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {item.value !== null && item.value !== undefined ? `${prefix ?? ""}${item.value.toLocaleString("en-IN")}${suffix ?? ""}` : "—"}
              </span>
            )}
          </div>
        ))}
      </div>
    </td>
  );
}

// Reads an image file, downsizes it (max 900px on the long edge, JPEG q=0.75)
// so it stores reasonably in the DB, and resolves a data-URL string.
function fileToCompressedDataUrl(file: File, maxDim = 900, quality = 0.75): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That doesn't look like a valid image."));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Image processing isn't supported here."));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

// A vertical (portrait, like a real screenshot) single-image viewer with
// arrow navigation between shots — IR can attach as many screenshots as
// needed (no fixed cap), clients just browse through them.
function InsightsPopup({
  links,
  editable,
  onClose,
  onSave,
}: {
  links: string[];
  editable: boolean;
  onClose: () => void;
  onSave: (links: string[]) => void;
}) {
  const [draft, setDraft] = useState<string[]>(links);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const items = editable ? draft : links;
  const total = items.length;
  const current = total > 0 ? Math.min(index, total - 1) : 0;

  function goPrev() {
    setIndex((i) => (total === 0 ? 0 : (i - 1 + total) % total));
  }
  function goNext() {
    setIndex((i) => (total === 0 ? 0 : (i + 1) % total));
  }

  async function handleAddFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      const dataUrl = await fileToCompressedDataUrl(file);
      setDraft((d) => {
        const next = [...d, dataUrl];
        setIndex(next.length - 1);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't process that image.");
    }
  }

  function removeCurrent() {
    setDraft((d) => {
      const next = d.filter((_, i) => i !== current);
      setIndex((i) => Math.max(0, Math.min(i, next.length - 1)));
      return next;
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4 dark:bg-black/60" onClick={onClose}>
      <div
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 dark:bg-slate-900 dark:border-slate-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <h4 className="text-sm font-bold text-slate-900 dark:text-white">
            Insights {total > 0 && <span className="font-medium text-slate-400 dark:text-slate-500">({current + 1}/{total})</span>}
          </h4>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          <div className="relative mx-auto w-full max-w-[280px] aspect-[9/16] overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
            {total === 0 ? (
              editable ? (
                <label className="flex h-full w-full cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed border-slate-300 text-slate-400 hover:border-indigo-400 hover:text-indigo-500 dark:border-slate-700 dark:text-slate-500 dark:hover:border-indigo-500">
                  <ImageIcon className="h-7 w-7" />
                  <span className="text-xs font-semibold">Add screenshot</span>
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => handleAddFile(e.target.files?.[0])} />
                </label>
              ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-slate-400 dark:text-slate-500">No screenshots added yet.</div>
              )
            ) : (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={items[current]}
                  alt={`Insight ${current + 1}`}
                  className="h-full w-full object-contain"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = "none";
                  }}
                />
                {editable && (
                  <button
                    type="button"
                    onClick={removeCurrent}
                    className="absolute right-2 top-2 rounded-full bg-black/60 p-1 text-white hover:bg-black/80"
                    title="Remove this image"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
                {total > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={goPrev}
                      className="absolute left-1.5 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/70"
                      title="Previous image"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={goNext}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white hover:bg-black/70"
                      title="Next image"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </>
                )}
              </>
            )}
          </div>

          {editable && total > 0 && (
            <label className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 py-2 text-xs font-semibold text-indigo-600 hover:border-indigo-400 dark:border-slate-700 dark:text-indigo-400 dark:hover:border-indigo-500">
              <Plus className="h-3.5 w-3.5" />
              <span>Add another screenshot</span>
              <input type="file" accept="image/*" className="hidden" onChange={(e) => handleAddFile(e.target.files?.[0])} />
            </label>
          )}

          {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

          {editable && (
            <button
              onClick={() => {
                onSave(draft);
                onClose();
              }}
              className="w-full rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Save
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

