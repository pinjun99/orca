import { readFile } from 'node:fs/promises'
import { sameProviderProcess, type ProviderGroupIdentity } from './provider-group-orphan-guard'
import {
  readPosixProcessRow,
  type ProviderProcessRow,
  type ProviderProcessRowReader
} from './provider-process-row-read'

const MAX_OWNED_DESCENDANTS = 4_096

export type SubreaperCensusDeps = {
  readProcessRow?: ProviderProcessRowReader
  readChildren?: (pid: number) => Promise<readonly number[] | null>
  /** False for a zombie or an exited reaper: its children have already been reparented. */
  reaperHoldsChildren?: (pid: number) => Promise<boolean>
  platform?: NodeJS.Platform
}

export type SubreaperWalk = {
  /** True only when the live subreaper's children were listed twice without a gap. */
  readonly complete: boolean
  readonly descendants: readonly ProviderProcessRow[]
}

type WalkPass = { ok: boolean; found: ProviderProcessRow[] }

/** The launch parent on Linux. Undefined when this host has no subreaper to anchor a later recheck. */
export async function readLaunchReaperRow(
  pid: number | undefined
): Promise<ProviderProcessRow | undefined> {
  if (process.platform !== 'linux' || pid === undefined) {
    return undefined
  }
  const row = await readPosixProcessRow(pid).catch(() => 'unverifiable' as const)
  return row && row !== 'unverifiable' ? row : undefined
}

/**
 * Lists processes the Linux subreaper has adopted. Null when the anchor is already gone:
 * it exits without waiting for those tools, so a missing list is not an empty tree.
 */
export async function enumerateSubreaperDescendants(
  reaper: ProviderProcessRow,
  watcher: ProviderGroupIdentity['watcher'] | undefined,
  deps: SubreaperCensusDeps = {}
): Promise<SubreaperWalk | null> {
  if ((deps.platform ?? process.platform) !== 'linux') {
    return null
  }
  const readRow = deps.readProcessRow ?? readPosixProcessRow
  const readChildren = deps.readChildren ?? readLinuxTaskChildren
  const holds = deps.reaperHoldsChildren ?? linuxReaperHoldsChildren
  if (!(await holds(reaper.pid))) {
    return null
  }
  const before = await readRow(reaper.pid, reaper.startResolution)
  if (!before || before === 'unverifiable' || !sameProviderProcess(reaper, before)) {
    return null
  }
  const first = await walkReaperChildren(reaper.pid, watcher, readRow, readChildren)
  const second = await walkReaperChildren(reaper.pid, watcher, readRow, readChildren)
  const descendants = mergeOwnedRows(first.found, second.found)
  if (!(await holds(reaper.pid))) {
    return { complete: false, descendants }
  }
  const after = await readRow(reaper.pid, reaper.startResolution)
  if (!after || after === 'unverifiable' || !sameProviderProcess(reaper, after)) {
    return { complete: false, descendants }
  }
  return { complete: first.ok && second.ok, descendants }
}

function parseLinuxProcState(stat: string): string | null {
  const marker = stat.lastIndexOf(') ')
  if (marker === -1) {
    return null
  }
  const state = stat.slice(marker + 2).split(' ')[0]
  return state ? state : null
}

function parseTaskChildren(text: string): readonly number[] | null {
  const tokens = text.trim().split(/\s+/).filter(Boolean)
  const pids: number[] = []
  for (const token of tokens) {
    if (!/^[1-9]\d*$/.test(token)) {
      return null
    }
    const pid = Number(token)
    if (!Number.isSafeInteger(pid)) {
      return null
    }
    pids.push(pid)
  }
  return pids
}

export function sameOwnedProcess(left: ProviderProcessRow, right: ProviderProcessRow): boolean {
  return (
    left.pid === right.pid &&
    left.startedAt === right.startedAt &&
    left.startResolution === right.startResolution
  )
}

async function readLinuxTaskChildren(pid: number): Promise<readonly number[] | null> {
  try {
    return parseTaskChildren(await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8'))
  } catch {
    return null
  }
}

async function linuxReaperHoldsChildren(pid: number): Promise<boolean> {
  try {
    const state = parseLinuxProcState(await readFile(`/proc/${pid}/stat`, 'utf8'))
    return state !== null && state !== 'Z' && state !== 'X'
  } catch {
    return false
  }
}

async function walkReaperChildren(
  reaperPid: number,
  watcher: ProviderGroupIdentity['watcher'] | undefined,
  readRow: ProviderProcessRowReader,
  readChildren: (pid: number) => Promise<readonly number[] | null>
): Promise<WalkPass> {
  const found: ProviderProcessRow[] = []
  const seen = new Set<number>([reaperPid])
  const queue = [reaperPid]
  while (queue.length > 0) {
    const pid = queue.shift()
    if (pid === undefined) {
      break
    }
    const children = await readChildren(pid)
    if (!children) {
      return { ok: false, found }
    }
    for (const child of children) {
      if (seen.has(child)) {
        continue
      }
      seen.add(child)
      if (found.length >= MAX_OWNED_DESCENDANTS) {
        return { ok: false, found }
      }
      const row = await readRow(child, 'clock-tick')
      if (row === 'unverifiable') {
        return { ok: false, found }
      }
      if (!row) {
        // It exited mid-walk, so a child it forked is not on the list just read.
        return { ok: false, found }
      }
      if (watcher && sameProviderProcess(watcher, row)) {
        continue
      }
      found.push(row)
      queue.push(child)
    }
  }
  return { ok: true, found }
}

function mergeOwnedRows(
  left: readonly ProviderProcessRow[],
  right: readonly ProviderProcessRow[]
): ProviderProcessRow[] {
  const merged: ProviderProcessRow[] = []
  for (const row of [...left, ...right]) {
    if (!merged.some((existing) => sameOwnedProcess(existing, row))) {
      merged.push(row)
    }
  }
  return merged
}
