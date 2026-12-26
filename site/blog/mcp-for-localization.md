---
title: What an MCP server does for localization
description: An MCP server lets an AI agent read, write and check your app's strings. Why context beats bare machine translation, what a server should offer, and security.
heading: Give the translator your source code.
label: MCP for localization
summary: Why an agent with context translates better.
published: 2026-12-23
updated: 2026-12-25
next: /docs/mcp, /features/mcp-server, /blog/translate-flutter-app-claude-code
---

An MCP server gives an AI agent tools to read your strings, write translations and check them, so you can ask for a language in plain words and the work ends up in your project. The gain is context: a coding agent sees the code around a string, and a translation service sees only the string.

## MCP in short

The [Model Context Protocol](https://modelcontextprotocol.io/docs/getting-started/intro) is an open standard that connects AI apps to other systems. A server offers [tools](https://modelcontextprotocol.io/specification/latest/server/tools): functions with a name, a description and a schema for what goes in. The AI app shows that list to the model, the model picks one, and the app calls it. A server can be a web address or a program on your machine.

So any AI app that speaks MCP can use any server, and nobody writes a plugin for each pair.

## Why context beats a bare call

Take the text `Open`. In German it is "Öffnen" on a button and "Geöffnet" on the page of a shop. A machine translation call gets four letters and has to guess.

| What it knows | Bare machine translation | Agent with your code and an MCP server |
|---|---|---|
| The text | yes | yes |
| The key, such as `shop.status_open` | no | yes |
| A description for translators | no | yes, if there is one |
| Where the code uses it | no | yes, it can search |
| How you translated the same word before | no | yes, it can look it up |
| That `few` is missing or a placeholder got lost | no | yes, if it runs a check |

locodeck has something in between, and an agent can use either. Its `machine_translate` tool sends the text to a language model with the key, the description, its screenshots, the strings near it, similar translations that you approved, what the project says about the app, and the words of the glossary. It does not see the code. With `set_translations`, the agent writes the text itself, after it has read whatever it wanted.

The first is the right choice for a draft of many plain sentences. It is quick and cheap, and somebody reads the result anyway.

## What a localization server should offer

| It should | Because | In locodeck |
|---|---|---|
| Read a part, not everything | 5,000 strings do not fit in a conversation | `list_translations`, 50 a page, by language, namespace or only what is missing |
| Show context | The agent cannot see your screen | The description comes with each key, and `update_key` writes one |
| Know your own words | A product name must not be translated | `get_glossary` and `update_glossary` |
| Write many at once | One call for each string is slow and stops halfway | `set_translations`, up to 500 texts, all or none |
| Refuse broken texts, and say why | The agent can then fix them itself | An error that names the item and the reason |
| Check a whole language | Placeholders get lost in long lists | `run_qa` |
| Show who changed what | You will want to undo something | `get_translation_history`, old and new text |
| Have limits, and explain them | An agent in a loop does not get tired | 100 units in 10 seconds, where a read costs 1 and a write 2 |

The row about broken texts matters most. An agent sent this Polish text for the key `stopsLeft`:

```text
{count, plural, one {Został # przystanek} few {Zostały # przystanki}}
```

The answer was an error the model can act on, and nothing was saved:

```text
items[0]: Plural block for 'count' must include an 'other' case (validation)
```

A good error message is the prompt for the next try. When you look at a server, send it something wrong and read what comes back.

## What an agent may do

An agent that can write can also write nonsense, 500 texts at a time. Four things keep that small.

### Give it the smallest access

A localization server should separate reading, writing and spending money. In locodeck these are the scopes `read`, `write` and `translate`. An agent sees only the tools its access allows: with a key that reads, none that writes, and all of them when you sign in with your account and allow everything. A project key reaches that one project.

### Keep a person in the loop

The specification [says](https://modelcontextprotocol.io/specification/latest/server/tools) that there should always be a person who can refuse a call. Your AI app does that, so set it up there. In [Claude Code](https://code.claude.com/docs/en/permissions), this in `.claude/settings.json` takes deleting away, whatever the server allows:

```json
{
  "permissions": {
    "deny": ["mcp__locodeck__delete_key"]
  }
}
```

New translations from an agent arrive as `translated`, not as `reviewed`, so someone can still read them before you ship.

### Treat strings as data

A description or a translation can hold a sentence that reads like an instruction, and other people write into your project. Do not let one agent read strings from strangers and hold your deploy keys at the same time.

### Know how to take it back

Look for the switch before you need it. In locodeck, Connect lists the apps you let in, and disconnecting one ends its access on all devices. API keys are revoked in the project's settings.

## Try it

For Claude Code, with a project on locodeck:

```bash
claude mcp add --transport http locodeck https://locodeck.app/mcp
```

Type `/mcp` to sign in, then ask, inside the repository of your app:

```text
List what is missing in German in my-app. For each key, find where the code
uses it. Write the translations, run the QA checks and show me the ones you
were not sure about.
```

The last sentence is the useful one. It gives you ten strings to read, not three hundred. [The docs](/docs/mcp) have the steps for Claude, ChatGPT, Cursor and VS Code.

## Other servers

locodeck's server has 37 tools and comes with every plan, the free one too. These have one as well, and [the comparison](/compare) shows what the first three cost:

- [Tolgee](https://docs.tolgee.io/platform/integrations/mcp_server/about) has a server in its cloud and in every instance you host yourself. It covers keys, translations, languages, tags, namespaces and branches.
- [Crowdin](https://support.crowdin.com/developer/crowdin-mcp-server/) hosts one that a header can make read-only.
- [Lokalise](https://docs.lokalise.com/en/articles/13547066-setting-up-and-using-the-lokalise-mcp-server) has two, one for managing projects and one for developers.
- [Phrase](https://developers.phrase.com/en/mcp-server) asks at sign-in whether the agent may view, create, or also change and delete.

## When you need none

If your strings are files in one repository and you are the only one who touches them, a coding agent edits the files directly, and Git shows what changed. A server helps once translators, a second app or a chat outside the repository need the same strings.
