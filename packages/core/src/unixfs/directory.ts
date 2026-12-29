import { demand } from "../abi.js";
import { sha256, murmur } from "./hash.js";

export type Link = { cid: string; size: bigint };
const encoder = new TextEncoder();
const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
export function base32(bytes: Uint8Array) {
  let bits = 0,
    word = 0,
    out = "b";
  for (const byte of bytes) {
    word = (word << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(word >>> bits) & 31]!;
    }
  }
  if (bits) out += alphabet[(word << (5 - bits)) & 31]!;
  return out;
}
function cidBytes(cid: string) {
  const result: number[] = [];
  let bits = 0,
    word = 0;
  for (const c of cid.slice(1)) {
    const digit = alphabet.indexOf(c);
    demand(digit >= 0, "STORAGE_ERROR");
    word = (word << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      result.push((word >>> bits) & 255);
    }
  }
  demand(
    cid.length === 59 &&
      cid[0] === "b" &&
      result[0] === 1 &&
      (result[1] === 112 || result[1] === 85) &&
      result[2] === 18 &&
      result[3] === 32 &&
      (word & 3) === 0,
    "STORAGE_ERROR",
  );
  return result;
}
export function blockCid(block: Uint8Array) {
  return base32(Uint8Array.of(1, 112, 18, 32, ...sha256(block)));
}
function variable(value: number | bigint) {
  let n = BigInt(value);
  demand(n >= 0n && n <= 0xffffffffffffffffn, "STORAGE_ERROR");
  const bytes: number[] = [];
  while (n > 127n) {
    bytes.push(128 + Number(n & 127n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return bytes;
}
function field(tag: number, data: number[]) {
  return [tag, ...variable(data.length), ...data];
}
// File roots always wrap the raw leaves, including a final one-child group.
// Hash length is fixed so their cumulative Tsize needs only the byte length.
export function fileSize(length: number) {
  let level: { size: bigint; length: number }[] = [];
  for (let pos = 0; pos < length; pos += 262144) {
    const chunk = Math.min(262144, length - pos);
    level.push({ size: BigInt(chunk), length: chunk });
  }
  if (!level.length) return 6n;
  do {
    const next: typeof level = [];
    for (let pos = 0; pos < level.length; pos += 174) {
      const group = level.slice(pos, pos + 174);
      let logical = 0,
        total = 0n,
        blocks = 0;
      for (const child of group) {
        logical += child.length;
        blocks += 1 + variable(child.length).length;
        // PBLink: outer tag/length, 36-byte CID, empty Name and Tsize.
        total += child.size + BigInt(43 + variable(child.size).length);
      }
      const data = 3 + variable(logical).length + blocks;
      next.push({
        length: logical,
        size: total + BigInt(1 + variable(data).length + data),
      });
    }
    level = next;
  } while (level.length > 1);
  return level[0]!.size;
}
export function compareNames(a: string, b: string) {
  const x = encoder.encode(a),
    y = encoder.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++)
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}
type Named = Link & { name: string };
function encode(links: Named[], data: number[], limit: number) {
  const bytes: number[] = [];
  let sum = 0n;
  for (const { name, cid, size } of links) {
    const link = [
      ...field(10, cidBytes(cid)),
      ...field(18, [...encoder.encode(name)]),
      24,
      ...variable(size),
    ];
    bytes.push(...field(18, link));
    if (bytes.length > limit) return;
    sum += size;
  }
  bytes.push(...field(10, data));
  if (bytes.length > limit) return;
  const size = sum + BigInt(bytes.length);
  demand(size <= 0xffffffffffffffffn, "STORAGE_ERROR");
  return { cid: blockCid(Uint8Array.from(bytes)), size };
}
type Hashed = Named & { hash: bigint };
function shard(items: Hashed[], depth: number): Link {
  demand(depth < 8, "STORAGE_ERROR");
  const groups = new Map<number, Hashed[]>();
  const bits = new Uint8Array(32);
  for (const item of items) {
    const bucket = Number((item.hash >> BigInt(56 - depth * 8)) & 255n);
    const group = groups.get(bucket) ?? [];
    group.push(item);
    groups.set(bucket, group);
    const offset = 31 - (bucket >> 3);
    bits[offset] = bits[offset]! | (1 << (bucket & 7));
  }
  const links: Named[] = [];
  for (const [index, group] of [...groups].sort(([a], [b]) => a - b)) {
    const prefix = index.toString(16).toUpperCase().padStart(2, "0");
    if (group.length === 1)
      links.push({ ...group[0]!, name: prefix + group[0]!.name });
    else links.push({ ...shard(group, depth + 1), name: prefix });
  }
  const bitmap = bits.subarray(bits.findIndex((b) => b !== 0));
  const result = encode(
    links,
    [8, 5, ...field(18, [...bitmap]), 40, 34, 48, 128, 2],
    2097152,
  );
  demand(result, "STORAGE_ERROR");
  return result;
}
export function directory(entries: ReadonlyMap<string, Link>): Link {
  const links = [...entries]
    .map(([name, link]) => ({ ...link, name }))
    .sort((a, b) => compareNames(a.name, b.name));
  return (
    encode(links, [8, 1], 262144) ??
    shard(
      links.map((link) => ({
        ...link,
        hash: murmur(encoder.encode(link.name)),
      })),
      0,
    )
  );
}
