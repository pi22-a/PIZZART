/**
 * pizzagame.app 첫 화면 — 게임 고르기.
 *
 * 띄울지 말지는 index.html 머리의 인라인 스크립트가 이미 정해 두었다(data-hub).
 * 여기서는 고른 결과만 처리한다.
 *
 * PIZZART는 **이 자리에서 그대로 켠다.** 주소를 바꾸지 않으므로 초대 링크(?room=),
 * 설치한 앱(TWA), 서비스 워커가 전부 예전과 똑같이 돈다. 고르기 전에는 main을
 * 불러오지 않는다 — 불러오는 순간 로비 소켓이 붙기 때문이다.
 *
 * 뿡파이터즈, 피자를 지켜라, 피자 대시, 토핑 대소동, 셰프의 결투는 유니티 웹 빌드라 정적 파일로 /bbong/, /defense/, /dash/, /topping/, /duel/ 에 따로 산다.
 * 포토 퍼즐은 빌드 없는 HTML/JS 정적 파일로 /puzzle/ 에 산다(원본 저장소 pi22-a/photo-puzzle).
 */
const KEY = 'pizzagame:game';
const root = document.documentElement;

function remember(game: string): void {
  try { sessionStorage.setItem(KEY, game); } catch { /* 사생활 모드: 기억 못 해도 게임은 된다 */ }
}

function startPizzart(): void {
  remember('pizzart');
  root.dataset.hub = 'off';
  document.title = 'PIZZART';
  void import('./main');
}

if (root.dataset.hub === 'off') {
  void import('./main');
} else {
  document.getElementById('pickPizzart')?.addEventListener('click', startPizzart);
  document.getElementById('pickBbong')?.addEventListener('click', () => {
    remember('bbong');
    location.href = '/bbong/';
  });
  document.getElementById('pickDefense')?.addEventListener('click', () => {
    remember('defense');
    location.href = '/defense/';
  });
  document.getElementById('pickPuzzle')?.addEventListener('click', () => {
    remember('puzzle');
    location.href = '/puzzle/';
  });
  document.getElementById('pickDash')?.addEventListener('click', () => {
    remember('dash');
    location.href = '/dash/';
  });
  document.getElementById('pickTopping')?.addEventListener('click', () => {
    remember('topping');
    location.href = '/topping/';
  });
  document.getElementById('pickDuel')?.addEventListener('click', () => {
    remember('duel');
    location.href = '/duel/';
  });
}

// PIZZART 방 목록의 "다른 게임" — 설치한 앱에는 고르기 화면이 없으므로 숨긴다.
const hubLink = document.getElementById('hubLink');
const standalone = matchMedia('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (hubLink) {
  if (standalone) hubLink.style.display = 'none';
  else hubLink.addEventListener('click', () => { location.href = '/?hub'; });
}
