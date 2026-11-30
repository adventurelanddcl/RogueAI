// Health bars over the other guards: one glowing green bar that empties from the right,
// turned to face whoever looks at it. On foot the bar rides just above a guard's name tag;
// in a jet (their avatar is hidden, flight.ts hideSystem) it floats over the jet as this client draws it.
// Downed guards and anyone outside a fight show none.
//
// HP is kept by each client (combat.ts), so each guard also reports their own here: `health`, a 0-100
// figure (their jet's hull while flying, else their own HP) that the server puts in the Roster.
import {
  AvatarAnchorPointType,
  AvatarAttach,
  Billboard,
  BillboardMode,
  Entity,
  Material,
  MeshRenderer,
  PlayerIdentityData,
  Transform,
  VisibilityComponent,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Vector3 } from '@dcl/sdk/math'
import { PLANE, PLAYER, PlayerState, isFightPhase } from '../shared/config'
import { room } from '../shared/messages'
import { P } from './combat'
import { amFlying, me, myRosterEntry, phase, roster } from './core'
import { hideAlso, remotePlaneMuzzle } from './flight'
import { U } from './ui-state'

// the bar: size (metres) and colours
const BAR_WIDTH = 1.41
const BAR_HEIGHT = 0.1
const BAR_FULL = Color4.create(0.2, 0.9, 0.35, 0.95)
const BAR_FULL_GLOW = Color3.create(0.15, 0.8, 0.3)
/** the HUD's low-health red (hud.tsx), from LOW_AT% down */
const BAR_LOW = Color4.create(1, 0.35, 0.2, 0.95)
const BAR_LOW_GLOW = Color3.create(0.9, 0.25, 0.1)
const LOW_AT = 35
/** the part that is gone: dark and nearly opaque, so the bar still reads as a bar out in the world */
const BAR_EMPTY = Color4.create(0.1, 0.1, 0.12, 0.8)
/** how far the bar sits above the name tag's anchor (on foot: clear of the name itself, which 0.4 m
 *  was not), and above the jet's body */
const TAG_LIFT = 0.8
const JET_LIFT = 1.0

type Mode = 'off' | 'tag' | 'jet'
type Bar = {
  /** rides the guard's name tag (AvatarAttach) */
  tag: Entity
  /** placed over their jet each frame */
  jet: Entity
  /** the bar itself, under one of the two: billboarded, its two halves its children */
  bar: Entity
  /** the health that is left (green, from the left edge) and the health that is gone (dark, to the
   *  right edge), side by side: stacked, the two see-through colours would mix and look faint */
  fill: Entity
  rest: Entity
  hp: number
  low: boolean | null
  mode: Mode | ''
}
const bars = new Map<string, Bar>()

function makeBar(avatarId: string): Bar {
  const tag = engine.addEntity()
  Transform.create(tag)
  AvatarAttach.create(tag, { avatarId, anchorPointId: AvatarAnchorPointType.AAPT_NAME_TAG })
  const jet = engine.addEntity()
  Transform.create(jet)
  const bar = engine.addEntity()
  Transform.create(bar, { parent: tag, position: Vector3.create(0, TAG_LIFT, 0) })
  // facing the viewer on every axis, not just upright: jets fight above and below each other
  Billboard.create(bar, { billboardMode: BillboardMode.BM_ALL })
  VisibilityComponent.create(bar, { visible: false, propagateToChildren: true })
  const fill = engine.addEntity()
  Transform.create(fill, { parent: bar, scale: Vector3.create(BAR_WIDTH, BAR_HEIGHT, 1) })
  MeshRenderer.setPlane(fill)
  const rest = engine.addEntity()
  Transform.create(rest, { parent: bar, scale: Vector3.create(0, BAR_HEIGHT, 1) })
  MeshRenderer.setPlane(rest)
  Material.setPbrMaterial(rest, { albedoColor: BAR_EMPTY, emissiveColor: Color3.create(0, 0, 0), emissiveIntensity: 0, castShadows: false })
  return { tag, jet, bar, fill, rest, hp: -1, low: null, mode: '' }
}

/** Sets the bar to `hp` (0-100). A quad is centred on its origin, so each half is slid by half the
 *  width of the other: the green keeps its left edge on the bar's left end, the dark its right edge
 *  on the right end, and they meet where the health says (a half at zero width draws nothing). */
function paint(b: Bar, hp: number) {
  const green = (BAR_WIDTH * Math.max(0, Math.min(100, hp))) / 100
  const dark = BAR_WIDTH - green
  const f = Transform.getMutable(b.fill)
  f.scale = Vector3.create(green, BAR_HEIGHT, 1)
  f.position = Vector3.create(-dark / 2, 0, 0)
  const r = Transform.getMutable(b.rest)
  r.scale = Vector3.create(dark, BAR_HEIGHT, 1)
  r.position = Vector3.create(green / 2, 0, 0)
  const low = hp <= LOW_AT
  if (low !== b.low) {
    Material.setPbrMaterial(b.fill, {
      albedoColor: low ? BAR_LOW : BAR_FULL,
      emissiveColor: low ? BAR_LOW_GLOW : BAR_FULL_GLOW,
      emissiveIntensity: 1.5,
      castShadows: false
    })
    b.low = low
  }
  b.hp = hp
}

function setMode(b: Bar, mode: Mode) {
  if (mode === b.mode) return
  const t = Transform.getMutable(b.bar)
  if (mode === 'jet') {
    t.parent = b.jet
    t.position = Vector3.create(0, JET_LIFT, 0)
  } else if (mode === 'tag') {
    t.parent = b.tag
    t.position = Vector3.create(0, TAG_LIFT, 0)
  }
  VisibilityComponent.getMutable(b.bar).visible = mode !== 'off'
  b.mode = mode
}

// --------------------------------------------------------------- my own
let sentHp = -1
let sentAt = 0

/** Tells the server this guard's health when it changes (at most 5 times a second; re-sent every 2 s
 *  while the Roster still shows another figure, in case a message went missing). */
function reportMine() {
  const m = myRosterEntry()
  if (!m) return
  const inJet = amFlying() && !U.chuting
  const frac = inJet ? U.planeHp / PLANE.maxHp : P.hp / PLAYER.maxHp
  const hp = Math.max(0, Math.min(100, Math.ceil(frac * 100)))
  if (hp === m.hp) return
  const now = Date.now()
  if (now - sentAt < 200 || (hp === sentHp && now - sentAt < 2000)) return
  sentHp = hp
  sentAt = now
  room.send('health', { hp })
}

// --------------------------------------------------------------- per frame
export function healthBarsSystem() {
  reportMine()
  const fight = isFightPhase(phase())
  const members = new Map((roster()?.list ?? []).map((m) => [m.address, m]))
  const seen = new Set<string>()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    if (e === engine.PlayerEntity) continue
    const a = id.address.toLowerCase()
    if (a === me.address) continue
    seen.add(a)
    let b = bars.get(a)
    if (!b) {
      b = makeBar(id.address)
      bars.set(a, b)
    }
    const m = members.get(a)
    let mode: Mode = 'off'
    // (none while they are drawn as a stand-in in the claw, attacks.ts: their own avatar is hidden)
    if (fight && m && m.state === PlayerState.Alive && !hideAlso.has(a)) {
      if (!m.flying) mode = 'tag'
      else {
        const at = remotePlaneMuzzle(a, 0)
        if (at) {
          Transform.getMutable(b.jet).position = at
          mode = 'jet'
        }
      }
    }
    setMode(b, mode)
    if (mode !== 'off' && m && m.hp !== b.hp) paint(b, m.hp)
  }
  // guards who left the scene
  for (const [a, b] of bars) {
    if (seen.has(a)) continue
    engine.removeEntityWithChildren(b.tag)
    engine.removeEntityWithChildren(b.jet)
    bars.delete(a)
  }
}
