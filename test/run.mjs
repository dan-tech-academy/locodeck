import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.LOCODECK_TEST_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;
// tests get their own local state so a run never wipes the dev server's database
const STATE = process.env.LOCODECK_TEST_STATE || ".wrangler/test-state";

// fresh local D1 state, then apply migrations
rmSync(STATE, { recursive: true, force: true });
const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "locodeck", "--local", "--persist-to", STATE], {
  stdio: "inherit",
});
if (mig.status !== 0) {
  console.error("migrations apply failed");
  process.exit(1);
}

// --test-scheduled exposes /__scheduled, so tests can run the cron handler
const dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--test-scheduled"], {
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let devLog = "";
dev.stdout.on("data", (d) => (devLog += d));
dev.stderr.on("data", (d) => (devLog += d));

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${BASE}/v1/health`);
      if (res.ok) return;
    } catch {}
    await delay(500);
  }
  console.error("wrangler dev did not become ready. Log:\n" + devLog);
  killTree();
  process.exit(1);
}

function killTree() {
  try {
    process.kill(-dev.pid, "SIGTERM");
  } catch {
    dev.kill("SIGTERM");
  }
}

await waitReady();
console.log("dev server ready, running tests");

// The limits suite fills the instance-wide daily counters (machine translation characters, rows
// written), which would fail the calls of the other suites, so it runs after them instead of
// alongside. The writes suite adds triggers to the database; it runs last, alone, so no other
// suite's writes meet them. The core, dashboard and turnstile suites need no server; they run with
// the first group.
const runs = [["api", "cli", "core", "dashboard", "device", "mcp", "oauth", "openapi", "turnstile"], ["limits"], ["writes"]];
let status = 0;
for (const names of runs) {
  const t = spawnSync("node", ["--test", ...names.map((name) => `test/${name}.test.mjs`)], {
    stdio: "inherit",
    // the state path lets tests adjust the local database (wrangler d1 execute), e.g. to age a row
    env: { ...process.env, LOCODECK_TEST_BASE: BASE, LOCODECK_TEST_STATE: STATE },
  });
  status ||= t.status ?? 1;
}

killTree();
process.exit(status);
