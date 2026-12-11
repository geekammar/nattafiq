import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Node runtime everywhere. Transactional writes must NEVER run on the
  // edge runtime (no transaction-capable pg Pool there).
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        // The service worker script must never be served from an HTTP
        // cache: a stale sw.js would delay updates indefinitely.
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
      {
        // Explicit manifest content type (Next serves .webmanifest
        // correctly by default; this pins it).
        source: "/manifest.webmanifest",
        headers: [{ key: "Content-Type", value: "application/manifest+json" }],
      },
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
