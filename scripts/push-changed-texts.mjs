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
 * The texts to send: those that changed here since the last sync, while nobody changed them in the project.
 * `before` is what stood here then and `synced` what the project had after it, which came here in a pull
 * request, so having that now is no change of ours. `since` is what stood here in between, from the oldest to the
 * newest: a run that stopped halfway has sent some of it.
 */
export const toSend = ({ before, synced, since = [], now, there }) =>
  Object.fromEntries(
    Object.entries(now).filter(([key, text]) => {
      const [has, ours] = [there[key], text !== before[key] && text !== synced[key]];
      return ours && has !== undefined && has !== text && (has === synced[key] || since.some((texts) => texts[key] === has));
    }),
  );

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1e8 }).trim();
// A file as it was at a commit; one that was not there yet has no texts.
const at = (commit, file) => (git("ls-tree", "--name-only", commit, file) ? JSON.parse(git("show", `${commit}:${file}`)) : {});

function send(commit) {
  const locodeck = (...args) => execFileSync("node", [join(ROOT, "cli/bin/locodeck.mjs"), ...args], { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] });
  const folder = mkdtempSync(join(tmpdir(), "texts-"));
  try {
    for (const namespace of readdirSync(join(ROOT, "public/locales"))) {
      for (const tag of Object.keys(LANGUAGES).filter((tag) => tag !== BASE)) {
        const file = `public/locales/${namespace}/${tag}.json`;
        const [before, synced, now] = [at(`${commit}^`, file), at(commit, file), JSON.parse(readFileSync(join(ROOT, file), "utf8"))];
        if (!Object.keys(now).some((key) => before[key] !== now[key] && synced[key] !== now[key])) continue;
        const since = git("log", "--reverse", "--format=%H", `${commit}^..HEAD`, "--", file).split("\n").filter(Boolean).map((then) => at(then, file));
        const copy = join(folder, `${namespace}-${tag}.json`);
        const how = ["--file", copy, "--lang", tag, "--namespace", namespace, "--format", "flat-json"];
        locodeck("pull", ...how);
        const texts = toSend({ before, synced, since, now, there: JSON.parse(readFileSync(copy, "utf8")) });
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
