// Is an uploaded sheet the Massive Calculator template? Used by the upload pop-up (on choosing the file) and by the import API.

export const REQUIRED_HEADERS = ["Item Product", "Category", "Sub Category", "Jenis Product", "Modal Produk", "Harga Jual"];

const cells = (row: unknown[] | undefined) => (row || []).map((c) => String(c ?? "").trim());
const has = (header: string[], name: string) => header.some((h) => h === name || h.startsWith(name));

export function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const header = cells(rows[i]);
    if (REQUIRED_HEADERS.every((name) => has(header, name))) return i;
  }
  return -1;
}

/** A message for the person, or null when the sheet can be uploaded. */
export function templateProblem(rows: unknown[][]): string | null {
  const at = findHeaderRow(rows);
  if (at === -1) {
    return `This is not the Massive Calculator template: it needs the columns ${REQUIRED_HEADERS.join(", ")}. Download the template below, fill it in, and upload that file.`;
  }
  const name = cells(rows[at]).findIndex((h) => h.startsWith("Item Product"));
  const products = rows.slice(at + 1).filter((r) => { const n = String(r[name] ?? "").trim(); return n && !/^\[sample\]/i.test(n); });
  return products.length ? null : "This template has no products yet. Fill in at least one row below the sample, save the file, and upload it again.";
}
