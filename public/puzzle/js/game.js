(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);

  // ───────── 설정 ─────────
  const MIN_PIECES = 150;
  const MAX_PIECES = 1000;
  const PRESETS = [150, 300, 500, 750, 1000];
  const PIECE = 80;              // 조각 하나의 월드 크기(면적 기준 한 변)
  const PIXEL_BUDGET = 16e6;     // 조각 캔버스 전체 픽셀 상한(메모리 보호)
  // 테이블 넓이 = 완성 그림 넓이 × 이 값 (조각을 널어 둘 여유 공간).
  // 판이 늘 화면에 꽉 차므로, 이 값이 작을수록 조각이 크게 보인다. 7 → 4.2로 줄여 조각을 약 1.3배 키움(피자님 요청).
  const TABLE_RATIO = 4.2;
  const TABLE_MIN = 1.7;         // 테이블 가로·세로는 완성 그림의 최소 이 배수 (2.2 → 1.7, 같은 이유)
  const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  const ui = {
    screens: { start: $('#screen-start'), game: $('#screen-game') },
    drop: $('#drop'), file: $('#file'), dropEmpty: $('#drop .drop-empty'), preview: $('#preview'),
    error: $('#error'), sample: $('#sample'), start: $('#start'),
    urlForm: $('#url-form'), url: $('#url'), urlLoad: $('#url-load'), urlStatus: $('#url-status'),
    count: $('#count'), presets: $('#presets'), gridInfo: $('#grid-info'),
    stage: $('#stage'), world: $('#world'), table: $('#table'),
    ref: $('#ref'), refCanvas: $('#ref-canvas'), refFloat: $('#ref-float'), refImg: $('#ref-img'), btnRef: $('#btn-ref'),
    progress: $('#progress'), progressBar: $('#progress-bar'), pieces: $('#pieces'), timer: $('#timer'), loading: $('#loading'),
    btnBack: $('#btn-back'), btnShuffle: $('#btn-shuffle'), btnReveal: $('#btn-reveal'),
    btnFull: $('#btn-full'), btnHelp: $('#btn-help'), help: $('#help'), btnHelpClose: $('#btn-help-close'),
    win: $('#win'), winStats: $('#win-stats'), btnAgain: $('#btn-again'), btnNew: $('#btn-new'), btnView: $('#btn-view'),
    confetti: $('#confetti'), btnSound: $('#btn-sound'), toast: $('#toast'), hint: $('#hint'),
    startMulti: $('#start-multi'), multiDlg: $('#multi-dlg'), multiForm: $('#multi-form'), multiTitle: $('#multi-title'),
    multiDesc: $('#multi-desc'), multiName: $('#multi-name'), multiError: $('#multi-error'), multiGo: $('#multi-go'),
    multiCancel: $('#multi-cancel'), players: $('#players'), btnInvite: $('#btn-invite'), cursors: $('#cursors'),
    netStatus: $('#net-status'), invite: $('#invite'), inviteLink: $('#invite-link'), inviteCopy: $('#invite-copy'),
    inviteCode: $('#invite-code'), inviteClose: $('#invite-close'),
    queue: $('#queue'), queueList: $('#queue-list'), queueNote: $('#queue-note'),
    qpos: $('#qpos'), btnNext: $('#btn-next'), btnWinNext: $('#btn-win-next'),
    findForm: $('#find-form'), find: $('#find'), findGo: $('#find-go'), found: $('#found'), foundList: $('#found-list'),
    foundStatus: $('#found-status'), foundMore: $('#found-more'), winCredit: $('#win-credit'), findDice: $('#find-dice'),
  };

  const QUEUE_MAX = 20;
  // 이어서 맞출 사진 목록. 하나 끝나면 다음 사진으로. 지금 고른 사진 = queue[qi] (source에도 들어 있다)
  let queue = [];        // { img, url, shareable, credit? } — credit: 사진 찾기로 넣은 사진의 찍은 사람
  let qi = -1;
  let source = null;     // HTMLImageElement 또는 canvas
  let sourceURL = null;
  let g = null;          // 현재 게임 상태
  let net = null;        // 여럿이 하기 연결 (혼자 하기면 null)
  const refState = { pinned: false, peek: false }; // 원본 그림: 고정 / 마우스 올림
  const hitCtx = document.createElement('canvas').getContext('2d');

  // 같은 seed면 같은 조각 모양·배치 → 나중에 여러 명이 같은 퍼즐을 공유할 때 사용
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ───────── 조각 수 → 행·열 ─────────
  // 입력한 개수에 가장 가깝고, 조각이 정사각형에 가까운 행×열을 고른다.
  function chooseGrid(n, aspect) {
    let best = null;
    for (let cols = 2; cols <= MAX_PIECES; cols++) {
      const rows = Math.round(n / cols);
      if (rows < 2) break;
      const total = rows * cols;
      if (total < MIN_PIECES || total > MAX_PIECES) continue;
      const pieceAspect = (aspect * rows) / cols; // 조각 가로/세로
      const score = (Math.abs(total - n) / n) * 4 + Math.abs(Math.log(pieceAspect));
      if (!best || score < best.score) best = { rows, cols, total, pieceAspect, score };
    }
    return best;
  }

  function sourceAspect() {
    if (!source) return 4 / 3;
    return (source.naturalWidth || source.width) / (source.naturalHeight || source.height);
  }

  function readCount() {
    const v = Math.round(Number(ui.count.value));
    if (!Number.isFinite(v) || v < MIN_PIECES || v > MAX_PIECES) return null;
    return v;
  }

  function updateGridInfo() {
    const n = readCount();
    ui.presets.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.n) === n)));
    if (n == null) {
      ui.gridInfo.textContent = `${MIN_PIECES}~${MAX_PIECES} 사이 숫자를 넣어 주세요`;
      ui.gridInfo.classList.add('warn');
      ui.start.disabled = true;
      ui.startMulti.disabled = true;
      return;
    }
    ui.gridInfo.classList.remove('warn');
    const grid = chooseGrid(n, sourceAspect());
    ui.gridInfo.textContent = source
      ? `이 사진은 ${grid.cols} × ${grid.rows} = ${grid.total}조각으로 만들어요`
      : '사진 비율에 맞춰 가장 가까운 개수로 만들어요';
    ui.start.disabled = !source;
    ui.startMulti.disabled = !source;
  }

  // ───────── 시작 화면 ─────────
  function buildPresets() {
    ui.presets.innerHTML = '';
    for (const n of PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.n = n;
      b.textContent = n;
      b.addEventListener('click', () => { ui.count.value = n; updateGridInfo(); });
      ui.presets.appendChild(b);
    }
  }

  function setError(msg) {
    ui.error.textContent = msg || '';
    ui.error.hidden = !msg;
  }

  let loadToken = 0;
  // 여러 장이면 고른 순서대로 목록 끝에 붙인다
  async function loadFiles(files) {
    for (const f of files) { if (!(await loadFile(f))) break; }
  }
  function loadFile(file) {
    return new Promise((resolve) => {
      if (!file) { resolve(true); return; }
      if (file.type && !file.type.startsWith('image/')) {
        setError('이미지 파일만 쓸 수 있어요.');
        resolve(true);
        return;
      }
      if (queue.length >= QUEUE_MAX) { setError(`사진은 ${QUEUE_MAX}장까지 넣을 수 있어요.`); resolve(false); return; }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); setError('크기를 알 수 없는 이미지예요. 다른 사진을 골라 주세요.'); resolve(true); return; }
        resolve(addToQueue(img, url));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        setError('이 사진 형식은 브라우저에서 열 수 없어요(아이폰 HEIC 등). JPG나 PNG로 시도해 주세요.');
        resolve(true);
      };
      img.src = url;
    });
  }

  // ───────── 인터넷 사진 주소 ─────────
  // 위키백과·위키미디어의 "사진 보기" 주소(…#/media/파일:이름.jpg, …/wiki/File:이름.jpg)는
  // 웹페이지 주소라 그대로는 그림이 아니다. 그 위키의 Special:FilePath로 바꾸면 실제 파일로 넘어간다.
  function resolveImageURL(raw) {
    let u;
    try { u = new URL(String(raw).trim()); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    if (/(^|\.)(wikipedia|wikimedia)\.org$/.test(u.hostname)) {
      const m = /\/media\/[^:/]+:(.+)$/.exec(dec(u.hash)) || /\/wiki\/(?:File|Image|파일|그림):(.+)$/i.exec(dec(u.pathname));
      if (m) return { wiki: u.hostname, file: m[1], href: `https://${u.hostname}/wiki/Special:FilePath/${encodeURIComponent(m[1])}?width=2400` };
    }
    return { href: u.href };
  }

  // 위키 사진의 실제 파일 주소(upload.wikimedia.org)를 위키 API로 받는다.
  // Special:FilePath는 넘겨주는 단계에 CORS 허락이 없어서 친구들에게 보낼 수 없는 그림이 된다.
  async function wikiImageURL(host, file) {
    const api = `https://${host}/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url&iiurlwidth=2400&titles=${encodeURIComponent('File:' + file)}`;
    const r = await fetch(api);
    const j = await r.json();
    const page = Object.values((j.query && j.query.pages) || {})[0];
    const info = page && page.imageinfo && page.imageinfo[0];
    return (info && (info.thumburl || info.url)) || null;
  }

  // 다른 사이트 그림은 그 사이트가 허락(CORS)해야 친구들에게 보낼 수 있다.
  // 먼저 허락을 구해서 받아 보고, 안 되면 그냥 받는다(혼자 하기는 그래도 된다).
  let sourceShareable = true;
  async function loadURL(raw) {
    const r = resolveImageURL(raw);
    if (!r) { setError('https:// 로 시작하는 주소를 넣어 주세요.'); return; }
    const token = ++loadToken;
    let url = r.href;
    setError('');
    ui.urlLoad.disabled = true;
    ui.urlStatus.textContent = '사진을 가져오는 중…';
    ui.urlStatus.hidden = false;
    const done = () => { ui.urlLoad.disabled = false; ui.urlStatus.hidden = true; };
    if (r.wiki) {
      try { url = (await wikiImageURL(r.wiki, r.file)) || url; } catch { /* API가 안 되면 FilePath로 */ }
      if (token !== loadToken) return;
    }
    const attempt = (cors) => {
      const img = new Image();
      if (cors) img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer'; // 다른 사이트에서 가져가는 것을 막는 곳 중 일부는 이걸로 열린다
      img.decoding = 'async';
      img.onload = () => {
        if (token !== loadToken) return;
        done();
        if (!img.naturalWidth || !img.naturalHeight) { setError('크기를 알 수 없는 그림이에요. 다른 주소를 넣어 주세요.'); return; }
        addToQueue(img, url, cors);
      };
      img.onerror = () => {
        if (token !== loadToken) return;
        if (cors) { attempt(false); return; }
        done();
        setError('이 주소에서 사진을 가져오지 못했어요. 웹페이지 주소라면, 사진 위에서 마우스 오른쪽 → "이미지 주소 복사"로 얻은 주소를 넣어 주세요.');
      };
      img.src = url;
    };
    attempt(true);
  }

  // pizzagame.app 서버(/puzzle-img)가 그림을 대신 받아 같은 주소에서 내준다 → 줄여서 친구들에게 보낼 수 있다
  function loadViaProxy(url) {
    return new Promise((resolve, reject) => {
      if (!/^https?:$/.test(location.protocol) || !/^https?:\/\//.test(url || '')) { reject(new Error('no proxy')); return; }
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) { reject(new Error('empty')); return; }
        source = img; sourceShareable = true; // 화면에 보이는 사진 주소(sourceURL)는 그대로
        const it = queue[qi];
        if (it && it.url === url) { it.img = img; it.shareable = true; }
        resolve(img);
      };
      img.onerror = () => reject(new Error('proxy failed'));
      img.src = `/puzzle-img?url=${encodeURIComponent(url)}`;
    });
  }

  // ───────── 사진 목록 ─────────
  // 새 사진은 목록 끝에 붙는다. 처음 넣은 사진이면 바로 고른다.
  function addToQueue(img, url, shareable = true, credit = null) {
    if (queue.length >= QUEUE_MAX) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      setError(`사진은 ${QUEUE_MAX}장까지 넣을 수 있어요.`);
      return false;
    }
    queue.push({ img, url, shareable, credit });
    setError('');
    selectQueue(qi < 0 ? queue.length - 1 : qi);
    return true;
  }

  function selectQueue(i) {
    const it = queue[i];
    qi = it ? i : -1;
    source = it ? it.img : null;
    sourceURL = it ? it.url : null;
    sourceShareable = it ? it.shareable : true;
    if (it) ui.preview.src = it.url; else ui.preview.removeAttribute('src');
    ui.preview.hidden = !it;
    ui.dropEmpty.hidden = !!it;
    ui.drop.classList.toggle('has-image', !!it);
    renderQueue();
    updateGridInfo();
  }

  function removeFromQueue(i) {
    const [it] = queue.splice(i, 1);
    if (!it) return;
    if (it.url.startsWith('blob:')) URL.revokeObjectURL(it.url);
    const next = i < qi ? qi - 1 : qi;
    selectQueue(queue.length ? Math.min(next, queue.length - 1) : -1);
  }

  function renderQueue() {
    ui.queue.hidden = !queue.length;
    ui.queueList.innerHTML = '';
    queue.forEach((it, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qitem' + (i === qi ? ' on' : '');
      b.title = i === qi ? '여기부터 시작' : '이 사진부터 시작하기';
      b.innerHTML = `<img alt="" src="${esc(it.url)}"><span class="qno">${i + 1}</span><span class="qdel" role="button" aria-label="${i + 1}번 사진 빼기" title="빼기"><svg><use href="#i-x"/></svg></span>`;
      b.addEventListener('click', (e) => {
        if (e.target.closest('.qdel')) removeFromQueue(i); else selectQueue(i);
      });
      ui.queueList.appendChild(b);
    });
    if (queue.length < QUEUE_MAX) {
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'qadd'; add.title = '사진 더 넣기'; add.setAttribute('aria-label', '사진 더 넣기');
      add.innerHTML = '<svg><use href="#i-plus"/></svg>';
      add.addEventListener('click', () => ui.file.click());
      ui.queueList.appendChild(add);
    }
    const rest = queue.length - qi - 1;
    const cr = queue[qi] && queue[qi].credit;
    ui.queueNote.textContent = queue.length < 2
      ? '＋로 사진을 더 넣으면, 하나 끝날 때마다 다음 사진으로 이어져요'
      : (rest > 0 ? `${qi + 1}번부터 시작해서 ${rest}장 더 이어서 맞춰요` : `${qi + 1}번(마지막) 사진 하나만 맞춰요 · 앞 사진을 누르면 거기부터`);
    if (cr) ui.queueNote.insertAdjacentHTML('beforeend', ` · ${creditHTML(cr)}`);
  }

  // ───────── 단어로 사진 찾기 ─────────
  // 서버(/puzzle-search)가 사진 사이트에서 찾아 준다. 3장씩 보여 주고 "다른 사진"이면 다음 3장.
  const SITES = {
    pexels: { name: 'Pexels', url: 'https://www.pexels.com' },
    unsplash: { name: 'Unsplash', url: 'https://unsplash.com/?utm_source=pizzagame_photo_puzzle&utm_medium=referral' },
  };
  const find = { q: '', page: 0, more: false, list: [], at: 0, source: 'pexels', busy: false, token: 0 };
  const siteOf = (k) => SITES[k] || SITES.pexels;
  function creditHTML(c) {
    const site = siteOf(c.site);
    return `사진 <a href="${esc(c.byUrl)}" target="_blank" rel="noopener">${esc(c.by)}</a> · <a href="${esc(site.url)}" target="_blank" rel="noopener">${site.name}</a>`;
  }

  async function findStatus() {
    if (!/^https?:$/.test(location.protocol)) return;
    try {
      const r = await fetch('/puzzle-search/status');
      if (!r.ok) return;
      const j = await r.json();
      if (j && j.on) { ui.findForm.hidden = false; if (j.source) find.source = j.source; }
    } catch { /* 서버가 없으면 검색 칸을 안 보인다 */ }
  }

  async function fetchFindPage() {
    const token = find.token;
    const r = await fetch(`/puzzle-search?q=${encodeURIComponent(find.q)}&page=${find.page + 1}`);
    if (token !== find.token) return;
    if (!r.ok) throw new Error(r.status === 429 ? 'slow' : 'fail');
    const j = await r.json();
    if (token !== find.token) return;
    find.page = j.page; find.more = !!j.more; if (j.source) find.source = j.source;
    const seen = new Set(find.list.map((p) => p.id));
    find.list.push(...(j.photos || []).filter((p) => !seen.has(p.id)));
  }

  // 주사위: 퍼즐로 맞추기 좋은(색이 다양하고 무늬가 있는) 단어 중 하나를 골라 바로 찾는다
  const FIND_WORDS = [
    '바다', '노을', '벚꽃', '해바라기', '튤립', '라벤더 밭', '단풍', '눈 덮인 산', '오로라', '은하수',
    '등대', '열기구', '무지개', '폭포', '호수', '숲길', '사막', '야자수 해변', '산호초', '빙하',
    '고양이', '강아지', '여우', '판다', '펭귄', '부엉이', '앵무새', '나비', '고래', '사슴',
    '알프스', '산토리니', '베네치아', '교토', '파리 야경', '뉴욕', '제주도', '한옥', '경복궁', '성',
    '기차', '자전거', '빈티지 자동차', '범선', '풍차', '정원', '온실', '카페', '서점', '시장',
    '과일', '케이크', '마카롱', '피자', '초밥', '꽃다발', '도자기', '스테인드글라스', '모자이크', '색연필',
    '크리스마스', '불꽃놀이', '랜턴', '가을 숲', '봄 들판', '눈 오는 마을', '비 오는 거리', '골목길', '항구', '수족관',
  ];
  const recentWords = [];
  function randomWord() {
    let w = '';
    for (let i = 0; i < 20; i++) {
      w = FIND_WORDS[Math.floor(Math.random() * FIND_WORDS.length)];
      if (!recentWords.includes(w) && w !== find.q) break;
    }
    recentWords.push(w);
    if (recentWords.length > 25) recentWords.shift();
    return w;
  }

  function startFind(q) {
    q = String(q || '').trim().slice(0, 40);
    if (!q) { ui.find.focus(); return; }
    find.token++;
    Object.assign(find, { q, page: 0, more: false, list: [], at: 0, busy: false });
    showFound();
  }

  async function showFound() {
    if (find.busy || !find.q) return;
    const token = find.token;
    find.busy = true;
    ui.findGo.disabled = ui.foundMore.disabled = true;
    ui.found.hidden = false;
    ui.foundStatus.textContent = '찾는 중…';
    if (!find.list.length) renderFound([null, null, null]);
    try {
      if (find.at + 3 > find.list.length && (find.more || find.page === 0)) await fetchFindPage();
      if (find.at >= find.list.length && !find.more) find.at = 0;
      if (token !== find.token) return;
      if (!find.list.length) {
        renderFound([]);
        ui.foundStatus.textContent = `"${find.q}" 사진을 찾지 못했어요. 다른 단어로 해 보세요`;
        ui.foundMore.hidden = true;
        return;
      }
      // 끝까지 보면 처음으로 돌아가며 늘 3장(모자라면 앞에서 채운다)
      const n = find.list.length;
      find.at %= n;
      renderFound(Array.from({ length: Math.min(3, n) }, (_, i) => find.list[(find.at + i) % n]));
      find.at += 3;
      ui.foundMore.hidden = find.list.length <= 3 && !find.more;
      const site = siteOf(find.source);
      ui.foundStatus.innerHTML = `누르면 목록에 넣어요 · 사진 제공 <a href="${esc(site.url)}" target="_blank" rel="noopener">${site.name}</a>`;
    } catch (e) {
      if (token !== find.token) return;
      if (!find.list.length) renderFound([]);
      ui.foundStatus.textContent = e.message === 'slow' ? '너무 자주 찾았어요. 잠시 후 다시 해 주세요' : '사진을 찾지 못했어요. 잠시 후 다시 해 주세요';
    } finally {
      if (token === find.token) { find.busy = false; ui.findGo.disabled = ui.foundMore.disabled = false; }
    }
  }

  function renderFound(list) {
    ui.foundList.innerHTML = '';
    for (const p of list) {
      const card = document.createElement('div');
      card.className = 'fcard' + (p ? '' : ' skel');
      if (!p) { card.innerHTML = '<img alt=""><span class="fby">&nbsp;</span>'; ui.foundList.appendChild(card); continue; }
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `${p.alt || '사진'} — 목록에 넣기`);
      const added = queue.some((it) => it.credit && it.credit.id === p.id);
      if (added) card.classList.add('added');
      card.innerHTML = `<img alt="${esc(p.alt)}" src="${esc(p.thumb)}" loading="lazy"><span class="fadd">${added ? '✓ 넣음' : '＋ 넣기'}</span>` +
        `<span class="fby">📷 <a href="${esc(p.byUrl)}" target="_blank" rel="noopener">${esc(p.by)}</a></span>`;
      card.querySelector('img').onerror = (e) => { e.target.alt = ''; };
      const go = (e) => { if (e.target.closest('a')) return; addFound(p, card); };
      card.addEventListener('click', go);
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } });
      ui.foundList.appendChild(card);
    }
  }

  function addFound(p, card) {
    const have = queue.findIndex((it) => it.credit && it.credit.id === p.id);
    if (have >= 0) { selectQueue(have); return; }
    if (card.classList.contains('loading')) return;
    const badge = card.querySelector('.fadd');
    card.classList.add('loading');
    badge.textContent = '불러오는 중…';
    const img = new Image();
    img.crossOrigin = 'anonymous'; // 두 사이트 모두 허락 → 친구들에게도 보낼 수 있다
    img.decoding = 'async';
    img.onload = () => {
      card.classList.remove('loading');
      const credit = { id: p.id, by: p.by, byUrl: p.byUrl, link: p.link, site: find.source };
      if (!img.naturalWidth || !addToQueue(img, p.image, true, credit)) { badge.textContent = '＋ 넣기'; return; }
      card.classList.add('added');
      badge.textContent = '✓ 넣음';
      if (find.source === 'unsplash') fetch(`/puzzle-search/pick?id=${encodeURIComponent(p.id)}`).catch(() => {});
    };
    img.onerror = () => {
      card.classList.remove('loading');
      badge.textContent = '＋ 넣기';
      setError('이 사진을 불러오지 못했어요. 다른 사진을 골라 주세요.');
    };
    img.src = p.image;
  }

  // 지금 판 다음에 맞출 사진이 있나 (같이 하기에선 방장만 넘길 수 있다)
  function canNext() {
    if (!g || qi < 0 || qi + 1 >= queue.length) return false;
    if (net) return !!net.me && net.host === net.me.pid && !!net.first.host;
    return true;
  }

  function renderQueuePos() {
    if (!g) { ui.qpos.hidden = true; ui.btnNext.hidden = true; return; }
    let cur = 0, total = 0;
    if (net && net.round) { cur = net.round; total = net.round + (net.left || 0); }
    else if (!net && qi >= 0) { cur = qi + 1; total = queue.length; }
    ui.qpos.hidden = total < 2;
    ui.qpos.textContent = `${cur}/${total}`;
    ui.btnNext.hidden = !(g.done && canNext());
  }

  // 다음 사진으로 새 판. 같이 하기에선 방장이 판을 만들어 서버에 보내고, 서버가 모두에게 새 판을 알린다.
  let nexting = false;
  async function nextPuzzle() {
    if (nexting || !canNext()) return;
    const n = g.n;
    selectQueue(qi + 1);
    if (!net) { startGame(); return; }
    nexting = true;
    ui.btnNext.disabled = ui.btnWinNext.disabled = true;
    const done = () => { nexting = false; ui.btnNext.disabled = ui.btnWinNext.disabled = false; };
    let shrunk;
    try {
      if (!sourceShareable) await loadViaProxy(sourceURL);
      shrunk = await shrinkSource();
    } catch {
      done();
      showToast(`${qi + 1}번 사진은 친구들에게 보낼 수 없어서 건너뛰어요`);
      renderQueuePos(); updateWinNext();
      return;
    }
    if (!net || !g) { done(); return; }
    source = shrunk.img;
    clearGame();
    showScreen('game');
    ui.loading.hidden = false;
    setTimeout(() => {
      done();
      if (!net) return;
      buildGame(n, (Math.random() * 2 ** 32) >>> 0);
      const cfg = { seed: g.seed, n, rows: g.rows, cols: g.cols, pw: g.pw, ph: g.ph, TW: g.TW, TH: g.TH };
      const pos = g.groups.map((G) => [G.id, G.x, G.y]);
      net.pendingNext = true;
      net.send({ t: 'next', image: shrunk.url, cfg, pos, left: queue.length - qi - 1 });
    }, 30);
  }

  function updateWinNext() {
    const ok = canNext();
    ui.btnWinNext.hidden = !ok;
    ui.btnAgain.className = ok ? 'ghost' : 'cta'; // 다음 퍼즐이 있으면 그게 주 버튼
    if (ok) ui.btnWinNext.textContent = `다음 퍼즐 (${qi + 2}/${queue.length})`;
  }

  function makeSample() {
    loadToken++;
    const c = document.createElement('canvas');
    c.width = 1600; c.height = 1100;
    const x = c.getContext('2d');
    const sky = x.createLinearGradient(0, 0, 0, c.height);
    sky.addColorStop(0, '#1d2b64'); sky.addColorStop(0.55, '#f8786b'); sky.addColorStop(1, '#fbd786');
    x.fillStyle = sky; x.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 160; i++) {
      x.fillStyle = `rgba(255,255,255,${Math.random() * 0.8})`;
      x.beginPath(); x.arc(Math.random() * c.width, Math.random() * 450, Math.random() * 2.5, 0, 7); x.fill();
    }
    x.fillStyle = '#fff3c4'; x.beginPath(); x.arc(1150, 560, 140, 0, 7); x.fill();
    ['#6b3f69', '#4a2c5a', '#2c1d42', '#170f2b'].forEach((col, i) => {
      x.fillStyle = col; x.beginPath();
      const base = 620 + i * 120;
      x.moveTo(0, c.height);
      for (let px = 0; px <= c.width; px += 80) x.lineTo(px, base - Math.random() * (220 - i * 30));
      x.lineTo(c.width, c.height); x.fill();
    });
    for (let i = 0; i < 60; i++) {
      const tx = Math.random() * c.width, ty = 960 + Math.random() * 140, s = 30 + Math.random() * 50;
      x.fillStyle = `hsl(${150 + Math.random() * 40},45%,${12 + Math.random() * 15}%)`;
      x.beginPath(); x.moveTo(tx, ty - s * 2); x.lineTo(tx - s * 0.6, ty); x.lineTo(tx + s * 0.6, ty); x.fill();
    }
    x.font = 'bold 120px sans-serif'; x.textAlign = 'center';
    x.fillStyle = 'rgba(255,255,255,0.85)'; x.fillText('PHOTO PUZZLE', 800, 260);
    addToQueue(c, c.toDataURL('image/jpeg', 0.9));
  }

  // ───────── 게임 만들기 ─────────
  function showScreen(name) {
    for (const [k, el] of Object.entries(ui.screens)) el.classList.toggle('active', k === name);
    // 같이 하기에서 받은 사진 등으로 source가 바뀌었을 수 있다 → 목록에서 고른 사진으로 되돌린다
    if (name === 'start') selectQueue(queue.length ? Math.max(0, Math.min(qi, queue.length - 1)) : -1);
  }

  function startGame() {
    const n = readCount();
    if (!source || n == null) return;
    endGame();
    showScreen('game');
    ui.loading.hidden = false;
    // 로딩 문구가 먼저 그려지도록 한 박자 쉬고 생성
    setTimeout(() => buildGame(n, (Math.random() * 2 ** 32) >>> 0), 30);
  }

  // preset: 여럿이 하기에서 방장이 정한 판(행·열·조각 크기·테이블 크기)을 그대로 쓴다
  function buildGame(n, seed, preset) {
    const rand = mulberry32(seed);
    const aspect = sourceAspect();
    const grid0 = preset ? { rows: preset.rows, cols: preset.cols } : chooseGrid(n, aspect);
    const { rows, cols } = grid0;
    const total = rows * cols;
    const pieceAspect = (aspect * rows) / cols;
    const ph = preset ? preset.ph : PIECE / Math.sqrt(pieceAspect);
    const pw = preset ? preset.pw : PIECE * Math.sqrt(pieceAspect);
    const W = cols * pw, H = rows * ph;
    const S = Math.min(pw, ph);
    const pad = Math.ceil(S * Jigsaw.MAX_REACH) + 6; // 탭 + 그림자가 잘리지 않을 여백
    const cw = pw + 2 * pad, chh = ph + 2 * pad;
    const R = Math.min(2, Math.max(0.6, Math.sqrt(PIXEL_BUDGET / (total * cw * chh))));

    // 테이블: 완성 그림보다 훨씬 넓게, 화면 비율과 비슷하게
    const st = ui.stage.getBoundingClientRect();
    const sa = Math.min(2.2, Math.max(0.6, st.width / Math.max(1, st.height)));
    let TW = Math.sqrt(W * H * TABLE_RATIO * sa);
    let TH = TW / sa;
    TW = Math.max(TW, W * TABLE_MIN); TH = Math.max(TH, H * TABLE_MIN);
    if (preset) { TW = preset.TW; TH = preset.TH; }

    const src = document.createElement('canvas');
    src.width = Math.round(W * R); src.height = Math.round(H * R);
    const sctx = src.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source, 0, 0, src.width, src.height);

    Object.assign(ui.table.style, { width: TW + 'px', height: TH + 'px' });
    ui.world.style.width = TW + 'px';
    ui.world.style.height = TH + 'px';
    // 원본 그림(상자 그림): 테이블 한가운데, 완성 크기 그대로
    ui.refCanvas.width = src.width; ui.refCanvas.height = src.height;
    ui.refCanvas.getContext('2d').drawImage(src, 0, 0);
    Object.assign(ui.ref.style, { width: W + 'px', height: H + 'px', transform: `translate(${(TW - W) / 2}px, ${(TH - H) / 2}px)` });
    ui.refImg.src = sourceURL;

    const tabs = Jigsaw.makeTabs(rows, cols, rand);
    const grid = new Array(rows * cols);
    const groups = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const path = Jigsaw.piecePath(r, c, rows, cols, tabs, pw, ph, S, pad);
        const edges = Jigsaw.pieceEdges(r, c, rows, cols, tabs, pw, ph, S, pad);
        const edge = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
        const p = { r, c, path, edges, group: null, edge };
        grid[r * cols + c] = p;
        // 처음엔 조각 하나 = 그룹 하나. 그룹 좌표 = 완성 그림의 왼쪽 위가 놓일 자리
        // 덩어리 번호 = 처음 조각의 번호. 합쳐지면 조각이 많은 쪽 번호가 남는다(서버도 같은 규칙)
        const G = { id: r * cols + c, x: 0, y: 0, el: document.createElement('div'), pieces: [p], minR: r, maxR: r, minC: c, maxC: c };
        G.el.className = 'group';
        p.group = G;
        groups.push(G);
        G.hidden = false;
      }
    }
    // 1단계: 테두리 조각만 꺼낸다. 안쪽 조각은 테두리가 완성되면 나온다.
    const edgeCount = groups.filter((G) => G.pieces[0].edge).length;
    const edgeFirst = edgeCount < groups.length;
    const visible = edgeFirst ? groups.filter((G) => G.pieces[0].edge) : groups.slice();
    const reserve = edgeFirst ? groups.filter((G) => !G.pieces[0].edge) : [];
    reserve.forEach((G) => { G.hidden = true; });
    shuffle(visible, rand);
    shuffle(reserve, rand);
    const frag = document.createDocumentFragment();
    visible.forEach((G) => frag.appendChild(G.el));
    ui.world.appendChild(frag);

    g = {
      seed, rows, cols, total, pw, ph, W, H, S, pad, R, TW, TH, src, grid, groups: visible, reserve, rand,
      phase: edgeFirst ? 'edge' : 'all', edgeCount,
      cam: { s: 1, x: 0, y: 0 }, fitS: 0, maxS: 1.6, lastSt: null,
      moves: 0, start: performance.now(), elapsed: 0, timerId: 0, done: false,
      drag: null, pointers: new Map(), mode: null, pan: null, pinch: null, animTimer: 0,
      byId: new Map(groups.map((G) => [G.id, G])), n,
    };
    groups.forEach(renderGroup);
    // 가운데는 비워 두고(테두리를 맞출 자리) 그 바깥에 테두리 조각을 뿌린다
    scatter(visible, false, [centerRect()]);
    fitAll();
    refState.pinned = false; refState.peek = false; renderRef();
    ui.world.classList.remove('done');
    ui.loading.hidden = true;
    ui.hint.textContent = (edgeFirst ? '테두리부터! ' : '') + '맞는 짝끼리 갖다 대면 딸깍 · 휠/두 손가락 = 확대';
    if (edgeFirst) showToast(`1단계: 테두리 조각 ${edgeCount}개부터 맞춰 보세요`);
    let seen = false;
    try { seen = localStorage.getItem('photo-puzzle-help-seen') === '1'; } catch { /* 무시 */ }
    if (!seen) openHelp();
    updateHud();
    g.timerId = setInterval(updateHud, 250);
    renderQueuePos();
  }

  function endGame() {
    netLeave();
    clearGame();
  }

  // 판만 치운다(같이 하기 연결은 그대로 — 다음 퍼즐로 넘어갈 때)
  function clearGame() {
    if (g) { clearInterval(g.timerId); clearTimeout(g.animTimer); }
    ui.world.querySelectorAll('.group').forEach((el) => el.remove());
    ui.win.hidden = true;
    stopConfetti();
    g = null;
    refState.pinned = false; refState.peek = false; renderRef();
    renderQueuePos();
  }

  // 덩어리 하나를 캔버스 한 장으로 그린다: 그림자 → 그림 → 바깥 변에만 림·베벨 → 안쪽 이음선 → 바깥 윤곽선
  // (조각마다 따로 그리면 그림자·베벨이 옆 조각 위에 겹쳐 붙은 자리가 지저분해진다)
  function renderGroup(G) {
    const { pw, ph, pad, R, cols, grid } = g;
    const bx = G.minC * pw - pad, by = G.minR * ph - pad;
    const w = (G.maxC - G.minC + 1) * pw + 2 * pad, h = (G.maxR - G.minR + 1) * ph + 2 * pad;
    let cv = G.cv;
    if (!cv) { cv = G.cv = document.createElement('canvas'); cv.className = 'piece'; G.el.appendChild(cv); }
    const pxW = Math.ceil(w * R), pxH = Math.ceil(h * R);
    if (cv.width !== pxW || cv.height !== pxH) { cv.width = pxW; cv.height = pxH; }
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    cv.style.transform = `translate(${bx}px, ${by}px)`;
    const ctx = cv.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.setTransform(R, 0, 0, R, 0, 0);

    const body = new Path2D(), outer = new Path2D(), seams = new Path2D();
    const inG = (r, c) => r >= 0 && c >= 0 && r < g.rows && c < cols && grid[r * cols + c].group === G;
    for (const p of G.pieces) {
      const m = new DOMMatrix([1, 0, 0, 1, p.c * pw - pad - bx, p.r * ph - pad - by]);
      body.addPath(p.path, m);
      // 위·오른쪽·아래·왼쪽 이웃이 같은 덩어리면 안쪽 이음선(한 번만: 위·왼쪽 쪽에서), 아니면 바깥 변
      const nb = [[p.r - 1, p.c], [p.r, p.c + 1], [p.r + 1, p.c], [p.r, p.c - 1]];
      for (let k = 0; k < 4; k++) {
        if (inG(nb[k][0], nb[k][1])) { if (k === 0 || k === 3) seams.addPath(p.edges[k], m); }
        else outer.addPath(p.edges[k], m);
      }
    }

    // 그림자(캔버스 그림자는 변환 배율을 무시하므로 R을 곱한다)
    ctx.save();
    ctx.fillStyle = '#2a2f2c';
    ctx.shadowColor = 'rgba(12,15,22,0.42)'; ctx.shadowBlur = 4 * R; ctx.shadowOffsetX = 1.5 * R; ctx.shadowOffsetY = 2.5 * R;
    ctx.fill(body);
    ctx.shadowColor = 'rgba(10,12,18,0.32)'; ctx.shadowBlur = 1.5 * R; ctx.shadowOffsetX = 0.5 * R; ctx.shadowOffsetY = 1 * R;
    ctx.fill(body);
    ctx.restore();
    // 그림과 안쪽 테두리
    ctx.save();
    ctx.clip(body);
    ctx.drawImage(g.src, -bx, -by, g.W, g.H);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // 붙은 자리: 실제 퍼즐처럼 가느다란 칼금만 살짝
    ctx.lineWidth = 0.9; ctx.strokeStyle = 'rgba(12,15,22,0.22)'; ctx.stroke(seams);
    ctx.translate(0.6, 0.6); ctx.lineWidth = 0.6; ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.stroke(seams);
    ctx.setTransform(R, 0, 0, R, 0, 0);
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.stroke(outer); // 어두운 조각용 안쪽 림
    ctx.lineWidth = 1.8;
    ctx.translate(1.1, 1.1); ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.stroke(outer);
    ctx.translate(-2.2, -2.2); ctx.strokeStyle = 'rgba(10,12,18,0.45)'; ctx.stroke(outer);
    ctx.restore();
    // 밝은 조각용 바깥 윤곽선
    ctx.lineWidth = 1; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.strokeStyle = 'rgba(15,18,26,0.55)'; ctx.stroke(outer);
  }

  // 한 번에 여러 덩어리가 붙어도 화면에 그리기 전에 한 번만 다시 그린다
  const dirty = new Set();
  let dirtyRaf = 0;
  function markDirty(G) {
    dirty.add(G);
    if (!dirtyRaf) dirtyRaf = requestAnimationFrame(flushDirty);
  }
  function flushDirty() {
    dirtyRaf = 0;
    if (g) for (const G of dirty) if (g.byId.get(G.id) === G) renderGroup(G);
    dirty.clear();
  }
  function dropCanvas(G) {
    if (G.cv) { G.cv.width = G.cv.height = 0; G.cv.remove(); G.cv = null; }
  }

  // 테이블 질감 타일(1024px, 이음새 없음): 밝은 그레이지(#e5e0d6) 가죽 — 얼룩 + 오돌토돌한 결 + 잔주름 + 잔 노이즈
  function leatherTile() {
    const N = 1024, c = document.createElement('canvas');
    c.width = c.height = N;
    const x = c.getContext('2d');
    const wrap = (px, py, r, fn) => { // 가장자리에 걸치면 반대편에도 그려서 타일 이음새를 없앤다
      for (const ox of [-N, 0, N]) for (const oy of [-N, 0, N]) {
        if (px + ox + r < 0 || px + ox - r > N || py + oy + r < 0 || py + oy - r > N) continue;
        fn(px + ox, py + oy);
      }
    };
    x.fillStyle = '#e5e0d6';
    x.fillRect(0, 0, N, N);
    // 1) 큰 얼룩
    for (let k = 0; k < 500; k++) {
      const px = Math.random() * N, py = Math.random() * N, r = 30 + Math.random() * 110;
      const light = Math.random() < 0.5;
      const a = 0.012 + Math.random() * 0.022;
      wrap(px, py, r, (X, Y) => {
        const gr = x.createRadialGradient(X, Y, 0, X, Y, r);
        gr.addColorStop(0, light ? `rgba(255,255,255,${a})` : `rgba(95,80,60,${a * 0.55})`);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        x.fillStyle = gr; x.beginPath(); x.arc(X, Y, r, 0, Math.PI * 2); x.fill();
      });
    }
    // 2) 가죽 결: 작은 돌기마다 위 밝게·아래 어둡게
    for (let k = 0; k < 9000; k++) {
      const px = Math.random() * N, py = Math.random() * N, r = 1.2 + Math.random() * 2.2;
      wrap(px, py, r + 1, (X, Y) => {
        x.fillStyle = 'rgba(75,62,45,0.06)'; x.beginPath(); x.arc(X + 0.6, Y + 0.7, r, 0, Math.PI * 2); x.fill();
        x.fillStyle = 'rgba(255,255,255,0.045)'; x.beginPath(); x.arc(X - 0.4, Y - 0.5, r * 0.85, 0, Math.PI * 2); x.fill();
      });
    }
    // 3) 잔주름
    x.lineCap = 'round';
    for (let k = 0; k < 220; k++) {
      const px = Math.random() * N, py = Math.random() * N, len = 30 + Math.random() * 110;
      let a = Math.random() * Math.PI * 2;
      const pts = [[0, 0]];
      for (let i = 1; i <= 6; i++) { a += (Math.random() - 0.5) * 0.9; const [lx, ly] = pts[i - 1]; pts.push([lx + Math.cos(a) * len / 6, ly + Math.sin(a) * len / 6]); }
      wrap(px, py, len, (X, Y) => {
        x.beginPath(); x.moveTo(X, Y);
        pts.forEach(([lx, ly]) => x.lineTo(X + lx, Y + ly));
        x.lineWidth = 1.2; x.strokeStyle = 'rgba(85,70,50,0.08)'; x.stroke();
        x.translate(-0.8, -0.8); x.lineWidth = 0.8; x.strokeStyle = 'rgba(255,255,255,0.06)'; x.stroke(); x.translate(0.8, 0.8);
      });
    }
    // 4) 잔 노이즈
    const img = x.getImageData(0, 0, N, N);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 10;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  // ───────── 배치 ─────────
  function placeGroup(G) {
    G.el.style.transform = `translate(${G.x}px, ${G.y}px)`;
  }

  // 내려놓은 그룹은 테이블 안에 완전히 들어오게.
  // 들고 있는 동안(loose)은 조각 한 칸만 테이블에 걸쳐 있으면 된다 — 가장자리에 놓인 덩어리
  // 바깥쪽에도 다른 덩어리를 붙일 수 있도록. 붙은 뒤엔 다시 안으로 밀어 넣는다.
  function clampGroup(G, loose = false) {
    const { pw, ph, TW, TH } = g;
    if (loose) {
      // 두 조건 중 하나만 만족하면 된다:
      //  ① 테이블 밖으로 조각 1.2칸까지 나가 있음 (가장자리 덩어리 바깥쪽에 낱개 조각 붙이기)
      //  ② 덩어리가 테이블에 한 칸 이상 걸쳐 있음 (큰 덩어리를 가장자리 덩어리에 붙이기)
      const mx = pw * 1.2, my = ph * 1.2;
      const x0 = Math.min(-mx - G.minC * pw, pw - (G.maxC + 1) * pw);
      const x1 = Math.max(TW + mx - (G.maxC + 1) * pw, TW - pw - G.minC * pw);
      const y0 = Math.min(-my - G.minR * ph, ph - (G.maxR + 1) * ph);
      const y1 = Math.max(TH + my - (G.maxR + 1) * ph, TH - ph - G.minR * ph);
      G.x = Math.min(x1, Math.max(x0, G.x));
      G.y = Math.min(y1, Math.max(y0, G.y));
      return;
    }
    G.x = Math.min(TW - (G.maxC + 1) * pw, Math.max(-G.minC * pw, G.x));
    G.y = Math.min(TH - (G.maxR + 1) * ph, Math.max(-G.minR * ph, G.y));
  }

  function shuffle(arr, rand) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // 테두리를 맞출 가운데 빈 자리
  function centerRect() {
    const w = g.W * 1.25, h = g.H * 1.25;
    return { x: (g.TW - w) / 2, y: (g.TH - h) / 2, w, h };
  }

  // 그룹이 차지한 영역(+여유)
  function groupRect(G, m = g.pad * 2) {
    return {
      x: G.x + G.minC * g.pw - m, y: G.y + G.minR * g.ph - m,
      w: (G.maxC - G.minC + 1) * g.pw + 2 * m, h: (G.maxR - G.minR + 1) * g.ph + 2 * m,
    };
  }

  // 지금 맞추는 중인 덩어리들과 (테두리 단계면) 가운데 자리
  function busyRects() {
    const rects = g.groups.filter((G) => G.pieces.length > 1).map((G) => groupRect(G));
    if (g.phase === 'edge') rects.push(centerRect());
    return rects;
  }

  // 낱개 조각들을 테이블 가장자리부터 줄 맞춰 늘어놓는다(바깥 줄부터 채우고 안쪽으로).
  // 가운데는 비워서 맞출 공간을 남긴다. 어떤 조각이 어느 자리에 갈지는 무작위.
  const SLOT_GAP = 1.55; // 칸 크기 = 조각 크기 × 이 값 (조각끼리 가깝지만 겹치지 않게)
  function scatter(list, animate, avoid = []) {
    const { TW, TH, pw, ph, pad, rand } = g;
    const n = list.length;
    if (!n) return;
    const ix = pad, iy = pad, iw = TW - 2 * pad, ih = TH - 2 * pad;
    const cx = Math.max(1, Math.floor(iw / (pw * SLOT_GAP)));
    const cy = Math.max(1, Math.floor(ih / (ph * SLOT_GAP)));
    const sx = iw / cx, sy = ih / cy;
    const blocked = (x, y, w, h) => avoid.some((a) => x < a.x + a.w && x + w > a.x && y < a.y + a.h && y + h > a.y);
    const slots = [];
    for (let i = 0; i < cx; i++) {
      for (let j = 0; j < cy; j++) {
        const x = ix + i * sx, y = iy + j * sy;
        if (blocked(x, y, sx, sy)) continue;
        const depth = Math.min(i, cx - 1 - i, j, cy - 1 - j); // 0 = 맨 바깥 줄
        slots.push({ x, y, depth, tie: rand() });
      }
    }
    slots.sort((a, b) => a.depth - b.depth || a.tie - b.tie);
    const use = shuffle(slots.slice(0, n), rand);
    list.forEach((G, k) => {
      const p = G.pieces[0];
      let px, py;
      if (use.length) {
        const sl = use[k % use.length];
        const extra = k >= use.length ? 0.35 : 0; // 자리가 모자라면 살짝 비켜 겹쳐 놓기
        px = sl.x + (sx - pw) / 2 + (rand() - 0.5) * pw * 0.12 + extra * pw;
        py = sl.y + (sy - ph) / 2 + (rand() - 0.5) * ph * 0.12 + extra * ph;
      } else {
        px = rand() * (TW - pw); py = rand() * (TH - ph);
      }
      G.x = px - p.c * pw;
      G.y = py - p.r * ph;
      clampGroup(G);
    });
    if (animate) {
      ui.world.classList.add('anim');
      clearTimeout(g.animTimer);
      g.animTimer = setTimeout(() => ui.world.classList.remove('anim'), 450);
    }
    list.forEach(placeGroup);
  }

  // 2단계: 테두리가 한 덩어리로 완성되면 안쪽 조각을 빈 곳에 꺼내 놓는다
  function releaseInterior(frame, early = false) {
    layoutInterior(frame);
    showInterior(frame, early);
  }
  // 안쪽 조각 자리 계산(테두리 덩어리와 맞추는 중인 덩어리는 피해서)
  function layoutInterior(frame) {
    scatter(g.reserve, false, [groupRect(frame, g.pad * 3), ...g.groups.filter((G) => G !== frame).map((G) => groupRect(G))]);
  }
  // 계산해 둔 자리에 안쪽 조각을 꺼내 놓는다
  function showInterior(frame, early = false) {
    const list = g.reserve;
    g.reserve = [];
    g.phase = 'all';
    list.forEach((G) => { G.hidden = false; G.el.classList.add('appear'); placeGroup(G); });
    const frag = document.createDocumentFragment();
    list.forEach((G) => frag.appendChild(G.el));
    ui.world.insertBefore(frag, frame.el); // 테두리 덩어리보다 아래에
    g.groups.splice(g.groups.indexOf(frame), 0, ...list);
    setTimeout(() => list.forEach((G) => G.el.classList.remove('appear')), 700);
    playChime();
    ui.hint.textContent = (early ? '모든 조각이 나왔어요' : '안쪽 조각을 맞춰 완성하세요') + ' · 휠/두 손가락 = 확대';
    showToast(early ? `나머지 조각 ${list.length}개를 모두 꺼냈어요` : `테두리 완성! 나머지 조각 ${list.length}개가 나왔어요`);
    updateHud();
    if (!g.drag) fitAll();
  }

  let toastTimer = 0;
  function showToast(msg) {
    ui.toast.textContent = msg;
    ui.toast.hidden = false;
    ui.toast.classList.remove('show'); void ui.toast.offsetWidth; ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 3500);
  }

  // ───────── 카메라(확대·이동) ─────────
  function applyCam() {
    const { cam } = g;
    ui.world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.s})`;
    // 다른 사람 커서 층도 같이 움직이고, 커서 자체는 확대와 상관없이 같은 크기
    ui.cursors.style.transform = ui.world.style.transform;
    ui.cursors.style.setProperty('--inv', String(1 / cam.s));
  }

  // 퍼즐판(테이블)은 늘 화면 가운데에 꽉 차게 놓는다(피자님 결정). 버튼은 없고
  // 휠·두 손가락으로 확대만 된다. 끝까지 축소하면 다시 정확히 가운데. 판 밖으로는 못 나간다.
  // 다 맞춘 뒤에는 완성된 그림을 가운데에 크게.
  const camMargin = (st) => (st.width < 560 ? 10 : 48); // 위아래·좌우 같은 여백 → 정확히 가운데

  function fitScale(st) {
    const m = camMargin(st);
    return Math.min(Math.max(50, st.width - m * 2) / g.TW, Math.max(50, st.height - m * 2) / g.TH);
  }

  function fitAll() {
    const st = ui.stage.getBoundingClientRect();
    g.lastSt = st;
    g.fitS = fitScale(st);
    g.maxS = Math.max(g.fitS, 1.6); // 조각 한 칸이 화면에서 약 130px까지
    const G = g.done && g.groups[0];
    const [x, y, w, h, k] = G ? [G.x, G.y, g.W, g.H, 0.85] : [0, 0, g.TW, g.TH, 1];
    const m = camMargin(st);
    const s = G ? Math.min((st.width - m * 2) / w, (st.height - m * 2) / h) * k : g.fitS;
    g.cam.s = s;
    g.cam.x = (st.width - w * s) / 2 - x * s;
    g.cam.y = (st.height - h * s) / 2 - y * s;
    applyCam();
  }

  // 판이 화면보다 작은 쪽은 가운데, 큰 쪽은 판 가장자리 밖이 안 보이게 붙잡는다
  function clampCam(st = ui.stage.getBoundingClientRect()) {
    const { cam } = g;
    const m = camMargin(st);
    const axis = (pos, view, size) => {
      const len = size * cam.s;
      if (len <= view - m * 2 + 0.5) return (view - len) / 2;
      return Math.min(m, Math.max(view - m - len, pos));
    };
    cam.x = axis(cam.x, st.width, g.TW);
    cam.y = axis(cam.y, st.height, g.TH);
  }

  function zoomAt(sx, sy, factor) {
    if (!g || g.done) return;
    const { cam } = g;
    const wx = (sx - cam.x) / cam.s, wy = (sy - cam.y) / cam.s;
    cam.s = Math.min(g.maxS, Math.max(g.fitS, cam.s * factor));
    if (cam.s <= g.fitS * 1.001) { fitAll(); return; } // 끝까지 축소 = 가운데
    cam.x = sx - wx * cam.s;
    cam.y = sy - wy * cam.s;
    clampCam();
    applyCam();
  }

  // 창 크기가 바뀌면: 축소 상태면 다시 가운데, 확대 중이면 보던 곳을 가운데에 두고 같은 배율 유지
  function onStageResize() {
    if (!g) return;
    const st = ui.stage.getBoundingClientRect();
    const ratio = g.fitS ? g.cam.s / g.fitS : 1;
    if (g.done || ratio <= 1.001 || !g.lastSt) { fitAll(); return; }
    const cx = (g.lastSt.width / 2 - g.cam.x) / g.cam.s, cy = (g.lastSt.height / 2 - g.cam.y) / g.cam.s;
    g.fitS = fitScale(st);
    g.maxS = Math.max(g.fitS, 1.6);
    g.cam.s = Math.min(g.maxS, g.fitS * ratio);
    g.cam.x = st.width / 2 - cx * g.cam.s;
    g.cam.y = st.height / 2 - cy * g.cam.s;
    g.lastSt = st;
    clampCam(st);
    applyCam();
  }

  function stagePoint(e) {
    const st = ui.stage.getBoundingClientRect();
    return { x: e.clientX - st.left, y: e.clientY - st.top };
  }

  function toWorld(sp) {
    return { x: (sp.x - g.cam.x) / g.cam.s, y: (sp.y - g.cam.y) / g.cam.s };
  }

  // ───────── 조각 집기 ─────────
  function pieceAt(r, c) {
    if (r < 0 || c < 0 || r >= g.rows || c >= g.cols) return null;
    return g.grid[r * g.cols + c];
  }

  function groupAt(pt) {
    const { pw, ph, pad } = g;
    for (let i = g.groups.length - 1; i >= 0; i--) {
      const G = g.groups[i];
      if (net && heldByOther(G.id)) continue; // 남이 들고 있는 덩어리는 못 집는다
      const lx = pt.x - G.x, ly = pt.y - G.y;
      if (lx < G.minC * pw - pad || lx > (G.maxC + 1) * pw + pad || ly < G.minR * ph - pad || ly > (G.maxR + 1) * ph + pad) continue;
      const c0 = Math.floor(lx / pw), r0 = Math.floor(ly / ph);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const p = pieceAt(r0 + dr, c0 + dc);
          if (!p || p.group !== G) continue;
          if (hitCtx.isPointInPath(p.path, lx - (p.c * pw - pad), ly - (p.r * ph - pad))) return G;
        }
      }
    }
    return null;
  }

  function bringToTop(G) {
    const i = g.groups.indexOf(G);
    if (i !== g.groups.length - 1) {
      g.groups.splice(i, 1);
      g.groups.push(G);
    }
    ui.world.appendChild(G.el);
  }

  // ───────── 결합 ─────────
  // 맞닿아야 할 이웃 조각이 다른 그룹에 있고, 두 그룹의 기준점이 거의 같으면 합친다.
  function snapTolerance() {
    return Math.min(g.S * 0.45, Math.max(g.S * 0.22, 14 / g.cam.s));
  }

  function tryMerge(G) {
    const tol = snapTolerance();
    let merged = 0;
    let again = true;
    while (again) {
      again = false;
      outer: for (const p of G.pieces) {
        for (const [dr, dc] of DIRS) {
          const nb = pieceAt(p.r + dr, p.c + dc);
          if (!nb || nb.group === G || nb.group.hidden) continue;
          const H = nb.group;
          if (Math.hypot(G.x - H.x, G.y - H.y) < tol) {
            G = mergeInto(H, G);
            merged++;
            again = true;
            break outer;
          }
        }
      }
    }
    return { G, merged };
  }

  // moving 그룹을 base 위치에 딱 맞춰 붙인다. 조각이 더 많은 쪽 DOM을 남긴다.
  function mergeInto(base, moving) {
    const [keep, gone] = base.pieces.length >= moving.pieces.length ? [base, moving] : [moving, base];
    return joinGroups(keep, gone, base.x, base.y);
  }

  // gone의 조각을 keep으로 옮기고, keep을 (x, y)에 둔다. 여럿이 하기에서는 서버가 정한 대로 부른다.
  function joinGroups(keep, gone, x, y) {
    keep.x = x; keep.y = y;
    if (g.drag && g.drag.G === gone) { gone.el.classList.remove('lifted'); g.drag = null; g.mode = null; }
    for (const p of gone.pieces) {
      p.group = keep;
      keep.pieces.push(p);
    }
    keep.minR = Math.min(keep.minR, gone.minR); keep.maxR = Math.max(keep.maxR, gone.maxR);
    keep.minC = Math.min(keep.minC, gone.minC); keep.maxC = Math.max(keep.maxC, gone.maxC);
    const gi = g.groups.indexOf(gone);
    if (gi >= 0) g.groups.splice(gi, 1);
    g.byId.delete(gone.id);
    gone.el.remove();
    dropCanvas(gone);
    markDirty(keep);
    placeGroup(keep);
    bringToTop(keep);
    return keep;
  }

  // ───────── 입력 ─────────
  function onDown(e) {
    if (!g) return;
    // 테이블 위에 떠 있는 버튼(확대/축소 등)은 버튼 자신이 처리하게 둔다.
    // 여기서 포인터를 잡아 버리면 click이 버튼까지 가지 않는다.
    if (e.target.closest('button')) return;
    const sp = stagePoint(e);
    g.pointers.set(e.pointerId, sp);
    try { ui.stage.setPointerCapture(e.pointerId); } catch { /* 합성 이벤트 등 */ }

    if (g.pointers.size === 2) {
      // 두 손가락 → 확대/축소. 들고 있던 조각은 그 자리에 내려놓는다
      if (g.drag) dropDrag(false);
      const [a, b] = [...g.pointers.values()];
      g.mode = 'pinch';
      g.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      return;
    }
    if (g.pointers.size > 2) return;

    const leftOrTouch = e.pointerType !== 'mouse' || e.button === 0;
    const G = !g.done && leftOrTouch ? groupAt(toWorld(sp)) : null;
    if (G) {
      e.preventDefault();
      bringToTop(G);
      G.el.classList.add('lifted');
      const w = toWorld(sp);
      g.drag = { G, id: e.pointerId, dx: w.x - G.x, dy: w.y - G.y, sx: G.x, sy: G.y };
      if (net) net.send({ t: 'grab', gid: G.id });
      g.mode = 'drag';
    } else {
      // 빈 곳 끌기: 확대했을 때만 화면 이동(축소 상태는 늘 가운데 고정).
      // 다 맞춘 뒤 탭하면 완성 창을 다시 띄우려고 위치는 늘 기억
      g.mode = 'pan';
      g.pan = { id: e.pointerId, sx: sp.x, sy: sp.y, cx: g.cam.x, cy: g.cam.y };
    }
  }

  const zoomedIn = () => g.fitS && g.cam.s > g.fitS * 1.001 && !g.done;

  function onMove(e) {
    if (!g || !g.pointers.has(e.pointerId)) return;
    const sp = stagePoint(e);
    g.pointers.set(e.pointerId, sp);
    if (g.mode === 'drag' && g.drag && e.pointerId === g.drag.id) {
      const w = toWorld(sp);
      const { G } = g.drag;
      G.x = w.x - g.drag.dx;
      G.y = w.y - g.drag.dy;
      clampGroup(G, true);
      placeGroup(G);
      if (net) netMove(G);
    } else if (g.mode === 'pan' && g.pan && e.pointerId === g.pan.id) {
      if (!zoomedIn()) return;
      g.cam.x = g.pan.cx + (sp.x - g.pan.sx);
      g.cam.y = g.pan.cy + (sp.y - g.pan.sy);
      clampCam();
      applyCam();
      ui.stage.classList.add('panning');
    } else if (g.mode === 'pinch' && g.pointers.size >= 2) {
      const [a, b] = [...g.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      g.cam.x += mx - g.pinch.mx;
      g.cam.y += my - g.pinch.my;
      zoomAt(mx, my, d / g.pinch.d);
      g.pinch = { d, mx, my };
    }
  }

  function onUp(e, cancelled = false) {
    if (!g || !g.pointers.has(e.pointerId)) return;
    g.pointers.delete(e.pointerId);
    if (g.mode === 'drag' && g.drag && e.pointerId === g.drag.id) {
      dropDrag(!cancelled);
      g.mode = null;
    } else if (g.mode === 'pan' && g.pan && e.pointerId === g.pan.id) {
      const moved = Math.hypot(e.clientX - ui.stage.getBoundingClientRect().left - g.pan.sx, e.clientY - ui.stage.getBoundingClientRect().top - g.pan.sy);
      if (g.done && moved < 6) ui.win.hidden = false; // 감상 중 탭 → 완성 창 다시
      g.mode = null; g.pan = null;
    } else if (g.mode === 'pinch' && g.pointers.size < 2) {
      g.mode = null; g.pinch = null;
      // 남은 손가락 하나로 이어서 화면 이동
      const rest = [...g.pointers.entries()][0];
      if (rest) { g.mode = 'pan'; g.pan = { id: rest[0], sx: rest[1].x, sy: rest[1].y, cx: g.cam.x, cy: g.cam.y }; }
    }
    if (g.mode !== 'pan') ui.stage.classList.remove('panning');
  }

  function dropDrag(allowMerge) {
    const { G } = g.drag;
    g.drag = null;
    G.el.classList.remove('lifted');
    if (net) { netDrop(G); updateHud(); return; }
    g.moves++;
    if (!allowMerge) { clampGroup(G); placeGroup(G); }
    if (allowMerge) {
      // 원본 그림을 펼쳐 둔 상태면, 그림 속 제자리 근처에 놓은 조각은 그 자리에 딱 맞춰 앉힌다
      let onRef = false;
      if (refState.pinned) {
        const rx = (g.TW - g.W) / 2, ry = (g.TH - g.H) / 2;
        if (Math.hypot(G.x - rx, G.y - ry) < snapTolerance() && (G.x !== rx || G.y !== ry)) {
          G.x = rx; G.y = ry; placeGroup(G); onRef = true;
        }
      }
      const res = tryMerge(G);
      if (!res.merged) { clampGroup(G); placeGroup(G); }
      if (onRef && !res.merged) {
        playClick();
        G.el.classList.remove('snap'); void G.el.offsetWidth; G.el.classList.add('snap');
      }
      if (res.merged) {
        const bx = res.G.x, by = res.G.y;
        clampGroup(res.G);
        if (bx !== res.G.x || by !== res.G.y) { // 테이블 밖으로 삐져나왔으면 부드럽게 밀어 넣기
          res.G.el.style.transition = 'transform .25s ease';
          placeGroup(res.G);
          setTimeout(() => { res.G.el.style.transition = ''; }, 260);
        }
        playClick();
        res.G.el.classList.remove('snap'); void res.G.el.offsetWidth; res.G.el.classList.add('snap');
        if (navigator.vibrate) navigator.vibrate(12);
        if (g.phase === 'edge' && res.G.pieces.length === g.edgeCount) releaseInterior(res.G);
        else if (g.phase === 'all' && g.groups.length === 1) win();
      }
    }
    updateHud();
  }

  function cancelAll() {
    if (!g) return;
    if (g.drag) dropDrag(false);
    g.pointers.clear();
    g.mode = null; g.pan = null; g.pinch = null;
    ui.stage.classList.remove('panning');
  }

  // ───────── 소리: 짧은 "딸깍" ─────────
  let audio = null;
  let muted = false;
  try { muted = localStorage.getItem('photo-puzzle-muted') === '1'; } catch { /* 무시 */ }
  function renderSound() {
    ui.btnSound.querySelector('use').setAttribute('href', muted ? '#i-mute' : '#i-sound');
    ui.btnSound.title = muted ? '소리 켜기' : '음소거';
    ui.btnSound.setAttribute('aria-label', ui.btnSound.title);
    ui.btnSound.setAttribute('aria-pressed', String(muted));
  }
  function getAudio() {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }
  // 테두리 완성: 밝은 두 음
  function playChime() {
    if (muted) return;
    try {
      const ac = getAudio(), t = ac.currentTime;
      [880, 1318.5].forEach((f, i) => {
        const o = ac.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        const gn = ac.createGain();
        gn.gain.setValueAtTime(0.0001, t + i * 0.12);
        gn.gain.exponentialRampToValueAtTime(0.2, t + i * 0.12 + 0.01);
        gn.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.5);
        o.connect(gn).connect(ac.destination);
        o.start(t + i * 0.12); o.stop(t + i * 0.12 + 0.55);
      });
    } catch { /* 소리 없이 진행 */ }
  }
  function playClick() {
    if (muted) return;
    try {
      getAudio();
      const t = audio.currentTime;
      // 1) 딱딱한 표면 부딪히는 짧은 잡음
      const len = Math.floor(audio.sampleRate * 0.03);
      const buf = audio.createBuffer(1, len, audio.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
      const noise = audio.createBufferSource(); noise.buffer = buf;
      const bp = audio.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 1.2;
      const ng = audio.createGain(); ng.gain.value = 0.55;
      noise.connect(bp).connect(ng).connect(audio.destination);
      noise.start(t);
      // 2) 나무 울림 같은 짧은 톤
      const osc = audio.createOscillator(); osc.type = 'triangle';
      osc.frequency.setValueAtTime(1500, t);
      osc.frequency.exponentialRampToValueAtTime(700, t + 0.05);
      const og = audio.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(0.25, t + 0.003);
      og.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
      osc.connect(og).connect(audio.destination);
      osc.start(t); osc.stop(t + 0.08);
    } catch { /* 소리 없이 진행 */ }
  }

  // ───────── HUD / 완성 ─────────
  function fmt(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const mm = String(m).padStart(2, '0'), sss = String(ss).padStart(2, '0');
    return h ? `${h}:${mm}:${sss}` : `${mm}:${sss}`;
  }

  function updateHud() {
    if (!g) return;
    ui.btnReveal.hidden = !(g.phase === 'edge' && g.reserve.length && !g.done);
    if (!g.done) g.elapsed = performance.now() - g.start;
    let pct;
    if (g.phase === 'edge') {
      const joined = g.edgeCount - g.groups.length;
      pct = Math.floor((joined / Math.max(1, g.edgeCount - 1)) * 100);
      ui.progress.innerHTML = `<span class="pf">테두리 </span>${pct}%`; // 폰에선 "테두리"를 숨겨 자리를 아낀다
      ui.pieces.textContent = `${g.edgeCount}조각 · 덩어리 ${g.groups.length}`;
    } else {
      const joined = g.total - g.groups.length; // 지금까지 이어 붙인 횟수
      pct = Math.floor((joined / (g.total - 1)) * 100);
      ui.progress.textContent = `${pct}%`;
      ui.pieces.textContent = `${g.total}조각 · 덩어리 ${g.groups.length}`;
    }
    ui.progressBar.style.width = pct + '%';
    ui.progressBar.style.background = g.phase === 'edge' ? '' : 'linear-gradient(90deg, #7ee0a8, #2fb67c)';
    ui.timer.textContent = fmt(g.elapsed);
  }

  function win() {
    g.done = true;
    clearInterval(g.timerId);
    updateHud();
    const G = g.groups[0];
    // 조각 경계선이 사라지고 원본 그림이 드러나게
    const clean = document.createElement('canvas');
    clean.className = 'clean';
    clean.width = g.src.width; clean.height = g.src.height;
    clean.style.width = g.W + 'px'; clean.style.height = g.H + 'px';
    clean.getContext('2d').drawImage(g.src, 0, 0);
    G.el.appendChild(clean);
    ui.world.classList.add('done');
    refState.pinned = false; refState.peek = false; renderRef();
    fitAll();
    ui.btnAgain.hidden = !!net;
    updateWinNext();
    const cr = (!net || (net.first && net.first.host)) && queue[qi] && queue[qi].credit;
    ui.winCredit.hidden = !cr;
    if (cr) ui.winCredit.innerHTML = creditHTML(cr);
    renderQueuePos();
    if (net) {
      const names = net.players.map((p) => esc(p.name)).join(', ');
      const wait = net.left > 0 && !canNext() ? `<br>다음 사진 ${net.left}장이 기다려요 · 방장이 넘기면 바로 시작돼요` : '';
      ui.winStats.innerHTML = `${g.total}조각 · ${fmt(g.elapsed)} · 다 같이 ${g.moves}번 이동<br><b>${net.players.length}명이 함께 완성!</b><br>${names}${wait}`;
    } else {
      const key = `photo-puzzle-best-${g.total}`;
      let prev = 0;
      try { prev = Number(localStorage.getItem(key)) || 0; } catch { /* 저장소 막힘 */ }
      const best = !prev || g.elapsed < prev;
      if (best) { try { localStorage.setItem(key, String(Math.round(g.elapsed))); } catch { /* 무시 */ } }
      ui.winStats.innerHTML =
        `${g.total}조각 · ${fmt(g.elapsed)} · ${g.moves}번 이동` +
        (best ? '<br><b>새 최고 기록!</b>' : `<br>최고 기록 ${fmt(prev)}`);
    }
    startConfetti();
    setTimeout(() => { if (g && g.done) ui.win.hidden = false; }, 1100);
  }

  // ───────── 원본 그림 보기 ─────────
  // 마우스를 올리면 잠깐(peek), 누르면 계속(pinned). 테이블 가운데에 깔려서 그 위에 조각을 올릴 수 있다.
  function renderRef() {
    const live = !!g && !g.done;
    const show = live && (refState.pinned || refState.peek);
    ui.btnRef.setAttribute('aria-pressed', String(live && refState.pinned));
    ui.btnRef.classList.toggle('peek', live && refState.peek);
    ui.btnRef.title = refState.pinned ? '원본 그림 치우기' : '마우스를 올리면 잠깐, 누르면 계속 보여요';
    ui.ref.classList.toggle('show', show);
    ui.ref.classList.toggle('peek', show && !refState.pinned);
    // 잠깐 보기인데 테이블 가운데가 화면에 거의 안 보이면, 화면 가운데에 띄워서 보여준다
    let float = false;
    if (show && !refState.pinned) {
      const vis = refVisibleShare();
      float = vis.share < 0.6 || vis.px < 160;
    }
    ui.refFloat.hidden = !float;
  }
  function refVisibleShare() {
    const st = ui.stage.getBoundingClientRect();
    const { s, x, y } = g.cam;
    const l = x + ((g.TW - g.W) / 2) * s, t = y + ((g.TH - g.H) / 2) * s;
    const w = g.W * s, h = g.H * s;
    const iw = Math.max(0, Math.min(st.width, l + w) - Math.max(0, l));
    const ih = Math.max(0, Math.min(st.height, t + h) - Math.max(0, t));
    return { share: (iw * ih) / Math.max(1, w * h), px: Math.min(w, h) };
  }

  function openHelp() { ui.help.hidden = false; ui.btnHelpClose.focus(); }
  function closeHelp() {
    ui.help.hidden = true;
    try { localStorage.setItem('photo-puzzle-help-seen', '1'); } catch { /* 무시 */ }
  }

  // ───────── 축하 효과 ─────────
  let confettiRAF = 0;
  function startConfetti() {
    const cv = ui.confetti, ctx = cv.getContext('2d');
    cv.width = innerWidth; cv.height = innerHeight; cv.hidden = false;
    const colors = ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff', '#c77dff'];
    const parts = Array.from({ length: 180 }, () => ({
      x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.5,
      vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4,
      s: 5 + Math.random() * 6, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const t0 = performance.now();
    const tick = (t) => {
      ctx.clearRect(0, 0, cv.width, cv.height);
      for (const q of parts) {
        q.x += q.vx; q.y += q.vy; q.a += q.va; q.vy += 0.03;
        ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(q.a);
        ctx.fillStyle = q.c; ctx.fillRect(-q.s / 2, -q.s / 4, q.s, q.s / 2);
        ctx.restore();
      }
      if (t - t0 < 4000) confettiRAF = requestAnimationFrame(tick); else stopConfetti();
    };
    confettiRAF = requestAnimationFrame(tick);
  }
  function stopConfetti() {
    cancelAnimationFrame(confettiRAF);
    ui.confetti.hidden = true;
  }

  // ───────── 여럿이 하기 ─────────
  // 화면 계산(조각 모양·배치)은 각자 브라우저가 하고, 서버(pizzagame.app /puzzle-ws)는
  // "어느 조각이 어느 덩어리인지, 덩어리가 어디 있는지, 누가 무엇을 들고 있는지"만 쥔다.
  // 붙이기 판정도 서버가 한다 — 두 사람이 동시에 놓아도 모두의 화면이 같아지게.
  const MULTI_OK = /^https?:$/.test(location.protocol);
  const esc = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function myPid() {
    let id = '';
    try { id = localStorage.getItem('photo-puzzle-pid') || ''; } catch { /* 무시 */ }
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      const a = new Uint8Array(12); crypto.getRandomValues(a);
      id = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
      try { localStorage.setItem('photo-puzzle-pid', id); } catch { /* 무시 */ }
    }
    return id;
  }
  function savedName() { try { return localStorage.getItem('photo-puzzle-name') || ''; } catch { return ''; } }

  function heldByOther(gid) {
    const by = net && net.held.get(gid);
    return !!by && by !== net.me?.pid;
  }

  // 끄는 중에는 초당 20번까지만 보낸다(마지막 자리는 놓을 때 drop으로 간다)
  function netMove(G) {
    const t = performance.now();
    if (t - net.lastMove < 50) return;
    net.lastMove = t;
    net.send({ t: 'move', gid: G.id, x: Math.round(G.x * 10) / 10, y: Math.round(G.y * 10) / 10 });
  }

  // 붙을 이웃이 있는지 미리 본다(안 붙을 거면 놓기 전에 테이블 안으로 밀어 넣는다)
  function wouldMerge(G) {
    const tol = snapTolerance();
    for (const p of G.pieces) {
      for (const [dr, dc] of DIRS) {
        const nb = pieceAt(p.r + dr, p.c + dc);
        if (!nb || nb.group === G || nb.group.hidden || heldByOther(nb.group.id)) continue;
        if (Math.hypot(G.x - nb.group.x, G.y - nb.group.y) < tol) return true;
      }
    }
    return false;
  }

  function netDrop(G) {
    if (refState.pinned) { // 원본 그림 위 제자리 근처면 딱 맞춰 앉힌다(혼자 하기와 같음)
      const rx = (g.TW - g.W) / 2, ry = (g.TH - g.H) / 2;
      if (Math.hypot(G.x - rx, G.y - ry) < snapTolerance()) { G.x = rx; G.y = ry; }
    }
    if (!wouldMerge(G)) clampGroup(G);
    placeGroup(G);
    net.send({ t: 'drop', gid: G.id, x: G.x, y: G.y, tol: snapTolerance() });
  }

  function netSend(o) { if (net && net.ws && net.ws.readyState === 1) net.ws.send(JSON.stringify(o)); }

  function netStart(first) {
    net = {
      ws: null, room: null, me: null, players: [], held: new Map(), cursors: new Map(),
      first, closing: false, retry: 0, lastMove: 0, lastCur: 0, retryTimer: 0, send: netSend, welcomed: false,
    };
    netConnect();
  }

  function netConnect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/puzzle-ws`);
    net.ws = ws;
    ws.onopen = () => {
      if (!net || ws !== net.ws) return;
      // 처음엔 만들기/들어가기, 끊겼다 다시 붙을 때는 같은 방에 같은 사람으로 들어간다
      const msg = net.room ? { t: 'join', room: net.room, pid: myPid(), name: net.first.name } : net.first.msg;
      ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (e) => {
      if (!net || ws !== net.ws) return;
      let m; try { m = JSON.parse(e.data); } catch { return; }
      onNet(m);
    };
    ws.onclose = () => {
      if (!net || ws !== net.ws || net.closing) return;
      if (!net.welcomed) { netFail('여럿이 하기 서버에 연결하지 못했어요. 잠시 후 다시 해 주세요.'); return; }
      ui.netStatus.textContent = '연결이 끊겨서 다시 붙는 중…';
      ui.netStatus.hidden = false;
      net.retryTimer = setTimeout(() => { if (net && !net.closing) netConnect(); }, Math.min(8000, 800 * 2 ** net.retry++));
    };
  }

  // 들어가기 전에 실패: 시작 화면으로 돌아가 이유를 보여준다
  function netFail(msg) {
    const wasGame = !!g;
    netLeave();
    if (wasGame) endGame();
    showScreen('start');
    ui.loading.hidden = true;
    if (ui.multiDlg.hidden) setError(msg);
    else { ui.multiError.textContent = msg; ui.multiError.hidden = false; ui.multiGo.disabled = false; }
  }

  function netLeave() {
    if (!net) return;
    net.closing = true;
    clearTimeout(net.retryTimer);
    try { net.ws && net.ws.close(); } catch { /* 이미 닫힘 */ }
    net = null;
    ui.cursors.innerHTML = '';
    ui.players.hidden = true; ui.players.innerHTML = '';
    ui.btnInvite.hidden = true; ui.invite.hidden = true; ui.netStatus.hidden = true;
    ui.btnAgain.hidden = false;
    if (new URLSearchParams(location.search).has('room')) history.replaceState(null, '', location.pathname);
    try { sessionStorage.removeItem('photo-puzzle-room'); } catch { /* 무시 */ }
  }

  const NET_ERRORS = {
    nope: '방을 찾을 수 없어요. 퍼즐이 끝났거나 서버가 다시 켜졌을 수 있어요.',
    full: '방이 꽉 찼어요(최대 8명).',
    busy: '지금 열린 방이 너무 많아요. 잠시 후 다시 해 주세요.',
    bad: '이 사진은 보낼 수 없어요. 다른 사진으로 해 주세요.',
  };

  function onNet(m) {
    switch (m.t) {
      case 'welcome': return onWelcome(m);
      case 'error': {
        const msg = NET_ERRORS[m.code] || '연결에 문제가 생겼어요.';
        if (net.welcomed) { showToast(msg); netLeave(); endGame(); showScreen('start'); setError(msg); }
        else netFail(msg);
        return;
      }
      case 'players': net.players = m.players; renderPlayers(); return;
      case 'grabbed': {
        net.held.set(m.gid, m.by);
        const G = g && g.byId.get(m.gid);
        if (G) { markHeld(G, m.by); bringToTop(G); }
        return;
      }
      case 'denied': {
        if (g && g.drag && g.drag.G.id === m.gid) {
          const { G } = g.drag;
          G.x = g.drag.sx; G.y = g.drag.sy; placeGroup(G);
          G.el.classList.remove('lifted');
          g.drag = null; g.mode = null;
          showToast('다른 사람이 먼저 잡았어요');
        }
        return;
      }
      case 'moved': {
        const G = g && g.byId.get(m.gid);
        if (!G || (g.drag && g.drag.G === G)) return;
        G.x = m.x; G.y = m.y;
        G.el.classList.add('remote');
        placeGroup(G);
        return;
      }
      case 'unheld': m.gids.forEach(unmarkHeld); return;
      case 'dropped': return onDropped(m);
      case 'laid': {
        if (!g) return;
        m.pos.forEach(([gid, x, y]) => { const G = g.byId.get(gid); if (G && !(g.drag && g.drag.G === G)) { G.x = x; G.y = y; } });
        ui.world.classList.add('anim');
        clearTimeout(g.animTimer);
        g.animTimer = setTimeout(() => ui.world.classList.remove('anim'), 450);
        m.pos.forEach(([gid]) => { const G = g.byId.get(gid); if (G) placeGroup(G); });
        return;
      }
      case 'needRelease': if (m.by === net.me.pid) netRelease(); return;
      case 'released': {
        if (!g) return;
        m.pos.forEach(([gid, x, y]) => { const G = g.byId.get(gid); if (G) { G.x = x; G.y = y; } });
        showInterior(biggest(), !!m.early);
        return;
      }
      case 'cur': return drawCursor(m.pid, m.x, m.y);
      case 'win': {
        if (!g || g.done) return;
        g.elapsed = m.elapsed; g.moves = m.moves;
        g.start = performance.now() - m.elapsed;
        win();
        return;
      }
      default:
    }
  }

  function biggest() { return g.groups.reduce((a, b) => (b.pieces.length > a.pieces.length ? b : a), g.groups[0]); }

  function onWelcome(m) {
    const first = !net.welcomed;
    const round = m.round || 1;
    const newRound = !first && round !== net.round; // 방장이 다음 사진으로 넘겼다
    net.welcomed = true;
    net.retry = 0;
    net.room = m.room; net.me = m.you; net.players = m.players;
    net.round = round; net.left = m.left || 0; net.host = m.host || '';
    ui.netStatus.hidden = true;
    ui.multiDlg.hidden = true;
    history.replaceState(null, '', `${location.pathname}?room=${m.room}`);
    try { sessionStorage.setItem('photo-puzzle-room', m.room); } catch { /* 무시 */ }
    renderPlayers();
    ui.btnInvite.hidden = false;
    const apply = () => {
      applyServerState(m);
      renderQueuePos();
      if (first && net.first.host) openInvite();
      else if (newRound) showToast(`다음 퍼즐 시작! (${round}/${round + net.left})`);
      else if (first) showToast(`${m.players.length}명이 맞추는 퍼즐에 들어왔어요`);
    };
    if (g && !first && !newRound) { apply(); return; }    // 다시 붙음: 판은 그대로 두고 상태만 맞춘다
    if (net.pendingNext || (first && net.first.host)) {   // 방장은 이미 판을 만들어 두었다
      net.pendingNext = false;
      if (g) { apply(); return; }
    }
    // 초대받은 사람(또는 다음 퍼즐): 방장의 사진으로 같은 판을 만든다
    if (newRound) { clearGame(); ui.loading.hidden = false; }
    const img = new Image();
    img.onload = () => {
      if (!net || net.round !== round) return;
      source = img; sourceURL = m.image; sourceShareable = true;
      showScreen('game');
      ui.loading.hidden = false;
      setTimeout(() => {
        if (!net || net.round !== round) return;
        buildGame(m.cfg.n, m.cfg.seed, m.cfg);
        apply();
        net.send({ t: 'sync' }); // 사진을 받는 사이에 움직인 것까지 다시 맞춘다
      }, 30);
    };
    img.onerror = () => netFail('방장의 사진을 열지 못했어요.');
    img.src = m.image;
  }

  // 서버가 알려준 대로 덩어리를 다시 짠다(늦게 들어왔거나 다시 붙었을 때)
  function applyServerState(m) {
    if (g.drag) { g.drag.G.el.classList.remove('lifted'); g.drag = null; g.mode = null; }
    ui.world.querySelectorAll('.group').forEach((el) => el.remove());
    g.byId.forEach(dropCanvas); g.reserve.forEach(dropCanvas);
    const map = new Map();
    for (const p of g.grid) {
      const gid = m.pg[p.r * g.cols + p.c];
      let G = map.get(gid);
      if (!G) {
        G = { id: gid, x: 0, y: 0, el: document.createElement('div'), pieces: [], minR: Infinity, maxR: -Infinity, minC: Infinity, maxC: -Infinity, hidden: false };
        G.el.className = 'group';
        map.set(gid, G);
      }
      G.pieces.push(p); p.group = G;
      G.minR = Math.min(G.minR, p.r); G.maxR = Math.max(G.maxR, p.r);
      G.minC = Math.min(G.minC, p.c); G.maxC = Math.max(G.maxC, p.c);
    }
    for (const [gid, x, y] of m.pos) { const G = map.get(gid); if (G) { G.x = x; G.y = y; } }
    const early = m.phase === 'edge' || m.phase === 'releasing';
    g.groups = []; g.reserve = [];
    for (const G of map.values()) {
      const vis = !early || G.pieces.length > 1 || G.pieces[0].edge;
      G.hidden = !vis;
      (vis ? g.groups : g.reserve).push(G);
    }
    g.groups.sort((a, b) => b.pieces.length - a.pieces.length); // 큰 덩어리가 아래
    const frag = document.createDocumentFragment();
    g.groups.forEach((G) => { placeGroup(G); frag.appendChild(G.el); });
    ui.world.appendChild(frag);
    g.byId = map;
    map.forEach(renderGroup);
    g.phase = early ? 'edge' : 'all';
    g.moves = m.moves;
    g.start = performance.now() - m.elapsed;
    net.held = new Map(m.held);
    for (const [gid, by] of m.held) { const G = map.get(gid); if (G) markHeld(G, by); }
    ui.hint.textContent = early ? '다 같이 테두리부터! 맞는 짝끼리 갖다 대면 딸깍' : '다 같이 안쪽 조각을 맞춰요 · 맞는 짝끼리 갖다 대면 딸깍';
    updateHud();
    if (m.phase === 'releasing' && m.releaseBy === net.me.pid) netRelease();
    if (m.phase === 'done' && !g.done) { g.elapsed = m.elapsed; win(); }
  }

  // 테두리를 다 이은 사람이 안쪽 조각 자리를 계산해서 보낸다(모두에게 같은 자리로 나온다)
  function netRelease() {
    if (!g || !g.reserve.length) return;
    layoutInterior(biggest());
    net.send({ t: 'release', pos: g.reserve.map((G) => [G.id, G.x, G.y]) });
  }

  function onDropped(m) {
    if (!g) return;
    const G = g.byId.get(m.gid);
    unmarkHeld(m.gid);
    if (!G) return;
    const mine = m.by === net.me.pid;
    if (!mine && !(g.drag && g.drag.G === G)) { G.x = m.x; G.y = m.y; G.el.classList.remove('remote'); placeGroup(G); }
    let R = G;
    for (const [keep, gone, x, y] of m.merges) {
      const K = g.byId.get(keep), D = g.byId.get(gone);
      if (!K || !D) continue;
      unmarkHeld(gone);
      R = joinGroups(K, D, x, y);
      R.el.classList.remove('remote');
    }
    if (m.merges.length) {
      playClick();
      R.el.classList.remove('snap'); void R.el.offsetWidth; R.el.classList.add('snap');
      if (mine) {
        if (navigator.vibrate) navigator.vibrate(12);
        // 붙은 덩어리가 테이블 밖으로 삐져나왔으면 안으로 밀어 넣고 그 자리를 알린다
        const bx = R.x, by = R.y;
        clampGroup(R);
        if (bx !== R.x || by !== R.y) {
          R.el.style.transition = 'transform .25s ease';
          placeGroup(R);
          setTimeout(() => { R.el.style.transition = ''; }, 260);
          net.send({ t: 'drop', gid: R.id, x: R.x, y: R.y, tol: 0 });
        }
      }
    }
    if (m.releaseBy && m.releaseBy === net.me.pid) netRelease();
    updateHud();
  }

  function markHeld(G, pid) {
    const p = net && net.players.find((q) => q.pid === pid);
    G.el.classList.add('held');
    G.el.style.setProperty('--hc', p ? p.color : '#fff');
  }
  function unmarkHeld(gid) {
    if (net) net.held.delete(gid);
    const G = g && g.byId.get(gid);
    if (G) { G.el.classList.remove('held', 'remote'); }
  }

  function renderPlayers() {
    ui.players.hidden = false;
    ui.players.innerHTML = net.players.map((p) =>
      `<span class="pl${p.pid === net.me.pid ? ' me' : ''}" style="--c:${esc(p.color)}" title="${esc(p.name)}${p.pid === net.me.pid ? ' (나)' : ''}">${esc([...p.name][0] || '?')}</span>`).join('')
      // 좁은 화면에서는 얼굴 대신 인원수만
      + `<span class="pl-count" title="${esc(net.players.map((p) => p.name).join(', '))}"><svg><use href="#i-users"/></svg>${net.players.length}</span>`;
    // 나간 사람 커서 치우기
    for (const [pid, el] of net.cursors) if (!net.players.some((p) => p.pid === pid)) { el.remove(); net.cursors.delete(pid); }
  }

  function drawCursor(pid, x, y) {
    const p = net.players.find((q) => q.pid === pid);
    if (!p) return;
    let el = net.cursors.get(pid);
    if (!el) {
      el = document.createElement('div');
      el.className = 'cur';
      el.innerHTML = '<svg viewBox="0 0 22 22"><path d="M3 2l15 7-6.4 2.2L9.3 18z"/></svg><span></span>';
      ui.cursors.appendChild(el);
      net.cursors.set(pid, el);
    }
    el.style.setProperty('--c', p.color);
    el.querySelector('span').textContent = p.name;
    el.style.transform = `translate(${x}px, ${y}px) scale(var(--inv, 1))`;
  }

  function sendCursor(e) {
    if (!net || !net.welcomed || !g) return;
    const t = performance.now();
    if (t - net.lastCur < 80) return;
    net.lastCur = t;
    const w = toWorld(stagePoint(e));
    net.send({ t: 'cur', x: w.x, y: w.y });
  }

  function inviteURL() { return `${location.origin}${location.pathname}?room=${net.room}`; }
  function openInvite() {
    ui.inviteLink.value = inviteURL();
    ui.inviteCode.textContent = net.room;
    ui.invite.hidden = false;
  }
  async function copyInvite() {
    try { await navigator.clipboard.writeText(ui.inviteLink.value); }
    catch { ui.inviteLink.select(); document.execCommand('copy'); }
    ui.inviteCopy.textContent = '복사됨!';
    setTimeout(() => { ui.inviteCopy.textContent = '복사'; }, 1500);
  }

  // 방장: 사진을 적당히 줄여 JPEG로(친구 폰도 금방 받게). 친구들과 똑같은 사진으로 판을 만들려고 방장도 이걸 쓴다.
  function shrinkSource() {
    const w0 = source.naturalWidth || source.width, h0 = source.naturalHeight || source.height;
    let side = 1600, q = 0.85, url = '';
    for (let i = 0; i < 5; i++) {
      const k = Math.min(1, side / Math.max(w0, h0));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(source, 0, 0, c.width, c.height);
      url = c.toDataURL('image/jpeg', q); // 다른 사이트가 막은 그림이면 여기서 SecurityError
      if (url.length < 2_400_000) break;
      side *= 0.8; q -= 0.07;
    }
    return new Promise((res, rej) => { const img = new Image(); img.onload = () => res({ img, url }); img.onerror = rej; img.src = url; });
  }

  function openMultiDialog(mode, code) {
    ui.multiDlg.dataset.mode = mode;
    ui.multiError.hidden = true;
    ui.multiGo.disabled = false;
    ui.multiName.value = savedName();
    if (mode === 'host') {
      ui.multiTitle.textContent = '친구랑 같이 하기';
      ui.multiDesc.textContent = '방을 만들면 초대 링크가 생겨요. 최대 8명이 같은 퍼즐을 함께 맞춰요.';
      ui.multiGo.textContent = '방 만들기';
      ui.multiCancel.textContent = '취소';
    } else {
      ui.multiTitle.textContent = '퍼즐에 초대받았어요';
      ui.multiDesc.textContent = `방 코드 ${code} · 이름을 정하고 들어가세요`;
      ui.multiGo.textContent = '들어가기';
      ui.multiCancel.textContent = '혼자 하기로';
    }
    ui.multiDlg.hidden = false;
    setTimeout(() => ui.multiName.focus(), 50);
  }

  async function submitMulti() {
    const name = ui.multiName.value.trim().slice(0, 12);
    if (!name) { ui.multiName.focus(); return; }
    try { localStorage.setItem('photo-puzzle-name', name); } catch { /* 무시 */ }
    ui.multiError.hidden = true;
    ui.multiGo.disabled = true;
    if (ui.multiDlg.dataset.mode === 'join') {
      const room = new URLSearchParams(location.search).get('room') || '';
      netStart({ host: false, name, msg: { t: 'join', room, pid: myPid(), name } });
      return;
    }
    // 방장: 사진 줄이기 → 판 만들기 → 방 만들기
    const n = readCount();
    if (!source || n == null) { ui.multiGo.disabled = false; return; }
    if (!sourceShareable) {
      // 다른 사이트가 막아 둔 그림(핀터레스트 등): 우리 서버가 대신 받아 와야 줄여서 보낼 수 있다.
      // 혼자 하기에는 필요 없어서, 여럿이 하기를 고를 때만 서버를 거친다.
      const label = ui.multiGo.textContent;
      ui.multiGo.textContent = '사진 가져오는 중…';
      try { await loadViaProxy(sourceURL); } catch {
        ui.multiGo.textContent = label;
        ui.multiError.textContent = '이 사진은 가져오지 못했어요. 사진을 저장한 뒤 파일로 올려 주세요.';
        ui.multiError.hidden = false; ui.multiGo.disabled = false;
        return;
      }
      ui.multiGo.textContent = label;
    }
    let shrunk;
    try { shrunk = await shrinkSource(); } catch {
      ui.multiError.textContent = '이 사진은 친구들에게 보낼 수 없어요. 사진을 저장한 뒤 파일로 올려 주세요.';
      ui.multiError.hidden = false; ui.multiGo.disabled = false;
      return;
    }
    endGame();
    source = shrunk.img;
    ui.multiDlg.hidden = true;
    showScreen('game');
    ui.loading.hidden = false;
    setTimeout(() => {
      buildGame(n, (Math.random() * 2 ** 32) >>> 0);
      const cfg = { seed: g.seed, n, rows: g.rows, cols: g.cols, pw: g.pw, ph: g.ph, TW: g.TW, TH: g.TH };
      const pos = g.groups.map((G) => [G.id, G.x, G.y]);
      netStart({ host: true, name, msg: { t: 'create', pid: myPid(), name, image: shrunk.url, cfg, pos, left: Math.max(0, queue.length - qi - 1) } });
    }, 30);
  }

  // ───────── 이벤트 연결 ─────────
  ui.file.addEventListener('change', () => { const fs = [...ui.file.files]; ui.file.value = ''; loadFiles(fs); });
  ui.drop.addEventListener('dragover', (e) => { e.preventDefault(); ui.drop.classList.add('over'); });
  ui.drop.addEventListener('dragleave', () => ui.drop.classList.remove('over'));
  ui.drop.addEventListener('drop', (e) => {
    e.preventDefault(); ui.drop.classList.remove('over');
    const fs = [...e.dataTransfer.files];
    if (fs.length) { loadFiles(fs); return; }
    // 다른 웹페이지의 사진을 끌어다 놓으면 파일 대신 주소가 온다
    const link = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n').find((l) => /^https?:/i.test(l.trim()));
    if (link) { ui.url.value = link.trim(); loadURL(link); }
  });
  ui.drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ui.file.click(); } });
  document.addEventListener('paste', (e) => {
    if (!ui.screens.start.classList.contains('active')) return;
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) { loadFile(item.getAsFile()); return; }
    // 주소를 복사해 와서 붙여넣으면 바로 불러온다(주소 칸에 붙여넣는 중이면 칸이 알아서 받는다)
    if (document.activeElement === ui.url || document.activeElement === ui.count || document.activeElement === ui.find) return;
    const text = (e.clipboardData?.getData('text') || '').trim();
    if (/^https?:\/\/\S+$/i.test(text)) { e.preventDefault(); ui.url.value = text; loadURL(text); }
  });
  ui.urlForm.addEventListener('submit', (e) => { e.preventDefault(); if (ui.url.value.trim()) loadURL(ui.url.value); });
  // 주소 칸에 붙여넣으면 버튼 누를 필요 없이 바로
  ui.url.addEventListener('paste', () => setTimeout(() => { if (/^https?:\/\/\S+$/i.test(ui.url.value.trim())) loadURL(ui.url.value); }, 0));
  ui.sample.addEventListener('click', makeSample);
  ui.findForm.addEventListener('submit', (e) => { e.preventDefault(); startFind(ui.find.value); });
  ui.foundMore.addEventListener('click', showFound);
  ui.findDice.addEventListener('click', () => {
    const w = randomWord();
    ui.find.value = w;
    ui.findDice.classList.remove('roll'); void ui.findDice.offsetWidth; ui.findDice.classList.add('roll');
    startFind(w);
  });
  ui.count.addEventListener('input', updateGridInfo);
  ui.count.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !ui.start.disabled) startGame(); });
  ui.start.addEventListener('click', startGame);

  ui.stage.addEventListener('pointerdown', onDown);
  ui.stage.addEventListener('pointermove', onMove);
  ui.stage.addEventListener('pointerup', (e) => onUp(e, false));
  ui.stage.addEventListener('pointercancel', (e) => onUp(e, true));
  ui.stage.addEventListener('contextmenu', (e) => e.preventDefault());
  ui.stage.addEventListener('wheel', (e) => {
    if (!g) return;
    e.preventDefault();
    const sp = stagePoint(e);
    zoomAt(sp.x, sp.y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
  }, { passive: false });
  addEventListener('blur', cancelAll);

  ui.btnBack.addEventListener('click', () => {
    cancelAll();
    if (net) { if (!confirm('방에서 나갈까요? 다른 사람들은 계속 맞출 수 있어요.')) return; }
    else if (g && !g.done && g.groups.length < g.total && !confirm('진행 중인 퍼즐을 그만둘까요?')) return;
    endGame();
    showScreen('start');
  });
  ui.btnRef.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { refState.peek = true; renderRef(); } });
  ui.btnRef.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { refState.peek = false; renderRef(); } });
  ui.btnRef.addEventListener('click', () => {
    if (!g || g.done) return;
    refState.pinned = !refState.pinned;
    refState.peek = false; // 누른 뒤에는 고정 상태만 따른다 (풀면 바로 사라짐)
    renderRef();
    if (refState.pinned && refVisibleShare().share < 0.3) showToast('원본 그림을 테이블 가운데에 펼쳤어요');
  });
  ui.btnHelp.addEventListener('click', openHelp);
  ui.btnHelpClose.addEventListener('click', closeHelp);
  ui.help.addEventListener('click', (e) => { if (e.target === ui.help) closeHelp(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ui.help.hidden) closeHelp(); });
  ui.btnFull.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  });
  if (!document.documentElement.requestFullscreen) ui.btnFull.hidden = true;
  // 테두리부터 안 하는 사람용: 나머지 조각을 지금 다 꺼낸다(되돌리기 없음)
  ui.btnReveal.addEventListener('click', () => {
    if (!g || g.done || g.phase !== 'edge' || !g.reserve.length) return;
    if (net) {
      if (!confirm('같이 하는 모두의 화면에 나머지 조각이 전부 나와요. 꺼낼까요?')) return;
      ui.btnReveal.disabled = true; // 서버가 꺼낼 때까지(누른 사람이 자리를 계산해 보낸다)
      setTimeout(() => { ui.btnReveal.disabled = false; }, 3000);
      net.send({ t: 'reveal' });
      return;
    }
    releaseInterior(biggest(), true);
  });
  ui.btnShuffle.addEventListener('click', () => {
    if (!g || g.done) return;
    const list = g.groups.filter((G) => G.pieces.length === 1 && !(net && heldByOther(G.id)) && !(g.drag && g.drag.G === G));
    scatter(list, true, busyRects());
    if (net) net.send({ t: 'layout', pos: list.map((G) => [G.id, G.x, G.y]) });
  });
  ui.btnSound.addEventListener('click', () => {
    muted = !muted;
    try { localStorage.setItem('photo-puzzle-muted', muted ? '1' : '0'); } catch { /* 무시 */ }
    renderSound();
    if (!muted) playClick(); // 켰을 때 소리 확인
  });
  ui.btnAgain.addEventListener('click', startGame);
  ui.btnWinNext.addEventListener('click', nextPuzzle);
  ui.btnNext.addEventListener('click', nextPuzzle);
  ui.btnNew.addEventListener('click', () => { endGame(); showScreen('start'); });
  ui.btnView.addEventListener('click', () => { ui.win.hidden = true; });
  // 여럿이 하기
  ui.startMulti.hidden = !MULTI_OK;
  ui.startMulti.addEventListener('click', () => { if (source) openMultiDialog('host'); });
  ui.multiForm.addEventListener('submit', (e) => { e.preventDefault(); submitMulti(); });
  ui.multiCancel.addEventListener('click', () => {
    ui.multiDlg.hidden = true;
    if (net) { netLeave(); }
    if (new URLSearchParams(location.search).has('room')) history.replaceState(null, '', location.pathname);
  });
  ui.btnInvite.addEventListener('click', () => { if (net && net.room) openInvite(); });
  ui.inviteCopy.addEventListener('click', copyInvite);
  ui.inviteClose.addEventListener('click', () => { ui.invite.hidden = true; });
  ui.invite.addEventListener('click', (e) => { if (e.target === ui.invite) ui.invite.hidden = true; });
  ui.stage.addEventListener('pointermove', sendCursor);
  // 창·전체 화면·폰 주소창 등으로 판 크기가 바뀌어도 가운데를 지킨다
  if (window.ResizeObserver) new ResizeObserver(onStageResize).observe(ui.stage);
  else addEventListener('resize', onStageResize);

  // pizzagame.app/puzzle/ 로 올라가 있을 때만 게임 고르기로 돌아가는 링크를 보인다
  if (location.pathname.startsWith('/puzzle')) $('#hub-link').hidden = false;
  ui.count.min = MIN_PIECES; ui.count.max = MAX_PIECES;
  // 큰 질감 이미지는 data URL이면 CSS에서 무시될 수 있어 blob URL로 넘긴다
  // 시작 화면과 테이블이 같은 질감을 쓰도록 루트에 건다
  leatherTile().toBlob((b) => { if (b) document.documentElement.style.setProperty('--leather', `url(${URL.createObjectURL(b)})`); }, 'image/png');
  buildPresets();
  updateGridInfo();
  findStatus();
  renderSound();
  // 초대 링크로 들어왔으면 이름부터 받는다
  {
    const code = new URLSearchParams(location.search).get('room');
    const clean = code ? code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) : '';
    let last = '';
    try { last = sessionStorage.getItem('photo-puzzle-room') || ''; } catch { /* 무시 */ }
    if (clean && MULTI_OK) {
      // 그 방에서 하다가 새로고침한 거면 이름을 다시 묻지 않고 바로 들어간다
      if (clean === last && savedName()) {
        showScreen('game');
        ui.loading.hidden = false;
        netStart({ host: false, name: savedName(), msg: { t: 'join', room: clean, pid: myPid(), name: savedName() } });
      } else openMultiDialog('join', clean);
    }
  }
  window.__puzzleDebug = () => g; // 자동 테스트용
  window.__puzzleNet = () => net;
  window.__puzzleHit = (x, y) => groupAt({ x, y });
  window.__puzzleSource = () => ({ shareable: sourceShareable, url: sourceURL });
})();
