// The MCP tools for what people ask about strings, and for what is new for the caller (worker/routes/comments.ts
// and worker/routes/notifications.ts). They get the API as a function (worker/mcp-bulk.ts), and leave out of an
// answer what a model does not need to read.

import { ToolFailure, type Api, type Args } from "./mcp-bulk.ts";

const shortComment = ({ id, by, yours, text, created_at, edited_at }: Args) => ({
  id,
  by: by.name ?? (by.type === "user" ? "someone" : "API key"),
  ...(yours ? { yours } : {}),
  // the first of a thread keeps its place when it is deleted, without its text
  ...(text === "" ? { deleted: true } : { text }),
  created_at,
  ...(edited_at ? { edited_at } : {}),
});

const place = ({ id, namespace, key, language }: Args) => ({ thread: id, namespace, key, language });
const shortThread = (thread: Args) => ({ ...place(thread), open: thread.resolved_at === null, comments: thread.comments.map(shortComment) });

export async function listComments(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  const { key, namespace, language, state = "open", limit, cursor } = a;
  // an empty language asks for what is about a string as a whole, and an empty value of `query` is not sent
  const { data, next_cursor } = await api("GET", `${path}/comments${language === "" ? "?language=" : ""}`, {
    query: { key, namespace, language, state: state === "all" ? undefined : state, limit, cursor },
  });
  return { data: data.map(shortThread), next_cursor };
}

export async function addComment(api: Api, path: string, a: Args, asKey: boolean): Promise<Record<string, unknown>> {
  const { key, namespace, language, thread, text, mentions } = a;
  if (!key === !thread) throw new ToolFailure("Pass key to ask about a string, or thread to answer in one that list_comments shows");
  if (thread && (namespace || language)) throw new ToolFailure("Leave out namespace and language: an answer is about the string and the language of its thread");
  const res = await api("POST", `${path}/comments`, { body: { key, namespace, language, thread, text, mentions } });
  const names = res.not_found.join(", ");
  const note = asKey
    ? `A project API key names nobody, so nobody was told as ${names}.`
    : `Nobody was told as ${names}: no person of the project has that name, or several do. To say who is meant, answer in this thread and pass their user_id from list_members as mentions.`;
  return { id: res.id, ...(res.thread ? place(res.thread) : {}), not_found: res.not_found, ...(names ? { note } : {}) };
}

// `thread` is a segment of a path
export async function resolveComment(api: Api, path: string, thread: string, resolved: boolean): Promise<Record<string, unknown>> {
  const res = await api("PATCH", `${path}/comments/${thread}`, { body: { resolved } });
  return { ...place(res.thread), open: res.thread.resolved_at === null };
}

export async function listNotifications(api: Api, a: Args): Promise<Record<string, unknown>> {
  const res = await api("GET", "/v1/notifications", { query: { unread: a.unread === false ? undefined : "1", limit: a.limit, cursor: a.cursor } });
  // where the names stand in a text is for whoever draws it
  return { ...res, data: res.data.map(({ mentions, ...line }: Args) => line) };
}
