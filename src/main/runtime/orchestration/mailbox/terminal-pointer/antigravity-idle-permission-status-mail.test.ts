import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(60)
const BLOCKED = '\x1b]7501;state=blocked:kind=permission:app=antigravity\x07'

function composer(): string {
  return `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[21;1H${RULE}\r\n>\r\n${RULE}\r\n? for shortcuts\x1b[22;2H`
}

function permissionDialog(): string {
  const rows = [
    'Command',
    RULE,
    'Run this command?',
    '> 1. Yes, run command',
    '  2. No, cancel',
    'esc to cancel'
  ]
  return `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[20;1H${rows.join('\r\n')}`
}

it('delivers mail to an idle agy composer while a stale blocked report still says permission', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-stale-permission-idle-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    runtime.onPtyData(PTY_ID, BLOCKED, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(500)
    expect(runtime['ptysById'].get(PTY_ID)?.lastAgentStatus).toBe('permission')

    const run = createBoundRun(db, 'Idle agy with a stale permission report')
    const message = insertDirectRunMessage(db, run.id, 'Worker finished')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('keeps holding mail when the blocked report matches a permission dialog on screen', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-live-permission-dialog-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, `${permissionDialog()}${BLOCKED}`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(runtime['ptysById'].get(PTY_ID)?.lastAgentStatus).toBe('permission')

    const run = createBoundRun(db, 'agy permission dialog still open')
    const message = insertDirectRunMessage(db, run.id, 'Do not answer the dialog')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})
