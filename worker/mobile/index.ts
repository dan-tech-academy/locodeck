// The translation files of phone apps: read into the project, and written back into the file the app
// has, so that only the texts that differ change in it.
import { readAndroid, writeAndroid } from "./android.ts";
import { readArb, writeArb } from "./arb.ts";
import { readIosStrings, writeIosStrings } from "./ios-strings.ts";
import { ApiError, err } from "../util.ts";
import type { FileStrings, Strings, WrittenFile } from "./shared.ts";
import { readXcstrings, writeXcstrings } from "./xcstrings.ts";

export type { FileStrings, LeftOut, Strings, WrittenFile } from "./shared.ts";

export const MOBILE_FORMATS = ["android-xml", "ios-strings", "xcstrings", "arb"] as const;
export type MobileFormat = (typeof MOBILE_FORMATS)[number];

export const isMobileFormat = (format: string): format is MobileFormat => (MOBILE_FORMATS as readonly string[]).includes(format);

// A file with one language in it, unlike a string catalog, which has them all.
export const hasOneLanguage = (format: string) => format !== "xcstrings";

export function readMobileFile(format: MobileFormat, data: string, language: string): FileStrings {
  if (format === "android-xml") return readAndroid(data);
  if (format === "ios-strings") return readIosStrings(data);
  if (format === "arb") return readArb(data);
  return readXcstrings(data, language);
}

function readSource(format: MobileFormat, source: string, base: string): FileStrings {
  try {
    return readMobileFile(format, source, base);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    throw err(e.status, e.code, e.message.replace(/^data/, "source, the file of the base language,"), e.details);
  }
}

// `data` is the file the app has now; without it, a new one is written. Nothing is removed from the
// file of the base language, since the app's code needs the strings it has. From another language's
// file, a string without a text goes when the project has its key, or when `source`, the app's file of
// the base language, no longer has it. A catalog holds both, so there the key's own entry tells.
export function writeMobileFile(
  format: MobileFormat,
  data: string | null,
  strings: Strings,
  languages: string[],
  base: string,
  source: string | null = null,
): WrittenFile {
  // a blank .strings file is one without strings; a blank file of the others is no file yet, and
  // keeps its byte order mark when it is written
  const fileOf = (text: string | null) => (text?.trim() || format === "ios-strings" ? text : null);
  const now = fileOf(data);
  const mark = now === null && data?.startsWith("\uFEFF") ? "\uFEFF" : "";
  let written: WrittenFile;
  if (format === "xcstrings") written = writeXcstrings(now, strings, languages, base);
  else {
    const from = languages[0] === base ? null : fileOf(source);
    const origin = from === null ? null : readSource(format, from, base);
    const isGone = (key: string) => strings.has(key) || (origin !== null && !origin.has(key));
    const write = { "android-xml": writeAndroid, "ios-strings": writeIosStrings, arb: writeArb }[format];
    written = write(now, strings, languages[0], base, isGone);
  }
  return { ...written, data: mark + written.data };
}
