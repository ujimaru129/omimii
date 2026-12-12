import { securityHeaders } from "../../packages/domain/src/security-headers";
import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages are shipped as TypeScript source.
  transpilePackages: ["@mimii/domain", "@mimii/server"],
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  async headers() {
    // Every page: CSP and friends (ADR-0014). Origins come from the deployment's configuration.
    const site = securityHeaders({
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      previewBaseUrl: process.env.PREVIEW_BASE_URL,
      mediaBaseUrl: process.env.MEDIA_BASE_URL,
      dev: process.env.NODE_ENV !== "production",
      insecure: !(process.env.WEB_BASE_URL ?? "https://").startsWith("https://"),
    });
    // The CMS is never indexed, and does not leak its URLs through Referer.
    const strict = [
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ];
    return [
      { source: "/:path*", headers: site },
      { source: "/admin/:path*", headers: strict },
      { source: "/admin", headers: strict },
      { source: "/api/v1/admin/:path*", headers: strict },
    ];
  },
};

export default config;
