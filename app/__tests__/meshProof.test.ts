import { commitOf, revealFor, sha256 } from '../src/core/proof';
import {
  bookAdd,
  bookResolve,
  createBook,
  decodeWire,
  encodeReport,
  encodeResolve,
  MAX_PACKET_BYTES,
  utf8Length,
} from '../src/core/reports';

const hex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

test('sha256 표준 값과 같다', () => {
  expect(hex(sha256(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  expect(hex(sha256('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  expect(hex(sha256('a'.repeat(1000)))).toBe(
    '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3',
  );
  expect(hex(sha256('한글'))).toBe(require('crypto').createHash('sha256').update('한글').digest('hex'));
});

const SECRET = 'S3cretKeyForTesting_0123456789ab';
const base = { id: 'AbCd1234', kind: 'sos' as const, sub: 'i', count: 3, lat: 37.56, lng: 126.97, posAge: 0 };

function makeReport(note = '') {
  const proof = commitOf(revealFor(SECRET, base.id));
  return encodeReport({ ...base, note, proof }, 'runA1234', 'ownr5678', 3);
}

test('요청 패킷은 크기 한도 안이고, 증명 commit 이 없으면 받지 않는다', () => {
  const w = makeReport('여기 사람이 많이 갇혀 있어요 빨리 와 주세요');
  expect(utf8Length(JSON.stringify(w))).toBeLessThanOrEqual(MAX_PACKET_BYTES);
  expect(decodeWire(w, 0)?.type).toBe('report');
  const { q, ...noProof } = w;
  expect(q).toHaveLength(10);
  expect(decodeWire(noProof, 0)).toBeNull();
});

test('reveal 이 맞을 때만 취소·해결된다', () => {
  const book = createBook();
  const d = decodeWire(makeReport(), 0);
  if (d?.type !== 'report') {
    throw new Error('decode');
  }
  bookAdd(book, d.report);
  // owner ID 만 알고 있는 공격자
  expect(bookResolve(book, base.id, 'ownr5678', 'AAAAAAAAAAAA', 1)).toBe('forbidden');
  // 다른 요청의 reveal 을 재사용
  expect(bookResolve(book, base.id, 'ownr5678', revealFor(SECRET, 'Other123'), 1)).toBe('forbidden');
  expect(book.items.get(base.id)?.resolved).toBe(false);
  // 진짜 주인
  const r = decodeWire(encodeResolve('xAbCd1234', 'runA1234', 'ownr5678', 3, base.id, revealFor(SECRET, base.id)), 0);
  if (r?.type !== 'resolve') {
    throw new Error('decode');
  }
  expect(bookResolve(book, r.target, r.owner, r.reveal, 1)).toBe('resolved');
  expect(book.items.get(base.id)?.resolved).toBe(true);
});

test('먼저 도착한 위조 취소는 나중에 온 요청에 적용되지 않는다', () => {
  const book = createBook();
  expect(bookResolve(book, base.id, 'ownr5678', 'AAAAAAAAAAAA', 1)).toBe('unknown');
  const d = decodeWire(makeReport(), 0);
  if (d?.type !== 'report') {
    throw new Error('decode');
  }
  expect(bookAdd(book, d.report)).toBe('added');
});

test('reveal 이 없는 취소 메시지는 받지 않는다', () => {
  expect(decodeWire({ i: 'x1', f: 'runA', h: 1, k: 'x', o: 'ownr5678', r: base.id }, 0)).toBeNull();
});
