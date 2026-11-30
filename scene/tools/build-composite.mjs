// Generates assets/scene/main.composite (the static foundry + airfield) from a readable layout.
// Run: node tools/build-composite.mjs   (only while the scene is NOT open in the Creator Hub)
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const FILE = path.join(ROOT, 'assets', 'scene', 'main.composite')
const old = JSON.parse(fs.readFileSync(FILE, 'utf8'))
const M = (n) => `assets/models/${n}.gltf`
// scene.json is 100 x 100 parcels of sea; the foundry and airfield are a 160 m island in the middle,
// raised above the water. Every entity hangs under the 'Island' root and is placed in island
// coordinates. Keep in sync with ISLAND in src/shared/config.ts and scene.json's spawn point.
const PARCELS = 100
const SIZE = PARCELS * 16
const ISLAND = { x: 720, y: 2, z: 720 }

let rng = 4242
const rand = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const between = (a, b) => a + rand() * (b - a)

const qmul = (a, b) => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
})
// Same convention as Quaternion.fromEulerDegrees(pitch, yaw, roll)
const qYaw = (deg, pitch = 0, roll = 0) => {
  const h = (v) => (v * Math.PI) / 360
  const qx = { x: Math.sin(h(pitch)), y: 0, z: 0, w: Math.cos(h(pitch)) }
  const qy = { x: 0, y: Math.sin(h(deg)), z: 0, w: Math.cos(h(deg)) }
  const qz = { x: 0, y: 0, z: Math.sin(h(roll)), w: Math.cos(h(roll)) }
  return qmul(qmul(qy, qx), qz)
}

const ents = []
let nextId = 512
let island = 0
function add(name, o = {}) {
  const id = nextId++
  ents.push({ id, name, pos: o.pos ?? [0, 0, 0], rot: qYaw(o.yaw ?? 0, o.pitch ?? 0, o.roll ?? 0), scale: o.scale ?? [1, 1, 1], parent: o.parent ?? island, ...o })
  return id
}
island = add('Island', { pos: [ISLAND.x, ISLAND.y, ISLAND.z] })

const GLASS = { $case: 'pbr', pbr: { albedoColor: { r: 0.55, g: 0.8, b: 0.95, a: 0.18 }, metallic: 0.6, roughness: 0.05, transparencyMode: 2, emissiveColor: { r: 0.1, g: 0.3, b: 0.4 }, emissiveIntensity: 0.2 } }
const DARK = { $case: 'pbr', pbr: { albedoColor: { r: 0.08, g: 0.085, b: 0.1, a: 1 }, metallic: 0.6, roughness: 0.4 } }

// ------------------------------------------------------------------ ground
// grass, concrete aprons and the sandy shore that runs down under the sea
add('Ground', { gltf: M('ground2'), vis: 2 })
add('Hall Floor', { pos: [70, 0, 64], gltf: M('hall_floor') })

// ------------------------------------------------------------------- hall
const walls = add('Hall Walls')
const seg = (name, model, x, z, yaw) => add(name, { pos: [x, 0, z], yaw, parent: walls, gltf: M(model), vis: 2 })
;[38, 54, 70, 86, 102].forEach((x) => {
  // x 70: the observation window, and the lift shaft's doorway into the hall at the bottom
  const model = x === 70 ? 'hall_wall_window_door' : 'hall_wall'
  seg(`South Wall ${x}`, model, x, 32, 0)
  seg(`North Wall ${x}`, x === 70 ? 'hall_wall_breach' : 'hall_wall', x, 96, 180)
})
;[40, 56, 72, 88].forEach((z) => {
  seg(`West Wall ${z}`, 'hall_wall', 30, z, 90)
  seg(`East Wall ${z}`, 'hall_wall', 110, z, -90)
})
const roof = add('Roof Trusses')
// lowered so their ends run into the walls (the trusses top out just under the 24 m wall top), under
// the glass roof (src/client/factory.ts)
for (let i = 0; i < 8; i++) add(`Roof Beam ${i}`, { pos: [70, 22.1, 36 + i * 8], parent: roof, gltf: M('roof_beam') })
// observation glass in the south wall, between the control room and the hall
add('Observation Glass', { pos: [70, 16.7, 31.6], scale: [14, 6.2, 1], mesh: { $case: 'plane', plane: { uvs: [] } }, material: GLASS })
add('Observation Glass Collider', { pos: [70, 16.7, 31.6], scale: [14, 6.2, 0.2], collider: 2 })
// hall lights
;[[52, 48], [88, 48], [52, 80], [88, 80]].forEach(([x, z], i) =>
  add(`Hall Light ${i}`, { pos: [x, 22.5, z], pitch: 90, light: { type: { $case: 'spot', spot: { innerAngle: 45, outerAngle: 75 } }, intensity: 260000, range: 42, color: { r: 0.85, g: 0.93, b: 1 } } })
)

// --------------------------------------------------------- control room
add('Control Room', { pos: [70, 13, 31], gltf: M('control_room'), vis: 2 })
add('Console West', { pos: [62.5, 13, 29.6], yaw: 180, gltf: M('console'), vis: 2 })
add('Console East', { pos: [74.5, 13, 29.6], yaw: 180, gltf: M('console'), vis: 2 })
add('Control Room Light', { pos: [70, 19.5, 25], light: { type: { $case: 'point', point: {} }, intensity: 30000, range: 18, color: { r: 0.7, g: 0.9, b: 1 } } })
// the lift shaft under the control room: from the pad in the control-room floor (in front of the spawn)
// down to the doorway in the hall's south wall. The pad, the floor hatch and the hall doors are scene
// code (src/client/elevator.ts). Keep in sync with ELEVATOR in src/shared/config.ts.
add('Lift Shaft', { pos: [70, 0, 26], gltf: M('lift_shaft'), vis: 2 })

// --------------------------------------------------------- assembly floor
const racks = add('Parts Racks')
;[[36.5, 39.5, 45], [36.5, 88.5, 135], [102, 38, -45], [103.5, 88.5, -135]].forEach(([x, z, yaw], i) =>
  add(`Parts Rack ${i}`, { pos: [x, 0, z], yaw, parent: racks, gltf: M('parts_rack'), vis: 2 })
)
add('Assembly Line East', { pos: [105.5, 0, 74], yaw: 90, gltf: M('assembly_line'), vis: 2 })
add('Assembly Line North', { pos: [52, 0, 92.5], yaw: 180, gltf: M('assembly_line'), vis: 2 })
// solid (vis 2): guards can't run through them; shots and rockets stop on their base (world.ts sinks a
// destroyed pylon out of sight, collider and all)
const pylons = add('Power Pylons')
;[0, 60, 120, 180, 240, 300].forEach((deg, i) => {
  const a = (deg * Math.PI) / 180
  add(`Power Pylon ${i}`, { pos: [70 + Math.cos(a) * 23.5, 0, 64 + Math.sin(a) * 23.5], yaw: deg, parent: pylons, gltf: M('pylon'), vis: 2 })
})
for (const [x, z] of [[33, 33.5], [107, 33.5], [33.5, 94], [107, 94]]) {
  add(`Hall Crates ${x}-${z}`, { pos: [x, 0, z], yaw: between(0, 90), gltf: M('crate_tech'), vis: 2 })
}
// the breakable middle of the north wall
const breach = add('Breach')
for (let i = 0; i < 8; i++) {
  const col = i % 4
  const row = Math.floor(i / 4)
  add(`Breach Panel ${i}`, { pos: [64 + col * 4, 3.5 + row * 7, 96], yaw: 180, parent: breach, gltf: M(row === 0 ? 'breach_panel_low' : 'breach_panel'), vis: 2 })
}

// --------------------------------------------------------------- airfield
add('Runway', { pos: [80, 0, 146], gltf: M('runway') })
const lights = add('Runway Lights')
for (let i = 0; i < 12; i++) {
  const x = 14 + i * 12
  add(`Runway Light S${i}`, { pos: [x, 0, 136.6], parent: lights, gltf: M('runway_light') })
  add(`Runway Light N${i}`, { pos: [x, 0, 155.4], parent: lights, gltf: M('runway_light') })
}
// player jets (2 m, scaled to 3.6 m); the boss's absorbed jet keeps jet_fighter
const jets = add('Interceptors')
// on the runway's east end beside the hangar, three rows of three abreast across it, noses west down
// the runway (keep in sync with PARKED_JETS and JET_YAW in src/shared/config.ts)
;[88, 100, 112].flatMap((x) => [140.5, 146, 151.5].map((z) => [x, z])).forEach(([x, z], i) =>
  add(`Interceptor ${i}`, { pos: [x, 1.1, z], yaw: 270, parent: jets, gltf: 'assets/models/plane-jet-axiom.glb', scale: [1.8, 1.8, 1.8] })
)
add('Hangar', { pos: [140, 0, 120], yaw: -90, gltf: M('hangar'), vis: 2 })
add('Control Tower', { pos: [14, 0, 118], gltf: M('tower'), vis: 2 })
const tanks = add('Fuel Tanks')
;[124, 136, 148].forEach((x, i) => add(`Fuel Tank ${i}`, { pos: [x, 0, 86], parent: tanks, gltf: M('fuel_tank'), vis: 2 }))
// (the two at the runway's ends stand on the grass beyond its north edge, z 155, toward the beach)
;[[34, 102], [106, 102], [20, 157.5], [140, 157.5]].forEach(([x, z], i) => {
  const pole = add(`Airfield Floodlight ${i}`, { pos: [x, 0, z], yaw: Math.atan2(80 - x, 122 - z) * (180 / Math.PI), gltf: M('floodlight'), vis: 2 })
  if (i < 2) add(`Airfield Floodlight ${i} Beam`, { pos: [0, 9.3, 0.6], pitch: 18, parent: pole, light: { type: { $case: 'spot', spot: { innerAngle: 36, outerAngle: 62 } }, intensity: 420000, range: 70, color: { r: 1, g: 0.9, b: 0.75 } } })
})

// ------------------------------------------------------------ outer yard
// a few crates stacked along the hangar's south side (the hangar spans x 127-153, z 105-135, open
// to the west), clear of the fuel tanks and the runway
const yard = add('Outer Yard')
;[[131, 101.6, 2], [133.7, 102.3, 1], [147.5, 101.8, 1], [150.2, 101.4, 2]].forEach(([x, z, stack], i) => {
  for (let k = 0; k < stack; k++) add(`Hangar Crate ${i}-${k}`, { pos: [x + between(-0.15, 0.15), k * 1.6, z + between(-0.15, 0.15)], yaw: between(0, 90), parent: yard, gltf: M('crate_tech'), vis: k === 0 ? 2 : 0 })
})

// =================================================================== emit
const data = {}
const put = (cname, id, json) => {
  data[cname] = data[cname] || {}
  data[cname][id] = { json }
}
for (const e of ents) {
  put('core::Transform', e.id, { position: { x: e.pos[0], y: e.pos[1], z: e.pos[2] }, rotation: e.rot, scale: { x: e.scale[0], y: e.scale[1], z: e.scale[2] }, parent: e.parent })
  put('core-schema::Name', e.id, { value: e.name })
  // solid geometry (vis / collider 2 = physics) also goes on the pointer layer: the engine stops the
  // third-person camera only at geometry that is on both, so it no longer passes through walls
  const solid = (m) => (m === 2 ? 3 : m ?? 0)
  if (e.gltf) put('core::GltfContainer', e.id, { src: e.gltf, visibleMeshesCollisionMask: solid(e.vis), invisibleMeshesCollisionMask: 0 })
  if (e.collider) put('core::MeshCollider', e.id, { collisionMask: solid(e.collider), mesh: { $case: 'box', box: {} } })
  if (e.mesh) put('core::MeshRenderer', e.id, { mesh: e.mesh })
  if (e.material) put('core::Material', e.id, { material: e.material })
  if (e.light) put('core::LightSource', e.id, { active: true, shadow: false, ...e.light })
}
const keep = old.components.filter((c) => ['composite::root', 'inspector::SceneMetadata', 'asset-packs::ActionTypes', 'asset-packs::Counter'].includes(c.name))
const meta = keep.find((c) => c.name === 'inspector::SceneMetadata')
if (meta) {
  const j = meta.data['0'].json
  const parcels = []
  for (let x = 0; x < PARCELS; x++) for (let y = 0; y < PARCELS; y++) parcels.push({ x, y })
  j.name = 'Rogue AI'
  j.description = 'A 5-minute boss raid: a rogue factory AI builds itself a body. Ride the elevator down, survive its three forms and chase it into the sky in jets before it levels the factory.'
  j.author = ''
  j.layout = { parcels, base: { x: 0, y: 0 } }
  // spawn points are in scene coordinates: the control room (island 66..74, 13.2, 20..23) plus ISLAND
  const sx = (v) => v + ISLAND.x
  const sy = (v) => v + ISLAND.y
  const sz = (v) => v + ISLAND.z
  j.spawnPoints = [{ name: 'control-room', default: true, position: { x: { $case: 'range', value: [sx(66), sx(74)] }, y: { $case: 'range', value: [sy(13.2), sy(13.2)] }, z: { $case: 'range', value: [sz(20), sz(23)] } }, cameraTarget: { x: sx(70), y: sy(12), z: sz(60) } }]
}
const nodesOld = old.components.find((c) => c.name === 'inspector::Nodes')
const children = new Map()
for (const e of ents) {
  if (!children.has(e.parent)) children.set(e.parent, [])
  children.get(e.parent).push(e.id)
}
const groups = new Set(ents.filter((e) => !e.gltf && !e.collider && !e.light && !e.mesh).map((e) => e.id))
const value = [
  { entity: 0, open: true, children: children.get(0) || [] },
  { entity: 1, children: [] },
  { entity: 2, children: [] },
  ...ents.map((e) => ({ entity: e.id, ...(groups.has(e.id) ? { open: false } : {}), children: children.get(e.id) || [] }))
]
const NAME_SCHEMA = { type: 'object', properties: { value: { type: 'string', serializationType: 'utf8-string' } }, serializationType: 'map' }
const comp = (name, d, jsonSchema) => ({ name, ...(jsonSchema ? { jsonSchema } : {}), data: d })
const out = {
  version: 1,
  components: [
    ...keep,
    { name: 'inspector::Nodes', jsonSchema: nodesOld.jsonSchema, data: { 0: { json: { value } } } },
    comp('core::Transform', data['core::Transform']),
    comp('core-schema::Name', data['core-schema::Name'], NAME_SCHEMA),
    comp('core::GltfContainer', data['core::GltfContainer']),
    comp('core::MeshCollider', data['core::MeshCollider']),
    comp('core::MeshRenderer', data['core::MeshRenderer']),
    comp('core::Material', data['core::Material']),
    comp('core::LightSource', data['core::LightSource'])
  ]
}
for (const e of ents) {
  if (e.parent !== island) continue
  const x = e.pos[0] + ISLAND.x
  const z = e.pos[2] + ISLAND.z
  if (x < 0 || x > SIZE || z < 0 || z > SIZE) console.warn('OUT OF BOUNDS', e.name, x, z)
}
fs.writeFileSync(FILE, JSON.stringify(out, null, 2))
console.log(`wrote ${ents.length} entities to main.composite`)
