// Whose requests a rate limit counts. On its own, as the Worker of the deliveries (cdn/) has little else.

// The client address Cloudflare reports, as a rate limit key. IPv6 clients count by /64 prefix,
// since one client usually holds the whole prefix. Null when the request did not come through
// Cloudflare: local development (wrangler dev) sees loopback addresses only, Cloudflare never
// reports one, and nothing is limited there.
export function limitedAddress(headers: Headers): string | null {
  const ip = headers.get("cf-connecting-ip")?.trim().toLowerCase();
  if (!ip || /^(127\.|::1$|::ffff:127\.)/.test(ip)) return null;
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const front = head ? head.split(":") : [];
  const back = tail === undefined ? [] : tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
