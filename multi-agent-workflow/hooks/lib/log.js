// 하네스 공용 로거 (node hook 용). log.sh 와 동일한 스키마로 기록한다.
//   {ts, session, hook, event, tool, result, ms, detail}
// result 값의 의미는 log.sh 주석 참조.
// 로깅 실패가 hook 본 기능을 막지 않도록 모든 오류를 삼킨다.

const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = path.join(os.homedir(), ".claude-harness");
const FILE = path.join(DIR, "events.jsonl");
const MAX = 20 * 1024 * 1024;

// bash 쪽 `date -Is` 와 같은 형식(로컬 시각 + 오프셋)으로 맞춘다.
// 형식이 다르면 두 로거의 기록이 사전순 정렬에서 뒤섞인다.
function localIso(d) {
    const p2 = (n) => String(n).padStart(2, "0");
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? "+" : "-";
    const oh = p2(Math.floor(Math.abs(off) / 60));
    const om = p2(Math.abs(off) % 60);
    return (
        d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + "T" +
        p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()) +
        sign + oh + ":" + om
    );
}

function hlog(entry) {
    try {
        fs.mkdirSync(DIR, { recursive: true });

        try {
            if (fs.statSync(FILE).size > MAX) {
                const stamp = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
                fs.renameSync(FILE, path.join(DIR, "events-" + stamp + ".jsonl"));
            }
        } catch (e) {
            /* 파일이 없으면 그냥 진행 */
        }

        const row = {
            ts: localIso(new Date()),
            session: entry.session || "unknown",
            hook: entry.hook,
            event: entry.event || "",
            tool: entry.tool || "",
            result: entry.result,
            ms: entry.ms || 0,
            detail: entry.detail === undefined ? null : entry.detail,
        };

        fs.appendFileSync(FILE, JSON.stringify(row) + String.fromCharCode(10));
    } catch (e) {
        /* 로깅 실패는 무시 */
    }
}

module.exports = { hlog };
