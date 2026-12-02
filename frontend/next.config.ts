import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */     
  // Hide the floating Next.js Dev Tools badge during local development
  devIndicators: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
