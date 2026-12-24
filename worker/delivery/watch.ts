// Brings what a request writes to the deliveries of its project. It listens to the statements of the request
// and of its background work (WriteMeter in worker/limits.ts), so no route has to think of it: an import, a
// translation by AI, an action on many strings and taking it back all write the same tables.
import { sql } from "../sql.ts";
import type { Bindings } from "../types.ts";
import { fireWebhooks, type ExecutionCtxLike } from "../webhooks.ts";
import { publishDue } from "./publish.ts";

// What a file of a delivery is made of
const STRINGS = /\b(?:insert(?:\s+or\s+\w+)?\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+(?:translations|keys|key_tags|languages)\b/i;

// How long a change waits for others, which then go out with it
const SETTLE_MS = 3000;

/** For a request that is about one project, by its path. */
export function watchOf(bindings: Bindings, path: string, ctx: ExecutionCtxLike): DeliveryWatch | null {
  const [, slug] = /^\/v1\/projects\/([^/]+)\/./.exec(path) ?? [];
  if (!slug) return null;
  try {
    return new DeliveryWatch(bindings, decodeURIComponent(slug), ctx);
  } catch {
    // no route finds a project by a path that cannot be read
    return null;
  }
}

class DeliveryWatch {
  private isNew = false;
  private running = false;
  private readonly bindings: Bindings;
  private readonly slug: string;
  private readonly ctx: ExecutionCtxLike;

  // `bindings` have the database itself: what a delivery writes about itself is no work of the request
  constructor(bindings: Bindings, slug: string, ctx: ExecutionCtxLike) {
    this.bindings = bindings;
    this.slug = slug;
    this.ctx = ctx;
  }

  wrote(statement: string): void {
    if (this.isNew || !STRINGS.test(statement)) return;
    this.isNew = true;
    if (this.running) return;
    this.running = true;
    this.ctx.waitUntil(
      this.run()
        .catch((e) => {
          console.error(JSON.stringify({ level: "error", message: "a change did not reach the deliveries of its project", project: this.slug, error: e instanceof Error ? e.message : String(e) }));
        })
        .finally(() => (this.running = false)),
    );
  }

  private async run(): Promise<void> {
    while (this.isNew) {
      this.isNew = false;
      const { results } = await sql`UPDATE deliveries SET changes = changes + 1 WHERE project_id = (SELECT id FROM projects WHERE slug = ${this.slug})
        RETURNING project_id, automatic = 1 AND live = version AS waits`
        .on(this.bindings.DB)
        .all<{ project_id: string; waits: number }>();
      if (!results.some(({ waits }) => waits)) continue;
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if (this.isNew) continue;
      const project = { id: results[0].project_id, slug: this.slug };
      await publishDue(this.bindings, project.id, ({ id, name, version }) => {
        fireWebhooks(this.ctx, this.bindings, project, "delivery.published", { id, name, version });
      });
    }
  }
}
