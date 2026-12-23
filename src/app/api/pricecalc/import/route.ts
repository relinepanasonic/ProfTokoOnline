import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { FEE_SOURCE_CLIENT_ID } from "@/lib/feeSource";
import { makeFeeMatcher } from "@/lib/feeMatch";

export const runtime = "nodejs";
export const maxDuration = 60;

// Header names for the "Massive Calculator" bulk-upload sheet — matched by
// name (not fixed position), same convention as /api/marketfee/import.
// Owner, Store and shop type are NOT columns: the rows go into one price record, and the fees are chosen in the app.
const HEADER_MAP: { header: string; field: string; kind: "text" | "num" }[] = [
  { header: "Item Product",   field: "item_name",       kind: "text" },
  { header: "Category",       field: "category",        kind: "text" },
  { header: "Sub Category",   field: "sub_category",     kind: "text" },
  { header: "Jenis Product",  field: "jenis_product",    kind: "text" },
  { header: "Platform",       field: "platform",         kind: "text" },
  { header: "Modal Produk",   field: "modal_produk_rp",  kind: "num" },
  { header: "Harga Jual",     field: "harga_jual_rp",    kind: "num" },
  { header: "Berat (Kg)",     field: "weight_kg",        kind: "num" },
  { header: "Volume (cm3)",   field: "volume_cm3",       kind: "num" },
];

function parseNum(v: unknown): number {
  if (typeof v === "number") return v;
  const s = String(v ?? "").trim();
  if (!s) return 0;
  const n = Number(s.replace(/rp/i, "").replace(/,/g, "").replace(/%/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}
function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = (rows[i] || []).map((c) => String(c ?? "").trim());
    if (cells.includes("Item Product") && cells.includes("Harga Jual")) return i;
  }
  return -1;
}

// Bulk-append only (no upsert): these are a seller's own working
// calculator rows, not a shared canonical fee-rule table, so there is no
// natural dedup key to upsert on the way market_fees does. Duplicates from
// a re-upload can just be deleted manually from the table.
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "AUTH_REQUIRED" }, { status: 401 });

  const { data: profile } = await supabase.from("profiles").select("role, client_id, scope_owner").eq("id", user.id).single();
  if (!profile || !["superadmin", "client_admin", "branch_manager"].includes(profile.role)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }

  const form = await req.formData();
  const file = form.get("file") as File | null;
  if (!file) return NextResponse.json({ error: "NO_FILE" }, { status: 400 });

  // Read and write as the signed-in user: row-level security decides which record they may add to,
  // and the history shows who uploaded.
  const recordId = String(form.get("record_id") ?? "");
  const { data: record } = await supabase.from("price_records").select("id,client_id,platform,jenis_toko").eq("id", recordId).maybeSingle();
  if (!record) return NextResponse.json({ error: "Open a price record first." }, { status: 400 });
  const admin = createAdminClient();

  // The fee table, to spell each fee column exactly as the calculator reads it and to flag rows with no fee match.
  const feeRows: Record<string, string>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await admin.from("market_fees").select("platform,jenis_toko,category,sub_category,jenis_product")
      .eq("client_id", FEE_SOURCE_CLIENT_ID).order("id").range(from, from + 999);
    feeRows.push(...((data as Record<string, string>[]) || []));
    if (!data || data.length < 1000) break;
  }
  const matcher = makeFeeMatcher(feeRows);

  const buf = Buffer.from(await file.arrayBuffer());
  const wb = XLSX.read(buf, { type: "buffer" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const matrix: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
  const headerIdx = findHeaderRow(matrix);
  if (headerIdx === -1) return NextResponse.json({ error: "Couldn't find a header row with Item Product/Harga Jual columns" }, { status: 400 });

  const header = (matrix[headerIdx] || []).map((h) => String(h ?? "").trim());
  const colIdx = (name: string) => header.findIndex((h) => h === name || h.startsWith(name));

  const mapped = matrix.slice(headerIdx + 1)
    // The template's row 2 is a "[Sample] …" example: never imported. Rows without a product name are skipped too.
    .filter((r) => { const n = String(r[colIdx("Item Product")] ?? "").trim(); return n && !/^\[sample\]/i.test(n); })
    .map((r) => {
      const row: Record<string, unknown> = { client_id: record.client_id, record_id: record.id };
      for (const h of HEADER_MAP) {
        const idx = colIdx(h.header);
        const raw = idx === -1 ? "" : r[idx];
        row[h.field] = h.kind === "text" ? String(raw ?? "").trim() : parseNum(raw);
      }
      row.jenis_toko = record.jenis_toko ?? "";
      if (record.platform) row.platform = record.platform;
      matcher.fix(row);
      return row;
    });

  if (!mapped.length) return NextResponse.json({ error: "No product rows found under the header" }, { status: 400 });

  const CHUNK = 500;
  let imported = 0;
  for (let i = 0; i < mapped.length; i += CHUNK) {
    const slice = mapped.slice(i, i + CHUNK);
    const { error } = await supabase.from("price_calc_items").insert(slice);
    if (error) return NextResponse.json({ error: error.message, imported }, { status: 500 });
    imported += slice.length;
  }

  const noFee = mapped.filter((r) => !matcher.has(r)).length;
  return NextResponse.json({ ok: true, imported, no_fee: noFee });
}
