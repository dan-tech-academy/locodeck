// Dashboard helpers that need no browser: language detection for imported files and the code
// snippets the dashboard shows. They run in Node directly, without the test server.
import { test } from "node:test";
import assert from "node:assert/strict";

// snippets read the instance origin from location, as in the browser
globalThis.location = { origin: "https://locodeck.test" };
const { sdkSnippet, agentSetupPrompt } = await import("../public/js/snippets.js");
const { detectLanguage } = await import("../public/js/views/io.js");

test("an imported file's name picks the most specific project language", () => {
  const tags = ["en", "en-GB", "de", "ch", "fr", "pt-BR", "zh-Hant", "vi"];
  const cases = {
    "en_GB.json": "en-GB",
    "en-gb.json": "en-GB",
    "de_CH.json": "de",
    "pt_BR.json": "pt-BR",
    "messages_fr.json": "fr",
    "messages.fr.json": "fr",
    "fr/messages.json": "fr",
    "app_en_GB.json": "en-GB",
    "zh-Hant-TW.json": "zh-Hant",
    "en-US.json": "en",
    "VI.json": "vi",
    "strings.xml": null,
  };
  for (const [name, tag] of Object.entries(cases)) assert.equal(detectLanguage(name, tags), tag, name);
  // a regional tag the project lacks falls back to its language, not to the region
  assert.equal(detectLanguage("pt_PT.json", ["pt", "en"]), "pt");
});

test("the SDK snippet escapes the sample key and text, and names a namespace other than default", () => {
  const snippet = sdkSnippet("my-app", "vi", 'a"b<c>', "</script><b>&'", "errors");
  assert.ok(snippet.includes('<span data-lk="a&quot;b&lt;c&gt;">&lt;/script&gt;&lt;b&gt;&amp;&#39;</span>'), snippet);
  assert.ok(snippet.includes('    namespace: "errors",'), snippet);
  assert.ok(snippet.includes('    project: "my-app",'), snippet);
  assert.ok(snippet.includes('baseUrl: "https://locodeck.test"'), snippet);
  // a slug or tag cannot end the inline script
  const hostile = sdkSnippet("x</script>", "vi\u2028");
  assert.ok(!hostile.includes("x</script>"), hostile);
  assert.ok(hostile.includes('"x\\u003c/script>"') && hostile.includes('"vi\\u2028"'), hostile);
  // the default namespace is what the SDK loads anyway
  assert.ok(!sdkSnippet("my-app", "vi", "k", "t").includes("namespace:"));
});

test("the agent setup prompt pins the key to its instance and names the file format", () => {
  const prompt = agentSetupPrompt({
    origin: "https://locodeck.test",
    project: { slug: "my-app", name: "My app", base_language: "en", languages: [{ tag: "en", is_base: true }] },
    key: "ldk_prj_example",
  });
  assert.match(prompt, /locodeck login --api-key ldk_prj_example --project my-app --base-url https:\/\/locodeck\.test$/m);
  assert.match(prompt, /locodeck push --file <path> --lang <tag> --format <format>/);
  assert.match(prompt, /Gettext plural entries/);
});
