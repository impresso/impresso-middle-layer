import { checkCapacity, countNewItems, withoutLimitRetries } from './collectionLimit.js'
import { removeItemsFromCollection } from './removeItemsFromCollection.js'
import { Job } from 'bullmq'
import { logger } from '@/logger.js'
import type { CollectionItem } from '@/models/consolidated/solr/index.js'
import { SolrNamespaces } from '@/solr.js'
import { ImpressoApplication } from '@/types.js'
import { BulkAddRequest } from '@/internalServices/simpleSolr.js'
import { CollectionIndexVersion } from '@/services/search-facets/search-facets.class.js'

export const JobNameAddItemsToCollection = 'addItemsToCollection'

export interface AddItemsToCollectionJobData {
  userId: string
  collectionId: string
  itemIds: string[]
}

type AddItemsToCollectionJob = Job<AddItemsToCollectionJobData, undefined, typeof JobNameAddItemsToCollection>

const requestToPayload = (
  data: AddItemsToCollectionJobData,
  collectionsIndexVersion: CollectionIndexVersion,
  visibility: 'pub' | 'pri'
): BulkAddRequest<CollectionItem> => {
  const { userId, collectionId, itemIds } = data
  const col_id_s = `${userId}_${collectionId}`

  const items: CollectionItem[] = itemIds.map(ci_id_s => {
    return {
      id: collectionsIndexVersion === 'new' ? `${ci_id_s}!${col_id_s}` : `${col_id_s}|${ci_id_s}`,
      ci_id_s,
      col_id_s,
      vis_s: visibility,
    }
  })

  return {
    add: items,
  }
}

export const createJobHandler = (app: ImpressoApplication) => {
  return async (job: AddItemsToCollectionJob) => {
    logger.info(`➡️ 📚 Processing job ${job.id} ${job.name} to add items to collection: ${JSON.stringify(job.data)} `)
    await withoutLimitRetries(() => addItemsToCollection(app, job.data))
    logger.info(
      `➡️ 📚 Finished processing job ${job.id} ${job.name} to add items to collection: ${JSON.stringify(job.data)} `
    )
    return undefined
  }
}

export const addItemsToCollection = async (
  app: ImpressoApplication,
  jobData: AddItemsToCollectionJobData,
  remove: string[] = [],
  /** Called with the number of new items after all checks, before the first write. */
  onNewItemsCounted?: (count: number) => Promise<void>
) => {
  const { userId, collectionId, itemIds } = jobData
  const removals = new Set(remove)
  // Preserve PATCH semantics: an item present in both lists ends up removed.
  const additions = new Set(itemIds.filter(id => !removals.has(id)))
  await app.service('collections').withLockedCollection(collectionId, userId, async collection => {
    if (additions.size) await checkCapacity(app, jobData, additions, removals)
    if (onNewItemsCounted) await onNewItemsCounted(await countNewItems(app, jobData, additions))
    if (removals.size) await removeItemsFromCollection(app, { userId, collectionId, itemIds: [...removals] })
    const version = app.get('features')?.collectionsIndexVersion ?? 'legacy'
    const visibility = collection.status === 'PRI' ? 'pri' : 'pub'
    const ids = [...additions]
    for (let i = 0; i < ids.length; i += 1000) {
      const batch = { userId, collectionId, itemIds: ids.slice(i, i + 1000) }
      await app
        .service('simpleSolrClient')
        .sendBulkUpdateRequest(SolrNamespaces.CollectionItems, requestToPayload(batch, version, visibility), true)
    }
  })
}
