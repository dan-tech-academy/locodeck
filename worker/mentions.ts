// Who a comment names, and under which name people appear in comments, notifications and the emails about
// them. A comment names people with `@` and is stored without their names, only with who they are, so
// everybody appears under the name they have now. Whoever is out of the project has none any more: what they
// wrote stays, as that of a former member. A project API key learns no names. People appear to it as
// "someone", and it names nobody, since being told whether a name fits would tell it one.

import type { Actor } from "./auth.ts";
import { inList, sql } from "./sql.ts";
import { cleanName, err } from "./util.ts";

// Everybody named hears of it, so this bounds whom one comment reaches.
export const MAX_MENTIONS = 20;

// ---------- the people of a project ----------

export type Person = { id: string; name: string; email: string };
export type People = Map<string, Person>;

/** The people of these projects now, by the project: its owner and its members, also one whose seat is suspended. */
export async function peopleOf(db: D1Database, projectIds: string[]): Promise<Map<string, People>> {
  const { results } = await sql`SELECT p.id AS project_id, u.id, u.name, u.email FROM projects p JOIN users u ON u.id = p.owner_id
      WHERE p.id IN ${inList(projectIds)}
    UNION ALL
    SELECT pm.project_id, u.id, u.name, u.email FROM project_members pm JOIN projects p ON p.id = pm.project_id
      JOIN team_members tm ON tm.owner_id = p.owner_id AND tm.user_id = pm.user_id JOIN users u ON u.id = pm.user_id
      WHERE pm.project_id IN ${inList(projectIds)}`
    .on(db)
    .all<Person & { project_id: string }>();
  const people = new Map(projectIds.map((id): [string, People] => [id, new Map()]));
  // a name is what somebody typed, and stands in the middle of a line here
  for (const { project_id, id, name, email } of results) people.get(project_id)!.set(id, { id, name: cleanName(name, "Someone").normalize("NFC"), email });
  return people;
}

const FORMER_MEMBER = "Former member";
const SOMEONE = "someone";

// Who reads: with the people of the project for a person, and null for a project API key.
export type Reader = { actor: Actor; people: People | null };

const nameOf = ({ people }: Reader, userId: string): string | null => people && (people.get(userId)?.name ?? FORMER_MEMBER);

/** Who wrote a comment, or closed a thread, as `reader` may know it. An app and a key are named as in the history. */
export const byView = (type: string, id: string | null, name: string | null, reader: Reader) => ({
  type,
  name: type === "user" ? id && nameOf(reader, id) : name,
});

// ---------- naming people ----------

// The person, and where their name goes in the stored text: right after the @.
type Mention = [userId: string, at: number];

// an address as it can stand in a text, and what goes on with a word
const ADDRESS = /^[^\s@<>()[\]",;:\\]{1,64}@[\p{L}\p{N}.-]*[\p{L}\p{N}]/u;
const WORD = /[\p{L}\p{M}\p{N}_]/u;

export type Written = { text: string; mentions: Mention[]; notFound: string[] };

/**
 * Finds the people that `text` names, each with an @ in front, by their name or by an address that the
 * writer may know: their own, and for the project's owner everybody's. Another member sees no addresses, so
 * one that they name is not found, whoever it belongs to. Two people can have one name: `meant` says who it
 * is, in the order they are named. Without it a name of two people is nobody's.
 */
export function readMentions(text: string, writer: { people: People; userId: string; owns: boolean } | null, meant: string[]): Written {
  const people = [...(writer?.people.values() ?? [])];
  const byName = [...new Set(people.map((p) => p.name))].sort((a, b) => b.length - a.length);
  const waiting = [...meant];
  const mentions: Mention[] = [];
  const notFound = new Set<string>();

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const called = (name: string): Person | undefined => {
    const all = people.filter((p) => same(p.name, name));
    if (all.length < 2) return all[0];
    const [next, ...more] = waiting.filter((id) => all.some((p) => p.id === id));
    // the last one that was meant stands for the name further on too
    if (more.length) waiting.splice(waiting.indexOf(next), 1);
    return all.find((p) => p.id === next);
  };

  let stored = "";
  let from = 0;
  for (let i = text.indexOf("@"); i >= 0; i = text.indexOf("@", Math.max(i + 1, from))) {
    // the middle of an address, or of a word
    if (/[\p{L}\p{M}\p{N}_%+]$/u.test(text.slice(Math.max(0, i - 2), i))) continue;
    const rest = text.slice(i + 1);
    const address = ADDRESS.exec(rest)?.[0];
    let length: number;
    let person: Person | undefined;
    if (address?.includes(".", address.indexOf("@"))) {
      length = address.length;
      person = people.find((p) => (writer?.owns || p.id === writer?.userId) && same(p.email, address));
    } else {
      const name = byName.find((n) => same(rest.slice(0, n.length), n) && !WORD.test(String.fromCodePoint(rest.codePointAt(n.length) ?? 32)));
      const word = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*/u.exec(rest)?.[0].replace(/[.-]+$/, "");
      if (name === undefined && word === undefined) continue;
      length = (name ?? word!).length;
      person = name === undefined ? undefined : called(name);
    }
    if (!person) {
      notFound.add(`@${rest.slice(0, length)}`);
      continue;
    }
    stored += text.slice(from, i + 1);
    mentions.push([person.id, stored.length]);
    from = i + 1 + length;
  }
  if (mentions.length > MAX_MENTIONS) {
    throw err(400, "validation", `A comment names at most ${MAX_MENTIONS} people, and this one names ${mentions.length}`, { field: "text", max: MAX_MENTIONS });
  }
  return { text: stored + text.slice(from), mentions, notFound: [...notFound].slice(0, MAX_MENTIONS) };
}

export const mentionsOf = (row: { mentions: string }): Mention[] => JSON.parse(row.mentions);

export type MentionView = { user_id?: string | null; name: string | null; start: number; end: number };

/** A stored text with the names in it that `reader` may know, and where each stands, its @ included. */
export function written(row: { text: string; mentions: string }, reader: Reader): { text: string; mentions: MentionView[] } {
  let text = "";
  let from = 0;
  const mentions = mentionsOf(row).map(([id, at]): MentionView => {
    text += row.text.slice(from, at);
    from = at;
    const start = text.length - 1;
    const name = nameOf(reader, id);
    text += name ?? SOMEONE;
    // the id says which of two people with one name it is, to somebody who sees it in the list of members too
    const who = reader.people ? { user_id: reader.people.has(id) ? id : null } : {};
    return { ...who, name, start, end: text.length };
  });
  return { text: text + row.text.slice(from), mentions };
}
