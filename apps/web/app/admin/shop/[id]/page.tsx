import { ShopItemView } from "../../../../src/client/admin/ShopAdminView";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ShopItemView id={(await params).id} />;
}
