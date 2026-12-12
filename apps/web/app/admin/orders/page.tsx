import { Suspense } from "react";
import { OrdersView } from "../../../src/client/admin/OrdersView";

export default function Page() {
  return (
    <Suspense>
      <OrdersView />
    </Suspense>
  );
}
