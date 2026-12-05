import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_URL = process.env.E2E_WEB_URL || 'http://localhost:3000';
const OUT_DIR = path.resolve(__dirname, '../../../docs/screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function setTheme(page, mode) {
  await page.evaluate((m) => {
    window.localStorage.setItem('syncroom_theme_v1', m);
    document.documentElement.setAttribute('data-theme', m);
  }, mode);
  await page.waitForTimeout(350);
}

async function main() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  page.on('pageerror', (err) => console.error('PAGEERROR:', err.message));
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/api/auth/refresh')) {
      console.error('HTTP_ERR:', res.status(), res.url());
    }
  });

  await page.goto(`${WEB_URL}/login`);
  await page.click('button:has-text("Demo Admin")');
  await page.waitForURL(/\/app\/[0-9a-f-]+$/);

  // 1. Chat (#general) in Dark & Light
  await page.click('a:has-text("general")');
  await page.waitForURL(/\/channels\/[0-9a-f-]+$/);
  await page.waitForSelector('text=Welcome to Syncroom Engineering');
  await page.waitForTimeout(500);
  await setTheme(page, 'dark');
  await page.screenshot({ path: path.join(OUT_DIR, 'chat-dark.png') });
  await setTheme(page, 'light');
  await page.screenshot({ path: path.join(OUT_DIR, 'chat-light.png') });

  // 2. Collaborative Notes in Dark & Light
  await page.click('a:has-text("Collaborative Notes")');
  await page.waitForURL(/\/notes$/);
  await page.click('a:has-text("Syncroom Distributed Systems RFC")');
  await page.waitForURL(/\/notes\/[0-9a-f-]+$/);
  await page.waitForSelector('text=CRDT Synced');
  await page.waitForTimeout(600);
  await setTheme(page, 'dark');
  await page.screenshot({ path: path.join(OUT_DIR, 'notes-dark.png') });
  await setTheme(page, 'light');
  await page.screenshot({ path: path.join(OUT_DIR, 'notes-light.png') });

  // 3. Kanban Board in Dark & Light
  await page.click('a:has-text("Kanban Board")');
  await page.waitForURL(/\/tasks$/);
  await page.waitForSelector('text=Verify Nginx WebSocket failover');
  await page.waitForTimeout(500);
  await setTheme(page, 'dark');
  await page.screenshot({ path: path.join(OUT_DIR, 'kanban-dark.png') });
  await setTheme(page, 'light');
  await page.screenshot({ path: path.join(OUT_DIR, 'kanban-light.png') });

  // 4. Operations Dashboard in Dark & Light
  await page.click('a:has-text("Ops Dashboard")');
  await page.waitForURL(/\/ops$/);
  await page.waitForSelector('text=Syncroom Operations Telemetry');
  await page.waitForTimeout(4500);
  await setTheme(page, 'dark');
  await page.screenshot({ path: path.join(OUT_DIR, 'ops-dark.png') });
  await setTheme(page, 'light');
  await page.screenshot({ path: path.join(OUT_DIR, 'ops-light.png') });

  await browser.close();
  console.log(`Captured 8 screenshots in ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
