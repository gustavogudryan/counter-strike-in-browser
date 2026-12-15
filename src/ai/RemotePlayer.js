import * as THREE from 'three';
import { bus, Events } from '../core/EventBus.js';
import { Bot } from './Bot.js';

const _v = new THREE.Vector3(), _n = new THREE.Vector3();
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const INTERP = 0.07;                  // s: exponential smoothing toward the newest 30 Hz snapshot (~1-2 packets of delay)

/**
 * A LAN opponent: the bot body (SWAT rig, directional clips, skin-fitted hitboxes, death clip, dropped rifle) with the AI
 * replaced by network snapshots. Lives in BotManager.bots, so radar, footsteps, Spotter and the player's hittables all
 * see it without changes. Hits on it go to the server (takeDamage); its death and respawn come from the server.
 */
export class RemotePlayer extends Bot {
  constructor(mgr, { id, name, model, build }) {
    super(mgr, { name, model, profile: 'standard', spawn: new THREE.Vector3(0, -200, 0), route: [], build, team: 't' });
    this.remote = true; this.netId = id; this.state = 'remote'; this.helmet = true;
    this.target = null; this.weapon = 'ak47'; this._placed = false;
    this.lastHitDir = null;
    // AWP in the same hands (origin at the grip like the AK); shown instead of the AK when the player holds it
    const R = this.parts.Rifle;
    if (mgr.awp) { this.awp = mgr.awp.clone(true); this.awp.traverse((o) => { if (o.isMesh) o.castShadow = true; }); this.awp.visible = false; this.group.add(this.awp); }
    this.ak = R; this.akMuzzle = this.parts.Muzzle;
    this.awpMuzzle = this.awp?.getObjectByName('Muzzle') || this.awp;
    this.group.visible = false;       // until the first snapshot places it
  }

  /** Server respawn: alive again, hidden until the first movement snapshot places it (Bot.respawn resets the body). */
  respawn() {
    super.respawn(this.position.set(0, -200, 0), 0);
    this.state = 'remote'; this._placed = false; this.target = null; this.group.visible = false; this.lastHitDir = null;
    this.weapon = null; this._setWeapon('ak47');
  }

  /** Dead / not yet spawned: off the map, not hittable. */
  hideDead() { this.alive = false; this.group.visible = false; }

  applyState(s) {
    this.target = s;
    if (!this._placed && s.p) { this.position.fromArray(s.p); this.yaw = this.aimYaw = s.y || 0; this._placed = true; }
  }

  _setWeapon(w) {
    if (w === this.weapon) return;
    this.weapon = w;
    if (this.ak) this.ak.visible = w === 'ak47';
    if (this.awp) this.awp.visible = w === 'awp';
    const g = w === 'awp' && this.awp ? 'awp' : 'ak';
    this.parts.Rifle = this[g]; this.parts.Muzzle = this[g + 'Muzzle'];
  }

  update(dt) {
    if (!this.alive) { if (this.group.visible) this._updateDeath(dt); return; }
    this.animT += dt; this.stateT += dt; this.hurtT = (this.hurtT ?? 99) + dt;
    if (this.protectT > 0) this.protectT -= dt;
    const s = this.target;
    if (s && s.p) {
      this.group.visible = true;
      const k = 1 - Math.exp(-dt / INTERP);
      this.position.lerp(_v.fromArray(s.p), k);
      this.yaw += wrap((s.y || 0) - this.yaw) * k; this.aimYaw = this.yaw;
      this.aimPitch += ((s.pi || 0) - this.aimPitch) * k;
      this.crouchWant = s.c ? 1 : 0; this.aimWant = 1; this.airborne = s.g === 0;
      const vx = s.v?.[0] || 0, vz = s.v?.[1] || 0;
      this.realSpeed = this.speed = Math.hypot(vx, vz);
      if (this.realSpeed > 0.05) this.moveDir = Math.atan2(-vx, -vz);
      this._setWeapon(s.w || 'ak47');
    }
    this.group.position.copy(this.position); this.group.rotation.set(0, this.yaw, 0);
    this._animate(dt);
    if (this.weapon === 'knife') for (const g of [this.ak, this.awp]) if (g) g.visible = false;
  }

  /** Remote shot: muzzle flash, tracer, sound and the wall impact at the shooter's reported end point. */
  netFire(m) {
    if (!this.alive) return;
    this.protectT = 0;                                               // the server ends its protection on the same message
    if (m.w === 'knife') { bus.emit(Events.SOUND, { name: 'knife_remote', pos: this.position.clone() }); return; }
    if (!m.e) return;
    const muzzle = new THREE.Vector3(); (this.parts.Muzzle || this.group).getWorldPosition(muzzle);
    const end = new THREE.Vector3().fromArray(m.e), dir = end.clone().sub(muzzle).normalize();
    const wallHit = m.n ? { point: end, normal: _n.fromArray(m.n).clone() } : null;
    bus.emit(Events.BOT_SHOOT, { bot: this, weapon: m.w, muzzle, dir, end, hitPlayer: false, hitPoint: end, wallHit });
  }

  /** Our bullet / knife: the server applies it (and answers with dmg / kill). Blood and the hit sound already played locally. */
  takeDamage(e) {
    if (!this.alive || this.protectT > 0) return;                    // spawn-protected: the server would drop it anyway
    this.flinch = 1; this.hurtT = 0; this.lastHitDir = e.dir?.clone?.() || null;
    this.game.net.sendHit(this, e);
  }

  /** Server says dead: death clip, dropped rifle, death sound / blood pool (BOT_DEATH), no AI-side bookkeeping. */
  netDie(dir, weapon, headshot) {
    for (const g of [this.ak, this.awp]) if (g && this.parts.Rifle !== g) g.visible = false;   // only the held gun drops
    this.die(dir, null, weapon, headshot);
  }
}
