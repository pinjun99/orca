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

/** True only when leader, watcher, and both groups are gone and detached descendants were cleaned. */
export async function proveProviderOwnedWorkloadGone(
  input: {
    identity: ProviderGroupIdentity | undefined
    descendantsCleaned: boolean
  },
  deps: OwnedWorkloadProofDeps = {}
): Promise<boolean> {
  const identity = input.identity
  if (
    !identity ||
    !input.descendantsCleaned ||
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
