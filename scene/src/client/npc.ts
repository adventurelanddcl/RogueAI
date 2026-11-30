// Dr. Jay, the foundry scientist in the control room: briefs arriving guards, points at the lift
// and talks to the squad over the radio during the fight.
import { AvatarNametag, AvatarShape, Billboard, BillboardMode, Entity, TextShape, Transform, engine } from '@dcl/sdk/ecs'
import { Color3, Color4, Vector3 } from '@dcl/sdk/math'
import { JAY_ID, RaidPhase, SCIENTIST } from '../shared/config'
import { eul, flatDist, inRaid, islandRoot, phase, playerPos, raid, serverNow } from './core'
import { U } from './ui-state'

let npc: Entity
let bubble: Entity
let lineIdx = 0
let nextLine = 0
let nextPoint = 0
let stamp = 0

const LOBBY_LINES = [
  'Security! Over here!',
  'The factory AI has gone rogue.',
  'Look through the glass. That glowing core is hunting for a body.',
  'If it finishes building one, it will tear this whole factory apart.',
  'Step onto the lift and ride it down to the assembly floor. Stop it before it wakes up!'
]

export function createNpc() {
  npc = engine.addEntity()
  Transform.create(npc, { parent: islandRoot(), position: Vector3.create(SCIENTIST.x, SCIENTIST.y, SCIENTIST.z), rotation: eul(0, 180, 0) })
  AvatarShape.create(npc, {
    id: JAY_ID,
    // no native name tag (the Explorer would print the last 4 characters of the id after it):
    // the name is shown on a label plate instead (AvatarNametag below)
    name: '',
    bodyShape: 'urn:decentraland:off-chain:base-avatars:BaseMale',
    skinColor: Color3.create(0.62, 0.45, 0.34),
    hairColor: Color3.create(0.12, 0.1, 0.1),
    eyeColor: Color3.create(0.2, 0.35, 0.3),
    wearables: [
      'urn:decentraland:off-chain:base-avatars:eyebrows_00',
      'urn:decentraland:off-chain:base-avatars:mouth_00',
      'urn:decentraland:off-chain:base-avatars:eyes_00',
      // a white shirt (a free base wearable)
      'urn:decentraland:off-chain:base-avatars:f_white_shirt',
      'urn:decentraland:off-chain:base-avatars:brown_pants',
      'urn:decentraland:off-chain:base-avatars:classic_shoes',
      'urn:decentraland:off-chain:base-avatars:short_hair'
    ],
    emotes: [],
    expressionTriggerId: '',
    expressionTriggerTimestamp: 0
  })
  AvatarNametag.create(npc, {
    label: 'Dr. Jay',
    labelColor: Color3.create(0.85, 0.97, 1),
    backgroundColor: Color3.create(0.04, 0.12, 0.16),
    borderColor: Color3.create(0.2, 0.85, 1)
  })
  bubble = engine.addEntity()
  Transform.create(bubble, { parent: islandRoot(), position: Vector3.create(SCIENTIST.x, SCIENTIST.y + 3.0, SCIENTIST.z) })
  Billboard.create(bubble, { billboardMode: BillboardMode.BM_Y })
  TextShape.create(bubble, {
    text: '',
    fontSize: 1.6,
    width: 6,
    textWrapping: true,
    textColor: Color4.create(1, 1, 1, 1),
    outlineColor: Color3.Black(),
    outlineWidth: 0.2
  })
}

function say(text: string, ms = 4200, subtitle = true) {
  TextShape.getMutable(bubble).text = text
  if (subtitle) {
    U.subtitle = text
    U.subtitleUntil = Date.now() + ms
  }
}

function emote(id: string) {
  const a = AvatarShape.getMutable(npc)
  stamp++
  a.expressionTriggerId = id
  a.expressionTriggerTimestamp = stamp
}

// the foundry destroyed: Dr. Jay at the observation window, crying, the ruin behind him (filmed by
// the collapse cinematic; he stands at the west end of the window, clear of the last wall's fall)
const MOURN = { x: 65.0, z: 29.0 }
let mourning = false

export function jayMourn(on: boolean) {
  if (on === mourning) return
  mourning = on
  const at = on ? MOURN : SCIENTIST
  Transform.getMutable(npc).position = Vector3.create(at.x, SCIENTIST.y, at.z)
  Transform.getMutable(bubble).position = Vector3.create(at.x, SCIENTIST.y + 3.0, at.z)
  if (on) {
    emote('cry')
    nextPoint = Date.now() + 6000
    say('No... no, no... the factory... it is all gone.', 4500, false)
  }
}

/** Radio call from the server (story beats). */
export function radioLine(text: string) {
  U.subtitle = text
  U.subtitleUntil = Date.now() + 5200
  TextShape.getMutable(bubble).text = text
}

export function npcSystem() {
  const now = Date.now()
  const ph = phase()
  const near = flatDist(playerPos(), SCIENTIST.x, SCIENTIST.z) < 22 && playerPos().y > 10
  if (mourning && ph !== RaidPhase.Wipe) jayMourn(false)
  if (ph === RaidPhase.Countdown) {
    const r = raid()
    const secs = r ? Math.max(0, Math.ceil((r.phaseEnd - serverNow()) / 1000)) : 0
    if (now > nextLine) {
      nextLine = now + 1000
      say(inRaid() ? `Doors close in ${secs}! Hold on tight.` : `Elevator leaves in ${secs}! Get in if you are going!`, 1100, near)
    }
    if (now > nextPoint) {
      nextPoint = now + 3200
      emote('assets/animations/scientist_point_emote.glb')
    }
    return
  }
  if (ph === RaidPhase.Lobby && now > nextLine) {
    nextLine = now + 4600
    say(LOBBY_LINES[lineIdx % LOBBY_LINES.length], 4500, near)
    if (lineIdx % LOBBY_LINES.length === 0) emote('wave')
    if (lineIdx % LOBBY_LINES.length === LOBBY_LINES.length - 1) emote('assets/animations/scientist_point_emote.glb')
    lineIdx++
  }
  if ((ph === RaidPhase.Victory || ph === RaidPhase.Wipe) && now > nextPoint) {
    nextPoint = now + 6000
    emote(ph === RaidPhase.Victory ? 'clap' : 'cry')
  }
}
