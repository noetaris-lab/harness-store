import { describe, it, expect } from 'vitest'
import type { StoredRun, ForkCursor, Lease, SessionStore } from '@noetaris/harness'
import { InMemorySessionStore } from './in-memory-session-store.js'
import { BranchNotFoundError, ConcurrentModificationError } from '../errors.js'

function makeForkCursor(): ForkCursor {
  return {
    kind: 'fork',
    fork: 'review',
    branches: [
      {
        name: 'credit',
        status: 'paused',
        state: { creditScore: null, $interrupt: { interruptId: '$auto:credit:0', prompt: 'need input' } },
        cursor: 'checkCredit',
        touchedKeys: [],
      },
      {
        name: 'fraud',
        status: 'done',
        state: { fraudFlag: false },
        touchedKeys: ['fraudFlag'],
      },
    ],
  }
}

function makeRun(overrides: Partial<StoredRun> = {}): StoredRun {
  return {
    agentId: 'a1',
    runId: 'run-default',
    sessionId: 's-default',
    version: 0,
    startedAt: new Date().toISOString(),
    settledAt: new Date().toISOString(),
    phase: 'completed',
    initialState: {},
    finalState: {},
    ...overrides,
  }
}

describe('InMemorySessionStore', () => {

  describe('load', () => {

    it('returns null when no run has been saved for the session', async () => {
      // arrange
      const store = new InMemorySessionStore()

      // act
      const result = await store.load('a1', 's1')

      // assert
      expect(result).toBeNull()
    })

    it('returns the saved run when the session exists', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const result = await store.load('a1', 's1')

      // assert
      expect(result).toEqual(r1)
    })

    it('returns the most recently saved run when multiple runs exist', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0 })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's1', version: 1 })
      await store.save('a1', 's1', r1)
      await store.save('a1', 's1', r2)

      // act
      const result = await store.load('a1', 's1')

      // assert
      expect(result).toEqual(r2)
    })

    it('returns null for a different session after another session is saved', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const s2Result = await store.load('a1', 's2')
      const s1Result = await store.load('a1', 's1')

      // assert
      expect(s2Result).toBeNull()
      expect(s1Result).toEqual(r1)
    })

  })

  describe('save', () => {

    it('persists a run so that load returns it', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })

      // act
      await store.save('a1', 's1', r1)

      // assert
      expect(await store.load('a1', 's1')).toEqual(r1)
    })

    it('appends both runs to history in insertion order', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0 })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's1', version: 1 })
      await store.save('a1', 's1', r1)
      await store.save('a1', 's1', r2)

      // act
      const history = await store.loadHistory('a1', 's1')

      // assert
      expect(history).toHaveLength(2)
      expect(history[0]).toEqual(r1)
      expect(history[1]).toEqual(r2)
    })

    it('does not affect other sessions', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const result = await store.load('a1', 's2')

      // assert
      expect(result).toBeNull()
    })

    it('throws ConcurrentModificationError when version skips (0 → 2 without 1)', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0 })
      await store.save('a1', 's1', r1)
      const stale = makeRun({ runId: 'run-b', sessionId: 's1', version: 2 })

      // act + assert
      await expect(store.save('a1', 's1', stale)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

    it('throws ConcurrentModificationError when writing version 0 to a session that already has version 0', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0 })
      await store.save('a1', 's1', r1)
      const duplicate = makeRun({ runId: 'run-b', sessionId: 's1', version: 0 })

      // act + assert
      await expect(store.save('a1', 's1', duplicate)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

    it('throws ConcurrentModificationError with correct sessionId, attemptedVersion, storedVersion', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 'sess-x', version: 0 })
      await store.save('a1', 'sess-x', r1)
      const stale = makeRun({ runId: 'run-b', sessionId: 'sess-x', version: 0 })

      // act + assert
      const err = await store.save('a1', 'sess-x', stale).catch(e => e)
      expect(err).toBeInstanceOf(ConcurrentModificationError)
      expect((err as ConcurrentModificationError).sessionId).toBe('sess-x')
      expect((err as ConcurrentModificationError).attemptedVersion).toBe(0)
      expect((err as ConcurrentModificationError).storedVersion).toBe(0)
    })

    it('throws ConcurrentModificationError when first write uses version > 0 (no prior record)', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 1 })

      // act + assert
      await expect(store.save('a1', 's1', r1)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

  })

  describe('loadHistory', () => {

    it('returns an empty array when no runs have been saved', async () => {
      // arrange
      const store = new InMemorySessionStore()

      // act
      const result = await store.loadHistory('a1', 's1')

      // assert
      expect(result).toEqual([])
    })

    it('returns a single-element array after one save', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const result = await store.loadHistory('a1', 's1')

      // assert
      expect(result).toEqual([r1])
    })

    it('returns all runs in insertion order oldest first', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0 })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's1', version: 1 })
      const r3 = makeRun({ runId: 'run-c', sessionId: 's1', version: 2 })
      await store.save('a1', 's1', r1)
      await store.save('a1', 's1', r2)
      await store.save('a1', 's1', r3)

      // act
      const result = await store.loadHistory('a1', 's1')

      // assert
      expect(result).toEqual([r1, r2, r3])
    })

    it('mutations to the returned array do not affect the store internal history', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const first = await store.loadHistory('a1', 's1')
      first.push(r2)
      const second = await store.loadHistory('a1', 's1')

      // assert
      expect(second).toEqual([r1])
    })

    it('does not include runs from other sessions', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's2' })
      await store.save('a1', 's1', r1)
      await store.save('a1', 's2', r2)

      // act
      const result = await store.loadHistory('a1', 's1')

      // assert
      expect(result).toEqual([r1])
    })

  })

  describe('branch', () => {

    it('throws BranchNotFoundError when the session has no history', async () => {
      // arrange
      const store = new InMemorySessionStore()

      // act
      const result = store.branch('a1', 's1', 'run-x')

      // assert
      await expect(result).rejects.toThrow(BranchNotFoundError)
    })

    it('throws BranchNotFoundError when session exists but runId is not in history', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1' })
      await store.save('a1', 's1', r1)

      // act
      const result = store.branch('a1', 's1', 'run-b')

      // assert
      await expect(result).rejects.toThrow(BranchNotFoundError)
      expect(await store.loadHistory('a1', 's1')).toEqual([r1])
    })

    it('returns a new UUID v4 string different from the source session ID', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 42 } })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')

      // assert
      expect(newSessionId).not.toBe('s1')
      expect(newSessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    })

    it('new session is seeded with source finalState and phase paused', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 42 } })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const loaded = await store.load('a1', newSessionId)

      // assert
      expect(loaded).not.toBeNull()
      expect(loaded!.finalState).toEqual({ x: 42 })
      expect(loaded!.phase).toBe('paused')
    })

    it('new session StoredRun has the correct sessionId and a distinct runId', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 42 } })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const loaded = await store.load('a1', newSessionId)

      // assert
      expect(loaded!.sessionId).toBe(newSessionId)
      expect(loaded!.runId).not.toBe('run-a')
    })

    it('new session appears in its own history with length 1 and correct fields', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 42 } })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const history = await store.loadHistory('a1', newSessionId)

      // assert
      expect(history).toHaveLength(1)
      expect(history[0]!.sessionId).toBe(newSessionId)
      expect(history[0]!.finalState).toEqual({ x: 42 })
    })

    it('source session is unchanged after a successful branch', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 1 } })
      await store.save('a1', 's1', r1)

      // act
      await store.branch('a1', 's1', 'run-a')
      const sourceHistory = await store.loadHistory('a1', 's1')
      const sourceLatest = await store.load('a1', 's1')

      // assert
      expect(sourceHistory).toEqual([r1])
      expect(sourceLatest).toEqual(r1)
    })

    it('branches from the correct run when multiple runs are in history', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', version: 0, finalState: { x: 1 } })
      const r2 = makeRun({ runId: 'run-b', sessionId: 's1', version: 1, finalState: { x: 99 } })
      await store.save('a1', 's1', r1)
      await store.save('a1', 's1', r2)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const loaded = await store.load('a1', newSessionId)

      // assert
      expect(loaded!.finalState).toEqual({ x: 1 })
    })

    it('synthetic record has initialState equal to finalState', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: { x: 42 } })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const loaded = await store.load('a1', newSessionId)

      // assert
      expect(loaded!.initialState).toEqual(loaded!.finalState)
      expect(loaded!.initialState).toEqual({ x: 42 })
    })

    it('synthetic record has non-empty ISO 8601 startedAt and settledAt timestamps', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const r1 = makeRun({ runId: 'run-a', sessionId: 's1', finalState: {} })
      await store.save('a1', 's1', r1)

      // act
      const newSessionId = await store.branch('a1', 's1', 'run-a')
      const loaded = await store.load('a1', newSessionId)

      // assert
      expect(loaded!.startedAt).toBeTruthy()
      expect(loaded!.settledAt).toBeTruthy()
      expect(() => new Date(loaded!.startedAt).toISOString()).not.toThrow()
      expect(() => new Date(loaded!.settledAt).toISOString()).not.toThrow()
    })

  })

  describe('fork/join step persistence (Phase 8)', () => {

    it('round-trips a paused ForkCursor step, including nested branch state/cursor/touchedKeys', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const forkCursor = makeForkCursor()
      const paused = makeRun({ runId: 'run-a', sessionId: 's1', version: 0, phase: 'paused', step: forkCursor })

      // act
      await store.save('a1', 's1', paused)
      const loaded = await store.load('a1', 's1')

      // assert
      expect(loaded!.phase).toBe('paused')
      expect(loaded!.step).toEqual(forkCursor)
    })

    it('a fork that resumes to completion round-trips as a plain-string-free, completed record', async () => {
      // arrange
      const store = new InMemorySessionStore()
      const forkCursor = makeForkCursor()
      const paused = makeRun({ runId: 'run-a', sessionId: 's1', version: 0, phase: 'paused', step: forkCursor })
      await store.save('a1', 's1', paused)
      const completed = makeRun({
        runId: 'run-b', sessionId: 's1', version: 1, phase: 'completed', signal: 'done',
        finalState: { creditScore: 700, fraudFlag: false },
      })

      // act
      await store.save('a1', 's1', completed)
      const loaded = await store.load('a1', 's1')

      // assert
      expect(loaded!.phase).toBe('completed')
      expect(loaded!.step).toBeUndefined()
      expect(loaded!.finalState).toEqual({ creditScore: 700, fraudFlag: false })
    })

  })

  describe('public API exports via index', () => {

    it('InMemorySessionStore is exported and has all four interface methods', async () => {
      // arrange
      const { InMemorySessionStore: ExportedStore } = await import('../index.js')
      const store = new ExportedStore()

      // act / assert
      expect(typeof store.load).toBe('function')
      expect(typeof store.save).toBe('function')
      expect(typeof store.loadHistory).toBe('function')
      expect(typeof store.branch).toBe('function')
    })

    it('BranchNotFoundError is exported with correct name and message', async () => {
      // arrange
      const { BranchNotFoundError: ExportedError } = await import('../index.js')
      const err = new ExportedError('s1', 'run-x')

      // act / assert
      expect(err.name).toBe('BranchNotFoundError')
      expect(err.message).toContain('s1')
      expect(err.message).toContain('run-x')
    })

  })

})

describe('InMemorySessionStore — branch seed references', () => {
  it('points the seed at a source run with a carrier, and gives the seed no carrier or step', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', carrier: { tp: 'tp-a' } }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'run-a'))

    // assert
    expect(seed!.branchedFrom).toEqual({ sessionId: 's1', runId: 'run-a', carrier: { tp: 'tp-a' } })
    expect('carrier' in seed!).toBe(false)
    expect('step' in seed!).toBe(false)
  })

  it('points the seed at a source run without a carrier, with no carrier key', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1' }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'run-a'))

    // assert
    expect(seed!.branchedFrom).toEqual({ sessionId: 's1', runId: 'run-a' })
    expect('carrier' in seed!.branchedFrom!).toBe(false)
  })

  it('branching a seed points the new seed at the run the first seed came from', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', carrier: { tp: 'tp-a' } }))
    const s2 = await store.branch('a1', 's1', 'run-a')
    const s2Seed = await store.load('a1', s2)

    // act
    const s3Seed = await store.load('a1', await store.branch('a1', s2, s2Seed!.runId))

    // assert
    expect(s3Seed!.branchedFrom).toEqual(s2Seed!.branchedFrom)
    expect(s3Seed!.branchedFrom).toEqual({ sessionId: 's1', runId: 'run-a', carrier: { tp: 'tp-a' } })
  })

  it('branching a seed that has no branchedFrom gives a seed with no branchedFrom', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'old-seed', sessionId: 's1', phase: 'paused' }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'old-seed'))

    // assert
    expect('branchedFrom' in seed!).toBe(false)
  })

  it('with two records of the same runId, branches from the last', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 0, phase: 'paused', step: 'ask', finalState: { answered: false } }))
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 1, phase: 'paused', step: 'ask', finalState: { answered: true } }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'run-a'))

    // assert
    expect(seed!.finalState).toEqual({ answered: true })
  })
})

describe('InMemorySessionStore — findRequest', () => {
  it('returns the newest run of a request, for an older and for the latest request', async () => {
    // arrange
    const store = new InMemorySessionStore()
    const v0 = makeRun({ agentId: 'a1', sessionId: 'im-find-1', runId: 'run-0', version: 0, phase: 'paused', step: 'ask', requestId: 'r1' })
    const v1 = makeRun({ agentId: 'a1', sessionId: 'im-find-1', runId: 'run-1', version: 1, phase: 'completed', finalState: { done: true }, requestId: 'r1' })
    const v2 = makeRun({ agentId: 'a1', sessionId: 'im-find-1', runId: 'run-2', version: 2, phase: 'completed', requestId: 'r2' })
    await store.save('a1', 'im-find-1', v0)
    await store.save('a1', 'im-find-1', v1)
    await store.save('a1', 'im-find-1', v2)

    // act
    const older = await store.findRequest('a1', 'im-find-1', 'r1')
    const newest = await store.findRequest('a1', 'im-find-1', 'r2')

    // assert
    expect(older).toEqual(v1)
    expect(newest).toEqual(v2)
  })

  it('returns null for an unknown session, and never a run of another session or agent', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 'im-find-other', makeRun({ agentId: 'a1', sessionId: 'im-find-other', version: 0, requestId: 'r1' }))
    await store.save('a2', 'im-find-2', makeRun({ agentId: 'a2', sessionId: 'im-find-2', version: 0, requestId: 'r1' }))

    // act + assert
    expect(await store.findRequest('a1', 'im-find-unknown', 'r1')).toBeNull()
    expect(await store.findRequest('a1', 'im-find-2', 'r1')).toBeNull()
  })

  it('finds nothing in a session branched from a run with a requestId', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 'im-find-src', makeRun({ agentId: 'a1', sessionId: 'im-find-src', runId: 'src-run', version: 0, requestId: 'r1' }))

    // act
    const branched = await store.branch('a1', 'im-find-src', 'src-run')

    // assert
    expect(await store.findRequest('a1', branched, 'r1')).toBeNull()
  })
})

describe('InMemorySessionStore — branch on a run with several rows', () => {
  it('seeds from a last row in phase running: paused, no step, its state, branchedFrom the run', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 0, phase: 'running', step: 'b', finalState: { n: 1 }, carrier: { tp: 'tp-a' } }))
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 1, phase: 'running', step: 'c', finalState: { n: 2 }, carrier: { tp: 'tp-a' } }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'run-a'))

    // assert
    expect(seed!.phase).toBe('paused')
    expect('step' in seed!).toBe(false)
    expect(seed!.finalState).toEqual({ n: 2 })
    expect(seed!.branchedFrom).toEqual({ sessionId: 's1', runId: 'run-a', carrier: { tp: 'tp-a' } })
  })

  it('ignores the rows of a later run', async () => {
    // arrange
    const store = new InMemorySessionStore()
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 0, phase: 'running', step: 'b', finalState: { n: 1 } }))
    await store.save('a1', 's1', makeRun({ runId: 'run-a', sessionId: 's1', version: 1, phase: 'completed', finalState: { n: 2 } }))
    await store.save('a1', 's1', makeRun({ runId: 'run-b', sessionId: 's1', version: 2, phase: 'completed', finalState: { n: 3 } }))

    // act
    const seed = await store.load('a1', await store.branch('a1', 's1', 'run-a'))

    // assert
    expect(seed!.finalState).toEqual({ n: 2 })
  })
})

describe('InMemorySessionStore — save options', () => {
  it('saves when given a lease, since it has no claims to check it against', async () => {
    // arrange
    const store: SessionStore = new InMemorySessionStore()
    const lease: Lease = { expiresAt: 0, agentId: 'a1', sessionId: 's1', token: { nonce: 'any' } }
    const run = makeRun({ sessionId: 's1', version: 0 })

    // act
    await store.save('a1', 's1', run, { lease })

    // assert
    expect(await store.load('a1', 's1')).toEqual(run)
  })
})

describe('InMemorySessionStore — the error in the state', () => {
  /** What `@noetaris/harness` writes into `state.$error`: a plain copy of the thrown error. */
  const errorInState = {
    name: 'QuotaError',
    message: 'quota used up',
    stack: 'QuotaError: quota used up\n    at call (file:///app/steps.js:10:9)',
    code: 'E_QUOTA',
    status: 429,
    request: { url: '/v1/x', retries: [1, 2] },
    cause: { name: 'RangeError', message: 'socket closed', stack: 'RangeError: socket closed\n    at read (node:net:1:1)' },
  }

  it('loads $error with the name, message, stack, fields and cause it was saved with', async () => {
    // arrange
    const store = new InMemorySessionStore()
    const run = makeRun({ sessionId: 'err-1', phase: 'paused', step: 'recover', signal: '$interrupt', finalState: { note: 'x', $error: errorInState } })

    // act
    await store.save('a1', 'err-1', run)
    const loaded = await store.load('a1', 'err-1')

    // assert
    expect(loaded?.finalState['$error']).toEqual(errorInState)
  })
})
