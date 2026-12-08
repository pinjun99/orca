import { describe, expect, it } from 'vitest'
import type { ProviderProcessRow } from './provider-process-row-read'
import { ProviderFaultOwnership } from './provider-fault-ownership'
import { proveProviderOwnedWorkloadGone } from './provider-owned-workload-proof'
import type { SubreaperCensusDeps } from './provider-owned-descendant-census'

const LEADER: ProviderProcessRow = {
  pid: 2_147_000_101,
  ppid: 1,
  pgid: 2_147_000_101,
  startedAt: 'clock-tick:100',
  startResolution: 'clock-tick'
}
const WATCHER: ProviderProcessRow = {
  pid: 2_147_000_102,
  ppid: LEADER.pid,
  pgid: 2_147_000_102,
  startedAt: 'clock-tick:101',
  startResolution: 'clock-tick'
}
const REAPER: ProviderProcessRow = {
  pid: 2_147_000_001,
  ppid: 1,
  pgid: 2_147_000_001,
  startedAt: 'clock-tick:50',
  startResolution: 'clock-tick'
}
const DETACHED: ProviderProcessRow = {
  pid: 2_147_000_201,
  ppid: LEADER.pid,
  pgid: LEADER.pid,
  startedAt: 'clock-tick:200',
  startResolution: 'clock-tick'
}
const IDENTITY = { leader: LEADER, watcher: WATCHER, pgid: LEADER.pid }

const goneReads = {
  readProcessRow: async () => null,
  groupAbsent: () => true,
  pidAbsent: () => true
}

describe('proveProviderOwnedWorkloadGone', () => {
  it('stays false while a detached descendant is still the same process', async () => {
    await expect(
      proveProviderOwnedWorkloadGone(
        { identity: IDENTITY, descendants: { observed: true, descendants: [DETACHED] } },
        {
          readProcessRow: async (pid) =>
            pid === DETACHED.pid ? { ...DETACHED, ppid: 1, pgid: DETACHED.pid } : null,
          groupAbsent: () => true,
          pidAbsent: () => true
        }
      )
    ).resolves.toBe(false)
  })

  it('stays false when no ownership census was taken', async () => {
    await expect(
      proveProviderOwnedWorkloadGone(
        { identity: IDENTITY, descendants: { observed: false } },
        goneReads
      )
    ).resolves.toBe(false)
  })

  it('returns true only after every censused process is gone', async () => {
    await expect(
      proveProviderOwnedWorkloadGone(
        { identity: IDENTITY, descendants: { observed: true, descendants: [DETACHED] } },
        goneReads
      )
    ).resolves.toBe(true)
  })
})

describe('a later close rechecks a saved subreaper census', () => {
  it('does not clear from a failed watcher frame, then clears once the saved tool is gone', async () => {
    const ownership = new ProviderFaultOwnership()
    ownership.noteOwnedWorkloadWatcher('group-unverifiable', 'linux')
    expect(await ownership.ownedDescendantCensus()).toEqual({ observed: false })

    let reaperAlive = true
    let toolAlive = true
    const deps: SubreaperCensusDeps = {
      platform: 'linux',
      reaperHoldsChildren: async () => reaperAlive,
      readChildren: async (pid) => {
        if (!reaperAlive) {
          return null
        }
        return pid === REAPER.pid ? [WATCHER.pid, DETACHED.pid] : []
      },
      readProcessRow: async (pid) => {
        if (pid === REAPER.pid) {
          return REAPER
        }
        if (pid === WATCHER.pid) {
          return WATCHER
        }
        if (pid === DETACHED.pid) {
          return toolAlive ? { ...DETACHED, ppid: 1, pgid: DETACHED.pid } : null
        }
        return null
      }
    }
    await ownership.surveyOwnedDescendants(REAPER, WATCHER, deps)
    const whileAlive = await ownership.ownedDescendantCensus()
    expect(whileAlive).toEqual({
      observed: true,
      descendants: [{ ...DETACHED, ppid: 1, pgid: DETACHED.pid }]
    })
    await expect(
      proveProviderOwnedWorkloadGone(
        { identity: IDENTITY, descendants: whileAlive },
        {
          readProcessRow: async (pid) =>
            pid === DETACHED.pid ? { ...DETACHED, ppid: 1, pgid: DETACHED.pid } : null,
          groupAbsent: () => true,
          pidAbsent: () => true
        }
      )
    ).resolves.toBe(false)

    reaperAlive = false
    await ownership.surveyOwnedDescendants(REAPER, WATCHER, deps)
    expect(await ownership.ownedDescendantCensus()).toEqual(whileAlive)
    await expect(
      proveProviderOwnedWorkloadGone(
        {
          identity: IDENTITY,
          descendants: await ownership.ownedDescendantCensus()
        },
        goneReads
      )
    ).resolves.toBe(true)
  })
})
