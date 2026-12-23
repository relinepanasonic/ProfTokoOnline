export type Kind = "owner" | "brand" | "store";
export type LinkRow = { owner: string | null; brand: string | null; store_name: string | null };
export type ClientGroup = { owner: string; rows: { brand: string; store: string }[] };

/** Owner → (brand, store) rows. Every name appears once, also the ones not connected yet (owner "" group). */
export function buildClientRows(owners: string[], brands: string[], stores: string[], links: LinkRow[], q = ""): ClientGroup[] {
  const ownerOfBrand = new Map<string, string>();
  for (const l of links) if (l.brand && l.owner && !ownerOfBrand.has(l.brand)) ownerOfBrand.set(l.brand, l.owner);

  const rows: { owner: string; brand: string; store: string }[] = [];
  const seen = new Set<string>();
  const usedBrand = new Set<string>();
  const usedStore = new Set<string>();
  for (const l of links) {
    if (!l.store_name || usedStore.has(l.store_name)) continue;
    const brand = l.brand || "";
    const owner = l.owner || ownerOfBrand.get(brand) || "";
    rows.push({ owner, brand, store: l.store_name });
    usedStore.add(l.store_name);
    if (brand) usedBrand.add(brand);
  }
  for (const b of new Set([...brands, ...ownerOfBrand.keys()])) {
    if (!usedBrand.has(b)) rows.push({ owner: ownerOfBrand.get(b) || "", brand: b, store: "" });
  }
  for (const s of stores) if (!usedStore.has(s)) rows.push({ owner: "", brand: "", store: s });
  for (const r of rows) seen.add(r.owner);
  for (const o of owners) if (!seen.has(o)) rows.push({ owner: o, brand: "", store: "" });

  const needle = q.trim().toLowerCase();
  const byOwner = new Map<string, { brand: string; store: string }[]>();
  for (const r of rows) {
    if (needle && ![r.owner, r.brand, r.store].some((v) => v.toLowerCase().includes(needle))) continue;
    const list = byOwner.get(r.owner) || [];
    list.push({ brand: r.brand, store: r.store });
    byOwner.set(r.owner, list);
  }
  // A to Z; the "not connected" group goes last.
  return [...byOwner.entries()]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    .map(([owner, list]) => ({ owner, rows: list.sort((a, b) => a.brand.localeCompare(b.brand) || a.store.localeCompare(b.store)) }));
}
