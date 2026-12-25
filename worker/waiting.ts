// How many texts of a project wait for somebody: those that are missing for whoever translates, and those
// nobody approved yet for whoever reviews. They are counted when somebody looks at the bell
// (worker/notifications.ts), and no write ever notes that a string waits. The texts of the base language
// are the source of the others and wait for nobody.
//
// A count reads every text of the project, which costs time and database reads on a big one, and a
// dashboard asks for the bell again and again. So the numbers of a big project are kept for a while, longer
// the more there was to read: over a day a project costs about the same, however big it is and however many
// people look. A small one is counted each time, also for somebody with many of them: its numbers would be
// old before the bell is asked again, and each would be a row written for nothing.

import { inList, sql } from "./sql.ts";
import { isoAt, nowIso } from "./util.ts";

// Rows from which on the numbers are kept, and how long for each row that was read: 60,000 strings with
// their texts in ten languages for half an hour, and 5,000 rows for 15 seconds.
export const KEEP_FROM_ROWS = 5_000;
const KEEP_MS_PER_ROW = 3;

type Texts = { keys: number; languages: Record<string, { there: number; translated: number }> };
export type Waiting = { tag: string; translate: number; review: number };

/** For each of these projects, how many texts wait in each language but the base one. */
export async function waitingTexts(db: D1Database, projectIds: string[]): Promise<Map<string, Waiting[]>> {
  const waiting = new Map(projectIds.map((id): [string, Waiting[]] => [id, []]));
  if (!projectIds.length) return waiting;
  const [languages, kept] = await db.batch<Record<string, string>>([
    sql`SELECT id, project_id, tag FROM languages WHERE project_id IN ${inList(projectIds)} AND is_base = 0 ORDER BY tag`.on(db),
    sql`SELECT project_id, counts FROM waiting_texts WHERE project_id IN ${inList(projectIds)} AND fresh_until > ${nowIso()}`.on(db),
  ]);
  const texts = new Map(kept.results.map((row): [string, Texts] => [row.project_id, JSON.parse(row.counts)]));
  // a project without another language than the base one has nothing to count
  const others = new Set(languages.results.map((l) => l.project_id));
  const toCount = projectIds.filter((id) => others.has(id) && !texts.has(id));
  if (toCount.length) for (const [id, counted] of await countTexts(db, toCount)) texts.set(id, counted);
  for (const { id, project_id, tag } of languages.results) {
    const { keys, languages: counted } = texts.get(project_id)!;
    const { there, translated } = counted[id] ?? { there: 0, translated: 0 };
    waiting.get(project_id)!.push({ tag, translate: Math.max(0, keys - there), review: translated });
  }
  return waiting;
}

async function countTexts(db: D1Database, projectIds: string[]): Promise<Map<string, Texts>> {
  const projects = inList(projectIds);
  type Row = { project_id: string; language_id: string; n: number; there: number; translated: number };
  const [keys, texts] = await db.batch<Row>([
    sql`SELECT project_id, COUNT(*) AS n FROM keys WHERE project_id IN ${projects} GROUP BY project_id`.on(db),
    // One pass over the texts of each string, which lie side by side. Asking each language for its missing
    // strings instead takes five times as long. CROSS JOIN keeps the order.
    sql`SELECT k.project_id, t.language_id, COUNT(*) AS n, COUNT(NULLIF(t.text, '')) AS there,
        COUNT(CASE WHEN t.state = 'translated' AND t.text <> '' THEN 1 END) AS translated
      FROM keys k CROSS JOIN translations t ON t.key_id = k.id WHERE k.project_id IN ${projects} GROUP BY k.project_id, t.language_id`.on(db),
  ]);
  const counted = new Map(projectIds.map((id): [string, Texts] => [id, { keys: 0, languages: {} }]));
  for (const row of keys.results) counted.get(row.project_id)!.keys = row.n;
  for (const { project_id, language_id, there, translated } of texts.results) counted.get(project_id)!.languages[language_id] = { there, translated };

  const read = new Map<string, number>();
  for (const { project_id, n } of [...keys.results, ...texts.results]) read.set(project_id, (read.get(project_id) ?? 0) + n);
  const now = Date.now();
  const big = [...read].filter(([, rows]) => rows > KEEP_FROM_ROWS).map(([id, rows]) => [id, counted.get(id), isoAt(now + rows * KEEP_MS_PER_ROW)]);
  if (big.length) {
    await sql`INSERT INTO waiting_texts (project_id, counts, fresh_until)
      SELECT p.id, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]')
      FROM json_each(${JSON.stringify(big)}) j JOIN projects p ON p.id = json_extract(j.value, '$[0]') WHERE true
      ON CONFLICT (project_id) DO UPDATE SET counts = excluded.counts, fresh_until = excluded.fresh_until`
      .on(db)
      .run();
  }
  return counted;
}
