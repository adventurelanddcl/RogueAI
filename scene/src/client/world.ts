// The foundry around the fight: power pylons, throwable power cells, grav lifts, the records screen,
// revive rings.
import {
  AvatarAnchorPointType,
  AvatarAttach,
  Billboard,
  BillboardMode,
  ColliderLayer,
  EasingFunction,
  Entity,
  GltfContainer,
  Material,
  MaterialTransparencyMode,
  MeshRenderer,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  Physics,
  PlayerIdentityData,
  TextAlignMode,
  TextShape,
  Transform,
  TriggerArea,
  Tween,
  VisibilityComponent,
  engine,
  triggerAreaEventsSystem
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { ARENA, PILES, PLAYER, PlayerState, isFightPhase } from '../shared/config'
import { canBeHit } from './combat'
import { chunks, eul, flatDist, islandRoot, me, phase, piles, playerPos, records, roster, scenePos, serverNow } from './core'
import { GOLD, OBJ, U, callout } from './ui-state'
import { Decal, IMG, MODEL, blueSparks, decalLive, dust, explosion, freeDecal, impact, placeDecal, sparks, takeDecal } from './vfx'

// ------------------------------------------------------------------- piles
// a destroyed pylon breaks apart (wreck: its debris on the floor) and a grav lift rises where it stood
type PileView = {
  e: Entity
  bar: Entity
  fill: Entity
  lastHp: number
  shakeUntil: number
  gone: boolean
  eatenAt: number
  wreck: Entity | null
  brokeAt: number
  pad: Entity | null
  padOn: boolean
}
const pileViews: PileView[] = []

function plainMat(e: Entity, c: Color3, emissive: number) {
  Material.setPbrMaterial(e, { albedoColor: Color4.create(c.r, c.g, c.b, 1), emissiveColor: c, emissiveIntensity: emissive, castShadows: false })
}

export function createWorld() {
  PILES.forEach((p, i) => {
    let e = engine.getEntityOrNullByName(`Power Pylon ${i}`)
    if (!e) {
      console.log('[CLIENT] Power Pylon', i, 'missing from main.composite - creating it in code')
      e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: Vector3.create(p.x, 0, p.z), rotation: eul(0, p.deg, 0) })
      // solid, as main.composite places it: guards can't run through it
      GltfContainer.create(e, { src: MODEL('pylon'), visibleMeshesCollisionMask: ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    }
    const bar = engine.addEntity()
    Transform.create(bar, { parent: islandRoot(), position: Vector3.create(p.x, 7.2, p.z) })
    Billboard.create(bar, { billboardMode: BillboardMode.BM_Y })
    VisibilityComponent.create(bar, { visible: false, propagateToChildren: true })
    const bg = engine.addEntity()
    Transform.create(bg, { parent: bar, scale: Vector3.create(3.2, 0.32, 1) })
    MeshRenderer.setPlane(bg)
    plainMat(bg, Color3.create(0.05, 0.05, 0.05), 0)
    const fill = engine.addEntity()
    Transform.create(fill, { parent: bar, position: Vector3.create(0, 0, -0.02), scale: Vector3.create(3.0, 0.2, 1) })
    MeshRenderer.setPlane(fill)
    plainMat(fill, Color3.create(0.3, 0.75, 1), 3)
    pileViews.push({ e, bar, fill, lastHp: -1, shakeUntil: 0, gone: false, eatenAt: 0, wreck: null, brokeAt: 0, pad: null, padOn: false })
  })

  createPads()
  createScoreboard()
}

export function pileVolumes(): { id: number; c: Vector3; r: number }[] {
  const ph = piles()
  const out: { id: number; c: Vector3; r: number }[] = []
  if (!ph) return out
  PILES.forEach((p, i) => {
    if (ph.hp[i] > 0 && ph.eaten[i] === 0) out.push({ id: i, c: Vector3.create(p.x, 3.0, p.z), r: 2.2 })
  })
  return out
}

export function pileDestroyed(i: number) {
  const p = PILES[i]
  if (!p) return
  OBJ.gotCells = true
  explosion(Vector3.create(p.x, 1.5, p.z), 2.4)
  explosion(Vector3.create(p.x, 4.5, p.z), 1.6)
  impact(Vector3.create(p.x, 2.5, p.z), 3)
  blueSparks(Vector3.create(p.x, 3, p.z))
  dust(Vector3.create(p.x, 0.8, p.z), 2)
  const v = pileViews[i]
  if (v) v.brokeAt = Date.now()
  callout('PYLON DESTROYED - A GRAV LIFT OPENS WHERE IT STOOD', 2200, GOLD, false)
}

export function pileEaten(i: number) {
  const v = pileViews[i]
  if (v) v.eatenAt = Date.now()
  const p = PILES[i]
  if (p) blueSparks(Vector3.create(p.x, 2, p.z))
}

function pilesSystem() {
  const ph = piles()
  if (!ph) return
  const fight = isFightPhase(phase())
  const sNow = serverNow()
  PILES.forEach((p, i) => {
    const v = pileViews[i]
    if (!v) return
    const hp = ph.hp[i] ?? 0
    const eaten = (ph.eaten[i] ?? 0) !== 0
    if (v.lastHp >= 0 && hp < v.lastHp) {
      v.shakeUntil = Date.now() + 160
      if (Math.random() < 0.35) sparks(Vector3.create(p.x + (Math.random() - 0.5) * 3, 1.5, p.z + (Math.random() - 0.5) * 3), 6)
    }
    v.lastHp = hp
    const t = Transform.getMutable(v.e)
    let sy = 1
    let y = 0
    // destroyed: the pylon is gone (sunk out of sight, collider and all), its debris lies round the
    // spot and a grav lift stands in its place
    const broken = hp <= 0 && !eaten
    if (broken) y = -40
    if (broken && !v.wreck) v.wreck = buildWreck(i, Date.now() - v.brokeAt < 1500)
    if (!broken && v.wreck) {
      engine.removeEntityWithChildren(v.wreck)
      v.wreck = null
    }
    setPad(v, p, broken)
    if (eaten) {
      const since = Math.max(0, sNow - ph.eaten[i])
      const k = Math.min(1, since / 2600)
      sy = 1 - 0.9 * k
      y = -1.2 * k
    }
    const shake = Date.now() < v.shakeUntil ? 1.04 : 1
    t.scale = Vector3.create(shake, sy * shake, shake)
    t.position = Vector3.create(p.x, y, p.z)
    const showBar = fight && hp > 0 && !eaten && hp < ph.maxHp
    VisibilityComponent.getMutable(v.bar).visible = showBar
    if (showBar) {
      const f = Math.max(0.01, hp / ph.maxHp)
      const ft = Transform.getMutable(v.fill)
      ft.scale = Vector3.create(3.0 * f, 0.2, 1)
      ft.position = Vector3.create(-(3.0 * (1 - f)) / 2, 0, -0.02)
    }
  })
}

// ------------------------------------------------------------------ chunks
// Power cells lie glowing on the floor until a guard walks over one (player.ts picks it up), then
// go into their pouch (up to PLAYER.cellCarry). A guard holding one out to throw shows it in their
// right hand to everyone else; the local guard's own cell in hand is drawn by guns.ts.
type ChunkView = { e: Entity; anchor: Entity; ring: Decal | null; holder: string; mode: string }
const chunkViews = new Map<number, ChunkView>()
export let nearChunkId = -1
/** Another guard's cell, thrown: their hand shows no cell until it lands (guns.ts remoteShot draws it
 *  flying), though the server only hears of the throw then. By address, until when. */
const handHidden = new Map<string, number>()
export function hideHandCell(address: string, ms: number) {
  // (and a moment longer: the server hears of the throw only once it lands, then syncs)
  handHidden.set(address, Date.now() + ms + 700)
}
// floor cells this guard has run over and asked the server for (id -> when): hidden at once, as if
// already in the pouch, while the server confirms; back on the floor if it has not after CLAIM_MS
const claims = new Map<number, number>()
const CLAIM_MS = 1500

/** This guard ran over floor cell `id`: it vanishes from the floor now (player.ts asks the server). */
export function claimChunk(id: number, at: Vector3) {
  claims.set(id, Date.now())
  blueSparks(Vector3.create(at.x, 0.9, at.z))
}

/** Cells asked for and not yet confirmed (they count against the pouch). */
export function pendingClaims() {
  return claims.size
}
/** the cells this guard carries, oldest first */
export let myCells: number[] = []
const CELL_IN_HAND = 0.42

function chunksSystem() {
  const list = chunks()?.list ?? []
  const seen = new Set<number>()
  const pp = playerPos()
  const tt = Date.now() / 1000
  nearChunkId = -1
  const mine: number[] = []
  let best = PLAYER.grabRadius
  // whose cell is out: one cell each, in their right hand
  const out = new Set((roster()?.list ?? []).filter((m) => m.cellOut).map((m) => m.address))
  const shownFor = new Set<string>()
  for (const c of list) {
    seen.add(c.id)
    let v = chunkViews.get(c.id)
    if (!v) {
      const anchor = engine.addEntity()
      // at the scene root, not under the island: it rides an avatar (AvatarAttach) while held
      Transform.create(anchor, { position: scenePos(c.x, 0, c.z) })
      const e = engine.addEntity()
      Transform.create(e, { parent: anchor, position: Vector3.create(0, 0.8, 0) })
      GltfContainer.create(e, {
        src: MODEL('power_cell'),
        visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
        invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
      })
      v = { e, anchor, ring: null, holder: '#', mode: '' }
      chunkViews.set(c.id, v)
      blueSparks(Vector3.create(c.x, 0.8, c.z))
    }
    // floor | pouch (carried, hidden) | hand (another guard holding it out) | claimed (run over by
    // this guard, hidden until the server confirms)
    let mode = 'floor'
    if (c.holder) {
      claims.delete(c.id)
      const throwing = (handHidden.get(c.holder) ?? 0) > Date.now()
      if (c.holder !== me.address && out.has(c.holder) && !throwing && !shownFor.has(c.holder)) {
        shownFor.add(c.holder)
        mode = 'hand'
      } else mode = 'pouch'
    } else if (claims.has(c.id)) {
      if (Date.now() - claims.get(c.id)! < CLAIM_MS) mode = 'claimed'
      else claims.delete(c.id)
    }
    if (v.holder !== c.holder || v.mode !== mode) {
      v.holder = c.holder
      v.mode = mode
      if (v.ring && mode !== 'floor') {
        freeDecal(v.ring)
        v.ring = null
      }
      VisibilityComponent.createOrReplace(v.e, { visible: mode === 'floor' || mode === 'hand' })
      const et = Transform.getMutable(v.e)
      if (mode === 'hand') {
        AvatarAttach.createOrReplace(v.anchor, { avatarId: c.holder, anchorPointId: AvatarAnchorPointType.AAPT_RIGHT_HAND })
        et.position = Vector3.create(0, 0.04, 0.05)
        et.rotation = eul(0, 0, 0)
        et.scale = Vector3.create(CELL_IN_HAND, CELL_IN_HAND, CELL_IN_HAND)
      } else {
        AvatarAttach.deleteFrom(v.anchor)
        et.scale = Vector3.One()
        const at = Transform.getMutable(v.anchor)
        at.position = mode === 'floor' ? scenePos(c.x, 0, c.z) : Vector3.create(0, -60, 0)
        at.rotation = eul(0, 0, 0)
      }
    }
    const et = Transform.getMutable(v.e)
    if (mode === 'floor') {
      et.position = Vector3.create(0, 0.85 + Math.sin(tt * 3 + c.id) * 0.15, 0)
      et.rotation = eul(tt * 30, tt * 90 + c.id * 50, 0)
      if (!v.ring) v.ring = takeDecal('tele_ring', Color3.create(0.3, 0.8, 1), 3)
      const pulse = 2.6 + Math.sin(tt * 5) * 0.3
      placeDecal(v.ring, c.x, 0.1, c.z, tt * 60, pulse, pulse)
      const d = flatDist(pp, c.x, c.z)
      if (d < best) {
        best = d
        nearChunkId = c.id
      }
    } else if (c.holder === me.address) mine.push(c.id)
  }
  for (const id of claims.keys()) if (!seen.has(id)) claims.delete(id)
  for (const [id, v] of chunkViews) {
    if (!seen.has(id)) {
      if (v.ring) freeDecal(v.ring)
      engine.removeEntityWithChildren(v.anchor)
      chunkViews.delete(id)
    }
  }
  // a cell just thrown or spent stays out of the count until the server drops it
  myCells = mine.filter((id) => !spent.has(id))
  for (const id of spent) if (!mine.includes(id)) spent.delete(id)
  U.cells = myCells.length
  U.nearChunk = nearChunkId >= 0 && canBeHit()
}

const spent = new Set<number>()

/** The power cells lying on the floor (island coordinates), for the minimap: not those carried, held
 *  or just run over. */
export function floorCellPositions() {
  const out: { id: number; x: number; z: number }[] = []
  for (const c of chunks()?.list ?? []) {
    if (chunkViews.get(c.id)?.mode === 'floor') out.push({ id: c.id, x: c.x, z: c.z })
  }
  return out
}

/** A carried cell thrown or spent on a reload: out of the count at once (the server confirms later). */
export function spendCell(id: number) {
  spent.add(id)
  myCells = myCells.filter((x) => x !== id)
  U.cells = myCells.length
}

// ------------------------------------------------------------ pylon wrecks
/** A small repeatable random series (the same debris for a pylon every time). */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** A destroyed pylon's debris, round the spot where it stood (the middle is left clear for the grav
 *  lift): bent armour plates, snapped struts, coil rings still faintly glowing, a scorch mark and a
 *  wisp of smoke. Fresh from the blast the pieces fly out from the pylon and drop into place. */
function buildWreck(i: number, fresh: boolean): Entity {
  const p = PILES[i]
  const root = engine.addEntity()
  Transform.create(root, { parent: islandRoot(), position: Vector3.create(p.x, 0, p.z) })
  const rnd = seeded(i * 977 + 31)
  const scorch = engine.addEntity()
  Transform.create(scorch, { parent: root, position: Vector3.create(0, 0.03, 0), scale: Vector3.create(8.5, 0.01, 8.5) })
  MeshRenderer.setCylinder(scorch, 0.5, 0.5)
  Material.setPbrMaterial(scorch, {
    albedoColor: Color4.create(0.02, 0.02, 0.02, 0.6),
    roughness: 1,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    castShadows: false
  })
  const n = 12
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + rnd() * 0.45
    const r = 2.1 + rnd() * 1.7
    const at = Vector3.create(Math.cos(a) * r, 0, Math.sin(a) * r)
    const e = engine.addEntity()
    const kind = k % 3
    let y = 0.1
    if (kind === 0) {
      // a bent armour plate
      Transform.create(e, { parent: root, position: at, rotation: eul(rnd() * 16 - 8, rnd() * 360, rnd() * 24 - 12), scale: Vector3.create(0.9 + rnd() * 0.8, 0.12, 0.5 + rnd() * 0.5) })
      MeshRenderer.setBox(e)
      const c = 0.14 + rnd() * 0.1
      Material.setPbrMaterial(e, { albedoColor: Color4.create(c, c, c * 1.08, 1), metallic: 0.75, roughness: 0.45 })
    } else if (kind === 1) {
      // a coil ring off the pylon's column, still faintly glowing
      y = 0.14
      Transform.create(e, { parent: root, position: at, rotation: eul(rnd() * 20 - 10, rnd() * 360, 0), scale: Vector3.create(0.8, 0.24, 0.8) })
      MeshRenderer.setCylinder(e, 0.5, 0.5)
      Material.setPbrMaterial(e, { albedoColor: Color4.create(0.1, 0.22, 0.28, 1), emissiveColor: Color3.create(0.2, 0.7, 1), emissiveIntensity: 0.7, metallic: 0.6, roughness: 0.4 })
    } else {
      // a snapped strut
      y = 0.12
      Transform.create(e, { parent: root, position: at, rotation: eul(rnd() * 10 - 5, rnd() * 360, 0), scale: Vector3.create(0.2, 0.2, 1.2 + rnd() * 1.0) })
      MeshRenderer.setBox(e)
      Material.setPbrMaterial(e, { albedoColor: Color4.create(0.28, 0.27, 0.25, 1), metallic: 0.85, roughness: 0.35 })
    }
    const rest = Vector3.create(at.x, y, at.z)
    if (fresh) {
      Transform.getMutable(e).position = Vector3.create(0, 3, 0)
      Tween.create(e, { duration: 380 + rnd() * 260, easingFunction: EasingFunction.EF_EASEOUTQUAD, mode: Tween.Mode.Move({ start: Vector3.create(0, 3, 0), end: rest }) })
    } else Transform.getMutable(e).position = rest
  }
  const smoke = engine.addEntity()
  Transform.create(smoke, { parent: root, position: Vector3.create(0, 0.3, 0) })
  ParticleSystem.create(smoke, {
    active: true,
    rate: 4,
    maxParticles: 18,
    lifetime: 3.2,
    gravity: -0.1,
    initialSize: { start: 0.6, end: 1.0 },
    sizeOverTime: { start: 1, end: 2.6 },
    initialVelocitySpeed: { start: 0.3, end: 0.8 },
    initialColor: { start: Color4.create(0.18, 0.18, 0.2, 0.5), end: Color4.create(0.25, 0.25, 0.27, 0.45) },
    colorOverTime: { start: Color4.create(0.25, 0.25, 0.27, 0.5), end: Color4.create(0.35, 0.35, 0.37, 0) },
    texture: { src: IMG('p_smoke') },
    blendMode: PBParticleSystem_BlendMode.PSB_ALPHA,
    billboard: true,
    shape: ParticleSystem.Shape.Box({ size: Vector3.create(6, 0.2, 6) }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
  })
  return root
}

/** Shows (rising out of the floor) or hides the grav lift standing where a pylon was. */
function setPad(v: PileView, p: { x: number; z: number }, on: boolean) {
  if (!v.pad || v.padOn === on) return
  v.padOn = on
  Tween.deleteFrom(v.pad)
  const t = Transform.getMutable(v.pad)
  t.position = Vector3.create(p.x, on ? 0.12 : -40, p.z)
  if (on) {
    t.scale = Vector3.create(0.2, 0.2, 0.2)
    Tween.create(v.pad, { duration: 600, easingFunction: EasingFunction.EF_EASEOUTBACK, mode: Tween.Mode.Scale({ start: Vector3.create(0.2, 0.2, 0.2), end: Vector3.One() }) })
  } else t.scale = Vector3.One()
}

// -------------------------------------------------------------- grav lifts
// There are no grav lifts at the start: one rises where each power pylon is destroyed, launching a
// guard up toward the middle of the hall (and the boss).
function createPads() {
  PILES.forEach((p, i) => {
    const v = pileViews[i]
    const pad = engine.addEntity()
    Transform.create(pad, { parent: islandRoot(), position: Vector3.create(p.x, -40, p.z) })
    const disc = engine.addEntity()
    Transform.create(disc, { parent: pad, scale: Vector3.create(3.0, 0.24, 3.0) })
    MeshRenderer.setCylinder(disc, 0.5, 0.5)
    Material.setPbrMaterial(disc, { albedoColor: Color4.create(0.08, 0.1, 0.12, 1), metallic: 0.7, roughness: 0.3 })
    const glow = engine.addEntity()
    Transform.create(glow, { parent: pad, position: Vector3.create(0, 0.14, 0), scale: Vector3.create(2.2, 0.04, 2.2) })
    MeshRenderer.setCylinder(glow, 0.5, 0.5)
    Material.setPbrMaterial(glow, { albedoColor: Color4.create(0.2, 0.8, 1, 1), emissiveColor: Color3.create(0.2, 0.85, 1), emissiveIntensity: 4 })
    if (v) v.pad = pad
    const zone = engine.addEntity()
    Transform.create(zone, { parent: islandRoot(), position: Vector3.create(p.x, 1.6, p.z), scale: Vector3.create(2.8, 1.4, 2.8) })
    TriggerArea.setBox(zone, ColliderLayer.CL_MAIN_PLAYER)
    let cool = 0
    const padE = pad
    triggerAreaEventsSystem.onTriggerEnter(zone, () => {
      if (!v || !v.padOn || Date.now() < cool) return
      Tween.deleteFrom(padE)
      cool = Date.now() + 900
      const dx = ARENA.cx - p.x
      const dz = ARENA.cz - p.z
      const len = Math.hypot(dx, dz) || 1
      Physics.applyImpulseToPlayer(Vector3.normalize(Vector3.create((dx / len) * 0.55, 1, (dz / len) * 0.55)), 40)
      blueSparks(Vector3.create(p.x, 1.6, p.z))
      const t = Transform.getMutable(padE)
      t.scale = Vector3.create(1.05, 0.55, 1.05)
      squash.set(padE, Date.now())
    })
  })
}
const squash = new Map<Entity, number>()

function padsSystem() {
  for (const [e, at] of squash) {
    const k = Math.min(1, (Date.now() - at) / 350)
    const s = 0.55 + 0.45 * k + Math.sin(k * Math.PI) * 0.15
    Transform.getMutable(e).scale = Vector3.create(1, s, 1)
    if (k >= 1) squash.delete(e)
  }
}

// --------------------------------------------------------------- scoreboard
let boardNames: Entity | null = null
let boardFoot: Entity | null = null
let lastBoard = ''
// the emergency screens: the two beside the records board and the six on the consoles' desks
const alarms: { text: Entity; panel: Entity }[] = []
let alarmAt = 0

function createScoreboard() {
  // records screen on the control room's back wall, over the middle of its display wall, facing into
  // the room (+Z); the side walls are windows now
  const board = engine.addEntity()
  Transform.create(board, { parent: islandRoot(), position: Vector3.create(70, 17.2, 19.25), rotation: eul(0, 0, 0) })
  const panel = engine.addEntity()
  Transform.create(panel, { parent: board, scale: Vector3.create(7.6, 4.6, 1) })
  MeshRenderer.setPlane(panel)
  Material.setPbrMaterial(panel, { albedoColor: Color4.create(0.02, 0.05, 0.08, 1), emissiveColor: Color3.create(0.02, 0.08, 0.12), emissiveIntensity: 1 })
  const mk = (x: number, y: number, align: TextAlignMode, size: number, color = Color4.create(0.7, 0.95, 1, 1)) => {
    const e = engine.addEntity()
    Transform.create(e, { parent: board, position: Vector3.create(x, y, 0.05), rotation: eul(0, 180, 0) })
    TextShape.create(e, { text: '', fontSize: size, textAlign: align, textColor: color, outlineColor: Color3.Black(), outlineWidth: 0.08 })
    return e
  }
  const head = mk(0, 1.85, TextAlignMode.TAM_MIDDLE_CENTER, 3.2, Color4.create(1, 0.75, 0.3, 1))
  TextShape.getMutable(head).text = 'FASTEST SHUTDOWNS'
  // one row a squad: its time, then every guard's name one after another (wrapped onto more lines)
  boardNames = mk(3.5, 1.3, TextAlignMode.TAM_TOP_LEFT, 1.7)
  boardFoot = mk(0, -1.95, TextAlignMode.TAM_MIDDLE_CENTER, 1.6)

  // two emergency screens on the back wall, either side of the board (the big screen that hung there
  // is gone from the control room model)
  for (const sx of [-1, 1]) {
    const scr = engine.addEntity()
    Transform.create(scr, { parent: islandRoot(), position: Vector3.create(70 + sx * 6.45, 17.2, 19.1) })
    const frame = engine.addEntity()
    Transform.create(frame, { parent: scr, scale: Vector3.create(4.7, 3.0, 0.1) })
    MeshRenderer.setBox(frame)
    Material.setPbrMaterial(frame, { albedoColor: Color4.create(0.12, 0.12, 0.14, 1), metallic: 0.6, roughness: 0.4 })
    alarmScreen(scr, Vector3.create(0, 0, 0.06), Quaternion.Identity(), Vector3.create(4.4, 2.7, 1), 4.2)
  }
  // the consoles' six desk screens (three a desk, 0.95 x 0.6,
  // tilted back 15 degrees), consoles at x 62.5 and 74.5, z 29.6, turned to face the hall window: each
  // screen faces back at the guard sitting at it
  const facing = Vector3.create(0, Math.sin((15 * Math.PI) / 180), -Math.cos((15 * Math.PI) / 180))
  const rot = Quaternion.lookRotation(facing, Vector3.Up())
  for (const cx of [62.5, 74.5]) {
    for (const sx of [-1.05, 0, 1.05]) {
      const scr = engine.addEntity()
      Transform.create(scr, { parent: islandRoot(), position: Vector3.add(Vector3.create(cx + sx, 14.35, 29.95), Vector3.scale(facing, 0.035)) })
      alarmScreen(scr, Vector3.Zero(), rot, Vector3.create(0.9, 0.56, 1), 0.85)
    }
  }
}

/** A red EMERGENCY screen on `parent`: a dark red panel and the word over it, a little in front (both
 *  face along `rot`'s +Z, toward the viewer); alarmsSystem pulses them. */
function alarmScreen(parent: Entity, at: Vector3, rot: Quaternion, size: Vector3, fontSize: number) {
  const panel = engine.addEntity()
  Transform.create(panel, { parent, position: at, rotation: rot, scale: size })
  MeshRenderer.setPlane(panel)
  Material.setPbrMaterial(panel, { albedoColor: Color4.create(0.05, 0.0, 0.0, 1), emissiveColor: Color3.create(0.4, 0.01, 0.01), emissiveIntensity: 0.2 })
  const text = engine.addEntity()
  const fwd = Vector3.rotate(Vector3.Forward(), rot)
  // (a TextShape reads from its -Z side: turned round so the word reads the right way from the front)
  Transform.create(text, { parent, position: Vector3.add(at, Vector3.scale(fwd, 0.02)), rotation: Quaternion.multiply(rot, Quaternion.fromEulerDegrees(0, 180, 0)) })
  TextShape.create(text, {
    text: 'EMERGENCY',
    fontSize,
    textAlign: TextAlignMode.TAM_MIDDLE_CENTER,
    textColor: Color4.create(1, 0.12, 0.08, 1),
    outlineColor: Color3.create(0.15, 0, 0),
    outlineWidth: 0.12
  })
  alarms.push({ text, panel })
}

/** The emergency screens pulse: the glow behind the word swells and fades about once a second, kept
 *  dark enough that the bright red word always stands out on it; the word itself only brightens a
 *  little (updated 15 times a second, not every frame). */
function alarmsSystem() {
  const now = Date.now()
  if (now < alarmAt || !alarms.length) return
  alarmAt = now + 66
  const p = 0.5 + 0.5 * Math.sin(now / 160)
  for (const a of alarms) {
    TextShape.getMutable(a.text).textColor = Color4.create(1, 0.12 + 0.1 * p, 0.08 + 0.06 * p, 1)
    Material.setPbrMaterial(a.panel, { albedoColor: Color4.create(0.05, 0.0, 0.0, 1), emissiveColor: Color3.create(0.4, 0.01, 0.01), emissiveIntensity: 0.08 + 0.3 * p })
  }
}

function fmt(ms: number) {
  const s = ms / 1000
  const m = Math.floor(s / 60)
  const r = s - m * 60
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`
}
export const formatTime = fmt

/** `names` (comma separated) broken into lines of at most `width` characters, at the commas where it
 *  can (a single long name is cut). */
function wrapNames(names: string, width: number) {
  const lines: string[] = []
  let line = ''
  for (const part of names.split(', ')) {
    const name = part.length > width ? part.slice(0, width - 2) + '..' : part
    const next = line ? `${line}, ${name}` : name
    if (next.length > width && line) {
      lines.push(line + ',')
      line = name
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

function scoreboardSystem() {
  alarmsSystem()
  const rec = records()
  if (!rec || !boardNames || !boardFoot) return
  const key = JSON.stringify(rec.best) + rec.totalKills
  if (key === lastBoard) return
  lastBoard = key
  // each squad: its place and time, then its guards one after another, carried on under the first
  // name when they do not fit on one line (the board shows at most 8 lines of names)
  const rows: string[] = []
  rec.best.forEach((b, i) => {
    const head = `${i + 1}.  ${fmt(b.ms)}   `
    const pad = ' '.repeat(head.length + 2)
    wrapNames(b.names, 34).forEach((l, k) => rows.push(k === 0 ? head + l : pad + l))
  })
  TextShape.getMutable(boardNames).text = rows.length ? rows.slice(0, 8).join('\n') : 'NO SQUAD HAS STOPPED IT YET.\nBE THE FIRST.'
  TextShape.getMutable(boardFoot).text = `ROGUE AI SHUT DOWN ${rec.totalKills} TIME${rec.totalKills === 1 ? '' : 'S'}`
}

// ----------------------------------------------------------------- revives
// Every downed teammate lies in a green ring with REVIVE ME over them, the whole time they are down,
// until someone revives them (holding revive inside the ring: revive.ts). The ring follows their body
// (combat.ts reportLying).
const reviveViews = new Map<string, { ring: Decal; label: Entity }>()
const REVIVE_GREEN = Color3.create(0.4, 1, 0.45)

function revivesSystem() {
  const r = roster()
  const downed = (r?.list ?? []).filter((m) => m.state === PlayerState.Downed && m.address !== me.address)
  const live = new Set<string>()
  for (const m of downed) {
    live.add(m.address)
    let v = reviveViews.get(m.address)
    // (a ring lost to the pool somehow is taken afresh: it must never go missing while they are down)
    if (v && !decalLive(v.ring)) v.ring = takeDecal('tele_ring', REVIVE_GREEN, 3)
    if (!v) {
      const ring = takeDecal('tele_ring', REVIVE_GREEN, 3)
      const label = engine.addEntity()
      Transform.create(label, { parent: islandRoot() })
      Billboard.create(label, { billboardMode: BillboardMode.BM_Y })
      TextShape.create(label, { text: 'REVIVE ME', fontSize: 2.6, textColor: Color4.create(0.5, 1, 0.5, 1), outlineColor: Color3.Black(), outlineWidth: 0.15 })
      v = { ring, label }
      reviveViews.set(m.address, v)
    }
    const s = PLAYER.reviveRadius * 2 + Math.sin(Date.now() / 200) * 0.2
    placeDecal(v.ring, m.x, 0.1, m.z, Date.now() / 20, s, s)
    Transform.getMutable(v.label).position = Vector3.create(m.x, 2.6, m.z)
  }
  for (const [a, v] of reviveViews) {
    if (!live.has(a)) {
      freeDecal(v.ring)
      engine.removeEntity(v.label)
      reviveViews.delete(a)
    }
  }
}

export function worldSystem() {
  pilesSystem()
  chunksSystem()
  padsSystem()
  scoreboardSystem()
  revivesSystem()
}
