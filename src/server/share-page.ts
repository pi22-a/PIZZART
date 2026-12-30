import type { ShareGame } from './share';

/** 피자 창고 화면 두 장. 디자인은 제미나이. 자바스크립트 없이 돈다. */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mb = (n: number) => `${Math.max(1, Math.round(n / 1024 / 1024))} MB`;

const CSS = `
:root { color-scheme:light dark; --ink:#2b2118; --sauce:#e0803a; --bg:#e9e0cf; --fg:#2b2118; --panel:#f3ece0; --line:#cbbba0; --field:#fffdf8; --crust:#735f3d; --err:#a3301c; --err-bg:#fbe6df; }
@media (prefers-color-scheme: dark) { :root { --bg:#181818; --fg:#f6efe2; --panel:#3a3a3a; --line:#555; --field:#242424; --crust:#d9c9a8; --err:#ffb4a2; --err-bg:#4a241c; } }
* { box-sizing:border-box; }
body { margin:0; min-height:100dvh; background:var(--bg); color:var(--fg); font-family:system-ui, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; line-height:1.5; display:flex; flex-direction:column; align-items:center; word-break:keep-all; }
.btn { display:inline-flex; align-items:center; justify-content:center; min-height:50px; padding:0 22px; border-radius:16px; border:2px solid transparent; font:inherit; font-weight:800; text-decoration:none; cursor:pointer; }
.btn-primary { background:var(--sauce); color:var(--ink); }
.btn-primary:hover { filter:brightness(1.07); }
.btn-ghost { min-height:42px; padding:0 16px; background:transparent; border-color:var(--line); color:var(--fg); }
.btn:focus-visible, .gate-input:focus-visible, .back:focus-visible { outline:3px solid var(--sauce); outline-offset:2px; }
.gate { flex:1; width:100%; padding:24px 16px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:18px; }
.gate-card { width:min(420px, 100%); background:var(--panel); border:2px solid var(--line); border-radius:26px; padding:34px 30px; display:flex; flex-direction:column; gap:16px; }
.gate-title { margin:0; font-size:34px; font-weight:900; letter-spacing:.05em; line-height:1.1; }
.gate-sub { margin:0; opacity:.78; font-size:15px; }
.gate-form { display:flex; flex-direction:column; gap:12px; }
.gate-input { width:100%; min-height:50px; padding:0 16px; border-radius:16px; border:2px solid var(--line); background:var(--field); color:var(--fg); font:inherit; font-size:16px; }
.gate-err { margin:0; padding:12px 14px; border-radius:14px; border:1px solid var(--err); background:var(--err-bg); color:var(--err); font-size:14px; font-weight:700; }
.gate-ask { margin:0; padding-top:14px; border-top:1px solid var(--line); font-size:14px; }
.gate-ask a { color:inherit; font-weight:700; overflow-wrap:anywhere; }
.back { color:inherit; opacity:.75; font-size:14px; }
.vault { width:min(1040px, 100%); padding:40px 20px 48px; display:flex; flex-direction:column; gap:26px; }
.vault-head { display:flex; align-items:flex-end; justify-content:space-between; gap:16px; flex-wrap:wrap; }
.vault-title { margin:0; font-size:clamp(28px, 6vw, 46px); font-weight:900; letter-spacing:.05em; line-height:1.1; }
.vault-sub { margin:6px 0 0; opacity:.78; font-size:15px; }
.vault-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap:20px; }
.dl-card { background:var(--panel); border:2px solid var(--line); border-radius:26px; padding:24px; display:flex; flex-direction:column; gap:14px; }
.dl-thumb { display:block; width:calc(100% + 48px); max-width:none; height:auto; aspect-ratio:16/9; object-fit:cover; margin:-24px -24px 2px; border-radius:24px 24px 0 0; border-bottom:2px solid var(--line); }
.dl-name { margin:0; font-size:24px; font-weight:900; letter-spacing:.02em; }
.dl-desc { margin:0; opacity:.88; font-size:15px; flex:1; }
.dl-meta { display:flex; flex-wrap:wrap; gap:8px; margin:2px 0 4px; padding:0; list-style:none; }
.dl-meta li { padding:5px 10px; border-radius:999px; background:var(--field); border:1px solid var(--line); font-size:13px; font-weight:600; color:var(--crust); }
.howto { background:var(--field); border:2px solid var(--line); border-radius:22px; padding:20px 22px; }
.howto h2 { margin:0 0 10px; font-size:16px; font-weight:800; color:var(--crust); }
.howto ol { margin:0; padding-left:20px; display:flex; flex-direction:column; gap:4px; font-size:14px; }
.empty { margin:0; padding:30px; text-align:center; opacity:.78; }
@media (max-width:480px) { .gate-card { padding:26px 20px; } .vault { padding:28px 16px 36px; gap:20px; } .dl-card { padding:20px; } .dl-thumb { width:calc(100% + 40px); margin:-20px -20px 2px; } }
`;

const page = (body: string) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>피자 창고</title><link rel="icon" href="/icons/icon-192.png"><style>${CSS}</style></head><body>${body}</body></html>`;

/** 메일 주소를 감싼 email_off는 앞단(Cloudflare)이 주소를 스크립트로 가리지 못하게 한다. 이 화면은 스크립트가 없어서 가리면 못 읽는다. */
export function gatePage(error = '', email = ''): string {
  return page(`<main class="gate"><section class="gate-card" aria-labelledby="t">
<h1 id="t" class="gate-title">피자 창고</h1><p class="gate-sub">친구들끼리만 쓰는 작은 게임 보관소예요.</p>
<form class="gate-form" method="post" action="/share/login"><input class="gate-input" type="password" name="password" aria-label="비밀번호" placeholder="비밀번호를 넣어 주세요" autocomplete="current-password" maxlength="100" required autofocus><button class="btn btn-primary" type="submit">문 열기</button></form>
${error ? `<p class="gate-err" role="alert">${esc(error)}</p>` : ''}
${email ? `<p class="gate-ask">비밀번호를 모르시나요? 게임을 받아 보고 싶으시면<br><!--email_off--><a href="mailto:${esc(email)}">${esc(email)}</a><!--/email_off--> 으로 문의해 주세요.</p>` : ''}</section><a class="back" href="/?hub">다른 게임 보러 가기</a></main>`);
}

export function listPage(games: (ShareGame & { size: number })[]): string {
  const cards = games.map((g) => `<article class="dl-card">${g.thumb ? `<img class="dl-thumb" src="/share/thumbs/${esc(g.thumb)}" width="1280" height="720" alt="${esc(g.name)} 게임 화면">` : ''}<h2 class="dl-name">${esc(g.name)}</h2><p class="dl-desc">${esc(g.desc)}</p>
<ul class="dl-meta"><li>${esc(g.players)}</li><li>v${esc(g.version)}</li><li>${esc(g.date)}</li><li>${mb(g.size)}</li></ul>
<a class="btn btn-primary" href="/share/files/${esc(g.file)}" download aria-label="${esc(g.name)} 내려받기">내려받기</a></article>`).join('');
  return page(`<main class="vault"><header class="vault-head"><div><h1 class="vault-title">피자 창고</h1><p class="vault-sub">컴퓨터(윈도우)에서 압축을 풀고 바로 실행하는 게임들이에요.</p></div><form method="post" action="/share/logout"><button class="btn btn-ghost" type="submit">나가기</button></form></header>
${cards ? `<section class="vault-grid" aria-label="게임 목록">${cards}</section>` : '<p class="empty">아직 넣어 둔 게임이 없어요.</p>'}
<section class="howto" aria-labelledby="h"><h2 id="h">실행 방법</h2><ol><li><strong>내려받기</strong>를 눌러 압축 파일을 받아요.</li><li>압축을 <strong>모두 풀어요.</strong> 풀지 않고 켜면 실행이 안 돼요.</li><li>폴더 안의 실행 파일(.exe)을 두 번 눌러요.</li><li>윈도우가 "PC 보호" 창을 띄우면 <strong>추가 정보 → 실행</strong>을 눌러요. 개인이 만든 게임이라 나오는 안내예요.</li><li>같이 할 친구는 모두 <strong>같은 버전</strong>이어야 해요.</li></ol></section></main>`);
}
