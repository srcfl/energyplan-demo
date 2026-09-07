import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e', timeout: 120000, fullyParallel: false, workers: 1,
  use: { baseURL: 'http://127.0.0.1:4178', viewport: { width: 1440, height: 1000 }, headless: true,
    reducedMotion: process.env.CI ? 'reduce' : 'no-preference',
    launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { command: 'npm run preview -- --port 4178', url: 'http://127.0.0.1:4178', reuseExistingServer: true },
});
