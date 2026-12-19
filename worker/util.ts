export const VERSION = "0.2.0";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function err(status: number, code: string, message: string, details?: unknown): ApiError {
  return new ApiError(status, code, message, details);
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function uuid(): string {
  return crypto.randomUUID();
}

const te = new TextEncoder();

export async function sha256hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", te.encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `ldk_${prefix}_${hex}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function encodeCursor(id: string): string {
  return btoa(id);
}

export function decodeCursor(cursor: string): string {
  try {
    return atob(cursor);
  } catch {
    throw err(400, "validation", "Invalid cursor");
  }
}

export function reqString(obj: Record<string, unknown>, field: string, max = 1000): string {
  const v = obj[field];
  if (typeof v !== "string" || v.length === 0) {
    throw err(400, "validation", `Missing or invalid field: ${field}`, { field });
  }
  if (v.length > max) {
    throw err(400, "validation", `Field too long: ${field} (max ${max})`, { field });
  }
  return v;
}

export function optString(obj: Record<string, unknown>, field: string, max = 1000): string {
  const v = obj[field];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > max) {
    throw err(400, "validation", `Invalid field: ${field}`, { field });
  }
  return v;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, ""); // cutting at 64 can leave a trailing hyphen
}

export function checkLangTag(tag: string): void {
  if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(tag)) {
    throw err(400, "validation", "Invalid language tag", { tag });
  }
}

export function checkKey(key: string): void {
  if (key.includes("/")) {
    throw err(400, "validation", "Keys must not contain '/'", { key });
  }
}

export function limitParam(url: URL, def = 50, max = 200): number {
  const raw = url.searchParams.get("limit");
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw err(400, "validation", `Invalid limit (1-${max})`);
  }
  return n;
}
