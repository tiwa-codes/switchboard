import type { NextConfig } from "next";

const config: NextConfig = {
  // The Docker image runs the standalone server; `next start` needs the default output.
  output: process.env.BUILD_STANDALONE ? "standalone" : undefined,
  transpilePackages: ["@switchboard/engine", "@switchboard/queue"],
  serverExternalPackages: ["pg"],
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
};

export default config;
