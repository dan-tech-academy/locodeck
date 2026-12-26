// The files of site/, bundled into the Worker as text ("rules" in wrangler.jsonc). Only the Worker imports
// this file: Node cannot read Markdown as a module. Which pages there are is in library.ts, and a test
// checks that both name the same files.
import docsIndex from "../../site/docs/index.md";
import docsQuickStart from "../../site/docs/quick-start.md";
import docsCli from "../../site/docs/cli.md";
import docsMobileFiles from "../../site/docs/mobile-files.md";
import docsGithubActions from "../../site/docs/github-actions.md";
import docsMcp from "../../site/docs/mcp.md";
import docsAgentSetup from "../../site/docs/agent-setup.md";
import docsInContextEditing from "../../site/docs/in-context-editing.md";
import docsDelivery from "../../site/docs/delivery.md";
import docsReact from "../../site/docs/react.md";
import docsRestApi from "../../site/docs/rest-api.md";
import docsFileFormats from "../../site/docs/file-formats.md";
import docsAiTranslation from "../../site/docs/ai-translation.md";
import docsGlossary from "../../site/docs/glossary.md";
import docsReviewAndQa from "../../site/docs/review-and-qa.md";
import docsComments from "../../site/docs/comments.md";
import docsBulkActions from "../../site/docs/bulk-actions.md";
import docsTranslationMemory from "../../site/docs/translation-memory.md";
import docsWebhooks from "../../site/docs/webhooks.md";
import docsTeams from "../../site/docs/teams.md";
import docsPlansAndLimits from "../../site/docs/plans-and-limits.md";
import docsSupport from "../../site/docs/support.md";
import docsSelfHosting from "../../site/docs/self-hosting.md";
import formatsIndex from "../../site/formats/index.md";
import formatsAndroidStringsXml from "../../site/formats/android-strings-xml.md";
import formatsIosStrings from "../../site/formats/ios-strings.md";
import formatsXcstrings from "../../site/formats/xcstrings.md";
import formatsFlutterArb from "../../site/formats/flutter-arb.md";
import formatsJson from "../../site/formats/json.md";
import formatsXliff from "../../site/formats/xliff.md";
import formatsPo from "../../site/formats/po.md";
import formatsCsv from "../../site/formats/csv.md";
import featuresIndex from "../../site/features/index.md";
import featuresMcpServer from "../../site/features/mcp-server.md";
import featuresCli from "../../site/features/cli.md";
import featuresInContextEditing from "../../site/features/in-context-editing.md";
import featuresAiTranslation from "../../site/features/ai-translation.md";
import featuresReview from "../../site/features/review.md";
import featuresQaChecks from "../../site/features/qa-checks.md";
import featuresGithubActions from "../../site/features/github-actions.md";
import compareIndex from "../../site/compare/index.md";
import compareTolgee from "../../site/compare/tolgee.md";
import compareLocalize from "../../site/compare/localize.md";
import compareLokalise from "../../site/compare/lokalise.md";
import compareCrowdin from "../../site/compare/crowdin.md";
import compareWeblate from "../../site/compare/weblate.md";
import compareSimplelocalize from "../../site/compare/simplelocalize.md";
import blogIndex from "../../site/blog/index.md";
import blogTranslateFlutterAppClaudeCode from "../../site/blog/translate-flutter-app-claude-code.md";
import blogAndroidPluralsStringsXml from "../../site/blog/android-plurals-strings-xml.md";
import blogTranslationsGithubActions from "../../site/blog/translations-github-actions.md";
import blogIcuPluralsByLanguage from "../../site/blog/icu-plurals-by-language.md";
import blogMcpForLocalization from "../../site/blog/mcp-for-localization.md";
import type { Owner } from "./document.ts";
import { factsOf, withFacts } from "./facts.ts";
import { library, type Library } from "./library.ts";
import { BASE } from "../../public/js/languages.js";
import type { Texts } from "../i18n.ts";

const FILES: Record<string, string> = {
  "docs/index.md": docsIndex,
  "docs/quick-start.md": docsQuickStart,
  "docs/cli.md": docsCli,
  "docs/mobile-files.md": docsMobileFiles,
  "docs/github-actions.md": docsGithubActions,
  "docs/mcp.md": docsMcp,
  "docs/agent-setup.md": docsAgentSetup,
  "docs/in-context-editing.md": docsInContextEditing,
  "docs/delivery.md": docsDelivery,
  "docs/react.md": docsReact,
  "docs/rest-api.md": docsRestApi,
  "docs/file-formats.md": docsFileFormats,
  "docs/ai-translation.md": docsAiTranslation,
  "docs/glossary.md": docsGlossary,
  "docs/review-and-qa.md": docsReviewAndQa,
  "docs/comments.md": docsComments,
  "docs/bulk-actions.md": docsBulkActions,
  "docs/translation-memory.md": docsTranslationMemory,
  "docs/webhooks.md": docsWebhooks,
  "docs/teams.md": docsTeams,
  "docs/plans-and-limits.md": docsPlansAndLimits,
  "docs/support.md": docsSupport,
  "docs/self-hosting.md": docsSelfHosting,
  "formats/index.md": formatsIndex,
  "formats/android-strings-xml.md": formatsAndroidStringsXml,
  "formats/ios-strings.md": formatsIosStrings,
  "formats/xcstrings.md": formatsXcstrings,
  "formats/flutter-arb.md": formatsFlutterArb,
  "formats/json.md": formatsJson,
  "formats/xliff.md": formatsXliff,
  "formats/po.md": formatsPo,
  "formats/csv.md": formatsCsv,
  "features/index.md": featuresIndex,
  "features/mcp-server.md": featuresMcpServer,
  "features/cli.md": featuresCli,
  "features/in-context-editing.md": featuresInContextEditing,
  "features/ai-translation.md": featuresAiTranslation,
  "features/review.md": featuresReview,
  "features/qa-checks.md": featuresQaChecks,
  "features/github-actions.md": featuresGithubActions,
  "compare/index.md": compareIndex,
  "compare/tolgee.md": compareTolgee,
  "compare/localize.md": compareLocalize,
  "compare/lokalise.md": compareLokalise,
  "compare/crowdin.md": compareCrowdin,
  "compare/weblate.md": compareWeblate,
  "compare/simplelocalize.md": compareSimplelocalize,
  "blog/index.md": blogIndex,
  "blog/translate-flutter-app-claude-code.md": blogTranslateFlutterAppClaudeCode,
  "blog/android-plurals-strings-xml.md": blogAndroidPluralsStringsXml,
  "blog/translations-github-actions.md": blogTranslationsGithubActions,
  "blog/icu-plurals-by-language.md": blogIcuPluralsByLanguage,
  "blog/mcp-for-localization.md": blogMcpForLocalization,
};

// The samples in the pages name the hosted instance; on any other they name the one that serves them.
const HOSTED = "https://locodeck.app";
type Words = { pages: Texts; [namespace: string]: Texts };
let read: { by: string; languages: Map<string, { library: Library; words: Words }> } | undefined;
/**
 * The pages in a language. Each is read once in the life of an isolate, at the first request that needs it.
 * `words` are the texts of that language by namespace: those of `pages`, and of the kinds this request shows.
 */
export function siteLibrary({ origin, site }: Owner, language = BASE, words: Words = { pages: {} }): Library {
  const facts = factsOf(site);
  const by = JSON.stringify([origin, facts]);
  if (read?.by !== by) read = { by, languages: new Map() };
  let known = read.languages.get(language);
  // texts that could not be read before may be there now
  if (!known || (language !== BASE && Object.keys(words).some((name) => (known?.words[name] ?? words[name]) !== words[name]))) {
    const has: Words = { ...words };
    const finish = (text: string) => withFacts(text.replaceAll(HOSTED, origin), facts);
    known = { words: has, library: library((file) => FILES[file], { finish, ...(language === BASE ? {} : { words: { pages: has.pages, of: (namespace) => has[namespace] } }) }) };
    read.languages.set(language, known);
  }
  Object.assign(known.words, words);
  return known.library;
}
