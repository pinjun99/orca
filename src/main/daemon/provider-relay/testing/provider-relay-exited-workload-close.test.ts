import { describe, expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import type { ProviderProcessRow } from '../../../provider-process/provider-process-row-read'
import { proveProviderOwnedWorkloadGone } from '../../../provider-process/provider-owned-workload-proof'
import type { ProviderProcessTree } from '../../../provider-process/provider-process-close'
import { ProviderRelayCloseState } from '../provider-relay-close-state'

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
const IDENTITY = { leader: LEADER, watcher: WATCHER, pgid: LEADER.pid }

const TREE: ProviderProcessTree = {
  capture: async () => {},
  reap: async () => 'unverifiable',
  treeVerdict: 'unverifiable',
  treeUnobservable: false
}

type Phase = 'unverifiable' | 'live' | 'uncleaned' | 'gone'

describe('an exited relay whose tree close stayed unproven', () => {
  it('finishes a later close only after identity, group, and ownership marker are all gone', async () => {
    let phase: Phase = 'unverifiable'
    let treeLive = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close() reads only child.proveOwnedWorkloadGone, child.groupVerdict, and close().
    const managed = {
      child: {
        groupVerdict: 'unverifiable',
        proveOwnedWorkloadGone: () =>
          proveProviderOwnedWorkloadGone(
            { identity: IDENTITY, descendantsCleaned: phase !== 'uncleaned' },
            {
              readProcessRow: async (pid) => {
                if (phase === 'unverifiable') {
                  return 'unverifiable'
                }
                if (phase === 'gone' || phase === 'uncleaned') {
                  return null
                }
                return pid === LEADER.pid ? LEADER : WATCHER
              },
              // Group and pid absence would allow a close; only the phase's own failed check may refuse.
              groupAbsent: () => true,
              pidAbsent: () => true
            }
          )
      },
      close: async () => ({ root: 'exited', tree: treeLive ? 'live' : 'unverifiable' })
    } as unknown as ManagedProviderProcess
    const state = new ProviderRelayCloseState()

    const refused = await state.close(true, managed, TREE)
    expect(state.treeCloseUnproven).toBe(true)
    expect(state.canRemove(true, refused)).toBe(false)

    phase = 'live'
    const stillLive = await state.close(false, managed, TREE)
    expect(state.treeCloseUnproven).toBe(true)
    expect(state.canRemove(false, stillLive)).toBe(false)

    phase = 'uncleaned'
    const unclean = await state.close(false, managed, TREE)
    expect(state.treeCloseUnproven).toBe(true)
    expect(state.canRemove(false, unclean)).toBe(false)

    phase = 'gone'
    treeLive = true
    const seenLive = await state.close(false, managed, TREE)
    expect(state.treeCloseUnproven).toBe(true)
    expect(state.canRemove(false, seenLive)).toBe(false)

    treeLive = false
    const settled = await state.close(false, managed, TREE)
    expect(state.treeCloseUnproven).toBe(false)
    expect(state.canRemove(false, settled)).toBe(true)
  })
})
