import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  PuzzleRoom, PuzzleHub, checkConfig, checkImage, cleanName, PUZZLE_CAPACITY,
  type PuzzleConfig, type PuzzleOut, type PuzzleSocket, type GroupPos,
} from '../src/server/puzzle';

/** 10 × 15 = 150조각. 조각 한 칸 80. */
const CFG: PuzzleConfig = { seed: 1, n: 150, rows: 10, cols: 15, pw: 80, ph: 80, TW: 1200 * 3, TH: 800 * 3 };
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

type Sent = { to: string | null; msg: PuzzleOut; except?: string };
let sent: Sent[];
let t: number;

function room(): PuzzleRoom {
  const r = new PuzzleRoom('ABCDE', IMG, CFG, (to, msg, except) => sent.push({ to, msg, except }), () => t);
  return r;
}

/** 서로 허용 오차보다 멀리 떨어진 자리(번호마다 다르다) */
const spread = (gid: number, row = 0): GroupPos => [gid, (gid % 30) * 100 - 1500, Math.floor(gid / 30) * 100 + row];

function edgeGids(): number[] {
  const { rows, cols } = CFG, out: number[] = [];
  for (let c = 0; c < cols; c++) out.push(c);
  for (let r = 1; r < rows; r++) out.push(r * cols + cols - 1);
  for (let c = cols - 2; c >= 0; c--) out.push((rows - 1) * cols + c);
  for (let r = rows - 2; r >= 1; r--) out.push(r * cols);
  return out;
}
const interiorGids = () => Array.from({ length: 150 }, (_, i) => i).filter((i) => !edgeGids().includes(i));

function started(): PuzzleRoom {
  const r = room();
  expect(r.setInitial(edgeGids().map((g) => spread(g)))).toBe(true);
  r.join('p1', '피자');
  sent = [];
  return r;
}

const last = <T extends PuzzleOut['t']>(type: T) =>
  [...sent].reverse().find((s) => s.msg.t === type)?.msg as Extract<PuzzleOut, { t: T }> | undefined;

beforeEach(() => { sent = []; t = 1000; });

describe('설정·사진·이름 거르기', () => {
  it('정상 설정은 통과, 조각 수가 범위 밖이거나 숫자가 이상하면 거절', () => {
    expect(checkConfig(CFG)).toEqual(CFG);
    expect(checkConfig({ ...CFG, rows: 5, cols: 5 })).toBeNull(); // 25조각
    expect(checkConfig({ ...CFG, rows: 40, cols: 40 })).toBeNull(); // 1600조각
    expect(checkConfig({ ...CFG, pw: NaN })).toBeNull();
    expect(checkConfig({ ...CFG, TW: 10 })).toBeNull(); // 테이블이 그림보다 작다
    expect(checkConfig(null)).toBeNull();
  });
  it('이미지 data URL만 받는다', () => {
    expect(checkImage(IMG)).toBe(true);
    expect(checkImage('data:text/html;base64,PGgxPg==')).toBe(false);
    expect(checkImage('data:image/jpeg;base64,abc"><script>')).toBe(false);
    expect(checkImage('x'.repeat(10))).toBe(false);
  });
  it('이름은 12자까지, 꺾쇠·제어문자는 걷어내고, 비면 손님', () => {
    expect(cleanName('  <b>피자</b>\n ')).toBe('b피자/b');
    expect(cleanName('')).toBe('손님');
    expect(cleanName('가'.repeat(30))).toHaveLength(12);
  });
});

describe('퍼즐 방', () => {
  it('처음 자리는 테두리 조각이 하나도 빠짐없이 있어야 한다', () => {
    const r = room();
    expect(r.setInitial(edgeGids().slice(1).map((g) => spread(g)))).toBe(false);
    expect(r.setInitial([[20, 0, 0]])).toBe(false); // 20번은 안쪽 조각
  });

  it('맞는 이웃끼리 거의 같은 기준점에 놓으면 붙는다', () => {
    const r = started();
    r.grab('p1', 1);
    r.drop('p1', 0, 100, 100, 30); // 0번 먼저 내려놓고
    r.drop('p1', 1, 110, 95, 30);  // 1번을 그 옆 자리 근처에
    const d = last('dropped')!;
    expect(d.merges).toHaveLength(1);
    expect(r.pg[0]).toBe(r.pg[1]);
    const keep = r.pg[0];
    expect(r.groups.get(keep)!.x).toBe(100); // 가만히 있던 쪽 자리에 맞춘다
    expect(r.groups.size).toBe(149);
  });

  it('멀리 놓으면 안 붙는다, 허용 오차는 정해 둔 범위로 잘린다', () => {
    const r = started();
    r.drop('p1', 0, 100, 100, 30);
    r.drop('p1', 1, 150, 100, 999); // 999를 보내도 최대 0.45칸(36)
    expect(last('dropped')!.merges).toHaveLength(0);
  });

  it('남이 든 덩어리는 집을 수도 내려놓을 수도 없고, 거기에 붙지도 않는다', () => {
    const r = started();
    r.join('p2', '친구');
    r.grab('p1', 0);
    sent = [];
    r.grab('p2', 0);
    expect(sent).toEqual([{ to: 'p2', msg: { t: 'denied', gid: 0 }, except: undefined }]);
    r.drop('p2', 0, 5, 5, 30);
    expect(last('dropped')).toBeUndefined();
    // p1이 0번을 100,100 근처로 끌고 있을 때 p2가 1번을 그 옆에 놓아도 안 붙는다
    r.move('p1', 0, 100, 100);
    r.drop('p2', 1, 100, 100, 30);
    expect(last('dropped')!.merges).toHaveLength(0);
  });

  it('한 사람은 한 덩어리만 든다 — 새로 집으면 먼저 든 것은 놓인다', () => {
    const r = started();
    r.grab('p1', 0);
    r.grab('p1', 1);
    expect(r.held.get(0)).toBeUndefined();
    expect(r.held.get(1)).toBe('p1');
    expect(last('unheld')!.gids).toEqual([0]);
  });

  it('테두리를 다 이으면 그 사람이 안쪽 조각 자리를 보내고, 모두에게 꺼내진다', () => {
    const r = started();
    r.join('p2', '친구');
    expect(r.visible(20)).toBe(false);
    for (const g of edgeGids()) r.drop('p1', g, 100, 100, 30);
    const d = last('dropped')!;
    expect(d.releaseBy).toBe('p1');
    expect(r.phase).toBe('releasing');
    const pos = interiorGids().map((g) => spread(g, 4000));
    r.release('p2', pos); // 엉뚱한 사람
    expect(r.phase).toBe('releasing');
    r.release('p1', pos.slice(1)); // 하나 빠짐
    expect(r.phase).toBe('releasing');
    r.release('p1', pos);
    expect(r.phase).toBe('all');
    expect(last('released')!.pos).toHaveLength(150 - 46);
    expect(r.visible(20)).toBe(true);
  });

  it('"전체 조각": 테두리 전에 누른 사람이 자리를 보내면 모두에게 꺼내지고, 한 번만 된다', () => {
    const r = started();
    r.join('p2', '친구');
    r.revealAll('nobody'); // 방에 없는 사람
    expect(r.phase).toBe('edge');
    r.revealAll('p2');
    expect(r.phase).toBe('releasing');
    expect(last('needRelease')!.by).toBe('p2');
    const pos = interiorGids().map((g) => spread(g, 4000));
    r.release('p1', pos); // 누른 사람만 보낼 수 있다
    expect(r.phase).toBe('releasing');
    r.release('p2', pos);
    expect(r.phase).toBe('all');
    const rel = last('released')!;
    expect(rel.early).toBe(true);
    expect(rel.pos).toHaveLength(150 - 46);
    expect(r.visible(20)).toBe(true);
    sent = [];
    r.revealAll('p1'); // 이미 다 나왔으면 아무 일 없음
    expect(sent).toHaveLength(0);
  });

  it('테두리를 다 이어서 꺼낼 때는 early 표시가 없다', () => {
    const r = started();
    for (const g of edgeGids()) r.drop('p1', g, 100, 100, 30);
    r.release('p1', interiorGids().map((g) => spread(g, 4000)));
    expect(last('released')!.early).toBeUndefined();
  });

  it('꺼낼 사람이 나가면 다른 사람이 넘겨받는다', () => {
    const r = started();
    r.join('p2', '친구');
    for (const g of edgeGids()) r.drop('p1', g, 100, 100, 30);
    r.leave('p1');
    expect(last('needRelease')!.by).toBe('p2');
    expect(r.releaseBy).toBe('p2');
  });

  it('전부 한 덩어리가 되면 완성', () => {
    const r = started();
    for (const g of edgeGids()) r.drop('p1', g, 100, 100, 30);
    r.release('p1', interiorGids().map((g) => spread(g, 4000)));
    t += 60_000;
    for (const g of interiorGids()) r.drop('p1', g, 100, 100, 30);
    expect(r.groups.size).toBe(1);
    expect(r.phase).toBe('done');
    const w = last('win')!;
    expect(w.elapsed).toBe(60_000);
    expect(w.moves).toBe(150);
    // 끝난 뒤에는 아무것도 못 움직인다
    sent = [];
    r.grab('p1', r.pg[0]);
    expect(sent[0].msg.t).toBe('denied');
  });

  it('정리: 낱개 조각만, 남이 든 것은 빼고 옮긴다', () => {
    const r = started();
    r.join('p2', '친구');
    r.drop('p1', 0, 100, 100, 30);
    r.drop('p1', 1, 100, 100, 30); // 0·1 붙음
    r.grab('p2', 2);
    r.layout('p1', [[r.pg[0], 9, 9], [2, 9, 9], [3, 9, 9], [20, 9, 9]]); // 덩어리·남이 든 것·숨은 조각은 무시
    expect(last('laid')!.pos).toEqual([[3, 9, 9]]);
  });

  it(`최대 ${PUZZLE_CAPACITY}명, 같은 사람은 다시 들어올 수 있다`, () => {
    const r = room();
    for (let i = 0; i < PUZZLE_CAPACITY; i++) expect(r.join(`p${i}`, `n${i}`)).not.toBeNull();
    expect(r.join('extra', 'x')).toBeNull();
    expect(r.join('p3', '다시')).not.toBeNull();
    const colors = new Set(r.playerList().map((p) => p.color));
    expect(colors.size).toBe(PUZZLE_CAPACITY); // 색이 겹치지 않는다
  });

  it('나가면 들고 있던 덩어리가 풀린다', () => {
    const r = started();
    r.join('p2', '친구');
    r.grab('p2', 5);
    r.leave('p2');
    expect(r.held.size).toBe(0);
    expect(last('unheld')!.gids).toEqual([5]);
  });

  it('늦게 온 사람은 지금 상태를 그대로 받는다', () => {
    const r = started();
    r.drop('p1', 0, 100, 100, 30);
    r.drop('p1', 1, 100, 100, 30);
    r.join('late', '늦음');
    const w = r.welcome('late') as Extract<PuzzleOut, { t: 'welcome' }>;
    expect(w.image).toBe(IMG);
    expect(w.pg[1]).toBe(w.pg[0]);
    expect(w.pos).toHaveLength(46 - 1); // 보이는 덩어리(테두리 46개 중 둘이 붙음)
    expect(w.phase).toBe('edge');
  });
});

/** ws 소켓 흉내 */
class FakeSocket extends EventEmitter implements PuzzleSocket {
  readyState = 1;
  out: Array<Record<string, unknown>> = [];
  closed: number | null = null;
  send(data: string) { this.out.push(JSON.parse(data)); }
  close(code?: number) { this.closed = code ?? 1000; this.readyState = 3; this.emit('close'); }
  ping() {}
  terminate() { this.close(1006); }
  msg(o: object) { this.emit('message', Buffer.from(JSON.stringify(o))); }
  lastOf(type: string) { return [...this.out].reverse().find((m) => m.t === type); }
}

describe('접속(PuzzleHub)', () => {
  const createMsg = (pid: string) => ({
    t: 'create', pid, name: '방장', image: IMG, cfg: CFG, pos: edgeGids().map((g) => spread(g)),
  });

  it('방을 만들고, 링크로 들어오고, 움직임이 서로에게 간다', () => {
    const hub = new PuzzleHub({}, () => t, () => 0);
    const a = new FakeSocket(), b = new FakeSocket();
    hub.connect(a); hub.connect(b);
    a.msg(createMsg('host-0001'));
    const wa = a.lastOf('welcome')!;
    expect(wa.room).toBe('AAAAA');
    b.msg({ t: 'join', room: 'aaaaa', pid: 'guest-0001', name: '친구' });
    expect(b.lastOf('welcome')!.image).toBe(IMG);
    expect((a.lastOf('players')!.players as unknown[]).length).toBe(2);
    a.msg({ t: 'grab', gid: 0 });
    a.msg({ t: 'move', gid: 0, x: 50, y: 60 });
    expect(b.lastOf('moved')).toEqual({ t: 'moved', gid: 0, x: 50, y: 60, by: 'host-0001' });
    expect(a.lastOf('moved')).toBeUndefined(); // 보낸 사람에게는 안 돌려준다
    expect(hub.stats()).toEqual({ rooms: 1, players: 2 });
  });

  it('없는 방, 이상한 사진은 거절', () => {
    const hub = new PuzzleHub({}, () => t);
    const a = new FakeSocket();
    hub.connect(a);
    a.msg({ t: 'join', room: 'ZZZZZ', pid: 'guest-0001' });
    expect(a.lastOf('error')).toEqual({ t: 'error', code: 'nope' });
    a.msg({ ...createMsg('host-0001'), image: 'data:text/html;base64,AAAA' });
    expect((a.out.at(-1) as { code: string }).code).toBe('bad');
    expect(hub.rooms.size).toBe(0);
  });

  it('새로고침으로 같은 사람이 다시 붙으면 옛 연결만 닫고 자리는 그대로', () => {
    const hub = new PuzzleHub({}, () => t, () => 0);
    const a = new FakeSocket(), a2 = new FakeSocket();
    hub.connect(a); hub.connect(a2);
    a.msg(createMsg('host-0001'));
    a2.msg({ t: 'join', room: 'AAAAA', pid: 'host-0001', name: '방장' });
    expect(a.closed).toBe(4000);
    expect(hub.stats().players).toBe(1);
  });

  it('모두 나가고 한참 지나면 방(과 사진)이 지워진다', () => {
    const hub = new PuzzleHub({ emptyTtlMs: 60_000 }, () => t, () => 0);
    const a = new FakeSocket();
    hub.connect(a);
    a.msg(createMsg('host-0001'));
    a.close();
    t += 30_000; hub.sweep();
    expect(hub.rooms.size).toBe(1); // 잠깐은 기다린다(새로고침해서 돌아올 수 있게)
    t += 31_000; hub.sweep();
    expect(hub.rooms.size).toBe(0);
  });

  it('다음 퍼즐: 끝난 방에서 방장만, 같은 방 코드로 새 판을 깔고 모두에게 다시 welcome', () => {
    const hub = new PuzzleHub({}, () => t, () => 0);
    const a = new FakeSocket(), b = new FakeSocket();
    hub.connect(a); hub.connect(b);
    a.msg({ ...createMsg('host-0001'), left: 2 });
    b.msg({ t: 'join', room: 'AAAAA', pid: 'guest-0001', name: '친구' });
    const w1 = b.lastOf('welcome')!;
    expect([w1.host, w1.round, w1.left]).toEqual(['host-0001', 1, 2]);
    const IMG2 = 'data:image/jpeg;base64,/9j/4BBQSkZJRg==';
    const nextMsg = { t: 'next', image: IMG2, cfg: { ...CFG, seed: 2 }, pos: edgeGids().map((g) => spread(g)), left: 1 };
    a.msg(nextMsg); // 아직 안 끝났다 → 무시
    expect(hub.rooms.get('AAAAA')!.round).toBe(1);
    hub.rooms.get('AAAAA')!.phase = 'done';
    b.msg(nextMsg); // 방장이 아니다 → 무시
    expect(hub.rooms.get('AAAAA')!.round).toBe(1);
    a.out = []; b.out = [];
    a.msg(nextMsg);
    const R = hub.rooms.get('AAAAA')!;
    expect([R.round, R.left, R.phase, R.cfg.seed, R.image]).toEqual([2, 1, 'edge', 2, IMG2]);
    for (const s of [a, b]) {
      const w = s.lastOf('welcome')!;
      expect([w.round, w.image, (w.players as unknown[]).length]).toEqual([2, IMG2, 2]);
    }
    // 새 판에서도 움직임이 서로에게 가고, 다시 맞춰 달라고(sync) 하면 지금 상태를 준다
    b.msg({ t: 'grab', gid: 0 });
    b.msg({ t: 'move', gid: 0, x: 5, y: 6 });
    expect(a.lastOf('moved')).toEqual({ t: 'moved', gid: 0, x: 5, y: 6, by: 'guest-0001' });
    b.out = [];
    b.msg({ t: 'sync' });
    expect(b.lastOf('welcome')!.round).toBe(2);
    expect(hub.stats()).toEqual({ rooms: 1, players: 2 });
  });

  it('방 개수 상한', () => {
    let k = 0;
    const hub = new PuzzleHub({ maxRooms: 1 }, () => t, () => (k++ % 32));
    const a = new FakeSocket(), b = new FakeSocket();
    hub.connect(a); hub.connect(b);
    a.msg(createMsg('host-0001'));
    b.msg(createMsg('host-0002'));
    expect(b.lastOf('error')).toEqual({ t: 'error', code: 'busy' });
  });
});
