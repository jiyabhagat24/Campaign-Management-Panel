import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { isInternal } from "@/lib/rbac";

// Thin server-side proxy to the TBM Creator API. The browser only ever
// talks to /api/creators/...; the API key stays in server env and is
// never sent to the client. Covers GET /, /facets, /export, /:idOrHandle,
// POST /, /batch and PATCH /:idOrHandle by passing the path through.
async function proxy(req: NextRequest, { params }: { params: Promise<{ path?: string[] }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isInternal(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const base = process.env.TBM_CREATOR_API_URL;
  const key = process.env.TBM_CREATOR_API_KEY;
  if (!base || !key) return NextResponse.json({ error: "Creator API not configured" }, { status: 500 });

  const { path = [] } = await params;
  const sub = path.length ? `/${path.map(encodeURIComponent).join("/")}` : "";
  const url = `${base.replace(/\/$/, "")}${sub}${req.nextUrl.search}`;

  const headers: Record<string, string> = { "X-API-Key": key, "X-Source-App": "campaign_panel" };
  const isWrite = req.method !== "GET";
  if (isWrite) {
    headers["X-Actor-Email"] = user.email;
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    method: req.method,
    headers,
    body: isWrite ? await req.text() : undefined,
    cache: "no-store",
  });

  // Pass status, body and type straight through (export returns CSV).
  const out = new Headers({ "Content-Type": res.headers.get("content-type") ?? "application/json" });
  const disposition = res.headers.get("content-disposition");
  if (disposition) out.set("Content-Disposition", disposition);
  return new NextResponse(res.body, { status: res.status, headers: out });
}

export { proxy as GET, proxy as POST, proxy as PATCH };
export const dynamic = "force-dynamic";
