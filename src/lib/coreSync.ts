// "Sync from uploads": ADD to the Core List whatever the uploads mention and the list lacks. It never removes or
// rewrites anything — names typed or renamed by hand stay as they are.
export type UploadRow = { client_id: string; meta: { pic_client?: string; store_name?: string; brand?: string } | null };
export type ExistingLink = { client_id: string; owner: string | null; brand: string | null; store_name: string | null };
export type NameRow = { client_id: string; kind: "owner" | "brand" | "store"; value: string };

/** `uploads` must be oldest first: the newest non-empty owner / brand of a store wins. */
export function planCoreSync(uploads: UploadRow[], links: ExistingLink[]): { links: ExistingLink[]; names: NameRow[] } {
  const found = new Map<string, ExistingLink>();
  for (const u of uploads) {
    const store = u.meta?.store_name?.trim();
    if (!store) continue;
    const key = `${u.client_id}|${store}`;
    const cur = found.get(key) || { client_id: u.client_id, owner: null, brand: null, store_name: store };
    cur.owner = u.meta?.pic_client?.trim() || cur.owner;
    cur.brand = u.meta?.brand?.trim() || cur.brand;
    found.set(key, cur);
  }
  const haveStore = new Set(links.filter((l) => l.store_name).map((l) => `${l.client_id}|${l.store_name!.toLowerCase()}`));
  const havePair = new Set(links.filter((l) => !l.store_name).map((l) => `${l.client_id}|${l.owner}|${l.brand}`));
  const add: ExistingLink[] = [];
  const names = new Map<string, NameRow>();
  for (const s of found.values()) {
    if (haveStore.has(`${s.client_id}|${s.store_name!.toLowerCase()}`)) continue; // already listed: leave it alone
    add.push(s);
    const pair = `${s.client_id}|${s.owner}|${s.brand}`;
    if (s.owner && s.brand && !havePair.has(pair)) { havePair.add(pair); add.push({ ...s, store_name: null }); }
    for (const [kind, value] of [["owner", s.owner], ["brand", s.brand], ["store", s.store_name]] as const) {
      if (value) names.set(`${s.client_id}|${kind}|${value}`, { client_id: s.client_id, kind, value });
    }
  }
  return { links: add, names: [...names.values()] };
}
