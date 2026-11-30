import { Schemas } from '@dcl/sdk/ecs'
import { registerMessages } from '@dcl/sdk/network'

/** Server -> client one-shot effect events. */
export enum Fx {
  PileDestroyed = 0,
  PileEaten = 1,
  MinionDied = 2,
  PlayerDowned = 3,
  PlayerRevived = 4,
  Decoy = 5,
  Repair = 6,
  BossStagger = 7,
  FeastBroken = 8,
  BossHit = 9,
  Joined = 10,
  ArmorBroken = 11,
  // 12 was Shot (a hit on the boss, drawn for the others): every shot now goes out as `fired`
  WallBreach = 13,
  FactoryHit = 14,
  FactoryDestroyed = 15,
  PlaneDown = 16,
  Boarded = 17,
  Radio = 18,
  CellBlast = 19,
  /** a guard caught in the claw (`s`; `a`: the boss action): the others draw them in it (attacks.ts) */
  Grabbed = 20
}

/** What a guard fired, for the other guards to see (the `fire` / `fired` messages). */
export enum Shot {
  Rifle = 0,
  /** the rifle out of power: a dim, sputtering bolt */
  RifleWeak = 1,
  /** the jet's guns */
  Gun = 2,
  Rocket = 3,
  /** a thrown power cell */
  Cell = 4
}

/** Where a shot ended (`fire.end`): in the air, on a wall / the floor / a prop, or on a target. */
export enum ShotEnd {
  Air = 0,
  Surface = 1,
  Target = 2
}

const shotFields = {
  w: Schemas.Int,
  ox: Schemas.Float,
  oy: Schemas.Float,
  oz: Schemas.Float,
  tx: Schemas.Float,
  ty: Schemas.Float,
  tz: Schemas.Float,
  end: Schemas.Int
}

// Clients send intent (what they did), never results; the server validates and decides.
export const Messages = {
  /** every shot and throw (island coordinates, from the gun to where it ended; a rocket's end is
   *  where it would hit a wall or the ground). Only drawn by the others: damage is still `hit`'s and
   *  `throwChunk`'s business. */
  fire: Schemas.Map(shotFields),
  /** server -> clients: a guard's shot to draw (`s`: who fired it; they skip their own) */
  fired: Schemas.Map({ s: Schemas.String, ...shotFields }),
  /** volunteering for the squad, from where the guard is (island coordinates): the server's own view of
   *  an avatar lags, and one who has just dropped down the lift shaft still shows at the top of it */
  join: Schemas.Map({ name: Schemas.String, x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),
  leave: Schemas.Map({ reason: Schemas.Int }),
  pos: Schemas.Map({ x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),
  hit: Schemas.Map({
    target: Schemas.Int,
    id: Schemas.Int,
    part: Schemas.Int,
    weapon: Schemas.Int,
    x: Schemas.Float,
    y: Schemas.Float,
    z: Schemas.Float
  }),
  board: Schemas.Map({ jet: Schemas.Int }),
  planeDown: Schemas.Map({ x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),
  /** a jet flown into the boss (sent just before its planeDown) */
  ram: Schemas.Map({ x: Schemas.Float, y: Schemas.Float, z: Schemas.Float }),
  /** pick up a floor cell, from where the guard stood when they ran over it (island x, z) */
  grab: Schemas.Map({ id: Schemas.Int, x: Schemas.Float, z: Schemas.Float }),
  /** spend a carried cell recharging the rifle */
  reload: Schemas.Map({ id: Schemas.Int }),
  /** caught in the claw grab (boss action `action`), from the caught guard's own client */
  grabbed: Schemas.Map({ action: Schemas.Int }),
  /** which item is in hand: the rifle, a power cell ready to throw, or the heal box (reviving) */
  equip: Schemas.Map({ cell: Schemas.Boolean, heal: Schemas.Boolean }),
  /** this guard's health for the bar over their head (0-100, see Roster `hp`), sent when it changes */
  health: Schemas.Map({ hp: Schemas.Int }),
  throwChunk: Schemas.Map({ id: Schemas.Int, hit: Schemas.Boolean, bot: Schemas.Boolean, part: Schemas.Int, x: Schemas.Float, z: Schemas.Float }),
  downed: Schemas.Map({ x: Schemas.Float, z: Schemas.Float }),
  /** a downed guard's body came to rest somewhere else (knocked back): their revive ring moves there */
  lying: Schemas.Map({ x: Schemas.Float, z: Schemas.Float }),
  respawned: Schemas.Map({ ok: Schemas.Boolean }),
  revive: Schemas.Map({ target: Schemas.String }),
  decoy: Schemas.Map({ x: Schemas.Float, z: Schemas.Float }),
  repair: Schemas.Map({ x: Schemas.Float, z: Schemas.Float }),
  minionTouch: Schemas.Map({ id: Schemas.Int }),

  fx: Schemas.Map({
    kind: Schemas.Int,
    x: Schemas.Float,
    y: Schemas.Float,
    z: Schemas.Float,
    a: Schemas.Float,
    s: Schemas.String
  }),
  results: Schemas.Map({
    ms: Schemas.Int,
    record: Schemas.Boolean,
    rows: Schemas.Array(Schemas.Map({ name: Schemas.String, dmg: Schemas.Int, downs: Schemas.Int }))
  })
}

export const room = registerMessages(Messages)
