// Makes an AgentOTP root secret in the browser: 32 random bytes as base64url (43 letters, digits, - and _).
// Nothing is sent anywhere; the page's Content-Security-Policy allows no network requests.
"use strict";

const zh = (navigator.languages || [navigator.language]).some((l) => /^zh/i.test(l));
const T = zh
  ? {
      lang: "zh-Hant-TW",
      title: "你的 AgentOTP 根金鑰",
      intro: "這個網頁幫你產生了一組新的隨機金鑰。它是在你的瀏覽器裡產生的，不會傳到任何地方。",
      copy: "複製",
      again: "換一組",
      copied: "已複製。下一步：先存進密碼管理器，再貼到 Cloudflare。",
      copyFailed: "沒辦法自動複製，請選取上面的文字手動複製。",
      s1: "<b>按上面的按鈕複製</b>。",
      s2: "<b>存進你的密碼管理器</b>，新增一筆項目，例如「AgentOTP 根金鑰」。弄丟的話，保險箱裡的驗證碼就解不開了。",
      s3: "<b>貼到 Cloudflare 部署頁面的 <code>AGENTOTP_SECRET</code></b> 欄位。",
      s4: "<b>部署完成後</b>，打開你的新網站，再貼一次，就會成為管理員。",
      own: "想在自己的電腦上產生？",
      ownLink: "Mac、Windows 和密碼管理器的做法",
      foot: "用 <code>crypto.getRandomValues</code> 產生（32 個隨機 bytes）。這個網頁不載入其他程式，也不傳送任何資料。",
    }
  : null;

const $ = (id) => document.getElementById(id);

function makeSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function show() {
  $("secret").textContent = makeSecret();
  $("status").textContent = "";
}

if (T) {
  document.documentElement.lang = T.lang;
  document.title = T.title;
  $("title").textContent = T.title;
  $("intro").textContent = T.intro;
  $("copy").textContent = T.copy;
  $("again").textContent = T.again;
  for (const k of ["s1", "s2", "s3", "s4"]) $(k).innerHTML = T[k];
  const own = $("own").querySelector("a");
  own.textContent = T.ownLink;
  own.href = "https://github.com/kuanlinb/agentotp/blob/main/README.zh-TW.md";
  $("own").replaceChildren(T.own, own, "。");
  const links = [...$("foot").querySelectorAll("a")];
  $("foot").innerHTML = T.foot + " ";
  links.forEach((a, i) => { if (i) $("foot").append(" · "); $("foot").append(a); });
}

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("secret").textContent);
    $("status").textContent = T ? T.copied : "Copied. Next: save it in your password manager, then paste it into Cloudflare.";
  } catch {
    $("status").textContent = T ? T.copyFailed : "Couldn't copy automatically. Select the text above and copy it.";
  }
});
$("again").addEventListener("click", show);
show();
