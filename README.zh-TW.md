# AgentOTP

**給 AI agent 用的兩步驟驗證碼，每次都由你在手機上核准。**

agent 登入網站時被要求輸入驗證碼，就透過 MCP 或 REST 向 AgentOTP 要。你的手機會收到推播，點開就看得到 agent 要碼的理由，
用 Face ID 允許或直接拒絕。agent 只看得到你指定的帳號，每次取碼都有紀錄。

它是自己架的 TOTP 保險箱，跑在 Cloudflare Workers 免費方案；人用的網頁 App 只能用 Passkey 登入。

![AI agent 附上理由向 AgentOTP 要 GitHub 的驗證碼，手機顯示這個請求，擁有者用 Passkey 允許後，agent 拿到驗證碼（示範畫面為英文介面）](docs/demo.gif)

[English](README.md) · [部署說明（英文，完整版）](docs/deploy.md) · [威脅模型（英文）](THREAT_MODEL.md) · [備份與換金鑰（英文）](docs/backup.md) · [資安回報](SECURITY.md)

## 開始使用

**需要準備：** 免費的 Cloudflare 帳號（不用信用卡）、GitHub 帳號、密碼管理器，還有你要拿來核准的手機。大約 10 分鐘。
開始前，先替 Cloudflare 和 GitHub 帳號設好 Passkey（通行密鑰）或兩步驟驗證：誰控制了這兩個帳號，誰就控制了你的保險箱。

**1. 產生根金鑰，先存進密碼管理器。** 它是保險箱唯一的鑰匙：第 2 步要貼到 Cloudflare，第 3 步要在新網站上再貼一次。
弄丟的話，保險箱裡的驗證碼就救不回來；別人拿到的話，可以接管你的網站。請當成主密碼保管，不要貼到聊天室或 issue 裡。

<details>
<summary><b>四種產生方式：</b>用瀏覽器、在 Mac 上、在 Windows 上，或用密碼管理器</summary>

選一種就好，產生後存進密碼管理器的新項目，例如「AgentOTP 根金鑰」。

1. **用瀏覽器（最簡單）：** 打開[產生器網頁](https://kuanlinb.github.io/agentotp/secret/?lang=zh)，按「複製」。金鑰在你的瀏覽器裡產生，網頁不會傳送任何資料（[原始碼](docs/secret/)）。
2. **在 Mac 上：** 按 <kbd>Cmd</kbd>+<kbd>空白鍵</kbd>，輸入 `Terminal`（終端機），按 <kbd>Return</kbd>。貼上下面這一行，再按 <kbd>Return</kbd>。
   畫面上不會顯示任何東西，金鑰已經在剪貼簿裡了。

   ```bash
   openssl rand -base64 32 | pbcopy
   ```

3. **在 Windows 上：** 按 <kbd>Windows</kbd> 鍵，輸入 `PowerShell`，按 <kbd>Enter</kbd>。用 <kbd>Ctrl</kbd>+<kbd>V</kbd> 貼上下面這一行，再按 <kbd>Enter</kbd>。
   畫面上不會顯示任何東西，金鑰已經在剪貼簿裡了。

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
   ```

4. **用密碼管理器：** 產生一組 43 個字元以上的新密碼。

Linux 可以用 `openssl rand -base64 32`，會直接印出一組。存好之後，隨便複製一段別的文字，把金鑰從剪貼簿蓋掉（剪貼簿歷程和同步功能可能會留著它）。

</details>

**2. 部署。** 按下面的按鈕，登入 Cloudflare。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kuanlinb/agentotp)

第一次用時，Cloudflare 會請你在 GitHub 帳號安裝它的 App，請按允許。它要靠這個幫你建立 repo 的副本，並在副本有變動時重新部署網站。
在 Cloudflare 的頁面上，把根金鑰貼進 `AGENTOTP_SECRET`，其他欄位都不用動。特別注意不要打開 **Protect with Cloudflare Access**，
它會把你的 AI 擋在外面。如果你的 GitHub 已經有叫 `agentotp` 的 repo（例如 fork 過），要把最上面的 repo 名稱改掉。
每個欄位的說明見下方「[Cloudflare 頁面的欄位](#cloudflare-頁面的欄位)」。

**3. 打開你的網站，成為管理員。** 建置完成後，Cloudflare 會停在建置紀錄的畫面。紀錄接近結尾、用 `====` 框起來的那段寫著
「AgentOTP is deployed」和你的網址 `https://<名稱>.<你的子網域>.workers.dev`，`<名稱>` 就是 Cloudflare 頁面上的 Worker 名稱。在能貼上根金鑰的裝置上打開它（直接用現在這台電腦就可以），
貼上根金鑰，建立 Passkey。別人搶先打開也沒用：沒有根金鑰，設定頁不會讓他繼續。想用自己的網域的話，那個網域要已經放在你的 Cloudflare 帳號，而且要在這一步之前設定好
（見[部署說明的 Custom domain](docs/deploy.md#custom-domain)），因為 Passkey 會綁在你設定時用的網址上。

**4. 加入手機、安裝 App、打開通知。** 如果你是在電腦上設定的，在電腦打開「設定」→「Passkey」→「加入手機」，用你要拿來核准的手機掃 QR code，
手機就會有自己的 Passkey。iPhone（iOS 16.4 以上）：用 Safari 按「分享」（iOS 26 要先點「⋯」）→「加入主畫面」，再從主畫面打開 AgentOTP，
在 App 的「設定」分頁打開通知。Android 和電腦：用瀏覽器的「安裝」按鈕。

**5. 新增帳號、連接 AI。** App 裡的保險箱頁面會一步一步帶你做。

**之後要更新：** Cloudflare 幫你建的 repo 是複製的，不是 fork，所以 GitHub 上沒有「Sync fork」可以按。請到你那份 repo →
**Actions** → **Update AgentOTP** → **Run workflow**，Cloudflare 會自動重新部署。想在有新版時收到通知，到本專案按
**Watch → Custom → Releases**。細節見 [docs/deploy.md](docs/deploy.md#updating)。

### Cloudflare 頁面的欄位

| 頁面上的欄位 | 怎麼做 |
|---|---|
| Worker 名稱（專案名稱） | 會變成網址的開頭：`https://<名稱>.<你的子網域>.workers.dev`。維持 `agentotp` 或改成你要的。 |
| Git account、repo 名稱 | 用預設名稱就好。除非你的帳號已經有同名的 repo（例如 fork 過 AgentOTP），那就換一個名字。 |
| Create private Git repository | 勾不勾都可以，repo 裡沒有任何秘密。勾了就只有你看得到。 |
| KV namespace、D1 database 的「new」 | 維持「new」，Cloudflare 會自動建立。 |
| Enable read replication | 不用打開。 |
| `AGENTOTP_SECRET` | 貼上第 1 步的根金鑰。 |
| `RP_NAME` | 選填。Passkey 提示視窗上顯示的名稱，維持 `AgentOTP` 或改成你喜歡的。 |
| Enable Preview builds | 不用打開。 |
| Protect with Cloudflare Access | **不要打開。** 它會在整個網站前面加一層 Cloudflare 登入頁，AI 的 MCP 和 REST 請求都會被擋掉。 |
| Advanced settings（建置和部署指令） | 不要改，維持 `npm run build` 和 `npm run deploy`。 |

### 部署失敗怎麼辦

- **出現「Cloudflare could not create the Git repository」**：通常是你的 GitHub 已經有同名的 repo。把頁面最上面的 repo 名稱改掉再試一次。
- **建置紀錄最後寫著「The migrations failed, so nothing was deployed」，上面的錯誤是「The database … could not be found」和代碼 7404**
  （2.3.0 和更早的版本是「D1 binding 'DB' references database '…' which was not found」）：Cloudflare 交給建置的是一個不存在的資料庫，
  我們遇過在出錯後、同一頁重試時發生。失敗那次已經在你的 GitHub 建了 repo，所以重試前先刪掉它（GitHub 上那個新 repo → Settings →
  Delete this repository），不然會撞名；或是重試時換一個 repo 名稱。然後關掉分頁，從部署按鈕重新開始。其他留下的東西可以刪掉，
  也可以不管，放著不會壞，也不會收費：Cloudflare 後台 Workers & Pages → 那個 Worker → Settings → Delete；
  Storage & databases → Workers KV → 那個 namespace → Delete。
- **網站打開後說根金鑰沒設定或格式不對**：照畫面上的步驟，到 Cloudflare 把 `AGENTOTP_SECRET` 換成正確的。設定完成之前換金鑰，不會遺失任何資料。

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
- 每個連線只看得到你選的帳號。每次給出驗證碼都寫進「紀錄」；等你核准的請求只記一次；還沒問你就被擋下的（找不到帳號、次數太多）會合併，每個連線每分鐘最多記一筆。

**核准**

- 帳號可以設成「AI 取碼前先問我」。agent 一要碼，手機就收到推播，點開看得到 agent 自己說的理由；你用 Passkey 允許才放行。每次允許只算你看到的那個理由；不過 agent 帶著那個請求的 `approval_id` 重試時，理由可以換個說法。
- 可以只允許這一次，或允許 15 分鐘、1 小時、8 小時、永遠。授權和連線隨時可以撤銷。
- 也可以讓指定帳號在 agent 沒經過你允許就拿到碼時通知你：同一個連線、同一個帳號，每 10 分鐘一個時段，每個時段最多通知一次。

## Agent API

```bash
curl -H "Authorization: Bearer abx_..." \
  "https://<你的網址>/api/v1/code?query=github&reason=deploy%20PR%2012&wait_seconds=20&min_validity_seconds=10"
```

| 參數 | 範圍 | 意思 |
|---|---|---|
| `query` | | 帳號 id、完整標籤，或發行者／標籤的部分字串 |
| `reason` | 最多 200 字 | 需要核准時顯示給你看，會標示成「未經驗證的文字」。理由不同就要另外核准；超過 200 字會被拒絕 |
| `approval_id` | 上一次回傳的值 | 收到 `pending_approval` 後再叫一次時帶上：只看那一個請求的結果，就算理由換了說法也一樣 |
| `wait_seconds` | 0–25，預設 20 | 等你核准最多等幾秒才回傳 |
| `min_validity_seconds` | 0–20，預設 0；單次核准後預設 10 | 目前的碼剩不到這麼多秒，就等下一組 |

回傳有兩種：`status: "ok"`，附 `code`、`expires_in`、`next_code`；或 `status: "pending_approval"`（HTTP 202，帶 `Retry-After` 標頭），附 `approval_id` 和 `retry_after_seconds`。
等待核准不是錯誤，過 `retry_after_seconds` 秒，用同樣的參數加上 `approval_id` 再叫一次就好。
如果你只允許了這一次（`approval: "approved"`），就不會附 `next_code`：允許一次只給一組碼。MCP 的 `list_2fa_accounts`、`get_2fa_code` 兩個工具參數和回傳欄位都一樣。

## 和其他做法比較

| | AgentOTP | 手機驗證器 App | 1Password | Bitwarden | 2FAuth |
|---|---|---|---|---|---|
| 跑在哪裡 | 你的 Cloudflare 帳號 | 你的手機（[Google Authenticator][ga]、[Aegis][aegis]、[2FAS][2fas]） | 廠商的雲端 | 廠商的雲端，或[你的伺服器][bw-host] | [你的伺服器][2fauth-host]（PHP 加資料庫） |
| AI agent 能不能用 | MCP（OAuth）和 REST，每個連線限定帳號 | 沒有提到 | [1Password for Claude][1p-claude] 和 [Agentic Autofill][1p-agentic] 會代填登入資料，包括一次性驗證碼；[CLI][1p-cli] 可以印出驗證碼 | 在自己電腦上跑的 [MCP 伺服器][bw-mcp]和 [CLI][bw-cli]，都讀得到驗證碼；[Agent Access SDK][bw-agent]（早期 alpha） | [REST API][2fauth-api]，用個人存取權杖 |
| 由人核准 agent 的要求 | 逐帳號設定：每次都問，或允許一段時間；任何已登入的裝置都能核准，會發推播 | 沒有針對 agent 的核准。2FAS 的[瀏覽器擴充功能][2fas]要碼時，會在手機上問你 | 1Password for Claude：[每個要求，在桌面 App 核准][1p-claude]。搭配 Browserbase：[在手機或桌面核准][1p-browserbase] | MCP 伺服器和 CLI：沒有提到。Agent Access SDK：[在 CLI 核准][bw-agent] | 沒有提到 |
| agent 看得到驗證碼嗎 | 看得到 | | 1Password for Claude [看不到][1p-claude]；CLI 看得到 | MCP 伺服器和 CLI 看得到 | 看得到 |
| 存密碼 | 不存 | 不存 | 存 | 存 | 不存 |
| 費用 | 免費方案 | 免費 | [付費，試用 14 天][1p-price] | 驗證碼功能要[付費方案][bw-totp] | 免費，另付主機費 |

依據表中連結的廠商網頁，2026 年 12 月查閱。「沒有提到」是指那些網頁沒有寫。有寫錯的地方，歡迎開 issue 指正。

[ga]: https://support.google.com/accounts/answer/1066447
[aegis]: https://github.com/beemdevelopment/Aegis
[2fas]: https://2fas.com/support/2fas-auth-browser-extension/how-does-the-browser-extension-work/
[1p-claude]: https://support.1password.com/1password-claude-security/
[1p-agentic]: https://www.1password.dev/security-for-ai
[1p-browserbase]: https://1password.com/press/2025/oct/browserbase-ai-security-partnership
[1p-cli]: https://www.1password.dev/cli/reference/management-commands/item
[1p-price]: https://1password.com/pricing/personal
[bw-host]: https://bitwarden.com/help/self-host-bitwarden/
[bw-mcp]: https://github.com/bitwarden/mcp-server
[bw-cli]: https://bitwarden.com/help/cli/
[bw-agent]: https://bitwarden.com/blog/introducing-agent-access-sdk/
[bw-totp]: https://bitwarden.com/help/integrated-authenticator/
[2fauth-host]: https://docs.2fauth.app/getting-started/installation/self-hosted-server/
[2fauth-api]: https://docs.2fauth.app/api/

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

## 用指令部署

不用按鈕的話（細節見 [docs/deploy.md](docs/deploy.md#option-2-command-line)）。需要 Node.js 22.12 以上和 git。

```bash
git clone https://github.com/kuanlinb/agentotp && cd agentotp
npm ci
npx wrangler login
npx wrangler secret put AGENTOTP_SECRET   # 貼上根金鑰（產生方式見上面的「開始使用」）
npm run deploy                           # 打包；第一次會建立 D1 和 KV，並套用資料表
```

接著照「[開始使用](#開始使用)」的第 3 步做。要更新的話：`git pull`、`npm ci`、`npm run deploy`。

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
