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
  // the app's file of the base language, when this one is in another
  source: string | null;
};

export const textIn = (task: Task, key: string): string => task.strings.get(key)?.[task.language] ?? "";
export const sourceIn = (task: Task, key: string): string => task.strings.get(key)?.[task.base] ?? "";

// What to write beside a string that is new to the file, cut as a file's own note is when it is read
export const noteIn = (task: Task, key: string): string => asDescription(task.about.get(key));

// Two tags of one language: pt-BR, pt-br and pt_BR
export const plainTag = (tag: string) => tag.trim().toLowerCase().replace(/_/g, "-");
export const sameTag = (a: string, b: string): boolean => plainTag(a) === plainTag(b);
