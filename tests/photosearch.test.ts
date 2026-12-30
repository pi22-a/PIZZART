import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createPhotoSearch, cleanQuery, mapPexels, mapUnsplash, type FetchLike } from '../src/server/photosearch';

const pexelsPhoto = (id: number) => ({
  id, width: 4000, height: 3000, url: `https://www.pexels.com/photo/x-${id}/`, alt: '바다',
  photographer: '김사진', photographer_url: 'https://www.pexels.com/@kim',
  src: { original: `https://images.pexels.com/photos/${id}/p.jpeg`, medium: `https://images.pexels.com/photos/${id}/p.jpeg?h=350` },
});

function fakeFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return { ok: status < 400, status, json: async () => body };
  };
  return { f, calls };
}

/** 요청·응답 흉내 */
function call(handler: (req: IncomingMessage, res: ServerResponse) => boolean, path: string, ip = '1.1.1.1') {
  const req = Object.assign(new EventEmitter(), { url: path, method: 'GET', headers: { 'cf-connecting-ip': ip }, socket: {} }) as unknown as IncomingMessage;
  let resolve!: (v: { status: number; body: Record<string, unknown> }) => void;
  const done = new Promise<{ status: number; body: Record<string, unknown> }>((r) => { resolve = r; });
  let status = 0;
  const res = {
    headersSent: false,
    writeHead(s: number) { status = s; return this; },
    end(b: string) { resolve({ status, body: JSON.parse(b) }); },
  } as unknown as ServerResponse;
  const handled = handler(req, res);
  return { handled, done };
}

describe('사진 찾기', () => {
  it('검색어 다듬기: 제어문자·여백 정리, 40자', () => {
    expect(cleanQuery('  바다\n 노을 ')).toBe('바다 노을');
    expect(cleanQuery('가'.repeat(60))).toHaveLength(40);
    expect(cleanQuery(5)).toBe('');
  });

  it('Pexels 결과를 화면에 쓸 모양으로(큰 그림은 2400px, https만)', () => {
    const r = mapPexels({ photos: [pexelsPhoto(1), { ...pexelsPhoto(2), src: { original: 'http://evil/x.jpg', medium: 'http://evil' } }], next_page: 'x' }, 1);
    expect(r.photos).toHaveLength(1);
    expect(r.photos[0]).toMatchObject({ id: 'px-1', w: 4000, h: 3000, by: '김사진', thumb: 'https://images.pexels.com/photos/1/p.jpeg?h=350' });
    expect(r.photos[0].image).toBe('https://images.pexels.com/photos/1/p.jpeg?auto=compress&cs=tinysrgb&fit=max&w=2400');
    expect(r.more).toBe(true);
  });

  it('Unsplash 결과: raw에 크기를 붙이고, 링크에 utm, 내려받기 알림 주소를 챙긴다', () => {
    const r = mapUnsplash({ total_pages: 3, results: [{
      id: 'abc', width: 3000, height: 2000, alt_description: 'sea',
      urls: { raw: 'https://images.unsplash.com/photo-1?ixid=K', small: 'https://images.unsplash.com/photo-1?w=400' },
      user: { name: 'Ann', links: { html: 'https://unsplash.com/@ann' } },
      links: { html: 'https://unsplash.com/photos/abc', download_location: 'https://api.unsplash.com/photos/abc/download' },
    }] }, 1);
    expect(r.photos[0].image).toBe('https://images.unsplash.com/photo-1?ixid=K&w=2400&q=85&fm=jpg&fit=max');
    expect(r.photos[0].byUrl).toContain('utm_medium=referral');
    expect(r.track.get('us-abc')).toBe('https://api.unsplash.com/photos/abc/download');
    expect(r.more).toBe(true);
  });

  it('키가 없으면 꺼짐', async () => {
    const h = createPhotoSearch({ pexelsKey: '', unsplashKey: '' });
    expect((await call(h, '/puzzle-search/status').done).body).toEqual({ on: false, source: null });
    expect((await call(h, '/puzzle-search?q=바다').done).status).toBe(503);
    expect(call(h, '/other').handled).toBe(false);
  });

  it('Pexels로 한국어 검색, 같은 검색은 캐시, 1분 상한', async () => {
    const { f, calls } = fakeFetch({ photos: [pexelsPhoto(1), pexelsPhoto(2)], next_page: null });
    let t = 0;
    const h = createPhotoSearch({ pexelsKey: 'KEY', unsplashKey: '', fetch: f, now: () => t, perMinute: 3 });
    const a = await call(h, '/puzzle-search?q=%EB%B0%94%EB%8B%A4').done;
    expect(a.status).toBe(200);
    expect((a.body.photos as unknown[]).length).toBe(2);
    expect(a.body.more).toBe(false);
    expect(calls[0].url).toContain('locale=ko-KR');
    expect(calls[0].url).toContain('query=%EB%B0%94%EB%8B%A4');
    expect(calls[0].headers.Authorization).toBe('KEY');
    await call(h, '/puzzle-search?q=%EB%B0%94%EB%8B%A4').done;
    expect(calls).toHaveLength(1); // 캐시
    expect((await call(h, '/puzzle-search?q=x').done).status).toBe(200);
    expect((await call(h, '/puzzle-search?q=y').done).status).toBe(429); // 같은 사람 4번째
    expect((await call(h, '/puzzle-search?q=y', '2.2.2.2').done).status).toBe(200);
    t += 61_000;
    expect((await call(h, '/puzzle-search?q=z').done).status).toBe(200);
  });

  it('Unsplash는 한글을 영어로: 사전에 있으면 사전, 없으면 번역기, 번역 실패면 그대로', async () => {
    const urls: string[] = [];
    const f: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('mymemory')) return { ok: true, status: 200, json: async () => ({ responseData: { translatedText: 'Snowy Owl!' } }) };
      return { ok: true, status: 200, json: async () => ({ total_pages: 1, results: [] }) };
    };
    const h = createPhotoSearch({ pexelsKey: '', unsplashKey: 'U', fetch: f, perMinute: 99 });
    await h.search('바다', 1);
    expect(urls.at(-1)).toContain('query=ocean');
    expect(urls.at(-1)).toContain('content_filter=high');
    await h.search('흰 올빼미', 1);
    expect(urls.some((u) => u.includes('mymemory'))).toBe(true);
    expect(urls.at(-1)).toContain('query=Snowy%20Owl');
    await h.search('sea', 1);
    expect(urls.at(-1)).toContain('query=sea');
  });

  it('사진 사이트가 실패하면 502, 빈 검색어는 400', async () => {
    const { f } = fakeFetch({}, 500);
    const h = createPhotoSearch({ pexelsKey: 'KEY', fetch: f });
    expect((await call(h, '/puzzle-search?q=a').done).status).toBe(502);
    expect((await call(h, '/puzzle-search?q=%20').done).status).toBe(400);
  });
});
