import { spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const PORT = Number(process.env.LOCODECK_TEST_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;
// tests get their own local state so a run never wipes the dev server's database
const STATE = process.env.LOCODECK_TEST_STATE || ".wrangler/test-state";

// A second server runs with billing on (account plans, worker/plans.ts), on its own port and state,
// with vars that configure Polar: its API points at a stand-in the billing and seats suites serve on
// POLAR_PORT (test/polar-stand-in.mjs), with fake products and a fixed webhook secret. Everything before it runs with billing
// off, exactly as an instance without Polar does.
const BILLING_PORT = Number(process.env.LOCODECK_TEST_BILLING_PORT || 8789);
const BILLING_BASE = `http://127.0.0.1:${BILLING_PORT}`;
const BILLING_STATE = process.env.LOCODECK_TEST_BILLING_STATE || ".wrangler/test-state-billing";
const POLAR_PORT = Number(process.env.LOCODECK_TEST_POLAR_PORT || 8790);
// a fixed 32-byte key in the Standard Webhooks form Polar shows: whsec_ and the key in base64
const POLAR_WEBHOOK_SECRET = `whsec_${Buffer.from("locodeck-test-webhook-key-32byte").toString("base64")}`;
const BILLING_VARS = {
  POLAR_ACCESS_TOKEN: "test-token",
  POLAR_WEBHOOK_SECRET,
  POLAR_API_URL: `http://127.0.0.1:${POLAR_PORT}`,
  POLAR_PRODUCT_PLUS: "prod_plus",
  POLAR_PRODUCT_PRO: "prod_pro",
  POLAR_CREDIT_PACKS: "prod_pack_5k:5000,prod_pack_25k:25000,prod_pack_100k:100000",
  ADMIN_EMAILS: "admin@example.test",
  BILLING_CONTACT_URL: "mailto:sales@example.test",
};

const servers = new Set();

function stopAll() {
  for (const server of servers) server.stop();
}
process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});

// Fresh local D1 state with the migrations applied, then `wrangler dev` on it. --test-scheduled
// exposes /__scheduled, so tests can run the cron handler. wrangler dev takes each var as
// --var NAME:VALUE, split at the first colon, so values may hold colons themselves.
function startServer({ port, state, vars = {} }) {
  rmSync(state, { recursive: true, force: true });
  const mig = spawnSync("npx", ["wrangler", "d1", "migrations", "apply", "locodeck", "--local", "--persist-to", state], {
    stdio: "inherit",
  });
  if (mig.status !== 0) {
    console.error("migrations apply failed");
    stopAll();
    process.exit(1);
  }
  const varArgs = Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]);
  const dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", state, "--test-scheduled", ...varArgs], {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  dev.stdout.on("data", (d) => (log += d));
  dev.stderr.on("data", (d) => (log += d));
  const exited = new Promise((resolve) => dev.once("exit", resolve));
  const server = {
    base: `http://127.0.0.1:${port}`,
    log: () => log,
    // the whole process group: npx, wrangler and workerd
    stop() {
      if (!servers.delete(server)) return exited;
      try {
        process.kill(-dev.pid, "SIGTERM");
      } catch {
        dev.kill("SIGTERM");
      }
      return exited;
    },
  };
  servers.add(server);
  return server;
}

async function waitReady(server) {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`${server.base}/v1/health`);
      if (res.ok) return;
    } catch {}
    await delay(500);
  }
  console.error("wrangler dev did not become ready. Log:\n" + server.log());
  stopAll();
  process.exit(1);
}

function runSuites(names, env) {
  const t = spawnSync("node", ["--test", ...names.map((name) => `test/${name}.test.mjs`)], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  return t.status ?? 1;
}

// waits for a stopped server to exit, at most a few seconds
const stopped = (server) => Promise.race([server.stop(), delay(10_000)]);

const dev = startServer({ port: PORT, state: STATE });
await waitReady(dev);
console.log("dev server ready, running tests");

// The limits suite fills the instance-wide daily counters (machine translation characters, rows
// written), which would fail the calls of the other suites, so it runs after them instead of
// alongside. The writes suite adds triggers to the database; it runs last, alone, so no other
// suite's writes meet them. The core, dashboard and turnstile suites need no server; they run with
// the first group.
const runs = [["api", "cli", "core", "dashboard", "device", "mcp", "oauth", "openapi", "team", "turnstile"], ["limits"], ["writes"]];
let status = 0;
for (const names of runs) {
  // the state path lets tests adjust the local database (wrangler d1 execute), e.g. to age a row
  const result = runSuites(names, { LOCODECK_TEST_BASE: BASE, LOCODECK_TEST_STATE: STATE });
  status ||= result;
}
await stopped(dev);

// The plans suite sets accounts' plans and balances in the database and runs the hourly cron,
// which recounts every account's words; the billing and seats suites change plans and seats through
// Polar's webhooks, each serving the Polar stand-in on the same port. Each runs alone, so none sees
// another's changes midway. The billing suite's first test needs Polar unreachable with no price
// cached yet, so it runs before the seats suite, which asks Polar for prices too.
const billing = startServer({ port: BILLING_PORT, state: BILLING_STATE, vars: BILLING_VARS });
await waitReady(billing);
console.log("billing dev server ready, running tests");
const billingRuns = [["plans"], ...(existsSync(new URL("./billing.test.mjs", import.meta.url)) ? [["billing"]] : []), ["seats"]];
for (const names of billingRuns) {
  const result = runSuites(names, {
    LOCODECK_TEST_BASE: BILLING_BASE,
    LOCODECK_TEST_STATE: BILLING_STATE,
    LOCODECK_TEST_POLAR_PORT: String(POLAR_PORT),
    LOCODECK_TEST_POLAR_WEBHOOK_SECRET: POLAR_WEBHOOK_SECRET,
  });
  status ||= result;
}
await stopped(billing);
process.exit(status);
