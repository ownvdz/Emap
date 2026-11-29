/* eslint-disable no-bitwise */
// 블루투스 취소·해결 메시지를 위조하지 못하게 하는 증명 값 (외부 라이브러리 없이 동작하는 SHA-256)
//
// 요청을 만들 때: reveal = H(비밀 키 + 요청 id) 를 기기 안에서만 계산하고, 요청 패킷에는 commit = H(reveal) 만 싣는다.
// 취소·해결할 때: reveal 을 공개한다. 받은 기기는 H(reveal) 이 요청의 commit 과 같을 때만 반영한다.
// owner ID 는 요청 패킷에 그대로 퍼지므로 그것만으로는 누구나 남의 요청을 취소할 수 있었다.
// reveal 은 요청마다 다르므로, 한 요청의 취소 메시지를 보고 다른 요청을 취소할 수도 없다.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    } else if (c < 0x10000) {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    } else {
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return out;
}

export function sha256(msg: string): Uint8Array {
  const bytes = utf8Bytes(msg);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) {
    bytes.push(0);
  }
  for (let i = 7; i >= 0; i--) {
    bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  }
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = h[i] >>> 24;
    out[i * 4 + 1] = (h[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (h[i] >>> 8) & 0xff;
    out[i * 4 + 3] = h[i] & 0xff;
  }
  return out;
}

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// 해시 앞부분을 영숫자로 바꾼다. 62로 나눈 나머지라 약간 치우치지만 글자당 약 5.9비트
const toAlnum = (b: Uint8Array, len: number) => {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += ALNUM[b[i] % 62];
  }
  return s;
};

export const REVEAL_LEN = 12; // 약 71비트
export const COMMIT_LEN = 10; // 약 59비트. 요청 수명(12시간) 안에 맞는 값을 찾아내기는 현실적으로 불가능

export const isReveal = (v: unknown): v is string =>
  typeof v === 'string' && v.length === REVEAL_LEN && /^[A-Za-z0-9]+$/.test(v);
export const isCommit = (v: unknown): v is string =>
  typeof v === 'string' && v.length === COMMIT_LEN && /^[A-Za-z0-9]+$/.test(v);

// 내 비밀 키로 요청별 reveal 을 만든다. 같은 키·id면 항상 같은 값이라 앱을 다시 켜도 취소할 수 있다
export const revealFor = (secretKey: string, reportId: string): string =>
  toAlnum(sha256(`emap-reveal:${secretKey}:${reportId}`), REVEAL_LEN);

export const commitOf = (reveal: string): string => toAlnum(sha256(`emap-commit:${reveal}`), COMMIT_LEN);
