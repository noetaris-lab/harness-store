import type { SessionStore, StoredRun } from '@noetaris/harness'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { branchSeed } from './branch-seed.js'
import { newestWithRequest } from './find-request.js'
import { BranchNotFoundError, ConcurrentModificationError } from '../errors.js'

/**
 * Turns an id into a file or directory name: percent-encodes `%`, path separators, characters
 * Windows forbids, control characters and a leading `.`; everything else stays readable.
 * Distinct ids give distinct names, and no name is `.`, `..` or hidden.
 */
function encodeId(id: string): string {
  return id.replace(/^\.|[%/\\<>:"|?*\u0000-\u001f]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
}

// A UTF-16 surrogate that is not part of a pair.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/**
 * Throws a `TypeError` when `agentId` or `sessionId` holds a lone surrogate. The file system gets
 * names as UTF-8, where a lone surrogate becomes U+FFFD, so two such ids would share a file.
 */
function checkIds(method: string, agentId: string, sessionId: string): void {
  for (const [name, id] of [['agentId', agentId], ['sessionId', sessionId]] as const) {
    if (LONE_SURROGATE.test(id)) {
      throw new TypeError(`${method}: ${name} must be a well-formed string — got a string with a lone surrogate`)
    }
  }
}

/** Options for {@link LocalFileSessionStore}. */
export interface LocalFileSessionStoreOptions {
  /**
   * Absolute or relative path to the directory where session files are stored.
   * It does not have to exist. The constructor does not touch the disk; the first `save()`
   * creates the directory, with its missing parents. Until then `load()`, `loadHistory()` and
   * `findRequest()` find nothing and `branch()` throws `BranchNotFoundError`.
   * Any other file-system error is passed on as Node reports it, for example `ENOTDIR` on Linux when the
   * path is a file (other systems may report another code), or `EACCES` from `save()` when the process may not write there.
   */
  readonly dir: string
}

/**
 * File-system {@link SessionStore} that persists each session as a JSONL file
 * `<dir>/<agentId>/<sessionId>.jsonl`. Both ids are encoded with {@link encodeId}, so any id
 * maps to its own file inside `dir`; `dir` and the agent directory are created on the first save.
 *
 * Each `save()` appends a new line; `load()` reads the last line; `loadHistory()`
 * reads all lines. No locking is performed — suitable for single-process use.
 *
 * Supports the full optional API: `loadHistory`, `branch` and `findRequest`.
 *
 * Every method rejects with a `TypeError`, before it touches the disk, when `agentId` or
 * `sessionId` holds a lone surrogate.
 *
 * @example
 * ```ts
 * const store = new LocalFileSessionStore({ dir: '/var/data/sessions' })
 * const h = createHarness<Ctx>()().store({ session: store })
 * ```
 */
export class LocalFileSessionStore implements SessionStore {
  private readonly dir: string

  constructor(options: LocalFileSessionStoreOptions) {
    this.dir = options.dir
  }

  private filePath(agentId: string, sessionId: string): string {
    return join(this.dir, encodeId(agentId), `${encodeId(sessionId)}.jsonl`)
  }

  async load(agentId: string, sessionId: string): Promise<StoredRun | null> {
    checkIds('load', agentId, sessionId)
    try {
      const content = await readFile(this.filePath(agentId, sessionId), 'utf8')
      const lines = content.split('\n').filter(l => l.length > 0)
      const last = lines.at(-1)
      if (last === undefined) return null
      return JSON.parse(last) as StoredRun // as: JSON.parse returns unknown; JSONL file contains only StoredRun values written by save()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') { // as: fs errors are ErrnoException at runtime; no narrower type available
        return null
      }
      throw err
    }
  }

  async save(agentId: string, sessionId: string, run: StoredRun): Promise<void> {
    checkIds('save', agentId, sessionId)
    const current = await this.load(agentId, sessionId)
    const expectedVersion = current !== null ? current.version + 1 : 0
    if (run.version !== expectedVersion) {
      throw new ConcurrentModificationError(sessionId, run.version, current?.version ?? -1)
    }
    await mkdir(join(this.dir, encodeId(agentId)), { recursive: true })
    await appendFile(this.filePath(agentId, sessionId), JSON.stringify(run) + '\n')
  }

  async loadHistory(agentId: string, sessionId: string): Promise<StoredRun[]> {
    checkIds('loadHistory', agentId, sessionId)
    try {
      const content = await readFile(this.filePath(agentId, sessionId), 'utf8')
      return content.split('\n').filter(l => l.length > 0).map(l => JSON.parse(l) as StoredRun) // as: JSON.parse returns unknown; each line is a StoredRun written by save()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') { // as: fs errors are ErrnoException at runtime; no narrower type available
        return []
      }
      throw err
    }
  }

  async findRequest(agentId: string, sessionId: string, requestId: string): Promise<StoredRun | null> {
    checkIds('findRequest', agentId, sessionId)
    return newestWithRequest(await this.loadHistory(agentId, sessionId), requestId)
  }

  async branch(agentId: string, sessionId: string, runId: string): Promise<string> {
    checkIds('branch', agentId, sessionId)
    const history = await this.loadHistory(agentId, sessionId)
    const source = history.filter(entry => entry.runId === runId).at(-1)

    if (source === undefined) {
      throw new BranchNotFoundError(sessionId, runId)
    }

    const newSessionId = randomUUID()
    const now = new Date().toISOString()

    const synthetic = branchSeed(agentId, sessionId, newSessionId, source, now)

    await this.save(agentId, newSessionId, synthetic)
    return newSessionId
  }
}
