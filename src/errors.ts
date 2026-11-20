// NOTE: These store error classes are deliberately re-declared in each store
// package — @noetaris/harness-store, -store-postgres, -store-redis — rather than
// shared from one package. The code of each class is the same in all three; the
// JSDoc differs, since it describes when that package's stores throw the error. This keeps the heavy-dependency stores
// (postgres, redis) from taking a runtime dependency on @noetaris/harness-store
// just to obtain error classes. Consumers catch these by class within each
// package's own public API; identity is not shared across package boundaries.

/**
 * Thrown by {@link InMemorySessionStore.branch} and {@link LocalFileSessionStore.branch}
 * when no run with the requested `runId` exists in the session's history.
 */
export class BranchNotFoundError extends Error {
  constructor(sessionId: string, runId: string) {
    super(`branch target not found: sessionId=${sessionId}, runId=${runId}`)
    this.name = 'BranchNotFoundError'
  }
}

/**
 * For custom stores with claims: thrown by `extendClaim` when the lease's claim is gone. It was
 * released, or another instance took it over after it expired. The stores of this package have
 * no claims and never throw it.
 *
 * The framework calls `extendClaim` before every step but the first of a run that holds a claim,
 * from `ctx.keepAlive()`, and from a debug session. It recognises this error by its `name`:
 * - at a step boundary the run stops there and settles `$error` with `LeaseExpiredError`, whose
 *   `cause` is this error;
 * - `await ctx.keepAlive()` rejects with this error inside the step;
 * - the background renewal `ctx.keepAlive({ every })` ignores it, and the run stops at the next
 *   step boundary;
 * - a debug session renews the claim while it holds the run at a stop. It ignores this error,
 *   and the run stops at the next step boundary once it goes on.
 */
export class LeaseNotFoundError extends Error {
  readonly sessionId: string

  constructor(sessionId: string) {
    super(`claim for session "${sessionId}" not found or nonce mismatch — lease may have expired`)
    this.name = 'LeaseNotFoundError'
    this.sessionId = sessionId
  }
}

/**
 * Thrown by {@link SessionStore.save} implementations when the stored record's
 * version does not match the version in the provided `StoredRun`.
 *
 * This indicates a concurrent write — another process committed a newer version
 * between the `load()` and this `save()` call.  The caller must reload and retry.
 */
export class ConcurrentModificationError extends Error {
  /** The session whose version conflicted. */
  readonly sessionId: string
  /** The version the caller tried to write. */
  readonly attemptedVersion: number
  /** The version currently in the store. */
  readonly storedVersion: number

  constructor(sessionId: string, attemptedVersion: number, storedVersion: number) {
    super(
      `session "${sessionId}" was modified concurrently — attempted version ${attemptedVersion}, stored version ${storedVersion}`,
    )
    this.name = 'ConcurrentModificationError'
    this.sessionId = sessionId
    this.attemptedVersion = attemptedVersion
    this.storedVersion = storedVersion
  }
}
