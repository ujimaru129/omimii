import { Suspense } from "react";
import { ShopOrdersView } from "../../../../src/client/admin/ShopAdminView";

export default function Page() {
  return (
    <Suspense>
      <ShopOrdersView />
    </Suspense>
  );
}
