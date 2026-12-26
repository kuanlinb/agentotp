# Backup, restore and key rotation

Your 2FA secrets should never be stuck in one place. AgentOTP gives you three ways out, plus a way back in.

## For every user (Settings → Backup)

| Export | What you get | Protected by |
|---|---|---|
| **Encrypted backup** | `agentotp-YYYY-MM-DD.backup.json` | A passphrase you choose (≥ 10 characters) |
| **Google Authenticator** | One or more QR codes (10 accounts each) | Nothing: anyone who sees them can copy your accounts |
| **Plain text** | `otpauth://` links, one per line | Nothing: delete the file after importing |

Only accounts **you own** are exported; accounts others shared with you are not. Each export needs Face ID / Touch ID, counts toward a limit of 10 per day, sends you a push notification and is written to the activity log.

Google Authenticator only supports 30-second codes with 6 or 8 digits. Other accounts are left out of the QR codes and the dialog tells you how many.

**Restore:** Add account → *Backup file* tab → pick the file and type the passphrase. Accounts are added; nothing existing is changed or removed (duplicates are not detected).

### File format (version 1)

```json
{
  "format": "authbox-backup",
  "version": 1,
  "created_at": "2026-11-02T12:00:00.000Z",
  "count": 3,
  "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "<base64, 16 bytes>" },
  "cipher": { "name": "AES-GCM", "iv": "<base64, 12 bytes>" },
  "data": "<base64 ciphertext>"
}
```

- Key: PBKDF2-HMAC-SHA256(passphrase normalized to NFC, salt, iterations) → 256-bit AES key.
- Encryption: AES-256-GCM with additional data `authbox-backup/v1`.
- Plaintext: `{"accounts":[{"issuer","label","secret" (base32),"algorithm","digits","period"}]}`.
- Encryption happens in the browser. The server sends the secrets over HTTPS to your signed-in session but never sees the passphrase or the file.

`test/fixtures/backup-v1.json` (passphrase `fixture passphrase`) is checked in CI, so a future change can't silently break old backups.

## Decrypt without the site

You only need Node.js 20+ and this repository (no `npm install`, no network):

```bash
node scripts/offline-decrypt.mjs agentotp-2026-11-02.backup.json
```

It asks for the passphrase (or reads `BACKUP_PASSPHRASE`) and prints `otpauth://` links you can import into any authenticator app.

## For the operator

### Database backup

```bash
node scripts/backup.mjs            # → ~/.agentotp/db-backup-<time>.json
```

The file holds every account, still encrypted with the server keys. To read it you need the deployment secrets in a JSON file (`{"AGENTOTP_SECRET": "..."}`, plus `AGENTOTP_SECRET_PREVIOUS` and/or the legacy `ENC_KEYS` if you have them):

```bash
node scripts/offline-decrypt.mjs ~/.agentotp/db-backup-2026-11-02T09-30-00.json --keys secrets.json
```

Keep the database backup and the secrets in different places. Anyone with both can read every account.

### Rotating the root secret

1. Generate a new secret: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
2. Set the current value as `AGENTOTP_SECRET_PREVIOUS` and the new one as `AGENTOTP_SECRET` (`wrangler secret put …`). New data now uses the new key; old data still decrypts.
3. As an admin, open Settings → Encryption keys → **Re-encrypt**. It works in batches of 25 until every account (and the stored push key) uses the new key.
4. When it says all accounts use the current key, delete `AGENTOTP_SECRET_PREVIOUS`.

Deployments that started with the legacy `ENC_KEYS` / `ENC_KEY_CURRENT` secrets can move the same way: add `AGENTOTP_SECRET`, remove `ENC_KEY_CURRENT`, re-encrypt, then remove `ENC_KEYS`. Rotating also changes the sign-in challenge key, so sign-in screens left open during the switch need a refresh. Sessions stay valid.
