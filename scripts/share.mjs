/**
 * 피자 창고(/share/) 채우기. 서버의 data/share/ 만 고치므로 배포도 재시작도 필요 없다.
 *
 *   npm run share -- list
 *   npm run share -- add <압축파일> --id clean-tomorrow --name "내일 치우자" --desc "..." --players "2~4명" --version 0.2
 *                                       같은 id가 있으면 새 판으로 바뀌고 예전 파일은 지워진다
 *   npm run share -- thumb <그림.jpg> --id clean-tomorrow   소개 그림(16:9, 1280x720). 새 판을 올려도 그대로 남는다
 *   npm run share -- remove <id>
 *   npm run share -- password           새 비밀번호를 표준 입력으로 받는다(명령 기록에 안 남게). 들어와 있던 사람도 다시 넣어야 한다
 *   npm run share -- contact <메일>     비밀번호 화면에 나올 문의 주소
 *
 * 끝에 --local 을 붙이면 서버 대신 이 컴퓨터의 data/share 를 고친다(시험용).
 * 서버 주소와 키는 배포와 똑같이 PIZZART_HOST, PIZZART_KEY 에서 읽는다.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const args = process.argv.slice(2);
const local = args.includes('--local');
const [cmd, target] = args;
const opt = (k) => { const i = args.indexOf(`--${k}`); return i < 0 ? '' : args[i + 1] ?? ''; };
const die = (m) => { console.error(`\n  ✗ ${m}\n`); process.exit(1); };

const HOST = process.env.PIZZART_HOST, KEY = process.env.PIZZART_KEY;
if (!local && (!HOST || !KEY)) die('PIZZART_HOST 와 PIZZART_KEY 를 먼저 설정하세요 (시험이면 --local).');
const DIR = local ? join('data', 'share') : 'PIZZART/data/share';
const run = (bin, a, input) => { const r = spawnSync(bin, a, { input, maxBuffer: 1 << 24 }); if (r.status !== 0) die(`${bin} 실패: ${r.stderr}`); return r.stdout.toString('utf8'); };
const ssh = (line, input) => run('ssh', ['-i', KEY, HOST, line], input);

if (local) for (const d of ['files', 'thumbs']) mkdirSync(join(DIR, d), { recursive: true }); else ssh(`mkdir -p -m 700 ${DIR}/files ${DIR}/thumbs`);
const read = (name) => { const t = local ? (existsSync(join(DIR, name)) ? readFileSync(join(DIR, name), 'utf8') : '') : ssh(`cat ${DIR}/${name} 2>/dev/null || true`); return t ? JSON.parse(t) : null; };
// 옆에 다 쓰고 이름을 바꾼다. 쓰는 중에 누가 들어와도 반쪽짜리를 보지 않는다.
const write = (name, v) => {
  const t = JSON.stringify(v, null, 2);
  if (local) { writeFileSync(join(DIR, `${name}.tmp`), t); renameSync(join(DIR, `${name}.tmp`), join(DIR, name)); }
  else ssh(`umask 077 && cat > ${DIR}/${name}.tmp && mv ${DIR}/${name}.tmp ${DIR}/${name}`, t);
};
const drop = (file, sub = 'files') => { if (!/^[\w-][\w.-]*$/.test(file)) die(`이상한 파일 이름: ${file}`); if (local) rmSync(join(DIR, sub, file), { force: true }); else ssh(`rm -f ${DIR}/${sub}/${file}`); };
const games = read('games.json') ?? [];

if (cmd === 'list') {
  for (const g of games) console.log(`  ${g.id}  ${g.name} ${g.version} (${g.date})  ${g.file}`);
  console.log(`  게임 ${games.length}개, 비밀번호 ${read('password.json') ? '있음' : '없음(닫혀 있음)'}`);
} else if (cmd === 'add') {
  const id = opt('id'), version = opt('version');
  if (!target || !existsSync(target) || !target.endsWith('.zip')) die('올릴 zip 파일을 적어 주세요.');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !/^[0-9][0-9.]*$/.test(version) || !opt('name')) die('--id(영문 소문자, 숫자, -), --name, --version(숫자) 이 필요합니다.');
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  // 이름에 난수를 붙인다. 같은 버전을 다시 올려도 받던 사람의 파일과 섞이지 않는다.
  const file = `${id}-${version}-${randomBytes(4).toString('hex')}.zip`;
  if (local) copyFileSync(target, join(DIR, 'files', file));
  else {
    run('scp', ['-q', '-i', KEY, target, `${HOST}:${DIR}/files/.up-${file}`]);
    const size = Number(ssh(`stat -c %s ${DIR}/files/.up-${file}`)); if (size !== statSync(target).size) die('올라간 크기가 다릅니다. 다시 해 주세요.');
    ssh(`mv ${DIR}/files/.up-${file} ${DIR}/files/${file}`);
  }
  const old = games.find((g) => g.id === id);
  const g = { id, name: opt('name'), desc: opt('desc'), players: opt('players') || '1명', version, date: day, file, download: `${opt('name')} ${version}.zip`, sha256: createHash('sha256').update(readFileSync(target)).digest('hex'), ...(old?.thumb ? { thumb: old.thumb } : {}) };
  write('games.json', [g, ...games.filter((x) => x.id !== id)]);
  if (old) drop(old.file);
  console.log(`  ✓ ${g.name} ${version} 올림 (${basename(target)})`);
} else if (cmd === 'thumb') {
  const g = games.find((x) => x.id === opt('id')); if (!g) die('--id 에 올라가 있는 게임을 적어 주세요.');
  if (!target || !existsSync(target)) die('그림 파일을 적어 주세요.');
  const b = readFileSync(target); if (b[0] !== 0xff || b[1] !== 0xd8 || b.length > 1 << 20) die('1MB 이하의 jpg 그림만 됩니다.');
  const old = g.thumb; g.thumb = `${g.id}-${randomBytes(4).toString('hex')}.jpg`;
  if (local) copyFileSync(target, join(DIR, 'thumbs', g.thumb)); else { run('scp', ['-q', '-i', KEY, target, `${HOST}:${DIR}/thumbs/${g.thumb}`]); if (Number(ssh(`stat -c %s ${DIR}/thumbs/${g.thumb}`)) !== b.length) die('올라간 크기가 다릅니다. 다시 해 주세요.'); }
  write('games.json', games); if (old) drop(old, 'thumbs'); console.log(`  ✓ ${g.name} 소개 그림을 바꿨습니다`);
} else if (cmd === 'remove') {
  const g = games.find((x) => x.id === target); if (!g) die('그런 id가 없습니다.');
  write('games.json', games.filter((x) => x !== g)); drop(g.file); if (g.thumb) drop(g.thumb, 'thumbs'); console.log(`  ✓ ${g.name} 뺌`);
} else if (cmd === 'password') {
  const pw = readFileSync(0, 'utf8').trim(); if (pw.length < 6) die('비밀번호는 여섯 글자 이상이어야 합니다.');
  const salt = randomBytes(16).toString('hex');
  write('password.json', { salt, hash: scryptSync(pw, Buffer.from(salt, 'hex'), 32).toString('hex') }); console.log('  ✓ 비밀번호를 바꿨습니다');
} else if (cmd === 'contact') {
  if (!/^[\w.+-]+@[\w.-]+$/.test(target ?? '')) die('메일 주소를 적어 주세요.');
  write('contact.json', { email: target }); console.log('  ✓ 문의 주소를 바꿨습니다');
} else die('list, add, thumb, remove, password, contact 중 하나를 적어 주세요.');
