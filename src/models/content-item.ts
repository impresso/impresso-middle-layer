/**
 * Solr Content Item Model
 */

// import type {
//   AccessRightFields,
//   ContentItemCore,
//   ContextualMetadataFields,
//   ImageFields,
//   SemanticEnrichmentsFields,
//   AudioFields,
// } from './generated/external/solr/ContentItem.js'

import type {
  AccessRightFields,
  CoreFields as ContentItemCore,
  ContextualMetadataFields,
  PaperFields as ImageFields,
  SemanticEnrichmentsFields,
  AudioFields,
} from './consolidated/solr/index.js'

import type { LanguageCode, TextContentFieldsWithLanguageSpecificFields as TextContentFields } from './solr.js'

import type {
  ContentItem,
  ContentItemAudioRecord,
  ContentItemAudioLocator,
  ContentItemNamedEntity,
  ContentItemTopic,
} from './generated/app/entities/contentItem.js'
import { bigIntToBase64Bytes, OpenPermissions } from '@/util/bigint.js'
import { asList, asNumberArray, parseDPFS, toPairs } from '@/util/solr/transformers.js'
import { setDifference } from '@/util/fn.js'
import { getNameFromId } from '@/utils/entity.utils.js'
import { IFragmentsAndHighlights } from './articles.model.js'
import { getContentItemMatches } from '@/services/search/search.extractors.js'
import { parsePlainsField, WithScore } from '@/util/solr/index.js'
import { getLineCoordinatesByPage, PageTokens } from '@/util/solr/lineCoordinates.js'
import { vectorToCanonicalEmbedding } from '@/services/impresso-embedder/impresso-embedder.class.js'
import { EmbeddingsConfig, MediaConfig } from './generated/app/configuration.js'
import { DefaultTextEmbeddingsConfig } from '@/util/configuration.js'
import { EntityMentionFields, getContentItemMentions } from '@/util/solr/entityMentions.js'
import { isEmpty } from 'lodash-es'

const ContentItemCoreFields = [
  'id',
  'meta_issue_id_s',
  'meta_source_type_s',
  'meta_date_dt',
  'meta_journal_s',
  'meta_source_medium_s',
] satisfies (keyof ContentItemCore)[]

const ContentItemContextualMetadataFields = [
  'meta_country_code_s',
  'meta_province_code_s',
  'meta_partnerid_s',
] satisfies (keyof ContextualMetadataFields)[]

const ContentItemAccessFields = [
  'rights_copyright_s',
  'rights_data_domain_s',
  'rights_bm_explore_l',
  'rights_bm_get_tr_l',
  'rights_bm_get_img_l',
] satisfies (keyof AccessRightFields)[]

interface IWildcardTextFields {
  'title_txt_*': string
  'content_txt_*': string
}

const WildcardTextFields = ['title_txt_*', 'content_txt_*'] satisfies (keyof IWildcardTextFields)[]
const NonWildcardTextFields = ['title_txt', 'content_txt'] satisfies (keyof Pick<
  TextContentFields,
  'content_txt' | 'title_txt'
>)[]
export const ContentTextFields = [...NonWildcardTextFields, ...WildcardTextFields]

const ContentItemTextFields = [
  'lg_s',
  'title_txt',
  'content_txt',
  'content_length_i',
  'doc_type_s',
  'item_type_s',
  'lg_orig_s',
  'snippet_plain',
] satisfies (keyof TextContentFields)[]

const ContentItemImageFields = [
  'cc_b',
  'front_b',
  'lb_plain',
  'nb_pages_i',
  'pb_plain',
  'rb_plain',
  'rc_plains',
  'page_id_ss',
  'page_nb_is',
  'pp_plain',
] satisfies (keyof ImageFields)[]

const ContentSemanticEnrichmentsFields = [
  'ocrqa_f',
  ...EntityMentionFields,
  'topics_dpfs',
  'gte_multi_v768',
  'gte_multi_v256',
] satisfies (keyof SemanticEnrichmentsFields)[]

const AudioContentFields = [
  'meta_duration_s',
  'meta_start_time_s',
  'nb_record_i',
  'record_id_ss',
  'record_nb_is',
  'rreb_plain',
  'ub_plain',
] satisfies (keyof AudioFields)[]

export type AllDocumentFields = Pick<ContentItemCore, (typeof ContentItemCoreFields)[0]> &
  Pick<ContextualMetadataFields, (typeof ContentItemContextualMetadataFields)[0]> &
  Pick<AccessRightFields, (typeof ContentItemAccessFields)[0]> &
  Pick<TextContentFields, (typeof ContentItemTextFields)[0]> &
  Pick<TextContentFields, `title_txt_${LanguageCode}` | `content_txt_${LanguageCode}`> &
  Pick<ImageFields, (typeof ContentItemImageFields)[0]> &
  Pick<SemanticEnrichmentsFields, (typeof ContentSemanticEnrichmentsFields)[0]> &
  Pick<AudioFields, (typeof AudioContentFields)[0]>

export type FullContentOnlyFieldsType =
  'lb_plain' | 'pb_plain' | 'rb_plain' | 'pp_plain' | 'content_txt_*' | 'rreb_plain' | 'ub_plain'

export type EmbeddingsFieldType = 'gte_multi_v768' | 'gte_multi_v256'

export type SlimDocumentFields = Omit<AllDocumentFields, FullContentOnlyFieldsType | EmbeddingsFieldType>

export type IFullContentItemFieldsNames = keyof (AllDocumentFields & IWildcardTextFields)

const FullContentOnlyFields = [
  'lb_plain',
  'pb_plain',
  'rb_plain',
  'pp_plain',
  'content_txt_*',
  'rreb_plain',
  'ub_plain',
] satisfies FullContentOnlyFieldsType[]

/**
 * Fields that contain embeddings vectors.
 * This is one level above "full content only" fields
 * and only should be fetched when embeddings are needed.
 */
export const EmbeddingsFields = ['gte_multi_v768', 'gte_multi_v256'] satisfies EmbeddingsFieldType[]

type ISlimContentItemFieldsNames = Exclude<IFullContentItemFieldsNames, FullContentOnlyFieldsType>

export const FullContentItemFieldsNames = [
  ...ContentItemCoreFields,
  ...ContentItemContextualMetadataFields,
  ...ContentItemAccessFields,
  ...ContentItemTextFields,
  ...ContentItemImageFields,
  ...ContentSemanticEnrichmentsFields,
  ...AudioContentFields,
  ...WildcardTextFields,
] satisfies IFullContentItemFieldsNames[]

export const SlimContentItemFieldsNames = [
  ...setDifference(setDifference(FullContentItemFieldsNames, FullContentOnlyFields), EmbeddingsFields),
] satisfies ISlimContentItemFieldsNames[]

type XYWH = [number, number, number, number] // x, y, width, height

interface PageRegionCoordintates {
  pid: string // page ID
  c: XYWH[] // coordinates of the regions on the page:
}

interface AudioRecordTimecode {
  s: number // start character offset
  l: number // length of the record section in characters
  tc: [number, number] // start and length in seconds
}

interface AudioRecordTimecodes {
  id: string // record ID
  n?: number // record number
  s?: [number, number] // start and end timecodes
  t: AudioRecordTimecode[]
}

interface PageTokenCoordinates {
  c: XYWH
  s: number // start character offset
  l: number // length of the text section in characters
}

interface PageRegionsCoordinates {
  id: string // page ID
  n: number // page number
  r?: XYWH[] // region coordinates
  t?: PageTokenCoordinates[] // text coordinates
}

const parseAudioRecordTimecodes = (field?: string | AudioRecordTimecodes[]): AudioRecordTimecodes[] => {
  if (!field) return []
  if (typeof field === 'string') {
    return JSON.parse(field) as AudioRecordTimecodes[]
  }
  return field as AudioRecordTimecodes[]
}

const parseContentItemEntityDPFS = (dpfs?: string[] | null): ContentItemNamedEntity[] => {
  return parseDPFS(
    ([id, count]) => ({
      id,
      count: parseInt(count, 10),
      label: getNameFromId(id),
    }),
    dpfs == null ? undefined : [dpfs.join(' ')]
  )
}

const parseContentItemTopicDPFS = (dpfs?: string[]): Pick<ContentItemTopic, 'id' | 'relevance'>[] => {
  return parseDPFS(
    ([id, count]) => ({
      id,
      relevance: parseFloat(count),
    }),
    dpfs
  )
}

const toAudioSegmentLocator = (tc: AudioRecordTimecode, utterancesEndOffsets: number[]): ContentItemAudioLocator => {
  const utteranceIndex = utterancesEndOffsets.reduce<number | undefined>((utteranceIndex, endOffset, currentIndex) => {
    if (endOffset > tc.s) return utteranceIndex
    return currentIndex + 1
  }, 0)

  return {
    textLocation: [tc.s, tc.l],
    timeCode: tc.tc,
    utteranceIndex,
  }
}

const toUtteranceLocator = (
  breakStartOffset: number,
  breakEndOffset: number,
  audioSegmentsLocators: ContentItemAudioLocator[]
): ContentItemAudioLocator | undefined => {
  const startLocator = audioSegmentsLocators.find(({ textLocation }) => textLocation?.[0] === breakStartOffset)
  const endLocator = audioSegmentsLocators.find(({ textLocation }) => textLocation?.[0] === breakEndOffset)

  const [timeCodeStart, timeCodeEnd] = [startLocator?.timeCode?.[0], endLocator?.timeCode?.[0]]

  if (timeCodeStart === undefined || timeCodeEnd === undefined) {
    return undefined
  }

  return {
    textLocation: [breakStartOffset, breakEndOffset - breakStartOffset],
    timeCode: [timeCodeStart, timeCodeEnd - timeCodeStart],
  }
}

export const asObjectOrUndefined = (value: Record<string, unknown>): Record<string, unknown> | undefined => {
  const entries = Object.entries(value).filter(([k, v]) => v !== undefined && (Array.isArray(v) ? v.length > 0 : true))
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

const buildAudioFileUrl = (
  recordId: string,
  partnerId: string,
  media: Pick<MediaConfig, 'host' | 'path'> | undefined
): string => {
  const idParts = recordId.split('-')
  const idPrefix = idParts.slice(0, idParts.length - 1).join('/')
  const host = media?.host ?? 'https://dev.impresso-project.ch'
  const path = media?.path ?? '/media'
  return `${host}${path}/audio/${partnerId}/${idPrefix}/${recordId}.mp3`
}

/**
 * Type guard to check if a document has full content fields.
 * @param doc The document to check.
 * @returns true if the document is of type AllDocumentFields, false if SlimDocumentFields.
 */
const isFullDocument = (
  doc: WithScore<AllDocumentFields | SlimDocumentFields>
): doc is WithScore<AllDocumentFields> => {
  const isFullContent = FullContentOnlyFields.some(field => field in doc)
  const isEmbedding = EmbeddingsFields.some(field => field in doc)
  return isFullContent || isEmbedding
}

/**
 * Tiny utility to get the first non-empty value of a field that may be a single value or an array.
 * Empty means undefined, null or an empty string.
 * @template T The type of the value(s).
 * @param value The value to get the first element of.
 * @returns The first non-empty element, or undefined if there is none.
 */
export const extractFirstAvailableValue = <T>(value: T | T[] | undefined | null): T | undefined => {
  const first = Array.isArray(value) ? value.find(v => !isEmpty(v)) : value
  return isEmpty(first) ? undefined : (first as T)
}
/**
 * Converts a Solr document to a ContentItem.
 * @param doc The Solr document to convert.
 * @param opts An optional parameter with optional `maxScore` that should be used as score denominator.
 * @returns The converted ContentItem.
 */
export const toContentItem = (
  doc: WithScore<AllDocumentFields | SlimDocumentFields>,
  { maxScore, media }: { maxScore?: number; media?: Pick<MediaConfig, 'host' | 'path'> } = {},
  embeddingsConfig?: EmbeddingsConfig
): ContentItem => {
  const regionCoordinates = asList<PageRegionCoordintates>(parsePlainsField(doc, 'rc_plains'))

  // The tokens are only fetched with the full document.
  const lineCoordinates =
    isFullDocument(doc) && doc.pp_plain != null
      ? getLineCoordinatesByPage(asList<PageTokens>(doc.pp_plain) ?? [], asNumberArray(doc.lb_plain) ?? [])
      : undefined

  const namedEntities = asObjectOrUndefined({
    persons: parseContentItemEntityDPFS(doc.pers_entity_ids_dpfs),
    locations: parseContentItemEntityDPFS(doc.loc_entity_ids_dpfs),
    newsagencies: parseContentItemEntityDPFS(doc.pressagency_entity_ids_dpfs),
    organisations: parseContentItemEntityDPFS(doc.org_entity_ids_dpfs),
    radiostations: parseContentItemEntityDPFS(doc.radiostation_entity_ids_dpfs),
  })
  const mentions = asObjectOrUndefined(getContentItemMentions(doc))

  const embeddingsField = embeddingsConfig?.textEmbeddings?.solrField ?? DefaultTextEmbeddingsConfig.solrField
  const embeddingsTag = embeddingsConfig?.textEmbeddings?.tag ?? DefaultTextEmbeddingsConfig.tag

  return {
    id: doc.id,
    issueId: doc.meta_issue_id_s,
    // NOTE: Score normalisation is disabled because it may lead to unexpected
    // interpretation when embedding search method is used.
    // For more information see https://github.com/impresso/impresso-middle-layer/issues/719
    // ...(doc.score != undefined ? { relevanceScore: doc.score / (maxScore ?? 1) } : {}),
    ...(doc.score != undefined ? { relevanceScore: doc.score } : {}),
    meta: {
      sourceType: doc.meta_source_type_s,
      date: doc.meta_date_dt,
      mediaId: doc.meta_journal_s,
      sourceMedium: doc.meta_source_medium_s,
      countryCode: doc.meta_country_code_s,
      provinceCode: doc.meta_province_code_s,
      partnerId: doc.meta_partnerid_s,
    },
    access: {
      copyright: doc.rights_copyright_s ?? 'und',
      dataDomain: doc.rights_data_domain_s,
      accessBitmaps: {
        explore: bigIntToBase64Bytes(BigInt(doc.rights_bm_explore_l ?? OpenPermissions)),
        getTranscript: bigIntToBase64Bytes(BigInt(doc.rights_bm_get_tr_l ?? OpenPermissions)),
        getImages: bigIntToBase64Bytes(BigInt(doc.rights_bm_get_img_l ?? OpenPermissions)),
      },
    },
    text: {
      title:
        doc[`title_txt_${doc.lg_s as LanguageCode}`] ??
        doc[`title_txt_${doc.lg_orig_s as LanguageCode}`] ??
        extractFirstAvailableValue(doc['title_txt']),
      content:
        doc[`content_txt_${doc.lg_s as LanguageCode}`] ??
        doc[`content_txt_${doc.lg_orig_s as LanguageCode}`] ??
        extractFirstAvailableValue(doc['content_txt']),
      contentLength: doc.content_length_i ?? 0,
      documentType: doc.doc_type_s,
      itemType: doc.item_type_s,
      langCode: doc.lg_s,
      originalLangCode: doc.lg_orig_s,
      snippet: doc.snippet_plain,
    },
    facsimile: {
      isCoordinatesConverted: doc.cc_b,
      isFrontPage: doc.front_b,
      lineBreaks: isFullDocument(doc) ? asNumberArray(doc.lb_plain) : [],
      pagesCount: doc.nb_pages_i,
      paragraphBreaks: isFullDocument(doc) ? asNumberArray(doc.pb_plain) : [],
      regionBreaks: isFullDocument(doc) ? asNumberArray(doc.rb_plain) : [],
      pages: doc.page_id_ss?.map((pageId: string, idx: number) => {
        return {
          id: pageId,
          number: doc.page_nb_is?.[idx],
          regionCoordinates: regionCoordinates?.find(p => p.pid === pageId)?.c ?? [],
          ...(lineCoordinates != null ? { lineCoordinates: lineCoordinates.get(pageId) ?? [] } : {}),
        }
      }),
    },
    semanticEnrichments: {
      ocrQuality: doc.ocrqa_f == null ? undefined : doc.ocrqa_f,
      ...(namedEntities != null ? { namedEntities } : {}),
      ...(mentions != null ? { mentions } : {}),
      topics: parseContentItemTopicDPFS(doc.topics_dpfs),
      ...(isFullDocument(doc) && doc[embeddingsField] != null
        ? { embeddings: [vectorToCanonicalEmbedding(doc[embeddingsField], embeddingsTag)] }
        : {}),
    },
    audio: {
      duration: doc.meta_duration_s,
      startTime: doc.meta_start_time_s,
      recordsCount: doc.nb_record_i,
      records: doc.record_id_ss?.map((recordId: string, idx: number) => {
        const utterancesEndOffsets = asList<number>(isFullDocument(doc) ? doc.ub_plain : undefined) ?? []

        const audioSegmentsLocators = parseAudioRecordTimecodes(isFullDocument(doc) ? doc.rreb_plain : undefined)
          .find(r => r.id === recordId)
          ?.t?.map(item => toAudioSegmentLocator(item, utterancesEndOffsets))

        // Uncomment if we want to provide utterances as their own locators.
        // const utterancesLocators = toPairs(asList<number>(doc.ub_plain) ?? [], 0)
        //   .map(([startOffset, endOffset]) => {
        //     return toUtteranceLocator(startOffset, endOffset, audioSegmentsLocators ?? [])
        //   })
        //   .filter(item => item != null)
        return {
          id: recordId,
          number: doc.record_nb_is?.[idx],
          audioSegmentsLocators,
          audioFileUrl: buildAudioFileUrl(recordId, doc.meta_partnerid_s!, media),
          // utterancesLocators,
        } satisfies ContentItemAudioRecord
      }),
    },
  }
}

export const withMatches = (contentItem: ContentItem, fragmentsAndHighlighting: IFragmentsAndHighlights) => {
  return {
    ...contentItem,
    text: {
      ...contentItem.text,
      matches: getContentItemMatches(contentItem, undefined, fragmentsAndHighlighting),
    },
  } satisfies ContentItem
}
