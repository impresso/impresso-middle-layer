import { NotFound } from '@feathersjs/errors'
import { logger } from '@/logger.js'
import DBJob, { STATUS_DONE, STATUS_ERR, STATUS_RUN, TYPE_BULK_COLLECTION_FROM_QUERY } from '@/models/jobs.model.js'
import type { ImpressoApplication } from '@/types.js'

/**
 * The addition of search results to a collection runs in the background. Its record in the
 * `jobs` table tells the user the outcome, in the tasks of the Web App and over the websocket.
 */
export interface AdditionRecordRef {
  jobRecordId?: number
  userUid?: string
}

const getModel = (app: ImpressoApplication): typeof DBJob => {
  const sequelize = app.get('sequelizeClient')
  if (!sequelize) throw new Error('Sequelize client not initialized in app')
  return sequelize.isDefined('Job') ? (sequelize.model('Job') as typeof DBJob) : DBJob.initialize(sequelize)
}

const findRecord = async (app: ImpressoApplication, { jobRecordId }: AdditionRecordRef) =>
  // jobs queued before a deployment have no record
  jobRecordId == null ? null : await getModel(app).findOne({ where: { id: jobRecordId } })

export const createAdditionRecord = async (
  app: ImpressoApplication,
  { userId, collectionId, total }: { userId: string; collectionId: string; total: number }
) => {
  const collection = await app.service('collections').getInternal(collectionId, userId)
  if (!collection) throw new NotFound('Collection not found')
  const { id, name, description } = collection
  return await getModel(app).create({
    type: TYPE_BULK_COLLECTION_FROM_QUERY,
    status: STATUS_RUN,
    description: '',
    creatorId: Number(userId),
    extra: { collection: { id, name, description: description ?? '' }, total },
  })
}

/**
 * Keep the number of new items before writing them. A repeated attempt finds the items
 * of the previous one in the collection, so only the first number is correct.
 */
export const recordNewItems = async (app: ImpressoApplication, ref: AdditionRecordRef, added: number) => {
  const record = await findRecord(app, ref)
  if (record && record.extra?.added == null) await record.update({ extra: { ...record.extra, added } })
}

/**
 * Store the outcome and tell the user. Never throws: the outcome itself does not depend on it.
 */
const finish = async (
  app: ImpressoApplication,
  ref: AdditionRecordRef,
  status: typeof STATUS_DONE | typeof STATUS_ERR,
  getMessage: (added?: unknown) => string | undefined
) => {
  try {
    const record = await findRecord(app, ref)
    if (!record) return
    const { added, ...extra } = record.extra ?? {}
    const message = getMessage(added)
    await record.update({
      status,
      lastModifiedDate: new Date(),
      extra: { ...extra, ...(status === STATUS_DONE ? { added } : {}), ...(message ? { message } : {}) },
    })
    if (ref.userUid == null) return
    await app.service('logs').create({
      tasktype: TYPE_BULK_COLLECTION_FROM_QUERY,
      taskname: 'Add to collection',
      taskstate: status,
      progress: 1,
      from: 'system',
      to: ref.userUid,
      msg: message ?? 'Items added to the collection',
      job: record.toJSON(),
    })
  } catch (error) {
    logger.error(`Could not record the outcome of adding items to a collection (job record ${ref.jobRecordId})`, {
      error,
    })
  }
}

export const recordSuccess = (app: ImpressoApplication, ref: AdditionRecordRef) =>
  finish(app, ref, STATUS_DONE, () => undefined)

export const recordRejection = (app: ImpressoApplication, ref: AdditionRecordRef, reason: string) =>
  finish(app, ref, STATUS_ERR, () => reason)

export const recordFailure = (app: ImpressoApplication, ref: AdditionRecordRef) =>
  finish(app, ref, STATUS_ERR, added =>
    // the number of new items is known once writing starts
    added == null
      ? 'No items were added because of a technical problem. Please try again.'
      : 'Not all items were added because of a technical problem. Please try again.'
  )
