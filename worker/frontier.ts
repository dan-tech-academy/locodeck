// The dearer models that have the last word on a translation, where the instance has an AI Gateway with credits for
// them. They are called through the same binding as Workers AI, without a key of their makers, and each in the format
// of its maker. Which ones, and in what order, is a setting, so another model needs no other code.
import type { Bindings } from "./types.ts";

export type Maker = "anthropic" | "openai" | "google";
// `read` and `written` are what a million tokens cost, in USD
export type FrontierModel = { id: string; maker: Maker; read: number; written: number };

// What a model is asked. `schema` gives the form of the answer, with `rule` in each of its objects.
export type Question = { system: string; user: string; schema: (rule?: object) => object; maxTokens: number };

// The first has the last word. Where it gives none, the next is asked. All three have Zero Data Retention.
const DEFAULT_MODELS = "anthropic/claude-sonnet-5.6 2/10, openai/gpt-6.2-sol 2/10, google/gemini-4-hydrogen 1.5/7.5";

type Part = { type?: string; text?: string; thought?: boolean };
type Result = {
  stop_reason?: string;
  content?: Part[];
  status?: string;
  output?: { content?: Part[] }[];
  candidates?: { finishReason?: string; content?: { parts?: Part[] } }[];
};
type Format = {
  // Who runs the model, as the gateway calls it. Other companies serve some of these models too, and the privacy page
  // names the makers alone.
  provider: string;
  input: (question: Question) => Record<string, unknown>;
  // how it ended, and what that is called when it got to the end of its answer
  end: (result: Result) => string | undefined;
  done: string;
  parts: (result: Result) => Part[] | undefined;
};

// All of them think first, for as long as the effort lets them, and that counts as written too. The efforts are measured:
// OpenAI's model needs the middle one to write as well as Anthropic's does with the lowest, and still costs less.
const FORMATS: Record<Maker, Format> = {
  anthropic: {
    provider: "anthropic",
    // it takes no schema that leaves room for other properties
    input: ({ system, user, schema, maxTokens }) => ({
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "low", format: { type: "json_schema", schema: schema({ additionalProperties: false }) } },
      max_tokens: maxTokens,
    }),
    end: ({ stop_reason }) => stop_reason,
    done: "end_turn",
    parts: ({ content }) => content?.filter(({ type }) => type === "text"),
  },
  openai: {
    provider: "openai",
    input: ({ system, user, schema, maxTokens }) => ({
      instructions: system,
      input: user,
      text: { format: { type: "json_schema", name: "translations", strict: true, schema: schema({ additionalProperties: false }) } },
      reasoning: { effort: "medium" },
      max_output_tokens: maxTokens,
      // Otherwise it stores the answer. Its cache holds what it read for up to a day, also with Zero Data Retention,
      // and in this mode only what a request marks for it, which is nothing.
      store: false,
      prompt_cache_options: { mode: "explicit" },
    }),
    end: ({ status }) => status,
    done: "completed",
    parts: ({ output }) => output?.flatMap(({ content }) => content ?? []).filter(({ type }) => type === "output_text"),
  },
  google: {
    provider: "google-vertex-ai",
    input: ({ system, user, schema, maxTokens }) => ({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema(),
        thinkingConfig: { thinkingLevel: "LOW" },
        maxOutputTokens: maxTokens,
      },
    }),
    end: ({ candidates }) => candidates?.[0]?.finishReason,
    done: "STOP",
    parts: ({ candidates }) => candidates?.[0]?.content?.parts?.filter(({ thought }) => !thought),
  },
};

const ENTRY = /^((anthropic|openai|google)\/[\w.-]+)\s+(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/;
let toldOf = "";

// The models of the instance, first the one that is asked first; none without a gateway. An entry that nobody can read
// is left out, and the logs say so.
export function frontierModels(env: Pick<Bindings, "AI_GATEWAY" | "AI_MODELS">): FrontierModel[] {
  if (!env.AI_GATEWAY) return [];
  const setting = String(env.AI_MODELS ?? "").trim() || DEFAULT_MODELS;
  const wrong: string[] = [];
  const models: FrontierModel[] = [];
  for (const entry of setting.split(",").map((it) => it.trim()).filter(Boolean)) {
    const [, id, maker, read, written] = ENTRY.exec(entry) ?? [];
    // without a price the daily limits would not bound the bill, and nobody asks a model again that had nothing to say
    if (Number(read) > 0 && Number(written) > 0 && !models.some((model) => model.id === id)) models.push({ id, maker: maker as Maker, read: Number(read), written: Number(written) });
    else wrong.push(entry);
  }
  if (wrong.length && toldOf !== setting) {
    toldOf = setting;
    console.error(`AI_MODELS: left out ${wrong.map((entry) => `"${entry}"`).join(", ")}. An entry is another model of anthropic, openai or google and its price, such as "anthropic/claude-sonnet-5.6 2/10".`);
  }
  return models;
}

// Whose models may read the texts, for the privacy page.
export const frontierMakers = (env: Bindings): Maker[] => [...new Set(frontierModels(env).map(({ maker }) => maker))];

// The model was reached, and had nothing to say to these texts.
export class NoAnswer extends Error {}
// The gateway lets no model be asked: the credits are used up, or a limit on them is.
export class GatewayShut extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
// By the number that the gateway puts before its reason: no such gateway (2001), no credits (2021, 2049, 2052), too many
// calls (2018) and a spend limit (2045). A policy, which has taken the place of spend limits, is documented with these words and no number.
const isShut = (error: unknown) => /^(?:\w+: )?(?:2001|2018|2021|2045|2049|2052): |spend(?:ing)? limit exceeded/i.test(messageOf(error));

// What a model says to a question. Throws when it did not get to the end of an answer: one that it refused, or that
// was cut off, is none. The gateway writes no text down, in its logs or its cache.
export async function askFrontier(run: (...args: unknown[]) => Promise<unknown>, gateway: string, { id, maker }: FrontierModel, question: Question): Promise<string> {
  const { provider, input, end, done, parts } = FORMATS[maker];
  let said: Result;
  try {
    const result = await run(id, input(question), {
      gateway: { id: gateway, collectLog: false, skipCache: true },
      extraHeaders: { "cf-aig-allowed-providers": provider },
    });
    said = (result ?? {}) as Result;
  } catch (e) {
    throw isShut(e) ? new GatewayShut(messageOf(e)) : e;
  }
  if (end(said) !== done) throw new NoAnswer(`it gave no answer (${end(said)})`);
  return (parts(said) ?? []).map(({ text }) => text ?? "").join("");
}

// ---------- what a call costs ----------

type Usage = Partial<Record<"prompt_tokens" | "completion_tokens" | "input_tokens" | "output_tokens", number>>;
type GoogleUsage = { promptTokenCount?: number; totalTokenCount?: number };

// How many tokens a model read and wrote, by its own word; undefined where it does not say. What Google's models
// thought is in no count but the total.
export function usageOf(result: unknown): { read: number; written: number } | undefined {
  const { usage, usageMetadata } = (result ?? {}) as { usage?: Usage; usageMetadata?: GoogleUsage };
  if (usageMetadata) {
    const { promptTokenCount: read, totalTokenCount: all } = usageMetadata;
    return read === undefined || all === undefined ? undefined : { read, written: Math.max(0, all - read) };
  }
  const [read, written] = [usage?.prompt_tokens ?? usage?.input_tokens, usage?.completion_tokens ?? usage?.output_tokens];
  return read === undefined && written === undefined ? undefined : { read: Number(read) || 0, written: Number(written) || 0 };
}

// How many tokens a call may write at most.
export function mostWritten(input: unknown): number {
  const { max_tokens, max_output_tokens, generationConfig } = (input ?? {}) as { max_tokens?: number; max_output_tokens?: number; generationConfig?: { maxOutputTokens?: number } };
  return max_tokens ?? max_output_tokens ?? generationConfig?.maxOutputTokens ?? 0;
}

// Whether somebody may have to pay for a call that failed. The gateway charges for the tokens of an answer, and an error
// that it gives has none. Only when the connection to it breaks, or the answer comes in pieces that are no JSON, can the
// work have been done.
export const mayBePaid = (error: unknown): boolean =>
  (error instanceof Error && error.name === "SyntaxError") || (!/^(?:\w+: )?\d{4}: /.test(messageOf(error)) && /connection|network|internal error/i.test(messageOf(error)));
