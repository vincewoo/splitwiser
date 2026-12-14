/**
 * End-to-end suite: the real backend and the real frontend, driven by a
 * browser on a desktop and a phone viewport. See e2e/README.md.
 */
import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { API_PORT, WEB_PORT, WEB_URL, API_URL } from './e2e/support/env';

const backendDir = resolve(import.meta.dirname, '../backend');
// The backend's venv when a developer has one (CLAUDE.md's setup), otherwise
// whatever `python` is on PATH (CI, which installs into the runner's Python).
const python = process.env.E2E_PYTHON
    ?? (existsSync(join(backendDir, 'venv/bin/python')) ? join(backendDir, 'venv/bin/python') : 'python');

const CI = !!process.env.CI;

export default defineConfig({
    testDir: './e2e',
    fullyParallel: true,
    forbidOnly: CI,
    retries: CI ? 1 : 0,
    // One SQLite file behind one uvicorn process; past a few workers the
    // suite just queues on the database.
    workers: CI ? 2 : 4,
    timeout: 45_000,
    expect: { timeout: 7_500 },
    reporter: CI ? [['list'], ['html', { open: 'never' }], ['github']] : [['list'], ['html', { open: 'never' }]],

    use: {
        baseURL: WEB_URL,
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        // The service worker is not registered by the dev server, but block it
        // anyway so a cached shell can never answer for the code under test.
        serviceWorkers: 'block',
        locale: 'en-US',
        timezoneId: 'America/Los_Angeles',
    },

    projects: [
        {
            name: 'desktop',
            use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
        },
        {
            // Chromium with a phone's viewport, touch and user agent. Most
            // reported usability problems are on phones, so every journey
            // runs here too.
            name: 'mobile',
            use: { ...devices['Pixel 7'] },
            // Keyboard conventions (Escape, Tab) are a desktop concern.
            testIgnore: /dialogs\.spec\.ts/,
        },
    ],

    webServer: [
        {
            // Fresh database every run; rate limits off; Frankfurter and the
            // receipt LLM stubbed. See backend/e2e_server.py.
            command: `"${python}" e2e_server.py --port ${API_PORT} --db "${join(tmpdir(), `splitwiser-e2e-${API_PORT}.sqlite3`)}"`,
            cwd: backendDir,
            url: `${API_URL}/docs`,
            reuseExistingServer: !CI,
            timeout: 60_000,
            stdout: 'ignore',
            stderr: 'pipe',
        },
        {
            command: `npx vite --port ${WEB_PORT} --strictPort`,
            url: WEB_URL,
            env: { VITE_API_PORT: String(API_PORT) },
            reuseExistingServer: !CI,
            timeout: 120_000,
            stdout: 'ignore',
            stderr: 'pipe',
        },
    ],
});
