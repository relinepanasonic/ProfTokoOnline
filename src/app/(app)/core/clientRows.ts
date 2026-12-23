export type Kind = "owner" | "brand" | "store";
export type LinkRow = { owner: string | null; brand: string | null; store_name: string | null };
export type BrandRow = { key: string; brand: string; owner: string; stores: string[] };

/**
 * One row per brand (its owner and its stores), A to Z by brand. Owners and stores that have no brand yet get
 * their own row at the end.
 */
export function buildBrandRows(owners: string[], brands: string[], stores: string[], links: LinkRow[], q = ""): BrandRow[] {
  const rows = new Map<string, BrandRow>();
  const brandRow = (brand: string) => {
    let r = rows.get(`b:${brand}`);
    if (!r) rows.set(`b:${brand}`, (r = { key: `b:${brand}`, brand, owner: "", stores: [] }));
    return r;
  };
  for (const b of brands) brandRow(b);
  const ownerSeen = new Set<string>();
  const storeSeen = new Set<string>();
  for (const l of links) {
    if (!l.brand) continue;
    const r = brandRow(l.brand);
    if (l.owner && !r.owner) r.owner = l.owner;
    if (l.store_name && !storeSeen.has(l.store_name)) { r.stores.push(l.store_name); storeSeen.add(l.store_name); }
  }
  for (const r of rows.values()) if (r.owner) ownerSeen.add(r.owner);
  // stores without a brand, then owners with nothing at all
  for (const l of links) {
    if (l.brand || !l.store_name || storeSeen.has(l.store_name)) continue;
    storeSeen.add(l.store_name);
    rows.set(`s:${l.store_name}`, { key: `s:${l.store_name}`, brand: "", owner: l.owner || "", stores: [l.store_name] });
    if (l.owner) ownerSeen.add(l.owner);
  }
  for (const s of stores) if (!storeSeen.has(s)) rows.set(`s:${s}`, { key: `s:${s}`, brand: "", owner: "", stores: [s] });
  for (const o of owners) if (!ownerSeen.has(o)) rows.set(`o:${o}`, { key: `o:${o}`, brand: "", owner: o, stores: [] });

  const az = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
  const needle = q.trim().toLowerCase();
  return [...rows.values()]
    .filter((r) => !needle || [r.brand, r.owner, ...r.stores].some((v) => v.toLowerCase().includes(needle)))
    .map((r) => ({ ...r, stores: [...r.stores].sort(az) }))
    .sort((a, b) => (!a.brand !== !b.brand ? (a.brand ? -1 : 1) : az(a.brand, b.brand) || az(a.owner, b.owner) || az(a.stores[0] || "", b.stores[0] || "")));
}
