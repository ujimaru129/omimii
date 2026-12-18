import { Suspense } from "react";
import { CardsView } from "../../../src/client/admin/CardsView";

export default function Page() {
  return (
    <Suspense>
      <CardsView />
    </Suspense>
  );
}
