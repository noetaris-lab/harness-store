import type { StoredRun } from '@noetaris/harness'
import { randomUUID } from 'node:crypto'

/**
 * The record `branch` saves as version 0 of the new session: paused, no `step`, state equal to
 * the source run's `finalState`, and `branchedFrom` pointing at the run that state came from.
 *
 * When the source is itself a seed (paused, no `step`), its own `runId` never ran, so the new
 * seed points where the source seed points — or nowhere, for a seed written before
 * `branchedFrom` existed. The seed never gets a `carrier`: it describes no run.
 */
export function branchSeed(
  agentId: string,
  sourceSessionId: string,
  newSessionId: string,
  source: StoredRun,
  now: string,
): StoredRun {
  const isSeed = source.phase === 'paused' && source.step === undefined
  const branchedFrom: StoredRun['branchedFrom'] = isSeed
    ? source.branchedFrom
    : {
        sessionId: sourceSessionId,
        runId: source.runId,
        ...(source.carrier !== undefined ? { carrier: source.carrier } : {}),
      }
  return {
    agentId,
    runId: randomUUID(),
    sessionId: newSessionId,
    version: 0,
    startedAt: now,
    settledAt: now,
    phase: 'paused',
    initialState: source.finalState,
    finalState: source.finalState,
    ...(branchedFrom !== undefined ? { branchedFrom } : {}),
  }
}
