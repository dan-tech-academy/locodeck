// The string resources of Compose Multiplatform (composeResources/values*/strings.xml). The file is that
// of Android, and the texts in it are read by other rules (PrepareComposeResources.kt in its sources):
// quotes are characters like any other, white space stays as it is, and styling tags are passed over.
import { readResourceFile, writeResourceFile } from "./android.ts";
import type { Dialect } from "./android.ts";
import type { FileStrings, IsGone, Strings, WrittenFile } from "./shared.ts";
import { NODE, decodeEntities } from "./xml.ts";
import type { Entities } from "./xml.ts";

function readText(raw: string, entities: Entities): string {
  let content = "";
  for (let at = 0; at < raw.length; at = NODE.lastIndex) {
    NODE.lastIndex = at;
    const [token] = NODE.exec(raw)!;
    if (token.startsWith("<![CDATA[")) content += token.slice(9, -3);
    else if (!token.startsWith("<")) content += decodeEntities(token, entities);
  }
  return content
    .replace(/\r\n?/g, "\n")
    .replace(/\\(?:(\\)|n|t|u([\da-fA-F]{4}))/g, (all, slash?: string, hex?: string) => slash ?? (hex ? String.fromCharCode(parseInt(hex, 16)) : all === "\\n" ? "\n" : "\t"));
}

function writeText(text: string, { cdata = false } = {}): string {
  const content = text
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/[\0-\x1f\x7f\ufffe\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`);
  if (cdata && !content.includes("]]>")) return `<![CDATA[${content}]]>`;
  return content.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const COMPOSE: Dialect = {
  platform: "Compose",
  count: "%1$d",
  // each becomes a property of Kotlin, with _ for -
  names: /^[\p{L}_][\p{L}\p{Nd}_-]*$/u,
  read: readText,
  write: writeText,
  references: false,
  needsFormatted: () => false,
  notes: true,
};

export const readCompose = (data: string): FileStrings => readResourceFile(data, COMPOSE);
export const writeCompose = (
  data: string | null,
  strings: Strings,
  language: string,
  base: string,
  isGone: IsGone,
  about?: ReadonlyMap<string, string>,
): WrittenFile => writeResourceFile(data, strings, language, base, isGone, COMPOSE, about);
