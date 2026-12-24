import Entity from '@/models/entities.model.js'
import { getLogger } from '@/logger.js'
import { mediaSourceToNewspaper } from '@/services/newspapers/newspapers.class.js'
import type { SolrNamespace } from '@/solr.js'
import { SolrNamespaces } from '@/solr.js'
import { EntityTypeAliases } from '@/utils/entity.utils.js'

import { parse as chronoParse, type ParsedComponents } from 'chrono-node'
import moment from 'moment'

import { toPlainText } from '@/helpers.js'
import { NotFound } from '@feathersjs/errors'
import type { Params } from '@feathersjs/feathers'

import type { SlimUser } from '@/authentication.js'
import type { SuggestEntry } from '@/internalServices/simpleSolr.js'
import { Collection } from '@/models/generated/app/entities.js'
import { Newspaper as INewspaper } from '@/models/generated/deprecated/models.js'
import Mention from '@/models/mentions.model.js'
import {
  IDateRangeSuggestion,
  IRegexSuggestion,
  isDateRangeSuggestion,
  isSuggestion,
  ISuggestion,
  Suggestion,
} from '@/models/suggestions.model.js'
import Topic from '@/models/topics.model.js'
import type { ImpressoApplication } from '@/types.js'

const logger = getLogger(['impresso', 'services', 'suggestions'])

const MULTI_YEAR_RANGE = /^\s*(\d{4})(\s*(to|-)\s*(\d{4})\s*)?$/

const EntitySuggesterDictionary = 'e_suggester_infix'
const EntitySuggestionsLimit = 3
const EntitySuggestionsOverFetchFactor = 4
const TopicSuggesterDictionary = 't_suggester_infix'
const TopicSuggestionsLimit = 3

interface SuggestionQuery {
  q: string
}

type SuggestionsParams = Params<SuggestionQuery> & { user?: SlimUser }

const asMentionSuggestion = (doc: SuggestEntry): ISuggestion<Mention> => {
  const item = Mention.solrFactory()(doc)
  return new Suggestion({
    q: item.name,
    h: doc.term,
    type: 'mention',
    item,
    weight: item.frequence,
  })
}

const asTopicSuggestion = (doc: SuggestEntry): ISuggestion<Topic> => {
  const topic = Topic.solrSuggestFactory()(doc)
  return new Suggestion({
    q: topic.id,
    h: topic.getExcerpt()?.join(' ') ?? '',
    type: 'topic',
    item: topic,
  })
}

const asRegexSuggestions = async (query: SuggestionQuery): Promise<IRegexSuggestion[]> => {
  if (query.q.indexOf('/') === 0) {
    try {
      RegExp(query.q)
    } catch (e) {
      return []
    }
    return [
      {
        type: 'regex',
        q: query.q,
        context: 'include',
      },
    ] satisfies IRegexSuggestion[]
  }
  return []
}

/** The smallest unit the user actually typed. Chrono fills in the missing ones (e.g. day 1). */
const getPrecision = (date: ParsedComponents): 'day' | 'month' | 'year' => {
  if (date.isCertain('day')) return 'day'
  if (date.isCertain('month')) return 'month'
  return 'year'
}

/** Content items are dated at midnight UTC: ignore the time and the server time zone. */
const asUtcDay = (date: ParsedComponents) =>
  moment.utc({ year: date.get('year')!, month: date.get('month')! - 1, day: date.get('day')! })

export const asDaterangeSuggestions = async (query: SuggestionQuery): Promise<IDateRangeSuggestion[]> => {
  const myears = query.q.match(MULTI_YEAR_RANGE)

  if (myears) {
    const start = moment.utc(`${myears[1]}-01-01`).format()
    const end = moment
      .utc(myears[4] ? `${myears[4]}-12-31` : `${myears[1]}-12-31`)
      .endOf('day')
      .format()

    return [
      {
        type: 'daterange',
        context: 'include',
        daterange: `${start} TO ${end}`,
      },
    ] satisfies IDateRangeSuggestion[]
  }

  // if a date hasn't been recognized by our basic regex.
  const asdate = chronoParse(query.q)

  if (asdate.length === 0) return []

  const dateSuggestions = asdate.map(({ start, end, text }): IDateRangeSuggestion | undefined => {
    // Without a year chrono assumes the current or next one, which is outside of the corpus.
    if (!start.isCertain('year') && !end?.isCertain('year')) return undefined

    const from = asUtcDay(start).startOf(getPrecision(start))
    const to = asUtcDay(end ?? start).endOf(getPrecision(end ?? start))

    // "December to February 1911": the year is only given for the end of the range.
    if (from.isAfter(to) && !start.isCertain('year')) from.subtract(1, 'year')

    return {
      type: 'daterange',
      text,
      context: 'include',
      daterange: `${from.format()} TO ${to.format()}`,
    }
  })

  return dateSuggestions.filter(isDateRangeSuggestion)
}

export class Service {
  app: ImpressoApplication
  name: string

  constructor({ app, name }: { app: ImpressoApplication; name: string }) {
    this.app = app
    this.name = name
  }

  get solr() {
    return this.app.service('simpleSolrClient')
  }

  async suggestNewspapers({ q }: { q: string }): Promise<ISuggestion<INewspaper>[]> {
    const mediaSources = await this.app.service('media-sources').findMediaSources({
      term: q,
      limit: 3,
      offset: 0,
      type: 'newspaper',
    })
    const newspapers = mediaSources.data.map(mediaSourceToNewspaper)

    return newspapers.map(d => {
      return new Suggestion<INewspaper>({
        type: 'newspaper',
        h: d.name,
        q: d.id,
        item: d,
      })
    })
  }

  async suggestCollections({ q, user }: { q: string; user?: SlimUser }): Promise<Suggestion<Collection>[]> {
    if (!user || !user.id) return Promise.resolve([])
    const collections = await this.app.service('collections').find({
      query: {
        term: q,
        limit: 3,
      },
      user,
    })

    return collections.data.map(c => {
      return new Suggestion<Collection>({
        q: c.id,
        h: c.title ?? '',
        type: 'collection',
        item: c,
      })
    })
  }

  async suggestItem<T>(
    q: string,
    type: SolrNamespace,
    builder: (doc: SuggestEntry) => Suggestion<T>,
    { dictionary, count = 3 }: { dictionary?: string; count?: number } = {}
  ): Promise<Suggestion<T>[]> {
    const result = await this.solr.suggest(type, { q, count, dictionary })
    return (result.suggestions ?? []).map(builder)
  }

  async suggestEntities({
    q,
    type,
    limit = EntitySuggestionsLimit,
  }: {
    q: string
    type?: string
    limit?: number
  }): Promise<ISuggestion<Entity>[]> {
    if (!q.trim()) return []
    const solrType = type == null || type === 'entity' ? undefined : (EntityTypeAliases[type] ?? type)
    // The suggester returns one entry per indexed label, so the same entity
    // can appear several times: over-fetch and keep the first entry per id.
    const result = await this.solr.suggest(SolrNamespaces.Entities, {
      q,
      count: limit * EntitySuggestionsOverFetchFactor,
      dictionary: EntitySuggesterDictionary,
      cfq: solrType,
    })
    const toEntity = Entity.solrSuggestFactory()
    const suggestions = new Map<string, ISuggestion<Entity>>()
    for (const entry of result.suggestions ?? []) {
      if (suggestions.size >= limit) break
      const item = toEntity(entry)
      if (item == null || suggestions.has(item.id)) continue
      suggestions.set(
        item.id,
        new Suggestion({
          q: item.id,
          h: entry.term,
          type: item.type,
          item,
          weight: entry.weight,
        })
      )
    }
    return [...suggestions.values()]
  }

  async suggestMentions({ q }: { q: string }) {
    if (!q.trim()) return []
    const result = await this.solr.suggest(SolrNamespaces.Mentions, {
      q,
      count: 3,
      dictionary: 'm_suggester_infix',
    })
    return (result.suggestions ?? []).map(asMentionSuggestion)
  }

  async suggestTopics({ q }: { q: string }) {
    const r = await this.suggestItem(q, SolrNamespaces.Topics, asTopicSuggestion, {
      dictionary: TopicSuggesterDictionary,
      count: TopicSuggestionsLimit,
    })
    return r
  }

  async get(type: string, params: SuggestionsParams) {
    switch (type) {
      case 'topic':
        return this.suggestTopics({
          q: toPlainText(params.query!.q),
        })
      case 'newspaper':
        return this.suggestNewspapers({
          q: toPlainText(params.query!.q),
        })
      case 'collection':
        return this.suggestCollections({
          q: toPlainText(params.query!.q),
          user: params.user,
        })
      case 'person':
      case 'location':
      case 'entity':
      case 'organization':
      case 'nag':
      case 'organisation':
      case 'newsagency':
      case 'radiostation':
        return this.suggestEntities({
          q: toPlainText(params.query!.q),
          type,
        })
      case 'mention':
        return this.suggestMentions({
          q: toPlainText(params.query!.q),
        })
      default:
        throw new NotFound()
    }
  }

  async find(params: SuggestionsParams): Promise<{ data: ISuggestion<any>[] }> {
    logger.debug(`[find] params.query.q: ${params.query?.q}`)

    const qPlainText = toPlainText(params.query!.q)

    if (!qPlainText.length) {
      return {
        data: [],
      }
    }

    const suggestionsSets = await Promise.all([
      asRegexSuggestions(params.query!),
      asDaterangeSuggestions(params.query!),
      this.suggestNewspapers({
        q: qPlainText,
      }),
      this.suggestTopics({
        q: qPlainText,
      }),
      this.suggestMentions({
        q: qPlainText,
      }),
      this.suggestEntities({
        q: qPlainText,
        type: 'person',
      }),
      this.suggestEntities({
        q: qPlainText,
        type: 'location',
      }),
      this.suggestEntities({
        q: qPlainText,
        type: 'organization',
      }),
      this.suggestEntities({
        q: qPlainText,
        type: 'newsagency',
      }),
      this.suggestEntities({
        q: qPlainText,
        type: 'radiostation',
      }),
    ])

    return {
      data: suggestionsSets.flat().filter(isSuggestion),
    }
  }
}

export default function (options: { app: ImpressoApplication; name: string }) {
  return new Service(options)
}
