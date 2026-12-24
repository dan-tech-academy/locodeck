// t: a key and its values become a text, or elements around parts of it.
import { cloneElement, createElement, Fragment, isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";
import { fill, parse, show } from "./icu.ts";
import type { Piece, Value } from "./icu.ts";
import type { Key, Namespace } from "./index.ts";
import type { Shown } from "./store.ts";

export type Values = { readonly [name: string]: Value };
export type RichValues = { readonly [name: string]: Value | ReactNode };
export type Components = { readonly [tag: string]: ReactElement };

export interface Translate<N extends Namespace = "default"> {
  (key: Key<N>, values?: Values): string;
  /**
   * `<a>…</a>` in the text becomes the element `a` of `components`, around the same words. Tags that are
   * not in there stay as they are written.
   */
  rich(key: Key<N>, values?: RichValues, components?: Components): ReactNode;
}

const TAG = /<(\/?)([A-Za-z][\w.-]*)\s*(\/?)>/g;
// React ends the app over one of these with something in it, and a translator can write <br>text</br>
const EMPTY = /^(area|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

function nodesOf(pieces: Piece[], components: Components, seen: (text: string) => void): ReactNode {
  const open: { tag: string; nodes: ReactNode[] }[] = [{ tag: "", nodes: [] }];
  const add = (node: ReactNode) => {
    const { nodes } = open.at(-1)!;
    // what reads as one text is one text node
    if (typeof node === "string" && typeof nodes.at(-1) === "string") nodes.push(`${nodes.pop()}${node}`);
    else if (node !== "") nodes.push(node);
  };
  const done = (nodes: ReactNode[]) => {
    for (const node of nodes) if (typeof node === "string") seen(node);
    return nodes;
  };
  const close = (whole: boolean) => {
    const { tag, nodes } = open.pop()!;
    const of = components[tag];
    if (whole && nodes.length && isValidElement(of) && !EMPTY.test(String(of.type))) return add(cloneElement(of, undefined, ...done(nodes)));
    // it stands alone, as a <br> that nobody closes does
    add(of);
    nodes.forEach(add);
  };

  for (const piece of pieces) {
    if (typeof piece !== "string") {
      const [value] = piece;
      add(/^(number|bigint|boolean)$/.test(typeof value) || value instanceof Date ? String(value) : (value as ReactNode));
      continue;
    }
    let at = 0;
    for (const { 0: written, 1: closing, 2: tag, 3: alone, index } of piece.matchAll(TAG)) {
      if (!Object.hasOwn(components, tag)) continue;
      add(piece.slice(at, index));
      at = index + written.length;
      if (!closing) open.push({ tag, nodes: [] });
      if (alone) close(false);
      else if (closing && open.some((one) => one.tag === tag)) {
        while (open.at(-1)!.tag !== tag) close(false);
        close(true);
      }
    }
    add(piece.slice(at));
  }
  while (open.length > 1) close(false);
  const nodes = done(open[0].nodes);
  return nodes.length > 1 ? createElement(Fragment, null, ...nodes) : nodes[0];
}

type Source = {
  timeZone?: string;
  report: (message: string) => void;
  seen?: (text: string, namespace: string, key: string, language: string) => void;
};

// The t of a namespace, the same one for everybody who asks at the same moment.
export function translator<N extends Namespace>(shown: Shown, namespace: N, source: Source): Translate<N> {
  const made = shown.made.get(namespace);
  if (made) return made as Translate<N>;

  const pieces = (key: string, values: RichValues): Piece[] => {
    const found = shown.find(namespace, key);
    // nothing while it may still come, and the key when nobody has it
    if (!found) return found === null ? [] : [key];
    const message = parse(found.text);
    if (message) return show(message, values, { language: found.language, timeZone: source.timeZone });
    source.report(`This text is no message: ${key} in ${found.language}`);
    return fill(found.text, values);
  };
  const seen = (key: string) => (text: string) => source.seen?.(text, namespace, key, shown.find(namespace, key)?.language ?? shown.language);

  const t = (key: string, values: Values = {}) => {
    const text = pieces(key, values)
      .map((piece) => (typeof piece === "string" ? piece : (piece[0] ?? "")))
      .join("");
    if (source.seen) seen(key)(text);
    return text;
  };
  t.rich = (key: string, values: RichValues = {}, components: Components = {}) => nodesOf(pieces(key, values), components, source.seen ? seen(key) : () => {});
  shown.made.set(namespace, t);
  return t as Translate<N>;
}
