// Renders docs/demo.gif from the screens and API response saved by capture.mjs.
// Every frame is drawn from a time value, so the output is the same on every run.
// Usage: node scripts/demo/render.mjs   (needs ffmpeg on PATH)
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";

const IN = "test-results/demo";
const FRAMES = `${IN}/frames`;
const FPS = 12;
const DURATION = 20;
const W = 1200, H = 675;

const cap = JSON.parse(readFileSync(`${IN}/capture.json`, "utf8"));
const out = cap.result.body.result.structuredContent;
const args = cap.call.arguments;
const img = (f) => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

// Same text the Worker sends (worker/i18n/push.ts, approval, English)
const push = { title: `AI wants the code for "GitHub"`, body: "Alex's AI (Coding agent) is waiting for you. Tap within 5 minutes to allow or deny." };

const PHONE_W = 390, SCALE = PHONE_W / 390;
const tap = { x: (cap.allowButton.x + cap.allowButton.width / 2) * SCALE, y: (cap.allowButton.y + cap.allowButton.height / 2) * SCALE };

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: ${W}px; height: ${H}px; background: #f2f4f7; font-family: "Segoe UI", system-ui, sans-serif; color: #14213d; overflow: hidden; }
  .left { position: absolute; left: 48px; top: 44px; width: 640px; }
  .step { font-size: 15px; font-weight: 600; color: #1d3a6e; letter-spacing: .04em; text-transform: uppercase; height: 20px; }
  .cap { font-size: 32px; font-weight: 700; line-height: 1.2; margin-top: 8px; height: 84px; }
  .term { margin-top: 18px; background: #fff; border: 1px solid #d7dce5; border-radius: 14px; box-shadow: 0 6px 24px rgba(20,33,61,.08); overflow: hidden; }
  .bar { padding: 12px 18px; border-bottom: 1px solid #e6e9ef; font-size: 14px; color: #5b6475; display: flex; gap: 8px; align-items: center; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: #d7dce5; }
  .code { font-family: "Cascadia Mono", Consolas, monospace; font-size: 17px; line-height: 1.75; padding: 16px 20px 20px; min-height: 290px; white-space: pre; }
  .k { color: #5b6475; } .s { color: #8a4b0f; } .ok { color: #1a7f45; font-weight: 700; } .wait { color: #8a6d1d; }
  .big { font-size: 26px; font-weight: 700; letter-spacing: .12em; color: #14213d; }
  .foot { position: absolute; left: 48px; bottom: 34px; font-size: 16px; color: #5b6475; }
  .phone { position: absolute; right: 48px; top: 14px; width: ${PHONE_W + 20}px; height: 661px; border-radius: 40px; border-bottom-left-radius: 0; border-bottom-right-radius: 0; background: #14213d; padding: 10px; }
  .screen { position: relative; width: ${PHONE_W}px; height: 651px; border-radius: 30px 30px 0 0; overflow: hidden; background: #f2f4f7; }
  .screen img.s { position: absolute; left: 0; top: 0; width: ${PHONE_W}px; }
  .note { position: absolute; left: 10px; right: 10px; top: 14px; background: rgba(255,255,255,.97); border-radius: 18px; padding: 12px 14px; box-shadow: 0 8px 28px rgba(20,33,61,.25); font-size: 13px; line-height: 1.35; }
  .note .h { display: flex; align-items: center; gap: 8px; color: #5b6475; font-size: 12px; margin-bottom: 4px; }
  .note .h img { width: 20px; height: 20px; border-radius: 5px; }
  .note b { display: block; font-size: 14px; color: #14213d; }
  .ripple { position: absolute; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%; background: rgba(29,58,110,.35); border: 3px solid rgba(29,58,110,.8); }
  .end { position: absolute; inset: 0; background: #f2f4f7; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }
  .end img { width: 96px; height: 96px; border-radius: 22px; }
  .end h1 { font-size: 46px; } .end p { font-size: 24px; color: #3b4558; } .end small { font-size: 18px; color: #5b6475; }
</style></head><body>
  <div class="left">
    <div class="step" id="step"></div>
    <div class="cap" id="cap"></div>
    <div class="term"><div class="bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span>&nbsp;AI agent · MCP tool call</div><div class="code" id="code"></div></div>
  </div>
  <div class="foot">Real screens and responses from a local AgentOTP instance with test accounts.</div>
  <div class="phone"><div class="screen">
    <img class="s" id="s1" src="${img(`${IN}/1-vault.png`)}">
    <img class="s" id="s3" src="${img(`${IN}/3-approve.png`)}">
    <img class="s" id="s4" src="${img(`${IN}/4-approved.png`)}">
    <div class="note" id="note"><div class="h"><img src="${img("web/public/icon-192.png")}">AgentOTP · now</div><b>${esc(push.title)}</b>${esc(push.body)}</div>
    <div class="ripple" id="ripple" style="left:${tap.x}px; top:${tap.y}px"></div>
  </div></div>
  <div class="end" id="end">
    <img src="${img("web/public/icon-512.png")}">
    <h1>AgentOTP</h1>
    <p>2FA codes for AI agents, approved on your phone.</p>
    <small>Self-hosted on the Cloudflare Workers free plan · github.com/kuanlinb/agentotp</small>
  </div>
<script>
  const A = ${JSON.stringify({ query: args.query, reason: args.reason, code: out.code, expires: out.expires_in, waited: out.waited_seconds, approval: out.approval })};
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const fade = (t, a, d = 0.35) => clamp((t - a) / d);
  const steps = [
    [0, "Step 1", "Your AI agent needs a 2FA code"],
    [4, "Step 2", "Your phone shows who asks, and why"],
    [7.5, "Step 3", "Check it, then allow it with your passkey"],
    [11.5, "Step 4", "The agent gets exactly that code"],
  ];
  const call = 'get_2fa_code\\n  <span class="k">query:</span>  <span class="s">"' + A.query + '"</span>\\n  <span class="k">reason:</span> <span class="s">"' + A.reason + '"</span>';
  const callPlain = 'get_2fa_code\\n  query:  "' + A.query + '"\\n  reason: "' + A.reason + '"';
  window.draw = (t) => {
    const st = steps.filter((s) => t >= s[0]).pop();
    document.getElementById("step").textContent = st[1];
    document.getElementById("cap").textContent = st[2];
    // Typing the call, then waiting, then the result
    const typed = Math.floor(clamp((t - 0.4) / 2.2) * callPlain.length);
    let code = typed >= callPlain.length ? call : callPlain.slice(0, typed).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    if (t >= 3 && t < 12) code += '\\n\\n<span class="wait">⏳ waiting for Alex to approve' + ".".repeat(1 + (Math.floor(t * 2) % 3)) + "</span>";
    if (t >= 12) code += '\\n\\n<span class="ok">✓ status: ok</span>  <span class="k">approval: ' + A.approval + '</span>';
    if (t >= 12.6) code += '\\n  <span class="k">code:</span> <span class="big">' + A.code + "</span>";
    if (t >= 13.2) code += '\\n  <span class="k">valid for ' + A.expires + "s · waited " + A.waited + "s for you</span>";
    document.getElementById("code").innerHTML = code;
    // Phone screens
    document.getElementById("s3").style.opacity = fade(t, 7.5);
    document.getElementById("s4").style.opacity = fade(t, 10.9);
    const n = document.getElementById("note");
    const inN = clamp((t - 4.2) / 0.4), outN = clamp((t - 7.3) / 0.3);
    n.style.transform = "translateY(" + (-140 * (1 - inN) - 140 * outN) + "px)";
    n.style.opacity = inN * (1 - outN);
    const r = document.getElementById("ripple"), rt = t - 10.2;
    r.style.opacity = rt >= 0 && rt < 0.7 ? 1 - rt / 0.7 : 0;
    r.style.transform = "scale(" + (0.6 + Math.max(0, rt) * 0.8) + ")";
    document.getElementById("end").style.opacity = fade(t, 16.2, 0.5);
  };
</script></body></html>`;

rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
const total = FPS * DURATION;
for (let i = 0; i < total; i++) {
  await page.evaluate((t) => window.draw(t), i / FPS);
  await page.screenshot({ path: `${FRAMES}/${String(i).padStart(4, "0")}.png` });
}
await browser.close();

mkdirSync("docs", { recursive: true });
const ff = (a) => { const r = spawnSync("ffmpeg", ["-loglevel", "error", "-y", ...a], { stdio: "inherit" }); if (r.status !== 0) throw new Error("ffmpeg failed"); };
const scale = "scale=1000:-1:flags=lanczos";
ff(["-framerate", String(FPS), "-i", `${FRAMES}/%04d.png`, "-vf", `${scale},palettegen=max_colors=128:stats_mode=diff`, `${IN}/palette.png`]);
ff(["-framerate", String(FPS), "-i", `${FRAMES}/%04d.png`, "-i", `${IN}/palette.png`, "-lavfi", `${scale}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, "docs/demo.gif"]);
console.log(`docs/demo.gif from ${total} frames`);
