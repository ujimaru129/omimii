import { Suspense } from "react";
import { SalesView } from "../../../src/client/admin/SalesView";

export default function Page() {
  return (
    <Suspense>
      <SalesView />
    </Suspense>
  );
}
