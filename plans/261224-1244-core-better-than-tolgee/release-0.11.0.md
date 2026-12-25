# 0.11.0: strings delivered to the app, the React package, the comparison

Status: 0.11.0 is live since 2026-12-25 with the delivery and the comparison ([record](#record)). The React package waits for npm and goes out as 0.12.0. Part of [plan.md](plan.md).

The package, its page in the docs, its lines in the comparison and its code on the Delivery page are done and reviewed. They were taken out in one commit, `c492a66`, "hold back the React package until it is on npm", since nobody can install it yet: the organization `@locodeck` and its token come from the owner. Then: run the workflow `npm`, revert that commit, release. What a site needs for editing in place (`/sites`, `/edit`) is in 0.11.0 already, and the Delivery page shows sites only where one is on the list.

Checked on 2026-12-25 in an app with Next.js 16.5.3 built for production, against a delivery of a local instance: the texts are in the HTML of the server, a change showed there after 59 seconds without a new build, and a text was changed on the page after a sign-in. `packages/react/EDITING.md` is the contract for editing on a page.

## Done means

1. A project has up to 10 deliveries, on every plan. Each one is a public address with the strings of chosen languages, namespaces, tags and states, in any format that holds one language in a file.
2. A changed string is at the address within 60 seconds, measured on the live site 20 times, at the edge and in a browser that had the older file.
3. An older version comes back with one press and stays until somebody goes on. Measured the same way.
4. The address answers when the app of locodeck does not: a Worker of its own that knows no database.
5. `@locodeck/react` is on npm. A Next.js app built for production shows strings from a delivery, and somebody with the right to it changes one on the page with nothing but their sign-in. Its size is measured the same way as Tolgee's.
6. Self-hosting works with what is there today: the instance serves the same address itself, out of the bucket it has.
7. The comparison page, README, pricing and docs say what is there, and where Tolgee is still better. Every claim about Tolgee names the page of their docs and the day it was read.
8. Suite, isolated review, merge, deploy, checks on the live site, MCP Registry.

## Delivery

### The address

- Hosted: `https://cdn.locodeck.app/p/<key>/vi.json`, `/p/<key>/checkout/vi.json` for a namespace other than `default`, `/p/<key>/index.json` with the version and all files. Self-hosted: the same path at the instance.
- `<key>` is random (128 bits) and says nothing about the project. A new one can be made; the old address is gone within a minute.
- Every answer, also a 404 and a 304, has `access-control-allow-origin: *`. An `ETag` for each file, `cache-control: public, max-age=15, must-revalidate`, `x-content-type-options: nosniff`. GET, HEAD and OPTIONS only.
- What is published is public, and the dashboard says so before the first delivery is made. Descriptions, notes, people and states are never in it.

### What is stored

Files stand in R2 under their hash, so an unchanged file is stored once, and a version is a list of names and hashes:

```
delivery/d/<delivery id>/f/<sha-256>       a file
delivery/d/<delivery id>/v/<number>.json   a version: { version, time, languages, files: { "vi.json": hash } }
delivery/k/<key>                           { delivery, version }: the one that is live
```

- They go into the bucket the instance has for its screenshots, under `delivery/`. Nobody who hosts it has to make another one, and the Worker of the address reads nothing outside that prefix.

- Publishing writes files, then the version, then `k/<key>`, so nobody ever sees half a version.
- The Worker of the address keeps `k/<key>` for 10 seconds and files for good, in the cache of its location.
- The last 50 versions can be brought back, each until 90 days after a newer one replaced it, and the live one always stays. The hourly job deletes the rest, with the files that no version names any more. A delivery or project that goes takes everything along.

### When it is published

- Each change that can touch a delivery notes it (`dirty_since`), wherever it comes from: the API, an import, automatic translation, a bulk action, undo, the trash, a renamed tag, a language that goes. One function does that, and a test goes through every route that writes.
- After the answer the same request waits 3 seconds for more changes, claims the delivery, builds what changed and publishes. Whoever finds it claimed leaves it. Something that changed meanwhile is published by the one who holds the claim.
- A job every minute publishes what was left behind by a request that ended early.
- Nothing is published when all hashes are the same.
- Building reads the strings of the project. An account may read 50 million rows a day for it; past that its deliveries go out every 15 minutes, and the page says so.
- A delivery can be set to publish by hand only.

### Back to an older version

`k/<key>` points to that version, and the delivery is held there: changes are gathered, and nothing goes out until somebody publishes again. There is no `resume` of its own: `publish` goes on with the newest. The page shows that in large type, since a text that does not appear is the first thing people will ask about.

### API

| | |
|---|---|
| `GET, POST /projects/{slug}/deliveries` | `{ name, languages, namespaces, tag, state, format, automatic }`, answers `{ id, url, version, published_at, held, ... }` |
| `PATCH, DELETE .../deliveries/{id}` | `new_address: true` makes another key |
| `POST .../deliveries/{id}/publish` | now |
| `GET .../deliveries/{id}/versions` | number, time, how many files and strings changed, who |
| `POST .../deliveries/{id}/versions/{number}/live` | brings it back and holds it there |

Reading them takes `view`, everything else `manage`. The event `delivery.published` goes to webhooks. CLI: `locodeck delivery` with `list`, `add`, `set`, `publish`, `versions`, `back`, `rm`. MCP: `list_deliveries`, `create_delivery`, `publish_delivery`, `bring_back_version`; no tool deletes one.

### Limits

- 10 deliveries in a project, 25 MB in a version.
- The Worker of the address limits one client address to 300 requests in 10 seconds at a location.

## The window for editing

`/edit`, as `packages/react/EDITING.md` says. New: `project_sites` with the sites that use a project (origin, who added it, when), in the settings of the project, `GET, POST, DELETE /projects/{slug}/sites` with `manage`. The window is a small page of the dashboard with its sign-in, without the rail.

## Pieces

| Piece | Owns |
|---|---|
| Delivery, server | the migration, `worker/delivery/`, `worker/routes/deliveries.ts`, `cdn/` with the Worker of the address, the hourly job and the one each minute |
| Editing, server and window | sites, `/edit` |
| Dashboard | the page Delivery, sites in the settings |
| CLI, MCP, OpenAPI, docs | as before |
| Package | checked in a Next.js app against a real delivery, then published |
| Comparison | `site/compare/tolgee.md`, README, pricing, home page |

## Deploying

New in the account, as the owner was told: the Worker `locodeck-cdn` and `cdn.locodeck.app`. No bucket is made. The migration only adds, the main Worker gets `DELIVERY_URL=https://cdn.locodeck.app`, and `wrangler triggers deploy` turns on the job of each minute.

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/73, deployed as Worker version `b2f5db8d` with the Worker `locodeck-cdn` on 2026-12-25, 06:44 UTC. The database was exported before `0022`, and the counts of its rows were the same after it. The files stand in the bucket of the screenshots, under `delivery/`.

| Done means | What was seen |
|---|---|
| 1 | On the live site, in the API, the CLI, over MCP and in a browser on a computer and a phone: a delivery was made, changed, published, given another address and deleted |
| 2 | On the live site, 20 of 20 changes: at the address after 12.5 seconds in the middle and 15.3 at the longest, in a browser that had the older file after 14.4 and 30.0 |
| 3 | On the live site: version 1 was at the address after 8.5 seconds and stayed while a text changed. Publishing brought the newest after 8.2 |
| 4 | `cdn.locodeck.app` is a Worker of its own, bound to storage and to no database |
| 5 | Open, with 0.12.0 |
| 6 | A local instance without the setting `DELIVERY_URL` serves the same files under `/p/`, in the tests |
| 7 | [The comparison](../../site/compare/tolgee.md) names delivery, comments and formats, each claim with the page and the day |
| 8 | 1,522 tests passed on the commit that was merged. Isolated reviews, whose findings are fixed. 15 kinds of answers of the live API agree with its OpenAPI document. MCP with 37 tools. 0.11.0 is the latest in the MCP Registry. The logs of both Workers had no error in the 20 minutes after |

- In the first minute after `cdn.locodeck.app` was made, two requests got a 500 that the Worker never saw. 900 requests four minutes later got none.
- One request or job that stands still for longer than its 90 seconds can leave a gap for the next job to close, at most a minute later. When it is the hourly cleaning, and somebody brings back in that moment the very version that is too old, that version cannot be given another address until the next publishing.
- A file that went up while both storage and the database failed can stay in storage unused until its delivery is deleted.
