// Deathmatch smoke test. Offline: node tools/dmtest.mjs   LAN (two clients against server/lan.mjs): URL=https://localhost:27015/ LAN=1 node tools/dmtest.mjs
import { chromium } from 'playwright';
const URL = process.env.URL || (process.env.DEV_URL || 'http://localhost:5188') + '/', LAN = !!process.env.LAN;
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'msedge', args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--ignore-certificate-errors'] });
const open = async (tag) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL);
  await page.waitForFunction(() => window.__game?.hud && !document.getElementById('start').disabled, null, { timeout: 120000 });
  await page.fill('#pname', tag); await page.click('#start');
  return { page, errors, tag };
};
const info = (p) => p.page.evaluate(() => { const g = window.__game, s = g.state; return { mode: s.mode, online: g.net.online, phase: s.phase, bots: g.bots.bots.map((b) => `${b.name}${b.remote ? '(R)' : ''}:${b.alive ? 'up' : 'dead'}`), board: s.board.map((x) => `${x.name} ${x.k}/${x.d}`), hp: s.player.hp, alive: s.player.alive, time: Math.round(s.roundTime) }; });
const a = await open('Alfa');
await a.page.waitForTimeout(1500);
console.log('A', JSON.stringify(await info(a)));
if (!LAN) {
  // kill a bot with the player's weapon path, then let the player die and respawn
  await a.page.evaluate(() => { const g = window.__game, b = g.bots.bots[0]; b.takeDamage({ amount: 200, part: 'head', dir: { x: 1, y: 0, z: 0 }, shooter: 'player', weapon: 'ak47', headshot: true }); });
  await a.page.waitForTimeout(300);
  await a.page.evaluate(() => window.__game.combat.damagePlayer({ amount: 500, dir: { x: 0, y: 0, z: 1 }, attacker: window.__game.bots.bots[1], weapon: 'ak47', part: 'head' }));
  await a.page.waitForTimeout(1500); await a.page.screenshot({ path: '_shots/dm/off_dead.jpg', quality: 85 });
  console.log('after kill+death', JSON.stringify(await info(a)));
  await a.page.waitForTimeout(4000); await a.page.keyboard.down('Tab'); await a.page.waitForTimeout(200);
  await a.page.screenshot({ path: '_shots/dm/off_board.jpg', quality: 85 }); await a.page.keyboard.up('Tab');
  console.log('after respawn', JSON.stringify(await info(a)));
} else {
  const b = await open('Bravo');
  await b.page.waitForTimeout(2500);
  console.log('A', JSON.stringify(await info(a))); console.log('B', JSON.stringify(await info(b)));
  // put B in front of A, A shoots B through the real weapon raycast path
  await b.page.evaluate(() => { const g = window.__game; g.player.position.set(Object.values(g.bots.nav.nodes)[Math.floor(Object.keys(g.bots.nav.nodes).length / 2)].x, Object.values(g.bots.nav.nodes)[Math.floor(Object.keys(g.bots.nav.nodes).length / 2)].y, Object.values(g.bots.nav.nodes)[Math.floor(Object.keys(g.bots.nav.nodes).length / 2)].z); });
  await a.page.evaluate(() => { const g = window.__game, c = Object.values(g.bots.nav.nodes)[Math.floor(Object.keys(g.bots.nav.nodes).length / 2)]; g.player.position.set(c.x, c.y, c.z + 6); g.player.yaw = 0; g.player.pitch = -0.05; });
  await a.page.waitForTimeout(1500);
  await a.page.screenshot({ path: '_shots/dm/lan_a_sees_b.jpg', quality: 85 });
  for (let i = 0; i < 12; i++) { await a.page.evaluate(() => { const g = window.__game, r = [...g.net.remotes.values()][0]; if (!r?.alive) return; const head = r.position.clone(); head.y += 1.0; g.weapons.raycast; const o = g.camera.getWorldPosition(new (g.camera.position.constructor)()); const d = head.sub(o).normalize(); const hit = g.weapons.raycast(o, d, 100); if (hit) g.bus.emit(g.Events.HIT, { weapon: 'ak47', def: { damage: 36, armorPen: 0.775, rangeMod: 0.98 }, hit, shooter: 'player', origin: o, dir: d }); }); await a.page.waitForTimeout(120); }
  await a.page.waitForTimeout(800);
  await b.page.screenshot({ path: '_shots/dm/lan_b_dead.jpg', quality: 85 });
  console.log('A', JSON.stringify(await info(a))); console.log('B', JSON.stringify(await info(b)));
  await b.page.waitForTimeout(3500);
  console.log('B after respawn', JSON.stringify(await info(b)));
  console.log('B errors', b.errors.slice(0, 5));
}
console.log('A errors', a.errors.slice(0, 5));
await browser.close();
