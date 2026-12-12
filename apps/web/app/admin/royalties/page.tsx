import { Suspense } from "react";
import { RoyaltiesView } from "../../../src/client/admin/RoyaltiesView";

export default function Page() {
  return (
    <Suspense>
      <RoyaltiesView />
    </Suspense>
  );
}
