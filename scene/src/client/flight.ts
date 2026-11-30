// Jet combat for the final phase.
// The hidden avatar IS the plane's physics body: input is frozen, and a continuous force servos the
// avatar's velocity toward wherever the camera points, with boost, turn bleed and soft bounds.
// The jet has its own hull (U.planeHp); when it is destroyed the wreck falls burning and the pilot
// ejects and parachutes down (a force holds the sink rate and steers them to a free parked jet),
// filmed by the cinematic camera, then walks to another jet to fly again.
import {
  AvatarModifierArea,
  AvatarModifierType,
  EasingFunction,
  CameraModeArea,
  CameraType,
  ColliderLayer,
  Entity,
  GltfContainer,
  InputAction,
  Material,
  MeshRenderer,
  MaterialTransparencyMode,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  Physics,
  PlayerIdentityData,
  PointerEventType,
  PointerLock,
  Transform,
  Tween,
  VisibilityComponent,
  engine,
  inputSystem
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { BESIDE_JET, FLIGHT, JAY_ID, JET_FWD, HALL, HitPart, HitTarget, ISLAND, JET_YAW, PARKED_JETS, PLANE, PLAYER, RaidPhase, SCENE_SIZE, Weapon, overIsland, toIsland } from '../shared/config'
import { Shot, ShotEnd, room } from '../shared/messages'
import { castRay, groundPoint, hallHit, propHit, shooterDepth, shotEnd } from './aim'
import { bossVolumes } from './boss'
import { minionVolumes } from './minions'
import { P, canBeHit, combatHooks, freezeFor } from './combat'
import { cue, gunshot, hitTick, sfx } from './audio'
import { endEject, filmEject } from './cinematics'
import { amAlive, amFlying, boss, cameraRay, eul, flatDist, inRaid, islandRoot, jets, me, phase, playerPos, rayHitSphere, roster, sendShot, serverNow } from './core'
import { GOLD, RED, U, callout } from './ui-state'
import { MODEL, damageNumber, explosion, impact, sparks, tracer } from './vfx'

const forceOwner = engine.addEntity()
const chuteOwner = engine.addEntity()
let flying = false
// ejected: the jet is gone (wait for the server to put us back on foot before flying again)
let ejected = false
let chute: null | { start: number; still: number; prev: Vector3 | null } = null
let canopy: Entity
const hideAreas: Entity[] = []
let hideKey = ''
let hideAt = 0
type Wreck = { e: Entity; from: Vector3; land: Vector3; t0: number; dur: number }
const wrecks: Wreck[] = []
type RemoteChute = { e: Entity; lastY: number; stillFor: number; shown: boolean }
const remoteChutes = new Map<string, RemoteChute>()
const velocity = Vector3.create(0, 0, 0)
let smoothedDir = Vector3.create(0, 0, 1)
let prevPos: Vector3 | null = null
let bank = 0
let prevYaw = 0
let boostFactor = 1
/** the boost multiplier at full burn: level cruise x this = FLIGHT.boostSpeed (200 km/h) */
const BOOST_MAX = FLIGHT.boostSpeed / FLIGHT.base
// Player jets (plane-jet-axiom.glb, in the boss's jet colours; nose +Z, 2.0 m span, 2.03 m long). In
// the air it is shown at its true size, scale 1, 1 m above the avatar's feet, so the chase camera
// frames it the same on PC and mobile. The parked jets on the airfield are main.composite's
// (still 1.8). The boss's absorbed jet keeps jet_fighter.
const PLAYER_JET = 'assets/models/plane-jet-axiom.glb'
const JET_SCALE = Vector3.create(1, 1, 1)
/** The parked jets, as main.composite places them (tools/build-composite.mjs); only used when one is
 *  missing from it. */
const PARKED_SCALE = Vector3.create(1.8, 1.8, 1.8)
// Muzzle geometry (the model is 1:1): just inboard of each wingtip on
// its leading edge (behind the centre, a little further on mobile, whose frame is drawn later) and a
// little below the wing; the rockets leave from under the belly
const MUZZLE_SIDE = 0.92
const MUZZLE_FORWARD = -0.3
const MUZZLE_FORWARD_MOBILE = -0.4
const MUZZLE_DOWN = 0.125
const ROCKET_MUZZLE_DOWN = 0.325
// the engine flame, as on the boss's jet: a steady flame from the tail nozzle while flying, fatter and
// longer while boosting (also on other players' jets, steady)
let flame: Entity
let flameBoost = -1
const NOZZLE = Vector3.create(0, -0.07, -1.03)

// boosting makes the flame fatter (bigger particles from a wider cone) and longer
function flameParams(boost: boolean) {
  return boost
    ? {
        rate: 120,
        lifetime: 0.45,
        initialSize: { start: 0.6, end: 0.85 },
        initialVelocitySpeed: { start: 6, end: 8.5 },
        shape: ParticleSystem.Shape.Cone({ angle: 14, radius: 0.2 })
      }
    : {
        rate: 80,
        lifetime: 0.3,
        initialSize: { start: 0.38, end: 0.5 },
        initialVelocitySpeed: { start: 3, end: 4.2 },
        shape: ParticleSystem.Shape.Cone({ angle: 8, radius: 0.12 })
      }
}

function makeFlame(parent: Entity, active: boolean) {
  const e = engine.addEntity()
  Transform.create(e, { parent, position: NOZZLE, rotation: Quaternion.fromEulerDegrees(0, 180, 0) })
  ParticleSystem.create(e, {
    active,
    maxParticles: 90,
    gravity: 0,
    sizeOverTime: { start: 1, end: 0.2 },
    initialColor: { start: Color4.create(1, 0.8, 0.35, 1), end: Color4.create(0.5, 0.8, 1, 1) },
    colorOverTime: { start: Color4.create(1, 0.6, 0.2, 1), end: Color4.create(0.3, 0.5, 1, 0) },
    texture: { src: 'assets/images/p_flame.png' },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_LOCAL,
    ...flameParams(false)
  })
  return e
}
let turnFactor = 1
let prevAim: Vector3 | null = null
let localPlane: Entity
const parked: { e: Entity; beacon: Entity; home: Vector3; shown: boolean }[] = []
export let nearJetId = -1
let gunAt = 0
let rocketAt = 0
let side = 1
/** For the HUD and buttons. `speed` is the shown km/h: smoothed and refreshed a few times a second
 *  (the raw per-frame speed jitters, which made the readout flicker). */
export const flightView = { boost: PLANE.boostMax, boosting: false, rocketCd: 0, speed: 0, firing: false }
/** boost key state last frame: a burn starts only on a fresh press (see PLANE.boostMinStart) */
let boostHeld = false
// the speed readout: low-passed over SPEED_SMOOTH_S, and the number changes at most every SPEED_SHOW_MS
const SPEED_SMOOTH_S = 0.3
const SPEED_SHOW_MS = 250
let speedSmooth = 0
let speedShownAt = 0

// a rocket blows up where it meets a wall, the roof, the ground or a prop (limit, along its path)
/** A rocket in flight: this guard's own (`mine`: its hits are sent and counted) or another guard's,
 *  drawn flying the same way (it stops on the boss, a drone, a wall or the ground just as theirs). */
type Rocket = { e: Entity; pos: Vector3; dir: Vector3; born: number; dead: boolean; traveled: number; limit: number; mine: boolean }
const rockets: Rocket[] = []

function conj(q: Quaternion) {
  return Quaternion.create(-q.x, -q.y, -q.z, q.w)
}

export function setupFlight() {
  // pilots are their planes: hide avatars in the airspace and force a third-person chase camera, over
  // the whole scene: from 27 m up everywhere, and from 5 m up everywhere but over the hall and the
  // control room (x 30..110, z 18..98), where guards on foot are
  const S0 = -ISLAND.x
  const S1 = SCENE_SIZE - ISLAND.x
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => ({
    c: Vector3.create((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2),
    s: Vector3.create(x1 - x0, y1 - y0, z1 - z0)
  })
  const boxes = [
    box(S0, S1, 27, 151, S0, S1),
    box(S0, 30, 5, 27, S0, S1),
    box(110, S1, 5, 27, S0, S1),
    box(30, 110, 5, 27, S0, 18),
    box(30, 110, 5, 27, 98, S1)
  ]
  for (const b of boxes) {
    const cam = engine.addEntity()
    Transform.create(cam, { parent: islandRoot(), position: b.c })
    CameraModeArea.create(cam, { area: b.s, mode: CameraType.CT_THIRD_PERSON })
  }
  // avatars hidden over the whole scene at every height, but for everyone who is not flying (hideSystem
  // keeps them in excludeIds): only pilots, whose avatars are their jets' physics bodies, disappear
  const all = Vector3.create(SCENE_SIZE + 20, 340, SCENE_SIZE + 20)
  const hide = engine.addEntity()
  Transform.create(hide, { parent: islandRoot(), position: Vector3.create(SCENE_SIZE / 2 - ISLAND.x, 160, SCENE_SIZE / 2 - ISLAND.z) })
  AvatarModifierArea.create(hide, { area: all, modifiers: [AvatarModifierType.AMT_HIDE_AVATARS], excludeIds: [] })
  hideAreas.push(hide)

  localPlane = engine.addEntity()
  Transform.create(localPlane, { parent: engine.PlayerEntity, position: Vector3.create(0, -300, 0), scale: JET_SCALE })
  GltfContainer.create(localPlane, { src: PLAYER_JET, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  flame = makeFlame(localPlane, false)

  PARKED_JETS.forEach((j, i) => {
    let e = engine.getEntityOrNullByName(`Interceptor ${i}`)
    if (!e) {
      e = engine.addEntity()
      Transform.create(e, { parent: islandRoot(), position: Vector3.create(j.x, j.y, j.z), rotation: eul(0, JET_YAW, 0), scale: PARKED_SCALE })
      GltfContainer.create(e, { src: PLAYER_JET })
    }
    const beacon = engine.addEntity()
    Transform.create(beacon, { parent: islandRoot(), position: Vector3.create(j.x, -200, j.z), scale: Vector3.create(0.6, 18, 0.6) })
    MeshRenderer.setCylinder(beacon, 0.5, 0.5)
    Material.setPbrMaterial(beacon, {
      albedoColor: Color4.create(0.3, 0.9, 1, 0.35),
      emissiveColor: Color3.create(0.2, 0.85, 1),
      emissiveIntensity: 3,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
      castShadows: false
    })
    parked.push({ e, beacon, home: Transform.get(e).position, shown: true })
  })

  // the pilot's parachute, harness at their shoulders
  canopy = engine.addEntity()
  Transform.create(canopy, { parent: engine.PlayerEntity, position: Vector3.create(0, -300, 0) })
  GltfContainer.create(canopy, { src: MODEL('parachute'), visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })

  combatHooks.planeDown = crash
}

/** The hull is gone: the jet blows apart and falls burning, and the pilot ejects. */
function crash() {
  if (!flying || U.chuting) return
  const p = Vector3.add(playerPos(), Vector3.create(0, 1, 0))
  explosion(p, 2.2)
  sparks(p, 30)
  room.send('planeDown', { x: p.x, y: p.y, z: p.z })
  // the wreck carries on along its path, tumbling down to the ground, and blows up there
  const w = engine.addEntity()
  const rot = planeRotation()
  const land = Vector3.create(p.x + velocity.x * 1.4, 0.6, p.z + velocity.z * 1.4)
  const fall = Math.max(900, Math.min(2600, Math.sqrt(Math.max(1, p.y) / 4.9) * 1000))
  Transform.create(w, { parent: islandRoot(), position: p, rotation: rot, scale: JET_SCALE })
  GltfContainer.create(w, { src: PLAYER_JET, visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
  wrecks.push({ e: w, from: p, land, t0: Date.now(), dur: fall })
  ejected = true
  stopFlight()
  // the avatar back at once (not when the server's roster next says so), as the canopy opens over it
  refreshHides()
  startChute()
  callout('JET DESTROYED! EJECTING...', 2600, RED)
}

function startChute() {
  U.chuting = true
  chute = { start: Date.now(), still: 0, prev: null }
  // out of the cockpit with a kick, and the canopy bursts open above
  Physics.applyImpulseToPlayer(Vector3.create(0, 1, 0), 16)
  const ct = Transform.getMutable(canopy)
  ct.position = Vector3.create(0, 1.45, 0)
  Tween.createOrReplace(canopy, {
    duration: 650,
    easingFunction: EasingFunction.EF_EASEOUTBACK,
    mode: Tween.Mode.Scale({ start: Vector3.create(0.15, 0.4, 0.15), end: Vector3.One() })
  })
  sfx('hiss', playerPos(), 0.9, 1.3)
  filmEject()
}

function land() {
  U.chuting = false
  chute = null
  Physics.removeForceFromPlayer(chuteOwner)
  Tween.deleteFrom(canopy)
  Transform.getMutable(canopy).position = Vector3.create(0, -300, 0)
  endEject()
  P.iframesUntil = Date.now() + 1500
  if (phase() === RaidPhase.P3) callout('FIND ANOTHER JET - E AT A GLOWING JET', 3200, GOLD)
}

/** Where the pilot comes down: just in front of the nearest parked jet nobody has taken. */
function landingSpot(pos: Vector3) {
  const j = jets()
  const now = serverNow()
  let best = PARKED_JETS[0]
  let bd = Infinity
  PARKED_JETS.forEach((pj, i) => {
    if (j && (j.takenUntil[i] ?? 0) > now) return
    const d = Math.hypot(pj.x - pos.x, pj.z - pos.z)
    if (d < bd) {
      bd = d
      best = pj
    }
  })
  return { x: best.x - JET_FWD.x * BESIDE_JET, z: best.z - JET_FWD.z * BESIDE_JET }
}

/** The descent: a force holds the sink rate at PLANE.chuteSink and drifts the pilot toward a free
 *  jet so they land beside it (holding height while over the foundry's roof, to glide clear of it). */
function chuteSystem(dt: number) {
  if (!chute) return
  const now = Date.now()
  const pos = playerPos()
  const v = chute.prev ? Vector3.scale(Vector3.subtract(pos, chute.prev), 1 / dt) : Vector3.Zero()
  chute.prev = Vector3.clone(pos)
  const to = landingSpot(pos)
  const dx = to.x - pos.x
  const dz = to.z - pos.z
  const dist = Math.hypot(dx, dz)
  const overHall = pos.x > HALL.x0 - 2 && pos.x < HALL.x1 + 2 && pos.z > HALL.z0 - 2 && pos.z < HALL.z1 + 2
  const sink = overHall && pos.y < HALL.height + 4 ? 0.3 : PLANE.chuteSink
  const hs = Math.min(9, dist / Math.max(1.5, pos.y / PLANE.chuteSink))
  const tvx = dist > 0.5 ? (dx / dist) * hs : 0
  const tvz = dist > 0.5 ? (dz / dist) * hs : 0
  const f = Vector3.create((tvx - v.x) * 2.2, (-sink - v.y) * 3 + FLIGHT.gravityComp, (tvz - v.z) * 2.2)
  const mag = Vector3.length(f)
  Physics.applyForceToPlayer(chuteOwner, mag > 70 ? Vector3.scale(f, 70 / mag) : f)
  // the canopy bursts open (a scale tween), then sways a little; never both at once, since writing
  // its Transform would fight the tween
  const elapsed = now - chute.start
  if (elapsed > 700) {
    if (Tween.has(canopy)) Tween.deleteFrom(canopy)
    const t = now / 1000
    const ct = Transform.getMutable(canopy)
    ct.scale = Vector3.One()
    ct.rotation = eul(Math.sin(t * 1.3) * 6, 0, Math.cos(t * 1.1) * 6)
  }
  // down: no longer sinking (on the ground, or a roof) for a moment
  chute.still = elapsed > 800 && Math.abs(v.y) < 0.25 ? chute.still + 1 : 0
  // (a pilot who brought the boss down by ramming it keeps drifting down through the victory)
  const ph = phase()
  if (chute.still >= 6 || elapsed > 25000 || (ph !== RaidPhase.P3 && ph !== RaidPhase.Victory) || !inRaid()) land()
}

function wrecksSystem() {
  const now = Date.now()
  for (let i = wrecks.length - 1; i >= 0; i--) {
    const w = wrecks[i]
    // animated here rather than by a tween: it tumbles as it falls, accelerating to the ground
    const k = (now - w.t0) / w.dur
    if (k < 1) {
      const tr = Transform.getMutable(w.e)
      tr.position = Vector3.lerp(w.from, w.land, k * k)
      tr.rotation = Quaternion.multiply(tr.rotation, Quaternion.fromEulerDegrees(3, 1.5, 6))
      continue
    }
    explosion(w.land, 2)
    sparks(w.land, 24)
    engine.removeEntity(w.e)
    wrecks.splice(i, 1)
  }
}

/** Other guards this client hides as well, by address (lower case): one held in the claw is drawn here
 *  as a stand-in on a phone (attacks.ts), whose own avatar stays on the floor there. */
export const hideAlso = new Set<string>()
/** The scene's own avatars (AvatarShape ids), always left showing: the phone app applies the hide area
 *  to them too, not only to players, so Dr. Jay vanished there; a claw stand-in (attacks.ts) is added
 *  while it is up. */
export const showAlso = new Set<string>([JAY_ID])
/** The avatars the hide area leaves showing (lower case): another pilot's canopy opens only once their
 *  avatar is among them, so it never hangs there empty. */
const shownAvatars = new Set<string>()

/** Applies a change to hideAlso at once, rather than on the next 0.4 s check. */
export function refreshHides() {
  hideAt = 0
  hideSystem()
}

/** Avatars in the airspace are hidden (a flying guard's avatar is their jet's physics body), all but
 *  guards who are not flying: a pilot parachuting down shows, canopy and all. (One scene-wide area for
 *  all of it, so it never fights another one: hideAlso adds to it.) */
function hideSystem() {
  const now = Date.now()
  if (now < hideAt) return
  hideAt = now + 400
  const flyingSet = new Set((roster()?.list ?? []).filter((m) => m.flying).map((m) => m.address))
  // this guard by their own flight (the roster says so only after the server hears of it)
  const mine = me.address.toLowerCase()
  if (flying) flyingSet.add(mine)
  else flyingSet.delete(mine)
  const ids: string[] = []
  shownAvatars.clear()
  for (const [, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const a = id.address.toLowerCase()
    if (!flyingSet.has(a) && !hideAlso.has(a)) {
      ids.push(id.address)
      shownAvatars.add(a)
    }
  }
  for (const id of showAlso) ids.push(id)
  ids.sort()
  const key = ids.join(',')
  if (key === hideKey) return
  hideKey = key
  for (const a of hideAreas) AvatarModifierArea.getMutable(a).excludeIds = ids
}

/** Other pilots parachuting down: a canopy over each until they land. */
function remoteChutesSystem(dt: number) {
  const now = serverNow()
  const seen = new Set<string>()
  const fresh = new Set(
    (roster()?.list ?? [])
      .filter((m) => !m.flying && m.address !== me.address && Number(m.ejectAt) > 0 && now - Number(m.ejectAt) < 25000)
      .map((m) => m.address)
  )
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const a = id.address.toLowerCase()
    if (e === engine.PlayerEntity || !fresh.has(a)) continue
    const t = Transform.getOrNull(e)
    if (!t) continue
    seen.add(a)
    let rc = remoteChutes.get(a)
    if (!rc) {
      const c = engine.addEntity()
      Transform.create(c, { position: Vector3.create(0, -300, 0) })
      GltfContainer.create(c, { src: MODEL('parachute'), visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
      rc = { e: c, lastY: t.position.y, stillFor: 0, shown: true }
      remoteChutes.set(a, rc)
    }
    const dy = t.position.y - rc.lastY
    rc.lastY = t.position.y
    rc.stillFor = Math.abs(dy) < 0.004 ? rc.stillFor + dt : 0
    // landed once they have stopped sinking for half a second
    if (rc.shown && rc.stillFor > 0.5) rc.shown = false
    // (and not before their avatar shows again: hideSystem, below, re-checks at once)
    if (!shownAvatars.has(a)) refreshHides()
    const ct = Transform.getMutable(rc.e)
    ct.position = rc.shown && shownAvatars.has(a) ? Vector3.create(t.position.x, t.position.y + 1.45, t.position.z) : Vector3.create(0, -300, 0)
  }
  for (const [a, rc] of remoteChutes) {
    if (!seen.has(a)) {
      engine.removeEntity(rc.e)
      remoteChutes.delete(a)
    }
  }
}

// while flying, a third-person camera area rides with the pilot, so the chase camera holds wherever
// they fly (the airspace boxes leave the hall's footprint out below 27 m)
let chaseCam: Entity | undefined
/** E fires the guns only after it has been let go since takeoff (the boarding press is E too). */
let gunKeyArmed = false

function startFlight() {
  flying = true
  ParticleSystem.getMutable(flame).active = true
  flameBoost = -1
  if (chaseCam === undefined) {
    chaseCam = engine.addEntity()
    Transform.create(chaseCam, { parent: engine.PlayerEntity })
    CameraModeArea.create(chaseCam, { area: Vector3.create(6, 10, 6), mode: CameraType.CT_THIRD_PERSON })
  }
  U.planeHp = PLANE.maxHp
  flightView.boost = PLANE.boostMax
  flightView.boosting = false
  flightView.firing = false
  boostHeld = false
  boostFactor = 1
  speedSmooth = 0
  speedShownAt = 0
  flightView.speed = 0
  turnFactor = 1
  prevAim = null
  prevPos = null
  freezeFor('flight', true)
  // up off the runway and forward, the way the jets face (west, down it)
  Physics.applyImpulseToPlayer(Vector3.normalize(Vector3.create(0.35 * JET_FWD.x, 1, 0.35 * JET_FWD.z)), 42)
  if (!isMobile()) PointerLock.getMutable(engine.CameraEntity).isPointerLocked = true
  gunKeyArmed = false
  callout(isMobile() ? 'AIRBORNE! HOLD THE GUNS BUTTON TO FIRE' : 'AIRBORNE! CLICK OR E GUNS - F ROCKETS - SPACE BOOST', 3500, GOLD)
}

function stopFlight() {
  flying = false
  ParticleSystem.getMutable(flame).active = false
  if (chaseCam !== undefined) {
    engine.removeEntity(chaseCam)
    chaseCam = undefined
  }
  Physics.removeForceFromPlayer(forceOwner)
  freezeFor('flight', false)
  Transform.getMutable(localPlane).position = Vector3.create(0, -300, 0)
}

function aimDir(): Vector3 | null {
  const r = cameraRay()
  return r ? r.dir : null
}

function planeRotation(): Quaternion {
  const look = Quaternion.lookRotation(smoothedDir, Vector3.Up())
  return Quaternion.multiply(look, Quaternion.fromEulerDegrees(0, 0, (bank * 180) / Math.PI))
}

// a shot starts this many seconds' travel ahead (as the rifle's, guns.ts SHOT_LEAD)
const SHOT_LEAD = 0.06

function muzzles() {
  // ahead along the jet's velocity by the time the renderer draws the shot (as for the rifle)
  const pos = Vector3.add(Vector3.add(playerPos(), Vector3.create(0, 1, 0)), Vector3.scale(velocity, SHOT_LEAD))
  const rot = planeRotation()
  const right = Vector3.rotate(Vector3.Right(), rot)
  const fwd = Vector3.rotate(Vector3.Forward(), rot)
  const up = Vector3.rotate(Vector3.Up(), rot)
  // along the jet's own axes, so a muzzle stays under its wing through a bank
  const forward = isMobile() ? MUZZLE_FORWARD_MOBILE : MUZZLE_FORWARD
  const wing = (side: number) =>
    Vector3.add(pos, Vector3.add(Vector3.scale(right, MUZZLE_SIDE * side), Vector3.add(Vector3.scale(fwd, forward), Vector3.scale(up, -MUZZLE_DOWN))))
  return {
    left: wing(-1),
    right: wing(1),
    under: Vector3.add(pos, Vector3.scale(up, -ROCKET_MUZZLE_DOWN))
  }
}

function fireGuns() {
  const r = cameraRay()
  if (!r) return
  // a target, unless the foundry's walls or roof, or the ground, are in the way (what the chase camera
  // sees before the jet is skipped)
  const tMin = shooterDepth(r.origin, r.dir, Vector3.add(playerPos(), Vector3.create(0, 1, 0)))
  const end = shotEnd(r.origin, r.dir, PLANE.gunRange, { noPiles: true }, tMin)
  const hit = end.hit
  const m = muzzles()
  side = -side
  const from = side > 0 ? m.right : m.left
  const to = end.point
  tracer(from, to, Color3.create(1, 0.85, 0.4))
  sendShot(Shot.Gun, from, to, hit ? ShotEnd.Target : end.surface ? ShotEnd.Surface : ShotEnd.Air)
  gunshot('cannon')
  U.stats.shots++
  propHit(r.origin, r.dir, end.t, tMin, (p) => impact(p, 0.8))
  if (!hit) {
    if (end.surface) impact(to, 0.8)
    return
  }
  sparks(hit.point, 6)
  impact(hit.point, 0.9)
  room.send('hit', { target: hit.target, id: hit.id, part: hit.part, weapon: Weapon.PlaneGun, x: hit.point.x, y: hit.point.y, z: hit.point.z })
  U.stats.hits++
  hitTick(hit.part !== HitPart.Body)
  if (hit.target === HitTarget.Boss) {
    U.hitmarker = Date.now() + 100
    U.crit = hit.part !== HitPart.Body
    damageNumber(hit.point, PLANE.gunDmg, hit.part !== HitPart.Body)
  }
}

function fireRocket() {
  const r = cameraRay()
  if (!r) return
  gunshot('rocket')
  const from = muzzles().under
  const rk = launchRocket(from, r.dir, true)
  // the others see it fly too: from their view of this jet, toward where it would strike a wall
  sendShot(Shot.Rocket, from, Vector3.add(from, Vector3.scale(r.dir, rk.limit)), ShotEnd.Surface)
}

/** A rocket leaving `from` along `dir`; it flies until it meets the boss, a drone, the factory, the
 *  ground or a prop. */
function launchRocket(from: Vector3, dir: Vector3, mine: boolean): Rocket {
  const e = engine.addEntity()
  Transform.create(e, { parent: islandRoot(), position: from, rotation: Quaternion.lookRotation(dir), scale: Vector3.create(0.25, 0.25, 1.0) })
  MeshRenderer.setBox(e)
  Material.setPbrMaterial(e, { albedoColor: Color4.create(1, 0.6, 0.2, 1), emissiveColor: Color3.create(1, 0.5, 0.1), emissiveIntensity: 6, castShadows: false })
  // where it will meet the factory or the ground (analytic, now), or a prop (engine raycast, soon)
  let limit = PLANE.rocketSpeed * 2.4
  const tw = hallHit(from, dir)
  if (tw >= 0) limit = Math.min(limit, tw)
  if (dir.y < -0.01) limit = Math.min(limit, -from.y / dir.y)
  const rk: Rocket = { e, pos: from, dir, born: Date.now(), dead: false, traveled: 0, limit, mine }
  rockets.push(rk)
  propHit(from, dir, limit, 0, (_p, t) => (rk.limit = Math.min(rk.limit, t)))
  return rk
}

/** Another guard's rocket (`fired`): from their jet as drawn here, toward where it was aimed. */
export function remoteRocket(address: string, from: Vector3, to: Vector3) {
  const rp = remotes.get(address)
  const start = rp ? toIsland(rp.render) : from
  const v = Vector3.subtract(to, start)
  if (Vector3.length(v) < 1) return
  sfx('jetRocket', start, 0.7)
  launchRocket(start, Vector3.normalize(v), false)
}

function rocketsSystem(dt: number) {
  for (const rk of rockets) {
    if (rk.dead) continue
    const step = PLANE.rocketSpeed * dt
    const next = Vector3.add(rk.pos, Vector3.scale(rk.dir, step))
    let hitPart: HitPart | null = null
    for (const v of bossVolumes()) {
      const t = rayHitSphere(rk.pos, rk.dir, v.c, v.r + 0.8)
      if (t >= 0 && t <= step) {
        hitPart = v.part
        break
      }
    }
    // a drone in its path: one rocket destroys it
    let droneId = -1
    if (hitPart === null) {
      for (const m of minionVolumes()) {
        const t = rayHitSphere(rk.pos, rk.dir, m.c, m.r + 0.8)
        if (t >= 0 && t <= step) {
          droneId = m.id
          break
        }
      }
    }
    rk.traveled += step
    // into a wall, the roof, the ground or a prop: it blows up there
    const struck = hitPart === null && droneId < 0 && rk.traveled >= rk.limit
    rk.pos = struck ? Vector3.add(rk.pos, Vector3.scale(rk.dir, Math.max(0, step - (rk.traveled - rk.limit)))) : next
    const tr = Transform.getMutable(rk.e)
    tr.position = rk.pos
    tr.rotation = Quaternion.lookRotation(rk.dir)
    const age = Date.now() - rk.born
    if (hitPart !== null || droneId >= 0 || struck || age > 2400 || next.y < 0.3) {
      rk.dead = true
      explosion(next, hitPart !== null || droneId >= 0 ? 2.2 : 1.4)
      impact(next, hitPart !== null ? 3.5 : 2.6)
      if (droneId >= 0 && rk.mine) {
        room.send('hit', { target: HitTarget.Minion, id: droneId, part: HitPart.Body, weapon: Weapon.Rocket, x: next.x, y: next.y, z: next.z })
        U.hitmarker = Date.now() + 160
        hitTick(false)
      }
      if (hitPart !== null && rk.mine && canBeHit()) {
        room.send('hit', { target: HitTarget.Boss, id: 0, part: hitPart, weapon: Weapon.Rocket, x: next.x, y: next.y, z: next.z })
        damageNumber(next, PLANE.rocketDmg, true)
        U.hitmarker = Date.now() + 160
        hitTick(true)
        U.crit = true
      }
      engine.removeEntity(rk.e)
    }
  }
  for (let i = rockets.length - 1; i >= 0; i--) if (rockets[i].dead) rockets.splice(i, 1)
}

// --------------------------------------------------------------- per frame
export function flightSystem(dt: number) {
  if (dt <= 0) return
  if (!amFlying()) ejected = false
  const want = amFlying() && inRaid() && !ejected
  if (want && !flying) startFlight()
  if (!want && flying) stopFlight()
  parkedSystem()
  remotePlanesSystem(dt)
  rocketsSystem(dt)
  hideSystem()
  remoteChutesSystem(dt)
  wrecksSystem()
  chuteSystem(dt)
  if (!flying) return

  const pos = playerPos()
  if (prevPos) {
    velocity.x = (pos.x - prevPos.x) / dt
    velocity.y = (pos.y - prevPos.y) / dt
    velocity.z = (pos.z - prevPos.z) / dt
  }
  prevPos = Vector3.clone(pos)
  const speed = Vector3.length(velocity)
  // a respawn or teleport shows up as a huge one-frame jump: not a speed
  if (speed < 200) speedSmooth += (speed - speedSmooth) * (1 - Math.exp(-dt / SPEED_SMOOTH_S))
  const nowMs = Date.now()
  if (nowMs - speedShownAt >= SPEED_SHOW_MS) {
    speedShownAt = nowMs
    flightView.speed = Math.round(speedSmooth * 3.6)
  }
  if (speed > 2) {
    const dir = Vector3.normalize(velocity)
    smoothedDir = Vector3.normalize(Vector3.lerp(smoothedDir, dir, Math.min(1, 6 * dt)))
  }
  const yaw = Math.atan2(smoothedDir.x, smoothedDir.z)
  let yd = yaw - prevYaw
  if (yd > Math.PI) yd -= Math.PI * 2
  if (yd < -Math.PI) yd += Math.PI * 2
  prevYaw = yaw
  bank += (Math.max(-0.9, Math.min(0.9, -(yd / dt) * 0.35)) - bank) * Math.min(1, 4 * dt)

  // plane model rides the avatar (parented, so it renders as smoothly as the avatar moves)
  const pt = Transform.getMutable(localPlane)
  pt.position = Vector3.create(0, 1.0, 0)
  const av = Transform.getOrNull(engine.PlayerEntity)
  pt.rotation = av ? Quaternion.multiply(conj(av.rotation), planeRotation()) : planeRotation()

  // boost energy. A burn starts on a fresh press with enough in the meter and lasts while the key is
  // held, until the meter is empty; then it stays off until the key is pressed again. (It used to be
  // "held and above 1%": holding on at 0% re-lit it every few frames as the regen ticked over 1%, and
  // that flicker kept the jet near full boost.)
  const boostKey = inputSystem.isPressed(InputAction.IA_JUMP)
  if (boostKey && !boostHeld && flightView.boost >= PLANE.boostMinStart) flightView.boosting = true
  if (!boostKey || flightView.boost <= 0) flightView.boosting = false
  boostHeld = boostKey
  const boosting = flightView.boosting
  if (Number(boosting) !== flameBoost) {
    flameBoost = Number(boosting)
    Object.assign(ParticleSystem.getMutable(flame), flameParams(boosting))
  }
  if (boosting) {
    flightView.boost = Math.max(0, flightView.boost - PLANE.boostDrain * dt)
    boostFactor = Math.min(BOOST_MAX, boostFactor + ((BOOST_MAX - 1) * dt) / FLIGHT.boostSpool)
  } else {
    flightView.boost = Math.min(PLANE.boostMax, flightView.boost + PLANE.boostRegen * dt)
    if (boostFactor > 1) boostFactor = Math.max(1, boostFactor - ((BOOST_MAX - 1) * dt) / FLIGHT.boostDecay)
  }

  const aim = aimDir()
  const swept = aim && prevAim ? Math.acos(Math.max(-1, Math.min(1, Vector3.dot(aim, prevAim)))) : 0
  const hard = swept - FLIGHT.turnFree * dt
  if (hard > 0) turnFactor = Math.max(FLIGHT.turnMin, turnFactor - hard * FLIGHT.turnBleed)
  else turnFactor = Math.min(1, turnFactor + FLIGHT.turnRecover * dt)
  prevAim = aim

  let desired: Vector3
  if (!aim) desired = Vector3.create(0, 0, 0)
  else {
    let sp = FLIGHT.base + -aim.y * FLIGHT.dive
    sp = Math.max(FLIGHT.min, Math.min(FLIGHT.max, sp))
    const cruise = Math.min(sp, FLIGHT.base)
    const dive = Math.max(0, sp - FLIGHT.base)
    sp = Math.max(FLIGHT.min, (cruise * boostFactor + dive) * turnFactor)
    desired = Vector3.scale(aim, sp)
  }
  const d = { x: desired.x, y: desired.y, z: desired.z }
  if (pos.x < FLIGHT.minX) d.x += (FLIGHT.minX - pos.x) * 3
  if (pos.x > FLIGHT.maxX) d.x -= (pos.x - FLIGHT.maxX) * 3
  if (pos.z < FLIGHT.minZ) d.z += (FLIGHT.minZ - pos.z) * 3
  if (pos.z > FLIGHT.maxZ) d.z -= (pos.z - FLIGHT.maxZ) * 3
  if (pos.y > FLIGHT.ceiling) d.y = Math.min(d.y, -(pos.y - FLIGHT.ceiling) * 2)
  if (pos.y < FLIGHT.floor) d.y = Math.max(d.y, (FLIGHT.floor - pos.y) * 2)
  const gain = FLIGHT.accel
  const force = Vector3.create((d.x - velocity.x) * gain, (d.y - velocity.y) * gain + FLIGHT.gravityComp, (d.z - velocity.z) * gain)
  force.y += Math.max(0, d.y - velocity.y) * FLIGHT.climbAssist
  const mag = Vector3.length(force)
  const f = mag > FLIGHT.maxForce ? Vector3.scale(force, FLIGHT.maxForce / mag) : force
  Physics.applyForceToPlayer(forceOwner, f)

  // weapons
  const now = Date.now()
  // flown into the boss: the jet blows up against it (the boss takes PLANE.ramDmg) and the pilot ejects
  if (phase() === RaidPhase.P3 && !U.chuting) {
    const nose = Vector3.add(pos, Vector3.create(0, 1, 0))
    for (const v of bossVolumes()) {
      if (Vector3.distance(nose, v.c) < v.r + 1.6) {
        room.send('ram', { x: nose.x, y: nose.y, z: nose.z })
        damageNumber(nose, PLANE.ramDmg, true)
        callout('RAMMED THE ROGUE AI!', 1600, GOLD)
        crash()
        return
      }
    }
  }
  const fighting = phase() === RaidPhase.P3 || phase() === RaidPhase.T2
  const locked = isMobile() || (PointerLock.getOrNull(engine.CameraEntity)?.isPointerLocked ?? false)
  flightView.firing = false
  if (fighting && amAlive()) {
    // guns: the mouse, or E (the mobile guns button presses E while held); E counts only once it has
    // been let go since takeoff, so the press that boarded the jet does not fire them
    const click = locked && !isMobile() && inputSystem.isPressed(InputAction.IA_POINTER)
    const eDown = inputSystem.isPressed(InputAction.IA_PRIMARY)
    if (!eDown) gunKeyArmed = true
    // (the guns button reads ACTIVE while they fire: actions.tsx)
    flightView.firing = click || (gunKeyArmed && eDown)
    if (flightView.firing && now >= gunAt) {
      gunAt = now + PLANE.gunRateMs
      fireGuns()
    }
    // rockets: F (the mobile rocket button presses F)
    if (inputSystem.isTriggered(InputAction.IA_SECONDARY, PointerEventType.PET_DOWN) && now >= rocketAt) {
      rocketAt = now + PLANE.rocketCdMs
      fireRocket()
    }
  }
  flightView.rocketCd = Math.max(0, rocketAt - now)
  U.hint = overIsland(pos.x, pos.z) ? '' : 'OPEN SEA - THE ROGUE AI ONLY ATTACKS OVER THE ISLAND'
  if (!locked && !isMobile()) U.hint = 'CLICK TO TAKE THE STICK (LOCK THE CURSOR)'
}

// ------------------------------------------------------------ parked jets
function parkedSystem() {
  const j = jets()
  const now = serverNow()
  const ph = phase()
  const boardable = ph === RaidPhase.T2 || ph === RaidPhase.P3
  const pp = playerPos()
  nearJetId = -1
  let best = PLAYER.boardRadius
  parked.forEach((p, i) => {
    const taken = !!j && (j.takenUntil[i] ?? 0) > now
    if (taken === p.shown) {
      p.shown = !taken
      Transform.getMutable(p.e).position = taken ? Vector3.create(p.home.x, -50, p.home.z) : p.home
    }
    const showBeacon = boardable && !taken && inRaid() && !amFlying()
    const bt = Transform.getMutable(p.beacon)
    bt.position = showBeacon ? Vector3.create(p.home.x, p.home.y + 9.5, p.home.z) : Vector3.create(p.home.x, -200, p.home.z)
    if (showBeacon && amAlive()) {
      const d = flatDist(pp, p.home.x, p.home.z)
      if (d < best) {
        best = d
        nearJetId = i
      }
    }
  })
  U.nearJet = nearJetId >= 0
}

export function tryBoard() {
  if (nearJetId < 0) return false
  room.send('board', { jet: nearJetId })
  cue('ui', 'lever', 0.8)
  return true
}

// ----------------------------------------------------------- remote planes
type Remote = { e: Entity; avatar: Entity; render: Vector3; last: Vector3; dir: Vector3 }
const remotes = new Map<string, Remote>()

function remotePlanesSystem(dt: number) {
  const r = roster()
  const flyingSet = new Set((r?.list ?? []).filter((m) => m.flying && m.address !== me.address).map((m) => m.address))
  const seen = new Set<string>()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const a = id.address.toLowerCase()
    if (!flyingSet.has(a) || e === engine.PlayerEntity) continue
    const t = Transform.getOrNull(e)
    if (!t) continue
    seen.add(a)
    const target = Vector3.create(t.position.x, t.position.y + 1, t.position.z)
    let rp = remotes.get(a)
    if (!rp) {
      const pe = engine.addEntity()
      Transform.create(pe, { position: target, scale: JET_SCALE })
      GltfContainer.create(pe, { src: PLAYER_JET, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
      makeFlame(pe, true)
      rp = { e: pe, avatar: e, render: target, last: target, dir: Vector3.create(0, 0, 1) }
      remotes.set(a, rp)
    }
    const move = Vector3.subtract(target, rp.last)
    if (Vector3.length(move) > 0.05) rp.dir = Vector3.normalize(Vector3.lerp(rp.dir, Vector3.normalize(move), Math.min(1, dt * 5)))
    rp.last = target
    rp.render = Vector3.distance(rp.render, target) > 20 ? target : Vector3.lerp(rp.render, target, Math.min(1, dt * 12))
    const pt = Transform.getMutable(rp.e)
    pt.position = rp.render
    pt.rotation = Quaternion.lookRotation(rp.dir)
  }
  for (const [a, rp] of remotes) {
    if (!seen.has(a)) {
      engine.removeEntityWithChildren(rp.e)
      remotes.delete(a)
    }
  }
}

export function isFlyingLocal() {
  return flying
}

/** Another guard's jet as drawn here (scene coordinates): a gun on its wing (`side` -1 left, 1 right,
 *  0 its centre), or null when it is not up. */
export function remotePlaneMuzzle(address: string, side = 0): Vector3 | null {
  const rp = remotes.get(address)
  if (!rp) return null
  const flat = Vector3.cross(Vector3.Up(), rp.dir)
  const right = Vector3.length(flat) > 0.01 ? Vector3.normalize(flat) : Vector3.Right()
  if (side === 0) return rp.render
  return Vector3.add(rp.render, Vector3.add(Vector3.scale(right, MUZZLE_SIDE * side), Vector3.add(Vector3.scale(rp.dir, MUZZLE_FORWARD), Vector3.create(0, -MUZZLE_DOWN, 0))))
}

void VisibilityComponent
void groundPoint
void boss
void cue
void RED
