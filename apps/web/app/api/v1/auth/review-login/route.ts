import { reviewLogin } from "@mimii/server";
import { reviewLoginDeps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Store review sign-in (ADR-0035). 404 unless FEATURE_REVIEW_LOGIN is on and REVIEW_LOGIN_UNTIL is ahead. */
export const POST = (req: Request) => reviewLogin(reviewLoginDeps())(req);
