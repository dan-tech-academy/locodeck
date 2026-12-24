// How languages write what the checks look at: marks at the end of a sentence, spaces, capitals.

const words = (list: string) => new Set(list.split(" "));

// "pt" of "pt-BR"
export const tongueOf = (language: string) => language.split(/[-_]/, 1)[0].toLowerCase();

// Languages that put no spaces between words
const UNSPACED = words("zh yue wuu ja th lo km my bo dz");
export const isSpaced = (language: string) => !UNSPACED.has(tongueOf(language));

const FULL_WIDTH = words("zh yue wuu ja");
const ARABIC = words("ar fa ur ps ckb ug sd ks azb");

// ---------- marks at the end ----------

export type Mark = "." | "?" | "!" | ":" | ";" | "," | "…";

const MARKS: Record<string, Mark> = {};
for (const [mark, signs] of [
  // also the danda of Hindi, the Arabic, Armenian, Ethiopian, Burmese and Khmer ones, and the Tibetan
  [".", ".。．｡।॥۔։።။។៕།"],
  ["?", "?？؟\u037E՞፧⁇"],
  ["!", "!！՜‼"],
  [":", ":：፦"],
  [";", ";；؛"],
  [",", ",，、､،՝፣၊"],
  ["…", "…⋯‥"],
] as const) {
  for (const sign of signs) MARKS[sign] = mark;
}

export function markOf(sign: string, language: string): Mark | "" {
  const mark = Object.hasOwn(MARKS, sign) ? MARKS[sign] : "";
  if (tongueOf(language) === "el") return sign === ";" ? "?" : sign === "·" || sign === "\u0387" ? ";" : mark;
  // Armenian texts are often typed with a colon for their full stop
  if (tongueOf(language) === "hy" && sign === ":") return ".";
  return mark;
}

// Languages that write no full stop, or only after some sentences
const NO_FULL_STOP = words("th lo km my bo dz");
export const hasFullStop = (language: string) => !NO_FULL_STOP.has(tongueOf(language));
// and those whose questions show without a mark
const NO_QUESTION_MARK = words("th lo km my bo dz");
export const hasQuestionMark = (language: string) => !NO_QUESTION_MARK.has(tongueOf(language));

// Whether a text ends in a sign that its language does not have, such as "?" in Arabic or in Greek. What many
// people write is no mistake: "?" in Japanese and "." in Hindi. `before` is the character before the sign.
export function isForeignSign(sign: string, before: string, language: string): boolean {
  const tongue = tongueOf(language);
  if (sign === "?") return tongue === "el" || (ARABIC.has(tongue) && /[\p{Script=Arabic}\s]/u.test(before));
  return sign === "." && FULL_WIDTH.has(tongue) && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(before);
}

// How a whole sentence ends in languages that put the verb last. It has its full stop there also where the
// base text, "Enter a number", does without.
const VERB_LAST: Record<string, RegExp> = {
  ko: /[다요오까죠]\.$/,
  ja: /(?:です|ます|した|せん|ください|さい|ない|ある|する|いる|れる|きる)。$/,
  hi: /(?:है|हैं|था|थी|थे|गा|गी|गे|ें|एं|एँ|ए)[.।]$/,
};
export const endsWithVerb = (text: string, language: string) => VERB_LAST[tongueOf(language)]?.test(text) ?? false;

const DANDA = words("hi bn as ne sa mai pa or");

// How a language writes a mark, with the space that French has before it. "" where that is not certain.
export function signOf(mark: Mark, language: string): string {
  const tongue = tongueOf(language);
  const wide = FULL_WIDTH.has(tongue);
  const arabic = ARABIC.has(tongue);
  switch (mark) {
    case ".":
      if (!hasFullStop(language)) return "";
      if (wide) return "。";
      if (DANDA.has(tongue)) return "।";
      return tongue === "ur" ? "۔" : tongue === "hy" ? "։" : tongue === "am" || tongue === "ti" ? "።" : ".";
    case "?":
      // the Armenian one stands within a word
      if (!hasQuestionMark(language) || tongue === "hy") return "";
      if (wide) return "？";
      return arabic ? "؟" : tongue === "el" ? ";" : frenchSpace(mark, language) + "?";
    case "!":
      if (tongue === "hy") return "";
      return wide ? "！" : frenchSpace(mark, language) + "!";
    case ":":
      if (tongue === "hy") return "";
      return wide ? "：" : frenchSpace(mark, language) + ":";
    case ";":
      return wide ? "；" : arabic ? "؛" : tongue === "el" ? "·" : frenchSpace(mark, language) + ";";
    case ",":
      return wide ? (tongue === "ja" ? "、" : "，") : arabic ? "،" : ",";
    case "…":
      return "…";
  }
}

// French has a space that does not break before these, and in Canada before the colon only.
function frenchSpace(mark: Mark, language: string): string {
  if (tongueOf(language) !== "fr") return "";
  if (mark === ":") return "\u00A0";
  return /[-_](?:CA|CH)\b/i.test(language) ? "" : "\u202F";
}

// "%5" in Turkish, Basque and Kurdish
const PERCENT_FIRST = words("tr eu ku");
export const putsPercentFirst = (language: string) => PERCENT_FIRST.has(tongueOf(language));

// ---------- spaces ----------

// Languages whose rules put a space that does not break after short words, or before marks and units
const TYPOGRAPHIC = words("fr br cs sk pl ru uk be bg hr sr bs sl lt lv et fi hu ka kk mn");
export const setsHardSpaces = (language: string) => TYPOGRAPHIC.has(tongueOf(language));

// ---------- words ----------

// German and Luxembourgish nouns begin with a capital wherever they stand.
export const hasNounCapitals = (language: string) => tongueOf(language) === "de" || tongueOf(language) === "lb";

// Words that good sentences have twice in a row: "die, die" without its comma, "nous nous", "that that", and
// those that say something else when they are doubled, as the Turkish "tek tek" for "one by one".
const TWICE: Record<string, Set<string>> = {
  af: words("dit wat is nou gou"),
  ar: words("شيئا شيئًا خطوة واحدا واحدًا سطرا سطرًا كلمة قليلا قليلًا يوما"),
  az: words("tək bir tez ayrı yavaş addım vaxt"),
  bs: words("se malo"),
  ca: words("nos poc se"),
  cs: words("se"),
  da: words("det der de at den i på til"),
  de: words("die der das sie den dem ihr wir ihnen ist sich"),
  el: words("σιγά πολύ λίγο ένα"),
  en: words("that had is her you it bye ha no very knock blah out in on do"),
  es: words("nos muy poco casi"),
  et: words("see"),
  eu: words("oso bana poliki"),
  fa: words("کم یک تک دانه بار آرام جدا فاصله نقطه"),
  fi: words("että pian ja hyvin se"),
  fr: words("vous nous elle elles que"),
  gl: words("se nos pouco"),
  he: words("לאט אחד אחת שלב מעט שורה צעד"),
  hi: words("धीरे कभी अलग साथ बार बारी जल्दी अपने अपनी अपना एक जगह थोड़ा थोड़ी बीच समय कहीं क्या"),
  hr: words("se malo"),
  hu: words("egy ki be az alig már"),
  is: words("það sem að er í"),
  it: words("piano mano via man quasi così poco sotto appena"),
  ko: words("하나 조금 매일 아주 자주 좀 꼭 차례 따로"),
  nb: words("det de den at i på til som er"),
  nl: words("dat je die ze het we er u in"),
  nn: words("det dei den at i på til som er"),
  no: words("det de den at i på til som er"),
  pl: words("bardzo tak nie po raz"),
  pt: words("nos quase muito logo se"),
  ro: words("foarte încet"),
  ru: words("еле чуть очень да нет"),
  sk: words("sa"),
  sl: words("se"),
  sr: words("se се malo мало"),
  sv: words("det de den att i på till är som"),
  tr: words("tek bir sık ayrı yavaş zaman adım kısa hızlı parça sıra öğe satır sayfa kelime harf çok ara uzun derin çeşit teker küçük büyük güzel"),
  uk: words("ледь дуже"),
};

// In these any word may be doubled, or two words may begin and end with the same syllable, which stands on
// its own in Vietnamese: "chỉ định định dạng". Only the words in the list are never doubled there.
const DOUBLING = words("vi kk ky uz tk tt ug ur bn ne mr pa gu ta te kn ml or as si ps ckb ku tl fil jv su mn sw zu xh rw ha yo ig mi haw sm to fj mg ka hy am ti ht");
const NEVER_TWICE: Record<string, Set<string>> = {
  vi: words("và của các những là được với trong bạn này đã sẽ khi hoặc nếu tệp vào một trên bởi rằng thì mà nhưng vì"),
};
// Languages where the second one can go: they make no other word by saying one twice, or the checks know the
// words that never stand twice.
const NEVER_DOUBLING = words("en de nl da sv nb nn no fr es pt gl ca pl cs sk sl hr ru uk ro vi");
export const neverDoubles = (language: string) => NEVER_DOUBLING.has(tongueOf(language));

export function isDoubledByMistake(word: string, language: string): boolean {
  const tongue = tongueOf(language);
  if (DOUBLING.has(tongue)) return NEVER_TWICE[tongue]?.has(word) ?? false;
  return !TWICE[tongue]?.has(word);
}
