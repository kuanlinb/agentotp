#!/usr/bin/env bash
# 清空「本機」測試資料庫（不會碰正式環境）
cd "$(dirname "$0")/.." && npx wrangler d1 execute DB --local --file scripts/reset-local.sql 2>&1 | tail -3
