# Safe sync for CI, and Android, iOS and Flutter files

Status: both parts are on `main` (27c83f9) and live on locodeck.dantech.app since 2026-12-23 as version 0.3.0 (Worker version 9bae2bb7).

## Outcome

1. A repository keeps its strings in sync with locodeck from a GitHub Action people copy as it is, without losing a translator's fix, a developer's new string or bringing back a deleted key.
2. locodeck reads and writes Android `strings.xml`, iOS `.strings` and `.xcstrings`, and Flutter `.arb`, in the API, the CLI, MCP and the dashboard.

## Decisions

- Owner, 2026-12-23: no GitHub App and no sync service, since a GitHub Action with the CLI does it. Build both parts, in this order.
- `--missing` is one rule for every language, the base language included: a text that is there stays. The check runs in the transaction that writes, so a translation saved meanwhile is kept too.
- `--prune` compares the project with the file of the base language, in one namespace. It deletes exactly the keys it lists, after everything else went through. It stops when more than half of the namespace's keys would go, unless `--force` says so, because a deleted key takes its translations, history and pictures with it for good. `--dry-run` lists the keys and changes nothing.
- The API gets building blocks instead of one sync call: `only_missing`, `create_keys` and `dry_run` on an import, and `DELETE /keys` with a list of names. A client can only delete what it names.
- An instance from before these options would ignore them and overwrite, so the CLI asks for its version first. The version goes to 0.3.0.
- The first sync showed two losses, played on a local instance on 2026-12-23: `push && pull` put a translator's fix back to the old text, and a key deleted in the code came back from the other languages' files. Both are acceptance checks below.

## Part 1: contract

`POST /v1/projects/:slug/import`

| Field | Default | Meaning |
|---|---|---|
| `only_missing` | `false` | write only texts that are missing or empty; the answer counts the others in `kept` |
| `create_keys` | `true` | `false` passes over entries whose key does not exist, counted in `skipped` |
| `dry_run` | `false` | write nothing and answer what would change, with `new_keys` and `absent_keys`: the keys only the file has, and those only the namespace has. Needs the `read` scope too, as it names keys |

`DELETE /v1/projects/:slug/keys` with `{ namespace?, keys: [1 to 500 names] }` answers `{ namespace, deleted: [names] }` and fires one `key.deleted` with `{ namespace, keys }`.

## Part 1: done when

1. The two losses above are gone when the sample workflow's own steps run against a local instance.
2. A translation saved between the read and the write of an `only_missing` import is kept, and the words of the account stay exact.
3. `push --prune` deletes what `push --prune --dry-run` listed, and nothing in another namespace.
4. The sample in the README is what the test runs.

## Part 2

See [mobile-formats.md](mobile-formats.md).
