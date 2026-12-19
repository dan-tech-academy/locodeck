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

test("an exact locale in the name wins, and a region or script is never taken for a language", () => {
  // a whole dot segment that is a project tag beats a partial match elsewhere in the name
  assert.equal(detectLanguage("en_US.fr.po", ["en", "fr"]), "fr");
  assert.equal(detectLanguage("fr.en_US.po", ["en", "fr"]), "fr");
  // Canadian English, Brazilian Portuguese and Swiss French name no Catalan, Breton or Chamorro
  assert.equal(detectLanguage("en-CA.json", ["ca", "vi"]), null);
  assert.equal(detectLanguage("en_ca.json", ["ca", "vi"]), null);
  assert.equal(detectLanguage("pt-br.json", ["br", "en"]), null);
  assert.equal(detectLanguage("messages_fr_CH.json", ["ch", "en"]), null);
  assert.equal(detectLanguage("zh_Hant_TW.json", ["tw", "en"]), null);
  // falling back toward the language
  assert.equal(detectLanguage("messages_fr_CA.json", ["fr", "fr-CA", "ca"]), "fr-CA");
  assert.equal(detectLanguage("messages_fr_CA.json", ["fr", "ca"]), "fr");
  assert.equal(detectLanguage("es-419.json", ["es", "en"]), "es");
  // a language inside a longer name, in either case
  assert.equal(detectLanguage("app_en.arb", ["en", "vi"]), "en");
  assert.equal(detectLanguage("messages_EN.json", ["en", "vi"]), "en");
  assert.equal(detectLanguage("values-fr-rCA/strings.xml", ["fr", "en"]), "fr");
  // after a short word that is no language, an upper-case code is the language, not a region
  assert.equal(detectLanguage("app_FR.json", ["en", "fr"]), "fr");
  assert.equal(detectLanguage("web-DE.json", ["en", "de"]), "de");
  assert.equal(detectLanguage("ios_ES_MX.json", ["en", "es"]), "es");
  // a three-letter language before its region is still one
  assert.equal(detectLanguage("fil_PH.json", ["en", "fil"]), "fil");
  assert.equal(detectLanguage("fil_PH.json", ["en", "ph"]), null);
  assert.equal(detectLanguage("xyz_DE.json", ["en", "de", "xyz"]), "xyz");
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

test("the agent setup prompt holds no key, pins the sign-in, the link and the MCP server to its instance, and names the file format", () => {
  const prompt = agentSetupPrompt({
    origin: "https://locodeck.test",
    project: { slug: "my-app", name: "My app", base_language: "en", languages: [{ tag: "en", is_base: true }] },
  });
  assert.ok(!/ldk_|--api-key|--token|--password/.test(prompt), "the prompt holds no secret and asks for none");
  // the agent asks for access, then waits for the owner's approval in the browser
  assert.match(prompt, /^ {3}locodeck login --project my-app --base-url https:\/\/locodeck\.test$/m);
  assert.match(prompt, /^ {3}locodeck login --project my-app --base-url https:\/\/locodeck\.test --wait$/m);
  assert.match(prompt, /^ {3}locodeck init --project my-app --base-url https:\/\/locodeck\.test --dir <folder> --format <format>$/m);
  // the commands that run before the repository is linked name the instance themselves
  const unlinked = prompt.match(/locodeck (login|init|mcp) --[^\n]*/g);
  assert.equal(unlinked.length, 6, unlinked.join("\n"));
  for (const command of unlinked) assert.match(command, / --base-url https:\/\/locodeck\.test(?=\s|\.\s|\.?$)/, command);
  for (const line of prompt.split("\n").filter((l) => /^ {3}(Cursor|VS Code) /.test(l))) {
    const config = JSON.parse(line.slice(line.indexOf("{")));
    const server = (config.mcpServers || config.servers).locodeck;
    assert.deepEqual(server.args, ["mcp", "--project", "my-app", "--base-url", "https://locodeck.test"]);
  }
  assert.match(prompt, /locodeck push --file <path> --lang <tag> --format <format>/);
  assert.match(prompt, /Gettext plural entries/);
});
