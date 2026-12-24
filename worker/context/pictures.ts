// What the pictures of strings show, for the translation that is about to begin. AI looks at a picture once
// (worker/pictures.ts), and what it says is kept with it (screenshots.seen) for every language after that.
import { reserveMt, spendMt } from "../limits.ts";
import { readPicture } from "../pictures.ts";
import { inList, sql, type Sql } from "../sql.ts";
import { TooLate, inTime } from "../translate.ts";
import type { Bindings } from "../types.ts";
import { isoAt, nowIso } from "../util.ts";

// What a translation gets of a string: its two newest pictures that say something. More would not fit into what
// is asked (EACH_SEEN in worker/translate.ts), and the newest show the app as it is now.
const EACH_STRING = 2;
// A request looks at new pictures as long as it has time, six at once, since a Worker has six connections open at
// a time. One takes about two seconds, so 8 seconds are enough for about 18 of them. The others have their turn
// with the next translation.
const PICTURES_AT_MOST = 24;
const AT_ONCE = 6;
// A Worker has 128 MB of memory, and a picture takes about four times its size on its way to the model.
const BYTES_AT_ONCE = 10 * 1024 * 1024;
// One in many takes half a minute. It is left for another time, and none begins that has no time to end.
const LEAST_SECONDS = 3;
// What a picture takes of the characters of the day: its answer costs about as much as the text of so many. Some
// models say how much it really was, and then that counts (spendMt).
const PICTURE_CHARS = 150;
// After so many tries a picture is left alone, until the text of its string changes.
const MOST_TRIES = 3;
// A request that looks at a picture and is not done after this long has ended without a word.
const ABANDONED_MS = 30_000;
const ASK_AGAIN_MS = 1000;

export type PictureRow = { id: string; key_id: string; project_id: string; content_type: string; size: number; seen: string | null; unread: number };
export type Shown = { id: string; key: string; description: string; text: string };

// A picture that nobody looked at yet, or in vain and not too often. What was seen holds as long as the picture
// is there: it says what the text is on that screen, which a new wording does not change. But a text that was not
// on the picture may be there now that it is another one. A picture is never replaced: a new one is a new row.
const unread = (baseId: string): Sql => sql`((screenshots.seen IS NULL AND screenshots.seen_tries < ${MOST_TRIES}) OR (COALESCE(screenshots.seen, '') = '' AND ${changedSince(baseId)}))`;
const changedSince = (baseId: string): Sql =>
  sql`screenshots.seen_at < (SELECT t.updated_at FROM translations t WHERE t.key_id = screenshots.key_id AND t.language_id = ${baseId})`;

/** The pictures of strings, the newest first. */
export const picturesOf = (keyIds: string[], baseId: string): Sql =>
  sql`SELECT id, key_id, project_id, content_type, size, seen, ${unread(baseId)} AS unread FROM screenshots
    WHERE key_id IN ${inList(keyIds)} ORDER BY created_at DESC, rowid DESC`;

/**
 * What the pictures of each string show, by its ID, the newest first. Those that nobody looked at yet are shown
 * to the model, a few of them, for at most `seconds` and with at most `chars` of the characters that AI gets
 * today. One that another request is looking at is waited for instead. A picture that cannot be read is no reason
 * to stop: the translation goes on without it.
 */
export async function lookAt(
  env: Bindings,
  { ownerId, about, baseId }: { ownerId: string; about: string; baseId: string },
  strings: Shown[],
  pictures: PictureRow[],
  { seconds, chars }: { seconds: number; chars: number },
): Promise<Map<string, string[]>> {
  const end = Date.now() + seconds * 1000;
  const seen = new Map(pictures.map(({ id, seen }) => [id, seen]));
  const byString = Map.groupBy(pictures, ({ key_id }) => key_id);
  if (env.AI && env.SCREENSHOTS) {
    // each string has its turn before one of them has a second
    const wanted = strings.map(({ id }) => newestOf(byString.get(id) ?? []).filter((it) => it.unread));
    const turns = Array.from({ length: EACH_STRING }, (_, turn) => wanted.flatMap((list) => list[turn] ?? []));
    const queue = turns.flat().slice(0, Math.min(PICTURES_AT_MOST, Math.floor(chars / PICTURE_CHARS)));
    if (queue.length) {
      const work = look(env as Looking, { ownerId, about, baseId }, new Map(strings.map((it) => [it.id, it])), queue, seen, end);
      // The model stops in time by itself, but the store or the database can take long too. The translation needs
      // none of it.
      await inTime(work, seconds * 1000 + 500).catch(() => {});
    }
  }
  return new Map(
    strings.map(({ id }) => [
      id,
      newestOf(byString.get(id) ?? [])
        .map((it) => seen.get(it.id))
        .filter((said): said is string => Boolean(said)),
    ]),
  );
}

// Those that say something, or may: one on which the text is not to be found makes room for the one before it.
const newestOf = (pictures: PictureRow[]) => pictures.filter((it) => it.seen || it.unread).slice(0, EACH_STRING);

type Looking = Bindings & { AI: Ai; SCREENSHOTS: R2Bucket };

// Looks at the pictures that no other request is looking at, and waits for the others. `seen` gets what they show.
async function look(
  env: Looking,
  { ownerId, about, baseId }: { ownerId: string; about: string; baseId: string },
  strings: Map<string, Shown>,
  pictures: PictureRow[],
  seen: Map<string, string | null>,
  end: number,
): Promise<void> {
  const now = nowIso();
  // a time without a note is that of a request that is looking right now
  const free = sql`(seen IS NOT NULL OR seen_at IS NULL OR seen_at < ${isoAt(Date.now() - ABANDONED_MS)} OR seen_tries >= ${MOST_TRIES})`;
  const { results } = await sql`UPDATE screenshots SET seen = NULL, seen_at = ${now}, seen_tries = CASE WHEN ${changedSince(baseId)} THEN 1 ELSE seen_tries + 1 END
    WHERE id IN ${inList(pictures.map(({ id }) => id))} AND ${unread(baseId)} AND ${free} RETURNING id`
    .on(env.DB)
    .all<{ id: string }>();
  const taken = new Set(results.map(({ id }) => id));
  const mine = pictures.filter(({ id }) => taken.has(id));
  const read = async () => {
    if (!mine.length) return;
    const reservation = await reserveMt(env, ownerId, mine.length * PICTURE_CHARS);
    if (!reservation) return keep(env.DB, now, { said: [], failed: [], left: mine });
    await spendMt(env, reservation, (ai, giveBack) => readAll(env, ai, about, strings, mine, seen, end, now, giveBack));
  };
  // where the one fails, the other still has notes
  await Promise.allSettled([read(), waitFor(env.DB, pictures.filter(({ id }) => !taken.has(id)), seen, end)]);
}

async function readAll(
  env: Looking,
  ai: Pick<Ai, "run">,
  about: string,
  strings: Map<string, Shown>,
  queue: PictureRow[],
  seen: Map<string, string | null>,
  end: number,
  since: string,
  giveBack: (chars: number) => void,
): Promise<void> {
  const said: Said[] = [];
  const failed: PictureRow[] = [];
  const left = [...queue];
  let bytes = 0;
  let failure: unknown;
  const next = () => {
    const at = end - Date.now() < LEAST_SECONDS * 1000 ? -1 : left.findIndex(({ size }) => !bytes || bytes + size <= BYTES_AT_ONCE);
    return at < 0 ? undefined : left.splice(at, 1)[0];
  };
  const work = async () => {
    for (let it = next(); it; it = next()) {
      bytes += it.size;
      const { key, text, description } = strings.get(it.key_id)!;
      try {
        const image = await env.SCREENSHOTS.get(`${it.project_id}/${it.key_id}/${it.id}`);
        const picture = image && { type: it.content_type, bytes: await image.arrayBuffer() };
        said.push([it.id, picture ? await readPicture(ai, picture, { key, text, about: description, app: about }, (end - Date.now()) / 1000) : ""]);
      } catch (e) {
        // no answer this time: another request tries again, a few times
        failed.push(it);
        if (!(failure instanceof TooLate)) failure = e;
      }
      bytes -= it.size;
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  giveBack(left.length * PICTURE_CHARS);
  await keep(env.DB, since, { said, failed, left });
  for (const [id, text] of said) seen.set(id, text);
  // the other characters go back too when the model said nothing at all
  if (!said.length && failure) throw failure;
}

type Said = [id: string, seen: string];

// Keeps what was seen, and gives back the other pictures: those that failed, and those that nobody got to, whose
// try does not count. All by the time that this request took them, since another one may have them by now.
async function keep(db: D1Database, since: string, { said, failed, left }: { said: Said[]; failed: PictureRow[]; left: PictureRow[] }): Promise<void> {
  const mine = (pictures: PictureRow[]) => sql`seen_at = ${since} AND id IN ${inList(pictures.map(({ id }) => id))}`;
  await db.batch(
    [
      sql`UPDATE screenshots SET seen = json_extract(j.value, '$[1]') FROM json_each(${JSON.stringify(said)}) j WHERE screenshots.id = json_extract(j.value, '$[0]') AND seen_at = ${since}`,
      // after the last try the time stays, to tell whether the text has changed since
      sql`UPDATE screenshots SET seen_at = NULL WHERE seen_tries < ${MOST_TRIES} AND ${mine(failed)}`,
      sql`UPDATE screenshots SET seen_at = NULL, seen_tries = seen_tries - 1 WHERE ${mine(left)}`,
    ].map((statement) => statement.on(db)),
  );
}

// Two languages of a project are often translated at the same time: the second gets what the first one sees.
async function waitFor(db: D1Database, pictures: PictureRow[], seen: Map<string, string | null>, end: number): Promise<void> {
  let waiting = pictures.map(({ id }) => id);
  while (waiting.length && Date.now() + ASK_AGAIN_MS < end) {
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
    // one without a time was given back by the request that had it
    const { results } = await sql`SELECT id, seen FROM screenshots WHERE id IN ${inList(waiting)} AND (seen IS NOT NULL OR seen_at IS NULL)`.on(db).all<{ id: string; seen: string | null }>();
    for (const row of results) seen.set(row.id, row.seen);
    const done = new Set(results.map(({ id }) => id));
    waiting = waiting.filter((id) => !done.has(id));
  }
}
