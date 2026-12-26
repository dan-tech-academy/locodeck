// The frontier models that have the last word on a translation (worker/frontier.ts): which ones an instance asks, how
// each maker is asked and answers, and who is asked when one gives no answer. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GatewayShut, NoAnswer, askFrontier, frontierMakers, frontierModels, mayBePaid, mostWritten, usageOf } from "../worker/frontier.ts";
import { MODEL, translateTexts } from "../worker/translate.ts";

const ALL = frontierModels({ AI_GATEWAY: "default" });
const of = (maker) => ALL.find((model) => model.maker === maker);

// How each maker answers, whole or stopped before the end, with a text of what it thought where it has one.
const ANSWERS = {
  anthropic: (text, end = "end_turn") => ({ type: "message", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text }], stop_reason: end, usage: { input_tokens: 900, output_tokens: 70 } }),
  openai: (text, end = "completed") => ({
    object: "response",
    status: end,
    output: [{ type: "reasoning", summary: [] }, { type: "message", content: [{ type: "output_text", text }] }],
    usage: { input_tokens: 900, output_tokens: 70, total_tokens: 970 },
  }),
  google: (text, end = "STOP") => ({
    candidates: [{ content: { role: "model", parts: [{ text: "hm", thought: true }, { text }] }, finishReason: end }],
    usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 970 },
  }),
};
const CUT_OFF = { anthropic: "max_tokens", openai: "incomplete", google: "MAX_TOKENS" };
// what a request of each asks, as it stands in there
const ASKED = {
  anthropic: (input) => input.messages[0].content,
  openai: (input) => input.input,
  google: (input) => input.contents[0].parts[0].text,
};

test("an instance asks the models it names, in that order, and none without a gateway", (t) => {
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual(ALL.map(({ id }) => id.split("/")[0]), ["anthropic", "openai", "google"]);
  assert.ok(ALL.every(({ id, maker, read, written }) => id.startsWith(`${maker}/`) && read > 0 && written > read));
  const models = (AI_MODELS) => frontierModels({ AI_GATEWAY: "main", AI_MODELS });
  assert.deepEqual(models(""), ALL);
  assert.deepEqual(models(" google/gemini-4-neon 3/15,anthropic/claude-haiku-5.5   0.1/0.5, "), [
    { id: "google/gemini-4-neon", maker: "google", read: 3, written: 15 },
    { id: "anthropic/claude-haiku-5.5", maker: "anthropic", read: 0.1, written: 0.5 },
  ]);
  assert.deepEqual(frontierModels({ AI_MODELS: "openai/gpt-6.2-sol 2/10" }), []);
  assert.deepEqual(frontierMakers({}), []);
  assert.deepEqual(frontierMakers({ AI_GATEWAY: "main", AI_MODELS: "openai/gpt-6.2-sol 2/10, google/gemini-4-hydrogen 1.5/7.5, openai/gpt-6-luna 0.1/0.5" }), ["openai", "google"]);
  assert.equal(log.mock.callCount(), 0);

  // without a price nothing would bound the bill, and a model that is named twice would be asked and paid twice
  const setting = "openai/gpt-6.2-sol, xai/grok-5 2/10, google/gemini-4-hydrogen 0/7.5, openai/gpt-6-luna 0.1/0.5, openai/gpt-6-luna 1/5";
  assert.deepEqual(models(setting), [{ id: "openai/gpt-6-luna", maker: "openai", read: 0.1, written: 0.5 }]);
  models(setting);
  assert.equal(log.mock.callCount(), 1, "the logs hear of it once");
  assert.match(log.mock.calls[0].arguments[0], /left out "openai\/gpt-6\.2-sol", "xai\/grok-5 2\/10", "google\/gemini-4-hydrogen 0\/7\.5", "openai\/gpt-6-luna 1\/5"\./);
});

test("each maker is asked in its own format, alone, and nobody keeps the texts", async () => {
  const schema = (rule = {}) => ({ type: "object", properties: {}, ...rule });
  const question = { system: "Translate.", user: "[1]", schema, maxTokens: 700 };
  const strict = { type: "object", properties: {}, additionalProperties: false };
  const inputs = {
    anthropic: { system: "Translate.", messages: [{ role: "user", content: "[1]" }], output_config: { effort: "low", format: { type: "json_schema", schema: strict } }, max_tokens: 700 },
    openai: {
      instructions: "Translate.",
      input: "[1]",
      text: { format: { type: "json_schema", name: "translations", strict: true, schema: strict } },
      reasoning: { effort: "medium" },
      max_output_tokens: 700,
      store: false,
      prompt_cache_options: { mode: "explicit" },
    },
    google: {
      systemInstruction: { parts: [{ text: "Translate." }] },
      contents: [{ role: "user", parts: [{ text: "[1]" }] }],
      generationConfig: { responseMimeType: "application/json", responseSchema: { type: "object", properties: {} }, thinkingConfig: { thinkingLevel: "LOW" }, maxOutputTokens: 700 },
    },
  };
  const providers = { anthropic: "anthropic", openai: "openai", google: "google-vertex-ai" };
  for (const model of ALL) {
    const { id, maker } = model;
    const seen = [];
    const ask = (answer) => askFrontier(async (...args) => (seen.push(args), answer), "main", model, question);
    assert.equal(await ask(ANSWERS[maker]('{"a":1}')), '{"a":1}', `${maker}: the answer without what it thought`);
    assert.deepEqual(seen, [[id, inputs[maker], { gateway: { id: "main", collectLog: false, skipCache: true }, extraHeaders: { "cf-aig-allowed-providers": providers[maker] } }]]);
    assert.equal(mostWritten(inputs[maker]), 700);
    assert.deepEqual(usageOf(ANSWERS[maker]("")), { read: 900, written: 70 }, `${maker}: what it thought costs too`);
    for (const answer of [ANSWERS[maker]("{", CUT_OFF[maker]), {}, null, { error: "no" }]) await assert.rejects(ask(answer), NoAnswer, maker);
  }
  assert.equal(usageOf({ usageMetadata: { promptTokenCount: 5 } }), undefined);
  assert.equal(usageOf({ usage: {} }), undefined);
});

test("only a call that the connection lost may be paid, and an error about the credits speaks for all models", async () => {
  const gateway = Object.assign(new Error("7003: User Input Error"), { name: "AiGatewayError" });
  const policy = [new Error("Spending limit exceeded"), new Error("Access denied by policy")];
  assert.deepEqual([gateway, new Error("AiGatewayError: 2005: Failed to get response from provider"), new Error("2002: The connection failed"), ...policy].map(mayBePaid), [false, false, false, false, false]);
  assert.deepEqual([new Error("Network connection lost."), new Error("internal error; reference = abc"), "connection reset"].map(mayBePaid), [true, true, true]);
  assert.throws(() => JSON.parse('{"content": ['), mayBePaid, "an answer that was cut off on its way");
  const fail = (error) => askFrontier(async () => { throw error; }, "main", ALL[0], { system: "", user: "", schema: () => ({}), maxTokens: 1 });
  const shut = ["2021: Insufficient balance", "2052: Insufficient balance", "AiGatewayError: 2049: Insufficient balance", "2018: Too many requests", "2045: Spend limit exceeded: rule 'daily' (cost limit 5 per 86400s, fixed) for openai openai/gpt-6.2-sol", "2001: Please configure AI Gateway in the Cloudflare dashboard", "Spending limit exceeded"];
  for (const message of shut) await assert.rejects(fail(new Error(message)), GatewayShut, message);
  for (const error of [gateway, policy[1]]) await assert.rejects(fail(error), (e) => e === error);
});

// ---------- who has the last word ----------

const CONTEXT = { source: "en", target: "vi", about: "", terms: [] };
const job = (text, i = 0) => ({ key: `key.${i}`, about: "", text });

// Gemma writes "vi <text>" as a draft and "Gemma <text>" in a second look. `says` has what each maker says to a text:
// a translation, undefined to leave it out, an Error, or how the answer ends instead.
function models(says) {
  const asked = [];
  const run = async (id, input) => {
    const isGemma = id === MODEL;
    const maker = id.split("/")[0];
    const { texts } = JSON.parse(isGemma ? input.messages[1].content : ASKED[maker](input));
    const said = texts.map(({ text, draft }) => (isGemma ? `${draft ? "Gemma" : "vi"} ${text}` : says[maker]?.(text)));
    if (!isGemma) asked.push([maker, texts.map(({ text }) => text)]);
    const error = said.find((it) => it instanceof Error);
    if (error) throw error;
    const text = JSON.stringify({ translations: said.flatMap((it, i) => (typeof it === "string" ? [{ n: texts[i].n, means: "what it means", text: it }] : [])) });
    if (isGemma) return { choices: [{ message: { content: text } }] };
    return ANSWERS[maker](text, said.find((it) => it?.end)?.end);
  };
  return { asked, run, gateway: "default", frontier: ALL };
}
const wordOf = async (ai, jobs, target = "vi") => (await translateTexts(ai, jobs, { ...CONTEXT, target })).map(({ text, read }) => [text, read.model]);

test("the first model has the last word, and the next one where it gives none", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const [claude, gpt, gemini] = ALL.map(({ id }) => id);
  const jobs = [job("Book", 0), job("Charge", 1)];
  const answer = (name) => (text) => `${name} ${text}`;

  const well = models({ anthropic: answer("Claude"), openai: answer("GPT"), google: answer("Gemini") });
  assert.deepEqual(await wordOf(well, jobs), [["Claude Book", claude], ["Claude Charge", claude]]);
  assert.deepEqual(well.asked, [["anthropic", ["Book", "Charge"]]], "one of them is paid for, not three");
  assert.equal(log.mock.callCount(), 0);

  // a refusal, an answer that was cut off, and one text that is left out
  for (const nothing of [{ end: "refusal" }, { end: "max_tokens" }]) {
    const ai = models({ anthropic: () => nothing, openai: (text) => (text === "Book" ? "GPT Book" : undefined), google: answer("Gemini") });
    assert.deepEqual(await wordOf(ai, jobs), [["GPT Book", gpt], ["Gemini Charge", gemini]]);
    assert.deepEqual(ai.asked, [["anthropic", ["Book", "Charge"]], ["openai", ["Book", "Charge"]], ["google", ["Charge"]]]);
  }
  assert.deepEqual(log.mock.calls.slice(0, 2).map(({ arguments: [line] }) => line), [`${claude} did not look at 2 translations: it gave no answer (refusal)`, `${gpt} did not look at 1 translations: it left them out`]);

  // when none of them says anything, Gemma looks at what is worth it, and the drafts stay
  const seen = { ...job("Charge", 1), seen: ["A button."] };
  const silent = models({ anthropic: () => ({ end: "refusal" }), openai: () => new Error("Network connection lost."), google: () => ({ end: "SAFETY" }) });
  assert.deepEqual(await wordOf(silent, [jobs[0], seen]), [["vi Book", MODEL], ["Gemma Charge", MODEL]]);
  assert.deepEqual(silent.asked.map(([maker]) => maker), ["anthropic", "openai", "google"]);
});

test("the forms of a plural are of one model", async (t) => {
  t.mock.method(console, "error", () => {});
  const plural = job("{count, plural, one {{count} booking} other {{count} bookings}}", 0);
  // Claude leaves one form out, and calls the thing by another name than GPT does
  const ai = models({ anthropic: (text) => (/bookings/.test(text) ? undefined : text.replace("booking", "Reservierung")), openai: (text) => text.replace(/bookings?/, "Bestellung") });
  const [[said, model], [other, first]] = await wordOf(ai, [plural, job("A booking", 1)], "de");
  assert.deepEqual([said.match(/Reservierung/g), said.match(/Bestellung/g)?.length, model], [null, 2, of("openai").id], said);
  assert.deepEqual([other, first], ["A Reservierung", of("anthropic").id], "what else it said stands");
  const [, asked] = ai.asked;
  assert.deepEqual([asked[0], asked[1].length, asked[1].includes("A booking")], ["openai", 2, false], JSON.stringify(ai.asked));
});

test("a plural that no model settled as a whole stays the draft, and is not said to be of one", async (t) => {
  t.mock.method(console, "error", () => {});
  const plural = job("{count, plural, one {{count} booking} other {{count} bookings}}", 9);
  const isDraft = ([text, model], why) => assert.deepEqual([text.includes("vi "), /Claude|GPT/.test(text), model], [true, false, MODEL], `${why}: ${text}`);
  const by = (name) => (text) => text.replace(/\p{L}+/gu, name);
  const isMany = (text) => /bookings/.test(text);

  // Claude has a word for one form only, and GPT lets that one stand and changes the other
  const half = models({ anthropic: (text) => (isMany(text) ? undefined : by("Claude")(text)), openai: (text) => (isMany(text) ? by("GPT")(text) : "") });
  isDraft((await wordOf(half, [plural], "de"))[0], "one form each");

  // eight texts and the six forms of Arabic are two calls: Claude answers the first, and GPT the other
  const rides = Array.from({ length: 8 }, (_, i) => job(`Ride ${"abcdefgh"[i]}`, i));
  for (const [why, claude, gpt] of [["both change it", by("Claude"), by("GPT")], ["both let it stand", () => "", () => ""]]) {
    const ai = models({ openai: gpt });
    const run = ai.run;
    ai.run = (id, input) => {
      if (!id.startsWith("anthropic/")) return run(id, input);
      const { texts } = JSON.parse(ASKED.anthropic(input));
      if (texts.length < 12) return ANSWERS.anthropic("", "refusal");
      return ANSWERS.anthropic(JSON.stringify({ translations: texts.map(({ n, text }) => ({ n, means: "x", text: claude(text) })) }));
    };
    isDraft((await wordOf(ai, [...rides, plural], "ar")).at(-1), why);
    assert.ok(ai.asked.some(([maker, texts]) => maker === "openai" && texts.length === 2), JSON.stringify(ai.asked));
  }
});

test("a model that fails is not asked again, and without credits none is", async (t) => {
  t.mock.method(console, "error", () => {});
  // more texts than are asked for at once
  const jobs = Array.from({ length: 200 }, (_, i) => job(`Book the ride ${i}`, i));
  const count = (ai, maker) => ai.asked.filter(([it]) => it === maker).length;
  const down = models({ anthropic: () => new Error("2002: Model execution failed"), openai: (text) => text.replace("Book the ride", "Đặt chuyến") });
  const said = await wordOf(down, jobs);
  assert.ok(said.every(([text, model], i) => text === `Đặt chuyến ${i}` && model === of("openai").id), JSON.stringify(said.find(([, model]) => model !== of("openai").id)));
  assert.ok(count(down, "anthropic") <= 5, `${count(down, "anthropic")} calls`);
  assert.equal(count(down, "google"), 0);

  for (const message of ["2021: Insufficient balance", "2049: Insufficient balance", "Spending limit exceeded"]) {
    const broke = models({ anthropic: () => new Error(message) });
    assert.ok((await wordOf(broke, jobs)).every(([text]) => text.startsWith("vi ")));
    assert.ok(broke.asked.length <= 5, `${broke.asked.length} calls`);
    assert.deepEqual([count(broke, "openai"), count(broke, "google")], [0, 0], "they are paid from the same credits");
  }
});
