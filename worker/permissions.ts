// What a person may do in a project: one of five rights, each with everything of the one before it, and
// for the ones that write texts the languages it holds for. The owner stands above them
// (worker/core.ts, requireOwner). getProjectForActor reads what the caller has; every route that writes
// asks here before it does.
//
// A project API key has what the person who made it has now, within its own scopes (worker/auth.ts).

import type { Project } from "./core.ts";
import { ApiError, D1_LIST_CHUNK, err } from "./util.ts";

export const PERMISSIONS = ["view", "translate", "review", "edit", "manage"] as const;
export type Permission = (typeof PERMISSIONS)[number];

// `languages` holds tags as the project spells them; null means every language, also one added later.
export type Access = { permission: Permission; languages: string[] | null };

export const FULL_ACCESS: Access = { permission: "manage", languages: null };

const rank = (permission: Permission) => PERMISSIONS.indexOf(permission);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isPermission = (value: unknown): value is Permission => (PERMISSIONS as readonly unknown[]).includes(value);

// the rights that a list of languages can go with
export const takesLanguages = (permission: Permission): boolean => permission !== "view" && permission !== "manage";

// The columns `permission` and `languages` of project_members and team_invite_projects.
export function readAccess(row: { permission: string; languages: string | null }): Access {
  const permission = isPermission(row.permission) ? row.permission : "view";
  if (row.languages === null || !takesLanguages(permission)) return { permission, languages: null };
  try {
    const tags: unknown = JSON.parse(row.languages);
    return { permission, languages: Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [] };
  } catch {
    return { permission, languages: [] };
  }
}

export const storedLanguages = (languages: string[] | null): string | null => (languages === null ? null : JSON.stringify(languages));

const CAN: Record<Permission, string> = {
  view: "can only view this project",
  translate: "can translate in this project",
  review: "can review in this project",
  edit: "can edit this project",
  manage: "can manage this project",
};

type Refused = { permission: Permission; language?: string; namespace?: string; key?: string };

// what the caller can do, to begin the sentence that says what they cannot
const whoCan = (project: Project) =>
  `${project.role === null ? "The person who made this API key" : "You"} ${CAN[project.access.permission]}`;

const refusal = (message: string, details: Refused, ask = "Ask the project's owner to change it."): ApiError =>
  err(403, "forbidden", `${message} ${ask}`, details);

export const may = (access: Access, needed: Permission): boolean => rank(access.permission) >= rank(needed);

// `languages` hold for writing texts only: a right without them, such as manage, is for every language.
const inLanguages = (access: Access, tag: string): boolean => access.languages === null || access.languages.some((t) => same(t, tag));

/** Whether the caller may write texts of this language; `review` asks whether they may approve them. */
export function mayWrite(access: Access, language: { tag: string; is_base: number | boolean }, needed: "translate" | "review" = "translate"): boolean {
  return may(access, language.is_base ? "edit" : needed) && inLanguages(access, language.tag);
}

/** Refuses with 403 unless the caller has this right or a higher one. */
export function requirePermission(project: Project, needed: Permission): void {
  if (may(project.access, needed)) return;
  throw refusal(`${whoCan(project)}, and this takes the right to ${needed}.`, { permission: needed });
}

/**
 * Refuses with 403 unless the caller may write texts of this language: with `translate` the languages
 * they have, except the base language, whose texts are the source and take `edit`. Approving and
 * sending back take `review`.
 */
export function requireLanguage(project: Project, language: { tag: string; is_base: number | boolean }, needed: "translate" | "review" = "translate"): void {
  if (language.is_base && !may(project.access, "edit")) {
    throw refusal(`${whoCan(project)}, and texts of '${language.tag}', its base language, take the right to edit.`, {
      permission: "edit",
      language: language.tag,
    });
  }
  requirePermission(project, needed);
  if (inLanguages(project.access, language.tag)) return;
  throw refusal(`${whoCan(project)}, but not in '${language.tag}'.`, {
    permission: language.is_base ? "edit" : needed,
    language: language.tag,
  });
}

/**
 * For a write that creates the strings it names when they do not exist: refuses with 403 when one of these
 * would have to be created and the caller may not add strings, and names the first. Whoever may add them
 * is not asked about, so it costs them no query. A string can be deleted between this look and the write,
 * so the write itself has to create none either.
 */
export async function requireStringsExist(db: D1Database, project: Project, strings: { namespace: string; key: string }[]): Promise<void> {
  if (may(project.access, "edit")) return;
  const looks: D1PreparedStatement[] = [];
  for (let i = 0; i < strings.length; i += D1_LIST_CHUNK) {
    looks.push(
      db
        .prepare(
          `SELECT json_extract(j.value, '$[0]') AS namespace, json_extract(j.value, '$[1]') AS name FROM json_each(?1) j
           WHERE NOT EXISTS (SELECT 1 FROM keys k WHERE k.project_id = ?2
             AND k.namespace = json_extract(j.value, '$[0]') AND k.key = json_extract(j.value, '$[1]'))
           ORDER BY j.key LIMIT 1`,
        )
        .bind(JSON.stringify(strings.slice(i, i + D1_LIST_CHUNK).map((s) => [s.namespace, s.key])), project.id),
    );
  }
  if (!looks.length) return;
  const absent = (await db.batch<{ namespace: string; name: string }>(looks)).flatMap((look) => look.results)[0];
  if (!absent) return;
  const { namespace, name: key } = absent;
  throw refusal(
    `${whoCan(project)}, but not add strings to it. Nothing was written: '${key}' does not exist in namespace '${namespace}'.`,
    { permission: "edit", namespace, key },
    "Ask somebody who can edit the project to add it.",
  );
}
