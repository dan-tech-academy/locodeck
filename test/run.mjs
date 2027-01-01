import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { CLIENTS } from "./providers-stand-in.mjs";

const PORT = Number(process.env.LOCODECK_TEST_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;
// tests get their own local state so a run never wipes the dev server's database
const STATE = process.env.LOCODECK_TEST_STATE || ".wrangler/test-state";
// Google and GitHub, as test/providers-stand-in.mjs plays them on this port
const PROVIDERS_PORT = Number(process.env.LOCODECK_TEST_PROVIDERS_PORT || 8791);
const PROVIDERS_URL = `http://127.0.0.1:${PROVIDERS_PORT}`;
// This server can send password reset links and login codes: wrangler dev writes each email to a file
// instead, and logs its path. People sign in with Google and GitHub too. It has no public pages, as an
// instance people host for themselves.
// It has moved: pages asked for at its old host go to its new address, which nothing here serves.
const VARS = {
  EMAIL_FROM: "no-reply@locodeck.example.com",
  // it helps new people start, by email too: nobody here is new for a day, so none goes out by itself
  GUIDE_EMAIL_FROM: "hello@mail.locodeck.example.com",
  GUIDE_EMAILS_SINCE: "2026-12-01T00:00:00Z",
  SUMMARY_TO: "operator@locodeck.example.com",
  SITE_URL: "https://locodeck.example.com",
  SITE_OLD_HOSTS: "old.locodeck.example.com",
  GOOGLE_CLIENT_ID: CLIENTS.google.id,
  GOOGLE_CLIENT_SECRET: CLIENTS.google.secret,
  GITHUB_CLIENT_ID: CLIENTS.github.id,
  GITHUB_CLIENT_SECRET: CLIENTS.github.secret,
  PROVIDERS_URL,
};

// A second server runs with billing on (account plans, worker/plans.ts), on its own port and state,
// with vars that configure Polar: its API points at a stand-in that the suites serve on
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
  POLAR_PRODUCT_PLUS_YEARLY: "prod_plus_yearly",
  POLAR_PRODUCT_PRO_YEARLY: "prod_pro_yearly",
  POLAR_CREDIT_PACKS: "prod_pack_5k:5000,prod_pack_25k:25000,prod_pack_100k:100000",
  // the public pages of an instance that says who runs it; it sends no email
  SITE_OPERATOR: "Ana Example",
  SITE_CONTACT: "hello@locodeck.example.com",
  // of the ways in without a password it has GitHub only
  GITHUB_CLIENT_ID: CLIENTS.github.id,
  GITHUB_CLIENT_SECRET: CLIENTS.github.secret,
  PROVIDERS_URL,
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
// --var NAME:VALUE, split at the first colon, so values may hold colons themselves. Its output goes
// to a file next to the state, where a suite can read it while this process waits for the suite.
function startServer({ port, state, vars = {} }) {
  const logFile = `${state}.log`;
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
  const output = openSync(logFile, "w");
  const dev = spawn("npx", ["wrangler", "dev", "--local", "--port", String(port), "--persist-to", state, "--test-scheduled", ...varArgs], {
    stdio: ["ignore", output, output],
    detached: true,
  });
  closeSync(output);
  const exited = new Promise((resolve) => dev.once("exit", resolve));
  const server = {
    base: `http://127.0.0.1:${port}`,
    logFile,
    log: () => readFileSync(logFile, "utf8"),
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

function runSuites(names, env, { oneByOne = false } = {}) {
  const t = spawnSync("node", ["--test", ...(oneByOne ? ["--test-concurrency=1"] : []), ...names.map((name) => `test/${name}.test.mjs`)], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  return t.status ?? 1;
}

// waits for a stopped server to exit and to leave its port, at most a few seconds
async function stopped(server) {
  await Promise.race([server.stop(), delay(10_000)]);
  for (let i = 0; i < 40; i++) {
    const answers = await fetch(`${server.base}/v1/health`).then((res) => res.body.cancel().then(() => true), () => false);
    if (!answers) return;
    await delay(250);
  }
}

// `npm test -- team seats` runs these suites alone, on the servers they need; without names, every suite.
// `npm test -- --part=2/5` runs the second of five parts, which are every suite together (.github/workflows/tests.yml).
const args = process.argv.slice(2);
const wanted = args.filter((arg) => !arg.startsWith("--part"));
const [part, parts] = partOf(args.find((arg) => arg.startsWith("--part")));
const chosen = (groups) =>
  groups
    .map((names) => names.filter((name) => (!wanted.length || wanted.includes(name)) && inPart(name) && existsSync(new URL(`./${name}.test.mjs`, import.meta.url))))
    .filter((names) => names.length);

function partOf(arg) {
  if (!arg) return [1, 1];
  const [, nr, of] = /^--part=(\d+)\/(\d+)$/.exec(arg)?.map(Number) ?? [];
  if (nr >= 1 && nr <= of) return [nr, of];
  console.error(`${arg} is no part: write --part=2/5 for the second of five`);
  process.exit(1);
}

// The first part has the suites that run side by side. The others get the rest in turn.
function inPart(name) {
  if (parts === 1) return true;
  return part === (parallel.includes(name) ? 1 : 2 + (alone.indexOf(name) % (parts - 1)));
}

// The first group runs side by side. The suites of the second one also write to the database from a
// process of their own (test/local-d1.mjs), which locks its file for a moment, and a request the server
// handles just then fails; so they run one by one, and with them the ones that open the dashboard in a
// browser. The limits suite fills the instance-wide daily counters (machine translation characters, rows
// written), which would fail the calls of the other suites, so it runs after them. The writes suite adds
// triggers to the database; it runs last, so no other suite's writes meet them. Each group has a server and a
// database of its own, since all suites together write more rows than an instance may in a day. These need no server:
// auto-translate, checks-api, context-api, dashboard, error-texts, file-formats, formats, frontier, icu, kept-pages, memory-api, memory-core, mobile-formats, near,
// pages, pictures, proofread, qa, react-package, status, texts, translate, turnstile.
const parallel = ["api", "auto-translate", "bulk", "checks-api", "cli", "cli-checks", "cli-formats", "cli-comments", "cli-delivery", "cli-strings", "comments", "context-api", "dashboard", "deliveries", "deliveries-core", "error-texts", "file-formats", "format-routes", "formats", "frontier", "guide-emails", "icu", "kept-pages", "mcp", "memory-api", "memory-core", "mobile-files", "mobile-formats", "near", "openapi", "page-languages", "page-routes", "pages", "pictures", "proofread", "qa", "react-package", "rights", "site", "status", "sync", "tags", "texts", "translate", "trash", "turnstile"];
const oneByOne = ["account", "core", "dashboard-bell", "dashboard-checks", "dashboard-comments", "dashboard-delivery", "dashboard-files", "dashboard-instant-pages", "dashboard-instant-strings", "dashboard-instant-work", "dashboard-memory", "dashboard-motion", "dashboard-nothing-lost", "dashboard-people", "dashboard-strings", "dashboard-versions", "device", "edit-on-page", "edit-window", "languages", "notifications", "oauth", "screens-in-languages", "sign-in", "sign-in-page", "sites", "team"];
// on the server with billing on, which is described where it starts
const withBilling = ["plans", "billing", "seats", "account-billing", "plan-page", "public-pages", "public-motion"];
const alone = [...oneByOne, "limits", "writes", ...withBilling];
const runs = chosen([parallel, oneByOne, ["limits"], ["writes"]]);
let status = 0;
for (const names of runs) {
  const dev = startServer({ port: PORT, state: STATE, vars: VARS });
  await waitReady(dev);
  console.log("dev server ready, running tests");
  // the state path lets tests adjust the local database (wrangler d1 execute), e.g. to age a row, and
  // the log lets them find the emails the server would have sent
  const env = {
    LOCODECK_TEST_BASE: BASE,
    LOCODECK_TEST_STATE: STATE,
    LOCODECK_TEST_LOG: dev.logFile,
    LOCODECK_TEST_PROVIDERS_PORT: String(PROVIDERS_PORT),
  };
  const result = runSuites(names, env, { oneByOne: !parallel.includes(names[0]) });
  status ||= result;
  await stopped(dev);
}

// The plans suite sets accounts' plans and balances in the database and runs the hourly cron,
// which recounts every account's words; the billing and seats suites change plans and seats through
// Polar's webhooks, each serving the Polar stand-in on the same port, and so does the suite that
// deletes accounts that pay. The plan-page suite opens the dashboard in a browser, the public-pages
// suite reads the pages that search engines read, with the prices that the stand-in has, and the public-motion suite goes from one of them to the
// next. Each runs alone, so none sees another's changes midway. The billing suite's first test needs Polar unreachable with no price
// cached yet, so it runs before the seats suite, which asks Polar for prices too.
const billingRuns = chosen(withBilling.map((name) => [name]));
const billing = billingRuns.length ? startServer({ port: BILLING_PORT, state: BILLING_STATE, vars: BILLING_VARS }) : null;
if (billing) {
  await waitReady(billing);
  console.log("billing dev server ready, running tests");
}
for (const names of billingRuns) {
  const result = runSuites(names, {
    LOCODECK_TEST_BASE: BILLING_BASE,
    LOCODECK_TEST_STATE: BILLING_STATE,
    LOCODECK_TEST_LOG: billing.logFile,
    LOCODECK_TEST_POLAR_PORT: String(POLAR_PORT),
    LOCODECK_TEST_POLAR_WEBHOOK_SECRET: POLAR_WEBHOOK_SECRET,
    LOCODECK_TEST_PROVIDERS_PORT: String(PROVIDERS_PORT),
  });
  status ||= result;
}
if (billing) await stopped(billing);
const known = [...parallel, ...alone];
const unknown = wanted.filter((name) => !known.includes(name));
if (unknown.length) {
  console.error(`no suite in test/run.mjs is called ${unknown.join(", ")}`);
  status = 1;
}
const unlisted = readdirSync(new URL(".", import.meta.url)).filter((file) => file.endsWith(".test.mjs") && !known.includes(file.slice(0, -".test.mjs".length)));
if (unlisted.length) {
  console.error(`no list in test/run.mjs has ${unlisted.join(", ")}, so it never runs`);
  status = 1;
}
process.exit(status);
