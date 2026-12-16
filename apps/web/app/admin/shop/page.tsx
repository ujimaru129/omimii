import { Suspense } from "react";
import { ShopItemsView } from "../../../src/client/admin/ShopAdminView";

export default function Page() {
  return (
    <Suspense>
      <ShopItemsView />
    </Suspense>
  );
}
