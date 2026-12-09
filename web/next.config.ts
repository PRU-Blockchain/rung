import path from "node:path";

import type { NextConfig } from "next";

// The API routes (app/api/[...path]/route.ts) run the backend in ../service and the browser side
// lives in ../client/src/web: both are TypeScript sources outside this folder, linked as local
// packages (package.json: "file:../client", "file:../service"). Next compiles them like its own
// code (transpilePackages) and is told that the project root is the repository, so Turbopack may
// read them and Vercel's file tracing includes them in the function bundle.
const repositoryRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  transpilePackages: ["@rung/client", "@rung/service"],
  outputFileTracingRoot: repositoryRoot,
  turbopack: { root: repositoryRoot },
};

export default nextConfig;
