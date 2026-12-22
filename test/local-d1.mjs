// SQL on the test server's local database, for the suites that age rows or read what the API does not
// show. test/run.mjs sets LOCODECK_TEST_STATE to where that server keeps it.
import { spawnSync } from "node:child_process";

export const STATE = process.env.LOCODECK_TEST_STATE;

const ATTEMPTS = 8;

/**
 * Runs SQL with `wrangler d1 execute` and returns the rows of every statement. That is a process of
 * its own on the running server's database file, so it finds the file locked when another suite makes
 * the server write at that moment. The statements run as one transaction, so none has run then, and
 * they are tried again.
 */
export function d1(command) {
  for (let attempt = 1; ; attempt++) {
    const res = spawnSync("npx", ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.status === 0) return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
    // the reason is in the JSON on stdout; stderr holds wrangler's notices
    const output = `${res.stdout}\n${res.stderr}`.trim();
    if (attempt === ATTEMPTS || !output.includes("SQLITE_BUSY")) throw new Error(`wrangler d1 execute failed: ${output || res.error}`);
  }
}
