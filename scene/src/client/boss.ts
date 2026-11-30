// The boss's body on the client: a procedural rig of separate robot parts posed in code each frame.
// Before the fight the parts sit on racks around the hall while the bare AI core roams; the
// intro flies every part to the core, the transformations swap legs for wheels and finally strap
// the hero jet on as a jetpack, and on defeat the whole thing collapses.
import {
  ColliderLayer,
  Entity,
  GltfContainer,
  GltfNodeModifiers,
  LightSource,
  Material,
  MaterialTransparencyMode,
  MeshRenderer,
  PBParticleSystem_BlendMode,
  PBParticleSystem_SimulationSpace,
  ParticleSystem,
  Transform,
  Tween,
  VisibilityComponent,
  engine
} from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector2, Vector3 } from '@dcl/sdk/math'
import { BEAM_SIDE, BossAction, BossForm, GRAB, HALL, HERO_JET, HitPart, LIGHTNING, RaidPhase, SLAM } from '../shared/config'
import { STOMP, angleDiff, bossPosAt, clamp, clampToHall, rayToHallEdge } from '../shared/math'
import { boss, compose, ease, eul, health, inverseCompose, islandRoot, lerpPose, phase, playerPos, Pose, pose, raid, serverNow } from './core'
import { sfx } from './audio'
import { bolt, skyBolt } from './lightning'
import { skyTint } from './sky'
import { IMG, MODEL, dust, empBlast, explosion, impact, sparks } from './vfx'

type PartKey =
  | 'torso'
  | 'core'
  | 'head'
  | 'jaw'
  | 'craneU'
  | 'craneL'
  | 'magU'
  | 'magL'
  | 'legL'
  | 'legR'
  | 'shinL'
  | 'shinR'
  | 'footL'
  | 'footR'
  | 'axle'
  | 'wheelL'
  | 'wheelR'
  | 'sign'
  | 'jet'

// `order` staggers every transformation; `step` is the part's place in the walker assembly (ASSEMBLY).
type PartDef = { key: PartKey; model: string; forms: BossForm[]; heap: Pose; rack: Pose; order: number; step?: number; scale?: number }

// The walker assembly, built from the ground up and filmed by the intro camera as it pivots around
// the core: each step's parts leave their racks together, ms after the form change, and fly DUR ms.
// The legs come first (south-east rack), then a longer gap while the camera swings round to the body
// (south-west rack), and on along the west wall: chest display, crane arm, tractor arm, and last the
// jaw and head (north-west rack). The racks are laid out so the camera turns one way only.
const ASSEMBLY = [400, 1900, 2550, 3200, 3850, 4500]
const ASSEMBLY_DUR = 1600

const W = BossForm.Walker
const R = BossForm.Roller
const J = BossForm.Jet
const v3 = Vector3.create
const WORLD: Pose = pose(v3(0, 0, 0))

// The legs come in three jointed pieces: the thigh (ax_leg, from the
// hip), the shin (ax_shin, from the knee) and the foot (ax_foot, from the ankle). Where the knee and
// the ankle sit at rest, from the hip (+Z forward): together they make the original straight leg.
const KNEE_REST = v3(0, -2.1, 0.55)
const ANKLE_REST = v3(0, -3.75, -0.05)
const LEG_L_RACK = pose(v3(104, 4.75, 40), eul(0, -45, 0))
const LEG_R_RACK = pose(v3(100, 4.75, 36), eul(0, -30, 0))
const LEG_L_HEAP = pose(v3(2.6, 0.75, -4.2), eul(88, 70, 0))
const LEG_R_HEAP = pose(v3(-1.4, 0.75, -4.8), eul(88, -55, 0))

const DEFS: PartDef[] = [
  { key: 'torso', model: 'ax_torso', forms: [W, R, J], heap: pose(v3(0.5, 1.7, 0.6), eul(-78, 30, 8)), rack: pose(v3(36.5, 0.55, 39.5), eul(0, 45, 0)), order: 0, step: 1 },
  { key: 'core', model: '', forms: [W, R, J], heap: pose(v3(0.6, 1.4, 1.6), eul(0, 0, 0), v3(0.7, 0.7, 0.7)), rack: pose(v3(70, 6, 64)), order: 0, step: 0 },
  { key: 'legL', model: 'ax_leg', forms: [W], heap: LEG_L_HEAP, rack: LEG_L_RACK, order: 2, step: 0 },
  { key: 'shinL', model: 'ax_shin', forms: [W], heap: compose(LEG_L_HEAP, pose(KNEE_REST)), rack: compose(LEG_L_RACK, pose(KNEE_REST)), order: 2, step: 0 },
  { key: 'footL', model: 'ax_foot', forms: [W], heap: compose(LEG_L_HEAP, pose(ANKLE_REST)), rack: compose(LEG_L_RACK, pose(ANKLE_REST)), order: 2, step: 0 },
  { key: 'legR', model: 'ax_leg', forms: [W], heap: LEG_R_HEAP, rack: LEG_R_RACK, order: 3, step: 0 },
  { key: 'shinR', model: 'ax_shin', forms: [W], heap: compose(LEG_R_HEAP, pose(KNEE_REST)), rack: compose(LEG_R_RACK, pose(KNEE_REST)), order: 3, step: 0 },
  { key: 'footR', model: 'ax_foot', forms: [W], heap: compose(LEG_R_HEAP, pose(ANKLE_REST)), rack: compose(LEG_R_RACK, pose(ANKLE_REST)), order: 3, step: 0 },
  { key: 'head', model: 'ax_head', forms: [W, R, J], heap: pose(v3(-3.4, 0.7, 2.6), eul(12, 140, 72)), rack: pose(v3(36.5, 0.6, 88.5), eul(0, 135, 0)), order: 8, step: 5 },
  { key: 'jaw', model: 'ax_jaw', forms: [W, R, J], heap: pose(v3(-2.2, 0.5, 4.4), eul(0, 60, 176)), rack: pose(v3(40, 0.7, 85), eul(0, 120, 0)), order: 7, step: 5 },
  // west wall, south to north: chest display, crane arm, tractor arm
  { key: 'craneU', model: 'ax_arm_crane', forms: [W, R, J], heap: pose(v3(4.6, 0.7, -1.2), eul(80, 25, 0)), rack: pose(v3(34.4, 5.2, 60), eul(0, 90, 0)), order: 4, step: 3 },
  { key: 'craneL', model: 'ax_claw', forms: [W, R, J], heap: pose(v3(5.4, 0.7, 3.3), eul(84, -40, 0)), rack: pose(v3(34.4, 5.4, 66), eul(0, 90, 0)), order: 5, step: 3 },
  { key: 'magU', model: 'ax_arm_tractor', forms: [W, R, J], heap: pose(v3(-4.4, 0.7, -2.4), eul(-84, 12, 0)), rack: pose(v3(34.4, 5.2, 74), eul(0, 90, 0)), order: 5, step: 4 },
  { key: 'magL', model: 'ax_emitter', forms: [W, R, J], heap: pose(v3(-5.6, 2.4, 0.8), eul(28, 0, 100)), rack: pose(v3(34.4, 3.2, 80), eul(0, 90, 0)), order: 6, step: 4 },
  { key: 'sign', model: 'ax_display', forms: [W, R, J], heap: pose(v3(1.2, 0.35, 3.6), eul(-78, 10, 12)), rack: pose(v3(34.0, 2.6, 51), eul(-10, 90, 0)), order: 9, step: 2 },
  { key: 'axle', model: 'ax_axle', forms: [R], heap: pose(v3(-0.6, 2.25, 6.6), eul(0, -18, 6)), rack: pose(v3(103.5, 2.45, 88.5), eul(0, -135, 0)), order: 1 },
  { key: 'wheelL', model: 'ax_wheel', forms: [R], heap: pose(v3(5.5, 1.5, -5.0), eul(0, 30, 0)), rack: pose(v3(98, 1.55, 93.3), eul(0, 90, 0)), order: 2 },
  { key: 'wheelR', model: 'ax_wheel', forms: [R], heap: pose(v3(-5.5, 1.5, -5.5), eul(0, -40, 0)), rack: pose(v3(93.5, 1.55, 93.3), eul(0, 90, 0)), order: 3 },
  {
    key: 'jet',
    model: 'jet_fighter',
    forms: [J],
    heap: pose(v3(4.0, 1.5, -6.0), eul(10, 40, 25), v3(2.6, 2.6, 2.6)),
    rack: pose(v3(HERO_JET.x, HERO_JET.y, HERO_JET.z), eul(0, 0, 0), v3(3, 3, 3)),
    order: 2,
    scale: 3
  }
]

type Part = { def: PartDef; e: Entity; cur: Pose; world: Pose; snap: Pose }

const parts = new Map<PartKey, Part>()
let root: Entity
let headLights: Entity[] = []
let coreLight: Entity
let smoke: Entity
let thrust: Entity
let rings: Entity[] = []
let woundSparks: Entity
const shields: Entity[] = []
let shieldUp = false
let woundFire: Entity
let woundLevel = -1
// the wreck burns all over (fires on the fallen parts), and the core blows apart as it hits the floor
const wreckFires: Entity[] = []
let wreckBurning = false
let coreBoomed = false
// parts that have locked into place during the current transformation (for their clank)
const locked = new Set<PartKey>()
// lightning (see bossSystem): the roaming core's strikes, the arcs pulling its parts, the sky bolts
const CYAN_BOLT = Color3.create(0.55, 0.9, 1)
const partBoltAt = new Map<PartKey, number>()
// the assembly's electric sounds, as the lightning attack's (attacks.ts): a buzz as the core starts
// pulling, a zap as each part is torn off its rack, and a crackle while parts are on the move
const zapped = new Set<PartKey>()
let buzzedKey = ''
let crackleAt = 0
let nextStrike = 0
let skyBoltUntil = 0
let nextSkyBolt = 0
let skyColor = CYAN_BOLT
let lastSkyPhase = RaidPhase.Lobby

/** The roaming AI core strikes the hall: the floor around it, the ceiling, or a wall. */
function strike(core: Vector3) {
  const r = Math.random()
  let to: Vector3
  if (r < 0.45) {
    const p = clampToHall(core.x + (Math.random() - 0.5) * 24, core.z + (Math.random() - 0.5) * 24, 1)
    to = v3(p.x, 0.06, p.z)
  } else if (r < 0.7) {
    to = v3(core.x + (Math.random() - 0.5) * 16, HALL.height - 0.5, core.z + (Math.random() - 0.5) * 16)
  } else {
    const w = rayToHallEdge(core.x, core.z, Math.random() * 360, 0.3)
    to = v3(w.x, 2 + Math.random() * 16, w.z)
  }
  bolt(core, to, CYAN_BOLT, 0.09, 160)
  if (Math.random() < 0.5) bolt(core, to, CYAN_BOLT, 0.05, 110)
  sparks(to, 6)
  if (Math.random() < 0.5) sfx('zap', to, 0.45, 0.8 + Math.random() * 0.4)
}
let angryEyes = false

// ---------------------------------------------------------------- creation
export function createBoss() {
  root = engine.addEntity()
  Transform.create(root, { parent: islandRoot(), position: v3(70, 0, 64) })

  for (const def of DEFS) {
    const e = engine.addEntity()
    const local = inverseCompose(pose(v3(70, 0, 64)), def.rack)
    Transform.create(e, { parent: root, position: local.p, rotation: local.r, scale: local.s })
    if (def.key === 'core') {
      MeshRenderer.setSphere(e)
      Material.setPbrMaterial(e, {
        albedoColor: Color4.create(0.05, 0.2, 0.3, 1),
        emissiveColor: Color3.create(0.3, 0.9, 1),
        emissiveIntensity: 6,
        castShadows: false
      })
      for (let i = 0; i < 2; i++) {
        const r = engine.addEntity()
        // small enough to spin inside the belly without touching its frame
        Transform.create(r, { parent: e, scale: v3(0.58 + i * 0.12, 0.58 + i * 0.12, 0.58 + i * 0.12) })
        GltfContainer.create(r, { src: MODEL('ax_core_ring'), visibleMeshesCollisionMask: 0, invisibleMeshesCollisionMask: 0 })
        rings.push(r)
      }
    } else {
      GltfContainer.create(e, {
        src: MODEL(def.model),
        visibleMeshesCollisionMask: ColliderLayer.CL_NONE,
        invisibleMeshesCollisionMask: ColliderLayer.CL_NONE
      })
    }
    VisibilityComponent.create(e, { visible: true })
    const world = def.rack
    parts.set(def.key, { def, e, cur: local, world, snap: world })
  }

  const head = parts.get('head')!.e
  for (const sx of [1, -1]) {
    const l = engine.addEntity()
    Transform.create(l, { parent: head, position: v3(sx * 0.7, 1.0, 2.3), rotation: eul(16, sx * -6, 0) })
    LightSource.create(l, {
      type: LightSource.Type.Spot({ innerAngle: 20, outerAngle: 40 }),
      color: Color3.create(0.55, 0.9, 1),
      intensity: 90000,
      range: 45,
      shadow: false,
      active: false
    })
    headLights.push(l)
  }
  coreLight = engine.addEntity()
  Transform.create(coreLight, { parent: parts.get('core')!.e, position: v3(0, 0, 1.2) })
  LightSource.create(coreLight, { type: LightSource.Type.Point({}), color: Color3.create(0.3, 0.85, 1), intensity: 40000, range: 16, active: true })

  // force fields over both belly openings, in front of and behind the AI core: up unless a power
  // cell's EMP has dropped them (bossSystem). Each is a thin panel filling the whole opening between
  // the belly pillars, sill and lintel (ax_torso), where the bar cage used to hang, just outside the
  // cyan ring. shield.png is solid underneath (the old electric texture was 86% see-through, so the
  // fields barely showed); alpha 0.9 x the texture's 0.74-1.0 comes to about 75%.
  for (const z of [1.36, -1.58]) {
    const f = engine.addEntity()
    Transform.create(f, { parent: parts.get('torso')!.e, position: v3(0, 1.18, z), scale: v3(2.36, 1.5, 0.03) })
    MeshRenderer.setBox(f)
    Material.setPbrMaterial(f, {
      texture: Material.Texture.Common({ src: IMG('shield') }),
      emissiveTexture: Material.Texture.Common({ src: IMG('shield') }),
      albedoColor: Color4.create(0.35, 0.75, 1, 0.9),
      emissiveColor: Color3.create(0.25, 0.7, 1),
      emissiveIntensity: 2.4,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
      castShadows: false
    })
    Tween.setTextureMoveContinuous(f, Vector2.create(0, 1), 0.12)
    VisibilityComponent.create(f, { visible: false })
    shields.push(f)
  }

  smoke = engine.addEntity()
  Transform.create(smoke, { parent: parts.get('torso')!.e, position: v3(0, 6.6, -1.45) })
  ParticleSystem.create(smoke, {
    active: false,
    rate: 8,
    maxParticles: 40,
    lifetime: 2.6,
    gravity: -0.12,
    initialSize: { start: 0.6, end: 1.0 },
    sizeOverTime: { start: 1, end: 3 },
    initialVelocitySpeed: { start: 1.5, end: 3 },
    initialColor: { start: Color4.create(0.3, 0.32, 0.35, 0.6), end: Color4.create(0.4, 0.42, 0.45, 0.5) },
    colorOverTime: { start: Color4.create(0.4, 0.42, 0.45, 0.6), end: Color4.create(0.5, 0.52, 0.55, 0) },
    texture: { src: IMG('p_smoke') },
    blendMode: PBParticleSystem_BlendMode.PSB_ALPHA,
    billboard: true,
    shape: ParticleSystem.Shape.Box({ size: v3(2.2, 0.2, 0.3) }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
  })

  // battle damage: sparks spitting from both shoulders, then fire on its back (see bossSystem)
  woundSparks = engine.addEntity()
  Transform.create(woundSparks, { parent: parts.get('torso')!.e, position: v3(0, 4.4, 0.2) })
  ParticleSystem.create(woundSparks, {
    active: false,
    rate: 0,
    maxParticles: 60,
    lifetime: 0.7,
    gravity: 1.2,
    initialSize: { start: 0.08, end: 0.18 },
    sizeOverTime: { start: 1, end: 0.3 },
    initialVelocitySpeed: { start: 3, end: 7 },
    initialColor: { start: Color4.create(1, 0.85, 0.4, 1), end: Color4.create(1, 0.55, 0.15, 1) },
    colorOverTime: { start: Color4.create(1, 0.8, 0.35, 1), end: Color4.create(1, 0.3, 0.05, 0) },
    texture: { src: IMG('p_spark') },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    shape: ParticleSystem.Shape.Box({ size: v3(5.4, 0.6, 1.2) }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
  })
  woundFire = engine.addEntity()
  Transform.create(woundFire, { parent: parts.get('torso')!.e, position: v3(0.9, 5.6, -1.2) })
  ParticleSystem.create(woundFire, {
    active: false,
    rate: 0,
    maxParticles: 70,
    lifetime: 0.9,
    gravity: -0.9,
    initialSize: { start: 0.5, end: 0.9 },
    sizeOverTime: { start: 1, end: 0.15 },
    initialVelocitySpeed: { start: 0.8, end: 2 },
    initialColor: { start: Color4.create(1, 0.75, 0.3, 1), end: Color4.create(1, 0.4, 0.1, 1) },
    colorOverTime: { start: Color4.create(1, 0.6, 0.2, 1), end: Color4.create(0.6, 0.1, 0.02, 0) },
    texture: { src: IMG('p_flame') },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    billboard: true,
    shape: ParticleSystem.Shape.Box({ size: v3(1.6, 0.4, 0.8) }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
  })

  // the wreck's fires: on the fallen legs, arms, head, wheels and jet, plus a second one on the chest
  const fireAt: [PartKey, Vector3, number][] = [
    ['torso', v3(-1.0, 2.4, 0.4), 1.4],
    ['legL', v3(0, -1.8, 0), 1.1],
    ['legR', v3(0, -2.6, 0.2), 1.0],
    ['head', v3(0, 0.6, 0), 1.0],
    ['craneU', v3(0, -1.8, 0), 0.9],
    ['magU', v3(0, -2.0, 0), 0.9],
    ['wheelL', v3(0, 0.4, 0), 0.9],
    ['jet', v3(0, 0.2, -0.4), 0.55]
  ]
  for (const [key, at, size] of fireAt) {
    const part = parts.get(key)
    if (!part) continue
    const f = engine.addEntity()
    Transform.create(f, { parent: part.e, position: at })
    ParticleSystem.create(f, {
      active: false,
      rate: 22 * size,
      maxParticles: Math.round(60 * size),
      lifetime: 1.1,
      gravity: -1.1,
      initialSize: { start: 0.7 * size, end: 1.3 * size },
      sizeOverTime: { start: 1, end: 0.15 },
      initialVelocitySpeed: { start: 0.8, end: 2.2 },
      initialColor: { start: Color4.create(1, 0.75, 0.3, 1), end: Color4.create(1, 0.4, 0.1, 1) },
      colorOverTime: { start: Color4.create(1, 0.6, 0.2, 1), end: Color4.create(0.5, 0.08, 0.02, 0) },
      texture: { src: IMG('p_flame') },
      blendMode: PBParticleSystem_BlendMode.PSB_ADD,
      billboard: true,
      shape: ParticleSystem.Shape.Sphere({ radius: 0.9 * size }),
      simulationSpace: PBParticleSystem_SimulationSpace.PSS_WORLD
    })
    wreckFires.push(f)
  }

  // jet thrusters (only while flying)
  thrust = engine.addEntity()
  Transform.create(thrust, { parent: parts.get('jet')!.e, position: v3(0, 0, -1.9), rotation: eul(0, 180, 0) })
  ParticleSystem.create(thrust, {
    active: false,
    rate: 60,
    maxParticles: 90,
    lifetime: 0.45,
    gravity: 0,
    initialSize: { start: 0.35, end: 0.55 },
    sizeOverTime: { start: 1, end: 0.2 },
    initialVelocitySpeed: { start: 6, end: 9 },
    initialColor: { start: Color4.create(1, 0.8, 0.35, 1), end: Color4.create(0.5, 0.8, 1, 1) },
    colorOverTime: { start: Color4.create(1, 0.6, 0.2, 1), end: Color4.create(0.3, 0.5, 1, 0) },
    texture: { src: IMG('p_flame') },
    blendMode: PBParticleSystem_BlendMode.PSB_ADD,
    shape: ParticleSystem.Shape.Cone({ angle: 8, radius: 0.12 }),
    simulationSpace: PBParticleSystem_SimulationSpace.PSS_LOCAL
  })
}

// ---------------------------------------------------------------- animation
const A = {
  walkPhase: 0,
  wheelSpin: 0,
  bob: 0,
  lean: 0,
  roll: 0,
  hipLift: 0,
  craneP: -12,
  craneR: 8,
  craneE: -8,
  craneS: 1,
  magP: -10,
  magR: -8,
  magE: -8,
  magS: 1,
  headP: -4,
  headY: 0,
  jaw: 4,
  legL: 0,
  legR: 0,
  // each foot's place (from its rest spot under the hip, +Z forward / up) and tilt: walked (animTargets)
  fLz: 0,
  fLy: 0,
  fLp: 0,
  fRz: 0,
  fRy: 0,
  fRp: 0,
  grill: 0,
  signFlip: 0,
  coreGlow: 6,
  magnetGlow: 0.6,
  shake: 0
}

function approach(cur: number, target: number, rate: number, dt: number) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt))
}

let lastFormKey = ''
let lastForm: BossForm = BossForm.Dormant
let prevForm: BossForm = BossForm.Dormant
let transitioning = false
let snapPending = false
let signOff = false
let lastMagGlow = -1
let lookYaw = 0
let lastPos = { x: 0, y: 0, z: 0 }

// grabber arm size: at full size its claw (8.8 m from the shoulder) went through the floor
const CRANE = 0.82
// the walker's hip is set so that, standing, its soles rest on the floor (ANKLE_Y) with the legs in
// their modelled pose
const HIP: Record<number, number> = { 0: 4.25, 1: 4.1, 2: 2.6, 3: 0, 4: 4.25 }

// The tractor-beam brace: the boss leans in (the walker also drops into a wide stance), its tractor
// arm hangs straight down, telescoped so the elbow sits EMIT_Y above the floor, and the forearm points
// dead ahead. The beam leaves the emitter dish level, at floor height, straight along its facing.
const EMIT_Y = 1.75
const UPPER_ARM = 3.9
const FACE = 2.9 // magnetFaceWorld
const BRACE: Record<number, { lean: number; drop: number; splay: number }> = {
  [BossForm.Walker]: { lean: 28, drop: -0.7, splay: 30 },
  [BossForm.Roller]: { lean: 12, drop: 0, splay: 0 }
}
function braceOf(form: BossForm) {
  return BRACE[form] ?? BRACE[BossForm.Walker]
}

/** How far the tractor arm telescopes in the brace (1 = its own length). */
function braceStretch(form: BossForm) {
  const br = braceOf(form)
  const shoulder = (HIP[form] ?? 4.25) + br.drop + 4.0 * Math.cos((br.lean * Math.PI) / 180)
  return clamp((shoulder - EMIT_Y) / UPPER_ARM, 1, 1.7)
}

/** The centre of the emitter's face during the tractor beam, in the boss's own frame (+Z forward). */
export function beamEmitterLocal(form: BossForm): Vector3 {
  const lean = (braceOf(form).lean * Math.PI) / 180
  return v3(BEAM_SIDE, EMIT_Y, 4.0 * Math.sin(lean) + FACE)
}

export function bossForm(): BossForm {
  return (boss()?.form ?? BossForm.Dormant) as BossForm
}

export function bossRootPose(): Pose {
  const t = Transform.getOrNull(root)
  if (!t) return pose(v3(70, 0, 64))
  return pose(t.position, t.rotation, t.scale)
}

export function partWorld(k: PartKey): Pose {
  return parts.get(k)!.world
}

export function partPoint(k: PartKey, local: Vector3): Vector3 {
  return compose(parts.get(k)!.world, pose(local)).p
}

export function magnetFaceWorld() {
  return partPoint('magL', v3(0, -2.9, 0))
}

export function clawWorld() {
  return partPoint('craneL', v3(0, -4.8, 0))
}

export function coreWorld() {
  return parts.get('core')!.world.p
}

export function exhaustWorld() {
  return partPoint('torso', v3(0, 6.4, -1.45))
}

export function headWorld() {
  return partPoint('head', v3(0, 1.0, 2.2))
}

export function shoulderWorld(side: number) {
  return partPoint('torso', v3(side * 2.95, 5.2, 0))
}

/** The walker assembly steps for the intro camera: when each step's parts leave their racks (ms after
 *  the form change), how long they fly, and where their racks are (island coordinates). */
export function assemblySteps(): { start: number; dur: number; racks: Vector3[] }[] {
  return ASSEMBLY.map((start, i) => ({
    start,
    dur: ASSEMBLY_DUR,
    racks: DEFS.filter((d) => d.step === i && d.key !== 'core').map((d) => d.rack.p)
  }))
}

export function bossAssembled() {
  const f = bossForm()
  return f === BossForm.Walker || f === BossForm.Roller || f === BossForm.Jet
}

export function bossVolumes(): { c: Vector3; r: number; part: HitPart }[] {
  if (!bossAssembled()) return []
  const out = [
    { c: partPoint('torso', v3(0, 2.8, 0)), r: 3.2, part: HitPart.Body },
    { c: partPoint('head', v3(0, 0.8, 0.9)), r: 1.7, part: HitPart.Head },
    { c: coreWorld(), r: 0.95, part: HitPart.Core }
  ]
  const f = bossForm()
  if (f === BossForm.Roller) out.push({ c: partPoint('axle', v3(0, -1.0, 0)), r: 3.0, part: HitPart.Body })
  if (f === BossForm.Jet) out.push({ c: partPoint('jet', v3(0, 0, 0)), r: 3.6, part: HitPart.Body })
  if (f === BossForm.Walker) {
    out.push({ c: partPoint('legL', v3(0, -1.6, 0.3)), r: 1.4, part: HitPart.Body })
    out.push({ c: partPoint('legR', v3(0, -1.6, 0.3)), r: 1.4, part: HitPart.Body })
    out.push({ c: partPoint('shinL', v3(0, -0.9, -0.3)), r: 1.1, part: HitPart.Body })
    out.push({ c: partPoint('shinR', v3(0, -0.9, -0.3)), r: 1.1, part: HitPart.Body })
  }
  return out
}

export function coreIsExposed() {
  const b = boss()
  if (!b) return false
  return b.form === BossForm.Jet || serverNow() < b.grillUntil
}

function animTargets(nowS: number, dt: number) {
  const b = boss()!
  const t = serverNow()
  const ta = t - b.actionStart
  const act = b.action as BossAction
  const motion = bossPosAt(b, t)
  const form = b.form as BossForm
  const T: Partial<typeof A> = {
    bob: Math.sin(nowS * 1.6) * 0.06,
    lean: 0,
    roll: 0,
    hipLift: 0,
    craneP: -14 + Math.sin(nowS * 1.3) * 4,
    craneR: 9,
    craneE: -10,
    craneS: 1,
    magP: -12 + Math.sin(nowS * 1.1 + 1) * 4,
    magR: -9,
    magE: -10,
    magS: 1,
    headP: -4,
    headY: lookYaw,
    jaw: 3,
    legL: 0,
    legR: 0,
    grill: t < b.grillUntil ? 105 : 0,
    coreGlow: t < b.grillUntil ? 11 : 6,
    magnetGlow: 0.6,
    shake: 0
  }
  const pp = playerPos()
  const yawToMe = (Math.atan2(pp.x - motion.x, pp.z - motion.z) * 180) / Math.PI
  lookYaw = clamp(angleDiff(motion.yaw, yawToMe), -45, 45)

  const ddx = motion.x - lastPos.x
  const ddz = motion.z - lastPos.z
  const speed = Math.hypot(ddx, ddz) / Math.max(0.001, dt)
  lastPos = { x: motion.x, y: motion.y, z: motion.z }
  const moving = motion.moving
  const walking = moving && form === BossForm.Walker && speed < 30
  if (walking) {
    // A heavy mech walk. Each foot plants flat on the floor and stays put there (it slides back under
    // the hip exactly as fast as the body moves on) for WALK.stance of the cycle, then lifts, swings
    // forward in an arc and stamps down again; the knees bend (legChain) as the body rides over. The
    // cycle runs with the distance walked, so the feet never skate, and backwards when it backs up. The
    // body crouches a little, dips at every footfall and rocks onto the planted leg; the arms swing.
    const ry = (motion.yaw * Math.PI) / 180
    const fwd = (ddx * Math.sin(ry) + ddz * Math.cos(ry)) / Math.max(0.001, dt)
    walkSpeed = approach(walkSpeed, speed, 8, dt)
    const dir = fwd < -0.2 ? -1 : 1
    const prev = A.walkPhase
    A.walkPhase = (((A.walkPhase + ((dt * walkSpeed) / WALK.cycle) * dir) % 1) + 1) % 1
    const sides: ['L' | 'R', number, number][] = [
      ['L', A.walkPhase, prev],
      ['R', (A.walkPhase + 0.5) % 1, (prev + 0.5) % 1]
    ]
    let dip = 0
    for (const [side, p, p0] of sides) {
      const st = legStep(p)
      if (side === 'L') {
        A.fLz = st.z
        A.fLy = st.y
        A.fLp = st.pitch
      } else {
        A.fRz = st.z
        A.fRy = st.y
        A.fRp = st.pitch
      }
      dip += st.dip
      // the foot stamps down: a thud and a puff of dust under it
      if (dir > 0 && p < p0 && parts.has(side === 'L' ? 'footL' : 'footR')) {
        const f = partPoint(side === 'L' ? 'footL' : 'footR', v3(0, -0.4, 0.3))
        sfx('step', f, 0.95, 0.85)
        dust(Vector3.create(f.x, 0.3, f.z), 0.55)
      }
    }
    const s = Math.sin(A.walkPhase * Math.PI * 2)
    T.hipLift = -WALK.crouch
    T.bob = 0.05 - 0.24 * dip
    T.lean = 4
    T.roll = s * 2.5
    T.craneP = -14 - s * 14
    T.magP = -12 + s * 14
  } else if (form === BossForm.Roller) {
    A.wheelSpin += (speed * dt * 180) / (Math.PI * 1.55)
    T.bob = Math.sin(nowS * 20) * 0.02
    T.lean = moving ? Math.min(8, speed * 0.6) : 0
  } else if (form === BossForm.Jet) {
    T.bob = Math.sin(nowS * 1.4) * 0.5
    T.lean = moving ? Math.min(22, 6 + speed * 1.2) : 4
    T.craneP = 25
    T.magP = 25
    T.craneR = 22
    T.magR = -22
  }

  const k01 = (a: number, b2: number) => clamp((ta - a) / (b2 - a), 0, 1)
  switch (act) {
    case BossAction.CraneSlam: {
      // the two-handed slam: both arms rise overhead as it rears back; then it lunges in, the arms
      // swing over the top to stop with both hands raised over the spot, forearms upright (pre), and
      // pound straight down onto the floor, claw and emitter flat (fin), held there through the impact
      const sp = SLAM_POSE[form] ?? SLAM_POSE[BossForm.Walker]
      const rise = form === BossForm.Walker ? 0.3 : 0
      const wind: SlamArms = { lean: -8, drop: rise, craneP: 160, craneE: 30, craneS: 1, magP: 160, magE: 30, magS: 1 }
      if (ta < 1100) {
        const k = ease(k01(0, 1000))
        T.craneP = wind.craneP * k
        T.magP = wind.magP * k
        T.craneE = wind.craneE * k
        T.magE = wind.magE * k
        T.craneR = 4
        T.magR = -4
        T.lean = wind.lean * k
        T.hipLift = rise * k
        T.headP = -20 * k
        T.jaw = 20 * k
      } else if (ta < SLAM.strikeMs + 600) {
        // accelerating all the way down; the last 40% of the way is the straight drop
        const s = Math.pow(k01(1100, SLAM.strikeMs - 40), 2)
        const pre = slamArms(form, sp.lean * 0.5, sp.drop * 0.5, 2.4, SLAM.reach + 0.3)
        const j = s < 0.6 ? lerpArms(wind, pre, s / 0.6) : lerpArms(pre, slamArms(form, sp.lean, sp.drop, HAND_Y, SLAM.reach), (s - 0.6) / 0.4)
        T.craneP = j.craneP
        T.craneE = j.craneE
        T.craneS = j.craneS
        T.magP = j.magP
        T.magE = j.magE
        T.magS = j.magS
        T.craneR = 4 - 4 * s
        T.magR = -4 + 4 * s
        T.lean = j.lean
        T.hipLift = j.drop
        T.headP = -20 + (12 - sp.lean + 20) * s
        T.jaw = 20 + 16 * s
        T.bob = 0
        T.roll = 0
        T.shake = ta > SLAM.strikeMs && ta < SLAM.strikeMs + 250 ? 1 : 0
      } else T.lean = 4
      break
    }
    case BossAction.Grab: {
      // the claw grab: wind up overhead, chop down onto the guard's spot (ax, az) in front, close on
      // them, hoist them high out in front, hold them up there, then smash them back down onto the same
      // spot. Positive craneP swings the arm forward; a forward lean (lean > 0) tips a hanging arm back,
      // so the arm's pitch adds the lean to come out `reach` degrees forward of straight down.
      const sh = partPoint('craneU', v3(0, 0, 0))
      const D2 = Math.hypot((grabAim?.x ?? b.ax) - sh.x, (grabAim?.z ?? b.az) - sh.z)
      const H = Math.max(2, sh.y)
      const reach = Math.atan2(D2, H) * (180 / Math.PI)
      const stretch = clamp(Math.hypot(D2, H) / 8.9, 0.8, 1.9)
      const LEAN = 12
      const down = reach + LEAN
      // held up in front: the upper arm 36 degrees above level, the forearm bent to about level
      const UP = 120
      const UP_E = 25
      if (ta < 1100) {
        T.craneP = 150 * ease(k01(0, 1000))
        T.craneE = -40 * ease(k01(0, 1000))
        T.lean = -8 * ease(k01(0, 1000))
        T.craneR = 4
      } else if (ta < GRAB.strikeMs) {
        const k = ease(k01(1100, GRAB.strikeMs - 20))
        T.craneP = 150 + (down - 150) * k
        T.craneE = -40 + 40 * k
        T.craneS = 1 + (stretch - 1) * k
        T.lean = -8 + (LEAN + 8) * k
        T.craneR = -6
      } else if (ta < GRAB.liftStart) {
        T.craneP = down
        T.craneS = stretch
        T.craneE = 0
        T.lean = LEAN
        T.craneR = -6
        T.shake = ta < GRAB.strikeMs + 150 ? 0.8 : 0
      } else if (ta < GRAB.liftEnd) {
        const k = ease(k01(GRAB.liftStart, GRAB.liftEnd))
        T.craneP = down + (UP - down) * k
        T.craneS = stretch + (1 - stretch) * k
        T.craneE = UP_E * k
        T.lean = LEAN - (LEAN + 6) * k
        T.craneR = -6
        T.jaw = 20 * k
      } else if (ta < GRAB.slamStart) {
        T.craneP = UP + Math.sin(ta / 45) * 3
        T.craneE = UP_E
        T.lean = -6
        T.craneR = -6
        T.jaw = 24
        T.headP = -14
        T.shake = 0.3
      } else if (ta < GRAB.slamAt) {
        const k = k01(GRAB.slamStart, GRAB.slamAt)
        const kk = k * k
        T.craneP = UP + (down - UP) * kk
        T.craneS = 1 + (stretch - 1) * kk
        T.craneE = UP_E - UP_E * kk
        T.lean = -6 + (LEAN + 8) * kk
        T.craneR = -6
      } else if (ta < GRAB.slamAt + 500) {
        T.craneP = down
        T.craneS = stretch
        T.craneE = 0
        T.lean = LEAN + 2
        T.craneR = -6
        T.shake = ta < GRAB.slamAt + 200 ? 1 : 0
      } else T.lean = 4
      break
    }
    case BossAction.Magnet:
    case BossAction.Feast: {
      const feast = act === BossAction.Feast
      if (feast) {
        // the tractor arm points straight at the pylon it drains
        const aim = armAim({ x: b.ax, y: 3, z: b.az }, motion, form, -4)
        T.magP = aim.pitch
        T.magE = 0
        T.magR = aim.roll
        T.lean = -4
        T.headP = -10
      } else if (ta < 4500) {
        // braced low with the emitter pointing dead ahead: the beam leaves it level with the floor
        const br = braceOf(form)
        T.lean = br.lean
        T.hipLift = br.drop
        if (br.splay) {
          T.legL = br.splay + br.lean * 0.2
          T.legR = -br.splay + br.lean * 0.2
        }
        T.magP = br.lean
        T.magE = -90
        T.magR = 0
        T.magS = braceStretch(form)
        T.craneP = -30
        T.craneR = 14
        T.headP = -br.lean + 4
        T.shake = ta > 900 ? 0.2 : 0
      } else {
        T.magP = -20
        T.magE = -6
        T.magR = -4
        T.lean = -4
        T.headP = -10
      }
      T.magnetGlow = feast ? 8 + Math.sin(nowS * 20) * 3 : ta < 900 ? 1 + ta / 120 : ta < 4400 ? 7 + Math.sin(nowS * 18) * 3 : 0.6
      T.jaw = feast ? 10 + Math.abs(Math.sin(nowS * 8)) * 30 : 18
      break
    }
    case BossAction.Volley:
    case BossAction.TireBarrage: {
      // the volley: a cell leaves the claw every 260 ms from 400 ms in (each lands 1100 ms later, see
      // attacks.ts); the arm swings in time with them and comes to rest after the last
      const lastThrow = 400 + (b.targets.length - 1) * 260
      if (act === BossAction.Volley && ta > lastThrow + 220) break
      const cyc = act === BossAction.Volley ? ((((ta - 88) % 520) + 520) % 520) / 520 : (ta % 520) / 520
      T.craneP = cyc < 0.6 ? 120 * ease(cyc / 0.6) : 120 - 190 * ease((cyc - 0.6) / 0.4)
      T.craneE = -20
      T.lean = cyc < 0.6 ? -6 : 10
      T.jaw = 12
      if (act === BossAction.TireBarrage) T.craneR = 30 + Math.sin(ta / 120) * 25
      break
    }
    case BossAction.Lightning: {
      // charges with both arms spread and raised, its core blazing brighter, then thrusts both hands
      // forward as the lightning lashes out across the cone in front of it (attacks.ts)
      const C = LIGHTNING.chargeMs
      if (ta < C) {
        const k = ease(k01(0, C - 100))
        T.lean = -8 * k
        T.craneP = 55 * k
        T.magP = 55 * k
        T.craneR = 9 + 36 * k
        T.magR = -9 - 36 * k
        T.craneE = -10 - 25 * k
        T.magE = -10 - 25 * k
        T.headP = -4 - 16 * k
        T.jaw = 3 + 27 * k
        T.coreGlow = 6 + 10 * k + (Math.random() < 0.5 ? 2 * k : 0)
        T.shake = 0.3 * k
      } else if (ta < C + LIGHTNING.fireMs + 150) {
        T.lean = 12
        T.craneP = 82
        T.magP = 82
        T.craneR = 16
        T.magR = -16
        T.craneE = -8
        T.magE = -8
        T.headP = 4
        T.jaw = 44
        T.coreGlow = 17 + (Math.random() < 0.5 ? 4 : 0)
        T.shake = 0.7
      } else T.lean = 4
      break
    }
    case BossAction.SummonRats:
    case BossAction.SummonDrones:
    case BossAction.Stomp: {
      // rears up on its legs with both arms raised, then slams down; a smaller slam for each further ring
      const rings = Math.max(1, b.aparam)
      if (ta < STOMP.windup) {
        const k = ease(ta / STOMP.windup)
        T.hipLift = 1.1 * k
        T.lean = -9 * k
        T.craneP = 70 * k
        T.magP = 70 * k
        T.headP = -22
        T.jaw = 34
        T.shake = 0.3
      } else if (ta < STOMP.windup + (rings - 1) * STOMP.gap + 450) {
        const s = ((ta - STOMP.windup) % STOMP.gap) / STOMP.gap
        T.hipLift = s < 0.18 ? -0.5 : 0.7 * Math.sin(((s - 0.18) / 0.82) * Math.PI)
        T.lean = s < 0.18 ? 8 : -4
        T.craneP = s < 0.18 ? -10 : 40
        T.magP = s < 0.18 ? -10 : 40
        T.shake = s < 0.3 ? 1 : 0.2
        T.jaw = 26
      } else T.lean = 2
      break
    }
    case BossAction.Roar: {
      T.headP = -28
      T.jaw = 46
      T.craneR = 62
      T.magR = -62
      T.craneP = -40
      T.magP = -40
      T.lean = -10
      T.shake = 0.7
      break
    }
    case BossAction.Transform:
    case BossAction.Assemble: {
      T.headP = -20
      T.jaw = 30 + Math.sin(nowS * 6) * 10
      T.craneR = 40
      T.magR = -40
      T.shake = 0.5
      T.coreGlow = 12
      break
    }
    case BossAction.Charge: {
      // aparam: ms it revs before it drives (0 = drives at once)
      const windup = b.aparam
      if (ta < windup) {
        T.lean = -9
        T.shake = 0.7
        T.jaw = 20
        T.craneP = 60
        T.magP = 60
      } else {
        T.lean = 12
        T.jaw = 38
        T.craneP = 40
        T.magP = 40
        T.headP = 6
      }
      break
    }
    case BossAction.OilSpray:
      T.lean = -12
      T.headP = -25
      T.jaw = 30
      T.shake = 0.5
      break
    case BossAction.Missiles:
      T.craneP = 70
      T.magP = 70
      T.craneR = 35
      T.magR = -35
      T.headP = -6
      T.jaw = 20
      T.shake = 0.3
      break
    case BossAction.Laser:
      T.jaw = 44
      T.headP = 10
      T.coreGlow = 14
      break
    case BossAction.Bombard:
      T.lean = 28
      T.craneP = 90
      T.magP = 90
      T.headP = 20
      break
    case BossAction.Absorb:
      T.craneP = 160
      T.magP = 160
      T.craneR = 30
      T.magR = -30
      T.headP = -30
      T.jaw = 40
      T.shake = 0.6
      break
    case BossAction.Takeoff:
      T.lean = -6
      T.craneR = 40
      T.magR = -40
      T.shake = 0.5
      break
    case BossAction.Stunned:
      T.lean = 14
      T.headP = 26
      T.jaw = 26
      T.craneP = 0
      T.craneR = 4
      T.magP = 0
      T.magR = -4
      T.craneE = 0
      T.magE = 0
      T.shake = 0.25
      break
    case BossAction.Dying:
      T.coreGlow = 0.5
      break
  }
  if (form === BossForm.Jet) T.grill = 0
  if (form === BossForm.Dormant) T.coreGlow = 7 + Math.sin(nowS * 2.4) * 2
  if (form === BossForm.Wrecked) T.coreGlow = 0.3
  T.signFlip = form === BossForm.Wrecked ? 180 : 0

  // standing: the feet settle back under the hips (to wherever a stance puts them, legL / legR)
  if (!walking) {
    T.fLz = 0
    T.fLy = 0
    T.fLp = 0
    T.fRz = 0
    T.fRy = 0
    T.fRp = 0
  }
  // the slam's strike follows its targets almost at once, so the hands land on the floor on the beat
  const strike = act === BossAction.CraneSlam && ta > 1080 && ta < SLAM.strikeMs + 400
  const fast = strike ? 60 : act === BossAction.CraneSlam || act === BossAction.Lightning || act === BossAction.Grab ? 22 : 7
  for (const k of Object.keys(T) as (keyof typeof A)[]) {
    if (k === 'walkPhase' || k === 'wheelSpin') continue
    const rate = k === 'signFlip' ? 3 : fast
    A[k] = approach(A[k], T[k] as number, rate, dt)
  }
}

/** Pitch and roll (magP, magR) that swing the tractor arm, hanging from its shoulder, onto point `p`
 *  (island coordinates), for a body leaned `lean` degrees. Positive pitch swings the arm forward. */
function armAim(p: { x: number; y: number; z: number }, motion: { x: number; y: number; z: number; yaw: number }, form: BossForm, lean: number) {
  const deg = Math.PI / 180
  const yaw = motion.yaw * deg
  const wx = p.x - motion.x
  const wz = p.z - motion.z
  // into the boss's own frame (+Z forward), relative to the left shoulder
  const dx = wx * Math.cos(yaw) - wz * Math.sin(yaw) + 3.35
  const dy = p.y - motion.y - (HIP[form] + 4.0)
  const dz = wx * Math.sin(yaw) + wz * Math.cos(yaw)
  const len = Math.hypot(dx, dy, dz) || 1
  return {
    pitch: lean - Math.atan2(-dz, -dy) / deg,
    roll: Math.asin(clamp(dx / len, -1, 1)) / deg
  }
}

// The two-handed slam's strike (animTargets): how far the body leans in and drops, per form, and how
// far below each elbow its hand reaches - the claw's tips (ax_claw, scaled by CRANE and craneS) and the
// emitter's face (ax_emitter). HAND_Y: how high over the floor the hands stop.
const SLAM_POSE: Record<number, { lean: number; drop: number }> = {
  [BossForm.Walker]: { lean: 28, drop: -0.9 },
  [BossForm.Roller]: { lean: 18, drop: 0 }
}
const CLAW_TIP = 5.2
const EMITTER_TIP = 2.82
const HAND_Y = 0.04

type SlamArms = { lean: number; drop: number; craneP: number; craneE: number; craneS: number; magP: number; magE: number; magS: number }

/** A slam pose: each arm's pitch, elbow and stretch that put the claw's tips and the emitter's face
 *  `handY` m over the floor `reach` m in front of the boss's centre, forearms upright (so the emitter
 *  lands flat), with the body leaned `lean` degrees and dropped `drop` m. Each arm swings in its own
 *  shoulder's plane (no roll). A hanging arm pitched P with the body leaned L points (P - L) forward
 *  of straight down; the elbow then bends back by the same angle to stand the forearm upright, so
 *  blending two such poses (lerpArms) keeps the forearms upright all the way between them. */
function slamArms(form: BossForm, lean: number, drop: number, handY: number, reach: number): SlamArms {
  const deg = Math.PI / 180
  const sy = (HIP[form] ?? 4.25) + drop + 4.0 * Math.cos(lean * deg)
  const h = Math.max(0.5, reach - 4.0 * Math.sin(lean * deg))
  const v = sy - handY
  // the grabber arm stretches as a whole (craneS scales both the upper arm u and the claw c):
  // (u S)^2 = h^2 + (v - c S)^2, the shorter root
  const u = 4.0 * CRANE
  const c = CLAW_TIP * CRANE
  const disc = 4 * v * v * c * c - 4 * (c * c - u * u) * (h * h + v * v)
  const S = clamp(disc >= 0 ? (2 * v * c - Math.sqrt(disc)) / (2 * (c * c - u * u)) : v / (u + c), 0.8, 1.7)
  const ac = Math.atan2(h, v - c * S) / deg
  // the tractor arm telescopes its upper arm only (magS); the emitter keeps its size
  const mS = clamp(Math.hypot(h, v - EMITTER_TIP) / UPPER_ARM, 0.8, 1.7)
  const am = Math.atan2(h, v - EMITTER_TIP) / deg
  return { lean, drop, craneP: ac + lean, craneE: ac, craneS: S, magP: am + lean, magE: am, magS: mS }
}

function lerpArms(a: SlamArms, b: SlamArms, k: number): SlamArms {
  const m = (x: number, y: number) => x + (y - x) * k
  return {
    lean: m(a.lean, b.lean),
    drop: m(a.drop, b.drop),
    craneP: m(a.craneP, b.craneP),
    craneE: m(a.craneE, b.craneE),
    craneS: m(a.craneS, b.craneS),
    magP: m(a.magP, b.magP),
    magE: m(a.magE, b.magE),
    magS: m(a.magS, b.magS)
  }
}

// The walk (animTargets): per leg, a cycle in which the foot is planted for `stance` of it (sliding back
// `stride` m under the hip as the body moves on) and swings forward, `lift` m up at most, for the rest;
// a cycle is `cycle` m walked. The body walks `crouch` m lower. ANKLE_Y: the ankle's height with the sole
// on the floor.
const WALK = { stride: 3.0, stance: 0.6, lift: 0.75, crouch: 0.4, cycle: 3.0 / 0.6 }
const ANKLE_Y = 0.5
let walkSpeed = 0

/** Where one foot is at walk phase p (0..1, planting at 0): its place along the stride (z, from the
 *  rest spot), its lift (y), its tilt (pitch, toes down > 0), and how much the body dips under it. */
function legStep(p: number) {
  const S = WALK.stride
  if (p < WALK.stance) {
    const u = p / WALK.stance
    // just planted: the body sinks onto it, then rises
    const dip = p < 0.18 ? Math.sin((Math.PI * p) / 0.18) : 0
    return { z: S / 2 - S * u, y: 0, pitch: 0, dip }
  }
  const u = (p - WALK.stance) / (1 - WALK.stance)
  const e = u * u * (3 - 2 * u)
  // toes down as it pushes off, toes up just before it stamps down flat
  return { z: -S / 2 + S * e, y: WALK.lift * Math.sin(Math.PI * u), pitch: 12 * Math.sin(2 * Math.PI * u), dip: 0 }
}

// the leg's bones (KNEE_REST / ANKLE_REST): lengths, and their angles at rest (0 straight down,
// positive leaning back: the way eul() pitches a hanging part)
const THIGH = Math.hypot(KNEE_REST.y, KNEE_REST.z)
const SHIN = Math.hypot(ANKLE_REST.y - KNEE_REST.y, ANKLE_REST.z - KNEE_REST.z)
const THIGH0 = Math.atan2(-KNEE_REST.z, -KNEE_REST.y)
const SHIN0 = Math.atan2(-(ANKLE_REST.z - KNEE_REST.z), -(ANKLE_REST.y - KNEE_REST.y))

/** A leg's thigh, shin and foot poses (the boss's own frame) by two-bone IK: the hip at hipY over the
 *  hip joint, the ankle where the walk (fLz/fLy, or a stance's legL/legR swing) puts the foot, the knee
 *  bent forward between them, and the foot level (or tilted by fLp) whatever the leg does. Out of reach
 *  (rearing up), the foot comes off the floor toward the hip. */
function legChain(left: boolean, hipY: number) {
  const x = left ? -1.5 : 1.5
  const hy = hipY + 0.15
  const swing = ((left ? A.legL : A.legR) * Math.PI) / 180
  const az = ANKLE_REST.z + (left ? A.fLz : A.fRz) - Math.sin(swing) * Math.abs(ANKLE_REST.y)
  const ay = ANKLE_Y + (left ? A.fLy : A.fRy)
  let dy = ay - hy
  let dz = az
  let d = Math.hypot(dy, dz)
  const maxD = THIGH + SHIN - 0.02
  const minD = Math.abs(THIGH - SHIN) + 0.1
  if (d > maxD || d < minD) {
    const k = (d > maxD ? maxD : minD) / Math.max(0.001, d)
    dy *= k
    dz *= k
    d = d > maxD ? maxD : minD
  }
  const toAnkle = Math.atan2(-dz, -dy)
  const bend = Math.acos(clamp((THIGH * THIGH + d * d - SHIN * SHIN) / (2 * THIGH * d), -1, 1))
  const th = toAnkle - bend
  const ky = hy - Math.cos(th) * THIGH
  const kz = -Math.sin(th) * THIGH
  const ankle = v3(x, hy + dy, dz)
  const sh = Math.atan2(-(ankle.z - kz), -(ankle.y - ky))
  const deg = 180 / Math.PI
  return {
    thigh: pose(v3(x, hy, 0), eul((th - THIGH0) * deg, 0, 0)),
    shin: pose(v3(x, ky, kz), eul((sh - SHIN0) * deg, 0, 0)),
    foot: pose(ankle, eul(left ? A.fLp : A.fRp, 0, 0))
  }
}

function rigPose(k: PartKey, form: BossForm, nowS: number): Pose {
  const hip = HIP[form] + A.hipLift
  const shakeX = A.shake ? Math.sin(nowS * 47) * 0.06 * A.shake : 0
  const body = pose(v3(shakeX, hip + A.bob, 0), eul(A.lean, 0, A.roll))
  switch (k) {
    case 'torso':
      return body
    case 'core': {
      // floats in the middle of the hollow belly (ax_torso), seen through its open front and back
      const p = compose(body, pose(v3(0, 1.15, 0)))
      return pose(p.p, p.r, v3(1.0, 1.0, 1.0))
    }
    case 'legL':
    case 'shinL':
    case 'footL':
    case 'legR':
    case 'shinR':
    case 'footR': {
      const left = k === 'legL' || k === 'shinL' || k === 'footL'
      const c = legChain(left, hip + A.bob)
      return k === 'legL' || k === 'legR' ? c.thigh : k === 'shinL' || k === 'shinR' ? c.shin : c.foot
    }
    case 'head':
      return compose(body, pose(v3(0, 5.55, -0.85), eul(A.headP, A.headY, 0)))
    case 'jaw':
      return compose(body, pose(v3(0, 5.55, -0.85), Quaternion.multiply(eul(A.headP, A.headY, 0), eul(A.jaw, 0, 0))))
    // the grabber arm is scaled to 82% (CRANE) so its claw hangs clear of the floor
    case 'craneU':
      return compose(body, pose(v3(3.35, 4.0, 0), eul(-A.craneP, 0, A.craneR), v3(CRANE, CRANE * A.craneS, CRANE)))
    case 'craneL': {
      const u = compose(body, pose(v3(3.35, 4.0, 0), eul(-A.craneP, 0, A.craneR), v3(CRANE, CRANE * A.craneS, CRANE)))
      return compose(u, pose(v3(0, -4.0, 0), eul(A.craneE, 0, 0)))
    }
    // the tractor arm telescopes (magS) for the tractor-beam brace; the forearm rides on its end
    case 'magU':
      return compose(body, pose(v3(-3.35, 4.0, 0), eul(-A.magP, 0, A.magR), v3(1, A.magS, 1)))
    case 'magL': {
      const u = compose(body, pose(v3(-3.35, 4.0, 0), eul(-A.magP, 0, A.magR)))
      return compose(u, pose(v3(0, -UPPER_ARM * A.magS, 0), eul(A.magE, 0, 0)))
    }
    case 'sign':
      return compose(body, pose(v3(0, 3.4, 2.05), eul(0, A.signFlip, 0)))
    case 'axle':
      return pose(v3(0, HIP[BossForm.Roller] + A.bob * 0.3, 0), eul(A.lean * 0.2, 0, 0))
    case 'wheelL':
    case 'wheelR': {
      const ax = pose(v3(0, HIP[BossForm.Roller] + A.bob * 0.3, 0), eul(A.lean * 0.2, 0, 0))
      return compose(ax, pose(v3(k === 'wheelL' ? -2.45 : 2.45, -1.1, 0), eul(A.wheelSpin % 360, 0, 0)))
    }
    case 'jet':
      return compose(body, pose(v3(0, 4.0, -2.4), eul(-70, 0, 0), v3(2.4, 2.4, 2.4)))
  }
  return body
}

function dormantCore(nowS: number): Pose {
  return pose(v3(0, 5.5 + Math.sin(nowS * 1.7) * 0.5, 0), eul(0, nowS * 40, 0), v3(1.4, 1.4, 1.4))
}

function transitionTiming(def: PartDef, form: BossForm, assembling: boolean) {
  const i = def.order
  if (form === BossForm.Walker && assembling) return { delay: ASSEMBLY[def.step ?? 0], dur: ASSEMBLY_DUR, arc: 7 }
  if (form === BossForm.Wrecked) return { delay: i * 90, dur: 1100, arc: 2.2 }
  if (form === BossForm.Dormant) return { delay: 400 + i * 220, dur: 2600, arc: 6 }
  return { delay: i * 160, dur: 1700, arc: 4.5 }
}

let lastLightsOn = false
// while the tractor beam fires, or the claw grab winds up, each client turns the boss itself, smoothly
// every frame, after its guard (attacks.ts): its facing then, in place of the synced one
let yawOverride: number | null = null
export function overrideBossYaw(yaw: number | null) {
  yawOverride = yaw
}
// the claw grab's strike spot as this client has it (attacks.ts): it follows the guard while the arm
// winds up, in place of the synced (ax, az) where they stood when the grab began
let grabAim: { x: number; z: number } | null = null
export function setGrabAim(at: { x: number; z: number } | null) {
  grabAim = at
}
let lastCoreGlow = -1
let flickerAt = 0
let thrustOn = false

export function bossSystem(dt: number) {
  const b = boss()
  if (!b) return
  const nowMs = serverNow()
  const nowS = Date.now() / 1000
  const form = b.form as BossForm

  const motion = bossPosAt(b, nowMs)
  animTargets(nowS, dt)
  const rt = Transform.getMutable(root)
  rt.position = v3(motion.x, motion.y, motion.z)
  // (only ever during the beam or the grab: dropped the moment any other action is on)
  if (b.action !== BossAction.Magnet && b.action !== BossAction.Grab) yawOverride = null
  if (b.action !== BossAction.Grab) grabAim = null
  rt.rotation = eul(0, yawOverride ?? motion.yaw, 0)
  const rootPose = pose(rt.position, rt.rotation, rt.scale)

  const key = `${form}:${b.formAt}`
  if (key !== lastFormKey) {
    const first = lastFormKey === ''
    prevForm = first ? form : lastForm
    lastFormKey = key
    transitioning = !first
    snapPending = !first
    locked.clear()
    zapped.clear()
  }
  lastForm = form
  const sinceForm = nowMs - b.formAt
  const poseForm = transitioning && sinceForm < 0 ? prevForm : form
  if (snapPending && sinceForm >= 0) {
    snapPending = false
    for (const p of parts.values()) p.snap = p.world
  }
  let anyMoving = false
  for (const p of parts.values()) {
    const target = targetPose(p.def, poseForm, nowS, rootPose)
    let local: Pose = target
    // a part on its rack before and after (the wheels while the walker assembles) stays put: no lift,
    // no arc of lightning
    const stays = onRack(p.def, prevForm) && onRack(p.def, form)
    if (transitioning && sinceForm >= 0 && !stays) {
      const tm = transitionTiming(p.def, form, b.action === BossAction.Assemble)
      const k = (sinceForm - tm.delay) / tm.dur
      if (k >= 1 && b.action === BossAction.Assemble && p.def.step !== undefined && p.def.key !== 'core' && !locked.has(p.def.key)) {
        // each part clanks as it locks into place on the body
        locked.add(p.def.key)
        sfx('clank', p.world.p, 1, 0.75 + Math.random() * 0.15)
      }
      if (k < 1) {
        anyMoving = true
        // the core pulls each part in on an arc of lightning while it flies
        const pulling = b.action === BossAction.Assemble || b.action === BossAction.Transform || b.action === BossAction.Absorb
        if (k > 0 && pulling && p.def.key !== 'core' && Date.now() - (partBoltAt.get(p.def.key) ?? 0) > 75) {
          partBoltAt.set(p.def.key, Date.now())
          bolt(parts.get('core')!.world.p, p.world.p, CYAN_BOLT, 0.07, 95)
          const corePos = parts.get('core')!.world.p
          if (buzzedKey !== key) {
            buzzedKey = key
            sfx('buzz', corePos, 0.9, 0.8)
          }
          if (!zapped.has(p.def.key)) {
            zapped.add(p.def.key)
            sfx('zap', p.world.p, 0.8, 0.85 + Math.random() * 0.25)
          }
          if (Date.now() > crackleAt) {
            crackleAt = Date.now() + 220
            sfx('sparks', corePos, 0.5, 0.9 + Math.random() * 0.3)
          }
        }
        const from = inverseCompose(rootPose, p.snap)
        const kk = clamp(k, 0, 1)
        const e = form === BossForm.Wrecked ? kk * kk : ease(kk)
        local = lerpPose(from, target, e)
        local.p = v3(local.p.x, local.p.y + Math.sin(kk * Math.PI) * tm.arc, local.p.z)
      }
    }
    p.cur = local
    p.world = compose(rootPose, local)
    const t = Transform.getMutable(p.e)
    t.position = local.p
    t.rotation = local.r
    t.scale = local.s
  }
  if (transitioning && sinceForm >= 0 && !anyMoving) transitioning = false

  // core rings spin
  for (let i = 0; i < rings.length; i++) {
    Transform.getMutable(rings[i]).rotation = eul(nowS * (60 + i * 47), nowS * (90 - i * 30), nowS * 35 * (i ? -1 : 1))
  }

  const awake = form === BossForm.Walker || form === BossForm.Roller || form === BossForm.Jet
  const lightsOn = awake && b.action !== BossAction.Dying
  if (lightsOn !== lastLightsOn) {
    lastLightsOn = lightsOn
    for (const l of headLights) LightSource.getMutable(l).active = lightsOn
    ParticleSystem.getMutable(smoke).active = lightsOn && form !== BossForm.Jet
  }
  const flying = form === BossForm.Jet && poseForm === BossForm.Jet && b.action !== BossAction.Dying
  if (flying !== thrustOn) {
    thrustOn = flying
    ParticleSystem.getMutable(thrust).active = flying
  }
  const glow = Math.round(A.coreGlow * 2) / 2
  if (glow !== lastCoreGlow) {
    lastCoreGlow = glow
    Material.setPbrMaterial(parts.get('core')!.e, {
      albedoColor: Color4.create(0.05, 0.2, 0.3, 1),
      emissiveColor: Color3.create(0.3, 0.9, 1),
      emissiveIntensity: glow,
      castShadows: false
    })
    LightSource.getMutable(coreLight).intensity = 6000 + glow * 4000
  }
  const mg = Math.round(A.magnetGlow)
  if (mg !== lastMagGlow) {
    lastMagGlow = mg
    GltfNodeModifiers.createOrReplace(parts.get('magL')!.e, {
      modifiers: [
        {
          path: 'MagnetFace',
          material: {
            material: {
              $case: 'pbr',
              pbr: {
                albedoColor: Color4.create(0.2, 0.6, 0.9, 1),
                emissiveColor: Color3.create(0.25, 0.8, 1),
                emissiveIntensity: Math.max(0.3, A.magnetGlow)
              }
            }
          }
        }
      ]
    })
  }
  const flicker =
    b.action === BossAction.Stunned ||
    (form === BossForm.Jet && Math.sin(nowS * 0.7) > 0.6) ||
    (form === BossForm.Wrecked && nowMs - b.formAt < 6000)
  if (Date.now() >= flickerAt) {
    flickerAt = Date.now() + 340 + Math.random() * 300
    const off = flicker ? !signOff && Math.random() < 0.7 : !awake && form !== BossForm.Wrecked
    if (off !== signOff) {
      signOff = off
      const sign = parts.get('sign')!.e
      if (off) {
        const dark = { material: { $case: 'pbr' as const, pbr: { albedoColor: Color4.create(0.15, 0.1, 0.1, 1), emissiveIntensity: 0 } } }
        GltfNodeModifiers.createOrReplace(sign, { modifiers: [{ path: 'Open', material: dark }, { path: 'Closed', material: dark }] })
      } else GltfNodeModifiers.deleteFrom(sign)
    }
  }
  // battle damage: shoulder sparks below two thirds of its health, fire on its back and heavier smoke
  // below a third; the wreck keeps burning
  const hp = health()
  const frac = hp && hp.maxHp > 0 ? hp.hp / hp.maxHp : 1
  const wound = form === BossForm.Wrecked ? 2 : !awake ? 0 : frac < 0.33 ? 2 : frac < 0.66 ? 1 : 0
  if (wound !== woundLevel) {
    woundLevel = wound
    const sp = ParticleSystem.getMutable(woundSparks)
    sp.active = wound > 0
    sp.rate = [0, 9, 20][wound]
    const fp = ParticleSystem.getMutable(woundFire)
    fp.active = wound > 1
    fp.rate = wound > 1 ? 26 : 0
    if (form === BossForm.Wrecked) ParticleSystem.getMutable(smoke).active = true
    // the wreck burns harder, all over
    if (form === BossForm.Wrecked) fp.rate = 45
  }
  const burning = form === BossForm.Wrecked
  if (burning !== wreckBurning) {
    wreckBurning = burning
    for (const f of wreckFires) ParticleSystem.getMutable(f).active = burning
  }
  // the AI core falls first (WRECK_CORE_MS) and blows apart where it hits the floor
  if (form === BossForm.Wrecked) {
    if (!coreBoomed && sinceForm >= WRECK_CORE_MS) {
      coreBoomed = true
      if (sinceForm < WRECK_CORE_MS + 4000) {
        const c = parts.get('core')!.world.p
        explosion(c, 3.2)
        impact(c, 4.5)
        empBlast(c)
        sparks(c, 40)
        dust(Vector3.create(c.x, 0.5, c.z), 2.4)
      }
    }
  } else coreBoomed = false
  // lightning: the roaming core strikes the hall; each change of sky is heralded by bolts from the
  // core into the sky, in the colour the sky is turning
  const nowL = Date.now()
  const corePos = parts.get('core')!.world.p
  if (form === BossForm.Dormant && nowL >= nextStrike) {
    nextStrike = nowL + 250 + Math.random() * 750
    strike(corePos)
  }
  const skyPh = phase()
  if (skyPh !== lastSkyPhase) {
    lastSkyPhase = skyPh
    if (skyPh === RaidPhase.T1 || skyPh === RaidPhase.T2) {
      skyBoltUntil = nowL + 3200
      skyColor = skyTint(skyPh)
      sfx('sparks', corePos, 1, 0.7)
      sfx('explosion', corePos, 1, 0.45)
    }
  }
  if (nowL < skyBoltUntil && nowL >= nextSkyBolt) {
    // a strike every 0.2-0.45 s, each a fresh forked channel; now and then a second one beside it
    nextSkyBolt = nowL + 200 + Math.random() * 250
    const top = v3(corePos.x + (Math.random() - 0.5) * 30, 170, corePos.z + (Math.random() - 0.5) * 30)
    skyBolt(corePos, top, skyColor, 0.5, 170 + Math.random() * 80)
    if (Math.random() < 0.35) {
      const top2 = v3(corePos.x + (Math.random() - 0.5) * 60, 150, corePos.z + (Math.random() - 0.5) * 60)
      skyBolt(corePos, top2, skyColor, 0.3, 140)
    }
  }

  // the core's force fields: up while it has a body, down for a few seconds after an EMP
  const up = (form === BossForm.Walker || form === BossForm.Roller) && nowMs >= b.grillUntil
  if (up !== shieldUp) {
    shieldUp = up
    for (const f of shields) VisibilityComponent.getMutable(f).visible = up
  }
  // overclocked (enraged): its eyes burn red
  const angry = !!raid()?.enraged && awake
  if (angry !== angryEyes) {
    angryEyes = angry
    for (const l of headLights) LightSource.getMutable(l).color = angry ? Color3.create(1, 0.22, 0.12) : Color3.create(0.55, 0.9, 1)
  }
  const ps = ParticleSystem.getMutable(smoke)
  const smokeRate = (b.action === BossAction.Charge ? 40 : b.action === BossAction.Stunned ? 25 : 8) + [0, 6, 18][wound]
  if (ps.rate !== smokeRate) ps.rate = smokeRate
  void phase
}

// when the falling core reaches the floor in the wreck (its scatter: no delay, 1100 ms, see transitionTiming)
const WRECK_CORE_MS = 1100

/** Whether `def` waits on its rack in `form` (targetPose's rack case). */
function onRack(def: PartDef, form: BossForm) {
  if (form === BossForm.Wrecked) return false
  if (def.key === 'core' && form === BossForm.Dormant) return false
  return form === BossForm.Dormant || !def.forms.includes(form)
}

function targetPose(def: PartDef, form: BossForm, nowS: number, rootPose: Pose): Pose {
  if (def.key === 'core' && form === BossForm.Dormant) return dormantCore(nowS)
  // blown apart: gone
  if (def.key === 'core' && form === BossForm.Wrecked && coreBoomed) return pose(def.heap.p, def.heap.r, v3(0.001, 0.001, 0.001))
  if (form === BossForm.Wrecked) return def.heap
  if (form !== BossForm.Dormant && def.forms.includes(form)) return rigPose(def.key, form, nowS)
  // waiting on its rack (world-fixed)
  return inverseCompose(rootPose, def.rack)
}

export const _unused = { WORLD, RaidPhase }
