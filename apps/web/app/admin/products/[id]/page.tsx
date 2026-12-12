import { ProductView } from "../../../../src/client/admin/ProductView";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ProductView id={(await params).id} />;
}
