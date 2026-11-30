/** @jsx ReactEcs.createElement */
// The HOW TO PLAY panel: what every control does, one row each, every row starting with the art of
// its own action button, in the objective panel's colours with an orange rim. It is shown on the lift - from stepping onto the pad, through
// the countdown and the ride down, until the squad is set down in the hall (reinforcements likewise) -
// when there is time to read it; the X in its corner closes it for the rest of the raid. On a PC the
// rows name the keys; on a phone, the button to press.
import { Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import ReactEcs, { Label, UiEntity } from '@dcl/sdk/react-ecs'
import { FLIGHT, PLANE, PLAYER, RaidPhase, inCabin, inLiftShaft } from '../shared/config'
import { cue } from './audio'
import { amFlying, inRaid, phase, playerPos, raid } from './core'

const IMG = (n: string) => `assets/images/${n}.png`
const C = (r: number, g: number, b: number, a = 1) => Color4.create(r, g, b, a)
// the objective panel's colours (hud.tsx PANEL, PANEL_EDGE, TXT, ORANGE)
const PANEL = C(0.05, 0.04, 0.035, 0.78)
const RIM = C(1, 0.55, 0.12, 0.9)
const TXT = C(1, 0.94, 0.82, 1)
const ORANGE = C(1, 0.55, 0.12, 1)
const ICON = C(1, 0.94, 0.82, 1)

/** The raid whose panel the guard closed with its X: it stays closed until the next raid. */
let closedRaid = -1

/** A row: its button's art (`icon`; a placeholder button also gets its glyph, `glyph`), what it is and
 *  how to use it (`title`), and what it does (`text`). */
type Row = { icon: string; glyph?: string; title: string; text: string }
type Section = { title: string; rows: Row[] }

function sections(mobile: boolean): Section[] {
  const shots = PLAYER.rifleMag
  const revive = Math.round(PLAYER.reviveMs / 1000)
  const rocket = Math.round((PLANE.rocketCdMs / 1000) * 10) / 10
  const boost = Math.round(FLIGHT.boostSpeed * 3.6)
  const cellUses = 'At the Rogue AI its EMP drops the AI core shield, at spider bots it blows them up, and on the ground it lures the bots away.'
  const core = 'Only the glowing AI core takes extra damage, while its shield is down.'
  if (mobile) {
    return [
      {
        title: 'ON FOOT',
        rows: [
          { icon: 'bullet-button', title: 'RIFLE - press the bullets icon', text: `Press it to start firing and again to stop. ${shots} shots a charge, then it only sputters until you reload. ${core}` },
          { icon: 'power-cell', title: 'POWER CELLS - press the power cell icon', text: `Run over cells to pick them up. Press the icon to take one in hand, and again to throw it. ${cellUses}` },
          { icon: 'reload', title: 'RELOAD - press the reload icon', text: 'It shows beside the power cell icon while a cell is in hand: the cell recharges your rifle.' },
          { icon: 'button-blank', glyph: 'ui_jump', title: 'JUMP - press the jump icon', text: 'Jump over the shockwave rings of its stomp.' },
          { icon: 'revive', title: 'REVIVE - hold the revive icon', text: `It shows in a downed teammate's green ring: hold it for ${revive} seconds. With nobody left standing, the raid is lost.` }
        ]
      },
      {
        title: 'IN A JET (STAGE 3)',
        rows: [
          { icon: 'plane', title: 'BOARD - press the plane icon', text: 'It takes the jump icon\'s place beside a parked jet. The jet flies where you look.' },
          { icon: 'bullet-button', title: 'GUNS - hold the bullets icon', text: 'The guns fire for as long as you hold it.' },
          { icon: 'rocket-button', title: 'ROCKETS - press the rocket icon', text: `A heavy rocket, once every ${rocket} seconds.` },
          { icon: 'boost-button', title: 'BOOST - hold the boost icon', text: `Up to ${boost} km/h: outrun its missiles.` }
        ]
      }
    ]
  }
  return [
    {
      title: 'ON FOOT',
      rows: [
        { icon: 'weapon', title: 'RIFLE - CLICK to fire, E to take it back in hand', text: `${shots} shots a charge, then it only sputters until you reload. ${core}` },
        { icon: 'power-cell', title: 'POWER CELLS - F to take one, CLICK to throw it', text: `Run over cells to pick them up. ${cellUses}` },
        { icon: 'reload', title: 'RELOAD - 1 with a cell in hand', text: 'The cell in your hand recharges your rifle.' },
        { icon: 'button-blank', glyph: 'ui_jump', title: 'JUMP - SPACE', text: 'Jump over the shockwave rings of its stomp.' },
        { icon: 'revive', title: "REVIVE - hold 4 in a downed teammate's green ring", text: `Hold it for ${revive} seconds. With nobody left standing, the raid is lost.` }
      ]
    },
    {
      title: 'IN A JET (STAGE 3)',
      rows: [
        { icon: 'plane', title: 'BOARD - E beside a parked jet', text: 'The jet flies where you look.' },
        { icon: 'bullet-button', title: 'GUNS - hold CLICK or E', text: 'The guns fire for as long as you hold it.' },
        { icon: 'rocket-button', title: 'ROCKETS - F', text: `A heavy rocket, once every ${rocket} seconds.` },
        { icon: 'boost-button', title: 'BOOST - hold SPACE', text: `Up to ${boost} km/h: outrun its missiles.` }
      ]
    }
  ]
}

/** Shown on the lift: a guard of the squad on the pad, or riding down the shaft below it (unless
 *  they closed it this raid). */
export function controlsShown() {
  if (!inRaid() || amFlying()) return false
  if (raid()?.raidId === closedRaid) return false
  const ph = phase()
  if (ph < RaidPhase.Countdown || ph > RaidPhase.P3) return false
  const p = playerPos()
  // (the shaft is widened a little, so it meets the top of the pad without a gap)
  return inCabin(p.x, p.y, p.z, true) || inLiftShaft(p.x, p.y, p.z, 0.6)
}

/** Height for `text` wrapped into `width` at `fontSize` (an estimate: about 0.5 em a character). */
function wrapHeight(text: string, width: number, fontSize: number) {
  const perLine = Math.max(8, Math.floor(width / (fontSize * 0.52)))
  return Math.ceil(text.length / perLine) * fontSize * 1.25 + 4
}

function InfoRow(props: { key: string; row: Row; k: number; textW: number }) {
  const { row, k, textW } = props
  const size = Math.round(56 * k)
  const titleH = Math.round(26 * k)
  const textH = wrapHeight(row.text, textW, 16 * k)
  const h = Math.max(size, titleH + textH)
  return (
    <UiEntity uiTransform={{ width: '100%', height: h, flexDirection: 'row', alignItems: 'center', margin: { bottom: 10 * k } }}>
      <UiEntity uiTransform={{ width: size, height: size, margin: { right: 14 * k } }} uiBackground={{ texture: { src: IMG(row.icon) }, textureMode: 'stretch' }}>
        {row.glyph ? (
          <UiEntity
            uiTransform={{ positionType: 'absolute', position: { left: '27%', top: '20%' }, width: '46%', height: '46%' }}
            uiBackground={{ texture: { src: IMG(row.glyph) }, textureMode: 'stretch', color: ICON }}
          />
        ) : null}
      </UiEntity>
      <UiEntity uiTransform={{ width: textW, height: h, flexDirection: 'column', justifyContent: 'center' }}>
        <Label value={row.title} fontSize={19 * k} color={ORANGE} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: textW, height: titleH }} />
        <Label value={row.text} fontSize={16 * k} color={TXT} textAlign="top-left" textWrap="wrap" uiTransform={{ width: textW, height: textH }} />
      </UiEntity>
    </UiEntity>
  )
}

export function ControlsPanel() {
  if (!controlsShown()) return null
  const mobile = isMobile()
  const k = mobile ? 0.75 : 1
  const W = Math.round(860 * k)
  const pad = Math.round(18 * k)
  const textW = W - pad * 2 - Math.round(56 * k) - Math.round(14 * k)
  // the close button: a generous square to hit (a fingertip on a phone), the X drawn smaller inside it
  const hit = Math.round(mobile ? 64 : 48)
  const raidId = raid()?.raidId ?? -1
  return (
    // centred across the screen whatever its shape: under the top of the screen on a PC, right at the
    // top on a phone
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { top: mobile ? 0 : 120, left: 0 }, width: '100%', flexDirection: 'row', justifyContent: 'center', pointerFilter: 'none' }}
    >
      <UiEntity
        uiTransform={{ width: W, flexDirection: 'column', padding: pad, borderWidth: 2, borderColor: RIM, pointerFilter: 'none' }}
        uiBackground={{ color: PANEL }}
      >
        <Label value="HOW TO PLAY" fontSize={26 * k} color={ORANGE} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: W - pad * 2, height: 36 * k, margin: { bottom: 4 * k } }} />
        {sections(mobile).map((s) => (
          <UiEntity key={s.title} uiTransform={{ width: W - pad * 2, flexDirection: 'column' }}>
            <Label value={s.title} fontSize={17 * k} color={ORANGE} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: W - pad * 2, height: 28 * k, margin: { top: 4 * k, bottom: 6 * k } }} />
            {s.rows.map((r) => (
              <InfoRow key={r.title} row={r} k={k} textW={textW} />
            ))}
          </UiEntity>
        ))}
        {/* the X in the top right corner closes the panel for the rest of the raid */}
        <UiEntity
          uiTransform={{ positionType: 'absolute', position: { top: 0, right: 0 }, width: hit, height: hit, alignItems: 'center', justifyContent: 'center', pointerFilter: 'block' }}
          onMouseDown={() => {
            closedRaid = raidId
            cue('ui', 'click')
          }}
        >
          <UiEntity
            uiTransform={{ width: Math.round(22 * k), height: Math.round(22 * k), pointerFilter: 'none' }}
            uiBackground={{ texture: { src: IMG('ui_close') }, textureMode: 'stretch', color: ORANGE }}
          />
        </UiEntity>
      </UiEntity>
    </UiEntity>
  )
}
