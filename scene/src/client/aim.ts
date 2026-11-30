// Analytic aiming against the boss, minions and pylons (no engine raycasts: instant and deterministic),
// and where a shot ends: on a target, the factory hall's walls or glass roof, or the floor (also
// analytic, so the bolt is drawn to the right spot at once). Anything else in the way (crates, racks,
// jets, the lift...) is found by an engine raycast that answers a few frames later (propHit).
import { ColliderLayer, Entity, RaycastQueryType, Transform, engine, raycastSystem } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { BREACH, HALL, HitPart, HitTarget, toIsland, toScene } from '../shared/config'
import { bossVolumes, coreIsExposed } from './boss'
import { factory, rayHitSphere } from './core'
import { roofIntact } from './factory'
import { minionVolumes } from './minions'
import { pileVolumes } from './world'

export type Hit = { t: number; target: HitTarget; id: number; part: HitPart; point: Vector3 }

export function castRay(origin: Vector3, dir: Vector3, range: number, opts: { bossOnly?: boolean; noPiles?: boolean } = {}): Hit | null {
  let best: Hit | null = null
  const consider = (t: number, target: HitTarget, id: number, part: HitPart) => {
    if (t < 0 || t > range) return
    if (!best || t < best.t) best = { t, target, id, part, point: Vector3.add(origin, Vector3.scale(dir, t)) }
  }
  const exposed = coreIsExposed()
  const vols = bossVolumes()
  for (const v of vols) {
    if (v.part === HitPart.Core && !exposed) continue
    consider(rayHitSphere(origin, dir, v.c, v.r), HitTarget.Boss, 0, v.part)
  }
  if (best && exposed) {
    const core = vols.find((v) => v.part === HitPart.Core)
    if (core) {
      const tc = rayHitSphere(origin, dir, core.c, core.r)
      const b = best as Hit
      if (tc > 0 && tc < b.t + 2.5) best = { ...b, part: HitPart.Core, t: tc, point: Vector3.add(origin, Vector3.scale(dir, tc)) }
    }
  }
  if (!opts.bossOnly) {
    for (const m of minionVolumes()) consider(rayHitSphere(origin, dir, m.c, m.r), HitTarget.Minion, m.id, HitPart.Body)
    if (!opts.noPiles) for (const p of pileVolumes()) consider(rayHitSphere(origin, dir, p.c, p.r), HitTarget.Pile, p.id, HitPart.Body)
  }
  return best
}

// the hall's walls: inner faces on the HALL lines, 1 m thick outward, HALL.height tall
const WALL = 1
// the opening in the north wall once the boss has smashed through it (its breach panels, 16 x 14 m)
const HOLE_TOP = 14

/** Distance along the ray to the factory hall's walls or roof (from inside or outside), beyond tMin;
 *  -1 if it meets neither. The roof only where its glass pane still stands, the north wall not
 *  through the breach. */
export function hallHit(o: Vector3, d: Vector3, tMin = 0): number {
  const inside = o.x > HALL.x0 && o.x < HALL.x1 && o.z > HALL.z0 && o.z < HALL.z1 && o.y < HALL.height
  const breached = !!factory()?.breached
  let best = -1
  const consider = (t: number, face: 'x' | 'z' | 'top', north = false) => {
    if (!(t > tMin) || (best >= 0 && t >= best)) return
    const p = Vector3.add(o, Vector3.scale(d, t))
    const inX = p.x >= HALL.x0 - WALL && p.x <= HALL.x1 + WALL
    const inZ = p.z >= HALL.z0 - WALL && p.z <= HALL.z1 + WALL
    if (face === 'top') {
      if (!inX || !inZ || !roofIntact(p.x, p.z)) return
    } else {
      if (p.y < 0 || p.y > HALL.height) return
      if (face === 'x' ? !inZ : !inX) return
      if (north && breached && Math.abs(p.x - BREACH.x) < BREACH.halfWidth && p.y < HOLE_TOP) return
    }
    best = t
  }
  if (Math.abs(d.x) > 1e-6) {
    consider(((inside ? HALL.x0 : HALL.x0 - WALL) - o.x) / d.x, 'x')
    consider(((inside ? HALL.x1 : HALL.x1 + WALL) - o.x) / d.x, 'x')
  }
  if (Math.abs(d.z) > 1e-6) {
    consider(((inside ? HALL.z0 : HALL.z0 - WALL) - o.z) / d.z, 'z')
    consider(((inside ? HALL.z1 : HALL.z1 + WALL) - o.z) / d.z, 'z', true)
  }
  if (Math.abs(d.y) > 1e-6) consider((HALL.height - o.y) / d.y, 'top')
  return best
}

export type ShotEnd = { hit: Hit | null; point: Vector3; t: number; surface: boolean }

/** Where a shot along the ray ends: on a target (castRay), unless a wall, the roof or the floor comes
 *  first (`surface`: no damage then, just the impact); at `range` in the open. tMin skips what lies
 *  between a chase camera and the shooter. */
export function shotEnd(origin: Vector3, dir: Vector3, range: number, opts: { bossOnly?: boolean; noPiles?: boolean } = {}, tMin = 0): ShotEnd {
  const hit = castRay(origin, dir, range, opts)
  let t = range
  let surface = false
  const tw = hallHit(origin, dir, tMin)
  if (tw >= 0 && tw < t) {
    t = tw
    surface = true
  }
  if (dir.y < -0.01) {
    const tg = -origin.y / dir.y
    if (tg > tMin && tg < t) {
      t = tg
      surface = true
    }
  }
  if (hit && hit.t <= t) return { hit, point: hit.point, t: hit.t, surface: false }
  return { hit: null, point: Vector3.add(origin, Vector3.scale(dir, t)), t, surface }
}

/** How far along the camera ray the shooter is (what a chase camera sees before them is skipped). */
export function shooterDepth(origin: Vector3, dir: Vector3, shooter: Vector3) {
  return Math.max(0, Vector3.dot(Vector3.subtract(shooter, origin), dir))
}

// a few raycaster entities used in turn (one raycast each, a few frames to answer)
const rays: Entity[] = []
let nextRay = 0

/** An engine raycast against every collider in the scene (crates, racks, parked jets, the lift, wall
 *  details...): calls back with the island point and distance when it meets one between tMin and
 *  `before` (the end already drawn), a few frames later. */
export function propHit(origin: Vector3, dir: Vector3, before: number, tMin: number, cb: (p: Vector3, t: number) => void) {
  if (before <= tMin + 0.5) return
  if (rays.length < 8) {
    const e = engine.addEntity()
    Transform.create(e, { position: toScene(origin) })
    rays.push(e)
  }
  const e = rays[nextRay % rays.length]
  nextRay = (nextRay + 1) % 8
  Transform.getMutable(e).position = toScene(origin)
  raycastSystem.registerGlobalDirectionRaycast(
    { entity: e, opts: { direction: dir, maxDistance: before, queryType: RaycastQueryType.RQT_HIT_FIRST, collisionMask: ColliderLayer.CL_PHYSICS } },
    (res) => {
      const h = res.hits[0]
      if (!h || !h.position || h.length < tMin + 0.3 || h.length > before - 0.5) return
      const p = toIsland(h.position)
      cb(Vector3.create(p.x, p.y, p.z), h.length)
    }
  )
}

export function groundPoint(origin: Vector3, dir: Vector3, maxT: number) {
  if (dir.y < -0.01) {
    const t = -origin.y / dir.y
    if (t > 0 && t < maxT) return Vector3.add(origin, Vector3.scale(dir, t))
  }
  return Vector3.add(origin, Vector3.scale(dir, maxT))
}
