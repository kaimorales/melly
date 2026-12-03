import { defineConfig } from '@playwright/test';

const port = Number(process.env.MELLY_UI_PORT || 1420);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Melly UI test port');
const baseURL = 'http://127.0.0.1:' + port;
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1472, height: 816 }, colorScheme: 'dark' },
  webServer: {
    command: 'npm run web -- --port ' + port,
    env: { MELLY_UI_TEST: '1' },
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
