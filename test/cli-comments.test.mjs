// The commands of the CLI for comments and the inbox, and the filter by comments of those that list strings. Each
// runs against the test server, which is then asked what changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BASE, join, names, newProject, signUp } from "./strings-api.mjs";
import { serve, shell } from "./cli-shell.mjs";

const owner = await signUp("cli-talk");
const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const TIME = "\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC";
// what a command prints, with the IDs and times that are new in each run as <id> and <time>
const told = (text) => text.replace(new RegExp(ID, "g"), "<id>").replace(new RegExp(TIME, "g"), "<time>");
const idIn = (text) => new RegExp(ID).exec(text)[0];

async function shop(name) {
  const p = await newProject(owner, name, ["vi", "ja"]);
  await p.write({ "default/title": { en: "Welcome", vi: "Chào mừng" }, "default/pay": { en: "Pay" }, "web/pay": { en: "Pay now", vi: "Trả" } });
  return p;
}
const threads = async (p) => (await p.ok("GET", "/comments")).data;

test("a comment is written, answered, edited, resolved, opened again and deleted", async () => {
  const p = await shop("cli-talk");
  const ben = await join(owner, p, "Ben Đỗ", "view");
  const [me, his] = [shell(p, owner), shell(p, ben)];
  assert.equal(await me.text("comments"), "no open comments. --all shows resolved ones too\n");

  const asked = await his.text("comment", "title", "Too long for\nthe button?", "--lang", "VI");
  assert.equal(told(asked), "commented on title [vi]: <id>\n");
  const id = idIn(asked);
  assert.equal(told(await me.text("comment", "--reply", id, "It fits")), "answered on title [vi]: <id>\n");
  assert.equal(told(await me.text("comment", "pay", "Is this a verb?", "--namespace", "web")), "commented on pay (web): <id>\n");

  const [whole, thread] = await threads(p);
  assert.deepEqual([whole.namespace, whole.language, thread.language, thread.id], ["web", null, "vi", id]);
  const answer = thread.comments[1].id;
  assert.equal(await me.text("comment", "--edit", answer, "It fits now"), "changed your comment on title [vi]\n");
  const listed = "title [vi]\n  Ben Đỗ, <time>: <id>\n    Too long for\n    the button?\n  you, <time>, edited: <id>\n    It fits now\n";
  assert.equal(told(await me.text("comments", "title")), `${listed}1 open thread\n`);
  assert.equal(told(await me.text("comments")), `pay (web)\n  you, <time>: <id>\n    Is this a verb?\n${listed}2 open threads\n`);
  assert.deepEqual([(await me.json("comments", "--lang", "vi")).data.length, (await me.json("comments", "--lang", "ja")).data.length], [1, 0]);
  assert.deepEqual((await me.json("comments", "pay", "--namespace", "web")).data, [whole]);
  assert.equal((await me.fails(1, "comments", "pay", "--namespace", "none")).code, "not_found");

  // the ID of an answer is good for its thread
  assert.equal(await his.text("comment", "--resolve", answer), "resolved the thread on title [vi]\n");
  assert.equal(await me.text("comments", "title"), "no open comments. --all shows resolved ones too\n");
  const resolved = told(await me.text("comments", "title", "--all"));
  assert.ok(resolved.startsWith("title [vi], resolved by Ben Đỗ, <time>\n") && resolved.endsWith("\n1 thread, 0 open\n"), resolved);
  assert.equal(await his.text("comment", "--reopen", id), "the thread on title [vi] is open again\n");
  assert.equal((await threads(p))[1].resolved_at, null);

  // what somebody else wrote is theirs, and what goes away says what stays
  assert.equal((await me.fails(1, "comment", "--edit", id, "Mine")).code, "forbidden");
  assert.equal((await his.fails(1, "comment", "--delete", answer)).code, "forbidden");
  assert.equal(await his.text("comment", "--delete", id), "deleted the comment on title [vi]. The rest of the thread stays\n");
  assert.ok(told(await me.text("comments", "title")).startsWith("title [vi]\n  Ben Đỗ, <time>: <id>\n    (deleted)\n  you, "));
  assert.equal(await me.text("comment", "--delete", answer), "deleted the comment and its thread\n");
  assert.deepEqual((await threads(p)).map(({ key }) => key), ["pay"]);
  for (const action of ["--reply", "--edit"]) assert.equal((await me.fails(1, "comment", action, id, "x")).code, "not_found");
  for (const action of ["--resolve", "--reopen", "--delete"]) assert.equal((await me.fails(1, "comment", action, id)).code, "not_found");
  assert.equal((await me.fails(1, "comment", "none", "x")).code, "not_found");

  const json = await me.json("comment", "title", "Once more", "--lang", "ja");
  assert.deepEqual([Object.keys(json), json.thread.comments[0].text, json.not_found], [["id", "thread", "not_found"], "Once more", []]);
  assert.deepEqual(await me.json("comment", "--delete", json.id), { ok: true, thread: null });
});

test("a linked folder looks into its namespace, and comments go there", async () => {
  const p = await shop("cli-talk-linked");
  const me = shell(p, owner, { link: { namespace: "web" } });
  await p.ok("POST", "/comments", { key: "title", text: "elsewhere" });
  assert.equal(told(await me.text("comment", "pay", "Here")), "commented on pay (web): <id>\n");
  assert.deepEqual((await me.json("comments")).data.map((thread) => thread.namespace), ["web"]);
  assert.equal((await me.json("comments", "title", "--namespace", "default")).data.length, 1);
});

test("a comment tells whom it names, and says which names it did not find and how to say who is meant", async () => {
  const p = await shop("cli-talk-names");
  const [ana, one, two] = [await join(owner, p, "Ana", "translate", ["vi"]), await join(owner, p, "Sam", "view"), await join(owner, p, "Sam", "translate", ["ja"])];
  const [me, hers] = [shell(p, owner), shell(p, ana)];
  assert.equal(told(await me.text("comment", "title", "@Ana, is this right?")), "commented on title: <id>\n");

  const both = await me.run("comment", "title", "@Sam and @Nobody, look");
  const id = idIn(both.stdout);
  const lines = both.stderr.trimEnd().split("\n");
  assert.equal(lines[0], "note: 2 people are called Sam, so none of them was told. Say who, with their ID:");
  assert.deepEqual(lines.slice(1, 3).sort(), [`  ${one.id}  ${one.email}`, `  ${two.id}  ${two.email}`].sort());
  assert.deepEqual(lines.slice(3), [`  locodeck comment --edit ${id} "<the text>" --mention <id>`, "note: not found among the people of the project, so not told: @Nobody"]);
  assert.equal(both.status, 0);
  // as it says
  assert.equal(await me.text("comment", "--edit", id, "@Sam, look", "--mention", two.id), "changed your comment on title\n");
  assert.deepEqual((await threads(p))[0].comments[0].mentions.map((m) => m.user_id), [two.id]);
  const answer = await me.json("comment", "--reply", id, "@sam, @Sam", "--mention", `${one.id},${two.id}`);
  assert.deepEqual(answer.thread.comments[1].mentions.map((m) => m.user_id), [one.id, two.id]);

  // a member sees no addresses, and is told what the others may do instead
  const said = (await hers.run("comment", "title", `@Sam @${owner.email}`)).stderr;
  assert.ok(said.includes(`  ${one.id}  can view\n`) && said.includes(`  ${two.id}  can translate in ja\n`), said);
  assert.ok(said.endsWith(`so not told: @${owner.email}. Only the owner of a project can name others by their email\n`), said);
  assert.ok(!said.includes(one.email), said);
});

test("the login speaks where a key is saved for the project, and the key where there is none", async () => {
  const p = await shop("cli-talk-key");
  await join(owner, p, "Ana", "view");
  const keys = { [p.slug]: await p.key("read,write") };
  const stranger = await signUp("cli-talk-stranger");
  const by = async (me) => {
    const { id } = await me.json("comment", "title", "@Ana, look");
    const [first] = (await threads(p)).find((thread) => thread.id === id).comments;
    return [first.by.type, first.mentions.length];
  };
  assert.deepEqual(await by(shell(p, owner, { keys })), ["user", 1]);
  for (const token of [undefined, stranger.token]) assert.deepEqual(await by(shell(p, { token }, { keys })), ["api_key", 0]);

  const alone = shell(p, { token: undefined }, { keys });
  const said = await alone.run("comment", "title", "@Ana and @Nobody");
  assert.equal(said.stderr, "note: a project API key names nobody, so @Ana and @Nobody stayed text. Sign in with `locodeck login` to name people\n");
  await p.ok("PATCH", `/comments/${(await threads(p)).at(-1).id}`, { resolved: true });
  const shown = told(await alone.text("comments", "--all"));
  assert.ok(shown.endsWith("title, resolved by someone, <time>\n  someone, <time>: <id>\n    @someone, look\n4 threads, 3 open\n"), shown);
  assert.ok(shown.includes("  you, <time>: <id>\n    @Ana and @Nobody\n"), shown);
  assert.ok((await shell(p, owner).text("comments")).includes("\n  an API key, "));

  // one that was given for this run is the one to use, and one that only reads may be public
  const given = await shell(p, owner).run("comment", "title", "x", "--json", "--api-key", keys[p.slug]);
  assert.equal(JSON.parse(given.stdout).thread.comments[0].by.type, "api_key");
  const reader = shell(p, { token: undefined }, { keys: { [p.slug]: await p.key("read") } });
  for (const args of [["comments"], ["comment", "title", "x"], ["keys", "--comments"]]) assert.equal((await reader.fails(1, ...args)).code, "forbidden", args.join(" "));
});

test("keys, qa and bulk look at the strings with an open thread", async () => {
  const p = await shop("cli-talk-lists");
  const me = shell(p, owner);
  await p.ok("POST", "/comments", { key: "title", language: "vi", text: "x" });
  const { id } = await p.ok("POST", "/comments", { key: "pay", language: "ja", text: "x" });
  assert.deepEqual(names((await me.json("keys", "--comments")).data), ["pay", "title"]);
  const [head, , ...rows] = (await me.text("keys", "--comments")).trimEnd().split("\n").map((line) => line.split(/ +/));
  assert.deepEqual([head, rows], [["namespace", "key", "description", "comments"], [["default", "pay", "1"], ["default", "title", "1"]]]);
  assert.ok(!(await me.text("keys")).includes("comments"), "as it was without the filter");
  assert.deepEqual((await me.json("keys", "--comments", "--namespace", "web")).data, []);

  const checked = async (...args) => (await me.json("qa", "--fail-on", "never", ...args)).data.map((row) => `${row.key} ${row.language}`);
  assert.deepEqual(await checked("--lang", "ja"), ["pay ja", "title ja", "pay ja"]);
  assert.deepEqual(await checked("--comments", "--lang", "vi,ja"), ["pay ja"], "title has a text in vi, where it is asked about");
  // no finding is not no string
  assert.deepEqual(await me.run("qa", "--comments", "--lang", "vi", "--namespace", "web"), { status: 0, stdout: "no issues for vi\n", stderr: "" });

  const would = async (...args) => (await me.json("bulk", ...args, "--comments", "--dry-run")).matched;
  assert.deepEqual([await would("tag", "asked"), await would("tag", "asked", "--lang", "vi"), await would("clear", "--lang", "vi"), await would("fill", "--lang", "ja,vi")], [2, 1, 1, 1]);
  assert.ok((await me.text("bulk", "tag", "asked", "--comments")).startsWith("tagged 2 of 2 strings\n"));
  assert.equal((await p.ok("GET", "/tags")).data[0].keys, 2);
  assert.equal((await me.fails(2, "bulk", "tag", "x", "--comments", "--all")).message, "--all means every string of the project: leave out --comments");
  await p.ok("PATCH", `/comments/${id}`, { resolved: true });
  assert.deepEqual(names((await me.json("keys", "--comments")).data), ["title"]);
});

test("the inbox has what is new, all of it, and what is read leaves it", async () => {
  const p = await shop("cli-talk-inbox");
  const ana = await join(owner, p, "Ana", "review", ["vi", "ja"]);
  const [me, hers] = [shell(p, owner), shell(p, ana)];
  const { id: thread } = await p.ok("POST", "/comments", { key: "title", language: "vi", text: "Is it a heading?" });
  await p.ok("POST", "/comments", { thread, text: "Yes" }, ana.token);
  await p.ok("POST", "/comments", { key: "title", language: "vi", text: "@Ana, is\nthis right?" });
  await p.ok("POST", "/comments", { key: "pay", text: "What is it?" }, ana.token);

  const waits = `${p.slug}: 4 texts to translate, 3 in ja and 1 in vi: strings:<id>:translate\n${p.slug}: 2 texts to approve in vi: strings:<id>:review\n`;
  const hint = ". `locodeck inbox read <id>` marks one as read, and `locodeck inbox read --all` every one\n";
  assert.equal(told(await hers.text("inbox")), `${waits}cli-talk named you on title [vi] in ${p.slug}, <time>: <id>\n    @Ana, is\n    this right?\n3 unread${hint}`);
  const mine = told(await me.text("inbox"));
  assert.ok(mine.includes(`Ana began a thread on pay in ${p.slug}, <time>: <id>\n    What is it?\nAna answered on title [vi] in ${p.slug}, <time>: <id>\n    Yes\n`), mine);

  const { data, unread } = await hers.json("inbox");
  assert.deepEqual([data.map((line) => line.kind), unread], [["strings", "strings", "mention"], 3]);
  const read = await hers.run("inbox", "read", data[2].id, data[0].id, "gone");
  assert.deepEqual(read, { status: 0, stdout: "2 marked as read\n", stderr: "note: not among what you have not read: gone\n" });
  // the ID of a line is that of the comment, so it is the one to answer
  assert.equal(told(await hers.text("comment", "--reply", data[2].id, "It is")), "answered on title [vi]: <id>\n");
  assert.deepEqual((await hers.json("inbox")).data.map((line) => line.waiting), ["review"]);
  const all = told(await hers.text("inbox", "--all"));
  for (const part of ["3 in ja and 1 in vi, read: strings:<id>:translate\n", `named you on title [vi] in ${p.slug}, <time>, read: <id>\n`]) assert.ok(all.includes(part), all);
  assert.equal((await hers.fails(1, "inbox", "read", data[2].id)).code, "not_found");
  assert.deepEqual(await hers.json("inbox", "read", "--all"), { read: 1, missing: [] });
  assert.equal(await hers.text("inbox"), "nothing new\n");
  assert.ok((await hers.text("inbox", "--all")).endsWith("\n0 unread\n"));

  // more than a page of them
  for (let i = 0; i < 101; i++) await p.ok("POST", "/comments", { key: "pay", language: "ja", text: `@Ana ${i}` });
  assert.equal((await hers.json("inbox")).data.length, 101);
  assert.equal(await hers.text("inbox", "read", "--all"), "101 marked as read\n");
});

test("all as read is what the inbox showed last, and what came after that stays unread", async () => {
  const p = await shop("cli-talk-since");
  const ana = await join(owner, p, "Ana", "view");
  const me = shell(p, ana);
  const say = (text) => p.ok("POST", "/comments", { key: "pay", text });
  await say("@Ana one");
  // nobody looked yet on this machine, so it is what there is
  assert.deepEqual(await me.run("inbox", "read", "--all"), { status: 0, stdout: "1 marked as read\n", stderr: "" });

  await say("@Ana two");
  assert.ok((await me.text("inbox")).endsWith("1 unread. `locodeck inbox read <id>` marks one as read, and `locodeck inbox read --all` every one\n"));
  await say("@Ana three");
  assert.deepEqual(await me.run("inbox", "read", "--all"), {
    status: 0,
    stdout: "1 marked as read\n",
    stderr: "note: 1 came after you last looked, and stayed unread. `locodeck inbox` shows what is new\n",
  });
  assert.deepEqual(await me.json("inbox", "read", "--all"), { read: 0, missing: [], newer: 1 });
  assert.deepEqual((await me.json("inbox")).data.map((line) => line.text), ["@Ana three"]);
  assert.deepEqual(await me.json("inbox", "read", "--all"), { read: 1, missing: [] });
  // an inbox with nothing in it was looked at too
  assert.equal(await me.text("inbox"), "nothing new\n");
  await say("@Ana four");
  assert.deepEqual(await me.json("inbox", "read", "--all"), { read: 0, missing: [], newer: 1 });
  // what is kept says neither who looked nor with what
  const kept = readFileSync(`${me.cwd}/.locodeck/inbox.json`, "utf8");
  assert.match(kept, /^\{\s+"[0-9a-f]{16}": "\d{4}-[^"]+Z"\s+\}\s$/);
});

test("an invite is in the inbox, with where to answer it", async () => {
  const p = await shop("cli-talk-invite");
  const guest = await signUp("cli-talk-guest");
  await shell(p, owner).text("invite", guest.email, "--can", "view");
  const [line, where] = told(await shell(p, guest).text("inbox")).split("\n");
  assert.deepEqual([line, where], [`cli-talk invited you to ${p.slug}, <time>: invite:<id>`, `    answer in the browser: ${BASE}/#/invites`]);
});

test("the inbox is a person's: a project key ends with what to do instead", async () => {
  const p = await shop("cli-talk-nobody");
  const key = await p.key("read,write");
  const me = shell(p, owner, { keys: { [p.slug]: key } });
  assert.equal((await me.json("inbox")).data.filter((line) => line.project.slug === p.slug).length, 2, "the login, not the saved key");
  const given = await me.fails(1, "inbox", "--api-key", key);
  assert.equal(given.code, "forbidden");
  assert.match(given.message, /^the inbox is a person's, and a project API key has none: leave out --api-key, and sign in/);
  const none = await shell(p, { token: undefined }, { keys: { [p.slug]: key } }).fails(1, "inbox");
  assert.deepEqual(none, { code: "unauthorized", message: "not authenticated: run `locodeck login` or pass --token with a personal access token" });
});

test("what is unclear is refused before the instance is asked", async () => {
  const nowhere = shell({ slug: "none" }, { token: "a-token" }, { base: "http://127.0.0.1:9" });
  for (const [args, message] of [
    [["comments", "a", "b"], /^usage: locodeck comments/],
    [["comments", ""], /^usage: locodeck comments/],
    [["comments", "--lang", "vi,ja"], /^comments takes one language$/],
    [["comments", "--lang", ""], /^--lang needs a value$/],
    [["comments", "--open"], /^comments has no --open/],
    [["comments", "--all=no"], /^--all takes no value$/],
    [["comment"], /^usage: locodeck comment /],
    [["comment", "title"], /^usage: locodeck comment /],
    [["comment", "title", "Too", "long"], /Put quotes around the text$/],
    [["comment", "title", " "], /^which text\? It is empty$/],
    [["comment", "title", "x", "--lang", "vi,ja"], /^a comment is about one language/],
    [["comment", "--reply", "id"], /^usage: locodeck comment /],
    [["comment", "--resolve"], /^--resolve needs a value$/],
    [["comment", "--resolve", ""], /^--resolve needs a value$/],
    [["comment", "--resolve", "id", "text"], /^usage: locodeck comment /],
    [["comment", "--resolve", "one", "--resolve", "two"], /^--resolve comes twice/],
    [["comment", "--resolve", "one", "--delete", "one"], /^--resolve and --delete do not go together$/],
    [["comment", "--resolve", "one", "--mention", "me"], /^--mention goes with a text/],
    [["comment", "--reply", "one", "x", "--lang", "vi"], /^--lang goes with a new comment/],
    [["comment", "title", "x", "--file", "y"], /^comment has no --file/],
    [["keys", "--comments=no"], /^--comments takes no value$/],
    [["inbox", "all"], /^usage: locodeck inbox/],
    [["inbox", "read"], /^usage: locodeck inbox/],
    [["inbox", "read", "id", "--all"], /^usage: locodeck inbox/],
    [["inbox", "read", ""], /^usage: locodeck inbox/],
    [["inbox", "--project", "one"], /^inbox has no --project/],
  ]) {
    assert.match((await nowhere.fails(2, ...args)).message, message, args.join(" "));
  }
});

test("what other people wrote does not steer the terminal", async () => {
  const bad = "a\u001b[2J\u009b1m\u0007b\r\nc";
  const by = { type: "user", name: bad };
  const at = "2026-12-24T10:00:00.000Z";
  const thread = { id: "t", namespace: bad, key: bad, language: "vi", resolved_at: at, resolved_by: by, comments: [{ id: "t", by, yours: false, text: bad, mentions: [], created_at: at, edited_at: null }] };
  const line = { id: "t", kind: "mention", project: { slug: "x", name: bad }, namespace: bad, key: bad, language: "vi", thread: "t", by, text: bad, created_at: at, read_at: null };
  const answers = {
    "/v1/health": { ok: true, version: "0.10.0" },
    "/v1/projects/x/comments": { data: [thread], next_cursor: null },
    "/v1/notifications": { data: [line], unread: 1, next_cursor: null },
  };
  const played = await serve((req, res) => {
    const answer = req.method === "POST" ? { id: "t", thread, not_found: [`@${bad}`] } : answers[req.url.split("?")[0]];
    res.writeHead(answer ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(answer ?? { error: { code: "not_found", message: "no" } }));
  });
  try {
    const me = shell({ slug: "x" }, { token: "a-token" }, { base: played.base });
    for (const args of [["comments", "--all"], ["comment", "a", "b"], ["inbox"]]) {
      const { status, stdout, stderr } = await me.run(...args);
      assert.equal(status, 0, stderr);
      const codes = (stdout + stderr).match(/\p{Cc}/gu).filter((code) => code !== "\n");
      assert.deepEqual([codes, stdout.includes("a[2J1mb")], [[], true], JSON.stringify(stdout + stderr));
    }
    assert.ok((await me.run("comments")).stdout.includes("\n    a[2J1mb\n    c\n"), "lines stay lines");
  } finally {
    played.close();
  }
});

test("an instance from before comments is told apart, and nothing is sent to it", async () => {
  const asked = [];
  const older = await serve((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/v1/health" ? { ok: true, version: "0.9.0" } : { data: [] }));
  });
  try {
    const me = shell({ slug: "elsewhere" }, { token: "a-token" }, { base: older.base });
    for (const args of [
      ["comments"],
      ["comment", "title", "x"],
      ["comment", "--reply", "id", "x"],
      ["comment", "--resolve", "id"],
      ["inbox"],
      ["inbox", "read", "--all"],
      ["keys", "--comments"],
      ["qa", "--lang", "vi", "--comments"],
      ["bulk", "tag", "x", "--comments"],
    ]) {
      const error = await me.fails(1, ...args);
      assert.equal(error.code, "instance_outdated", args.join(" "));
      assert.match(error.message, /needs locodeck 0\.10\.0 or newer, and .* runs 0\.9\.0/);
    }
    assert.deepEqual([...new Set(asked)], ["GET /v1/health"]);
  } finally {
    older.close();
  }
});
