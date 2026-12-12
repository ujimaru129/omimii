import { recordEvents } from "@mimii/server";
import { readDeps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anonymous funnel counts (no cookies, no identifiers stored). */
export const POST = (req: Request) => {
  const d = readDeps();
  return recordEvents({ db: d.db, environment: d.environment, rateLimitKey: eventsKey() })(req);
};

function eventsKey(): Uint8Array {
  const v = process.env.EVENTS_RATE_LIMIT_KEY ?? process.env.MEDIA_TICKET_SECRET;
  if (!v) throw new Error("missing env EVENTS_RATE_LIMIT_KEY");
  return new TextEncoder().encode(v);
}
