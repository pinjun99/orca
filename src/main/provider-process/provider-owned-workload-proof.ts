import { sameOwnedProcess } from './provider-owned-descendant-census'
import {
  providerGroupAbsent,
  sameProviderProcess,
  type ProviderGroupIdentity
} from './provider-group-orphan-guard'
import {
  providerOwnerPidAbsent,
  readPosixProcessRow,
  type ProcessRowRead,
  type ProviderProcessRow,
  type ProviderProcessRowReader
} from './provider-process-row-read'

export type OwnedWorkloadProofDeps = {
  readProcessRow?: ProviderProcessRowReader
  /** True only for ESRCH. A live group and an unreadable group are both false. */
  groupAbsent?: (pgid: number) => boolean
  /** True only when `kill(pid, 0)` is ESRCH. */
  pidAbsent?: (pid: number) => boolean
}

/**
 * `observed: false` means this close has no subreaper walk and no watcher absence proof.
 * An empty observed list is a census that found nobody, not a census that never ran.
 */
export type OwnedDescendantCensus =
  | { readonly observed: false }
  | { readonly observed: true; readonly descendants: readonly ProviderProcessRow[] }

/** True only when a descendant census, the leader, the watcher, and both groups are all gone. */
export async function proveProviderOwnedWorkloadGone(
  input: {
    identity: ProviderGroupIdentity | undefined
    descendants: OwnedDescendantCensus
  },
  deps: OwnedWorkloadProofDeps = {}
): Promise<boolean> {
  const identity = input.identity
  // A third group or a setsid tool is invisible to the leader and watcher groups.
  if (
    !identity ||
    !input.descendants.observed ||
    identity.leader.pid !== identity.pgid ||
    identity.leader.pgid !== identity.pgid ||
    identity.watcher.pgid !== identity.watcher.pid
  ) {
    return false
  }
  const read = deps.readProcessRow ?? readPosixProcessRow
  const groupAbsent = deps.groupAbsent ?? providerGroupAbsent
  const pidAbsent = deps.pidAbsent ?? providerOwnerPidAbsent
  const leaderGone = await originalProcessGone(identity.leader, read, pidAbsent)
  const watcherGone = await originalProcessGone(identity.watcher, read, pidAbsent)
  if (leaderGone !== true || watcherGone !== true) {
    return false
  }
  for (const descendant of input.descendants.descendants) {
    if ((await descendantLifetimeGone(descendant, read, pidAbsent)) !== true) {
      return false
    }
  }
  return groupAbsent(identity.pgid) && groupAbsent(identity.watcher.pgid)
}

/** `true` the recorded process is gone, `false` it still matches, `null` the read proved nothing. */
async function originalProcessGone(
  expected: ProviderProcessRow,
  read: ProviderProcessRowReader,
  pidAbsent: (pid: number) => boolean
): Promise<boolean | null> {
  const row: ProcessRowRead = await read(expected.pid, expected.startResolution)
  if (row === 'unverifiable') {
    return null
  }
  if (row === null) {
    // A missing stat row is absence only when the pid itself is gone.
    return pidAbsent(expected.pid) || null
  }
  return !sameProviderProcess(expected, row)
}

/** Same process still alive. pgid is ignored: setpgid and setsid do not make it a different process. */
async function descendantLifetimeGone(
  expected: ProviderProcessRow,
  read: ProviderProcessRowReader,
  pidAbsent: (pid: number) => boolean
): Promise<boolean | null> {
  const row: ProcessRowRead = await read(expected.pid, expected.startResolution)
  if (row === 'unverifiable') {
    return null
  }
  if (row === null) {
    return pidAbsent(expected.pid) || null
  }
  return !sameOwnedProcess(expected, row)
}
