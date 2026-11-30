// Deterministic helpers shared by server and client so both agree on where the boss is.
import { ARENA, HALL } from './config'

export type BossMotion = {
  fx: number
  fy: number
  fz: number
  fyaw: number
  tx: number
  ty: number
  tz: number
  tyaw: number
  moveStart: number
  moveDur: number
}

export function clamp(v: number, a: number, b: number) {
  return v < a ? a : v > b ? b : v
}

export function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t
}

export function angleDiff(a: number, b: number) {
  let d = (b - a) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return d
}

export function lerpAngle(a: number, b: number, t: number) {
  return a + angleDiff(a, b) * t
}

export function yawTo(fx: number, fz: number, tx: number, tz: number) {
  return (Math.atan2(tx - fx, tz - fz) * 180) / Math.PI
}

export function dist2(ax: number, az: number, bx: number, bz: number) {
  return Math.hypot(ax - bx, az - bz)
}

export function bossPosAt(b: BossMotion, t: number) {
  const k = b.moveDur <= 0 ? 1 : clamp((t - b.moveStart) / b.moveDur, 0, 1)
  const pureTurn = Math.abs(b.fx - b.tx) < 0.01 && Math.abs(b.fz - b.tz) < 0.01
  const yk = pureTurn ? k : clamp(k * 3, 0, 1)
  return {
    x: lerp(b.fx, b.tx, k),
    y: lerp(b.fy, b.ty, k),
    z: lerp(b.fz, b.tz, k),
    yaw: lerpAngle(b.fyaw, b.tyaw, yk),
    moving: k > 0 && k < 1 && !pureTurn
  }
}

/** Keep a point inside a circle around the arena centre. */
export function clampToArena(x: number, z: number, r: number) {
  const dx = x - ARENA.cx
  const dz = z - ARENA.cz
  const d = Math.hypot(dx, dz)
  if (d <= r) return { x, z }
  return { x: ARENA.cx + (dx / d) * r, z: ARENA.cz + (dz / d) * r }
}

/** Keep a point inside the factory hall, `margin` from its walls, with the corners rounded to radius
 *  `corner` (0 = square corners). */
export function clampToHall(x: number, z: number, margin: number, corner = 0) {
  const r = Math.max(0, corner)
  const qx = clamp(x, HALL.x0 + margin + r, HALL.x1 - margin - r)
  const qz = clamp(z, HALL.z0 + margin + r, HALL.z1 - margin - r)
  const dx = x - qx
  const dz = z - qz
  const d = Math.hypot(dx, dz)
  if (d <= r) return { x, z }
  return { x: qx + (dx / d) * r, z: qz + (dz / d) * r }
}

/** Where a ray from (x,z) heading `yaw` reaches the hall's walls, less `margin`. */
export function rayToHallEdge(x: number, z: number, yaw: number, margin: number) {
  const dx = Math.sin((yaw * Math.PI) / 180)
  const dz = Math.cos((yaw * Math.PI) / 180)
  let t = Infinity
  if (dx > 1e-6) t = Math.min(t, (HALL.x1 - margin - x) / dx)
  else if (dx < -1e-6) t = Math.min(t, (HALL.x0 + margin - x) / dx)
  if (dz > 1e-6) t = Math.min(t, (HALL.z1 - margin - z) / dz)
  else if (dz < -1e-6) t = Math.min(t, (HALL.z0 + margin - z) / dz)
  t = Number.isFinite(t) ? Math.max(0, t) : 0
  return { x: x + dx * t, z: z + dz * t, len: t }
}

/** Minion position along its straight segment. */
export function minionPosAt(
  m: { x: number; y: number; z: number; tx: number; ty: number; tz: number; t0: number; speed: number },
  t: number
) {
  const d = Math.hypot(m.tx - m.x, m.ty - m.y, m.tz - m.z)
  if (d < 0.001) return { x: m.x, y: m.y, z: m.z, yaw: 0, arrived: true }
  const travel = Math.max(0, ((t - m.t0) / 1000) * m.speed)
  const k = Math.min(1, travel / d)
  return {
    x: m.x + (m.tx - m.x) * k,
    y: m.y + (m.ty - m.y) * k,
    z: m.z + (m.tz - m.z) * k,
    yaw: yawTo(m.x, m.z, m.tx, m.tz),
    arrived: k >= 1
  }
}

// The walker's stomp: it rears up for STOMP.windup ms, then each slam (STOMP.gap ms apart) sends a
// shockwave ring rolling out along the floor at RING_SPEED m/s, out to RING_MAX m. Jump over it.
export const RING_SPEED = 15
export const RING_MAX = 46
export const STOMP = { windup: 1100, gap: 1000 }

/** Mulberry32 seeded RNG (server only uses it for variety; kept here for tests). */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
