// What people are told (GET /v1/notifications, worker/routes/notifications.ts), and by email for the first
// two of these (worker/notification-emails.ts):
//
//   mention   somebody named them in a comment
//   reply     somebody answered in a thread they wrote in
//   comment   somebody began a thread in their project, or on a text they wrote or approved last
//   strings   texts wait for them to translate or to approve
//   invite    somebody invited them
//
// The first three have a row for each person and comment, written with the comment. The others are read from
// where they are: the texts that wait are counted (worker/waiting.ts), so no string ever writes a line.
//
// Nobody hears of what they did themselves. What a line may tell is decided when it is read, and again when
// an email goes out: only of projects the person can open at that moment. A row of a project they left, or
// of a string in the trash, is out of sight and not gone.

import type { Actor } from "./auth.ts";
import { COMMENTS, THERE, type NewComment } from "./comments.ts";
import type { Project } from "./core.ts";
import { mailer, type Mailer } from "./email.ts";
import { emailedTotal, notificationEmailLimit, today } from "./limits.ts";
import { may, mayWrite, readAccess, type Access } from "./permissions.ts";
import { billingEnabled, memberSeatSql, memberSuspended, type MemberSeat } from "./plans.ts";
import { webAddress, webOrigin } from "./site.ts";
import { inList, raw, sql, type Sql } from "./sql.ts";
import type { Bindings } from "./types.ts";
import { isoAt, nowIso } from "./util.ts";
import { waitingTexts } from "./waiting.ts";

export const NOTIFICATION_DAYS = 90;
// How long an email waits for more to tell the same person. It is sent from the request that wrote the
// comment, which goes on for at most 30 seconds after its answer.
export const EMAIL_DELAY_MS = 20_000;

/** The sender of emails about comments, or null when the instance sends none. */
export const commentMailer = (env: Bindings): Mailer | null => (notificationEmailLimit(env) > 0 ? mailer(env) : null);

// ---------- the projects somebody can open ----------

export type OpenProject = { user_id: string; id: string; slug: string; name: string; access: Access; muted: boolean };

/** The projects these people can open now, without those where their seat is suspended; `muted` is their own wish. */
export async function openProjects(env: Bindings, userIds: string[]): Promise<OpenProject[]> {
  const muted = (user: string) => raw(`EXISTS (SELECT 1 FROM notification_mutes m WHERE m.user_id = ${user} AND m.project_id = p.id) AS muted`);
  type Row = Omit<OpenProject, "access" | "muted"> & MemberSeat & { member: number; permission: string; languages: string | null; muted: number };
  const { results } = await sql`SELECT p.owner_id AS user_id, p.id, p.slug, p.name, 0 AS member,
        0 AS position, NULL AS plan, NULL AS seats_purchased, 'manage' AS permission, NULL AS languages, ${muted("p.owner_id")}
      FROM projects p WHERE p.owner_id IN ${inList(userIds)}
    UNION ALL
    SELECT pm.user_id, p.id, p.slug, p.name, 1, ${raw(memberSeatSql("tm", "a"))}, pm.permission, pm.languages, ${muted("pm.user_id")}
      FROM project_members pm JOIN projects p ON p.id = pm.project_id
      JOIN team_members tm ON tm.owner_id = p.owner_id AND tm.user_id = pm.user_id
      LEFT JOIN account_plans a ON a.user_id = p.owner_id
      WHERE pm.user_id IN ${inList(userIds)} AND p.owner_id <> pm.user_id`
    .on(env.DB)
    .all<Row>();
  const enforced = billingEnabled(env);
  return results
    .filter((row) => !row.member || !memberSuspended(row, enforced))
    .map((row) => ({ user_id: row.user_id, id: row.id, slug: row.slug, name: row.name, access: readAccess(row), muted: row.muted === 1 }));
}

// ---------- telling people about a comment ----------

// Whether somebody wants an email of this kind and it would reach them, for `users u` and their
// `notification_settings s`. An address nobody proved may be somebody else's, who asked for nothing.
export const wantsEmail = (kind: string): Sql =>
  raw(`(u.email_confirmed_at IS NOT NULL AND COALESCE(CASE ${kind} WHEN 'mention' THEN s.email_mention ELSE s.email_reply END, 1) = 1)`);

type Told = {
  // for the end of the batch that writes the comment
  statements: Sql[];
  // from the results of these statements, whether an email is due soon
  emails(results: D1Result[]): boolean;
};

/**
 * Tells the people whom a comment concerns, each once: who is named in it, for an answer who wrote in its
 * thread, and for a new thread the project's owner and whoever wrote or approved the text last (of a
 * string as a whole, its base text). After a change, whoever is named now and was not before is told, and
 * who is not named any more is not.
 *
 * The people that one account's comments reach by email are counted, and past EMAILED_A_DAY they are told
 * at the bell alone. Of a comment that concerns more people than are left of the day, those who are named in
 * it come first. It is counted in the batch that writes the comment, so requests that race do not pass it.
 */
export function tellAbout(
  instance: { env: Bindings; url: string },
  project: Project,
  actor: Actor,
  comment: NewComment,
  what: "thread" | "answer" | "change",
): Told {
  const { id, now, userId: author } = comment;
  const { env, url } = instance;
  const named = JSON.stringify([...new Set(comment.mentions.map(([user]) => user))]);
  const tell = (kind: string, whom: Sql) => sql`INSERT INTO notifications (user_id, comment_id, kind, created_at)
    SELECT DISTINCT w.id, c.id, ${kind}, ${now} FROM comments c JOIN (${whom}) w
    WHERE c.id = ${id} AND c.text <> '' AND w.id IS NOT ${author}
      AND (w.id = ${project.owner_id} OR EXISTS (SELECT 1 FROM project_members pm
        JOIN team_members tm ON tm.owner_id = ${project.owner_id} AND tm.user_id = pm.user_id
        WHERE pm.project_id = ${project.id} AND pm.user_id = w.id))
      AND NOT EXISTS (SELECT 1 FROM notification_mutes m WHERE m.user_id = w.id AND m.project_id = ${project.id})
    ON CONFLICT (user_id, comment_id) DO NOTHING`;

  // Of a comment that was deleted while it was changed there is nothing to tell (its text is empty then).
  const statements: Sql[] = [];
  if (what === "change") {
    statements.push(sql`DELETE FROM notifications WHERE comment_id = ${id} AND kind = 'mention' AND user_id NOT IN (SELECT value FROM json_each(${named}))`);
  }
  // first, since somebody who is named hears that, and not that there is an answer
  if (comment.mentions.length) statements.push(tell("mention", sql`SELECT value AS id FROM json_each(${named})`));
  if (what === "answer") {
    // Whoever answers has read what they answer, so it is news no more, and no email is sent about it.
    if (author) {
      statements.push(
        sql`UPDATE notifications SET read_at = ${now} WHERE user_id = ${author} AND read_at IS NULL AND comment_id IN (
          SELECT o.id FROM comments me JOIN comments o ON o.id = me.thread_id OR o.thread_id = me.thread_id WHERE me.id = ${id})`,
      );
    }
    statements.push(
      tell("reply", sql`SELECT w.user_id AS id FROM comments me JOIN comments w ON w.id = me.thread_id OR w.thread_id = me.thread_id WHERE me.id = ${id} AND w.text <> ''`),
    );
  }
  if (what === "thread") {
    const lastWriter = sql`SELECT h.actor_id FROM comments me
      JOIN translations t ON t.key_id = me.key_id
        AND t.language_id = COALESCE(me.language_id, (SELECT id FROM languages WHERE project_id = me.project_id AND is_base = 1))
      JOIN translation_history h ON h.translation_id = t.id
      WHERE me.id = ${id} AND h.actor_type = 'user' ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1`;
    statements.push(tell("comment", sql`SELECT ${project.owner_id} AS id UNION SELECT (${lastWriter})`));
  }

  let due = -1;
  if (commentMailer(env)) {
    const { metric, limit } = emailedTotal(actor);
    const day = today();
    const origin = webAddress(env.SITE_URL)?.origin ?? webOrigin(url);
    due = statements.length;
    statements.push(
      // in the order of the alphabet a mention comes before a reply
      sql`UPDATE notifications SET email_at = ${isoAt(Date.parse(now) + EMAIL_DELAY_MS)}, email_origin = ${origin}
        WHERE comment_id = ${id} AND user_id IN (
          SELECT n.user_id FROM notifications n JOIN users u ON u.id = n.user_id LEFT JOIN notification_settings s ON s.user_id = u.id
          WHERE n.comment_id = ${id} AND n.created_at = ${now} AND n.kind IN ('mention', 'reply') AND ${wantsEmail("n.kind")}
          ORDER BY n.kind, n.user_id
          LIMIT MAX(0, ${limit} - COALESCE((SELECT used FROM usage_daily WHERE day = ${day} AND metric = ${metric}), 0)))`,
      sql`INSERT INTO usage_daily (day, metric, used)
        SELECT ${day}, ${metric}, COUNT(*) FROM notifications
          WHERE comment_id = ${id} AND created_at = ${now} AND email_at IS NOT NULL GROUP BY comment_id
        ON CONFLICT (day, metric) DO UPDATE SET used = usage_daily.used + excluded.used`,
    );
  }
  return { statements, emails: (results) => due >= 0 && results[due].meta.changes > 0 };
}

// ---------- lines without a row ----------

type ProjectRef = { slug: string; name: string };
type StringsLine = {
  id: string;
  kind: "strings";
  project: ProjectRef;
  // what there is to do with them, and in which languages
  waiting: "translate" | "review";
  count: number;
  languages: { language: string; count: number }[];
  created_at: null;
  read_at: string | null;
};
type InviteLine = {
  id: string;
  kind: "invite";
  invite: string;
  by: { type: "user"; name: string };
  projects: ProjectRef[];
  created_at: string;
  read_at: string | null;
};
export type Line = StringsLine | InviteLine;

/**
 * The invites to somebody and the texts that wait for them, one line for each project and for what there is
 * to do. A line about texts is read until more of them wait than when it was read. When fewer do, that
 * number is what counts from then on, so work that is done and comes again is news.
 */
export async function readLines(db: D1Database, userId: string, projects: OpenProject[]): Promise<Line[]> {
  const mine = projects.filter((p) => !p.muted && may(p.access, "translate"));
  const waiting = await waitingTexts(db, mine.map((p) => p.id));
  const [marks, invites] = await db.batch<Record<string, string>>([
    sql`SELECT item, seen, read_at FROM notification_marks WHERE user_id = ${userId}`.on(db),
    // what GET /v1/invites tells whoever has the address
    sql`SELECT i.id, i.created_at, o.name AS owner_name,
        (SELECT json_group_array(json_object('slug', p.slug, 'name', p.name)) FROM team_invite_projects tip
          JOIN projects p ON p.id = tip.project_id AND p.owner_id = i.owner_id WHERE tip.invite_id = i.id) AS projects
      FROM users me JOIN team_invites i ON i.email = me.email JOIN users o ON o.id = i.owner_id
      WHERE me.id = ${userId} AND i.owner_id <> me.id ORDER BY i.created_at DESC, i.id`.on(db),
  ]);
  const read = new Map(marks.results.map((row) => [row.item, { seen: Number(row.seen), at: row.read_at }]));

  const lines: Line[] = invites.results.map((i) => ({
    id: `invite:${i.id}`,
    kind: "invite",
    invite: i.id,
    by: { type: "user", name: i.owner_name },
    projects: JSON.parse(i.projects),
    created_at: i.created_at,
    read_at: read.get(`invite:${i.id}`)?.at ?? null,
  }));
  const fewer: [item: string, seen: number][] = [];
  for (const { id: projectId, slug, name, access } of mine) {
    for (const todo of ["translate", "review"] as const) {
      const languages = waiting
        .get(projectId)!
        .filter((l) => l[todo] > 0 && mayWrite(access, { tag: l.tag, is_base: false }, todo))
        .map((l) => ({ language: l.tag, count: l[todo] }));
      const count = languages.reduce((n, l) => n + l.count, 0);
      const id = `strings:${projectId}:${todo}`;
      const mark = read.get(id);
      if (mark && count < mark.seen) fewer.push([id, count]);
      const read_at = mark && count <= mark.seen ? mark.at : null;
      if (count) lines.push({ id, kind: "strings", project: { slug, name }, waiting: todo, count, languages, created_at: null, read_at });
    }
  }
  if (fewer.length) {
    await sql`UPDATE notification_marks SET seen = j.seen
      FROM (SELECT json_extract(value, '$[0]') AS item, json_extract(value, '$[1]') AS seen FROM json_each(${JSON.stringify(fewer)})) j
      WHERE notification_marks.user_id = ${userId} AND notification_marks.item = j.item AND notification_marks.seen > j.seen`
      .on(db)
      .run();
  }
  return lines;
}

// Lines about comments `c`, whose strings and languages are joined, that somebody can see now: of the projects
// they can open and want to hear of, on strings that are there.
export const heardOf = (userId: string, projects: OpenProject[]): Sql =>
  sql`FROM notifications n, ${COMMENTS} WHERE c.id = n.comment_id AND n.user_id = ${userId}
    AND c.project_id IN ${inList(projects.filter((p) => !p.muted).map((p) => p.id))} AND ${THERE}`;

/** Notes that somebody read these lines. */
export function markLines(userId: string, lines: Line[]): Sql {
  const items = JSON.stringify(lines.map((line) => [line.id, line.kind === "strings" ? line.count : 0]));
  return sql`INSERT INTO notification_marks (user_id, item, seen, read_at)
    SELECT ${userId}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ${nowIso()} FROM json_each(${items}) WHERE true
    ON CONFLICT (user_id, item) DO UPDATE SET seen = excluded.seen, read_at = excluded.read_at`;
}

// ---------- what goes ----------

/** For the batch that deletes projects, with `projects` their IDs as SQL. Their comments go before (forgetComments). */
export const forgetProjectNotifications = (projects: Sql): Sql[] => [
  sql`DELETE FROM notification_mutes WHERE project_id IN ${projects}`,
  sql`DELETE FROM waiting_texts WHERE project_id IN ${projects}`,
];

/** For the batch that deletes an account: everything it was told, by email too, and what it set. */
export const forgetNotificationsOf = (db: D1Database, userId: string): D1PreparedStatement[] =>
  ["notifications", "notification_marks", "notification_mutes", "notification_settings", "guide_emails", "summary_people"].map((table) =>
    sql`DELETE FROM ${raw(table)} WHERE user_id = ${userId}`.on(db),
  );

/** Hourly (the scheduled handler in index.ts): what is older than 90 days, whether it was read or not. */
export async function pruneNotifications(db: D1Database, now = Date.now()): Promise<void> {
  const before = isoAt(now - NOTIFICATION_DAYS * 86_400_000);
  await db.batch([
    sql`DELETE FROM notifications WHERE created_at <= ${before}`.on(db),
    sql`DELETE FROM notification_marks WHERE read_at <= ${before}`.on(db),
  ]);
}
