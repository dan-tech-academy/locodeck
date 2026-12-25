// The MCP tool run_qa: what the checks find in a language, and the reading of its texts by AI, which costs
// credits (worker/routes/qa.ts). It gets the API as a function (worker/mcp-bulk.ts), and leaves out of an answer
// what a model does not need to read.

import { ToolFailure, shortened, type Api, type Args } from "./mcp-bulk.ts";

// the texts that one request reads, which takes it up to 30 seconds
const READ_AT_ONCE = 20;
const READING = ["spelling", "grammar"];

type Issue = { code: string; severity: string; detail: string; form?: string; fix?: string; ignored: boolean };

// A finding without the whole text that a fix would write: that there is one is enough to call bulk_update.
const shortIssue = ({ code, severity, detail, form, fix, ignored }: Issue) => ({
  severity,
  code,
  detail,
  ...(form === undefined ? {} : { form }),
  ...(fix === undefined ? {} : { fixable: true }),
  ...(ignored ? { ignored } : {}),
});

function found(rows: Args[]) {
  const data = rows.map(({ key, namespace, tags, language, issues }) => ({ key, namespace, tags, language, issues: issues.map(shortIssue) }));
  const all: Issue[] = rows.flatMap(({ issues }) => issues).filter((issue: Issue) => !issue.ignored);
  const times = (severity: string) => all.filter((issue) => issue.severity === severity).length;
  return { errors: times("error"), warnings: times("warning"), data };
}

export async function runQa(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  if (a.spelling) return readWithAi(api, path, a);
  if (a.confirm !== undefined) throw new ToolFailure("confirm goes with spelling: true");
  const { language, namespace, tag, comments, limit, cursor } = a;
  const res = await api("GET", `${path}/qa`, { query: { language, namespace, tag, comments, limit, cursor, ignored: a.ignored ? "1" : undefined } });
  return { language: res.language, ...found(res.data), next_cursor: res.next_cursor };
}

// Has AI read the next texts that nobody had read as they are now. What it costs is said first, as with a
// deletion: the credits are the owner's.
async function readWithAi(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  if (a.ignored) throw new ToolFailure("Leave out ignored or spelling: what somebody ignored is listed by a call without spelling");
  const { language, namespace, tag, comments, cursor } = a;
  const project = await api("GET", path);
  const own = project.languages.find((l: Args) => l.tag.toLowerCase() === language.toLowerCase())?.checks ?? {};
  if (READING.every((code) => (own[code] ?? project.checks[code]) === "off")) {
    throw new ToolFailure(`spelling and grammar are off for ${language}, so nobody would see what AI finds. update_project and update_language turn them on (checks)`);
  }
  const request = { language, namespace, tag, comments };
  const cost = await api("POST", `${path}/qa/read`, { body: { ...request, dry_run: true } });
  if (!cost.texts) {
    return { ...(await runQa(api, path, { ...request, limit: a.limit })), read: 0, note: "AI has read every text already, so this is what all checks find." };
  }
  const texts = `${cost.texts} ${cost.texts === 1 ? "text" : "texts"}`;
  if (cost.credits && !a.confirm) {
    throw new ToolFailure(
      `AI would read ${texts} in ${cost.language} for ${cost.credits} AI ${cost.credits === 1 ? "credit" : "credits"} of the project's owner. Nothing was read. Tell the user the numbers, and call run_qa again with confirm: true when that is what they want`,
    );
  }
  const res = await api("POST", `${path}/qa/read`, { body: { ...request, cursor, limit: Math.min(a.limit ?? READ_AT_ONCE, READ_AT_ONCE) } });
  const failed = res.failed_keys.length;
  const notes = [
    ...(res.next_cursor ? [`More texts are left. Call run_qa again with the same arguments and cursor "${res.next_cursor}".`] : []),
    ...(failed ? [`${failed} could not be read and cost nothing. ${res.next_cursor ? "At the end, call" : "Call"} it again without a cursor to try them once more.`] : []),
  ];
  return {
    language: res.language,
    read: res.read,
    credits_spent: res.credits_spent,
    ...found(res.data),
    failed_count: failed,
    failed: shortened(res.failed_keys),
    credits: res.credits,
    mt_quota: res.mt_quota,
    next_cursor: res.next_cursor,
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}
