// Spells the fee columns of an uploaded row exactly as market_fees does (case / spacing differences fixed) and tells
// whether the row's full combination exists in the fee table — a row without a match is read by the calculator as
// "No fee matched".

type Fee = Record<string, string | null | undefined>;
const FIELDS = ["platform", "jenis_toko", "category", "sub_category", "jenis_product"] as const;
const norm = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export function makeFeeMatcher(fees: Fee[]) {
  const canon = new Map<string, Map<string, string>>(FIELDS.map((f) => [f, new Map()]));
  const combos = new Set<string>();
  const anyToko = new Set<string>(); // the same without the shop type, for rows that do not have one yet
  for (const r of fees) {
    for (const f of FIELDS) { const v = String(r[f] ?? "").trim(); if (v) canon.get(f)!.set(norm(v), v); }
    combos.add(FIELDS.map((f) => norm(r[f])).join("\u0001"));
    anyToko.add(FIELDS.map((f) => (f === "jenis_toko" ? "" : norm(r[f]))).join("\u0001"));
  }
  return {
    /** Rewrites the five fee fields of `row` to the table's own spelling where they match. */
    fix(row: Record<string, unknown>) {
      for (const f of FIELDS) { const c = canon.get(f)!.get(norm(row[f])); if (c) row[f] = c; }
    },
    has(row: Record<string, unknown>) { return (norm(row.jenis_toko) ? combos : anyToko).has(FIELDS.map((f) => norm(row[f])).join("\u0001")); },
  };
}
