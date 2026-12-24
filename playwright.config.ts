import { defineConfig } from '@playwright/test'
import { tmpdir } from 'node:os'

const data = `${tmpdir()}/plos-e2e-${process.env.PLOS_RUN ??= String(Date.now())}`
/** Browser tests run against the real Rust engine and a real encrypted database in a temporary folder. */
export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  timeout: 180_000,
  use: { actionTimeout: 10_000, baseURL: 'http://localhost:1420', viewport: { width: 1440, height: 900 }, trace: 'retain-on-failure', launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined } },
  webServer: [
    { command: `cargo run --manifest-path src-tauri/Cargo.toml -p plos-devbridge -- ${data} 1421`, port: 1421, timeout: 900_000 },
    { command: 'npx vite', port: 1420 },
  ],
})
