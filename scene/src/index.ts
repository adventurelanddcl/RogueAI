// Rogue AI - a 5-minute boss raid.
// Components and messages are defined at module load (before the engine seals), on both sides.
import './shared/schemas'
import './shared/messages'
import { isServer } from '@dcl/sdk/network'

export async function main() {
  if (isServer()) {
    const { initServer } = await import('./server/server')
    initServer()
    return
  }
  const { initClient } = await import('./client/client')
  initClient()
}
