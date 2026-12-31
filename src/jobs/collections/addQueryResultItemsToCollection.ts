import { Job, UnrecoverableError } from 'bullmq'
import { ImpressoApplication } from '@/types.js'
import { logger } from '@/logger.js'
import { addItemsToCollection } from './addItemsToCollection.js'
import {
  recordFailure,
  recordNewItems,
  recordRejection,
  recordSuccess,
  type AdditionRecordRef,
} from './additionRecord.js'
import { checkSize, CollectionLimit, withoutLimitRetries } from './collectionLimit.js'
import { SolrNamespace } from '@/solr.js'
import { Filter } from 'impresso-jscommons'
import { buildSolrQuery } from '@/util/solr/queryBuilder.js'

export const JobNameAddQueryResultItemsToCollection = 'addQueryResultItemsToCollection'

export interface AddQueryResultItemsToCollectionJobData extends AdditionRecordRef {
  userId: string
  collectionId: string
  solrNamespace: Extract<SolrNamespace, 'search' | 'tr_passages'>
  filters: Filter[]
  queryLimit?: number
}

type AddQueryResultItemsToCollectionJob = Job<
  AddQueryResultItemsToCollectionJobData,
  undefined,
  typeof JobNameAddQueryResultItemsToCollection
>

type JobToRun = Pick<AddQueryResultItemsToCollectionJob, 'id' | 'name' | 'data'> &
  Partial<Pick<AddQueryResultItemsToCollectionJob, 'attemptsMade' | 'opts'>>

const PageSize = 1000

/** Reject oversized searches synchronously and repeat the check when the job runs. */
export async function checkQuerySize(app: ImpressoApplication, data: AddQueryResultItemsToCollectionJobData) {
  const { solrNamespace, filters } = data
  const { query, filter, params } = buildSolrQuery(
    filters,
    solrNamespace,
    app.get('solrConfiguration').namespaces ?? [],
    app.get('features') ?? {}
  )
  const body = { fields: 'id', query, filter, sort: 'id asc', params: { hl: false, ...params } }
  const { response } = await app.service('simpleSolrClient').select(solrNamespace, { body: { ...body, limit: 0 } })
  if (!response) throw new Error('Missing search result count')
  const limit = Math.min(data.queryLimit ?? CollectionLimit, CollectionLimit)
  checkSize(response.numFound, limit)
  return { body, count: response.numFound, limit }
}

export const createJobHandler = (app: ImpressoApplication) => {
  const addAllMatches = async (job: JobToRun) => {
    logger.info(
      `🔍 ➡️ 📚 Processing job ${job.id} ${job.name} to add query result items to collection: ${JSON.stringify(job.data)} `
    )
    const { userId, collectionId, solrNamespace } = job.data
    const { body, count, limit } = await checkQuerySize(app, job.data)
    const ids = new Set<string>()
    let cursorMark = '*'

    // Stage the complete operation before writing. Per-page jobs could otherwise
    // fill the remaining space and only reject the last page.
    while (ids.size < count) {
      const result = await app.service('simpleSolrClient').select<{ id: string }>(solrNamespace, {
        body: { ...body, limit: PageSize, params: { ...body.params, cursorMark } },
      })
      const page = result.response
      if (!page || page.numFound !== count || !page.docs.length)
        throw new Error('Search changed or incomplete. Please retry.')
      const previous = ids.size
      for (const doc of page.docs) {
        if (!doc.id) throw new Error('Missing search result ID')
        ids.add(doc.id)
      }
      checkSize(ids.size, limit)
      if (ids.size === count) break
      const next = result.nextCursorMark
      if (ids.size === previous || !next || next === cursorMark)
        throw new Error('Incomplete search results. Please retry.')
      cursorMark = next
    }
    if (ids.size !== count) throw new Error('Unexpected search result count')
    const recordCount = (added: number) => recordNewItems(app, job.data, added)
    if (ids.size) await addItemsToCollection(app, { userId, collectionId, itemIds: [...ids] }, [], recordCount)
    else await recordCount(0)
    logger.info(
      `🔍 ➡️ 📚 Finished processing job ${job.id} ${job.name} to add query result items to collection: ${JSON.stringify(job.data)}. ` +
        `Added all ${ids.size} matching items to the collection.`
    )
    return undefined
  }
  return async (job: JobToRun) => {
    try {
      await withoutLimitRetries(() => addAllMatches(job))
    } catch (error) {
      // the user only hears about a failure when no other attempt follows
      if (error instanceof UnrecoverableError) await recordRejection(app, job.data, error.message)
      else if ((job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1)) await recordFailure(app, job.data)
      throw error
    }
    await recordSuccess(app, job.data)
    return undefined
  }
}
