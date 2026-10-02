import type { StoredRun } from '@noetaris/harness'

/**
 * The newest run in `runs` (oldest first) whose `requestId` equals `requestId`, or `null`.
 * Backs `findRequest` for the stores that keep a session's history in order.
 */
export function newestWithRequest(runs: readonly StoredRun[], requestId: string): StoredRun | null {
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!
    if (run.requestId === requestId) return run
  }
  return null
}
