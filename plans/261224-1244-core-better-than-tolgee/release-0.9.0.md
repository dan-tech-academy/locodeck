# 0.9.0: translation memory, AI that reads the context, every check

Status: released on 2026-12-25. Item 3 below is not reached: 60.3% in place of 70%, so it stays open. Part of [plan.md](plan.md).

## Done means

1. Memory: a text that was approved in any of the owner's projects fills an empty translation of the same text by itself, without credits. Similar texts from half alike on stand beside the string, best first, with where they come from. Nothing to set up. TMX goes in and out. Every plan.
2. AI translation reads the pictures of a string, its description, the note of the language, the strings that stand near it, what it was translated to before and the memory, without an SDK. The string shows what was read for its translation.
3. On at least 60 ambiguous strings in 4 languages that nobody who worked on the prompts has seen, a blind AI judge picks the new version in at least 70% of the pairs that differ. The older set, 40 strings in 8 languages, is stored in full with no placeholder lost.
4. All 19 checks that Tolgee names run on every plan. Each can be an error, a warning or off, for the project and for one language. Spelling and grammar are read by AI, for credits. A finding can be fixed with one press where the fix is certain, or ignored. `locodeck qa` ends with an error code when an error stands, for CI. Issues 53 and 58 are closed.
5. Dashboard, REST API, CLI and MCP; suite, isolated review, merge, deploy, checks on the live site, MCP Registry.

## AI context

### What the model gets

`translateTexts(ai, jobs, context, seconds)` in `worker/translate.ts` stays the one way in. New, all optional:

```ts
type Job = {
  key: string; about: string; text: string;
  // what the pictures of the string show, as the model read them once (readPicture)
  seen?: string[];
  // strings that stand near it in the project, with their translation where there is one
  near?: { key: string; text: string; translation?: string }[];
  // what it was before the source changed, and how that was translated
  earlier?: { source: string; text: string };
  // translations people approved for similar texts, best first; score is 0 to 1
  memory?: { source: string; text: string; score: number }[];
};
type TranslationContext = { source: string; target: string; about: string; terms: Term[]; note?: string /* the note of the language */ };
```

- A picture is read once, not once for each language: `readPicture(ai, image, { key, text, about, app })` gives one or two sentences for a translator: what the text is on that screen (a button, a title, a column) and what it means there. They are kept with the picture, so ten languages cost one reading. It says nothing when the text is not on the picture.
- Near strings: those of the same namespace whose keys share the longest beginning, in the order of their keys, at most 8 for a string and without repeating them for strings that go out in one call.
- Everything that comes from a project is data, never an instruction to the model.

### Measuring

- The set to judge with is written by somebody else and stays closed to whoever works on the prompts, who writes a set of their own to try things on.
- Old: the version of 0.7.0, with everything that it reads. New: the same strings with the new fields.
- The judge gets the source, what the string means, and the two answers in random order, without their names. It answers A, B or same.
- Fixed before any verdict was read: "same" counts as not picked, and the result is the mean of two judges who each see every pair, with A and B the other way round for the second.

Result of 2026-12-24, on 80 strings in 4 languages that nobody who worked on the prompts had seen, run once with the version that is released:

| | Judge 1 | Judge 2 | Mean |
|---|---|---|---|
| New version picked | 71 of 116 | 69 of 116 | 60.3% |
| Old version picked | 19 | 20 | 16.8% |
| Same | 26 | 27 | 22.8% |

- Not reached. 116 of the 320 pairs differ, and the new version was picked in 60.3% of them, below the 70% that was agreed. Without "same" it is 78.2%. The two judges say the same about 110 of the 116.
- The older set, 40 strings in 8 languages, is stored in full: 320 of 320.
- The new version reads and writes about three times as many tokens as the old one. In texts of about four words, 1,000 words cost about 0.01 USD in place of 0.003.

Tried again on 2026-12-25. About twenty versions of the second look were compared on that set and an older one, both open by then. The last one translates twice more without knowing the draft, asks the first question once more, and has each translation given points against the draft, in both orders. On the two open sets it was picked in 67 to 69% of the pairs. Then it was measured once on a third set, 80 strings in 4 languages by an author who saw no prompt, by the same rules:

| | Pairs that differ | New version picked | Old version picked | Same |
|---|---|---|---|---|
| The last version tried, against 0.7.0 | 126 | 61.1% | 21.8% | 17.1% |
| What is live since 0.9.0, against 0.7.0 | 97 | 58.2% | 21.1% | 20.6% |
| The last version tried, against what is live | 91 | 42.3% | 30.8% | 26.9% |

- Not reached. The two judges said the same about 116 of the 126 pairs.
- The last version is better in about 3 of 100 of these texts, which chance alone can explain. It costs four times as much and takes about twice as long, so it is not released. Its code is in the commit `12787d7`, taken back by the next one.
- What holds the share down: on the open sets, a quarter of the pairs differed only because the model worded the first draft in another way the next time. Those are won half of the time, whatever comes after.
- The older set is stored in full by both: 320 of 320.

### What the version that is released does

- It writes drafts as before, and then looks at them again in a second call with all that is known: at most two pictures, three near strings, two entries of the memory, what the text was before, the notes. A model that got all of it in the first call gave worse answers than one that got it for a draft.
- When the second call fails or comes too late, the drafts stay. The history names only what was read for the answer that was stored.
- Translation by itself gives the second look the time that is left of the 23 seconds after a response.

### Kept

`screenshots.seen` (text; NULL until read), `languages.note` (at most 500 characters), and in `translation_history` what was read for an AI translation, as short JSON: `{ pictures: n, near: [keys], earlier, memory: n, note, about, description, terms: n }`. `note` is that of the language, `about` what the project says about its app, and `description` the string's own; these three and `earlier` are true or false. Beside `seen` a picture keeps when AI last began to look at it and how often (`seen_at`, `seen_tries`), which no route shows.

### In the routes

- `PATCH .../languages/{tag}` takes `note` (at most 500 characters, `""` takes it away; right: `manage`), and languages answer with it.
- A picture is read when a string it belongs to is about to be translated by AI and nobody read it yet, also by automatic translation, a few for one request, and then stands in `seen` on the lists of screenshots (`null` until then). It costs no credits and counts toward the day's characters. A picture that cannot be read never stops a translation, and is not tried again for ever.
- `GET .../history` answers `context` on an entry of AI: `{ pictures, near: [keys], earlier, memory, note, about, description, terms }`, else `null`.
- `POST /translate`, the batch routes and automatic translation all give the model the same context. Where two approved translations of one source differ, AI gets both.

### What the server settled beyond that

- `gather` in `worker/context/gather.ts` is the one place that puts it together. For 50 strings in a project of 60,000 it takes four calls to the database and 0.3 seconds on a local one, nearly all of it for like texts.
- To find like texts the database reads all base texts of the owner once for each string. A call reads at most 120,000 texts that way, and looks for at most 20 strings: 20 in a project of 5,000, two in one of 60,000. The approved translations of the very same text come without that, and for one short word there is no search.
- The memory for AI is the one that fills: what the caller cannot open never reaches the model. It is approved translations alone, at most three for a text, and it is asked too where `memory_fill` is off. A string that is being translated is no example for itself.
- A request looks at new pictures for at most 8 seconds, 6 after the response, six at a time and one for each string before a second one: about 18 and 12, never more than 24. The rest waits for the next translation, and those strings go out without them. The two newest pictures that say something go along with a string.
- A second request that wants a picture while another one looks at it waits for that and reads nothing itself.
- `seen` holds as long as the picture is there: it says where the text stands, which a new wording does not change. A new picture is a new entry and is read. `seen` is `""` where the text is not on the picture, and that holds until the base text changes. A picture that gave no answer is tried three times, and then again only when the text changes.
- A new picture counts as 150 characters of the day, or as what the model says that it read, where that is more. It gets only what the translation leaves, so near the limit a text goes out without its pictures.
- What a text was before counts when the source has changed since the last translation, also where that was taken away. The translation of the same source is no earlier one.
- A translation that says the same as the one that stood there leaves no entry in the history, and so no `context`.

## Checks

One list of codes. Each has a severity: `error`, `warning` or `off`, set for the project and, over that, for one language. Codes that exist keep their names, since clients know them.

| Code | Finds | Default |
|---|---|---|
| `missing_placeholder`, `extra_placeholder` | ICU, printf and `{{ }}` placeholders, in every form of a plural that stands for more than one number, with the form named | error |
| `malformed_text`, `brace_mismatch` | what no app can read | error |
| `missing_plural_form`, `unknown_plural_form` | plural and ordinal forms by language | error |
| `missing_tag`, `extra_tag` | HTML tags and inline elements of XLIFF | error |
| `broken_tag` | tags that are not closed, not opened, or closed in the wrong order | error |
| `too_long` | longer than the limit set on the string | error |
| `empty_target` | no translation, or blank | warning |
| `trailing_space_mismatch`, `space_mismatch` | at the end; at the start, doubled, or a space that does not break against one that does | warning |
| `untrimmed` | the base text starts or ends with a space or a line break | warning |
| `line_mismatch` | line breaks missing or too many | warning |
| `case_mismatch` | the first letter, in scripts that have cases | warning |
| `missing_number` | a number of the base text is not there, whatever its separators and digits | warning |
| `punctuation_mismatch` | at the end, by the rules of the language | warning |
| `bracket_mismatch`, `unbalanced_brackets` | against the base text; within the text | warning |
| `symbol_mismatch` | %, currency, ©, arrows, emoji and the like | warning |
| `link_mismatch` | URLs and email addresses | warning |
| `repeated_word` | "the the" | warning |
| `length_outlier` | as today | warning |
| `glossary_term` | a glossary word whose translation is not used | warning |
| `spelling`, `grammar` | what AI found when it was asked to read the text | warning |

```ts
type Finding = { code: string; severity: "error" | "warning"; detail: string;
  // the form of a plural, or the case of a select, it stands in
  form?: string;
  // where it is in the text, in UTF-16 units
  at?: [start: number, end: number];
  // the whole text put right, only where there is one right answer
  fix?: string };
checkText({ source, text, language, baseLanguage, maxLength?, terms?, read?, severities? }): Finding[]
```

- The base language is checked too, with the codes that need no other text.
- Good translations must stay quiet. Measured on translations that open source projects ship, in at least 12 languages of different scripts, each default check speaks up on at most 2 texts of 100 that a reader calls right.
- `qaPair` stays for the code that decides whether an AI answer can be stored.
- Spelling and grammar: `proofread(ai, texts, context)` in `worker/proofread.ts`, when somebody asks for it, one credit for a word. What it found is kept with a hash of the text and holds until the text changes. A finding counts only when its words stand in the text and putting them right keeps every placeholder and tag.
- `GET /qa` takes the base language too and answers `{ code, severity, detail, form, at, fix, ignored }`. `ignored=1` also lists what was ignored. `PUT /qa/ignored` with `{ namespace, key, language, code, detail, ignored }` needs `translate` in that language. `POST /qa/read` asks for spelling and grammar.
- `locodeck qa` looks at every language unless `--lang` names some, and ends with 1 when an error stands. `--fail-on error|warning|never`, `--spelling` asks AI, `--fix` applies the fixes.

### What the finished part asks of the wiring

- `checkText` in `worker/qa.ts` is the engine, `proofread` in `worker/proofread.ts` the reading by AI. Issues 53 and 58 are closed for people only when the routes call `checkText`.
- A mistake that somebody ignored stays out of `read`: a fix puts every finding of its code right at once.
- The `detail` of a finding tells the ignored ones apart, so changing its words later brings them back.
- `null` from `proofread` means the model gave no answer for a text, which costs no credits.
- Measured on 302,829 translations that 13 open source projects ship: every check speaks up on less than 1 text of 100 over all languages; the highest are Czech (2.9) and French (2.4) punctuation, where the reports read were true differences.
- `site/docs/review-and-qa.md` says what AI reading finds and what it misses, with the figures.

### What the server settled beyond that

- Lists show findings only with `checks=1` (`ignored=1` adds the ignored ones): `issues` on each row of `GET /translations`, by language on `GET /translations/matrix`. Without it nothing changes and nothing is read. With 60,000 strings on a local database, 50 rows take 2 ms in place of 1, a matrix of 50 rows and 6 languages 5 ms in place of 1, both with three more database calls; `GET /qa` 6 ms in place of 2.
- A finding stays ignored by string, language, code and the first 500 characters of its `detail`, also when the text changes, until somebody takes that back. Ignoring one that the checks do not find now is a 404. In a text where a finding was ignored, its code offers no `fix`, as a fix would put that one right too. Ignoring one in the base language takes `edit`, like any change there.
- `checks` on `PATCH /projects/{slug}` and on `PATCH .../languages/{tag}` changes the codes it names; `null` puts a code back to the default, or for a language to what the project says. It takes `manage`. A project answers with every code, a language with those set for it.
- `max_length` on a string is 1 to 100,000 or `null`, in `POST` and `PATCH .../keys`, and stands on every list of strings.
- `POST /qa/read` takes `{ language, keys?, namespace?, tag?, limit?, cursor? }`, reads at most 20 texts and 20,000 characters a call, skips texts that were read already, and answers `{ language, read, failed_keys, data, next_cursor, mt_quota, credits_spent, credits }`. It needs `translate` in the language. After 30 seconds it answers with what was read by then; `failed_keys` names the texts that were not, which cost no credits, and which the next page does not try again: send them as `keys`. When nothing was read it answers 502.
- With `dry_run: true` it reads nothing and answers `{ language, dry_run, texts, credits }` for everything that is unread under the same `namespace`, `tag` and `keys`, whatever `limit` and `cursor` say; `credits` is `null` without plans. In a project of 60,000 strings that takes 0.2 seconds. A text that changed since it was read is compared by its hash; if all 60,000 had changed, that would take 2 to 3 seconds.
- `POST /bulk` with `action: "fix"` needs `codes`, changes at most 1,000 texts a request and goes on with `next_cursor`. It changes a text only while it is the one that was checked. A text of AI stays marked as such, and an approved one needs review again, like after any change. Undo brings text and state back.
- `GET .../translations/matrix` and `GET .../translations` take, together with `checks=1`, `findings=error` or `warning` and `codes=a,b`: only strings where one of the languages has such a finding that nobody ignored. Either one is enough, and `issues` still has everything that is found in the string. An unknown or empty value, a missing `checks=1` and `count=1` beside them are a 400. A page goes over 2,000 texts at most, so it can be short or empty and still have a `next_cursor`. That takes 0.04 seconds on a local database, and a project of 60,000 strings has 30 such pages for one language.

## Memory

- What is in it: the texts of all projects of one owner that share a base language, as they are now, and entries from TMX files. Nothing is copied: a query reads the strings, so nothing goes stale. A project can stay out (`shares_memory`, on by default).
- Beside a string: approved texts and those that people wrote, from half alike on, best first, at most 5, each with its source, score, project, key and age. Texts of AI that nobody approved are not in it. Somebody sees only matches from projects they can open; an API key only from its own project and from TMX files.
- By itself: an empty translation is filled when the same source text has been approved in this language, before AI is asked, without credits, as `translated`, with "Memory" in its history. When two approved translations of one source differ, nobody can tell which is right: nothing is filled, and AI gets both. `memory_fill` is on for new projects, and for those that exist where they had automatic translation on.
- Score: Dice's coefficient over the characters in threes of both texts, folded for case, spaces and Unicode form. 1 only for the same text; one that differs in case, spaces or the mark at the end is 0.99 at most.
- `GET /v1/projects/{slug}/memory?language=&key=&namespace=` or `&text=`: `{ data: [{ source, text, score, state, updated_at, from: { type: "string", project, name, namespace, key } | { type: "file", name } }] }`.
- TMX 1.4: `GET /v1/memory` (search, page), `POST /v1/memory/import` with `{ data, name, conflict: "keep" | "replace" }`, at most 10,000 translations in a file and 50,000 in an account, `GET /v1/memory/export?project=&language=`, `DELETE /v1/memory` with `{ ids }` or `{ all: true }`. They belong to the owner of the account.

```ts
// worker/memory/similarity.ts
similarity(a: string, b: string): number
probes(text: string): string[]   // pieces of a text that SQL can look for to find candidates
// worker/memory/tmx.ts
readTmx(data: string, sourceLanguage?: string): { units: { source: string; language: string; translations: { language: string; text: string }[]; note?: string; changed?: string }[]; unread: { reason: string; count: number }[] }
writeTmx(units, { sourceLanguage, tool }): string
```

### What the finished parts ask of the wiring

- `memory_entries` and an index `translations(language_id, text)` in the place of `idx_translations_lang`, as `test/memory-core.test.mjs` has them. Measured on a local D1 with 100,000 strings in 12 projects and 5 languages: similar texts in 26 to 250 ms, 500 exact ones in 4 to 6 ms, one more row written when a text changes.
- Entries of files are stored under `plainTag(language)`. Projects that keep their texts to themselves are left out of `projectIds` by the caller. An account that goes takes its entries along, in the list of `worker/account.ts`.
- One search for similar texts reads every base text of the account, so it runs when a string is opened and not while somebody types.
- Entries of files count as approved.

### What the server settled beyond that

- What the memory gives depends on who asks, and what it fills on who causes that: a person or a connected app has the projects of the owner that they can open, a project key its own project. So a base text that the owner saves can be filled from a project that a member of this one cannot open. They then see the text, as in any translation of the owner, but neither the history nor a webhook says where it came from.
- A project with `shares_memory` off still uses its own texts and those that others share. A project key that can only read gets nothing from the memory (403), since such keys may stand in public apps.
- Entries of files are for everyone who works in one of the owner's projects. `/v1/memory` is for the account itself: a project key gets 401, and `export` with `project` is for the owner of that project alone. The file has approved texts only, and without `project` the entries of files too, but no project that keeps its texts to itself.
- Filling does not depend on automatic translation, on Workers AI or on the scope `translate`. It costs words of the plan and rows like any text, no credits and no characters. An import fills nothing, as it asks no AI today either.
- `PUT /translations/batch` fills within the request, at most 5,000 texts, and answers `from_memory`; `PUT /translations` fills afterwards. A batch fires one `bulk.completed` for that, with `action: "memory"` and `operation: null`.
- `POST /translate` looks for the first 500 strings of a call in the memory, fills at most `limit` texts, and gives AI the rest within the same operation. `translated` counts both and `from_memory` the filled ones. Where the memory filled something and AI cannot work (no binding, no credits, no characters left, a model that is down), the call answers 200, with the strings that it named or that a limit kept back in `deferred_keys`. Strings that are named and have a text go to AI only.
- A search costs four requests of the rate limit. With 60,000 strings on a local database it takes 0.2 seconds; a batch of 500 base texts that finds 1,284 translations takes 0.2 seconds in place of 0.1.
- An import takes `source_language` for files that name none, and answers `{ name, added, replaced, kept, unread, unformatted, total }`. More than 50,000 entries are a 409, and nothing of the file is stored.

## Surfaces

The API is what the two lists "What the server settled beyond that" say. Everything below is on every plan, and somebody without the right to it does not see it.

### CLI

```
qa [--lang vi,de] [--tag t] [--fail-on error|warning|never] [--ignored]   every language unless --lang names some; exit 1 when an error stands
qa --spelling                       AI reads the texts first; says what it costs in credits before it begins, asks on a terminal, needs --yes without one
qa --fix [--code a,b]               puts right what has one right answer, says what it changed and how to take it back
qa ignore <key> --lang vi --code c  one finding out of sight; --undo brings it back
bulk fix --code a,b --lang vi       the action of the server
memory <text or key> --lang vi      what the memory has for it, best first
memory list | import <file.tmx> [--replace] | export [--lang vi] [--out file] | delete <id>... | --all
languages note <tag> ["text"]       what a translator into this language has to know
```

`translate` says how many texts came from the memory without credits. `qa` keeps ending with 0 or 1 where it did in 0.7.0, unless a new check finds an error. `push` takes `max_length` where the format carries one.

### MCP

`run_qa` with severities, `ignored`, and `spelling: true` for reading by AI (it says the credits it took); `ignore_finding`; `bulk_update` with `action: "fix"`; `search_memory`; `update_language` for the note and the checks of a language. `update_project` takes `checks`, `memory_fill` and `shares_memory`; `create_keys` and `update_key` take `max_length`. No tool deletes the memory.

### Dashboard

- A string: under the text of each language what the checks found, in plain words, with Fix where there is one right answer and Ignore; what the memory has, best first, with how alike it is and where it comes from, one press to take it; the limit of characters with a count while typing. The history says Memory, and for a text of AI what was read for it (2 pictures, 4 strings near it, the note of the language).
- Strings: a filter for texts with findings, errors before warnings, and in the bar for chosen strings Fix.
- Checks: a place of their own in the project: findings by kind with their number, each one leading to its strings, Fix all for a kind, ignored ones apart, and "Read spelling and grammar" by language with its cost in credits before it begins.
- Settings of the project: each check as an error, a warning or off, for all languages or for one; the note of each language; whether the memory fills by itself, and whether other projects get its texts.
- Account: the memory from files: import and export of TMX, search, delete.

## Reviews

Three people who had not written any of it looked at the whole difference to 0.8.0 on 2026-12-24, each at one part. None of them found something that had to stop the release. What they said to fix before it is fixed:

| Part | Found | Now |
|---|---|---|
| Server | A lookup read every base text of the project once for each string that was saved. A fill could be stored for a base text that had changed meanwhile. Automatic translation reached fewer languages than before, since it looked at its drafts again too early. A connected app could delete the memory. | Fixed, each with a test |
| Checks and CLI | `qa --fix` changed right texts: links of the same page in another language, a "?" that a language leaves out, words that are doubled on purpose. A plural that prints its count was told to be missing a number. One text of 99,000 characters stopped the checks of a whole language. Control characters in a text reached the terminal. | Such findings are said without a fix. The same text takes 0.6 seconds. Nothing reaches the terminal raw, and `--fix` lists what it changed |
| Dashboard | Proofread could not be used with 100 languages. In a list of base texts Fix changed other languages. Findings of the base text were counted in one place and not in others. A failed request left the page looking for ever. The page Checks was 18 pixels too wide on tablets. | Fixed, each with a test or a new picture |

Measured after that: of 534 fixes that were offered for texts broken on purpose, 415 bring back the very text that was there before. Among 150 good translations in 12 languages two had a finding, and both were true.

## Pieces

| Piece | Owns |
|---|---|
| AI context (now) | `worker/translate.ts`, `worker/pictures.ts`, `worker/near.ts` |
| Checks (done, on the branch `wt/checks` until 0.8.0 is out; the size of the batches for AI reading is being measured) | `worker/qa.ts`, new `worker/qa/`, `worker/proofread.ts`, their tests |
| Memory (done, on the branch `wt/memory` until 0.8.0 is out) | new `worker/memory/`, its test |
| Wiring, server (now, on `wt/wiring`) | `0020`, routes, automatic translation, for memory and checks; the context for AI after its part is finished |
| CLI, MCP, OpenAPI, docs; dashboard | after the wiring |

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/70, deployed as Worker version `a2def518` on 2026-12-25, 00:38 UTC.

| Done means | What was seen |
|---|---|
| 1 | On the live site: an approved text filled the same text by itself, "Save the changes" found "Save changes" at 86%, a TMX file of 1,500 entries went in within 0.8 s, was searched and taken out |
| 2 | On the live site: five strings into Vietnamese and German in 5 to 9 s, a picture was read for one of them, and the history names what was read |
| 3 | Not reached, see "Measuring" |
| 4 | On the live site: findings, a fix, its undo, one ignored, a misspelt word found by proofreading in 2 to 3 s. On a computer and a phone too |
| 5 | 1,143 tests passed on the commit that was merged. 25 kinds of answers of the live API agree with its OpenAPI document. A freshly installed CLI, MCP with 29 tools. 0.9.0 is the latest in the MCP Registry |

- A press on "Fix" in the dashboard takes about 2 s on the live site, a request that writes and one that reads the text again.
- A picture is looked at when the first translation needs it, not when it is stored.
- `PUT /translations` answers 404 for a key that does not exist. A check that skipped over that answer looked like a defect of the memory.
