import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gatePage, listPage } from './share-page';

/**
 * 피자 창고 (/share/) — 친구들끼리만 받는 컴퓨터용 게임 보관소.
 *
 * **이 저장소는 공개다.** 그래서 비밀번호도, 게임 파일도, 목록도 여기에 없다. 전부 서버의
 * data/share/ 에만 있다(data/는 .gitignore). 채우는 도구는 scripts/share.mjs.
 *
 *   data/share/password.json   { salt, hash }   scrypt 결과. 원래 비밀번호는 어디에도 안 남는다
 *   data/share/games.json      ShareGame[]
 *   data/share/contact.json    { email }        비밀번호를 모르는 사람이 물어볼 곳(없으면 안내도 없다)
 *   data/share/files/          압축 파일. games.json에 적힌 것만 나간다
 *
 * password.json이 없으면 창고는 닫혀 있다(404). 설정을 빠뜨렸을 때 열려 버리는 것보다 낫다.
 */
export interface ShareGame {
  id: string; name: string; desc: string; players: string; version: string; date: string;
  /** files/ 안의 실제 이름 */
  file: string;
  /** 받는 사람에게 보일 이름 */
  download: string;
}

const COOKIE = 'pizza_share';
const STAY_MS = 30 * 24 * 60 * 60 * 1000;
const BODY_MAX = 1024;
/** 한 곳에서 10분에 이만큼 틀리면 쉬게 한다 */
const TRIES = 10;
const TRY_WINDOW_MS = 10 * 60 * 1000;
/** scrypt는 한 번에 16MB쯤 쓴다. 서버 메모리가 작아서 한 줄로 세우고, 줄이 길면 돌려보낸다. */
const QUEUE_MAX = 8;

const derive = (password: string, salt: string): Promise<Buffer> => new Promise((ok, no) => {
  scrypt(password, Buffer.from(salt, 'hex'), 32, (e, key) => (e ? no(e) : ok(key)));
});

export function createShare(dir: string, now: () => number = Date.now) {
  const read = <T>(name: string): T | null => {
    try { return JSON.parse(readFileSync(join(dir, name), 'utf8')) as T; } catch { return null; }
  };
  const secret = () => {
    const p = read<{ salt?: unknown; hash?: unknown }>('password.json');
    return p && typeof p.salt === 'string' && typeof p.hash === 'string' && /^[0-9a-f]{64}$/.test(p.hash) ? { salt: p.salt, hash: p.hash } : null;
  };
  const games = () => {
    const l = read<ShareGame[]>('games.json');
    return (Array.isArray(l) ? l : []).filter((g) => /^[\w.-]+$/.test(g.file) && !g.file.startsWith('.') && existsSync(join(dir, 'files', g.file)));
  };

  const gate = (error = '') => {
    const email = read<{ email?: unknown }>('contact.json')?.email;
    return gatePage(error, typeof email === 'string' && /^[\w.+-]+@[\w.-]+$/.test(email) ? email : '');
  };

  // 표는 "언제까지"와 그 서명뿐이다. 열쇠가 비밀번호 해시에서 나오므로 비밀번호를 바꾸면 예전 표가 모두 끊긴다.
  const sign = (until: string, hash: string) => createHmac('sha256', Buffer.from(hash, 'hex')).update(`share:${until}`).digest('hex');
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const allowed = (req: IncomingMessage, hash: string) => {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{1,15})\\.([0-9a-f]{64})(?:;|$)`).exec(req.headers.cookie ?? '');
    return !!m && Number(m[1]) > now() && same(m[2]!, sign(m[1]!, hash));
  };

  const misses = new Map<string, { n: number; until: number }>();
  const who = (req: IncomingMessage) => String(req.headers['cf-connecting-ip'] ?? req.socket.remoteAddress ?? '?').slice(0, 64);
  const resting = (ip: string) => {
    const m = misses.get(ip); if (!m) return false;
    if (m.until <= now()) { misses.delete(ip); return false; }
    return m.n >= TRIES;
  };
  const miss = (ip: string) => {
    if (misses.size > 2000) for (const [k, v] of misses) if (v.until <= now()) misses.delete(k);
    if (misses.size > 5000) misses.clear();
    const m = misses.get(ip); if (m && m.until > now()) m.n++; else misses.set(ip, { n: 1, until: now() + TRY_WINDOW_MS });
  };

  let line: Promise<unknown> = Promise.resolve(), waiting = 0;
  const check = (password: string, s: { salt: string; hash: string }) => {
    waiting++;
    const r = line.then(async () => same((await derive(password, s.salt)).toString('hex'), s.hash)).finally(() => { waiting--; });
    line = r.catch(() => {});
    return r;
  };

  const html = (res: ServerResponse, code: number, body: string, extra: Record<string, string> = {}) => {
    res.writeHead(code, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      ...COMMON, ...extra,
    }).end(body);
  };
  const go = (res: ServerResponse, to: string, extra: Record<string, string> = {}) => { res.writeHead(303, { Location: to, ...COMMON, ...extra }).end(); };
  const cookie = (value: string, age: number) => ({ 'Set-Cookie': `${COOKIE}=${value}; Path=/share; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax` });

  async function login(req: IncomingMessage, res: ServerResponse, s: { salt: string; hash: string }): Promise<void> {
    const ip = who(req);
    if (resting(ip) || waiting >= QUEUE_MAX) { req.resume(); html(res, 429, gate('여러 번 틀려서 잠깐 쉬는 중이에요. 10분 뒤에 다시 해 주세요.'), { 'Retry-After': '600' }); return; }
    const parts: Buffer[] = []; let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > BODY_MAX) { html(res, 413, gate('비밀번호가 너무 길어요.'), { Connection: 'close' }); return; }
      parts.push(c as Buffer);
    }
    const password = (new URLSearchParams(Buffer.concat(parts).toString('utf8')).get('password') ?? '').trim();
    miss(ip); // 먼저 세어 둔다. 확인을 기다리는 사이 한꺼번에 던지는 것도 세어야 한다
    if (!password || !(await check(password, s))) { html(res, 401, gate('비밀번호가 맞지 않아요. 한/영 키를 확인해 주세요.')); return; }
    misses.delete(ip);
    const until = String(now() + STAY_MS);
    go(res, '/share/', cookie(`${until}.${sign(until, s.hash)}`, STAY_MS / 1000));
  }

  return (req: IncomingMessage, res: ServerResponse): boolean => {
    const path = (req.url || '/').replace(/^\/+/, '/').split('?')[0]!;
    if (path !== '/share' && !path.startsWith('/share/')) return false;
    const s = secret();
    if (!s) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...COMMON }).end('아직 열지 않았어요'); return true; }
    const get = req.method === 'GET' || req.method === 'HEAD';

    if (path === '/share') { res.writeHead(301, { Location: '/share/', ...COMMON }).end(); return true; }
    if (req.method === 'POST' && path === '/share/login') {
      login(req, res, s).catch((e) => { console.error('[피자 창고]', e); if (!res.headersSent) res.writeHead(500, COMMON); res.end(); });
      return true;
    }
    if (req.method === 'POST' && path === '/share/logout') { req.resume(); go(res, '/share/', cookie('', 0)); return true; }
    if (!get) { res.writeHead(405, COMMON).end(); return true; }

    const ok = allowed(req, s.hash);
    if (path === '/share/') {
      html(res, 200, ok ? listPage(games().map((g) => ({ ...g, size: statSync(join(dir, 'files', g.file)).size }))) : gate());
      return true;
    }
    if (!ok) { go(res, '/share/'); return true; }

    // 목록에 적힌 이름과 똑같을 때만 준다. 주소를 경로로 쓰지 않으므로 폴더 밖으로 나갈 길이 없다.
    const g = games().find((x) => path === `/share/files/${x.file}`);
    if (!g) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...COMMON }).end('없는 파일입니다'); return true; }
    const file = join(dir, 'files', g.file);
    res.writeHead(200, {
      'Content-Type': 'application/zip', 'Content-Length': String(statSync(file).size),
      'Content-Disposition': `attachment; filename="${g.file}"; filename*=UTF-8''${encodeURIComponent(g.download)}`, ...COMMON,
    });
    if (req.method === 'HEAD') { res.end(); return true; }
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy());
    stream.pipe(res);
    return true;
  };
}

/** no-store가 핵심이다. 앞단(Cloudflare)은 .zip을 알아서 캐시하는데, 그러면 비밀번호 없이도 받아진다. */
const COMMON: Record<string, string> = {
  'Cache-Control': 'private, no-store, no-transform', 'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
};
