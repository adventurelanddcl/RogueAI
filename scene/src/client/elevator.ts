// The lift from the control room down to the assembly floor: a pad set in the control-room floor right
// in front of the spawn. Stepping onto it joins the squad; when the countdown ends it sinks down its
// shaft with everyone on it, and a hatch slides shut over the floor opening behind it so nobody else
// can jump in (it opens again as the pad comes back up). At the bottom a doorway leads into the hall;
// its doors shut when the round starts, with the squad set down inside, so nobody can leave the arena,
// and open again for the next raid. Anyone who makes it down the shaft some other way while a raid is
// on (jumping in behind the lift before the hatch shuts, or off its edge) joins the squad too and is set
// down in the hall with it, rather than being shut in the shaft. All of it is animated from the synced
// Elevator state.
import {
  Billboard,
  BillboardMode,
  ColliderLayer,
  EasingFunction,
  Entity,
  GltfContainer,
  TextShape,
  Transform,
  TriggerArea,
  Tween,
  engine,
  triggerAreaEventsSystem
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { ELEVATOR, ELEVATOR_TIMING, ElevatorState, INTRO_FLY, LIFT_DOOR, RaidPhase, SPAWN, inCabin, inLiftShaft, isFightPhase } from '../shared/config'
import { room } from '../shared/messages'
import { freezeFor } from './combat'
import { elevator, inRaid, islandRoot, me, movePlayer, phase, playerPos, raid, serverNow } from './core'
import { GOLD, U, callout } from './ui-state'
import { sfx } from './audio'
import { MODEL } from './vfx'

// solid, and on the pointer layer too so the third-person camera does not pass through
const SOLID = ColliderLayer.CL_PHYSICS | ColliderLayer.CL_POINTER
// hatch leaves (lift_hatch, 2.3 m wide each): tops just under the floor, so when open (slid under the
// floor beside the opening) they are hidden inside the floor slab
const HATCH_W = 2.3
const HATCH_Y = ELEVATOR.topY - 0.02
// hall doors (elevator_door leaves, 2.6 m wide): closed they meet over the 5 m doorway
const DOOR_HALF = 1.25
const DOOR_SLIDE = 2.5

let pad: Entity
/** the departure countdown, lying on the pad inside its glowing ring */
let padCount: Entity
const hatch: Entity[] = []
const doors: Entity[] = []
let sign: Entity
let riding = false
let inZone = false
let lastTry = 0
let lastPhase = RaidPhase.Lobby
let lastElState = -1
let hatchShut = 0
let doorOpen = 1
let doorWant = 1
let enteredAt = 0
/** when this guard (not on the squad) was first found down the shaft during a raid; 0 = not there */
let shaftSince = 0
// which leg of its trip the pad's tween was last started for (see padMotion)
let padLeg = ''

const ease = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t))

export function createElevator() {
  pad = engine.addEntity()
  Transform.create(pad, { parent: islandRoot(), position: Vector3.create(ELEVATOR.x, ELEVATOR.topY, ELEVATOR.z) })
  GltfContainer.create(pad, { src: MODEL('lift_pad'), visibleMeshesCollisionMask: SOLID, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
  // 10 to 0 until the lift goes, flat on the pad inside the glowing ring at its centre (1.5 m across
  // inside) and riding with it; read from the spawn side (south), so its top points north (+Z)
  padCount = engine.addEntity()
  Transform.create(padCount, { parent: pad, position: Vector3.create(0, 0.06, 0), rotation: Quaternion.fromEulerDegrees(90, 0, 0) })
  TextShape.create(padCount, { text: '', fontSize: 8, textColor: Color4.create(0.6, 0.95, 1, 1), outlineColor: Color3.Black(), outlineWidth: 0.12 })
  for (const sx of [-1, 1]) {
    const h = engine.addEntity()
    // both leaves the same way round: the texture repeats a whole number of times across a leaf, so
    // shut, the pattern runs on unbroken across the seam and the two read as one plate
    Transform.create(h, { parent: islandRoot(), position: Vector3.create(ELEVATOR.x + sx * HATCH_W * 1.5, HATCH_Y, ELEVATOR.z) })
    GltfContainer.create(h, { src: MODEL('lift_hatch'), visibleMeshesCollisionMask: SOLID, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    hatch.push(h)
    const d = engine.addEntity()
    Transform.create(d, { parent: islandRoot(), position: Vector3.create(LIFT_DOOR.x + sx * (DOOR_HALF + DOOR_SLIDE), 0, LIFT_DOOR.z) })
    GltfContainer.create(d, { src: MODEL('elevator_door'), visibleMeshesCollisionMask: SOLID, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    doors.push(d)
  }
  sign = engine.addEntity()
  Transform.create(sign, { parent: islandRoot(), position: Vector3.create(ELEVATOR.x, ELEVATOR.topY + 4.6, ELEVATOR.z) })
  Billboard.create(sign, { billboardMode: BillboardMode.BM_Y })
  TextShape.create(sign, { text: 'LIFT', fontSize: 3, textColor: Color4.create(0.6, 0.95, 1, 1), outlineColor: Color3.Black(), outlineWidth: 0.2 })

  // standing on the pad at the top = volunteering for the squad
  const zone = engine.addEntity()
  Transform.create(zone, {
    parent: islandRoot(),
    position: Vector3.create(ELEVATOR.x, ELEVATOR.topY + 1.5, ELEVATOR.z),
    scale: Vector3.create(ELEVATOR.half * 2 - 0.3, 3, ELEVATOR.half * 2 - 0.3)
  })
  TriggerArea.setBox(zone, ColliderLayer.CL_MAIN_PLAYER)
  triggerAreaEventsSystem.onTriggerEnter(zone, () => {
    inZone = true
    tryJoin()
  })
  triggerAreaEventsSystem.onTriggerExit(zone, () => {
    inZone = false
    const el = elevator()
    if (inRaid() && phase() === RaidPhase.Countdown && el && el.state === ElevatorState.TopOpen) {
      room.send('leave', { reason: 1 })
      callout('YOU STEPPED OFF THE LIFT', 1500, GOLD, false)
    }
  })
}

/** The hatch over the shaft is fully shut (the pad is on its way down, riders below the floor). */
export function liftHatchShut() {
  return hatchShut >= 1
}

/** Asks to join the squad, saying where this guard is (the server's view of the avatar lags). */
function sendJoin() {
  lastTry = Date.now()
  const p = playerPos()
  room.send('join', { name: me.name, x: p.x, y: p.y, z: p.z })
}

function tryJoin() {
  const ph = phase()
  const el = elevator()
  if (!me.ready || inRaid() || !el || el.state !== ElevatorState.TopOpen) return
  if (ph === RaidPhase.Victory || ph === RaidPhase.Wipe || ph === RaidPhase.Descent) return
  sendJoin()
}

/** Height of the pad's top for the current elevator state. */
function padY(state: ElevatorState, since: number) {
  const T = ELEVATOR_TIMING
  const top = ELEVATOR.topY
  const bot = ELEVATOR.bottomY
  switch (state) {
    case ElevatorState.TopOpen:
    case ElevatorState.Closing:
      return top
    case ElevatorState.Descending:
      return top + (bot - top) * ease(since / T.rideMs)
    case ElevatorState.BottomOpen:
      return bot
    case ElevatorState.Returning:
      if (since < T.closeMs) return bot
      return bot + (top - bot) * ease((since - T.closeMs) / T.rideMs)
  }
  return top
}

/** The pad moves on a tween, run smoothly by the renderer, so the guards standing on it ride it down
 *  (and back up) as on any moving platform. A new tween for each leg of the trip, from wherever the pad
 *  is now (a guard arriving mid-ride joins it there); parked, it just sits at the top or bottom. */
function padMotion(state: ElevatorState, t0: number, since: number, y: number) {
  const T = ELEVATOR_TIMING
  const up = state === ElevatorState.Returning && since >= T.closeMs
  const moving = state === ElevatorState.Descending || up
  const leg = `${state}:${t0}:${up ? 1 : 0}`
  if (leg === padLeg) return
  padLeg = leg
  const at = Vector3.create(ELEVATOR.x, y, ELEVATOR.z)
  Tween.deleteFrom(pad)
  Transform.getMutable(pad).position = at
  if (!moving) return
  const left = state === ElevatorState.Descending ? T.rideMs - since : T.rideMs - (since - T.closeMs)
  if (left < 60) return
  const end = Vector3.create(ELEVATOR.x, state === ElevatorState.Descending ? ELEVATOR.bottomY : ELEVATOR.topY, ELEVATOR.z)
  // from a standstill an ease in and out (the pad's path, padY); joined part way, just easing out
  const fresh = left > T.rideMs - 120
  Tween.create(pad, {
    duration: left,
    easingFunction: fresh ? EasingFunction.EF_EASEQUAD : EasingFunction.EF_EASEOUTQUAD,
    mode: Tween.Mode.Move({ start: at, end })
  })
}

/** Into the hall: set down just inside the lift's doorway, the doors behind, facing the arena (at the
 *  start of the round, or a reinforcement arriving). Retried each second while the guard is still in
 *  the shaft: a teleport sent while the ride's timed move is finishing is dropped. */
function enterHall() {
  if (Date.now() - enteredAt < 1000) return
  enteredAt = Date.now()
  void movePlayer({
    newRelativePosition: Vector3.create(LIFT_DOOR.x + (Math.random() - 0.5) * 5, 0.3, LIFT_DOOR.enterZ + Math.random() * 1.2),
    cameraTarget: Vector3.create(70, 5, 64),
    avatarTarget: Vector3.create(70, 0.3, 64)
  })
}

/** In the lift shaft or the passage to the doorway (below the control room, outside the hall). */
function inShaft(p: Vector3) {
  return inLiftShaft(p.x, p.y, p.z)
}

/** A raid is under way: from the countdown to the end of the jet stage. */
function raidOn(ph: RaidPhase) {
  return ph >= RaidPhase.Countdown && ph <= RaidPhase.P3
}

export function elevatorSystem(dt: number) {
  const el = elevator()
  if (!el) return
  const since = serverNow() - el.t0
  const y = padY(el.state as ElevatorState, since)
  padMotion(el.state as ElevatorState, el.t0, since, y)
  if (el.state !== lastElState) {
    if (lastElState >= 0 && (el.state === ElevatorState.Descending || el.state === ElevatorState.Returning)) {
      sfx('lift', Vector3.create(ELEVATOR.x, y + 1, ELEVATOR.z), 0.9)
    }
    lastElState = el.state
  }

  // the hatch shuts over the opening once the pad (and the riders' heads) have dropped below it, and
  // opens as it comes back up
  const shut = Math.min(1, Math.max(0, (ELEVATOR.topY - 2.6 - y) / 1.2))
  if ((shut > 0 && hatchShut === 0) || (shut < 1 && hatchShut === 1)) sfx('door', Vector3.create(ELEVATOR.x, ELEVATOR.topY, ELEVATOR.z), 0.8, 0.85)
  hatchShut = shut
  hatch.forEach((h, i) => {
    const sx = i === 0 ? -1 : 1
    Transform.getMutable(h).position = Vector3.create(ELEVATOR.x + sx * (HATCH_W / 2 + (1 - shut) * HATCH_W), HATCH_Y, ELEVATOR.z)
  })

  // the hall doors: open between raids, shut from the start of the round until it is over (held open
  // at its start until the assembly shot's camera has flown out through them)
  const ph = phase()
  const rs = raid()
  const filming = ph === RaidPhase.Intro && rs !== undefined && rs !== null && serverNow() - Number(rs.phaseStart) < INTRO_FLY.doorHoldMs
  const want = ph === RaidPhase.Lobby || ph === RaidPhase.Countdown || ph === RaidPhase.Descent || filming ? 1 : 0
  if (want !== doorWant) {
    doorWant = want
    sfx('door', Vector3.create(LIFT_DOOR.x, 2, LIFT_DOOR.z), 1, 0.8)
  }
  doorOpen = want > doorOpen ? Math.min(1, doorOpen + dt * 0.8) : Math.max(0, doorOpen - dt * 0.8)
  const o = ease(doorOpen)
  doors.forEach((d, i) => {
    const sx = i === 0 ? -1 : 1
    Transform.getMutable(d).position = Vector3.create(LIFT_DOOR.x + sx * (DOOR_HALF + o * DOOR_SLIDE), 0, LIFT_DOOR.z)
  })

  const pp = playerPos()
  const insideTop = inCabin(pp.x, pp.y, pp.z, true)
  if (inZone && !inRaid() && Date.now() - lastTry > 2000) tryJoin()
  // fell down the shaft (not on the squad) while a raid is on: they join it, and are set down in the
  // hall with everyone else (below), instead of being shut in down there
  const strayed = me.ready && !inRaid() && raidOn(ph) && inShaft(pp)
  if (strayed && Date.now() - lastTry > 1500) sendJoin()
  // still not on it 6 s later (the squad is full): lifted back up to the control room
  if (!strayed) shaftSince = 0
  else if (!shaftSince) shaftSince = Date.now()
  else if (Date.now() - shaftSince > 6000) {
    shaftSince = 0
    void movePlayer({ newRelativePosition: Vector3.create(ELEVATOR.x, ELEVATOR.topY + 0.2, SPAWN.z - 0.5), cameraTarget: Vector3.create(70, 15, 40) })
    callout('THE SQUAD IS FULL', 1800, GOLD, false)
  }

  // on the pad as it closes without being on the squad (a late arrival, or one who stepped off and
  // back on): they ride down with it and join (if the squad is full, the shaft check below lifts them
  // back up)
  if (el.state === ElevatorState.Closing && insideTop && !inRaid() && raidOn(ph) && me.ready && Date.now() - lastTry > 1000) sendJoin()
  // ride: members on the pad go down with it
  if (el.state === ElevatorState.Descending && inRaid() && insideTop && !riding) {
    // they just stand on the pad as it sinks (it carries them like any moving platform); a timed move
    // down the shaft made their avatars walk on the spot all the way down
    riding = true
    freezeFor('elevator', true)
  }
  if (riding && el.state !== ElevatorState.Descending) {
    riding = false
    freezeFor('elevator', false)
  }
  // once the round is on, a guard of the squad in the shaft is set down in the hall (the doors are
  // shut): the squad at the start of the round, reinforcements when they arrive
  if (inRaid() && isFightPhase(ph) && !riding && inShaft(pp)) enterHall()

  // countdown sign and HUD
  const r = raid()
  let text = 'LIFT\nTO ASSEMBLY FLOOR'
  if (ph === RaidPhase.Countdown && r) {
    const secs = Math.max(0, Math.ceil((r.phaseEnd - serverNow()) / 1000))
    text = `DEPARTS IN ${secs}\n${r.players} GUARD${r.players === 1 ? '' : 'S'} ABOARD`
  } else if (el.state === ElevatorState.TopOpen && el.departAt > 0) {
    text = `REINFORCEMENTS\nDEPART IN ${Math.max(0, Math.ceil((el.departAt - serverNow()) / 1000))}`
  } else if (el.state !== ElevatorState.TopOpen) text = 'LIFT IN USE'
  else if (ph !== RaidPhase.Lobby) text = 'SQUAD NEEDS BACKUP\nSTEP ON TO JOIN'
  else text = 'STEP ON THE LIFT\nTO JOIN THE SQUAD'
  // (read first: a write every frame would resend the text every frame)
  if (TextShape.get(sign).text !== text) TextShape.getMutable(sign).text = text
  // on the pad: the seconds left until it goes (the squad's countdown, or a reinforcement trip), 0 while
  // its doors close, nothing once it is on its way
  let count = ''
  if (el.state === ElevatorState.TopOpen && el.departAt > 0) count = `${Math.max(0, Math.ceil((el.departAt - serverNow()) / 1000))}`
  else if (el.state === ElevatorState.Closing) count = '0'
  if (TextShape.get(padCount).text !== count) TextShape.getMutable(padCount).text = count
  U.inRing = inZone

  // the round starts: the squad steps through the doorway into the hall as the doors shut behind them;
  // after the raid everyone returns upstairs
  if (ph !== lastPhase) {
    const prev = lastPhase
    lastPhase = ph
    if (ph === RaidPhase.Intro && inRaid()) enterHall()
    if (ph === RaidPhase.Lobby && (prev === RaidPhase.Victory || prev === RaidPhase.Wipe) && pp.y < 9) {
      void movePlayer({
        newRelativePosition: Vector3.create(SPAWN.x + (Math.random() - 0.5) * 6, SPAWN.y, SPAWN.z + (Math.random() - 0.5) * 2),
        cameraTarget: Vector3.create(70, 12, 60)
      })
    }
  }
}
