// Lightning: jagged, glowing bolts drawn from thin emissive boxes taken from a shared pool. Each bolt
// is a fractal path (midpoint displacement: every segment split in two and its middle knocked aside,
// less at every level), so it zig-zags at every scale like real lightning. Sky bolts add a tapering
// main channel and forked branches. The AI core strikes the hall with them while it roams, pulls its
// parts in with them, and fires them into the sky as the sky changes colour (all driven from boss.ts).
import { Entity, Material, MeshRenderer, Transform, VisibilityComponent, engine } from '@dcl/sdk/ecs'
import { Color3, Color4, Quaternion, Vector3 } from '@dcl/sdk/math'
import { islandRoot } from './core'

const MAX_SEGS = 420

type Live = { segs: Entity[]; until: number }
const free: Entity[] = []
const live: Live[] = []
const tintOf = new Map<Entity, string>()
let made = 0

function takeSeg(): Entity | undefined {
  const s = free.pop()
  if (s !== undefined) return s
  if (made >= MAX_SEGS) return undefined
  made++
  const e = engine.addEntity()
  Transform.create(e, { parent: islandRoot(), position: Vector3.create(0, -60, 0) })
  MeshRenderer.setBox(e)
  VisibilityComponent.create(e, { visible: false })
  return e
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a)

/** Two unit vectors across the line from `a` to `b`. */
function across(a: Vector3, b: Vector3) {
  const d = Vector3.normalize(Vector3.subtract(b, a))
  const ref = Math.abs(d.y) > 0.9 ? Vector3.Right() : Vector3.Up()
  const u = Vector3.normalize(Vector3.cross(d, ref))
  return { d, u, v: Vector3.cross(d, u) }
}

/** A fractal path from `from` to `to`: 2^depth segments, the first split knocked aside by up to
 *  rough x length, each later level by 55% of the one before. */
function jag(from: Vector3, to: Vector3, depth: number, rough: number): Vector3[] {
  const { u, v } = across(from, to)
  let pts = [from, to]
  let disp = Vector3.distance(from, to) * rough
  for (let lvl = 0; lvl < depth; lvl++) {
    const next: Vector3[] = [pts[0]]
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]
      const c = pts[i + 1]
      const ang = Math.random() * Math.PI * 2
      const k = rnd(-1, 1) * disp
      next.push(Vector3.add(Vector3.lerp(a, c, 0.5), Vector3.add(Vector3.scale(u, Math.cos(ang) * k), Vector3.scale(v, Math.sin(ang) * k))))
      next.push(c)
    }
    pts = next
    disp *= 0.55
  }
  return pts
}

function tint(s: Entity, color: Color3, hot: number) {
  const key = `${color.r.toFixed(2)},${color.g.toFixed(2)},${color.b.toFixed(2)},${hot}`
  if (tintOf.get(s) === key) return
  tintOf.set(s, key)
  // a white-hot core in the bolt's colour
  const w = hot * 0.45
  Material.setPbrMaterial(s, {
    albedoColor: Color4.create(color.r + (1 - color.r) * w, color.g + (1 - color.g) * w, color.b + (1 - color.b) * w, 1),
    emissiveColor: color,
    emissiveIntensity: 8 + hot * 4,
    castShadows: false
  })
}

/** Draws a polyline of segments, its width tapering from `w0` to `w1`. */
function draw(pts: Vector3[], color: Color3, w0: number, w1: number, hot: number, into: Entity[]) {
  const n = pts.length - 1
  for (let i = 0; i < n; i++) {
    const s = takeSeg()
    if (s === undefined) return
    const a = pts[i]
    const c = pts[i + 1]
    const seg = Vector3.subtract(c, a)
    const sl = Math.max(0.01, Vector3.length(seg))
    const w = w0 + (w1 - w0) * (i / Math.max(1, n - 1))
    tint(s, color, hot)
    const t = Transform.getMutable(s)
    t.position = Vector3.lerp(a, c, 0.5)
    t.rotation = Quaternion.fromToRotation(Vector3.Up(), Vector3.scale(seg, 1 / sl))
    // a little overlap so the joints between segments never show a gap
    t.scale = Vector3.create(w, sl + w * 0.6, w)
    VisibilityComponent.getMutable(s).visible = true
    into.push(s)
  }
}

/** A bolt from `from` to `to` (island coordinates) that flickers out after `life` ms. */
export function bolt(from: Vector3, to: Vector3, color: Color3, width = 0.08, life = 140) {
  if (Vector3.distance(from, to) < 0.05) return
  const segs: Entity[] = []
  draw(jag(from, to, 3, 0.16), color, width, width * 0.7, 0, segs)
  if (segs.length) live.push({ segs, until: Date.now() + life })
}

/** A great bolt into the sky: a long, deeply jagged main channel that thins as it climbs, with
 *  forked branches (some forking again) splitting off its lower two thirds. */
export function skyBolt(from: Vector3, to: Vector3, color: Color3, width = 0.45, life = 200) {
  const len = Vector3.distance(from, to)
  if (len < 1) return
  const segs: Entity[] = []
  const main = jag(from, to, 5, 0.11)
  draw(main, color, width, width * 0.35, 1, segs)
  const branches = 3 + Math.floor(Math.random() * 3)
  for (let i = 0; i < branches; i++) {
    const at = Math.floor(rnd(0.12, 0.66) * (main.length - 1))
    const p = main[at]
    const dir = Vector3.normalize(Vector3.subtract(main[Math.min(main.length - 1, at + 2)], p))
    const { u, v } = across(p, Vector3.add(p, dir))
    // off to one side, 25-55 degrees from the channel
    const ang = Math.random() * Math.PI * 2
    const side = Vector3.add(Vector3.scale(u, Math.cos(ang)), Vector3.scale(v, Math.sin(ang)))
    const tilt = rnd(0.45, 1.4)
    const bdir = Vector3.normalize(Vector3.add(dir, Vector3.scale(side, tilt)))
    const blen = len * rnd(0.12, 0.3)
    const end = Vector3.add(p, Vector3.scale(bdir, blen))
    const bw = width * rnd(0.3, 0.5) * (1 - at / main.length)
    const path = jag(p, end, 4, 0.16)
    draw(path, color, bw, bw * 0.25, 1, segs)
    // and now and then a twig off the branch
    if (Math.random() < 0.6) {
      const q = path[Math.floor(path.length * rnd(0.3, 0.6))]
      const tdir = Vector3.normalize(Vector3.add(bdir, Vector3.scale(Vector3.cross(bdir, side), rnd(-1, 1))))
      draw(jag(q, Vector3.add(q, Vector3.scale(tdir, blen * rnd(0.3, 0.5))), 3, 0.18), color, bw * 0.5, bw * 0.15, 1, segs)
    }
  }
  if (segs.length) live.push({ segs, until: Date.now() + life })
}

export function lightningSystem() {
  const now = Date.now()
  for (let i = live.length - 1; i >= 0; i--) {
    const b = live[i]
    if (b.until > now) continue
    for (const s of b.segs) {
      VisibilityComponent.getMutable(s).visible = false
      free.push(s)
    }
    live.splice(i, 1)
  }
}
