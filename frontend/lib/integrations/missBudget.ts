import { integrationStore } from './store'

export function snapshotMissBudget(request: Request) {
  let checked = false
  return async () => {
    if (checked) return
    const store = integrationStore()
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const key = `integrations:misses:${ip}:${Math.floor(Date.now() / 60000)}`
    const count = await store.incr(key)
    if (count === 1) await store.expire(key, 120)
    if (count > 120) throw new Error('Snapshot refresh budget exceeded')
    checked = true
  }
}
