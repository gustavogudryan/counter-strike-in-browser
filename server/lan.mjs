// LAN deathmatch host: serves the built game (dist/) and the match over one WebSocket (/ws) on the same port.
//   npm run lan            (builds, then runs this)      PORT=27050 by default
// Authority split (LAN between friends, not anti-cheat): each client moves itself and decides its own hits against what it
// sees (shooter-side, so no lag compensation is needed); this server owns HP, armour, kills, respawns and the match clock,
// and sanity-checks every hit (shooter alive, victim alive and out of spawn protection, damage in range, weapon known).
// Plain HTTP on PORT (27050) is the main door: LAN, Radmin VPN / Hamachi addresses, no certificate prompt. The same match is
// also served over HTTPS on PORT+1 when a self-signed certificate exists or can be made (openssl on PATH): only a secure
// origin gets keyboard lock (Ctrl+W stays in the game) and raw mouse input. Over HTTP the page asks before closing instead.
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { extname, join, normalize, sep } from 'node:path';
import { networkInterfaces } from 'node:os';
import { gzipSync } from 'node:zlib';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT) || 27050;   // not 27015: Apple's mobile device service holds 127.0.0.1:27015 on many Windows PCs
const HERE = import.meta.dirname, ROOT = join(HERE, '..', 'dist');
const FRAG_LIMIT = Number(process.env.FRAGS) || 30, MATCH_TIME = (Number(process.env.MINUTES) || 10) * 60;
const RESPAWN_MS = 3000, PROTECT_MS = 2000, END_HOLD_MS = 10000, MAX_PLAYERS = 12;
const WEAPONS = new Set(['ak47', 'awp', 'knife']);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.glb': 'model/gltf-binary', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain' };

if (!existsSync(join(ROOT, 'index.html'))) { console.error('dist/ not found: run "npm run build" first (npm run lan does both).'); process.exit(1); }

// ---------------------------------------------------------------- http(s)
const certFile = join(HERE, 'cert.pem'), keyFile = join(HERE, 'key.pem');
if (!existsSync(certFile) && !process.env.NO_TLS) {   // optional: HTTP works without it
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=cs-lan', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
    console.log('generated a self-signed certificate (server/cert.pem)');
  } catch { /* no openssl: HTTP only */ }
}
const tls = existsSync(certFile) && existsSync(keyFile) && !process.env.NO_TLS;

// Over Radmin / Hamachi the download is the whole load time (~30 MB raw per join), so: gzip what compresses (models,
// code, wav: swat.glb 5 -> 1.7 MB), compressed once and kept in memory; ETags so a returning player's browser gets
// "304 Not Modified" instead of the files again; Vite's hashed /assets/ are cached for good.
const GZIP = /\.(js|css|html|json|glb|svg|wav|txt|ttf)$/i, gzCache = new Map();
async function serveStatic(req, res) {
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = normalize(join(ROOT, url));
    if (file !== ROOT && !file.startsWith(ROOT + sep)) { res.writeHead(403).end(); return; }   // no path traversal out of dist/
    let st = await stat(file).catch(() => null);
    if (st?.isDirectory()) { file = join(file, 'index.html'); st = await stat(file).catch(() => null); }
    if (!st) throw new Error('missing');
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const headers = { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': /\/assets\//.test(url) ? 'max-age=31536000, immutable' : 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); return; }
    let body;
    if (GZIP.test(file) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      let c = gzCache.get(file);
      if (!c || c.etag !== etag) { c = { etag, gz: gzipSync(await readFile(file), { level: 6 }) }; gzCache.set(file, c); }
      body = c.gz; headers['Content-Encoding'] = 'gzip';
    } else body = await readFile(file);
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers); res.end(body);
  } catch { res.writeHead(404).end('not found'); }
}
const server = createHttp(serveStatic);
const secure = tls ? createHttps({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, serveStatic) : null;

// ---------------------------------------------------------------- match
const players = new Map();          // id -> { ws, id, name, hp, armor, alive, k, d, spawnAt, respawnAt }
const MAPS = new Set(['arena', 'dust2']);
let map = MAPS.has(process.env.MAP) ? process.env.MAP : 'arena';   // MAP=dust2 npm run lan:serve; any player can switch it (start screen)
let nextId = 1, matchEndsAt = Date.now() + MATCH_TIME * 1000, over = null;   // over = { until, winner }

const now = () => Date.now();
const send = (p, m) => { if (p.ws.readyState === 1) p.ws.send(JSON.stringify(m)); };
const broadcast = (m, except) => { const s = JSON.stringify(m); for (const p of players.values()) if (p !== except && p.ws.readyState === 1) p.ws.send(s); };
const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f<>&]/g, '').trim().slice(0, 16) || 'Player';
const summary = (p) => ({ id: p.id, name: p.name, k: p.k, d: p.d, alive: p.alive });
const board = () => ({ t: 'board', players: [...players.values()].map(summary), left: Math.max(0, (matchEndsAt - now()) / 1000), limit: FRAG_LIMIT, over: over ? { winner: over.winner } : null });
const uniqueName = (name, self) => { let n = name, i = 2; while ([...players.values()].some((p) => p !== self && p.name === n)) n = `${name} (${i++})`; return n; };

function spawn(p) {
  p.hp = 100; p.armor = 100; p.alive = true; p.spawnAt = now(); p.respawnAt = 0;
  broadcast({ t: 'spawn', id: p.id });
}

function endMatch() {
  const top = [...players.values()].sort((a, b) => b.k - a.k || a.d - b.d)[0];
  over = { until: now() + END_HOLD_MS, winner: top ? top.name : '' };
  broadcast(board());
}

function newMatch() {
  over = null; matchEndsAt = now() + MATCH_TIME * 1000;
  for (const p of players.values()) { p.k = 0; p.d = 0; spawn(p); }
  broadcast(board());
}

function onHit(shooter, m) {
  const victim = players.get(m.to);
  if (over || !victim || !shooter.alive || !victim.alive || victim === shooter) return;
  if (now() - victim.spawnAt < PROTECT_MS) return;                       // spawn protection (2 s, ends when the victim fires)
  const dmg = Math.round(Number(m.dmg)); if (!Number.isFinite(dmg) || dmg < 1 || dmg > 500 || !WEAPONS.has(m.w)) return;
  victim.hp = Math.max(0, victim.hp - dmg);
  const ar = Number(m.armor); if (Number.isFinite(ar)) victim.armor = Math.max(0, Math.min(victim.armor, ar));
  const dir = Array.isArray(m.dir) ? m.dir.slice(0, 3).map(Number) : null;
  broadcast({ t: 'dmg', to: victim.id, from: shooter.id, fromName: shooter.name, hp: victim.hp, armor: victim.armor, amount: dmg, dir, part: String(m.part || 'chest'), w: m.w });
  if (victim.hp > 0) return;
  victim.alive = false; victim.d++; shooter.k++; victim.respawnAt = now() + RESPAWN_MS;
  broadcast({ t: 'kill', killer: shooter.id, killerName: shooter.name, victim: victim.id, victimName: victim.name, w: m.w, hs: m.part === 'head' });
  broadcast(board());
  if (shooter.k >= FRAG_LIMIT) endMatch();
}

function onConnection(ws) {
  if (players.size >= MAX_PLAYERS) { ws.close(1013, 'server full'); return; }
  const p = { ws, id: nextId++, name: 'Player', hp: 100, armor: 100, alive: false, k: 0, d: 0, spawnAt: 0, respawnAt: 0, st: null };
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'hello':
        if (players.has(p.id)) return;
        p.name = uniqueName(cleanName(m.name), p); players.set(p.id, p);
        send(p, { t: 'welcome', id: p.id, name: p.name, map, share: shareAddrs(), players: [...players.values()].filter((o) => o !== p).map((o) => ({ ...summary(o), st: o.st })) });
        broadcast({ t: 'join', ...summary(p) }, p);
        console.log(`+ ${p.name} (${players.size} online)`);
        spawn(p); broadcast(board());
        break;
      case 'name': p.name = uniqueName(cleanName(m.name), p); broadcast(board()); break;
      case 'st':   // movement snapshot: relayed as is (the receiver interpolates); the server keeps the last one for late joiners
        if (!players.has(p.id) || !Array.isArray(m.p)) return;
        p.st = { p: m.p, y: m.y, pi: m.pi, w: m.w, c: m.c, g: m.g, v: m.v };
        broadcast({ t: 'st', id: p.id, ...p.st }, p);
        break;
      case 'fire': if (players.has(p.id) && p.alive) p.spawnAt = 0, broadcast({ t: 'fire', id: p.id, w: m.w, o: m.o, e: m.e, n: m.n, k: m.k }, p); break;
      case 'hit': if (players.has(p.id)) onHit(p, m); break;
      case 'ping': send(p, { t: 'pong', c: m.c }); break;
      case 'map':   // switch everyone to another map: clients reload into it, the match restarts
        if (!players.has(p.id) || !MAPS.has(m.name) || m.name === map) return;
        map = m.name; console.log(`mapa trocado para ${map} por ${p.name}`);
        broadcast({ t: 'map', name: map }); newMatch();
        break;
    }
  });
  ws.on('close', () => {
    if (!players.delete(p.id)) return;
    broadcast({ t: 'leave', id: p.id }); broadcast(board());
    console.log(`- ${p.name} (${players.size} online)`);
  });
}
for (const s of [server, secure]) if (s) new WebSocketServer({ server: s, path: '/ws', maxPayload: 16 * 1024 }).on('connection', onConnection).on('error', () => { /* reported by the http server's own error handler */ });

setInterval(() => {
  const t = now();
  if (over) { if (t >= over.until) newMatch(); return; }
  if (t >= matchEndsAt && players.size) { endMatch(); return; }
  if (!players.size) matchEndsAt = t + MATCH_TIME * 1000;               // the clock only runs with someone on
  for (const p of players.values()) if (!p.alive && p.respawnAt && t >= p.respawnAt) spawn(p);
}, 100);
setInterval(() => { if (players.size) broadcast(board()); }, 5000);   // clock resync

const onListenError = (port) => (e) => { console.error(e.code === 'EADDRINUSE' ? `\nA porta ${port} já está em uso: o servidor já está rodando em outra janela? (ou use PORT=27060 npm run lan:serve)\n` : e.message); process.exit(1); };
server.on('error', onListenError(PORT));
// the addresses to hand out: the office LAN first (private ranges), then Radmin / Hamachi (26.x / 25.x), then the rest
const ADDRS = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list || []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => {
  const ip = i.address, vpn = /radmin|hamachi/i.test(name) || /^(26|25)\./.test(ip), lan = /^(192\.168|10)\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  return { name, ip, kind: vpn ? 'Radmin/Hamachi' : lan ? 'rede local' : 'outra', rank: lan ? 0 : vpn ? 1 : 2, url: `http://${ip}:${PORT}/` };
})).sort((a, b) => a.rank - b.rank);
export const shareAddrs = () => ADDRS.filter((a) => a.rank < 2).map((a) => ({ kind: a.kind, url: a.url }));
server.listen(PORT, '0.0.0.0', () => {
  const line = '='.repeat(64), main = ADDRS[0];
  console.log(`\n${line}\n  MATA-MATA LAN RODANDO  (mapa ${map}, primeiro a ${FRAG_LIMIT} abates ou ${MATCH_TIME / 60} min)\n${line}`);
  if (main) console.log(`\n  >>> MANDE PARA OS AMIGOS:   ${main.url}   (${main.kind})\n`);
  for (const a of ADDRS.slice(1)) console.log(`      também:  ${a.url}   (${a.kind}${a.kind === 'outra' ? ': ' + a.name : ''})`);
  console.log(`      neste PC: http://localhost:${PORT}/`);
  if (secure) console.log(`      HTTPS opcional (segura o Ctrl+W; aceitar o certificado uma vez): https://<mesmo ip>:${PORT + 1}/`);
  console.log(`\n  Porta: ${PORT} (TCP). Na primeira vez o Windows pergunta sobre o firewall: marque redes privadas E públicas`);
  console.log(`  (Radmin/Hamachi contam como públicas). Deixe esta janela aberta enquanto jogam; Ctrl+C encerra.\n${line}\n`);
});
// pre-gzip what every player downloads, in the background, so the first one to join doesn't wait for it
setTimeout(async () => {
  for (const f of ['models/swat.glb', 'models/butterfly.glb', 'models/dm_arena.webp.glb', 'models/ak47.glb', 'models/awp.glb', 'models/knife.glb', 'models/c4.glb', 'index.html']) {
    const file = join(ROOT, f), st = await stat(file).catch(() => null); if (!st) continue;
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    gzCache.set(file, { etag, gz: gzipSync(await readFile(file), { level: 6 }) });
    await new Promise((r) => setTimeout(r, 0));
  }
}, 100);
if (secure) { secure.on('error', (e) => console.warn(`HTTPS on ${PORT + 1} off: ${e.code || e.message}`)); secure.listen(PORT + 1, '0.0.0.0'); }
