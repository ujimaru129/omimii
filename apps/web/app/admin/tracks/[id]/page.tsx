import { TrackView } from "../../../../src/client/admin/TrackView";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <TrackView id={(await params).id} />;
}
