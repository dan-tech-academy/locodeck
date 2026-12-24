// What the readers and writers in this folder share. The list of formats is in index.ts.
import { asDescription } from "../mobile/shared.ts";
import type { IsGone, Strings } from "../mobile/shared.ts";

// A string of the project, with its text per language tag. An empty text is not listed.
export type ProjectString = { key: string; namespace?: string; description?: string; maxLength?: number; texts: Record<string, string> };

// What to write into a file with one language in it.
export type Task = {
  // every key of the project, also one without a text in this language
  strings: Strings;
  // what the project says about a string, by key
  about: ReadonlyMap<string, string>;
  // how many characters a text may have, by key
  limits: ReadonlyMap<string, number>;
  language: string;
  base: string;
  isGone: IsGone;
  // the keys that somebody deleted in the project: these leave the file of the base language too
  deleted: ReadonlySet<string>;
  // the app's file of the base language, when this one is in another
  source: string | null;
};

// Whether a string that the project has no text for goes from the file. The file of the base language is
// where the app names its strings, so there only what was deleted in the project goes.
export const leavesFile = (task: Task, key: string): boolean => task.deleted.has(key) || (task.language !== task.base && task.isGone(key));

export const textIn = (task: Task, key: string): string => task.strings.get(key)?.[task.language] ?? "";
export const sourceIn = (task: Task, key: string): string => task.strings.get(key)?.[task.base] ?? "";

// What to write beside a string that is new to the file, cut as a file's own note is when it is read
export const noteIn = (task: Task, key: string): string => asDescription(task.about.get(key));

// Two tags of one language: pt-BR, pt-br and pt_BR
export const plainTag = (tag: string) => tag.trim().toLowerCase().replace(/_/g, "-");
export const sameTag = (a: string, b: string): boolean => plainTag(a) === plainTag(b);
