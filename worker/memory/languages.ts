// Which language tags mean the same language. Translation tools write de-DE and ja-JP where an app has de and
// ja, and two projects of one owner can differ in that too.

const localeOf = (tag: string): Intl.Locale | null => {
  try {
    return new Intl.Locale(tag);
  } catch {
    // no tag that the runtime can read, such as x_1: it means itself only
    return null;
  }
};

/**
 * The shortest tag for the same language, as entries from files are stored with: de for de-DE, zh for
 * zh-Hans-CN and zh-TW for zh-Hant. pt-PT, en-GB and zh-HK are languages of their own.
 */
export function plainTag(tag: string): string {
  return localeOf(tag)?.maximize().minimize().toString() ?? tag.toLowerCase();
}

/** Every tag that a project can have for the same language, this one included, in lower case. */
export function tagsLike(tag: string): string[] {
  const full = localeOf(tag)?.maximize();
  const tags = new Set([tag.toLowerCase()]);
  if (full) {
    const { language, script, region } = full;
    for (const parts of [[language], [language, region], [language, script], [language, script, region]]) {
      const other = parts.filter(Boolean).join("-");
      if (new Intl.Locale(other).maximize().toString() === full.toString()) tags.add(other.toLowerCase());
    }
  }
  return [...tags];
}

/** The language and its script alone: en-Latn for en-GB, zh-Hant for zh-HK. */
export function scriptTag(tag: string): string {
  const full = localeOf(tag)?.maximize();
  return full ? [full.language, full.script].filter(Boolean).join("-") : tag.toLowerCase();
}
