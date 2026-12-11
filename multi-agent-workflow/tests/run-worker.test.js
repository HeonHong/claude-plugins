// run-worker 테스트. 진짜 codex·agy 대신 가짜 실행 파일을 PATH 앞에 둔다(토큰을 쓰지 않는다).
// 실행: node --test multi-agent-workflow/tests/run-worker.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BIN = path.resolve(__dirname, '..', 'skills', 'orchestrate', 'run-worker');

function setup(t, fakes) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'run-worker '));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const bin = path.join(base, 'bin'); const home = path.join(base, 'home'); const dir = path.join(base, 'work');
  for (const d of [bin, home, dir]) fs.mkdirSync(d);
  for (const [name, body] of Object.entries(fakes)) {
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n{ echo "$@" | tr '\\n' ' ' | sed 's/ $//'; echo; } >> "${base}/${name}.args"\n${body}\n`, { mode: 0o755 });
  }
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  // 운영체제 판정은 RUN_WORKER_OS 로 고정한다(Windows 에서 돌려도 결과가 같게). 작업자 지정값은 비운다.
  const run = (args, brief = '할 일', env = {}) => {
    const r = spawnSync('bash', [BIN, ...args], { input: brief, encoding: 'utf8', env: { ...process.env, RUN_WORKER_CODEX_BIN: '', RUN_WORKER_AGY_BIN: '', RUN_WORKER_OS: 'linux', HOME: home, PATH: `${bin}:${process.env.PATH}`, ...env } });
    let out = null; try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
    return { status: r.status, out, stderr: r.stderr };
  };
  const args = name => fs.existsSync(path.join(base, `${name}.args`)) ? fs.readFileSync(path.join(base, `${name}.args`), 'utf8') : '';
  return { run, dir, args, base, git };
}

const CODEX_OK = `out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done; cat > /dev/null
echo '{"type":"thread.started","thread_id":"t-111"}'; echo '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":2}}'; echo 결과 > "$out"`;
const AGY_OK = `echo '{"conversation_id":"c-222","status":"SUCCESS","response":"검증 결과","usage":{"total_tokens":5}}'`;

test('사용법 오류는 작업자를 부르지 않고 2로 끝난다', t => {
  const { run, dir, args } = setup(t, { codex: CODEX_OK });
  assert.equal(run(['deploy', '--dir', dir, '--issue', 'AGSAAS-1']).status, 2);
  const help = run(['--help']); assert.equal(help.status, 2); assert.match(help.stderr, /--dir <작업 경로>/);
  assert.equal(run(['implement', '--dir', '/없는/경로', '--issue', 'AGSAAS-1']).status, 2);
  assert.equal(run(['implement', '--dir', dir, '--issue', 'x; rm -rf /']).status, 2);
  assert.equal(run(['implement', '--dir', dir, '--issue', 'AGSAAS-1', '--model', 'gpt-6.2-astra']).status, 2);
  assert.equal(run(['implement', '--dir', dir, '--issue', 'AGSAAS-1'], '  \n').status, 2);
  assert.equal(run(['implement', '--dir', dir, '--issue', 'AGSAAS-1', '--effort', 'ultra']).status, 2);
  assert.equal(args('codex'), '');
});

test('implement: Codex 를 사용자 설정 없이 부르고, 두 번째부터는 같은 대화를 이어 간다', t => {
  const { run, dir, args } = setup(t, { codex: CODEX_OK });
  const first = run(['implement', '--dir', dir, '--issue', 'AGSAAS-1']);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.out.session_id, 't-111'); assert.equal(first.out.model, 'gpt-6.2-sol');
  assert.equal(fs.readFileSync(first.out.result_file, 'utf8').trim(), '결과');
  assert.match(args('codex'), /^exec -s workspace-write --ignore-user-config --json -m gpt-6.2-sol/);
  run(['implement', '--dir', dir, '--issue', 'AGSAAS-1', '--model', 'gpt-6.1-sol']);
  assert.match(args('codex').split('\n')[1], /^exec resume --ignore-user-config --json -m gpt-6.1-sol -c sandbox_mode="workspace-write" -c approval_policy="never" -o .+ t-111 -$/);
  run(['implement', '--dir', dir, '--issue', 'AGSAAS-1', '--new', '--model', 'gpt-6-luna', '--effort', 'low']);
  assert.match(args('codex').split('\n')[2], /^exec -s workspace-write --ignore-user-config --json -m gpt-6-luna -c model_reasoning_effort="low" -c approval_policy="never"/);
});

test('이슈 키 없이 부르면 no-issue 로 묶고, 같은 작업 경로는 대화를 이어 간다', t => {
  const { run, dir, args } = setup(t, { codex: CODEX_OK });
  const first = run(['implement', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.out.log_dir, /\/no-issue\//);
  run(['implement', '--dir', dir]);
  assert.match(args('codex').split('\n')[1], /^exec resume .+ t-111 -$/);
});

test('verify: agy 를 plan 모드로 부르고 응답을 결과 파일로 남긴다', t => {
  const { run, dir, args } = setup(t, { agy: AGY_OK });
  const r = run(['verify', '--dir', dir, '--issue', 'AGSAAS-2']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.worker, 'agy'); assert.equal(r.out.session_id, 'c-222');
  assert.equal(fs.readFileSync(r.out.result_file, 'utf8').trim(), '검증 결과');
  assert.match(args('agy'), /--mode plan/); assert.match(args('agy'), /--model gemini-4-hydrogen-medium/);
  run(['verify', '--dir', dir, '--issue', 'AGSAAS-2']);
  assert.match(args('agy').split('\n')[1], /--conversation c-222/);
});

test('로그인 문제는 4, 네트워크 차단은 5 — 대체하지 않고 사람에게 알릴 것', t => {
  const login = setup(t, { codex: `cat > /dev/null; echo 'Error: 401 Unauthorized — please log in again' >&2; exit 1` });
  const l = login.run(['implement', '--dir', login.dir, '--issue', 'AGSAAS-5']);
  assert.equal(l.status, 4); assert.equal(l.out.status, 'login_required');
  const net = setup(t, { agy: `echo '{"conversation_id":"","status":"ERROR","response":"","error":"Post https://example.invalid: Forbidden"}'; exit 1` });
  const n = net.run(['verify', '--dir', net.dir, '--issue', 'AGSAAS-5']);
  assert.equal(n.status, 5); assert.equal(n.out.status, 'network_blocked');
  const noisy = setup(t, { codex: `cat > /dev/null; echo '{"type":"item.completed","item":{"text":"테스트에서 401 Unauthorized 응답을 기대한다"}}'; echo boom >&2; exit 1` });
  assert.equal(noisy.run(['implement', '--dir', noisy.dir, '--issue', 'AGSAAS-5']).status, 1);
});

test('사용 한도는 3(Claude 로 대체), 그 밖의 실패는 1', t => {
  const quota = setup(t, { agy: `echo '{"conversation_id":"","status":"ERROR","response":"","error":"quota exceeded"}'; exit 1` });
  const q = quota.run(['verify', '--dir', quota.dir, '--issue', 'AGSAAS-3']);
  assert.equal(q.status, 3); assert.equal(q.out.status, 'unavailable');
  const broken = setup(t, { codex: `cat > /dev/null; echo '{"type":"thread.started","thread_id":"t-9"}'; echo 'panic: boom' >&2; exit 1` });
  const b = broken.run(['implement', '--dir', broken.dir, '--issue', 'AGSAAS-3']);
  assert.equal(b.status, 1); assert.equal(b.out.status, 'failed');
});

test('새 대화에는 작업 원칙을 붙이고, 이어 가는 대화에는 브리프만 보낸다', t => {
  const { run, dir } = setup(t, { codex: CODEX_OK, agy: AGY_OK });
  const first = run(['implement', '--dir', dir, '--issue', 'AGSAAS-4'], '로그인 버그를 고쳐라');
  const sent1 = fs.readFileSync(path.join(first.out.log_dir, 'brief.md'), 'utf8');
  assert.match(sent1, /# 구현 원칙/); assert.match(sent1, /하네스 파일/); assert.match(sent1, /# 이번 작업\n\n로그인 버그를 고쳐라/);
  assert.doesNotMatch(sent1, /^---\nname:/);
  const second = run(['implement', '--dir', dir, '--issue', 'AGSAAS-4'], '지적을 반영하라');
  assert.equal(fs.readFileSync(path.join(second.out.log_dir, 'brief.md'), 'utf8').trim(), '지적을 반영하라');
  const v = run(['verify', '--dir', dir, '--issue', 'AGSAAS-4'], '검증하라');
  assert.match(fs.readFileSync(path.join(v.out.log_dir, 'brief.md'), 'utf8'), /이 작업자에게만[\s\S]*파일을 고치지 않는다[\s\S]*# 코드 검증/);
  // 실행한 명령은 cmd.txt 에 남는다. 새 대화인지 이어 간 대화인지 보이고, 브리프 본문은 들어가지 않는다.
  const cmd = d => fs.readFileSync(path.join(d.out.log_dir, 'cmd.txt'), 'utf8');
  assert.match(cmd(first), /^mode: new\ncmd: codex exec -s workspace-write/);
  assert.match(cmd(second), /^mode: resume\ncmd: codex exec resume .*sandbox_mode/);
  assert.ok(cmd(second).includes(second.out.session_id));
  assert.match(cmd(v), /^mode: new\ncmd: agy -p \\<brief.md\\>/);
  assert.doesNotMatch(cmd(v), /검증하라/);
  const v2 = run(['verify', '--dir', dir, '--issue', 'AGSAAS-4'], '다시 검증하라');
  assert.match(cmd(v2), /^mode: resume\ncmd: agy .*--conversation/);
});

test('대화는 작업 경로마다 따로 이어 간다 — 다른 경로면 새 대화', t => {
  const { run, dir, base, args } = setup(t, { codex: CODEX_OK });
  const other = path.join(base, 'work2'); fs.mkdirSync(other);
  run(['implement', '--dir', dir, '--issue', 'AGSAAS-6']);
  run(['implement', '--dir', other, '--issue', 'AGSAAS-6']);
  assert.match(args('codex').split('\n')[1], /^exec -s workspace-write /);
  run(['implement', '--dir', dir, '--issue', 'AGSAAS-6']);
  assert.match(args('codex').split('\n')[2], /^exec resume /);
});

test('implement: 쓰기가 거부됐으면 정상 종료·답이 있어도 blocked(1)', t => {
  const rejected = setup(t, { codex: CODEX_OK.replace('echo 결과', "echo 'ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox' >&2; echo 읽기 전용이라 못 했다") });
  const r = rejected.run(['implement', '--dir', rejected.dir, '--issue', 'AGSAAS-7']);
  assert.equal(r.status, 1); assert.equal(r.out.status, 'blocked');
  const failedItem = setup(t, { codex: CODEX_OK.replace('echo 결과', `echo '{"type":"item.completed","item":{"type":"file_change","status":"failed"}}'; echo 결과`) });
  assert.equal(failedItem.run(['implement', '--dir', failedItem.dir, '--issue', 'AGSAAS-7']).out.status, 'blocked');
  // 실제 Codex(2026-12-07): 셸로 작업 경로 밖에 쓰면 --json 이벤트에는 명령이 안 나오고, 세션 기록(rollout)의 도구 출력에만
  // "Read-only file system" 이 남은 채 정상 종료한다. 답(agent_message)은 판정에 쓰지 않는다(지어낸 오류일 수 있다).
  const ROLL = `mkdir -p "$HOME/.codex/sessions/2026/12/07"; echo '{"type":"response_item","payload":{"type":"custom_tool_call_output","output":[{"type":"input_text","text":"/bin/bash: line 1: /home/u/out/x.txt: Read-only file system"}]}}' > "$HOME/.codex/sessions/2026/12/07/rollout-2026-12-07T00-00-00-t-111.jsonl"`;
  const rofs = setup(t, { codex: CODEX_OK.replace('echo 결과', `${ROLL}; echo 결과`) });
  const ro = rofs.run(['implement', '--dir', rofs.dir, '--issue', 'AGSAAS-7']);
  assert.equal(ro.status, 1); assert.equal(ro.out.status, 'blocked');
  assert.match(fs.readFileSync(path.join(ro.out.log_dir, 'blocked.txt'), 'utf8'), /\/home\/u\/out\/x\.txt: Read-only file system/);
  const ok = setup(t, { codex: CODEX_OK.replace('echo 결과', `echo '{"type":"item.completed","item":{"type":"agent_message","text":"x.txt: Read-only file system 이라 못 했다(지어낸 답)"}}'; echo 결과`) });
  const done = ok.run(['implement', '--dir', ok.dir, '--issue', 'AGSAAS-7']);
  assert.equal(done.status, 0); assert.equal(fs.existsSync(path.join(done.out.log_dir, 'blocked.txt')), false);
  // 이어 가는 대화: 이전 호출에서 남은 거부 기록은 이번 판정에 쓰지 않는다
  const again = rofs.run(['implement', '--dir', rofs.dir, '--issue', 'AGSAAS-7']);
  assert.equal(again.status, 0, again.stderr);
});

test('implement: git 저장소면 변경 파일 수를 낸다, 아니면 null', t => {
  const plain = setup(t, { codex: CODEX_OK });
  assert.equal(plain.run(['implement', '--dir', plain.dir, '--issue', 'AGSAAS-8']).out.changed_files, null);
  const repo = setup(t, { codex: CODEX_OK.replace('echo 결과', 'echo new > a.txt; echo 결과') });
  repo.git('init', '-q');
  const r = repo.run(['implement', '--dir', repo.dir, '--issue', 'AGSAAS-8']);
  assert.equal(r.status, 0, r.stderr); assert.equal(r.out.changed_files, 1);
  // 실제 사례(0.2.6 재테스트): 브리프가 잘려 작업자가 아무것도 고치지 않고 정상 종료 → done 이 아니라 no_change(1)
  const idle = setup(t, { codex: CODEX_OK.replace('echo 결과', 'echo 계획 본문이 없어 멈췄다') });
  idle.git('init', '-q');
  const n = idle.run(['implement', '--dir', idle.dir, '--issue', 'AGSAAS-8']);
  assert.equal(n.status, 1); assert.equal(n.out.status, 'no_change'); assert.equal(n.out.changed_files, 0);
});

test('implement: changed_files 는 이번 호출이 바꾼 파일만 센다(재작업에서 이미 바뀐 파일은 빼고)', t => {
  // 실제 사례(0.2.7 재테스트): 재작업 때는 작업 트리가 이미 바뀌어 있어, 전체 변경 수로는 "아무것도 안 함"을 못 가렸다
  const idle = setup(t, { codex: CODEX_OK });
  idle.git('init', '-q'); fs.writeFileSync(path.join(idle.dir, 'a.txt'), '이전 작업');
  const n = idle.run(['implement', '--dir', idle.dir, '--issue', 'AGSAAS-11']);
  assert.equal(n.status, 1); assert.equal(n.out.status, 'no_change'); assert.equal(n.out.changed_files, 0);
  const edit = setup(t, { codex: CODEX_OK.replace('echo 결과', 'echo 고침 >> a.txt; echo 결과') });
  edit.git('init', '-q'); fs.writeFileSync(path.join(edit.dir, 'a.txt'), '이전 작업\n'); fs.writeFileSync(path.join(edit.dir, 'b.txt'), '그대로');
  const e = edit.run(['implement', '--dir', edit.dir, '--issue', 'AGSAAS-11']);
  assert.equal(e.status, 0, e.stderr); assert.equal(e.out.changed_files, 1);
  // 작업자가 커밋까지 했으면 커밋에 들어간 파일도 센다
  const G = 'git -c user.email=t@t -c user.name=t';
  const commit = setup(t, { codex: CODEX_OK.replace('echo 결과', `echo c > c.txt; git add c.txt; ${G} ${'com' + 'mit'} -q -m c; echo 결과`) });
  commit.git('init', '-q'); fs.writeFileSync(path.join(commit.dir, 'z.txt'), 'z'); commit.git('add', '.');
  commit.git('-c', 'user.email=t@t', '-c', 'user.name=t', 'com' + 'mit', '-q', '-m', 'init');
  const c = commit.run(['implement', '--dir', commit.dir, '--issue', 'AGSAAS-11']);
  assert.equal(c.status, 0, c.stderr); assert.equal(c.out.changed_files, 1);
});

test('verify: 빈 답·명령 거부는 완료가 아니다', t => {
  const empty = setup(t, { agy: `echo '{"conversation_id":"c-1","status":"SUCCESS","response":"\\n  ","usage":null}'` });
  assert.equal(empty.run(['verify', '--dir', empty.dir, '--issue', 'AGSAAS-9']).status, 1);
  const denied = setup(t, { agy: `echo '{"conversation_id":"c-1","status":"SUCCESS","response":"확인 못 함","denied_actions":[{"action":"command","display_name":"Bash"}]}'` });
  const d = denied.run(['verify', '--dir', denied.dir, '--issue', 'AGSAAS-9']);
  assert.equal(d.status, 1); assert.equal(d.out.status, 'blocked');
});

test('verify: 변경 내용(status·diff·새 파일)을 매번 브리프에 붙이고, 셸 금지를 알린다', t => {
  const { run, dir, git } = setup(t, { agy: AGY_OK });
  git('init', '-q'); fs.writeFileSync(path.join(dir, 'a.js'), 'old\n');
  git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'a.js'), 'new\n'); fs.writeFileSync(path.join(dir, 'b.js'), 'brand new\n');
  const first = run(['verify', '--dir', dir, '--issue', 'AGSAAS-10'], '검증하라');
  const sent = fs.readFileSync(path.join(first.out.log_dir, 'brief.md'), 'utf8');
  assert.match(sent, /^## 이 작업자에게만 \(아래 문서보다 우선\)\n[\s\S]*셸 명령\(git·빌드·테스트 포함\)을 한 번도 부르지 않는다[\s\S]*# 코드 검증/);
  assert.match(sent, /## 변경 내용\(래퍼 첨부/); assert.match(sent, /-old\n\+new/); assert.match(sent, /### 새 파일 b\.js\n```\nbrand new/);
  const second = run(['verify', '--dir', dir, '--issue', 'AGSAAS-10'], '다시 검증하라');
  const sent2 = fs.readFileSync(path.join(second.out.log_dir, 'brief.md'), 'utf8');
  assert.doesNotMatch(sent2, /# 코드 검증/); assert.match(sent2, /^다시 검증하라[\s\S]*-old\n\+new/);
});

test('verify: 바뀐 이름과 바뀐 파일을 가져오는 곳(이름을 바꾼 import 포함)을 호출부 후보로 붙인다', t => {
  const { run, dir, git } = setup(t, { agy: AGY_OK });
  git('init', '-q'); fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/price.mjs'), 'export function sum(xs) { return xs.reduce((a, b) => a + b, 0); }\n');
  fs.writeFileSync(path.join(dir, 'src/cart.mjs'), "import { sum as addAll } from './price.mjs';\nexport const total = items => addAll(items.map(i => i.price));\n");
  fs.writeFileSync(path.join(dir, 'src/report.mjs'), "import { sum } from './price.mjs';\nexport const line = xs => `합계 ${sum(xs)}`;\n");
  fs.writeFileSync(path.join(dir, 'src/other.mjs'), 'export const pricey = 1;\n');
  git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'src/price.mjs'), 'export function sum(xs) { if (!Array.isArray(xs)) throw new TypeError("배열이어야 한다"); return xs.reduce((a, b) => a + b, 0); }\n');
  const r = run(['verify', '--dir', dir], '검증하라');
  const sent = fs.readFileSync(path.join(r.out.log_dir, 'brief.md'), 'utf8');
  const sec = sent.split('## 호출부 후보(래퍼 첨부)')[1];
  assert.ok(sec, '호출부 후보 절이 있다');
  assert.match(sec, /### git grep -n -w sum\n```\n[\s\S]*src\/report\.mjs:2:/);
  assert.match(sec, /### src\/price\.mjs 를 가져오는 곳\n```\n[\s\S]*src\/cart\.mjs:1:import \{ sum as addAll \}/);
  assert.match(sec, /src\/report\.mjs:1:/);
  assert.doesNotMatch(sec, /other\.mjs/);
  assert.match(sent, /같은 정보는 브리프 끝의 「변경 내용\(래퍼 첨부\)」과 「호출부 후보\(래퍼 첨부\)」에 있고/);
});

test('verify: 함수 본문만 바뀌어도 둘러싼 함수 이름으로 호출부를 찾는다', t => {
  const { run, dir, git } = setup(t, { agy: AGY_OK });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'price.mjs'), 'export function sum(xs) {\n  let t = 0;\n  for (const x of xs) t += x;\n  return t;\n}\n');
  fs.writeFileSync(path.join(dir, 'cart.mjs'), "import { sum } from './price.mjs';\nexport const total = xs => sum(xs);\n");
  git('add', '.'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'price.mjs'), 'export function sum(xs) {\n  let t = 0;\n  for (const x of xs) t += x;\n  return Math.round(t);\n}\n');
  const r = run(['verify', '--dir', dir], '검증하라');
  const sent = fs.readFileSync(path.join(r.out.log_dir, 'brief.md'), 'utf8');
  assert.match(sent, /### git grep -n -w sum\n```\n[\s\S]*cart\.mjs:2:/);
});

// ---- 0.2.12: 전체 점검(workflow) 지적 반영 ----
const commitAll = (git, msg = 'init') => { git('add', '-A'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'com' + 'mit', '-q', '-m', msg); };

test('값을 받는 옵션이 마지막이면 2로 끝난다(멈추지 않는다)', t => {
  const { dir, base } = setup(t, { codex: CODEX_OK });
  const r = spawnSync('bash', [BIN, 'verify', '--dir', dir, '--model'], { input: 'x', encoding: 'utf8', timeout: 5000, env: { ...process.env, HOME: path.join(base, 'home') } });
  assert.equal(r.status, 2); assert.match(r.stderr, /--model 뒤에 값이 없다/);
});

test('CRLF 로 복사된 사본도 LF 로 바꿔 그대로 돈다', t => {
  const { dir, base } = setup(t, { codex: CODEX_OK });
  const root = path.join(base, 'plugin');
  for (const rel of ['skills/orchestrate/run-worker', 'skills/implement/SKILL.md', 'agents/verify.md']) {
    const src = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8').replace(/\r/g, '');
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), src.replace(/\n/g, '\r\n'));
  }
  const r = spawnSync('bash', [path.join(root, 'skills/orchestrate/run-worker'), 'implement', '--dir', dir], { input: '할 일', encoding: 'utf8', env: { ...process.env, HOME: path.join(base, 'home'), PATH: `${path.join(base, 'bin')}:${process.env.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  const brief = fs.readFileSync(path.join(out.log_dir, 'brief.md'), 'utf8');
  assert.doesNotMatch(brief, /\r/); assert.doesNotMatch(brief, /^name: implement/m);
});

test('--area 로 같은 작업 경로의 영역마다 대화를 따로 이어 간다', t => {
  const codex = `out=""; while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done; cat > /dev/null; n=$(cat "$HOME/n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$HOME/n"
echo '{"type":"thread.started","thread_id":"t-'$n'"}'; echo 결과 > "$out"`;
  const { run, dir, args } = setup(t, { codex });
  run(['implement', '--dir', dir, '--area', 'backend']);
  run(['implement', '--dir', dir, '--area', 'web']);
  run(['implement', '--dir', dir, '--area', 'backend']);
  const lines = args('codex').split('\n');
  assert.match(lines[1], /^exec -s workspace-write /);   // web 은 새 대화
  assert.match(lines[2], /^exec resume .+ t-1 -$/);      // backend 재작업은 backend 대화로
  assert.equal(setup(t, { codex: CODEX_OK }).run(['implement', '--dir', dir, '--area', 'a b']).status, 2);
});

test('같은 작업 경로에서 implement 가 돌고 있으면 두 번째는 2로 끝난다', t => {
  const slow = `cat > /dev/null; sleep 4; out=""; echo '{"type":"thread.started","thread_id":"t-9"}'`;
  const { dir, base } = setup(t, { codex: slow });
  const env = { ...process.env, HOME: path.join(base, 'home'), PATH: `${path.join(base, 'bin')}:${process.env.PATH}` };
  const { spawn } = require('node:child_process');
  const bf = path.join(base, 'brief.txt'); fs.writeFileSync(bf, '할 일');   // 표준 입력을 파일로(이벤트 루프가 막혀도 바로 읽히게)
  const p = spawn('bash', [BIN, 'implement', '--dir', dir], { env, stdio: [fs.openSync(bf, 'r'), 'pipe', 'pipe'] });
  spawnSync('sleep', ['1.5']);
  const second = spawnSync('bash', [BIN, 'implement', '--dir', dir, '--area', 'web'], { input: '할 일', encoding: 'utf8', env });
  let err1 = ''; p.stderr.on('data', d => { err1 += d; });
  return new Promise(res => p.on('exit', code => { assert.equal(second.status, 2, `first=${code} ${err1} second=${second.stderr}`); assert.match(second.stderr, /이미 돌고 있다/); res(); }));
});

test('공백이 든 파일 이름도 재작업 변경으로 센다', t => {
  const { run, dir, git } = setup(t, { codex: CODEX_OK.replace('echo 결과', 'echo 더 >> "a b.txt"; echo 결과') });
  git('init', '-q'); fs.writeFileSync(path.join(dir, 'a b.txt'), '처음\n'); commitAll(git);
  fs.appendFileSync(path.join(dir, 'a b.txt'), '이전 작업\n');
  const r = run(['implement', '--dir', dir]);
  assert.equal(r.status, 0, r.stderr); assert.equal(r.out.changed_files, 1);
});

test('이어 간 대화가 깨지면 기록을 지우고, 다음 호출은 새 대화다', t => {
  const codex = `out=""; resume=0; for a in "$@"; do [ "$a" = resume ] && resume=1; done; while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done; cat > /dev/null
if [ $resume = 1 ]; then echo 'thread not found' >&2; exit 1; fi; echo '{"type":"thread.started","thread_id":"t-1"}'; echo 결과 > "$out"`;
  const { run, dir, args } = setup(t, { codex });
  assert.equal(run(['implement', '--dir', dir]).status, 0);
  const broken = run(['implement', '--dir', dir]);
  assert.equal(broken.status, 1); assert.match(fs.readFileSync(path.join(broken.out.log_dir, 'cmd.txt'), 'utf8'), /resume_failed: yes/);
  run(['implement', '--dir', dir]);
  assert.match(args('codex').split('\n')[2], /^exec -s workspace-write /);
});

test('실패 분류: 타임스탬프·토큰 수 속 숫자에 속지 않고, 시간 초과를 먼저 본다', t => {
  const ts = setup(t, { codex: `cat > /dev/null; echo '2026-12-07T00:00:03.401215Z ERROR codex_core: boom' >&2; exit 1` });
  assert.equal(ts.run(['implement', '--dir', ts.dir]).out.status, 'failed');
  const big = setup(t, { agy: `echo '{"conversation_id":"","status":"ERROR","response":"","error":"prompt is too long: 140321 tokens"}'; exit 1` });
  assert.equal(big.run(['verify', '--dir', big.dir]).status, 1);
  const quota = setup(t, { codex: `cat > /dev/null; echo 'usage limit reached, resets_at 1765104012' >&2; exit 1` });
  assert.equal(quota.run(['implement', '--dir', quota.dir]).status, 3);
  const slow = setup(t, { codex: `cat > /dev/null; echo 'Unable to tunnel' >&2; exit 124` });
  const s = slow.run(['implement', '--dir', slow.dir]); assert.equal(s.status, 3); assert.equal(s.out.status, 'timeout');
});

test('쓰기 거부 판정: 작업 경로·/tmp 아래와 코드 속 글자는 거부로 치지 않는다', t => {
  const roll = (text) => `mkdir -p "$HOME/.codex/sessions/2026/12/07"; printf '%s\\n' '{"type":"response_item","payload":{"type":"function_call_output","output":"${text}"}}' > "$HOME/.codex/sessions/2026/12/07/rollout-2026-12-07T00-00-00-t-111.jsonl"`;
  const code = setup(t, { codex: CODEX_OK.replace('echo 결과', roll("grep -oE '[^ ]{1,200}: Read-only file system' x") + '; echo 결과') });
  assert.equal(code.run(['implement', '--dir', code.dir]).status, 0);
  const tmp = setup(t, { codex: CODEX_OK.replace('echo 결과', roll('touch: cannot touch /tmp/x/y: Read-only file system') + '; echo 결과') });
  assert.equal(tmp.run(['implement', '--dir', tmp.dir]).status, 0);
  const home = setup(t, { codex: CODEX_OK.replace('echo 결과', roll("mkdir: cannot create directory '/home/u/.gradle': Read-only file system") + '; echo 결과') });
  const h = home.run(['implement', '--dir', home.dir]); assert.equal(h.out.status, 'blocked');
  assert.match(fs.readFileSync(path.join(h.out.log_dir, 'blocked.txt'), 'utf8'), /^\/home\/u\/\.gradle: Read-only file system$/m);
});

test('verify: 브리프가 크면 파일로 넘기고, 잠금 파일 diff·한글 이름·하위 폴더를 다룬다', t => {
  const { run, dir, git, args } = setup(t, { agy: AGY_OK });
  git('init', '-q'); fs.mkdirSync(path.join(dir, 'web/src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web/pnpm-lock.yaml'), 'a: 1\n'); fs.writeFileSync(path.join(dir, 'web/src/화면.js'), 'x\n'); commitAll(git);
  fs.writeFileSync(path.join(dir, 'web/pnpm-lock.yaml'), 'b: 2\n'.repeat(5000)); fs.writeFileSync(path.join(dir, 'web/src/화면.js'), 'y\n');
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, `web/src/new${i}.js`), `export function f${i}() {}\n// ${'가'.repeat(9000)}\n`);
  const r = run(['verify', '--dir', path.join(dir, 'web')], '검증하라');
  assert.equal(r.status, 0, r.stderr);
  const sent = fs.readFileSync(path.join(r.out.log_dir, 'brief.md'), 'utf8');
  assert.doesNotMatch(sent, /b: 2/);                       // 잠금 파일 diff 는 빼고
  assert.match(sent, / M pnpm-lock\.yaml/);                // status 줄에는 남긴다
  assert.match(sent, /diff --git a\/src\/화면\.js/);         // 작업 경로 기준, 한글 그대로
  const a = args('agy');
  if (Buffer.byteLength(sent) > 100000) { assert.match(a, /--add-dir/); assert.doesNotMatch(a, /검증하라/); }
  else assert.doesNotMatch(a, /--add-dir/);
});

test('verify: 브리프가 100000바이트를 넘으면 agy 에는 파일 경로만 넘긴다', t => {
  const { run, dir, args } = setup(t, { agy: AGY_OK });
  const r = run(['verify', '--dir', dir], '계획 ' + '가'.repeat(40000));
  assert.equal(r.status, 0, r.stderr);
  const a = args('agy'); assert.match(a, /--add-dir/); assert.match(a, /brief\.md/); assert.ok(a.length < 2000);
  assert.match(fs.readFileSync(path.join(r.out.log_dir, 'cmd.txt'), 'utf8'), /--add-dir/);
});

test('verify: 들여쓴 메서드 본문만 바뀌어도 메서드 이름으로 찾고, if·for 줄은 이름으로 쓰지 않는다', t => {
  const { run, dir, git } = setup(t, { agy: AGY_OK });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'Cart.java'), 'public class Cart {\n    public int calcTotal(int a) {\n        int t = 0;\n        for (int i = 0; i < a; i++) {\n            t += i;\n        }\n        return t;\n    }\n}\n');
  fs.writeFileSync(path.join(dir, 'Use.java'), 'class Use { int x = new Cart().calcTotal(3); }\n');
  fs.writeFileSync(path.join(dir, 'c.mjs'), 'export class C {\n  total(items) {\n    let t = 0;\n    if (items) {\n      t = 1;\n    }\n    return t;\n  }\n}\n');
  commitAll(git);
  fs.writeFileSync(path.join(dir, 'Cart.java'), fs.readFileSync(path.join(dir, 'Cart.java'), 'utf8').replace('t += i;', 't += i * 2;'));
  fs.writeFileSync(path.join(dir, 'c.mjs'), fs.readFileSync(path.join(dir, 'c.mjs'), 'utf8').replace('t = 1;', 't = 2;'));
  const r = run(['verify', '--dir', dir], '검증하라');
  const sec = fs.readFileSync(path.join(r.out.log_dir, 'brief.md'), 'utf8').split('## 호출부 후보(래퍼 첨부)')[1];
  assert.match(sec, /### git grep -n -w calcTotal\n```\n[\s\S]*Use\.java:1:/);
  assert.match(sec, /### git grep -n -w total\n/);
  assert.doesNotMatch(sec, /### git grep -n -w (for|if)\n/);
});

// 작업자 찾기: PATH 밖에 설치된 작업자를 못 찾아 "사용 한도(3)"로 조용히 대체되던 일이 있었다.
// PATH 를 비우면 node 가 bash 를 못 찾으므로(특히 Windows) bash 는 절대경로로 부른다.
const BASH = process.platform === 'win32' ? spawnSync('bash', ['-c', 'cygpath -w "$(command -v bash)"'], { encoding: 'utf8' }).stdout.trim() : 'bash';
// 래퍼가 꼭 쓰는 도구(jq·git·timeout·sha1sum)가 있는 폴더만 PATH 에 둔다. 그 폴더에 작업자가 있으면 이 기기에서는 건너뛴다.
const TOOL_DIRS = [...new Set(['/usr/bin', '/bin', ...spawnSync('bash', ['-c', 'for t in jq git timeout sha1sum; do dirname "$(command -v $t)"; done'], { encoding: 'utf8' }).stdout.trim().split(/\s*\n/)])];
const bare = (t) => { // PATH·HOME 이 비어 있는 기기 흉내. 실제 기기의 설치 위치가 끼지 않게 한다.
  const s = setup(t, {}); const home = path.join(s.base, 'home');
  const env = { RUN_WORKER_CODEX_BIN: '', RUN_WORKER_AGY_BIN: '', RUN_WORKER_OS: 'linux', HOME: home, APPDATA: '', PATH: [path.join(s.base, 'bin'), ...TOOL_DIRS].join(':') };
  const go = (args, extra = {}) => { const r = spawnSync(BASH, [BIN, ...args], { input: '할 일', encoding: 'utf8', env: { ...process.env, ...env, ...extra } });
    let out = null; try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {} return { status: r.status, out, stderr: r.stderr, stdout: r.stdout }; };
  const fake = (p, body) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, `#!/usr/bin/env bash\necho "$@" >> "${p}.args"\n${body}\n`, { mode: 0o755 }); };
  return { ...s, home, go, fake };
};
const onSystem = n => spawnSync('bash', ['-c', `PATH='${TOOL_DIRS.join(':')}' command -v ${n}`]).status === 0;

test('작업자를 못 찾으면 부르지 않고 not_found(6), 찾아본 곳과 고치는 법을 알린다', t => {
  const b = bare(t);
  if (onSystem('codex') || onSystem('agy')) return t.skip('이 기기 /usr/bin 에 작업자가 있다');
  const m = b.go(['implement', '--dir', b.dir]);
  assert.equal(m.status, 6, m.stderr); assert.equal(m.out.status, 'not_found'); assert.equal(m.out.worker, 'codex');
  assert.match(m.stderr, /codex 를 못 찾았다/); assert.match(m.stderr, /RUN_WORKER_CODEX_BIN/); assert.match(m.stderr, /\.local\/bin\/codex/);
  const v = b.go(['verify', '--dir', b.dir]);
  assert.equal(v.status, 6); assert.match(v.stderr, /\.gemini\/bin\/agy/);
});

test('PATH 밖 알려진 위치(~/.gemini/bin/agy, ~/.local/bin/codex)에서 작업자를 찾는다', t => {
  const b = bare(t);
  b.fake(path.join(b.home, '.gemini/bin/agy'), AGY_OK);
  b.fake(path.join(b.home, '.local/bin/codex'), CODEX_OK);
  const v = b.go(['verify', '--dir', b.dir]);
  assert.equal(v.status, 0, v.stderr); assert.match(fs.readFileSync(path.join(v.out.log_dir, 'worker.txt'), 'utf8'), /\.gemini\/bin\/agy/);
  const i = b.go(['implement', '--dir', b.dir]);
  assert.equal(i.status, 0, i.stderr); assert.ok(fs.existsSync(path.join(b.home, '.local/bin/codex.args')));
});

test('RUN_WORKER_*_BIN 지정값이 PATH 보다 먼저고, 틀린 지정은 다른 곳으로 넘어가지 않고 not_found', t => {
  const b = bare(t);
  const mine = path.join(b.base, 'tools/my-agy'); b.fake(mine, AGY_OK);
  b.fake(path.join(b.base, 'bin/agy'), `echo PATH의 agy 가 불렸다 >&2; exit 9`);
  const v = b.go(['verify', '--dir', b.dir], { RUN_WORKER_AGY_BIN: mine });
  assert.equal(v.status, 0, v.stderr); assert.ok(fs.existsSync(mine + '.args'));
  const w = b.go(['verify', '--dir', b.dir], { RUN_WORKER_AGY_BIN: path.join(b.base, 'tools/없음') });
  assert.equal(w.status, 6); assert.match(w.stderr, /RUN_WORKER_AGY_BIN=.*실행 파일이 아니다/);
});

test('doctor: 작업자마다 찾은 경로·버전, 못 찾은 것은 찾아본 곳을 내고 6으로 끝난다', t => {
  const b = bare(t);
  if (onSystem('codex')) return t.skip('이 기기 /usr/bin 에 codex 가 있다');
  b.fake(path.join(b.home, '.gemini/bin/agy'), `echo 1.5.22`);
  const d = b.go(['doctor']);
  assert.equal(d.status, 6, d.stderr);
  assert.equal(d.out.agy.found, true); assert.equal(d.out.agy.version, '1.5.22'); assert.match(d.out.agy.path, /\.gemini\/bin\/agy$/);
  assert.equal(d.out.codex.found, false); assert.match(d.out.codex.searched, /^PATH, /);
  b.fake(path.join(b.home, '.local/bin/codex'), `echo codex-cli 9.9`);
  const ok = b.go(['doctor']); assert.equal(ok.status, 0); assert.equal(ok.out.codex.version, 'codex-cli 9.9');
});

test('Windows 에서는 인자 한도를 20000바이트로 낮춰, 32K 명령줄 한도에 걸리기 전에 파일로 넘긴다', t => {
  const { run, dir, args } = setup(t, { agy: AGY_OK });
  const brief = '계획 ' + '가'.repeat(10000);   // 약 30KB: Linux 는 인자로, Windows 는 파일로
  run(['verify', '--dir', dir, '--new'], brief);
  assert.doesNotMatch(args('agy').split('\n')[0], /--add-dir/);
  const w = run(['verify', '--dir', dir, '--new'], brief, { RUN_WORKER_OS: 'MINGW64_NT-10.0' });
  assert.equal(w.status, 0, w.stderr);
  assert.match(args('agy').split('\n')[1], /--add-dir/); assert.ok(args('agy').split('\n')[1].length < 2000);
});

test('implement: 승인 요청 없이(never) 돌리고, Windows 에서는 사용자 설정 대신 windows.sandbox 를 직접 넘긴다', t => {
  const { run, dir, args } = setup(t, { codex: CODEX_OK });
  run(['implement', '--dir', dir, '--new']);
  assert.match(args('codex').split('\n')[0], /-c approval_policy="never"/); assert.doesNotMatch(args('codex'), /windows\.sandbox/);
  run(['implement', '--dir', dir, '--new'], '할 일', { RUN_WORKER_OS: 'MINGW64_NT-10.0' });
  assert.match(args('codex').split('\n')[1], /-c approval_policy="never" -c windows\.sandbox="elevated" -C /);
  run(['implement', '--dir', dir], '할 일', { RUN_WORKER_OS: 'MINGW64_NT-10.0', RUN_WORKER_CODEX_WINDOWS_SANDBOX: 'unelevated' });
  assert.match(args('codex').split('\n')[2], /^exec resume .*-c windows\.sandbox="unelevated" -o /);
});
