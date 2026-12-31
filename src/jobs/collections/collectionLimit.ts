import { BadRequest } from '@feathersjs/errors'
import { UnrecoverableError } from 'bullmq'
import { SolrNamespaces } from '@/solr.js'
import { toCollectionId, type CollectionIdPair } from '@/solr/queries/collections.js'
import type { ImpressoApplication } from '@/types.js'

export const CollectionLimit = 50_000

/** The addition would exceed the limit. Reaches API clients as a `BadRequest`. */
export class CollectionLimitError extends BadRequest {}

/**
 * Run the work of a queue job. Exceeding the limit fails the job at once, because
 * another attempt would give the same result. Other errors keep the queue's retries.
 */
export async function withoutLimitRetries<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof CollectionLimitError) throw new UnrecoverableError(error.message)
    throw error
  }
}

export function checkSize(size: number, limit = CollectionLimit) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Cannot determine collection size')
  if (size > limit) {
    throw new CollectionLimitError(
      `No items were added. This operation would exceed the limit of ${limit.toLocaleString('en-US')} distinct items. Narrow your search or select fewer items.`
    )
  }
}

/**
 * Called under the collection row lock. Only fetches membership when overlap could
 * change the outcome. Reads only IDs to calculate the final distinct count.
 */
export async function checkCapacity(
  app: ImpressoApplication,
  pair: CollectionIdPair,
  additions: Set<string>,
  removals: Set<string>
): Promise<void> {
  checkSize(additions.size)
  const client = app.service('simpleSolrClient')
  const query = { query: '{!term f=col_id_s v=$collectionKey}', params: { collectionKey: toCollectionId(pair) } }
  const { response } = await client.select(SolrNamespaces.CollectionItems, { body: { ...query, limit: 0 } })
  if (!response) throw new Error('Missing collection size')
  const count = response.numFound
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid collection size')
  if (count + additions.size <= CollectionLimit) return
  checkSize(count - Math.min(count, removals.size))

  const existing = await client.select<{ ci_id_s: string }>(SolrNamespaces.CollectionItems, {
    body: { ...query, fields: 'ci_id_s', limit: count },
  })
  const docs = existing.response?.docs
  if (!docs || docs.length !== count || existing.response?.numFound !== count) {
    throw new Error('Collection membership changed or incomplete. Please retry.')
  }
  const members = new Set(docs.map(doc => doc.ci_id_s))
  if (members.size !== count || docs.some(doc => !doc.ci_id_s)) throw new Error('Invalid collection membership')
  for (const id of removals) members.delete(id)
  for (const id of additions) members.add(id)
  checkSize(members.size)
}

const NewItemsBatchSize = 5000

/** How many of the items are not in the collection yet. Called under the collection row lock. */
export async function countNewItems(app: ImpressoApplication, pair: CollectionIdPair, itemIds: Set<string>) {
  const ids = [...itemIds]
  let existing = 0
  for (let i = 0; i < ids.length; i += NewItemsBatchSize) {
    const { response } = await app.service('simpleSolrClient').select(SolrNamespaces.CollectionItems, {
      body: {
        query: '{!term f=col_id_s v=$collectionKey}',
        filter: '{!terms f=ci_id_s cache=false v=$itemIds}',
        limit: 0,
        params: { collectionKey: toCollectionId(pair), itemIds: ids.slice(i, i + NewItemsBatchSize).join(',') },
      },
    })
    if (!response) throw new Error('Missing number of existing items')
    existing += response.numFound
  }
  return ids.length - existing
}
