# Texts survive every import, export and translation: 0.5.0

Status: in progress

Objective: fix issues 39 to 45 and 50, release them as 0.5.0 on https://locodeck.app, and draft the launch posts for Product Hunt and Unikorn for the owner to approve.

## Done means

1. XLIFF: CDATA, numeric entities and inline tags come through unchanged and go out again; a unit without a translation stays missing; XLIFF 2.0 is refused with its version named.
2. PO: a fuzzy entry is not taken as a translation and the answer names it; the same `msgid` in two contexts gives two keys, and the export writes the contexts back.
3. Nested JSON: `nav` and `nav.map` are both in the file, whatever their order.
4. ARB: the description of a string comes in with it.
5. Machine translation never stores a text that does not validate; its credits and characters go back. `GET /qa` never fails for one bad text.
6. ICU: `offset:` and quoted braces are accepted, a `select` without `other` is refused, and the checks name plural forms that are missing or unknown.
7. CLI: `qa` reads every page, `translate` works after a project login, `push` and `import` send big files in parts.
8. SDK tells the version of the release. The texts of issue 45 match the app.
9. MCP answers clients of version 2026-07-28 and of the earlier ones.
10. A test for each, the whole suite passes, an isolated review is clean, merged, deployed, checked live, 0.5.0 in the MCP Registry, the eight issues closed.
11. One private page with the launch posts and pictures.

Out of scope: posting or drafting anything on Product Hunt or Unikorn, changing texts already stored, prices, looks.

## Pieces

| Piece | Owns | Issues |
|---|---|---|
| Files | `worker/formats.ts`, `worker/mobile/arb.ts`, import and export in `worker/routes/transfer.ts`, their docs and tests | 39, 40, 41, ARB of 45 |
| Messages | `worker/icu.ts`, `worker/qa.ts`, machine translation in `transfer.ts` and `catalog.ts`, formatting in the SDK | 42, 43 |
| Clients | `cli/`, `worker/mcp.ts`, version and comment of the SDK, texts of the Developers page | 44, 45, 50 |

## Decisions

- A context goes into the key as `context␄msgid`, with the visible sign U+2404. gettext itself joins the two with U+0004, which cannot stand in XML and shows as nothing.
- A fuzzy entry is left out and named, as `msgfmt` leaves it out.
- In nested JSON the shorter key keeps its place and the longer one is written with its dots beside it. Reading that file gives the same two keys.
- A plural form counts as missing only when a whole number up to 200 needs it, so French and Spanish are not asked for `many`.
