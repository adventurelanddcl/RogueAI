// Shared visual effects: ground decals, particle bursts, tracers, damage numbers, flying junk.
import {
  Billboard,
  BillboardMode,
  ColliderLayer,
  Entity,
  GltfContainer,
  Material,
  MaterialTransparencyMode,
  MeshRenderer,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  TextShape,
  Transform,
  Tween,
  EasingFunction,
  VisibilityComponent,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { CARRY, sfx } from './audio'
import { islandRoot } from './core'

export const MODEL = (n: string) => `assets/models/${n}.gltf`
export const IMG = (n: string) => `assets/images/${n}.png`

// ------------------------------------------------------------------ decals
// Floor decals (telegraph rings, lanes, the rings round power cells and downed guards) are pooled per
// texture. Each takeDecal hands out a new claim on a pooled one (`gen`): once it is freed and taken by
// someone else, the old claim is dead, and placeDecal / decalOffset / freeDecal on it do nothing. A
// holder that frees its decal twice (an attack's strike and then its cleanup) or keeps moving it after
// freeing can no longer hide, move or recolour the decal's next owner (a downed guard's revive ring
// used to vanish, or turn into a power cell's blue ring, that way).
type DecalSlot = { root: Entity; plane: Entity; tex: string; inUse: boolean; gen: number }
export type Decal = { root: Entity; plane: Entity; tex: string; slot: DecalSlot; gen: number }
const decalPools = new Map<string, DecalSlot[]>()

function makeDecal(tex: string): DecalSlot {
  const root = engine.addEntity()
  Transform.create(root, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
  const plane = engine.addEntity()
  Transform.create(plane, { parent: root, rotation: Quaternion.fromEulerDegrees(90, 0, 0) })
  MeshRenderer.setPlane(plane)
  VisibilityComponent.create(root, { visible: false, propagateToChildren: true })
  return { root, plane, tex, inUse: false, gen: 0 }
}

/** Whether this claim still owns its decal (not freed, not since handed to someone else). */
export function decalLive(d: Decal) {
  return d.slot.inUse && d.slot.gen === d.gen
}

export function decalMaterial(d: Decal, color: Color3, intensity: number, alpha = 1) {
  if (!decalLive(d)) return
  Material.setPbrMaterial(d.plane, {
    texture: Material.Texture.Common({ src: IMG(d.tex) }),
    emissiveTexture: Material.Texture.Common({ src: IMG(d.tex) }),
    albedoColor: Color4.create(color.r, color.g, color.b, alpha),
    emissiveColor: color,
    emissiveIntensity: intensity,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    roughness: 1,
    metallic: 0,
    castShadows: false
  })
}

export function takeDecal(tex: string, color: Color3, intensity = 2.2, alpha = 1): Decal {
  let pool = decalPools.get(tex)
  if (!pool) {
    pool = []
    decalPools.set(tex, pool)
  }
  let slot = pool.find((x) => !x.inUse)
  if (!slot) {
    slot = makeDecal(tex)
    pool.push(slot)
  }
  slot.inUse = true
  slot.gen++
  // a fresh start: no offset or spin left over from its last owner
  Transform.getMutable(slot.plane).position = Vector3.Zero()
  Tween.deleteFrom(slot.root)
  VisibilityComponent.getMutable(slot.root).visible = true
  const d: Decal = { root: slot.root, plane: slot.plane, tex, slot, gen: slot.gen }
  decalMaterial(d, color, intensity, alpha)
  return d
}

export function placeDecal(d: Decal, x: number, y: number, z: number, yaw: number, sx: number, sz: number) {
  if (!decalLive(d)) return
  const t = Transform.getMutable(d.root)
  t.position = Vector3.create(x, y, z)
  t.rotation = Quaternion.fromEulerDegrees(0, yaw, 0)
  t.scale = Vector3.create(sx, 1, sz)
}

/** Offset the plane inside its root (e.g. cone apex at the root). */
export function decalOffset(d: Decal, z: number) {
  if (!decalLive(d)) return
  Transform.getMutable(d.plane).position = Vector3.create(0, 0, z)
}

export function freeDecal(d: Decal) {
  if (!decalLive(d)) return
  d.slot.inUse = false
  VisibilityComponent.getMutable(d.root).visible = false
  Transform.getMutable(d.root).position = Vector3.create(0, -50, 0)
  Tween.deleteFrom(d.plane)
  Tween.deleteFrom(d.root)
}

// --------------------------------------------------------------- particles
type Burst = { e: Entity; until: number }
const bursts: Burst[] = []
const MAX_BURSTS = 4

export function burst(
  pos: Vector3,
  opts: {
    color?: Color4
    color2?: Color4
    count?: number
    speed?: [number, number]
    size?: [number, number]
    life?: number
    gravity?: number
    tex?: string
    additive?: boolean
    radius?: number
  } = {}
) {
  while (bursts.length >= MAX_BURSTS) {
    const old = bursts.shift()!
    engine.removeEntity(old.e)
  }
  const e = engine.addEntity()
  Transform.create(e, { parent: islandRoot(), position: pos })
  const c1 = opts.color ?? Color4.create(1, 0.7, 0.2, 1)
  const c2 = opts.color2 ?? Color4.create(c1.r, c1.g * 0.5, c1.b * 0.2, 0)
  const count = opts.count ?? 24
  ParticleSystem.create(e, {
    active: true,
    rate: 0,
    loop: false,
    maxParticles: count,
    lifetime: opts.life ?? 0.9,
    gravity: opts.gravity ?? 1,
    initialSize: { start: (opts.size ?? [0.15, 0.35])[0], end: (opts.size ?? [0.15, 0.35])[1] },
    sizeOverTime: { start: 1, end: 0.1 },
    initialVelocitySpeed: { start: (opts.speed ?? [4, 9])[0], end: (opts.speed ?? [4, 9])[1] },
    initialColor: { start: c1, end: c1 },
    colorOverTime: { start: c1, end: c2 },
    texture: { src: IMG(opts.tex ?? 'p_spark') },
    blendMode: opts.additive === false ? PBParticleSystem_BlendMode.PSB_ALPHA : PBParticleSystem_BlendMode.PSB_ADD,
    billboard: true,
    shape: ParticleSystem.Shape.Sphere({ radius: opts.radius ?? 0.4 }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD,
    bursts: { values: [{ time: 0, count, cycles: 1, interval: 0.01, probability: 1 }] }
  })
  bursts.push({ e, until: Date.now() + 2600 })
}

export function sparks(pos: Vector3, n = 14) {
  burst(pos, { count: n, speed: [5, 11], size: [0.08, 0.2], life: 0.5, gravity: 1.4 })
}

export function dust(pos: Vector3, scale = 1) {
  burst(pos, {
    count: 26,
    color: Color4.create(0.55, 0.45, 0.35, 0.8),
    color2: Color4.create(0.4, 0.35, 0.3, 0),
    speed: [2 * scale, 6 * scale],
    size: [1.2 * scale, 2.6 * scale],
    life: 1.4,
    gravity: -0.05,
    tex: 'p_smoke',
    additive: false,
    radius: 1.2 * scale
  })
}

export function explosion(pos: Vector3, scale = 1) {
  sfx('explosion', pos, 0.7 + scale * 0.3, scale > 1.6 ? 0.8 : 1, CARRY.explosion)
  burst(pos, {
    count: 34,
    color: Color4.create(1, 0.6, 0.15, 1),
    color2: Color4.create(0.6, 0.1, 0.02, 0),
    speed: [3 * scale, 10 * scale],
    size: [0.6 * scale, 1.6 * scale],
    life: 0.9,
    gravity: -0.2,
    tex: 'p_smoke',
    radius: 0.8 * scale
  })
}

const blasts: { e: Entity; until: number }[] = []

/** A power cell's EMP: a translucent blue sphere bursting out of `pos` and gone, with sparks. */
export function empBlast(pos: Vector3) {
  const e = engine.addEntity()
  const s0 = Vector3.create(0.6, 0.6, 0.6)
  Transform.create(e, { parent: islandRoot(), position: pos, scale: s0 })
  MeshRenderer.setSphere(e)
  Material.setPbrMaterial(e, {
    albedoColor: Color4.create(0.35, 0.75, 1, 0.3),
    emissiveColor: Color3.create(0.3, 0.75, 1),
    emissiveIntensity: 3,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    castShadows: false
  })
  Tween.create(e, { duration: 550, easingFunction: EasingFunction.EF_EASEOUTQUAD, mode: Tween.Mode.Scale({ start: s0, end: Vector3.create(10, 10, 10) }) })
  blasts.push({ e, until: Date.now() + 650 })
  blueSparks(pos)
  sfx('sparks', pos, 1)
  sfx('explosion', pos, 0.8, 1.3)
}

export function blueSparks(pos: Vector3) {
  burst(pos, {
    count: 22,
    color: Color4.create(0.4, 0.85, 1, 1),
    color2: Color4.create(0.1, 0.3, 1, 0),
    speed: [3, 8],
    size: [0.1, 0.3],
    life: 0.7,
    gravity: 0.5
  })
}

export function healBurst(pos: Vector3) {
  sfx('heal', pos, 0.8)
  burst(pos, {
    count: 30,
    color: Color4.create(0.4, 1, 0.45, 1),
    color2: Color4.create(0.2, 1, 0.6, 0),
    speed: [1, 3],
    size: [0.15, 0.35],
    life: 1.4,
    gravity: -0.6,
    radius: 1.6
  })
}

export function confetti(pos: Vector3) {
  sfx('fireworks', pos, 1)
  burst(pos, {
    count: 120,
    color: Color4.create(1, 0.8, 0.2, 1),
    color2: Color4.create(1, 0.2, 0.6, 1),
    speed: [8, 18],
    size: [0.25, 0.25],
    life: 4,
    gravity: 0.4,
    tex: 'p_square',
    additive: false,
    radius: 2
  })
}

// ----------------------------------------------------------------- tracers
const tracers: { e: Entity; until: number; color: Color3 }[] = []
/** Bolts in flight at once: your own shots and every other guard's (a jet's guns keep ~4 up). */
const TRACER_POOL = 28

/** The frame a bolt is drawn in: an entity (the camera, the avatar) and its island pose when fired. */
export type ShotFrame = { parent: Entity; at: Vector3; rot: Quaternion }

/** A bolt flying from `from` to `to` (island points). With a frame it is drawn as a child of that
 *  entity (the guard's own shots: their camera in first person, their avatar in third), so it rides
 *  along with them while it flies and the renderer places it on the gun as it draws it, however they
 *  move; otherwise it flies through the island. */
export function tracer(from: Vector3, to: Vector3, color = Color3.create(0.4, 0.85, 1), frame?: ShotFrame) {
  let tr = tracers.find((t) => t.until < Date.now())
  if (!tr) {
    if (tracers.length >= TRACER_POOL) tr = tracers.reduce((a, b) => (b.until < a.until ? b : a))
    else {
      const e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -50, 0), scale: Vector3.create(0.07, 0.07, 0.9) })
      MeshRenderer.setBox(e)
      tr = { e, until: 0, color: Color3.create(-1, -1, -1) }
      tracers.push(tr)
    }
  }
  // a pooled bolt takes the colour of the shot it now carries (rifle blue, jet yellow...)
  if (tr.color.r !== color.r || tr.color.g !== color.g || tr.color.b !== color.b) {
    tr.color = Color3.clone(color)
    Material.setPbrMaterial(tr.e, {
      albedoColor: Color4.create(0, 0, 0, 1),
      emissiveColor: color,
      emissiveIntensity: 6,
      castShadows: false
    })
  }
  // the bolt (0.9 m long, centred on its position) starts with its tail at the muzzle, not half of it
  // back inside the gun
  const dir = Vector3.normalize(Vector3.subtract(to, from))
  const start = Vector3.add(from, Vector3.scale(dir, Math.min(0.45, Math.max(0, Vector3.distance(from, to) - 0.5))))
  const d = Vector3.distance(start, to)
  const ms = Math.max(40, Math.min(450, (d / 140) * 1000))
  let a = start
  let b = to
  let rot = Quaternion.lookRotation(dir)
  if (frame) {
    const inv = Quaternion.create(-frame.rot.x, -frame.rot.y, -frame.rot.z, frame.rot.w)
    a = Vector3.rotate(Vector3.subtract(start, frame.at), inv)
    b = Vector3.rotate(Vector3.subtract(to, frame.at), inv)
    rot = Quaternion.multiply(inv, rot)
  }
  const t = Transform.getMutable(tr.e)
  t.parent = frame ? frame.parent : islandRoot()
  t.position = a
  t.rotation = rot
  Tween.createOrReplace(tr.e, {
    mode: Tween.Mode.Move({ start: a, end: b }),
    duration: ms,
    easingFunction: EasingFunction.EF_LINEAR
  })
  tr.until = Date.now() + ms + 30
}

// ---------------------------------------------------------- damage numbers
const numbers: { e: Entity; until: number; t0: number; base: Vector3 }[] = []

export function damageNumber(pos: Vector3, value: number, crit: boolean) {
  let n = numbers.find((x) => x.until < Date.now())
  if (!n) {
    if (numbers.length >= 8) n = numbers[0]
    else {
      const e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
      Billboard.create(e, { billboardMode: BillboardMode.BM_ALL })
      TextShape.create(e, { text: '', fontSize: 3, outlineWidth: 0.25, outlineColor: Color3.Black() })
      n = { e, until: 0, t0: 0, base: Vector3.Zero() }
      numbers.push(n)
    }
  }
  n.t0 = Date.now()
  n.until = n.t0 + 800
  n.base = Vector3.add(pos, Vector3.create((Math.random() - 0.5) * 0.8, 0.5, (Math.random() - 0.5) * 0.8))
  const ts = TextShape.getMutable(n.e)
  ts.text = String(value)
  ts.fontSize = crit ? 5 : 3
  ts.textColor = crit ? Color4.create(1, 0.85, 0.2, 1) : Color4.create(1, 1, 1, 1)
}

// --------------------------------------------------------------- flying junk
export type Flyer = {
  e: Entity
  from: Vector3
  to: Vector3
  t0: number
  dur: number
  arc: number
  spin: Vector3
  onLand?: () => void
  removeAfter: number
  landed: boolean
  baseScale: Vector3
  into?: () => Vector3
}
const flyers: Flyer[] = []

/** A thrown power cell's flight time and arc height: the thrower's view of it and everyone else's. */
export function throwMs(from: Vector3, to: Vector3) {
  return Math.max(350, (Vector3.distance(from, to) / 32) * 1000)
}
export function throwArc(from: Vector3, to: Vector3, hit: boolean) {
  return Math.min(6, Vector3.distance(from, to) * 0.12) + (hit ? 0 : 1.5)
}

export function fly(
  model: string,
  from: Vector3,
  to: Vector3,
  dur: number,
  opts: { arc?: number; spin?: Vector3; scale?: number; onLand?: () => void; linger?: number; startAt?: number; into?: () => Vector3 } = {}
) {
  const e = engine.addEntity()
  const s = opts.scale ?? 1
  Transform.create(e, { parent: islandRoot(), position: from, scale: Vector3.create(s, s, s) })
  if (model === '#oil') {
    MeshRenderer.setSphere(e)
    Material.setPbrMaterial(e, { albedoColor: Color4.create(0.03, 0.03, 0.04, 1), metallic: 0.6, roughness: 0.1 })
  } else {
    GltfContainer.create(e, {
      src: MODEL(model),
      visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
      invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
    })
  }
  const f: Flyer = {
    e,
    from,
    to,
    t0: opts.startAt ?? Date.now(),
    dur: Math.max(50, dur),
    arc: opts.arc ?? 6,
    spin: opts.spin ?? Vector3.create(rnd(-300, 300), rnd(-300, 300), rnd(-300, 300)),
    onLand: opts.onLand,
    removeAfter: opts.linger ?? 2500,
    landed: false,
    baseScale: Vector3.create(s, s, s),
    into: opts.into
  }
  flyers.push(f)
  return f
}

export function rnd(a: number, b: number) {
  return a + Math.random() * (b - a)
}

// ------------------------------------------------------------------ impacts
// Where a bullet or rocket strikes: a fireball that swells and collapses in 0.4 s
// with a burst of flame and the impact thud. A pool of its own, so a stream of hits never evicts a
// bigger explosion's particles. size ~0.5 for a rifle bolt, ~1 for a jet's gun, ~3 for a rocket.
type Impact = { emitter: Entity; ball: Entity; t0: number; until: number; size: number }
const impacts: Impact[] = []
const IMPACT_POOL = 10

function takeImpact(): Impact {
  const now = Date.now()
  const free = impacts.find((im) => im.until < now)
  if (free) return free
  if (impacts.length < IMPACT_POOL) {
    const emitter = engine.addEntity()
    Transform.create(emitter, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
    const ball = engine.addEntity()
    Transform.create(ball, { parent: islandRoot(), position: Vector3.create(0, -50, 0), scale: Vector3.Zero() })
    MeshRenderer.setSphere(ball)
    Material.setPbrMaterial(ball, {
      albedoColor: Color4.create(1, 0.6, 0.2, 0.55),
      emissiveColor: Color3.create(1, 0.55, 0.15),
      emissiveIntensity: 5,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
      castShadows: false
    })
    const im = { emitter, ball, t0: 0, until: 0, size: 1 }
    impacts.push(im)
    return im
  }
  return impacts.reduce((a, b) => (a.until < b.until ? a : b))
}

export function impact(pos: Vector3, size = 1, sound = true) {
  if (sound) sfx('hitboom', pos, 0.7 + size * 0.15, size > 2 ? 0.85 : 1, CARRY.hit)
  const im = takeImpact()
  im.t0 = Date.now()
  im.until = im.t0 + 1300
  im.size = size
  Transform.getMutable(im.emitter).position = pos
  const bt = Transform.getMutable(im.ball)
  bt.position = pos
  bt.scale = Vector3.create(0.2 * size, 0.2 * size, 0.2 * size)
  const count = Math.min(70, Math.round(10 + 16 * size))
  ParticleSystem.createOrReplace(im.emitter, {
    active: true,
    rate: 0,
    loop: false,
    maxParticles: count,
    lifetime: 0.4 + 0.25 * Math.min(3, size),
    gravity: -0.2,
    initialSize: { start: 0.25 * size, end: 0.6 * size },
    sizeOverTime: { start: 1, end: 0.1 },
    initialVelocitySpeed: { start: 2.5 * size, end: 6 * size },
    initialColor: { start: Color4.create(1, 0.8, 0.35, 1), end: Color4.create(1, 0.5, 0.15, 1) },
    colorOverTime: { start: Color4.create(1, 0.65, 0.2, 1), end: Color4.create(0.4, 0.08, 0.02, 0) },
    texture: { src: IMG('p_flame') },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    billboard: true,
    shape: ParticleSystem.Shape.Sphere({ radius: 0.25 * size }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD,
    bursts: { values: [{ time: 0, count, cycles: 1, interval: 0.01, probability: 1 }] }
  })
}

function impactsSystem(now: number) {
  for (const im of impacts) {
    if (im.until <= 0) continue
    const k = (now - im.t0) / 400
    const bt = Transform.getMutable(im.ball)
    if (k < 1) {
      const s = im.size * 1.4 * Math.sin(k * Math.PI)
      bt.scale = Vector3.create(s, s, s)
    } else if (bt.scale.x !== 0) bt.scale = Vector3.Zero()
    if (now > im.until) {
      ParticleSystem.deleteFrom(im.emitter)
      bt.position = Vector3.create(0, -50, 0)
      Transform.getMutable(im.emitter).position = Vector3.create(0, -50, 0)
      im.until = 0
    }
  }
}

export function vfxSystem() {
  const now = Date.now()
  impactsSystem(now)
  for (let i = blasts.length - 1; i >= 0; i--) {
    if (blasts[i].until < now) {
      engine.removeEntity(blasts[i].e)
      blasts.splice(i, 1)
    }
  }
  for (let i = bursts.length - 1; i >= 0; i--) {
    if (bursts[i].until < now) {
      engine.removeEntity(bursts[i].e)
      bursts.splice(i, 1)
    }
  }
  for (const n of numbers) {
    if (n.until < now) {
      if (n.until > 0) {
        Transform.getMutable(n.e).position = Vector3.create(0, -50, 0)
        n.until = 0
      }
      continue
    }
    const k = (now - n.t0) / 800
    Transform.getMutable(n.e).position = Vector3.add(n.base, Vector3.create(0, k * 1.6, 0))
  }
  for (const tr of tracers) {
    if (tr.until > 0 && tr.until < now) {
      Transform.getMutable(tr.e).position = Vector3.create(0, -50, 0)
      tr.until = -1
    }
  }
  for (let i = flyers.length - 1; i >= 0; i--) {
    const f = flyers[i]
    const k = (now - f.t0) / f.dur
    if (k < 0) {
      Transform.getMutable(f.e).position = Vector3.create(0, -50, 0)
      continue
    }
    if (!f.landed) {
      const kk = Math.min(1, k)
      // `into`: sucked into a (moving) point - slow at first, faster and faster, shrinking and spinning
      // up over the last half, and gone the moment it gets there
      const e = f.into ? kk * kk : kk
      const p = Vector3.lerp(f.from, f.into ? f.into() : f.to, e)
      p.y += Math.sin(e * Math.PI) * f.arc
      const t = Transform.getMutable(f.e)
      t.position = p
      const sec = ((now - f.t0) / 1000) * (f.into ? 1 + 2 * kk : 1)
      t.rotation = Quaternion.fromEulerDegrees(f.spin.x * sec, f.spin.y * sec, f.spin.z * sec)
      if (f.into) t.scale = Vector3.scale(f.baseScale, kk < 0.5 ? 1 : 1 - 0.9 * Math.pow((kk - 0.5) / 0.5, 1.5))
      if (k >= 1) {
        f.landed = true
        f.t0 = now
        if (f.onLand) f.onLand()
        if (f.into) {
          engine.removeEntity(f.e)
          flyers.splice(i, 1)
        }
      }
    } else {
      const age = now - f.t0
      if (age > f.removeAfter) {
        const sink = Math.min(1, (age - f.removeAfter) / 800)
        const t = Transform.getMutable(f.e)
        t.position = Vector3.create(f.to.x, f.to.y - sink * 2.5, f.to.z)
        if (sink >= 1) {
          engine.removeEntity(f.e)
          flyers.splice(i, 1)
        }
      }
    }
  }
}
