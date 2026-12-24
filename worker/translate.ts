// Machine translation: what the model is asked, and which of its answers an app can show.

// A text to translate: its key, what the key's description says about it, and the text itself.
export type Job = { key: string; about: string; text: string };

// A glossary entry for the target language. `keep` means that the term is never translated.
export type Term = { term: string; note: string; keep: boolean; text: string };

export type TranslationContext = {
  // language tags as they are stored
  source: string;
  target: string;
  // what the project says about its app
  about: string;
  terms: Term[];
};

// One answer for each job, in order: the translation, or "" when the model gave none that an app could
// show. Throws only when every call to the model failed.
export async function translateTexts(ai: Pick<Ai, "run">, jobs: Job[], context: TranslationContext): Promise<string[]> {
  throw new Error("not written yet");
}
