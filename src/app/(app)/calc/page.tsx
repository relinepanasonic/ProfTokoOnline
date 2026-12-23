import { CalcTabs } from "./CalcTabs";
import { RecordList } from "./RecordList";

export const dynamic = "force-dynamic";

// Price Calculator opens on the table of all price records; one record is /calc/record?id=…
export default function Page() {
  return (
    <>
      <CalcTabs />
      <RecordList />
    </>
  );
}
