// What is tried every minute, and what counts as working.
import { lastChecks, minuteOf, dayOf, prune, save } from "./store.ts";
import { within } from "./time.ts";

export type Env = {
  DB: D1Database;
  // Without it AI translation is not checked, and the page says nothing of it.
  AI?: Pick<Ai, "run">;
  // the app that is tried, and where the links of the page lead
  TARGET: string;
  // where people write to for help; without it the page has no such line
  CONTACT?: string;
};

export type Service = {
  id: string;
  name: string;
  // it is tried when this many minutes have passed since the last time
  every: number;
  // resolves when the service works and throws the reason when it does not
  check(env: Env, signal: AbortSignal): Promise<void>;
};

const MODEL = "@cf/google/gemma-4-26b-a4b-it";

// Asks the app for something and answers the body, or null for a 429: the app is up and tells whoever shares
// this Worker's address to slow down. Any other status than the expected one is a failure.
async function ask(env: Env, signal: AbortSignal, path: string, status: number, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<string | null> {
  const res = await fetch(new URL(path, env.TARGET), {
    ...init,
    headers: { ...init.headers, "user-agent": "locodeck-status" },
    redirect: "manual",
    cache: "no-store",
    signal,
  });
  const body = await res.text();
  if (res.status === 429) return null;
  if (res.status !== status) throw new Error(`${init.method ?? "GET"} ${path} answered ${res.status}`);
  return body;
}

async function askIfOk(env: Env, signal: AbortSignal, path: string): Promise<void> {
  const body = await ask(env, signal, path, 200);
  if (body !== null && JSON.parse(body).ok !== true) throw new Error(`GET ${path} did not say ok`);
}

export const SERVICES: Service[] = [
  {
    id: "website",
    name: "Website",
    every: 1,
    async check(env, signal) {
      // the element every page of the app starts in: an error page sent with 200 does not have it
      const page = await ask(env, signal, "/", 200, { headers: { accept: "text/html" } });
      if (page !== null && !page.includes('id="app"')) throw new Error("GET / answered another page");
    },
  },
  {
    id: "api",
    name: "API and MCP",
    every: 1,
    async check(env, signal) {
      await Promise.all([
        askIfOk(env, signal, "/v1/health"),
        // the MCP server asks a caller without a token to sign in: that is its healthy answer
        ask(env, signal, "/mcp", 401, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
      ]);
    },
  },
  {
    id: "database",
    name: "Database",
    every: 1,
    check: (env, signal) => askIfOk(env, signal, "/v1/health/db"),
  },
  {
    id: "ai",
    name: "AI translation",
    // each call costs a little, and the last answer holds until the next one
    every: 10,
    async check(env) {
      const answer = (await env.AI!.run(MODEL as keyof AiModels, {
        messages: [{ role: "user", content: "Translate into French, the word only: Hello" }],
        max_tokens: 16,
        temperature: 0,
        chat_template_kwargs: { enable_thinking: false },
      } as never)) as { response?: string; choices?: { message?: { content?: string | null; reasoning_content?: string | null } }[] };
      // Any words will do. This asks whether the model answers, not how well.
      const message = answer?.choices?.[0]?.message;
      if (!(message?.content || message?.reasoning_content || answer?.response)) throw new Error("the model answered nothing");
    },
  },
];

// Those this Worker can try.
export const servicesOf = (env: Pick<Env, "AI">): Service[] => SERVICES.filter(({ id }) => id !== "ai" || env.AI);

export type Timing = { patience?: number; pause?: number };

async function tryOnce(service: Service, env: Env, patience: number): Promise<string | null> {
  try {
    await within(patience, (signal) => service.check(env, signal));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

// Null when the service works, else what was wrong. It counts as down only when a second try some
// seconds later fails too, so that a blip is no outage.
export async function whyDown(service: Service, env: Env, { patience = 10_000, pause = 3_000 }: Timing = {}): Promise<string | null> {
  if ((await tryOnce(service, env, patience)) === null) return null;
  await new Promise((resolve) => setTimeout(resolve, pause));
  return tryOnce(service, env, patience);
}

// One run: tries what is due, side by side, and writes down how it went. Everything is filed under the
// time the run really began and not the one it was planned for, since a run may come late.
export async function run(env: Env, now = Date.now(), timing: Timing = {}): Promise<void> {
  const at = Math.floor(now / 1000);
  const last = await lastChecks(env.DB, at);
  const due = servicesOf(env).filter(({ id, every }) => minuteOf(at) - minuteOf(last[id] ?? 0) >= every);
  const results = await Promise.all(due.map(async (service) => ({ service: service.id, why: await whyDown(service, env, timing) })));
  for (const { service, why } of results) {
    if (why !== null) console.warn(JSON.stringify({ level: "warn", message: "check failed", service, why }));
  }
  if (results.length) await save(env.DB, results.map(({ service, why }) => ({ service, failed: why !== null })), at);
  // the first run of a day forgets what is too old
  if (dayOf(Math.max(0, ...Object.values(last))) !== dayOf(at)) await prune(env.DB, at);
}
