// Reviving a downed teammate. A downed guard lies in a green ring (world.ts draws it for everyone)
// until a teammate revives them; there are no lives and no timed respawn. Standing in the ring brings
// up the revive button (actions.tsx). Holding revive (4; the mobile button presses it while held)
// puts the heal box in hand instead of the rifle (guns.ts, and the others see it: `equip` heal) and
// counts PLAYER.reviveMs down on the button; at the end the server is asked to stand them up
// (`revive`, which it allows only once the heal box has been out that long).
//
// The revive stops, and the rifle comes back, when the key is let go, when E or F switches to the
// rifle or a power cell (on a phone: the bullets or cell button, player.ts), when the reviver leaves
// the ring, or when the downed guard is up again. After that the key must be let go before a new
// revive starts.
import { InputAction, PointerEventType, inputSystem } from '@dcl/sdk/ecs'
import { PLAYER, PlayerState, RaidPhase, isFightPhase } from '../shared/config'
import { room } from '../shared/messages'
import { cue } from './audio'
import { canBeHit } from './combat'
import { KEY_REVIVE, amFlying, flatDist, me, phase, playerPos, roster } from './core'
import { GREEN, U, callout } from './ui-state'

let target = ''
let since = 0
/** stopped by something other than letting go of the key: no new revive until it is let go */
let blocked = false

/** Stops reviving: the heal box goes back and the rifle comes out again. */
export function cancelRevive() {
  if (!U.reviving) return
  U.reviving = false
  target = ''
  blocked = true
  room.send('equip', { cell: false, heal: false })
}

function startRevive(address: string) {
  U.reviving = true
  target = address
  since = Date.now()
  // the heal box replaces whatever was in hand (a power cell goes back in the pouch)
  U.cellOut = false
  U.autoFire = false
  room.send('equip', { cell: false, heal: true })
  cue('ui', 'click', 0.5, 1.2)
}

export function reviveSystem() {
  const ph = phase()
  const can = isFightPhase(ph) && ph !== RaidPhase.Intro && canBeHit() && !amFlying() && !U.chuting
  const pp = playerPos()
  const list = roster()?.list ?? []
  // the nearest downed teammate whose ring this guard stands in
  let near: { address: string; name: string } | null = null
  let best = Infinity
  if (can) {
    for (const m of list) {
      if (m.state !== PlayerState.Downed || m.address === me.address) continue
      const d = flatDist(pp, m.x, m.z)
      if (d < PLAYER.reviveRadius && d < best) {
        best = d
        near = { address: m.address, name: m.name }
      }
    }
  }
  const held = inputSystem.isPressed(KEY_REVIVE)
  if (!held) blocked = false

  if (U.reviving) {
    const t = list.find((m) => m.address === target)
    const inRing = can && !!t && t.state === PlayerState.Downed && flatDist(pp, t.x, t.z) < PLAYER.reviveRadius
    const switched = inputSystem.isTriggered(InputAction.IA_PRIMARY, PointerEventType.PET_DOWN) || inputSystem.isTriggered(InputAction.IA_SECONDARY, PointerEventType.PET_DOWN)
    if (!held) {
      U.reviving = false
      target = ''
      room.send('equip', { cell: false, heal: false })
    } else if (switched || !inRing) cancelRevive()
    else if (Date.now() - since >= PLAYER.reviveMs) {
      room.send('revive', { target })
      callout(`${t?.name ?? 'GUARD'} IS BACK ON THEIR FEET!`, 1800, GREEN)
      cancelRevive()
    }
  } else if (held && !blocked && near) startRevive(near.address)

  const shown = U.reviving ? list.find((m) => m.address === target) : near
  U.reviveName = shown ? shown.name : ''
  U.reviveLeft = U.reviving ? Math.max(0, PLAYER.reviveMs - (Date.now() - since)) : 0
  U.reviveProgress = U.reviving ? 1 - U.reviveLeft / PLAYER.reviveMs : 0
}
