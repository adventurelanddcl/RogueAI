// Cinematic cameras: the assembly, the first spider-bot drop, the wheel swap, the breakout (chasing
// it through the north wall from inside the hall, out through the hole, the hero jet torn onto its
// back and the lift-off), a downed guard and the victory orbit. Every shot has an auto-release
// deadline.
import { Entity, MainCamera, Transform, VirtualCamera, engine } from '@dcl/sdk/ecs'
import { Quaternion, Vector3 } from '@dcl/sdk/math'
import { ARENA, BELLY_DROP, BESIDE_JET, BREACH, JET_FWD, BREAKOUT, BossAction, HALL, HERO_JET, INTRO_FLY, LIFT_DOOR, PARKED_JETS, RaidPhase, TIMING } from '../shared/config'
import { angleDiff, bossPosAt, clamp, lerp } from '../shared/math'
import { assemblySteps } from './boss'
import { LAST_WALL_MS, factoryDoomAt } from './factory'
import { jayMourn } from './npc'
import { P, freezeFor } from './combat'
import { amAlive, amFlying, boss, ease, factory, inRaid, islandRoot, me, movePlayer, phase, playerPos, raid, roster, serverNow } from './core'
import { GOLD, RED, U, callout } from './ui-state'
import { confetti } from './vfx'

let cam: Entity
let look: Entity
type ShotKind = RaidPhase | 'bots' | 'downed' | 'eject' | 'collapse'
let shot: null | { kind: ShotKind; start: number; until: number } = null
let filmedAction = -1
// the victory came while this guard was parachuting down (they rammed the boss): film them, not the wreck
let victoryChute = false
let sentToJets = false
// the bot-drop shot's closing camera, chosen once per shot (the boss and the guard hold still)
let botsEnd: { pos: Vector3; look: Vector3 } | null = null
// the breakout: the line of its charge at the wall, and where the chase camera was at the breach
let breakDir: { x: number; z: number } | null = null
let breakFrom: Vector3 | null = null
// the breakout: when the boss absorbs the hero jet (ms from the start of the breakout), once known
let heroAt: number | null = null
let lastPhase = RaidPhase.Lobby
let confettiDone = false
// the intro's swing from the lift onto the orbit: the turn (whole turns of 360) that sets the way round
// the core, fixed on its first frame so the camera never flips to the other side mid-swing
let introWrap: number | null = null

/** When the boss absorbs the hero jet in the breakout, in ms from its start `t0` (server toBreakout):
 *  once it is through the wall its walk out to the jet lasts until then; or the absorb, or the lift-off
 *  that follows it, has begun. Null while it is still inside. */
function heroAbsorbAt(t0: number): number | null {
  const b = boss()
  const fac = factory()
  if (!b) return null
  const start = Number(b.actionStart) - t0
  if (b.action === BossAction.Absorb) return start
  if (b.action === BossAction.Takeoff) return start - BREAKOUT.liftMs
  if (b.action === BossAction.Walk && fac && fac.breached) return start + Number(b.actionDur)
  return null
}

export function setupCinematics() {
  look = engine.addEntity()
  Transform.create(look, { parent: islandRoot(), position: Vector3.create(ARENA.cx, 6, ARENA.cz) })
  cam = engine.addEntity()
  Transform.create(cam, { parent: islandRoot(), position: Vector3.create(ARENA.cx, 6, ARENA.cz - 20) })
  VirtualCamera.create(cam, { lookAtEntity: look, fov: 62, defaultTransition: { transitionMode: VirtualCamera.Transition.Time(1.0) } })
}

// The assembly: the camera pivots around the core so that the parts it pulls in come flying at the
// lens from behind it. It comes to rest opposite each step's racks just as their parts leave them,
// set ASIDE degrees to one side so the core never hides them, then turns on to the next step. The
// steps (legs, body, chest display, crane arm, tractor arm, head) go round the hall one way, so the
// camera only ever turns one way: a long swing from the legs to the body, then short steps. It passes
// through each step's bearing on a smooth curve without stopping there (one continuous move).
const ASIDE = [22, 22, 22, 22, 22, 22]
const ORBIT_R = 15

/** Camera bearing around the core (degrees, 0 = north of it) `t` ms after the form change. */
function assemblyBearing(cx: number, cz: number, t: number) {
  const keys: { t: number; a: number }[] = []
  assemblySteps().forEach((s, i) => {
    if (!s.racks.length) return
    const rx = s.racks.reduce((sum, p) => sum + p.x, 0) / s.racks.length
    const rz = s.racks.reduce((sum, p) => sum + p.z, 0) / s.racks.length
    const raw = (Math.atan2(rx - cx, rz - cz) * 180) / Math.PI + 180 + (ASIDE[i] ?? 0)
    const prev = keys.length ? keys[keys.length - 1].a : raw
    keys.push({ t: s.start + 100, a: prev + angleDiff(prev, raw) })
  })
  if (!keys.length) return 0
  // the shot opens 1.2 s before the form change, turning into place for the first step
  keys.unshift({ t: -1200, a: keys[0].a - 40 })
  const DRIFT = 0.01 // after the last step it keeps drifting on, 10 degrees a second
  const last = keys[keys.length - 1]
  if (t >= last.t) return last.a + (t - last.t) * DRIFT
  if (t <= keys[0].t) return keys[0].a
  // a smooth curve through the keys (cubic Hermite, Catmull-Rom slopes): it never stops at one, and
  // runs on into the drift at the same speed
  const slope = (i: number) => {
    if (i === keys.length - 1) return DRIFT
    if (i === 0) return (keys[1].a - keys[0].a) / (keys[1].t - keys[0].t)
    return (keys[i + 1].a - keys[i - 1].a) / (keys[i + 1].t - keys[i - 1].t)
  }
  let i = 0
  while (t > keys[i + 1].t) i++
  const k0 = keys[i]
  const k1 = keys[i + 1]
  const h = k1.t - k0.t
  const u = (t - k0.t) / h
  const u2 = u * u
  const u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * k0.a + (u3 - 2 * u2 + u) * h * slope(i) + (-2 * u3 + 3 * u2) * k1.a + (u3 - u2) * h * slope(i + 1)
}

/** Downed in stage 1 or 2: a third-person shot of the guard going down, the boss looming behind. */
export function filmDowned() {
  const ph = phase()
  if (shot || amFlying() || (ph !== RaidPhase.P1 && ph !== RaidPhase.P2)) return
  begin('downed', 6500)
}

/** How far point (px, pz) is from the line of sight from (ax, az) to (bx, bz), when it stands between
 *  the two (Infinity when it is beside the camera's back or past the target). */
function blockDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const vx = bx - ax
  const vz = bz - az
  const l2 = vx * vx + vz * vz
  if (l2 <= 0) return Infinity
  const k = ((px - ax) * vx + (pz - az) * vz) / l2
  if (k <= 0 || k >= 0.9) return Infinity
  return Math.hypot(px - (ax + vx * k), pz - (az + vz * k))
}

/** The bot-drop shot's closing camera: low, with the landed bots and the guard they will rush both in
 *  frame, and well away from the boss so it can never block the view. Tries 16 spots on each of two
 *  rings round the lane between the bots and the guard; rejects any in a wall, within 9 m of the boss,
 *  or with the boss standing in the line of sight to the bots or the guard; prefers spots behind the
 *  bots, looking past them at the guard. */
function botsEndCam(bx: number, bz: number, sx: number, sz: number): { pos: Vector3; look: Vector3 } {
  const pp = playerPos()
  let d = Math.hypot(pp.x - sx, pp.z - sz)
  let ux = d > 1 ? (pp.x - sx) / d : 0
  let uz = d > 1 ? (pp.z - sz) / d : 1
  if (d <= 1) {
    ux = (sx - bx) / Math.max(0.1, Math.hypot(sx - bx, sz - bz))
    uz = (sz - bz) / Math.max(0.1, Math.hypot(sx - bx, sz - bz))
    d = 1
  }
  const mx = sx + ux * d * 0.5
  const mz = sz + uz * d * 0.5
  const look = Vector3.create(sx + ux * d * 0.6, 0.9, sz + uz * d * 0.6)
  let best: Vector3 | null = null
  let bestScore = -1e9
  for (const r of [Math.max(8, d * 0.75), Math.max(11, d)]) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2
      const cx = mx + Math.sin(a) * r
      const cz = mz + Math.cos(a) * r
      if (cx < HALL.x0 + 2 || cx > HALL.x1 - 2 || cz < HALL.z0 + 2 || cz > HALL.z1 - 2) continue
      const toBoss = Math.hypot(cx - bx, cz - bz)
      const clear = Math.min(blockDist(bx, bz, cx, cz, sx, sz), blockDist(bx, bz, cx, cz, pp.x, pp.z))
      const behind = -((cx - mx) * ux + (cz - mz) * uz) / r
      let score = Math.min(clear, 8) * 2 + Math.min(toBoss, 16) + behind * 5 - r * 0.2
      if (clear < 3.5 || toBoss < 9) score -= 100
      if (score > bestScore) {
        bestScore = score
        best = Vector3.create(cx, 1.1, cz)
      }
    }
  }
  return { pos: best ?? Vector3.create(sx - ux * 2.5 + uz * 3, 0.45, sz - uz * 2.5 - ux * 3), look }
}

function bezier(a: Vector3, b: Vector3, c: Vector3, d: Vector3, u: number) {
  const v = 1 - u
  const k0 = v * v * v
  const k1 = 3 * v * v * u
  const k2 = 3 * v * u * u
  const k3 = u * u * u
  return Vector3.create(
    a.x * k0 + b.x * k1 + c.x * k2 + d.x * k3,
    a.y * k0 + b.y * k1 + c.y * k2 + d.y * k3,
    a.z * k0 + b.z * k1 + c.z * k2 + d.z * k3
  )
}

/** Sets the local guard down on the airfield in front of a parked jet (unless already near one), so
 *  they can board the moment the camera hands back. Guards spread over the jets nearest the middle. */
function sendToJets() {
  if (P.downed || !amAlive() || amFlying()) return
  const pp = playerPos()
  if (PARKED_JETS.some((j) => Math.hypot(pp.x - j.x, pp.z - j.z) < 12)) return
  const list = roster()?.list ?? []
  const idx = Math.max(0, list.findIndex((m) => m.address === me.address))
  // the front row first, the middle of each row first (the jets are three rows of three on the runway)
  const order = [1, 0, 2, 4, 3, 5, 7, 6, 8]
  const j = PARKED_JETS[order[idx % order.length]]
  // just behind the jet, looking along it down the runway
  void movePlayer({
    newRelativePosition: Vector3.create(j.x - JET_FWD.x * BESIDE_JET, 0.4, j.z - JET_FWD.z * BESIDE_JET),
    cameraTarget: Vector3.create(j.x + JET_FWD.x * 20, 1.5, j.z + JET_FWD.z * 20)
  })
}

/** A jet destroyed: the pilot parachuting down, filmed from the side away from the boss (so it
 *  looms behind them) and slowly circling; flight.ts ends it when they land. */
let ejectA0 = 0
export function filmEject() {
  if (shot) return
  const b = boss()
  const pp = playerPos()
  const bp = b ? bossPosAt(b, serverNow()) : { x: pp.x, z: pp.z - 10 }
  ejectA0 = Math.atan2(pp.x - bp.x, pp.z - bp.z)
  begin('eject', 26000)
}

export function endEject() {
  if (shot && shot.kind === 'eject') end()
}

/** A shot is on (guns.ts puts away what is held in front of the camera meanwhile). */
export function inCinematic() {
  return shot !== null
}

// the blend from the guard's own camera into a shot; the assembly cuts straight in instead: it opens
// inside the lift and flies out through the hall doors itself (INTRO_FLY)
const BLEND = VirtualCamera.Transition.Time(1.0)
const CUT = VirtualCamera.Transition.Time(0)

function begin(kind: ShotKind, ms: number) {
  confettiDone = false
  sentToJets = false
  botsEnd = null
  breakDir = null
  breakFrom = null
  heroAt = null
  shot = { kind, start: Date.now(), until: Date.now() + ms }
  introWrap = null
  freezeFor('cinematic', true)
  VirtualCamera.getMutable(cam).defaultTransition = { transitionMode: kind === RaidPhase.Intro ? CUT : BLEND }
  MainCamera.createOrReplace(engine.CameraEntity, { virtualCameraEntity: cam })
}

function end() {
  if (!shot) return
  const was = shot.kind
  shot = null
  const mc = MainCamera.getMutableOrNull(engine.CameraEntity)
  if (mc) mc.virtualCameraEntity = undefined
  freezeFor('cinematic', false)
  if (was === 'bots') {
    // a moment to react before the swarm can bite
    P.iframesUntil = Math.max(P.iframesUntil, Date.now() + 1200)
    callout('SPIDER BOTS! SHOOT THEM BEFORE THEY REACH YOU', 2400, RED)
  }
}

export function cinematicsSystem() {
  const ph = phase()
  if (ph !== lastPhase) {
    const prev = lastPhase
    lastPhase = ph
    if (ph === RaidPhase.Intro) {
      if (inRaid()) begin(ph, TIMING.introMs - 700)
    } else if (ph === RaidPhase.P1) {
      end()
      callout('OPEN FIRE!', 1600, GOLD)
    } else if (ph === RaidPhase.T1) {
      callout('PHASE 2 - ROLLER', 3000, RED)
      if (inRaid()) begin(ph, 4200)
    } else if (ph === RaidPhase.T2) {
      callout('BREAKOUT!', 2500, RED)
      // the whole breakout is filmed, until the jet stage starts: through the wall, the hero jet torn
      // onto its back with lightning, and the lift-off (it cannot be shot meanwhile)
      if (inRaid() && !amFlying()) begin(ph, TIMING.t2Ms + 1500)
    } else if (ph === RaidPhase.P2) {
      end()
    } else if (ph === RaidPhase.P3) {
      end()
      callout('PHASE 3 - BOARD A JET [E] AND PROTECT THE FACTORY!', 4000, RED)
    } else if (ph === RaidPhase.Victory) {
      callout('ROGUE AI SHUT DOWN!', 4000, GOLD)
      victoryChute = U.chuting
      // filmed until the raid is over and everyone is back in the lobby (ended there, see Lobby)
      if (inRaid() || prev === RaidPhase.P3) begin(ph, TIMING.victoryMs + 3000)
    } else if (ph === RaidPhase.Wipe) {
      end()
      // the foundry destroyed: it collapses on camera, and the ending lingers on Dr. Jay
      const fac = factory()
      if (fac && fac.hp <= 0) begin('collapse', TIMING.collapseMs - 300)
    } else if (ph === RaidPhase.Lobby) end()
  }
  // the first spider-bot drop of the raid is filmed for every guard on foot
  const summon = boss()
  if (summon && summon.action === BossAction.SummonRats && summon.aparam === 1 && summon.actionId !== filmedAction) {
    filmedAction = summon.actionId
    const left = BELLY_DROP.filmMs - 300 - (serverNow() - summon.actionStart)
    if (inRaid() && !amFlying() && !shot && left > 1500) {
      console.log('[CLIENT] filming the first spider-bot drop')
      begin('bots', left)
    }
  }
  if (!shot) return
  const now = Date.now()
  if (now > shot.until) {
    end()
    return
  }
  const b = boss()
  if (!b) return
  const bp = bossPosAt(b, serverNow())
  const k = (now - shot.start) / (shot.until - shot.start)
  const lt = Transform.getMutable(look)
  const ct = Transform.getMutable(cam)
  // (the intro's first frame is placed before the cut, in begin's frame, so it opens on its framing)
  if (shot.kind === RaidPhase.Intro) {
    const t = serverNow() - b.formAt
    const steps = assemblySteps()
    const done = steps[steps.length - 1].start + steps[steps.length - 1].dur
    // low and close while it builds from the feet up; once the head locks on, pull back and up for the whole robot
    const out = ease((t - done + 300) / 1500)
    const deg = assemblyBearing(bp.x, bp.z, t)
    const r = ORBIT_R + out * 5
    const y = 2.8 + out * 4
    lt.position = Vector3.create(bp.x, 3.6 + ease(t / done) * 2 + out, bp.z)
    // the opening: from inside the lift, out through its open hall doors and just over the squad's
    // heads (they stand in front of the doors), swinging round the core onto the orbit as it goes -
    // round it, never through it
    const fly = (now - shot.start) / INTRO_FLY.ms
    if (fly < 1) {
      const u = ease(clamp(fly, 0, 1))
      const lz = lerp(LIFT_DOOR.z - 4, LIFT_DOOR.z + 7, u)
      const ly = lerp(1.9, 2.7, u)
      const s = ease(clamp((fly - 0.35) / 0.65, 0, 1))
      const lineDeg = (Math.atan2(LIFT_DOOR.x - bp.x, lz - bp.z) * 180) / Math.PI
      const lineR = Math.hypot(LIFT_DOOR.x - bp.x, lz - bp.z)
      // the way round is chosen once, the way the orbit itself turns (the bearing only grows), and
      // kept: the shortest way flips sides as the orbit passes opposite the lift
      if (introWrap === null) introWrap = lineDeg + (((deg - lineDeg) % 360) + 360) % 360 - deg
      const ang = (lineDeg + (deg + introWrap - lineDeg) * s) * (Math.PI / 180)
      const rad = lerp(lineR, r, s)
      ct.position = Vector3.create(bp.x + Math.sin(ang) * rad, lerp(ly, y, s), bp.z + Math.cos(ang) * rad)
    } else {
      const a = deg * (Math.PI / 180)
      ct.position = Vector3.create(bp.x + Math.sin(a) * r, y, bp.z + Math.cos(a) * r)
    }
  } else if (shot.kind === RaidPhase.T2) {
    // timed from the start of the breakout (server toBreakout: it roars and turns to the north wall,
    // charges from 1.9 s and smashes through it at breachAt, walks out onto the airfield, absorbs the
    // hero jet as soon as it gets there (ha) and lifts off BREAKOUT.liftMs later)
    const t0 = Number(raid()?.phaseStart ?? 0)
    const t = serverNow() - t0
    const fac = factory()
    const tb = fac && fac.breached ? Number(fac.breachAt) - t0 : Infinity
    if (heroAt === null) heroAt = heroAbsorbAt(t0)
    // (until it is known, the latest it can be)
    const ha = heroAt ?? TIMING.t2Ms - BREAKOUT.liftMs - BREAKOUT.tailMs
    const hl = ha + BREAKOUT.liftMs
    // A: inside the hall, low behind it and to its right, chasing it as it drives at the wall
    if (!breakDir) {
      const dx = BREACH.x - bp.x
      const dz = BREACH.z - 3.5 - bp.z
      const dl = Math.hypot(dx, dz)
      breakDir = dl > 4 ? { x: dx / dl, z: dz / dl } : { x: 0, z: 1 }
    }
    const fx = breakDir.x
    const fz = breakDir.z
    const aPos = Vector3.create(
      clamp(bp.x - fx * 12 + fz * 5, HALL.x0 + 2, HALL.x1 - 2),
      3.2,
      clamp(bp.z - fz * 12 - fx * 5, HALL.z0 + 2, HALL.z1 - 3)
    )
    const aLook = Vector3.create(bp.x + fx * 6, 4.5, bp.z + fz * 6)
    // then through the hole it smashed (x 62-78, 14 m high): from the chase position at the breach,
    // on a curve through the right of the hole a few metres behind it, out onto the airfield beside it
    let throughPos = aPos
    let throughLook = aLook
    if (t < tb + 200) breakFrom = aPos
    else {
      const u = ease((t - tb - 200) / 2600)
      const from = breakFrom ?? Vector3.create(BREACH.x + 5, 3.2, BREACH.z - 14)
      throughPos = bezier(
        from,
        Vector3.create(BREACH.x + 4, 5.5, BREACH.z - 1.5),
        Vector3.create(BREACH.x + 4.5, 5, BREACH.z + 2.5),
        Vector3.create(BREACH.x + 9, 3.5, BREACH.z + 9),
        u
      )
      throughLook = Vector3.lerp(aLook, Vector3.create(bp.x, bp.y + 4.5, bp.z), u)
    }
    // B: low beside it as the hero jet is torn apart and pulled onto its back with lightning
    const kB = clamp((t - ha) / BREAKOUT.liftMs, 0, 1)
    const bPos = Vector3.create(HERO_JET.x + 13 - kB * 3, 2.4 + kB * 0.6, HERO_JET.z - 9 + kB * 2)
    const bLook = Vector3.create(bp.x, 4.6, bp.z + 2.5)
    // C: from the ground as the engine lights and it lifts off into the sky
    const kC = clamp((t - hl) / 3400, 0, 1)
    const cPos = Vector3.create(HERO_JET.x + 18 + kC * 2, 1.8 + kC * 2.5, 100.5 - kC)
    const cLook = Vector3.create(bp.x, bp.y + 4, bp.z)
    const toB = ease((t - ha + 800) / 900)
    const toC = ease((t - hl + 300) / 700)
    ct.position = Vector3.lerp(Vector3.lerp(throughPos, bPos, toB), cPos, toC)
    lt.position = Vector3.lerp(Vector3.lerp(throughLook, bLook, toB), cLook, toC)
    // while the camera is on the boss, on-foot guards are set down beside a jet for the air battle
    if (!sentToJets && t > ha + 300) {
      sentToJets = true
      sendToJets()
    }
  } else if (shot.kind === RaidPhase.Victory && victoryChute) {
    // drifting down under the canopy, the boss's wreck coming down behind: circle the pilot from the side
    // away from it, looking past them toward the crash
    const pp = playerPos()
    const away = Math.atan2(pp.x - bp.x, pp.z - bp.z)
    const a = away + (k - 0.5) * 1.2
    const r = 11 + k * 3
    ct.position = Vector3.create(pp.x + Math.sin(a) * r, Math.max(1.5, pp.y + 2), pp.z + Math.cos(a) * r)
    lt.position = Vector3.lerp(Vector3.create(pp.x, pp.y + 2.2, pp.z), Vector3.create(bp.x, bp.y + 3, bp.z), 0.2)
    if (k > 0.35 && !confettiDone) {
      confettiDone = true
      confetti(Vector3.create(bp.x, bp.y + 6, bp.z))
    }
  } else if (shot.kind === RaidPhase.Victory) {
    const a = (k * 200 - 160) * (Math.PI / 180)
    const r = 20 - k * 4
    ct.position = Vector3.create(bp.x + Math.sin(a) * r, Math.max(4, bp.y) + 8 - k * 4, bp.z + Math.cos(a) * r)
    lt.position = Vector3.create(bp.x, bp.y + 2.5, bp.z)
    if (k > 0.2 && !confettiDone) {
      confettiDone = true
      confetti(Vector3.create(bp.x, bp.y + 6, bp.z))
    }
  } else if (shot.kind === 'collapse') {
    // timed from the destruction (factory.ts brings it down: the roof and the far walls first, the
    // north wall and the beams nearest the control room last, through its window)
    const doom = factoryDoomAt() || shot.start
    const t = now - doom
    const cut = LAST_WALL_MS - 1000
    if (t < cut) {
      // A: high over the island, circling the foundry as its roof, beams and walls come down
      const a = ((-130 + (t / cut) * 80) * Math.PI) / 180
      ct.position = Vector3.create(70 + Math.sin(a) * 80, 42 - (t / cut) * 10, 64 + Math.cos(a) * 80)
      lt.position = Vector3.create(70, 4, 64)
    } else {
      // B: in the control room, Dr. Jay crying at the window on the left of the frame, and through the
      // glass on the right the last wall standing (North Wall 86) topples over (factory.ts)
      jayMourn(true)
      // a slow push in over the whole of the (longer) ending
      const k = Math.min(1, (t - cut) / (TIMING.collapseMs - 300 - cut))
      ct.position = Vector3.create(65.8 + k * 0.2, 14.4, 25.0 + k * 0.45)
      lt.position = Vector3.create(67.2, 15.4, 31.6)
    }
  } else if (shot.kind === 'eject') {
    const pp = playerPos()
    const a = ejectA0 + (now - shot.start) * 0.00022
    const r = 9 + Math.min(1, (now - shot.start) / 2500) * 2
    ct.position = Vector3.create(pp.x + Math.sin(a) * r, Math.max(1.2, pp.y + 1.2), pp.z + Math.cos(a) * r)
    // between the pilot and the canopy over them
    lt.position = Vector3.create(pp.x, pp.y + 2.4, pp.z)
  } else if (shot.kind === 'downed') {
    // on the far side of the guard from the boss, slowly pulling back and up
    const pp = playerPos()
    const dx = pp.x - bp.x
    const dz = pp.z - bp.z
    const d = Math.max(0.1, Math.hypot(dx, dz))
    const ux = dx / d
    const uz = dz / d
    const back = 4.2 + k * 1.8
    ct.position = Vector3.create(pp.x + ux * back + uz * 1.6, pp.y + 1.6 + k * 1.6, pp.z + uz * back - ux * 1.6)
    // down at the guard lying on the floor
    lt.position = Vector3.create(pp.x, pp.y + 0.3 - Math.min(1, k * 3) * 0.2, pp.z)
  } else if (shot.kind === 'bots') {
    // Shot A: low in front of the boss and to its right, looking up into its belly as the bots fall
    // out. Then a pivot to a low camera well clear of the boss (botsEndCam), the waiting swarm and the
    // player both in frame; the bots rush at the player when the camera hands back.
    const t = serverNow() - b.actionStart
    const yaw = bp.yaw * (Math.PI / 180)
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    const push = ease(t / 3300)
    const aPos = Vector3.create(bp.x + fx * (12 - push * 2) + fz * 4, 1.5, bp.z + fz * (12 - push * 2) - fx * 4)
    // the walker's belly (hip 4.25 m + 1.15 m), then down to the bots falling out of it
    const aLook = Vector3.create(bp.x + fx * 1.4, 5.4 - push * 2.4, bp.z + fz * 1.4)
    // where the bots land: ~3.6 m ahead of the boss (server dropRat)
    const sx = bp.x + fx * 3.6
    const sz = bp.z + fz * 3.6
    if (!botsEnd) botsEnd = botsEndCam(bp.x, bp.z, sx, sz)
    const pivot = ease((t - 3300) / 1300)
    // the move swings wide round the boss rather than through it
    const p = Vector3.lerp(aPos, botsEnd.pos, pivot)
    const away = Math.hypot(p.x - bp.x, p.z - bp.z)
    if (away < 8) {
      const k = 8 / Math.max(0.1, away)
      p.x = bp.x + (p.x - bp.x) * k
      p.z = bp.z + (p.z - bp.z) * k
    }
    ct.position = p
    lt.position = Vector3.lerp(aLook, botsEnd.look, pivot)
  } else {
    const yaw = (bp.yaw + 50 + k * 35) * (Math.PI / 180)
    ct.position = Vector3.create(bp.x + Math.sin(yaw) * 20, 4 + k * 4, bp.z + Math.cos(yaw) * 20)
    lt.position = Vector3.create(bp.x, 5.5, bp.z)
  }
  ct.rotation = Quaternion.fromLookAt(ct.position, lt.position)
}
