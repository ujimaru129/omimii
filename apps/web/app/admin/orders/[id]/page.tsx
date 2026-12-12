import { OrderView } from "../../../../src/client/admin/OrdersView";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <OrderView id={(await params).id} />;
}
