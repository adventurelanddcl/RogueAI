// The sea: one Creator Hub "water_plane" smart item over the whole 1600 x 1600 m scene, set up as in
// the WaterScene example (assets/asset-packs/water_plane) and scaled 100x across, the way you would
// stretch it in the Creator Hub. Its five layers sit on the ground (y 0.02 to 1.02); the island is
// raised above them (see ISLAND in shared/config.ts) and hides the water underneath it. The item's
// own Water.ts keeps the ripples the same size at any scale, bobs the layers and splashes.
import { Material, MaterialTransparencyMode, MeshRenderer, TextureFilterMode, TextureWrapMode, Transform, engine } from '@dcl/sdk/ecs'
import { Color4, Quaternion, Vector2, Vector3 } from '@dcl/sdk/math'
import { SCENE_SIZE } from '../shared/config'
import { Water } from '../../assets/asset-packs/water_plane/Water'

const PACK = 'assets/asset-packs/water_plane'
const SCENE = SCENE_SIZE
const ITEM = 16 // one water_plane item covers a parcel at scale 1
/** The water's colour (the water_plane item's own), shared with the horizon skirt in sky.ts */
export const WATER_RGB: [number, number, number] = [0.1765, 0.4667, 0.4431]

// The item's layers as its composite.json defines them: height above the item's origin and rotation.
const LAYERS = [
  { y: 1.02, rot: Quaternion.create(0.707107, 0, 0, 0.707107) },
  { y: 0.866, rot: Quaternion.create(0.5, 0.5, -0.5, 0.5) },
  { y: 0.712, rot: Quaternion.create(0.5, -0.5, 0.5, 0.5) },
  { y: 0.462, rot: Quaternion.create(0.5, -0.5, 0.5, 0.5) },
  { y: 0.02, rot: Quaternion.create(0.5, 0.5, -0.5, 0.5) }
]

let water: Water | undefined

export function createOcean() {
  const root = engine.addEntity()
  const k = SCENE / ITEM
  Transform.create(root, { position: Vector3.create(SCENE / 2, 0, SCENE / 2), scale: Vector3.create(k, 1, k) })
  for (const l of LAYERS) {
    const e = engine.addEntity()
    Transform.create(e, { parent: root, position: Vector3.create(0, l.y, 0), rotation: l.rot, scale: Vector3.create(16, 16, 0.01) })
    MeshRenderer.setPlane(e)
    Material.setPbrMaterial(e, {
      albedoColor: Color4.create(WATER_RGB[0], WATER_RGB[1], WATER_RGB[2], 0.5333),
      metallic: 0.8,
      roughness: 0.0001,
      transparencyMode: MaterialTransparencyMode.MTM_ALPHA_BLEND,
      castShadows: false,
      specularIntensity: 1,
      directIntensity: 1,
      emissiveIntensity: 0,
      bumpTexture: Material.Texture.Common({
        src: `${PACK}/PoolBake_normal.png`,
        wrapMode: TextureWrapMode.TWM_REPEAT,
        filterMode: TextureFilterMode.TFM_BILINEAR,
        offset: Vector2.create(0, 0),
        tiling: Vector2.create(1.1875, 1.1875)
      })
    })
  }
  // the example's settings: splashes for my player, 1 m deep, 1 m splash, the pack's splash sound
  water = new Water(PACK, root, 'my player', 1, 1, 'splash.mp3')
  water.start()
}

export function oceanSystem(dt: number) {
  water?.update(dt)
}
