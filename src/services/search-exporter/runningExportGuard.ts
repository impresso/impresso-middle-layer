import { Conflict, NotAuthenticated, Unavailable } from '@feathersjs/errors'
import type { HookContext, NextFunction } from '@feathersjs/feathers'
import { Op, type Sequelize } from 'sequelize'
import type { ImpressoApplication } from '@/types.js'
import DBJob, { STATUS_READY, STATUS_RUN, STATUS_STOPPING, TYPE_EXPORT } from '@/models/jobs.model.js'

/**
 * Export jobs that have not finished within this time are considered
 * abandoned (e.g. the worker crashed and the record was never closed) and
 * do not block new exports.
 */
export const RunningExportTimeoutMs = 12 * 60 * 60 * 1000

/**
 * Throws a `Conflict` error if the user already has an export in progress.
 *
 * Note: the database record is created by the worker when it picks the job up,
 * so an export that was queued but not yet started by a worker is not detected.
 * The per-user export rate limit covers that short window.
 */
export const assertNoRunningExport = async (
  sequelize: Sequelize,
  userId: number,
  now: Date = new Date()
): Promise<void> => {
  const JobDbModel = DBJob.initialize(sequelize)
  const running = await JobDbModel.findOne({
    where: {
      creatorId: userId,
      type: TYPE_EXPORT,
      status: { [Op.in]: [STATUS_READY, STATUS_RUN, STATUS_STOPPING] },
      creationDate: { [Op.gt]: new Date(now.getTime() - RunningExportTimeoutMs) },
    },
  })
  if (running != null) {
    throw new Conflict('You already have an export in progress. Wait for it to finish before starting a new one.', {
      jobId: running.id,
    })
  }
}

/**
 * An "around" hook that rejects the call if the authenticated user already
 * has an export in progress. Register it before the rate limit hook so that a
 * rejected call does not consume a rate limit token.
 */
export const rejectIfExportRunning = async (context: HookContext<ImpressoApplication>, next: NextFunction) => {
  const userId = context.params?.user?.id
  if (userId == null) throw new NotAuthenticated('Authentication is required to export search results')

  const sequelize = context.app.get('sequelizeClient')
  if (sequelize == null) throw new Unavailable('Cannot check for running exports: database is not available')

  try {
    await assertNoRunningExport(sequelize, Number(userId))
  } catch (error) {
    if (error instanceof Conflict) throw error
    throw new Unavailable('Cannot check for running exports: database is not reachable', {
      cause: error instanceof Error ? error.message : String(error),
    })
  }
  await next()
}
