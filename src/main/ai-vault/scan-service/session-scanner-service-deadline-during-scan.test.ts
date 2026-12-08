import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import { AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS } from './session-scanner-service-request-deadline'
import { AI_VAULT_SERVICE_PROTOCOL_VERSION } from './session-scanner-service-protocol'

class FakeChild extends EventEmitter {
  readonly sent: unknown[] = []
  readonly stderr = Object.assign(new EventEmitter(), { setEncoding: () => undefined })
  killed = false

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message)
    callback?.(null)
    return true
  }

  kill(): boolean {
    this.killed = true
    return true
  }

  unref(): this {
    return this
  }
}

function fakeProcess(child: FakeChild): ChildProcess {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stand-in implements the ChildProcess subset read by AiVaultScannerServiceClient.
  return child as unknown as ChildProcess
}

afterEach(() => {
  vi.useRealTimers()
})

describe('interactive deadline while a scan is in flight', () => {
  it('keeps the scanning child until the scan settles, then applies a fresh 15s deadline', async () => {
    vi.useFakeTimers()
    const children: FakeChild[] = []
    const client = new AiVaultScannerServiceClient({
      processFactory: () => {
        const child = new FakeChild()
        children.push(child)
        return fakeProcess(child)
      },
      init: () => ({ sessionParseCache: null, sessionSearch: null }),
      idleTimeoutMs: 60_000
    })

    let scanState: 'pending' | 'resolved' | 'rejected' = 'pending'
    const scan = client.request({ type: 'request', operation: 'scan', options: {} }).then(
      () => {
        scanState = 'resolved'
      },
      () => {
        scanState = 'rejected'
      }
    )
    let promptState: 'pending' | 'resolved' | 'rejected' = 'pending'
    const prompt = client
      .request({
        type: 'request',
        operation: 'firstPrompt',
        request: { agent: 'claude', filePath: '/tmp/session.jsonl' }
      })
      .then(
        () => {
          promptState = 'resolved'
        },
        (error: Error) => {
          promptState = 'rejected'
          return error
        }
      )

    const child = children[0]!
    child.emit('message', {
      type: 'ready',
      protocol: AI_VAULT_SERVICE_PROTOCOL_VERSION,
      pid: 41
    })
    await Promise.resolve()

    expect(child.sent).toContainEqual({
      id: 1,
      type: 'request',
      operation: 'scan',
      options: {}
    })
    expect(child.sent).toContainEqual({
      id: 2,
      type: 'request',
      operation: 'firstPrompt',
      request: { agent: 'claude', filePath: '/tmp/session.jsonl' }
    })

    await vi.advanceTimersByTimeAsync(AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS)

    expect(child.sent).not.toContainEqual({ type: 'shutdown' })
    expect(child.killed).toBe(false)
    expect(children).toHaveLength(1)
    expect(scanState).toBe('pending')
    expect(promptState).toBe('pending')

    child.emit('message', {
      type: 'result',
      id: 1,
      operation: 'scan',
      value: {
        result: { sessions: [], issues: [], scannedAt: '2026-01-01T00:00:00.000Z' },
        durationMs: 20_000,
        work: null
      }
    })
    await scan
    expect(scanState).toBe('resolved')

    await vi.advanceTimersByTimeAsync(AI_VAULT_SERVICE_INTERACTIVE_TIMEOUT_MS - 1)
    expect(child.sent).not.toContainEqual({ type: 'shutdown' })
    expect(promptState).toBe('pending')

    await vi.advanceTimersByTimeAsync(1)
    const promptError = await prompt
    expect(promptState).toBe('rejected')
    expect(promptError).toEqual(new Error('AI Vault service timed out after 15000ms.'))
    expect(child.sent).toContainEqual({ type: 'shutdown' })
    expect(children).toHaveLength(1)

    client.dispose()
  })
})
