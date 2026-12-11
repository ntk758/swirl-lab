import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
// CHROME_PATH があればそれ、なければ /usr/bin/google-chrome、どちらもなければ Playwright 同梱の Chromium（npx playwright install chromium）
const chromePath = process.env.CHROME_PATH || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
export async function launch() {
  return chromium.launch({ executablePath: chromePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
}
export const distUrl = f => new URL(`../dist/${f}`, import.meta.url).href;
