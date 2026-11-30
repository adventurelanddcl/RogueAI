// The sky tells the story: clear daylight in the lobby and through stage 1 -> toxic smog -> furnace red -> clean golden hour on victory.
// The scene's edge is hidden in it: the fog is always the sky's horizon colour, so the far sea fades
// into the sky, and a horizon skirt in the water's colour stands just inside each edge (opaque at the
// sea, fading out upward) so that past the end of the water a pilot sees more sea fading into the
// haze, not the darker lower half of the sky.
import { EnvironmentFog, Entity, Material, MaterialTransparencyMode, MeshRenderer, Skybox, SkyboxTime, Sun, Transform, engine } from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { RaidPhase, SCENE_SIZE } from '../shared/config'
import { WATER_RGB } from './ocean'
import { phase } from './core'

type C = [number, number, number]
type Preset = {
  zenith: C
  horizon: C
  nadir: C
  rim: C
  cloudOpacity: number
  cloudSpeed: number
  cloud: C
  sun: C
  sunI: number
  sunDir: C
  /** fog density; its colour is the horizon's, so the far sea fades into the sky */
  fogD: number
}

// Before the raid and through stage 1 (lobby, countdown, elevator ride, assembly, walker): clear daylight over the sea, with a light haze
// so the water reaches far toward the horizon.
const DAY: Preset = {
  zenith: [0.2, 0.45, 0.9],
  horizon: [0.7, 0.84, 0.97],
  nadir: [0.4, 0.45, 0.5],
  rim: [1.3, 1.25, 1.1],
  cloudOpacity: 0.5,
  cloudSpeed: 0.01,
  cloud: [1, 1, 1],
  sun: [1, 0.96, 0.88],
  sunI: 1.5,
  sunDir: [0.35, -0.8, 0.45],
  fogD: 0.0025
}
const HAZARD: Preset = {
  zenith: [0.15, 0.06, 0.03],
  horizon: [0.92, 0.46, 0.1],
  nadir: [0.15, 0.07, 0.03],
  rim: [1.9, 0.8, 0.2],
  cloudOpacity: 0.85,
  cloudSpeed: 0.04,
  cloud: [0.6, 0.3, 0.1],
  sun: [1, 0.6, 0.3],
  sunI: 0.65,
  sunDir: [0.5, -0.5, 0.5],
  fogD: 0.008
}
const STORM: Preset = {
  zenith: [0.08, 0.06, 0.17],
  horizon: [1.0, 0.42, 0.22],
  nadir: [0.12, 0.08, 0.1],
  rim: [2.2, 0.8, 0.4],
  cloudOpacity: 0.95,
  cloudSpeed: 0.05,
  cloud: [0.38, 0.27, 0.36],
  sun: [1, 0.55, 0.35],
  sunI: 0.95,
  sunDir: [0.85, -0.3, 0.4],
  fogD: 0.0035
}
const DAWN: Preset = {
  zenith: [0.22, 0.45, 0.85],
  horizon: [1.0, 0.76, 0.5],
  nadir: [0.42, 0.33, 0.25],
  rim: [1.9, 1.2, 0.6],
  cloudOpacity: 0.35,
  cloudSpeed: 0.01,
  cloud: [1, 0.82, 0.7],
  sun: [1, 0.86, 0.65],
  sunI: 1.35,
  sunDir: [0.75, -0.42, 0.5],
  fogD: 0.0022
}
const RED: Preset = {
  zenith: [0.11, 0.03, 0.03],
  horizon: [0.85, 0.22, 0.06],
  nadir: [0.2, 0.05, 0.02],
  rim: [2.3, 0.6, 0.15],
  cloudOpacity: 0.85,
  cloudSpeed: 0.07,
  cloud: [0.55, 0.16, 0.08],
  sun: [1, 0.35, 0.15],
  sunI: 0.55,
  sunDir: [0.3, -0.7, 0.5],
  fogD: 0.01
}

function presetFor(p: RaidPhase): Preset {
  switch (p) {
    case RaidPhase.T1:
    case RaidPhase.P2:
      return HAZARD
    case RaidPhase.T2:
    case RaidPhase.P3:
      return STORM
    case RaidPhase.Victory:
      return DAWN
    case RaidPhase.Wipe:
      return RED
    default:
      return DAY
  }
}

/** The colour of the sky a phase turns to (its horizon, at full brightness), for the lightning that
 *  heralds the change. */
export function skyTint(p: RaidPhase): Color3 {
  const h = presetFor(p).horizon
  const m = Math.max(h[0], h[1], h[2], 0.01)
  return Color3.create(h[0] / m, h[1] / m, h[2] / m)
}

const cur: Preset = JSON.parse(JSON.stringify(DAY))
let target: Preset = DAY
let settled = false
let acc = 0

const k1 = (c: C, s = 1) => ({ keys: [{ time: 0, color: Color4.create(c[0] * s, c[1] * s, c[2] * s, 1) }] })

function write() {
  Skybox.createOrReplace(engine.RootEntity, {
    skyColors: { zenith: k1(cur.zenith), horizon: k1(cur.horizon), nadir: k1(cur.nadir), rim: k1(cur.rim) },
    clouds: { opacity: cur.cloudOpacity, speed: cur.cloudSpeed, color: k1(cur.cloud) },
    stars: { brightness: 0 }
  })
  Sun.createOrReplace(engine.RootEntity, {
    color: k1(cur.sun),
    intensity: cur.sunI,
    visible: true,
    direction: Vector3.create(cur.sunDir[0], cur.sunDir[1], cur.sunDir[2])
  })
  EnvironmentFog.createOrReplace(engine.RootEntity, { color: k1(cur.horizon), density: cur.fogD })
}

// the horizon skirt: four bands round the scene, half a metre inside its edges, SKIRT_H tall
const SKIRT_H = 110
const skirt: Entity[] = []
/** TEMPORARY test switch: false leaves the horizon skirt out, to compare the look without it. */
const SKIRT_ON = false

export function setupSky() {
  SkyboxTime.createOrReplace(engine.RootEntity, { fixedTime: 61200 })
  const S = SCENE_SIZE
  const sides = [
    { x: S / 2, z: S - 0.5, yaw: 0 },
    { x: S / 2, z: 0.5, yaw: 0 },
    { x: S - 0.5, z: S / 2, yaw: 90 },
    { x: 0.5, z: S / 2, yaw: 90 }
  ]
  for (const sd of SKIRT_ON ? sides : []) {
    const e = engine.addEntity()
    Transform.create(e, {
      position: Vector3.create(sd.x, SKIRT_H / 2, sd.z),
      rotation: Quaternion.fromEulerDegrees(0, sd.yaw, 0),
      scale: Vector3.create(S, SKIRT_H, 1)
    })
    MeshRenderer.setPlane(e)
    // the water's colour, a touch of glow standing in for the sky the sea reflects; the fog blends it
    // into the horizon with distance
    const w = WATER_RGB
    Material.setPbrMaterial(e, {
      texture: Material.Texture.Common({ src: 'assets/images/horizon_fade.png' }),
      albedoColor: Color4.create(w[0], w[1], w[2], 1),
      emissiveColor: Color3.create(w[0], w[1], w[2]),
      emissiveIntensity: 0.6,
      metallic: 0.4,
      roughness: 0.3,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
      castShadows: false
    })
    skirt.push(e)
  }
  write()
}

function blend(a: number, b: number, t: number) {
  return a + (b - a) * t
}

export function skySystem(dt: number) {
  const want = presetFor(phase())
  if (want !== target) {
    target = want
    settled = false
  }
  if (settled) return
  acc += dt
  if (acc < 1 / 15) return
  const t = Math.min(1, acc * 0.7)
  acc = 0
  let diff = 0
  for (const key of Object.keys(cur) as (keyof Preset)[]) {
    const a = cur[key]
    const b = target[key]
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < 3; i++) {
        const n = blend(a[i], b[i], t)
        diff = Math.max(diff, Math.abs(n - b[i]))
        a[i] = n
      }
    } else {
      const n = blend(a as number, b as number, t)
      diff = Math.max(diff, Math.abs(n - (b as number)) * (key === 'fogD' ? 300 : 1))
      ;(cur as Record<string, unknown>)[key] = n
    }
  }
  write()
  if (diff < 0.01) settled = true
}
