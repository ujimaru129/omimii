import { stripeWebhook } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Raw body is read inside the handler (req.text()) for signature verification.
export const POST = (req: Request) => stripeWebhook(deps())(req);
