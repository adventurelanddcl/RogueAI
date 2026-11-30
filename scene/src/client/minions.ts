// Minions on the client: rendered from the synced list, moved deterministically, local contact damage.
import { Animator, ColliderLayer, Entity, GltfContainer, Transform, VisibilityComponent, engine } from '@dcl/sdk/ecs'
import { Color3, Vector3 } from '@dcl/sdk/math'
import { DMG, MINION, MinionKind, POUNCE, SPIDER_WALK } from '../shared/config'
import { minionPosAt } from '../shared/math'
import { room } from '../shared/messages'
import { canBeHit, takeDamage } from './combat'
import { amFlying, eul, flatDist, islandRoot, minions, playerPos, serverNow } from './core'
import { CARRY, sfx } from './audio'
import { Decal, MODEL, blueSparks, dust, explosion, freeDecal, impact, placeDecal, sparks, takeDecal } from './vfx'

/** A spider bot's clip (its model's own, played by the Animator): walking, standing, or legs flung out
 *  in a leap or the drop from the boss's belly. */
type Clip = 'walk' | 'idle' | 'pounce'
const CLIPS: Clip[] = ['walk', 'idle', 'pounce']
type View = { e: Entity; kind: MinionKind; id: number; pos: Vector3; yaw: number; zapDecal: Decal | null; zapDone: number; clip: Clip | '' }
const views = new Map<number, View>()
const pool: View[] = []
const touched = new Set<number>()
// spider bots still in the air after dropping from the belly (for their landing clank)
const airborne = new Set<number>()
const tireHit = new Set<number>()

const MODELS: Record<number, string> = {
  [MinionKind.Rat]: 'spider_bot',
  [MinionKind.Tire]: 'saw_drone',
  [MinionKind.Drone]: 'drone2'
}

function take(kind: MinionKind, id: number): View {
  const i = pool.findIndex((v) => v.kind === kind)
  let v: View
  if (i >= 0) {
    v = pool.splice(i, 1)[0]
    VisibilityComponent.getMutable(v.e).visible = true
  } else {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot() })
    GltfContainer.create(e, {
      src: MODEL(MODELS[kind]),
      visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
    VisibilityComponent.create(e, { visible: true })
    if (kind === MinionKind.Rat) {
      // the walk plays at the bot's own speed, so the feet keep pace with the floor
      Animator.create(e, {
        states: CLIPS.map((clip) => ({ clip, playing: false, loop: true, speed: clip === 'walk' ? MINION.ratSpeed / (SPIDER_WALK.stride / SPIDER_WALK.cycle) : 1, weight: 1 }))
      })
    }
    v = { e, kind, id, pos: Vector3.Zero(), yaw: 0, zapDecal: null, zapDone: 0, clip: '' }
  }
  v.id = id
  v.zapDone = 0
  return v
}

/** Plays `clip` on a spider bot, the others stopped (written only when it changes). */
function play(v: View, clip: Clip) {
  if (v.clip === clip) return
  v.clip = clip
  for (const s of Animator.getMutable(v.e).states) s.playing = s.clip === clip
}

/** 0..1 through a spider bot's leap (its zapAt is when it took off), or -1 when it is not leaping. */
function pounceAt(m: { kind: number; zapAt: number }, now: number) {
  if (m.kind !== MinionKind.Rat || !m.zapAt) return -1
  const k = (now - Number(m.zapAt)) / POUNCE.ms
  return k >= 0 && k <= 1 ? k : -1
}

function release(v: View) {
  VisibilityComponent.getMutable(v.e).visible = false
  Transform.getMutable(v.e).position = Vector3.create(0, -40, 0)
  if (v.zapDecal) freeDecal(v.zapDecal)
  v.zapDecal = null
  pool.push(v)
}

/** Where each drawn drone is (island coordinates), for the minimap. */
export function dronePositions(): { id: number; pos: Vector3 }[] {
  const out: { id: number; pos: Vector3 }[] = []
  for (const v of views.values()) if (v.kind === MinionKind.Drone) out.push({ id: v.id, pos: v.pos })
  return out
}

/** The spider bots where they are now (the minimap). */
export function spiderPositions(): { id: number; pos: Vector3 }[] {
  const out: { id: number; pos: Vector3 }[] = []
  for (const v of views.values()) if (v.kind === MinionKind.Rat) out.push({ id: v.id, pos: v.pos })
  return out
}

export function minionVolumes(): { id: number; c: Vector3; r: number }[] {
  const out: { id: number; c: Vector3; r: number }[] = []
  for (const v of views.values()) {
    const r = v.kind === MinionKind.Rat ? 0.75 : v.kind === MinionKind.Tire ? 1.25 : 0.9
    out.push({ id: v.id, c: v.pos, r })
  }
  return out
}

export function minionDied(id: number, x: number, z: number, kind: number, boom: boolean) {
  const v = views.get(id)
  const p = v ? v.pos : Vector3.create(x, 0.6, z)
  // every bot and drone goes up in a proper blast, shot down or blown up against its target
  const at = Vector3.create(p.x, p.y + 0.3, p.z)
  const drone = kind === MinionKind.Drone
  explosion(at, drone ? 2.0 : 1.5)
  impact(at, drone ? 3.2 : 2.4, false)
  sparks(at, boom ? 30 : 22)
  if (v) {
    views.delete(id)
    release(v)
  }
}

type Placed = { x: number; y: number; z: number; yaw: number }
// drawn spacing between bots (and between drones); saw drones and falling bots are left alone
const DRAW_GAP: Record<number, number> = { [MinionKind.Rat]: 1.5, [MinionKind.Tire]: 0, [MinionKind.Drone]: 3 }

/** Where to draw each minion: its synced path, pushed apart from overlapping neighbours of the same
 *  kind in a few relaxation passes. Hits use the same spots. */
type Path = Parameters<typeof minionPosAt>[0] & { id: number; kind: number; zapAt: number }

function separated(list: readonly Path[], now: number): Map<number, Placed> {
  const pts = list.map((m) => {
    const p = minionPosAt(m, now)
    // (a leaping bot flies its own line: never pushed aside mid-air)
    const gap = pounceAt(m, now) >= 0 ? 0 : DRAW_GAP[m.kind] ?? 0
    return { id: m.id, kind: m.kind, gap, x: p.x, y: p.y, z: p.z, yaw: p.yaw }
  })
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      if (a.gap <= 0 || (a.kind === MinionKind.Rat && a.y > 0.05)) continue
      for (let j = i + 1; j < pts.length; j++) {
        const b = pts[j]
        if (b.kind !== a.kind || (b.kind === MinionKind.Rat && b.y > 0.05)) continue
        const dx = a.x - b.x
        const dz = a.z - b.z
        let d = Math.hypot(dx, dz)
        if (d >= a.gap) continue
        let ux = Math.cos(i * 2.4)
        let uz = Math.sin(i * 2.4)
        if (d > 0.0001) {
          ux = dx / d
          uz = dz / d
        } else d = 0.0001
        const push = (a.gap - d) / 2
        a.x += ux * push
        a.z += uz * push
        b.x -= ux * push
        b.z -= uz * push
      }
    }
  }
  const out = new Map<number, Placed>()
  for (const p of pts) out.set(p.id, p)
  return out
}

export function minionsSystem() {
  const list = minions()?.list ?? []
  const now = serverNow()
  const seen = new Set<number>()
  const me = playerPos()
  const placed = separated(list, now)
  for (const m of list) {
    seen.add(m.id)
    let v = views.get(m.id)
    if (!v) {
      v = take(m.kind as MinionKind, m.id)
      views.set(m.id, v)
      // a saw drone whines as it launches
      if (m.kind === MinionKind.Tire) sfx('saw', Vector3.create(m.x, 1, m.z), 0.8)
    }
    const p = placed.get(m.id) ?? minionPosAt(m, now)
    const t = Transform.getMutable(v.e)
    const tt = Date.now() / 1000
    if (m.kind === MinionKind.Rat) {
      // dropped from the belly: it tumbles while it falls, legs flung out, and lands with the thump a
      // power cell of the volley makes; on the floor it walks on its four legs (its model's walk clip,
      // feet planted) or stands, and close to its guard it leaps at them (POUNCE, synced by the server)
      const falling = p.y > 0.05
      if (falling) airborne.add(m.id)
      else if (airborne.delete(m.id)) {
        const at = Vector3.create(p.x, 0.3, p.z)
        sfx('explosion', at, 0.9, 1.1, CARRY.explosion)
        sfx('clank', at, 0.6, 1.5)
        dust(at, 0.7)
      }
      const leap = pounceAt(m, now)
      const lift = leap >= 0 ? POUNCE.height * 4 * leap * (1 - leap) : 0
      const moving = !minionPosAt(m, now).arrived
      play(v, falling || leap >= 0 ? 'pounce' : moving ? 'walk' : 'idle')
      v.pos = Vector3.create(p.x, p.y + lift + 0.45, p.z)
      t.position = Vector3.create(p.x, p.y + lift, p.z)
      // nose up as it springs, down as it comes in to land
      t.rotation = falling ? eul(tt * 420 + m.id * 40, p.yaw, tt * 260) : leap >= 0 ? eul(-25 + 50 * leap, p.yaw, 0) : eul(0, p.yaw, 0)
      if (!touched.has(m.id) && !falling && canBeHit() && !amFlying() && flatDist(me, p.x, p.z) < 1.35 && Math.abs(me.y - lift) < 1.8) {
        touched.add(m.id)
        takeDamage(DMG.rat, { from: Vector3.create(p.x, 0, p.z), knock: 9, up: 4 })
        room.send('minionTouch', { id: m.id })
        explosion(Vector3.create(p.x, 0.6, p.z), 0.6)
      }
    } else if (m.kind === MinionKind.Tire) {
      v.pos = Vector3.create(p.x, 0.95, p.z)
      t.position = v.pos
      const roll = (((now - m.t0) / 1000) * m.speed * 360) / (2 * Math.PI * 0.95)
      t.rotation = eul(roll, p.yaw, 0)
      if (!tireHit.has(m.id) && canBeHit() && !amFlying() && flatDist(me, p.x, p.z) < 1.45 && me.y < 1.6) {
        tireHit.add(m.id)
        takeDamage(DMG.tire, { from: Vector3.create(p.x, 0, p.z), knock: 16, up: 6 })
        sparks(Vector3.create(p.x, 1, p.z), 14)
      }
    } else {
      const bob = Math.sin(tt * 3 + m.id) * 0.25
      const airborne = p.y > 5
      // drawn where the server flies it: down to just over a guard's head (server DRONE_HOVER)
      v.pos = Vector3.create(p.x, Math.max(2.0, p.y) + bob, p.z)
      t.position = v.pos
      // in the air it faces where it flies, with only a slight wobble; on the ground it spins
      t.rotation = airborne ? eul(Math.sin(tt * 2 + m.id) * 6, p.yaw, Math.cos(tt * 2.6 + m.id) * 6) : eul(0, tt * 120 + m.id * 40, 0)
      // in the air it is a flying bomb: it blows up against a jet it reaches (the server removes it)
      if (airborne && amFlying() && !touched.has(m.id) && canBeHit() && Vector3.distance(v.pos, Vector3.add(me, Vector3.create(0, 1, 0))) < 3) {
        touched.add(m.id)
        room.send('minionTouch', { id: m.id })
        explosion(v.pos, 1.2)
        takeDamage(DMG.droneRam, { from: v.pos })
      }
      // zap: telegraph under the drone, damage at zapAt
      if (m.zapAt > 0) {
        const until = m.zapAt - now
        if (until > 0 && until < 1400 && !airborne) {
          if (!v.zapDecal) v.zapDecal = takeDecal('tele_ring', Color3.create(0.3, 0.75, 1), 3)
          const s = 6 * (1 - until / 1400) + 0.6
          placeDecal(v.zapDecal, p.x, 0.1, p.z, tt * 90, Math.max(0.6, s), Math.max(0.6, s))
        }
        if (until <= 0 && v.zapDone !== m.zapAt) {
          v.zapDone = m.zapAt
          sfx('zap', v.pos, 0.9)
          if (v.zapDecal) freeDecal(v.zapDecal)
          v.zapDecal = null
          blueSparks(v.pos)
          if (!airborne) blueSparks(Vector3.create(p.x, 0.3, p.z))
          const d3 = Math.hypot(me.x - v.pos.x, me.y + 1 - v.pos.y, me.z - v.pos.z)
          // on the ground the zap fills its telegraph ring (6.6 m across at the end)
          const inRange = airborne ? d3 < 4.2 : flatDist(me, p.x, p.z) < 3.3
          if (canBeHit() && inRange) takeDamage(DMG.drone, { from: v.pos, knock: 6, up: airborne ? 1 : 6 })
        }
      }
    }
  }
  for (const [id, v] of views) {
    if (!seen.has(id)) {
      views.delete(id)
      release(v)
    }
  }
  if (touched.size > 200) touched.clear()
  if (tireHit.size > 200) tireHit.clear()
}
