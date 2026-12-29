// FIPS 180-4 SHA-256 for bounded DAG-PB blocks. Core runs without access to
// platform crypto, randomness or an external runtime dependency.
const constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const right = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));
export function sha256(bytes: Uint8Array) {
  const state = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ];
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 128;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15]!,
        y = w[i - 2]!;
      w[i] =
        w[i - 16]! +
        (right(x, 7) ^ right(x, 18) ^ (x >>> 3)) +
        w[i - 7]! +
        (right(y, 17) ^ right(y, 19) ^ (y >>> 10));
    }
    let a = state[0]!,
      b = state[1]!,
      c = state[2]!,
      d = state[3]!,
      e = state[4]!,
      f = state[5]!,
      g = state[6]!,
      h = state[7]!;
    for (let i = 0; i < 64; i++) {
      const t =
        h +
        (right(e, 6) ^ right(e, 11) ^ right(e, 25)) +
        ((e & f) ^ (~e & g)) +
        constants[i]! +
        w[i]!;
      const u =
        (right(a, 2) ^ right(a, 13) ^ right(a, 22)) +
        ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + t) | 0;
      d = c;
      c = b;
      b = a;
      a = (t + u) | 0;
    }
    for (const [i, n] of [a, b, c, d, e, f, g, h].entries())
      state[i] = (state[i]! + n) | 0;
  }
  const out = new DataView(new ArrayBuffer(32));
  state.forEach((word, i) => {
    out.setUint32(i * 4, word);
  });
  return new Uint8Array(out.buffer);
}

const u64 = (x: bigint) => BigInt.asUintN(64, x);
function mix(x: bigint) {
  x = u64((x ^ (x >> 33n)) * 0xff51afd7ed558ccdn);
  x = u64((x ^ (x >> 33n)) * 0xc4ceb9fe1a85ec53n);
  return x ^ (x >> 33n);
}
function left(x: bigint, k: bigint) {
  return u64(x << k) | (u64(x) >> (64n - k));
}
// UnixFS uses the big-endian first lane of MurmurHash3 x64-128.
export function murmur(bytes: Uint8Array) {
  const p = 0x87c37b91114253d5n,
    q = 0x4cf5ad432745937fn;
  let a = 0n,
    b = 0n;
  for (let i = 0; i < bytes.length; i += 16) {
    let x = 0n,
      y = 0n;
    const end = Math.min(16, bytes.length - i);
    for (let j = end - 1; j >= 0; j--) {
      const v = BigInt(bytes[i + j]!);
      if (j >= 8) y = y * 256n + v;
      else x = x * 256n + v;
    }
    a ^= u64(left(x * p, 31n) * q);
    if (end === 16) a = u64((left(a, 27n) + b) * 5n + 0x52dce729n);
    b ^= u64(left(y * q, 33n) * p);
    if (end === 16) b = u64((left(b, 31n) + a) * 5n + 0x38495ab5n);
  }
  const n = BigInt(bytes.length);
  a = u64((a ^ n) + (b ^ n));
  b = u64((b ^ n) + a);
  return u64(mix(a) + mix(b));
}
