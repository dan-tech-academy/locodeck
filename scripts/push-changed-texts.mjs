// Sends the translations that changed here since the last sync to the project of locodeck. `push --missing` fills
// what the project lacks and never writes over a text, so a translation that was put right in this repository
// would come back as it was. One that somebody changed in the project in the meantime stays as it is there.
// .github/workflows/translations.yml runs it, with the settings of the CLI in the environment, and makes the
// commit it needs: the texts that the project had after the last sync, on top of the files that were here.
//
//   node scripts/push-changed-texts.mjs <commit>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE, LANGUAGES } from "../public/js/languages.js";

const ROOT = new URL("../", import.meta.url).pathname;

/**
 * The texts to send: those that changed here since the files were `before`, while the project still has what stood
 * here then. One that the project had after that sync (`synced`) came from there, in its pull request, and is no
 * change of ours.
 */
export const toSend = ({ before, synced, now, there }) =>
  Object.fromEntries(Object.entries(now).filter(([key, text]) => key in before && before[key] !== text && synced[key] !== text && there[key] === before[key]));

// A file as it was at a commit; one that was not there yet has no texts.
function at(commit, file) {
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 });
  return git("ls-tree", "--name-only", commit, file).trim() ? JSON.parse(git("show", `${commit}:${file}`)) : {};
}

function send(commit) {
  const locodeck = (...args) => execFileSync("node", [join(ROOT, "cli/bin/locodeck.mjs"), ...args], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
  const folder = mkdtempSync(join(tmpdir(), "texts-"));
  try {
    for (const namespace of readdirSync(join(ROOT, "public/locales"))) {
      for (const tag of Object.keys(LANGUAGES).filter((tag) => tag !== BASE)) {
        const file = `public/locales/${namespace}/${tag}.json`;
        const [before, synced, now] = [at(`${commit}^`, file), at(commit, file), JSON.parse(readFileSync(join(ROOT, file), "utf8"))];
        if (!Object.keys(now).some((key) => key in before && before[key] !== now[key])) continue;
        const copy = join(folder, `${namespace}-${tag}.json`);
        const how = ["--file", copy, "--lang", tag, "--namespace", namespace, "--format", "flat-json"];
        locodeck("pull", ...how);
        const texts = toSend({ before, synced, now, there: JSON.parse(readFileSync(copy, "utf8")) });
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
