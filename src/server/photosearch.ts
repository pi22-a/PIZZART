/**
 * 포토 퍼즐 "단어로 사진 찾기" — `GET /puzzle-search?q=<단어>&page=<n>`
 *
 * 사진 사이트의 검색 창구(API)를 서버가 대신 불러 결과(사진 주소·크기·찍은 사람)만 돌려준다.
 * 키는 공개 저장소에 두지 않고 서버 환경변수에만 둔다.
 * - Pexels(`PEXELS_API_KEY`)를 먼저 쓴다. 한국어 검색을 정식으로 지원해서 "바다", "고양이"가 그대로 된다.
 * - 없으면 Unsplash(`UNSPLASH_ACCESS_KEY`). 한국어는 아직 시험판이라 결과가 덜 맞을 수 있다.
 * - 둘 다 없으면 꺼짐(`/puzzle-search/status` → `{ on: false }`, 화면은 검색 칸을 숨긴다).
 *
 * 사용량 아끼기·악용 막기:
 * - 같은 검색어·쪽은 1시간 캐시(사진 사이트 호출 횟수에 상한이 있다)
 * - 한 사람 1분 15번, 검색어는 40자까지
 * - 사진 자체는 사진 사이트 주소에서 바로 받는다(두 사이트 모두 CORS 허락, Unsplash는 그렇게 쓰라고 정해 둠)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface FoundPhoto {
  id: string;
  /** 고르기 칸에 보일 작은 그림 */
  thumb: string;
  /** 퍼즐로 쓸 큰 그림(긴 변 2400px 안팎) */
  image: string;
  w: number;
  h: number;
  alt: string;
  /** 찍은 사람과 그 사람 페이지 */
  by: string;
  byUrl: string;
  /** 사진 사이트의 이 사진 페이지 */
  link: string;
}

export interface SearchResult {
  photos: FoundPhoto[];
  page: number;
  more: boolean;
  source: 'pexels' | 'unsplash';
}

export type FetchLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const PER_PAGE = 30;
const CACHE_MS = 60 * 60_000;
const CACHE_MAX = 400;
const PER_MINUTE = 15;
const TIMEOUT_MS = 8_000;
/** Unsplash 링크에 붙이라고 정해 둔 꼬리표 */
const UTM = 'utm_source=pizzagame_photo_puzzle&utm_medium=referral';

export function cleanQuery(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const https = (v: unknown): string => (/^https:\/\//.test(str(v)) ? str(v) : '');
const withParams = (u: string, params: string): string => (u ? u + (u.includes('?') ? '&' : '?') + params : '');

export function mapPexels(j: unknown, page: number): SearchResult {
  const o = (j ?? {}) as { photos?: unknown[]; next_page?: unknown };
  const photos: FoundPhoto[] = [];
  for (const p of Array.isArray(o.photos) ? o.photos : []) {
    const q = p as Record<string, unknown>;
    const src = (q.src ?? {}) as Record<string, unknown>;
    const original = https(src.original);
    const photo: FoundPhoto = {
      id: `px-${num(q.id)}`,
      thumb: https(src.medium) || https(src.small),
      image: withParams(original.split('?')[0], 'auto=compress&cs=tinysrgb&fit=max&w=2400'),
      w: num(q.width), h: num(q.height),
      alt: str(q.alt).slice(0, 120),
      by: str(q.photographer).slice(0, 60) || 'Pexels',
      byUrl: https(q.photographer_url) || 'https://www.pexels.com',
      link: https(q.url) || 'https://www.pexels.com',
    };
    if (photo.thumb && photo.image && photo.w > 0 && photo.h > 0) photos.push(photo);
  }
  return { photos, page, more: !!o.next_page, source: 'pexels' };
}

export function mapUnsplash(j: unknown, page: number): SearchResult & { track: Map<string, string> } {
  const o = (j ?? {}) as { results?: unknown[]; total_pages?: unknown };
  const photos: FoundPhoto[] = [];
  const track = new Map<string, string>();
  for (const p of Array.isArray(o.results) ? o.results : []) {
    const q = p as Record<string, unknown>;
    const urls = (q.urls ?? {}) as Record<string, unknown>;
    const user = (q.user ?? {}) as Record<string, unknown>;
    const ulinks = (user.links ?? {}) as Record<string, unknown>;
    const links = (q.links ?? {}) as Record<string, unknown>;
    const id = `us-${str(q.id).replace(/[^A-Za-z0-9_-]/g, '')}`;
    const photo: FoundPhoto = {
      id,
      thumb: https(urls.small) || https(urls.thumb),
      // raw 주소에 크기만 붙인다(ixid는 그대로 두라고 정해 둠)
      image: withParams(https(urls.raw), 'w=2400&q=85&fm=jpg&fit=max'),
      w: num(q.width), h: num(q.height),
      alt: str(q.alt_description).slice(0, 120),
      by: str(user.name).slice(0, 60) || 'Unsplash',
      byUrl: withParams(https(ulinks.html) || 'https://unsplash.com', UTM),
      link: withParams(https(links.html) || 'https://unsplash.com', UTM),
    };
    if (id !== 'us-' && photo.thumb && photo.image && photo.w > 0 && photo.h > 0) {
      photos.push(photo);
      const dl = https(links.download_location);
      if (dl) track.set(id, dl);
    }
  }
  return { photos, page, more: page < num(o.total_pages), source: 'unsplash', track };
}

export class SearchError extends Error {
  constructor(readonly status: number, msg: string) { super(msg); }
}

export interface PhotoSearchOptions {
  pexelsKey?: string;
  unsplashKey?: string;
  fetch?: FetchLike;
  now?: () => number;
  perMinute?: number;
}

export function createPhotoSearch(opts: PhotoSearchOptions = {}) {
  const pexelsKey = opts.pexelsKey ?? process.env.PEXELS_API_KEY ?? '';
  const unsplashKey = opts.unsplashKey ?? process.env.UNSPLASH_ACCESS_KEY ?? '';
  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  const perMinute = opts.perMinute ?? PER_MINUTE;
  const cache = new Map<string, { at: number; result: SearchResult }>();
  /** Unsplash: 고른 사진은 "내려받기"로 알려야 한다 → 사진 번호 → 알릴 주소 */
  const track = new Map<string, string>();
  const hits = new Map<string, { n: number; since: number }>();
  const on = !!(pexelsKey || unsplashKey);

  async function search(q: string, page: number): Promise<SearchResult> {
    const key = `${q.toLowerCase()}|${page}`;
    const c = cache.get(key);
    if (c && now() - c.at < CACHE_MS) return c.result;
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let result: SearchResult;
    if (pexelsKey) {
      const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&locale=ko-KR&per_page=${PER_PAGE}&page=${page}`;
      const r = await doFetch(url, { headers: { Authorization: pexelsKey }, signal });
      if (!r.ok) throw new SearchError(r.status === 429 ? 429 : 502, `pexels ${r.status}`);
      result = mapPexels(await r.json(), page);
    } else {
      const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(q)}&per_page=${PER_PAGE}&page=${page}&content_filter=high`;
      const r = await doFetch(url, { headers: { Authorization: `Client-ID ${unsplashKey}`, 'Accept-Version': 'v1' }, signal });
      if (!r.ok) throw new SearchError(r.status === 429 || r.status === 403 ? 429 : 502, `unsplash ${r.status}`);
      const m = mapUnsplash(await r.json(), page);
      for (const [id, dl] of m.track) { track.set(id, dl); if (track.size > 5000) track.delete(track.keys().next().value!); }
      result = { photos: m.photos, page: m.page, more: m.more, source: m.source };
    }
    cache.set(key, { at: now(), result });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
    return result;
  }

  async function pick(id: string): Promise<void> {
    const dl = track.get(id);
    if (!dl || !unsplashKey) return;
    try { await doFetch(dl, { headers: { Authorization: `Client-ID ${unsplashKey}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch { /* 알리기 실패는 무시 */ }
  }

  function limited(ip: string): boolean {
    const t = now();
    const h = hits.get(ip);
    if (!h || t - h.since > 60_000) { hits.set(ip, { n: 1, since: t }); if (hits.size > 5000) hits.clear(); return false; }
    return ++h.n > perMinute;
  }

  const handler = (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/puzzle-search')) return false;
    const json = (status: number, body: unknown, cacheable = false) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': cacheable ? 'private, max-age=600' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
      }).end(JSON.stringify(body));
    };
    if (req.method !== 'GET') { json(405, { error: 'method' }); return true; }
    if (url.pathname === '/puzzle-search/status') { json(200, { on, source: pexelsKey ? 'pexels' : unsplashKey ? 'unsplash' : null }); return true; }
    if (url.pathname === '/puzzle-search/pick') {
      const id = (url.searchParams.get('id') || '').slice(0, 80);
      void pick(id);
      json(200, { ok: true });
      return true;
    }
    if (url.pathname !== '/puzzle-search') { json(404, { error: 'nope' }); return true; }
    if (!on) { json(503, { error: 'off' }); return true; }
    const q = cleanQuery(url.searchParams.get('q'));
    const page = Math.max(1, Math.min(30, Math.floor(Number(url.searchParams.get('page')) || 1)));
    if (!q) { json(400, { error: 'query' }); return true; }
    // Cloudflare 터널 뒤라 실제 주소는 이 헤더에 온다
    const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
    if (limited(ip)) { json(429, { error: 'slow' }); return true; }
    search(q, page)
      .then((r) => json(200, r, true))
      .catch((e) => json(e instanceof SearchError ? e.status : 502, { error: 'fail' }));
    return true;
  };
  return Object.assign(handler, { on, search });
}
