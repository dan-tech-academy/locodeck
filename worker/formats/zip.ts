// The little of ZIP that an Excel workbook needs: read some entries, and write the file again with some of
// them changed. The others are copied as they are, without unpacking them.
import { err } from "../util.ts";

type Entry = { name: string; method: number; crc: number; size: number; packed: Uint8Array };
export type Zip = {
  names: string[];
  // the text of an entry, or null when there is none of that name
  text: (name: string) => Promise<string | null>;
  // the file with these entries instead of its own
  replace: (texts: Map<string, string>) => Promise<Uint8Array>;
};

const invalid = (why: string) => err(400, "validation", `data is not a valid .xlsx file: ${why}`);

const END = 0x06054b50;
const DIRECTORY = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 5_000;
// What the entries that are read may hold together once unpacked, whatever the file says about their sizes
const MAX_UNPACKED = 20 * 1024 * 1024;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crcOf(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const streamOf = (bytes: Uint8Array) => new Blob([bytes]).stream();

async function inflate({ packed, size, crc, method }: Entry, max: number): Promise<Uint8Array> {
  if (method !== 0 && method !== 8) throw invalid("it is packed in a way that is not known here");
  if (size > max) throw err(413, "too_large", "data is too large once unpacked. Split the workbook into several files");
  const parts: Uint8Array[] = [];
  let total = 0;
  if (method === 0) parts.push(packed);
  else {
    const reader = streamOf(packed).pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        // it goes on for longer than it says: what is behind that is not looked at
        if (total > size) break;
        parts.push(value);
      }
    } catch {
      throw invalid("an entry in it is damaged");
    } finally {
      // of a stream that failed there is nothing to stop
      await reader.cancel().catch(() => {});
    }
  }
  const bytes = joined(parts);
  if (total > size || bytes.length !== size || crcOf(bytes) !== crc) throw invalid("an entry in it is damaged, or does not have the size that the file says");
  return bytes;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await new Response(streamOf(bytes).pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
}

export function openZip(data: Uint8Array): Zip {
  // what Excel makes of a workbook with a password, and the files of Excel before 2007
  if (data[0] === 0xd0 && data[1] === 0xcf) throw err(400, "validation", "data is an old .xls file, or a workbook with a password. Save it as .xlsx without a password");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  for (const first = Math.max(0, end - 0xffff); end >= first && view.getUint32(end, true) !== END; end--);
  if (end < 0 || view.getUint32(end, true) !== END) throw invalid("it is no ZIP file, or cut off");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count > MAX_ENTRIES || at === 0xffffffff) throw invalid("it has too many entries");

  const entries = new Map<string, Entry>();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || view.getUint32(at, true) !== DIRECTORY) throw invalid("its list of entries is damaged");
    const flags = view.getUint16(at + 8, true);
    const [packedSize, size, local] = [view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint32(at + 42, true)];
    const lengths = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true)];
    const name = decoder.decode(data.subarray(at + 46, at + 46 + lengths[0]));
    if (flags & 1) throw err(400, "validation", "data has a password. Save the workbook without one");
    if (local + 30 > data.length || view.getUint32(local, true) !== LOCAL) throw invalid("an entry is not where the file says");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + packedSize > data.length) throw invalid("an entry is longer than the file");
    if (entries.has(name)) throw invalid("it has two entries with one name");
    entries.set(name, { name, method: view.getUint16(at + 10, true), crc: view.getUint32(at + 16, true), size, packed: data.subarray(start, start + packedSize) });
    at += 46 + lengths[0] + lengths[1] + lengths[2];
  }

  let left = MAX_UNPACKED;
  return {
    names: [...entries.keys()],
    async text(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const bytes = await inflate(entry, left);
      left -= bytes.length;
      const isUtf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
      return new TextDecoder(isUtf16 ? (bytes[0] === 0xff ? "utf-16le" : "utf-16be") : "utf-8").decode(bytes);
    },
    replace: async (texts) => zipOf([...entries.values()].filter(({ name }) => !texts.has(name)), texts, [...entries.keys()]),
  };
}

async function zipOf(kept: Entry[], texts: Map<string, string>, order: string[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const all = new Map(kept.map((entry) => [entry.name, entry]));
  for (const [name, text] of texts) {
    const bytes = encoder.encode(text);
    all.set(name, { name, method: 8, crc: crcOf(bytes), size: bytes.length, packed: await deflate(bytes) });
  }
  const files: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  for (const name of order) {
    const { method, crc, size, packed } = all.get(name)!;
    const path = encoder.encode(name);
    // The date is always the first that ZIP has, so that the same texts make the same file.
    const head = new Uint8Array(30 + path.length);
    const local = new DataView(head.buffer);
    local.setUint32(0, LOCAL, true);
    const common = (view: DataView, from: number) => {
      view.setUint16(from, 20, true);
      view.setUint16(from + 2, 0x0800, true);
      view.setUint16(from + 4, method, true);
      view.setUint16(from + 8, 0x21, true);
      view.setUint32(from + 10, crc, true);
      view.setUint32(from + 14, packed.length, true);
      view.setUint32(from + 18, size, true);
      view.setUint16(from + 22, path.length, true);
    };
    common(local, 4);
    head.set(path, 30);
    const listed = new Uint8Array(46 + path.length);
    const view = new DataView(listed.buffer);
    view.setUint32(0, DIRECTORY, true);
    view.setUint16(4, 20, true);
    common(view, 6);
    view.setUint32(42, at, true);
    listed.set(path, 46);
    files.push(head, packed);
    directory.push(listed);
    at += head.length + packed.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END, true);
  end.setUint16(8, directory.length, true);
  end.setUint16(10, directory.length, true);
  end.setUint32(12, directory.reduce((sum, item) => sum + item.length, 0), true);
  end.setUint32(16, at, true);
  return joined([...files, ...directory, new Uint8Array(end.buffer)]);
}

export const writeZip = (texts: Map<string, string>): Promise<Uint8Array> => zipOf([], texts, [...texts.keys()]);
