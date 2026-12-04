import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const PORT = 8788;
const BASE = `http://127.0.0.1:${PORT}`;

// fresh local D1 state, then apply migrations
rmSync(".wrangler/state", { recursive: true, force: true });
const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "locodeck", "--local"], {
  stdio: "inherit",
});
if (mig.status !== 0) {
  console.error("migrations apply failed");
  process.exit(1);
}

const dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT)], {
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

const t = spawnSync("node", ["--test", "test/api.test.mjs", "test/cli.test.mjs"], {
  stdio: "inherit",
  env: { ...process.env, LOCODECK_TEST_BASE: BASE },
});

killTree();
process.exit(t.status ?? 1);
