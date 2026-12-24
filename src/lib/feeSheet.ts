import ExcelJS from "exceljs";
import { splitTypes } from "@/lib/feeSuggest";

// The "Massive Calculator" template: an Excel file whose Platform / Category / Sub Category /
// Jenis Product cells are DROPDOWNS filled from the real fee table (market_fees), each one narrowing the next,
// plus a "Fee check" column that says at once whether the row matches a fee row the system can read.
// The shop type (Regular / Star / Mall) is not in the file: it is chosen in the app, in the fee form of the price record.

export type FeeKeyRow = { platform: string; jenis_toko: string; category: string; sub_category: string; jenis_product: string };

export const TEMPLATE_ROWS = 5000; // rows 2..5001 carry the dropdowns and the check
export const SAMPLE_PREFIX = "[Sample]"; // row 2 is an example: locked, grey, and ignored by the upload
const SEP = "|";
const s = (v: unknown) => String(v ?? "").trim();
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Distinct, trimmed, sorted fee rows. */
export function cleanFees(rows: Partial<FeeKeyRow>[]): FeeKeyRow[] {
  const seen = new Map<string, FeeKeyRow>();
  for (const r of rows) {
    const x = { platform: s(r.platform), jenis_toko: s(r.jenis_toko), category: s(r.category), sub_category: s(r.sub_category), jenis_product: s(r.jenis_product) };
    if (!x.platform || !x.jenis_toko || !x.category || !x.sub_category || !x.jenis_product) continue;
    seen.set([x.platform, x.jenis_toko, x.category, x.sub_category, x.jenis_product].join("\u0001"), x);
  }
  return [...seen.values()].sort((a, b) =>
    cmp(a.platform, b.platform) || cmp(a.jenis_toko, b.jenis_toko) || cmp(a.category, b.category) || cmp(a.sub_category, b.sub_category) || cmp(a.jenis_product, b.jenis_product));
}

type Level = { keys: string[]; values: string[] };
function level(fees: FeeKeyRow[], keyOf: (f: FeeKeyRow) => string, valOf: (f: FeeKeyRow) => string): Level {
  const seen = new Set<string>(); const out: { k: string; v: string }[] = [];
  for (const f of fees) { const k = keyOf(f), v = valOf(f); const id = k + "\u0001" + v; if (!seen.has(id)) { seen.add(id); out.push({ k, v }); } }
  return { keys: out.map((o) => o.k), values: out.map((o) => o.v) };
}

export async function buildTemplate(feesIn: Partial<FeeKeyRow>[]): Promise<Buffer> {
  const fees = cleanFees(feesIn);
  const wb = new ExcelJS.Workbook();
  wb.creator = "ProfTokoOnline";

  const ws = wb.addWorksheet("Products", { views: [{ state: "frozen", ySplit: 1 }] });
  const how = wb.addWorksheet("How to fill");
  const lists = wb.addWorksheet("Lists", { state: "hidden" });
  const feeWs = wb.addWorksheet("Fees", { state: "hidden" });
  const searchWs = wb.addWorksheet("Search", { state: "hidden" });

  // ---- hidden: the fee table, and the cascading lists built from it (sorted, so each key's values sit together)
  feeWs.addRow(["Platform", "Jenis Toko", "Category", "Sub Category", "Jenis Product"]);
  for (const f of fees) feeWs.addRow([f.platform, f.jenis_toko, f.category, f.sub_category, f.jenis_product]);
  const feeLast = fees.length + 1;

  // Search: one row per PRODUCT TYPE inside each Jenis Product cell, longest first (the most specific type wins).
  // Column A is padded with spaces so a type only matches as whole words of the product name.
  const typeRows: { item: string; f: FeeKeyRow }[] = [];
  const seenType = new Set<string>();
  for (const f of fees) for (const item of splitTypes(f.jenis_product)) {
    const k = [item.toLowerCase(), f.platform, f.category, f.sub_category, f.jenis_product].join("\u0001");
    if (!seenType.has(k)) { seenType.add(k); typeRows.push({ item, f }); }
  }
  typeRows.sort((a, b) => b.item.length - a.item.length);
  searchWs.addRow(["Type", "Platform", "Category", "Sub Category", "Jenis Product"]);
  for (const t of typeRows) {
    // SEARCH treats ? * ~ as wildcards: escape them.
    const esc = t.item.replace(/[~?*]/g, (c) => "~" + c);
    searchWs.addRow([` ${esc} `, t.f.platform, t.f.category, t.f.sub_category, t.f.jenis_product]);
  }
  const sN = typeRows.length + 1;

  const platforms = [...new Set(fees.map((f) => f.platform))];
  // The shop type is not part of the file, so lists are the union over all shop types of a platform.
  const byName = [...fees].sort((a, b) => cmp(a.platform, b.platform) || cmp(a.category, b.category) || cmp(a.sub_category, b.sub_category) || cmp(a.jenis_product, b.jenis_product));
  const l1 = level(byName, (f) => f.platform, (f) => f.category);
  const l2 = level(byName, (f) => [f.platform, f.category].join(SEP), (f) => f.sub_category);
  const l3 = level(byName, (f) => [f.platform, f.category, f.sub_category].join(SEP), (f) => f.jenis_product);
  const put = (col: number, head: string, vals: string[]) => { lists.getCell(1, col).value = head; vals.forEach((v, i) => { lists.getCell(i + 2, col).value = v; }); };
  put(1, "Platform", platforms);
  put(6, "key1", l1.keys); put(7, "Category", l1.values);
  put(9, "key2", l2.keys); put(10, "Sub Category", l2.values);
  put(12, "key3", l3.keys); put(13, "Jenis Product", l3.values);

  // A dependent list: the block of `valCol` whose key (in `keyCol`) equals `keyExpr`.
  const dep = (keyCol: string, valCol: string, n: number, keyExpr: string) =>
    `OFFSET(Lists!$${valCol}$1,MATCH(${keyExpr},Lists!$${keyCol}$1:$${keyCol}$${n + 1},0)-1,0,COUNTIF(Lists!$${keyCol}$1:$${keyCol}$${n + 1},${keyExpr}),1)`;

  // ---- Products sheet
  // Prices and size first, then the fee category. The upload finds columns by header name, so the order is free.
  const heads = ["Item Product", "Platform", "Harga Jual", "Modal Produk", "Berat (Kg)", "Volume (cm3)", "Category", "Sub Category", "Jenis Product", "Fee check", "Match row"];
  ws.addRow(heads);
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: "FF0A1628" } };
  head.eachCell((c, i) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: i === 2 || (i >= 7 && i <= 9) ? "FFE8C84A" : "FFD9E2F3" } }; c.alignment = { vertical: "middle", wrapText: true }; });
  head.height = 30;
  [34, 16, 14, 14, 11, 13, 26, 32, 60, 22, 10].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.getColumn(9).alignment = { wrapText: false };

  const ex = fees.find((f) => f.platform === "Shopee") || fees[0];
  if (ex) ws.addRow([`${SAMPLE_PREFIX} Kipas Angin`, ex.platform, 129000, 85000, 1.2, 9000, ex.category, ex.sub_category, ex.jenis_product]);

  // Default platform on every empty row, so Category can be opened at once. A row with no Item Product is never read.
  const defPlatform = platforms.includes("Shopee") ? "Shopee" : platforms[0];
  const askFirst = { showInputMessage: true, promptTitle: "Pick in order", prompt: "Platform → Category → Sub Category → Jenis Product. Change Platform first if this product is not on the default." };

  const stop = { showErrorMessage: true, errorStyle: "stop" as const, errorTitle: "Pick from the list", error: "Choose a value from the dropdown list. Typed values are not accepted, so the system can always read them." };
  for (let r = 2; r <= TEMPLATE_ROWS + 1; r++) {
    if (r >= 3) ws.getCell(`B${r}`).value = defPlatform;
    ws.getCell(`B${r}`).dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$A$2:$A$${platforms.length + 1}`], ...stop };
    ws.getCell(`G${r}`).dataValidation = { type: "list", allowBlank: true, formulae: [dep("F", "G", l1.keys.length, `$B${r}`)], ...askFirst, ...stop };
    ws.getCell(`H${r}`).dataValidation = { type: "list", allowBlank: true, formulae: [dep("I", "J", l2.keys.length, `$B${r}&"${SEP}"&$G${r}`)], ...stop };
    ws.getCell(`I${r}`).dataValidation = { type: "list", allowBlank: true, formulae: [dep("L", "M", l3.keys.length, `$B${r}&"${SEP}"&$G${r}&"${SEP}"&$H${r}`)], ...stop };
    for (const col of ["C", "D", "E", "F"]) {
      ws.getCell(`${col}${r}`).dataValidation = { type: "decimal", operator: "greaterThanOrEqual", allowBlank: true, formulae: [0], showErrorMessage: true, errorStyle: "stop", errorTitle: "Numbers only", error: "Type a number (no Rp, no text)." };
    }
    ws.getCell(`C${r}`).numFmt = "#,##0"; ws.getCell(`D${r}`).numFmt = "#,##0";
    const f = (c: string) => `Fees!$${c}$2:$${c}$${feeLast}`;
    if (r >= 3 && typeRows.length) {
      // The product name finds the Jenis Product: Category / Sub Category / Jenis Product fill themselves from the first
      // product type (longest first) found as whole words in the name, for this Platform. Pick from a dropdown to
      // override: the cells after it then clear until you pick them too.
      const name = `" "&SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(SUBSTITUTE($A${r},",", " "),".", " "),"(", " "),")", " "),"/", " "),"-", " ")&" "`;
      ws.getCell(`K${r}`).value = { formula: `IF(OR($A${r}="",$B${r}=""),"",IFERROR(MATCH(1,INDEX(ISNUMBER(SEARCH(Search!$A$2:$A$${sN},${name}))*(Search!$B$2:$B$${sN}=$B${r}),0),0),""))` };
      const pick = (col: string) => `INDEX(Search!$${col}$2:$${col}$${sN},$K${r})`;
      ws.getCell(`G${r}`).value = { formula: `IF($K${r}="","",${pick("C")})` };
      ws.getCell(`H${r}`).value = { formula: `IF($K${r}="","",IF($G${r}=${pick("C")},${pick("D")},""))` };
      ws.getCell(`I${r}`).value = { formula: `IF($K${r}="","",IF(AND($G${r}=${pick("C")},$H${r}=${pick("D")}),${pick("E")},""))` };
    }
    for (const col of "ABCDEFGHI") ws.getCell(`${col}${r}`).protection = { locked: r === 2 }; // row 2 (the sample) is locked
    ws.getCell(`J${r}`).value = {
      formula: `IF($A${r}="","",IF(SUMPRODUCT((${f("A")}=$B${r})*(${f("C")}=$G${r})*(${f("D")}=$H${r})*(${f("E")}=$I${r}))>0,"✓ OK","✗ not in the fee list"))`,
    };
  }
  ws.addConditionalFormatting({
    ref: `J2:J${TEMPLATE_ROWS + 1}`,
    rules: [
      { type: "containsText", operator: "containsText", text: "✓", priority: 1, style: { font: { color: { argb: "FF15803D" }, bold: true } } },
      { type: "containsText", operator: "containsText", text: "✗", priority: 2, style: { font: { color: { argb: "FFB91C1C" }, bold: true } } },
    ],
  });

  // Long names (a Jenis Product can list many product types) stay inside their own column: wrap them, with a fixed
  // two-line row height so rows don't grow huge. Widen the row or column in Excel to read the rest.
  for (let r = 2; r <= TEMPLATE_ROWS + 1; r++) {
    ws.getRow(r).height = 31;
    for (const col of "ABGHI") ws.getCell(`${col}${r}`).alignment = { wrapText: true, vertical: "top" };
  }
  ws.getColumn(11).hidden = true;

  // Sample row: grey and locked, so nobody types over it (the upload skips it anyway).
  ws.getRow(2).eachCell((c) => { c.font = { italic: true, color: { argb: "FF9CA3AF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F4F6" } }; });
  // Protect the sheet WITHOUT a password: the header, the sample row and the Fee check column cannot be edited by
  // accident; every product cell (rows 3+) stays free. (Review → Unprotect Sheet removes it.)
  await ws.protect("", { selectLockedCells: true, selectUnlockedCells: true, formatCells: true, formatColumns: true, formatRows: true, sort: true, autoFilter: true });

  // ---- How to fill
  how.getColumn(1).width = 110;
  const TITLES = ["Cara mengisi sheet Massive Calculator", "How to fill the Massive Calculator sheet"];
  [
    TITLES[0],
    "",
    "1. Buka sheet 'Products'. Baris 2 hanya contoh (abu-abu, terkunci, tidak ikut di-upload). Mulai dari baris 3, satu produk per baris. Kolom kuning adalah dropdown: klik selnya lalu pakai tanda panah.",
    "2. Ketik nama produk (Item Product) dulu. Category, Sub Category, dan Jenis Product akan terisi sendiri kalau nama produk mengandung jenis produk yang dikenal (contoh 'Kipas Angin'). Cek hasilnya.",
    "3. Ketik Harga Jual, Modal Produk (harga beli), Berat (Kg), dan Volume (cm3) berupa angka saja (tanpa 'Rp', tanpa titik). Maksimal 5.000 produk per file.",
    "4. Kalau kategori kosong atau salah, pilih berurutan: Platform → Category → Sub Category → Jenis Product. Kalau salah satu diganti, kolom sesudahnya akan kosong: pilih juga. Platform otomatis Shopee: ganti kalau produk ada di platform lain.",
    "5. Kolom 'Fee check' harus ✓ OK. Kalau ✗, ada dropdown yang berubah atau masih kosong: pilih lagi.",
    "6. Jangan ubah nama, pindahkan, atau hapus baris judul kolom. Jangan tambah kolom Owner atau Store: file masuk ke price record yang sedang dibuka.",
    "7. SIMPAN (Save) file di Excel, lalu pakai 'Upload Bulk' di halaman Price Calculator. Tipe toko (Regular, Star, Mall) dan program dipilih di aplikasi setelah upload.",
    "",
    "Google Sheets: File → Import → Upload file ini. Kalau dropdown bertingkat tidak jalan di Sheets, kolom 'Fee check' dan proses upload tetap menangkap baris yang salah.",
    "Daftar pilihan diambil dari tabel Marketplace Fee pada hari file diunduh. Unduh ulang setelah tabel fee berubah.",
    "",
    TITLES[1],
    "",
    "1. Go to the 'Products' sheet. Row 2 is only a sample (grey, locked, ignored by the upload). Start on row 3, one product per row. The yellow columns are dropdowns: click the cell and use the arrow.",
    "2. Type the Item Product name first. Category, Sub Category and Jenis Product then fill themselves when the name contains a known product type (for example 'Kipas Angin'). Check them.",
    "3. Type Harga Jual, Modal Produk (your buying price), Berat (Kg) and Volume (cm3) as plain numbers (no 'Rp', no dots). You can fill up to 5,000 products per file.",
    "4. If a category is empty or wrong, pick in this order: Platform → Category → Sub Category → Jenis Product. When you change one, the cells after it clear: pick those too. Platform is pre-filled with Shopee: change it when a product is on another platform.",
    "5. The 'Fee check' column must say ✓ OK. If it says ✗, one of the dropdowns was changed or left empty: pick it again.",
    "6. Do not rename, move or delete the header row. Do not add Owner or Store columns: the file goes into the price record you have open.",
    "7. SAVE the file in Excel, then use 'Upload Bulk' on the Price Calculator page. The shop type (Regular, Star, Mall) and the programs are chosen in the app after the upload.",
    "",
    "Google Sheets: File → Import → Upload this file. If Sheets does not keep a dependent dropdown, the 'Fee check' column and the upload still catch a wrong row.",
    "The lists come from the Marketplace Fee table as of the day you downloaded the file. Download it again after the fee table changes.",
  ].forEach((t, i) => { const c = how.getCell(i + 1, 1); c.value = t; c.alignment = { wrapText: true, vertical: "top" }; if (TITLES.includes(t)) c.font = { bold: true, size: 14 }; });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
