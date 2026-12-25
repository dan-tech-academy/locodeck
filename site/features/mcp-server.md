---
title: MCP server for localization and app translation
description: Connect Claude, ChatGPT, Cursor or VS Code to your app strings. The agent finds what is missing, translates it, checks placeholders and saves.
heading: Ask your agent for Japanese.
label: MCP server
summary: Claude or ChatGPT writes the strings.
updated: 2026-12-25
next: /docs/mcp, /docs/agent-setup, /blog/mcp-for-localization
art: agent
---

locodeck is an MCP server for localization. Connect Claude, ChatGPT, Cursor or another agent to `https://locodeck.app/mcp`, and it can read your app strings, translate them and save the result.

## Connect it

In Claude Code, one command, then `/mcp` to sign in:

```bash
claude mcp add --transport http locodeck https://locodeck.app/mcp
```

Claude and ChatGPT on the web take the same address as a custom connector. You sign in on locodeck and allow the app, so there is no key to paste.

## Then ask

| You say | The agent uses |
|---|---|
| Which Japanese strings are missing? | `list_translations` |
| We say 停留所 for a stop. Remember that. | `update_glossary` |
| Translate what is missing. | `get_glossary`, `set_translations` |
| Did you lose a placeholder? | `run_qa` |
| How did we translate this before? | `search_memory` |
| Approve the ones I just read. | `review_translation` |

There are 37 tools. One `set_translations` call writes up to 500 texts, all of them or none.

## Why let an agent translate

- You bring the model: a frontier one from Anthropic, OpenAI or Google, in the agent you already use.
- It can open your code and see which screen a string is on. The built-in [AI translation](/features/ai-translation) sees the screenshots you added and what you wrote about a text, but not your code.
- It can read [your glossary](/docs/glossary) and the translations you have.
- It writes plural messages with every form a language needs.
- Its own translations spend no AI credits. Those are for the built-in translation, and for having AI read texts for spelling.

You still need a reader. An agent makes mistakes too, and its texts wait for [review](/features/review) like any other.

## What it can touch

- An app you sign in to reaches the projects you can reach. A project API key opens one project, with the scopes you picked: `read`, `write` or `translate`.
- Deleting a key needs an explicit confirmation in the call, and there is no tool that deletes a project.
- History shows the app's name next to every text it changed.
- Connect, in the dashboard, lists connected apps. Disconnecting one ends its access at once.

## Questions

### Which AI apps work with it?

Any client that speaks MCP over HTTP, such as Claude Code, Codex, Cursor and VS Code. Apps that only start local servers can run `locodeck mcp`.

### Is the MCP server free?

It is part of every plan. Free stores 20,000 words, and what an agent writes counts toward them.

### Can I use it with a self-hosted locodeck?

Yes. Every instance has its own server at `/mcp`, with sign-in included.

### Can the agent push my files too?

Yes. It can import a file through MCP, or run [the CLI](/features/cli) in your repository, which suits larger files better.
