import { giftAction } from "@mimii/server";
import { deps } from "../../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = ["reissue", "cancel", "keep"] as const;

export async function POST(req: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await params;
  const a = ACTIONS.find((x) => x === action);
  if (!a) return new Response(JSON.stringify({ error: { code: "not_found", message: "not found", requestId: crypto.randomUUID() } }), { status: 404, headers: { "content-type": "application/json" } });
  return giftAction(deps(), a)(req, id);
}
