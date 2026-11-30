// On-foot kit: the pulse rifle (hitscan vs analytic hit volumes) runs on power, PLAYER.rifleMag shots
// a charge, then fires slowly until recharged with a power cell. It fires with a click only; only
// the AI core, with its shield down, takes extra damage.
// Cells are picked up by running over them (up to PLAYER.cellCarry); F takes one in hand, and then a
// click throws it (an EMP on the boss, an explosion on a spider bot; one that lands on the floor stays
// there, a lure for the spider bots) and 1 spends it recharging the rifle; E goes back to the rifle
// (or boards a jet beside one). On a phone the action buttons do it (actions.tsx): the cell button
// takes a cell and throws it, the bullets button toggles the rifle. In a downed teammate's ring,
// holding 4 revives them (revive.ts): the heal box is in hand meanwhile, and nothing fires. In the air
// the flight module owns the controls. Downed, the camera goes to third person so the guard can watch
// the fight from where they lie until someone revives them.
import {
  CameraModeArea,
  CameraType,
  Entity,
  InputAction,
  PointerEventType,
  PointerLock,
  Transform,
  engine,
  inputSystem
} from '@dcl/sdk/ecs'
import { Color3, Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { HitPart, HitTarget, PLAYER, RaidPhase, Weapon, inLiftShaft, isFightPhase } from '../shared/config'
import { Shot, ShotEnd, room } from '../shared/messages'
import { castRay, groundPoint, propHit, shooterDepth, shotEnd } from './aim'
import { P, canBeHit, noGliding } from './combat'
import { KEY_FIRE, amFlying, cameraRay, inRaid, phase, playerPos, sendShot } from './core'
import { liftHatchShut } from './elevator'
import { tryBoard } from './flight'
import { cancelRevive } from './revive'
import { cue, gunshot, hitTick } from './audio'
import { localMuzzle, muzzleFlash, shotFrame } from './guns'
import { BLUE, GOLD, GREEN, OBJ, RED, U, callout, toast } from './ui-state'
import { blueSparks, damageNumber, dust, explosion, fly, impact, sparks, throwArc, throwMs, tracer } from './vfx'
import { claimChunk, myCells, nearChunkId, pendingClaims, spendCell } from './world'

const cd = { rivet: 0, grab: 0 }
let reloadUntil = 0
// the click that throws a cell never fires the rifle too (throwing the last one swaps back to it):
// the rifle waits until that button is let go
let holdFire = false
let lastCells = 0
let wasDowned = false
let lastPhase = RaidPhase.Lobby
let firstPerson: Entity | undefined
let wasInRaid = false

export function setupPlayer() {
  noGliding()
  PointerLock.createOrReplace(engine.CameraEntity, { isPointerLocked: false })
  // (the mobile touch buttons follow the fight: actions.tsx touchControlsSystem)
}

function fireRifle(weak: boolean) {
  const ray = cameraRay()
  if (!ray) return
  // a target, unless a wall, the roof or the floor is in the way (a chase camera's view of the guard's
  // back is skipped)
  const tMin = shooterDepth(ray.origin, ray.dir, Vector3.add(playerPos(), Vector3.create(0, 1.5, 0)))
  const end = shotEnd(ray.origin, ray.dir, PLAYER.rivetRange, {}, tMin)
  const hit = end.hit
  const from = localMuzzle()
  const to = end.point
  muzzleFlash()
  gunshot('rifle')
  U.stats.shots++
  // out of power: a dim, sputtering bolt (drawn riding on the guard, so it leaves the barrel)
  const color = weak ? Color3.create(0.35, 0.35, 0.5) : hit && hit.part === HitPart.Core ? Color3.create(1, 0.7, 0.2) : Color3.create(0.4, 0.85, 1)
  tracer(from, to, color, shotFrame())
  // the others see it too (from their view of this guard's rifle)
  sendShot(weak ? Shot.RifleWeak : Shot.Rifle, from, to, hit ? ShotEnd.Target : end.surface ? ShotEnd.Surface : ShotEnd.Air)
  // anything else in the way (a crate, a rack, a parked jet...) shows the hit there too
  propHit(ray.origin, ray.dir, end.t, tMin, (p) => impact(p, weak ? 0.35 : 0.5))
  if (!hit) {
    // a puff where it strikes a wall, the roof or the floor
    if (end.surface) impact(to, weak ? 0.35 : 0.5)
    return
  }
  sparks(hit.point, hit.part === HitPart.Core ? 14 : 7)
  impact(hit.point, weak ? 0.4 : 0.7)
  if (!canBeHit()) return
  room.send('hit', { target: hit.target, id: hit.id, part: hit.part, weapon: Weapon.Rifle, x: hit.point.x, y: hit.point.y, z: hit.point.z })
  // only the AI core takes extra damage (it can be hit only with its shield down: aim.ts)
  const mult = hit.target === HitTarget.Boss && hit.part === HitPart.Core ? PLAYER.coreMult : 1
  U.hitmarker = Date.now() + 120
  U.crit = mult > 1
  U.stats.hits++
  hitTick(mult > 1)
  if (hit.target === HitTarget.Boss) damageNumber(hit.point, Math.round(PLAYER.rivetDmg * mult), mult > 1)
}

/** Takes a cell in hand (F) or goes back to the rifle (E); the server shows it to everyone else. */
function equip(cell: boolean) {
  if (U.cellOut === cell) return
  U.cellOut = cell
  room.send('equip', { cell, heal: false })
  cue('ui', 'click', 0.4, cell ? 1.3 : 1.05)
}

/** The mobile bullets button (on foot): starts and stops the rifle; with a cell in hand,
 *  the cell goes back and the rifle starts firing. */
export function mobileFireTap() {
  cancelRevive()
  if (!amFlying() && U.cellOut) {
    equip(false)
    U.autoFire = true
  } else U.autoFire = !U.autoFire
  if (U.autoFire) holdFire = false
  cue('ui', 'click', 0.4, U.autoFire ? 1.4 : 1.0)
}

/** The mobile cell button: takes a cell in hand (the rifle stops), or throws the one in hand. */
export function mobileCellTap() {
  const ph = phase()
  if (!isFightPhase(ph) || ph === RaidPhase.Intro || !canBeHit()) return
  cancelRevive()
  if (U.cellOut && U.cells > 0) {
    throwCell()
    return
  }
  if (U.cells > 0) {
    U.autoFire = false
    equip(true)
  } else callout('NO POWER CELLS - RUN OVER ONE TO PICK IT UP', 1600, RED, false)
}

/** A power cell's burst on a spider bot (thrower and everyone else, Fx.CellBlast): the server
 *  wrecks the bots and drones inside PLAYER.cellBlastRadius. */
export function cellBlastFx(x: number, z: number) {
  const at = Vector3.create(x, 0.4, z)
  explosion(at, 1.7)
  blueSparks(at)
  blueSparks(Vector3.create(x, 1.4, z))
  dust(Vector3.create(x, 0.2, z), 1.4)
}

function throwCell() {
  const ray = cameraRay()
  if (!ray || !myCells.length) return
  OBJ.usedCell = true
  const id = myCells[0]
  // The boss or a bot in the line of the throw (not the pylons)
  const hit = castRay(ray.origin, ray.dir, 55, { noPiles: true })
  const bot = !!hit && hit.target === HitTarget.Minion
  const flat = Vector3.normalize(Vector3.create(ray.dir.x, 0, ray.dir.z))
  const from = Vector3.add(playerPos(), Vector3.create(flat.x * 0.5, 1.45, flat.z * 0.5))
  let to = hit ? hit.point : groundPoint(ray.origin, ray.dir, 35)
  // thrown at the sky or a far wall it still comes down: on the floor below where the aim ends
  if (!hit && to.y > 0.1) to = Vector3.create(to.x, 0.05, to.z)
  spendCell(id)
  // the others see it fly too (guns.ts remoteShot draws the same arc from their view of this guard)
  sendShot(Shot.Cell, from, to, hit ? ShotEnd.Target : ShotEnd.Surface)
  fly('power_cell', from, to, throwMs(from, to), {
    arc: throwArc(from, to, !!hit),
    scale: 0.6,
    linger: 0,
    onLand: () => {
      room.send('throwChunk', { id, hit: !!hit && !bot, bot, part: hit ? hit.part : 0, x: to.x, z: to.z })
      if (bot) cellBlastFx(to.x, to.z)
      else if (hit) {
        explosion(to, 1.3)
        blueSparks(to)
        damageNumber(to, PLAYER.scrapDmg, true)
        callout('OVERLOAD!', 900, GOLD, false)
      } else {
        // on the floor it stays, intact: a lure the spider bots go for (and anyone can pick it up again)
        blueSparks(Vector3.create(to.x, 0.6, to.z))
        dust(Vector3.create(to.x, 0.15, to.z), 0.5)
        callout('CELL ON THE FLOOR - IT LURES THE SPIDER BOTS', 1600, BLUE, false)
      }
    }
  })
  // the pouch is empty: back to the rifle
  if (!myCells.length) equip(false)
}

/** 3: spends a carried cell recharging the rifle (PLAYER.reloadMs, no shooting meanwhile). */
function reload(now: number) {
  if (now < reloadUntil) return
  if (U.ammo >= PLAYER.rifleMag) {
    callout('RIFLE FULLY CHARGED', 1000, BLUE, false)
    return
  }
  if (!myCells.length) {
    callout('NO POWER CELLS - WALK OVER ONE TO PICK IT UP', 1800, RED, false)
    return
  }
  const id = myCells[0]
  OBJ.usedCell = true
  spendCell(id)
  room.send('reload', { id })
  reloadUntil = now + PLAYER.reloadMs
  cue('ui', 'neon', 0.55, 1.5)
  if (!myCells.length) equip(false)
}

// From the moment the hatch shuts over the lift (on the ride down) until the raid is over, the camera
// is locked in first person and the cursor is locked, so the view turns with the mouse; the lobby and
// boarding the lift stay in the guard's own camera (and so does anyone who stayed in the lobby, standing
// on the shut hatch: only the squad, down the shaft below it, is locked). The first-person area
// rides on the player, so it covers them wherever they go (teleports and respawns included); it is
// dropped while flying, where the airspace forces the chase camera.
function firstPersonLock() {
  // (not while parachuting down either: the cinematic camera films the descent)
  const ph = phase()
  const pp = playerPos()
  const ridingDown = inRaid() && liftHatchShut() && inLiftShaft(pp.x, pp.y, pp.z)
  // knocked out when the raid was lost: still third person, looking at themselves on the floor
  const lyingAtEnd = P.downed && ph === RaidPhase.Wipe
  const want = ((inRaid() && isFightPhase(ph)) || ridingDown || lyingAtEnd) && !amFlying() && !U.chuting
  // downed: third person, looking round the fight from where they lie (spectating until revived)
  const mode = P.downed ? CameraType.CT_THIRD_PERSON : CameraType.CT_FIRST_PERSON
  if (firstPerson !== undefined && (!want || CameraModeArea.get(firstPerson).mode !== mode)) {
    engine.removeEntity(firstPerson)
    firstPerson = undefined
  }
  if (want && firstPerson === undefined) {
    firstPerson = engine.addEntity()
    Transform.create(firstPerson, { parent: engine.PlayerEntity })
    CameraModeArea.create(firstPerson, { area: Vector3.create(4, 8, 4), mode })
    if (!isMobile()) PointerLock.getMutable(engine.CameraEntity).isPointerLocked = true
  }
}

export function playerSystem() {
  const now = Date.now()
  const ph = phase()
  firstPersonLock()
  // a fresh count of shots for every raid this guard joins (including reinforcements mid-fight)
  if (inRaid() && !wasInRaid) {
    U.stats.shots = 0
    U.stats.hits = 0
  }
  if (inRaid() && !wasInRaid) {
    U.ammo = PLAYER.rifleMag
    U.cellOut = false
    reloadUntil = 0
  }
  wasInRaid = inRaid()
  // downed: the cells drop (server) and the rifle comes back recharged when they are up again
  if (P.downed && !wasDowned) {
    U.cellOut = false
    reloadUntil = 0
  } else if (!P.downed && wasDowned) U.ammo = PLAYER.rifleMag
  wasDowned = P.downed
  // a cell picked up
  if (U.cells > lastCells && inRaid()) {
    OBJ.gotCells = true
    cue('ui', 'click', 0.5, 1.6)
    toast(
      isMobile()
        ? 'POWER CELL PICKED UP - TAP THE CELL TO HOLD IT'
        : 'POWER CELL PICKED UP - F TO HOLD, THEN CLICK TO THROW OR 1 TO RECHARGE',
      2600
    )
  }
  lastCells = U.cells
  if (reloadUntil && now >= reloadUntil) {
    reloadUntil = 0
    U.ammo = PLAYER.rifleMag
    cue('ui', 'spawn', 0.5, 1.4)
    callout('RIFLE RECHARGED', 1000, GREEN, false)
  }
  U.cooldowns.reload = Math.max(0, reloadUntil - now)
  if (U.cellOut && U.cells === 0) equip(false)
  if (ph !== lastPhase) {
    if (ph === RaidPhase.P1 && canBeHit() && !isMobile()) {
      PointerLock.getMutable(engine.CameraEntity).isPointerLocked = true
    }
    lastPhase = ph
  }
  if (amFlying() || U.chuting) {
    U.hint = ''
    return
  }
  const fighting = isFightPhase(ph) && ph !== RaidPhase.Intro
  const locked = isMobile() || (PointerLock.getOrNull(engine.CameraEntity)?.isPointerLocked ?? false)
  const alive = canBeHit()

  // power cells are picked up just by running over them: gone from the floor at once, and the
  // server is told where this guard stood when they touched it (world.ts claimChunk)
  if (fighting && alive && nearChunkId >= 0 && U.cells + pendingClaims() < PLAYER.cellCarry && now >= cd.grab) {
    cd.grab = now + 100
    const p = playerPos()
    claimChunk(nearChunkId, p)
    room.send('grab', { id: nearChunkId, x: p.x, z: p.z })
  }
  // E: the rifle (or into the jet beside you); F: a power cell in hand
  if (inputSystem.isTriggered(InputAction.IA_PRIMARY, PointerEventType.PET_DOWN) && alive && fighting) {
    if (U.nearJet) tryBoard()
    else equip(false)
  }
  if (inputSystem.isTriggered(InputAction.IA_SECONDARY, PointerEventType.PET_DOWN) && alive && fighting) {
    if (U.cells > 0) equip(true)
    else callout('NO POWER CELLS - WALK OVER ONE TO PICK IT UP', 1600, RED, false)
  }
  // The mouse (once the cursor is locked, on PC: a phone's touches look around) fires the rifle, or
  // throws the cell in hand. 1 only recharges: with a cell in hand it spends it recharging the rifle
  // (the mobile RECHARGE button presses 1). The mobile bullets button toggles the rifle
  // (U.autoFire). After a throw or a recharge the rifle waits until the button is let go.
  const mobile = isMobile()
  const holding = U.cellOut && U.cells > 0
  const click = locked && !mobile
  if (holding && fighting && alive && !U.reviving) {
    if (inputSystem.isTriggered(KEY_FIRE, PointerEventType.PET_DOWN)) {
      reload(now)
      holdFire = true
    }
    if (click && inputSystem.isTriggered(InputAction.IA_POINTER, PointerEventType.PET_DOWN)) {
      throwCell()
      holdFire = true
    }
  }
  const fireDown = (click && inputSystem.isPressed(InputAction.IA_POINTER)) || (U.autoFire && !holding)
  if (!fireDown) holdFire = false
  if (fireDown && fighting && alive && !holding && !U.reviving) {
    if (!holdFire && now >= cd.rivet && now >= reloadUntil) {
      const weak = U.ammo <= 0
      cd.rivet = now + (weak ? PLAYER.rifleLowRateMs : PLAYER.rivetRateMs)
      fireRifle(weak)
      if (!weak) {
        U.ammo--
        if (U.ammo === 0) {
          callout(
            U.cells > 0 ? (mobile ? 'RIFLE OUT OF POWER! TAP THE CELL, THEN RECHARGE' : 'RIFLE OUT OF POWER! F, THEN 1 TO RECHARGE') : 'RIFLE OUT OF POWER! PICK UP A POWER CELL',
            2600,
            RED
          )
          cue('ui', 'neon', 0.5, 0.7)
        }
      }
    }
  }
  U.cooldowns.rivet = Math.max(0, cd.rivet - now)
  U.hint = !fighting || !alive
    ? ''
    : U.reviving
      ? `REVIVING ${U.reviveName.toUpperCase()} - KEEP HOLDING ${mobile ? 'REVIVE' : '4'}`
    : U.reviveName
      ? mobile
        ? `HOLD REVIVE TO REVIVE ${U.reviveName.toUpperCase()}`
        : `HOLD 4 TO REVIVE ${U.reviveName.toUpperCase()}`
    : U.nearJet
      ? mobile
        ? 'TAP BOARD TO FLY THE JET'
        : 'E - BOARD THE JET'
      : reloadUntil
        ? 'RECHARGING THE RIFLE...'
        : U.cellOut
          ? mobile
            ? 'TAP THE CELL TO THROW IT   RECHARGE BESIDE IT   BULLETS FOR THE RIFLE'
            : 'CLICK - THROW THE CELL (AT THE ROGUE AI, OR AT THE BOTS)   1 - RECHARGE   E - RIFLE'
          : U.ammo <= 0
            ? U.cells > 0
              ? mobile
                ? 'RIFLE OUT OF POWER - TAP THE CELL, THEN RECHARGE'
                : 'RIFLE OUT OF POWER - F, THEN 1 TO RECHARGE'
              : 'RIFLE OUT OF POWER - PICK UP A POWER CELL'
            : U.ammo <= 15 && U.cells > 0
              ? `RIFLE POWER LOW (${U.ammo}) - ${mobile ? 'TAP THE CELL, THEN RECHARGE' : 'F, THEN 1 TO RECHARGE'}`
              : ''
  if (!locked && fighting && alive && !isMobile()) U.hint = 'CLICK TO AIM (LOCK THE CURSOR)'
}

