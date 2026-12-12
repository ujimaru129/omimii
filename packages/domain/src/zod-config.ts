import { z } from "zod";

/**
 * Zod compiles parsers with `new Function` when eval is allowed, and probes for it once. Under the
 * web CSP (no 'unsafe-eval', ADR-0014) that probe is reported as a policy violation even though it
 * is caught. Our payloads are small, so the interpreted path is used everywhere (web, app, server).
 */
z.config({ jitless: true });
