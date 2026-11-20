import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, rm, readFile, readdir, access, writeFile, chmod, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { StoredRun, ForkCursor, Lease, SessionStore } from '@noetaris/harness'
import { LocalFileSessionStore } from './local-file-session-store.js'
import { ConcurrentModificationError } from '../errors.js'
import { BranchNotFoundError } from '../errors.js'
import { LocalFileSessionStore as IndexLocalFileSessionStore } from '../index.js'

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

function makeRun(overrides: Partial<StoredRun & { agentId: string }> = {}): StoredRun {
  return {
    agentId: 'agent-default',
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

/** Every path under `base`, relative, directories ending in '/'. */
async function tree(base: string): Promise<string[]> {
  const entries = await readdir(base, { recursive: true, withFileTypes: true })
  return entries.map(e => join(e.parentPath, e.name).slice(base.length + 1) + (e.isDirectory() ? '/' : '')).sort()
}

let tmpDir: string

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'lfss-test-'))
})

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

describe('LocalFileSessionStore', () => {

  describe('file path construction', () => {

    it('uses the path pattern {dir}/{agentId}/{sessionId}.jsonl', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'myAgent', sessionId: 'abc123' })
      await store.save('myAgent', 'abc123', r1)

      // act
      const exists = await access(join(tmpDir, 'myAgent', 'abc123.jsonl')).then(() => true).catch(() => false)

      // assert
      expect(exists).toBe(true)
    })

    it('normalizes trailing slash on dir (no double slash in path)', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir + '/' })
      const r1 = makeRun({ agentId: 'myAgent', sessionId: 'abc123-slash' })
      await store.save('myAgent', 'abc123-slash', r1)

      // act
      const exists = await access(join(tmpDir, 'myAgent', 'abc123-slash.jsonl')).then(() => true).catch(() => false)

      // assert
      expect(exists).toBe(true)
    })

  })

  describe('load', () => {

    it('returns null when no file exists for the session', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })

      // act
      const result = await store.load('agentA', 'new-sess')

      // assert
      expect(result).toBeNull()
    })

    it('returns the saved run after a single save', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-2', runId: 'run-a' })
      await store.save('agentA', 'sess-2-2', r1)

      // act
      const result = await store.load('agentA', 'sess-2-2')

      // assert
      expect(result).toEqual(r1)
    })

    it('returns the most recently saved run when multiple runs exist', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-3', runId: 'run-a', version: 0 })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-3', runId: 'run-b', version: 1 })
      await store.save('agentA', 'sess-2-3', r1)
      await store.save('agentA', 'sess-2-3', r2)

      // act
      const result = await store.load('agentA', 'sess-2-3')

      // assert
      expect(result).toEqual(r2)
    })

    it('returns null for a different sessionId even when another session was saved', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-4a', runId: 'run-a' })
      await store.save('agentA', 'sess-2-4a', r1)

      // act
      const miss = await store.load('agentA', 'sess-2-4b')
      const hit = await store.load('agentA', 'sess-2-4a')

      // assert
      expect(miss).toBeNull()
      expect(hit).toEqual(r1)
    })

    it('returns null for a different agentId even when another agent\'s session was saved', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-5', runId: 'run-a' })
      await store.save('agentA', 'sess-2-5', r1)

      // act
      const miss = await store.load('agentB', 'sess-2-5')
      const hit = await store.load('agentA', 'sess-2-5')

      // assert
      expect(miss).toBeNull()
      expect(hit).toEqual(r1)
    })

    it('ignores trailing empty lines and returns the last non-empty line', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-6', runId: 'run-a', version: 0 })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-2-6', runId: 'run-b', version: 1 })
      await store.save('agentA', 'sess-2-6', r1)
      await store.save('agentA', 'sess-2-6', r2)

      // act
      const result = await store.load('agentA', 'sess-2-6')

      // assert
      expect(result).toEqual(r2)
    })

  })

  describe('save', () => {

    it('creates the session file on first save with exactly one JSON line', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-1', runId: 'run-a' })

      // act
      await store.save('agentA', 'sess-3-1', r1)

      // assert
      const content = await readFile(join(tmpDir, 'agentA', 'sess-3-1.jsonl'), 'utf8')
      const lines = content.split('\n').filter(l => l.length > 0)
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!)).toEqual(r1)
    })

    it('appends a second run to the existing file; both lines present in order', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-2', runId: 'run-a', version: 0 })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-2', runId: 'run-b', version: 1 })
      await store.save('agentA', 'sess-3-2', r1)

      // act
      await store.save('agentA', 'sess-3-2', r2)

      // assert
      const content = await readFile(join(tmpDir, 'agentA', 'sess-3-2.jsonl'), 'utf8')
      const lines = content.split('\n').filter(l => l.length > 0)
      expect(lines).toHaveLength(2)
      expect(JSON.parse(lines[0]!)).toEqual(r1)
      expect(JSON.parse(lines[1]!)).toEqual(r2)
    })

    it('serializes a full StoredRun with optional fields faithfully', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-3', runId: 'run-a', signal: 'stop', step: '3' })

      // act
      await store.save('agentA', 'sess-3-3', r1)

      // assert
      const content = await readFile(join(tmpDir, 'agentA', 'sess-3-3.jsonl'), 'utf8')
      const lines = content.split('\n').filter(l => l.length > 0)
      expect(JSON.parse(lines[0]!)).toEqual(r1)
    })

    it('throws ConcurrentModificationError when version skips (0 → 2 without 1)', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-cas-1', runId: 'run-a', version: 0 })
      await store.save('agentA', 'sess-cas-1', r1)
      const stale = makeRun({ agentId: 'agentA', sessionId: 'sess-cas-1', runId: 'run-b', version: 2 })

      // act + assert
      await expect(store.save('agentA', 'sess-cas-1', stale)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

    it('throws ConcurrentModificationError when writing version 0 to an existing session', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-cas-2', runId: 'run-a', version: 0 })
      await store.save('agentA', 'sess-cas-2', r1)
      const duplicate = makeRun({ agentId: 'agentA', sessionId: 'sess-cas-2', runId: 'run-b', version: 0 })

      // act + assert
      await expect(store.save('agentA', 'sess-cas-2', duplicate)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

    it('throws ConcurrentModificationError when first write uses version > 0 (no prior file)', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-cas-3', runId: 'run-a', version: 1 })

      // act + assert
      await expect(store.save('agentA', 'sess-cas-3', r1)).rejects.toBeInstanceOf(ConcurrentModificationError)
    })

    it('does not write to other sessions\' files', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-4a', runId: 'run-a' })
      await store.save('agentA', 'sess-3-4a', r1)

      // act
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-3-4b', runId: 'run-b' })
      await store.save('agentA', 'sess-3-4b', r2)

      // assert
      const content1 = await readFile(join(tmpDir, 'agentA', 'sess-3-4a.jsonl'), 'utf8')
      const lines1 = content1.split('\n').filter(l => l.length > 0)
      expect(lines1).toHaveLength(1)
      expect(JSON.parse(lines1[0]!)).toEqual(r1)
      const content2 = await readFile(join(tmpDir, 'agentA', 'sess-3-4b.jsonl'), 'utf8')
      const lines2 = content2.split('\n').filter(l => l.length > 0)
      expect(lines2).toHaveLength(1)
      expect(JSON.parse(lines2[0]!)).toEqual(r2)
    })

  })

  describe('loadHistory', () => {

    it('returns empty array when no file exists for the session', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })

      // act
      const result = await store.loadHistory('agentA', 'sess-4-1')

      // assert
      expect(result).toEqual([])
    })

    it('returns single-element array after one save', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-2', runId: 'run-a' })
      await store.save('agentA', 'sess-4-2', r1)

      // act
      const result = await store.loadHistory('agentA', 'sess-4-2')

      // assert
      expect(result).toEqual([r1])
    })

    it('returns all runs in insertion order with three saves', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-3', runId: 'run-a', version: 0 })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-3', runId: 'run-b', version: 1 })
      const r3 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-3', runId: 'run-c', version: 2 })
      await store.save('agentA', 'sess-4-3', r1)
      await store.save('agentA', 'sess-4-3', r2)
      await store.save('agentA', 'sess-4-3', r3)

      // act
      const result = await store.loadHistory('agentA', 'sess-4-3')

      // assert
      expect(result).toEqual([r1, r2, r3])
    })

    it('does not include runs from other sessions', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-4a', runId: 'run-a' })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-4b', runId: 'run-b' })
      await store.save('agentA', 'sess-4-4a', r1)
      await store.save('agentA', 'sess-4-4b', r2)

      // act
      const result = await store.loadHistory('agentA', 'sess-4-4a')

      // assert
      expect(result).toEqual([r1])
    })

    it('mutations to the returned array do not affect a subsequent loadHistory call', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-5', runId: 'run-a' })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-4-5', runId: 'run-b' })
      await store.save('agentA', 'sess-4-5', r1)

      // act
      const first = await store.loadHistory('agentA', 'sess-4-5')
      first.push(r2)
      const second = await store.loadHistory('agentA', 'sess-4-5')

      // assert
      expect(second).toEqual([r1])
    })

  })

  describe('branch — error cases', () => {

    it('throws BranchNotFoundError when no file exists for the session; no new file created', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const before = await readdir(tmpDir)

      // act
      const result = store.branch('agentA', 'sess-5-1', 'run-x')

      // assert
      await expect(result).rejects.toThrow(BranchNotFoundError)
      const after = await readdir(tmpDir)
      expect(after).toEqual(before)
    })

    it('throws BranchNotFoundError when session file exists but runId is absent; no new file created', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-5-2', runId: 'run-a' })
      await store.save('agentA', 'sess-5-2', r1)
      const before = await readdir(tmpDir)

      // act
      const result = store.branch('agentA', 'sess-5-2', 'run-missing')

      // assert
      await expect(result).rejects.toThrow(BranchNotFoundError)
      const after = await readdir(tmpDir)
      expect(after).toEqual(before)
    })

  })

  describe('branch — successful branch', () => {

    it('returns a new non-empty UUID v4 string different from the source session ID', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-1', runId: 'run-a', finalState: { x: 1 } })
      await store.save('agentA', 'sess-6-1', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-1', 'run-a')

      // assert
      expect(newSessionId).not.toBe('sess-6-1')
      expect(newSessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    })

    it('new session file has synthetic record with correct finalState and phase paused', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-2', runId: 'run-a', finalState: { x: 42 } })
      await store.save('agentA', 'sess-6-2', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-2', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded).not.toBeNull()
      expect(loaded!.finalState).toEqual({ x: 42 })
      expect(loaded!.phase).toBe('paused')
    })

    it('synthetic record has distinct runId and sessionId equal to newSessionId', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-3', runId: 'run-a' })
      await store.save('agentA', 'sess-6-3', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-3', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded!.sessionId).toBe(newSessionId)
      expect(loaded!.runId).not.toBe('run-a')
      expect(loaded!.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    })

    it('synthetic record preserves the agentId passed to branch', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-4', runId: 'run-a' })
      await store.save('agentA', 'sess-6-4', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-4', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded!.agentId).toBe('agentA')
    })

    it('new session appears in its own loadHistory with length 1 and correct fields', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-5', runId: 'run-a', finalState: { x: 42 } })
      await store.save('agentA', 'sess-6-5', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-5', 'run-a')
      const history = await store.loadHistory('agentA', newSessionId)

      // assert
      expect(history).toHaveLength(1)
      expect(history[0]!.sessionId).toBe(newSessionId)
      expect(history[0]!.finalState).toEqual({ x: 42 })
    })

    it('source session file is not modified after a successful branch', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-6', runId: 'run-a' })
      await store.save('agentA', 'sess-6-6', r1)

      // act
      await store.branch('agentA', 'sess-6-6', 'run-a')
      const sourceHistory = await store.loadHistory('agentA', 'sess-6-6')
      const sourceLatest = await store.load('agentA', 'sess-6-6')

      // assert
      expect(sourceHistory).toEqual([r1])
      expect(sourceLatest).toEqual(r1)
    })

    it('branches from the correct run when multiple runs are in history', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-7', runId: 'run-a', version: 0, finalState: { x: 1 } })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-7', runId: 'run-b', version: 1, finalState: { x: 99 } })
      await store.save('agentA', 'sess-6-7', r1)
      await store.save('agentA', 'sess-6-7', r2)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-7', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded!.finalState).toEqual({ x: 1 })
    })

    it('synthetic record has initialState equal to finalState of the source run', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-8', runId: 'run-a', finalState: { x: 42 } })
      await store.save('agentA', 'sess-6-8', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-8', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded!.initialState).toEqual(loaded!.finalState)
      expect(loaded!.initialState).toEqual({ x: 42 })
    })

    it('synthetic record has valid ISO 8601 startedAt and settledAt timestamps', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-6-9', runId: 'run-a', finalState: {} })
      await store.save('agentA', 'sess-6-9', r1)

      // act
      const newSessionId = await store.branch('agentA', 'sess-6-9', 'run-a')
      const loaded = await store.load('agentA', newSessionId)

      // assert
      expect(loaded!.startedAt).toBeTruthy()
      expect(loaded!.settledAt).toBeTruthy()
      expect(() => new Date(loaded!.startedAt).toISOString()).not.toThrow()
      expect(() => new Date(loaded!.settledAt).toISOString()).not.toThrow()
    })

  })

  describe('cross-process persistence (process restart simulation)', () => {

    it('load on a new store instance returns the run saved by the previous instance', async () => {
      // arrange
      const store1 = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-7-1', runId: 'run-a' })
      await store1.save('agentA', 'sess-7-1', r1)

      // act
      const store2 = new LocalFileSessionStore({ dir: tmpDir })
      const result = await store2.load('agentA', 'sess-7-1')

      // assert
      expect(result).toEqual(r1)
    })

    it('loadHistory on a new store instance returns all runs saved by the previous instance', async () => {
      // arrange
      const store1 = new LocalFileSessionStore({ dir: tmpDir })
      const r1 = makeRun({ agentId: 'agentA', sessionId: 'sess-7-2', runId: 'run-a', version: 0 })
      const r2 = makeRun({ agentId: 'agentA', sessionId: 'sess-7-2', runId: 'run-b', version: 1 })
      await store1.save('agentA', 'sess-7-2', r1)
      await store1.save('agentA', 'sess-7-2', r2)

      // act
      const store2 = new LocalFileSessionStore({ dir: tmpDir })
      const result = await store2.loadHistory('agentA', 'sess-7-2')

      // assert
      expect(result).toEqual([r1, r2])
    })

  })

  describe('fork/join step persistence (Phase 8)', () => {

    it('round-trips a paused ForkCursor step through the JSON file, including nested branch state/cursor/touchedKeys', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const forkCursor = makeForkCursor()
      const paused = makeRun({ agentId: 'agentA', sessionId: 'sess-8-1', runId: 'run-a', version: 0, phase: 'paused', step: forkCursor })
      await store.save('agentA', 'sess-8-1', paused)

      // act — fresh store instance, forcing a real read off disk (not an in-process cache)
      const store2 = new LocalFileSessionStore({ dir: tmpDir })
      const loaded = await store2.load('agentA', 'sess-8-1')

      // assert
      expect(loaded!.phase).toBe('paused')
      expect(loaded!.step).toEqual(forkCursor)
    })

    it('a fork that resumes to completion round-trips through the JSON file as a completed record', async () => {
      // arrange
      const store = new LocalFileSessionStore({ dir: tmpDir })
      const forkCursor = makeForkCursor()
      const paused = makeRun({ agentId: 'agentA', sessionId: 'sess-8-2', runId: 'run-a', version: 0, phase: 'paused', step: forkCursor })
      await store.save('agentA', 'sess-8-2', paused)
      const completed = makeRun({
        agentId: 'agentA', sessionId: 'sess-8-2', runId: 'run-b', version: 1, phase: 'completed', signal: 'done',
        finalState: { creditScore: 700, fraudFlag: false },
      })
      await store.save('agentA', 'sess-8-2', completed)

      // act
      const store2 = new LocalFileSessionStore({ dir: tmpDir })
      const loaded = await store2.load('agentA', 'sess-8-2')

      // assert
      expect(loaded!.phase).toBe('completed')
      expect(loaded!.step).toBeUndefined()
      expect(loaded!.finalState).toEqual({ creditScore: 700, fraudFlag: false })
    })

  })

  describe('public API exports', () => {

    it('LocalFileSessionStore is exported and has all four interface methods', () => {
      // arrange
      const store = new IndexLocalFileSessionStore({ dir: '/tmp' })

      // act + assert
      expect(typeof store.load).toBe('function')
      expect(typeof store.save).toBe('function')
      expect(typeof store.loadHistory).toBe('function')
      expect(typeof store.branch).toBe('function')
    })

  })

})

describe('LocalFileSessionStore — branch seed references', () => {
  it('points the seed at a source run with a carrier, and gives the seed no carrier or step', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('agentA', 'sess-ref-1', makeRun({ agentId: 'agentA', runId: 'run-a', sessionId: 'sess-ref-1', carrier: { tp: 'tp-a' } }))

    // act
    const seed = await store.load('agentA', await store.branch('agentA', 'sess-ref-1', 'run-a'))

    // assert
    expect(seed!.branchedFrom).toEqual({ sessionId: 'sess-ref-1', runId: 'run-a', carrier: { tp: 'tp-a' } })
    expect('carrier' in seed!).toBe(false)
    expect('step' in seed!).toBe(false)
  })

  it('points the seed at a source run without a carrier, with no carrier key', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('agentA', 'sess-ref-2', makeRun({ agentId: 'agentA', runId: 'run-a', sessionId: 'sess-ref-2' }))

    // act
    const seed = await store.load('agentA', await store.branch('agentA', 'sess-ref-2', 'run-a'))

    // assert
    expect(seed!.branchedFrom).toEqual({ sessionId: 'sess-ref-2', runId: 'run-a' })
    expect('carrier' in seed!.branchedFrom!).toBe(false)
  })

  it('branching a seed points the new seed at the run the first seed came from', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('agentA', 'sess-ref-3', makeRun({ agentId: 'agentA', runId: 'run-a', sessionId: 'sess-ref-3', carrier: { tp: 'tp-a' } }))
    const s2 = await store.branch('agentA', 'sess-ref-3', 'run-a')
    const s2Seed = await store.load('agentA', s2)

    // act
    const s3Seed = await store.load('agentA', await store.branch('agentA', s2, s2Seed!.runId))

    // assert
    expect(s3Seed!.branchedFrom).toEqual(s2Seed!.branchedFrom)
    expect(s3Seed!.branchedFrom).toEqual({ sessionId: 'sess-ref-3', runId: 'run-a', carrier: { tp: 'tp-a' } })
  })

  it('branching a seed that has no branchedFrom gives a seed with no branchedFrom', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('agentA', 'sess-ref-4', makeRun({ agentId: 'agentA', runId: 'old-seed', sessionId: 'sess-ref-4', phase: 'paused' }))

    // act
    const seed = await store.load('agentA', await store.branch('agentA', 'sess-ref-4', 'old-seed'))

    // assert
    expect('branchedFrom' in seed!).toBe(false)
  })

  it('with two records of the same runId, branches from the last', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('agentA', 'sess-ref-5', makeRun({ agentId: 'agentA', runId: 'run-a', sessionId: 'sess-ref-5', version: 0, phase: 'paused', step: 'ask', finalState: { answered: false } }))
    await store.save('agentA', 'sess-ref-5', makeRun({ agentId: 'agentA', runId: 'run-a', sessionId: 'sess-ref-5', version: 1, phase: 'paused', step: 'ask', finalState: { answered: true } }))

    // act
    const seed = await store.load('agentA', await store.branch('agentA', 'sess-ref-5', 'run-a'))

    // assert
    expect(seed!.finalState).toEqual({ answered: true })
  })
})

describe('LocalFileSessionStore — findRequest', () => {
  it('returns the newest run of a request, for an older and for the latest request', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    const v0 = makeRun({ agentId: 'a1', sessionId: 'lf-find-1', runId: 'run-0', version: 0, phase: 'paused', step: 'ask', requestId: 'r1' })
    const v1 = makeRun({ agentId: 'a1', sessionId: 'lf-find-1', runId: 'run-1', version: 1, phase: 'completed', finalState: { done: true }, requestId: 'r1' })
    const v2 = makeRun({ agentId: 'a1', sessionId: 'lf-find-1', runId: 'run-2', version: 2, phase: 'completed', requestId: 'r2' })
    await store.save('a1', 'lf-find-1', v0)
    await store.save('a1', 'lf-find-1', v1)
    await store.save('a1', 'lf-find-1', v2)

    // act
    const older = await store.findRequest('a1', 'lf-find-1', 'r1')
    const newest = await store.findRequest('a1', 'lf-find-1', 'r2')

    // assert
    expect(older).toEqual(v1)
    expect(newest).toEqual(v2)
  })

  it('returns null for an unknown session, and never a run of another session or agent', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('a1', 'lf-find-other', makeRun({ agentId: 'a1', sessionId: 'lf-find-other', version: 0, requestId: 'r1' }))
    await store.save('a2', 'lf-find-2', makeRun({ agentId: 'a2', sessionId: 'lf-find-2', version: 0, requestId: 'r1' }))

    // act + assert
    expect(await store.findRequest('a1', 'lf-find-unknown', 'r1')).toBeNull()
    expect(await store.findRequest('a1', 'lf-find-2', 'r1')).toBeNull()
  })

  it('finds nothing in a session branched from a run with a requestId', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('a1', 'lf-find-src', makeRun({ agentId: 'a1', sessionId: 'lf-find-src', runId: 'src-run', version: 0, requestId: 'r1' }))

    // act
    const branched = await store.branch('a1', 'lf-find-src', 'src-run')

    // assert
    expect(await store.findRequest('a1', branched, 'r1')).toBeNull()
  })
})

describe('LocalFileSessionStore — file names', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lfss-names-'))
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** A fresh, existing directory under `root`. */
  async function freshDir(name: string): Promise<string> {
    const dir = join(root, name)
    await mkdir(dir)
    return dir
  }

  it('keeps (a_b, c) and (a, b_c) apart', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: await freshDir('collide') })

    // act
    await store.save('a_b', 'c', makeRun({ agentId: 'a_b', sessionId: 'c', runId: 'r-ab' }))
    await store.save('a', 'b_c', makeRun({ agentId: 'a', sessionId: 'b_c', runId: 'r-a' }))

    // assert
    expect((await store.load('a_b', 'c'))!.runId).toBe('r-ab')
    expect((await store.load('a', 'b_c'))!.runId).toBe('r-a')
    expect((await store.loadHistory('a_b', 'c')).map(r => r.runId)).toEqual(['r-ab'])
  })

  it('encodes hostile ids to exact names inside dir', async () => {
    // arrange
    const parent = await freshDir('hostile')
    const dir = join(parent, 'sessions')
    await mkdir(dir)
    const store = new LocalFileSessionStore({ dir })
    const pairs: [string, string][] = [['..', '../x'], ['..', '100%'], ['..', 'a*b'], ['..', 't\u0001'], ['.', 'a/b'], ['.', 'a%2Fb']]

    // act
    for (const [agentId, sessionId] of pairs) await store.save(agentId, sessionId, makeRun({ agentId, sessionId, runId: `${agentId}|${sessionId}` }))

    // assert
    expect(await tree(parent)).toEqual([
      'sessions/',
      'sessions/%2E./', 'sessions/%2E./%2E.%2Fx.jsonl', 'sessions/%2E./100%25.jsonl', 'sessions/%2E./a%2Ab.jsonl', 'sessions/%2E./t%01.jsonl',
      'sessions/%2E/', 'sessions/%2E/a%2Fb.jsonl', 'sessions/%2E/a%252Fb.jsonl',
    ].sort())
    for (const [agentId, sessionId] of pairs) expect((await store.load(agentId, sessionId))!.runId).toBe(`${agentId}|${sessionId}`)
  })

  it('keeps readable ids as they are', async () => {
    // arrange
    const dir = await freshDir('readable')
    const store = new LocalFileSessionStore({ dir })

    // act
    await store.save('trợ-lý', 'phiên 1', makeRun({ agentId: 'trợ-lý', sessionId: 'phiên 1' }))

    // assert
    expect(await tree(dir)).toEqual(['trợ-lý/', 'trợ-lý/phiên 1.jsonl'])
  })

  it('branch writes the new session under the same agent directory', async () => {
    // arrange
    const dir = await freshDir('branch')
    const store = new LocalFileSessionStore({ dir })
    await store.save('ag', 'src', makeRun({ agentId: 'ag', sessionId: 'src', runId: 'r1' }))

    // act
    const branched = await store.branch('ag', 'src', 'r1')

    // assert
    expect(await tree(dir)).toEqual(['ag/', `ag/${branched}.jsonl`, 'ag/src.jsonl'].sort())
    expect(await store.loadHistory('ag', branched)).toHaveLength(1)
  })
})

describe('LocalFileSessionStore — branch on a run with several rows', () => {
  it('seeds from a last row in phase running: paused, no step, its state, branchedFrom the run', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('ag', 'multi-2', makeRun({ agentId: 'ag', runId: 'run-a', sessionId: 'multi-2', version: 0, phase: 'running', step: 'b', finalState: { n: 1 }, carrier: { tp: 'tp-a' } }))
    await store.save('ag', 'multi-2', makeRun({ agentId: 'ag', runId: 'run-a', sessionId: 'multi-2', version: 1, phase: 'running', step: 'c', finalState: { n: 2 }, carrier: { tp: 'tp-a' } }))

    // act
    const seed = await store.load('ag', await store.branch('ag', 'multi-2', 'run-a'))

    // assert
    expect(seed!.phase).toBe('paused')
    expect('step' in seed!).toBe(false)
    expect(seed!.finalState).toEqual({ n: 2 })
    expect(seed!.branchedFrom).toEqual({ sessionId: 'multi-2', runId: 'run-a', carrier: { tp: 'tp-a' } })
  })

  it('ignores the rows of a later run', async () => {
    // arrange
    const store = new LocalFileSessionStore({ dir: tmpDir })
    await store.save('ag', 'multi-3', makeRun({ agentId: 'ag', runId: 'run-a', sessionId: 'multi-3', version: 0, phase: 'running', step: 'b', finalState: { n: 1 } }))
    await store.save('ag', 'multi-3', makeRun({ agentId: 'ag', runId: 'run-a', sessionId: 'multi-3', version: 1, phase: 'completed', finalState: { n: 2 } }))
    await store.save('ag', 'multi-3', makeRun({ agentId: 'ag', runId: 'run-b', sessionId: 'multi-3', version: 2, phase: 'completed', finalState: { n: 3 } }))

    // act
    const seed = await store.load('ag', await store.branch('ag', 'multi-3', 'run-a'))

    // assert
    expect(seed!.finalState).toEqual({ n: 2 })
  })
})

describe('LocalFileSessionStore — save options', () => {
  it('saves when given a lease, since it has no claims to check it against', async () => {
    // arrange
    const store: SessionStore = new LocalFileSessionStore({ dir: tmpDir })
    const lease: Lease = { expiresAt: 0, agentId: 'ag', sessionId: 'opt-1', token: { nonce: 'any' } }
    const run = makeRun({ agentId: 'ag', sessionId: 'opt-1', version: 0 })

    // act
    await store.save('ag', 'opt-1', run, { lease })

    // assert
    expect(await store.load('ag', 'opt-1')).toEqual(run)
  })
})

describe('LocalFileSessionStore — the error in the state', () => {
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
    const store = new LocalFileSessionStore({ dir: tmpDir })
    const run = makeRun({ agentId: 'ag', sessionId: 'err-1', phase: 'paused', step: 'recover', signal: '$interrupt', finalState: { note: 'x', $error: errorInState } })

    // act
    await store.save('ag', 'err-1', run)
    const loaded = await new LocalFileSessionStore({ dir: tmpDir }).load('ag', 'err-1')

    // assert
    expect(loaded?.finalState['$error']).toEqual(errorInState)
  })
})

describe('LocalFileSessionStore — the directory', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lfss-dir-'))
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  /** The `code` of the file-system error `action` rejects with. */
  async function fsErrorCode(action: () => Promise<unknown>): Promise<string | undefined> {
    try {
      await action()
    } catch (err) {
      return (err as NodeJS.ErrnoException).code // as: fs rejections are ErrnoException at runtime
    }
    throw new Error('expected a rejection')
  }

  it('the constructor does not create the directory', async () => {
    // arrange
    const base = join(root, 'ctor')

    // act
    new LocalFileSessionStore({ dir: join(base, 'sessions') })

    // assert
    await expect(access(base)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('save creates a missing directory with its missing parents, and the run loads back', async () => {
    // arrange
    const base = join(root, 'save')
    const dir = join(base, 'data', 'sessions')
    const store = new LocalFileSessionStore({ dir })
    const run = makeRun({ agentId: 'agent1', sessionId: 's1', runId: 'r1', requestId: 'q1' })

    // act
    await store.save('agent1', 's1', run)

    // assert
    expect(await tree(base)).toEqual(['data/', 'data/sessions/', 'data/sessions/agent1/', 'data/sessions/agent1/s1.jsonl'])
    const reopened = new LocalFileSessionStore({ dir })
    expect(await reopened.load('agent1', 's1')).toEqual(run)
    expect(await reopened.loadHistory('agent1', 's1')).toEqual([run])
    expect(await reopened.findRequest('agent1', 's1', 'q1')).toEqual(run)
  })

  it.skipIf(process.platform === 'win32')('save creates the directories with the default mode, less the umask', async () => {
    // arrange
    const dir = join(root, 'mode', 'sessions')
    const store = new LocalFileSessionStore({ dir })

    // act
    await store.save('agent1', 's1', makeRun({ agentId: 'agent1', sessionId: 's1' }))

    // assert
    const expected = 0o777 & ~process.umask()
    for (const created of [join(root, 'mode'), dir, join(dir, 'agent1')]) {
      expect((await stat(created)).mode & 0o777).toBe(expected)
    }
  })

  it('the read methods find nothing in a missing directory and do not create it', async () => {
    // arrange
    const base = join(root, 'reads')
    const store = new LocalFileSessionStore({ dir: join(base, 'sessions') })

    // act + assert
    expect(await store.load('agent1', 's1')).toBeNull()
    expect(await store.loadHistory('agent1', 's1')).toEqual([])
    expect(await store.findRequest('agent1', 's1', 'q1')).toBeNull()
    await expect(store.branch('agent1', 's1', 'r1')).rejects.toBeInstanceOf(BranchNotFoundError)
    await expect(access(base)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('a save that fails the version check does not create the directory', async () => {
    // arrange
    const base = join(root, 'conflict')
    const store = new LocalFileSessionStore({ dir: join(base, 'sessions') })

    // act + assert
    await expect(store.save('agent1', 's1', makeRun({ agentId: 'agent1', sessionId: 's1', version: 1 })))
      .rejects.toBeInstanceOf(ConcurrentModificationError)
    await expect(access(base)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('branch works in a directory that the first save created', async () => {
    // arrange
    const dir = join(root, 'branch', 'sessions')
    const store = new LocalFileSessionStore({ dir })
    await store.save('agent1', 's1', makeRun({ agentId: 'agent1', sessionId: 's1', runId: 'r1', finalState: { n: 1 } }))

    // act
    const branched = await store.branch('agent1', 's1', 'r1')

    // assert
    expect(await store.load('agent1', branched)).toMatchObject({ phase: 'paused', finalState: { n: 1 } })
  })

  it.skipIf(process.platform === 'win32')('every method rejects with ENOTDIR when dir is a file, and leaves the file alone', async () => {
    // arrange
    const file = join(root, 'a-file')
    await writeFile(file, 'not a directory')
    const store = new LocalFileSessionStore({ dir: file })

    // act + assert
    expect(await fsErrorCode(() => store.load('agent1', 's1'))).toBe('ENOTDIR')
    expect(await fsErrorCode(() => store.loadHistory('agent1', 's1'))).toBe('ENOTDIR')
    expect(await fsErrorCode(() => store.findRequest('agent1', 's1', 'q1'))).toBe('ENOTDIR')
    expect(await fsErrorCode(() => store.branch('agent1', 's1', 'r1'))).toBe('ENOTDIR')
    expect(await fsErrorCode(() => store.save('agent1', 's1', makeRun({ agentId: 'agent1', sessionId: 's1' })))).toBe('ENOTDIR')
    expect(await readFile(file, 'utf8')).toBe('not a directory')
  })

  // A process that runs as root writes into a read-only directory, so there is nothing to see.
  const cannotDenyWrites = process.platform === 'win32' || process.getuid?.() === 0

  it.skipIf(cannotDenyWrites)('in a directory without write permission the read methods find nothing and save rejects with EACCES', async () => {
    // arrange
    const dir = join(root, 'read-only')
    await mkdir(dir)
    await chmod(dir, 0o555)
    const store = new LocalFileSessionStore({ dir })

    try {
      // act + assert
      expect(await store.load('agent1', 's1')).toBeNull()
      expect(await store.loadHistory('agent1', 's1')).toEqual([])
      expect(await store.findRequest('agent1', 's1', 'q1')).toBeNull()
      expect(await fsErrorCode(() => store.save('agent1', 's1', makeRun({ agentId: 'agent1', sessionId: 's1' })))).toBe('EACCES')
      expect(await readdir(dir)).toEqual([])
    } finally {
      await chmod(dir, 0o755)
    }
  })
})

describe('LocalFileSessionStore — ids with a lone surrogate', () => {
  let root: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'lfss-surrogate-'))
  })

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const loneSurrogates = [
    ['an agent id with a lone high surrogate', 'agent\ud800', 'sess1', /agentId must be a well-formed string/],
    ['an agent id with a lone low surrogate', '\udc00agent', 'sess1', /agentId must be a well-formed string/],
    ['a session id with a lone high surrogate', 'agentA', 'sess\ud800', /sessionId must be a well-formed string/],
    ['a session id with a lone low surrogate', 'agentA', '\udc00sess', /sessionId must be a well-formed string/],
  ] as const

  for (const [index, [what, agentId, sessionId, message]] of loneSurrogates.entries()) {
    it(`rejects ${what} in every method with a TypeError and writes nothing`, async () => {
      // arrange
      const dir = join(root, `reject-${index}`)
      const store = new LocalFileSessionStore({ dir })

      // act
      const calls = [
        store.save(agentId, sessionId, makeRun({ agentId, sessionId })),
        store.load(agentId, sessionId),
        store.loadHistory(agentId, sessionId),
        store.findRequest(agentId, sessionId, 'req-1'),
        store.branch(agentId, sessionId, 'run-default'),
      ]

      // assert
      for (const call of calls) {
        await expect(call).rejects.toThrow(TypeError)
        await expect(call).rejects.toThrow(message)
      }
      await expect(access(dir)).rejects.toThrow(/ENOENT/)
    })
  }

  it('does not load the run of another session whose id differs only by a lone surrogate', async () => {
    // arrange: the file name is written as UTF-8, where a lone surrogate becomes U+FFFD
    const store = new LocalFileSessionStore({ dir: join(root, 'collide') })
    await store.save('agentA', 'sess�', makeRun({ agentId: 'agentA', sessionId: 'sess�' }))

    // act + assert
    await expect(store.load('agentA', 'sess\ud800')).rejects.toThrow(TypeError)
    await expect(store.loadHistory('agentA', 'sess\udbff')).rejects.toThrow(TypeError)
  })

  it('saves, loads, finds and branches with ids that hold a surrogate pair', async () => {
    // arrange
    const dir = join(root, 'pairs')
    const store = new LocalFileSessionStore({ dir })
    const agentId = 'agent-\u{1F680}'
    const sessionId = 'sess-\u{1F680}'

    // act
    await store.save(agentId, sessionId, makeRun({ agentId, sessionId, version: 0, runId: 'r-\u{1F600}', requestId: 'q-\u{1F600}' }))
    await store.save(agentId, sessionId, makeRun({ agentId, sessionId, version: 1 }))
    const loaded = await store.load(agentId, sessionId)
    const found = await store.findRequest(agentId, sessionId, 'q-\u{1F600}')
    const branched = await store.branch(agentId, sessionId, 'r-\u{1F600}')

    // assert
    expect(loaded).toMatchObject({ agentId, sessionId, version: 1 })
    expect(found).toMatchObject({ runId: 'r-\u{1F600}' })
    expect(await store.loadHistory(agentId, branched)).toHaveLength(1)
    expect(await tree(dir)).toEqual([`${agentId}/`, `${agentId}/${branched}.jsonl`, `${agentId}/${sessionId}.jsonl`].sort())
  })
})
