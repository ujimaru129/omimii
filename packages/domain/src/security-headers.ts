/**
 * Browser security headers for the web app (release gate「重大脆弱性なし」, ADR-0014).
 * Origins the browser may talk to come from configuration, never from requests.
 *
 * script-src keeps 'unsafe-inline' because Next.js App Router streams inline bootstrap scripts;
 * a nonce-based policy needs per-request rendering (follow-up, ADR-0014). Everything else is
 * locked down: no plugins, no <base> hijack, no framing, forms only to us / Stripe Checkout,
 * fetch/XHR only to our API, Supabase Auth and the storage / media origins.
 */
export interface SecurityHeaderEnv {
  supabaseUrl?: string;
  previewBaseUrl?: string;
  mediaBaseUrl?: string;
  /** Development servers need eval for fast refresh; never in production builds. */
  dev?: boolean;
  /** Served over plain http (local checks only): no HSTS, no upgrade of subresources. */
  insecure?: boolean;
}

const origin = (u: string | undefined): string | null => {
  if (!u) return null;
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
};

/** CMS uploads go straight to R2 with presigned PUTs; QC listening uses presigned GETs. */
export const R2_ORIGIN = "https://*.r2.cloudflarestorage.com";
export const STRIPE_CHECKOUT_ORIGIN = "https://checkout.stripe.com";

export function contentSecurityPolicy(env: SecurityHeaderEnv): string {
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].join(" ");
  const media = [origin(env.previewBaseUrl), origin(env.mediaBaseUrl), R2_ORIGIN];
  const directives: [string, string][] = [
    ["default-src", "'self'"],
    // 'wasm-unsafe-eval' allows compiling WebAssembly only (not eval): the CMS hashes uploads with hash-wasm.
    ["script-src", uniq(["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", env.dev ? "'unsafe-eval'" : null])],
    ["style-src", "'self' 'unsafe-inline'"],
    ["img-src", uniq(["'self'", "data:", "blob:", ...media])],
    ["media-src", uniq(["'self'", "blob:", ...media])],
    ["font-src", "'self'"],
    ["connect-src", uniq(["'self'", origin(env.supabaseUrl), ...media, env.dev ? "ws:" : null])],
    ["worker-src", "'self' blob:"],
    ["object-src", "'none'"],
    ["base-uri", "'self'"],
    ["form-action", `'self' ${STRIPE_CHECKOUT_ORIGIN}`],
    ["frame-ancestors", "'none'"],
  ];
  if (!env.dev && !env.insecure) directives.push(["upgrade-insecure-requests", ""]);
  return directives.map(([k, v]) => (v ? `${k} ${v}` : k)).join("; ");
}

export function securityHeaders(env: SecurityHeaderEnv): { key: string; value: string }[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // The site plays audio and nothing else: no camera, microphone, location, sensors.
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ...(env.dev || env.insecure ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
  ];
}
