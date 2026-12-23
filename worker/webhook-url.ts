// Which URLs a webhook may have (worker/webhooks.ts): http or https, and not an address that leads
// into a private network or to the machine itself. Only what the URL says is checked: a name is not
// looked up, so a public name may still lead to a private address.
import { err } from "./util.ts";

type Reach = "public" | "private" | "link-local";

// The IPv4 ranges that are not on the public internet, from IANA's registry of special-purpose
// addresses, with multicast and the reserved end of the address space.
const IPV4_RANGES: [base: string, prefix: number, reach: Reach][] = [
  ["0.0.0.0", 8, "private"], // this host
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "private"], // shared address space of providers
  ["127.0.0.0", 8, "private"], // loopback
  ["169.254.0.0", 16, "link-local"], // also where clouds serve their metadata
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "private"], // protocol assignments
  ["192.0.2.0", 24, "private"], // documentation
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "private"], // benchmarks
  ["198.51.100.0", 24, "private"], // documentation
  ["203.0.113.0", 24, "private"], // documentation
  ["224.0.0.0", 3, "private"], // multicast, reserved and broadcast
];

// The IPv6 ranges that hold an IPv4 address, and how many bits follow it: such an address leads
// where that one does. The first also holds the unspecified address :: and the loopback ::1, as
// 0.0.0.0 and 0.0.0.1.
const IPV4_INSIDE: [base: string, prefix: number, after: number][] = [
  ["::", 96, 0], // IPv4-compatible
  ["::ffff:0:0", 96, 0], // IPv4-mapped
  ["64:ff9b::", 96, 0], // translated by NAT64
  ["2002::", 16, 80], // 6to4
];

// The rest of IPv6: only 2000::/3 is on the public internet, less these ranges of it.
const IPV6_PUBLIC: [base: string, prefix: number] = ["2000::", 3];
const IPV6_NOT_PUBLIC: [base: string, prefix: number][] = [
  ["2001::", 23], // protocol assignments, Teredo among them
  ["2001:db8::", 32], // documentation
  ["3fff::", 20], // documentation
];
const IPV6_LINK_LOCAL: [base: string, prefix: number] = ["fe80::", 10];

const ipv4 = (text: string) => text.split(".").reduce((n, part) => n * 256n + BigInt(part), 0n);

// An IPv6 address as the URL parser writes it: up to eight groups of hex digits, the longest run of
// zero groups as "::", an IPv4 address at its end as two groups.
function ipv6(text: string): bigint {
  const [left, right] = text.split("::").map((half) => (half ? half.split(":") : []));
  const zeros = right ? Array<string>(8 - left.length - right.length).fill("0") : [];
  return [...left, ...zeros, ...(right ?? [])].reduce((n, group) => n * 65536n + BigInt(`0x${group}`), 0n);
}

const within = (address: bigint, base: bigint, prefix: number, bits: number) =>
  address >> BigInt(bits - prefix) === base >> BigInt(bits - prefix);
const within6 = (address: bigint, [base, prefix]: readonly [string, number, ...unknown[]]) => within(address, ipv6(base), prefix, 128);

const reachOfIpv4 = (address: bigint): Reach =>
  IPV4_RANGES.find(([base, prefix]) => within(address, ipv4(base), prefix, 32))?.[2] ?? "public";

function reachOfIpv6(address: bigint): Reach {
  const holds = IPV4_INSIDE.find((range) => within6(address, range));
  if (holds) return reachOfIpv4((address >> BigInt(holds[2])) & 0xffffffffn);
  if (within6(address, IPV6_LINK_LOCAL)) return "link-local";
  return within6(address, IPV6_PUBLIC) && !IPV6_NOT_PUBLIC.some((range) => within6(address, range)) ? "public" : "private";
}

// Where a URL's host leads. The URL parser has written an IPv4 address in its four decimal parts,
// however it was sent (127.1, 0x7f000001), and an IPv6 address in brackets.
function reachOf(hostname: string): Reach {
  // a name may end in the dot of the root: "localhost." is localhost
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "private";
  if (host.startsWith("[")) return reachOfIpv6(ipv6(host.slice(1, -1)));
  // only a whole address counts: a name such as 10.example.com is public
  return /^\d+(\.\d+){3}$/.test(host) ? reachOfIpv4(ipv4(host)) : "public";
}

/**
 * Checks a webhook's URL and returns it as it is stored: serialized by the URL parser (u.href), so
 * spaces around it are gone and two spellings of one address are one string. Whether a PATCH points a
 * webhook somewhere else compares these strings. `allowPrivate` lets addresses of this machine and of
 * private networks pass, for an instance that runs locally; link-local ones never do.
 */
export function checkWebhookUrl(url: string, allowPrivate: boolean): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw err(400, "validation", "Invalid webhook url", { field: "url" });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw err(400, "validation", "webhook url must be http(s)", { field: "url" });
  }
  const reach = reachOf(u.hostname);
  // link-local / cloud metadata endpoints are never legitimate targets
  if (reach === "link-local") {
    throw err(400, "validation", "webhook url must not target link-local addresses", { field: "url" });
  }
  // the others only make sense against a locally-run instance
  if (reach === "private" && !allowPrivate) {
    throw err(400, "validation", "webhook url must be a public host", { field: "url" });
  }
  // the parser percent-encodes what needs it, so the stored form can be longer than the one sent: the
  // message says so, since the URL sent may be within the limit
  if (u.href.length > 1000) {
    throw err(400, "validation", "Field too long: url (max 1000 characters once encoded)", { field: "url" });
  }
  return u.href;
}
