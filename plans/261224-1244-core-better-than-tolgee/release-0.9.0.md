# 0.9.0: translation memory, AI that reads the context, every check

Status: planned; the part that asks the model is in progress. Part of [plan.md](plan.md).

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

### Kept

`screenshots.seen` (text; NULL until read), `languages.note` (at most 500 characters), and in `translation_history` what was read for an AI translation, as short JSON: `{ pictures, near: [keys], earlier, memory: n, note, about, terms: n }`.

Memory, checks, routes, CLI and MCP are written here when 0.8.0 is out.
