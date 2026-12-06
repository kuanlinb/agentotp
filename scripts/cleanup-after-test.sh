#!/usr/bin/env bash
# 刪掉「正式環境」裡某個時間點之後建立的使用者和他們的資料（跑完線上測試後用）。
# 用法：bash scripts/cleanup-after-test.sh <測試開始的 unix 秒數>
# 會先列出要刪的使用者，確認後才執行。
set -euo pipefail
cd "$(dirname "$0")/.."
T0="${1:?需要測試開始的時間（unix 秒數）}"
# 只接受最近 7 天內的 unix 秒數：打錯成很小的數字會刪掉所有使用者
now=$(date +%s)
if ! [[ "$T0" =~ ^[0-9]{10}$ ]] || (( T0 < now - 7*86400 || T0 > now )); then
  echo "T0 要是最近 7 天內的 unix 秒數（例如 $now）" >&2; exit 1
fi
# 有 wrangler.prod.jsonc 時用合併後的設定（帶正式環境的資料庫 id）
CFG=$(node scripts/lib/config.mjs args)
npx wrangler d1 execute DB --remote $CFG --json --command "SELECT display_name, datetime(created_at,'unixepoch') created FROM users WHERE created_at >= $T0" 2>/dev/null | grep -E '"(display_name|created)"'
read -r -p "以上使用者和他們的資料會被刪除，繼續？(y/N) " ok
[ "$ok" = "y" ] || exit 1
U="(SELECT id FROM users WHERE created_at >= $T0)"
SQL=$(mktemp)
cat > "$SQL" <<SQLEOF
DELETE FROM audit_log WHERE actor_user_id IN $U OR owner_user_id IN $U;
DELETE FROM approvals WHERE owner_id IN $U OR connection_id IN (SELECT id FROM connections WHERE user_id IN $U);
DELETE FROM approval_grants WHERE owner_id IN $U OR connection_id IN (SELECT id FROM connections WHERE user_id IN $U);
DELETE FROM connection_accounts WHERE connection_id IN (SELECT id FROM connections WHERE user_id IN $U);
DELETE FROM connections WHERE user_id IN $U;
DELETE FROM shares WHERE grantee_id IN $U OR account_id IN (SELECT id FROM accounts WHERE owner_id IN $U);
DELETE FROM accounts WHERE owner_id IN $U;
DELETE FROM push_subs WHERE user_id IN $U;
DELETE FROM sessions WHERE user_id IN $U;
DELETE FROM passkeys WHERE user_id IN $U;
DELETE FROM invites WHERE created_at >= $T0 AND used_at IS NOT NULL;
DELETE FROM users WHERE created_at >= $T0;
SQLEOF
npx wrangler d1 execute DB --remote $CFG --file "$SQL" --yes 2>&1 | grep -iE "executed|error"
rm -f "$SQL"
