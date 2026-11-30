// Boss attacks on the client: ground telegraphs, projectiles, force fields, homing missiles, the laser
// and the bombing runs. The server decides what happens and when; each client judges whether its own
// player (or plane) got hit.
import {
  AvatarBase,
  AvatarEquippedData,
  AvatarShape,
  Entity,
  KnockbackFalloff,
  Material,
  MaterialTransparencyMode,
  MeshRenderer,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  Physics,
  PlayerIdentityData,
  Transform,
  Tween,
  EasingFunction,
  VisibilityComponent,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector2, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { BOSS, BossAction, BossForm, DMG, FLIGHT, GRAB, HALL, LASER, LIGHTNING, MAGNET_TRACK, PILES, RaidPhase, SLAM, beamYawOffset, grabYaw, isFightPhase, toIsland } from '../shared/config'
import { RING_MAX, RING_SPEED, STOMP, angleDiff, bossPosAt, clamp, lerpAngle, rayToHallEdge, yawTo } from '../shared/math'
import { beamEmitterLocal, overrideBossYaw, setGrabAim, bossAssembled, bossForm, clawWorld, coreWorld, exhaustWorld, headWorld, magnetFaceWorld, shoulderWorld } from './boss'
import { P, canBeHit, freezeFor, takeDamage } from './combat'
import { hideAlso, refreshHides, showAlso } from './flight'
import { CARRY, Clip, beamHum, bossRoar, sfx as playSfx } from './audio'
import { amFlying, boss, flatDist, hazards, islandRoot, me, phase, piles, playerPos, scenePos, serverNow } from './core'
import { BLUE, OBJ, RED, callout as showCallout } from './ui-state'
import { room } from '../shared/messages'
import { Decal, IMG, decalOffset, dust, explosion, fly, freeDecal, placeDecal, rnd, sparks, blueSparks, takeDecal } from './vfx'

/** The boss's attack sounds: louder, and carried further than other sounds (audio.ts). */
// the boss's attacks, loud: twice their own volume (up to the engine's cap of 1) and carried CARRY.attack
// times closer to the listener
const sfx = (clip: Clip, pos: Vector3, volume = 1, pitch = 1) => playSfx(clip, pos, volume * 2, pitch, CARRY.attack)

/** The boss's attack alerts stay up a good while in the Objective panel (their times were set for a
 *  flash across the middle of the screen, too quick to read there): at least ATTACK_ALERT_MS, or twice
 *  their own time. A newer alert still replaces one at once. */
const ATTACK_ALERT_MS = 4000
const callout = (text: string, ms: number, color?: Parameters<typeof showCallout>[2], big?: boolean) =>
  showCallout(text, Math.max(ATTACK_ALERT_MS, ms * 2), color, big)

const ORANGE = Color3.create(1, 0.38, 0.06)
const MAGNET_BLUE = Color3.create(0.25, 0.7, 1)

const toLocalMs = (serverMs: number) => serverMs - (serverNow() - Date.now())

type Handler = { update: (ta: number, dt: number) => void; cleanup: () => void }
let currentId = -1
let current: Handler | null = null

let pullEntity: Entity
// the claw grab's hold on a caught guard (a force pulling them after the claw)
let grabEntity: Entity
let pushEntity: Entity
let beam: Entity
let beamCone: Entity
let laser: Entity
let field: Entity
let pullOn = false

function beamMat(e: Entity, c: Color3, alpha: number) {
  Material.setPbrMaterial(e, {
    texture: Material.Texture.Common({ src: IMG('electric'), wrapMode: 0 }),
    emissiveTexture: Material.Texture.Common({ src: IMG('electric'), wrapMode: 0 }),
    albedoColor: Color4.create(c.r, c.g, c.b, alpha),
    emissiveColor: c,
    emissiveIntensity: 5,
    transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
    castShadows: false
  })
}

export function createAttacks() {
  pullEntity = engine.addEntity()
  grabEntity = engine.addEntity()
  pushEntity = engine.addEntity()
  // the tractor beam: a glowing tube, plus three crossed planes along its axis so it still shows
  // when the camera is inside it (the tube's inner faces are not drawn)
  beam = engine.addEntity()
  Transform.create(beam, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
  MeshRenderer.setCylinder(beam, 1, 1)
  beamMat(beam, MAGNET_BLUE, 0.9)
  Tween.setTextureMoveContinuous(beam, Vector2.create(0, 1), 2.2)
  VisibilityComponent.create(beam, { visible: false, propagateToChildren: true })
  // the tractor beam's cone: as wide as the emitter's face where it leaves the dish, spreading toward
  // the far wall; crossed planes inside it keep it visible to a guard caught in it
  beamCone = engine.addEntity()
  Transform.create(beamCone, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
  MeshRenderer.setCylinder(beamCone, CONE_R0, CONE_R1)
  beamMat(beamCone, MAGNET_BLUE, 0.55)
  Tween.setTextureMoveContinuous(beamCone, Vector2.create(0, -1), 1.6)
  VisibilityComponent.create(beamCone, { visible: false, propagateToChildren: true })
  for (let i = 0; i < 3; i++) {
    const blade = engine.addEntity()
    Transform.create(blade, { parent: beamCone, rotation: Quaternion.fromEulerDegrees(0, i * 60, 0), scale: Vector3.create(CONE_R0 * 1.6, 1, 1) })
    MeshRenderer.setPlane(blade)
    beamMat(blade, MAGNET_BLUE, 0.35)
    Tween.setTextureMoveContinuous(blade, Vector2.create(0, -1), 1.6)
  }
  for (let i = 0; i < 3; i++) {
    const blade = engine.addEntity()
    Transform.create(blade, { parent: beam, rotation: Quaternion.fromEulerDegrees(0, i * 60, 0), scale: Vector3.create(0.7, 1, 1) })
    MeshRenderer.setPlane(blade)
    beamMat(blade, MAGNET_BLUE, 0.75)
    Tween.setTextureMoveContinuous(blade, Vector2.create(0, 1), 2.2)
  }

  laser = engine.addEntity()
  Transform.create(laser, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
  MeshRenderer.setCylinder(laser, 1, 1)
  beamMat(laser, Color3.create(1, 0.15, 0.1), 0.95)
  Tween.setTextureMoveContinuous(laser, Vector2.create(0, 1), 4)
  VisibilityComponent.create(laser, { visible: false })

  field = engine.addEntity()
  Transform.create(field, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
  ParticleSystem.create(field, {
    active: false,
    rate: 90,
    maxParticles: 140,
    lifetime: 1.2,
    gravity: 0,
    initialSize: { start: 0.15, end: 0.4 },
    sizeOverTime: { start: 1, end: 0.2 },
    initialVelocitySpeed: { start: -3.5, end: -2 },
    initialColor: { start: Color4.create(0.4, 0.85, 1, 1), end: Color4.create(0.7, 0.95, 1, 1) },
    colorOverTime: { start: Color4.create(0.4, 0.85, 1, 1), end: Color4.create(0.1, 0.4, 1, 0) },
    texture: { src: IMG('p_spark') },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    shape: ParticleSystem.Shape.Sphere({ radius: 2.2 }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_LOCAL
  })
}

// ------------------------------------------------------------- helpers
function circle(x: number, z: number, r: number, color = ORANGE, y = 0.08) {
  const ring = takeDecal('tele_ring', color, 2.6)
  placeDecal(ring, x, y, z, 0, r * 2, r * 2)
  Tween.setRotateContinuous(ring.root, Quaternion.fromEulerDegrees(0, 1, 0), 40)
  const fill = takeDecal('tele_fill', color, 1.6, 0.85)
  placeDecal(fill, x, y - 0.01, z, 0, 0.01, 0.01)
  return { ring, fill, r, x, z, y }
}

function setFill(c: { fill: Decal; r: number; x: number; z: number; y: number }, k: number) {
  const s = Math.max(0.01, Math.min(1, k)) * c.r * 2
  placeDecal(c.fill, c.x, c.y - 0.01, c.z, 0, s, s)
}

function freeCircle(c: { ring: Decal; fill: Decal } | null) {
  if (!c) return
  freeDecal(c.ring)
  freeDecal(c.fill)
}

function myDist(x: number, z: number) {
  return flatDist(playerPos(), x, z)
}

function groundHittable() {
  return canBeHit() && !amFlying()
}

// The tractor beam drags its guard toward the crush zone from anywhere in the hall.
function setPull(on: boolean, x = 0, z = 0) {
  if (on) {
    Physics.applyRepulsionForceToPlayer(pullEntity, scenePos(x, 1, z), -14, 90, KnockbackFalloff.LINEAR)
    pullOn = true
  } else if (pullOn) {
    Physics.removeForceFromPlayer(pullEntity)
    pullOn = false
  }
}

function stretch(e: Entity, from: Vector3, to: Vector3, width: number) {
  const mid = Vector3.lerp(from, to, 0.5)
  const d = Vector3.subtract(to, from)
  const len = Math.max(0.01, Vector3.length(d))
  const t = Transform.getMutable(e)
  t.position = mid
  t.rotation = Quaternion.fromToRotation(Vector3.Up(), Vector3.normalize(d))
  t.scale = Vector3.create(width, len, width)
  VisibilityComponent.getMutable(e).visible = true
}

function hide(e: Entity) {
  VisibilityComponent.getMutable(e).visible = false
  Transform.getMutable(e).position = Vector3.create(0, -50, 0)
}

/** Where a player's body is right now (local or remote), by address. */
function playerPoint(address: string): Vector3 | null {
  if (address === me.address) return Vector3.add(playerPos(), Vector3.create(0, 1.0, 0))
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address.toLowerCase() === address) {
      const t = Transform.getOrNull(e)
      if (t) return Vector3.add(toIsland(t.position), Vector3.create(0, 1.0, 0))
    }
  }
  return null
}

// ------------------------------------------------------------- missiles
type Missile = {
  e: Entity
  flame: Entity
  pos: Vector3
  vel: Vector3
  target: string
  point: Vector3 | null
  born: number
  mine: boolean
  dead: boolean
  speed: number
}
const missiles: Missile[] = []
const missilePool: { e: Entity; flame: Entity }[] = []

function spawnMissile(from: Vector3, dir: Vector3, target: string, point: Vector3 | null, speed = 26) {
  sfx('missile', from, 0.9)
  let m = missilePool.pop()
  if (!m) {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: from, scale: Vector3.create(0.28, 0.28, 1.1) })
    MeshRenderer.setBox(e)
    Material.setPbrMaterial(e, { albedoColor: Color4.create(0.9, 0.92, 0.95, 1), metallic: 0.6, roughness: 0.3, emissiveColor: Color3.create(1, 0.2, 0.1), emissiveIntensity: 0.6 })
    const flame = engine.addEntity()
    Transform.create(flame, { parent: e, position: Vector3.create(0, 0, -0.8), scale: Vector3.create(0.8, 0.8, 0.9) })
    MeshRenderer.setSphere(flame)
    Material.setPbrMaterial(flame, { albedoColor: Color4.create(1, 0.6, 0.2, 1), emissiveColor: Color3.create(1, 0.55, 0.15), emissiveIntensity: 8, castShadows: false })
    m = { e, flame }
  }
  Transform.getMutable(m.e).position = from
  VisibilityComponent.createOrReplace(m.e, { visible: true, propagateToChildren: true })
  missiles.push({
    e: m.e,
    flame: m.flame,
    pos: from,
    vel: Vector3.scale(Vector3.normalize(dir), speed * 0.6),
    target,
    point,
    born: Date.now(),
    mine: target === me.address,
    dead: false,
    speed
  })
}

function missilesSystem(dt: number) {
  const now = Date.now()
  for (const m of missiles) {
    if (m.dead) continue
    const age = (now - m.born) / 1000
    const goal = m.point ?? playerPoint(m.target)
    let dir = Vector3.normalize(m.vel)
    if (goal && age > 0.25) {
      const want = Vector3.normalize(Vector3.subtract(goal, m.pos))
      const turn = Math.min(1, dt * (m.point ? 4 : 2.2))
      dir = Vector3.normalize(Vector3.lerp(dir, want, turn))
    }
    const sp = Math.min(m.speed, Vector3.length(m.vel) + dt * 25)
    m.vel = Vector3.scale(dir, sp)
    m.pos = Vector3.add(m.pos, Vector3.scale(m.vel, dt))
    const t = Transform.getMutable(m.e)
    t.position = m.pos
    t.rotation = Quaternion.lookRotation(dir)
    const reached = goal ? Vector3.distance(goal, m.pos) < (m.point ? 1.2 : 2.6) : false
    if (reached && m.mine && canBeHit()) takeDamage(DMG.missile, { from: m.pos, knock: 10, up: 3 })
    if (reached || age > (m.point ? 4 : 4.8) || m.pos.y < 0.2) {
      m.dead = true
      explosion(m.pos, m.point ? 1.4 : 0.9)
      VisibilityComponent.createOrReplace(m.e, { visible: false, propagateToChildren: true })
      Transform.getMutable(m.e).position = Vector3.create(0, -60, 0)
      missilePool.push({ e: m.e, flame: m.flame })
    }
  }
  for (let i = missiles.length - 1; i >= 0; i--) if (missiles[i].dead) missiles.splice(i, 1)
}

// ------------------------------------------------------------- handlers
// The two-handed slam: both hands come down together on either side of the marked spot (boss.ts); the
// floor bursts under each of them and anyone in the circle is thrown. The blow also sends a single
// shockwave ring rolling out over the floor from the spot, as a stomp does (jump it).
function slam(b: BossLike): Handler {
  const c = circle(b.ax, b.az, SLAM.radius)
  let hit = false
  callout('DOUBLE SLAM - MOVE, THEN JUMP ITS SHOCKWAVE!', 1400, RED, false)
  sfx('servo', clawWorld(), 0.8, 0.9)
  sfx('servo', magnetFaceWorld(), 0.7, 0.8)
  return {
    update(ta) {
      if (!hit) setFill(c, ta / SLAM.strikeMs)
      if (!hit && ta >= SLAM.strikeMs) {
        hit = true
        for (const hand of [clawWorld(), magnetFaceWorld()]) {
          const at = Vector3.create(hand.x, 0.5, hand.z)
          sfx('impact', at, 1, 0.8)
          dust(at, 1.4)
          sparks(Vector3.create(hand.x, 0.7, hand.z), 20)
        }
        dust(Vector3.create(b.ax, 0.4, b.az), 1.1)
        const struck = groundHittable() && myDist(b.ax, b.az) <= SLAM.radius + 0.3
        if (struck) takeDamage(DMG.slam, { from: Vector3.create(b.ax, 0, b.az), knock: 18, up: 7 })
        freeCircle(c)
        sfx('explosion', Vector3.create(b.ax, 1, b.az), 0.9, 0.6)
        // (a guard the blow itself threw is not hit by its wave as well)
        shockwave({ x: b.ax, z: b.az }, struck)
      }
    },
    cleanup() {
      freeCircle(c)
    }
  }
}

// The tractor beam: the boss braces low and points its emitter dead ahead (boss.ts), and a straight
// cone of energy leaves the dish at the dish's own width and spreads toward the far wall of the hall,
// level with the floor, in the direction it turned (ayaw). A tapered blue lane marks it while it
// charges. Anyone in the lane is burned and reeled in toward the dish, where the crush zone hurts
// more; it is too low to jump, so step out of the lane.
const CONE_R0 = 1.16 // the emitter's glowing face
const CONE_R1 = 2.6
// the lane's half-width at the dish and at the far wall: where the cone is chest-high, plus a body
// width. tele_taper.png is drawn with the same ratio (LANE_HW0 / LANE_HW1)
const LANE_HW0 = 1.2
const LANE_HW1 = 2.7
// a guard's height, feet to head
const BODY_H = 1.8

/** Where a guard stands now (island): the local guard, or another one's avatar. */
function guardPos(address: string): Vector3 | null {
  if (!address) return null
  if (address === me.address) return playerPos()
  const a = address.toLowerCase()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address.toLowerCase() !== a) continue
    const t = Transform.getOrNull(e)
    if (!t) return null
    const p = toIsland(t.position)
    return Vector3.create(p.x, p.y, p.z)
  }
  return null
}

function magnet(b: BossLike): Handler {
  // the beam points the way the boss faces. While it fires the boss turns after its guard (atarget): here,
  // every frame, toward where they are now (aimed from the emitter, beamYawOffset), easing in and out
  // and no faster than MAGNET_TRACK m/s across at their distance; the server tracks the same way, so
  // the two stay close, and the boss settles back onto the synced facing once the beam is off. The lane,
  // the crush zone and the pull are worked out afresh every frame from that facing.
  const loc = beamEmitterLocal(b.form as BossForm)
  let track: number | null = null
  let yaw = 0
  let fx = 0
  let fz = 1
  let ex = 0
  let ez = 0
  let len = 4
  const crush = { x: 0, z: 0 }
  const aim = (dt = 0) => {
    const bb = boss() ?? b
    const at = bossPosAt(bb, serverNow())
    const ta = serverNow() - b.actionStart
    if (track === null || ta < 900) track = at.yaw
    else if (ta < 4400) {
      const tp = guardPos(b.atarget)
      if (tp && dt > 0) {
        const d = Math.max(4, Math.hypot(tp.x - at.x, tp.z - at.z))
        const want = yawTo(at.x, at.z, tp.x, tp.z) + beamYawOffset(d)
        const maxRate = (MAGNET_TRACK / d) * (180 / Math.PI)
        // proportional to how far off it is (smooth to start and to settle), capped
        const rate = clamp(angleDiff(track, want) * 6, -maxRate, maxRate)
        track += rate * Math.min(dt, 0.1)
      }
    } else track = lerpAngle(track, at.yaw, Math.min(1, dt * 6))
    yaw = track
    overrideBossYaw(yaw)
    const ry = (yaw * Math.PI) / 180
    fx = Math.sin(ry)
    fz = Math.cos(ry)
    // the emitter's face in the brace, from the boss's own frame into the hall
    ex = at.x + Math.cos(ry) * loc.x + fx * loc.z
    ez = at.z - Math.sin(ry) * loc.x + fz * loc.z
    len = Math.max(4, rayToHallEdge(ex, ez, yaw, 0.6).len)
    crush.x = ex + fx * 2.4
    crush.z = ez + fz * 2.4
  }
  aim()
  const mid = () => Vector3.create(ex + (fx * len) / 2, loc.y, ez + (fz * len) / 2)
  const zone = circle(crush.x, crush.z, 2.6, MAGNET_BLUE)
  const lane = takeDecal('tele_taper', MAGNET_BLUE, 2.2, 0.8)
  placeDecal(lane, ex, 0.09, ez, yaw, LANE_HW1 * 2, len)
  decalOffset(lane, 0.5)
  let pullAt = { x: 0, z: 0 }
  sfx('servo', magnetFaceWorld(), 0.7, 1.1)
  let calloutDone = false
  let beamTick = 0
  let zoneTick = 0
  let active = false
  // its electric sound, as the lightning attack's: a buzz as it fires, then a crackle and now and then
  // a zap along it for as long as it is on (over the beam's own hum)
  let crackleAt = 0
  let zapAt = 0
  let freed = false
  // decals go back to a shared pool: free them exactly once
  const drop = () => {
    if (freed) return
    freed = true
    freeCircle(zone)
    freeDecal(lane)
  }
  const off = () => {
    setPull(false)
    hide(beam)
    hide(beamCone)
    beamHum(null)
    ParticleSystem.getMutable(field).active = false
  }
  return {
    update(ta, dt) {
      aim(dt)
      if (!freed) {
        zone.x = crush.x
        zone.z = crush.z
        placeDecal(zone.ring, crush.x, zone.y, crush.z, 0, zone.r * 2, zone.r * 2)
        placeDecal(lane, ex, 0.09, ez, yaw, LANE_HW1 * 2, len)
      }
      setFill(zone, Math.min(1, ta / 900))
      const on = ta >= 900 && ta < 4400
      if (on) {
        if (!calloutDone) {
          calloutDone = true
          callout('TRACTOR BEAM! GET OUT OF ITS LANE', 2200, BLUE)
        }
        // straight out of the dish along its facing: the cone, and a white-hot core down its axis
        const face = magnetFaceWorld()
        const end = Vector3.create(face.x + fx * len, face.y, face.z + fz * len)
        stretch(beamCone, face, end, 1 + Math.sin(Date.now() / 60) * 0.04)
        stretch(beam, face, end, 0.3 + Math.sin(Date.now() / 45) * 0.06)
        if (!active) {
          active = true
          sfx('neon', face, 1, 0.7)
          sfx('buzz', face, 0.9, 0.8)
          ParticleSystem.getMutable(field).active = true
        }
        beamHum(mid(), 1)
        const nowMs = Date.now()
        if (nowMs > crackleAt) {
          crackleAt = nowMs + 160 + Math.random() * 120
          const k = 0.15 + Math.random() * 0.7
          sfx('sparks', Vector3.create(face.x + fx * len * k, face.y, face.z + fz * len * k), 0.6, 0.85 + Math.random() * 0.3)
        }
        if (nowMs > zapAt) {
          zapAt = nowMs + 600 + Math.random() * 500
          sfx('zap', mid(), 0.55, 0.8 + Math.random() * 0.25)
        }
        Transform.getMutable(field).position = face
        const p = playerPos()
        const rx = p.x - ex
        const rz = p.z - ez
        const along = rx * fx + rz * fz
        const lat = Math.abs(rx * fz - rz * fx)
        const hw = LANE_HW0 + (LANE_HW1 - LANE_HW0) * clamp(along / len, 0, 1)
        // and in its height: the cone is as wide as the dish at the dish, wider further out, round
        // its axis at the dish's height. A jump off the floor stays in it; one high over it (off a
        // grav lift) clears it. Body: from the feet (p.y) up BODY_H
        const r = CONE_R0 + (CONE_R1 - CONE_R0) * clamp(along / len, 0, 1)
        const above = Math.max(0, p.y - face.y, face.y - (p.y + BODY_H))
        const caught = groundHittable() && along > -1 && along < len + 0.5 && lat <= hw && above <= r
        if (caught) {
          // reeled toward the crush zone, which swings round with the beam
          if (!pullOn || Math.hypot(pullAt.x - crush.x, pullAt.z - crush.z) > 0.6) {
            pullAt = { x: crush.x, z: crush.z }
            setPull(true, crush.x, crush.z)
          }
          if (Date.now() >= beamTick) {
            beamTick = Date.now() + 500
            takeDamage(DMG.magnetBeam, { tick: true })
          }
        } else setPull(false)
        // reeled all the way in to the dish: crushed
        if (groundHittable() && Date.now() >= zoneTick && myDist(crush.x, crush.z) <= 2.8 && p.y < face.y + CONE_R0 + 0.5) {
          zoneTick = Date.now() + 500
          takeDamage(DMG.magnetCore / 2, { tick: true })
        }
      } else if (active) {
        active = false
        off()
        drop()
      }
    },
    cleanup() {
      off()
      drop()
      overrideBossYaw(null)
    }
  }
}

// The claw grab: a red ring fills under the guard it strikes at while the crane arm winds up. When the
// claw lands (GRAB.strikeMs) that guard, if still inside the ring, is caught (judged on their own
// client): held in the claw by a force pulling them after it while it hoists them high, held up there,
// then smashed back down into the floor (GRAB.slamAt), hurt as they hit it. Everyone sees the strike
// and the smash; anyone else standing where it comes down is caught by the blast.
//
// A guard caught in the claw is lifted by their own client, so everyone else would see their avatar
// as the network delivers it: late, and smoothed out of the claw's swing (and, on a phone, not lifted
// off the floor at all). So every other client hides that guard's avatar and draws a stand-in of them
// instead - an AvatarShape in their own look - that rides the claw exactly as this client animates it
// and is smashed down with it. It starts once the caught guard's own client, which decides the catch,
// has said so (`grabbed`, passed on as Fx.Grabbed): on a phone that word can take a second or more to
// arrive, so there it starts late. (Starting it at once from where the guard stood on this screen, and
// dropping it unless confirmed within 0.9 s, was tried: on a phone the word came later than that, so
// the stand-in was always dropped before it, and nobody was seen lifted at all.) After the slam it
// stays on the floor until the real avatar has come down there on this screen too: shown any sooner,
// it would still be up in the air, arriving late, and fall a second time.
//
// On a phone the caught guard is also popped off the floor as the claw starts to rise: a force on a
// guard standing on the floor does not lift them there (a jet takes off the same way), and from there
// the force carries them.
const GRAB_HANG = 1.2 // the held guard's feet hang this far below the claw
const GRAB_POP = 10 // the phone guard's push off the floor as the lift starts

/** A guard's avatar as this client has it (island coordinates and heading), or null. */
function avatarOf(address: string) {
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address.toLowerCase() !== address) continue
    const t = Transform.getOrNull(e)
    if (t) return { at: toIsland(t.position), yaw: Quaternion.toEulerAngles(t.rotation).y }
  }
  return null
}

/** Whether a guard's real avatar is down on the floor on this screen (or gone). */
function avatarDown(address: string) {
  const them = avatarOf(address)
  return !them || them.at.y < 0.6
}

/** Stand-ins whose grab is over (the boss has moved on) still waiting on the floor for the real
 *  avatar to come down there on this screen (lingerSystem). */
const lingering: { standIn: ReturnType<typeof grabStandIn>; address: string; landedFor: number; until: number }[] = []

function lingerSystem(dt: number) {
  for (let i = lingering.length - 1; i >= 0; i--) {
    const l = lingering[i]
    l.landedFor = avatarDown(l.address) ? l.landedFor + dt : 0
    if (l.landedFor >= 0.15 || Date.now() > l.until) {
      l.standIn.remove()
      lingering.splice(i, 1)
    }
  }
}

/** Guards caught in the claw, as the server passes on (Fx.Grabbed): boss action id -> address. */
const caughtIn = new Map<number, string>()

/** Fx.Grabbed: `address` was caught by the claw in boss action `actionId` (client.ts). */
export function grabbedFx(address: string, actionId: number) {
  caughtIn.set(actionId, address)
  if (caughtIn.size > 6) caughtIn.delete(caughtIn.keys().next().value as number)
}

/** A stand-in for another guard caught in the claw: an AvatarShape in their look. Moved by a short
 *  Tween each frame: an AvatarShape whose Transform is simply set walks there at its own pace, so it
 *  trails behind, while a Tween puts it exactly where the claw is. */
function grabStandIn(address: string, at: Vector3, yaw: number) {
  let base: ReturnType<typeof AvatarBase.getOrNull> = null
  let gear: ReturnType<typeof AvatarEquippedData.getOrNull> = null
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (id.address.toLowerCase() !== address) continue
    base = AvatarBase.getOrNull(e)
    gear = AvatarEquippedData.getOrNull(e)
  }
  const shape = engine.addEntity()
  Transform.create(shape, { parent: islandRoot(), position: at, rotation: Quaternion.fromEulerDegrees(0, yaw, 0) })
  AvatarShape.create(shape, {
    id: `grabbed-${address}`,
    // no name tag: an AvatarShape's name colour is the engine's own pick from the name and cannot be
    // set, so it never matched the guard's real one (theirs is hidden with their avatar meanwhile)
    name: '',
    bodyShape: base?.bodyShapeUrn,
    skinColor: base?.skinColor,
    hairColor: base?.hairColor,
    eyeColor: base?.eyesColor,
    wearables: [...(gear?.wearableUrns ?? [])],
    emotes: []
  })
  hideAlso.add(address)
  // (the stand-in itself must not fall under the hide area on a phone)
  showAlso.add(`grabbed-${address}`)
  refreshHides()
  let last = at
  return {
    /** where it hangs now (island coordinates) */
    at: () => last,
    moveTo(p: Vector3, dt: number) {
      Tween.createOrReplace(shape, {
        mode: Tween.Mode.Move({ start: last, end: p }),
        duration: Math.max(1, Math.round(dt * 1000)),
        easingFunction: EasingFunction.EF_LINEAR
      })
      last = p
    },
    remove() {
      engine.removeEntity(shape)
      hideAlso.delete(address)
      showAlso.delete(`grabbed-${address}`)
      refreshHides()
    }
  }
}

function grab(b: BossLike): Handler {
  const c = circle(b.ax, b.az, GRAB.radius, Color3.create(1, 0.15, 0.1))
  const mine = b.atarget === me.address
  // where it strikes: it starts where the guard stood, follows them while the arm winds up (their own
  // client tracks where they really are, the others where they see them), and stays put from the chop
  const spot = { x: b.ax, z: b.az }
  let yaw: number | null = null
  let ringFreed = false
  let struck = false
  let smashed = false
  let held = false
  let popped = false
  let fallingSince = 0
  let prev: Vector3 | null = null
  // someone else caught: their stand-in, when it started, and how long their real avatar has been down
  // on the floor after the slam (on this screen)
  let standIn: ReturnType<typeof grabStandIn> | null = null
  let standInDone = false
  let landedFor = 0
  callout(mine ? 'THE CLAW IS COMING FOR YOU - MOVE!' : 'CLAW GRAB!', 1400, RED, false)
  sfx('servo', clawWorld(), 0.8, 0.8)
  const dropRing = () => {
    if (ringFreed) return
    ringFreed = true
    freeCircle(c)
  }
  const letGo = () => {
    if (!held) return
    held = false
    Physics.removeForceFromPlayer(grabEntity)
    freezeFor('grab', false)
  }
  const dropStandIn = () => {
    standInDone = true
    if (!standIn) return
    standIn.remove()
    standIn = null
  }
  const hangAt = () => {
    const claw = clawWorld()
    return Vector3.create(claw.x, Math.max(0, claw.y - GRAB_HANG), claw.z)
  }
  const theirAvatar = () => avatarOf(b.atarget)
  const confirmed = () => caughtIn.get(b.actionId) === b.atarget
  /** the spot after its guard, and the boss turned after it, so the arm comes down on them */
  const track = (ta: number, dt: number) => {
    if (ta < GRAB.trackMs) {
      const at = mine ? playerPos() : theirAvatar()?.at
      if (at) {
        const dx = at.x - spot.x
        const dz = at.z - spot.z
        const d = Math.hypot(dx, dz)
        const step = GRAB.trackSpeed * Math.min(dt, 0.1)
        if (d <= step) {
          spot.x = at.x
          spot.z = at.z
        } else {
          spot.x += (dx / d) * step
          spot.z += (dz / d) * step
        }
        if (!ringFreed) {
          // the ring goes with it (its position only: a tween keeps it spinning)
          c.x = spot.x
          c.z = spot.z
          Transform.getMutable(c.ring.root).position = Vector3.create(spot.x, c.y, spot.z)
        }
      }
    }
    setGrabAim(spot)
    const cur = bossPosAt(b, serverNow())
    const want = grabYaw(cur.x, cur.z, spot.x, spot.z)
    if (yaw === null) yaw = cur.yaw
    // proportional to how far off it is (smooth to start and to settle), capped
    yaw += clamp(angleDiff(yaw, want) * 8, -GRAB.turnRate, GRAB.turnRate) * Math.min(dt, 0.1)
    overrideBossYaw(yaw)
  }
  return {
    update(ta, dt) {
      track(ta, dt)
      if (!struck) setFill(c, ta / GRAB.strikeMs)
      if (!struck && ta >= GRAB.strikeMs) {
        struck = true
        dropRing()
        sfx('impact', Vector3.create(spot.x, 0.6, spot.z), 1, 0.8)
        dust(Vector3.create(spot.x, 0.5, spot.z), 1.2)
        if (mine && groundHittable() && myDist(spot.x, spot.z) <= GRAB.radius) {
          held = true
          freezeFor('grab', true)
          callout('GRABBED!', 1600, RED)
          sfx('clank', clawWorld(), 1, 0.7)
          // the others draw this guard in the claw from here on
          room.send('grabbed', { action: b.actionId })
        }
      }
      // someone else caught (their own client has said so): their stand-in in the claw until the slam
      if (!mine && struck && !standIn && !standInDone && ta < GRAB.slamAt && confirmed()) {
        const them = theirAvatar()
        standIn = grabStandIn(b.atarget, hangAt(), them ? them.yaw : 0)
      }
      // it hangs from the claw and is smashed down with it, then stays on the floor until their real
      // avatar is down there too (on this screen) and takes over
      if (standIn) {
        if (ta < GRAB.slamAt) standIn.moveTo(hangAt(), dt)
        else {
          const at = standIn.at()
          if (at.y > 0) standIn.moveTo(Vector3.create(at.x, Math.max(0, at.y - 40 * dt), at.z), dt)
          landedFor = avatarDown(b.atarget) ? landedFor + dt : 0
          if (at.y <= 0 && (landedFor >= 0.15 || ta > GRAB.slamAt + 2500)) dropStandIn()
        }
      }
      if (held) {
        if (ta >= GRAB.slamAt || P.downed || !inFightPhase()) {
          // smashed down: let go with a hard shove at the floor
          letGo()
          Physics.applyImpulseToPlayer(Vector3.create(0, -1, 0), 30)
          fallingSince = Date.now()
        } else {
          // on a phone the force alone does not lift a guard off the floor: popped off it as the lift starts
          if (!popped && isMobile() && ta >= GRAB.liftStart) {
            popped = true
            Physics.applyImpulseToPlayer(Vector3.create(0, 1, 0), GRAB_POP)
          }
          // hanging from the claw: a force pulls them after it (and holds them up against gravity)
          const pos = playerPos()
          const v = prev && dt > 0 ? Vector3.scale(Vector3.subtract(pos, prev), 1 / dt) : Vector3.Zero()
          prev = Vector3.clone(pos)
          const target = Vector3.subtract(clawWorld(), Vector3.create(0, GRAB_HANG, 0))
          const f = Vector3.add(Vector3.add(Vector3.scale(Vector3.subtract(target, pos), 22), Vector3.scale(v, -6)), Vector3.create(0, FLIGHT.gravityComp, 0))
          const mag = Vector3.length(f)
          Physics.applyForceToPlayer(grabEntity, mag > 120 ? Vector3.scale(f, 120 / mag) : f)
        }
      }
      if (!smashed && ta >= GRAB.slamAt) {
        smashed = true
        const at = Vector3.create(spot.x, 0.5, spot.z)
        explosion(at, 1.3)
        dust(at, 2)
        sparks(Vector3.create(spot.x, 0.8, spot.z), 28)
        sfx('impact', at, 1, 0.6)
        // anyone else standing where it comes down
        if (!fallingSince && groundHittable() && myDist(spot.x, spot.z) <= 3) takeDamage(DMG.slam, { from: Vector3.create(spot.x, 0, spot.z), knock: 14, up: 5 })
      }
      // the caught guard hits the floor
      if (fallingSince && (playerPos().y < 0.8 || Date.now() - fallingSince > 700)) {
        fallingSince = 0
        const pp = playerPos()
        dust(Vector3.create(pp.x, 0.4, pp.z), 1.4)
        if (canBeHit()) takeDamage(DMG.grab, { from: Vector3.create(spot.x, 0, spot.z), knock: 6, up: 3 })
      }
    },
    cleanup() {
      dropRing()
      letGo()
      overrideBossYaw(null)
      setGrabAim(null)
      // the boss has moved on, but the real avatar is not down yet on this screen: the stand-in waits
      if (standIn && smashed) {
        lingering.push({ standIn, address: b.atarget, landedFor, until: Date.now() + 2500 })
        standIn = null
      }
      dropStandIn()
    }
  }
}

function inFightPhase() {
  return isFightPhase(phase())
}

// Stomp: an orange ring fills at its feet while it rears up, then every slam sends a shockwave ring
// rolling out over the floor. A guard on the ground when its front edge passes is hit; jumping clears
// it. "On the ground" is judged against a slowly rising estimate of the floor under the player, so
// stairs, slopes and the avatar's own height offset don't matter.
// Each shockwave ring carries a band of embers just above the floor: emitters spaced round its front
// edge, moving out with it, each throwing sparks outward at about the ring's speed so they travel along
// with it (and hidden wherever the ring has rolled on past the hall's walls).
function ringTrail(at: { x: number; z: number }): Entity[] {
  const n = 24
  const out: Entity[] = []
  for (let k = 0; k < n; k++) {
    const e = engine.addEntity()
    // local +Z points straight out from the stomp, local X along the ring
    Transform.create(e, { parent: islandRoot(), position: Vector3.create(at.x, -30, at.z), rotation: Quaternion.fromEulerDegrees(0, (k / n) * 360, 0) })
    ParticleSystem.create(e, {
      active: true,
      rate: 30,
      maxParticles: 24,
      lifetime: 0.4,
      gravity: 0.6,
      initialSize: { start: 0.18, end: 0.42 },
      sizeOverTime: { start: 1, end: 0.15 },
      initialVelocitySpeed: { start: RING_SPEED * 0.75, end: RING_SPEED * 1.05 },
      initialColor: { start: Color4.create(1, 0.75, 0.35, 1), end: Color4.create(1, 0.45, 0.12, 1) },
      colorOverTime: { start: Color4.create(1, 0.6, 0.2, 1), end: Color4.create(0.6, 0.2, 0.05, 0) },
      texture: { src: IMG('p_spark') },
      blendMode: PBParticleSystem_BlendMode.PSB_ADD,
      billboard: true,
      shape: ParticleSystem.Shape.Box({ size: Vector3.create(7, 0.25, 0.3) }),
      simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
    })
    out.push(e)
  }
  return out
}

/** Keeps a ring's ember emitters on its bright front edge (radius r), 0.35 m above the floor. */
function moveTrail(list: Entity[], at: { x: number; z: number }, r: number) {
  list.forEach((e, k) => {
    const a = (k / list.length) * Math.PI * 2
    const x = at.x + Math.sin(a) * r
    const z = at.z + Math.cos(a) * r
    const inside = x > HALL.x0 + 0.6 && x < HALL.x1 - 0.6 && z > HALL.z0 + 0.6 && z < HALL.z1 - 0.6
    Transform.getMutable(e).position = Vector3.create(x, inside ? 0.35 : -30, z)
  })
}

function dropTrail(list: Entity[] | undefined) {
  if (list) for (const e of list) engine.removeEntity(e)
}

/** Shockwave rings that roll on by themselves, past the end of the attack that sent them (the slam's:
 *  its action is over long before the ring reaches the walls). Each is a stomp's ring: a guard on the
 *  ground when its front edge passes is hit, jumping clears it. */
const waves: { at: { x: number; z: number }; t0: number; ring: Decal; trail: Entity[]; hit: boolean; floor: number }[] = []

function shockwave(at: { x: number; z: number }, hit = false) {
  waves.push({ at, t0: Date.now(), ring: takeDecal('shock_ring', ORANGE, 3), trail: ringTrail(at), hit, floor: playerPos().y })
}

function wavesSystem(dt: number) {
  const fight = isFightPhase(phase())
  for (let i = waves.length - 1; i >= 0; i--) {
    const w = waves[i]
    const r = ((Date.now() - w.t0) / 1000) * RING_SPEED
    if (r > RING_MAX || !fight) {
      freeDecal(w.ring)
      dropTrail(w.trail)
      waves.splice(i, 1)
      continue
    }
    placeDecal(w.ring, w.at.x, 0.12, w.at.z, 0, r * 2, r * 2)
    moveTrail(w.trail, w.at, r * 0.96)
    const y = playerPos().y
    w.floor = Math.min(y, w.floor + dt * 0.8)
    const airborne = y - w.floor > 0.3
    if (!w.hit && groundHittable() && !airborne && Math.abs(myDist(w.at.x, w.at.z) - r * 0.96) < 1.1) {
      w.hit = true
      takeDamage(DMG.stomp, { from: Vector3.create(w.at.x, 0, w.at.z), knock: 12, up: 6 })
    }
  }
}

function stomp(b: BossLike): Handler {
  const n = Math.max(1, b.aparam)
  const at = { x: b.ax, z: b.az }
  const warn = circle(at.x, at.z, 6, ORANGE)
  let warnFreed = false
  const dropWarn = () => {
    if (warnFreed) return
    warnFreed = true
    freeCircle(warn)
  }
  const rings: (Decal | null)[] = []
  const trails: (Entity[] | undefined)[] = []
  const hit: boolean[] = []
  let slams = 0
  let floor = playerPos().y
  callout('STOMP! JUMP THE SHOCKWAVES [SPACE]', 1800, RED, false)
  bossRoar(false, 0.8)
  return {
    update(ta, dt) {
      const y = playerPos().y
      floor = Math.min(y, floor + dt * 0.8)
      const airborne = y - floor > 0.3
      if (!warnFreed) setFill(warn, ta / STOMP.windup)
      for (let i = 0; i < n; i++) {
        const t0 = STOMP.windup + i * STOMP.gap
        if (ta < t0) continue
        if (slams <= i) {
          slams = i + 1
          dropWarn()
          dust(Vector3.create(at.x, 0.4, at.z), 2.2)
          sfx('explosion', Vector3.create(at.x, 1, at.z), 1, 0.55)
          sfx('impact', Vector3.create(at.x, 0.5, at.z), 1, 0.6)
          rings[i] = takeDecal('shock_ring', ORANGE, 3)
          trails[i] = ringTrail(at)
        }
        const ring = rings[i]
        if (!ring) continue
        const r = ((ta - t0) / 1000) * RING_SPEED
        if (r > RING_MAX) {
          freeDecal(ring)
          rings[i] = null
          dropTrail(trails[i])
          trails[i] = undefined
          continue
        }
        placeDecal(ring, at.x, 0.12, at.z, 0, r * 2, r * 2)
        const trail = trails[i]
        if (trail) moveTrail(trail, at, r * 0.96)
        // the ring's bright front edge sits at ~96% of the decal's radius
        if (!hit[i] && groundHittable() && !airborne && Math.abs(myDist(at.x, at.z) - r * 0.96) < 1.1) {
          hit[i] = true
          takeDamage(DMG.stomp, { from: Vector3.create(at.x, 0, at.z), knock: 12, up: 6 })
        }
      }
    },
    cleanup() {
      dropWarn()
      for (let i = 0; i < rings.length; i++) {
        const ring = rings[i]
        if (ring) freeDecal(ring)
        rings[i] = null
      }
      for (let i = 0; i < trails.length; i++) {
        dropTrail(trails[i])
        trails[i] = undefined
      }
    }
  }
}

function volley(b: BossLike): Handler {
  const tele = b.targets.map((t) => ({ t, c: circle(t.x, t.z, 3.2), landed: false, launched: false }))
  const start = toLocalMs(b.actionStart)
  const from = Vector3.add(clawWorld(), Vector3.create(0, 2, 0))
  const flight = 1100
  // power cells hurled from the claw: each bursts where it lands, except one (aparam), a dud that lies
  // there intact for the taking (the server puts it on the floor as it lands)
  const dud = b.aparam
  tele.forEach((tg, i) => {
    fly('power_cell', from, Vector3.create(tg.t.x, 0.05, tg.t.z), flight, {
      arc: 10,
      startAt: start + tg.t.t - flight,
      scale: 1.1,
      linger: 0,
      onLand: () => {
        tg.landed = true
        freeCircle(tg.c)
        const at = Vector3.create(tg.t.x, 0.6, tg.t.z)
        if (i === dud) {
          sfx('clank', at, 0.8, 1.3)
          blueSparks(at)
          return
        }
        explosion(at, 1.5)
        blueSparks(at)
        dust(Vector3.create(tg.t.x, 0.4, tg.t.z), 1.1)
        if (groundHittable() && myDist(tg.t.x, tg.t.z) <= 3.4) takeDamage(DMG.volley, { from: Vector3.create(tg.t.x, 0, tg.t.z), knock: 12, up: 5 })
      }
    })
  })
  callout('INCOMING POWER CELLS!', 1500, RED, false)
  return {
    update(ta) {
      for (const tg of tele) if (!tg.landed) setFill(tg.c, (ta - (tg.t.t - flight - 400)) / (flight + 400))
      for (const tg of tele) {
        if (tg.launched || ta < tg.t.t - flight) continue
        tg.launched = true
        sfx('rocket', from, 0.6, 0.55)
      }
    },
    cleanup() {
      for (const tg of tele) freeCircle(tg.c)
    }
  }
}

// ------------------------------------------------------------- lightning
// A bolt: a jagged chain of thin glowing sticks from a point on the boss (followed as it moves) to where it
// strikes, redrawn with a fresh zigzag every few frames so it flickers. Sticks come from a pool.
const BOLT_SEGS = 8
const BOLT_COLOR = Color3.create(0.55, 0.8, 1)
type Bolt = { segs: Entity[]; from: () => Vector3; to: Vector3; until: number; next: number; width: number; jag: number }
const bolts: Bolt[] = []
const boltPool: Entity[][] = []

function boltSegs(): Entity[] {
  const free = boltPool.pop()
  if (free) return free
  const segs: Entity[] = []
  for (let i = 0; i < BOLT_SEGS; i++) {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -50, 0) })
    MeshRenderer.setBox(e)
    Material.setPbrMaterial(e, {
      albedoColor: Color4.create(0.85, 0.95, 1, 1),
      emissiveColor: BOLT_COLOR,
      emissiveIntensity: 12,
      castShadows: false
    })
    VisibilityComponent.create(e, { visible: false })
    segs.push(e)
  }
  return segs
}

function bolt(from: () => Vector3, to: Vector3, ms: number, width = 0.18, jag = 0.08) {
  bolts.push({ segs: boltSegs(), from, to, until: Date.now() + ms, next: 0, width, jag })
}

function drawBolt(bt: Bolt) {
  const a = bt.from()
  const d = Vector3.subtract(bt.to, a)
  const len = Vector3.length(d)
  if (len < 0.05) return
  const dir = Vector3.scale(d, 1 / len)
  const side = Vector3.normalize(Vector3.cross(dir, Math.abs(dir.y) > 0.9 ? Vector3.Forward() : Vector3.Up()))
  const up = Vector3.cross(side, dir)
  let prev = a
  const n = bt.segs.length
  for (let i = 1; i <= n; i++) {
    const k = i / n
    let p = Vector3.add(a, Vector3.scale(d, k))
    if (i < n) {
      // most jagged mid-way, pinned at both ends
      const amp = len * bt.jag * Math.sin(k * Math.PI)
      p = Vector3.add(p, Vector3.add(Vector3.scale(side, rnd(-1, 1) * amp), Vector3.scale(up, rnd(-1, 1) * amp)))
    }
    stretch(bt.segs[i - 1], prev, p, bt.width * (1 - 0.4 * k))
    prev = p
  }
}

function boltsSystem() {
  const now = Date.now()
  for (let i = bolts.length - 1; i >= 0; i--) {
    const bt = bolts[i]
    if (now >= bt.until) {
      for (const e of bt.segs) hide(e)
      boltPool.push(bt.segs)
      bolts.splice(i, 1)
      continue
    }
    if (now >= bt.next) {
      bt.next = now + 55
      drawBolt(bt)
    }
  }
}

// The lightning burst: a pale cone on the floor marks where it will strike while the boss charges, arcs
// crackling over its body; then bolts lash out from its core and both hands onto the floor across the
// cone (b.targets, the guards in it among them). Anyone inside the cone when it fires is hit.
function lightning(b: BossLike): Handler {
  const range = LIGHTNING.range
  const pos = bossPosAt(b, serverNow())
  const cone = takeDecal('tele_cone', BOLT_COLOR, 2.4, 0.9)
  placeDecal(cone, pos.x, 0.09, pos.z, b.ayaw, range * 1.25, range)
  decalOffset(cone, 0.5)
  callout('LIGHTNING - GET OUT OF THE CONE!', 1300, RED, false)
  sfx('buzz', coreWorld(), 0.9, 0.8)
  const sources = [() => coreWorld(), () => clawWorld(), () => magnetFaceWorld()]
  let fired = 0
  let hit = false
  let crackleAt = 0
  return {
    update(ta) {
      if (ta < LIGHTNING.chargeMs && Date.now() > crackleAt) {
        // charging: short arcs jump off it, more of them as it builds up
        crackleAt = Date.now() + (ta < LIGHTNING.chargeMs / 2 ? 160 : 80)
        const from = sources[Math.floor(Math.random() * sources.length)]
        const end = Vector3.add(from(), Vector3.create(rnd(-2.4, 2.4), rnd(-1.5, 2.5), rnd(-2, 2)))
        bolt(from, end, 100, 0.07, 0.2)
        if (Math.random() < 0.3) sfx('sparks', coreWorld(), 0.45, rnd(0.9, 1.2))
      }
      while (fired < b.targets.length && ta >= b.targets[fired].t) {
        const tg = b.targets[fired]
        const to = Vector3.create(tg.x, 0.1, tg.z)
        bolt(sources[fired % sources.length], to, 420)
        blueSparks(Vector3.create(tg.x, 0.4, tg.z))
        sfx('zap', to, 1, rnd(0.85, 1.1))
        fired++
      }
      if (!hit && ta >= LIGHTNING.chargeMs) {
        hit = true
        freeDecal(cone)
        sfx('zap', coreWorld(), 1, 0.7)
        const p = bossPosAt(b, serverNow())
        const mp = playerPos()
        const d = flatDist(mp, p.x, p.z)
        const yaw = (Math.atan2(mp.x - p.x, mp.z - p.z) * 180) / Math.PI
        if (groundHittable() && d <= range + 0.5 && Math.abs(angleDiff(b.ayaw, yaw)) <= LIGHTNING.halfAngle + 2) {
          takeDamage(DMG.lightning, { from: Vector3.create(p.x, 0, p.z), knock: 10, up: 4 })
          bolt(sources[0], Vector3.add(mp, Vector3.create(0, 1, 0)), 320)
        }
      }
    },
    cleanup() {
      freeDecal(cone)
    }
  }
}

// The roller's charge: it floors it the moment it picks a guard (aparam = ms it revs first, 0 in the
// fight), its path lit on the floor ahead of it all the way to the wall, the lit lane shrinking
// behind it as it drives.
function charge(b: BossLike): Handler {
  const windup = b.aparam
  const breakout = phase() === RaidPhase.T2
  const lane = takeDecal('tele_lane', ORANGE, 2.2, 0.9)
  sfx('rev', Vector3.create(b.fx, 2.5, b.fz), 1)
  const len = Math.hypot(b.ax - b.fx, b.az - b.fz)
  placeDecal(lane, b.fx, 0.09, b.fz, b.tyaw, 5.2, len)
  decalOffset(lane, 0.5)
  Tween.setTextureMoveContinuous(lane.plane, Vector2.create(0, -1), 1.6)
  if (!breakout) callout('ROLLER CHARGE - GET OUT OF ITS PATH', 1600, RED)
  let hit = false
  let dustAt = 0
  let crashed = false
  let laneGone = false
  return {
    update(ta) {
      if (!laneGone && ta >= windup) {
        const p = bossPosAt(b, serverNow())
        const left = Math.hypot(b.ax - p.x, b.az - p.z)
        if (left < 1 || (ta > windup + 200 && !p.moving)) {
          laneGone = true
          freeDecal(lane)
        } else placeDecal(lane, p.x, 0.09, p.z, b.tyaw, 5.2, left)
      }
      if (ta >= windup) {
        const p = bossPosAt(b, serverNow())
        if (!hit && groundHittable() && myDist(p.x, p.z) < 5.0) {
          hit = true
          takeDamage(DMG.charge, { from: Vector3.create(p.x, 0, p.z), knock: 26, up: 8 })
        }
        if (Date.now() > dustAt && p.moving) {
          dustAt = Date.now() + 260
          dust(Vector3.create(p.x, 0.4, p.z), 1.0)
        }
        if (!crashed && !p.moving && ta > windup + 200 && !breakout) {
          crashed = true
          OBJ.charged = true
          sfx('impact', Vector3.create(p.x, 2, p.z), 1, 0.65)
          explosion(Vector3.create(p.x + Math.sin((b.ayaw * Math.PI) / 180) * 3.5, 1.5, p.z + Math.cos((b.ayaw * Math.PI) / 180) * 3.5), 1.4)
        }
      }
    },
    cleanup() {
      freeDecal(lane)
      if (!breakout) OBJ.charged = true
    }
  }
}

function oil(b: BossLike): Handler {
  const start = toLocalMs(b.actionStart)
  for (const tg of b.targets) {
    fly('#oil', exhaustWorld(), Vector3.create(tg.x, 0.1, tg.z), 900, {
      arc: 8,
      scale: 0.9,
      startAt: start + tg.t - 900,
      linger: 50,
      onLand: () => {
        dust(Vector3.create(tg.x, 0.3, tg.z), 0.8)
        sfx('hiss', Vector3.create(tg.x, 0.5, tg.z), 0.9)
      }
    })
  }
  callout('COOLANT SPILL - SLIPPERY GROUND', 1500, RED, false)
  return { update() {}, cleanup() {} }
}

function feast(b: BossLike): Handler {
  const pile = PILES[b.aparam] ?? PILES[0]
  sfx('neon', Vector3.create(pile.x, 3, pile.z), 1, 0.6)
  sfx('servo', magnetFaceWorld(), 0.7, 1.05)
  beamHum(Vector3.create(pile.x, 3, pile.z), 0.85)
  let nextJunk = 0
  callout('IT IS DRAINING A PYLON! HIT IT HARD', 2600, RED)
  return {
    update(ta) {
      const face = magnetFaceWorld()
      stretch(beam, face, Vector3.create(pile.x, 3, pile.z), 1.6 + Math.sin(Date.now() / 50) * 0.3)
      if (Date.now() > nextJunk && ta < 3200) {
        nextJunk = Date.now() + 260
        // torn off the pylon and sucked into the emitter: faster and smaller the closer they get, gone
        // the moment they reach its face (fly's into option), with a flash there now and then
        fly('power_cell', Vector3.create(pile.x + rnd(-1.2, 1.2), rnd(2.2, 4.2), pile.z + rnd(-1.2, 1.2)), face, 750, {
          arc: 0.6,
          scale: 1.4,
          into: magnetFaceWorld,
          onLand: () => {
            if (Math.random() < 0.4) blueSparks(magnetFaceWorld())
          }
        })
        if (Math.random() < 0.4) blueSparks(Vector3.create(pile.x, 4, pile.z))
      }
    },
    cleanup() {
      hide(beam)
      beamHum(null)
    }
  }
}

function summon(b: BossLike, rats: boolean): Handler {
  let done = false
  callout(rats ? 'SPIDER BOTS!' : 'INTERCEPTOR DRONES!', 1400, RED, false)
  return {
    update(ta) {
      if (!done && ta > 850) {
        done = true
        // spider bots: the belly cage swings open and sparks spill out ahead of the bots
        if (rats) {
          blueSparks(coreWorld())
          sfx('hiss', coreWorld(), 1, 0.8)
          sfx('servo', coreWorld(), 0.7, 0.8)
        } else {
          explosion(exhaustWorld(), 0.8)
          sfx('buzz', exhaustWorld(), 1, 1.2)
        }
      }
    },
    cleanup() {}
  }
}

function stunned(b: BossLike): Handler {
  const crash = b.aparam === 1
  callout(crash ? 'CRASHED! SHOOT THE GLOWING CORE' : 'STUNNED! SHOOT THE GLOWING CORE', 2200, { r: 1, g: 0.85, b: 0.2, a: 1 })
  sfx('sparks', coreWorld(), 1)
  let next = 0
  return {
    update() {
      if (Date.now() > next) {
        next = Date.now() + 450
        sparks(Vector3.add(coreWorld(), Vector3.create(rnd(-2, 2), rnd(0, 3), rnd(-1, 1))), 10)
      }
    },
    cleanup() {}
  }
}

function roar(b: BossLike): Handler {
  let done = false
  bossRoar()
  return {
    update(ta) {
      if (!done && ta > 200) {
        done = true
        const p = bossPosAt(b, serverNow())
        if (groundHittable() && myDist(p.x, p.z) < 9) Physics.applyKnockbackToPlayer(scenePos(p.x, 0, p.z), 14, 10)
      }
    },
    cleanup() {}
  }
}

function missilesAttack(b: BossLike): Handler {
  const count = Math.max(1, b.aparam)
  const mine = b.atarget === me.address
  if (mine) callout('MISSILE LOCK! BOOST [SPACE] TO OUTRUN', 1800, RED)
  let fired = 0
  return {
    update(ta) {
      while (fired < count && ta > 500 + fired * 220) {
        const side = fired % 2 === 0 ? 1 : -1
        const from = shoulderWorld(side)
        const p = bossPosAt(b, serverNow())
        const dir = Vector3.create(Math.sin((p.yaw * Math.PI) / 180) * 0.6 + side * 0.4, 1, Math.cos((p.yaw * Math.PI) / 180) * 0.6)
        spawnMissile(from, dir, b.atarget, null)
        sparks(from, 6)
        fired++
      }
    },
    cleanup() {}
  }
}

function laserAttack(b: BossLike): Handler {
  let aim: Vector3 | null = null
  let tickAt = 0
  if (b.atarget === me.address) callout('LASER LOCK - KEEP MOVING!', 1600, RED)
  return {
    update(ta, dt) {
      const origin = headWorld()
      const goal = playerPoint(b.atarget)
      if (!aim) aim = goal ? Vector3.add(goal, Vector3.create(rnd(-8, 8), -6, rnd(-8, 8))) : Vector3.add(origin, Vector3.create(0, -10, 20))
      if (goal) {
        // the beam tracks slower than a boosting jet can turn away
        const d = Vector3.subtract(goal, aim)
        const len = Vector3.length(d)
        const step = Math.min(len, dt * 14)
        if (len > 0.01) aim = Vector3.add(aim, Vector3.scale(Vector3.normalize(d), step))
      }
      const charging = ta < LASER.chargeMs
      const off = LASER.chargeMs + LASER.fireMs
      const dir = Vector3.normalize(Vector3.subtract(aim, origin))
      const end = Vector3.add(origin, Vector3.scale(dir, 95))
      stretch(laser, origin, end, charging ? 0.12 : 0.55 + Math.sin(Date.now() / 30) * 0.1)
      if (!charging && ta < off && canBeHit() && Date.now() >= tickAt) {
        const mp = Vector3.add(playerPos(), Vector3.create(0, 1, 0))
        const rel = Vector3.subtract(mp, origin)
        const tt = Math.max(0, Math.min(95, Vector3.dot(rel, dir)))
        const closest = Vector3.add(origin, Vector3.scale(dir, tt))
        if (Vector3.distance(closest, mp) < 2.6) {
          tickAt = Date.now() + 250
          takeDamage(DMG.laser, { tick: true })
          sparks(mp, 6)
        }
      }
      if (!charging && ta < off) beamHum(origin, 1.8)
      if (ta >= off) {
        hide(laser)
        beamHum(null)
      }
    },
    cleanup() {
      hide(laser)
      beamHum(null)
    }
  }
}

function bombard(b: BossLike): Handler {
  let fired = 0
  return {
    update(ta) {
      while (fired < b.targets.length && ta > b.targets[fired].t - 1000) {
        const tg = b.targets[fired]
        const side = fired % 2 === 0 ? 1 : -1
        const from = shoulderWorld(side)
        spawnMissile(from, Vector3.create(side * 0.3, 1, 0.2), '', Vector3.create(tg.x, 24, tg.z), 34)
        sfx('bomb', Vector3.create(tg.x, 24, tg.z), 1)
        fired++
      }
    },
    cleanup() {}
  }
}

function busyFx(b: BossLike, dying: boolean): Handler {
  let next = 0
  return {
    update(ta) {
      if (Date.now() > next && (!dying || ta < 4500)) {
        next = Date.now() + (dying ? 380 : 520)
        const c = coreWorld()
        const p = Vector3.add(c, Vector3.create(rnd(-4, 4), rnd(-1, 5), rnd(-3, 3)))
        if (dying) explosion(p, 1.1)
        else sparks(p, 16)
      }
    },
    cleanup() {}
  }
}

type BossLike = NonNullable<ReturnType<typeof boss>>

function makeHandler(b: BossLike): Handler | null {
  switch (b.action as BossAction) {
    case BossAction.CraneSlam:
      return slam(b)
    case BossAction.Magnet:
      return magnet(b)
    case BossAction.Stomp:
      return stomp(b)
    case BossAction.Grab:
      return grab(b)
    case BossAction.Volley:
      return volley(b)
    case BossAction.Lightning:
      return lightning(b)
    case BossAction.Charge:
      return charge(b)
    case BossAction.OilSpray:
      return oil(b)
    case BossAction.Feast:
      return feast(b)
    case BossAction.SummonRats:
      return summon(b, true)
    case BossAction.SummonDrones:
      return summon(b, false)
    case BossAction.Stunned:
      return stunned(b)
    case BossAction.Roar:
      return roar(b)
    case BossAction.Transform:
    case BossAction.Absorb:
      return busyFx(b, false)
    case BossAction.Dying:
      return busyFx(b, true)
    case BossAction.Missiles:
      return missilesAttack(b)
    case BossAction.Laser:
      return laserAttack(b)
    case BossAction.Bombard:
      return bombard(b)
    case BossAction.TireBarrage:
      callout('SAW DRONES - JUMP!', 1400, RED, false)
      return null
    case BossAction.Takeoff: {
      const p = bossPosAt(b, serverNow())
      dust(Vector3.create(p.x, 0.5, p.z), 2.4)
      return null
    }
  }
  return null
}

// ------------------------------------------------------------- systems
let contactTick = 0
let pushOn = false
let pushAt = 0
let ramAt = 0

export function attacksSystem(dt: number) {
  const b = boss()
  if (!b) return
  if (b.actionId !== currentId) {
    if (current) current.cleanup()
    current = null
    currentId = b.actionId
    const age = serverNow() - b.actionStart
    if (age < Math.max(1500, b.actionDur)) current = makeHandler(b)
  }
  if (current) {
    try {
      current.update(serverNow() - b.actionStart, dt)
    } catch (e) {
      console.error('[CLIENT] attack update failed', e)
      current = null
    }
  }
  missilesSystem(dt)
  boltsSystem()
  lingerSystem(dt)
  wavesSystem(dt)

  const fight = isFightPhase(phase()) && bossAssembled()
  const pos = bossPosAt(b, serverNow())
  const flyingBoss = bossForm() === BossForm.Jet
  if (fight && amFlying() && flyingBoss && canBeHit()) {
    // ramming the flying boss hurts
    const mp = playerPos()
    if (Math.hypot(mp.x - pos.x, mp.y - (pos.y + 3), mp.z - pos.z) < 7 && Date.now() > ramAt) {
      ramAt = Date.now() + 1500
      takeDamage(DMG.ram, { from: Vector3.create(pos.x, pos.y + 3, pos.z), knock: 18, up: 2 })
    }
  }
  const radius = BOSS.contactRadius * (bossForm() === BossForm.Roller ? 1.1 : 1)
  const d = myDist(pos.x, pos.z)
  if (fight && groundHittable() && !flyingBoss && d < radius + 5) {
    if (!pushOn || Date.now() > pushAt) {
      pushAt = Date.now() + 120
      Physics.applyRepulsionForceToPlayer(pushEntity, scenePos(pos.x, 1, pos.z), 18, radius + 1.5, KnockbackFalloff.LINEAR)
      pushOn = true
    }
    if (d < radius * 0.85 && Date.now() > contactTick) {
      contactTick = Date.now() + 700
      takeDamage(DMG.contact, { tick: true })
    }
  } else if (pushOn) {
    Physics.removeForceFromPlayer(pushEntity)
    pushOn = false
  }
  if (!groundHittable() && pullOn) setPull(false)
  hazardsRender()
}

const oilDecals = new Map<string, Decal>()

function hazardsRender() {
  const h = hazards()
  const now = serverNow()
  const live = new Set<string>()
  let oiled = false
  const mp = playerPos()
  if (h) {
    for (const o of h.oil) {
      if (o.until < now) continue
      const key = `${o.x.toFixed(1)}:${o.z.toFixed(1)}:${o.from}`
      live.add(key)
      let d = oilDecals.get(key)
      if (!d) {
        d = takeDecal('oil', Color3.create(0.1, 0.35, 0.45), 0.8, 0.95)
        oilDecals.set(key, d)
      }
      const fade = Math.min(1, (o.until - now) / 1500)
      placeDecal(d, o.x, 0.07, o.z, (o.from / 37) % 360, o.r * 2.2 * (0.6 + 0.4 * fade), o.r * 2.2 * (0.6 + 0.4 * fade))
      if (flatDist(mp, o.x, o.z) < o.r && mp.y < 0.8) oiled = true
    }
  }
  for (const [k, d] of oilDecals) {
    if (!live.has(k)) {
      freeDecal(d)
      oilDecals.delete(k)
    }
  }
  const inFight = isFightPhase(phase()) && phase() !== RaidPhase.Intro && !amFlying()
  if (P.oiled !== (oiled && inFight)) {
    P.oiled = oiled && inFight
    if (P.oiled) callout('COOLANT - YOU ARE SLOW', 1200, RED, false)
  }
}
