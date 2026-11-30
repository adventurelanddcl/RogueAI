/** @jsx ReactEcs.createElement */
// The minimap: a translucent square in the top-right corner over the
// island's airspace, north (+Z) up and +X to the right, with the factory's outline on it. On it: the
// guards in the raid as their own avatar portraits in a round contour (green: you, blue: the others),
// the Rogue AI (its glowing core) in a red one, its drones in orange ones and its spider bots in yellow
// ones, and the power cells lying on the floor in blue ones. Only during the fight, and only the
// guards in the raid (never the lobby). On a phone the map is smaller. The map shows a
// square as wide as the island's airspace, centred on the factory; anything beyond it (a jet out over
// the sea) is held on the edge.
//
// Round portraits: the desktop client does not clip an image to borderRadius, so a marker is the
// portrait as a square under a thick ring (map_ring.png) whose band covers
// the square's corners: its edges reach past the ring's inner circle and its corners stay inside the
// outer one, so what shows reads round.
import { Entity, PlayerIdentityData, Transform, engine } from '@dcl/sdk/ecs'
import { Color4 } from '@dcl/sdk/math'
import { isMobile } from '@dcl/sdk/platform'
import ReactEcs, { UiEntity } from '@dcl/sdk/react-ecs'
import { HALL, ISLAND_AIR, PlayerState, RaidPhase, isFightPhase, toIsland } from '../shared/config'
import { bossPosAt } from '../shared/math'
import { boss, inRaid, me, phase, playerPos, roster, serverNow } from './core'
import { dronePositions, spiderPositions } from './minions'
import { floorCellPositions } from './world'

const IMG = (n: string) => `assets/images/${n}.png`
const C = (r: number, g: number, b: number, a = 1) => Color4.create(r, g, b, a)

/** The map's side in virtual pixels (smaller on a phone), and how far in from the corner it sits. */
const MAP_PC = 230
const MAP_MOBILE = 160
export const mapSize = () => (isMobile() ? MAP_MOBILE : MAP_PC)
export const MAP_MARGIN = 16
/** The square the map shows (island coordinates): as wide as the island's airspace (the map's scale is
 *  unchanged), but centred on the factory so its outline sits in the middle of the map. */
const VIEW_SPAN = ISLAND_AIR.x1 - ISLAND_AIR.x0
const VIEW = { x0: HALL.cx - VIEW_SPAN / 2, z0: HALL.cz - VIEW_SPAN / 2, span: VIEW_SPAN }

const SELF = C(0.2, 1, 0.35, 1)
const OTHER = C(0.3, 0.6, 1, 1)
const BOSS = C(1, 0.22, 0.18, 1)
const DRONE = C(1, 0.55, 0.1, 1)
const SPIDER = C(1, 0.85, 0.2, 1)
/** a power cell on the floor: the glow of its floor ring */
const CELL = C(0.3, 0.8, 1, 1)
/** the Rogue AI's core icon: its glow */
const CORE = C(0.45, 0.92, 1, 1)
const DISC = C(0.08, 0.08, 0.1, 0.95)
const ICON = C(1, 0.95, 0.9, 1)
/** The map's glass and rim. */
const MAP_BG = C(0, 0, 0, 0.45)
const MAP_RIM = C(1, 1, 1, 0.35)

/** Marker sizes on the PC map (scaled down with the map on a phone). */
const SIZE = { self: 26, other: 24, boss: 32, drone: 18, spider: 16, cell: 18 }
/** A portrait square's side, as a share of its marker: past the ring's inner edge (0.64 of the
 *  radius), its corners inside the outer edge (0.70 x 1.41 < 1). */
const PORTRAIT = 0.7

/** Map pixels for an island position (top-left origin, north up), unclamped. */
function toMap(x: number, z: number) {
  const map = mapSize()
  return { left: ((x - VIEW.x0) / VIEW.span) * map, top: (1 - (z - VIEW.z0) / VIEW.span) * map }
}

function Marker(props: { key: string; x: number; z: number; size: number; ring: Color4; avatar?: string; icon?: string; tint?: Color4 }) {
  const map = mapSize()
  // (markers shrink with the map, though not below a size that still reads)
  const s = Math.round(props.size * Math.max(0.8, map / MAP_PC))
  const p = toMap(props.x, props.z)
  // centred on its spot, and held inside the square
  const left = Math.max(0, Math.min(map - s, p.left - s / 2))
  const top = Math.max(0, Math.min(map - s, p.top - s / 2))
  const a = Math.round(s * PORTRAIT)
  const inset = (s - a) / 2
  return (
    <UiEntity uiTransform={{ positionType: 'absolute', position: { left, top }, width: s, height: s, pointerFilter: 'none' }}>
      {props.avatar ? (
        <UiEntity
          uiTransform={{ positionType: 'absolute', position: { left: inset, top: inset }, width: a, height: a }}
          uiBackground={{ textureMode: 'stretch', avatarTexture: { userId: props.avatar } }}
        />
      ) : (
        <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 0, top: 0 }, width: s, height: s }} uiBackground={{ texture: { src: IMG('map_disc') }, textureMode: 'stretch', color: DISC }}>
          {props.icon ? (
            <UiEntity
              uiTransform={{ positionType: 'absolute', position: { left: s * 0.22, top: s * 0.22 }, width: s * 0.56, height: s * 0.56 }}
              uiBackground={{ texture: { src: IMG(props.icon) }, textureMode: 'stretch', color: props.tint ?? ICON }}
            />
          ) : null}
        </UiEntity>
      )}
      <UiEntity uiTransform={{ positionType: 'absolute', position: { left: 0, top: 0 }, width: s, height: s }} uiBackground={{ texture: { src: IMG('map_ring') }, textureMode: 'stretch', color: props.ring }} />
    </UiEntity>
  )
}

/** Where every avatar in the scene is (island coordinates), by lower-case address. */
function avatarPositions() {
  const out = new Map<string, { x: number; z: number }>()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const t = Transform.getOrNull(e as Entity)
    if (t) {
      const p = toIsland(t.position)
      out.set(id.address.toLowerCase(), { x: p.x, z: p.z })
    }
  }
  return out
}

export function MiniMap() {
  const ph = phase()
  if (!inRaid() || !isFightPhase(ph) || ph === RaidPhase.Intro) return null
  const markers = []
  // floor cells, spider bots and drones first, then the boss, the other guards and you on top: later
  // children draw over earlier
  for (const c of floorCellPositions()) markers.push(<Marker key={`c${c.id}`} x={c.x} z={c.z} size={SIZE.cell} ring={CELL} icon="power-cell" tint={C(1, 1, 1, 1)} />)
  for (const s of spiderPositions()) markers.push(<Marker key={`s${s.id}`} x={s.pos.x} z={s.pos.z} size={SIZE.spider} ring={SPIDER} icon="icon-spider" />)
  for (const d of dronePositions()) markers.push(<Marker key={`d${d.id}`} x={d.pos.x} z={d.pos.z} size={SIZE.drone} ring={DRONE} icon="icon-drones" />)
  const b = boss()
  if (b) {
    const p = bossPosAt(b, serverNow())
    markers.push(<Marker key="boss" x={p.x} z={p.z} size={SIZE.boss} ring={BOSS} icon="map_core" tint={CORE} />)
  }
  // the raid's guards only (the roster): nobody from the lobby, and not those out of the raid
  const where = avatarPositions()
  const mine = me.address.toLowerCase()
  for (const m of roster()?.list ?? []) {
    const addr = m.address.toLowerCase()
    if (addr === mine || m.state === PlayerState.Out) continue
    const p = where.get(addr)
    if (p) markers.push(<Marker key={`g${addr}`} x={p.x} z={p.z} size={SIZE.other} ring={OTHER} avatar={addr} />)
  }
  const pp = playerPos()
  markers.push(<Marker key="self" x={pp.x} z={pp.z} size={SIZE.self} ring={SELF} avatar={mine} />)

  const hallTL = toMap(HALL.x0, HALL.z1)
  const hallBR = toMap(HALL.x1, HALL.z0)
  return (
    <UiEntity
      uiTransform={{
        positionType: 'absolute',
        position: { top: MAP_MARGIN, right: MAP_MARGIN },
        width: mapSize(),
        height: mapSize(),
        borderWidth: 2,
        borderColor: MAP_RIM,
        pointerFilter: 'none'
      }}
      uiBackground={{ color: MAP_BG }}
    >
      {/* the factory's footprint */}
      <UiEntity
        uiTransform={{
          positionType: 'absolute',
          position: { left: hallTL.left, top: hallTL.top },
          width: hallBR.left - hallTL.left,
          height: hallBR.top - hallTL.top,
          borderWidth: 1,
          borderColor: C(1, 1, 1, 0.3),
          pointerFilter: 'none'
        }}
        uiBackground={{ color: C(1, 1, 1, 0.05) }}
      />
      {markers}
    </UiEntity>
  )
}
