# AgentOTP

**給 AI agent 用的兩步驟驗證碼，每次都由你在手機上核准。**

agent 登入網站時被要求輸入驗證碼，就透過 MCP 或 REST 向 AgentOTP 要。你的手機會收到推播，上面寫著 agent 要碼的理由，
用 Face ID 按一下，這一組碼才會給它。agent 只看得到你指定的帳號，每次取碼都有紀錄。

它是自己架的 TOTP 保險箱，跑在 Cloudflare Workers 免費方案；人用的網頁 App 只能用 Passkey 登入。

![AI agent 附上理由向 AgentOTP 要 GitHub 的驗證碼，手機顯示這個請求，擁有者用 Passkey 允許後，agent 拿到驗證碼（示範畫面為英文介面）](docs/demo.gif)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kuanlinb/agentotp)

**按下去之前，先準備好根金鑰。** 部署頁面會在 `AGENTOTP_SECRET` 欄位問你要它；部署完成後，你要在新網站上再貼一次，
才會成為管理員。請把它存進密碼管理器：弄丟的話，保險箱裡的驗證碼就解不開了。

<details>
<summary><b>四種產生方式：</b>用瀏覽器、在 Mac 上、在 Windows 上，或用密碼管理器</summary>

選一種就好，每一種都會產生 32 個隨機 bytes。產生之後，先存進密碼管理器的新項目，再貼到部署頁面的 `AGENTOTP_SECRET` 欄位。

1. **用瀏覽器（最簡單）：** 打開[產生器網頁](https://kuanlinb.github.io/agentotp/secret/?lang=zh)，按「複製」。金鑰在你的瀏覽器裡產生，網頁不會傳送任何資料（[原始碼](docs/secret/)）。
2. **在 Mac 上：** 按 <kbd>Cmd</kbd>+<kbd>空白鍵</kbd>，輸入 `Terminal`（終端機），按 <kbd>Return</kbd>。貼上下面這一行，再按 <kbd>Return</kbd>。
   畫面上不會顯示任何東西，金鑰已經在剪貼簿裡了。

   ```bash
   openssl rand -base64 32 | pbcopy
   ```

3. **在 Windows 上：** 按 <kbd>Windows</kbd> 鍵，輸入 `PowerShell`，按 <kbd>Enter</kbd>。按右鍵貼上下面這一行，再按 <kbd>Enter</kbd>。
   畫面上不會顯示任何東西，金鑰已經在剪貼簿裡了。

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
   ```

4. **用密碼管理器：** 新增一組 43 個字元以上、只有英文字母和數字的密碼（把符號關掉）。

Linux 可以用 `openssl rand -base64 32`，會直接印出一組。

</details>

[English](README.md) · [部署說明（英文）](docs/deploy.md) · [威脅模型（英文）](THREAT_MODEL.md) · [備份與換金鑰（英文）](docs/backup.md) · [資安回報](SECURITY.md)

## 功能

**給人用的網頁 App**（可以安裝；iPhone 加入主畫面後就像一般 App）

- 只用 Passkey 登入（Face ID、Touch ID、Windows Hello、密碼管理器），沒有密碼，邀請制。
- 驗證碼、倒數圓環、點一下複製、搜尋，介面有英文和繁體中文。
- 加帳號的方式：相機掃 QR、上傳截圖、貼上 `otpauth://` 網址、手動輸入，也支援 Google Authenticator 的匯出 QR。
- 每個人有自己的保險箱。可以把單一帳號分享給別人，對方接受後才生效，而且只看得到碼，看不到金鑰。
- 隨時可以匯出：加密備份檔、Google Authenticator 匯入用的 QR、純文字 `otpauth://` 清單。離線解密腳本只需要 Node.js。

**給 AI agent**

- 遠端 MCP：`https://<你的網址>/mcp`，用 OAuth 連（claude.ai、Claude App、Claude Code 等 MCP 用戶端），或用固定的 `abx_…` token。
- REST：`GET /api/v1/accounts`、`GET /api/v1/code?query=github`，標頭帶 `Authorization: Bearer abx_…`。
- 每個連線只看得到你選的帳號，每次取碼都寫進「紀錄」。

**核准**

- 帳號可以設成「AI 取碼前先問我」。agent 一要碼，手機就收到推播，上面有 agent 自己說的理由；你用 Passkey 允許才放行。
- 可以只允許這一次，或允許 15 分鐘、1 小時、8 小時、永遠。授權和連線隨時可以撤銷。
- 也可以讓指定帳號每次被 agent 讀取時都通知你。

## Agent API

```bash
curl -H "Authorization: Bearer abx_..." \
  "https://<你的網址>/api/v1/code?query=github&reason=deploy%20PR%2012&wait_seconds=20&min_validity_seconds=10"
```

| 參數 | 範圍 | 意思 |
|---|---|---|
| `query` | | 帳號 id、完整標籤，或發行者／標籤的部分字串 |
| `reason` | 短文字 | 需要核准時顯示給你看，會標示成「未經驗證的文字」 |
| `wait_seconds` | 0–25，預設 20 | 等你核准最多等幾秒才回傳 |
| `min_validity_seconds` | 0–20，預設 0 | 目前的碼剩不到這麼多秒，就等下一組 |

回傳有兩種：`status: "ok"`，附 `code`、`expires_in`、`next_code`；或 `status: "pending_approval"`（HTTP 202，帶 `Retry-After` 標頭），附 `approval_id` 和 `retry_after_seconds`。
等待核准不是錯誤，過 `retry_after_seconds` 秒用同樣的參數再叫一次就好。MCP 的 `list_2fa_accounts`、`get_2fa_code` 兩個工具參數和回傳欄位都一樣。

## 和其他做法比較

| | AgentOTP | 手機驗證器 App（Google Authenticator、Aegis、2FAS） | 有 TOTP 的密碼管理器（1Password、Bitwarden） | 自架的 TOTP 網頁 App（例如 2FAuth） |
|---|---|---|---|---|
| 跑在哪裡 | 你的 Cloudflare 帳號，免費方案 | 你的手機 | 廠商的雲端，或你的伺服器 | 你的伺服器（PHP 加資料庫） |
| 登入方式 | 只有 Passkey | 手機解鎖 | 主密碼和／或 Passkey | 密碼，可加 WebAuthn |
| AI agent 能不能用 | MCP（OAuth）和 REST，每個連線限定帳號 | 不能 | CLI、服務帳號 | REST API |
| agent 每次取碼要手機核准 | 可以，逐帳號設定，可給限時授權 | 沒有 | 沒有 | 沒有 |
| 存密碼 | 不存 | 不存 | 存 | 不存 |
| 費用 | 免費方案 | 免費 | 有付費方案 | 免費，另付主機費 |

依據 2026 年 11 月的公開文件。有寫錯的地方，歡迎開 issue 指正。

## 限制

- **免費方案的 CPU**：每個請求只有 10 毫秒 CPU。打開保險箱頁面時要解密每個帳號並算碼，大約撐到**每人 150 個帳號**；再多頁面可能因為超過 CPU 上限而失敗。
- **免費方案每日額度**（10 萬次請求，D1、KV 寫入上限）可能被大量請求灌爆，服務會停到 UTC 午夜。這是服務中斷，不會外洩資料。
- **OAuth 用戶端註冊**（Dynamic Client Registration）每個 IP（IPv6 以 /48 計）每天 5 個，整個站每天 100 個。整站上限可以用 `DCR_DAILY_LIMIT` 調整，設成 `0` 就關掉註冊。
- **MCP 版本**：支援 `2026-07-28`（沒有 `initialize`，版本放在每個請求的 `_meta`），也支援舊版握手 `2025-11-25`、`2025-06-18`、`2025-03-26`。
- **agent 取碼上限**：每個連線每分鐘 20 次、每天 500 次；核准請求每個連線每天 30 次。
- **只支援 TOTP**：沒有 HOTP、Steam Guard，不存密碼，沒有離線模式。
- **一個站只有一個網址**：Passkey 綁網域。設定完成後，其他網址的 GET 會轉回正式網址，其他請求回 HTTP 421。
- **iPhone 推播**要 iOS 16.4 以上，而且要先把 App 加入主畫面。
- **沒有經過專業資安稽核**。請先看[威脅模型](THREAT_MODEL.md)：能控制 Cloudflare 帳號的人，就讀得到所有金鑰。

## 部署

詳細步驟在 [docs/deploy.md](docs/deploy.md)。簡單版：

1. 按上面的 **Deploy to Cloudflare**。Cloudflare 會把程式碼複製到你的 GitHub 帳號、建好 D1 資料庫和 KV，然後只問一個 secret：`AGENTOTP_SECRET`。四種產生方式列在上面部署按鈕的下方。**這把根金鑰一定要另外存進密碼管理器。**
2. 建置完成後，Cloudflare 會停在建置紀錄的畫面。紀錄最後幾行寫著「AgentOTP is deployed」和你的網站網址 `https://<Worker 名稱>.<你的子網域>.workers.dev/`。打開它，在設定頁貼上根金鑰，再建立你的 Passkey。根金鑰只在瀏覽器裡使用，送出去的只有 HMAC 證明。
3. 在「設定」邀請其他人，在「AI 連線」頁連接 agent。

用指令部署：

```bash
npm ci
npx wrangler login
npx wrangler secret put AGENTOTP_SECRET   # 貼上根金鑰（產生方式見 docs/deploy.md）
npm run deploy                           # 打包；第一次會建立 D1 和 KV，並套用資料表
```

## 開發

```bash
npm ci
npm run dev:setup          # 產生 .dev.vars（測試用根金鑰和 TEST_MODE=1）
npm run dev                # http://localhost:5173
npm run typecheck && npm test
npm run e2e                # 清空本機資料庫、啟動 Vite，跑瀏覽器端到端測試和 MCP SDK 測試
```

貢獻方式見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 授權

[Apache-2.0](LICENSE)
