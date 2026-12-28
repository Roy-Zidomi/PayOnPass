import type { NextConfig } from "next";

const config: NextConfig = {
  // `next dev` would write an AGENTS.md into this folder.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
  devIndicators: false,
  typedRoutes: true,
  turbopack: { rules: { "*.css": { loaders: ["@tailwindcss/turbopack"] } } },
  headers: () => [
    {
      source: "/:path*",
      headers: [
        // Nobody may put this app in a frame and trick a visitor into approving a transaction.
        {
          key: "content-security-policy",
          value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
        },
        { key: "x-frame-options", value: "DENY" },
        { key: "x-content-type-options", value: "nosniff" },
        { key: "referrer-policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
};

export default config;
