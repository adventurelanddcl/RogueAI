// Swivel chairs at the control-room consoles, in facing pairs: click one to sit. The guard is moved onto the
// seat facing the other chair, and once they are there the built-in sittingChair1 pose plays; it holds until
// they move (a move made by the scene would cancel it, so the pose waits for the arrival).
import { ColliderLayer, GltfContainer, InputAction, Transform, engine, pointerEventsSystem } from '@dcl/sdk/ecs'
import { Vector3 } from '@dcl/sdk/math'
import { triggerEmote } from '~system/RestrictedActions'
import { eul, islandRoot, movePlayer, playerPos } from './core'
import { MODEL } from './vfx'

const FLOOR = 13
// a pair in front of each console (consoles at x 62.5 and 74.5, z 29.6, their keyboards facing the
// room), the two chairs of a pair facing each other (yaw 90 faces +x, -90 faces -x)
const CHAIRS = [
  { x: 61.55, z: 28.35, yaw: 90 },
  { x: 63.45, z: 28.35, yaw: -90 },
  { x: 73.55, z: 28.35, yaw: 90 },
  { x: 75.45, z: 28.35, yaw: -90 }
]
// where the guard's feet go, ahead of the chair's centre in the way it faces: sittingChair1 drops the
// hips back from the feet, so the feet go forward of the seat for the hips to land on it (tune in-world)
const SIT_FORWARD = 0.38

let pending: { x: number; z: number; since: number } | null = null

export function createChairs() {
  for (const c of CHAIRS) {
    const e = engine.addEntity()
    Transform.create(e, { parent: islandRoot(), position: Vector3.create(c.x, FLOOR, c.z), rotation: eul(0, c.yaw, 0) })
    // pointer layer only: clickable, and the guard can be placed on the seat without a collider in the way
    GltfContainer.create(e, { src: MODEL('office_chair'), visibleMeshesCollisionMask: ColliderLayer.CL_POINTER, invisibleMeshesCollisionMask: ColliderLayer.CL_NONE })
    pointerEventsSystem.onPointerDown({ entity: e, opts: { button: InputAction.IA_POINTER, hoverText: 'Sit', maxDistance: 5 } }, () => sit(c))
  }
}

function sit(c: { x: number; z: number; yaw: number }) {
  const a = (c.yaw * Math.PI) / 180
  const fx = Math.sin(a)
  const fz = Math.cos(a)
  const at = Vector3.create(c.x + fx * SIT_FORWARD, FLOOR + 0.02, c.z + fz * SIT_FORWARD)
  const facing = Vector3.create(c.x + fx * 6, FLOOR + 1.1, c.z + fz * 6)
  pending = { x: at.x, z: at.z, since: Date.now() }
  void movePlayer({ newRelativePosition: at, cameraTarget: facing, avatarTarget: Vector3.create(facing.x, FLOOR, facing.z) })
}

/** Sits the guard down once they have arrived on the seat (or after 1.5 s whatever happens). */
export function chairsSystem() {
  if (!pending) return
  const p = playerPos()
  const there = Math.hypot(p.x - pending.x, p.z - pending.z) < 0.25
  if (!there && Date.now() - pending.since < 1500) return
  pending = null
  void triggerEmote({ predefinedEmote: 'sittingChair1' })
}
