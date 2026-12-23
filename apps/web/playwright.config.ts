import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3210);

/** Needs DATABASE_URL pointing at a throwaway Postgres. The suite builds and starts the app itself. */
export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure", viewport: { width: 1600, height: 1000 } },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1600, height: 1000 } } }],
  webServer: {
    command: `pnpm exec tsx e2e/reset-db.ts && pnpm build && pnpm exec next start -p ${port}`,
    url: `http://localhost:${port}/api/wallboard`,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
    // The offline planner keeps copilot answers deterministic in tests.
    env: Object.fromEntries(
      Object.entries({ ...process.env, COPILOT_ENGINE: "offline" }).filter((e): e is [string, string] => typeof e[1] === "string"),
    ),
  },
});
