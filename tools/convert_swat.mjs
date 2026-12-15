// Builds public/models/swat.glb from the Mixamo FBX files (see convert_swat.html). Needs the dev server on 5188: npm run dev
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'msedge' });
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.error('[pageerror]', e.message));
await page.goto((process.env.DEV_URL || 'http://localhost:5188') + '/tools/convert_swat.html');
if (!(await page.evaluate(() => window.ready))) { await page.waitForTimeout(1500); await page.reload(); }   // vite may answer 504 'Outdated Optimize Dep' right after a re-optimise
await page.waitForFunction(() => window.ready, null, { timeout: 60000 });
const { b64, log } = await page.evaluate(() => window.convert());
for (const l of log) console.log(l);
const buf = Buffer.from(b64, 'base64');
writeFileSync('public/models/swat.glb', buf);
console.log(`wrote public/models/swat.glb ${(buf.length / 1048576).toFixed(2)} MB`);
await browser.close();
// optimise for the LAN download: drop unused vertex attributes, resample the clips, PNG -> WebP (11.9 -> 5 MB;
// server/lan.mjs gzips it further). Runs the gltf-transform CLI through npx (no project dependency).
const f = 'public/models/swat.glb', tmp = 'assets_src/_swat_opt.glb';
for (const step of [`prune ${f} ${tmp} --keep-attributes false`, `resample ${tmp} ${tmp}`, `webp ${tmp} ${f} --quality 88`]) execSync(`npx -y @gltf-transform/cli ${step}`, { stdio: 'inherit' });
console.log('optimised', f);
