// What becomes of each string when the project's texts go into a file that has one place for each.
import { reasonOf, refusal } from "../mobile/shared.ts";
import type { LeftOut } from "../mobile/shared.ts";
import { leavesFile, textIn } from "./types.ts";
import type { Task } from "./types.ts";

// The text a file has for a string, null when it has none, or `why` the project cannot have it
export type Current = { text: string | null; why?: string };

export type Place = {
  set: (key: string, text: string) => void;
  remove: (key: string) => void;
  add: (key: string, text: string) => void;
};

// Each of the three can throw an Unfit, which leaves the string out with that reason.
export function mergeInto(task: Task, inFile: ReadonlyMap<string, Current>, { set, remove, add }: Place): { leftOut: LeftOut[]; total: number } {
  const { language } = task;
  const leftOut: LeftOut[] = [];
  let total = 0;
  const attempt = (key: string, change: () => void) => {
    try {
      change();
      return true;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
      return false;
    }
  };
  for (const [key, now] of inFile) {
    const text = textIn(task, key);
    if (text) {
      if (text === now.text || attempt(key, () => set(key, text))) total++;
    } else if ((now.text || task.deleted.has(key)) && !now.why && leavesFile(task, key) && !refusal(key, now.text ?? "")) attempt(key, () => remove(key));
  }
  for (const key of task.strings.keys()) {
    const text = textIn(task, key);
    if (text && !inFile.has(key) && attempt(key, () => add(key, text))) total++;
  }
  return { leftOut, total };
}
