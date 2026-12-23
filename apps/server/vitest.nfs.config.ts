import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The NFS integration test (`pnpm test:nfs`): it mounts real exports through the mount helper,
// systemd and polkit, so it runs only in the CI job that sets them up (.github/workflows/ci.yml,
// job `nfs`). The normal server project leaves these files out.
const conditions = ["@not-unreachable/source", "node", "development|production"];

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    name: "server-nfs",
    environment: "node",
    include: ["src/**/*.nfs.test.ts"],
    // A mount waits on systemd, polkit and the NFS server; the outage steps set longer limits.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // One server, one admin, steps in order.
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
