import { describe, it, expect } from 'vitest'
import type { StoredRun } from '@noetaris/harness'
import { newestWithRequest } from './find-request.js'

function makeRun(version: number, requestId?: string): StoredRun {
  return {
    agentId: 'a1',
    runId: `run-${version}`,
    sessionId: 's1',
    version,
    startedAt: '2026-01-01T00:00:00.000Z',
    settledAt: '2026-01-01T00:01:00.000Z',
    phase: 'completed',
    initialState: {},
    finalState: { v: version },
    ...(requestId !== undefined ? { requestId } : {}),
  }
}

describe('newestWithRequest', () => {
  it('returns the newest run carrying the requestId, not the first', () => {
    const runs = [makeRun(0, 'r1'), makeRun(1, 'r1'), makeRun(2, 'r2')]

    expect(newestWithRequest(runs, 'r1')).toBe(runs[1])
  })

  it('returns null when no run carries the requestId', () => {
    const runs = [makeRun(0), makeRun(1, 'r2')]

    expect(newestWithRequest(runs, 'r1')).toBeNull()
  })

  it('returns null for an empty history', () => {
    expect(newestWithRequest([], 'r1')).toBeNull()
  })
})
