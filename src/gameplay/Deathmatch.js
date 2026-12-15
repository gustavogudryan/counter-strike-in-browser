import * as THREE from 'three';
import { bus, Events } from '../core/EventBus.js';
import { state, resetRound } from '../core/GameState.js';
import { Cheats } from './Cheats.js';

const FRAG_LIMIT = 30, MATCH_TIME = 600, RESPAWN = 3, BOT_RESPAWN = 4, END_HOLD = 10;
export const PROTECT = 2;    // s of spawn protection; firing ends it (server/lan.mjs PROTECT_MS online)
const _ray = new THREE.Ray(), _o = new THREE.Vector3(), _d = new THREE.Vector3();

/**
 * Free-for-all deathmatch on the A-site slice: no bomb, no rounds, everyone respawns 3 s after dying at the spawn point
 * furthest from the living enemies, first to FRAG_LIMIT or the most kills when the clock runs out wins.
 * Offline (no LAN server answered, see Net): the player against roaming bots (?botcount=0..5, default 5); this class owns
 * the clock, respawns and the scoreboard. Online: server/lan.mjs owns all of that and this class just mirrors its board.
 * Same interface Game / main.js / HUD use on Round: start, spawnPlayer, update, restart, canRestart, cheats, skipFreeze.
 */
export class Deathmatch {
  constructor(game) {
    this.game = game; this.dm = true; this.endT = 0; this.respawnT = 0; this.botT = {}; this.tally = {};
    this.cheats = game.cheats = new Cheats(game, this);
    state.mode = 'dm';
    const q = new URLSearchParams(location.search);
    this.botCount = q.has('botcount') ? THREE.MathUtils.clamp(Math.round(+q.get('botcount') || 0), 0, 5) : 5;
    bus.on(Events.PLAYER_DEATH, (e) => {
      if (this.cheats.god) { state.player.alive = true; state.player.hp = 100; return; }
      const k = game.bots?.bots.find((b) => b === e.attacker || b.name === e.attackerName);
      game.player.deathLook = k ? k.position.clone() : null;
      state.respawnIn = RESPAWN;
      if (this.online) return;
      this.respawnT = RESPAWN;
      this._count(e.attackerName, 'k'); this._count(state.playerName, 'd'); this._board();
    });
    bus.on(Events.WEAPON_FIRE, (e) => { if (e.shooter === 'player') state.player.protectT = 0; });   // shooting gives the protection up
    bus.on(Events.BOT_DEATH, (e) => {
      if (this.online || e.bot.remote) return;
      this.botT[e.bot.slot] = BOT_RESPAWN;
      this._count(e.bot.name, 'd'); this._count(e.killer === 'player' ? state.playerName : e.killer, 'k'); this._board();
    });
  }

  get online() { return !!this.game.net?.online; }
  get canRestart() { return false; }       // the next match starts on its own
  skipFreeze() {}

  start() {
    resetRound();
    Object.assign(state, { phase: 'live', side: 'ct', mode: 'dm', fragLimit: FRAG_LIMIT, roundTime: MATCH_TIME, respawnIn: 0 });
    this.endT = 0; this.respawnT = 0; this.botT = {}; this.tally = {};
    bus.emit(Events.ROUND_START, {});
    if (this.online) { this.game.bots.dm = true; this.game.bots.enabled = false; }
    else this.game.bots.spawnDM(this.cheats.explore ? 0 : this.botCount);
    this._board();
  }

  restart() { state.round++; this.start(); this.respawnPlayer(); }

  spawnPlayer() { const s = this.pickSpawn(false); this.game.player.spawn(s.pos, s.yaw * 180 / Math.PI); }

  respawnPlayer() {
    Object.assign(state.player, { hp: 100, armor: 100, alive: true, defusing: false, planting: false, hasBomb: false });
    state.respawnIn = 0; this.respawnT = 0; state.player.protectT = PROTECT;
    this.spawnPlayer();
    this.game.weapons.resetLoadout();
    this.game.hud?.onRespawn();
  }

  /**
   * The nav node / spawn marker furthest from every living enemy (one of the best four, so spawns don't repeat), facing
   * the most open of eight directions (so nobody spawns staring into a wall). `forBot`: the local player counts as an enemy.
   */
  pickSpawn(forBot) {
    const g = this.game, m = g.map.markers, nav = g.bots.nav;
    // the map's own deathmatch spots when it has them (hidden along walls), else every nav node / spawn marker
    const cands = m.spawnDM?.length ? m.spawnDM : [...Object.values(nav.nodes), ...(m.spawnT || []), ...(m.spawnCT ? [m.spawnCT] : [])];
    const enemies = g.bots.bots.filter((b) => b.alive && b.group.visible).map((b) => b.position);
    if (forBot && state.player.alive) enemies.push(g.player.position);
    const bvh = g.map.collider.geometry.boundsTree;
    // hidden first (no living enemy has a line of sight to the spawn's head), then furthest from the nearest enemy
    const seen = (p) => enemies.some((e) => {
      _o.set(e.x, e.y + 1.6, e.z); _d.set(p.x, p.y + 1.5, p.z).sub(_o); const L = _d.length(); if (L < 0.5) return true;
      _ray.set(_o, _d.normalize()); const h = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, L); return !h || h.distance > L - 0.3;
    });
    const scored = cands.map((p) => ({ p, d: (enemies.length ? Math.min(...enemies.map((e) => e.distanceTo(p))) : Math.random()) + (enemies.length && !seen(p) ? 1000 : 0) }));
    scored.sort((a, b) => b.d - a.d);
    const pos = scored[Math.floor(Math.random() * Math.min(3, scored.length))].p;
    let yaw = 0, best = -1;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      _ray.set(_o.copy(pos).setY(pos.y + 1.5), _d.set(-Math.sin(a), 0, -Math.cos(a)));
      const h = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, 40), free = h ? h.distance : 40;
      if (free > best) { best = free; yaw = a; }
    }
    return { pos: pos.clone(), yaw };
  }

  update(dt) {
    this.cheats.update();
    if (state.phase === 'over') { this.endT += dt; if (!this.online && this.endT >= END_HOLD) this.restart(); return; }
    state.roundTime = Math.max(0, state.roundTime - dt);
    if (state.player.protectT > 0) state.player.protectT = Math.max(0, state.player.protectT - dt);
    if (!state.player.alive) state.respawnIn = Math.max(0, state.respawnIn - dt);
    if (this.online) return;
    if (!state.player.alive) { this.respawnT -= dt; if (this.respawnT <= 0) this.respawnPlayer(); }
    for (const slot of Object.keys(this.botT)) { if ((this.botT[slot] -= dt) <= 0) { delete this.botT[slot]; this.game.bots.respawnBot(+slot); } }
    const top = state.board[0];
    if (state.roundTime <= 0 || (top && top.k >= FRAG_LIMIT)) this._end(top ? top.name : state.playerName);
  }

  _end(winner) {
    if (state.phase === 'over') return;
    state.phase = 'over'; this.endT = 0;
    const w = state.board.find((p) => p.name === winner);
    bus.emit(Events.ROUND_END, { winner: 'DM', title: `${winner} venceu`, reason: `${w?.k ?? 0} abates`, kills: state.kills, playerAlive: true });
  }

  _count(name, key) { if (!name) return; const t = (this.tally[name] ||= { k: 0, d: 0 }); t[key]++; }

  /** Offline scoreboard: the player + the bots, most kills first. */
  _board() {
    if (this.online) return;
    const names = [state.playerName, ...this.game.bots.bots.filter((b) => !b.remote).map((b) => b.name)];
    state.board = [...new Set(names)].map((name) => ({ name, k: this.tally[name]?.k ?? 0, d: this.tally[name]?.d ?? 0, me: name === state.playerName }))
      .sort((a, b) => b.k - a.k || a.d - b.d);
  }

  /** Online: mirror the server's board / clock / match end. */
  netBoard(m, myId, ping) {
    state.board = m.players.map((p) => ({ name: p.name, k: p.k, d: p.d, me: p.id === myId, ping: p.id === myId ? ping : null })).sort((a, b) => b.k - a.k || a.d - b.d);
    state.kills = m.players.find((p) => p.id === myId)?.k ?? state.kills;
    state.roundTime = m.left; state.fragLimit = m.limit;
    if (m.over && state.phase !== 'over') this._end(m.over.winner);
    else if (!m.over && state.phase === 'over') { state.phase = 'live'; bus.emit(Events.ROUND_START, {}); }
  }

  netLost() { this.game.hud?._alert('CONEXÃO LAN PERDIDA — RECARREGUE A PÁGINA'); }
}
