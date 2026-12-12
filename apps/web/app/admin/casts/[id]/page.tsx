import { CastView } from "../../../../src/client/admin/CastsView";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <CastView id={(await params).id} />;
}
