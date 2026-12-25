// Plain texts in the elements of an XML file.
import { Unfit } from "../mobile/shared.ts";
import type { Edit } from "../mobile/shared.ts";
import { NAMED, NODE, decodeEntities } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";

// The text of an element, without those in it
export function plainText(data: string, node: Element | undefined): string {
  if (!node) return "";
  const raw = data.slice(node.open, node.close);
  let text = "";
  for (let at = 0; at < raw.length; at = NODE.lastIndex) {
    NODE.lastIndex = at;
    const [token] = NODE.exec(raw)!;
    if (token.startsWith("<![CDATA[")) text += token.slice(9, -3).replace(/\r\n?/g, "\n");
    else if (!token.startsWith("<")) text += decodeEntities(token.replace(/\r\n?/g, "\n"), NAMED, true);
  }
  return text;
}

// Gives an element another content, also one that has none: <value />
export function contentEdit(data: string, node: Element, content: string): Edit {
  if (node.open !== node.end) return { start: node.open, end: node.close, text: content };
  return { start: node.start + data.slice(node.start, node.end).search(/\s*\/>$/), end: node.end, text: `>${content}</${node.name}>` };
}

export const NOT_XML = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

// A text as the content of an element, which starts new lines as the file does
export function xmlText(text: string, newline: string): string {
  const wrong = NOT_XML.exec(text);
  if (wrong) throw new Unfit(`has the character U+${wrong[0].charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}, which XML has no place for`);
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;").replace(/\n/g, newline);
}
export const xmlAttribute = (text: string): string => xmlText(text, "&#xA;").replace(/"/g, "&quot;").replace(/\t/g, "&#x9;");
