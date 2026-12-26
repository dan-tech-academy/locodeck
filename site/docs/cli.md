---
title: Translation CLI: push and pull locale files
description: Install one command, link a folder, then push and pull JSON, YAML, PO, Excel and app files. It prints JSON on request and runs the same in CI.
heading: Push. Pull. Done.
label: CLI
summary: Every command, flag and exit code.
updated: 2026-12-24
next: /docs/github-actions, /docs/mobile-files, /docs/agent-setup
---

The `locodeck` command moves translation files between a folder and a project. It is one file without dependencies, needs Node.js 18 or newer, and works the same on your machine, in CI and for an AI agent.

## Install the CLI

On macOS, Linux and WSL, this puts it at `~/.local/bin/locodeck`:

```bash
curl -fsSL https://locodeck.app/install.sh | sh
```

Set `LOCODECK_INSTALL_DIR` for another folder. On Windows, in PowerShell, this puts it in `~\.locodeck\bin` and adds that folder to your PATH:

```powershell
irm https://locodeck.app/install.ps1 | iex
```

Or take the one file and run it with Node:

```bash
curl -fsSLo locodeck.mjs https://locodeck.app/cli/locodeck.mjs
node locodeck.mjs help
```

A copy talks to the instance it was downloaded from. In a checkout of the locodeck repository, `node cli/bin/locodeck.mjs` runs the same program.

## First sync

```bash
# get a key for one project: the first command prints a link and a code,
# the second one waits until you approve in the browser
locodeck login --project my-app
locodeck login --project my-app --wait

# link this folder to the project
locodeck init --project my-app

# add the languages, then send the files in locales/
locodeck languages add vi ja
locodeck push

# write every language back to locales/<lang>.json
locodeck pull
```

## Log in

Pick one of these. What is saved goes to `~/.locodeck/config.json`, which only your user can read.

### For one project, in the browser

`locodeck login --project my-app` prints a link to `https://locodeck.app/device` and a code of 8 letters, such as `BCDF-GHJK`. Open the link, log in if needed, check that the page shows the same code and press Same, let it in. The owner of the project can approve, and so can members with the right to edit it.

`locodeck login --project my-app --wait` then saves a new API key for that project. The key can read and write, is named after the machine, and is never printed.

- A request lasts 15 minutes. Running either command again goes on with it.
- When someone denies it, the command exits with `access_denied`. When it ran out, with `expired`.
- When this machine already has a key for the project that can read and write, nobody is asked. A key with fewer rights is replaced.
- An approved key cannot run AI translation. `locodeck translate` uses your login for that when you have one on the same instance. If the saved key can translate but cannot both read and write, the command stops with `replace_required`. Add `--replace` to replace it anyway, or make a key with all three scopes in the project's settings and save it as shown below.

You can revoke the key in the project's settings, under API keys.

### With an API key

Make a key in the project's settings, under API keys, and save it for that project:

```bash
locodeck login --api-key ldk_prj_... --project my-app
```

To save nothing, pass it for one run or one job. This is the way for CI:

```bash
export LOCODECK_API_KEY=ldk_prj_...
export LOCODECK_PROJECT=my-app
locodeck pull
```

### With your account

```bash
# 6 digits come by email
locodeck login --email you@example.com
locodeck login --code 123456

# or with your password
locodeck login --email you@example.com --password '...'

# or with a personal token from Connect, Tokens
locodeck login --token ldk_pat_...
```

If an account was made without proof of its address, the first code stops with `confirm_access` and lists the other ways into the account. Run it again with `--other-access keep` if they are yours, or with `--other-access end` to end them all. See [codes by email](/docs/teams#a-code-by-email).

### Log out

`locodeck logout` revokes the login and forgets the saved project keys. If the instance does not confirm the revoke, the login is still removed from this machine and you get a warning (`revoked: false` and `warning` with `--json`). Revoke it in the dashboard then, under Connect, Tokens.

## Link a folder

`locodeck init --project my-app` writes `.locodeck.json`, so later commands in that folder need no `--project`. The file holds no secret: commit it.

| Flag | What it sets | Without it |
|---|---|---|
| `--format` | The format of the files, one of those in [file formats](/docs/file-formats) | `json` |
| `--dir` | The folder of the files | The [usual folder](#where-the-files-are) of the format |
| `--namespace` | The namespace the files belong to | `default` |
| `--base-url` | The instance | the one your login or key belongs to |

### Where the files are

| `--format` | Files | Folder, unless `--dir` names another |
|---|---|---|
| `json`, `flat-json`, `po`, `xliff` | `vi.json`, `vi.po` or `vi.xlf` | `locales` |
| `yaml`, `flat-yaml` | `vi.yaml`, or `.yml` where your files end so | `locales` |
| `csv`, `xlsx` | `translations.csv` or `translations.xlsx` with every language. Where there is a `vi.csv`, CSV has a file for each. | `locales` |
| `i18next` | `vi/common.json`, where `common` is the namespace. Where there is a `vi.json`, one file for each language. | `public/locales` or `locales` |
| `rails-yaml` | `vi.yml` | `config/locales` |
| `properties` | `messages.properties` is the base language, `messages_vi.properties` another | `src/main/resources` |
| `resx` | `Strings.resx` is the base language, `Strings.vi.resx` another | `Resources` |
| `compose-xml` | `values/strings.xml` is the base language, `values-vi/strings.xml` another | `composeApp/src/commonMain/composeResources` |
| `ios-stringsdict` | `vi.lproj/Localizable.stringsdict` | the current one |
| `apple-xliff` | `vi.xcloc/Localized Contents/vi.xliff` or `vi.xliff` | the current one |

[Mobile files](/docs/mobile-files) has the places of `android-xml`, `ios-strings`, `xcstrings` and `arb`.

## Push

`locodeck push` sends every file in the folder, and with `--lang en` the one of that language alone. Pushing the same files again changes nothing and reports them as `unchanged`. If a file is in a language the project lacks, the push stops before anything is written. A name that only looks like a language, such as `got-it.json`, is left alone with a note.

```bash
# every file of the linked folder
locodeck push

# one file, in a namespace of its own
locodeck push --file public/locales/en/common.json --lang en --namespace common

# another format than the linked one: the file tells, or --format
locodeck push --file po/vi.po --lang vi
locodeck push --file web/en.json --lang en --format i18next

# write only what the project lacks
locodeck push --missing

# delete keys the base language's file no longer has: look first, then do it
locodeck push --prune --dry-run
locodeck push --prune
```

A plain push overwrites every text that differs from the files. These switches change that:

- `--missing` writes only texts that are missing or empty in the project, in the base language too. A translation someone saves while the push runs is kept as well.
- `--prune` moves the keys that the base language's file does not have to [the trash](/docs/bulk-actions#the-trash). It looks at one namespace, needs that file to be part of the push, and runs once all files are in. Keys that only another language's file has are not created. A PO key of an [earlier version](/formats/po#the-same-msgid-twice) stays.
- `--dry-run` prints what the same command would do, with the name of every key it would delete, and changes nothing.

When more than half of the keys would go, `--prune` writes nothing and stops with `prune_needs_force`, unless you add `--force`. A base file without strings always stops it. What it deleted stays in the trash for 30 days, and its last line shows the command that takes all of it back within 24 hours.

`--tag release-2` puts [tags](/docs/bulk-actions#tags) on the keys that the push creates. Keys that are there keep theirs.

These switches need an instance with version 0.3.0 or newer, `--tag` one with 0.8.0, and the [formats of 0.10.0](/docs/file-formats#all-formats) one with 0.10.0. The CLI checks that before it sends anything.

### Large files

A file with more than 500 strings goes up in parts, in every format, so that nobody else has to wait for a large push. You get one answer for the whole file. `--missing`, `--prune` and `--dry-run` work as for a small file.

If a part fails, such as one with a bad entry, the parts before it stay in. The message says how many those are and what went wrong. Solve that and run the same push again: what is in counts as `unchanged`.

## Pull

`locodeck pull` writes every language of the project, the base language included. In a file that is there, only the texts that differ change: comments, order and spacing stay. A new file has its keys sorted by name.

- A key that you delete in the project leaves every file with your next `pull`, and so does the old name of a key that you rename or move to another namespace. locodeck remembers these names for 30 days. Files of phone apps keep it in the base language, because an app whose code names a string does not build without it.
- Every other string of the base language's file stays, such as one that nobody has pushed yet.
- A translation leaves its file when its key is gone from both the project and the base language's file, or when the project has the key without that translation.
- What a file has no place for is printed with the reason, and is under `left_out` with `--json`.

```bash
# two languages only
locodeck pull --lang vi,ja

# one language into a file you name
locodeck pull --lang vi --file public/locales/vi/common.json --namespace common

# approved texts only, or the keys with a tag
locodeck pull --lang vi --state reviewed
locodeck pull --lang vi --tag release-2
```

With `--tag`, strings without the tag stay as they are in a file that is there, and a new file holds only those that have it. With `--state`, a translation in another state is taken out. When no string has the tag, `pull` writes nothing and ends with exit code 1.

`--state` without `--lang` leaves the file of the base language alone, because its texts are rarely approved and would drop out of it. The CLI says so, and lists the file under `skipped` with `--json`. To write it anyway, name the language with `--lang`. A file with every language in it, such as a String Catalog or a workbook, is written.

> Before version 0.10.0, `pull` wrote JSON, CSV, PO and XLIFF files anew, with their keys sorted and only those of the project. An older instance still gives them that way.

## Translate and check

```bash
# AI fills what a language lacks, 100 keys a call and up to 5,000 a run
locodeck translate --lang vi

# broken placeholders and other slips, in every language
locodeck qa

# how far each language is
locodeck stats
```

`stats` prints a table like this one:

```text
tag  translated  total_keys  percent  reviewed  machine
---  ----------  ----------  -------  --------  -------
en   5           5           100      0         0
vi   5           5           100      0         5
```

`translate`, `qa` and `keys` look at the namespace the folder is linked to, or at the one you name with `--namespace`. Without either, `qa` checks every key of the project.

`translate` needs a login, a personal token or a key with the `translate` scope. A key approved in the browser does not have it, so the CLI uses your login where there is one.

`translate` takes what [the memory](/docs/translation-memory) has first, without credits, and says how many texts that were.

When strings fail, `translate` goes on with the others and names the failed ones at the end, under `failed_keys` with `--json`. Another run tries them again. It ends with exit code 0 also when strings are left. `locodeck undo` takes the whole run back within 24 hours.

## Checks

`locodeck qa` runs [every check](/docs/review-and-qa#qa-checks) and ends with exit code 1 when it found an error, so it can stop a build. `--fail-on warning` is stricter, and `--fail-on never` always ends with 0 when the check itself worked.

```bash
# one part of the project
locodeck qa --lang vi,ja --tag release-2

# put right what has one right answer, and list the texts that changed
locodeck qa --fix

# one finding out of sight
locodeck qa ignore home.title --lang vi --code missing_number

# AI reads the texts for spelling and grammar first, for credits
locodeck qa --lang vi --spelling
```

> Before version 0.9.0, `qa` looked at one language and ended with 0 whatever it found. If a job runs it and must go on as before, add `--fail-on never`. A job that reads `data` from `--json` and stops when it is not empty now also stops for warnings, whatever version of the CLI it has: look at `errors` instead.

With `--json`, `data` lists each string with its `issues`, and `errors` and `warnings` count them. Each issue has a `severity`. These need an instance with version 0.9.0 or newer.

## Settings and memory

```bash
# what the settings are
locodeck settings

# a check that is an error here, and one that is off in Vietnamese
locodeck settings --checks glossary_term=error
locodeck settings --checks case_mismatch=off --lang vi

# what a translator into Vietnamese has to know
locodeck languages note vi "Say bạn, never quý khách."

# what was translated before for a text like this
locodeck memory "Save changes" --lang vi

# the memory of another tool
locodeck memory import old.tmx
```

[Translation memory](/docs/translation-memory) says what fills by itself and who sees it.

## Many strings at once

`bulk` approves, copies, clears, fills, fixes, tags, moves or deletes all the strings that you name or that a filter finds. `undo` takes the last action back.

```bash
# how many would it be?
locodeck bulk approve --lang vi --state translated --dry-run

locodeck bulk approve --lang vi --state translated
locodeck undo
```

`clear`, `move`, `delete` and a `copy` without `--only-missing` ask before they change anything by a filter or with `--all`. Where nobody can answer, such as in CI, they stop with `yes_required` until you add `--yes`. So do `qa --spelling` and `memory delete --all`. No other command asks.

[Tags and bulk actions](/docs/bulk-actions) has every action, every filter and the trash.

## People

The owner of a project says what others can do in it. These need your login or a personal token, because a project key cannot manage people:

```bash
# who is in the project, and what they can do
locodeck members

# a link for someone new, which you send them yourself
locodeck invite ana@example.com --can translate --lang vi

# another right for someone who is there
locodeck members set ana@example.com --can review --lang vi,ja
```

`--can` takes `view`, `translate`, `review`, `edit` or `manage`. [Teams](/docs/teams#what-members-can-do) says what each one allows.

`--lang all` stands for every language. An invite without `--lang` means the same. For someone who works in some languages only, `members set` wants to know: without `--lang` it changes nothing and names the languages they have.

## Comments and inbox

Ask about a string, in one language or as a whole. `@` and a name [tells somebody in the project](/docs/comments#name-somebody).

```bash
# the open threads of the project, or of one string
locodeck comments
locodeck comments home.title --lang vi

# ask, answer, close
locodeck comment home.title "@Ana, is this a heading?" --lang vi
locodeck comment --reply <id> "Yes, the only one on the page."
locodeck comment --resolve <id>

# what is new for you in all your projects
locodeck inbox
```

`comments` shows the ID that the other commands take, for each comment. Where the folder is linked to a namespace, both look there, and `--namespace` names another one. Names that reached nobody are listed after the comment is written. If two people have one name, you get their IDs, and `--mention` with one of them says who is meant.

`keys`, `qa` and `bulk` take `--comments` for the strings with an open thread. All of this needs an instance with version 0.10.0 or newer.

## Deliveries

A [delivery](/docs/delivery) puts strings at a public address, where your app fetches them. Whoever has the address can read them.

```bash
# every text of the project, or a part of it in another format
locodeck delivery add Website
locodeck delivery add Android --format android-xml --lang vi,ja --tag android

# the deliveries of the project, with their addresses
locodeck delivery

# what was published, an older version back, and on with what the project has now
locodeck delivery versions Website
locodeck delivery back 11 Website
locodeck delivery publish Website
```

A delivery goes by its name, its ID or its address, and with one delivery you can leave that out. `set` changes one with the flags of `add` and `--name`, where `all` takes a limit away, as in `--lang all`. `--manual` publishes only when you say so, and `--automatic` goes back to every change.

`delivery rm` and `delivery set --new-address` end an address that apps may use, so they ask first. Without a terminal, they want `--yes`.

`locodeck sites` lists the sites that show the strings of the project. `sites add https://example.com` and `sites rm https://example.com` change the list. Changing a delivery or this list takes the right to [manage the project](/docs/teams#what-members-can-do). All of this needs an instance with version 0.11.0 or newer.

## Glossary

Terms that have one translation everywhere, or none at all, belong in the project's glossary. AI translation follows it.

```bash
# how a word is translated, one language a call
locodeck glossary set stop --lang vi --text "trạm" --note "where a bus halts"

# never translated, such as the name of your product
locodeck glossary set "Night Pass" --keep

# all terms, and delete one
locodeck glossary
locodeck glossary rm stop
```

`set` changes a term that is there, in capitals or not, and leaves what you do not give as it is. An empty `--text ""` takes a language away, and an empty `--note ""` the note. A key that can read and write is enough.

Say what your app is too. AI translation reads this with every text:

```bash
locodeck settings --about "A bus ticket app for students. Friendly and short."
```

Both need an instance with version 0.6.0 or newer.

## Every command

| Command | What it does |
|---|---|
| `login`, `logout`, `whoami` | Sign in, sign out, show the account or key in use |
| `projects` | List your projects |
| `init` | Link this folder to a project |
| `languages` | List the languages |
| `languages add vi ja` | Add languages. One that is there stays as it is. |
| `languages add en --base` | Add a language if needed and make it the base. `--name` gives one language a name. |
| `languages note vi "Say bạn"` | Say what a translator into this language has to know, up to 500 characters. Without a text it shows the note, and an empty one takes it away. |
| `push`, `pull` | Send files, write files |
| `keys --q home` | List keys. `--namespace` shows one namespace, `--tag` those a [tag filter](/docs/bulk-actions#tags) finds, and `--comments` those with an open thread. |
| `stats` | Progress of every language |
| `translate --lang vi` | Fill missing translations with AI |
| `qa` | [Check every text](#checks). `--lang`, `--tag` and `--comments` look at a part, `--fail-on` says what ends it with 1, and `--ignored` lists the ignored findings too. |
| `qa --fix` | Put right what has one right answer. `--code` does it for some checks only. |
| `qa --spelling` | Have AI read the texts first, for credits |
| `qa ignore home.title --lang vi --code missing_number` | Ignore a finding. `--undo` brings it back. |
| `glossary` | List the [glossary](#glossary) |
| `glossary set stop --lang vi --text "trạm"` | Add or change a term. `--note` says what it means, and `--keep` that it is never translated. |
| `glossary rm stop` | Delete a term |
| `settings` | Show the settings of the project |
| `settings --about "A bus ticket app"` | Say what your app is, up to 500 characters. An empty text clears it. |
| `settings --auto-mt on` | Turn [automatic translation](/docs/ai-translation#translate-every-change-by-itself) on or off |
| `settings --memory-fill off` | Turn [filling from the memory](/docs/translation-memory#what-fills-by-itself) on or off. `--shares-memory` does the same for giving texts to your other projects. |
| `settings --checks missing_number=off` | Make a check an `error`, a `warning`, `off` or `default`, with `--lang` for one language |
| `memory "Save changes" --lang vi` | Show [what was translated before](/docs/translation-memory#look-beside-a-string) for a text or a key |
| `memory list` | List the entries that came from files. `memory import old.tmx`, `memory export` and `memory delete` do the rest. |
| `set home.title --lang vi --text "Tìm xe buýt"` | Write one translation of a key that exists. `--state reviewed` approves it too. |
| `review home.title approve --lang vi` | Approve a translation, or `reject` it |
| `tags` | List the [tags](/docs/bulk-actions#tags). `tags rename old new` renames one, and `tags rm old` takes it off every key. |
| `bulk approve --lang vi --tag release-2` | Do [one action on many strings](/docs/bulk-actions#change-many-strings) |
| `undo` | Take back the last action, or the one whose ID you add |
| `trash` | List deleted strings. `trash restore home.title` brings one back, and `--as home.name` gives it another name. |
| `members` | List the people of the project. `members set ana@example.com --can review` changes what someone can do. |
| `invite ana@example.com --can translate` | Make a link that invites someone to the project |
| `comments home.title --lang vi` | List the open threads of [comments](#comments-and-inbox) on a string, or without a key in the project. `--all` adds the closed ones. |
| `comment home.title "Is this a verb?"` | Ask about a string. `--lang` makes it about one language. |
| `comment --reply <id> "Yes"` | Answer in a thread. `--edit <id> "No"` changes a comment of yours. |
| `comment --resolve <id>` | Close a thread. `--reopen` opens it again, and `--delete` deletes a comment. |
| `inbox` | List what is new for you in all your projects. `--all` adds what you have read. |
| `inbox read <id>` | Mark something as read, or with `--all` everything that `inbox` showed you last. What came after that stays unread. |
| `delivery` | List the [deliveries](#deliveries), each with its address, its version and what was left out |
| `delivery add Website` | Put strings at a public address. `--format`, `--lang`, `--namespace`, `--tag`, `--state` and `--manual` say which and how. |
| `delivery set Website --lang all` | Change a delivery. `--name` renames it, and `--new-address` gives it another address. |
| `delivery publish` | Publish what the project has now |
| `delivery versions` | List what was published. `delivery back 11` shows version 11 again. |
| `delivery rm Website` | Delete a delivery and end its address |
| `sites` | List the sites that show the strings. `sites add` and `sites rm` take an address. |
| `shot home.title --file home.png` | Attach a screenshot to a key |
| `shots home.title` | List the screenshots of a key |
| `webhooks list` | List webhooks. `add`, `delete`, `test` and `deliveries` do the rest. |
| `mcp` | Run as a local [MCP server](/docs/mcp#local-agents) |
| `help`, `version` | Show all commands, show the version |

`webhooks add` takes the address and the events: `locodeck webhooks add --url https://example.com/hook --events translation.updated`. See [webhooks](/docs/webhooks).

## Flags and environment

These work with every command.

| Flag | Variable | What it sets |
|---|---|---|
| `--project` | `LOCODECK_PROJECT` | The project, before the one in `.locodeck.json` |
| `--api-key` | `LOCODECK_API_KEY` | A project API key for this run |
| `--token` | none | A personal token for this run |
| `--base-url` | `LOCODECK_BASE_URL` | The instance |
| `--json` | none | Print the result as JSON |

Several tags, languages, keys, checks or states go into one value with commas between, such as `--tag old,-keep`. When one of these flags comes twice with different values, the command stops. Of any other flag the last value counts, except in `bulk`, `trash`, `undo`, `members`, `invite`, `comment` and `delivery`, which stop there too.

## Which credential is used

The CLI takes the first of these it finds:

1. `--api-key` or `LOCODECK_API_KEY`.
2. `--token`.
3. A key saved for this project on this instance.
4. The saved login.

`projects`, `settings`, `members`, `invite`, `inbox` and the `memory` commands for files act for your account, so they use the login even where a project key is saved. So do `comments` and `comment` where your login opens the project, because a key has no name and names nobody. `translate`, `undo`, `trash`, `delivery` and `sites` use it when the saved key may not do what they need. A key or token you pass is never replaced by the login.

## Which instance it goes to

A credential goes only to the instance it belongs to. If you use one instance, you can skip this section.

- A key or token you pass goes to `--base-url` or `LOCODECK_BASE_URL` when one is set.
- Otherwise it goes to the instance that this copy of the CLI, the saved login and the linked project all point to. When they point to different ones, the CLI stops with `base_url_required` instead of guessing.
- With both `LOCODECK_API_KEY` and `LOCODECK_BASE_URL` set, the key belongs to that instance. A `--base-url` that names another one stops with `base_url_required`, also for an MCP server that inherits your shell's variables.
- When keys for the same project ID are saved for more than one instance, name one with `--base-url`, `LOCODECK_BASE_URL` or a linked folder.

The CLI talks HTTPS. Plain HTTP works only on the same machine (`localhost`, `127.0.0.1` or `[::1]`), and any other `http://` address stops with `insecure_base_url` before anything is sent. It follows no redirect either, because one could carry a password to another host: the command stops with `redirected` and names where it pointed.

## Output and exit codes

Every command but `mcp` takes `--json`. An error is then printed on stdout as `{"error": {"code", "message", "details"}}`, where `details` is not always there. When a run of many requests stops halfway, `details.operation` is what `locodeck undo` takes back. Without `--json`, errors are one line on stderr.

| Exit code | Meaning |
|---|---|
| `0` | Done |
| `1` | It failed: the instance refused, the network failed, a file could not be read, you answered no. Or `qa` found an error. |
| `2` | Wrong usage, or the CLI refused to guess: `base_url_required`, `insecure_base_url`, `redirected`, `replace_required`, `yes_required` |

When the instance answers 429 `rate_limited`, the CLI waits as long as it is told and tries again, up to five times. For a 503 `overloaded` it does so in a push, a pull and whatever only reads. Any other command stops there, as it may have been done already, and so does `push --prune` when it deletes. The limits are in [plans and limits](/docs/plans-and-limits#rate-limits).

## After an instance moved

The hosted instance used to live at `locodeck.dantech.app`, and before that at a `workers.dev` address. Both still answer the CLI, the API and MCP, so an old copy keeps working. To move to the new one:

1. Install the CLI again.
2. In CI, and in your shell if you set it there, set `LOCODECK_BASE_URL` to `https://locodeck.app`.
3. In each linked folder, change `base_url` in `.locodeck.json` to `https://locodeck.app`, and commit the file. Everyone else who uses the folder has to log in again then.
4. Run `locodeck logout`, then log in. Logging out forgets the saved project keys too, so log in again for each project you had one for. If you no longer have a key's text, make a new key.
5. If an agent starts `locodeck mcp`, change `--base-url` or `LOCODECK_BASE_URL` in its settings to the new address. Then restart the agent.
