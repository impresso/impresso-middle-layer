import { SlimUser } from '@/authentication.js'
import { addItemsToCollection } from '@/jobs/collections/addItemsToCollection.js'
import { createAdditionRecord, recordFailure } from '@/jobs/collections/additionRecord.js'
import { checkQuerySize } from '@/jobs/collections/addQueryResultItemsToCollection.js'
import type { AddCollectableItemsFromFilters, UpdateCollectableItemsRequest } from '@/models/generated/app/requests.js'
import type { CollectableItemsUpdatedResponse } from '@/models/generated/app/responses.js'
import { SolrNamespaces } from '@/solr.js'
import { ImpressoApplication } from '@/types.js'
import { filterAdapter } from '@/util/models.js'
import { BadRequest, NotAuthenticated } from '@feathersjs/errors'
import { Id, NullableId } from '@feathersjs/feathers'

interface WithUser {
  user?: SlimUser
}

type Params = WithUser & {
  route?: {
    collection_id?: string
  }
}

// export type ICollectableItemsService = Pick<
//   ClientService<CollectableItemsUpdatedResponse, unknown, UpdateCollectableItemsRequest, unknown, PatchParams>,
//   'patch'
// >

const SupportedNamespaces = [SolrNamespaces.Search, SolrNamespaces.TextReusePassages]

export type ICollectableItemsService = {
  create(data: AddCollectableItemsFromFilters, params: Params): Promise<unknown>

  patch(
    id: Id | NullableId,
    data: UpdateCollectableItemsRequest,
    params: Params
  ): Promise<CollectableItemsUpdatedResponse>
}

export class CollectableItemsService implements ICollectableItemsService {
  protected readonly app: ImpressoApplication

  constructor(app: ImpressoApplication) {
    this.app = app
  }

  async create(data: AddCollectableItemsFromFilters, params: Params) {
    if (params.user?.id == null) throw new NotAuthenticated('User authentication required')

    const collectionId = params.route?.collection_id
    if (collectionId == null) throw new BadRequest('Collection ID not provided')

    if (SupportedNamespaces.includes(data.namespace) === false)
      throw new BadRequest(
        `Invalid namespace: ${data.namespace}. Supported namespaces: ${SupportedNamespaces.join(', ')}`
      )
    if (data.filters == null || data.filters.length === 0)
      throw new BadRequest('At least one filter must be provided to add items to collection')

    const queueService = this.app.service('queueService')
    const job = {
      userId: String(params.user.id),
      collectionId,
      solrNamespace: data.namespace,
      filters: data.filters.map(filterAdapter),
    } as const
    const { count } = await checkQuerySize(this.app, job)
    const record = await createAdditionRecord(this.app, { userId: job.userId, collectionId, total: count })
    const ref = { jobRecordId: record.id, userUid: params.user.uid }
    try {
      await queueService.addQueryResultItemsToCollection({ ...job, ...ref })
    } catch (error) {
      await recordFailure(this.app, ref)
      throw error
    }
    return { job: record.toJSON() }
  }

  async patch(id: Id | NullableId, data: UpdateCollectableItemsRequest, params: Params) {
    if (id != null) throw new BadRequest('Not a single item update endpoint')

    if (params.user?.id == null) throw new NotAuthenticated('User authentication required')
    const userId = String(params.user.id)

    const collectionId = params.route?.collection_id
    if (collectionId == null) throw new BadRequest('Collection ID not provided')

    if (data.add?.length || data.remove?.length) {
      await addItemsToCollection(this.app, { userId, collectionId, itemIds: data.add ?? [] }, data.remove ?? [])
    }

    return {
      totalAdded: data.add?.length ?? 0,
      totalRemoved: data.remove?.length ?? 0,
    }
  }
}
