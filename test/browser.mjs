import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
export async function launch() {
  return chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
}
export const distUrl = f => new URL(`../dist/${f}`, import.meta.url).href;
