import { EntityDetails } from '@/models/generated/deprecated/models.js'
import {
  EntityDetails as EntityDetailsPublic,
  WikidataPerson,
  WikidataLocation,
  WikidataItem,
} from '@/models/generated/app/entities.js'
import type { ExternalResources } from '@/services/wikidata.js'

type WikidataDetails = NonNullable<EntityDetails['wikidata']> & ExternalResources

const pickExternalResources = ({ hdsId, wikipedia }: ExternalResources): ExternalResources => ({
  ...(hdsId != null && { hdsId }),
  ...(wikipedia != null && { wikipedia }),
})

const transformDateTimeISO = (input?: any): string | undefined => {
  if (input === undefined) {
    return undefined
  }
  const d = new Date(input.replace(/^\+/, ''))
  if (!isNaN(d.getTime())) {
    return d.toISOString()
  }
}

const transformNumber = (input?: any): number | undefined => {
  const value = parseFloat(input)
  if (isNaN(value)) {
    return undefined
  }
  return value
}

const transformWikidataLocation = (input?: WikidataDetails): WikidataLocation | undefined => {
  if (input?.type === 'location') {
    return {
      id: input.id,
      type: 'location',
      labels: input.labels,
      descriptions: input.descriptions,
      ...pickExternalResources(input),
      coordinates: {
        latitude: transformNumber(input.coordinates?.latitude),
        longitude: transformNumber(input.coordinates?.longitude),
      },
    } satisfies WikidataLocation
  }
}

const transformWikidataHuman = (input?: WikidataDetails): WikidataPerson | undefined => {
  if (input?.type === 'human') {
    return {
      id: input.id,
      type: 'human',
      labels: input.labels,
      descriptions: input.descriptions,
      ...pickExternalResources(input),
      birthDate: transformDateTimeISO(input.birthDate),
      deathDate: transformDateTimeISO(input.deathDate),
      birthPlace: transformWikidataLocation(input.birthPlace as unknown as WikidataDetails | undefined),
      deathPlace: transformWikidataLocation(input.deathPlace as unknown as WikidataDetails | undefined),
    } satisfies WikidataPerson
  }
}

const transformWikidataItem = (input?: WikidataDetails): WikidataItem | undefined => {
  if (input?.type === 'item') {
    return {
      id: input.id,
      type: 'item',
      labels: input.labels,
      descriptions: input.descriptions,
      ...pickExternalResources(input),
    } satisfies WikidataItem
  }
}

const transformWikidataDetails = (
  input?: WikidataDetails
): WikidataPerson | WikidataLocation | WikidataItem | undefined => {
  if (input?.type === 'human') return transformWikidataHuman(input)
  if (input?.type === 'location') return transformWikidataLocation(input)
  if (input?.type === 'item') return transformWikidataItem(input)
  return undefined
}

export const transformEntityDetails = (
  input: Omit<EntityDetails, 'wikidata'> & { wikidata?: WikidataDetails }
): EntityDetailsPublic => {
  return {
    id: input.id,
    label: input.name,
    totalContentItems: input.countItems,
    totalMentions: input.countMentions,
    type: input.type,
    wikidataId: input.wikidataId,
    wikidataDetails: transformWikidataDetails(input.wikidata),
  }
}
