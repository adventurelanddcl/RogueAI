// Rogue AI - shared tuning, layout and enums (server + client).
// Scene is 100x100 parcels (1600 x 1600 m) of sea. The foundry and airfield are a 160 x 160 m island in
// the middle, raised above the water. +X east, +Z north.
//
// Every position in the game (this layout, the server's state, the messages, every island entity) is
// in ISLAND coordinates: x and z 0..160 across the island, y 0 = the island floor. Only what talks to
// the engine's own frame (player and camera transforms, movePlayerTo, player physics, scene.json
// spawn points) uses scene coordinates, converted with toScene / toIsland.

/** Where the island's (0, 0, 0) sits in the scene: centred on the 1600 m sea, 2 m up so its floor
 *  clears the water (surface at 1.02 m, its splash zone up to 1.52 m). Keep in sync with
 *  tools/build-composite.mjs and scene.json's spawn point. */
export const ISLAND = { x: 720, y: 2, z: 720 }
/** The scene's width and depth in metres (100 x 100 parcels): the sea and the horizon skirt fill it. */
export const SCENE_SIZE = 1600

/** The island's airspace (island coordinates, a little past the beach): the boss only attacks guards
 *  above it; out over the open sea they are left alone. */
export const ISLAND_AIR = { x0: -12, x1: 172, z0: -12, z1: 172 }
export function overIsland(x: number, z: number) {
  return x >= ISLAND_AIR.x0 && x <= ISLAND_AIR.x1 && z >= ISLAND_AIR.z0 && z <= ISLAND_AIR.z1
}

type XYZ = { x: number; y: number; z: number }
export function toScene(p: XYZ): XYZ {
  return { x: p.x + ISLAND.x, y: p.y + ISLAND.y, z: p.z + ISLAND.z }
}
export function toIsland(p: XYZ): XYZ {
  return { x: p.x - ISLAND.x, y: p.y - ISLAND.y, z: p.z - ISLAND.z }
}

export const HALL = { x0: 30, x1: 110, z0: 32, z1: 96, cx: 70, cz: 64, height: 24 }

/** The assembly circle: the ring painted on the hall floor (floorRadius, visual only) and the boss's
 *  home before and between its forms. The fight itself uses the whole hall (REACH). */
export const ARENA = {
  cx: 70,
  cz: 64,
  floorRadius: 31
}

/** Stages 1 and 2 reach the whole hall: how far from the walls the boss walks (corners rounded so it
 *  stays off the parts racks) and stops a charge, and how close to the walls its volleys, coolant
 *  spills, bots, saw-blade tires, power cells and decoys may land. */
export const REACH = { boss: 7, bossCorner: 16, charge: 7, attack: 1.5, spill: 3.5 }

/** Control room (raised, behind the hall's south window). */
export const CONTROL = { x0: 60, x1: 80, z0: 18.6, z1: 31, y: 13 }
export const SPAWN = { x: 70, y: 13.2, z: 22 }
/** Dr. Jay: beside the lift's west edge, facing the spawn, so his point (to his left) is at the lift */
export const SCIENTIST = { x: 64.2, y: 13, z: 26.5 }
/** Dr. Jay's AvatarShape id (the scene-wide hide-avatars area must name it to leave him showing). */
export const JAY_ID = 'dr-jay'
/** Where downed guards respawn: in front of the elevator corridor, inside the hall. */
export const REPAIR_BAY = { x: 84, z: 36 }

/** Elevator cabin footprint and its two stops. Doors face north (+Z). */
/** The lift: a pad set in the control-room floor in front of the spawn (centre x, z; half its width),
 *  riding down a shaft to a doorway in the hall's south wall (keep in sync with the composite). */
export const ELEVATOR = { x: 70, z: 26, half: 2.2, topY: 13, bottomY: 0 }
/** Where the lift's hall doors stand (just inside the hall, z) and where a rider steps out. */
export const LIFT_DOOR = { x: 70, z: 32.45, enterZ: 34.2 }
/** The assembly shot opens inside the lift and flies out through its hall doors, over the squad, to
 *  the core (cinematics.ts): how long that takes (ms from the start of the intro), and how long the
 *  hall doors stay open for it before they shut behind the squad (elevator.ts). */
export const INTRO_FLY = { ms: 2800, doorHoldMs: 1900 }
export const ELEVATOR_TIMING = { boardMs: 10000, lateBoardMs: 3500, closeMs: 1500, rideMs: 6000, openMs: 1500, dwellMs: 10000 }

/** The breach in the north wall the boss smashes through. */
export const BREACH = { x: 70, z: 96, halfWidth: 8 }
export const HERO_JET = { x: 70, y: 2.6, z: 110 }
/** The guards' jets: lined up on the runway's east end, 15 m short of the hangar's open front (x 127), in three rows of three
 *  abreast across the runway (centre line z 146), noses pointing west down it (yaw 270; the first row
 *  is the westmost). Keep in sync with tools/build-composite.mjs (Interceptors). */
export const JET_YAW = 270
export const PARKED_JETS = [88, 100, 112].flatMap((x) => [140.5, 146, 151.5].map((z) => ({ x, z }))).map((p, i) => ({ id: i, x: p.x, y: 1.1, z: p.z }))
/** Where a guard stands to board a jet: this far behind it (between the rows). */
export const BESIDE_JET = 6
/** The jets' heading as a flat direction (x, z). */
export const JET_FWD = { x: Math.sin((JET_YAW * Math.PI) / 180), z: Math.cos((JET_YAW * Math.PI) / 180) }
export const AIRFIELD_SKY = { x: 80, y: 32, z: 128 }

function polar(r: number, deg: number) {
  const a = (deg * Math.PI) / 180
  return { x: ARENA.cx + Math.cos(a) * r, z: ARENA.cz + Math.sin(a) * r }
}

/** Power pylons the AI drains to repair itself. */
export const PILES = [0, 60, 120, 180, 240, 300].map((deg, i) => ({ id: i, ...polar(23.5, deg), deg }))
export const SPRING_PADS = [30, 150, 210, 330].map((deg) => ({ ...polar(27, deg), deg }))

// jets fly anywhere over the scene's sea, kept 25 m inside its edges (island coordinates)
export const FLIGHT = {
  minX: -ISLAND.x + 25,
  maxX: SCENE_SIZE - ISLAND.x - 25,
  minZ: -ISLAND.z + 25,
  maxZ: SCENE_SIZE - ISLAND.z - 25,
  floor: 7,
  ceiling: 80,
  base: 17,
  dive: 9,
  min: 12,
  max: 29,
  /** top speed of a boost in level flight (m/s): 200 km/h. Boost winds the cruise part of the speed up
   *  to this over boostSpool seconds (diving while boosting adds the dive speed on top) */
  boostSpeed: 200 / 3.6,
  boostSpool: 1.0,
  boostDecay: 2.5,
  turnFree: 1.2,
  turnBleed: 0.16,
  turnMin: 0.5,
  turnRecover: 0.45,
  accel: 3.5,
  gravityComp: 12,
  climbAssist: 12,
  maxForce: 125
}

export enum RaidPhase {
  Lobby = 0,
  Countdown = 1,
  Descent = 2,
  Intro = 3,
  P1 = 4,
  T1 = 5,
  P2 = 6,
  T2 = 7,
  P3 = 8,
  Victory = 9,
  Wipe = 10
}

export enum ElevatorState {
  TopOpen = 0,
  Closing = 1,
  Descending = 2,
  BottomOpen = 3,
  Returning = 4
}

export enum BossForm {
  Dormant = 0,
  Walker = 1,
  Roller = 2,
  Jet = 3,
  Wrecked = 4
}

export enum BossAction {
  Idle = 0,
  Walk = 1,
  CraneSlam = 2,
  Magnet = 3,
  Volley = 4,
  Lightning = 5,
  SummonRats = 6,
  Feast = 7,
  Transform = 8,
  Charge = 9,
  OilSpray = 10,
  TireBarrage = 11,
  Missiles = 12,
  Bombard = 13,
  Laser = 14,
  SummonDrones = 15,
  Stunned = 16,
  Dying = 17,
  Roar = 18,
  Assemble = 19,
  Absorb = 20,
  Takeoff = 21,
  Fly = 22,
  Stomp = 23,
  Grab = 24
}

export enum MinionKind {
  Rat = 0,
  Tire = 1,
  Drone = 2
}

export enum HitPart {
  Body = 0,
  Head = 1,
  Core = 2
}

export enum HitTarget {
  Boss = 0,
  Pile = 1,
  Minion = 2
}

export enum Weapon {
  Rifle = 0,
  PlaneGun = 1,
  Rocket = 2
}

export enum PlayerState {
  Alive = 0,
  Downed = 1,
  Out = 2
}

export const TIMING = {
  introMs: 10500,
  t1Ms: 6500,
  t2Ms: 15000,
  victoryMs: 15000,
  wipeMs: 10000,
  /** the wipe when the foundry was destroyed: longer, so the ending lingers on Dr. Jay crying */
  collapseMs: 13500,
  enrageMs: 300000,
  timeoutMs: 460000,
  heartbeatMs: 1500
}

export const BOSS = {
  baseHp: 4400,
  hpPerExtra: 0.5,
  p2At: 0.66,
  p3At: 0.33,
  armorPerPile: 160,
  healPerPile: 0.07,
  feastAt: [0.8, 0.5],
  feastBreak: 0.045,
  walkSpeed: 4.2,
  dozerSpeed: 4.6,
  chargeSpeed: 24,
  flySpeed: 14,
  contactRadius: 4.6,
  huntRadius: 46
}

export const FACTORY = { hp: 1000, bombDmg: 12 }

/** A power cell thrown into the boss bursts as an EMP: its damage plus the force fields over the AI
 *  core (the belly openings) drop for `shieldDownMs`, so the core can be hit directly. The boss is
 *  never stunned. (BossState.grillUntil carries the time the shield comes back.) */
export const EMP = { shieldDownMs: 6000 }

/** Spider bots drop out of the boss's open belly: the first bot leaves `drop` ms into the summon, then
 *  one every `gap` ms, falling at `fall` m/s. The first summon of a raid is filmed (every guard's
 *  camera): its action lasts `filmMs` and its bots start dropping at `filmDrop`. */
export const BELLY_DROP = {
  drop: 700,
  gap: 140,
  fall: 6.5,
  filmDrop: 1300,
  filmMs: 7000,
  /** shortest time between two drops, stage 1 and stage 2 */
  cooldownP1: 9000,
  cooldownP2: 10000
}

export const PILE_HP = 260
export const MAX_CHUNKS = 6
export const CHUNK_LIFETIME_MS = 30000

export const PLAYER = {
  maxHp: 100,
  rivetDmg: 12,
  rivetRateMs: 220,
  rivetRange: 80,
  scrapDmg: 150,
  coreMult: 2.5,
  /** A downed guard stays down until a teammate revives them: the teammate stands in their ring
   *  (reviveRadius, metres) and holds the revive key (4) this long. With nobody left standing (or
   *  alone) the raid is lost and everyone goes back to the lobby. */
  reviveMs: 5000,
  reviveRadius: 3,
  grabRadius: 2.6,
  boardRadius: 6.5,
  /** the rifle runs on power: shots per charge, then it fires at the slow rate until reloaded */
  rifleMag: 100,
  rifleLowRateMs: 950,
  reloadMs: 1100,
  /** power cells a guard can carry (picked up by walking over them) */
  /** power cells a guard can carry: in effect no limit (nothing shows it) */
  cellCarry: 100,
  /** a cell thrown at a spider bot explodes: radius (m) and damage to bots and drones */
  cellBlastRadius: 4.5,
  cellBlastDmg: 60
}

export const PLANE = {
  maxHp: 100,
  gunDmg: 9,
  gunRateMs: 120,
  gunRange: 140,
  rocketDmg: 70,
  rocketCdMs: 2400,
  rocketSpeed: 90,
  /** flying a jet into the boss: the jet is destroyed (its pilot ejects) and the boss takes this much */
  ramDmg: 100,
  /** after its jet is destroyed the pilot parachutes down at this speed (m/s) to find another */
  chuteSink: 6.5,
  boostMax: 100,
  boostDrain: 32,
  boostRegen: 14,
  /** a burn starts on a fresh press of boost with at least this much in the meter, and ends when the
   *  key is let go or the meter runs dry (holding on at 0% does nothing until the key is pressed again) */
  boostMinStart: 15
}

/** The jet-stage laser: it charges, then burns for fireMs (DMG.laser every 250 ms while on target). */
export const LASER = { chargeMs: 600, fireMs: 1600 }

/** Damage the boss deals; scaled x1.5 when enraged. */
export const DMG = {
  slam: 26,
  /** the lightning burst across the cone in front of it */
  lightning: 30,
  volley: 24,
  magnetCore: 14,
  /** per half-second tick while the tractor beam is latched on */
  magnetBeam: 5,
  charge: 40,
  stomp: 22,
  /** hoisted in the claw and smashed back into the floor */
  grab: 38,
  carRain: 24,
  breath: 9,
  rat: 12,
  tire: 20,
  drone: 16,
  /** a drone flying into a jet blows up against it (hull damage) */
  droneRam: 20,
  contact: 8,
  missile: 22,
  laser: 7,
  ram: 18
}

/** A spider bot that gets close to its guard leaps at them: from within `range` m (on the floor, the
 *  guard on foot), over `ms` ms, `height` m up at the top of the arc, landing `over` m past where the
 *  guard stood; then it cannot leap again for `cooldownMs`. The server syncs the leap (the minion's
 *  zapAt is when it took off); each client draws the arc (minions.ts). */
export const POUNCE = { range: 4.5, ms: 520, height: 1.3, over: 0.6, cooldownMs: 1800 }
/** The spider bot model's walk clip (spider_bot.gltf): one cycle covers
 *  `stride` m in `cycle` s, so the scene plays it at the bot's speed / (stride / cycle). */
export const SPIDER_WALK = { stride: 0.8, cycle: 0.3 }

export const MINION = {
  ratHp: 24,
  ratSpeed: 5.2,
  tireHp: 48,
  tireSpeed: 11,
  droneHp: 30,
  droneSpeed: 11,
  maxAlive: 18
}

export function bossMaxHp(players: number): number {
  return Math.round(BOSS.baseHp * (1 + BOSS.hpPerExtra * Math.max(0, players - 1)))
}

export function pileMaxHp(players: number): number {
  return Math.round(PILE_HP * (1 + 0.4 * Math.max(0, players - 1)))
}

export function factoryMaxHp(players: number): number {
  return Math.round(FACTORY.hp * (1 + 0.25 * Math.max(0, players - 1)))
}

export function phaseName(phase: RaidPhase): string {
  switch (phase) {
    case RaidPhase.Intro:
      return 'ASSEMBLING'
    case RaidPhase.P1:
      return 'WALKER'
    case RaidPhase.T1:
    case RaidPhase.P2:
      return 'ROLLER'
    case RaidPhase.T2:
      return 'BREAKOUT'
    case RaidPhase.P3:
      return 'JET'
    default:
      return ''
  }
}

export function isFightPhase(phase: RaidPhase): boolean {
  return phase >= RaidPhase.Intro && phase <= RaidPhase.P3
}

export function isRaidPhase(phase: RaidPhase): boolean {
  return phase >= RaidPhase.Countdown && phase <= RaidPhase.P3
}

export function inCabin(x: number, y: number, z: number, atTop: boolean) {
  const inside = Math.abs(x - ELEVATOR.x) < ELEVATOR.half + 0.2 && Math.abs(z - ELEVATOR.z) < ELEVATOR.half + 0.2
  return inside && (atTop ? y > ELEVATOR.topY - 1.5 : y < ELEVATOR.topY - 3)
}

/** In the lift shaft, or the passage from its foot to the hall doorway: below the control-room floor,
 *  where a guard can only get by riding the lift down or falling in after it. `slack` widens it (the
 *  server's view of a guard's position lags theirs). */
export function inLiftShaft(x: number, y: number, z: number, slack = 0) {
  return Math.abs(x - ELEVATOR.x) < 3.2 + slack && z > ELEVATOR.z - 3 - slack && z < LIFT_DOOR.z - 0.4 && y < ELEVATOR.topY - 2 + slack
}

/** The breakout (server toBreakout): once through the wall the boss walks out to the hero jet and,
 *  pauseMs after it gets there, absorbs it; it lifts off liftMs after that, and the jet stage starts
 *  tailMs after the lift-off (never later than TIMING.t2Ms from the start of the breakout). */
export const BREAKOUT = { pauseMs: 350, liftMs: 2300, tailMs: 3700 }

/** The two-handed slam (stages 1 and 2): both arms rise overhead and smash down together, claw and
 *  emitter flat on the floor `reach` m in front of the boss's centre, at strikeMs; anyone within `radius`
 *  of the spot between the hands is hit. */
export const SLAM = { reach: 4.4, radius: 5, strikeMs: 1400, ms: 2500 }

/** The lightning burst (stage 1): with a guard within `range` m, the boss turns to them and charges for
 *  chargeMs, then lightning crackles from its core and both hands across the cone in front of it
 *  (`halfAngle` degrees either side of its facing, out to `range`) for fireMs. Anyone in the cone when
 *  it fires is hit once. `bolts`: how many bolts strike the floor. */
export const LIGHTNING = { range: 20, halfAngle: 34, chargeMs: 1300, fireMs: 700, ms: 2500, bolts: 7 }

/** The claw grab (stages 1 and 2): the crane arm winds up and strikes at a guard's spot (strikeMs); one
 *  still within `radius` of it is caught, hoisted high (liftStart..liftEnd), held up there, then smashed
 *  back into the floor (slamAt). ms: the whole action. `radius` is also the red ring it fills there.
 *  Until trackMs - through the wind-up and the chop, right up to the moment the claw lands - the spot
 *  follows its guard at up to trackSpeed m/s and the boss turns after it at up to turnRate degrees a
 *  second, so a guard who stays put, or close in under it, is caught; only one who sprints clear (faster
 *  than trackSpeed) gets away.
 *  shoulder: how far right of the boss's centre the crane arm hangs (it turns that much past the guard
 *  to bring the arm down on them). */
export const GRAB = {
  strikeMs: 1400,
  liftStart: 1700,
  liftEnd: 2700,
  slamStart: 3000,
  slamAt: 3300,
  ms: 4300,
  radius: 3.5,
  trackMs: 1400,
  trackSpeed: 9,
  turnRate: 240,
  shoulder: 3.35
}

/** The boss's facing that brings the crane arm (GRAB.shoulder to its right) down on a spot (x, z) from
 *  where it stands (bx, bz), in degrees. */
export function grabYaw(bx: number, bz: number, x: number, z: number) {
  const d = Math.max(GRAB.shoulder + 1, Math.hypot(x - bx, z - bz))
  return (Math.atan2(x - bx, z - bz) * 180) / Math.PI - (Math.asin(GRAB.shoulder / d) * 180) / Math.PI
}

/** The tractor beam swings after its guard at no more than this many m/s where they stand (the
 *  sideways speed of the beam at their distance). */
export const MAGNET_TRACK = 10
/** How far right of the boss's centre the tractor beam's emitter sits (negative: on its left arm). The
 *  beam runs straight ahead from it, so the boss turns by beamYawOffset to put the beam on its guard. */
export const BEAM_SIDE = -3.35

/** Degrees to add to the facing that points the boss's centre at a guard `dist` m away so that the beam,
 *  which leaves the emitter BEAM_SIDE m to the side and runs parallel to the facing, passes through
 *  them instead (aimed from the hand, not the body). */
export function beamYawOffset(dist: number) {
  const d = Math.max(Math.abs(BEAM_SIDE) + 0.5, dist)
  return (-Math.asin(BEAM_SIDE / d) * 180) / Math.PI
}
