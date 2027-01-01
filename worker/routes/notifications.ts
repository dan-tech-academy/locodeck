// The bell (worker/notifications.ts): what somebody is told, what of it they have read, and which emails and
// projects they want to hear of. For people, and for apps they connected, but not for project API keys,
// which are nobody. Turning the emails off from the link in one of them needs no sign-in.

import { Hono, type Context } from "hono";
import { language, t } from "../../public/js/i18n.js";
import { directionOf } from "../../public/js/languages.js";
import { html as markup, raw } from "../../public/js/ui/markup.js";
import { requireScope, requireSessionUser, requireUser, type Actor } from "../auth.ts";
import type { PlacedRow } from "../comments.ts";
import { inLanguage, languageOf } from "../i18n.ts";
import { byView, peopleOf, written, type People, type Reader } from "../mentions.ts";
import { commentMailer, heardOf, markLines, openProjects, readLines, type Line, type OpenProject } from "../notifications.ts";
import { inList, sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { decodeKeyCursor, encodeKeyCursor, err, isoAt, json, jsonObject, limitParam, nowIso } from "../util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
export const notificationRoutes = new Hono<Env>();

type User = Extract<Actor, { type: "user" }>;
function requireReader(actor: Actor | null): User {
  const user = requireUser(actor);
  requireScope(user, "read");
  return user;
}

type Row = PlacedRow & { kind: string; told_at: string; read_at: string | null };

const rowView = (row: Row, project: OpenProject, reader: Reader) => ({
  id: row.id,
  kind: row.kind,
  project: { slug: project.slug, name: project.name },
  namespace: row.namespace,
  key: row.key,
  language: row.language,
  thread: row.thread_id ?? row.id,
  by: byView(row.actor_type, row.actor_id, row.actor_name, reader),
  ...written(row, reader),
  created_at: row.told_at,
  read_at: row.read_at,
});

// On the first page, invites and texts that wait come first, however many there are; then what was said,
// newest first. `unread` counts all there is, whatever the page and the filter.
notificationRoutes.get("/", async (c) => {
  const actor = requireReader(c.get("actor"));
  const db = c.env.DB;
  const url = new URL(c.req.url);
  const unread = url.searchParams.get("unread") === "1";
  const limit = limitParam(url, 50, 100);
  const sent = url.searchParams.get("cursor");
  const cursor = sent ? decodeKeyCursor(sent) : null;
  const projects = await openProjects(c.env, [actor.userId]);
  const mine = heardOf(actor.userId, projects);
  const onlyUnread = sql`AND n.read_at IS NULL`;
  const [rows, count] = await db.batch<Row & { n: number }>([
    sql`SELECT c.*, k.namespace, k.key, l.tag AS language, n.kind, n.created_at AS told_at, n.read_at ${mine}
      ${unread ? onlyUnread : sql``} ${cursor ? sql`AND (n.created_at, n.comment_id) < (${cursor[0]}, ${cursor[1]})` : sql``}
      ORDER BY n.created_at DESC, n.comment_id DESC LIMIT ${limit + 1}`.on(db),
    sql`SELECT COUNT(*) AS n ${mine} ${onlyUnread}`.on(db),
  ]);
  const lines = await readLines(db, actor.userId, projects);
  const page = rows.results.slice(0, limit);
  const people = page.length ? await peopleOf(db, [...new Set(page.map((row) => row.project_id))]) : new Map<string, People>();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const last = page[page.length - 1];
  return json({
    data: [
      ...(cursor ? [] : lines.filter((line) => !unread || line.read_at === null)),
      ...page.map((row) => rowView(row, byId.get(row.project_id)!, { actor, people: people.get(row.project_id)! })),
    ],
    unread: count.results[0].n + lines.filter((line) => line.read_at === null).length,
    next_cursor: rows.results.length > limit ? encodeKeyCursor(last.told_at, last.id) : null,
  });
});

const MAX_IDS = 500;

function idsField(body: Record<string, unknown>): string[] | null {
  const { ids, all } = body;
  if ((all === true) === (ids != null)) throw err(400, "validation", "Send either ids or all: true", { field: "ids" });
  if (ids == null) return null;
  if (!Array.isArray(ids) || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string" && id.length <= 200)) {
    throw err(400, "validation", `ids must be a list of at most ${MAX_IDS} ids of notifications`, { field: "ids" });
  }
  return ids;
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

// The time up to which all is read, as times are stored. A list shows what there was when it was asked for:
// what came since is still news to whoever says that they have read it all.
function untilField({ until, ids }: Record<string, unknown>): string | null {
  if (until == null) return null;
  const ms = typeof until === "string" && TIME.test(until) ? Date.parse(until) : NaN;
  if (Number.isNaN(ms)) throw err(400, "validation", "until must be a time, such as the created_at of a notification", { field: "until" });
  if (ids != null) throw err(400, "validation", "until goes with all: true", { field: "until" });
  return isoAt(ms);
}

notificationRoutes.post("/read", async (c) => {
  const actor = requireReader(c.get("actor"));
  requireScope(actor, "write");
  const db = c.env.DB;
  const body = await jsonObject(c);
  const ids = idsField(body);
  const until = untilField(body);
  const read = (which: Sql) => sql`UPDATE notifications SET read_at = ${nowIso()} WHERE user_id = ${actor.userId} AND read_at IS NULL AND comment_id IN ${which}`;
  const statements = ids ? [read(inList(ids))] : [];
  // the id of a comment has no colon, and that of any other line has one
  if (!ids || ids.some((id) => id.includes(":"))) {
    const projects = await openProjects(c.env, [actor.userId]);
    // All that they can see now. What is out of sight, as its project is off or its string in the trash, nobody has read.
    if (!ids) statements.push(read(sql`(SELECT n.comment_id ${heardOf(actor.userId, projects)} AND n.read_at IS NULL ${until ? sql`AND n.created_at <= ${until}` : sql``})`));
    // texts that wait have no time, and are news again by themselves once there are more
    const chosen = (line: Line) => (ids ? ids.includes(line.id) : !until || line.created_at === null || line.created_at <= until);
    const lines = (await readLines(db, actor.userId, projects)).filter((line) => line.read_at === null && chosen(line));
    if (lines.length) statements.push(markLines(actor.userId, lines));
  }
  await db.batch(statements.map((statement) => statement.on(db)));
  return json({ ok: true });
});

// ---------- settings ----------

type Settings = {
  // about comments, to help somebody start, and news of locodeck with offers, which are off until somebody wants them
  email: { mention: boolean; reply: boolean; guide: boolean; news: boolean };
  // whether those about comments reach the person: not while nobody proved that the address is theirs, nor from an
  // instance that sends none
  email_status: "on" | "unconfirmed" | "unavailable";
  projects: Record<string, "all" | "none">;
};

async function readSettings(env: Bindings, userId: string): Promise<Settings> {
  const row = await sql`SELECT u.email_confirmed_at, s.email_mention, s.email_reply, s.guide_off_at, s.news_at
    FROM users u LEFT JOIN notification_settings s ON s.user_id = u.id WHERE u.id = ${userId}`
    .on(env.DB)
    .first<{ email_confirmed_at: string | null; email_mention: number | null; email_reply: number | null; guide_off_at: string | null; news_at: string | null }>();
  if (!row) throw err(401, "unauthorized", "Missing or invalid credentials");
  const projects = (await openProjects(env, [userId])).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  return {
    email: { mention: row.email_mention !== 0, reply: row.email_reply !== 0, guide: row.guide_off_at === null, news: row.news_at !== null },
    email_status: !commentMailer(env) ? "unavailable" : row.email_confirmed_at === null ? "unconfirmed" : "on",
    projects: Object.fromEntries(projects.map((p) => [p.slug, p.muted ? "none" : "all"])),
  };
}

notificationRoutes.get("/settings", async (c) => json(await readSettings(c.env, requireReader(c.get("actor")).userId)));

const EMAIL_KINDS = ["mention", "reply", "guide", "news"];
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

// Settings are the person's own, so a connected app does not change them.
notificationRoutes.patch("/settings", async (c) => {
  const { userId } = requireSessionUser(c.get("actor"));
  const db = c.env.DB;
  const { email = {}, projects = {}, ...others } = await jsonObject(c);
  const unknown = Object.keys(others)[0]?.slice(0, 100);
  if (unknown !== undefined) throw err(400, "validation", `There is no setting '${unknown}' (supported: email, projects)`, { field: unknown });
  if (!isObject(email) || !Object.entries(email).every(([kind, on]) => EMAIL_KINDS.includes(kind) && typeof on === "boolean")) {
    throw err(400, "validation", "email must be { mention, reply, guide, news }, each true or false", { field: "email" });
  }
  if (!isObject(projects) || !Object.values(projects).every((value) => value === "all" || value === "none")) {
    throw err(400, "validation", 'projects must be { <slug>: "all" or "none" }', { field: "projects" });
  }
  const statements: Sql[] = [];
  if (Object.keys(email).length) {
    // null leaves what is there
    const [mention, reply, guide, news] = EMAIL_KINDS.map((kind) => (email[kind] === undefined ? null : Number(email[kind])));
    // The last two keep since when they are so. To say again what is so already leaves the time.
    const now = nowIso();
    statements.push(sql`INSERT INTO notification_settings (user_id, email_mention, email_reply, guide_off_at, news_at)
      VALUES (${userId}, COALESCE(${mention}, 1), COALESCE(${reply}, 1), CASE ${guide} WHEN 0 THEN ${now} END, CASE ${news} WHEN 1 THEN ${now} END)
      ON CONFLICT (user_id) DO UPDATE SET email_mention = COALESCE(${mention}, email_mention), email_reply = COALESCE(${reply}, email_reply),
        guide_off_at = CASE ${guide} WHEN 1 THEN NULL WHEN 0 THEN COALESCE(guide_off_at, ${now}) ELSE guide_off_at END,
        news_at = CASE ${news} WHEN 0 THEN NULL WHEN 1 THEN COALESCE(news_at, ${now}) ELSE news_at END`);
  }
  if (Object.keys(projects).length) {
    const open = new Map((await openProjects(c.env, [userId])).map((p) => [p.slug, p.id]));
    const chosen = Object.entries(projects).map(([slug, value]) => {
      const id = open.get(slug);
      // the same for one that is somebody else's and one that does not exist
      if (id === undefined) throw err(404, "not_found", `Project '${slug.slice(0, 100)}' not found`, { field: "projects", slug: slug.slice(0, 100) });
      return { id, value };
    });
    const ids = (value: string) => inList(chosen.filter((p) => p.value === value).map((p) => p.id));
    statements.push(
      sql`DELETE FROM notification_mutes WHERE user_id = ${userId} AND project_id IN ${ids("all")}`,
      sql`INSERT INTO notification_mutes (user_id, project_id) SELECT ${userId}, id FROM projects WHERE id IN ${ids("none")} ON CONFLICT DO NOTHING`,
    );
  }
  if (!statements.length) throw err(400, "validation", "Nothing to update (supported: email, projects)");
  await db.batch(statements.map((statement) => statement.on(db)));
  return json(await readSettings(c.env, userId));
});

// ---------- the link in the emails ----------

const STYLE = `body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:27rem;margin:15vh auto;padding:0 1.5rem;color:#1a1f30}
h1{font-size:1.75rem;line-height:1.15}p{color:#55596a}
button{font:inherit;font-weight:700;padding:1rem 1.75rem;border:0;border-radius:999px;background:#0056e9;color:#fff;cursor:pointer}`;

// A page of its own, without the dashboard: whoever opens it may be signed in as somebody else, or not at
// all. The link says whose emails it is about, by a secret that opens nothing else. `title` and `text` are
// keys of the emails' texts.
async function page(c: Context<Env>, title: string, text: string, { button = "", status = 200 } = {}): Promise<Response> {
  const html = await inLanguage(c.env, "emails", languageOf(c.req), () => String(markup`<!doctype html>
<html lang="${language()}" dir="${directionOf(language())}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t(title)} - locodeck</title><style>${raw(STYLE)}</style></head>
<body><h1>${t(title)}</h1><p>${t(text)}</p>${button ? markup`<form method="post"><button>${t(button)}</button></form>` : ""}</body>
</html>
`));
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}

// The emails that help somebody start have a link of their own, which turns off those and no others.
const isGuide = (c: Context<Env>) => new URL(c.req.url).searchParams.get("emails") === "guide";

// Opening the link changes nothing: programs that check the links in an email open it too.
notificationRoutes.get("/unsubscribe", (c) =>
  isGuide(c) ? page(c, "off.guideTitle", "off.guideText", { button: "off.button" }) : page(c, "off.title", "off.text", { button: "off.button" }),
);

// The button of that page, and what a mail program sends when somebody presses "Unsubscribe" in it (RFC
// 8058), which comes without a sign-in.
notificationRoutes.post("/unsubscribe", async (c) => {
  const secret = (new URL(c.req.url).searchParams.get("t") ?? "").slice(0, 100);
  const guide = isGuide(c);
  const change = guide ? sql`guide_off_at = COALESCE(guide_off_at, ${nowIso()})` : sql`email_mention = 0, email_reply = 0`;
  const { meta } = await sql`UPDATE notification_settings SET ${change} WHERE unsubscribe = ${secret}`.on(c.env.DB).run();
  return meta.changes ? page(c, "off.doneTitle", guide ? "off.guideDone" : "off.done") : page(c, "off.badTitle", "off.bad", { status: 404 });
});
