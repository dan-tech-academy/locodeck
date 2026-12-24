// Sign-in by approval in the browser, for the CLI and the AI agents that run it (`locodeck login
// --project <slug>`), shaped like the OAuth device authorization grant (RFC 8628). The CLI starts a
// request and shows a link with a short code. The project's owner, or an active member of the
// owner's team who works in the project, opens it while signed in, checks that the code matches the
// one the CLI shows, and approves or denies. The CLI then collects a new project API key with the
// device code it kept to itself. Nobody copies a key, so none ends up in a prompt, a chat or a log.
// The key counts against the owner's plan and records who approved it as its creator: one a member
// approved works only while that member has access to the project (creatorAccess in worker/core.ts),
// does at most what they may do there, and is not made at all when they have lost their access, or the
// right to make keys, before the CLI collects it.
//
// Mounted at /v1/auth/device. Starting and collecting need no credentials: the device code is the
// credential. Looking a code up and deciding need a signed-in session, and only the project's
// owner and its active members may decide. Approving makes an API key, so it takes the right to edit
// (worker/permissions.ts); anyone in the project may deny.

import { Hono } from "hono";
import type { Context } from "hono";
import { requireSessionUser } from "./auth.ts";
import { CREATOR_COLUMNS_SQL, creatorAccess, creatorJoinsSql, creatorRights, getProjectForActor } from "./core.ts";
import type { CreatorRow } from "./core.ts";
import { checkSignupBudget, limitAuthAttempt, limitCodeCheck } from "./limits.ts";
import { may, requirePermission } from "./permissions.ts";
import { apiKeyLimit, apiKeysExceeded, billingEnabled, checkApiKeys } from "./plans.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, cleanName, err, json, nowIso, optString, randomToken, reqString, sha256hex, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const deviceRoutes = new Hono<Env>();

// seconds a request waits for a decision
export const DEVICE_REQUEST_TTL = 15 * 60;
// seconds an approval leaves at least to collect the key
const COLLECT_TTL = 5 * 60;
// seconds the CLI waits between two checks
export const DEVICE_POLL_INTERVAL = 5;
// what the key may do: never translate, which spends the instance's machine translation budget
const SCOPES = "read,write";
const SLUG_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
// No vowels, so a code never spells a word, and no letters that look like digits. Eight of these
// letters make 25.6 billion codes.
const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const CODE_LENGTH = 8;

type DeviceRow = {
  id: string;
  user_code: string;
  project_slug: string;
  client_name: string;
  scopes: string;
  status: "pending" | "approved" | "denied";
  created_at: string;
  expires_at: string;
};

const isoIn = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const displayCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

function newUserCode(): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      // 240 is 12 times the alphabet: a byte above it would make some letters likelier than others
      if (b < 240 && code.length < CODE_LENGTH) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
  }
  return code;
}

// "bcdf-ghjk", "BCDF GHJK" and "BCDFGHJK" are the same code; anything else is not a code.
export function normalizeUserCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== CODE_LENGTH) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}

// the link the CLI shows: GET /device sends the browser on to the dashboard page /#/device
export function verificationUri(origin: string, code?: string): string {
  return code ? `${origin}/device?code=${displayCode(code)}` : `${origin}/device`;
}

// Gone: expired, collected, or never started. The CLI starts again.
const gone = () =>
  new ApiError(410, "expired", "This sign-in request expired or was already used. Start a new one with `locodeck login --project <slug>`.");

function decided(status: string): ApiError {
  if (status === "approved") return err(409, "conflict", "This sign-in request was already approved");
  if (status === "denied") return err(409, "conflict", "This sign-in request was already denied");
  return err(409, "conflict", "This sign-in request was already decided or has expired");
}

// The live request a code names, for the dashboard. Expired requests count as missing.
async function requestByCode(c: Ctx, raw: string): Promise<DeviceRow> {
  const code = normalizeUserCode(raw);
  if (!code) {
    throw err(400, "validation", "That is not a sign-in code: a code is 8 letters, such as BCDF-GHJK", { field: "code" });
  }
  const row = await c.env.DB
    .prepare(
      `SELECT id, user_code, project_slug, client_name, scopes, status, created_at, expires_at
       FROM device_logins WHERE user_code = ?`,
    )
    .bind(code)
    .first<DeviceRow>();
  if (!row || row.expires_at <= nowIso()) {
    throw err(404, "not_found", "This code expired or does not exist. Start again in your terminal or agent to get a new one.");
  }
  return row;
}

// ---------- the CLI: start a request, then collect the key ----------

deviceRoutes.post("/", async (c) => {
  await limitAuthAttempt(c, "device");
  const body = await c.req.json().catch(() => ({}));
  const project = reqString(body, "project", 64);
  if (!SLUG_RE.test(project)) throw err(400, "validation", "Invalid project slug", { field: "project" });
  const clientName = cleanName(optString(body, "client_name", 200), "locodeck CLI");
  const db = c.env.DB;
  await checkSignupBudget(db, c.env, { paused: "New sign-in requests are paused until 00:00 UTC." });

  const deviceCode = randomToken("dev");
  const hash = await sha256hex(deviceCode);
  const expiresAt = isoIn(DEVICE_REQUEST_TTL);
  let userCode = "";
  for (let attempt = 1; ; attempt++) {
    userCode = newUserCode();
    try {
      await db
        .prepare(
          `INSERT INTO device_logins (id, device_code_hash, user_code, project_slug, client_name, scopes, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(uuid(), hash, userCode, project, clientName, SCOPES, expiresAt)
        .run();
      break;
    } catch (e) {
      // a code another request already has: draw again
      if (attempt >= 3 || !/UNIQUE/i.test(String(e))) throw e;
    }
  }
  const origin = new URL(c.req.url).origin;
  return json(
    {
      device_code: deviceCode,
      user_code: displayCode(userCode),
      verification_uri: verificationUri(origin),
      verification_uri_complete: verificationUri(origin, userCode),
      expires_in: DEVICE_REQUEST_TTL,
      expires_at: expiresAt,
      interval: DEVICE_POLL_INTERVAL,
      project,
      scopes: SCOPES.split(","),
    },
    201,
  );
});

const APPROVER_GONE_MESSAGE =
  "The person who approved this sign-in request no longer has access to the project, so it gives no key. Start a new one with `locodeck login --project <slug>` and ask the project's owner or one of its members to approve it.";

const APPROVER_RIGHT_MESSAGE =
  "The person who approved this sign-in request can no longer make API keys for the project, so it gives no key. Start a new one with `locodeck login --project <slug>` and ask the project's owner, or a member who can edit the project, to approve it.";

// Only reads until the request is approved, so checking often costs the instance no writes. The read
// also tells whether whoever approved the request has access to the project now, and what they may do
// there, as a key's lookup tells it for the key's creator (the approver is the device_logins row's
// user_id).
deviceRoutes.post("/token", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json().catch(() => ({}));
  const deviceCode = reqString(body, "device_code", 200);
  const row = await db
    .prepare(
      `SELECT d.id, d.status, d.client_name, d.scopes, d.expires_at, p.slug, p.name, p.owner_id,
         d.user_id AS created_by, ${CREATOR_COLUMNS_SQL}
       FROM device_logins d LEFT JOIN projects p ON p.id = d.project_id
       ${creatorJoinsSql("d", "p", "user_id")}
       WHERE d.device_code_hash = ?`,
    )
    .bind(await sha256hex(deviceCode))
    .first<
      {
        id: string;
        status: DeviceRow["status"];
        client_name: string;
        scopes: string;
        expires_at: string;
        slug: string | null;
        name: string | null;
        owner_id: string | null;
      } & Omit<CreatorRow, "owner_id">
    >();
  if (!row || row.expires_at <= nowIso()) throw gone();
  if (row.status === "denied") throw err(403, "access_denied", "The project's owner or one of its members denied this sign-in request");
  if (row.status === "pending") {
    return json({ status: "pending", interval: DEVICE_POLL_INTERVAL, expires_at: row.expires_at }, 202);
  }
  // A key whose creator has no access to the project would be refused at once, so none is made for
  // an approver who was removed, left or is suspended since: it takes none of the project's keys, and
  // the request is answered as a denied one. It stays approved, so it still gives a key if they get
  // access back before it expires. The same goes for an approver who may no longer make keys. A project
  // deleted since is left to the insert below (410). Were the approver removed, or their right taken,
  // between this read and the insert, the key would be made but refused, or held to what they may do,
  // like any other key of theirs.
  if (row.owner_id) {
    const approver = { ...row, owner_id: row.owner_id };
    if (creatorAccess(approver, billingEnabled(c.env)) !== "active") throw err(403, "access_denied", APPROVER_GONE_MESSAGE);
    if (!may(creatorRights(approver), "edit")) throw err(403, "access_denied", APPROVER_RIGHT_MESSAGE);
  }

  // Approved: the key is made now and handed out this once. One transaction creates it and removes
  // the request, so two checks that race cannot both get a key. The request carries no credentials,
  // but it acts for the project's owner, whoever on the team approved it: its writes count for them
  // too, as they do when a key is created in the dashboard. The key's creator is the approver.
  if (row.owner_id) c.get("writeMeter")?.addAccount(row.owner_id);
  // With plans on, the project may hold only as many API keys as its owner's plan allows. The
  // approval checked it, but keys made since then count too: the insert repeats the count in its
  // condition, and a request refused for it stays approved, so the client can collect the key once
  // the owner revokes another, until the request expires.
  const limit = row.owner_id ? await apiKeyLimit(db, c.env, row.owner_id) : null;
  const id = uuid();
  const key = randomToken("prj");
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO api_keys (id, project_id, name, key_hash, scopes, created_by)
         SELECT ?1, project_id, client_name, ?2, scopes, user_id FROM device_logins
         WHERE id = ?3 AND status = 'approved' AND expires_at > ?4
           AND EXISTS (SELECT 1 FROM projects p WHERE p.id = device_logins.project_id)
           ${limit ? "AND (SELECT COUNT(*) FROM api_keys k WHERE k.project_id = device_logins.project_id) < ?5" : ""}`,
      )
      .bind(id, await sha256hex(key), row.id, nowIso(), ...(limit ? [limit.allowed] : [])),
    limit
      ? db
          .prepare("DELETE FROM device_logins WHERE id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM api_keys WHERE id = ?)")
          .bind(row.id, id)
      : db.prepare("DELETE FROM device_logins WHERE id = ? AND status = 'approved'").bind(row.id),
  ]);
  if (!results[0].meta.changes) {
    if (limit) {
      // the request is still there to collect: the only condition left that failed is the count
      const still = await db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM api_keys k WHERE k.project_id = d.project_id) AS keys FROM device_logins d
           WHERE d.id = ? AND d.status = 'approved' AND d.expires_at > ?
             AND EXISTS (SELECT 1 FROM projects p WHERE p.id = d.project_id)`,
        )
        .bind(row.id, nowIso())
        .first<{ keys: number }>();
      if (still && still.keys >= limit.allowed) throw apiKeysExceeded(limit, still.keys, new URL(c.req.url).origin);
    }
    throw gone();
  }
  return json({
    status: "approved",
    key,
    key_id: id,
    name: row.client_name,
    scopes: row.scopes.split(","),
    project: { slug: row.slug, name: row.name },
  });
});

// ---------- the dashboard: look a code up, then approve or deny it ----------

deviceRoutes.get("/:code", async (c) => {
  const user = requireSessionUser(c.get("actor"));
  await limitCodeCheck(c, user.userId);
  const row = await requestByCode(c, c.req.param("code"));
  // the project shows only to its owner and its active members; for anyone else it is as if it did
  // not exist
  const project = await getProjectForActor(c.env, user, row.project_slug).catch((e: unknown) => {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  });
  return json({
    user_code: displayCode(row.user_code),
    status: row.status,
    client_name: row.client_name,
    scopes: row.scopes.split(","),
    requested_project: row.project_slug,
    project: project ? { slug: project.slug, name: project.name } : null,
    created_at: row.created_at,
    expires_at: row.expires_at,
  });
});

async function decide(c: Ctx, status: "approved" | "denied"): Promise<Response> {
  const user = requireSessionUser(c.get("actor"));
  await limitCodeCheck(c, user.userId);
  const db = c.env.DB;
  const row = await requestByCode(c, c.req.param("code") ?? "");
  if (row.status !== "pending") throw decided(row.status);
  // the project's owner and its active members decide: anyone else gets 404, as for the project
  // itself, and a member whose seat is suspended 403 seat_suspended. Approving makes an API key, which
  // takes the right to edit; turning a request away gives nobody anything, so any member may.
  const project = await getProjectForActor(c.env, user, row.project_slug);
  if (status === "approved") requirePermission(project, "edit");
  // With plans on, approving a key the project has no room for is refused, so the owner learns it
  // here rather than the client when it collects. Denying is always possible.
  if (status === "approved") await checkApiKeys(db, c.env, project, new URL(c.req.url).origin);
  const now = nowIso();
  // An approval leaves the CLI at least COLLECT_TTL to collect the key. The conditions make the
  // decision happen once, even when approve and deny race.
  const res = await db
    .prepare(
      `UPDATE device_logins SET status = ?, user_id = ?, project_id = ?, decided_at = ?,
         expires_at = CASE WHEN ? = 'approved' THEN max(expires_at, ?) ELSE expires_at END
       WHERE id = ? AND status = 'pending' AND expires_at > ?`,
    )
    .bind(status, user.userId, project.id, now, status, isoIn(COLLECT_TTL), row.id, now)
    .run();
  if (!res.meta.changes) throw decided("unknown");
  return json({
    status,
    user_code: displayCode(row.user_code),
    client_name: row.client_name,
    scopes: row.scopes.split(","),
    project: { slug: project.slug, name: project.name },
  });
}

deviceRoutes.post("/:code/approve", (c) => decide(c, "approved"));
deviceRoutes.post("/:code/deny", (c) => decide(c, "denied"));

// Hourly (the scheduled handler in index.ts): requests that expired. Every use checks expiry on its
// own, so this only frees space.
export async function cleanupDeviceLogins(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM device_logins WHERE expires_at < ?").bind(nowIso()).run();
}
