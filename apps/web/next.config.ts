import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages are shipped as TypeScript source.
  transpilePackages: ["@mimii/domain", "@mimii/server"],
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  async headers() {
    // The CMS is never indexed or framed, and does not leak its URLs through Referer.
    const strict = [
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ];
    return [
      { source: "/admin/:path*", headers: strict },
      { source: "/admin", headers: strict },
      { source: "/api/v1/admin/:path*", headers: strict },
    ];
  },
};

export default config;
