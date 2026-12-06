// 分析 `wrangler tail --format json` 的輸出：每個請求的結果與 CPU 時間（免費方案上限 10 ms）
import { readFileSync } from "node:fs";

const raw = readFileSync(process.argv[2] || "test-results/tail.jsonl", "utf8");
const objs = [];
let depth = 0, buf = "", inStr = false, esc = false;
for (const ch of raw) {
  buf += ch;
  if (inStr) {
    if (esc) esc = false;
    else if (ch === "\\") esc = true;
    else if (ch === '"') inStr = false;
    continue;
  }
  if (ch === '"') inStr = true;
  else if (ch === "{") depth++;
  else if (ch === "}") {
    depth--;
    if (depth === 0) {
      try { objs.push(JSON.parse(buf.trim())); } catch { /* 略過不完整的 */ }
      buf = "";
    }
  }
}
const outcomes = {};
const cpu = [];
const slow = [];
for (const o of objs) {
  outcomes[o.outcome] = (outcomes[o.outcome] || 0) + 1;
  const c = o.cpuTime ?? o.event?.cpuTime;
  if (typeof c === "number") {
    cpu.push(c);
    const url = o.event?.request?.url;
    if (c > 5) slow.push(`${c}ms ${o.event?.request?.method} ${url ? new URL(url).pathname : "(cron)"}`);
  }
}
cpu.sort((a, b) => a - b);
console.log("requests", objs.length, "outcomes", JSON.stringify(outcomes));
if (cpu.length) {
  console.log("cpuTime ms  median", cpu[cpu.length >> 1], " p95", cpu[Math.floor(cpu.length * 0.95)], " max", cpu[cpu.length - 1]);
} else {
  console.log("沒有 cpuTime 欄位；第一筆的欄位：", Object.keys(objs[0] || {}).join(","));
}
console.log("超過 5 ms：", slow.length ? "\n  " + slow.join("\n  ") : "無");
