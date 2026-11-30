// Client bootstrap: build the foundry, wire server events and register systems in order.
import { engine } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import { Fx, Shot, ShotEnd, room } from '../shared/messages'
import { attacksSystem, createAttacks, grabbedFx } from './attacks'
import { bossSystem, coreWorld, createBoss } from './boss'
import { cinematicsSystem, filmDowned, setupCinematics } from './cinematics'
import { combatHooks, combatSystem, heal, revived } from './combat'
import { clockSystem, flatDist, identitySystem, inRaid, me, playerPos } from './core'
import { createElevator, elevatorSystem } from './elevator'
import { createFactory, factorySystem, onFactoryDestroyed, onFactoryHit, onWallBreach } from './factory'
import { flightSystem, setupFlight } from './flight'
import { dropRifle, gunsSystem, remoteShot, setupGuns } from './guns'
import { healthBarsSystem } from './healthbars'
import { hudSystem, setupHud } from './hud'
import { touchControlsSystem } from './actions'
import { minionDied, minionsSystem } from './minions'
import { createNpc, npcSystem, radioLine } from './npc'
import { chairsSystem, createChairs } from './chairs'
import { cellBlastFx, playerSystem, setupPlayer } from './player'
import { reviveSystem } from './revive'
import { audioSystem, setupAudio } from './audio'
import { lightningSystem } from './lightning'
import { createOcean, oceanSystem } from './ocean'
import { setupSky, skySystem } from './sky'
import { BLUE, GOLD, GREEN, RED, U, callout, toast } from './ui-state'
import { blueSparks, empBlast, explosion, healBurst, vfxSystem } from './vfx'
import { createWorld, pileDestroyed, pileEaten, worldSystem } from './world'

export function initClient() {
  setupSky()
  createOcean()
  createBoss()
  createAttacks()
  createWorld()
  createFactory()
  createElevator()
  createNpc()
  createChairs()
  setupPlayer()
  setupFlight()
  setupGuns()
  setupCinematics()
  setupHud()
  // downed on foot: the rifle drops, the knock-out plays, the camera films it from behind them
  combatHooks.downed = () => {
    dropRifle()
    filmDowned()
  }
  setupAudio()

  room.onMessage('fx', (d) => {
    try {
      switch (d.kind as Fx) {
        case Fx.PileDestroyed:
          pileDestroyed(d.a)
          break
        case Fx.PileEaten:
          pileEaten(d.a)
          if (d.s) toast(`THE ROGUE AI DRAINED A PYLON AND REPAIRED ${d.s}`)
          break
        case Fx.MinionDied:
          minionDied(Number(d.s) || -1, d.x, d.z, d.a, d.s === 'boom')
          break
        case Fx.PlayerDowned:
          if (d.s !== me.address) toast(isMobile() ? 'A GUARD IS DOWN - HOLD REVIVE IN THEIR GREEN RING' : 'A GUARD IS DOWN - HOLD 4 IN THEIR GREEN RING TO REVIVE THEM')
          break
        case Fx.PlayerRevived:
          if (d.s === me.address) revived(d.a === 0)
          break
        case Fx.BossStagger:
          // a power cell's EMP: the core's force fields are down for a few seconds
          empBlast(coreWorld())
          callout(`EMP BY ${d.s.toUpperCase()}! SHIELD DOWN - SHOOT THE CORE`, 2400, BLUE)
          break
        case Fx.FeastBroken:
          callout('DRAIN INTERRUPTED!', 1800, GREEN)
          break
        case Fx.ArmorBroken:
          callout('SHIELD DOWN!', 2000, BLUE)
          blueSparks(playerPos())
          break
        case Fx.Joined:
          if (d.s !== me.name) toast(`${d.s} JOINED THE SQUAD (${d.a})`)
          break
        case Fx.WallBreach:
          onWallBreach()
          break
        case Fx.FactoryHit:
          onFactoryHit(d.x, d.y, d.z)
          break
        case Fx.FactoryDestroyed:
          onFactoryDestroyed()
          callout('THE FACTORY IS GONE', 4000, RED)
          break
        case Fx.PlaneDown:
          if (d.s !== me.address) explosion(Vector3.create(d.x, d.y, d.z), 2)
          break
        case Fx.Boarded:
          if (d.s !== me.address) toast('A GUARD TOOK OFF IN A JET')
          break
        case Fx.Radio:
          radioLine(d.s)
          break
        case Fx.Grabbed:
          // someone else caught in the claw: drawn in it (attacks.ts)
          if (d.s !== me.address) grabbedFx(d.s, d.a)
          break
        case Fx.CellBlast:
          // a power cell burst on a spider bot (the thrower drew their own already)
          if (d.s !== me.address) cellBlastFx(d.x, d.z)
          break
      }
    } catch (e) {
      console.error('[CLIENT] fx failed', e)
    }
  })
  // every other guard's shots and throws, to draw (guns.ts)
  room.onMessage('fired', (d) => {
    try {
      remoteShot(d.s, d.w as Shot, Vector3.create(d.ox, d.oy, d.oz), Vector3.create(d.tx, d.ty, d.tz), d.end as ShotEnd)
    } catch (e) {
      console.error('[CLIENT] fired failed', e)
    }
  })
  room.onMessage('results', (d) => {
    U.results = { ms: d.ms, record: d.record, rows: [...d.rows], until: Date.now() + 16000 }
  })

  let posAcc = 0
  engine.addSystem(identitySystem, 1000)
  engine.addSystem(clockSystem, 999)
  engine.addSystem(bossSystem, 900)
  engine.addSystem(minionsSystem, 890)
  engine.addSystem(attacksSystem, 880)
  engine.addSystem(worldSystem, 870)
  engine.addSystem(factorySystem, 868)
  engine.addSystem(elevatorSystem, 866)
  engine.addSystem(npcSystem, 864)
  engine.addSystem(chairsSystem, 863)
  engine.addSystem(combatSystem, 860)
  engine.addSystem(flightSystem, 856)
  engine.addSystem(reviveSystem, 852) // before playerSystem: E / F that stop a revive also switch items there
  engine.addSystem(playerSystem, 850)
  engine.addSystem(gunsSystem, 846)
  engine.addSystem(healthBarsSystem, 845) // after flightSystem, which places the other guards' jets
  engine.addSystem(cinematicsSystem, 840)
  engine.addSystem(skySystem, 830)
  engine.addSystem(vfxSystem, 820)
  engine.addSystem(lightningSystem, 818)
  engine.addSystem(hudSystem, 810)
  engine.addSystem(touchControlsSystem, 809)
  engine.addSystem(audioSystem, 805)
  // after everything else, like smart-item scripts
  engine.addSystem(oceanSystem, 0)
  engine.addSystem((dt) => {
    posAcc += dt
    if (posAcc < 1) return
    posAcc = 0
    if (!inRaid()) return
    const p = playerPos()
    room.send('pos', { x: p.x, y: p.y, z: p.z })
  }, 800)
}
