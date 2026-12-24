// 직소 조각 모양 계산
// 경계마다 무작위 값(탭 위치·크기·기울기·목 굵기·변의 물결)을 정해 조각마다 모양이 다채롭게 나온다.
// 가로 경계(h)는 왼→오, 세로 경계(v)는 위→아래가 기준 방향.
// 경계 좌표는 (u, v): u = 변을 따라 0→1, v = 기준 방향 오른쪽 법선(가로: 아래, 세로: 오른쪽) 쪽 거리(조각 짧은 변 S 배수).
const Jigsaw = (() => {
  'use strict';

  const TAB = [0.085, 0.125];   // 탭 크기 범위
  const JIT = 0.065;            // 흔들림 정도

  function rnd(rand) {
    const r = (a, b) => a + rand() * (b - a);
    return {
      flip: rand() < 0.5 ? 1 : -1, // +1: 기준 법선 쪽으로 볼록
      t: r(TAB[0], TAB[1]),        // 탭 크기
      a: r(-JIT, JIT) * 0.8,       // 변 앞쪽 물결
      b: r(-JIT, JIT) * 1.4,       // 탭 중심 좌우 이동
      c: r(-JIT, JIT) * 0.7,       // 탭 높이 흔들림
      d: r(-JIT, JIT),             // 목/머리 기울기
      e: r(-JIT, JIT) * 0.8,       // 변 뒤쪽 물결
    };
  }

  function makeTabs(rows, cols, rand = Math.random) {
    const h = [], v = [];
    for (let r = 0; r < rows - 1; r++) {
      h[r] = [];
      for (let c = 0; c < cols; c++) h[r][c] = rnd(rand);
    }
    for (let r = 0; r < rows; r++) {
      v[r] = [];
      for (let c = 0; c < cols - 1; c++) v[r][c] = rnd(rand);
    }
    return { h, v };
  }

  // 경계 하나를 3개의 3차 베지어로: [[c1, c2, end], ...], 시작점 (0,0)
  function edgeSegs(q) {
    const { t, a, b, c, d, e, flip: f } = q;
    const P = (u, v) => [u, v * f];
    return [
      [P(0.2, a), P(0.5 + b + d, -t + c), P(0.5 - t + b, t + c)],
      [P(0.5 - 2 * t + b - d, 3 * t + c), P(0.5 + 2 * t + b - d, 3 * t + c), P(0.5 + t + b, t + c)],
      [P(0.5 + b + d, -t + c), P(0.8, e), P(1, 0)],
    ];
  }

  // 역방향으로 따라갈 때의 세그먼트(끝→시작)
  function reverseSegs(segs) {
    const pts = [[0, 0]];
    segs.forEach((s) => pts.push(s[2]));
    const out = [];
    for (let i = segs.length - 1; i >= 0; i--) {
      out.push([segs[i][1], segs[i][0], pts[i]]);
    }
    return out;
  }

  // 조각 캔버스 좌표(여백 pad 포함)의 Path2D
  function piecePath(r, c, rows, cols, tabs, pw, ph, s, pad) {
    const top = r === 0 ? null : tabs.h[r - 1][c];
    const bottom = r === rows - 1 ? null : tabs.h[r][c];
    const left = c === 0 ? null : tabs.v[r][c - 1];
    const right = c === cols - 1 ? null : tabs.v[r][c];
    const x0 = pad, y0 = pad, x1 = pad + pw, y1 = pad + ph;
    const p = new Path2D();
    const draw = (segs, map) => {
      for (const [c1, c2, e] of segs) {
        const A = map(c1), B = map(c2), E = map(e);
        p.bezierCurveTo(A[0], A[1], B[0], B[1], E[0], E[1]);
      }
    };
    p.moveTo(x0, y0);
    // 위: 가로 경계 정방향 (u→x, v→y)
    if (top) draw(edgeSegs(top), ([u, v]) => [x0 + u * pw, y0 + v * s]); else p.lineTo(x1, y0);
    // 오른쪽: 세로 경계 정방향 (u→y, v→x)
    if (right) draw(edgeSegs(right), ([u, v]) => [x1 + v * s, y0 + u * ph]); else p.lineTo(x1, y1);
    // 아래: 가로 경계 역방향
    if (bottom) draw(reverseSegs(edgeSegs(bottom)), ([u, v]) => [x0 + u * pw, y1 + v * s]); else p.lineTo(x0, y1);
    // 왼쪽: 세로 경계 역방향
    if (left) draw(reverseSegs(edgeSegs(left)), ([u, v]) => [x0 + v * s, y0 + u * ph]); else p.lineTo(x0, y0);
    p.closePath();
    return p;
  }

  // 조각의 네 변을 따로 연 Path2D로 [위, 오른쪽, 아래, 왼쪽] (piecePath와 같은 좌표·방향)
  // 붙은 덩어리를 그릴 때 바깥 변에만 윤곽선·베벨을, 안쪽 변에는 옅은 이음선만 긋는 데 쓴다.
  function pieceEdges(r, c, rows, cols, tabs, pw, ph, s, pad) {
    const top = r === 0 ? null : tabs.h[r - 1][c];
    const bottom = r === rows - 1 ? null : tabs.h[r][c];
    const left = c === 0 ? null : tabs.v[r][c - 1];
    const right = c === cols - 1 ? null : tabs.v[r][c];
    const x0 = pad, y0 = pad, x1 = pad + pw, y1 = pad + ph;
    const mk = (sx, sy, segs, map, ex, ey) => {
      const p = new Path2D();
      p.moveTo(sx, sy);
      if (segs) {
        for (const [c1, c2, e] of segs) {
          const A = map(c1), B = map(c2), E = map(e);
          p.bezierCurveTo(A[0], A[1], B[0], B[1], E[0], E[1]);
        }
      } else p.lineTo(ex, ey);
      return p;
    };
    return [
      mk(x0, y0, top && edgeSegs(top), ([u, v]) => [x0 + u * pw, y0 + v * s], x1, y0),
      mk(x1, y0, right && edgeSegs(right), ([u, v]) => [x1 + v * s, y0 + u * ph], x1, y1),
      mk(x1, y1, bottom && reverseSegs(edgeSegs(bottom)), ([u, v]) => [x0 + u * pw, y1 + v * s], x0, y1),
      mk(x0, y1, left && reverseSegs(edgeSegs(left)), ([u, v]) => [x0 + v * s, y0 + u * ph], x0, y0),
    ];
  }

  // 탭이 조각 밖으로 나갈 수 있는 최대 거리(S 배수) — 캔버스 여백 계산용
  const MAX_REACH = 3 * TAB[1] + JIT;

  return { makeTabs, piecePath, pieceEdges, MAX_REACH };
})();
