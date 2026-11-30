// Plain data the HUD renders every frame; gameplay systems write it.
export const U = {
  hp: 100,
  hpShown: 100,
  hurtFlash: 0,
  healFlash: 0,
  callout: '',
  calloutColor: { r: 1, g: 0.85, b: 0.2, a: 1 },
  calloutUntil: 0,
  calloutBig: true,
  toast: '',
  toastUntil: 0,
  hint: '',
  cooldowns: { rivet: 0, reload: 0 },
  /** power cells carried, and whether one is in hand (F) instead of the rifle (E) */
  cells: 0,
  cellOut: false,
  /** mobile: the rifle firing on its own, switched on and off by a tap (the jet's guns fire while
   *  their button is held instead) */
  autoFire: false,
  /** rifle power: shots left in this charge (slow fire at 0 until reloaded with a cell) */
  ammo: 100,
  /** the jet's hull, separate from the pilot's own HP */
  planeHp: 100,
  /** parachuting down after the jet was destroyed */
  chuting: false,
  nearChunk: false,
  /** standing in a downed teammate's ring (their name; '' when in none): the revive button shows */
  reviveName: '',
  /** holding revive: the heal box is in hand instead of the rifle, done once reviveLeft (ms) runs out */
  reviving: false,
  reviveLeft: 0,
  reviveProgress: 0,
  downed: false,
  spectating: false,
  hitmarker: 0,
  crit: false,
  results: null as null | { ms: number; record: boolean; rows: { name: string; dmg: number; downs: number }[]; until: number },
  inRing: false,
  nearJet: false,
  subtitle: '',
  subtitleUntil: 0,
  showHelp: false,
  sound: true,
  /** where the last hit came from, relative to the camera, for the HUD's edge flash */
  hurtDir: '' as '' | 'front' | 'back' | 'left' | 'right',
  hurtDirUntil: 0,
  /** this guard's shots this raid, for the results screen */
  stats: { shots: 0, hits: 0 }
}

/** The objective's steps this guard has done, this raid (hud.tsx objectiveText moves on from each):
 *  stage 1 - picked up a power cell or seen a power cell tower (pylon) destroyed, then thrown a cell or
 *  spent one recharging the rifle; stage 2 - seen the Rogue AI's first charge. `raid`: the raid they
 *  belong to (a new raid starts them over). */
export const OBJ = { raid: -1, gotCells: false, usedCell: false, charged: false }

export function callout(text: string, ms = 2200, color = { r: 1, g: 0.85, b: 0.2, a: 1 }, big = true) {
  U.callout = text
  U.calloutUntil = Date.now() + ms
  U.calloutColor = color
  U.calloutBig = big
}

export function toast(text: string, ms = 3000) {
  U.toast = text
  U.toastUntil = Date.now() + ms
}

export const RED = { r: 1, g: 0.32, b: 0.2, a: 1 }
export const BLUE = { r: 0.4, g: 0.8, b: 1, a: 1 }
export const GREEN = { r: 0.5, g: 1, b: 0.4, a: 1 }
export const GOLD = { r: 1, g: 0.8, b: 0.25, a: 1 }
