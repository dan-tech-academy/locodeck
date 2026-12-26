---
title: Let Claude Code or Cursor set up your translations
description: Copy one prompt into Claude Code, Cursor or Codex. The agent installs the CLI, asks you for access, finds your locale files and pushes them. No key to paste.
heading: One prompt, and your repository is in.
label: Agent setup
summary: One prompt sets up an existing repository.
updated: 2026-12-26
next: /docs/mcp, /docs/github-actions, /blog/translate-flutter-app-claude-code
---

Copy the setup prompt from your project and paste it into Claude Code, Cursor, Codex or another coding agent, inside your repository. The agent installs the CLI, asks you to approve it in your browser, and pushes the translations the repository already has.

## Give the prompt to your agent

1. Make a project on [locodeck.app](https://locodeck.app). In a project without strings, press Ask your agent. In any other project, open Connect, AI agent, and press Copy setup prompt.
2. Paste it into your agent, opened in the repository of your app.
3. The agent shows you a link and a code of 8 letters. Open the link and check that the page shows the same code. If it does, press Same, let it in.
4. Wait. The project's page listens for the first strings for 30 minutes and shows them when they arrive.

> Approve only when both codes are the same. Another code means that the request came from somewhere else.

## What the agent does

1. Installs [the CLI](/docs/cli#install-the-cli).
2. Runs `locodeck login --project my-app` and waits for your answer.
3. Adds [the MCP server](/docs/mcp#local-agents) as a local command, `locodeck mcp`.
4. Looks for the translation files your app has.
5. Links the folder with `locodeck init`, in the format it found.
6. Adds the languages with `locodeck languages add`.
7. Sends the files with `locodeck push`.
8. Shows you the result of `locodeck stats`.

The prompt tells it to leave your files as they are and not to commit. A file in none of the [nineteen formats](/docs/file-formats), such as a TypeScript one, goes in as JSON that the agent makes from it.

## What it can reach

- The prompt holds no key, so you can paste it anywhere.
- Your approval gives the agent's machine an API key for this project only. It can read and write. It cannot run AI translation, and it cannot see your other projects.
- The key is saved in `~/.locodeck/config.json` on that machine, not in the repository, and is never printed.
- You can revoke it in the project's settings, under API keys.

The commands name the instance they belong to, so a project with the same ID on another instance is never touched.

## Work on after the setup

Once the repository is linked, an agent or a script needs three commands:

```bash
export LOCODECK_API_KEY=ldk_prj_... LOCODECK_PROJECT=my-app
locodeck pull                  # write what the project has
locodeck translate --lang vi   # fill what is missing with AI
locodeck push                  # send local edits
```

`translate` needs a login, a personal token or a key with the `translate` scope. You make such a key in the project's settings.

These habits keep an agent out of trouble:

- Add `--json` to every command except `mcp`. Results and errors then come as JSON on stdout, and the [exit code](/docs/cli#output-and-exit-codes) says what went wrong.
- Push as often as you like. A push that changes nothing says `unchanged`, and the counters tell what changed.
- Name a string by its key, namespace and language. No internal ID is needed.
- Give an agent a key with only the scopes it needs: `read`, `write`, `translate`.
- Generate a client from the [OpenAPI document](/v1/openapi.json) when an agent writes code against the API.
