// What the checks answer with, and the codes they know (worker/qa.ts).

export type Severity = "error" | "warning" | "off";

// Every code with the severity it has where nobody chose another one.
export const DEFAULT_SEVERITIES = {
  missing_placeholder: "error",
  extra_placeholder: "error",
  malformed_text: "error",
  brace_mismatch: "error",
  missing_plural_form: "error",
  unknown_plural_form: "error",
  missing_tag: "error",
  extra_tag: "error",
  broken_tag: "error",
  too_long: "error",
  empty_target: "warning",
  trailing_space_mismatch: "warning",
  space_mismatch: "warning",
  untrimmed: "warning",
  line_mismatch: "warning",
  case_mismatch: "warning",
  missing_number: "warning",
  punctuation_mismatch: "warning",
  bracket_mismatch: "warning",
  unbalanced_brackets: "warning",
  symbol_mismatch: "warning",
  link_mismatch: "warning",
  repeated_word: "warning",
  length_outlier: "warning",
  glossary_term: "warning",
  spelling: "warning",
  grammar: "warning",
} as const satisfies Record<string, Severity>;

export type QaCode = keyof typeof DEFAULT_SEVERITIES;
export type Severities = Partial<Record<QaCode, Severity>>;

export type Finding = {
  code: QaCode;
  severity: "error" | "warning";
  detail: string;
  // the form of a plural, or the case of a select, it stands in
  form?: string;
  // where it is in the text, in UTF-16 units
  at?: [start: number, end: number];
  // the whole text put right, for every finding of this code in it, only where there is one right answer
  fix?: string;
};

// Puts `text` in the place of what stands from `start` to `end`.
export type Edit = { start: number; end: number; text: string };

// What one check found in one text as the app shows it. The places are those of that text.
export type Found = {
  code: QaCode;
  detail: string;
  // what to say after the name of the form, where only some forms have it
  note?: string;
  at?: [start: number, end: number];
  // what puts it right, only where there is one right answer
  edits?: Edit[];
};
