"use client";
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { createStore } from "./store.ts";
import type { Editing } from "./editing.ts";
import type { Options, Shown, Store } from "./store.ts";
import { DEFAULT } from "./strings.ts";
import { translator } from "./translate.ts";
import type { Components, RichValues, Translate } from "./translate.ts";

export type { Value } from "./icu.ts";
export type { Files, Strings } from "./strings.ts";
export type { Components, RichValues, Translate, Values } from "./translate.ts";

/**
 * The keys of an app, by namespace. An app fills it in, and its keys are checked from then on:
 * `declare module "@locodeck/react" { interface Keys { default: typeof en } }`
 */
export interface Keys {}

export type Namespace = [keyof Keys] extends [never] ? string : (keyof Keys & string) | "default";
export type Key<N extends string = "default"> = N extends keyof Keys ? Path<Keys[N]> : string;
type Path<T> = { [K in keyof T & string]: T[K] extends string ? K : `${K}.${Path<T[K]>}` }[keyof T & string];

export type LocodeckProps = Options & {
  children?: ReactNode;
  /**
   * Alt and a press on a text opens it in locodeck. `false` turns that off, and an address names the
   * instance of those who host it themselves. It needs `from`.
   */
  editing?: boolean | string;
};

const Context = createContext<Store | null>(null);

function useStore(): Store {
  const store = useContext(Context);
  if (!store) throw new Error("No <Locodeck> around this component");
  return store;
}

const useShown = (store: Store): Shown => useSyncExternalStore(store.subscribe, store.now, store.first);

// React warns about layout effects on a server, where none of them runs
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Holds the strings for everything in it. `from` is read once, and all else may change. */
export function Locodeck({ children, editing = true, ...options }: LocodeckProps): ReactNode {
  const [store] = useState(() => createStore(options));
  useBeforePaint(() => store.update(options));
  useBeforePaint(() => void store.setLanguage(options.language), [store, options.language]);
  useEffect(() => store.start(), [store]);
  useEffect(() => (editing && store.from ? listen(store, editing === true ? "https://locodeck.app" : editing) : undefined), [store, editing]);
  return createElement(Context.Provider, { value: store }, children);
}

/** `const t = useT()`, then `t("pay_button", { amount: 12 })` in the language of the page. */
export function useT<N extends Namespace = "default">(namespace = DEFAULT as N): Translate<N> {
  const store = useStore();
  const shown = useShown(store);
  useEffect(() => store.need(namespace), [store, namespace]);
  return translator(shown, namespace, store);
}

export type TProps<N extends Namespace> = {
  id: Key<N>;
  ns?: N;
  values?: RichValues;
  components?: Components;
};

/** A text, also with elements in it: `<T id="terms" components={{ a: <a href="/terms" /> }} />` */
export function T<N extends Namespace = "default">({ id, ns, values, components }: TProps<N>): ReactNode {
  return useT(ns).rich(id, values, components);
}

/**
 * The language of the page, and what changes it. `loading` is true while the first strings of a language
 * are on their way. Until they are here, the page stays in the language it had.
 */
export function useLanguage(): { language: string; loading: boolean; setLanguage: (language: string) => Promise<void> } {
  const store = useStore();
  const { language, loading } = useShown(store);
  return { language, loading, setLanguage: store.setLanguage };
}

// Where a key with Alt types a letter, as Ę does on a Mac
function isField({ localName, isContentEditable }: HTMLElement): boolean {
  return isContentEditable || /^(input|textarea|select)$/.test(localName);
}

// Loads the code for editing when somebody presses Alt, or holds two fingers on a touch screen, and not
// before.
function listen(store: Store, at: string): () => void {
  const ended = new AbortController();
  const options = { signal: ended.signal, passive: true };
  let started: Promise<Editing | undefined> | undefined;
  const start = () =>
    (started ??= import("./editing.ts")
      .then(({ edit }) => (ended.signal.aborted ? undefined : edit(store, at, ended.signal)))
      .catch((error: Error) => {
        // offline, a new build of the app that took the file away, or no address: the next Alt tries again
        store.report(`Editing did not start: ${error.message}`);
        return (started = undefined);
      }));
  const choose = (event: Event) => void start().then((editing) => editing?.choose(event));

  addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Alt") void start();
      if (event.altKey && event.shiftKey && event.code === "KeyE" && !isField(event.composedPath()[0] as HTMLElement)) choose(event);
    },
    options,
  );
  let held: ReturnType<typeof setTimeout> | undefined;
  let first: Touch | undefined;
  for (const name of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
    addEventListener(
      name,
      (event) => {
        const { touches } = event;
        // fingers that rest still move a little
        if (name === "touchmove" && first && touches[0] && Math.hypot(touches[0].clientX - first.clientX, touches[0].clientY - first.clientY) < 12) return;
        clearTimeout(held);
        first = touches[0];
        if (name === "touchstart" && touches.length === 2) held = setTimeout(choose, 600, event);
      },
      options,
    );
  }
  return () => {
    clearTimeout(held);
    ended.abort();
  };
}
