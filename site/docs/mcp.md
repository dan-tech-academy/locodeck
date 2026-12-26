---
title: MCP server for translations: Claude, ChatGPT, Cursor
description: Give an AI agent the address https://locodeck.app/mcp and it reads, writes, translates and checks your strings. Set-up for each app and all 37 tools.
heading: One address for every agent.
label: MCP server
summary: Connect Claude, ChatGPT, Cursor and VS Code.
updated: 2026-12-24
next: /features/mcp-server, /docs/agent-setup, /blog/mcp-for-localization
---

Add `https://locodeck.app/mcp` to your AI app as a remote MCP server and sign in when it asks. The agent can then list, write, translate, review and check the strings of your projects with 37 tools, under the same rules as the REST API.

## Connect your app

You give the app one address and approve it on locodeck's consent page. There is no client ID or secret to copy: the app registers itself.

### Claude on the web and desktop

1. Open Settings, Connectors, Add custom connector.
2. Paste `https://locodeck.app/mcp`.
3. Sign in and press Allow.

### Claude Code

```bash
claude mcp add --transport http locodeck https://locodeck.app/mcp
```

Then type `/mcp` in Claude Code to sign in.

### ChatGPT

1. Open Settings, Apps and Connectors, and turn on Developer mode.
2. Create a connector with the address `https://locodeck.app/mcp`.
3. Choose OAuth and sign in.

### Cursor

Put this in `~/.cursor/mcp.json`, then press Connect in Cursor:

```json
{
  "mcpServers": {
    "locodeck": { "url": "https://locodeck.app/mcp" }
  }
}
```

### VS Code

Put this in `.vscode/mcp.json`, then start the server from the editor:

```json
{
  "servers": {
    "locodeck": { "type": "http", "url": "https://locodeck.app/mcp" }
  }
}
```

### Codex

```bash
codex mcp add locodeck --url https://locodeck.app/mcp
```

Codex then asks you to sign in.

## With a token instead

An app that can send a header needs no sign-in page. Use a project API key (`ldk_prj_...`), which reaches one project and does only what its scopes allow, or a personal token (`ldk_pat_...`) from Connect, Tokens, which has full access to your account.

```bash
claude mcp add --transport http locodeck https://locodeck.app/mcp \
  --header "Authorization: Bearer ldk_prj_..."
```

With a project key, the agent does not have to name the project.

## Local agents

Some apps only start MCP servers as a command on your machine. [The CLI](/docs/cli#install-the-cli) is such a server: `locodeck mcp` passes everything on to the instance.

```json
{
  "mcpServers": {
    "locodeck": {
      "command": "locodeck",
      "args": ["mcp"],
      "env": { "LOCODECK_API_KEY": "ldk_prj_..." }
    }
  }
}
```

It uses `LOCODECK_API_KEY`, the key saved for `--project`, or your saved login. With a saved key, the configuration holds no secret:

```bash
claude mcp add locodeck -- locodeck mcp --project my-app --base-url https://locodeck.app
```

`--base-url` keeps the server on the instance the key belongs to. If the agent does not find the command, use its full path, such as `~/.local/bin/locodeck`.

## The tools

| Tool | Scope | What it does |
|---|---|---|
| `list_projects` | read | Lists the projects you can reach |
| `get_project` | read | Shows a project, what it says about its app, its languages and how far each one is |
| `get_glossary` | read | Shows the words that are translated one way everywhere, or never |
| `list_translations` | read | Lists keys with the base text and up to 10 languages side by side, filtered by missing, state, tag, open comments, key name or namespace |
| `run_qa` | read | Runs [the checks](/docs/review-and-qa#qa-checks) on one language. With `spelling: true` AI reads the texts first, which takes the `translate` scope. |
| `search_memory` | read | Finds what was translated before for a text or one like it |
| `export_translations` | read | Gives a file in any of the [file formats](/docs/file-formats), or your own file with the new translations in it. An Excel workbook comes as base64. |
| `get_translation_history` | read | Shows who changed a translation, when, and the old and new text |
| `list_tags` | read | Lists the tags and how many keys have each |
| `list_trash` | read | Lists deleted keys, who deleted them and until when they stay |
| `list_members` | read | Lists the people of a project and what each can do there |
| `list_comments` | read | Lists what people asked and answered about the strings: open threads, or closed ones too with `state` |
| `list_notifications` | read | Lists what is new for you: comments, texts that wait and invites |
| `list_deliveries` | write | Lists the [public addresses](/docs/delivery) where apps get strings, or shows one with its versions |
| `create_project` | write | Makes a project. Its ID comes from the name, unless you give one. |
| `update_project` | write | Renames a project, says what the app is, sets what the memory does and how much each check matters, or turns automatic translation on or off |
| `update_glossary` | write | Adds, changes and deletes up to 100 glossary terms at once, all of them or none |
| `add_language` | write | Adds a language |
| `update_language` | write | Says what a translator into a language has to know, or how much each check matters there |
| `set_translations` | write | Writes up to 500 translations at once and creates the keys that are missing |
| `create_keys` | write | Creates up to 20 keys with a description, tags, a limit of characters and their texts |
| `update_key` | write | Renames a key, moves it to another namespace, tags it, limits its length or describes it for translators and for AI translation |
| `delete_key` | write | Moves a key with all its translations to the trash. It needs `confirm: true`. |
| `bulk_update` | write | Does [one action on many keys](/docs/bulk-actions#change-many-strings): approves, copies, clears, fills, fixes, tags, moves or deletes them, or only counts with `dry_run` |
| `undo_operation` | write or translate | Takes back such an action, a deletion or an AI run within 24 hours. Without an ID, it lists what can be taken back. |
| `restore_keys` | write | Brings keys back from the trash |
| `review_translation` | write | Approves a translation or sends it back |
| `ignore_finding` | write | Puts a finding that is no mistake out of sight, or brings it back |
| `add_comment` | write | [Asks about a string](/docs/comments), or answers in a thread. Whoever it names hears of it. |
| `resolve_comment` | write | Closes a thread, or opens it again |
| `create_delivery` | write | Puts strings at a public address of their own, where an app gets them without a key |
| `publish_delivery` | write | Publishes what the project has now |
| `bring_back_version` | write | Shows an older version at the address again, until `publish_delivery` |
| `import_translations` | write | Reads a file in any format that locodeck reads, and tells the format from its name. With `dry_run` it only says what would change. |
| `set_member_access` | write | Changes what someone can do in a project of yours |
| `invite_member` | write | Makes a link that invites someone to a project of yours |
| `machine_translate` | translate | Fills a language from the memory and with AI, up to 100 keys a call |

`create_project`, `update_project`, `list_members` and `list_notifications` work for a signed-in app and a personal token, not for a project key. `set_member_access` and `invite_member` take a personal token: a signed-in app cannot give anyone rights, and gets the reason as the answer. When someone works in some languages only, `set_member_access` wants `languages` or `all_languages: true`. Turning on automatic translation also needs the `translate` scope. `set_translations` takes up to 10 pairs of language and namespace in one call, and writes all of it or nothing.

`bulk_update` goes over up to 1,000 keys a call, or fills about 100 texts with AI, which also takes the `translate` scope. When more are left, the answer says how to go on, and all the calls together are one action for `undo_operation`. To delete, and to clear, move or copy over what a filter finds, it takes `confirm: true`. Without that, nothing changes and the agent gets the number of keys to tell you. An agent that names the keys can change up to 5,000 texts a call, which is keys times languages.

`list_trash`, `list_comments` and `search_memory` are not there for a project key that can only read, and `add_comment` and `resolve_comment` take a key that can read and write. So do `list_deliveries`, `create_delivery`, `publish_delivery` and `bring_back_version`, since whoever has the address of a delivery can read its texts. A connected app needs both scopes for them too.

`run_qa` with `spelling: true` spends [credits](/docs/plans-and-limits#ai-credits). Its first call reads nothing and says how many texts there are and what they cost, and it goes on with `confirm: true`. A call reads up to 20 texts.

An agent that does not know what a string means can ask instead of guessing: `add_comment` with `@` and a name puts the question to that person, and `list_comments` has the answer later. The comment stands under the name of the app, or under yours with a personal token. `list_translations`, `run_qa` and the filter of `bulk_update` take `comments: "open"` for the strings that somebody asked about.

`create_delivery`, `publish_delivery` and `bring_back_version` take the right to manage the project. What an agent publishes there is public. No tool deletes a delivery or gives it another address, as apps would lose their strings: do that in the dashboard or with [the CLI](/docs/cli#deliveries).

No tool imports, exports or deletes the entries of the memory that came from files. Do that under Memory in the dashboard or with [the CLI](/docs/translation-memory#bring-a-tmx-file).

`machine_translate` reads [what the project knows](/docs/ai-translation#what-ai-reads) about each text. An agent that knows your code can write much of that: ask it to describe the app and the keys, add your product's name to the glossary, and then translate.

## What an app may do

An app asks for `read`, `write` or `translate`, the same scopes that API keys have, and sees only the tools those allow.

- In a project of someone else, an app can do what your [right](/docs/teams#what-members-can-do) there allows, and no more.
- Your history shows an app's changes under the app's name, apart from yours.
- Connect in the dashboard lists every app under Signed in. Disconnect one there and it is out on every device at once.
- What an app writes counts against your [plan and limits](/docs/plans-and-limits), like everything you write.

## For people who build clients

- Transport is Streamable HTTP with POST and no session. Protocol versions are 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05, all at the same address.
- With 2026-07-28 there is no `initialize`. Send `MCP-Protocol-Version`, `Mcp-Method` and, for a tool, `Mcp-Name` with each request, and the version and your client's capabilities in `_meta`. With the earlier versions, start with `initialize`.
- To find out which versions the server speaks, call `server/discover`. A version it does not speak gets error -32022 with the list.
- `locodeck mcp` takes clients of both kinds.
- Sign-in is OAuth 2.1 with PKCE. A client registers itself with dynamic client registration, or uses a client ID metadata document.
- Discovery starts at `https://locodeck.app/.well-known/oauth-protected-resource/mcp`.
- Access tokens last one hour and work only on `/mcp`, not on the REST API. Refresh tokens last 30 days and change at every use. Using an old one again ends that one sign-in, not the same app on your other devices.
- A malformed authorization request is shown on locodeck's own page and is never sent back to the app before you decide.
