import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { scryptSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShare } from '../src/server/share';

/** 여기서 지키는 것은 하나다: **비밀번호 없이는 목록도 파일도 안 나간다.** */
let dir: string; let server: Server; let base: string; let clock = Date.now();
const setPassword = (pw: string) => {
  const salt = 'ab'.repeat(16);
  writeFileSync(join(dir, 'password.json'), JSON.stringify({ salt, hash: scryptSync(pw, Buffer.from(salt, 'hex'), 32).toString('hex') }));
};
const call = (path: string, o: RequestInit = {}) => fetch(base + path, { redirect: 'manual', ...o });
const login = (password: string, ip = '1.1.1.1') => call('/share/login', { method: 'POST', body: new URLSearchParams({ password }), headers: { 'cf-connecting-ip': ip } });
const ticket = async () => (await login('open-sesame')).headers.get('set-cookie')!.split(';')[0]!;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pizza-share-')); mkdirSync(join(dir, 'files')); mkdirSync(join(dir, 'thumbs'));
  const g = { id: 'a', name: '<b>게임</b>', desc: '설명', players: '2~4명', version: '0.2', date: '2026-12-28', file: 'a-1.zip', download: '게임.zip', sha256: 'c'.repeat(64), thumb: 'a-1.jpg' };
  writeFileSync(join(dir, 'files', 'a-1.zip'), 'ZIPDATA'); writeFileSync(join(dir, 'files', 'hidden.zip'), 'HIDDEN'); writeFileSync(join(dir, 'thumbs', 'a-1.jpg'), 'JPGDATA'); writeFileSync(join(dir, 'thumbs', 'hidden.jpg'), 'HIDDEN');
  writeFileSync(join(dir, 'games.json'), JSON.stringify([g, { ...g, id: 'b', file: '../password.json' }, { ...g, id: 'c', file: 'gone.zip' }]));
  setPassword('open-sesame');
  const share = createShare(dir, () => clock);
  server = createServer((q, r) => { if (!share(q, r)) r.writeHead(418).end(); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

describe('피자 창고', () => {
  it('다른 주소는 건드리지 않는다', async () => {
    for (const p of ['/', '/shared', '/puzzle/']) expect((await call(p)).status).toBe(418);
  });
  it('소개 그림도 비밀번호를 넣어야 보이고, 목록에 적힌 것만 나간다', async () => {
    expect((await call('/share/thumbs/a-1.jpg')).status).toBe(303);
    const cookie = await ticket(); const r = await call('/share/thumbs/a-1.jpg', { headers: { cookie } });
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/jpeg'); expect(r.headers.get('cache-control')).toContain('no-store'); expect(await r.text()).toBe('JPGDATA');
    for (const p of ['hidden.jpg', 'undefined', '..%2fpassword.json']) expect((await call(`/share/thumbs/${p}`, { headers: { cookie } })).status).toBe(404);
    expect(await (await call('/share/', { headers: { cookie } })).text()).toContain('src="/share/thumbs/a-1.jpg"');
  });
  it('비밀번호 없이는 목록도 파일도 안 준다', async () => {
    const page = await (await call('/share/')).text(); expect(page).toContain('비밀번호'); expect(page).not.toContain('a-1.zip');
    for (const cookie of ['', 'pizza_share=1', `pizza_share=${clock + 1e9}.${'0'.repeat(64)}`]) {
      const r = await call('/share/files/a-1.zip', { headers: { cookie } }); expect(r.status).toBe(303); expect(await r.text()).toBe('');
    }
  });
  it('문의할 곳은 적어 뒀을 때만 비밀번호 화면에 나온다', async () => {
    expect(await (await call('/share/')).text()).not.toContain('mailto:');
    writeFileSync(join(dir, 'contact.json'), JSON.stringify({ email: 'ask@example.com' }));
    expect(await (await call('/share/')).text()).toContain('mailto:ask@example.com'); expect(await (await login('wrong', '9.9.9.9')).text()).toContain('mailto:ask@example.com');
    writeFileSync(join(dir, 'contact.json'), JSON.stringify({ email: '"><script>' })); expect(await (await call('/share/')).text()).not.toContain('script');
  });
  it('틀리면 안 열리고 표도 안 준다', async () => {
    const r = await login('wrong', '2.2.2.2'); expect(r.status).toBe(401); expect(r.headers.get('set-cookie')).toBeNull();
  });
  it('맞으면 목록과 파일이 열리고, 앞단에 저장되지 않는다', async () => {
    const r = await login('open-sesame'); expect(r.status).toBe(303);
    const set = r.headers.get('set-cookie')!; expect(set).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    const cookie = set.split(';')[0]!;
    const page = await (await call('/share/', { headers: { cookie } })).text();
    expect(page).toContain('/share/files/a-1.zip'); expect(page).not.toContain('<b>게임'); expect(page).not.toContain('password.json'); expect(page).not.toContain('gone.zip');
    const f = await call('/share/files/a-1.zip', { headers: { cookie } });
    expect(await f.text()).toBe('ZIPDATA'); expect(f.headers.get('cache-control')).toBe('private, no-store, no-transform'); expect(f.headers.get('content-disposition')).toContain("filename*=UTF-8''");
  });
  it('들어온 사람도 목록에 없는 것은 못 받는다', async () => {
    const cookie = await ticket();
    for (const p of ['hidden.zip', '..%2fpassword.json', '../password.json', '%2e%2e/password.json', '']) {
      const r = await call(`/share/files/${p}`, { headers: { cookie } }); expect(r.status).toBe(404); expect(await r.text()).not.toContain('hash');
    }
  });
  it('게임 안 업데이트: 새 판 번호는 알려 주고, 파일은 표가 있어야 준다', async () => {
    const latest = await call('/share/api/latest/a'); expect(await latest.json()).toEqual({ version: '0.2', size: 7, sha256: 'c'.repeat(64) }); expect(latest.headers.get('cache-control')).toContain('no-store');
    for (const id of ['b', 'c', 'zzz']) expect((await call(`/share/api/latest/${id}`)).status).toBe(404);
    const no = await call('/share/api/get/a'); expect(no.status).toBe(401); expect(await no.text()).not.toContain('ZIPDATA');
    const ask = (password: string) => call('/share/api/login', { method: 'POST', body: new URLSearchParams({ password }), headers: { 'cf-connecting-ip': '7.7.7.7' } });
    const bad = await ask('wrong'); expect(bad.status).toBe(401); expect(await bad.json()).not.toHaveProperty('ticket');
    const { ticket: t } = await (await ask('open-sesame')).json() as { ticket: string }; const headers = { cookie: `pizza_share=${t}` };
    expect(await (await call('/share/api/get/a', { headers })).text()).toBe('ZIPDATA'); expect((await call('/share/api/get/b', { headers })).status).toBe(404);
    const was = clock; clock += 300 * 24 * 3600 * 1000; expect((await call('/share/api/get/a', { headers })).status).toBe(200); clock += 70 * 24 * 3600 * 1000; expect((await call('/share/api/get/a', { headers })).status).toBe(401); clock = was;
    setPassword('changed'); expect((await call('/share/api/get/a', { headers })).status).toBe(401); setPassword('open-sesame');
    for (let i = 0; i < 10; i++) await ask('x'); expect((await ask('open-sesame')).status).toBe(429); expect((await login('open-sesame', '7.7.7.7')).status).toBe(429);
  });
  it('시간이 지나거나 비밀번호를 바꾸면 예전 표가 끊긴다', async () => {
    const cookie = await ticket(); const was = clock;
    clock += 31 * 24 * 3600 * 1000; expect((await call('/share/files/a-1.zip', { headers: { cookie } })).status).toBe(303); clock = was;
    setPassword('changed'); expect((await call('/share/files/a-1.zip', { headers: { cookie } })).status).toBe(303); setPassword('open-sesame');
  });
  it('여러 번 틀리면 맞아도 쉬게 하고, 다른 사람은 그대로 된다', async () => {
    for (let i = 0; i < 10; i++) expect((await login('x', '3.3.3.3')).status).toBe(401);
    expect((await login('open-sesame', '3.3.3.3')).status).toBe(429); expect((await login('open-sesame', '4.4.4.4')).status).toBe(303);
    clock += 11 * 60 * 1000; expect((await login('open-sesame', '3.3.3.3')).status).toBe(303);
  });
  it('너무 긴 입력과 이상한 요청에도 안 죽는다', async () => {
    expect((await login('x'.repeat(5000), '5.5.5.5')).status).toBe(413);
    expect((await call('/share/', { method: 'PUT' })).status).toBe(405); expect((await call('/share/')).status).toBe(200);
  });
  it('비밀번호 설정이 없으면 닫혀 있다', async () => {
    const cookie = await ticket(); rmSync(join(dir, 'password.json'));
    expect((await call('/share/', { headers: { cookie } })).status).toBe(404); expect((await call('/share/files/a-1.zip', { headers: { cookie } })).status).toBe(404); setPassword('open-sesame');
  });
});
