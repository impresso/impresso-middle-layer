import { BadRequest, Conflict, MethodNotAllowed, NotAuthenticated, NotFound } from '@feathersjs/errors'
import type { Id, Params } from '@feathersjs/feathers'
import { col, fn, Op, UniqueConstraintError, where } from 'sequelize'
import type { SlimUser } from '@/authentication.js'
import type { PublicFindResponse } from '@/models/common.js'
import SearchQuery, { createSearchQueryId } from '@/models/search-queries.model.js'
import type { ImpressoApplication } from '@/types.js'
import { parseFindQuery } from './search-queries.query.js'
import type { SearchQueriesFindQuery } from './search-queries.query.js'

export interface SearchQueryCreate {
  name: string
  description: string
  data: string
  countItems: number | string
}

export interface SearchQueryPatch {
  name?: string
  description?: string
  countItems?: number | string
}

export interface SearchQueryResult {
  id: string
  name: string
  description: string
  data: string
  creationDate: Date
  lastModifiedDate: Date
  countItems: number
  creator?: { uid: string; username: string }
}

export interface SearchQueryParams extends Params<SearchQueriesFindQuery> {
  user?: SlimUser
}

function requireUser(params?: SearchQueryParams): SlimUser {
  if (params?.user?.id == null || !params.user.uid) throw new NotAuthenticated('Authenticated user is required')
  return params.user
}

function normalizeCount(value: number | string): number {
  if (typeof value === 'string' && !/^\d+$/.test(value))
    throw new BadRequest('countItems must be an unsigned 32-bit integer')
  const count = Number(value)
  if (!Number.isInteger(count) || count < 0 || count > 4294967295) {
    throw new BadRequest('countItems must be an unsigned 32-bit integer')
  }
  return count
}

function serialize(record: SearchQuery): SearchQueryResult {
  const creator = record.creator?.toJSON()
  return {
    id: record.id,
    name: record.name ?? '',
    description: record.description ?? '',
    data: record.data ?? '',
    creationDate: record.creationDate,
    lastModifiedDate: record.lastModifiedDate,
    countItems: record.countItems,
    ...(creator ? { creator: { uid: creator.uid, username: creator.username } } : {}),
  }
}

function handleWriteError(error: unknown): never {
  if (error instanceof UniqueConstraintError) {
    throw new Conflict(`ConstraintValidationFailed: ${error.errors.map(item => item.message)}`)
  }
  throw error
}

export class SearchQueriesService {
  private readonly model: typeof SearchQuery
  private readonly searchFunction: 'instr' | 'strpos'

  constructor(app: ImpressoApplication) {
    const sequelize = app.get('sequelizeClient')
    if (!sequelize) throw new Error('sequelizeClient is required')
    this.model = SearchQuery.initialize(sequelize)
    this.searchFunction = sequelize.getDialect() === 'postgres' ? 'strpos' : 'instr'
  }

  async find(params?: SearchQueryParams): Promise<PublicFindResponse<SearchQueryResult>> {
    const user = requireUser(params)
    const { limit = 10, offset = 0, term: rawTerm, order_by } = params?.query ?? {}
    const { term, order } = parseFindQuery(rawTerm, order_by)
    // INSTR/STRPOS treat % and _ literally instead of as LIKE wildcards.
    const search = term
      ? where(fn(this.searchFunction, fn('lower', col('searchquery.description')), term.toLowerCase()), { [Op.gt]: 0 })
      : undefined
    const { rows, count: total } = await this.model.findAndCountAll({
      distinct: true,
      col: 'searchquery.id',
      where: { creatorId: user.id, ...(search ? { [Op.and]: [search] } : {}) },
      limit,
      offset,
      order: [
        [order.field, order.direction],
        ['id', 'ASC'],
      ],
    })
    return {
      data: rows.map(serialize),
      pagination: { total, limit, offset },
    }
  }

  async get(id: Id, params?: SearchQueryParams): Promise<SearchQueryResult> {
    const user = requireUser(params)
    const record = await this.model.findOne({ where: { id: String(id), creatorId: user.id } })
    if (!record) throw new NotFound(`Search query '${id}' not found`)
    return serialize(record)
  }

  async create(data: SearchQueryCreate, params?: SearchQueryParams): Promise<SearchQueryResult> {
    const user = requireUser(params)
    const id = createSearchQueryId(user.uid, data.data)
    if (id.length > 50) throw new BadRequest('Search query ID exceeds 50 characters')
    try {
      await this.model.create({
        id,
        name: data.name,
        description: data.description,
        data: data.data,
        countItems: normalizeCount(data.countItems),
        creatorId: user.id,
      })
    } catch (error) {
      handleWriteError(error)
    }
    return this.get(id, params)
  }

  async patch(id: Id | null, data: SearchQueryPatch, params?: SearchQueryParams): Promise<SearchQueryResult> {
    const user = requireUser(params)
    if (id == null) throw new MethodNotAllowed('Bulk patch is not supported')
    const changes = {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.countItems !== undefined ? { countItems: normalizeCount(data.countItems) } : {}),
      lastModifiedDate: new Date(),
    }
    try {
      const [updated] = await this.model.update(changes, { where: { id: String(id), creatorId: user.id } })
      if (!updated) throw new NotFound(`Search query '${id}' not found`)
    } catch (error) {
      handleWriteError(error)
    }
    return this.get(id, params)
  }

  async remove(id: Id | null, params?: SearchQueryParams) {
    const user = requireUser(params)
    if (id == null) throw new MethodNotAllowed('Bulk remove is not supported')
    const removed = await this.model.destroy({ where: { id: String(id), creatorId: user.id } })
    if (!removed) throw new NotFound(`Search query '${id}' not found`)
    return { params: { id }, removed }
  }
}
