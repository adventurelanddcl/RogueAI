/** @jsx ReactEcs.createElement */
// The action buttons: one set of buttons, placed for each platform on its own.
//  - PC: a column of read-only slots down the right edge (sized in % of the screen), each with its
//    key on a keycap beside it (no names: the art says what it is). The keys and the mouse do the
//    work; the slots show what is ready. On foot, top down: F power cell, E rifle with its power
//    (or board the jet beside you), 1 recharge while a cell is in hand, and 4 revive while standing
//    in a downed teammate's ring. In a jet: SPACE boost, F rockets, E guns.
//  - Mobile: a column of big touch buttons stacked up from the bottom-right corner. On foot, from the
//    bottom up: jump; the rifle's bullets with the shots left (tap: start firing, tap again: stop);
//    and the power cell (tap: take one in hand, tap again: throw it), with recharge beside it on its
//    left while a cell is in hand, and revive beside the bullets while standing in a downed
//    teammate's ring. Beside a jet, board takes jump's place. In a jet: boost, rockets, and the guns,
//    which fire while held. Recharge, revive, jump, boost, rockets and guns press their key while
//    held (uiInputBinding).
//  Revive is held for PLAYER.reviveMs (revive.ts); the seconds left count down on its button. The native gamepad buttons cannot be sized or moved, so they are
//    hidden while these are up (touchControlsSystem) and come back outside the fight.
// On foot the rifle fires with the mouse; with a cell in hand, 1 (KEY_FIRE) recharges the rifle and
// the mouse throws the cell. In a jet the guns fire with the mouse or with E, and
// F fires a rocket.
import { InputAction, TouchScreenControls, engine } from '@dcl/sdk/ecs'
import { Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import ReactEcs, { Label, UiEntity, UiTransformProps } from '@dcl/sdk/react-ecs'
import { PLANE, PLAYER, isFightPhase } from '../shared/config'
import { canBeHit } from './combat'
import { KEY_FIRE, KEY_REVIVE, amFlying, inRaid, phase } from './core'
import { flightView } from './flight'
import { mobileCellTap, mobileFireTap } from './player'
import { U } from './ui-state'

const IMG = (n: string) => `assets/images/${n}.png`

// Button art: each a whole round button (assets/images): the bullets, rockets, boost, rifle, jet,
// power cell, recharge and revive. Jump is the blank button (button-blank.png) with an icon on it.
type ArtId = 'guns' | 'rocket' | 'boost' | 'fire' | 'rifle' | 'board' | 'cell' | 'recharge' | 'jump' | 'revive'
const ART: Record<ArtId, { img?: string; icon?: string }> = {
  guns: { img: 'bullet-button' },
  rocket: { img: 'rocket-button' },
  boost: { img: 'boost-button' },
  fire: { img: 'bullet-button' },
  rifle: { img: 'weapon' },
  board: { img: 'plane' },
  cell: { img: 'power-cell' },
  recharge: { img: 'reload' },
  jump: { icon: 'ui_jump' },
  revive: { img: 'revive' }
}
const BLANK = 'button-blank'

const C = (r: number, g: number, b: number, a = 1) => Color4.create(r, g, b, a)
const ACTIVE = C(1, 0.62, 0.2, 1)
const ICON = C(0.9, 0.95, 1, 1)
const COUNT = C(1, 0.94, 0.82, 1)
/** Over a button that cannot be used right now (nothing to spend, cooling down): neutral, and short
 *  of black, so its count stays readable. */
const LOCKED = C(0.42, 0.42, 0.45, 1)
const KEYCAP = C(1, 0.94, 0.82, 0.92)
const KEYCAP_DIM = C(0.55, 0.54, 0.52, 0.8)
const KEYCAP_TXT = C(0.08, 0.07, 0.06, 1)

type Slot = {
  /** React key */
  id: string
  art: ArtId
  /** PC: the key shown on a keycap beside the slot */
  keycap?: string
  /** mobile: the key a held button presses */
  action?: InputAction
  /** mobile: what a tap does, in place of pressing a key */
  onTap?: () => void
  count?: string
  /** cannot be used right now */
  dim?: boolean
  /** wants pressing (pulses) */
  pulse?: boolean
  /** in hand, or (a toggle) on: ringed */
  active?: boolean
  /** mobile: a button set beside this one, on its left */
  side?: Slot
}

// ------------------------------------------------------------------ which buttons
type Mode = 'none' | 'foot' | 'jet'

/** Which set of buttons is up: the jet's while flying in the fight, the on-foot set while this guard
 *  can act on foot (alive, not downed, not in a cinematic or parachuting), none otherwise. */
function controlMode(): Mode {
  if (!inRaid() || !isFightPhase(phase())) return 'none'
  if (amFlying()) return 'jet'
  return canBeHit() ? 'foot' : 'none'
}

/** Recharge, shown only while a cell is in hand (1 spends it on the rifle). */
function rechargeSlot(): Slot {
  const reloading = U.cooldowns.reload > 0
  return {
    id: 'recharge',
    art: 'recharge',
    keycap: '1',
    action: KEY_FIRE,
    count: reloading ? `${Math.ceil(U.cooldowns.reload / 1000)}` : '',
    dim: !reloading && U.ammo >= PLAYER.rifleMag,
    pulse: !reloading && U.ammo <= 0
  }
}

/** Revive, shown only while standing in a downed teammate's ring: hold 4 (or the button). While held
 *  it is lit and counts down the seconds left. */
function reviveSlot(): Slot {
  return {
    id: 'revive',
    art: 'revive',
    keycap: '4',
    action: KEY_REVIVE,
    count: U.reviving ? `${Math.max(1, Math.ceil(U.reviveLeft / 1000))}` : '',
    active: U.reviving,
    pulse: !U.reviving
  }
}

function footSlots(mobile: boolean): Slot[] {
  const holding = U.cellOut && U.cells > 0
  const board: Slot = { id: 'board', art: 'board', keycap: 'E', action: InputAction.IA_PRIMARY, pulse: true }
  const cell: Slot = { id: 'cell', art: 'cell', keycap: 'F', count: `${U.cells}`, dim: U.cells <= 0, active: holding }
  // the rifle's power: shots left in this charge (LOW once it is spent and only sputters)
  const power = U.ammo <= 0 ? 'LOW' : `${U.ammo}`
  if (!mobile) {
    const slots: Slot[] = [cell, U.nearJet ? board : { id: 'rifle', art: 'rifle', keycap: 'E', count: power, active: !U.cellOut }]
    if (holding) slots.push(rechargeSlot())
    if (U.reviveName) slots.push(reviveSlot())
    return slots
  }
  // no mouse on a phone: the cell is tapped to take it and again to throw it, the bullets toggle the
  // rifle on and off, and jump gets a button of its own (the native one is hidden: it cannot be
  // sized). Listed top to bottom: jump sits in the corner, the bullets above it, the cell above them.
  // Beside a jet the board button takes jump's place in the corner (no extra button pops up).
  const slots: Slot[] = []
  slots.push({ ...cell, onTap: mobileCellTap, side: holding ? rechargeSlot() : undefined })
  slots.push({ id: 'fire', art: 'fire', onTap: mobileFireTap, count: power, active: U.autoFire && !holding, side: U.reviveName ? reviveSlot() : undefined })
  slots.push(U.nearJet ? board : { id: 'jump', art: 'jump', action: InputAction.IA_JUMP })
  return slots
}

/** The jet's buttons: SPACE boost, F rockets, E guns (on a phone each presses its key while held, so
 *  the guns fire for as long as the button is held). */
function jetSlots(): Slot[] {
  const boost = flightView.boost / PLANE.boostMax
  const cd = flightView.rocketCd
  return [
    {
      id: 'boost',
      art: 'boost',
      keycap: 'SPACE',
      action: InputAction.IA_JUMP,
      count: `${Math.round(boost * 100)}%`,
      // lit while burning; dimmed while there is too little in the meter to start a burn
      active: flightView.boosting,
      dim: !flightView.boosting && flightView.boost < PLANE.boostMinStart
    },
    {
      id: 'rocket',
      art: 'rocket',
      keycap: 'F',
      action: InputAction.IA_SECONDARY,
      count: cd > 0 ? `${Math.ceil(cd / 1000)}` : '',
      dim: cd > 0
    },
    // ACTIVE over the bullets, and ringed, while the guns fire
    { id: 'guns', art: 'guns', keycap: 'E', action: InputAction.IA_PRIMARY, count: flightView.firing ? 'ACTIVE' : '', active: flightView.firing }
  ]
}

// ------------------------------------------------------------------ drawing
// mobile: the touch column
const MOBILE_SIZE = 120
const MOBILE_GAP = 18
// PC: the slot column, in % of the screen
const PC_WIDTH = 5
const PC_RIGHT = 0.5
const PC_HEIGHT = 10
const PC_TOP = 25
const PC_GAP = 1.5
const pct = (n: number) => `${Math.round(n * 100) / 100}%` as `${number}%`
const pcTop = (i: number) => pct(PC_TOP + i * (PC_HEIGHT + PC_GAP))

function tintOf(s: Slot): Color4 | undefined {
  if (s.dim) return LOCKED
  if (s.pulse) return C(1, 1, 1, 0.55 + 0.45 * Math.abs(Math.sin(Date.now() / 160)))
  return undefined
}

function ActionSlot(props: { key?: string; slot: Slot; transform: UiTransformProps; fontSize: number; touch: boolean }) {
  const s = props.slot
  const art = ART[s.art]
  const tint = tintOf(s)
  return (
    <UiEntity
      uiTransform={props.transform}
      uiBackground={{ texture: { src: IMG(art.img ?? BLANK) }, textureMode: 'stretch', color: tint }}
      uiInputBinding={props.touch && !s.onTap && s.action !== undefined ? { actions: [s.action] } : undefined}
      onMouseDown={props.touch ? s.onTap : undefined}
    >
      {/* a placeholder's icon, until the button has its own art */}
      {!art.img && art.icon ? (
        <UiEntity
          uiTransform={{ positionType: 'absolute', position: { left: '27%', top: '20%' }, width: '46%', height: '46%' }}
          uiBackground={{ texture: { src: IMG(art.icon) }, textureMode: 'stretch', color: s.dim ? LOCKED : (tint ?? ICON) }}
        />
      ) : null}
      {/* in hand, or switched on: a glowing ring round it */}
      {s.active ? (
        <UiEntity
          uiTransform={{ positionType: 'absolute', position: { left: '-6%', top: '-6%' }, width: '112%', height: '112%' }}
          uiBackground={{ texture: { src: IMG('tele_ring') }, textureMode: 'stretch', color: C(1, 0.62, 0.2, 0.95) }}
        />
      ) : null}
      <Label
        value={s.count ?? ''}
        fontSize={(s.count ?? '').length > 4 ? Math.round(props.fontSize * (props.touch ? 0.75 : 0.55)) : props.fontSize}
        color={COUNT}
        textAlign="middle-center"
        textWrap="nowrap"
        uiTransform={{ width: '100%', height: 40, margin: { bottom: 8 } }}
      />
    </UiEntity>
  )
}

const touchBox = (extra: UiTransformProps = {}): UiTransformProps => ({
  width: MOBILE_SIZE,
  height: MOBILE_SIZE,
  flexDirection: 'column',
  justifyContent: 'flex-end',
  alignItems: 'center',
  // without this a press falls through and drags the camera
  pointerFilter: 'block',
  ...extra
})

function MobileColumn(props: { slots: Slot[] }) {
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { right: 0, bottom: 0 }, flexDirection: 'column', alignItems: 'center' }}>
      {props.slots.map((s) => (
        <UiEntity key={s.id} uiTransform={{ width: MOBILE_SIZE, height: MOBILE_SIZE, margin: { top: MOBILE_GAP } }}>
          <ActionSlot slot={s} fontSize={26} touch={true} transform={touchBox()} />
          {s.side ? (
            <ActionSlot
              slot={s.side}
              fontSize={26}
              touch={true}
              transform={touchBox({ positionType: 'absolute', position: { top: 0, right: MOBILE_SIZE + MOBILE_GAP } })}
            />
          ) : null}
        </UiEntity>
      ))}
    </UiEntity>
  )
}

/** Beside a PC slot, on its left: its key on a keycap (orange while it is in hand or wants pressing,
 *  greyed while it cannot be used). */
function KeyBadge(props: { key?: string; slot: Slot; i: number }) {
  const s = props.slot
  if (!s.keycap) return null
  const keyW = s.keycap.length > 1 ? 84 : 42
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { top: pcTop(props.i), right: pct(PC_RIGHT + PC_WIDTH + 0.4) },
        height: pct(PC_HEIGHT),
        width: 120,
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        pointerFilter: 'none'
      }}
    >
      <UiEntity
        uiTransform={{ width: keyW, height: 38, justifyContent: 'center', alignItems: 'center' }}
        uiBackground={{ color: s.active || s.pulse ? ACTIVE : s.dim ? KEYCAP_DIM : KEYCAP }}
      >
        <Label value={s.keycap} fontSize={20} color={KEYCAP_TXT} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: keyW, height: 38 }} />
      </UiEntity>
    </UiEntity>
  )
}

function PcColumn(props: { slots: Slot[] }) {
  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%', positionType: 'absolute', position: { top: 0, left: 0 }, pointerFilter: 'none' }}>
      {props.slots.map((s, i) => (
        <KeyBadge key={`key${s.id}`} slot={s} i={i} />
      ))}
      {props.slots.map((s, i) => (
        <ActionSlot
          key={s.id}
          slot={s}
          fontSize={28}
          touch={false}
          transform={{
            positionType: 'absolute',
            width: pct(PC_WIDTH),
            height: pct(PC_HEIGHT),
            position: { top: pcTop(i), right: pct(PC_RIGHT) },
            flexDirection: 'column',
            justifyContent: 'flex-end',
            alignItems: 'center',
            // read-only indicators on PC: never eat a click
            pointerFilter: 'none'
          }}
        />
      ))}
    </UiEntity>
  )
}

export function ActionButtons() {
  const mode = controlMode()
  if (mode === 'none') return null
  const mobile = isMobile()
  const slots = mode === 'jet' ? jetSlots() : footSlots(mobile)
  return mobile ? <MobileColumn slots={slots} /> : <PcColumn slots={slots} />
}

/** How far in from the right edge other HUD panels keep, clear of the mobile button column. */
export function rightClear() {
  return isMobile() ? 2 * MOBILE_SIZE + MOBILE_GAP + 30 : 30
}

// ------------------------------------------------------------------ native touch controls
const ALL_BUTTONS = [
  InputAction.IA_POINTER,
  InputAction.IA_PRIMARY,
  InputAction.IA_SECONDARY,
  InputAction.IA_JUMP,
  InputAction.IA_ACTION_3,
  InputAction.IA_ACTION_4,
  InputAction.IA_ACTION_5,
  InputAction.IA_ACTION_6
]
let appliedMode: Mode | null = null

/** The mobile client's own controls, per mode: in the fight every native button is hidden (the
 *  scene's column replaces them), the joystick stays on foot and goes in a jet (it flies where you
 *  look); outside it, the native default set (jump, interact, E). A no-op on PC. The mobile fire
 *  toggle switches off whenever the set changes (boarding, landing, going down). */
export function touchControlsSystem() {
  const mode = controlMode()
  if (mode === appliedMode) return
  appliedMode = mode
  U.autoFire = false
  const shown = mode === 'none' ? [InputAction.IA_POINTER, InputAction.IA_PRIMARY, InputAction.IA_JUMP] : []
  TouchScreenControls.createOrReplace(engine.RootEntity, {
    hideJoystick: mode === 'jet',
    hideCrosshair: false,
    touchInputs: ALL_BUTTONS.map((inputAction) => ({ inputAction, hide: !shown.includes(inputAction) }))
  })
}
