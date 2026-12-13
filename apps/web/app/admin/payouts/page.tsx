import { Suspense } from "react";
import { PayoutsView } from "../../../src/client/admin/PayoutsView";

export default function Page() {
  return (
    <Suspense>
      <PayoutsView />
    </Suspense>
  );
}
