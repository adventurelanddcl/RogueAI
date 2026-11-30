// The Rogue AI Multiplayer Server: owns the story (elevator, assembly, breakout, air battle), the boss brain,
// minions, pylons, the factory's health and records. Clients only send intent; everything is validated here.
import { engine, Entity, PlayerIdentityData, Transform } from '@dcl/sdk/ecs'
import { syncEntity } from '@dcl/sdk/network'
import { Storage } from '@dcl/sdk/server'
import {
  ARENA,
  BOSS,
  BREACH,
  BossAction,
  BossForm,
  CHUNK_LIFETIME_MS,
  ELEVATOR_TIMING,
  ElevatorState,
  BELLY_DROP,
  EMP,
  FACTORY,
  HALL,
  HERO_JET,
  HitPart,
  HitTarget,
  MAX_CHUNKS,
  MINION,
  MinionKind,
  PARKED_JETS,
  PILES,
  PLANE,
  POUNCE,
  PLAYER,
  PlayerState,
  RaidPhase,
  REACH,
  TIMING,
  BREAKOUT,
  GRAB,
  LIGHTNING,
  SLAM,
  MAGNET_TRACK,
  beamYawOffset,
  Weapon,
  bossMaxHp,
  factoryMaxHp,
  grabYaw,
  inCabin,
  inLiftShaft,
  isFightPhase,
  LASER,
  overIsland,
  pileMaxHp,
  toIsland
} from '../shared/config'
import { RING_MAX, RING_SPEED, STOMP, bossPosAt, clampToArena, clampToHall, dist2, minionPosAt, rayToHallEdge, yawTo } from '../shared/math'
import { Fx, room } from '../shared/messages'
import {
  BossHealth,
  BossState,
  Chunks,
  Elevator,
  Factory,
  Hazards,
  Heartbeat,
  Jets,
  Minions,
  Piles,
  RaidState,
  Records,
  Roster,
  SYNC_IDS
} from '../shared/schemas'

type Member = {
  address: string
  name: string
  state: PlayerState
  dmg: number
  downs: number
  downAt: number
  x: number
  z: number
  lastRivet: number
  lastGun: number
  lastRocket: number
  lastThrow: number
  /** shots passed on to the others (`fire`) in the current second, and when that second began */
  fires: number
  firesAt: number
  joinedAt: number
  flying: boolean
  cellOut: boolean
  /** reviving a teammate: the heal box in hand (since healSince) */
  healOut: boolean
  healSince: number
  ejectAt: number
  /** health shown over their head, 0-100, as the guard reports it (`health`) */
  hp: number
}

type MinionRec = {
  id: number
  kind: MinionKind
  x: number
  y: number
  z: number
  tx: number
  ty: number
  tz: number
  t0: number
  speed: number
  hp: number
  zapAt: number
  born: number
  nextThink: number
  cooldownUntil: number
}

type ChunkRec = { id: number; x: number; z: number; holder: string; born: number }
type Save = { kills: number; bestMs: number; trophy: boolean; lastWin: number }
type Best = { names: string; ms: number; players: number }

const log = (...a: unknown[]) => console.log('[SERVER]', ...a)

// ------------------------------------------------------------------------- state
const B = {
  form: BossForm.Dormant as BossForm,
  fx: ARENA.cx,
  fy: 0,
  fz: ARENA.cz,
  fyaw: 180,
  tx: ARENA.cx,
  ty: 0,
  tz: ARENA.cz,
  tyaw: 180,
  moveStart: 0,
  moveDur: 0,
  action: BossAction.Idle as BossAction,
  actionId: 0,
  actionStart: 0,
  actionDur: 0,
  ax: 0,
  az: 0,
  ayaw: 0,
  aparam: 0,
  atarget: '',
  targets: [] as { x: number; z: number; t: number }[],
  grillUntil: 0,
  formAt: 0,
  busyUntil: 0,
  lastStagger: 0,
  feastDone: [false, false],
  ratsFilmed: false,
  feastPile: -1,
  feastDmg: 0,
  history: [] as BossAction[],
  cooldowns: new Map<BossAction, number>()
}

const S = {
  phase: RaidPhase.Lobby as RaidPhase,
  phaseStart: 0,
  phaseEnd: 0,
  fightStart: 0,
  raidId: 0,
  enraged: false,
  resultMs: 0,
  message: '',
  members: new Map<string, Member>(),
  hp: bossMaxHp(1),
  maxHp: bossMaxHp(1),
  armor: 0,
  maxArmor: 0,
  pileHp: PILES.map(() => pileMaxHp(1)),
  pileEaten: PILES.map(() => 0),
  pileMax: pileMaxHp(1),
  minions: [] as MinionRec[],
  nextMinionId: 1,
  chunks: [] as ChunkRec[],
  nextChunkId: 1,
  oil: [] as { x: number; z: number; r: number; from: number; until: number }[],
  decoys: [] as { x: number; z: number; until: number }[],
  records: { totalKills: 0, best: [] as Best[], slayers: [] as string[] },
  saves: new Map<string, Save>(),
  loaded: new Set<string>(),
  present: new Map<string, number>(),
  reported: new Map<string, { x: number; y: number; z: number; at: number }>(),
  events: [] as { at: number; actionId: number; fn: () => void }[],
  dirty: new Set<string>(),
  lastSlowFlush: 0,
  elevator: { state: ElevatorState.TopOpen as ElevatorState, t0: 0, departAt: 0 },
  factory: { hp: FACTORY.hp, maxHp: FACTORY.hp, breached: false, breachAt: 0 },
  jetsTaken: PARKED_JETS.map(() => 0),
  heroTaken: false
}

const E: Record<string, Entity> = {}
let now = Date.now()

function dirty(...keys: string[]) {
  for (const k of keys) S.dirty.add(k)
}

// --------------------------------------------------------------------- init/sync
export function initServer() {
  const mk = (key: keyof typeof SYNC_IDS) => {
    const e = engine.addEntity()
    E[key] = e
    return e
  }
  RaidState.create(mk('raid'), raidData())
  Heartbeat.create(mk('heartbeat'), { now: Date.now() })
  BossState.create(mk('boss'), bossData())
  BossHealth.create(mk('health'), { hp: S.hp, maxHp: S.maxHp, armor: 0, maxArmor: 0 })
  Roster.create(mk('roster'), { list: [] })
  Piles.create(mk('piles'), { hp: S.pileHp, eaten: S.pileEaten, maxHp: S.pileMax })
  Minions.create(mk('minions'), { list: [] })
  Chunks.create(mk('chunks'), { list: [] })
  Hazards.create(mk('hazards'), { oil: [], decoys: [] })
  Records.create(mk('records'), S.records)
  Elevator.create(mk('elevator'), S.elevator)
  Factory.create(mk('factory'), S.factory)
  Jets.create(mk('jets'), { takenUntil: S.jetsTaken, heroTaken: false })
  for (const key of Object.keys(SYNC_IDS) as (keyof typeof SYNC_IDS)[]) {
    const comp = {
      raid: RaidState,
      heartbeat: Heartbeat,
      boss: BossState,
      health: BossHealth,
      roster: Roster,
      piles: Piles,
      minions: Minions,
      chunks: Chunks,
      hazards: Hazards,
      records: Records,
      elevator: Elevator,
      factory: Factory,
      jets: Jets
    }[key]
    syncEntity(E[key], [comp.componentId], SYNC_IDS[key])
  }

  registerHandlers()
  void loadRecords()

  let acc = 0
  let hb = 0
  engine.addSystem((dt) => {
    acc += dt
    hb += dt
    if (hb * 1000 >= TIMING.heartbeatMs) {
      hb = 0
      Heartbeat.createOrReplace(E.heartbeat, { now: Date.now() })
    }
    if (acc < 0.1) return
    acc = 0
    try {
      tick()
    } catch (e) {
      console.error('[SERVER] tick failed', e)
    }
  })
  log('ROGUE AI server ready')
}

function raidData() {
  return {
    phase: S.phase,
    phaseStart: S.phaseStart,
    phaseEnd: S.phaseEnd,
    fightStart: S.fightStart,
    raidId: S.raidId,
    players: S.members.size,
    enraged: S.enraged,
    resultMs: S.resultMs,
    message: S.message
  }
}

function bossData() {
  return {
    form: B.form,
    fx: B.fx,
    fy: B.fy,
    fz: B.fz,
    fyaw: B.fyaw,
    tx: B.tx,
    ty: B.ty,
    tz: B.tz,
    tyaw: B.tyaw,
    moveStart: B.moveStart,
    moveDur: B.moveDur,
    action: B.action,
    actionId: B.actionId,
    actionStart: B.actionStart,
    actionDur: B.actionDur,
    ax: B.ax,
    az: B.az,
    ayaw: B.ayaw,
    aparam: B.aparam,
    atarget: B.atarget,
    targets: B.targets,
    grillUntil: B.grillUntil,
    formAt: B.formAt
  }
}

function flush() {
  const slowOk = now - S.lastSlowFlush >= 200
  if (S.dirty.has('raid')) RaidState.createOrReplace(E.raid, raidData())
  if (S.dirty.has('boss')) BossState.createOrReplace(E.boss, bossData())
  if (S.dirty.has('roster')) {
    Roster.createOrReplace(E.roster, {
      list: [...S.members.values()].map((m) => ({
        address: m.address,
        name: m.name,
        state: m.state,
        dmg: m.dmg,
        downs: m.downs,
        downAt: m.downAt,
        x: m.x,
        z: m.z,
        flying: m.flying,
        cellOut: m.cellOut,
        healOut: m.healOut,
        ejectAt: m.ejectAt,
        hp: m.hp
      }))
    })
  }
  if (S.dirty.has('piles')) Piles.createOrReplace(E.piles, { hp: S.pileHp, eaten: S.pileEaten, maxHp: S.pileMax })
  if (S.dirty.has('chunks')) Chunks.createOrReplace(E.chunks, { list: S.chunks })
  if (S.dirty.has('hazards')) Hazards.createOrReplace(E.hazards, { oil: S.oil, decoys: S.decoys })
  if (S.dirty.has('records')) Records.createOrReplace(E.records, S.records)
  if (S.dirty.has('elevator')) Elevator.createOrReplace(E.elevator, S.elevator)
  if (S.dirty.has('jets')) Jets.createOrReplace(E.jets, { takenUntil: S.jetsTaken, heroTaken: S.heroTaken })
  const keep = new Set<string>()
  if (S.dirty.has('factory')) {
    if (slowOk) Factory.createOrReplace(E.factory, S.factory)
    else keep.add('factory')
  }
  if (S.dirty.has('health')) {
    if (slowOk) BossHealth.createOrReplace(E.health, { hp: S.hp, maxHp: S.maxHp, armor: S.armor, maxArmor: S.maxArmor })
    else keep.add('health')
  }
  if (S.dirty.has('minions')) {
    if (slowOk) {
      Minions.createOrReplace(E.minions, {
        list: S.minions.map((m) => ({
          id: m.id,
          kind: m.kind,
          x: m.x,
          y: m.y,
          z: m.z,
          tx: m.tx,
          ty: m.ty,
          tz: m.tz,
          t0: m.t0,
          speed: m.speed,
          hp: m.hp,
          zapAt: m.zapAt
        }))
      })
    } else keep.add('minions')
  }
  if (slowOk && (S.dirty.has('health') || S.dirty.has('minions') || S.dirty.has('factory'))) S.lastSlowFlush = now
  S.dirty = keep
}

// --------------------------------------------------------------------- players
/** Shots a guard may have passed on to the others (`fire`) in a second: the jet's guns fire about
 *  8 a second plus a rocket now and then, the rifle under 5. */
const FIRE_PER_SEC = 14

const addrEntity = new Map<string, Entity>()

function scanPlayers() {
  addrEntity.clear()
  for (const [e, id] of engine.getEntitiesWith(PlayerIdentityData)) {
    const a = id.address.toLowerCase()
    addrEntity.set(a, e)
    S.present.set(a, now)
    if (!S.loaded.has(a)) {
      S.loaded.add(a)
      void loadSave(a)
    }
  }
  for (const [a, m] of S.members) {
    const seen = S.present.get(a) ?? 0
    if (now - seen > 6000) {
      log('member left scene', m.name)
      removeMember(a)
    }
  }
}

function posOf(address: string): { x: number; y: number; z: number } | null {
  const e = addrEntity.get(address)
  if (e !== undefined) {
    const t = Transform.getOrNull(e)
    // player transforms are in scene coordinates; the game runs in island coordinates
    if (t) return toIsland(t.position)
  }
  const r = S.reported.get(address)
  if (r && now - r.at < 4000) return r
  return null
}

function aliveMembers() {
  return [...S.members.values()].filter((m) => m.state === PlayerState.Alive)
}

function removeMember(address: string) {
  const m = S.members.get(address)
  if (!m) return
  S.members.delete(address)
  dropChunksOf(address)
  dirty('roster', 'raid')
  if (S.members.size === 0 && S.phase !== RaidPhase.Lobby && S.phase !== RaidPhase.Victory && S.phase !== RaidPhase.Wipe) {
    toLobby()
  }
}

// ---------------------------------------------------------------------- phases
function setPhase(p: RaidPhase, dur: number) {
  S.phase = p
  S.phaseStart = now
  S.phaseEnd = dur > 0 ? now + dur : 0
  dirty('raid')
  log('phase', RaidPhase[p])
}

function resetArena() {
  S.minions = []
  S.chunks = []
  S.oil = []
  S.decoys = []
  S.events = []
  S.pileMax = pileMaxHp(Math.max(1, S.members.size))
  S.pileHp = PILES.map(() => S.pileMax)
  S.pileEaten = PILES.map(() => 0)
  dirty('minions', 'chunks', 'hazards', 'piles')
}

function toLobby() {
  setPhase(RaidPhase.Lobby, 0)
  S.members.clear()
  S.enraged = false
  S.message = ''
  resetArena()
  B.form = BossForm.Dormant
  B.formAt = now
  const cur = bossPosAt(B, now)
  placeBoss(cur.x, cur.z, cur.yaw, 0)
  startAction(BossAction.Idle, 0)
  B.busyUntil = now + 3000
  S.hp = S.maxHp = bossMaxHp(1)
  S.armor = S.maxArmor = 0
  S.factory = { hp: FACTORY.hp, maxHp: FACTORY.hp, breached: false, breachAt: 0 }
  S.jetsTaken = PARKED_JETS.map(() => 0)
  S.heroTaken = false
  if (S.elevator.state !== ElevatorState.TopOpen) {
    S.elevator = { state: ElevatorState.Returning, t0: now, departAt: 0 }
  } else S.elevator.departAt = 0
  dirty('roster', 'health', 'boss', 'factory', 'jets', 'elevator')
}

function startCountdown() {
  S.raidId++
  S.message = ''
  S.resultMs = 0
  resetArena()
  S.elevator.departAt = now + ELEVATOR_TIMING.boardMs
  dirty('elevator')
  setPhase(RaidPhase.Countdown, ELEVATOR_TIMING.boardMs)
}

function startDescent() {
  setPhase(RaidPhase.Descent, ELEVATOR_TIMING.closeMs + ELEVATOR_TIMING.rideMs + 400)
}

function startIntro() {
  const n = Math.max(1, S.members.size)
  S.maxHp = bossMaxHp(n)
  S.hp = S.maxHp
  S.armor = S.maxArmor = 0
  S.enraged = false
  B.feastDone = [false, false]
  B.ratsFilmed = false
  B.cooldowns.clear()
  B.history = []
  resetArena()
  // the core flies to the middle of the hall and pulls its body together
  moveTo(ARENA.cx, ARENA.cz + 4, 6, now)
  B.form = BossForm.Walker
  B.formAt = now + 1200
  startAction(BossAction.Assemble, TIMING.introMs, {}, true)
  setPhase(RaidPhase.Intro, TIMING.introMs)
  radio('It is building itself a body. Everyone, open fire when it moves!')
  dirty('health', 'raid')
}

function startFightPhase(p: RaidPhase) {
  if (p === RaidPhase.P1) S.fightStart = now
  setPhase(p, 0)
  if (p === RaidPhase.P3) {
    const n = Math.max(1, S.members.size)
    S.factory.maxHp = factoryMaxHp(n)
    S.factory.hp = S.factory.maxHp
    dirty('factory')
    startAction(BossAction.Fly, 1500, {}, true)
    B.busyUntil = now + 1500
    radio('It is going for the factory! Get in the jets and keep it busy!')
    return
  }
  startAction(BossAction.Roar, 2200)
  B.busyUntil = now + 2600
}

function toRoller() {
  setPhase(RaidPhase.T1, TIMING.t1Ms)
  S.minions = S.minions.filter((m) => m.kind === MinionKind.Rat)
  dirty('minions')
  const cur = bossPosAt(B, now)
  placeBoss(cur.x, cur.z, cur.yaw, 0)
  const home = clampToArena(cur.x, cur.z, 8)
  moveTo(home.x, home.z, 4, now + 400)
  startAction(BossAction.Transform, TIMING.t1Ms, { aparam: 1 }, true)
  B.form = BossForm.Roller
  B.formAt = now + 1800
  B.busyUntil = now + TIMING.t1Ms
  radio('It swapped its legs for wheels. Watch the charge lanes!')
}

function toBreakout() {
  setPhase(RaidPhase.T2, TIMING.t2Ms)
  S.minions = []
  S.chunks = []
  S.oil = []
  S.events = []
  dirty('minions', 'chunks', 'hazards')
  const cur = bossPosAt(B, now)
  placeBoss(cur.x, cur.z, cur.yaw, 0)
  const yaw = yawTo(cur.x, cur.z, BREACH.x, BREACH.z)
  startAction(BossAction.Roar, 1500, {}, true)
  turnTo(yaw, now, 700)
  B.busyUntil = now + TIMING.t2Ms
  // every pylon still standing is drained into a shield for the air battle
  const n = Math.max(1, S.members.size)
  let drained = 0
  PILES.forEach((p, i) => {
    if (S.pileHp[i] > 0 && S.pileEaten[i] === 0) {
      drained++
      S.pileEaten[i] = now + 400 + i * 220
      room.send('fx', { kind: Fx.PileEaten, x: p.x, y: 0, z: p.z, a: i, s: '' })
    }
  })
  S.maxArmor = Math.round(drained * BOSS.armorPerPile * (1 + 0.5 * (n - 1)))
  S.armor = S.maxArmor
  S.message = drained ? `THE ROGUE AI DRAINED ${drained} PYLON${drained > 1 ? 'S' : ''} INTO A SHIELD` : 'NO PYLONS LEFT - THE ROGUE AI HAS NO SHIELD'
  dirty('piles', 'health', 'raid')
  radio('It is heading for the north wall... it is breaking out!')

  const startAt = now
  const at = (ms: number, fn: () => void) => S.events.push({ at: startAt + ms, actionId: -1, fn })
  at(1500, () => {
    const c = bossPosAt(B, now)
    startAction(BossAction.Charge, 2600, { ax: BREACH.x, az: BREACH.z - 3, ayaw: 0, aparam: 400 }, true)
    const travel = moveTo(BREACH.x, BREACH.z - 3.5, 18, now + 400, 0, true)
    B.busyUntil = now + TIMING.t2Ms
    void c
    at(1500 + 400 + travel, () => {
      S.factory.breached = true
      S.factory.breachAt = now
      dirty('factory')
      room.send('fx', { kind: Fx.WallBreach, x: BREACH.x, y: 6, z: BREACH.z, a: 0, s: '' })
      // out onto the airfield to the hero jet, and onto it the moment it gets there: the walk lasts
      // until the absorb (the breakout camera reads the absorb's time off it), the lift-off follows
      // BREAKOUT.liftMs later, and the jet stage starts BREAKOUT.tailMs after that
      const walk = 300 + moveTo(HERO_JET.x, HERO_JET.z - 6.5, 5.5, now + 300, 0, true) + BREAKOUT.pauseMs
      startAction(BossAction.Walk, walk, {}, true)
      radio('It is going for the hero jet... it is giving itself wings!')
      const absorbAt = now + walk - startAt
      at(absorbAt, () => {
        startAction(BossAction.Absorb, 2400, { ax: HERO_JET.x, az: HERO_JET.z }, true)
        B.form = BossForm.Jet
        B.formAt = now + 500
        S.heroTaken = true
        dirty('jets')
      })
      at(absorbAt + BREAKOUT.liftMs, () => {
        const c = bossPosAt(B, now)
        startAction(BossAction.Takeoff, 3600, {}, true)
        moveTo3(c.x, 22, c.z + 8, 7, now, 0)
      })
      S.phaseEnd = Math.min(S.phaseEnd, startAt + absorbAt + BREAKOUT.liftMs + BREAKOUT.tailMs)
      B.busyUntil = S.phaseEnd
      dirty('raid')
    })
  })
}

function victory() {
  const ms = now - S.fightStart
  S.resultMs = ms
  S.message = ''
  setPhase(RaidPhase.Victory, TIMING.victoryMs)
  S.minions = []
  S.events = []
  dirty('minions')
  const cur = bossPosAt(B, now)
  placeBoss(cur.x, cur.z, cur.yaw, cur.y)
  if (cur.y > 0.5) moveTo3(cur.x, 0, cur.z, Math.max(10, cur.y / 2), now, cur.yaw)
  B.form = BossForm.Wrecked
  B.formAt = now + Math.round((cur.y / Math.max(10, cur.y / 2)) * 1000)
  startAction(BossAction.Dying, TIMING.victoryMs, {}, true)
  S.hp = 0
  dirty('health')
  radio('You did it. The Rogue AI is offline. The factory is safe.')
  const rows = [...S.members.values()]
    .sort((a, b) => b.dmg - a.dmg)
    .map((m) => ({ name: m.name, dmg: m.dmg, downs: m.downs }))
  // every guard in the squad, one after another (the board wraps them)
  const names = rows.map((r) => r.name).join(', ').slice(0, 200)
  const prevBest = S.records.best.length ? S.records.best[0].ms : 1e12
  S.records.totalKills++
  S.records.best = [...S.records.best, { names, ms, players: S.members.size }].sort((a, b) => a.ms - b.ms).slice(0, 5)
  for (const m of S.members.values()) {
    if (!S.records.slayers.includes(m.address)) S.records.slayers.push(m.address)
  }
  if (S.records.slayers.length > 80) S.records.slayers = S.records.slayers.slice(-80)
  dirty('records')
  room.send('results', { ms, record: ms < prevBest, rows })
  void persistVictory(ms)
}

function wipe(message: string) {
  S.message = message
  setPhase(RaidPhase.Wipe, S.factory.hp <= 0 ? TIMING.collapseMs : TIMING.wipeMs)
  S.minions = []
  S.events = []
  dirty('minions')
  const cur = bossPosAt(B, now)
  placeBoss(cur.x, cur.z, cur.yaw, cur.y)
  startAction(BossAction.Roar, 2500, {}, true)
  radio(message.includes('FACTORY') ? 'The factory... it is gone.' : 'Fall back! Everyone, fall back!')
}

function radio(text: string) {
  room.send('fx', { kind: Fx.Radio, x: 0, y: 0, z: 0, a: 0, s: text })
}

// ----------------------------------------------------------------------- tick
function tick() {
  now = Date.now()
  scanPlayers()
  runEvents()
  elevatorTick()

  switch (S.phase) {
    case RaidPhase.Lobby:
      dormantTick()
      break
    case RaidPhase.Countdown:
      dormantTick()
      if (S.members.size === 0) toLobby()
      break
    case RaidPhase.Descent:
      dormantTick()
      break
    case RaidPhase.Intro:
      if (now >= S.phaseEnd) startFightPhase(RaidPhase.P1)
      break
    case RaidPhase.T1:
      if (now >= S.phaseEnd) startFightPhase(RaidPhase.P2)
      break
    case RaidPhase.T2:
      if (now >= S.phaseEnd) startFightPhase(RaidPhase.P3)
      break
    case RaidPhase.P1:
    case RaidPhase.P2:
    case RaidPhase.P3:
      fightTick()
      break
    case RaidPhase.Victory:
    case RaidPhase.Wipe:
      if (now >= S.phaseEnd) toLobby()
      break
  }
  if (S.phase !== RaidPhase.Lobby) {
    minionsTick()
    chunksTick()
    hazardsTick()
  }
  flush()
}

function elevatorTick() {
  const el = S.elevator
  const T = ELEVATOR_TIMING
  const since = now - el.t0
  switch (el.state) {
    case ElevatorState.TopOpen:
      if (el.departAt > 0 && now >= el.departAt) {
        S.elevator = { state: ElevatorState.Closing, t0: now, departAt: 0 }
        dirty('elevator')
        if (S.phase === RaidPhase.Countdown) startDescent()
      }
      break
    case ElevatorState.Closing:
      if (since >= T.closeMs) {
        S.elevator = { state: ElevatorState.Descending, t0: now, departAt: 0 }
        dirty('elevator')
      }
      break
    case ElevatorState.Descending:
      if (since >= T.rideMs) {
        S.elevator = { state: ElevatorState.BottomOpen, t0: now, departAt: 0 }
        dirty('elevator')
        if (S.phase === RaidPhase.Descent) startIntro()
      }
      break
    case ElevatorState.BottomOpen:
      if (since >= T.openMs + T.dwellMs) {
        S.elevator = { state: ElevatorState.Returning, t0: now, departAt: 0 }
        dirty('elevator')
      }
      break
    case ElevatorState.Returning:
      if (since >= T.closeMs + T.rideMs) {
        S.elevator = { state: ElevatorState.TopOpen, t0: now, departAt: 0 }
        dirty('elevator')
      }
      break
  }
}

/** Before the fight the AI core drifts around the hall looking for a body. */
function dormantTick() {
  if (now < B.busyUntil) return
  const a = Math.random() * Math.PI * 2
  const r = 6 + Math.random() * 14
  const dur = moveTo(ARENA.cx + Math.cos(a) * r, ARENA.cz + Math.sin(a) * r, 3.2, now)
  startAction(BossAction.Idle, dur, {}, true)
  B.busyUntil = now + dur + 1800
}

function fightTick() {
  const t = now - S.fightStart
  if (!S.enraged && t >= TIMING.enrageMs) {
    S.enraged = true
    S.message = 'THE ROGUE AI IS OVERCLOCKING!'
    dirty('raid')
  }
  if (t >= TIMING.timeoutMs) {
    wipe('THE ROGUE AI ESCAPED - THE FACTORY IS LOST')
    return
  }
  // nobody left standing to revive the downed (a guard alone: as soon as they go down): the raid is
  // lost and everyone goes back to the lobby
  if (S.members.size > 0 && aliveMembers().length === 0) {
    wipe('DEFEAT')
    return
  }
  if (B.action === BossAction.Feast && B.feastDmg >= BOSS.feastBreak * S.maxHp) breakFeast()
  magnetTrack()
  if (now >= B.busyUntil) {
    if (S.phase === RaidPhase.P3) airThink()
    else bossThink()
  }
}

// ---------------------------------------------------------------- boss motion
function placeBoss(x: number, z: number, yaw: number, y = 0) {
  B.fx = B.tx = x
  B.fy = B.ty = y
  B.fz = B.tz = z
  B.fyaw = B.tyaw = yaw
  B.moveStart = now
  B.moveDur = 0
  dirty('boss')
}

function moveTo(x: number, z: number, speed: number, start = now, faceYaw?: number, unclamped = false) {
  const cur = bossPosAt(B, start)
  const p = unclamped ? { x, z } : clampToHall(x, z, REACH.boss, REACH.bossCorner)
  const d = dist2(cur.x, cur.z, p.x, p.z)
  B.fx = cur.x
  B.fy = cur.y
  B.fz = cur.z
  B.fyaw = cur.yaw
  B.tx = p.x
  B.ty = cur.y
  B.tz = p.z
  B.tyaw = faceYaw ?? (d > 0.3 ? yawTo(cur.x, cur.z, p.x, p.z) : cur.yaw)
  B.moveStart = start
  B.moveDur = Math.max(1, Math.round((d / speed) * 1000))
  dirty('boss')
  return B.moveDur
}

function moveTo3(x: number, y: number, z: number, speed: number, start = now, faceYaw?: number) {
  const cur = bossPosAt(B, start)
  const d = Math.hypot(x - cur.x, y - cur.y, z - cur.z)
  B.fx = cur.x
  B.fy = cur.y
  B.fz = cur.z
  B.fyaw = cur.yaw
  B.tx = Math.max(10, Math.min(150, x))
  B.ty = Math.max(0, Math.min(70, y))
  B.tz = Math.max(10, Math.min(150, z))
  B.tyaw = faceYaw ?? (Math.hypot(x - cur.x, z - cur.z) > 0.5 ? yawTo(cur.x, cur.z, x, z) : cur.yaw)
  B.moveStart = start
  B.moveDur = Math.max(1, Math.round((d / speed) * 1000))
  dirty('boss')
  return B.moveDur
}

function turnTo(yaw: number, start: number, dur: number) {
  const cur = bossPosAt(B, start)
  B.fx = B.tx = cur.x
  B.fy = B.ty = cur.y
  B.fz = B.tz = cur.z
  B.fyaw = cur.yaw
  B.tyaw = yaw
  B.moveStart = start
  B.moveDur = dur
  dirty('boss')
}

function startAction(
  action: BossAction,
  dur: number,
  f: { ax?: number; az?: number; ayaw?: number; aparam?: number; atarget?: string; targets?: { x: number; z: number; t: number }[] } = {},
  keepMotion = false
) {
  if (!keepMotion) {
    const cur = bossPosAt(B, now)
    B.fx = B.tx = cur.x
    B.fy = B.ty = cur.y
    B.fz = B.tz = cur.z
    B.fyaw = B.tyaw = cur.yaw
    B.moveStart = now
    B.moveDur = 0
  }
  B.action = action
  B.actionId++
  B.actionStart = now
  B.actionDur = dur
  B.ax = f.ax ?? 0
  B.az = f.az ?? 0
  B.ayaw = f.ayaw ?? 0
  B.aparam = f.aparam ?? 0
  B.atarget = f.atarget ?? ''
  B.targets = f.targets ?? []
  const gap = S.enraged ? 250 : 650
  B.busyUntil = now + dur + gap
  B.history.push(action)
  if (B.history.length > 6) B.history.shift()
  dirty('boss')
}

function schedule(delay: number, fn: () => void) {
  S.events.push({ at: now + delay, actionId: B.actionId, fn })
}

function runEvents() {
  if (!S.events.length) return
  const due = S.events.filter((e) => e.at <= now)
  if (!due.length) return
  S.events = S.events.filter((e) => e.at > now)
  for (const e of due) {
    if (e.actionId !== -1 && e.actionId !== B.actionId) continue
    try {
      e.fn()
    } catch (err) {
      console.error('[SERVER] event failed', err)
    }
  }
}

// ------------------------------------------------------------------- targeting
function rand(a: number, b: number) {
  return a + Math.random() * (b - a)
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

function targetPoint(): { x: number; z: number; address: string } {
  const withPos = aliveMembers()
    .filter((m) => !m.flying)
    .map((m) => ({ m, p: posOf(m.address) }))
    .filter((x) => x.p !== null && x.p.y < 8)
  if (!withPos.length) return { x: ARENA.cx, z: ARENA.cz - 10, address: '' }
  const t = pick(withPos)
  return { x: t.p!.x, z: t.p!.z, address: t.m.address }
}

function membersPositions() {
  return aliveMembers()
    .filter((m) => !m.flying)
    .map((m) => posOf(m.address))
    .filter((p): p is { x: number; y: number; z: number } => p !== null && p.y < 8)
}

function nearestMemberDist(x: number, z: number) {
  let best = 1e9
  for (const p of membersPositions()) best = Math.min(best, dist2(x, z, p.x, p.z))
  return best
}

// --------------------------------------------------------------------- brain
type Choice = { a: BossAction; w: number; cd?: number }

function bossThink() {
  const cur = bossPosAt(B, now)
  const frac = S.hp / S.maxHp
  const n = Math.max(1, S.members.size)
  for (let i = 0; i < BOSS.feastAt.length; i++) {
    if (!B.feastDone[i] && frac <= BOSS.feastAt[i]) {
      B.feastDone[i] = true
      const pileIdx = nearestPile(cur.x, cur.z)
      if (pileIdx >= 0) {
        doFeast(pileIdx)
        return
      }
    }
  }
  const near = nearestMemberDist(cur.x, cur.z)
  let pool: Choice[]
  if (S.phase === RaidPhase.P1) {
    if (near > 15 && B.history[B.history.length - 1] !== BossAction.Walk) {
      const t = targetPoint()
      const dur = moveTo(t.x, t.z, BOSS.walkSpeed * (S.enraged ? 1.4 : 1))
      startAction(BossAction.Walk, Math.min(dur, 2600), {}, true)
      return
    }
    pool = [
      { a: BossAction.CraneSlam, w: 3 },
      { a: BossAction.Volley, w: 2.2 },
      { a: BossAction.Magnet, w: 1.8, cd: 9000 },
      { a: BossAction.Lightning, w: near < LIGHTNING.range ? 2.6 : 0, cd: 8000 },
      { a: BossAction.Grab, w: near < 14 ? 2.4 : 0, cd: 12000 },
      { a: BossAction.SummonRats, w: 3.6, cd: BELLY_DROP.cooldownP1 },
      { a: BossAction.Stomp, w: 1.8, cd: 11000 }
    ]
  } else {
    pool = [
      { a: BossAction.Charge, w: 4 },
      { a: BossAction.OilSpray, w: 1.8, cd: 10000 },
      { a: BossAction.TireBarrage, w: 2.2, cd: 7000 },
      { a: BossAction.Magnet, w: 1.4, cd: 10000 },
      { a: BossAction.CraneSlam, w: 1.6 },
      { a: BossAction.Grab, w: near < 14 ? 1.8 : 0, cd: 12000 },
      { a: BossAction.SummonRats, w: 3.0, cd: BELLY_DROP.cooldownP2 }
    ]
  }
  const last = B.history[B.history.length - 1]
  const options = pool.filter((c) => c.w > 0 && c.a !== last && (B.cooldowns.get(c.a) ?? 0) <= now)
  const total = options.reduce((s, c) => s + c.w, 0)
  let r = Math.random() * total
  let choice = options[0]
  for (const c of options) {
    r -= c.w
    if (r <= 0) {
      choice = c
      break
    }
  }
  if (!choice) {
    startAction(BossAction.Idle, 800)
    return
  }
  if (choice.cd) B.cooldowns.set(choice.a, now + choice.cd)
  switch (choice.a) {
    case BossAction.CraneSlam:
      return doSlam()
    case BossAction.Magnet:
      return doMagnet()
    case BossAction.Volley:
      return doVolley(n)
    case BossAction.Lightning:
      return doLightning()
    case BossAction.SummonRats:
      return doRats(n)
    case BossAction.Charge:
      return doCharge()
    case BossAction.OilSpray:
      return doOil(n)
    case BossAction.TireBarrage:
      return doTires(n)
    case BossAction.Stomp:
      return doStomp()
    case BossAction.Grab:
      return doGrab()
  }
}

/** How far right of its centre the boss's crane arm hangs (the shoulder, rig x). */

// The claw grab: it strikes at the nearest guard on foot (atarget) where they stand (ax, az), stepping
// in first if they are beyond the arm's reach, and turned so the arm, on its right shoulder, swings
// straight down onto them. Caught or not is judged by that guard's own client, which also hoists and
// smashes them (attacks.ts); everyone sees the claw.
function doGrab() {
  const cur = bossPosAt(B, now)
  let best: { m: Member; p: { x: number; y: number; z: number } } | null = null
  let bd = 1e9
  for (const m of aliveMembers()) {
    if (m.flying) continue
    const p = posOf(m.address)
    if (!p || p.y > 3) continue
    const d = dist2(cur.x, cur.z, p.x, p.z)
    if (d < bd) {
      bd = d
      best = { m, p }
    }
  }
  if (!best) return doSlam()
  const t = best.p
  // where it will stand: a step in when out of reach
  let fin = { x: cur.x, z: cur.z }
  if (bd > 10) {
    const a = (yawTo(cur.x, cur.z, t.x, t.z) * Math.PI) / 180
    const k = Math.min(bd - 8, 7)
    fin = clampToHall(cur.x + Math.sin(a) * k, cur.z + Math.cos(a) * k, REACH.boss, REACH.bossCorner)
  }
  // (each client then turns it after the guard while the arm winds up: attacks.ts grab)
  const yaw = grabYaw(fin.x, fin.z, t.x, t.z)
  startAction(BossAction.Grab, GRAB.ms, { ax: t.x, az: t.z, ayaw: yaw, atarget: best.m.address })
  if (bd > 10) {
    const k = dist2(cur.x, cur.z, fin.x, fin.z)
    moveTo(fin.x, fin.z, Math.max(5, k / 1.1), now, yaw)
  } else turnTo(yaw, now, 400)
}

// The tractor beam follows its guard: while it fires, the boss turns (and the beam with it) toward where
// they are now, easing in and out and at most MAGNET_TRACK m/s across at their distance, a small turn
// every 100 ms. Each client runs the same tracking every frame for a smooth turn (attacks.ts); this
// keeps the synced facing close to it.
let magnetNext = 0
let magnetLast = 0
function magnetTrack() {
  if (B.action !== BossAction.Magnet || now < magnetNext) return
  const ta = now - B.actionStart
  if (ta < 900 || ta > 4400) {
    magnetLast = 0
    return
  }
  const dt = magnetLast ? Math.min(0.3, (now - magnetLast) / 1000) : 0.1
  magnetLast = now
  magnetNext = now + 100
  const p = posOf(B.atarget)
  if (!p) return
  const cur = bossPosAt(B, now)
  // the facing that puts the beam (from the emitter on its left arm) through them
  const want = yawTo(cur.x, cur.z, p.x, p.z) + beamYawOffset(dist2(cur.x, cur.z, p.x, p.z))
  let diff = (want - cur.yaw) % 360
  if (diff > 180) diff -= 360
  if (diff < -180) diff += 360
  const d = Math.max(4, dist2(cur.x, cur.z, p.x, p.z))
  const maxRate = (MAGNET_TRACK / d) * (180 / Math.PI)
  const yaw = cur.yaw + Math.max(-maxRate, Math.min(maxRate, diff * 6)) * dt
  const ry = (yaw * Math.PI) / 180
  B.ayaw = yaw
  B.ax = cur.x + Math.sin(ry) * 5
  B.az = cur.z + Math.cos(ry) * 5
  turnTo(yaw, now, 100)
}

// It rears up and slams the floor: two shockwave rings (three when overclocking) roll out across the
// hall from where it stands. Each client judges whether its guard jumped them.
function doStomp() {
  const cur = bossPosAt(B, now)
  const rings = S.enraged ? 3 : 2
  const dur = STOMP.windup + (rings - 1) * STOMP.gap + Math.round((RING_MAX / RING_SPEED) * 1000) + 300
  startAction(BossAction.Stomp, dur, { ax: cur.x, az: cur.z, aparam: rings })
}

// Both arms come down together, claw and emitter flat on the floor SLAM.reach m in front of its centre
// (boss.ts); the spot (ax, az) is between the hands. It closes in first if its guard is far off.
function doSlam() {
  const t = targetPoint()
  const cur = bossPosAt(B, now)
  const d = dist2(cur.x, cur.z, t.x, t.z)
  const yaw = yawTo(cur.x, cur.z, t.x, t.z)
  startAction(BossAction.CraneSlam, SLAM.ms)
  if (d > SLAM.reach + 2) {
    const k = Math.min(d - SLAM.reach, 7)
    moveTo(cur.x + Math.sin((yaw * Math.PI) / 180) * k, cur.z + Math.cos((yaw * Math.PI) / 180) * k, Math.max(5, k / 1.2), now, yaw)
  } else turnTo(yaw, now, 300)
  const fin = bossPosAt(B, now + 5000)
  const ry = (yaw * Math.PI) / 180
  B.ax = fin.x + Math.sin(ry) * SLAM.reach
  B.az = fin.z + Math.cos(ry) * SLAM.reach
  B.ayaw = yaw
}

// The tractor beam fires at the spot its guard (atarget) stands on right now (targets[0])
// and stays there; whoever is in its line gets reeled into the crush zone in front of the boss (ax, az).
function doMagnet() {
  const t = targetPoint()
  const cur = bossPosAt(B, now)
  // aimed from the emitter on its left arm, not from its centre (beamYawOffset)
  const yaw = yawTo(cur.x, cur.z, t.x, t.z) + beamYawOffset(dist2(cur.x, cur.z, t.x, t.z))
  const ry = (yaw * Math.PI) / 180
  startAction(BossAction.Magnet, 4900, {
    ax: cur.x + Math.sin(ry) * 5,
    az: cur.z + Math.cos(ry) * 5,
    ayaw: yaw,
    atarget: t.address,
    targets: [{ x: t.x, z: t.z, t: 0 }]
  })
  turnTo(yaw, now, 500)
}

/** How far either side of the line to its target a volley's cells may land (they all go one way). */
const VOLLEY_ARC = (50 * Math.PI) / 180

function doVolley(n: number) {
  const cur = bossPosAt(B, now)
  // every cell is hurled the same general way, toward the guard it turns to (t0): at the guards
  // within VOLLEY_ARC of that line, the rest scattered over the floor inside that arc
  const t0 = targetPoint()
  const aim = Math.atan2(t0.z - cur.z, t0.x - cur.x)
  const offAim = (x: number, z: number) => {
    let d = Math.atan2(z - cur.z, x - cur.x) - aim
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    return Math.abs(d)
  }
  const targets: { x: number; z: number; t: number }[] = []
  const players = membersPositions().filter((p) => offAim(p.x, p.z) <= VOLLEY_ARC)
  const count = Math.min(9, 3 + Math.floor(1.5 * (n - 1)) + (S.enraged ? 2 : 0))
  for (let i = 0; i < count; i++) {
    let p: { x: number; z: number }
    if (i < players.length * 2 && players.length) {
      const pl = players[i % players.length]
      p = { x: pl.x + rand(-1.6, 1.6), z: pl.z + rand(-1.6, 1.6) }
    } else {
      const a = aim + rand(-VOLLEY_ARC, VOLLEY_ARC)
      const r = rand(7, 26)
      p = { x: cur.x + Math.cos(a) * r, z: cur.z + Math.sin(a) * r }
    }
    p = clampToHall(p.x, p.z, REACH.attack)
    targets.push({ x: p.x, z: p.z, t: 1500 + i * 260 })
  }
  // power cells thrown from the claw: every one bursts where it lands except one (aparam), a dud that
  // lies there to be picked up
  const dud = Math.floor(Math.random() * count)
  startAction(BossAction.Volley, 1500 + count * 260 + 900, { targets, aparam: dud })
  turnTo(yawTo(cur.x, cur.z, t0.x, t0.z), now, 500)
  const d = targets[dud]
  schedule(d.t + 50, () => spawnChunk(d.x, d.z))
}

// Lightning: it turns on the nearest guard within LIGHTNING.range, charges, and lightning lashes the
// cone in front of it. targets: where the bolts strike the floor - at the guards inside the cone, the
// rest spread over it.
function doLightning() {
  const cur = bossPosAt(B, now)
  let best: { x: number; z: number } | null = null
  let bd = 1e9
  for (const p of membersPositions()) {
    const d = dist2(cur.x, cur.z, p.x, p.z)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  const yaw = best ? yawTo(cur.x, cur.z, best.x, best.z) : cur.yaw
  const half = LIGHTNING.halfAngle
  const inCone = membersPositions().filter((p) => {
    const d = dist2(cur.x, cur.z, p.x, p.z)
    const off = Math.abs(((yawTo(cur.x, cur.z, p.x, p.z) - yaw + 540) % 360) - 180)
    return d <= LIGHTNING.range && off <= half
  })
  const targets: { x: number; z: number; t: number }[] = []
  for (let i = 0; i < LIGHTNING.bolts; i++) {
    let p: { x: number; z: number }
    if (i < inCone.length) p = { x: inCone[i].x + rand(-0.8, 0.8), z: inCone[i].z + rand(-0.8, 0.8) }
    else {
      // fanned evenly across the cone, at random depths
      const a = ((yaw + ((i + 0.5) / LIGHTNING.bolts - 0.5) * 2 * half + rand(-5, 5)) * Math.PI) / 180
      const r = rand(6, LIGHTNING.range)
      p = { x: cur.x + Math.sin(a) * r, z: cur.z + Math.cos(a) * r }
    }
    p = clampToHall(p.x, p.z, REACH.attack)
    targets.push({ x: p.x, z: p.z, t: LIGHTNING.chargeMs + Math.round((i / LIGHTNING.bolts) * (LIGHTNING.fireMs - 150)) })
  }
  startAction(BossAction.Lightning, LIGHTNING.ms, { ayaw: yaw, targets })
  turnTo(yaw, now, 350)
}

// Spider bots drop out of its belly one after another and scatter toward the guards; they chase
// until they are shot (they never time out). The first
// summon of a raid is filmed (aparam 1): a longer action, so the boss holds still on camera.
function doRats(n: number) {
  const film = !B.ratsFilmed && S.phase === RaidPhase.P1
  if (film) {
    B.ratsFilmed = true
    log('first spider-bot drop of the raid: filmed')
  }
  const count = Math.min(10, 3 + 2 * (n - 1))
  const drop = film ? BELLY_DROP.filmDrop : BELLY_DROP.drop
  const dur = film ? BELLY_DROP.filmMs : drop + count * BELLY_DROP.gap + 700
  startAction(BossAction.SummonRats, dur, { aparam: film ? 1 : 0 })
  // filmed: the bots land and wait until the camera hands back, then rush the guards
  const holdUntil = film ? now + dur : 0
  for (let i = 0; i < count; i++) schedule(drop + i * BELLY_DROP.gap, () => dropRat(i, count, holdUntil))
}

/** One spider bot falling out of the belly, landing a little ahead of the boss, fanned out; it
 *  takes no orders before it lands, or before `holdUntil` (server ms) when the drop is filmed. */
function dropRat(i: number, count: number, holdUntil = 0) {
  const cur = bossPosAt(B, now)
  const ry = (cur.yaw * Math.PI) / 180
  const fx = Math.sin(ry)
  const fz = Math.cos(ry)
  // out through the bottom of the belly's front opening (hip + 0.6 m, just ahead of the core)
  const belly = (B.form === BossForm.Roller ? 2.6 : 4.25) + 0.6
  const side = (count > 1 ? i / (count - 1) - 0.5 : 0) * 3 + rand(-0.3, 0.3)
  const bx = cur.x + fx * 1.8
  const bz = cur.z + fz * 1.8
  const ahead = 1.4 + rand(0, 0.8)
  const tx = bx + fx * ahead + fz * side
  const tz = bz + fz * ahead - fx * side
  const m = spawnMinion(MinionKind.Rat, bx, bz, tx, tz, belly, BELLY_DROP.fall)
  if (m) m.nextThink = Math.max(now + (Math.hypot(belly, ahead, side) / BELLY_DROP.fall) * 1000 + 120, holdUntil)
}

function nearestPile(x: number, z: number) {
  let best = -1
  let bd = 1e9
  PILES.forEach((p, i) => {
    if (S.pileHp[i] <= 0 || S.pileEaten[i] !== 0) return
    const d = dist2(x, z, p.x, p.z)
    if (d < bd) {
      bd = d
      best = i
    }
  })
  return best
}

function doFeast(i: number) {
  const p = PILES[i]
  const cur = bossPosAt(B, now)
  const yaw = yawTo(cur.x, cur.z, p.x, p.z)
  startAction(BossAction.Feast, 3800, { ax: p.x, az: p.z, ayaw: yaw, aparam: i })
  turnTo(yaw, now, 500)
  B.feastPile = i
  B.feastDmg = 0
  S.message = 'IT IS DRAINING A PYLON! HIT IT HARD'
  dirty('raid')
  schedule(3300, () => {
    if (S.pileHp[i] <= 0 || S.pileEaten[i] !== 0) return
    const frac = S.pileHp[i] / S.pileMax
    const heal = Math.round(S.maxHp * BOSS.healPerPile * (0.4 + 0.6 * frac))
    S.hp = Math.min(S.maxHp, Math.max(phaseFloor(), S.hp + heal))
    S.pileEaten[i] = now
    B.feastPile = -1
    S.message = ''
    room.send('fx', { kind: Fx.PileEaten, x: p.x, y: 0, z: p.z, a: i, s: String(heal) })
    dirty('piles', 'health', 'raid')
  })
}

function breakFeast() {
  const i = B.feastPile
  B.feastPile = -1
  S.message = ''
  dirty('raid')
  room.send('fx', { kind: Fx.FeastBroken, x: B.ax, y: 0, z: B.az, a: i, s: '' })
}

function doCharge() {
  const t = targetPoint()
  const cur = bossPosAt(B, now)
  const yaw = yawTo(cur.x, cur.z, t.x, t.z)
  const edge = rayToHallEdge(cur.x, cur.z, yaw, REACH.charge)
  // no wind-up: it floors it at once, its path lit on the floor ahead of it
  const windup = 0
  const travel = Math.round((edge.len / BOSS.chargeSpeed) * 1000)
  startAction(BossAction.Charge, windup + travel + 300, { ax: edge.x, az: edge.z, ayaw: yaw, aparam: windup })
  B.fx = cur.x
  B.fy = 0
  B.fz = cur.z
  B.fyaw = yaw
  B.tx = edge.x
  B.ty = 0
  B.tz = edge.z
  B.tyaw = yaw
  B.moveStart = now + windup
  B.moveDur = Math.max(1, travel)
  dirty('boss')
}

function doOil(n: number) {
  const targets: { x: number; z: number; t: number }[] = []
  const players = membersPositions()
  const count = Math.min(6, 3 + n)
  for (let i = 0; i < count; i++) {
    const base = players.length ? players[i % players.length] : { x: ARENA.cx, z: ARENA.cz }
    const p = clampToHall(base.x + rand(-5, 5), base.z + rand(-5, 5), REACH.spill)
    targets.push({ x: p.x, z: p.z, t: 900 + i * 180 })
  }
  startAction(BossAction.OilSpray, 900 + count * 180 + 800, { targets })
  for (const tg of targets) {
    schedule(tg.t, () => {
      S.oil.push({ x: tg.x, z: tg.z, r: 4.2, from: now, until: now + 13000 })
      if (S.oil.length > 10) S.oil.shift()
      dirty('hazards')
    })
  }
}

function doTires(n: number) {
  const cur = bossPosAt(B, now)
  const t = targetPoint()
  const yaw0 = yawTo(cur.x, cur.z, t.x, t.z)
  const count = Math.min(7, 3 + n)
  startAction(BossAction.TireBarrage, 1000 + count * 260 + 600, { ayaw: yaw0 })
  turnTo(yaw0, now, 400)
  for (let i = 0; i < count; i++) {
    const yaw = yaw0 + (i - (count - 1) / 2) * 14 + rand(-4, 4)
    schedule(1000 + i * 260, () => {
      const c = bossPosAt(B, now)
      const ry = (yaw * Math.PI) / 180
      const sx = c.x + Math.sin(ry) * 4
      const sz = c.z + Math.cos(ry) * 4
      const edge = rayToHallEdge(sx, sz, yaw, REACH.attack)
      spawnMinion(MinionKind.Tire, sx, sz, edge.x, edge.z)
    })
  }
}

// ------------------------------------------------------------------ air battle
/** Guards the boss can go for in the jet stage (its hunt, its drones): alive, and over the island. Out
 *  over the open sea it leaves them alone, and a pilot parachuting down from a destroyed jet too (it
 *  turns on the foundry when nobody else is near). */
function flyers() {
  return aliveMembers()
    .map((m) => ({ m, p: posOf(m.address) }))
    .filter((x): x is { m: Member; p: { x: number; y: number; z: number } } => x.p !== null && overIsland(x.p.x, x.p.z) && !parachuting(x.m, x.p))
}

/** A guard parachuting down from a destroyed jet (still well off the ground). */
function parachuting(m: Member, p: { y: number }) {
  return !m.flying && m.ejectAt > 0 && now - m.ejectAt < 30000 && p.y > 2
}

// the jet stage: whether the boss is out to wreck the foundry right now, and the guard who shot it off
// that (it turns on them, wherever they are, for a while)
let sieging = false
let provoker = ''
let provokedUntil = 0

function airThink() {
  const cur = bossPosAt(B, now)
  let target: { m: Member; p: { x: number; y: number; z: number } } | null = null
  let bd = BOSS.huntRadius
  const fl = flyers()
  for (const f of fl) {
    const d = Math.hypot(f.p.x - cur.x, f.p.y - cur.y, f.p.z - cur.z)
    if (d < bd) {
      bd = d
      target = f
    }
  }
  // nobody close: the guard who just shot it off the foundry is hunted wherever they are, before it
  // goes back to the foundry
  if (!target && provokedUntil > now) target = fl.find((f) => f.m.address === provoker) ?? null
  if (target) {
    sieging = false
    // HUNT: someone is close enough to fight - the foundry is safe for now
    const t = target
    const yaw = yawTo(cur.x, cur.z, t.p.x, t.p.z)
    const options: Choice[] = [
      { a: BossAction.Missiles, w: 3, cd: 3500 },
      { a: BossAction.Laser, w: 2, cd: 6500 },
      { a: BossAction.SummonDrones, w: 1.2, cd: 16000 },
      { a: BossAction.Fly, w: 2.2 }
    ].filter((c) => (B.cooldowns.get(c.a) ?? 0) <= now)
    const total = options.reduce((s, c) => s + c.w, 0)
    let r = Math.random() * total
    let choice = options[options.length - 1]
    for (const c of options) {
      r -= c.w
      if (r <= 0) {
        choice = c
        break
      }
    }
    if (choice.cd) B.cooldowns.set(choice.a, now + choice.cd)
    if (choice.a === BossAction.Missiles) {
      const count = Math.min(8, 3 + Math.floor(S.members.size / 2) + (S.enraged ? 2 : 0))
      startAction(BossAction.Missiles, 2600, { atarget: t.m.address, aparam: count })
      turnTo(yaw, now, 500)
    } else if (choice.a === BossAction.Laser) {
      startAction(BossAction.Laser, LASER.chargeMs + LASER.fireMs + 300, { atarget: t.m.address })
      turnTo(yaw, now, 600)
    } else if (choice.a === BossAction.SummonDrones) {
      startAction(BossAction.SummonDrones, 1600)
      const count = Math.min(6, 2 + S.members.size)
      schedule(800, () => {
        const c = bossPosAt(B, now)
        for (let i = 0; i < count; i++) spawnMinion(MinionKind.Drone, c.x + rand(-3, 3), c.z + rand(-3, 3), undefined, undefined, c.y + 2)
      })
    } else {
      // chase: close in on the target but keep a little distance
      const dx = t.p.x - cur.x
      const dz = t.p.z - cur.z
      const len = Math.hypot(dx, dz) || 1
      const stand = 12
      const dur = moveTo3(t.p.x - (dx / len) * stand, Math.max(14, t.p.y + 3), t.p.z - (dz / len) * stand, BOSS.flySpeed * (S.enraged ? 1.3 : 1))
      startAction(BossAction.Fly, Math.min(2600, dur), {}, true)
    }
    return
  }
  // SIEGE: nobody near - go and wreck the foundry
  sieging = true
  const fx = HALL.cx
  const fz = HALL.cz
  const d = Math.hypot(cur.x - fx, cur.z - fz)
  if (d > 24 || cur.y < 20) {
    const a = Math.atan2(cur.z - fz, cur.x - fx) + rand(-0.6, 0.6)
    const dur = moveTo3(fx + Math.cos(a) * 16, 32 + rand(-3, 5), fz + Math.sin(a) * 16, BOSS.flySpeed)
    startAction(BossAction.Fly, Math.min(3000, dur), {}, true)
    return
  }
  const targets: { x: number; z: number; t: number }[] = []
  const count = 5
  for (let i = 0; i < count; i++) {
    targets.push({ x: rand(HALL.x0 + 6, HALL.x1 - 6), z: rand(HALL.z0 + 6, HALL.z1 - 6), t: 1100 + i * 260 })
  }
  startAction(BossAction.Bombard, 1100 + count * 260 + 900, { targets })
  turnTo(yawTo(cur.x, cur.z, fx, fz), now, 400)
  if (!S.message.startsWith('THE FACTORY')) {
    S.message = 'THE FACTORY IS UNDER ATTACK - GET BACK TO THE ROGUE AI!'
    dirty('raid')
  }
  for (const tg of targets) {
    schedule(tg.t, () => {
      S.factory.hp = Math.max(0, S.factory.hp - FACTORY.bombDmg * (S.enraged ? 1.5 : 1))
      dirty('factory')
      room.send('fx', { kind: Fx.FactoryHit, x: tg.x, y: HALL.height, z: tg.z, a: S.factory.hp / S.factory.maxHp, s: '' })
      if (S.factory.hp <= 0 && S.phase === RaidPhase.P3) {
        room.send('fx', { kind: Fx.FactoryDestroyed, x: HALL.cx, y: 10, z: HALL.cz, a: 0, s: '' })
        wipe('THE FACTORY IS DESTROYED')
      }
    })
  }
}

/** A power cell's EMP: the core's force fields drop for a few seconds (the boss keeps fighting). */
function empBlast(by: string) {
  B.grillUntil = now + EMP.shieldDownMs
  B.lastStagger = now
  dirty('boss')
  room.send('fx', { kind: Fx.BossStagger, x: 0, y: 0, z: 0, a: EMP.shieldDownMs, s: by })
}

// --------------------------------------------------------------------- damage
function vulnerable() {
  if (S.phase !== RaidPhase.P1 && S.phase !== RaidPhase.P2 && S.phase !== RaidPhase.P3) return false
  return B.action !== BossAction.Transform && B.action !== BossAction.Assemble && B.action !== BossAction.Dying
}

function phaseFloor() {
  if (S.phase === RaidPhase.P1) return Math.ceil(S.maxHp * BOSS.p2At)
  if (S.phase === RaidPhase.P2) return Math.ceil(S.maxHp * BOSS.p3At)
  return 0
}

function coreExposed() {
  return B.form === BossForm.Jet || now < B.grillUntil
}

function damageBoss(member: Member, raw: number, part: HitPart, isScrap: boolean) {
  if (!vulnerable()) return
  // only the AI core takes extra damage, and only with its shield down
  const mult = part === HitPart.Core && coreExposed() ? PLAYER.coreMult : 1
  let amount = Math.round(raw * (isScrap ? Math.max(1, mult * 0.7) : mult))
  let absorbed = 0
  if (S.armor > 0) {
    absorbed = Math.min(S.armor, amount)
    S.armor -= absorbed
    amount -= absorbed
    if (S.armor <= 0) {
      room.send('fx', { kind: Fx.ArmorBroken, x: 0, y: 0, z: 0, a: 0, s: member.name })
    }
  }
  const before = S.hp
  S.hp = Math.max(phaseFloor(), S.hp - amount)
  member.dmg += absorbed + (before - S.hp)
  if (B.action === BossAction.Feast) B.feastDmg += amount + (isScrap ? S.maxHp : 0)
  dirty('health', 'roster')
  // shot while it goes for the foundry: it breaks off (the bombs still to fall are called off with
  // the action) and turns on whoever shot it, at its next thought (now)
  if (S.phase === RaidPhase.P3 && sieging && S.hp > 0) {
    sieging = false
    provoker = member.address
    provokedUntil = now + 20000
    B.busyUntil = now
    if (S.message.startsWith('THE FACTORY')) {
      S.message = ''
      dirty('raid')
    }
  }
  const floor = phaseFloor()
  if (S.phase === RaidPhase.P1 && S.hp <= floor) toRoller()
  else if (S.phase === RaidPhase.P2 && S.hp <= floor) toBreakout()
  else if (S.phase === RaidPhase.P3 && S.hp <= 0) victory()
  else if (isScrap && S.phase !== RaidPhase.P3) empBlast(member.name)
}

// -------------------------------------------------------------------- minions
function spawnMinion(kind: MinionKind, x: number, z: number, tx?: number, tz?: number, y = 0, fall?: number): MinionRec | undefined {
  if (S.minions.length >= MINION.maxAlive) return undefined
  const air = kind === MinionKind.Drone && S.phase === RaidPhase.P3
  const p = air ? { x, z } : clampToHall(x, z, REACH.attack)
  const hp = kind === MinionKind.Rat ? MINION.ratHp : kind === MinionKind.Tire ? MINION.tireHp : MINION.droneHp
  const speed = fall ?? (kind === MinionKind.Rat ? MINION.ratSpeed : kind === MinionKind.Tire ? MINION.tireSpeed : MINION.droneSpeed)
  // drones hover; spider bots may start up in the air (dropped from the belly) and fall to the floor
  const yy = kind === MinionKind.Drone ? Math.max(3, y) : kind === MinionKind.Rat ? Math.max(0, y) : 0
  const rec: MinionRec = {
    id: S.nextMinionId++,
    kind,
    x: p.x,
    y: yy,
    z: p.z,
    tx: tx ?? p.x,
    ty: kind === MinionKind.Drone ? yy : 0,
    tz: tz ?? p.z,
    t0: now,
    speed,
    hp,
    zapAt: 0,
    born: now,
    nextThink: now + 300 + Math.random() * 400,
    cooldownUntil: now + 1500
  }
  S.minions.push(rec)
  dirty('minions')
  return rec
}

// Personal space between bots (and between drones): a minion closer than GAP to others of its kind
// is steered away from them by up to SPREAD metres at its next order (summing pushes from the
// neighbours inside the gap).
const MINION_GAP: Record<number, number> = { [MinionKind.Rat]: 1.8, [MinionKind.Tire]: 0, [MinionKind.Drone]: 2.6 }
const MINION_SPREAD = 2.5
/** How high a drone hovers over a guard on foot, above their feet: just clear of the head. */
const DRONE_HOVER = 2.3

function spreadFrom(m: MinionRec, pos: { x: number; y: number; z: number }) {
  const gap = MINION_GAP[m.kind] ?? 0
  let px = 0
  let pz = 0
  if (gap <= 0) return { x: 0, z: 0 }
  for (const o of S.minions) {
    if (o === m || o.kind !== m.kind || o.hp <= 0) continue
    const op = minionPosAt(o, now)
    const dx = pos.x - op.x
    const dz = pos.z - op.z
    const d = Math.hypot(dx, dz)
    if (d >= gap) continue
    const s = (gap - d) / gap
    if (d < 0.001) {
      px += Math.cos(m.id * 2.4) * s
      pz += Math.sin(m.id * 2.4) * s
    } else {
      px += (dx / d) * s
      pz += (dz / d) * s
    }
  }
  return { x: px * MINION_SPREAD, z: pz * MINION_SPREAD }
}

/** How far a spider bot sees a power cell lying on the floor (it goes for the cell over any guard). */
const CELL_LURE_RANGE = 30
/** A spider bot this close to the cell it was lured to blows up on it, and the cell with it. */
const CELL_STRIKE = 1.6

/** The power cell on the floor nearest a spider bot, within CELL_LURE_RANGE: a lure it goes for. */
function lureCell(x: number, z: number) {
  let best: ChunkRec | null = null
  let bd = CELL_LURE_RANGE
  for (const c of S.chunks) {
    if (c.holder) continue
    const d = dist2(x, z, c.x, c.z)
    if (d < bd) {
      bd = d
      best = c
    }
  }
  return best
}

/** The guard a minion goes for: the nearest on foot, or in the jet stage (air) the nearest guard at
 *  all, flying or not; `flying` says which, so a drone can drop down to a guard on the ground. The boss
 *  itself is never fooled by a cell on the floor; only its spider bots are (see lureCell). */
function minionTarget(x: number, z: number, air: boolean) {
  let best: { x: number; y: number; z: number; flying: boolean } | null = null
  let bd = 1e9
  const list = air ? flyers().map((f) => ({ ...f.p, flying: f.m.flying })) : membersPositions().map((p) => ({ ...p, flying: false }))
  for (const p of list) {
    const d = dist2(x, z, p.x, p.z)
    if (d < bd) {
      bd = d
      best = p
    }
  }
  return best
}

function minionsTick() {
  let changed = false
  const keep: MinionRec[] = []
  const air = S.phase === RaidPhase.P3
  for (const m of S.minions) {
    const pos = minionPosAt(m, now)
    if (m.hp <= 0) continue
    if (m.kind === MinionKind.Tire) {
      if (pos.arrived || now - m.born > 9000) {
        changed = true
        continue
      }
      keep.push(m)
      continue
    }
    if (now >= m.nextThink) {
      m.nextThink = now + (m.kind === MinionKind.Rat ? 650 : 700)
      // a spider bot goes for a power cell lying on the floor before any guard, and blows up on it
      const cell = m.kind === MinionKind.Rat && pos.y < 0.5 ? lureCell(pos.x, pos.z) : null
      if (cell) {
        if (dist2(pos.x, pos.z, cell.x, cell.z) < CELL_STRIKE) {
          S.chunks = S.chunks.filter((c) => c !== cell)
          room.send('fx', { kind: Fx.MinionDied, x: cell.x, y: 0, z: cell.z, a: m.kind, s: 'boom' })
          dirty('chunks')
          changed = true
          continue
        }
        m.x = pos.x
        m.y = pos.y
        m.z = pos.z
        m.speed = MINION.ratSpeed
        m.tx = cell.x
        m.ty = 0
        m.tz = cell.z
        m.t0 = now
        m.nextThink = now + 250
        changed = true
        keep.push(m)
        continue
      }
      const t = minionTarget(pos.x, pos.z, air && m.kind === MinionKind.Drone)
      // a spider bot close to its guard leaps at them (on the floor, the guard on foot): straight at
      // where they stand and a little past it, over POUNCE.ms (the clients draw the arc from zapAt)
      if (m.kind === MinionKind.Rat && t && !t.flying && pos.y < 0.05 && t.y < 1.5 && now >= m.cooldownUntil) {
        const dx = t.x - pos.x
        const dz = t.z - pos.z
        const d = Math.hypot(dx, dz)
        if (d < POUNCE.range && d > 0.5) {
          const land = clampToHall(t.x + (dx / d) * POUNCE.over, t.z + (dz / d) * POUNCE.over, REACH.attack)
          m.x = pos.x
          m.y = 0
          m.z = pos.z
          m.tx = land.x
          m.ty = 0
          m.tz = land.z
          m.speed = Math.hypot(land.x - pos.x, land.z - pos.z) / (POUNCE.ms / 1000)
          m.t0 = now
          m.zapAt = now
          m.nextThink = now + POUNCE.ms + 250
          m.cooldownUntil = now + POUNCE.ms + POUNCE.cooldownMs
          changed = true
          keep.push(m)
          continue
        }
      }
      if (m.kind === MinionKind.Drone) {
        if (m.zapAt && now < m.zapAt + 250) {
          keep.push(m)
          continue
        }
        // a jet is not zapped: the drone flies straight into it and blows up (the pilot's client reports
        // the hit). A guard on foot (in the jet stage too) is zapped once the drone hovers just over their
        // head: 3.2 m across, not less, as a pack spreads out round its guard (spreadFrom) and the zap
        // (3.1 m, client) reaches that far
        const vsJet = air && !!t && t.flying
        const close = t && !vsJet && Math.hypot(pos.x - t.x, pos.z - t.z) < 3.2 && pos.y < t.y + 3.5
        if (close && now >= m.cooldownUntil) {
          m.x = m.tx = pos.x
          m.y = m.ty = pos.y
          m.z = m.tz = pos.z
          m.t0 = now
          m.zapAt = now + (vsJet ? 900 : 1300)
          m.cooldownUntil = m.zapAt + 2600
          changed = true
          keep.push(m)
          continue
        }
      }
      if (t) {
        m.x = pos.x
        m.y = pos.y
        m.z = pos.z
        if (m.kind === MinionKind.Rat) m.speed = MINION.ratSpeed
        // spread out: neighbours too close push this one's goal aside, so a pack never stacks up
        const sp = spreadFrom(m, pos)
        if (air && m.kind === MinionKind.Drone) {
          m.tx = t.x + sp.x
          // above a jet, or down to hover just over the head of a guard on foot (y is at the feet)
          // straight at a jet (to ram it), or down to hover just over the head of a guard on foot
          m.ty = t.flying ? Math.max(4, t.y + 1) : Math.max(DRONE_HOVER, t.y + DRONE_HOVER)
          m.tz = t.z + sp.z
        } else {
          const c = clampToHall(t.x + sp.x, t.z + sp.z, REACH.attack)
          m.tx = c.x
          m.tz = c.z
          m.ty = m.kind === MinionKind.Drone ? DRONE_HOVER : 0
        }
        m.t0 = now
        changed = true
      }
    }
    keep.push(m)
  }
  if (keep.length !== S.minions.length) changed = true
  S.minions = keep
  if (changed) dirty('minions')
}

// --------------------------------------------------------------------- chunks
function spawnChunk(x: number, z: number) {
  if (S.phase !== RaidPhase.P1 && S.phase !== RaidPhase.P2) return
  const free = S.chunks.filter((c) => !c.holder)
  if (free.length >= MAX_CHUNKS) {
    const oldest = free[0]
    S.chunks = S.chunks.filter((c) => c !== oldest)
  }
  const p = clampToHall(x, z, REACH.attack)
  S.chunks.push({ id: S.nextChunkId++, x: p.x, z: p.z, holder: '', born: now })
  dirty('chunks')
}

/** A power cell burst on the floor: every bot and drone within PLAYER.cellBlastRadius takes
 *  PLAYER.cellBlastDmg (enough to wreck a spider bot or a drone); everyone sees the explosion. */
function cellBlast(m: Member, x: number, z: number) {
  const r = PLAYER.cellBlastRadius
  let killed = 0
  for (const mn of [...S.minions]) {
    const pos = minionPosAt(mn, now)
    if (pos.y > 6 || Math.hypot(pos.x - x, pos.z - z) > r) continue
    mn.hp -= PLAYER.cellBlastDmg
    if (mn.hp > 0) continue
    S.minions = S.minions.filter((o) => o !== mn)
    room.send('fx', { kind: Fx.MinionDied, x: pos.x, y: pos.y, z: pos.z, a: mn.kind, s: String(mn.id) })
    m.dmg += 5
    killed++
  }
  room.send('fx', { kind: Fx.CellBlast, x, y: 0, z, a: killed, s: m.address })
  dirty('minions', 'roster')
}

function dropChunksOf(address: string) {
  const p = posOf(address)
  for (const c of S.chunks) {
    if (c.holder === address) {
      c.holder = ''
      c.born = now
      if (p) {
        c.x = p.x
        c.z = p.z
      }
      dirty('chunks')
    }
  }
}

function chunksTick() {
  const before = S.chunks.length
  S.chunks = S.chunks.filter((c) => c.holder || now - c.born < CHUNK_LIFETIME_MS)
  if (S.chunks.length !== before) dirty('chunks')
}

function hazardsTick() {
  const o = S.oil.length
  const d = S.decoys.length
  S.oil = S.oil.filter((h) => h.until > now)
  S.decoys = S.decoys.filter((h) => h.until > now)
  if (o !== S.oil.length || d !== S.decoys.length) dirty('hazards')
}

// ------------------------------------------------------------------- messages
function inFight() {
  return S.phase === RaidPhase.P1 || S.phase === RaidPhase.P2 || S.phase === RaidPhase.P3
}

function addMember(from: string, name: string) {
  S.members.set(from, {
    address: from,
    name,
    state: PlayerState.Alive,
    dmg: 0,
    downs: 0,
    downAt: 0,
    x: 0,
    z: 0,
    lastRivet: 0,
    lastGun: 0,
    lastRocket: 0,
    lastThrow: 0,
    fires: 0,
    firesAt: 0,
    joinedAt: now,
    flying: false,
    cellOut: false,
    healOut: false,
    healSince: 0,
    ejectAt: 0,
    hp: 100
  })
  dirty('roster', 'raid')
  room.send('fx', { kind: Fx.Joined, x: 0, y: 0, z: 0, a: S.members.size, s: name })
}

function registerHandlers() {
  const guard = <T>(name: string, fn: (data: T, from: string) => void) => {
    room.onMessage(name as never, ((data: T, context?: { from: string }) => {
      if (!context) return
      try {
        now = Date.now()
        fn(data, context.from.toLowerCase())
      } catch (e) {
        console.error('[SERVER] handler', name, 'failed', e)
      }
    }) as never)
  }

  guard<{ name: string; x: number; y: number; z: number }>('join', (data, from) => {
    if (S.members.has(from)) return
    if (S.members.size >= 8) return
    const el = S.elevator
    const p = posOf(from)
    // fell into the lift shaft while a raid is on (jumped in behind the departing lift before its
    // hatch shut, or off its edge): whoever makes it down there comes along, set down in the hall with
    // the squad (or straight away, mid-fight) instead of being shut in the shaft. Judged where they say
    // they are: the server's view of their avatar lags (a guard who is not on the squad sends no `pos`),
    // so one who has just dropped in still shows up at the opening. It must be near that view, though.
    const said = { x: Number(data.x), y: Number(data.y), z: Number(data.z) }
    const saidOk = isFinite(said.x) && isFinite(said.y) && isFinite(said.z) && (!p || Math.hypot(p.x - said.x, p.y - said.y, p.z - said.z) < 30)
    const down = (q: { x: number; y: number; z: number }) => inLiftShaft(q.x, q.y, q.z, 0.6)
    const fellIn = S.phase >= RaidPhase.Countdown && S.phase <= RaidPhase.P3 && ((!!p && down(p)) || (saidOk && down(said)))
    if (!fellIn) {
      // on the pad at the top: before it goes, or while its doors close (a late arrival rides down too)
      const boarding = el.state === ElevatorState.TopOpen || (el.state === ElevatorState.Closing && S.phase !== RaidPhase.Lobby)
      if (S.phase === RaidPhase.Victory || S.phase === RaidPhase.Wipe || !boarding) return
      const onPad = (q: { x: number; y: number; z: number }) => inCabin(q.x, q.y, q.z, true)
      if (p && !onPad(p) && !(saidOk && onPad(said))) {
        log('join rejected: not in the elevator', from)
        return
      }
    }
    const name = (data.name || 'Guard').replace(/[^\x20-\x7e]/g, '').slice(0, 20) || 'Guard'
    addMember(from, name)
    if (fellIn) log('joined from the lift shaft', from)
    if (S.phase === RaidPhase.Lobby) startCountdown()
    else if (S.phase !== RaidPhase.Countdown) {
      // reinforcements: ride down on the next trip (one who fell in is down there already), the boss
      // grows with the squad
      if (!fellIn && el.state === ElevatorState.TopOpen && el.departAt === 0) {
        el.departAt = now + ELEVATOR_TIMING.lateBoardMs
        dirty('elevator')
      }
      const frac = S.hp / S.maxHp
      S.maxHp = bossMaxHp(S.members.size)
      S.hp = Math.round(S.maxHp * frac)
      dirty('health')
    }
  })

  guard<{ reason: number }>('leave', (_d, from) => {
    // stepping out of the elevator before it leaves, or the LEAVE button
    if (S.phase === RaidPhase.Countdown || isRaidPhaseStrict()) removeMember(from)
  })

  guard<{ x: number; y: number; z: number }>('pos', (d, from) => {
    S.reported.set(from, { x: d.x, y: d.y, z: d.z, at: now })
  })

  guard<{ target: number; id: number; part: number; weapon: number; x: number; y: number; z: number }>('hit', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || !inFight()) return
    const p = posOf(from)
    if (d.weapon === Weapon.PlaneGun) {
      if (!m.flying || now - m.lastGun < PLANE.gunRateMs * 0.75) return
      m.lastGun = now
    } else if (d.weapon === Weapon.Rocket) {
      if (!m.flying || now - m.lastRocket < PLANE.rocketCdMs * 0.8) return
      m.lastRocket = now
    } else {
      if (m.flying || now - m.lastRivet < PLAYER.rivetRateMs * 0.75) return
      m.lastRivet = now
    }
    const dmg = d.weapon === Weapon.PlaneGun ? PLANE.gunDmg : d.weapon === Weapon.Rocket ? PLANE.rocketDmg : PLAYER.rivetDmg
    if (d.target === HitTarget.Boss) {
      const b = bossPosAt(B, now)
      if (p && Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) > PLANE.gunRange + 20) return
      damageBoss(m, dmg, d.part as HitPart, false)
    } else if (d.target === HitTarget.Pile) {
      const i = d.id
      if (i < 0 || i >= PILES.length || S.pileHp[i] <= 0 || S.pileEaten[i] !== 0) return
      S.pileHp[i] = Math.max(0, S.pileHp[i] - dmg)
      m.dmg += 2
      if (S.pileHp[i] === 0) {
        const pl = PILES[i]
        room.send('fx', { kind: Fx.PileDestroyed, x: pl.x, y: 0, z: pl.z, a: i, s: m.name })
        spawnChunk(pl.x + 1.5, pl.z)
        spawnChunk(pl.x - 1.5, pl.z + 1)
        if (B.action === BossAction.Feast && B.feastPile === i) breakFeast()
      }
      dirty('piles', 'roster')
    } else if (d.target === HitTarget.Minion) {
      const mn = S.minions.find((x) => x.id === d.id)
      if (!mn) return
      // a drone goes down to a single bullet or rocket
      mn.hp = mn.kind === MinionKind.Drone ? 0 : mn.hp - dmg
      if (mn.hp <= 0) {
        const pos = minionPosAt(mn, now)
        S.minions = S.minions.filter((x) => x !== mn)
        room.send('fx', { kind: Fx.MinionDied, x: pos.x, y: pos.y, z: pos.z, a: mn.kind, s: String(mn.id) })
        if (mn.kind === MinionKind.Drone && Math.random() < 0.35) spawnChunk(pos.x, pos.z)
        m.dmg += 5
        dirty('roster')
      }
      dirty('minions')
    }
  })

  // a shot or a throw, passed on to everyone so the other guards see it fly (the shooter skips their
  // own). Only drawn: the damage comes with `hit` and `throwChunk`. At most FIRE_PER_SEC a guard, and
  // only from somewhere near where the server last saw them (it lags behind a jet by a lot).
  guard<{ w: number; ox: number; oy: number; oz: number; tx: number; ty: number; tz: number; end: number }>('fire', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || !inFight()) return
    if (now - m.firesAt >= 1000) {
      m.firesAt = now
      m.fires = 0
    }
    if (++m.fires > FIRE_PER_SEC) return
    const p = posOf(from)
    if (p && Math.hypot(p.x - d.ox, p.y - d.oy, p.z - d.oz) > (m.flying ? 150 : 20)) return
    if (Math.hypot(d.tx - d.ox, d.ty - d.oy, d.tz - d.oz) > PLANE.rocketSpeed * 2.4 + 40) return
    room.send('fired', { s: from, w: d.w, ox: d.ox, oy: d.oy, oz: d.oz, tx: d.tx, ty: d.ty, tz: d.tz, end: d.end })
  })

  guard<{ jet: number }>('board', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || m.flying) return
    if (S.phase !== RaidPhase.T2 && S.phase !== RaidPhase.P3) return
    const jet = PARKED_JETS[d.jet]
    if (!jet || S.jetsTaken[d.jet] > now) return
    const p = posOf(from)
    if (p && dist2(p.x, p.z, jet.x, jet.z) > PLAYER.boardRadius + 3) return
    m.flying = true
    m.cellOut = false
    m.healOut = false
    S.jetsTaken[d.jet] = now + 9000
    dropChunksOf(from)
    room.send('fx', { kind: Fx.Boarded, x: jet.x, y: jet.y, z: jet.z, a: d.jet, s: from })
    dirty('roster', 'jets')
  })

  // a jet flown into the boss: it takes PLANE.ramDmg (through its shield first, like any hit), and the
  // planeDown that follows ejects the pilot; a ram that finishes the boss wins the raid
  guard<{ x: number; y: number; z: number }>('ram', (d, from) => {
    const m = S.members.get(from)
    if (!m || !m.flying || S.phase !== RaidPhase.P3) return
    const b = bossPosAt(B, now)
    const p = posOf(from) ?? d
    if (Math.hypot(p.x - b.x, p.y - b.y, p.z - b.z) > 25) return
    log('ram by', m.name)
    damageBoss(m, PLANE.ramDmg, HitPart.Body, false)
  })

  // a jet destroyed: its pilot ejects and parachutes down, back on foot, to take another jet
  guard<{ x: number; y: number; z: number }>('planeDown', (d, from) => {
    const m = S.members.get(from)
    if (!m || !m.flying) return
    m.downs++
    m.flying = false
    m.ejectAt = now
    room.send('fx', { kind: Fx.PlaneDown, x: d.x, y: d.y, z: d.z, a: 0, s: from })
    dirty('roster')
  })

  // a guard ran over a floor cell. Judged where they say they stood when they touched it: the server's
  // own view of a running guard lags a second or so behind, by several metres, and turned down cells
  // run over at a sprint. That spot must still be close to where the server last saw them.
  guard<{ id: number; x: number; z: number }>('grab', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || m.flying) return
    if (S.chunks.filter((c) => c.holder === from).length >= PLAYER.cellCarry) return
    const c = S.chunks.find((x) => x.id === d.id && !x.holder)
    if (!c) return
    if (dist2(d.x, d.z, c.x, c.z) > PLAYER.grabRadius + 0.5) return
    const p = posOf(from)
    if (p && dist2(p.x, p.z, d.x, d.z) > 15) return
    c.holder = from
    dirty('chunks')
  })

  // a thrown cell: on the boss it bursts (damage and the EMP), on a spider bot it explodes, and on the
  // floor it stays there intact, a lure for the spider bots that anyone can pick up again
  guard<{ id: number; hit: boolean; bot: boolean; part: number; x: number; z: number }>('throwChunk', (d, from) => {
    const m = S.members.get(from)
    const c = S.chunks.find((x) => x.id === d.id && x.holder === from)
    if (!m || !c) return
    const p = posOf(from)
    const near = !p || dist2(p.x, p.z, d.x, d.z) <= 45
    const burst = (d.hit || d.bot) && inFight() && now - m.lastThrow >= 500 && near
    if (burst) {
      m.lastThrow = now
      S.chunks = S.chunks.filter((x) => x !== c)
      if (d.hit) damageBoss(m, PLAYER.scrapDmg, d.part as HitPart, true)
      else cellBlast(m, d.x, d.z)
    } else {
      const at = near ? clampToHall(d.x, d.z, REACH.attack) : p ? clampToHall(p.x, p.z, REACH.attack) : { x: c.x, z: c.z }
      c.holder = ''
      c.x = at.x
      c.z = at.z
      c.born = now
    }
    if (!S.chunks.some((x) => x.holder === from)) m.cellOut = false
    dirty('chunks', 'roster')
  })

  guard<{ id: number }>('reload', (d, from) => {
    const m = S.members.get(from)
    const c = S.chunks.find((x) => x.id === d.id && x.holder === from)
    if (!m || !c) return
    S.chunks = S.chunks.filter((x) => x !== c)
    if (!S.chunks.some((x) => x.holder === from)) m.cellOut = false
    dirty('chunks', 'roster')
  })

  guard<{ cell: boolean; heal: boolean }>('equip', (d, from) => {
    const m = S.members.get(from)
    if (!m) return
    const cell = !!d.cell && S.chunks.some((x) => x.holder === from)
    const heal = !!d.heal && m.state === PlayerState.Alive && !m.flying
    if (cell === m.cellOut && heal === m.healOut) return
    if (heal && !m.healOut) m.healSince = now
    m.cellOut = cell
    m.healOut = heal
    dirty('roster')
  })

  // a guard's health, for the bar the others see over their head (cosmetic: HP is kept by each client)
  guard<{ hp: number }>('health', (d, from) => {
    const m = S.members.get(from)
    if (!m) return
    const hp = Math.max(0, Math.min(100, Math.round(Number(d.hp) || 0)))
    if (hp === m.hp) return
    m.hp = hp
    dirty('roster')
  })

  guard<{ x: number; z: number }>('downed', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || !inFight()) return
    m.state = PlayerState.Downed
    m.downAt = now
    m.downs++
    m.x = d.x
    m.z = d.z
    m.cellOut = false
    m.healOut = false
    dropChunksOf(from)
    room.send('fx', { kind: Fx.PlayerDowned, x: d.x, y: 0, z: d.z, a: 0, s: from })
    dirty('roster')
  })

  // caught in the claw grab (judged on the caught guard's own client, as every hit on a guard is): the
  // others are told, so they draw that guard in the claw rather than their avatar as it reaches them
  guard<{ action: number }>('grabbed', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Alive || m.flying) return
    if (B.action !== BossAction.Grab || B.atarget !== from || d.action !== B.actionId) return
    room.send('fx', { kind: Fx.Grabbed, x: 0, y: 0, z: 0, a: B.actionId, s: from })
  })

  // a downed guard's body came to rest away from where they went down (the killing blow knocked them
  // back): their ring, and where a teammate must stand to revive them, move to it
  guard<{ x: number; z: number }>('lying', (d, from) => {
    const m = S.members.get(from)
    if (!m || m.state !== PlayerState.Downed) return
    const x = Number(d.x)
    const z = Number(d.z)
    if (!isFinite(x) || !isFinite(z) || dist2(x, z, m.x, m.z) > 40) return
    m.x = x
    m.z = z
    dirty('roster')
  })

  guard<{ target: string }>('revive', (d, from) => {
    const r = S.members.get(from)
    const t = S.members.get((d.target || '').toLowerCase())
    if (!r || !t || r.state !== PlayerState.Alive || t.state !== PlayerState.Downed) return
    // only after holding the heal box out for the whole revive (a second's slack for the network)
    if (!r.healOut || now - r.healSince < PLAYER.reviveMs - 1000) return
    const p = posOf(from)
    if (p && dist2(p.x, p.z, t.x, t.z) > PLAYER.reviveRadius + 2) return
    r.healOut = false
    t.state = PlayerState.Alive
    room.send('fx', { kind: Fx.PlayerRevived, x: t.x, y: 0, z: t.z, a: 0, s: t.address })
    dirty('roster')
  })

  guard<{ id: number }>('minionTouch', (d, from) => {
    const m = S.members.get(from)
    const mn = S.minions.find((x) => x.id === d.id)
    // a spider bot that reached a guard, or a drone that flew into a jet: both blow up
    if (!m || !mn || (mn.kind !== MinionKind.Rat && mn.kind !== MinionKind.Drone)) return
    const pos = minionPosAt(mn, now)
    S.minions = S.minions.filter((x) => x !== mn)
    room.send('fx', { kind: Fx.MinionDied, x: pos.x, y: pos.y, z: pos.z, a: mn.kind, s: 'boom' })
    dirty('minions')
  })
}

function isRaidPhaseStrict() {
  return S.phase >= RaidPhase.Intro && S.phase <= RaidPhase.P3
}

// -------------------------------------------------------------------- storage
async function loadRecords() {
  try {
    const r = await Storage.get<{ totalKills: number; best: Best[] }>('ax_records')
    if (r) {
      S.records.totalKills = r.totalKills ?? 0
      S.records.best = (r.best ?? []).slice(0, 5)
      dirty('records')
    }
  } catch (e) {
    console.error('[SERVER] records load failed', e)
  }
}

async function loadSave(address: string) {
  try {
    const s = await Storage.player.get<Save>(address, 'ax')
    if (s) {
      S.saves.set(address, s)
      if (s.trophy && !S.records.slayers.includes(address)) {
        S.records.slayers.push(address)
        dirty('records')
      }
    }
  } catch (e) {
    console.error('[SERVER] save load failed', address, e)
    S.loaded.delete(address)
  }
}

async function persistVictory(ms: number) {
  try {
    const ok = await Storage.set('ax_records', { totalKills: S.records.totalKills, best: S.records.best })
    if (!ok) console.error('[SERVER] records write did not persist')
    for (const m of S.members.values()) {
      const prev = S.saves.get(m.address) ?? { kills: 0, bestMs: 0, trophy: false, lastWin: 0 }
      const next: Save = {
        kills: prev.kills + 1,
        bestMs: prev.bestMs > 0 ? Math.min(prev.bestMs, ms) : ms,
        trophy: true,
        lastWin: Date.now()
      }
      S.saves.set(m.address, next)
      const pok = await Storage.player.set(m.address, 'ax', next)
      if (!pok) console.error('[SERVER] player save did not persist', m.address)
    }
  } catch (e) {
    console.error('[SERVER] persist failed', e)
  }
}
