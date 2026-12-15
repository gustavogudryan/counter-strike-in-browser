import * as THREE from 'three';
import { bus, Events } from '../core/EventBus.js';
import { state } from '../core/GameState.js';
import { MAP_NAME, MAP_KEY } from '../core/Constants.js';

const SEND_HZ = 30;
const NAME_KEY = 'cs2.name';
const r2 = (x) => Math.round(x * 100) / 100, r3 = (x) => Math.round(x * 1000) / 1000;
const _v = new THREE.Vector3();

/**
 * LAN client (server/lan.mjs). Connects to ws(s)://<page host>/ws; when nothing answers (vite dev, GitHub Pages, opened from
 * disk) `online` stays false and the game runs the offline deathmatch against bots. Sends the local player's movement at
 * 30 Hz, its shots (for remote tracers / sound) and its hits (the server applies them); turns server messages into remote
 * players (BotManager.addRemote) and into the same bus events the offline game uses, so HUD / Sfx / Impacts need no net code.
 */
export class Net {
  constructor(game) {
    this.game = game; this.online = false; this.id = 0; this.ws = null;
    this.remotes = new Map();   // id -> RemotePlayer
    this.sendT = 0; this.pingT = 0; this.ping = 0;
    this.name = Net.storedName();
    bus.on(Events.WEAPON_FIRE, (e) => { if (e.shooter === 'player') this._sendFire(e); });
  }

  /** Reload into another map (the stored choice, so the reload keeps it; ?map= in the URL would override it, so drop that). */
  static switchMap(name) {
    try { localStorage.setItem(MAP_KEY, name); } catch { /* ignore */ }
    const u = new URL(location.href); u.searchParams.delete('map'); location.replace(u.toString());
  }
  /** Start-screen map picker: online it switches the whole match (server), offline just this page. */
  requestMap(name) { if (this.online) this._send({ t: 'map', name }); else Net.switchMap(name); }

  static storedName() { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } }
  setName(n) {
    n = String(n || '').trim().slice(0, 16); if (!n) return;
    this.name = n; state.playerName = n;
    try { localStorage.setItem(NAME_KEY, n); } catch { /* session only */ }
    this._send({ t: 'name', name: n });
  }

  /** Resolve true once welcomed by a LAN server, false within `timeout` ms otherwise. */
  connect(timeout = 1500) {
    if (new URLSearchParams(location.search).has('offline')) return Promise.resolve(false);
    return new Promise((resolve) => {
      let done = false; const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      let ws;
      try { ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`); } catch { finish(false); return; }
      const timer = setTimeout(() => { finish(false); try { ws.close(); } catch { /* ignore */ } }, timeout);
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', name: this.name || state.playerName }));
      ws.onerror = () => { clearTimeout(timer); finish(false); };
      ws.onclose = () => {
        clearTimeout(timer); finish(false);
        if (this.online) { this.online = false; this._lost(); }
      };
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'welcome') {
          if (m.map && m.map !== MAP_NAME) { Net.switchMap(m.map); return; }   // the match is on another map: load that one
          clearTimeout(timer); this.ws = ws; this.online = true; this._welcome(m); finish(true); return;
        }
        if (this.online) this._handle(m);
      };
    });
  }

  _send(m) { if (this.online && this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }

  _welcome(m) {
    this.id = m.id; state.playerName = m.name; this.share = m.share || [];
    for (const p of m.players) { const r = this._remote(p.id, p.name); if (p.st) r.applyState(p.st); if (!p.alive) r.hideDead(); }
  }

  _remote(id, name) {
    let r = this.remotes.get(id);
    if (!r) { r = this.game.bots.addRemote(id, name); this.remotes.set(id, r); }
    return r;
  }

  _handle(m) {
    const dm = this.game.round;
    switch (m.t) {
      case 'join': this._remote(m.id, m.name).hideDead(); break;
      case 'leave': { const r = this.remotes.get(m.id); if (r) { this.game.bots.removeBot(r); this.remotes.delete(m.id); } break; }
      case 'st': this.remotes.get(m.id)?.applyState(m); break;
      case 'fire': this.remotes.get(m.id)?.netFire(m); break;
      case 'spawn':
        if (m.id === this.id) dm.respawnPlayer();
        else { const r = this.remotes.get(m.id); if (r) this.remotes.set(m.id, this.game.bots.respawnRemote(r)); }
        break;
      case 'dmg':
        if (m.to === this.id) {
          const att = this.remotes.get(m.from);
          this.game.combat.netDamage({ hp: m.hp, armor: m.armor, amount: m.amount, dir: m.dir ? _v.fromArray(m.dir).clone() : null, attacker: att, attackerName: m.fromName, weapon: m.w, part: m.part });
        } else { const r = this.remotes.get(m.to); if (r) { r.hp = m.hp; r.armor = m.armor; } }
        break;
      case 'kill': {
        if (m.victim !== this.id) {
          const r = this.remotes.get(m.victim);
          if (r?.alive) r.netDie(r.lastHitDir, m.w, m.hs);
          const mine = m.killer === this.id;
          if (mine) state.kills++;
          bus.emit(Events.KILL, { killer: mine ? 'player' : m.killerName, victim: m.victimName, weapon: m.w, headshot: m.hs });
        }
        break;
      }
      case 'board':
        for (const p of m.players) { const r = this.remotes.get(p.id); if (r) r.name = p.name; }   // renames
        dm.netBoard(m, this.id, this.ping); break;
      case 'map': Net.switchMap(m.name); break;
      case 'pong': this.ping = Math.round(performance.now() - m.c); break;
    }
  }

  _lost() {
    for (const r of this.remotes.values()) this.game.bots.removeBot(r);
    this.remotes.clear();
    this.game.round.netLost?.();
  }

  /** A local hit on a remote player: the shooter decides, the server applies (RemotePlayer.takeDamage). */
  sendHit(remote, e) {
    const d = e.dir;
    this._send({ t: 'hit', to: remote.netId, dmg: e.amount, armor: remote.armor, part: e.part, w: e.weapon, dir: d ? [r3(d.x), r3(d.y), r3(d.z)] : null });
  }

  _sendFire(e) {
    if (!this.online) return;
    if (e.melee) { this._send({ t: 'fire', w: 'knife', k: e.kind }); return; }
    const end = e.hit ? e.hit.point : _v.copy(e.origin).addScaledVector(e.dir, 200);
    const n = e.hit && !e.hit.entity ? e.hit.normal : null;
    this._send({ t: 'fire', w: e.weapon, o: [r2(e.origin.x), r2(e.origin.y), r2(e.origin.z)], e: [r2(end.x), r2(end.y), r2(end.z)], n: n ? [r2(n.x), r2(n.y), r2(n.z)] : null });
  }

  update(dt) {
    if (!this.online) return;
    this.pingT -= dt;
    if (this.pingT <= 0) { this.pingT = 2; this._send({ t: 'ping', c: performance.now() }); }
    this.sendT -= dt;
    if (this.sendT > 0) return;
    this.sendT += 1 / SEND_HZ; if (this.sendT < 0) this.sendT = 0;
    const p = this.game.player, pos = p.position, v = p.velocity;
    if (!state.player.alive) return;
    this._send({ t: 'st', p: [r2(pos.x), r2(pos.y), r2(pos.z)], y: r3(p.yaw), pi: r3(p.pitch), w: state.player.weapon, c: p.crouching ? 1 : 0, g: p.grounded ? 1 : 0, v: [r2(v.x), r2(v.z)] });
  }
}
