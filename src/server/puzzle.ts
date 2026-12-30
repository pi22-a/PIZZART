/**
 * 포토 퍼즐(/puzzle/) 여럿이 하기 — 방 하나의 규칙.
 *
 * 화면(조각 모양, 그리기, 배치 계산)은 전부 브라우저가 한다. 서버가 쥐는 것은 셋뿐이다.
 *
 *   1. **어느 조각이 어느 덩어리인가** (pg: 조각 번호 → 덩어리 번호)
 *   2. **덩어리마다 어디에 있는가** (완성 그림의 왼쪽 위가 올 자리)
 *   3. **누가 무엇을 들고 있는가** — 두 사람이 같은 덩어리를 동시에 끌지 않게
 *
 * 붙이기 판정은 서버가 한다. 두 사람이 거의 동시에 놓았을 때 각자 화면에서 따로 판정하면
 * 화면마다 덩어리가 다르게 갈라진다. 판정 기준은 화면과 같다 — 맞닿아야 할 이웃 조각이
 * 다른 덩어리에 있고, 두 덩어리의 기준점이 허용 오차 안이면 합친다.
 *
 * 사진은 방이 살아 있는 동안 **메모리에만** 둔다. 늦게 들어온 사람에게 건네주려고 들고
 * 있는 것이고, 디스크에는 쓰지 않는다. 방이 비면 방째로 지워진다(PuzzleHub).
 *
 * 이 파일은 네트워크를 모른다. 내보낼 메시지는 emit으로 넘기고, 소켓은 PuzzleHub가 다룬다.
 */

export const PUZZLE_MIN_PIECES = 150;
export const PUZZLE_MAX_PIECES = 1000;
export const PUZZLE_CAPACITY = 8;
/** 플레이어 색. 테이블(푸른 가죽) 위에서 잘 보이는 것들로 골랐다. */
export const PUZZLE_COLORS = ['#ff6b4a', '#ffd23f', '#3ddc84', '#ff5fa2', '#b06bff', '#ffffff', '#2ec4ff', '#ff9f1c'];

export interface PuzzleConfig {
  seed: number;
  /** 시작 화면에서 고른 조각 수(실제 개수는 rows × cols) */
  n: number;
  rows: number;
  cols: number;
  /** 조각 한 칸의 월드 크기 */
  pw: number;
  ph: number;
  /** 테이블 크기. 화면 비율로 정하는 값이라 방장 것을 모두가 그대로 쓴다. */
  TW: number;
  TH: number;
}

export type PuzzlePhase = 'edge' | 'releasing' | 'all' | 'done';
/** [덩어리 번호, x, y] */
export type GroupPos = [number, number, number];

export interface PuzzlePlayer { pid: string; name: string; color: string }

export type PuzzleOut =
  | { t: 'welcome'; room: string; you: PuzzlePlayer; players: PuzzlePlayer[]; cfg: PuzzleConfig; image: string;
      pg: number[]; pos: GroupPos[]; held: Array<[number, string]>; phase: PuzzlePhase; releaseBy: string | null;
      elapsed: number; moves: number; host: string; round: number; left: number }
  | { t: 'players'; players: PuzzlePlayer[] }
  | { t: 'grabbed'; gid: number; by: string }
  | { t: 'denied'; gid: number }
  | { t: 'moved'; gid: number; x: number; y: number; by: string }
  | { t: 'dropped'; gid: number; x: number; y: number; by: string; merges: Array<[number, number, number, number]>;
      releaseBy?: string }
  | { t: 'unheld'; gids: number[] }
  | { t: 'laid'; pos: GroupPos[]; by: string }
  | { t: 'needRelease'; by: string }
  | { t: 'released'; pos: GroupPos[]; early?: boolean }
  | { t: 'cur'; pid: string; x: number; y: number }
  | { t: 'win'; elapsed: number; moves: number };

/** to가 null이면 방 전체, except는 그 사람만 빼고 */
export type PuzzleEmit = (to: string | null, msg: PuzzleOut, except?: string) => void;

interface Group { x: number; y: number; pieces: number[] }
const DIRS: ReadonlyArray<readonly [number, number]> = [[-1, 0], [1, 0], [0, -1], [0, 1]];

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const int = (v: unknown): v is number => Number.isInteger(v);

/** 방장이 보낸 설정을 믿기 전에 한 번 거른다. 이상하면 null. */
export function checkConfig(c: unknown): PuzzleConfig | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const { seed, n, rows, cols, pw, ph, TW, TH } = o;
  if (!int(seed) || seed < 0 || seed > 0xffffffff) return null;
  if (!int(n) || !int(rows) || !int(cols) || rows < 2 || cols < 2) return null;
  const total = rows * cols;
  if (total < PUZZLE_MIN_PIECES || total > PUZZLE_MAX_PIECES) return null;
  if (!num(pw) || !num(ph) || pw < 10 || ph < 10 || pw > 400 || ph > 400) return null;
  const W = cols * pw, H = rows * ph;
  if (!num(TW) || !num(TH) || TW < W || TH < H || TW > W * 20 || TH > H * 20) return null;
  return { seed, n, rows, cols, pw, ph, TW, TH };
}

/** 이미지 data URL만 받는다. 너무 크면 거절(방장 브라우저가 줄여서 보낸다). */
export const PUZZLE_IMAGE_MAX = 3_000_000;
export function checkImage(s: unknown): s is string {
  if (typeof s !== 'string' || s.length > PUZZLE_IMAGE_MAX) return false;
  const head = /^data:image\/(jpeg|webp|png);base64,/.exec(s);
  return !!head && /^[A-Za-z0-9+/]+={0,2}$/.test(s.slice(head[0].length));
}

const leftCount = (v: unknown): number => (int(v) ? Math.max(0, Math.min(50, v)) : 0);

export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 12) : '';
  return s || '손님';
}

export class PuzzleRoom {
  readonly cfg: PuzzleConfig;
  readonly total: number;
  readonly edgeCount: number;
  /** 조각 번호(r * cols + c) → 덩어리 번호. 처음엔 조각마다 자기 번호. */
  readonly pg: number[];
  readonly groups = new Map<number, Group>();
  readonly held = new Map<number, string>();
  readonly players = new Map<string, PuzzlePlayer>();
  phase: PuzzlePhase;
  releaseBy: string | null = null;
  /** 테두리 완성 전에 "전체 조각"으로 꺼내는 중인가 */
  early = false;
  moves = 0;
  /** 방을 만든 사람. 이 사람만 다음 사진으로 넘길 수 있다(사진 목록은 방장 브라우저에만 있다). */
  host = '';
  /** 이 방에서 몇 번째 퍼즐인가(1부터) */
  round = 1;
  /** 방장 목록에 남은 사진 수(친구들에게 "다음 퍼즐이 있어요"를 보여 주려고) */
  left = 0;
  readonly startedAt: number;
  endedAt = 0;
  lastActive: number;

  constructor(
    readonly code: string,
    readonly image: string,
    cfg: PuzzleConfig,
    private readonly emit: PuzzleEmit,
    private readonly now: () => number = Date.now,
  ) {
    this.cfg = cfg;
    this.total = cfg.rows * cfg.cols;
    this.pg = Array.from({ length: this.total }, (_, i) => i);
    for (let i = 0; i < this.total; i++) this.groups.set(i, { x: 0, y: 0, pieces: [i] });
    this.edgeCount = 2 * (cfg.rows + cfg.cols) - 4;
    this.phase = 'edge';
    this.startedAt = this.lastActive = now();
  }

  isEdge(i: number): boolean {
    const r = Math.floor(i / this.cfg.cols), c = i % this.cfg.cols;
    return r === 0 || c === 0 || r === this.cfg.rows - 1 || c === this.cfg.cols - 1;
  }

  /** 안쪽 조각은 테두리가 완성될 때까지 테이블에 없다 */
  visible(gid: number): boolean {
    const G = this.groups.get(gid);
    if (!G) return false;
    if (this.phase === 'edge' || this.phase === 'releasing') return G.pieces.length > 1 || this.isEdge(G.pieces[0]);
    return true;
  }

  /** 방장이 처음 늘어놓은 테두리 조각 자리. 테두리 조각이 하나라도 빠지면 거절. */
  setInitial(pos: unknown): boolean {
    if (!Array.isArray(pos)) return false;
    const seen = new Set<number>();
    for (const p of pos) {
      if (!Array.isArray(p) || p.length !== 3) return false;
      const [gid, x, y] = p as unknown[];
      if (!int(gid) || !num(x) || !num(y) || !this.groups.has(gid) || !this.isEdge(gid)) return false;
      const G = this.groups.get(gid)!;
      G.x = x; G.y = y;
      seen.add(gid);
    }
    return seen.size === this.edgeCount;
  }

  get online(): number { return this.players.size; }

  /** 들어오기. 꽉 찼으면 null. 같은 pid가 다시 오면 그 자리를 그대로 돌려준다. */
  join(pid: string, name: string): PuzzlePlayer | null {
    this.lastActive = this.now();
    let p = this.players.get(pid);
    if (!p) {
      if (this.players.size >= PUZZLE_CAPACITY) return null;
      const used = new Set([...this.players.values()].map((q) => q.color));
      const color = PUZZLE_COLORS.find((c) => !used.has(c)) ?? PUZZLE_COLORS[this.players.size % PUZZLE_COLORS.length];
      p = { pid, name: cleanName(name), color };
      this.players.set(pid, p);
    } else {
      p.name = cleanName(name);
    }
    // 테두리를 다 맞춘 사람이 안쪽 조각을 꺼내기 전에 나갔으면, 들어온 사람이 꺼낸다
    if (this.phase === 'releasing' && (!this.releaseBy || !this.players.has(this.releaseBy))) this.releaseBy = pid;
    this.emit(null, { t: 'players', players: this.playerList() }, pid);
    return p;
  }

  welcome(pid: string): PuzzleOut {
    const you = this.players.get(pid)!;
    const pos: GroupPos[] = [];
    for (const [gid, G] of this.groups) if (this.visible(gid)) pos.push([gid, G.x, G.y]);
    return {
      t: 'welcome', room: this.code, you, players: this.playerList(), cfg: this.cfg, image: this.image,
      pg: this.pg.slice(), pos, held: [...this.held.entries()], phase: this.phase, releaseBy: this.releaseBy,
      elapsed: this.elapsed(), moves: this.moves, host: this.host, round: this.round, left: this.left,
    };
  }

  leave(pid: string): void {
    if (!this.players.delete(pid)) return;
    this.lastActive = this.now();
    const gids = this.dropHolds(pid);
    if (gids.length) this.emit(null, { t: 'unheld', gids });
    this.emit(null, { t: 'players', players: this.playerList() });
    if (this.phase === 'releasing' && this.releaseBy === pid) {
      const next = this.players.keys().next();
      this.releaseBy = next.done ? null : next.value;
      if (this.releaseBy) this.emit(null, { t: 'needRelease', by: this.releaseBy });
    }
  }

  playerList(): PuzzlePlayer[] { return [...this.players.values()]; }

  elapsed(): number { return (this.endedAt || this.now()) - this.startedAt; }

  private dropHolds(pid: string): number[] {
    const out: number[] = [];
    for (const [gid, by] of this.held) if (by === pid) { this.held.delete(gid); out.push(gid); }
    return out;
  }

  grab(pid: string, gid: unknown): void {
    if (!this.players.has(pid) || !int(gid)) return;
    this.lastActive = this.now();
    const by = this.held.get(gid);
    if (this.phase === 'done' || !this.visible(gid) || (by && by !== pid)) {
      this.emit(pid, { t: 'denied', gid });
      return;
    }
    // 한 사람은 한 덩어리만 든다
    const prev = this.dropHolds(pid).filter((g) => g !== gid);
    if (prev.length) this.emit(null, { t: 'unheld', gids: prev });
    this.held.set(gid, pid);
    this.emit(null, { t: 'grabbed', gid, by: pid }, pid);
  }

  move(pid: string, gid: unknown, x: unknown, y: unknown): void {
    if (!int(gid) || !num(x) || !num(y) || this.held.get(gid) !== pid) return;
    const G = this.groups.get(gid);
    if (!G) return;
    G.x = this.bound(x, this.cfg.TW); G.y = this.bound(y, this.cfg.TH);
    this.emit(null, { t: 'moved', gid, x: G.x, y: G.y, by: pid }, pid);
  }

  /** 테이블에서 아주 멀리 던지는 값은 잘라 둔다(화면이 따로 테이블 안으로 밀어 넣는다) */
  private bound(v: number, size: number): number {
    return Math.min(size * 2, Math.max(-size * 2, v));
  }

  /**
   * 내려놓기. 놓은 자리에서 맞는 이웃이 있으면 붙이고, 붙은 결과를 모두에게 알린다.
   * tol은 화면이 쓰는 허용 오차(확대 배율에 따라 다르다)인데, 정해 둔 범위 안으로 자른다.
   */
  drop(pid: string, gid: unknown, x: unknown, y: unknown, tol: unknown): void {
    if (!this.players.has(pid) || !int(gid) || !num(x) || !num(y)) return;
    const by = this.held.get(gid);
    if (by && by !== pid) return;
    const G0 = this.groups.get(gid);
    if (!G0 || !this.visible(gid) || this.phase === 'done') return;
    let G: Group = G0;
    this.lastActive = this.now();
    this.held.delete(gid);
    G.x = this.bound(x, this.cfg.TW); G.y = this.bound(y, this.cfg.TH);
    const dropX = G.x, dropY = G.y;
    this.moves++;

    const S = Math.min(this.cfg.pw, this.cfg.ph);
    const t = Math.min(S * 0.45, Math.max(S * 0.22, num(tol) ? tol : S * 0.3));
    const merges: Array<[number, number, number, number]> = [];
    let cur: number = gid;
    const { rows, cols } = this.cfg;
    let again = true;
    while (again) {
      again = false;
      outer: for (const i of G.pieces) {
        const r: number = Math.floor(i / cols), c: number = i % cols;
        for (const [dr, dc] of DIRS) {
          const rr: number = r + dr, cc: number = c + dc;
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const hid: number = this.pg[rr * cols + cc];
          if (hid === cur || !this.visible(hid)) continue;
          const hb = this.held.get(hid);
          if (hb && hb !== pid) continue; // 남이 들고 있는 덩어리에는 붙이지 않는다
          const H: Group = this.groups.get(hid)!;
          if (Math.hypot(G.x - H.x, G.y - H.y) < t) {
            // 가만히 있던 쪽 자리에 맞춘다. 번호는 조각이 많은 쪽 것을 남긴다(화면도 같은 규칙).
            const [keep, gone]: [number, number] = H.pieces.length >= G.pieces.length ? [hid, cur] : [cur, hid];
            const K: Group = this.groups.get(keep)!, D: Group = this.groups.get(gone)!;
            K.x = H.x; K.y = H.y;
            for (const p of D.pieces) { this.pg[p] = keep; K.pieces.push(p); }
            this.groups.delete(gone);
            this.held.delete(gone);
            merges.push([keep, gone, K.x, K.y]);
            cur = keep; G = K;
            again = true;
            break outer;
          }
        }
      }
    }

    // x, y는 놓은 자리. 화면은 거기에 두고 나서 merges를 차례로 적용한다.
    const msg: Extract<PuzzleOut, { t: 'dropped' }> = { t: 'dropped', gid, x: dropX, y: dropY, by: pid, merges };
    if (this.phase === 'edge' && G.pieces.length === this.edgeCount) {
      this.phase = 'releasing';
      this.releaseBy = pid;
      msg.releaseBy = pid;
    }
    this.emit(null, msg);
    this.checkWin();
  }

  /** 정리 버튼: 낱개 조각을 다시 늘어놓는다. 남이 들고 있는 것은 건드리지 않는다. */
  layout(pid: string, pos: unknown): void {
    if (!this.players.has(pid) || !Array.isArray(pos) || this.phase === 'done') return;
    this.lastActive = this.now();
    const ok: GroupPos[] = [];
    for (const p of pos.slice(0, this.total)) {
      if (!Array.isArray(p) || p.length !== 3) continue;
      const [gid, x, y] = p as unknown[];
      if (!int(gid) || !num(x) || !num(y) || !this.visible(gid)) continue;
      const G = this.groups.get(gid)!;
      const hb = this.held.get(gid);
      if (G.pieces.length !== 1 || (hb && hb !== pid)) continue;
      G.x = this.bound(x, this.cfg.TW); G.y = this.bound(y, this.cfg.TH);
      ok.push([gid, G.x, G.y]);
    }
    if (ok.length) this.emit(null, { t: 'laid', pos: ok, by: pid }, pid);
  }

  /**
   * "전체 조각" 버튼: 테두리를 다 맞추기 전에 나머지 조각을 모두 꺼낸다(테두리부터 안 하는 사람용).
   * 누른 사람이 안쪽 조각 자리를 계산해 보내면(release) 테두리 완성 때와 같은 길로 모두에게 꺼내 놓는다.
   */
  revealAll(pid: string): void {
    if (!this.players.has(pid) || this.phase !== 'edge') return;
    this.lastActive = this.now();
    this.phase = 'releasing';
    this.releaseBy = pid;
    this.early = true;
    this.emit(null, { t: 'needRelease', by: pid });
  }

  /** 테두리를 다 맞춘 사람이 계산한 안쪽 조각 자리를 받아 모두에게 꺼내 놓는다 */
  release(pid: string, pos: unknown): void {
    if (this.phase !== 'releasing' || pid !== this.releaseBy || !Array.isArray(pos)) return;
    const inner = new Map<number, [number, number]>();
    for (const p of pos) {
      if (!Array.isArray(p) || p.length !== 3) return;
      const [gid, x, y] = p as unknown[];
      if (!int(gid) || !num(x) || !num(y) || !this.groups.has(gid) || this.isEdge(gid)) return;
      inner.set(gid, [this.bound(x, this.cfg.TW), this.bound(y, this.cfg.TH)]);
    }
    if (inner.size !== this.total - this.edgeCount) return;
    this.lastActive = this.now();
    const out: GroupPos[] = [];
    for (const [gid, [x, y]] of inner) {
      const G = this.groups.get(gid)!;
      G.x = x; G.y = y;
      out.push([gid, x, y]);
    }
    this.phase = 'all';
    this.releaseBy = null;
    const early = this.early;
    this.early = false;
    this.emit(null, early ? { t: 'released', pos: out, early } : { t: 'released', pos: out });
  }

  cursor(pid: string, x: unknown, y: unknown): void {
    if (!this.players.has(pid) || !num(x) || !num(y)) return;
    this.emit(null, { t: 'cur', pid, x: Math.round(x), y: Math.round(y) }, pid);
  }

  private checkWin(): void {
    if (this.phase === 'all' && this.groups.size === 1) {
      this.phase = 'done';
      this.endedAt = this.now();
      this.held.clear();
      this.emit(null, { t: 'win', elapsed: this.elapsed(), moves: this.moves });
    }
  }
}

// ───────────────────────── 접속 다루기 ─────────────────────────

/** ws의 WebSocket 중 여기서 쓰는 것만. 테스트에서 가짜 소켓을 끼우려고 좁혀 둔다. */
export interface PuzzleSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(ev: 'message', fn: (raw: unknown) => void): unknown;
  on(ev: 'close' | 'pong' | 'error', fn: () => void): unknown;
}

const OPEN = 1;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0/O, 1/I는 뺐다
/** 초당 메시지 상한. 끌기(초당 ~20) + 커서(초당 ~12)를 넉넉히 덮는다. */
const MSGS_PER_SECOND = 80;
/** 방에 들어온 뒤 메시지 한 개의 최대 크기. 사진을 보내는 create만 크다. */
const MSG_MAX = 64_000;

export interface PuzzleHubOptions {
  maxRooms: number;
  /** 아무도 없는 방을 이만큼 두었다가 지운다(새로고침·잠깐 끊김에 돌아올 수 있게) */
  emptyTtlMs: number;
}

interface PuzzleConn { socket: PuzzleSocket; pid: string; room: PuzzleRoom | null; alive: boolean; budget: number }

export class PuzzleHub {
  readonly rooms = new Map<string, PuzzleRoom>();
  /** 방 코드 → (pid → 소켓) */
  private readonly socks = new Map<string, Map<string, PuzzleSocket>>();
  private readonly conns = new Set<PuzzleConn>();
  private readonly opts: PuzzleHubOptions;

  constructor(opts: Partial<PuzzleHubOptions> = {}, private readonly now: () => number = Date.now,
    private readonly rand: (n: number) => number = (n) => Math.floor(Math.random() * n)) {
    this.opts = { maxRooms: 40, emptyTtlMs: 15 * 60_000, ...opts };
  }

  /** 주기 작업(살았나 묻기, 예산 채우기, 빈 방 치우기)을 건다. 멈추는 함수를 돌려준다. */
  start(heartbeatMs = 30_000): () => void {
    const a = setInterval(() => { for (const c of this.conns) c.budget = MSGS_PER_SECOND; }, 1000);
    const b = setInterval(() => this.heartbeat(), heartbeatMs);
    const d = setInterval(() => this.sweep(), 60_000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(d); };
  }

  heartbeat(): void {
    for (const c of this.conns) {
      if (!c.alive) { c.socket.terminate(); continue; }
      c.alive = false;
      try { c.socket.ping(); } catch { /* 이미 닫힘 */ }
    }
  }

  /** 사람이 없는 채로 오래된 방을 지운다. 사진도 같이 사라진다. */
  sweep(): void {
    const t = this.now();
    for (const [code, room] of this.rooms) {
      if (room.online === 0 && t - room.lastActive > this.opts.emptyTtlMs) {
        this.rooms.delete(code);
        this.socks.delete(code);
      }
    }
  }

  stats(): { rooms: number; players: number } {
    let players = 0;
    for (const r of this.rooms.values()) players += r.online;
    return { rooms: this.rooms.size, players };
  }

  private newCode(): string {
    for (;;) {
      let s = '';
      for (let i = 0; i < 5; i++) s += CODE_CHARS[this.rand(CODE_CHARS.length)];
      if (!this.rooms.has(s)) return s;
    }
  }

  private emitFor(code: string): PuzzleEmit {
    return (to, msg, except) => {
      const m = this.socks.get(code);
      if (!m) return;
      const data = JSON.stringify(msg);
      if (to) { const s = m.get(to); if (s && s.readyState === OPEN) s.send(data); return; }
      for (const [pid, s] of m) if (pid !== except && s.readyState === OPEN) s.send(data);
    };
  }

  connect(socket: PuzzleSocket): void {
    const c: PuzzleConn = { socket, pid: '', room: null, alive: true, budget: MSGS_PER_SECOND };
    this.conns.add(c);
    const send = (msg: object) => { if (socket.readyState === OPEN) socket.send(JSON.stringify(msg)); };
    socket.on('pong', () => { c.alive = true; });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.conns.delete(c);
      if (!c.room) return;
      const m = this.socks.get(c.room.code);
      // 같은 사람이 새 탭으로 다시 붙어 자리를 넘겨받았으면, 옛 소켓이 닫혀도 나간 게 아니다
      if (m && m.get(c.pid) === socket) {
        m.delete(c.pid);
        c.room.leave(c.pid);
      }
    });
    socket.on('message', (raw) => {
      const str = String(raw);
      // 사진이 실리는 메시지(방 만들기, 끝난 방에서 방장의 다음 퍼즐)만 크게 받는다
      const big = !c.room || (c.room.phase === 'done' && c.pid === c.room.host);
      if (str.length > (big ? PUZZLE_IMAGE_MAX + 50_000 : MSG_MAX)) return;
      if (--c.budget < 0) return;
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(str); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      const R = c.room;
      if (!R) {
        if (msg.t === 'stats') { send({ t: 'stats', ...this.stats() }); return; }
        if (msg.t === 'create' || msg.t === 'join') this.enter(c, msg, send);
        return;
      }
      switch (msg.t) {
        case 'sync': send(R.welcome(c.pid)); break;
        case 'next': this.next(c, msg, send); break;
        case 'grab': R.grab(c.pid, msg.gid); break;
        case 'move': R.move(c.pid, msg.gid, msg.x, msg.y); break;
        case 'drop': R.drop(c.pid, msg.gid, msg.x, msg.y, msg.tol); break;
        case 'layout': R.layout(c.pid, msg.pos); break;
        case 'release': R.release(c.pid, msg.pos); break;
        case 'reveal': R.revealAll(c.pid); break;
        case 'cur': R.cursor(c.pid, msg.x, msg.y); break;
        default:
      }
    });
  }

  /**
   * 다 맞춘 방에서 방장이 다음 사진으로 넘긴다. 같은 방 코드에 새 판을 깔고, 있던 사람은 그대로 둔 채
   * 모두에게 welcome을 다시 보낸다(round가 바뀐 걸 보고 각자 새 판을 만든다).
   */
  private next(c: PuzzleConn, msg: Record<string, unknown>, send: (m: object) => void): void {
    const old = c.room;
    if (!old || old.phase !== 'done' || c.pid !== old.host) return;
    const cfg = checkConfig(msg.cfg);
    if (!cfg || !checkImage(msg.image)) { send({ t: 'error', code: 'bad' }); return; }
    const room = new PuzzleRoom(old.code, msg.image, cfg, this.emitFor(old.code), this.now);
    if (!room.setInitial(msg.pos)) { send({ t: 'error', code: 'bad' }); return; }
    room.host = old.host;
    room.round = old.round + 1;
    room.left = leftCount(msg.left);
    for (const p of old.players.values()) room.players.set(p.pid, p);
    this.rooms.set(old.code, room);
    for (const k of this.conns) if (k.room === old) k.room = room;
    const m = this.socks.get(old.code);
    if (m) for (const [pid, s] of m) if (s.readyState === OPEN && room.players.has(pid)) s.send(JSON.stringify(room.welcome(pid)));
  }

  private enter(c: PuzzleConn, msg: Record<string, unknown>, send: (m: object) => void): void {
    const pid = typeof msg.pid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(msg.pid) ? msg.pid : '';
    if (!pid) { send({ t: 'error', code: 'bad' }); return; }
    let room: PuzzleRoom | undefined;
    if (msg.t === 'create') {
      const cfg = checkConfig(msg.cfg);
      if (!cfg || !checkImage(msg.image)) { send({ t: 'error', code: 'bad' }); return; }
      if (this.rooms.size >= this.opts.maxRooms) { this.sweep(); }
      if (this.rooms.size >= this.opts.maxRooms) { send({ t: 'error', code: 'busy' }); return; }
      const code = this.newCode();
      room = new PuzzleRoom(code, msg.image, cfg, this.emitFor(code), this.now);
      if (!room.setInitial(msg.pos)) { send({ t: 'error', code: 'bad' }); return; }
      room.host = pid;
      room.left = leftCount(msg.left);
      this.rooms.set(code, room);
      this.socks.set(code, new Map());
    } else {
      const code = typeof msg.room === 'string' ? msg.room.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) : '';
      room = this.rooms.get(code);
      if (!room) { send({ t: 'error', code: 'nope' }); return; }
    }
    const m = this.socks.get(room.code)!;
    const old = m.get(pid);
    if (!room.join(pid, cleanName(msg.name))) { send({ t: 'error', code: 'full' }); return; }
    c.pid = pid; c.room = room;
    m.set(pid, c.socket);
    // 같은 사람이 새로고침하거나 새 탭으로 오면 옛 연결은 닫는다(자리는 그대로)
    if (old && old !== c.socket) { try { old.close(4000, 'replaced'); } catch { /* 이미 닫힘 */ } }
    send(room.welcome(pid));
  }
}
