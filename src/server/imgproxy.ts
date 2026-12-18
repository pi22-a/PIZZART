/**
 * 포토 퍼즐 여럿이 하기용 그림 대신 받아 오기 — `GET /puzzle-img?url=<그림 주소>`
 *
 * 핀터레스트처럼 다른 사이트가 그림을 읽지 못하게 막아 두면(CORS 허락 없음), 브라우저는
 * 그림을 보여 주기만 하고 줄여서 친구들에게 보내지는 못한다. 그래서 서버가 대신 받아
 * 우리 주소에서 내준다. 혼자 하기에서는 쓰지 않는다(화면이 여럿이 하기를 고를 때만 부른다).
 *
 * 서버가 남의 주소를 대신 여는 기능이라 내부망 엿보기(SSRF)·무료 프록시로 악용될 수 있다. 그래서:
 * - http/https, 기본 포트(80/443)만. 주소 안의 아이디·비밀번호 금지
 * - 접속 직전에 실제 IP를 확인해 내부·사설·예약 대역이면 거절(DNS를 바꿔치기해도 접속하는 그 IP를 검사)
 * - 넘겨주기(redirect)는 3번까지, 매번 같은 검사
 * - 그림 형식만(jpeg/png/webp/gif/avif/bmp). SVG는 스크립트를 품을 수 있어 우리 주소로 내면 위험해서 뺀다
 * - 10MB, 10초 상한. 같은 사람 1분 20번, 동시에 8개까지
 */
import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';

export const IMG_MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const PER_MINUTE = 20;
const MAX_CONCURRENT = 8;
const OK_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, bits, 'ipv6');

/** 바깥 인터넷 주소가 아니면 true(내부·사설·루프백·링크로컬·멀티캐스트·문서용 등). */
export function isBlockedAddress(addr: string): boolean {
  let a = addr.trim().replace(/^\[|\]$/g, '');
  const pct = a.indexOf('%');
  if (pct >= 0) a = a.slice(0, pct); // fe80::1%eth0
  const fam = isIP(a);
  if (fam === 4) return blocked.check(a, 'ipv4');
  if (fam === 6) {
    // ::ffff:127.0.0.1 / ::ffff:7f00:1 처럼 IPv4를 품은 IPv6는 안쪽 IPv4로 검사
    const mapped = /^(?:0*:)*:?ffff:(.+)$/i.exec(a) || /^::(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) {
      const inner = mapped[1];
      if (isIP(inner) === 4) return blocked.check(inner, 'ipv4');
      const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(inner);
      if (m) {
        const hi = parseInt(m[1], 16), lo = parseInt(m[2], 16);
        return blocked.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, 'ipv4');
      }
      return true;
    }
    return blocked.check(a, 'ipv6');
  }
  return true; // IP가 아니면 막는다(이 함수는 IP만 받는다)
}

/** 받아 올 수 있는 주소인지 겉모양만 본다. 실제 IP 검사는 접속할 때 safeLookup이 한다. */
export function checkImageURL(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (u.port && !((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80'))) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (isIP(host) && isBlockedAddress(host)) return null;
  return u;
}

/** 접속 직전에 부르는 DNS 조회. 주소가 하나라도 내부망이면 통째로 거절한다. */
const safeLookup = ((hostname: string, options: { all?: boolean } | number, cb: (...a: unknown[]) => void) => {
  const all = typeof options === 'object' && options !== null && !!options.all;
  dnsLookup(hostname, { all: true }, (err, addrs) => {
    if (err) { cb(err); return; }
    const list = (addrs as { address: string; family: number }[]) || [];
    if (!list.length || list.some((x) => isBlockedAddress(x.address))) {
      cb(Object.assign(new Error('blocked address'), { code: 'EBLOCKED' }));
      return;
    }
    if (all) cb(null, list);
    else cb(null, list[0].address, list[0].family);
  });
}) as unknown as LookupFunction;

class FetchError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

function fetchOnce(u: URL): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method: 'GET',
      lookup: safeLookup,
      timeout: TIMEOUT_MS,
      headers: {
        // 일부 그림 서버는 브라우저처럼 보이지 않으면 막는다. 개인 정보는 아무것도 보내지 않는다.
        'User-Agent': 'Mozilla/5.0 (compatible; PhotoPuzzleImageFetcher/1.0)',
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      },
    }, resolve);
    req.on('timeout', () => req.destroy(new FetchError(504, 'timeout')));
    req.on('error', reject);
    req.end();
  });
}

/** 그림을 받아 버퍼로 돌려준다. 실패하면 FetchError. */
export async function fetchImage(raw: string): Promise<{ type: string; body: Buffer }> {
  let u = checkImageURL(raw);
  if (!u) throw new FetchError(400, 'bad url');
  for (let hop = 0; ; hop++) {
    let res: IncomingMessage;
    try { res = await fetchOnce(u); } catch (e) {
      if (e instanceof FetchError) throw e;
      throw new FetchError((e as { code?: string }).code === 'EBLOCKED' ? 403 : 502, 'fetch failed');
    }
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw new FetchError(502, 'too many redirects');
      const next = checkImageURL(new URL(res.headers.location, u).href);
      if (!next) throw new FetchError(403, 'bad redirect');
      u = next;
      continue;
    }
    if (status !== 200) { res.resume(); throw new FetchError(502, `upstream ${status}`); }
    const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!OK_TYPES.has(type)) { res.resume(); throw new FetchError(415, 'not an image'); }
    const len = Number(res.headers['content-length'] || 0);
    if (len > IMG_MAX_BYTES) { res.resume(); throw new FetchError(413, 'too big'); }
    const chunks: Buffer[] = [];
    let size = 0;
    await new Promise<void>((resolve, reject) => {
      // 조금씩 흘려 보내며 붙잡아 두는 상대도 있어서, 받는 시간 전체에 상한을 둔다
      const timer = setTimeout(() => { res.destroy(); reject(new FetchError(504, 'timeout')); }, TIMEOUT_MS);
      res.on('close', () => clearTimeout(timer));
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > IMG_MAX_BYTES) { res.destroy(); reject(new FetchError(413, 'too big')); return; }
        chunks.push(c);
      });
      res.on('end', resolve);
      res.on('error', () => reject(new FetchError(502, 'read failed')));
      res.on('aborted', () => reject(new FetchError(502, 'aborted')));
    });
    return { type: type === 'image/jpg' || type === 'image/pjpeg' ? 'image/jpeg' : type, body: Buffer.concat(chunks) };
  }
}

/** 요청 처리기를 만든다. `/puzzle-img`면 처리하고 true, 아니면 false. */
export function createImageProxy(opts: { perMinute?: number; maxConcurrent?: number } = {}) {
  const perMinute = opts.perMinute ?? PER_MINUTE;
  const maxConcurrent = opts.maxConcurrent ?? MAX_CONCURRENT;
  const hits = new Map<string, { n: number; since: number }>();
  let running = 0;
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now - v.since > 60_000) hits.delete(k);
  }, 60_000).unref();

  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/puzzle-img') return false;
    const fail = (status: number, msg: string) => {
      if (res.headersSent) { res.end(); return; }
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(msg);
    };
    if (req.method !== 'GET') { fail(405, 'GET만 됩니다'); return true; }
    // Cloudflare 터널 뒤라 실제 주소는 이 헤더에 온다
    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
    const now = Date.now();
    const h = hits.get(ip);
    if (!h || now - h.since > 60_000) hits.set(ip, { n: 1, since: now });
    else if (++h.n > perMinute) { fail(429, '잠시 후 다시 해 주세요'); return true; }
    if (running >= maxConcurrent) { fail(503, '잠시 후 다시 해 주세요'); return true; }
    const target = url.searchParams.get('url') || '';
    running++;
    fetchImage(target)
      .then(({ type, body }) => {
        res.writeHead(200, {
          'Content-Type': type,
          'Content-Length': body.length,
          'Cache-Control': 'private, max-age=600',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cross-Origin-Resource-Policy': 'same-origin',
        }).end(body);
      })
      .catch((e) => fail(e instanceof FetchError ? e.status : 502, '그림을 가져오지 못했어요'))
      .finally(() => { running--; });
    return true;
  };
}
