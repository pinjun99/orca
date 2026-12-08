import {
  captureDescendantSnapshot,
  collectDescendantRows,
  hasUnambiguousStartIdentity,
  hasUnambiguousStartTime,
  readProcessTable,
  sendDescendantSignal,
  type SignalSender
} from '../pty/process-retirement/pty-descendant-termination'
import {
  terminateDescendantSnapshotWithVerdict,
  type DescendantTreeVerdict
} from '../pty/process-retirement/pty-descendant-exit-verification'
import type { ProcessTableReader } from '../pty/process-retirement/pty-descendant-fresh-table'
import { sameProviderProcess, type ProviderGroupIdentity } from './provider-group-orphan-guard'
import {
  PROCESS_ROW_TIMEOUT_MS,
  readPosixProcessRow,
  type ProviderProcessRow,
  type ProviderProcessRowReader,
  type ProcessRowRead
} from './provider-process-row-read'
import { providerOwnershipDirectory, publishProviderOwnership } from './provider-ownership-journal'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS } from './provider-process-supervisor'
import type { ProviderControlCompletion } from './provider-control-completion'
import {
  enumerateSubreaperDescendants,
  readLaunchReaperRow,
  sameOwnedProcess,
  type SubreaperCensusDeps
} from './provider-owned-descendant-census'
import type { OwnedDescendantCensus } from './provider-owned-workload-proof'

export class ProviderFaultOwnership {
  task?: Promise<DescendantTreeVerdict | undefined>
  private pending = false
  private normalOutcome?: Promise<boolean>
  private readonly deferred = new Map<'stdin' | 'term' | 'reap' | 'owner-loss', () => void>()
  private launchReaper?: ProviderProcessRow
  private launchGate?: Promise<void>
  private readonly capturedDescendants: ProviderProcessRow[] = []
  private descendantWalkComplete = false
  private watcherProvedEmpty = false
  private descendantSurveys: Promise<void> = Promise.resolve()

  stopAfterCapture(
    ownership: Promise<Awaited<ReturnType<typeof publishProviderOwnership>>> | undefined,
    stop: () => void,
    normalOutcome?: Promise<boolean>
  ): void {
    if (!this.task) {
      this.pending = true
      // Only completion-first capture can be superseded by a later valid outcome.
      this.normalOutcome = normalOutcome
      this.task = Promise.resolve(ownership)
        .then((registered) =>
          registered ? terminateProviderFaultDescendants(registered.identity) : undefined
        )
        .catch(() => 'unverifiable' as const)
        .finally(() => {
          this.pending = false
          const deferred = [...this.deferred.values()]
          this.deferred.clear()
          for (const action of deferred) {
            action()
          }
        })
    }
    this.stop('owner-loss', stop)
  }

  /**
   * Journal removal only. A missing capture is not proof detached tools exited; the retry proof
   * rechecks {@link ownedDescendantCensus} instead of this cached verdict.
   */
  async descendantsCleaned(): Promise<boolean> {
    const verdict = await this.task
    return (
      verdict === undefined ||
      verdict === 'exited' ||
      (this.normalOutcome !== undefined &&
        (await withTimeout(this.normalOutcome, PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS, false)))
    )
  }

  /** Coalesce destructive requests while the one bounded fault task owns the last anchor. */
  deferStop(kind: 'stdin' | 'term' | 'reap' | 'owner-loss', stop: () => void): boolean {
    if (!this.pending) {
      return false
    }
    this.deferred.set(kind, stop)
    return true
  }

  stop(kind: 'stdin' | 'owner-loss', stop: () => void): void {
    if (!this.deferStop(kind, stop)) {
      stop()
    }
  }

  beginLaunch(
    bootId: string,
    leaderPid: number,
    watcherPid: number,
    reaperPid: number
  ): Promise<Awaited<ReturnType<typeof publishProviderOwnership>>> {
    const pending = publishProviderOwnership(
      providerOwnershipDirectory(),
      bootId,
      leaderPid,
      watcherPid,
      reaperPid
    ).then(async (registered) => {
      this.launchReaper = await readLaunchReaperRow(reaperPid)
      return registered
    })
    this.launchGate = pending.then(
      () => undefined,
      () => undefined
    )
    return pending
  }

  /** Lists adopted tools before reap. A missing fault capture must not skip this. */
  observeOwnedWorkload(
    completion: ProviderControlCompletion | undefined,
    watcher: ProviderProcessRow | undefined
  ): void {
    this.noteOwnedWorkloadWatcher(completion)
    void this.surveyOwnedDescendants(this.launchReaper, watcher)
  }

  refreshOwnedDescendants(
    watcher: ProviderProcessRow | undefined,
    reaperLive: boolean
  ): Promise<void> {
    return reaperLive ? this.surveyOwnedDescendants(this.launchReaper, watcher) : Promise.resolve()
  }

  /**
   * Linux and macOS `group-absent` is the watcher's own descendant sweep. Other platforms emit
   * that frame without one, and `group-unverifiable` is never reused as a later answer.
   */
  noteOwnedWorkloadWatcher(
    completion: ProviderControlCompletion | undefined,
    platform: NodeJS.Platform = process.platform
  ): void {
    if (completion !== 'group-absent') {
      return
    }
    if (platform === 'linux' || platform === 'darwin') {
      this.watcherProvedEmpty = true
    }
  }

  /** Fresh subreaper listing. A failed or partial walk keeps any identities it did capture. */
  surveyOwnedDescendants(
    reaper: ProviderProcessRow | undefined,
    watcher: ProviderProcessRow | undefined,
    deps?: SubreaperCensusDeps
  ): Promise<void> {
    const run = (): Promise<void> => this.surveyOnce(reaper, watcher, deps).catch(() => {})
    this.descendantSurveys = this.descendantSurveys.then(run, run)
    return this.descendantSurveys
  }

  async ownedDescendantCensus(): Promise<OwnedDescendantCensus> {
    await this.descendantSurveys
    // After the subreaper exits, an unlistable tool cannot be told from any other process.
    if (!this.watcherProvedEmpty && !this.descendantWalkComplete) {
      return { observed: false }
    }
    return { observed: true, descendants: [...this.capturedDescendants] }
  }

  private async surveyOnce(
    reaper: ProviderProcessRow | undefined,
    watcher: ProviderProcessRow | undefined,
    deps?: SubreaperCensusDeps
  ): Promise<void> {
    if (!reaper && this.launchGate) {
      await this.launchGate
    }
    const anchor = reaper ?? this.launchReaper
    if (!anchor) {
      return
    }
    const walk = await enumerateSubreaperDescendants(anchor, watcher, deps)
    if (!walk) {
      return
    }
    for (const row of walk.descendants) {
      if (!this.capturedDescendants.some((existing) => sameOwnedProcess(existing, row))) {
        this.capturedDescendants.push(row)
      }
    }
    if (walk.complete) {
      this.descendantWalkComplete = true
    }
  }
}

type FaultOwnershipDeps = {
  readTable?: ProcessTableReader
  readProcessRow?: ProviderProcessRowReader
  sendSignal?: SignalSender
}

/** Capture while P still owns its children; fd6 EOF alone does not reserve its PID. */
export async function terminateProviderFaultDescendants(
  identity: ProviderGroupIdentity,
  deps: FaultOwnershipDeps = {}
): Promise<DescendantTreeVerdict> {
  const expected = identity.leader
  const readRow = deps.readProcessRow ?? readPosixProcessRow
  const readTable = deps.readTable ?? readProcessTable
  let rootRetired = false
  let readSequence = 0
  let ownedPids: ReadonlySet<number> = new Set()
  const matchesRoot = (row: ProcessRowRead, capturedAtMs: number): boolean =>
    row !== null &&
    row !== 'unverifiable' &&
    sameProviderProcess(expected, row) &&
    (expected.startResolution !== 'second' ||
      hasUnambiguousStartTime(expected.startedAt, capturedAtMs))
  const ownedTable: ProcessTableReader = async (timeoutMs) => {
    const sequence = ++readSequence
    const before = rootRetired ? null : await readRow(expected.pid, expected.startResolution)
    if (before === 'unverifiable') {
      throw new Error('Provider ownership is unreadable')
    }
    if (sequence === 1 && !matchesRoot(before, Date.now())) {
      return { rows: [], capturedAtMs: Date.now() }
    }
    const capture = await readTable(timeoutMs)
    const roots = capture.rows.filter((row) => row.pid === expected.pid)
    const root = roots.length === 1 ? roots[0] : undefined
    const after = rootRetired ? null : await readRow(expected.pid, expected.startResolution)
    if (after === 'unverifiable') {
      throw new Error('Provider ownership is unreadable')
    }
    const expectedStart =
      expected.startResolution === 'microsecond'
        ? Number(expected.startedAt.split(':')[1]) * 1_000
        : Date.parse(expected.startedAt)
    const matchesTable =
      root?.pgid === identity.pgid &&
      Number.isFinite(Date.parse(root.startedAt)) &&
      (expected.startResolution === 'clock-tick' ||
        Math.floor(Date.parse(root.startedAt) / 1_000) === Math.floor(expectedStart / 1_000))
    if (
      !matchesRoot(before, capture.capturedAtMs) ||
      !matchesRoot(after, capture.capturedAtMs) ||
      !matchesTable
    ) {
      rootRetired = true
      // Retained descendants remain usable; a recycled root can never re-authorize ancestry.
      return { ...capture, rows: capture.rows.filter((row) => row.pid !== expected.pid) }
    }
    if (sequence === readSequence) {
      ownedPids =
        collectDescendantRows(expected.pid, capture.rows, capture.capturedAtMs).reDerivedPids ??
        new Set()
    }
    return capture
  }
  // The table keeps its own budget; the two bounded identity reads surround it.
  ownedTable.deadlineAllowanceMs = (timeoutMs) =>
    2 * PROCESS_ROW_TIMEOUT_MS + (readTable.deadlineAllowanceMs?.(timeoutMs) ?? 0)
  const snapshot = await captureDescendantSnapshot(expected.pid, { readTable: ownedTable })
  if (!snapshot?.root || rootRetired) {
    return 'unverifiable'
  }
  // W must survive to finish the independent group stop, including after H disappears.
  snapshot.descendants = snapshot.descendants.filter((row) => row.pid !== identity.watcher.pid)
  if (snapshot.descendants.length === 0) {
    return 'exited'
  }
  const targets = new Map(snapshot.descendants.map((row) => [row.pid, row]))
  const sendSignal = deps.sendSignal ?? sendDescendantSignal
  const needsAncestry = snapshot.descendants.some(
    (row) => !hasUnambiguousStartIdentity(row, snapshot.capturedAtMs)
  )
  // Fault parity: finish owned tools before EOF/TERM can remove the last ancestry anchor.
  return terminateDescendantSnapshotWithVerdict(snapshot, {
    readTable: needsAncestry ? ownedTable : readTable,
    sendSignal: (pid, signal) => {
      const row = targets.get(pid)
      if (
        row &&
        (hasUnambiguousStartIdentity(row, snapshot.capturedAtMs) ||
          (!rootRetired && ownedPids.has(pid)))
      ) {
        sendSignal(pid, signal)
      }
    },
    requireIdentityBeforeSignal: true,
    graceMs: 0,
    keepAlive: true
  })
}
