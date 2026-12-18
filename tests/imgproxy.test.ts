import { describe, it, expect, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isBlockedAddress, checkImageURL, fetchImage, createImageProxy } from '../src/server/imgproxy';

describe('포토 퍼즐 그림 대신 받기: 주소 검사', () => {
  it('내부·사설·예약 IP는 막는다', () => {
    for (const a of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
      '::1', '::', 'fe80::1', 'fe80::1%eth0', 'fd00::1', 'fc00::1', 'ff02::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:a00:1', '::ffff:169.254.169.254',
      '64:ff9b::7f00:1', '2002:7f00:1::', 'not-an-ip',
    ]) expect(isBlockedAddress(a), a).toBe(true);
  });

  it('바깥 인터넷 IP는 통과', () => {
    for (const a of ['8.8.8.8', '151.101.1.140', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '172.32.0.1', '11.0.0.1']) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });

  it('주소 겉모양: http/https·기본 포트만, 아이디 금지, localhost·내부 IP 금지', () => {
    expect(checkImageURL('https://i.pinimg.com/736x/a.jpg')).not.toBeNull();
    expect(checkImageURL('http://example.com/a.png')).not.toBeNull();
    expect(checkImageURL('https://example.com:443/a.png')).not.toBeNull();
    for (const bad of [
      'ftp://example.com/a.jpg', 'file:///etc/passwd', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
      'https://example.com:8443/a.jpg', 'http://example.com:22/', 'https://user:pw@example.com/a.jpg',
      'http://localhost/a.jpg', 'http://foo.localhost/a.jpg', 'http://127.0.0.1/a.jpg', 'http://[::1]/a.jpg',
      'http://2130706433/a.jpg', 'http://0x7f.1/a.jpg', 'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:127.0.0.1]/', 'not a url', '',
    ]) expect(checkImageURL(bad), bad).toBeNull();
  });
});

describe('포토 퍼즐 그림 대신 받기: 실제 받기', () => {
  let srv: Server | null = null;
  afterAll(() => { srv?.close(); });

  it('내부망(127.0.0.1) 서버는 이름으로 불러도 받지 않는다', async () => {
    srv = createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'image/png' }).end('x'); });
    await new Promise<void>((ok) => srv!.listen(0, '127.0.0.1', ok));
    const port = (srv.address() as AddressInfo).port;
    // 포트가 기본이 아니라서 겉모양 검사에서 먼저 걸린다
    await expect(fetchImage(`http://localhost:${port}/a.png`)).rejects.toMatchObject({ status: 400 });
    // localhost를 가리키는 공개 이름(예: localtest.me)도 접속 직전 IP 검사에서 막힌다
    await expect(fetchImage('http://localtest.me/a.png')).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('처리기: /puzzle-img가 아니면 손대지 않고, 잘못된 주소는 400, 너무 자주 부르면 429', async () => {
    const proxy = createImageProxy({ perMinute: 2 });
    const app = createServer((q, r) => { if (!proxy(q, r)) r.writeHead(404).end(); });
    await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${base}/other`)).status).toBe(404);
      expect((await fetch(`${base}/puzzle-img?url=${encodeURIComponent('http://127.0.0.1/a.png')}`)).status).toBe(400);
      expect((await fetch(`${base}/puzzle-img?url=nope`)).status).toBe(400);
      expect((await fetch(`${base}/puzzle-img?url=nope`)).status).toBe(429);
      expect((await fetch(`${base}/puzzle-img?url=x`, { method: 'POST' })).status).toBe(405);
    } finally { app.close(); }
  });
});
