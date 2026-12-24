# Architecture

## Layers

The interface calls one Tauri command, `engine(cmd, args)`. `App::call` in `src-tauri/core/src/api.rs` runs each write inside one database transaction, so a failed command leaves nothing behind. SQL lives only in Rust. The specification allowed "Drizzle ORM or equivalent"; the equivalent here is `rusqlite` with versioned SQL migrations, because the ledger and the encryption key must stay out of the web layer.

## Accounting

- Amounts are integers in minor units. Rates are integers scaled by 10^12. No floating point is used in a stored or calculated amount.
- Every account, category, debt, savings goal and asset owns a ledger account. Debits are positive, credits negative.
- Each entry stores its original currency and amount, the rate used, and its value in the ledger currency on that date.
- A posting takes effect only when `posted` becomes 1. A trigger refuses this unless the entries sum to zero. Posted entries cannot be changed or deleted, even by direct SQL.
- Editing voids the old posting and writes a new one linked by `replaced_by`.

| Event | Debit | Credit | Income or expense? |
|---|---|---|---|
| Expense | Category | Account | Expense |
| Transfer | Destination account | Source account | No (a fee is an expense) |
| Borrowing | Account | Debt | No |
| Repayment | Debt, interest category | Account | Interest only |
| Saving | Savings goal | Account | No |
| Revaluing an asset | Asset | Equity: valuation changes | No |

Income and expenses are reported at the rate of their own date. Balances and net worth are reported at the rate on the reporting date, so net worth moves with exchange rates while past income does not.

Month and year boundaries follow the user's chosen calendar (Solar Hijri, Hijri or Gregorian), so budgets do too. Repeating items advance by Gregorian months.

## Security

- A random 256-bit master key encrypts everything. Subkeys are derived for the database (SQLCipher), attached files and backups (XChaCha20-Poly1305).
- The master key is sealed twice in `vault.json`: once under Argon2id(password) combined with a device secret held in Windows Credential Manager or macOS Keychain, and once under the 160-bit recovery code.
- A stolen disk without the credential store cannot be attacked by guessing the password. Someone signed in to the same operating-system account can reach the device secret, so the password still matters.
- Five wrong attempts start a growing delay, up to one hour.
- The audit log is append-only.

## Backups

One `.plosbackup` file holds the database and all attached files. Every byte is authenticated. Before a restore replaces anything, the file is unpacked to a temporary folder, the database integrity and the books are checked, and every attachment is compared with its checksum. The current data is backed up first.

Cloud backup uploads the same encrypted files over WebDAV (HTTPS only). Failed uploads retry after 1, 2, 4 … minutes, up to every six hours.

## Network access

Copies installed from a GitHub release ask GitHub for the latest version number after unlocking and every six hours. No personal data is sent, nothing is downloaded until the user agrees, and it can be turned off in Settings. A signed update is installed only if its signature matches the key built into the program. On a Mac, when no signed release exists, the application can instead build the source published in the same GitHub repository. That path relies on HTTPS and on the security of the GitHub account, so protect the account with two-factor authentication. The data is backed up when the new version first opens.

Two more features are off until enabled: cloud backup, and online exchange rates from exchangerate-api.com, which sends only the ledger currency code. The provider requires the attribution link shown on the Multi-Currency page.

## Known limits

- PDF export goes through the system print dialog, because it shapes Pashto and Arabic text correctly.
- Cloud backup supports WebDAV. Google Drive, OneDrive and Dropbox need an application registered with each provider. Pointing the backup folder at their synced folder works today.
- Cloud backup copies files. It does not merge two computers used at the same time.
- A transaction has one category; splitting one receipt across categories needs several transactions.
- Installers have no Apple or Microsoft certificate, so the system warns on first start, and macOS may ask for the Keychain password again after an update.
- The Pashto and Arabic text should be reviewed by a native speaker with accounting experience.
- Linux is used for development only. WebKitGTK misplaces some Arabic-script dots; Chromium (the engine used on Windows) draws them correctly. Check Pashto and Arabic text on the first macOS build.
