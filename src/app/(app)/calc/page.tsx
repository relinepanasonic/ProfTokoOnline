"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { RecordList } from "./RecordList";
import { RecordView } from "./RecordView";

export const dynamic = "force-dynamic";

// The Massive Calculator: a list of dated price records, and one record at a time (?record=<id>).
function Calculator() {
  const q = useSearchParams();
  const id = q.get("record");
  return id ? <RecordView key={id} recordId={id} fromId={q.get("from") ?? ""} /> : <RecordList />;
}

export default function Page() {
  return (
    <>
      <style>{`
        .mode-tab{padding:7px 16px;border-radius:9px;border:1px solid var(--card-border);background:var(--glass);
          color:var(--text-2);font-weight:700;font-size:13px;cursor:pointer;text-decoration:none;display:inline-block}
        .mode-tab.on{background:linear-gradient(135deg,var(--gold),var(--gold-soft));color:var(--navy-deep);border-color:transparent}
      `}</style>
      <div style={{ display: "flex", gap: 8, marginBottom: 18 }}>
        <Link href="/calc" className="mode-tab on">Massive Calculator</Link>
        <Link href="/calc/marketplace-fee" className="mode-tab">Marketplace Fee</Link>
      </div>
      <Suspense fallback={null}><Calculator /></Suspense>
    </>
  );
}
