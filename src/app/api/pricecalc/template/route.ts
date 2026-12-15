import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FEE_SOURCE_CLIENT_ID } from "@/lib/feeSource";
import { buildTemplate, type FeeKeyRow } from "@/lib/feeSheet";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// GET /api/pricecalc/template — the Massive Calculator Excel template, with dropdowns built from the CURRENT
// Marketplace Fee table (so a category the system cannot read can never be picked).
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "AUTH_REQUIRED" }, { status: 401 });
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  if (!profile || !["superadmin", "client_admin", "branch_manager"].includes(profile.role)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  const admin = createAdminClient();
  const rows: FeeKeyRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("market_fees")
      .select("platform,jenis_toko,category,sub_category,jenis_product")
      .eq("client_id", FEE_SOURCE_CLIENT_ID).order("id").range(from, from + 999);
    if (error) return NextResponse.json({ error: "Could not read the fee table." }, { status: 500 });
    rows.push(...((data as FeeKeyRow[]) || []));
    if (!data || data.length < 1000) break;
  }
  if (rows.length === 0) return NextResponse.json({ error: "The fee table is empty." }, { status: 404 });

  const buf = await buildTemplate(rows);
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="massive-calculator-template.xlsx"',
      "Cache-Control": "no-store",
    },
  });
}
