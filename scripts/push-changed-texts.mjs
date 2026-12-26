// Sends the translations that changed here since a commit to the project of locodeck. `push --missing` fills
// what the project lacks and never writes over a text, so a translation that was put right in this repository
// would come back as it was. One that somebody changed in the project in the meantime stays as it is there.
// .github/workflows/translations.yml runs it, with the settings of the CLI in the environment.
//
//   node scripts/push-changed-texts.mjs <commit>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE, LANGUAGES } from "../public/js/languages.js";

const ROOT = new URL("../", import.meta.url).pathname;

/** The texts to send: those that changed here, while the project still has what stood here before. */
export const toSend = (before, now, there) =>
  Object.fromEntries(Object.entries(now).filter(([key, text]) => key in before && before[key] !== text && there[key] === before[key]));

function send(commit) {
  const locodeck = (...args) => execFileSync("node", [join(ROOT, "cli/bin/locodeck.mjs"), ...args], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
  const folder = mkdtempSync(join(tmpdir(), "texts-"));
  try {
    for (const namespace of readdirSync(join(ROOT, "public/locales"))) {
      for (const tag of Object.keys(LANGUAGES).filter((tag) => tag !== BASE)) {
        const file = `public/locales/${namespace}/${tag}.json`;
        // a file that was not there at that commit has nothing that changed
        if (!execFileSync("git", ["ls-tree", "--name-only", commit, file], { cwd: ROOT, encoding: "utf8" }).trim()) continue;
        const before = JSON.parse(execFileSync("git", ["show", `${commit}:${file}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 }));
        const now = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
        if (!Object.keys(now).some((key) => key in before && before[key] !== now[key])) continue;
        const copy = join(folder, `${namespace}-${tag}.json`);
        const how = ["--file", copy, "--lang", tag, "--namespace", namespace, "--format", "flat-json"];
        locodeck("pull", ...how);
        const texts = toSend(before, now, JSON.parse(readFileSync(copy, "utf8")));
        if (!Object.keys(texts).length) continue;
        writeFileSync(copy, JSON.stringify(texts));
        locodeck("push", ...how);
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) send(process.argv[2]);
