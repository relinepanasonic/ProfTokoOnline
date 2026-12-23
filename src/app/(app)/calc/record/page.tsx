"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalcTabs } from "../CalcTabs";
import { RecordView } from "../RecordView";

function Record() {
  const q = useSearchParams();
  const router = useRouter();
  const id = q.get("id");
  useEffect(() => { if (!id) router.replace("/calc"); }, [id, router]);
  return id ? <RecordView key={id} recordId={id} fromId={q.get("from") ?? ""} /> : null;
}

export default function Page() {
  return (
    <>
      <CalcTabs />
      <Suspense fallback={null}><Record /></Suspense>
    </>
  );
}
