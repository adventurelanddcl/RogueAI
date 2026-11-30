// The foundry's sound: music that follows the story, the hall's machinery hum, engine and beam loops,
// and one-shot effects. Clips are free Decentraland Creator Hub assets plus CC0 Freesound recordings
// (credits in design/audio-sources.md), all in assets/Audio/.
// Positional one-shots play from a small pool of entities on the island; cues that must never cut
// each other off get their own global channel. Everything respects the HUD's SOUND toggle (U.sound).
import { AudioSource, Entity, Transform, engine } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { BossForm, HALL, RaidPhase, isFightPhase, toIsland } from '../shared/config'
import { bossPosAt } from '../shared/math'
import { amFlying, boss, islandRoot, phase, playerPos, serverNow } from './core'
import { U } from './ui-state'

const FILES = {
  explosion: 'explosion.mp3',
  siren: 'siren.mp3',
  door: 'door.mp3',
  lift: 'lift.mp3',
  heal: 'heal.mp3',
  spawn: 'spawn.mp3',
  hurt: 'hurt.mp3',
  click: 'click.mp3',
  neon: 'neon.mp3',
  lever: 'lever.mp3',
  fireworks: 'fireworks.mp3',
  win: 'win.mp3',
  gameover: 'gameover.mp3',
  rifle: 'rifle.ogg',
  cannon: 'cannon.ogg',
  rocket: 'rocket.ogg',
  // a jet's bullet and rocket, and their hit
  bullet: 'bz_bullet.mp3',
  jetRocket: 'bz_rocket.mp3',
  hitboom: 'bz_impact.mp3',
  roar: 'roar.ogg',
  roar_long: 'roar_long.ogg',
  impact: 'impact.ogg',
  step: 'step.ogg',
  servo: 'servo.ogg',
  clank: 'clank.ogg',
  hiss: 'hiss.ogg',
  saw: 'saw.ogg',
  sparks: 'sparks.ogg',
  zap: 'zap.ogg',
  missile: 'missile.ogg',
  bomb: 'bomb.ogg',
  buzz: 'buzz.ogg',
  rev: 'rev.ogg'
}
export type Clip = keyof typeof FILES
type Channel = 'ui' | 'hit' | 'hurt' | 'sting' | 'alarm' | 'gun' | 'rocket'

const url = (file: string) => `assets/Audio/${file}`
const clipUrl = (c: Clip) => url(FILES[c])
const MUSIC = { lobby: 0.32, fight: 0.42, duck: 0.1 }
const FACTORY = 0.5
const POOL = 8
// a barrage reads as one sound: the shortest gap between two starts of the same positional clip
const MIN_GAP: Partial<Record<Clip, number>> = { hitboom: 55, bullet: 70, explosion: 70, rifle: 110, cannon: 90, impact: 60, clank: 50, saw: 150, missile: 100, bomb: 110, zap: 80, step: 120 }

let lobby: Entity
let fight: Entity
let hum: Entity
let jet: Entity
let bossJet: Entity
let motor: Entity
let beam: Entity
let beamOn = false
const pool: Entity[] = []
let nextVoice = 0
// the guard's own shots: a few voices in turn, so every shot plays out in full even when they overlap
const gunVoices: Entity[] = []
let nextGun = 0
const channels = new Map<Channel, Entity>()
const level = new Map<Entity, number>()
const lastStart = new Map<Clip, number>()
let lastPhase = RaidPhase.Lobby

function loop(file: string, parent?: Entity, position = Vector3.Zero(), global = true, pitch = 1) {
  const e = engine.addEntity()
  // every AudioSource needs a Transform, even a global one, or it never plays
  Transform.create(e, parent === undefined ? { position } : { parent, position })
  AudioSource.create(e, { audioClipUrl: url(file), playing: true, loop: true, volume: 0, global, pitch })
  level.set(e, 0)
  return e
}

export function setupAudio() {
  // the two tracks swapped roles: Sci-Fi Adventure 2 in the lobby, Sci-Fi Adventure 1 in the fight
  lobby = loop('music_fight.mp3')
  fight = loop('music_lobby.mp3')
  hum = loop('factory.mp3', islandRoot(), Vector3.create(HALL.cx, 6, HALL.cz), false)
  jet = loop('jet_loop.ogg')
  bossJet = loop('jet_loop.ogg', islandRoot(), Vector3.create(0, -40, 0), false, 0.72)
  motor = loop('motor_loop.ogg', islandRoot(), Vector3.create(0, -40, 0), false)
  beam = engine.addEntity()
  Transform.create(beam, { parent: islandRoot(), position: Vector3.create(0, -40, 0) })
  for (let i = 0; i < POOL; i++) {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -40, 0) })
    pool.push(e)
  }
  for (let i = 0; i < 4; i++) {
    const e = engine.addEntity()
    Transform.create(e, {})
    gunVoices.push(e)
  }
  for (const c of ['ui', 'hit', 'hurt', 'sting', 'alarm', 'gun', 'rocket'] as Channel[]) {
    const e = engine.addEntity()
    Transform.create(e, {})
    channels.set(c, e)
  }
}

function fire(e: Entity, clip: Clip, volume: number, pitch: number, global: boolean) {
  AudioSource.createOrReplace(e, { audioClipUrl: clipUrl(clip), playing: false, loop: false, volume, pitch, global })
  AudioSource.playSound(e, clipUrl(clip))
}

/** How much further some sounds carry (sfx `carry`): the boss's attacks, explosions (the bots' among
 *  them) and bullet and rocket hits. */
export const CARRY = { attack: 5, explosion: 3, hit: 2.5 }

/** Where the player hears from (the camera), in island coordinates. */
function ear(): Vector3 | null {
  const t = Transform.getOrNull(engine.CameraEntity)
  return t ? toIsland(t.position) : null
}

/** `pos` brought `carry` times closer to the listener, on the same line (so it still comes from the
 *  same direction), never nearer than a metre. The engine's falloff halves a sound's level every time
 *  its distance doubles, and volume stops at 1, so this is how a sound is made louder from afar: it
 *  plays `carry` times as loud as it would where it is. */
function carried(pos: Vector3, carry: number): Vector3 {
  if (carry <= 1) return pos
  const at = ear()
  if (!at) return pos
  const d = Vector3.subtract(pos, at)
  const len = Vector3.length(d)
  if (len <= 1) return pos
  return Vector3.add(at, Vector3.scale(d, Math.max(1, len / carry) / len))
}

/** A one-shot at an island position (heard from there), with a little pitch variation; `carry` > 1
 *  makes it louder from a distance (carried). */
export function sfx(clip: Clip, pos: Vector3, volume = 1, pitch = 1, carry = 1) {
  if (!U.sound || !pool.length) return
  const gap = MIN_GAP[clip]
  if (gap !== undefined) {
    if (Date.now() - (lastStart.get(clip) ?? 0) < gap) return
    lastStart.set(clip, Date.now())
  }
  const e = pool[nextVoice]
  nextVoice = (nextVoice + 1) % pool.length
  Transform.getMutable(e).position = carried(pos, carry)
  fire(e, clip, Math.min(1, volume), pitch * (1 + (Math.random() * 2 - 1) * 0.06), false)
}

/** A one-shot heard everywhere on its own channel; a newer cue on the same channel replaces the older. */
export function cue(channel: Channel, clip: Clip, volume = 1, pitch = 1) {
  const e = channels.get(channel)
  if (!U.sound || e === undefined) return
  fire(e, clip, volume, pitch, true)
}

/** Confirms a hit on the boss, a pylon or a bot: a short tick, higher on a weak spot. */
export function hitTick(crit: boolean) {
  cue('hit', 'click', 0.5, crit ? 1.9 : 1.45)
}

/** The local guard's own shots: the pulse rifle on foot (the short cannon crack), the guns and
 *  rockets in a jet. */
export function gunshot(kind: 'rifle' | 'cannon' | 'rocket') {
  const vary = 1 + (Math.random() * 2 - 1) * 0.04
  if (kind === 'rocket') {
    cue('rocket', 'jetRocket', 0.8, vary)
    return
  }
  if (!U.sound || !gunVoices.length) return
  const e = gunVoices[nextGun]
  nextGun = (nextGun + 1) % gunVoices.length
  fire(e, kind === 'rifle' ? 'cannon' : 'bullet', kind === 'rifle' ? 0.5 : 0.55, vary, true)
}

/** The tractor beam's hum at the spot it hits (or a pylon it drains), or the laser's; pass null to
 *  stop it. One of the boss's attacks, so it carries like them. */
export function beamHum(pos: Vector3 | null, pitch = 1) {
  if (pos && U.sound) {
    Transform.getMutable(beam).position = carried(pos, CARRY.attack)
    if (!beamOn) {
      beamOn = true
      AudioSource.createOrReplace(beam, { audioClipUrl: url('beam_loop.ogg'), playing: true, loop: true, volume: 1, pitch, global: false })
    }
  } else if (beamOn) {
    beamOn = false
    AudioSource.stopSound(beam)
  }
}

/** Where the boss is right now (island coordinates), for its roars and engine. */
function bossPoint() {
  const b = boss()
  if (!b) return null
  const p = bossPosAt(b, serverNow())
  return Vector3.create(p.x, p.y + 6, p.z)
}

/** A roar from the boss itself. */
export function bossRoar(long = false, pitch = 1) {
  const at = bossPoint()
  // (carried like its attacks)
  if (at) sfx(long ? 'roar_long' : 'roar', at, 1, pitch, CARRY.attack)
}

function ease(e: Entity, target: number, rate: number, dt: number) {
  const cur = level.get(e) ?? 0
  const next = Math.abs(target - cur) < 0.004 ? target : cur + (target - cur) * Math.min(1, rate * dt)
  if (next === cur) return
  level.set(e, next)
  AudioSource.getMutable(e).volume = next
}

/** Metres from the player to the hall's footprint (0 inside it). */
function hallDistance() {
  const p = playerPos()
  const dx = Math.max(HALL.x0 - p.x, 0, p.x - HALL.x1)
  const dz = Math.max(HALL.z0 - p.z, 0, p.z - HALL.z1)
  return Math.hypot(dx, dz)
}

export function audioSystem(dt: number) {
  const ph = phase()
  if (ph !== lastPhase) {
    const prev = lastPhase
    lastPhase = ph
    if (ph === RaidPhase.Intro && prev !== RaidPhase.Intro) cue('alarm', 'neon', 0.5, 0.6)
    // the body locks together: a long mechanical roar as the fight starts
    else if (ph === RaidPhase.P1) bossRoar(true)
    else if (ph === RaidPhase.T1) bossRoar(false, 0.9)
    else if (ph === RaidPhase.T2) {
      cue('alarm', 'siren', 0.6)
      bossRoar(true, 0.95)
    } else if (ph === RaidPhase.Victory) {
      cue('sting', 'win', 0.9)
      bossRoar(true, 0.7)
    } else if (ph === RaidPhase.Wipe) cue('sting', 'gameover', 0.9)
  }
  if (!U.sound && beamOn) beamHum(null)
  const on = U.sound ? 1 : 0
  const ending = ph === RaidPhase.Victory || ph === RaidPhase.Wipe
  const battle = isFightPhase(ph)
  ease(lobby, on * (ending ? MUSIC.duck : battle ? 0 : MUSIC.lobby), 0.8, dt)
  ease(fight, on * (ending ? MUSIC.duck : battle ? MUSIC.fight : 0), 0.8, dt)
  // the hall's machinery: full inside the hall, fading out over 30 m outside it
  ease(hum, on * FACTORY * Math.max(0, 1 - hallDistance() / 30), 2, dt)
  // your own jet's engine while you fly
  ease(jet, on * (amFlying() ? 0.32 : 0), 3, dt)
  // The boss's engine follows it through the sky in the jet stage
  const b = boss()
  const flying = !!b && b.form === BossForm.Jet && ph === RaidPhase.P3
  const at = flying ? bossPoint() : null
  if (at) Transform.getMutable(bossJet).position = at
  ease(bossJet, on * (at ? 1 : 0), 2, dt)
  // the roller's diesel rumbles while it is on wheels, louder when it moves
  const rolling = !!b && b.form === BossForm.Roller && (ph === RaidPhase.T1 || ph === RaidPhase.P2 || ph === RaidPhase.T2)
  let drive = 0
  if (rolling && b) {
    const m = bossPosAt(b, serverNow())
    Transform.getMutable(motor).position = Vector3.create(m.x, 2.5, m.z)
    drive = m.moving ? 1 : 0.4
  }
  ease(motor, on * drive, 3, dt)
}
