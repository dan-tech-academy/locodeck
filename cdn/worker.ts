// The address of the deliveries as a Worker of its own (cdn.locodeck.app). It knows storage and no database,
// so apps get their strings also while the instance is down or being updated.
import { isDeliveryPath, serveDelivery } from "../worker/delivery/serve.ts";

type Env = { STORAGE: R2Bucket; LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }; HOME?: string };

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/" && env.HOME) return Response.redirect(env.HOME, 302);
    if (!isDeliveryPath(pathname)) return new Response("Not found", { status: 404 });
    return serveDelivery(request, { storage: env.STORAGE, cache: caches.default, limiter: env.LIMITER, waitUntil: (work) => ctx.waitUntil(work) });
  },
};
