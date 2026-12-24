// The status page of locodeck: a Worker of its own with a database of its own, so that it can say that
// the app is down. Every minute it tries the app (checks.ts) and files how that went (store.ts); the page
// (page.ts) and /status.json show the last 90 days.
//
// The look comes from the app's own files. They are bundled here, so nothing is asked of the app.
import font from "../../public/fonts/google-sans-flex-latin.woff2";
import icon from "../../public/favicon.svg";
import tokens from "../../public/css/tokens.css";
import base from "../../public/css/base.css";
import own from "./page.css";
import { run, type Env } from "./checks.ts";
import { respond, type Files } from "./routes.ts";

const files: Files = { style: [tokens, base, own].join("\n"), icon, font };

export default {
  fetch: (request: Request, env: Env): Promise<Response> => respond(request, env, files),
  scheduled: (_controller: ScheduledController, env: Env): Promise<void> => run(env),
};
