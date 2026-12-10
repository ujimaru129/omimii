import { createRemoteJWKSet, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from "jose";
import { AppError } from "./errors";
import type { Db } from "./db";

export interface AuthUser {
  id: string;
  /** Authenticator assurance level from Supabase Auth ("aal1" | "aal2"). */
  aal: string | undefined;
  /** epoch seconds of the most recent authentication (for re-auth gated actions). */
  authTime: number | undefined;
}

export type JwtVerifier = (token: string) => Promise<AuthUser>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Verifies a Supabase access token: signature (JWKS), issuer, audience, expiry. The user id comes
 * from the token only, never from request bodies.
 */
export function createJwtVerifier(opts: {
  issuer: string;
  audience: string;
  jwksUrl?: string;
  key?: JWTVerifyGetKey;
}): JwtVerifier {
  const getKey = opts.key ?? (opts.jwksUrl ? createRemoteJWKSet(new URL(opts.jwksUrl)) : undefined);
  if (!getKey) throw new Error("JWT verifier needs jwksUrl or key");
  return async (token) => {
    let payload: JWTPayload & { aal?: string; amr?: { method: string; timestamp: number }[] };
    try {
      ({ payload } = await jwtVerify(token, getKey, {
        issuer: opts.issuer,
        audience: opts.audience,
        algorithms: ["ES256", "RS256", "EdDSA"],
        clockTolerance: 30,
      }));
    } catch {
      throw new AppError("unauthenticated", "invalid token");
    }
    if (!payload.sub || !UUID.test(payload.sub)) throw new AppError("unauthenticated", "invalid subject");
    const authTime = payload.amr?.reduce((m, a) => Math.max(m, a.timestamp ?? 0), 0) || payload.iat;
    return { id: payload.sub, aal: payload.aal, authTime };
  };
}

export function bearerToken(req: Request): string {
  const h = req.headers.get("authorization");
  const m = h ? /^Bearer\s+(.+)$/i.exec(h) : null;
  if (!m?.[1]) throw new AppError("unauthenticated", "missing bearer token");
  return m[1];
}

export async function requireUser(req: Request, verify: JwtVerifier): Promise<AuthUser> {
  return verify(bearerToken(req));
}

export async function optionalUser(req: Request, verify: JwtVerifier): Promise<AuthUser | null> {
  if (!req.headers.get("authorization")) return null;
  return verify(bearerToken(req));
}

export type StaffRole = "admin" | "editor" | "finance" | "support";

/**
 * Staff authorization is decided on the server from staff_roles + MFA, never by UI visibility.
 * Denials are written to the audit log.
 */
export async function requireStaff(db: Db, user: AuthUser, roles: StaffRole[], action: string): Promise<void> {
  const allowed = await db.query<{ ok: boolean }>("select public.staff_has_role($1, $2) as ok", [user.id, roles]);
  const ok = allowed.rows[0]?.ok === true;
  const mfa = user.aal === "aal2";
  if (!ok || !mfa) {
    await db.query("select public.audit($1, $2, null, $3, 'denied')", [
      user.id,
      action,
      JSON.stringify({ reason: ok ? "mfa_required" : "role", roles }),
    ]);
    throw new AppError("forbidden", ok ? "MFA required" : "insufficient role");
  }
}
