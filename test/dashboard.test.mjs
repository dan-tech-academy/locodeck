// Dashboard helpers that need no browser: language detection for imported files, the code
// snippets the dashboard shows, the plan, price and plan-limit helpers of the billing pages, and
// the team and seat helpers. They run in Node directly, without the test server.
import { test } from "node:test";
import assert from "node:assert/strict";

// snippets read the instance origin from location, as in the browser
globalThis.location = { origin: "https://locodeck.test" };
const { sdkSnippet, agentSetupPrompt } = await import("../public/js/snippets.js");
const { detectLanguage } = await import("../public/js/views/io.js");
const plans = await import("../public/js/plans.js");
const team = await import("../public/js/team.js");
const { errorDetail, errorState, isSeatSuspended } = await import("../public/js/ui/widgets.js");
const { portalButton, seatsPanel, seatFormState, seatChange, seatsAfterConflict } = await import("../public/js/views/billing.js");
const { seatsCell } = await import("../public/js/views/admin.js");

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

// ---------- teams and seats ----------

const usd = (amount, interval = "month") => ({ amount, currency: "usd", interval });
const seatPlans = [
  { id: "free", name: "Free", price: usd(0), seat_price: null },
  { id: "plus", name: "Plus", price: usd(900), seat_price: usd(900) },
  { id: "pro", name: "Pro", price: usd(2900), seat_price: usd(900) },
  { id: "enterprise", name: "Enterprise", price: null, seat_price: null },
];

test("the seats line reads in use of allowed, and Unlimited without a limit", () => {
  const { seatSummary } = plans;
  assert.equal(seatSummary({ allowed: 3, used: 2 }), "2 of 3 seats in use");
  assert.equal(seatSummary({ allowed: 1, used: 1 }), "1 of 1 seat in use");
  assert.equal(seatSummary({ allowed: 0, used: 0 }), "No seats", "Free sells none");
  assert.equal(seatSummary({ allowed: 0, used: 2 }), "No seats, 2 in use", "after a downgrade");
  assert.equal(seatSummary({ allowed: 1200, used: 1000 }), "1,000 of 1,200 seats in use");
  // billing off, Enterprise, or an admin's unlimited override
  assert.equal(seatSummary({ allowed: null, used: 5 }), "Unlimited seats");
  assert.equal(seatSummary({ allowed: -1, used: 5 }), "Unlimited seats");
  assert.equal(seatSummary({ used: 2 }), "2 seats in use", "a missing allowance is not unlimited");
});

test("a seat count is a whole number up to the maximum and never below the seats in use", () => {
  const { readSeatCount, MAX_SEATS } = plans;
  assert.deepEqual(readSeatCount("3", { used: 2 }), { seats: 3, error: "" });
  assert.deepEqual(readSeatCount(" 1,000 ", { used: 0 }), { seats: 1000, error: "" });
  assert.deepEqual(readSeatCount("0"), { seats: 0, error: "" });
  assert.equal(MAX_SEATS, 1000);
  for (const bad of ["", "abc", "-1", "2.5", "1001"]) {
    const r = readSeatCount(bad);
    assert.equal(r.seats, null, bad);
    assert.match(r.error, /whole number of seats from 0 to 1,000/, bad);
  }
  const low = readSeatCount("1", { used: 2 });
  assert.equal(low.seats, 1);
  assert.match(low.error, /^2 seats are in use\. Remove someone or cancel a pending invite on the Team page before lowering seats to 1\.$/);
  assert.match(readSeatCount("0", { used: 1 }).error, /^1 seat is in use\./);
});

test("the monthly price adds the plan, which holds the owner's seat, and each member seat", () => {
  const { seatTotal, seatChargeLabel } = plans;
  assert.deepEqual(seatTotal(usd(900), usd(900), 3), { plan: 900, seats: 2700, total: 3600, currency: "usd", interval: "month" });
  assert.equal(seatChargeLabel("Plus", usd(900), usd(900), 3), "Plus $9 + 3 seats $27 = $36 a month");
  assert.equal(seatChargeLabel("Pro", usd(2900), usd(900), 1), "Pro $29 + 1 seat $9 = $38 a month");
  assert.equal(seatChargeLabel("Plus", usd(900), usd(900), 0), "Plus $9 + 0 seats $0 = $9 a month");
  // prices that cannot be added up give no line rather than a wrong one
  assert.equal(seatChargeLabel("Plus", usd(900), null, 3), "");
  assert.equal(seatChargeLabel("Plus", usd(900), { amount: 900, currency: "eur", interval: "month" }, 3), "");
  assert.equal(seatChargeLabel("Plus", usd(900), usd(900, "year"), 3), "");
  assert.equal(seatChargeLabel("Plus", usd(900), usd(900), -1), "");
  assert.equal(seatChargeLabel("Plus", usd(900), usd(900), 1.5), "");
});

test("Plus and Pro cards say what each invited person costs, and other plans say nothing", () => {
  const { seatPriceLabel, planCard } = plans;
  assert.equal(seatPriceLabel(usd(900)), "+ $9 per seat a month for each person you invite");
  assert.equal(seatPriceLabel({ amount: 950, currency: "usd", interval: null }), "+ $9.50 per seat for each person you invite");
  assert.equal(seatPriceLabel(null), "");
  const plus = String(planCard(seatPlans[1]));
  assert.match(plus, /<p class="plan__seats">\+ \$9 per seat a month for each person you invite<\/p>/);
  assert.match(plus, /<span class="plan__amount">\$9<\/span>/);
  assert.ok(!String(planCard(seatPlans[0])).includes("plan__seats"), "Free sells no seats");
  assert.ok(!String(planCard({ ...seatPlans[3], seat_price: usd(900) })).includes("plan__seats"), "an admin sets Enterprise seats");
});

test("a seats refusal offers seats on Plus and Pro and an upgrade on Free", () => {
  const { planLimitTitle, planLimitActionLabel } = plans;
  const full = apiError("All 3 seats are in use. Add a seat on the Billing page or cancel a pending invite.", "plan_limit", 402, {
    limit: "seats",
    plan: "plus",
    used: 3,
    allowed: 3,
    needed: 1,
    upgrade_url: "https://locodeck.test/#/billing",
  });
  const free = apiError("Inviting people needs the Plus or Pro plan.", "plan_limit", 402, { limit: "seats", plan: "free", used: 0, allowed: 0, needed: 1 });
  assert.equal(planLimitTitle(full), "No seat available");
  assert.equal(planLimitActionLabel(full), "Add seats");
  assert.equal(planLimitActionLabel(free), "Upgrade");
  assert.equal(planLimitActionLabel({ code: "plan_limit", details: { limit: "words", plan: "plus" } }), "Upgrade");
  const callout = String(errorDetail(full));
  assert.match(callout, /No seat available/);
  assert.match(callout, /All 3 seats are in use\./);
  assert.match(callout, /<a class="btn btn--primary btn--sm" href="#\/billing">Add seats<\/a>/);
  assert.match(String(errorDetail(free)), /href="#\/billing">Upgrade<\/a>/);
  assert.match(String(errorDetail(full, { inline: true })), /<a href="#\/billing">Add seats<\/a>$/);
  assert.match(String(errorState(full)), /href="#\/billing">Add seats</);
});

test("a paused project shows the server's explanation and the way back, not a generic error", () => {
  const paused = apiError(
    "Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.",
    "seat_suspended",
    403,
  );
  assert.ok(isSeatSuspended(paused));
  assert.ok(!isSeatSuspended(apiError("Only the project's owner can rename it", "forbidden", 403)));
  assert.ok(!isSeatSuspended(null));
  const state = String(errorState(paused));
  assert.match(state, /<p class="empty__title">Access paused<\/p>/);
  assert.match(state, /its owner&#39;s plan has fewer seats than people on the team\. Ask the owner to add a seat\./);
  assert.match(state, /href="#\/projects">Go to projects</);
  assert.match(state, /data-action="retry"/);
  assert.ok(!state.includes("This page could not load"));
  assert.ok(!state.includes("#/billing"), "a member cannot add seats to the owner's plan");
});

test("an admin's seat limit is empty for the plan's own, -1 for unlimited, or a whole number", () => {
  const { parseSeatsOverride, seatsOverrideValue } = plans;
  assert.equal(parseSeatsOverride(""), null);
  assert.equal(parseSeatsOverride("  "), null);
  assert.equal(parseSeatsOverride(undefined), null);
  assert.equal(parseSeatsOverride("-1"), -1);
  assert.equal(parseSeatsOverride(" -1 "), -1);
  assert.equal(parseSeatsOverride("0"), 0);
  assert.equal(parseSeatsOverride("1,000"), 1000);
  for (const bad of ["-2", "1.5", "ten", "unlimited"]) assert.throws(() => parseSeatsOverride(bad), RangeError, bad);
  assert.equal(seatsOverrideValue(null), "");
  assert.equal(seatsOverrideValue(undefined), "");
  assert.equal(seatsOverrideValue(-1), "-1");
  assert.equal(seatsOverrideValue(0), "0");
  assert.equal(seatsOverrideValue(12), "12");
});

test("projects say whether the user owns them or works in them for their owner", () => {
  const { roleLabel, isMemberProject, ownedProjects, personLabel, projectNames, inviteTitle } = team;
  assert.equal(roleLabel({ role: "owner", owner: { id: "u1", name: "Me" } }), "Owner");
  assert.equal(roleLabel({ slug: "old" }), "Owner", "a project listed without a role is the user's own");
  assert.equal(roleLabel({ role: "member", owner: { id: "u2", name: "Dan" } }), "Member, owned by Dan");
  assert.equal(roleLabel({ role: "member", owner: { id: "u2", name: "  " } }), "Member");
  assert.ok(isMemberProject({ role: "member" }) && !isMemberProject({ role: "owner" }) && !isMemberProject(null));
  const list = [{ slug: "a", role: "owner" }, { slug: "b", role: "member" }, { slug: "c" }];
  assert.deepEqual(ownedProjects(list).map((p) => p.slug), ["a", "c"]);
  assert.deepEqual(ownedProjects(undefined), []);

  assert.equal(personLabel({ name: "Minh", email: "minh@example.test" }), "Minh");
  assert.equal(personLabel({ name: "", email: "lan@example.test" }), "lan@example.test");
  assert.equal(projectNames([{ slug: "app-mobile", name: "App mobile" }, { slug: "web", name: "" }]), "App mobile, web");
  assert.equal(projectNames([]), "No projects");
  assert.equal(inviteTitle({ owner: { name: "Dan", email: "dan@example.test" }, projects: [{ slug: "a" }, { slug: "b" }] }), "Dan invited you to 2 projects");
  assert.equal(inviteTitle({ owner: { name: "", email: "dan@example.test" }, projects: [{ slug: "a" }] }), "dan@example.test invited you to 1 project");
  assert.equal(inviteTitle({ owner: { name: "Dan" }, projects: [] }), "Dan invited you to their team");
});

test("an invite link carries its secret, which the invite page reads and keeps through signing in", async () => {
  const { inviteLink, inviteToken, invitePage } = team;
  const { parseHash, safeNext } = await import("../public/js/router.js");
  const url = "https://locodeck.test/#/invites/inv1?t=Zk3tQ8vYw1Hn6RbXc2LmP9sJd4GfA7eUo5KiT0yNqWz";
  assert.equal(inviteLink({ id: "inv1", url }), url);
  assert.equal(inviteLink({ id: "inv2" }), "", "no link without the API's url: the ID alone accepts nothing");
  assert.equal(inviteLink({}), "");

  // the hash router keeps the secret in the query of the invite page
  const { path, query } = parseHash(new URL(url).hash);
  assert.equal(path, "/invites/inv1");
  assert.equal(inviteToken(query), "Zk3tQ8vYw1Hn6RbXc2LmP9sJd4GfA7eUo5KiT0yNqWz");
  assert.equal(inviteToken(new URLSearchParams("")), "", "opened from the banner or the list");
  assert.equal(inviteToken(undefined), "");

  // signing in and coming back leads to the same page, secret included
  const back = invitePage("inv1", "a-b_c");
  assert.equal(back, "#/invites/inv1?t=a-b_c");
  assert.equal(safeNext(decodeURIComponent(encodeURIComponent(back))), back);
  assert.equal(invitePage("a b"), "#/invites/a%20b");
});

test("a key or webhook a member created names them, and a paused one says why it does nothing", () => {
  const { creatorLabel, pausedReason } = team;
  const byAna = { created_by: { id: "u2", name: "Ana" }, paused: true };
  assert.equal(creatorLabel(byAna), "Created by Ana");
  assert.equal(creatorLabel({ created_by: null }), "");
  assert.equal(creatorLabel({}), "");
  assert.equal(pausedReason(byAna, "key"), "Requests with it are refused while Ana has no access to this project.");
  assert.equal(pausedReason(byAna, "webhook"), "Nothing is delivered to it while Ana has no access to this project.");
  assert.equal(pausedReason({ created_by: null }, "key"), "Requests with it are refused while the person who created it has no access to this project.");
});

test("a key or webhook whose creator has no access is on hold, a word the Active switch of webhooks does not use", async () => {
  const { createdCell } = await import("../public/js/views/settings.js");
  const byAna = { created_by: { id: "u2", name: "Ana" }, paused: true };
  for (const [what, reason] of [
    ["key", "Requests with it are refused while Ana has no access to this project."],
    ["webhook", "Nothing is delivered to it while Ana has no access to this project."],
  ]) {
    const cell = String(createdCell("ci", byAna, what));
    assert.match(cell, /<span class="badge badge--warning">On hold<\/span>/, what);
    assert.ok(cell.includes(`<span class="cell-stack__sub">${reason}</span>`), what);
    assert.ok(!/paused/i.test(cell), what);
  }
  const working = String(createdCell("ci", { created_by: { id: "u2", name: "Ana" }, paused: false }, "webhook", "Added today"));
  assert.equal(working, '<span class="cell-stack"><span>ci</span><span class="cell-stack__sub">Added today · Created by Ana</span></span>');
});

test("saving a webhook's events in the Edit dialog sends its URL only when the field was changed", async () => {
  const { webhookPatch } = await import("../public/js/views/settings.js");
  const events = ["key.created", "key.deleted"];
  const hook = { id: "w1", url: "https://hooks.example.test/a" };
  assert.deepEqual(webhookPatch(hook, "https://hooks.example.test/a", events), { events });
  // the URL field drops spaces around a URL stored with them, and that is no change either
  assert.deepEqual(webhookPatch({ ...hook, url: " https://hooks.example.test/a " }, "https://hooks.example.test/a", events), { events });
  assert.deepEqual(webhookPatch(hook, "https://hooks.example.test/b", events), { url: "https://hooks.example.test/b", events });
});

test("an invite opened from its link can be accepted; opened without it, only declined, with how to accept", async () => {
  const { inviteRow } = await import("../public/js/views/invites.js");
  const invite = { id: "inv1", owner: { name: "Dan", email: "dan@example.test" }, projects: [{ slug: "app", name: "App" }], created_at: "2026-12-20T00:00:00Z" };
  const linked = String(inviteRow(invite, { wanted: "inv1", token: "secret" }));
  assert.match(linked, /data-action="accept" data-id="inv1"/);
  assert.match(linked, /data-action="decline" data-id="inv1"/);
  assert.match(linked, /aria-current="true"/);
  assert.ok(!linked.includes("data-needs-link"));

  for (const [options, what] of [
    [{}, "from the banner or the list"],
    [{ wanted: "inv1" }, "a link without its secret"],
    [{ wanted: "inv2", token: "secret" }, "the link of another invite"],
  ]) {
    const row = String(inviteRow(invite, options));
    assert.ok(!row.includes('data-action="accept"'), what);
    assert.match(row, /data-action="decline" data-id="inv1"/, what);
    assert.match(row, /To accept, open the invite link Dan sent you\./, what);
    assert.match(row, /Dan invited you to 1 project/, what);
    assert.match(row, /App/, what);
  }
  // names from the API are escaped
  assert.match(String(inviteRow({ ...invite, owner: { name: "<b>Eve</b>" } })), /&lt;b&gt;Eve&lt;\/b&gt; sent you/);
});

test("the billing page's seats card fits each plan", () => {
  const free = String(seatsPanel({ plan: { id: "free" }, seats: { allowed: 0, used: 0, purchased: 0, for_sale: false } }, seatPlans));
  assert.match(free, /Inviting people into your projects needs the Plus or Pro plan\. Each person you invite then holds a seat, at \$9 a month\./);
  assert.match(free, /data-action="show-plans"/);
  assert.ok(!free.includes("data-seats-form"));
  // after a downgrade the people already on the team are suspended
  assert.match(String(seatsPanel({ plan: { id: "free" }, seats: { allowed: 0, used: 2, purchased: 0, for_sale: false } }, seatPlans)), /No seats, 2 in use.*The people on your team stay suspended until then; nothing is deleted\./s);

  const enterprise = String(seatsPanel({ plan: { id: "enterprise" }, seats: { allowed: 25, used: 4, purchased: 0, for_sale: false } }, seatPlans));
  assert.match(enterprise, /4 of 25 seats in use/);
  assert.match(enterprise, /The instance admin sets the seats/);
  assert.ok(!enterprise.includes("data-seats-form"));
  assert.match(String(seatsPanel({ plan: { id: "enterprise" }, seats: { allowed: null, used: 4 } }, seatPlans)), /Unlimited seats/);

  const account = { plan: { id: "plus" }, subscription: { status: "active" }, seats: { allowed: 3, used: 2, purchased: 3, for_sale: true } };
  const plus = String(seatsPanel(account, seatPlans, { inputId: "seat-x" }));
  assert.match(plus, /2 of 3 seats in use/);
  assert.match(plus, /\$9 per seat a month\. Each person you invite holds a seat, and so does a pending invite\./);
  assert.match(plus, /<input class="input stepper__input" id="seat-x" name="seats" value="3"/);
  assert.match(plus, /<label class="field__label" for="seat-x">/);
  assert.match(plus, /data-update-seats disabled>Update seats</, "nothing to send while the count is unchanged");
  assert.match(plus, /Next charge: Plus \$9 \+ 3 seats \$27 = \$36 a month\./);
  assert.match(plus, /aria-label="One seat fewer"/);
  assert.match(plus, /aria-label="One seat more"/);
  assert.match(plus, /data-seats-error hidden/);

  const more = String(seatsPanel(account, seatPlans, { inputId: "seat-x", value: "5" }));
  assert.match(more, /data-update-seats >Update seats</);
  assert.match(more, /Next charge: Plus \$9 \+ 5 seats \$45 = \$54 a month\./);

  const refused = String(seatsPanel(account, seatPlans, { error: apiError("Polar refused the change", "conflict", 409) }));
  assert.match(refused, /data-seats-error >/);
  assert.match(refused, /Polar refused the change/);

  const ending = String(seatsPanel({ ...account, subscription: { status: "active", cancel_at_period_end: true }, seats: { ...account.seats, for_sale: false } }, seatPlans));
  assert.match(ending, /Seats cannot change while the subscription is set to end\./);
  assert.ok(!ending.includes("data-seats-form"));

  assert.equal(String(seatsPanel({ plan: { id: "plus" } }, seatPlans)), "", "an account without seats shows no card");
});

test("the seat stepper's value leads to a price, a reason it cannot be sent, or no change", () => {
  const account = { plan: { id: "pro" }, seats: { allowed: 3, used: 2, purchased: 3, for_sale: true } };
  const same = seatFormState(account, seatPlans, "3");
  assert.equal(same.unchanged, true);
  assert.equal(same.charge, "Next charge: Pro $29 + 3 seats $27 = $56 a month.");
  const fewer = seatFormState(account, seatPlans, "2");
  assert.deepEqual([fewer.seats, fewer.error, fewer.unchanged], [2, "", false]);
  assert.equal(fewer.price, "Pro $29 + 2 seats $18 = $47 a month");
  const tooFew = seatFormState(account, seatPlans, "1");
  assert.match(tooFew.error, /2 seats are in use/);
  const typo = seatFormState(account, seatPlans, "x");
  assert.equal(typo.seats, null);
  assert.match(typo.error, /whole number/);
  assert.equal(typo.charge, "Next charge: Pro $29 + 3 seats $27 = $56 a month.", "the price stays on the count the account has");
  assert.equal(seatFormState({ ...account, plan: { id: "pro" } }, [], "3").charge, "", "no prices, no line");
});

test("a seat change sends the count it was confirmed from, and a refusal with Polar's count brings the card to it", () => {
  const account = { plan: { id: "plus" }, subscription: { status: "active" }, seats: { allowed: 5, used: 1, purchased: 5, for_sale: true } };
  assert.deepEqual(seatChange(account, 4), { more: false, diff: 1, body: { seats: 4, expected: 5 } });
  assert.deepEqual(seatChange(account, 7), { more: true, diff: 2, body: { seats: 7, expected: 5 } });
  assert.deepEqual(seatChange({ plan: { id: "plus" } }, 2), { more: true, diff: 2, body: { seats: 2, expected: 0 } });

  const message = "The subscription now has 2 seats for the people you invite: its seats were changed in Polar since this was confirmed. Check the count and confirm again.";
  const moved = apiError(message, "conflict", 409, { purchased: 2 });
  const next = seatsAfterConflict(account, moved);
  assert.deepEqual(next.seats, { allowed: 2, used: 1, purchased: 2, for_sale: true });
  assert.equal(account.seats.purchased, 5, "the account it started from stays as it was");
  // the stepper, the price line and the summary show Polar's count, with the server's message
  const card = String(seatsPanel(next, seatPlans, { inputId: "seat-x", error: moved }));
  assert.match(card, /<input class="input stepper__input" id="seat-x" name="seats" value="2"/);
  assert.match(card, /Next charge: Plus \$9 \+ 2 seats \$18 = \$27 a month\./);
  assert.match(card, /1 of 2 seats in use/);
  assert.match(card, /data-update-seats disabled>Update seats</, "the owner picks a count again before confirming");
  assert.match(card, /data-seats-error >/);
  assert.ok(card.includes(message), card);

  // other refusals keep today's handling
  for (const [err, why] of [
    [apiError("1 person holds a seat (team members and pending invites).", "conflict", 409, { used: 1 }), "seats in use"],
    [apiError("The subscription already has 2 seats for the people you invite.", "conflict", 409), "no details"],
    [apiError("Polar did not answer", "billing_unavailable", 502, { purchased: 2 }), "another status"],
    [apiError("Odd", "conflict", 409, { purchased: "2" }), "not a number"],
    [apiError("Odd", "conflict", 409, { purchased: -1 }), "below 0"],
    [null, "no error"],
  ]) {
    assert.equal(seatsAfterConflict(account, err), null, why);
  }
});

test("the admin list shows seats in use of allowed, and where the allowance comes from", () => {
  const cell = (seats) => String(seatsCell({ seats }));
  assert.match(cell({ allowed: 5, used: 2, purchased: 5, override: null }), /2 <span class="muted">of 5<\/span>.*5 bought/);
  assert.match(cell({ allowed: 10, used: 2, purchased: 0, override: 10 }), /of 10<\/span>.*Set by an admin/);
  assert.match(cell({ allowed: null, used: 7, purchased: 0, override: -1 }), /7 <span class="muted">of Unlimited<\/span>/);
  assert.ok(!cell({ allowed: 0, used: 0, purchased: 0, override: null }).includes("cell-stack__sub"));
  assert.match(String(seatsCell({})), /Unknown/);
});

test("the team, invites, projects and settings views load in Node and render through their entry point", async () => {
  for (const name of ["team", "invites", "projects", "settings"]) {
    const mod = await import(`../public/js/views/${name}.js`);
    assert.equal(typeof mod.render, "function", name);
  }
});
