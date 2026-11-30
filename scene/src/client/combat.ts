// Local player combat state: HP, damage, knockback, downed / respawn, locomotion modifiers.
import { AvatarLocomotionSettings, InputModifier, Physics, engine } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { PLAYER, PlayerState, REPAIR_BAY, RaidPhase, isFightPhase, overIsland } from '../shared/config'
import { room } from '../shared/messages'
import { cue } from './audio'
import { amAlive, amFlying, cameraRay, inRaid, movePlayer, myRosterEntry, phase, playerPos, raid } from './core'
import { RED, U, callout } from './ui-state'
import { healBurst } from './vfx'

export const P = {
  hp: PLAYER.maxHp,
  iframesUntil: 0,
  downed: false,
  downedAt: 0,
  out: false,
  frozen: false,
  oiled: false,
  lastHurt: 0
}

/** Set by the flight module so a destroyed jet does not run the on-foot downed logic. */
export const combatHooks = { planeDown: () => {}, downed: () => {} }

export function canBeHit() {
  // nobody gets hurt while their camera is in a cinematic (they cannot move or see the threat), nor
  // in a jet out over the open sea (the boss only attacks over the island), nor parachuting down from a
  // destroyed jet (the boss and its drones leave them alone)
  if (amFlying()) {
    const p = playerPos()
    if (!overIsland(p.x, p.z)) return false
  }
  if (U.chuting) return false
  return inRaid() && amAlive() && !P.downed && isFightPhase(phase()) && phase() !== RaidPhase.Intro && !freezeReasons.has('cinematic')
}

let lastHurtSound = 0

/** Flashes the HUD edge on the side the hit came from, relative to where the camera looks. */
function markHurtDirection(from: Vector3) {
  const ray = cameraRay()
  if (!ray) return
  const p = playerPos()
  const to = Math.atan2(from.x - p.x, from.z - p.z)
  const look = Math.atan2(ray.dir.x, ray.dir.z)
  let d = ((to - look) * 180) / Math.PI
  d = ((d % 360) + 540) % 360 - 180
  U.hurtDir = Math.abs(d) <= 45 ? 'front' : Math.abs(d) >= 135 ? 'back' : d > 0 ? 'right' : 'left'
  U.hurtDirUntil = Date.now() + 700
}

export function takeDamage(
  amount: number,
  opts: { from?: Vector3; knock?: number; up?: number; tick?: boolean; label?: string } = {}
) {
  if (!canBeHit()) return
  const now = Date.now()
  if (!opts.tick && now < P.iframesUntil) return
  const mult = raid()?.enraged ? 1.5 : 1
  const dmg = Math.round(amount * mult)
  // in a jet the hull takes the hit, not the pilot: at zero the jet is destroyed and they eject
  const inJet = amFlying() && !U.chuting
  if (inJet) U.planeHp = Math.max(0, U.planeHp - dmg)
  else {
    P.hp = Math.max(0, P.hp - dmg)
    U.hp = P.hp
  }
  U.hurtFlash = Math.min(1, U.hurtFlash + (opts.tick ? 0.25 : 0.9))
  P.lastHurt = now
  if (!opts.tick) P.iframesUntil = now + 380
  if (!opts.tick && dmg >= 12 && now - lastHurtSound > 1200) {
    lastHurtSound = now
    cue('hurt', 'hurt', 0.45, 0.95 + Math.random() * 0.1)
  }
  if (opts.from) markHurtDirection(opts.from)
  if (opts.from && opts.knock) {
    const me = playerPos()
    let dir = Vector3.subtract(me, opts.from)
    dir = Vector3.create(dir.x, 0, dir.z)
    if (Vector3.length(dir) < 0.01) dir = Vector3.create(0, 0, -1)
    dir = Vector3.normalize(dir)
    dir = Vector3.normalize(Vector3.create(dir.x, (opts.up ?? 4) / Math.max(1, opts.knock), dir.z))
    Physics.applyImpulseToPlayer(dir, opts.knock)
  }
  if (inJet) {
    if (U.planeHp <= 0) combatHooks.planeDown()
  } else if (P.hp <= 0) goDowned()
}

export function heal(amount: number) {
  if (P.downed || !inRaid()) return
  P.hp = Math.min(PLAYER.maxHp, P.hp + amount)
  U.hp = P.hp
  U.healFlash = 1
  healBurst(Vector3.add(playerPos(), Vector3.create(0, 1, 0)))
}

const freezeReasons = new Set<string>()

/** The player's input modifier when nothing freezes them: the glider is always off in the foundry. */
export function noGliding() {
  InputModifier.createOrReplace(engine.PlayerEntity, { mode: InputModifier.Mode.Standard({ disableGliding: true }) })
}

/** Movement lock shared by downed state and cinematics. */
export function freezeFor(reason: string, on: boolean) {
  if (on) freezeReasons.add(reason)
  else freezeReasons.delete(reason)
  const want = freezeReasons.size > 0
  if (want === P.frozen) return
  P.frozen = want
  // every way of moving is locked, but not emotes: disableAll would also block the knock-out animation
  if (want) {
    InputModifier.createOrReplace(engine.PlayerEntity, {
      mode: InputModifier.Mode.Standard({
        disableWalk: true,
        disableJog: true,
        disableRun: true,
        disableJump: true,
        disableDoubleJump: true,
        disableGliding: true
      })
    })
  } else noGliding()
}

function freeze(on: boolean) {
  freezeFor('downed', on)
}

function goDowned() {
  if (amFlying()) {
    combatHooks.planeDown()
    return
  }
  if (P.downed) return
  P.downed = true
  P.downedAt = Date.now()
  U.downed = true
  const pp = playerPos()
  room.send('downed', { x: pp.x, z: pp.z })
  freeze(true)
  combatHooks.downed()
  // alone there is nobody to revive them: the raid is lost (the server ends it)
  callout((raid()?.players ?? 1) <= 1 ? 'DOWNED!' : 'DOWNED! WAIT FOR A TEAMMATE TO REVIVE YOU', 3000, RED)
}

/** Server said: back on your feet. inPlace = revived by a teammate. */
export function revived(inPlace: boolean) {
  if (!P.downed) return
  P.downed = false
  U.downed = false
  freeze(false)
  if (inPlace) {
    P.hp = Math.round(PLAYER.maxHp * 0.5)
    callout('REVIVED!', 1500, { r: 0.5, g: 1, b: 0.4, a: 1 })
    cue('ui', 'spawn', 0.7)
  } else {
    P.hp = PLAYER.maxHp
    void movePlayer({
      newRelativePosition: Vector3.create(REPAIR_BAY.x, 0.2, REPAIR_BAY.z),
      cameraTarget: Vector3.create(48, 6, 52)
    })
    callout('BACK IN THE FIGHT', 1500, { r: 0.5, g: 1, b: 0.4, a: 1 })
    cue('ui', 'spawn', 0.7)
  }
  U.hp = P.hp
  P.iframesUntil = Date.now() + 2000
}

let lyingSentAt = 0

/** Downed: where the body lies. The killing blow's knockback (or a slide or fall after it) carries the
 *  avatar away from where the hit landed, which is where `downed` put them, so the server is told
 *  wherever the body ends up (`lying`) and the revive ring, and the reach for reviving, follow it. */
function reportLying(m: { x: number; z: number }) {
  const now = Date.now()
  if (now - lyingSentAt < 250) return
  const p = playerPos()
  if (Math.hypot(p.x - m.x, p.z - m.z) < 0.3) return
  lyingSentAt = now
  room.send('lying', { x: p.x, z: p.z })
}

/** Reconcile local state with the roster every frame. */
export function combatSystem() {
  const m = myRosterEntry()
  const ph = phase()
  if (!m) {
    if (P.downed) {
      P.downed = false
      U.downed = false
      freeze(false)
    }
    P.out = false
    U.spectating = false
    if (!isFightPhase(ph)) {
      P.hp = PLAYER.maxHp
      U.hp = P.hp
    }
    applyLocomotion()
    return
  }
  if (m.state === PlayerState.Out && !P.out) {
    P.out = true
    P.downed = false
    U.downed = false
    U.spectating = true
    freeze(false)
    callout('OUT - SPECTATING', 3000, RED)
  }
  if (m.state === PlayerState.Alive && P.downed && Date.now() - P.downedAt > 1500) {
    // missed the revive message: a teammate stood them up where they lay
    revived(true)
  }
  if (m.state !== PlayerState.Out) {
    P.out = false
    U.spectating = false
  }
  // out of the fight: back on their feet. Not when the raid is lost (DEFEAT): whoever went down
  // stays knocked out on the floor through the ending, until everyone is sent back to the lobby (the
  // roster empties then, above). Alone, the raid is lost the moment they go down, so the knock-out
  // would otherwise never get to play.
  if (!isFightPhase(ph) && ph !== RaidPhase.Wipe && P.downed) {
    P.downed = false
    U.downed = false
    freeze(false)
  }
  if (P.downed && m.state === PlayerState.Downed) reportLying(m)
  if (ph === RaidPhase.Countdown || ph === RaidPhase.Intro) {
    P.hp = PLAYER.maxHp
    U.hp = P.hp
  }
  applyLocomotion()
}

let locoKey = ''
export function applyLocomotion() {
  const fighting = inRaid() && isFightPhase(phase()) && !amFlying()
  const key = `${fighting}:${P.oiled}`
  if (key === locoKey) return
  locoKey = key
  if (!fighting && !P.oiled) {
    AvatarLocomotionSettings.deleteFrom(engine.PlayerEntity)
    return
  }
  if (P.oiled) {
    AvatarLocomotionSettings.createOrReplace(engine.PlayerEntity, {
      walkSpeed: 1.2,
      jogSpeed: 3.5,
      runSpeed: 4.5,
      jumpHeight: 0.7,
      runJumpHeight: 0.8
    })
  } else {
    AvatarLocomotionSettings.createOrReplace(engine.PlayerEntity, {
      runSpeed: 11.5,
      jogSpeed: 8.5,
      jumpHeight: 1.6,
      runJumpHeight: 1.9,
      doubleJumpHeight: 2.4
    })
  }
}
