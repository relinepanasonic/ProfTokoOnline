import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { buildReportPdf, safeName } from "@/lib/buildReportPdf";
import type { Lang } from "@/lib/reportInsights";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST /api/reports/pdf — the client-facing performance deck, rendered from
// exactly the filter selection the caller has on screen.
//
// No extra role gate beyond "signed in": every figure comes from
// dashboard_summary / ads_dashboard_summary, which already scope their
// result to the caller (and an Owner is re-locked to their own scope_owner
// below regardless of what the request body says). The PDF therefore holds
// exactly what that user can already see on the dashboard — no new exposure.
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "AUTH_REQUIRED" }, { status: 401 });

  const f = (await req.json()) as {
    year?: string; month?: string; owner?: string; brand?: string; store?: string; lang?: Lang;
  };
  const lang: Lang = f.lang === "en" ? "en" : "id";

  const { data: p } = await supabase
    .from("profiles").select("client_id,role,scope_owner,display_name").eq("id", user.id).single();
  const prof = p as { client_id: string | null; role: string; scope_owner: string | null; display_name: string | null } | null;
  const isOwner = prof?.role === "branch_manager";

  // An Owner is hard-scoped to their own scope_owner regardless of the
  // request body — the same rule the Dashboard and /report enforce, so a
  // hand-crafted POST can't widen the deck beyond what that login may see.
  const owner = isOwner ? (prof?.scope_owner || "") : (f.owner || "");
  const clientId = isOwner
    ? (prof?.client_id || "")
    : ((await supabase.from("clients").select("id").order("created_at").limit(1)).data as { id: string }[] | null)?.[0]?.id || "";
  if (!clientId) return NextResponse.json({ error: "NO_CLIENT" }, { status: 400 });

  const built = await buildReportPdf(supabase, {
    clientId, owner, displayName: prof?.display_name || "", lang,
    filters: { year: f.year, month: f.month, brand: f.brand, store: f.store },
  });
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });

  const { data: c } = await supabase.from("clients").select("name").eq("id", clientId).single();
  const clientName = (c as { name: string | null } | null)?.name || "Client";
  const monthPart = f.month ? safeName(f.month) : "all";
  const filename = `${monthPart}.${safeName(clientName)}.ProfTokoOnlineReport.pdf`;

  return new NextResponse(new Uint8Array(built.buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
