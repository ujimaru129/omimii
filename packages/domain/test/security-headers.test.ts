import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, securityHeaders } from "../src/index";

const env = { supabaseUrl: "https://abc.supabase.co/", previewBaseUrl: "https://pub.example.net/previews", mediaBaseUrl: "https://media.example.net" };
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `) || d === name);

describe("security headers", () => {
  it("CSP allows only our API, Supabase Auth and the storage / media origins", () => {
    const csp = contentSecurityPolicy(env);
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://abc.supabase.co https://pub.example.net https://media.example.net https://*.r2.cloudflarestorage.com");
    expect(directive(csp, "media-src")).toBe("media-src 'self' blob: https://pub.example.net https://media.example.net https://*.r2.cloudflarestorage.com");
    expect(directive(csp, "object-src")).toBe("object-src 'none'");
    expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(directive(csp, "base-uri")).toBe("base-uri 'self'");
    expect(directive(csp, "form-action")).toBe("form-action 'self' https://checkout.stripe.com");
    expect(csp).not.toContain("'unsafe-eval'");
    // WebAssembly compilation only (CMS upload hashing), never eval
    expect(directive(csp, "script-src")).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("dev adds eval / websockets for fast refresh and drops HSTS; prod has HSTS", () => {
    const dev = contentSecurityPolicy({ ...env, dev: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain(" ws:");
    expect(dev).not.toContain("upgrade-insecure-requests");
    expect(securityHeaders({ ...env, dev: true }).some((h) => h.key === "Strict-Transport-Security")).toBe(false);
    const prod = securityHeaders(env);
    expect(prod.find((h) => h.key === "Strict-Transport-Security")?.value).toContain("max-age=");
    expect(prod.find((h) => h.key === "X-Content-Type-Options")?.value).toBe("nosniff");
    expect(prod.find((h) => h.key === "Permissions-Policy")?.value).toContain("microphone=()");
  });

  it("plain-http (local) serving: no HSTS and no upgrade-insecure-requests", () => {
    expect(contentSecurityPolicy({ ...env, insecure: true })).not.toContain("upgrade-insecure-requests");
    expect(securityHeaders({ ...env, insecure: true }).some((h) => h.key === "Strict-Transport-Security")).toBe(false);
  });

  it("missing or malformed origins are skipped, never written as-is", () => {
    const csp = contentSecurityPolicy({ supabaseUrl: "not a url" });
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' https://*.r2.cloudflarestorage.com");
    expect(csp).not.toContain("not a url");
  });
});
