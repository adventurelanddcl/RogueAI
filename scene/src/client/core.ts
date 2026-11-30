// Client core: server clock, synced-state accessors, local player identity, small math helpers.
import { Entity, InputAction, engine, Transform } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { isStateSyncronized } from '@dcl/sdk/network'
import { getPlayer } from '@dcl/sdk/players'
import { movePlayerTo } from '~system/RestrictedActions'
import { ISLAND, PlayerState, RaidPhase, toIsland, toScene } from '../shared/config'
import { Shot, ShotEnd, room } from '../shared/messages'
/** The recharge key (1): with a power cell in hand it recharges the rifle (the mobile RECHARGE button
 *  presses it). The rifle fires with the mouse only; the jet's guns fire with the mouse or E
 *  (flight.ts). */
export const KEY_FIRE = InputAction.IA_ACTION_3
/** Revive (4): held in a downed teammate's ring for PLAYER.reviveMs (the mobile revive button
 *  presses it while held). revive.ts */
export const KEY_REVIVE = InputAction.IA_ACTION_6

import {
  BossHealth,
  BossState,
  Chunks,
  Elevator,
  Factory,
  Hazards,
  Heartbeat,
  Jets,
  Minions,
  Piles,
  RaidState,
  Records,
  Roster
} from '../shared/schemas'

// ------------------------------------------------------------------- clock
let offset = 0
let haveOffset = false
let lastHb = 0
let lastHbSeenAt = 0

export function serverNow() {
  return Date.now() + offset
}

export function isServerAlive() {
  if (!isStateSyncronized()) return false
  return lastHbSeenAt > 0 && Date.now() - lastHbSeenAt < 6000
}

export function clockSystem() {
  const hb = single(Heartbeat)
  if (!hb) return
  if (hb.now !== lastHb) {
    lastHb = hb.now
    lastHbSeenAt = Date.now()
    const sample = hb.now - Date.now()
    if (!haveOffset) {
      offset = sample
      haveOffset = true
    } else offset += (sample - offset) * 0.25
  }
}

// ------------------------------------------------------------- synced state
type AnyComp = { componentId: number }
const cache = new Map<number, Entity>()

export function single<T>(c: AnyComp & { getOrNull(e: Entity): T | null }): T | null {
  const e = cache.get(c.componentId)
  if (e !== undefined) {
    const v = c.getOrNull(e)
    if (v) return v
    cache.delete(c.componentId)
  }
  for (const [ent] of engine.getEntitiesWith(c as never)) {
    cache.set(c.componentId, ent as Entity)
    return c.getOrNull(ent as Entity)
  }
  return null
}

export const raid = () => single(RaidState)
export const boss = () => single(BossState)
export const health = () => single(BossHealth)
export const roster = () => single(Roster)
export const piles = () => single(Piles)
export const minions = () => single(Minions)
export const chunks = () => single(Chunks)
export const hazards = () => single(Hazards)
export const records = () => single(Records)
export const elevator = () => single(Elevator)
export const factory = () => single(Factory)
export const jets = () => single(Jets)

export function phase(): RaidPhase {
  return (raid()?.phase ?? RaidPhase.Lobby) as RaidPhase
}

// ----------------------------------------------------------------- identity
export const me = { address: '', name: 'Scrapper', ready: false }

export function identitySystem() {
  if (me.ready) return
  const p = getPlayer()
  if (p && p.userId) {
    me.address = p.userId.toLowerCase()
    me.name = p.name || 'Scrapper'
    me.ready = true
  }
}

export function myRosterEntry() {
  const r = roster()
  if (!r || !me.address) return null
  return r.list.find((m) => m.address === me.address) ?? null
}

export function inRaid() {
  return myRosterEntry() !== null
}

export function amAlive() {
  const m = myRosterEntry()
  return !!m && m.state === PlayerState.Alive
}

export function amFlying() {
  const m = myRosterEntry()
  return !!m && m.flying
}

// ------------------------------------------------------------------ island
// Every foundry entity hangs under this root, so it is placed in island coordinates (see ISLAND).
let island: Entity | undefined

export function islandRoot(): Entity {
  if (island === undefined) {
    island = engine.addEntity()
    Transform.create(island, { position: Vector3.create(ISLAND.x, ISLAND.y, ISLAND.z) })
  }
  return island
}

/** The local player's feet, in island coordinates. */
export function playerPos(): Vector3 {
  const t = Transform.getOrNull(engine.PlayerEntity)
  return t ? toIsland(t.position) : Vector3.create(70, 13, 22)
}

/** The camera, in island coordinates. */
export function cameraRay() {
  const t = Transform.getOrNull(engine.CameraEntity)
  if (!t) return null
  const dir = Vector3.rotate(Vector3.Forward(), t.rotation)
  return { origin: toIsland(t.position), dir: Vector3.normalize(dir), rot: t.rotation }
}

/** movePlayerTo with island positions. */
export function movePlayer(o: { newRelativePosition: Vector3; cameraTarget?: Vector3; avatarTarget?: Vector3; duration?: number }) {
  return movePlayerTo({
    ...o,
    newRelativePosition: toScene(o.newRelativePosition),
    cameraTarget: o.cameraTarget && toScene(o.cameraTarget),
    avatarTarget: o.avatarTarget && toScene(o.avatarTarget)
  })
}

/** An island position in scene coordinates, as Vector3 (player physics and other engine-frame calls). */
export function scenePos(x: number, y: number, z: number): Vector3 {
  return Vector3.create(x + ISLAND.x, y + ISLAND.y, z + ISLAND.z)
}

// --------------------------------------------------------------------- math
export type Pose = { p: Vector3; r: Quaternion; s: Vector3 }

export function pose(p: Vector3, r = Quaternion.Identity(), s = Vector3.One()): Pose {
  return { p, r, s }
}

export function eul(x: number, y: number, z: number) {
  return Quaternion.fromEulerDegrees(x, y, z)
}

/** child pose expressed in parent's space -> parent space */
export function compose(parent: Pose, local: Pose): Pose {
  const sp = Vector3.create(local.p.x * parent.s.x, local.p.y * parent.s.y, local.p.z * parent.s.z)
  return {
    p: Vector3.add(parent.p, Vector3.rotate(sp, parent.r)),
    r: Quaternion.multiply(parent.r, local.r),
    s: Vector3.create(parent.s.x * local.s.x, parent.s.y * local.s.y, parent.s.z * local.s.z)
  }
}

export function inverseCompose(parent: Pose, world: Pose): Pose {
  const inv = Quaternion.create(-parent.r.x, -parent.r.y, -parent.r.z, parent.r.w)
  const d = Vector3.rotate(Vector3.subtract(world.p, parent.p), inv)
  return {
    p: Vector3.create(d.x / parent.s.x, d.y / parent.s.y, d.z / parent.s.z),
    r: Quaternion.multiply(inv, world.r),
    s: Vector3.create(world.s.x / parent.s.x, world.s.y / parent.s.y, world.s.z / parent.s.z)
  }
}

export function lerpPose(a: Pose, b: Pose, t: number): Pose {
  return {
    p: Vector3.lerp(a.p, b.p, t),
    r: Quaternion.slerp(a.r, b.r, t),
    s: Vector3.lerp(a.s, b.s, t)
  }
}

export function ease(t: number) {
  return t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t)
}

export function easeOutBack(t: number) {
  const c1 = 1.4
  const c3 = c1 + 1
  const x = Math.min(1, Math.max(0, t))
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2)
}

export function rayHitSphere(o: Vector3, d: Vector3, c: Vector3, r: number): number {
  const ox = o.x - c.x
  const oy = o.y - c.y
  const oz = o.z - c.z
  const b = ox * d.x + oy * d.y + oz * d.z
  const cc = ox * ox + oy * oy + oz * oz - r * r
  const disc = b * b - cc
  if (disc < 0) return -1
  const s = Math.sqrt(disc)
  const t0 = -b - s
  if (t0 > 0) return t0
  const t1 = -b + s
  return t1 > 0 ? 0.01 : -1
}

export function flatDist(a: Vector3, x: number, z: number) {
  return Math.hypot(a.x - x, a.z - z)
}

/** Tells the server about a shot or a throw (island points: from the gun to where it ended), so the
 *  other guards see it fly; it passes it on to everyone as `fired`. */
export function sendShot(w: Shot, from: Vector3, to: Vector3, end: ShotEnd) {
  room.send('fire', { w, ox: from.x, oy: from.y, oz: from.z, tx: to.x, ty: to.y, tz: to.z, end })
}
