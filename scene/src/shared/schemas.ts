import { engine, Schemas } from '@dcl/sdk/ecs'
import { isServer } from '@dcl/sdk/network'
import { AUTH_SERVER_PEER_ID } from '@dcl/sdk/network/message-bus-sync'

// Every component below is written ONLY by the Multiplayer Server and synced to clients.
// Split by change rate so a fast-changing value never resends slow data.

export const RaidState = engine.defineComponent('jj::RaidState', {
  phase: Schemas.Int,
  phaseStart: Schemas.Int64,
  phaseEnd: Schemas.Int64,
  fightStart: Schemas.Int64,
  raidId: Schemas.Int,
  players: Schemas.Int,
  enraged: Schemas.Boolean,
  resultMs: Schemas.Int,
  message: Schemas.String
})

export const Heartbeat = engine.defineComponent('jj::Heartbeat', {
  now: Schemas.Int64
})

export const BossState = engine.defineComponent('jj::BossState', {
  form: Schemas.Int,
  fx: Schemas.Float,
  fy: Schemas.Float,
  fz: Schemas.Float,
  fyaw: Schemas.Float,
  tx: Schemas.Float,
  ty: Schemas.Float,
  tz: Schemas.Float,
  tyaw: Schemas.Float,
  moveStart: Schemas.Int64,
  moveDur: Schemas.Int,
  action: Schemas.Int,
  actionId: Schemas.Int,
  actionStart: Schemas.Int64,
  actionDur: Schemas.Int,
  ax: Schemas.Float,
  az: Schemas.Float,
  ayaw: Schemas.Float,
  aparam: Schemas.Int,
  atarget: Schemas.String,
  targets: Schemas.Array(Schemas.Map({ x: Schemas.Float, z: Schemas.Float, t: Schemas.Int })),
  grillUntil: Schemas.Int64,
  formAt: Schemas.Int64
})

export const BossHealth = engine.defineComponent('jj::BossHealth', {
  hp: Schemas.Int,
  maxHp: Schemas.Int,
  armor: Schemas.Int,
  maxArmor: Schemas.Int
})

export const Roster = engine.defineComponent('jj::Roster', {
  list: Schemas.Array(
    Schemas.Map({
      address: Schemas.String,
      name: Schemas.String,
      state: Schemas.Int,
      dmg: Schemas.Int,
      downs: Schemas.Int,
      downAt: Schemas.Int64,
      x: Schemas.Float,
      z: Schemas.Float,
      flying: Schemas.Boolean,
      /** holding a power cell (shown in their hand) */
      cellOut: Schemas.Boolean,
      /** reviving a downed teammate: the heal box is in their hand instead of the rifle */
      healOut: Schemas.Boolean,
      /** health shown over their head, 0-100 (% of their jet's hull while flying, else of their own
       *  HP). Each guard reports their own (`health`): HP is kept by each client */
      hp: Schemas.Int,
      /** server ms their jet was destroyed (they parachute down) */
      ejectAt: Schemas.Int64
    })
  )
})

export const Piles = engine.defineComponent('jj::Piles', {
  hp: Schemas.Array(Schemas.Int),
  eaten: Schemas.Array(Schemas.Int64),
  maxHp: Schemas.Int
})

export const Minions = engine.defineComponent('jj::Minions', {
  list: Schemas.Array(
    Schemas.Map({
      id: Schemas.Int,
      kind: Schemas.Int,
      x: Schemas.Float,
      y: Schemas.Float,
      z: Schemas.Float,
      tx: Schemas.Float,
      ty: Schemas.Float,
      tz: Schemas.Float,
      t0: Schemas.Int64,
      speed: Schemas.Float,
      hp: Schemas.Int,
      zapAt: Schemas.Int64
    })
  )
})

export const Chunks = engine.defineComponent('jj::Chunks', {
  list: Schemas.Array(
    Schemas.Map({ id: Schemas.Int, x: Schemas.Float, z: Schemas.Float, holder: Schemas.String, born: Schemas.Int64 })
  )
})

export const Hazards = engine.defineComponent('jj::Hazards', {
  oil: Schemas.Array(Schemas.Map({ x: Schemas.Float, z: Schemas.Float, r: Schemas.Float, from: Schemas.Int64, until: Schemas.Int64 })),
  decoys: Schemas.Array(Schemas.Map({ x: Schemas.Float, z: Schemas.Float, until: Schemas.Int64 }))
})

export const Records = engine.defineComponent('jj::Records', {
  totalKills: Schemas.Int,
  best: Schemas.Array(Schemas.Map({ names: Schemas.String, ms: Schemas.Int, players: Schemas.Int })),
  slayers: Schemas.Array(Schemas.String)
})

export const Elevator = engine.defineComponent('jj::Elevator', {
  state: Schemas.Int,
  t0: Schemas.Int64,
  departAt: Schemas.Int64
})

export const Factory = engine.defineComponent('jj::Factory', {
  hp: Schemas.Int,
  maxHp: Schemas.Int,
  breached: Schemas.Boolean,
  breachAt: Schemas.Int64
})

export const Jets = engine.defineComponent('jj::Jets', {
  takenUntil: Schemas.Array(Schemas.Int64),
  heroTaken: Schemas.Boolean
})

export const SYNC_IDS = {
  raid: 101,
  heartbeat: 102,
  boss: 103,
  health: 104,
  roster: 105,
  piles: 106,
  minions: 107,
  chunks: 108,
  hazards: 109,
  records: 110,
  elevator: 111,
  factory: 112,
  jets: 113
}

if (isServer()) {
  const serverOnly = (v: { senderAddress: string }) => v.senderAddress === AUTH_SERVER_PEER_ID
  RaidState.validateBeforeChange(serverOnly)
  Heartbeat.validateBeforeChange(serverOnly)
  BossState.validateBeforeChange(serverOnly)
  BossHealth.validateBeforeChange(serverOnly)
  Roster.validateBeforeChange(serverOnly)
  Piles.validateBeforeChange(serverOnly)
  Minions.validateBeforeChange(serverOnly)
  Chunks.validateBeforeChange(serverOnly)
  Hazards.validateBeforeChange(serverOnly)
  Records.validateBeforeChange(serverOnly)
  Elevator.validateBeforeChange(serverOnly)
  Factory.validateBeforeChange(serverOnly)
  Jets.validateBeforeChange(serverOnly)
}
