// The foundry itself: the north wall that the boss smashes through, the glass roof, fire and smoke, and
// the damage it takes in the air battle. As its health falls, roof panes shatter (shards tumble to the
// floor; a bomb breaks the pane it lands on), roof beams sag and drop, and walls lean and give way, at
// fixed health levels so every guard sees the same ruin. Destroyed, it comes down entirely in a timed
// sequence (filmed by the collapse cinematic): walls topple over flat onto the ground, all but the
// observation-window wall under the control room, and the last, North Wall 86, falls at the very end,
// behind Dr. Jay in the cinematic's final shot. Everything is rebuilt for the next raid.
import {
  Entity,
  GltfContainer,
  LightSource,
  Material,
  MaterialTransparencyMode,
  MeshRenderer,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  Transform,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { BREACH, HALL, RaidPhase, isFightPhase } from '../shared/config'
import { eul, factory, islandRoot, phase, Pose, pose, serverNow } from './core'
import { sfx } from './audio'
import { dust, explosion, sparks } from './vfx'
import { IMG, MODEL } from './vfx'

const G = 9.8
const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t))
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t)
let seed = 20261129
const rnd = (a: number, b: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return a + (seed / 0x7fffffff) * (b - a)
}

// ------------------------------------------------------------ breach panels
type Panel = { e: Entity; home: Pose; fly: { vx: number; vy: number; vz: number; spin: Vector3 }; tLand: number; landYaw: number; landed: boolean }
const panels: Panel[] = []
/** Where each breach panel comes to rest on the airfield, lying flat: x and z from the middle of the
 *  breach (BREACH), and its heading (yaw, degrees). Each 4 x 7 m panel lies at least 1.3 m clear of
 *  the others and of the parked jets (thrown at random, two pairs used to land on top of each other).
 *  Panels 0-3 are the bottom row, west (x 64) to east; 4-7 the top row. */
const PANEL_LANDINGS = [
  { x: -10.9, z: 8.0, yaw: 140 },
  { x: -2.4, z: 21.6, yaw: 214 },
  { x: 2.3, z: 8.7, yaw: 145 },
  { x: 11.1, z: 15.3, yaw: 185 },
  { x: -13.7, z: 20.0, yaw: 170 },
  { x: -9.0, z: 28.0, yaw: 176 },
  { x: 5.1, z: 24.9, yaw: 190 },
  { x: 18.0, z: 17.0, yaw: 153 }
]
let wasBreached = false
const fires: Entity[] = []
const FIRE_SPOTS = [
  Vector3.create(54, HALL.height, 52),
  Vector3.create(88, HALL.height, 76),
  Vector3.create(66, HALL.height, 84),
  Vector3.create(90, HALL.height, 44)
]
const beacons: Entity[] = []

// ----------------------------------------------------------- the glass roof
const PANE = 8
const ROOF_Y = HALL.height + 0.04
type Pane = { e: Entity; x: number; z: number; broken: boolean; doomDelay: number }
const panes: Pane[] = []
let paneOrder: number[] = []
let brokenCount = 0
type Shard = { e: Entity; p: Vector3; v: Vector3; spin: Vector3; rot: Quaternion; landedAt: number; alive: boolean }
const shards: Shard[] = []
const MAX_SHARDS = 160
let glassMat: Parameters<typeof Material.setPbrMaterial>[1]

// ------------------------------------------------------ parts that give way
// beams sag (one end drops, the other still in its wall) then fall to the floor; walls lean, then
// topple over flat onto the ground; roof frame bars drop. state 0 standing, 1 sagging / leaning, 2 down.
type Part = {
  e: Entity
  kind: 'beam' | 'wall' | 'bar'
  home: Pose
  cur: Pose
  from: Pose
  /** health fraction at which it sags / leans, and at which it comes down (-1 = only when destroyed) */
  sag: number
  fall: number
  doomDelay: number
  /** wall: +1 / -1, which way it tips (outward, or inward for the south walls) */
  tilt: number
  jitter: number
  state: number
  changedAt: number
  fxDone: boolean
}
const parts: Part[] = []
/** When the last wall starts to fall, ms after the destruction (cinematics.ts cuts to Dr. Jay before) */
export const LAST_WALL_MS = 7000
const WALL_FALL_MS = 2200
const hallLights: Entity[] = []
let doomAt = 0
let damaged = false

function glass(e: Entity) {
  Material.setPbrMaterial(e, glassMat)
}

export function createFactory() {
  for (let i = 0; i < 8; i++) {
    let e = engine.getEntityOrNullByName(`Breach Panel ${i}`)
    const col = i % 4
    const row = Math.floor(i / 4)
    const home = pose(Vector3.create(BREACH.x - 6 + col * 4, 3.5 + row * 7, BREACH.z), eul(0, 180, 0))
    if (!e) {
      e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: home.p, rotation: home.r })
      GltfContainer.create(e, { src: MODEL('breach_panel') })
    }
    const t = Transform.get(e)
    const s = Math.sin(i * 12.9898) * 43758.5453
    const r = s - Math.floor(s)
    // blown out onto the airfield, tumbling, and thrown just hard enough to land on its spot
    const vy = 3 + r * 4 + row * 1.5
    const y0 = t.position.y
    const tLand = (vy + Math.sqrt(vy * vy + 2 * G * Math.max(0, y0 - 0.5))) / G
    const land = PANEL_LANDINGS[i]
    panels.push({
      e,
      home: pose(t.position, t.rotation, t.scale),
      fly: {
        vx: (BREACH.x + land.x - t.position.x) / tLand,
        vy,
        vz: (BREACH.z + land.z - t.position.z) / tLand,
        spin: Vector3.create(200 + r * 300, (r - 0.5) * 400, (r - 0.5) * 300)
      },
      tLand,
      // the landing heading, relative to the panel's own (it faces yaw 180 in the wall)
      landYaw: land.yaw - 180,
      landed: false
    })
  }
  FIRE_SPOTS.forEach((p) => {
    const f = engine.addEntity()
    Transform.create(f, { parent: islandRoot(), position: p })
    ParticleSystem.create(f, {
      active: false,
      rate: 22,
      maxParticles: 55,
      lifetime: 2.4,
      gravity: -0.25,
      initialSize: { start: 1.6, end: 2.6 },
      sizeOverTime: { start: 1, end: 3.5 },
      initialVelocitySpeed: { start: 1, end: 2.5 },
      initialColor: { start: Color4.create(1, 0.55, 0.15, 1), end: Color4.create(0.25, 0.2, 0.2, 0.8) },
      colorOverTime: { start: Color4.create(1, 0.5, 0.1, 1), end: Color4.create(0.15, 0.13, 0.13, 0) },
      texture: { src: IMG('p_smoke') },
      blendMode: PBParticleSystem_BlendMode.PSB_ALPHA,
      shape: ParticleSystem.Shape.Sphere({ radius: 2 }),
      simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
    })
    fires.push(f)
  })
  // red alarm beacons on the inner walls: a dark wall bracket with a caged red dome whose glow swells
  // and fades all the time (factorySystem)
  for (const [x, z] of [
    [31.2, 48],
    [31.2, 80],
    [108.8, 48],
    [108.8, 80]
  ]) {
    const side = x < 70 ? 1 : -1 // into the hall
    const base = engine.addEntity()
    Transform.create(base, { parent: islandRoot(), position: Vector3.create(x - side * 0.25, 12, z), scale: Vector3.create(0.3, 1.1, 1.1) })
    MeshRenderer.setBox(base)
    Material.setPbrMaterial(base, { albedoColor: Color4.create(0.1, 0.1, 0.11, 1), metallic: 0.8, roughness: 0.35 })
    for (const dy of [-0.32, 0.32]) {
      const bolt = engine.addEntity()
      Transform.create(bolt, { parent: islandRoot(), position: Vector3.create(x - side * 0.08, 12 + dy, z), rotation: Quaternion.fromEulerDegrees(0, 0, 90), scale: Vector3.create(0.12, 0.06, 0.9) })
      MeshRenderer.setCylinder(bolt, 1, 1)
      Material.setPbrMaterial(bolt, { albedoColor: Color4.create(0.25, 0.25, 0.27, 1), metallic: 0.9, roughness: 0.3 })
    }
    const dome = engine.addEntity()
    Transform.create(dome, { parent: islandRoot(), position: Vector3.create(x, 12, z), scale: Vector3.create(0.55, 0.7, 0.7) })
    MeshRenderer.setSphere(dome)
    // a wire cage over the dome
    for (const a of [0, 60, 120]) {
      const wire = engine.addEntity()
      Transform.create(wire, { parent: islandRoot(), position: Vector3.create(x + side * 0.02, 12, z), rotation: Quaternion.fromEulerDegrees(a, 0, 0), scale: Vector3.create(0.6, 0.74, 0.04) })
      MeshRenderer.setCylinder(wire, 0.5, 0.5)
      Material.setPbrMaterial(wire, { albedoColor: Color4.create(0.15, 0.15, 0.16, 1), metallic: 0.9, roughness: 0.4 })
    }
    beacons.push(dome)
  }
  createRoof()
  createParts()
}

function createRoof() {
  glassMat = {
    albedoColor: Color4.create(0.7, 0.88, 1, 0.22),
    metallic: 0.6,
    roughness: 0.05,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    castShadows: false
  }
  // 10 x 8 panes of 8 m, resting on top of the walls and the beams
  const nx = Math.round((HALL.x1 - HALL.x0) / PANE)
  const nz = Math.round((HALL.z1 - HALL.z0) / PANE)
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      const x = HALL.x0 + PANE / 2 + ix * PANE
      const z = HALL.z0 + PANE / 2 + iz * PANE
      const e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: Vector3.create(x, ROOF_Y, z), scale: Vector3.create(PANE - 0.06, 0.05, PANE - 0.06) })
      MeshRenderer.setBox(e)
      glass(e)
      // destroyed: the far end of the roof goes first, the panes nearest the control room last (seen
      // through its window in the cinematic)
      panes.push({ e, x, z, broken: false, doomDelay: 200 + ((HALL.z1 - z) / (HALL.z1 - HALL.z0)) * 5600 + rnd(0, 300) })
    }
  }
  paneOrder = panes.map((_, i) => i)
  for (let i = paneOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rnd(0, i + 1))
    const t = paneOrder[i]
    paneOrder[i] = paneOrder[j]
    paneOrder[j] = t
  }
  // the frame the panes sit in: dark bars along every pane edge (they fall when the roof comes down)
  const frameMat = { albedoColor: Color4.create(0.08, 0.085, 0.1, 1), metallic: 0.6, roughness: 0.4 }
  const bar = (p: Vector3, s: Vector3, delay: number) => {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: p, scale: s })
    MeshRenderer.setBox(e)
    Material.setPbrMaterial(e, frameMat)
    addPart(e, 'bar', -1, -1, delay, 1)
  }
  for (let k = 0; k <= nz; k++) {
    const z = HALL.z0 + k * PANE
    bar(Vector3.create((HALL.x0 + HALL.x1) / 2, ROOF_Y + 0.03, z), Vector3.create(HALL.x1 - HALL.x0, 0.12, 0.18), 400 + ((HALL.z1 - z) / (HALL.z1 - HALL.z0)) * 5600)
  }
  for (let k = 0; k <= nx; k++) {
    const x = HALL.x0 + k * PANE
    bar(Vector3.create(x, ROOF_Y + 0.03, (HALL.z0 + HALL.z1) / 2), Vector3.create(0.18, 0.12, HALL.z1 - HALL.z0), 2600 + rnd(0, 1600))
  }
}

function addPart(e: Entity, kind: Part['kind'], sag: number, fall: number, doomDelay: number, tilt: number) {
  const t = Transform.get(e)
  const home = pose(Vector3.clone(t.position), Quaternion.create(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w), Vector3.clone(t.scale))
  parts.push({ e, kind, home, cur: home, from: home, sag, fall, doomDelay, tilt, jitter: rnd(-1, 1), state: 0, changedAt: 0, fxDone: true })
}

function createParts() {
  // roof beams: a few sag and then fall as the foundry is damaged; destroyed, all fall, the far end first
  const beamAt: Record<number, [number, number]> = { 2: [0.75, 0.55], 5: [0.55, 0.35], 0: [0.35, 0.15], 7: [0.25, 0.12] }
  for (let i = 0; i < 8; i++) {
    const e = engine.getEntityOrNullByName(`Roof Beam ${i}`)
    if (!e) continue
    const [sag, fall] = beamAt[i] ?? [-1, -1]
    addPart(e, 'beam', sag, fall, 400 + (7 - i) * 650, 1)
  }
  // walls: three give way along the way; destroyed, all come down but the observation-window wall
  const wallAt: Record<string, [number, number]> = { 'East Wall 56': [0.55, 0.35], 'North Wall 102': [0.35, 0.15], 'West Wall 72': [0.15, -1] }
  const doom: [string, number][] = []
  // destroyed: the side walls, the south walls and most of the north wall fall while the cinematic
  // films from the air; the last one, North Wall 86, falls behind Dr. Jay in its final shot
  ;[88, 72, 56, 40].forEach((z, k) => {
    doom.push([`East Wall ${z}`, 1400 + k * 350])
    doom.push([`West Wall ${z}`, 1550 + k * 350])
  })
  ;[38, 54, 86, 102].forEach((x, k) => doom.push([`South Wall ${x}`, 2800 + k * 300]))
  ;[38, 102, 54, 70].forEach((x, k) => doom.push([`North Wall ${x}`, 4000 + k * 450]))
  doom.push(['North Wall 86', LAST_WALL_MS])
  for (const [name, delay] of doom) {
    const e = engine.getEntityOrNullByName(name)
    if (!e) continue
    const [sag, fall] = wallAt[name] ?? [-1, -1]
    // the south walls (under the control room) tip into the hall, the others outward
    addPart(e, 'wall', sag, fall, delay, name.startsWith('South') ? 1 : -1)
  }
  for (let i = 0; i < 4; i++) {
    const l = engine.getEntityOrNullByName(`Hall Light ${i}`)
    if (l) hallLights.push(l)
  }
}

/** Rotates a pose by q about a pivot point. */
function pivoted(home: Pose, pivot: Vector3, q: Quaternion): Pose {
  const off = Vector3.rotate(Vector3.subtract(home.p, pivot), q)
  return pose(Vector3.add(pivot, off), Quaternion.multiply(q, home.r), home.s)
}

function targetPose(p: Part, state: number): Pose {
  if (state === 0) return p.home
  const h = p.home
  if (p.kind === 'beam') {
    if (state === 1) {
      // its west end drops, the east end still in the wall
      const pivot = Vector3.create(h.p.x + 41, h.p.y, h.p.z)
      const a = eul(0, 0, 5)
      const west = Vector3.rotate(Vector3.create(-41, 0, 0), a)
      return pivoted(h, pivot, west.y < 0 ? a : eul(0, 0, -5))
    }
    return pose(Vector3.create(h.p.x + p.jitter * 1.5, 0.3, h.p.z + p.jitter * 1.2), Quaternion.multiply(eul(0, p.jitter * 4, 0), h.r), h.s)
  }
  if (p.kind === 'bar') return pose(Vector3.create(h.p.x + p.jitter * 0.8, 0.08, h.p.z + p.jitter * 0.8), Quaternion.multiply(eul(0, p.jitter * 6, 0), h.r), h.s)
  // walls: lean 5 degrees, then topple 90 and lie flat on the ground, pivoting on the bottom edge they
  // fall over (the 1 m thick wall's outer edge when it falls outward, its inner face when inward)
  return toppled(p, state === 1 ? 5 : 90)
}

/** A wall rotated `deg` about its bottom edge, the way it tips (p.tilt: +1 into the hall, -1 out). */
function toppled(p: Part, deg: number): Pose {
  const h = p.home
  const q = eul(p.tilt * deg, 0, 0)
  // in the wall's own frame (+z into the hall, thickness toward -z): the edge it pivots on
  const pivot = Vector3.create(0, 0, p.tilt > 0 ? 0 : -1)
  const local = Vector3.add(pivot, Vector3.rotate(Vector3.scale(pivot, -1), q))
  return pose(Vector3.add(h.p, Vector3.rotate(local, h.r)), Quaternion.multiply(h.r, q), h.s)
}

/** A point given in a part's own frame, where it is now (island coordinates). */
function partPoint(q: Pose, local: Vector3) {
  return Vector3.add(q.p, Vector3.rotate(local, q.r))
}

function setPose(e: Entity, q: Pose) {
  const t = Transform.getMutable(e)
  t.position = q.p
  t.rotation = q.r
  t.scale = q.s
}

function partsSystem(on: boolean, frac: number) {
  const now = Date.now()
  for (const p of parts) {
    let s = 0
    if (on) {
      if (p.fall >= 0 && frac <= p.fall) s = 2
      else if (p.sag >= 0 && frac <= p.sag) s = 1
      if (doomAt && now - doomAt >= p.doomDelay) s = 2
    }
    if (s !== p.state) {
      if (s === 0) {
        // rebuilt between raids: straight back where it was
        p.state = 0
        p.cur = p.home
        p.fxDone = true
        setPose(p.e, p.home)
        continue
      }
      p.state = s
      p.from = p.cur
      p.changedAt = now
      p.fxDone = false
      if (p.kind === 'wall' && s === 2) {
        // it gives way: a blast and dust at its foot as it starts to tip
        const base = p.home.p
        explosion(Vector3.create(base.x, 4, base.z), 2)
        dust(Vector3.create(base.x, 1, base.z), 2.4)
        sfx('impact', Vector3.create(base.x, 4, base.z), 1, 0.45)
      }
      if (s === 1) sfx('impact', Vector3.create(p.home.p.x, p.home.p.y, p.home.p.z), 0.7, 0.6)
    }
    // standing, or settled where it fell: nothing to write
    if (p.state === 0 || (p.fxDone && now - p.changedAt > 3000)) continue
    const dur = p.state === 1 ? 900 : p.kind === 'wall' ? WALL_FALL_MS : 1300
    const k = clamp01((now - p.changedAt) / dur)
    // falling things accelerate (a toppling wall starts slow and speeds up)
    const e = p.state === 2 ? (p.kind === 'wall' ? Math.pow(k, 2.4) : k * k) : ease(k)
    const tgt = targetPose(p, p.state)
    p.cur = pose(Vector3.lerp(p.from.p, tgt.p, e), Quaternion.slerp(p.from.r, tgt.r, e), tgt.s)
    setPose(p.e, p.cur)
    if (k >= 1 && !p.fxDone) {
      p.fxDone = true
      if (p.state === 2 && p.kind === 'beam') {
        for (const dx of [-28, 0, 28]) dust(Vector3.create(p.cur.p.x + dx, 0.6, p.cur.p.z), 1.6)
        sfx('impact', Vector3.create(p.cur.p.x, 1, p.cur.p.z), 1, 0.55)
      }
      if (p.state === 2 && p.kind === 'wall') {
        // it slams down flat: dust all along where it lies, and a deep crash
        for (const lx of [-6, 0, 6]) for (const ly of [5, 14, 22]) dust(partPoint(p.cur, Vector3.create(lx, ly, -0.5)), 2.2)
        const mid = partPoint(p.cur, Vector3.create(0, 12, -0.5))
        sfx('explosion', mid, 1, 0.45)
        sfx('impact', mid, 1, 0.5)
      }
    }
  }
}

// ------------------------------------------------------------------- glass
function takeShard(): Shard | undefined {
  let s = shards.find((q) => !q.alive)
  if (!s) {
    if (shards.length >= MAX_SHARDS) return undefined
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -60, 0) })
    MeshRenderer.setBox(e)
    glass(e)
    s = { e, p: Vector3.Zero(), v: Vector3.Zero(), spin: Vector3.Zero(), rot: Quaternion.Identity(), landedAt: 0, alive: false }
    shards.push(s)
  }
  return s
}

/** A pane shatters: it is gone, and (when there are shards to spare) its pieces tumble to the floor. */
function breakPane(i: number, pieces: number) {
  const pn = panes[i]
  if (!pn || pn.broken) return
  pn.broken = true
  brokenCount++
  Transform.getMutable(pn.e).position = Vector3.create(pn.x, -60, pn.z)
  for (let k = 0; k < pieces; k++) {
    const s = takeShard()
    if (!s) break
    s.alive = true
    s.p = Vector3.create(pn.x + rnd(-2.6, 2.6), ROOF_Y, pn.z + rnd(-2.6, 2.6))
    s.v = Vector3.create(rnd(-1.6, 1.6), rnd(-1.2, 0.6), rnd(-1.6, 1.6))
    s.spin = Vector3.create(rnd(-220, 220), rnd(-90, 90), rnd(-220, 220))
    s.rot = eul(rnd(-20, 20), rnd(0, 360), rnd(-20, 20))
    s.landedAt = 0
    const t = Transform.getMutable(s.e)
    t.position = s.p
    t.scale = Vector3.create(rnd(1.6, 3.2), 0.04, rnd(1.4, 3.0))
  }
  if (pieces > 0) sfx('clank', Vector3.create(pn.x, ROOF_Y - 2, pn.z), 0.55, 1.9 + rnd(0, 0.4))
}

function shardsSystem(dt: number) {
  const now = Date.now()
  for (const s of shards) {
    if (!s.alive) continue
    const t = Transform.getMutable(s.e)
    if (!s.landedAt) {
      s.v = Vector3.create(s.v.x, s.v.y - G * dt, s.v.z)
      s.p = Vector3.add(s.p, Vector3.scale(s.v, dt))
      s.rot = Quaternion.multiply(s.rot, eul(s.spin.x * dt, s.spin.y * dt, s.spin.z * dt))
      if (s.p.y <= 0.05) {
        // on the floor, lying flat among the other pieces
        s.p = Vector3.create(s.p.x, 0.05, s.p.z)
        s.rot = eul(0, rnd(0, 360), 0)
        s.landedAt = now
        if (Math.random() < 0.3) sfx('clank', s.p, 0.35, 2.2 + rnd(0, 0.4))
      }
      t.position = s.p
      t.rotation = s.rot
    } else if (now - s.landedAt > 6000) {
      s.alive = false
      t.position = Vector3.create(0, -60, 0)
    }
  }
}

function repairRoof() {
  for (const pn of panes) {
    if (!pn.broken) continue
    pn.broken = false
    Transform.getMutable(pn.e).position = Vector3.create(pn.x, ROOF_Y, pn.z)
  }
  brokenCount = 0
  for (const s of shards) {
    if (!s.alive) continue
    s.alive = false
    Transform.getMutable(s.e).position = Vector3.create(0, -60, 0)
  }
}

function roofSystem(on: boolean, frac: number) {
  if (!on) return
  const now = Date.now()
  if (doomAt) {
    for (let i = 0; i < panes.length; i++) if (!panes[i].broken && now - doomAt >= panes[i].doomDelay) breakPane(i, 3)
    return
  }
  // the roof gives as the foundry's health goes: catch up one pane a frame
  const want = frac >= 0.97 ? 0 : Math.min(panes.length, Math.floor((1 - frac) * panes.length * 1.15))
  if (brokenCount < want) {
    const next = paneOrder.find((i) => !panes[i].broken)
    if (next !== undefined) breakPane(next, want - brokenCount <= 6 ? 4 : 0)
  }
}

// ------------------------------------------------------------------ events
export function onWallBreach() {
  for (let i = 0; i < 6; i++) explosion(Vector3.create(BREACH.x - 6 + i * 2.4, 2 + (i % 3) * 3, BREACH.z + 0.5), 1.6)
  dust(Vector3.create(BREACH.x, 2, BREACH.z + 4), 3)
}

/** A bomb on the foundry roof: the pane it lands on shatters. */
export function onFactoryHit(x: number, y: number, z: number) {
  explosion(Vector3.create(x, y + 0.5, z), 1.8)
  sparks(Vector3.create(x, y, z), 18)
  let best = -1
  let bd = Infinity
  panes.forEach((pn, i) => {
    if (pn.broken) return
    const d = Math.hypot(pn.x - x, pn.z - z)
    if (d < bd) {
      bd = d
      best = i
    }
  })
  if (best >= 0 && bd < PANE) breakPane(best, 4)
}

export function onFactoryDestroyed() {
  if (!doomAt) doomAt = Date.now()
  for (const l of hallLights) if (LightSource.has(l)) LightSource.getMutable(l).active = false
}

/** When the foundry was destroyed (local ms; 0 if it stands): the collapse cinematic keys off it. */
export function factoryDoomAt() {
  return doomAt
}

/** Whether the glass roof pane over (x, z) still stands (shots stop on it). */
export function roofIntact(x: number, z: number) {
  const nz = Math.round((HALL.z1 - HALL.z0) / PANE)
  const ix = Math.floor((x - HALL.x0) / PANE)
  const iz = Math.floor((z - HALL.z0) / PANE)
  const pn = panes[ix * nz + iz]
  return !!pn && !pn.broken
}

let beaconAt = 0
let lastFires = -1

export function factorySystem(dt: number) {
  const f = factory()
  const now = serverNow()
  const ph = phase()
  const frac = f && f.maxHp > 0 ? f.hp / f.maxHp : 1
  // the ruin is kept from the air battle through the ending; rebuilt for the next raid
  const on = ph === RaidPhase.P3 || ph === RaidPhase.Wipe || ph === RaidPhase.Victory
  if (on && !doomAt && ph === RaidPhase.Wipe && f && f.hp <= 0) onFactoryDestroyed()
  if (!on && (doomAt || damaged)) {
    doomAt = 0
    repairRoof()
    for (const l of hallLights) if (LightSource.has(l)) LightSource.getMutable(l).active = true
  }
  damaged = on && (frac < 0.97 || !!doomAt)
  partsSystem(on, frac)
  roofSystem(on, frac)
  shardsSystem(dt)

  const breached = !!f && f.breached
  if (breached !== wasBreached) wasBreached = breached
  for (const p of panels) {
    const t = Transform.getMutable(p.e)
    if (breached && f) {
      // thrown out of the wall, tumbling, until it lands flat on the ground
      const s = Math.max(0, (now - f.breachAt) / 1000)
      const tt = Math.min(s, p.tLand)
      const done = s >= p.tLand
      const y = p.home.p.y + p.fly.vy * tt - G * tt * tt * 0.5
      t.position = Vector3.create(p.home.p.x + p.fly.vx * tt, done ? 0.5 : Math.max(0.5, y), p.home.p.z + p.fly.vz * tt)
      t.rotation = done ? Quaternion.multiply(p.home.r, eul(90, p.landYaw, 0)) : Quaternion.multiply(p.home.r, eul(p.fly.spin.x * tt, p.fly.spin.y * tt, p.fly.spin.z * tt))
      if (done && !p.landed) {
        p.landed = true
        dust(Vector3.create(t.position.x, 0.6, t.position.z), 1.2)
        sfx('impact', t.position, 0.8, 0.8)
      }
    } else {
      p.landed = false
      t.position = p.home.p
      t.rotation = p.home.r
    }
  }
  // fires grow as the factory takes damage
  const burning = ph === RaidPhase.P3 || ph === RaidPhase.Wipe ? (frac < 0.25 ? 4 : frac < 0.5 ? 3 : frac < 0.75 ? 2 : frac < 0.95 ? 1 : 0) : 0
  if (burning !== lastFires) {
    lastFires = burning
    fires.forEach((e, i) => (ParticleSystem.getMutable(e).active = i < burning))
  }
  // alarm beacons: always on, the glow swelling and fading (0.7 Hz, a smooth pulse well under the
  // photosensitivity limit), redrawn 20 times a second
  if (Date.now() > beaconAt) {
    beaconAt = Date.now() + 50
    const k = 0.5 + 0.5 * Math.sin((Date.now() / 1000) * Math.PI * 2 * 0.7)
    const e = k * k * (3 - 2 * k)
    for (const b of beacons) {
      Material.setPbrMaterial(b, {
        albedoColor: Color4.create(0.35, 0.02, 0.02, 1),
        emissiveColor: Color3.create(1, 0.06, 0.03),
        emissiveIntensity: 1.5 + 9 * e
      })
    }
  }
  if (doomAt && Date.now() - doomAt < 8000 && Math.random() < 0.18) {
    explosion(Vector3.create(HALL.x0 + Math.random() * (HALL.x1 - HALL.x0), 4 + Math.random() * 18, HALL.z0 + Math.random() * (HALL.z1 - HALL.z0)), 2.4)
  }
}
