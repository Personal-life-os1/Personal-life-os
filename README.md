# محاسبة النفس (Personal Life OS)

The name shown in the application is محاسبة النفس. The installed file, its identifier and this repository keep the original name, so updates and existing data are not disturbed.

Your data. Your control. Your life. An offline desktop application for finances, planning, documents and records, in Pashto, Arabic and English.

## Get an installer

**From GitHub, with automatic updates.** Put this folder in a **public** GitHub repository (updates cannot be downloaded from a private one; the source contains no personal data). Under *Settings, Secrets and variables, Actions* add the secret `TAURI_SIGNING_PRIVATE_KEY` with the content of `plos-update.key`. Every push to `main` with a new version number is tested, built for Mac and Windows, signed and published under *Releases*. Installed copies then offer the new version.

Keep `plos-update.key` private and backed up. Anyone who has it could sign an update; without it, installed copies accept no further updates and must be reinstalled by hand.

**On a Mac, in one step.** Paste this line into Terminal. It builds the latest version on your Mac, puts it in Applications and removes the build tools:

```
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Personal-life-os1/Personal-life-os/main/install-mac.sh)"
```

**On your own computer.** Install [Node.js 22+](https://nodejs.org), [Rust](https://rustup.rs) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). Windows also needs [Strawberry Perl](https://strawberryperl.com), used once to compile the database encryption. Then:

```
npm ci
npx tauri build
```

The installers land in `src-tauri/target/release/bundle`. They are not code-signed, so Windows SmartScreen and macOS Gatekeeper warn on first start until you add a signing certificate.

The ready-made Windows installer was cross-compiled on Linux and packed with `scripts/windows-installer.nsi`. The workflow above builds natively on Windows and also runs the engine tests there; prefer its output for long-term use.

Use `npx tauri dev` while developing.

## First start

1. Choose the language, your main currency and a password. The main currency is the one the ledger is kept in and cannot change later; other currencies can be added freely.
2. Write down the recovery code. It is the only way in if the password is forgotten, and it opens backups on a new computer.
3. Add your accounts with their current balances.

## Where things are

| Path | Contents |
|---|---|
| `src-tauri/core` | The engine: ledger, encryption, backups, reports. No interface code. |
| `src-tauri/core/src/schema_v1.sql` | Database schema, including the triggers that refuse unbalanced postings |
| `src-tauri/app` | Tauri desktop shell and credential-store access |
| `src-tauri/devbridge` | Serves the engine to a browser for tests. Never shipped. |
| `src` | React interface |
| `src/lib/dict.ts` | All Pashto and Arabic text, one entry per line |
| `docs/ARCHITECTURE.md` | Accounting rules, security design, backup format, known limits |

## Font

Pashto and Arabic text uses Bahij Mitra when it is installed on the computer, or a file chosen under Settings. The font is copyrighted and is not included. Otherwise the bundled Noto fonts are used.

## Tests

```
npm run test:engine   # accounting, encryption, backup, recovery
npm test              # translations, calendars, numbers, form validation
npm run test:e2e      # the real interface against the real engine
```

## iPhone

`ios/` holds the Xcode project of the iPhone application. It uses the same engine and interface; below 640 px the interface switches to a phone layout. On a Mac with the full Xcode, use **Settings, On your iPhone, Install on iPhone**, or run `ios/install-iphone.sh`. The signing team is read from Xcode on that Mac and never stored in the repository.

### Computer and iPhone together

**Settings, Computer and iPhone together** pairs the two with a one-time code of 16 digits (`src-tauri/core/src/link.rs`). They talk directly over the local network on TCP port 47625, and only while the application on the computer is open and unlocked. No server is involved.

- The code is turned into keys with SPAKE2, so it cannot be guessed from recorded traffic; it dies after five wrong tries or ten minutes. Everything after that is encrypted with XChaCha20-Poly1305 under fresh keys for every meeting.
- The computer holds the main copy. The phone logs each change in the same database transaction as the change, the computer performs the logged commands on its own data, exactly once, and returns its database. Changes made on both sides while apart are kept; one that can no longer be made is reported, and the phone keeps a backup from before.
- Language, theme, automatic lock and backup settings belong to each device. The Arabic-script font in use on the computer is copied to the paired phone; it is never part of this repository.
