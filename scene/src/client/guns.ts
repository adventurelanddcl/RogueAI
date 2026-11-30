// Security guards' pulse rifles. Third person: the rifle is held in both hands by a looping upper-body
// aim emote (authored on the official avatar rig) with the rifle mounted where that pose puts the hands.
// First person: a view-model rifle sits in front of the camera like an FPS. Other players' rifles follow
// their avatars (put away while they hold a power cell out), and their shots and throws arrive from
// the server (`fired`) and are drawn from their rifle, jet or hand. A guard reviving a teammate
// (revive.ts) holds the heal box in both hands instead of the rifle, seen by everyone.
import {
  AvatarMask,
  CameraMode,
  CameraType,
  ColliderLayer,
  Entity,
  GltfContainer,
  Material,
  MeshRenderer,
  PlayerIdentityData,
  Transform,
  Tween,
  TweenSequence,
  EasingFunction,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { stopEmote, triggerSceneEmote } from '~system/RestrictedActions'
import { PLAYER, PlayerState, RaidPhase, isFightPhase, toIsland } from '../shared/config'
import { Shot, ShotEnd } from '../shared/messages'
import { P } from './combat'
import { Pose, amFlying, cameraRay, compose, eul, inRaid, islandRoot, me, phase, playerPos, pose, roster } from './core'
import { hideAlso, remotePlaneMuzzle, remoteRocket } from './flight'
import { sfx } from './audio'
import { MODEL, ShotFrame, fly, impact, sparks, throwArc, throwMs, tracer } from './vfx'
import { hideHandCell } from './world'
import { inCinematic } from './cinematics'
import { U } from './ui-state'

// measured from the rifle_aim emote: right hand (grip) and left hand (support) relative to the avatar root
const RIFLE_LOCAL = pose(Vector3.create(0.12, 1.3, 0.27), eul(-7, -6, 0))
const VIEW_LOCAL = pose(Vector3.create(0.24, -0.26, 0.42), eul(0, -2, 0))
const MUZZLE = Vector3.create(0, 0.1, 0.9)
const AIM_EMOTE = 'assets/animations/rifle_aim_emote.glb'

let rifle: Entity
let view: Entity
// a power cell in hand (F): in front of the camera in first person, in the right hand (where the aim
// pose puts the rifle's grip) in third person
let cellView: Entity
let cellHand: Entity
const CELL_VIEW = Vector3.create(0.24, -0.27, 0.5)
const CELL_SCALE = 0.42
// the heal box, held out while reviving a teammate: in both hands in front of the chest (where the aim
// pose puts them) in third person, in front of the camera in first person. healBox.glb is 0.98 x 0.69
// x 0.28 m, the green cross on both faces (glTF +Z and -Z): scaled down and held upright, facing ahead
const HEAL_MODEL = 'assets/models/healBox.glb'
const HEAL_LOCAL = pose(Vector3.create(0.06, 1.22, 0.4), eul(-8, 0, 0))
const HEAL_SCALE = 0.4
const HEAL_VIEW = Vector3.create(0.05, -0.24, 0.55)
const HEAL_VIEW_SCALE = 0.26
let healView: Entity
let healHand: Entity
let flash: Entity
let flashView: Entity
let flashUntil = 0
let aiming = false
// each shot kicks the rifle back (and its muzzle up) for a moment
let recoilAt = 0
let dropped: Entity | undefined

// The knock-out: a one-shot fall that ends flat on the back, then a
// looping hold of that same pose, so the guard lies on the floor until revived. The fall waits for the
// guard to land: the killing blow's knockback (or any displacement) would cancel an emote started
// mid-air. The hold starts just before the fall ends, while the fall already holds its final pose.
// "Landed" is KO_REST_MS at rest: a few still frames are not enough, as the top of a jump or of a
// knockback arc hangs almost still for a moment, and an emote started up there was cancelled by the
// fall that followed (the guard stood frozen, twitching, instead of lying down). Nor was a quarter of a
// second: after a long drop the avatar plays its landing recovery, and an emote started during it did
// not play (it depended on how far they fell). Moved on again before it is over (sliding, dropping off
// something), the knock-out waits to rest again and replays. And while they lie there the hold is
// played again every KO_REASSERT_MS: still the same pose if it took (so nothing shows), and the guard
// lies down if the fall or the hold did not take.
const KO_FALL = 'assets/animations/knockout_fall_emote.glb'
const KO_DOWN = 'assets/animations/knockout_down_emote.glb'
const KO_HOLD_AT = 1450 // ms into the 1.57 s fall; it is settled on the floor from 1.37 s
const KO_REST_MS = 600 // at rest this long = landed (and past the landing recovery)
const KO_REST_SPEED = 0.1 // m/s: slower than this counts as at rest
const KO_GIVE_UP_MS = 6000 // never at rest by then (pushed along all the while): played anyway
const KO_MOVED = 0.3 // m: moved this far from where it started, the knock-out is played again
const KO_REASSERT_MS = 2000 // the hold is played again this often while they lie there
let koSince = 0
let koLast: Vector3 | null = null
let koLastAt = 0
let koStillMs = 0
let koSpot: Vector3 | null = null
let koHoldAt = 0
let koLying = false
let koAssertAt = 0

/** Downed: the rifle falls out of the guard's hands onto the floor and the knock-out animation plays
 *  once. The rifle lies there until they are back on their feet (gunsSystem picks it up). */
export function dropRifle() {
  // the aim pose is released first, so it is never stopped on top of the knock-out
  aiming = false
  try {
    void stopEmote({})
  } catch {
    // older mobile apps have no stopEmote; the knock-out replaces the aim pose anyway
  }
  koSince = Date.now()
  koLast = null
  koLastAt = 0
  koStillMs = 0
  koSpot = null
  koHoldAt = 0
  const ray = cameraRay()
  const p = playerPos()
  const yaw = ray ? (Math.atan2(ray.dir.x, ray.dir.z) * 180) / Math.PI : 0
  const side = ((yaw + 70) * Math.PI) / 180
  const from = Vector3.create(p.x + Math.sin(side) * 0.7, 1.1, p.z + Math.cos(side) * 0.7)
  const floor = Vector3.create(from.x, 0.08, from.z)
  if (dropped !== undefined) engine.removeEntity(dropped)
  dropped = engine.addEntity()
  Transform.create(dropped, { parent: islandRoot(), position: from, rotation: eul(0, yaw, 0) })
  GltfContainer.create(dropped, { src: MODEL('rifle'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  Tween.create(dropped, { duration: 420, easingFunction: EasingFunction.EF_EASEINQUAD, mode: Tween.Mode.Move({ start: from, end: floor }) })
  // lands, then tips over onto its side
  TweenSequence.create(dropped, {
    sequence: [{ duration: 260, easingFunction: EasingFunction.EF_EASEOUTBOUNCE, mode: Tween.Mode.Rotate({ start: eul(0, yaw, 0), end: eul(0, yaw, 88) }) }]
  })
  sfx('clank', floor, 0.8, 1.25)
}
let lastAimAt = 0
const remote = new Map<string, { e: Entity; avatar: Entity; heal: Entity }>()

function makeFlash(parent: Entity) {
  const f = engine.addEntity()
  Transform.create(f, { parent, position: MUZZLE, scale: Vector3.create(0, 0, 0) })
  MeshRenderer.setSphere(f)
  Material.setPbrMaterial(f, { albedoColor: Color4.create(0.6, 0.95, 1, 1), emissiveColor: Color3.create(0.4, 0.9, 1), emissiveIntensity: 10, castShadows: false })
  return f
}

export function setupGuns() {
  rifle = engine.addEntity()
  Transform.create(rifle, { parent: engine.PlayerEntity, position: RIFLE_LOCAL.p, rotation: RIFLE_LOCAL.r })
  GltfContainer.create(rifle, { src: MODEL('rifle'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  view = engine.addEntity()
  Transform.create(view, { parent: engine.CameraEntity, position: Vector3.create(0, -50, 0), rotation: VIEW_LOCAL.r })
  GltfContainer.create(view, { src: MODEL('rifle'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  flash = makeFlash(rifle)
  flashView = makeFlash(view)
  cellView = engine.addEntity()
  Transform.create(cellView, { parent: engine.CameraEntity, position: Vector3.create(0, -50, 0), scale: Vector3.create(0.3, 0.3, 0.3) })
  GltfContainer.create(cellView, { src: MODEL('power_cell'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  cellHand = engine.addEntity()
  Transform.create(cellHand, { parent: engine.PlayerEntity, position: Vector3.create(0, -50, 0), scale: Vector3.create(CELL_SCALE, CELL_SCALE, CELL_SCALE) })
  GltfContainer.create(cellHand, { src: MODEL('power_cell'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  healView = engine.addEntity()
  Transform.create(healView, { parent: engine.CameraEntity, position: Vector3.create(0, -50, 0), scale: Vector3.create(HEAL_VIEW_SCALE, HEAL_VIEW_SCALE, HEAL_VIEW_SCALE) })
  GltfContainer.create(healView, { src: HEAL_MODEL, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  healHand = engine.addEntity()
  Transform.create(healHand, { parent: engine.PlayerEntity, position: Vector3.create(0, -50, 0), rotation: HEAL_LOCAL.r, scale: Vector3.create(HEAL_SCALE, HEAL_SCALE, HEAL_SCALE) })
  GltfContainer.create(healHand, { src: HEAL_MODEL, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
}

function firstPerson() {
  return CameraMode.getOrNull(engine.CameraEntity)?.mode === CameraType.CT_FIRST_PERSON
}


function playerPose(): Pose {
  const t = Transform.getOrNull(engine.PlayerEntity)
  return t ? pose(toIsland(t.position), t.rotation) : pose(Vector3.create(70, 13, 22))
}

/** World position of the local rifle's muzzle (view model in first person). */
export function localMuzzle(): Vector3 {
  if (firstPerson()) {
    const c = Transform.getOrNull(engine.CameraEntity)
    if (c) return compose(compose(pose(toIsland(c.position), c.rotation), VIEW_LOCAL), pose(MUZZLE)).p
  }
  return compose(compose(playerPose(), RIFLE_LOCAL), pose(MUZZLE)).p
}

/** The frame the local guard's own bolts are drawn in, the one their rifle hangs from: the camera in
 *  first person (the view model), the avatar in third. The scene reads both a frame late, so a bolt
 *  placed in the island seemed to leave from beside the barrel on the run (worst strafing); drawn as a
 *  child of that entity, the renderer puts it on the barrel and it travels along with the guard. */
export function shotFrame(): ShotFrame | undefined {
  const e = firstPerson() ? engine.CameraEntity : engine.PlayerEntity
  const t = Transform.getOrNull(e)
  if (!t) return undefined
  const p = toIsland(t.position)
  return { parent: e, at: Vector3.create(p.x, p.y, p.z), rot: t.rotation }
}

export function muzzleFlash() {
  flashUntil = Date.now() + 60
  recoilAt = Date.now()
}

/** 0..1: the kick of the last shot, snapping in over 35 ms and settling over ~250 ms. */
function recoil() {
  const t = Date.now() - recoilAt
  if (t < 0 || t > 400) return 0
  return t < 35 ? t / 35 : Math.exp(-(t - 35) / 70)
}

let remoteSide = 1

/** Another guard's shot or throw (`fired`, island points: from their gun to where it ended): drawn
 *  from their rifle or jet as this client shows it (they lag a little behind where they fired from),
 *  aimed at the same end, so the bolt leaves the barrel and lands where theirs did. */
export function remoteShot(address: string, kind: Shot, from: Vector3, to: Vector3, end: ShotEnd) {
  if (address === me.address) return
  if (kind === Shot.Rocket) {
    remoteRocket(address, from, to)
    return
  }
  if (kind === Shot.Cell) {
    // from their right hand, where they held it
    const r = remote.get(address)
    const t = r ? Transform.getOrNull(r.avatar) : null
    const start = t ? toIsland(compose(pose(t.position, t.rotation), RIFLE_LOCAL).p) : from
    const hit = end === ShotEnd.Target
    const ms = throwMs(start, to)
    hideHandCell(address, ms)
    fly('power_cell', start, to, ms, { arc: throwArc(start, to, hit), scale: 0.6, linger: 0 })
    return
  }
  let start: Vector3 | null = null
  if (kind === Shot.Gun) {
    remoteSide = -remoteSide
    start = remotePlaneMuzzle(address, remoteSide)
  } else {
    const r = remote.get(address)
    const t = r ? Transform.getOrNull(r.e) : null
    // (not while it is put away, below the island)
    if (t && t.position.y > -10) start = compose(pose(t.position, t.rotation), pose(MUZZLE)).p
  }
  // their rifles and jets follow avatars at the scene root; bolts fly in the island
  const a = start ? toIsland(start) : from
  const color = kind === Shot.Gun ? Color3.create(1, 0.85, 0.4) : kind === Shot.RifleWeak ? Color3.create(0.35, 0.35, 0.5) : Color3.create(0.4, 0.85, 1)
  sfx(kind === Shot.Gun ? 'bullet' : 'cannon', a, kind === Shot.RifleWeak ? 0.25 : 0.4)
  tracer(a, to, color)
  if (end === ShotEnd.Target) sparks(to, 5)
  if (end !== ShotEnd.Air) impact(to, kind === Shot.Gun ? 0.9 : kind === Shot.RifleWeak ? 0.35 : 0.6)
}

/** Rifles only come out once the fight starts (stage 1 onward, as shooting does): not in the lobby, the
 *  countdown, the ride down or the assembly, and they are put away when the raid ends. */
function fightOn() {
  const ph = phase()
  return isFightPhase(ph) && ph !== RaidPhase.Intro
}

export function gunsSystem() {
  // (the view model hangs off the camera: during a cinematic a phone draws it in front of the shot's
  // lens, so it is put away; the third-person rifle on the avatar stays)
  const fp = firstPerson() && !inCinematic()
  const fight = fightOn()
  const armed = fight && inRaid() && !amFlying() && !P.downed && !U.chuting
  const holdingCell = armed && U.cellOut && U.cells > 0
  const healing = armed && U.reviving
  const off = Vector3.create(0, -50, 0)
  const tt = Date.now() / 1000
  // reloading: the rifle dips and tilts while a cell slides up into it (U.cooldowns.reload counts down)
  const rk = U.cooldowns.reload > 0 ? 1 - U.cooldowns.reload / PLAYER.reloadMs : -1
  const dip = rk >= 0 ? Math.sin(Math.PI * rk) : 0
  const kick = recoil()
  // local rifle / view model (kicked back and up by each shot)
  const rifleT = Transform.getMutable(rifle)
  rifleT.position = armed && !holdingCell && !healing && !fp ? Vector3.create(RIFLE_LOCAL.p.x, RIFLE_LOCAL.p.y + 0.01 * kick, RIFLE_LOCAL.p.z - 0.06 * kick) : off
  rifleT.rotation = Quaternion.multiply(RIFLE_LOCAL.r, eul(-7 * kick, 0, 0))
  const vt = Transform.getMutable(view)
  vt.position = armed && !holdingCell && !healing && fp
    ? Vector3.create(VIEW_LOCAL.p.x, VIEW_LOCAL.p.y - 0.1 * dip + 0.012 * kick, VIEW_LOCAL.p.z - 0.04 * dip - 0.07 * kick)
    : off
  vt.rotation = Quaternion.multiply(VIEW_LOCAL.r, eul(28 * dip - 6 * kick, 0, 16 * dip))
  // the cell: held up in first person (or sliding into the rifle mid-reload), in hand in third person
  const cv = Transform.getMutable(cellView)
  if (fp && armed && (holdingCell || rk >= 0)) {
    if (holdingCell) {
      cv.position = Vector3.create(CELL_VIEW.x, CELL_VIEW.y + Math.sin(tt * 2.2) * 0.01, CELL_VIEW.z)
      cv.rotation = eul(-10, tt * 35, 8)
      cv.scale = Vector3.create(0.3, 0.3, 0.3)
    } else {
      const k = Math.min(1, rk / 0.6)
      cv.position = Vector3.create(0.22, -0.62 + 0.3 * k, 0.42)
      cv.rotation = eul(0, 0, 0)
      cv.scale = Vector3.create(0.2, 0.2, 0.2)
    }
  } else cv.position = off
  Transform.getMutable(cellHand).position = holdingCell && !fp ? RIFLE_LOCAL.p : off
  // the heal box while reviving (bobbing a little in first person)
  Transform.getMutable(healHand).position = healing && !fp ? HEAL_LOCAL.p : off
  const hv = Transform.getMutable(healView)
  hv.position = healing && fp ? Vector3.create(HEAL_VIEW.x, HEAL_VIEW.y + Math.sin(tt * 2.4) * 0.008, HEAL_VIEW.z) : off
  hv.rotation = eul(-12, Math.sin(tt * 1.3) * 4, 0)
  const s = Date.now() < flashUntil ? 0.22 : 0
  Transform.getMutable(flash).scale = Vector3.create(s, s, s * 1.6)
  Transform.getMutable(flashView).scale = Vector3.create(s * 0.6, s * 0.6, s)

  // the knock-out, once the guard has landed and come to rest, then lying there until they are back on
  // their feet
  if (!P.downed && (koSince || koHoldAt || koLying)) {
    koSince = 0
    koHoldAt = 0
    koSpot = null
    if (koLying) {
      koLying = false
      try {
        void stopEmote({})
      } catch {
        // older mobile apps: the aim pose below replaces it
      }
    }
  }
  // knocked on again since it started (slid, dropped off something): the emote was cut short by the
  // movement, so it waits for them to come to rest again and plays once more
  if (P.downed && koSpot && Vector3.distance(playerPos(), koSpot) > KO_MOVED) {
    koSince = Date.now()
    koLast = null
    koLastAt = 0
    koStillMs = 0
    koSpot = null
    koHoldAt = 0
  }
  if (koSince) {
    const p = playerPos()
    const now = Date.now()
    const dtMs = koLastAt ? now - koLastAt : 0
    const resting = koLast !== null && dtMs > 0 && Vector3.distance(p, koLast) / (dtMs / 1000) < KO_REST_SPEED
    koStillMs = resting ? koStillMs + dtMs : 0
    koLast = p
    koLastAt = now
    if (koStillMs >= KO_REST_MS || now - koSince > KO_GIVE_UP_MS) {
      koSince = 0
      koSpot = p
      koHoldAt = now + KO_HOLD_AT
      koLying = true
      void triggerSceneEmote({ src: KO_FALL, loop: false })
    }
  }
  if (koHoldAt && Date.now() >= koHoldAt) {
    koHoldAt = 0
    koAssertAt = Date.now() + KO_REASSERT_MS
    void triggerSceneEmote({ src: KO_DOWN, loop: true })
  }
  // lying there: the hold again now and then, in case the fall or the hold did not take
  if (P.downed && koLying && !koSince && !koHoldAt && Date.now() >= koAssertAt) {
    koAssertAt = Date.now() + KO_REASSERT_MS
    void triggerSceneEmote({ src: KO_DOWN, loop: true })
  }

  // back on their feet: the dropped rifle is picked up again
  if (dropped !== undefined && !P.downed) {
    engine.removeEntity(dropped)
    dropped = undefined
  }

  // hold the aim pose while armed (re-asserted now and then in case an emote replaced it)
  if (armed && (!aiming || Date.now() - lastAimAt > 25000)) {
    aiming = true
    lastAimAt = Date.now()
    void triggerSceneEmote({ src: AIM_EMOTE, loop: true, mask: AvatarMask.AM_UPPER_BODY })
  } else if (!armed && aiming) {
    aiming = false
    void stopEmote({})
  }

  // other guards' rifles follow their avatars: only guards in the raid, on their feet, once the fight
  // is on, and put away while they hold a power cell out (it is in their hand instead, world.ts) or
  // the heal box (reviving someone: it is drawn here, where the rifle would be)
  const list = roster()?.list ?? []
  const armedSet = new Set(fight ? list.filter((m) => !m.flying && m.state === PlayerState.Alive).map((m) => m.address) : [])
  const cellSet = new Set(list.filter((m) => m.cellOut).map((m) => m.address))
  const healSet = new Set(list.filter((m) => m.healOut).map((m) => m.address))
  const seen = new Set<string>()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (e === engine.PlayerEntity) continue
    const a = id.address.toLowerCase()
    if (a === me.address || !armedSet.has(a)) continue
    const t = Transform.getOrNull(e)
    if (!t) continue
    seen.add(a)
    let r = remote.get(a)
    if (!r) {
      const re = engine.addEntity()
      Transform.create(re, {})
      GltfContainer.create(re, { src: MODEL('rifle'), visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
      const he = engine.addEntity()
      Transform.create(he, { position: off, scale: Vector3.create(HEAL_SCALE, HEAL_SCALE, HEAL_SCALE) })
      GltfContainer.create(he, { src: HEAL_MODEL, visibleMeshesCollisionMask: ColliderLayer.CL_NONE, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
      r = { e: re, avatar: e, heal: he }
      remote.set(a, r)
    }
    const at = pose(t.position, t.rotation)
    const w = compose(at, RIFLE_LOCAL)
    const theirHeal = healSet.has(a)
    const rt = Transform.getMutable(r.e)
    // (and while they are drawn as a stand-in in the claw, attacks.ts: their own avatar is hidden)
    rt.position = cellSet.has(a) || theirHeal || hideAlso.has(a) ? off : w.p
    rt.rotation = w.r
    const h = compose(at, HEAL_LOCAL)
    const ht = Transform.getMutable(r.heal)
    ht.position = theirHeal ? h.p : off
    ht.rotation = h.r
  }
  for (const [a, r] of remote) {
    if (!seen.has(a)) {
      engine.removeEntity(r.e)
      engine.removeEntity(r.heal)
      remote.delete(a)
    }
  }
}

void Quaternion
