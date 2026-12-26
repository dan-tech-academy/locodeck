// The pages of site/ as one library: which there are, in which order menus and lists show them, and
// how each one looks. It works on the text of the files, so the Worker hands it the bundled ones
// (content.ts) and the tests and scripts/share-images.mjs the ones on disk.

import { t } from "../../public/js/i18n.js";
import type { Texts } from "../i18n.ts";
import { minutesOf, parseFront, parseText, plain, questionsOf, slugOf, type Question, type Source } from "./markdown.ts";
import { bodyInWords, frontInWords, namespaceOf, placesOf } from "./words.ts";

export type Kind = "docs" | "formats" | "features" | "compare" | "blog";

// The color of a kind, and its pages in the order they are listed. Every file in site/ stands here, which a
// test checks. `nameOf` is what a kind is called in menus, breadcrumbs and on share images.
export const KINDS: Record<Kind, { palette: string; pages: string[] }> = {
  docs: {
    palette: "sky",
    pages: [
      "quick-start", "cli", "mobile-files", "github-actions", "mcp", "agent-setup", "in-context-editing", "delivery", "react", "rest-api",
      "file-formats", "ai-translation", "translation-memory", "glossary", "review-and-qa", "comments", "bulk-actions", "webhooks", "teams", "plans-and-limits", "support", "self-hosting",
    ],
  },
  formats: { palette: "lime", pages: ["android-strings-xml", "ios-strings", "xcstrings", "flutter-arb", "json", "xliff", "po", "csv"] },
  features: { palette: "violet", pages: ["mcp-server", "cli", "in-context-editing", "ai-translation", "review", "qa-checks", "github-actions"] },
  compare: { palette: "amber", pages: ["tolgee", "localize", "lokalise", "crowdin", "weblate", "simplelocalize"] },
  blog: {
    palette: "pink",
    pages: ["translate-flutter-app-claude-code", "android-plurals-strings-xml", "translations-github-actions", "icu-plurals-by-language", "mcp-for-localization"],
  },
};
export const KIND_IDS = Object.keys(KINDS) as Kind[];
export const nameOf = (kind: Kind): string => t(`site.${kind}`);

// A page's shape with what stands in it, an icon or a few letters, on its card and its share image.
export type Look = { palette: string; shape: string; icon?: string; mark?: string };
const LOOKS: Record<string, [palette: string, shape: string, sign: string]> = {
  "/docs": ["sky", "pentagon", "book-open"],
  "/docs/quick-start": ["lime", "sunny", "arrow-right"],
  "/docs/cli": ["mint", "cookie6", "terminal"],
  "/docs/mobile-files": ["peri", "gem", "files"],
  "/docs/github-actions": ["amber", "cookie9", "github"],
  "/docs/mcp": ["violet", "clover", "bot"],
  "/docs/agent-setup": ["pink", "flower", "sparkle"],
  "/docs/in-context-editing": ["coral", "cookie4", "cursor"],
  "/docs/delivery": ["violet", "burst", "globe"],
  "/docs/react": ["sky", "gem", "plug"],
  "/docs/rest-api": ["sky", "pentagon", "code"],
  "/docs/file-formats": ["lime", "cookie7", "file-text"],
  "/docs/ai-translation": ["mint", "sunny", "sparkle"],
  "/docs/translation-memory": ["amber", "gem", "history"],
  "/docs/glossary": ["lime", "clover", "book-open"],
  "/docs/review-and-qa": ["peri", "cookie12", "check-double"],
  "/docs/comments": ["pink", "cookie4", "send"],
  "/docs/bulk-actions": ["mint", "clover", "strings"],
  "/docs/webhooks": ["amber", "burst", "webhook"],
  "/docs/teams": ["violet", "cookie9", "users"],
  "/docs/plans-and-limits": ["pink", "square", "credit-card"],
  "/docs/support": ["sky", "flower", "mail"],
  "/docs/self-hosting": ["coral", "arch", "globe"],
  "/formats": ["lime", "cookie9", "files"],
  "/formats/android-strings-xml": ["lime", "cookie9", "XML"],
  "/formats/ios-strings": ["sky", "pentagon", "iOS"],
  "/formats/xcstrings": ["peri", "cookie12", "XC"],
  "/formats/flutter-arb": ["violet", "gem", "ARB"],
  "/formats/json": ["amber", "sunny", "{ }"],
  "/formats/xliff": ["pink", "flower", "XLF"],
  "/formats/po": ["mint", "cookie6", "PO"],
  "/formats/csv": ["coral", "cookie4", "CSV"],
  "/features": ["violet", "clover", "deck"],
  "/features/mcp-server": ["violet", "clover", "bot"],
  "/features/cli": ["mint", "cookie6", "terminal"],
  "/features/in-context-editing": ["pink", "flower", "cursor"],
  "/features/ai-translation": ["amber", "sunny", "sparkle"],
  "/features/review": ["coral", "cookie4", "check-double"],
  "/features/qa-checks": ["lime", "cookie9", "shield-check"],
  "/features/github-actions": ["sky", "pentagon", "github"],
  "/compare": ["amber", "gem", "or"],
  "/compare/tolgee": ["pink", "flower", "To"],
  "/compare/localize": ["sky", "pentagon", "Lz"],
  "/compare/lokalise": ["mint", "cookie6", "Lo"],
  "/compare/crowdin": ["lime", "clover", "Cr"],
  "/compare/weblate": ["peri", "gem", "We"],
  "/compare/simplelocalize": ["violet", "cookie9", "Si"],
  "/blog": ["pink", "flower", "pencil"],
  "/blog/translate-flutter-app-claude-code": ["peri", "gem", "bot"],
  "/blog/android-plurals-strings-xml": ["lime", "cookie9", "1 2"],
  "/blog/translations-github-actions": ["amber", "sunny", "github"],
  "/blog/icu-plurals-by-language": ["sky", "cookie7", "strings"],
  "/blog/mcp-for-localization": ["violet", "clover", "plug"],
};

export type Page = Source & {
  path: string;
  kind: Kind;
  // the page that lists the others of its kind
  hub: boolean;
  title: string;
  description: string;
  heading: string;
  label: string;
  summary: string;
  updated: string;
  published: string;
  next: string[];
  look: Look;
  questions: Question[];
  minutes: number;
  // what both cost, on a comparison
  figures: { ours: number; theirs: number };
};

export type Library = { pages: Page[]; at: (path: string) => Page | undefined; of: (kind: Kind) => Page[]; hub: (kind: Kind) => Page };

// The addresses in order, a hub before its pages, and the file each one is written in.
export const PATHS: { path: string; kind: Kind; hub: boolean; file: string }[] = KIND_IDS.flatMap((kind) => [
  { path: `/${kind}`, kind, hub: true, file: `${kind}/index.md` },
  ...KINDS[kind].pages.map((name) => ({ path: `/${kind}/${name}`, kind, hub: false, file: `${kind}/${name}.md` })),
]);

export function lookOf(path: string): Look {
  const [palette, shape, sign] = LOOKS[path];
  // an icon's name is lower case and longer than what fits in a shape
  return /^[a-z-]{3,}$/.test(sign) ? { palette, shape, icon: sign } : { palette, shape, mark: sign };
}

// 25000 of "from $25,000"
const figureOf = (price = ""): number => Number(price.replace(/[^\d.]/g, ""));

// What goes wrong in a file is told with its name.
function inFile<T>(file: string, work: () => T): T {
  try {
    return work();
  } catch (e) {
    throw new Error(`site/${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

type Options = {
  // what is put into a text of a page before it is read, such as who runs the instance
  finish?: (text: string) => string;
  // the texts of another language: those of `pages`, and by its namespace those of a kind, asked for when a
  // page of the kind is shown
  words?: { pages: Texts; of: (namespace: string) => Texts };
};

// `read` gives the text of a file of site/, by its path there. The text of a page is read into its
// parts when they are first asked for: one request shows one page, and all of them take too long.
export function library(read: (file: string) => string, { finish = (text) => text, words }: Options = {}): Library {
  const pages = PATHS.map(({ path, kind, hub, file }): Page =>
    inFile(file, () => {
      const written = parseFront(read(file));
      const front = words ? frontInWords(file, written.meta, words.pages) : written.meta;
      const meta = Object.fromEntries(Object.entries(front).map(([name, value]) => [name, finish(value)]));
      let whole: string | undefined;
      const body = () => (whole ??= finish(words ? inFile(file, () => bodyInWords(file, written.body, words.of(namespaceOf(file)))) : written.body).trim());
      let known: Pick<Page, "lead" | "intro" | "sections" | "questions" | "minutes"> | undefined;
      const parts = () =>
        (known ??= inFile(file, () => {
          const text = parseText(body(), words && placesOf(written.body));
          const { questions, rest } = questionsOf(text.sections);
          return { ...text, sections: rest, questions, minutes: minutesOf(text) };
        }));
      const need = (name: string) => {
        if (!meta[name]) throw new Error(`no ${name}`);
        return meta[name];
      };
      return {
        meta,
        get body() {
          return body();
        },
        path,
        kind,
        hub,
        title: need("title"),
        description: need("description"),
        heading: need("heading"),
        label: need("label"),
        summary: need("summary"),
        updated: need("updated"),
        published: meta.published ?? "",
        next: (meta.next ?? "").split(",").map((to) => to.trim()).filter(Boolean),
        look: lookOf(path),
        figures: { ours: figureOf(written.meta.ours), theirs: figureOf(written.meta.theirs) },
        get lead() {
          return parts().lead;
        },
        get intro() {
          return parts().intro;
        },
        get sections() {
          return parts().sections;
        },
        get questions() {
          return parts().questions;
        },
        get minutes() {
          return parts().minutes;
        },
      };
    }),
  );
  const byPath = new Map(pages.map((page) => [page.path, page]));
  return {
    pages,
    at: (path) => byPath.get(path),
    of: (kind) => pages.filter((page) => page.kind === kind && !page.hub),
    hub: (kind) => byPath.get(`/${kind}`) as Page,
  };
}

// Every heading of a page that a link can lead to.
export const anchorsOf = (page: Page): string[] => [
  ...[...page.intro, ...page.sections.flatMap((s) => s.blocks)].flatMap((b) => (b.type === "heading" ? [b.id] : [])),
  ...page.sections.map((s) => s.id),
  ...(page.questions.length ? ["questions"] : []),
];
export { plain, slugOf };
