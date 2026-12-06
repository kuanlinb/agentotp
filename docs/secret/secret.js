// Makes an AgentOTP root secret in the browser: 32 random bytes as base64url (43 letters, digits, - and _).
// Nothing is sent anywhere; the page's Content-Security-Policy allows no network requests.
"use strict";

// 外部連結都開新分頁，使用者不用再按返回才回得來
const DEPLOY = "https://deploy.workers.cloudflare.com/?url=https://github.com/kuanlinb/agentotp";

const STR = {
  en: {
    lang: "en",
    docTitle: "AgentOTP root secret",
    title: "Your AgentOTP root secret",
    intro: "This is the one key behind your AgentOTP vault: you paste it into Cloudflare, then once more on your new site. It was made in your browser and is not sent anywhere.",
    copy: "Copy",
    again: "Make another",
    copied: "Copied. Next: save it in your password manager, then paste it into Cloudflare.",
    copyFailed: "Couldn't copy automatically. Select the text above and copy it.",
    madeNew: "New secret made. Use this one; the previous one is not saved anywhere.",
    s1: "<b>Copy it</b> with the button above.",
    s2: "<b>Save it in your password manager</b> as a new item, for example \"AgentOTP root secret\". If you lose it, the codes in your vault cannot be decrypted. Anyone who has it can take over your site, so keep it like a master password and never paste it into a chat.",
    s3: "<b>Paste it into <code>AGENTOTP_SECRET</code></b> on the Cloudflare deploy page. Not open yet? " +
      `<a href="${DEPLOY}" target="_blank" rel="noopener">Open the deploy page</a> (opens in a new tab).`,
    s4: "<b>After the deploy</b>, near the end of Cloudflare's build log, in a box of <code>====</code>, is your site's address. Open it where you can paste the secret (this computer is fine) and paste it once more to become its admin. The app then shows you how to add your phone.",
    own: "Prefer to make it on your own computer? ",
    ownLink: "Mac, Windows and password-manager steps",
    ownHref: "https://github.com/kuanlinb/agentotp#get-started",
    ownEnd: ".",
    foot: "Made with <code>crypto.getRandomValues</code> (32 random bytes). This page loads no other scripts and sends nothing. " +
      '<a href="https://github.com/kuanlinb/agentotp/blob/main/THREAT_MODEL.md" target="_blank" rel="noopener">What the root secret protects</a>.',
    source: "Source",
    other: "zh", // 切換按鈕要切到的語言
    otherLabel: "中文",
    otherLang: "zh-Hant-TW",
  },
  zh: {
    lang: "zh-Hant-TW",
    docTitle: "你的 AgentOTP 根金鑰",
    title: "你的 AgentOTP 根金鑰",
    intro: "這是你的 AgentOTP 保險箱唯一的鑰匙：要貼到 Cloudflare，之後在新網站上再貼一次。它是在你的瀏覽器裡產生的，不會傳到任何地方。",
    copy: "複製",
    again: "換一組",
    copied: "已複製。下一步：先存進密碼管理器，再貼到 Cloudflare。",
    copyFailed: "沒辦法自動複製，請選取上面的文字手動複製。",
    madeNew: "已換成新的一組，請用這一組；上一組沒有存在任何地方。",
    s1: "<b>按上面的按鈕複製</b>。",
    s2: "<b>存進你的密碼管理器</b>，新增一筆項目，例如「AgentOTP 根金鑰」。弄丟的話，保險箱裡的驗證碼就解不開了；別人拿到的話，可以接管你的網站。請當成主密碼保管，不要貼到聊天室裡。",
    s3: "<b>貼到 Cloudflare 部署頁面的 <code>AGENTOTP_SECRET</code></b> 欄位。還沒打開部署頁面的話，" +
      `<a href="${DEPLOY}" target="_blank" rel="noopener">按這裡打開</a>（會開新分頁）。`,
    s4: "<b>部署完成後</b>，Cloudflare 建置紀錄接近結尾、用 <code>====</code> 框起來的那段會寫出你的網站網址。在能貼上金鑰的裝置打開它（用這台電腦就可以），再貼一次金鑰，就會成為管理員。之後 App 會教你怎麼加入手機。",
    own: "想在自己的電腦上產生？",
    ownLink: "Mac、Windows 和密碼管理器的做法",
    ownHref: "https://github.com/kuanlinb/agentotp/blob/main/README.zh-TW.md#開始使用",
    ownEnd: "。",
    foot: "用 <code>crypto.getRandomValues</code> 產生（32 個隨機位元組）。這個網頁不載入其他程式，也不傳送任何資料。" +
      '<a href="https://github.com/kuanlinb/agentotp/blob/main/THREAT_MODEL.md" target="_blank" rel="noopener">根金鑰保護什麼（英文）</a>。',
    source: "原始碼",
    other: "en",
    otherLabel: "English",
    otherLang: "en",
  },
};
const SAVED = "agentotp-secret-lang";
const $ = (id) => document.getElementById(id);

// 語言順序：網址的 ?lang=en|zh，再來是上次按切換鈕的選擇，最後看瀏覽器語言
function pickLang() {
  const q = new URLSearchParams(location.search).get("lang");
  if (q === "en" || q === "zh") return q;
  try {
    const s = localStorage.getItem(SAVED);
    if (s === "en" || s === "zh") return s;
  } catch { /* 隱私模式可能不能用 localStorage */ }
  return (navigator.languages || [navigator.language]).some((l) => /^zh/i.test(l)) ? "zh" : "en";
}

let lang = pickLang();

function render() {
  const T = STR[lang];
  document.documentElement.lang = T.lang;
  document.title = T.docTitle;
  $("title").textContent = T.title;
  $("intro").textContent = T.intro;
  $("copy").textContent = T.copy;
  $("again").textContent = T.again;
  for (const k of ["s1", "s2", "s3", "s4"]) $(k).innerHTML = T[k];
  $("ownText").textContent = T.own;
  $("ownLink").textContent = T.ownLink;
  $("ownLink").href = T.ownHref;
  $("ownEnd").textContent = T.ownEnd;
  $("footText").innerHTML = T.foot;
  $("footSrc").textContent = T.source;
  $("lang").textContent = T.otherLabel;
  $("lang").lang = T.otherLang;
  $("status").textContent = "";
}

function makeSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function show() {
  $("secret").textContent = makeSecret();
  $("status").textContent = "";
}

$("lang").addEventListener("click", () => {
  lang = STR[lang].other;
  try { localStorage.setItem(SAVED, lang); } catch { /* 存不了就只切這一次 */ }
  // 網址也跟著改，重新整理或分享連結時語言不會跳回去；金鑰不換
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  history.replaceState(null, "", url);
  render();
});
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("secret").textContent);
    $("status").textContent = STR[lang].copied;
  } catch {
    $("status").textContent = STR[lang].copyFailed;
  }
});
$("again").addEventListener("click", () => { show(); $("status").textContent = STR[lang].madeNew; });
render();
show();
