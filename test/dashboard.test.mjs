// Dashboard helpers that need no browser: language detection for imported files, the code
// snippets the dashboard shows, and the plan, price and plan-limit helpers of the billing pages.
// They run in Node directly, without the test server.
import { test } from "node:test";
import assert from "node:assert/strict";

// snippets read the instance origin from location, as in the browser
globalThis.location = { origin: "https://locodeck.test" };
const { sdkSnippet, agentSetupPrompt } = await import("../public/js/snippets.js");
const { detectLanguage } = await import("../public/js/views/io.js");
const plans = await import("../public/js/plans.js");
const { errorDetail, errorState } = await import("../public/js/ui/widgets.js");
const { portalButton } = await import("../public/js/views/billing.js");

// the API error envelope as api.js turns it into an error: { status, code, details }
function apiError(message, code, status, details) {
  return Object.assign(new Error(message), { status, code, details });
}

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

test("prices read from the currency's smallest unit and drop decimals only when whole", () => {
  const { formatMoney, priceParts, priceLabel } = plans;
  assert.equal(formatMoney(900, "usd"), "$9");
  assert.equal(formatMoney(2900, "USD"), "$29");
  assert.equal(formatMoney(999, "usd"), "$9.99");
  assert.equal(formatMoney(950, "usd"), "$9.50");
  assert.equal(formatMoney(6000, "usd"), "$60");
  // zero-decimal currencies are whole units already
  assert.equal(formatMoney(1000, "jpy"), "¥1,000");
  // an unknown or missing currency shows the number, never a made-up symbol
  assert.equal(formatMoney(900, "not-a-currency"), "9");
  assert.equal(formatMoney(950, undefined), "9.50");
  assert.equal(formatMoney("abc", "usd"), "");

  assert.deepEqual(priceParts({ amount: 900, currency: "usd", interval: "month" }), { amount: "$9", period: "a month" });
  assert.deepEqual(priceParts({ amount: 0, currency: "usd", interval: "month" }), { amount: "$0", period: "" });
  assert.equal(priceLabel({ amount: 2900, currency: "usd", interval: "year" }), "$29 a year");
  // a credit pack is paid once
  assert.equal(priceLabel({ amount: 500, currency: "usd", interval: null }), "$5");
  assert.equal(priceParts(null), null);
  assert.equal(priceLabel(null), "");
});

test("unlimited figures read as Unlimited, and usage stays between 0 and 100 percent", () => {
  const { limitLabel, isUnlimited, usagePercent, usageTone, usageBar } = plans;
  assert.equal(limitLabel(null), "Unlimited");
  assert.equal(limitLabel(-1), "Unlimited", "the stored form of unlimited");
  assert.equal(limitLabel(20000), "20,000");
  assert.equal(limitLabel(1), "1");
  assert.equal(limitLabel(0), "0");
  assert.equal(limitLabel(undefined), "Unknown", "a missing figure is not unlimited");
  assert.equal(limitLabel("abc"), "Unknown");
  assert.ok(isUnlimited(null) && !isUnlimited(undefined) && !isUnlimited(0));

  assert.equal(usagePercent(5000, 20000), 25);
  assert.equal(usagePercent(25000, 20000), 100, "over the limit fills the bar, no further");
  assert.equal(usagePercent(-3, 100), 0);
  assert.equal(usagePercent(0, 0), 100, "a limit of nothing is full");
  assert.equal(usagePercent(5000, null), null);
  assert.equal(usagePercent(5000, undefined), null);

  assert.equal(usageTone(50), "");
  assert.equal(usageTone(80), "warning");
  assert.equal(usageTone(100), "danger");
  assert.equal(usageTone(null), "");
  assert.equal(String(usageBar(null, "unlimited")), "", "an unlimited figure gets no bar");
  const bar = String(usageBar(87.1, "87% of the words limit used"));
  assert.match(bar, /cov__seg--warning/);
  assert.match(bar, /width:87\.10%/);
  assert.match(bar, /aria-label="87% of the words limit used"/);
});

test("a plan_limit error is known by its code and offers the way to the billing page", () => {
  const { isPlanLimit, planLimitTitle, BILLING_HREF } = plans;
  const details = { limit: "words", plan: "free", used: 19990, allowed: 20000, needed: 400, upgrade_url: "https://locodeck.test/#/billing" };
  const limited = apiError("This change would store more words than the Free plan allows.", "plan_limit", 402, details);
  assert.equal(BILLING_HREF, "#/billing");
  assert.ok(isPlanLimit(limited));
  assert.ok(!isPlanLimit(apiError("Too many requests", "rate_limited", 429)));
  assert.ok(!isPlanLimit(apiError("Payment required", "http", 402)), "the code decides, not the status alone");
  assert.ok(!isPlanLimit("plan_limit") && !isPlanLimit(null));

  assert.equal(planLimitTitle(limited), "Word limit reached");
  assert.equal(planLimitTitle({ code: "plan_limit", details: { limit: "credits" } }), "Not enough AI credits");
  assert.equal(planLimitTitle({ code: "plan_limit", details: { limit: "api_keys" } }), "API key limit reached");
  assert.equal(planLimitTitle({ code: "plan_limit" }), "Plan limit reached");

  // callouts and dialog errors: title, message and the Upgrade action
  const callout = String(errorDetail(limited));
  assert.match(callout, /Word limit reached/);
  assert.match(callout, /<a class="btn btn--primary btn--sm" href="#\/billing">Upgrade<\/a>/);
  // a field error keeps to one line with a link
  assert.match(String(errorDetail(limited, { inline: true })), /allows\. <a href="#\/billing">Upgrade<\/a>$/);
  // other errors and plain messages stay as they were, escaped
  assert.equal(String(errorDetail(apiError("Bad <input>", "validation", 400))), "Bad &lt;input&gt;");
  assert.equal(String(errorDetail("Choose at least one scope.")), "Choose at least one scope.");
  assert.ok(!String(errorDetail(apiError("Nope", "forbidden", 403))).includes("Upgrade"));

  const state = String(errorState(limited));
  assert.match(state, /Word limit reached/);
  assert.match(state, /href="#\/billing">Upgrade</);
  assert.match(state, /data-action="retry"/);
  assert.ok(!String(errorState(apiError("Server error", "internal", 500))).includes("Upgrade"));
});

test("custom limits typed by an admin are whole numbers, and empty means unlimited", () => {
  const { parseLimitInput, parseWholeNumber } = plans;
  assert.equal(parseLimitInput(""), null);
  assert.equal(parseLimitInput("   "), null);
  assert.equal(parseLimitInput(null), null);
  assert.equal(parseLimitInput("500000"), 500000);
  assert.equal(parseLimitInput("500,000"), 500000);
  assert.equal(parseLimitInput(" 1 000 000 "), 1000000);
  assert.equal(parseLimitInput("0"), 0);
  for (const bad of ["-5", "1.5", "1e6", "ten", "99999999999999999999"]) assert.throws(() => parseLimitInput(bad), RangeError, bad);
  assert.equal(parseWholeNumber("5,000"), 5000);
  assert.ok(Number.isNaN(parseWholeNumber("")));
  assert.ok(Number.isNaN(parseWholeNumber("-1")));
});

test("addresses from the API are followed only with web schemes, and contact links may also mail", () => {
  const { safeUrl, contactUrl } = plans;
  assert.equal(safeUrl("https://sandbox.polar.sh/checkout/abc"), "https://sandbox.polar.sh/checkout/abc");
  assert.equal(safeUrl("http://127.0.0.1:8790/checkout/abc"), "http://127.0.0.1:8790/checkout/abc");
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(safeUrl("data:text/html,hi"), "");
  assert.equal(safeUrl("/relative"), "");
  assert.equal(safeUrl(undefined), "");
  assert.equal(safeUrl("mailto:sales@example.test"), "", "a payment page is never an email");
  assert.equal(contactUrl("mailto:sales@example.test"), "mailto:sales@example.test");
  assert.equal(contactUrl("https://example.test/contact"), "https://example.test/contact");
  assert.equal(contactUrl("javascript:alert(1)"), "");
});

test("a payment counts as confirmed when the plan, the subscription or purchased credits change, not when credits are spent", () => {
  const { billingChanged } = plans;
  const base = {
    plan: { id: "free", name: "Free" },
    credits: { plan_left: 80, plan_allowance: 100, purchased: 0, period_end: "2027-01-01T00:00:00Z" },
    usage: { words: 100 },
    subscription: null,
  };
  const copy = (patch) => ({ ...structuredClone(base), ...patch });
  assert.equal(billingChanged(base, structuredClone(base)), false);
  assert.equal(billingChanged(base, copy({ usage: { words: 900 } })), false, "words written meanwhile");
  assert.equal(billingChanged(base, copy({ credits: { ...base.credits, plan_left: 10 } })), false, "credits spent meanwhile");
  assert.equal(billingChanged(base, copy({ credits: { ...base.credits, purchased: 5000 } })), true, "a credit pack");
  assert.equal(billingChanged(base, copy({ plan: { id: "plus", name: "Plus" } })), true, "a new plan");
  const sub = { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: "2027-01-19T00:00:00Z" };
  assert.equal(billingChanged(base, copy({ subscription: sub })), true, "a new subscription");
  const subscribed = copy({ subscription: sub });
  assert.equal(billingChanged(subscribed, copy({ subscription: { ...sub, plan: "pro" } })), true, "a switch");
  assert.equal(billingChanged(subscribed, copy({ subscription: { ...sub, cancel_at_period_end: true } })), true, "a cancellation");
  assert.equal(billingChanged(null, base), false);
});

test("the billing page offers the customer portal whenever the API says the account has one, subscribed or not", () => {
  const live = { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: "2027-01-19T00:00:00Z" };
  assert.equal(String(portalButton({ portal: false, subscription: null })), "");
  assert.equal(String(portalButton({ subscription: null })), "", "no button without the API's word for it");
  const subscribed = String(portalButton({ portal: true, subscription: live }));
  assert.match(subscribed, /<button type="button" class="btn" data-action="portal">/);
  assert.match(subscribed, /<span>Manage subscription<\/span>/);
  // credit packs bought without a subscription, or after it ended: the portal keeps their invoices
  for (const subscription of [null, { ...live, status: "canceled" }]) {
    const packs = String(portalButton({ portal: true, subscription }));
    assert.match(packs, /data-action="portal"/, JSON.stringify(subscription));
    assert.match(packs, /<span>Invoices and payments<\/span>/);
  }
});

test("a plan card shows the live price, Unlimited and Custom limits, and escapes what the API names", () => {
  const { planCard } = plans;
  const pro = String(planCard({ id: "pro", name: "Pro", price: { amount: 2900, currency: "usd", interval: "month" }, words: null, monthly_credits: 10000, api_keys_per_project: null }));
  assert.match(pro, /<span class="plan__amount">\$29<\/span><span class="plan__period">a month<\/span>/);
  assert.match(pro, /<dt>Words stored<\/dt><dd>Unlimited<\/dd>/);
  assert.match(pro, /<dt>AI credits a month<\/dt><dd>10,000<\/dd>/);
  assert.match(pro, /Every feature included/);
  assert.ok(!pro.includes("Current plan"));

  const enterprise = String(planCard({ id: "enterprise", name: "Enterprise", price: null, words: null, monthly_credits: null, api_keys_per_project: null }, { level: 3 }));
  assert.match(enterprise, /<h3 class="plan__name"/);
  assert.match(enterprise, /Contact us/);
  assert.equal(enterprise.match(/<dd>Custom<\/dd>/g).length, 3, "an admin sets Enterprise limits per account");

  const current = String(planCard({ id: "plus", name: "Plus <b>", price: null, words: 100000 }, { current: true }));
  assert.match(current, /plan--current/);
  assert.match(current, /Current plan/);
  assert.match(current, /Plus &lt;b&gt;/);
  assert.match(current, /Price not available/);
  assert.ok(!String(planCard({ id: "plus", name: "Plus" }, { current: true, badge: false })).includes("Current plan"));
});
