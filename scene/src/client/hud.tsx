/** @jsx ReactEcs.createElement */
// Coded HUD (not Creator Hub editable): the raid roster, results table and damage feed are
// runtime collections, and most panels are phase-dependent, which the UI Designer cannot express.
import { engine } from '@dcl/sdk/ecs'
import { Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import ReactEcs, { Button, Label, ReactEcsRenderer, UiEntity } from '@dcl/sdk/react-ecs'
import { PLANE, PLAYER, PlayerState, RaidPhase, isFightPhase, phaseName } from '../shared/config'
import { room } from '../shared/messages'
import { amFlying, factory, health, inRaid, isServerAlive, phase, raid, roster, serverNow, me } from './core'
import { flightView } from './flight'
import { cue } from './audio'
import { OBJ, U } from './ui-state'
import { formatTime } from './world'
import { ActionButtons, rightClear } from './actions'
import { MAP_MARGIN, MiniMap, mapSize } from './minimap'
import { ControlsPanel } from './controls'

const C = (r: number, g: number, b: number, a = 1) => Color4.create(r, g, b, a)
const PANEL = C(0.05, 0.04, 0.035, 0.78)
const PANEL_EDGE = C(1, 0.55, 0.12, 0.9)
const TXT = C(1, 0.94, 0.82, 1)
const DIM = C(0.75, 0.68, 0.58, 1)
const ORANGE = C(1, 0.55, 0.12, 1)
const IMG = (n: string) => `assets/images/${n}.png`

let shownHp = 1
let ghostHp = 1
let lastFrame = Date.now()

export function setupHud() {
  ReactEcsRenderer.setUiRenderer(Hud, { virtualWidth: 1920, virtualHeight: 1080, zIndex: 2 })
  // The hit glow and the red edge get a renderer of their own over the whole screen: the main HUD keeps to the device safe area, which on a phone stops short of the
  // screen's edges (notch, rounded corners). Behind the HUD (zIndex 1 < 2), as before.
  ReactEcsRenderer.addUiRenderer(engine.addEntity(), DamageLayer, { virtualWidth: 1920, virtualHeight: 1080, screenInset: 'none', zIndex: 1 })
}

export function hudSystem(dt: number) {
  U.hurtFlash = Math.max(0, U.hurtFlash - dt * 2.2)
  U.healFlash = Math.max(0, U.healFlash - dt * 2)
  U.hpShown += (U.hp - U.hpShown) * Math.min(1, dt * 10)
  const h = health()
  const frac = h && h.maxHp > 0 ? h.hp / h.maxHp : 1
  shownHp += (frac - shownHp) * Math.min(1, dt * 12)
  if (frac < ghostHp) ghostHp = Math.max(frac, ghostHp - dt * 0.12)
  else ghostHp = frac
  lastFrame = Date.now()
}

function Bar(props: { w: number; h: number; frac: number; color: Color4; bg?: Color4; ghost?: number }) {
  const f = Math.max(0, Math.min(1, props.frac))
  const g = Math.max(0, Math.min(1, props.ghost ?? 0))
  return (
    <UiEntity uiTransform={{ width: props.w, height: props.h }} uiBackground={{ color: props.bg ?? C(0, 0, 0, 0.7) }}>
      <UiEntity
        uiTransform={{ positionType: 'absolute', position: { left: 0, top: 0 }, width: props.w * g, height: props.h }}
        uiBackground={{ color: C(1, 1, 1, 0.55) }}
      />
      <UiEntity
        uiTransform={{ positionType: 'absolute', position: { left: 0, top: 0 }, width: props.w * f, height: props.h }}
        uiBackground={{ color: props.color }}
      />
    </UiEntity>
  )
}

/** The boss bar: its top edge, its height at full size (header 58 + bar 32 + footer 28), and its scale
 *  on a phone (the Objective panel lines up under it there). */
const BOSS_TOP = 18
const BOSS_H = 118
const BOSS_K_MOBILE = 0.62

function BossPlate() {
  const ph = phase()
  const r = raid()
  const h = health()
  if (!h || !r || !(isFightPhase(ph) || ph === RaidPhase.Victory)) return null
  // smaller on a phone (k scales it)
  const k = isMobile() ? BOSS_K_MOBILE : 1
  // (on a phone a little narrower again than the scale alone makes it)
  const W = Math.round((isMobile() ? 800 : 900) * k)
  const armorFrac = h.maxArmor > 0 ? h.armor / h.maxArmor : 0
  const elapsed = r.fightStart > 0 && ph !== RaidPhase.Intro ? (ph === RaidPhase.Victory ? r.resultMs : serverNow() - r.fightStart) : 0
  const hpColor = ph === RaidPhase.P3 ? C(1, 0.25, 0.08) : ph === RaidPhase.P2 ? C(0.75, 0.85, 0.15) : C(1, 0.45, 0.1)
  return (
    <Centered top={BOSS_TOP}>
      <UiEntity uiTransform={{ width: W + 6, flexDirection: 'column', pointerFilter: 'none' }}>
        <UiEntity uiTransform={{ width: W, height: 58 * k, flexDirection: 'row', alignItems: 'center' }}>
          <UiEntity
            uiTransform={{ width: 54 * k, height: 54 * k, margin: { right: 12 * k } }}
            uiBackground={{ texture: { src: IMG('ui_emblem') }, textureMode: 'stretch', color: ORANGE }}
          />
          <UiEntity uiTransform={{ width: W * 0.58, height: 58 * k, flexDirection: 'column' }}>
            <Label value="ROGUE AI" fontSize={34 * k} color={TXT} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: W * 0.58, height: 34 * k }} />
            <Label
              value={`${phaseName(ph)}${r.enraged ? '  -  OVERCLOCKING' : ''}`}
              fontSize={17 * k}
              color={r.enraged ? C(1, 0.3, 0.2) : ORANGE}
              textAlign="middle-left"
              textWrap="nowrap"
              uiTransform={{ width: W * 0.66, height: 22 * k }}
            />
          </UiEntity>
          <Label
            value={`${Math.max(0, h.hp)} / ${h.maxHp}`}
            fontSize={20 * k}
            color={DIM}
            textAlign="middle-right"
            textWrap="nowrap"
            uiTransform={{ width: W * 0.33, height: 40 * k }}
          />
        </UiEntity>
        <UiEntity uiTransform={{ width: W + 6, height: 32 * k }} uiBackground={{ color: PANEL_EDGE }}>
          <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 3, top: 3 }, width: W, height: 26 * k }}>
            <Bar w={W} h={26 * k} frac={shownHp} ghost={ghostHp} color={hpColor} />
            <UiEntity
              uiTransform={{ positionType: 'absolute', position: { left: 0, top: 0 }, width: W * armorFrac, height: 8 * k }}
              uiBackground={{ color: C(0.65, 0.8, 1, 0.95) }}
            />
          </UiEntity>
        </UiEntity>
        <Label
          value={`${formatTime(Math.max(0, elapsed))}    ${ph === RaidPhase.P3 ? 'JETS RESPAWN    ' : ''}${r.players} GUARD${r.players === 1 ? '' : 'S'}${armorFrac > 0 ? '    SHIELD ' + h.armor : ''}`}
          fontSize={17 * k}
          color={DIM}
          textAlign="middle-center"
          textWrap="nowrap"
          uiTransform={{ width: W, height: 28 * k }}
        />
      </UiEntity>
    </Centered>
  )
}

/** Centres its child across the screen, whatever the screen's shape: a fixed left offset on the
 *  1920-wide layout centres only on a 16:9 screen (a phone is wider, and it came out off to one side). */
function Centered(props: { top?: number; bottom?: number; children?: ReactEcs.JSX.Element }) {
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: props.bottom !== undefined ? { bottom: props.bottom, left: 0 } : { top: props.top ?? 0, left: 0 },
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'center',
        pointerFilter: 'none'
      }}
    >
      {props.children}
    </UiEntity>
  )
}

function FactoryBar() {
  const f = factory()
  const ph = phase()
  if (!f || (ph !== RaidPhase.P3 && ph !== RaidPhase.Wipe) || f.maxHp <= 0) return null
  const frac = f.hp / f.maxHp
  // under the boss bar (smaller on a phone), centred with it
  return (
    <Centered top={isMobile() ? 104 : 146}>
      <UiEntity uiTransform={{ width: 600, height: 50, flexDirection: 'column', alignItems: 'center', pointerFilter: 'none' }}>
        <Label value={`FACTORY INTEGRITY  ${Math.max(0, Math.round(frac * 100))}%`} fontSize={17} color={frac < 0.3 ? C(1, 0.35, 0.2) : C(0.6, 0.9, 1)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 600, height: 22 }} />
        <Bar w={600} h={14} frac={frac} color={frac < 0.3 ? C(1, 0.3, 0.15) : C(0.3, 0.8, 1)} />
      </UiEntity>
    </Centered>
  )
}

function Subtitle() {
  if (Date.now() > U.subtitleUntil || !U.subtitle) return null
  const text = `DR. JAY:  ${U.subtitle}`
  const fs = 21
  const pad = 6
  // the box hugs the line (an estimate of its width: a little under 0.5 em a character, more for
  // capitals; one line never wraps, so a short estimate only lets it reach the edge), up to a cap,
  // past which the line wraps
  const letters = text.replace(/[^A-Za-z]/g, '')
  const upper = letters.length ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0
  const maxW = isMobile() ? 1100 : 1300
  const oneLine = Math.ceil(text.length * fs * (0.45 + 0.12 * upper))
  const wraps = oneLine > maxW
  const textW = wraps ? maxW : oneLine
  const textH = wraps ? wrapHeight(text, textW, fs) : 30
  // at the very bottom of the screen, centred; in the fight it sits just above the HP (or jet) panel
  // there, so radio calls never cover it
  const ph = phase()
  const panel = inRaid() && isFightPhase(ph) ? (amFlying() ? 92 : 72) + (isMobile() ? 4 : 26) : 0
  return (
    <Centered bottom={panel + (isMobile() ? 6 : 24)}>
      <UiEntity uiTransform={{ width: textW + pad * 2, padding: { left: pad, right: pad, top: 4, bottom: 4 }, alignItems: 'center', justifyContent: 'center', pointerFilter: 'none' }} uiBackground={{ color: C(0, 0, 0, 0.6) }}>
        <Label value={text} fontSize={fs} color={C(0.75, 0.95, 1)} textAlign="middle-center" textWrap={wraps ? 'wrap' : 'nowrap'} uiTransform={{ width: textW, height: textH }} />
      </UiEntity>
    </Centered>
  )
}

function FlightHud() {
  // the jet's own hull (the pilot's HP is untouched in the air)
  const hpFrac = U.planeHp / PLANE.maxHp
  const boost = flightView.boost / PLANE.boostMax
  return (
    <Centered bottom={isMobile() ? 4 : 26}>
    <UiEntity uiTransform={{ width: 700, height: 92, flexDirection: 'column', alignItems: 'center', pointerFilter: 'none' }}>
      <Label value={U.hint || `SPEED ${flightView.speed} KM/H`} fontSize={22} color={C(0.6, 0.9, 1, 1)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 700, height: 34 }} />
      <UiEntity uiTransform={{ width: 560, height: 26, flexDirection: 'row', alignItems: 'center' }}>
        <Label value="HULL" fontSize={18} color={TXT} textAlign="middle-left" uiTransform={{ width: 70, height: 24 }} />
        <Bar w={430} h={16} frac={hpFrac} color={hpFrac > 0.35 ? C(0.35, 0.95, 0.45) : C(1, 0.35, 0.2)} />
        <Label value={String(Math.ceil(U.planeHp))} fontSize={18} color={TXT} textAlign="middle-right" uiTransform={{ width: 60, height: 24 }} />
      </UiEntity>
      <UiEntity uiTransform={{ width: 560, height: 26, flexDirection: 'row', alignItems: 'center', margin: { bottom: 6 } }}>
        <Label value="BOOST" fontSize={18} color={TXT} textAlign="middle-left" uiTransform={{ width: 70, height: 24 }} />
        <Bar w={430} h={12} frac={boost} color={C(1, 0.75, 0.25)} />
        <Label value={`${Math.round(boost * 100)}%`} fontSize={18} color={TXT} textAlign="middle-right" uiTransform={{ width: 60, height: 24 }} />
      </UiEntity>
    </UiEntity>
    </Centered>
  )
}

function PlayerHud() {
  const ph = phase()
  if (!inRaid() || !isFightPhase(ph)) return null
  if (amFlying()) return <FlightHud />
  const hpFrac = U.hpShown / PLAYER.maxHp
  // (the rifle's power and the cells carried show on the action buttons)
  // (lower on a phone)
  return (
    <Centered bottom={isMobile() ? 4 : 26}>
      <UiEntity uiTransform={{ width: 700, height: 72, flexDirection: 'column', alignItems: 'center', pointerFilter: 'none' }}>
        {U.hint ? (
          <Label value={U.hint} fontSize={24} color={C(0.6, 0.9, 1, 1)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 700, height: 34 }} />
        ) : (
          <UiEntity uiTransform={{ width: 700, height: 34 }} />
        )}
        <UiEntity uiTransform={{ width: 560, height: 30, flexDirection: 'row', alignItems: 'center', margin: { bottom: 8 } }}>
          <Label value="HP" fontSize={20} color={TXT} textAlign="middle-left" uiTransform={{ width: 40, height: 26 }} />
          <Bar w={460} h={20} frac={hpFrac} ghost={hpFrac} color={hpFrac > 0.35 ? C(0.35, 0.95, 0.45) : C(1, 0.35, 0.2)} />
          <Label value={String(Math.ceil(U.hp))} fontSize={20} color={TXT} textAlign="middle-right" uiTransform={{ width: 60, height: 26 }} />
        </UiEntity>
      </UiEntity>
    </Centered>
  )
}

function Roster() {
  const r = roster()
  const ph = phase()
  if (!r || r.list.length === 0 || ph === RaidPhase.Lobby) return null
  const rows = r.list.slice(0, 10)
  // beside the minimap, against its left edge and level with its top: in the same tint, with compact rows (narrow enough to clear the boss bar)
  const W = isMobile() ? 190 : 260
  const inner = W - 16
  // the damage column: narrower on a phone, so the name keeps room in the narrower tab
  const dmgW = isMobile() ? 42 : 56
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { top: MAP_MARGIN, right: MAP_MARGIN + mapSize() }, width: W, flexDirection: 'column', padding: { left: 8, right: 8, top: 4, bottom: 6 }, pointerFilter: 'none' }}
      uiBackground={{ color: C(0, 0, 0, 0.45) }}
    >
      <Label value="RAID" fontSize={16} color={ORANGE} textAlign="middle-left" uiTransform={{ width: inner, height: 22 }} />
      {rows.map((m) => (
        <UiEntity key={m.address} uiTransform={{ width: inner, height: 26, flexDirection: 'row', alignItems: 'center' }}>
          <UiEntity
            uiTransform={{ width: 10, height: 10, margin: { right: 8 } }}
            uiBackground={{ color: m.state === PlayerState.Alive ? C(0.35, 0.95, 0.45) : m.state === PlayerState.Downed ? C(1, 0.8, 0.2) : C(0.4, 0.4, 0.4) }}
          />
          <Label
            value={m.name + (m.address === me.address ? ' (you)' : '')}
            fontSize={isMobile() ? 14 : 17}
            color={m.state === PlayerState.Out ? DIM : TXT}
            textAlign="middle-left"
            textWrap="nowrap"
            uiTransform={{ width: inner - 18 - dmgW, height: 26 }}
          />
          <Label value={String(m.dmg)} fontSize={17} color={DIM} textAlign="middle-right" uiTransform={{ width: dmgW, height: 26 }} />
        </UiEntity>
      ))}
    </UiEntity>
  )
}

function DownedPanel() {
  if (U.spectating && inRaid() && isFightPhase(phase())) {
    return (
      <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 470, left: 660 }, width: 600, height: 90, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: PANEL }}>
        <Label value="SPECTATING" fontSize={36} color={DIM} textAlign="middle-center" uiTransform={{ width: 580, height: 44 }} />
        <Label value="Cheer them on!" fontSize={20} color={TXT} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 580, height: 30 }} />
      </UiEntity>
    )
  }
  // (the raid lost: the ending's own message, not this, while they lie there)
  if (!U.downed || phase() === RaidPhase.Wipe) return null
  // no respawn: they lie there, watching the fight, until a teammate revives them (alone, the raid
  // is lost and everyone goes back to the lobby)
  const solo = (raid()?.players ?? 1) <= 1
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 160, left: 610 }, width: 700, height: 110, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: C(0.25, 0.02, 0.01, 0.8) }}>
      <Label value="DOWNED" fontSize={48} color={C(1, 0.35, 0.2)} textAlign="middle-center" uiTransform={{ width: 680, height: 58 }} />
      <Label
        value={solo ? 'Nobody left to revive you...' : 'Waiting for a teammate to revive you - look around to watch the fight'}
        fontSize={22}
        color={TXT}
        textAlign="middle-center"
        textWrap="nowrap"
        uiTransform={{ width: 680, height: 32 }}
      />
    </UiEntity>
  )
}

/** While holding revive: whom, and how far along (the seconds left count down on the revive button). */
function RevivePanel() {
  if (!U.reviving) return null
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 600, left: 760 }, width: 400, height: 70, flexDirection: 'column', alignItems: 'center' }}>
      <Label value={`REVIVING ${U.reviveName}`} fontSize={22} color={C(0.5, 1, 0.5)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 400, height: 32 }} />
      <Bar w={360} h={16} frac={U.reviveProgress} color={C(0.4, 1, 0.45)} />
    </UiEntity>
  )
}

function ResultsPanel() {
  const res = U.results
  const ph = phase()
  if (ph === RaidPhase.Wipe) {
    return (
      <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 330, left: 510 }, width: 900, height: 200, flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }} uiBackground={{ color: C(0.2, 0.03, 0.02, 0.85) }}>
        <Label value={raid()?.message || 'SQUAD LOST'} fontSize={46} color={C(1, 0.35, 0.2)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 880, height: 70 }} />
        <Label value="Regroup in the control room and take the elevator to try again." fontSize={22} color={TXT} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 880, height: 34 }} />
      </UiEntity>
    )
  }
  if (!res || Date.now() > res.until) return null
  const rows = res.rows.slice(0, 8)
  const rank = rankFor(res.ms, res.rows.reduce((s, r) => s + r.downs, 0), res.rows.length)
  const mine = res.rows.find((r) => r.name === me.name)
  const acc = U.stats.shots > 0 ? Math.round((U.stats.hits / U.stats.shots) * 100) : 0
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { top: 150, left: 590 }, width: 740, height: 400 + rows.length * 36, flexDirection: 'column', alignItems: 'center', padding: 18 }}
      uiBackground={{ color: C(0.06, 0.04, 0.02, 0.88) }}
    >
      <Label value="ROGUE AI SHUT DOWN!" fontSize={52} color={C(1, 0.8, 0.25)} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 700, height: 68 }} />
      <Label value={`CLEAR TIME ${formatTime(res.ms)}${res.record ? '   NEW RECORD!' : ''}`} fontSize={26} color={res.record ? C(1, 0.5, 0.9) : TXT} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 700, height: 40 }} />
      <UiEntity uiTransform={{ width: 700, height: 96, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', margin: { top: 4 } }}>
        <Label value={rank.letter} fontSize={84} color={rank.color} textAlign="middle-center" textWrap="nowrap" uiTransform={{ width: 120, height: 96 }} />
        <UiEntity uiTransform={{ width: 460, height: 96, flexDirection: 'column', justifyContent: 'center' }}>
          <Label value={`SQUAD RANK  ${rank.word}`} fontSize={24} color={rank.color} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: 460, height: 36 }} />
          <Label
            value={`YOU: ${mine ? mine.dmg : 0} damage   ${acc}% accuracy   ${mine ? mine.downs : 0} downs`}
            fontSize={19}
            color={TXT}
            textAlign="middle-left"
            textWrap="nowrap"
            uiTransform={{ width: 460, height: 30 }}
          />
        </UiEntity>
      </UiEntity>
      <UiEntity uiTransform={{ width: 700, height: 2, margin: { top: 8, bottom: 8 } }} uiBackground={{ color: PANEL_EDGE }} />
      {rows.map((r, i) => (
        <UiEntity key={`${r.name}${i}`} uiTransform={{ width: 640, height: 36, flexDirection: 'row' }}>
          <Label value={`${i === 0 ? 'MVP  ' : ''}${r.name}`} fontSize={22} color={i === 0 ? C(1, 0.8, 0.25) : TXT} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: 360, height: 34 }} />
          <Label value={`${r.dmg} dmg`} fontSize={22} color={TXT} textAlign="middle-right" uiTransform={{ width: 160, height: 34 }} />
          <Label value={`${r.downs} downs`} fontSize={20} color={DIM} textAlign="middle-right" uiTransform={{ width: 120, height: 34 }} />
        </UiEntity>
      ))}
      <UiEntity uiTransform={{ width: 700, height: 2, margin: { top: 8, bottom: 8 } }} uiBackground={{ color: PANEL_EDGE }} />
      <Button
        value="CLOSE"
        fontSize={22}
        variant="primary"
        uiTransform={{ width: 200, height: 52, margin: { top: 12 } }}
        uiBackground={{ color: C(0.95, 0.55, 0.12, 1) }}
        onMouseDown={() => {
          cue('ui', 'click')
          if (U.results) U.results.until = 0
        }}
      />
    </UiEntity>
  )
}

type Line = { key: string; value: string; fontSize: number; color: Color4 }

/** What the Objective panel says for someone not in the raid, in the lobby: what is going on below and
 *  how to join (the lobby's own panel used to say it, across the bottom of the screen). Nothing while a
 *  raid is ending. */
function lobbyLines(): Line[] {
  const ph = phase()
  if (ph === RaidPhase.Victory || ph === RaidPhase.Wipe) return []
  const title = isFightPhase(ph) ? 'A SQUAD IS FIGHTING THE ROGUE AI' : ph === RaidPhase.Countdown || ph === RaidPhase.Descent ? 'A SQUAD IS GOING DOWN!' : 'STOP THE ROGUE AI'
  return [
    { key: 'title', value: title, fontSize: 24, color: ORANGE },
    { key: 'join', value: U.inRing ? 'JOINING THE SQUAD...' : 'Step on the ELEVATOR to join solo or with friends', fontSize: 20, color: TXT },
    { key: 'grows', value: 'It grows stronger with every guard who joins.', fontSize: 17, color: DIM }
  ]
}

// What to do right now, for guards in the raid (lobbyLines covers everyone else). In stages 1 and 2 it
// moves on as they do it (OBJ): in stage 1, get power cells, then use one; in stage 2, dodge its
// charges until the first is over; then the line clears.
function objectiveText(): string {
  if (!inRaid()) return ''
  const r = raid()
  if (r && r.raidId !== OBJ.raid) {
    OBJ.raid = r.raidId
    OBJ.gotCells = false
    OBJ.usedCell = false
    OBJ.charged = false
  }
  switch (phase()) {
    case RaidPhase.Countdown: {
      // the countdown on the lift (it is also counted down on the pad itself)
      const r = raid()
      const secs = r ? Math.max(0, Math.ceil((r.phaseEnd - serverNow()) / 1000)) : 0
      const n = r?.players ?? 1
      return `The elevator departs in ${secs} - ${n} guard${n === 1 ? '' : 's'} aboard. Stay inside the cabin`
    }
    case RaidPhase.Descent:
      return 'Riding down to the assembly floor'
    case RaidPhase.Intro:
      return 'The Rogue AI is building itself a body. Get ready'
    case RaidPhase.P1:
      if (!OBJ.gotCells) return 'Destroy power cell tower and collect power cells'
      if (OBJ.usedCell) return ''
      return isMobile()
        ? 'Press power cells icon to select them and press it again to attack robot and disable AI core shield, throw it at the ground to distract bots or press reload icon to reload your weapon'
        : 'Press F to select power cells and click to attack robot and disable AI core shield, throw it at the ground to distract bots or press 1 to reload your weapon'
    case RaidPhase.T1:
      return 'It is swapping its legs for wheels'
    case RaidPhase.P2:
      return OBJ.charged ? '' : 'Dodge its charges'
    case RaidPhase.T2:
      return 'Get to the jets on the airfield'
    case RaidPhase.P3:
      if (amFlying()) return 'Shoot it down before it levels the factory. Guns [click or E], rockets [F], boost [SPACE]'
      if (U.chuting) return 'Parachuting down - board another jet when you land'
      return isMobile() ? 'Board Fighter Jet by pressing Plane icon. The factory is under attack' : 'Board a jet [E]. The factory is under attack'
  }
  return ''
}

/** Height for `text` wrapped into `width` at `fontSize` (an estimate: about 0.55 em a character). */
function wrapHeight(text: string, width: number, fontSize: number) {
  // capitals are wider than lower case: about 0.5 em a character for ordinary text, up to 0.63 em for
  // all capitals (a looser estimate left an empty line's gap under a text that fitted on fewer lines)
  const letters = text.replace(/[^A-Za-z]/g, '')
  const upper = letters.length ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0
  const perLine = Math.max(8, Math.floor(width / (fontSize * (0.5 + 0.13 * upper))))
  return Math.ceil(text.length / perLine) * fontSize * 1.2 + 2
}

/** Where the Objective panel sits. PC: clear of the client's own scene info at the top left and its
 *  menu down the left side. Phone: right against the left edge, its top level with the bottom of the
 *  (smaller) boss bar. */
const OBJECTIVE_AT = () => (isMobile() ? { top: Math.round(BOSS_TOP + BOSS_H * BOSS_K_MOBILE) + 4, left: 0 } : { top: 200, left: 60 })

/** The one place the HUD says what is going on (nothing is written across the middle of the screen):
 *  the objective for this stage (in the lobby: what is going on below and how to join), the server's
 *  notice (OVERCLOCKING, DEFEAT...), the latest passing notice (toast: a guard joined, a
 *  cell picked up...) and, at the bottom, the latest alert (callout: MISSILE LOCK, GRABBED,
 *  AIRBORNE...) in its own colour while it lasts. */
function Objective() {
  const now = Date.now()
  const text = objectiveText()
  const lobby = inRaid() ? [] : lobbyLines()
  const alert = now < U.calloutUntil && U.callout ? U.callout : ''
  const r = raid()
  const notice = r?.message && isFightPhase(phase()) ? r.message : ''
  const passing = now < U.toastUntil && U.toast ? U.toast : ''
  if (!text && !lobby.length && !alert && !notice && !passing) return null
  const k = isMobile() ? 0.8 : 1
  const W = Math.round(470 * k)
  // 8 px either side: the text gets as much of the panel's width as it can
  const inner = W - 16
  const fade = Math.min(1, (U.calloutUntil - now) / 300)
  // on a phone the text above a line sits closer to it: the small lines get a little room above them
  const smallGap = isMobile() ? 6 : 0
  const line = (key: string, value: string, fontSize: number, color: Color4, centred = false, gapAbove = 0) => (
    <Label
      key={key}
      value={value}
      fontSize={fontSize}
      color={color}
      textAlign={centred ? 'top-center' : 'top-left'}
      textWrap="wrap"
      uiTransform={{ width: inner, height: wrapHeight(value, inner, fontSize), margin: { top: gapAbove } }}
    />
  )
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: OBJECTIVE_AT(), width: W, flexDirection: 'column', padding: { left: 8, right: 8, top: 8, bottom: 10 }, pointerFilter: 'none' }}
      uiBackground={{ color: PANEL }}
    >
      <Label value="OBJECTIVE" fontSize={16 * k} color={ORANGE} textAlign="middle-left" textWrap="nowrap" uiTransform={{ width: inner, height: 22 * k }} />
      {/* (the small lines get a little room above them on a phone, as the alert does) */}
      {lobby.map((l) => line(l.key, l.value, l.fontSize * k, l.color, false, l.fontSize <= 17 ? smallGap : 0))}
      {text ? line('text', text, 20 * k, TXT) : null}
      {notice ? line('notice', notice, 18 * k, C(1, 0.8, 0.3, 1)) : null}
      {passing ? line('passing', passing, 17 * k, DIM, false, smallGap) : null}
      {/* the alert at the bottom, under the objective */}
      {/* (a little room above it on a phone, where the text above sits closer) */}
      {alert ? line('alert', alert, 28 * k, C(U.calloutColor.r, U.calloutColor.g, U.calloutColor.b, fade), true, isMobile() ? 8 : 0) : null}
    </UiEntity>
  )
}

// A red glow on the screen edge the last hit came from (top = in front, bottom = behind).
function HurtEdge() {
  const left = U.hurtDirUntil - Date.now()
  if (!U.hurtDir || left <= 0) return null
  const a = Math.min(1, left / 450)
  const d = U.hurtDir
  const side = d === 'left' || d === 'right'
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: d === 'left' ? { top: 0, left: 0 } : d === 'right' ? { top: 0, right: 0 } : d === 'front' ? { top: 0, left: 0 } : { bottom: 0, left: 0 },
        width: side ? 260 : '100%',
        height: side ? '100%' : 200,
        pointerFilter: 'none'
      }}
      uiBackground={{ texture: { src: IMG(`hurt_${d}`) }, textureMode: 'stretch', color: C(1, 0.12, 0.06, 0.85 * a) }}
    />
  )
}

/** Squad rank for a clear: time plus 20 s per down, shared across the squad. */
function rankFor(ms: number, downs: number, players: number) {
  const score = ms / 1000 + (downs * 20) / Math.max(1, players)
  if (score <= 270) return { letter: 'S', word: 'FLAWLESS', color: C(1, 0.82, 0.25) }
  if (score <= 330) return { letter: 'A', word: 'EXCELLENT', color: C(0.55, 1, 0.5) }
  if (score <= 400) return { letter: 'B', word: 'SOLID', color: C(0.5, 0.85, 1) }
  return { letter: 'C', word: 'SURVIVED', color: C(0.85, 0.75, 0.65) }
}

function Corner() {
  const alive = isServerAlive()
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { top: 700, right: rightClear() }, width: 300, height: 170, flexDirection: 'column', alignItems: 'flex-end' }}>
      {!alive ? (
        <Label value="Connecting to the game server..." fontSize={18} color={C(1, 0.8, 0.3)} textAlign="middle-right" textWrap="nowrap" uiTransform={{ width: 300, height: 30 }} />
      ) : null}
      {inRaid() && isFightPhase(phase()) ? (
        <Button
          value="LEAVE RAID"
          fontSize={16}
          variant="secondary"
          uiTransform={{ width: 150, height: 40, margin: { top: 6 } }}
          uiBackground={{ color: C(0.25, 0.2, 0.18, 0.9) }}
          onMouseDown={() => {
            cue('ui', 'click')
            room.send('leave', { reason: 0 })
          }}
        />
      ) : null}
      <Button
        value={U.sound ? 'SOUND: ON' : 'SOUND: OFF'}
        fontSize={14}
        variant="secondary"
        uiTransform={{ width: 150, height: 34, margin: { top: 6 } }}
        uiBackground={{ color: C(0.2, 0.18, 0.16, 0.85) }}
        onMouseDown={() => {
          U.sound = !U.sound
          cue('ui', 'click')
        }}
      />
    </UiEntity>
  )
}

function Vignette() {
  const a = U.hurtFlash
  if (a <= 0.02) return null
  return (
    <UiEntity
      uiTransform={{ positionType: 'absolute', position: { top: 0, left: 0 }, width: '100%', height: '100%', pointerFilter: 'none' }}
      uiBackground={{ texture: { src: IMG('vignette') }, textureMode: 'stretch', color: C(1, 1, 1, Math.min(0.85, a)) }}
    />
  )
}

/** The red hit glow and the edge the last hit came from, to the very edges of the screen. */
function DamageLayer() {
  if (U.hurtFlash <= 0.02 && U.hurtDirUntil <= Date.now()) return <UiEntity uiTransform={{ display: 'none' }} />
  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%', positionType: 'absolute', position: { top: 0, left: 0 }, pointerFilter: 'none' }}>
      <Vignette />
      <HurtEdge />
    </UiEntity>
  )
}

function Hud() {
  void lastFrame
  return (
    <UiEntity uiTransform={{ width: '100%', height: '100%', positionType: 'absolute' }}>
      <BossPlate />
      <MiniMap />
      <FactoryBar />
      <Subtitle />
      <ControlsPanel />
      <Objective />
      <PlayerHud />
      <ActionButtons />
      <Roster />
      <DownedPanel />
      <RevivePanel />
      <ResultsPanel />
      <Corner />
    </UiEntity>
  )
}
