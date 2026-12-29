import { CoreError, demand } from "../abi.js";
import { base32, blockCid, type Link } from "./directory.js";
import type { WorkbenchClient } from "../host.js";

// ABI §4.3 guarantees root-first CARv1. Return from the iterator as soon as
// the first block is complete; never consume the linked files or subtrees.
async function rootBlock(host: WorkbenchClient, cid: string) {
  const result = await host.downloadCar({ target: { root: cid, path: "/" } });
  demand(result.rootCid === cid && result.nodeCid === cid, "STORAGE_ERROR");
  let length = 0,
    shift = 0,
    skip = 0,
    offset = 0;
  let header = true;
  let record: Uint8Array | undefined;
  for await (const chunk of result.stream) {
    demand(chunk instanceof Uint8Array, "STORAGE_ERROR");
    let i = 0;
    while (i < chunk.length) {
      if (skip) {
        const n = Math.min(skip, chunk.length - i);
        skip -= n;
        i += n;
        continue;
      }
      if (!record) {
        const byte = chunk[i++]!;
        demand(shift <= 21, "STORAGE_ERROR");
        length += (byte & 127) << shift;
        shift += 7;
        if (byte & 128) continue;
        if (header) {
          demand(length > 0 && length <= 4096, "STORAGE_ERROR");
          skip = length;
          header = false;
          length = shift = 0;
        } else {
          demand(length > 36 && length <= 2097152 + 36, "STORAGE_ERROR");
          record = new Uint8Array(length);
        }
        continue;
      }
      const n = Math.min(record.length - offset, chunk.length - i);
      record.set(chunk.subarray(i, i + n), offset);
      offset += n;
      i += n;
      if (offset === record.length) {
        const block = record.subarray(36);
        demand(
          base32(record.subarray(0, 36)) === cid && blockCid(block) === cid,
          "STORAGE_ERROR",
        );
        return block;
      }
    }
  }
  throw new CoreError("STORAGE_ERROR", "Truncated directory CAR");
}
class Reader {
  readonly data: Uint8Array;
  pos = 0;
  constructor(data: Uint8Array) {
    this.data = data;
  }
  number() {
    let value = 0n;
    for (let i = 0n; i <= 63n; i += 7n) {
      const byte = this.data[this.pos++];
      demand(byte !== undefined, "STORAGE_ERROR");
      value |= BigInt(byte & 127) << i;
      if (byte < 128) {
        demand(value <= 0xffffffffffffffffn, "STORAGE_ERROR");
        return value;
      }
    }
    throw new CoreError("STORAGE_ERROR", "Invalid directory varint");
  }
  bytes(tag: number) {
    demand(this.data[this.pos++] === tag, "STORAGE_ERROR");
    const size = Number(this.number());
    const start = this.pos;
    this.pos += size;
    demand(this.pos <= this.data.length, "STORAGE_ERROR");
    return this.data.subarray(start, this.pos);
  }
}
export async function readDirectory(host: WorkbenchClient, root: string) {
  const entries = new Map<string, Link>();
  const shards = [root];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const cid of shards) {
    const reader = new Reader(await rootBlock(host, cid));
    const links = [];
    while (reader.data[reader.pos] === 18) {
      const link = new Reader(reader.bytes(18));
      const child = base32(link.bytes(10));
      const name = decoder.decode(link.bytes(18));
      demand(link.data[link.pos++] === 24, "STORAGE_ERROR");
      const size = link.number();
      demand(link.pos === link.data.length, "STORAGE_ERROR");
      links.push({ name, cid: child, size });
    }
    const data = reader.bytes(10);
    demand(
      reader.pos === reader.data.length &&
        data[0] === 8 &&
        (data[1] === 1 || data[1] === 5),
      "STORAGE_ERROR",
    );
    for (const link of links) {
      const name = data[1] === 5 ? link.name.slice(2) : link.name;
      if (!name && data[1] === 5) shards.push(link.cid);
      else {
        demand(name && !entries.has(name), "STORAGE_ERROR");
        entries.set(name, { cid: link.cid, size: link.size });
      }
    }
  }
  return entries;
}
