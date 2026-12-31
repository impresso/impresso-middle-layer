import type { Image as ImageDocument } from '@/models/consolidated/solr/index.js'
import { invertRecord } from '@/util/fn.js'
import visualContentSchema from '../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l0.v1.schema.json' with { type: 'json' }
import techniqueSchema from '../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l1.v1.schema.json' with { type: 'json' }
import communicationGoalSchema from '../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l2.v1.schema.json' with { type: 'json' }
import visualContentTypeSchema from '../../impresso-schemas/json/impresso-2/semantic-enrichment/common/image-typology-v2-class.l3.v1.schema.json' with { type: 'json' }

interface ImageTypeClassSchema {
  oneOf: { const: string | null; title: string }[]
}

const toLabels = ({ oneOf }: ImageTypeClassSchema): Record<string, string> =>
  Object.fromEntries(oneOf.flatMap(({ const: value, title }) => (value == null ? [] : [[value, title]])))

export type ImageTypeField = keyof Pick<ImageDocument, 'type_l0_tp' | 'type_l1_tp' | 'type_l2_tp' | 'type_l3_tp'>

/**
 * Mapping of image type field to a mapping of their Solr values to their labels.
 * The labels are the titles in `impresso-schemas`.
 */
export const ImageTypeValueLookup: Record<ImageTypeField, Record<string, string>> = {
  type_l0_tp: toLabels(visualContentSchema),
  type_l1_tp: toLabels(techniqueSchema),
  type_l2_tp: toLabels(communicationGoalSchema),
  type_l3_tp: toLabels(visualContentTypeSchema),
}

/** Former labels, still accepted in filters so that existing links keep working. */
const FormerImageTypeLabels: Record<ImageTypeField, Record<string, string>> = {
  type_l0_tp: {
    'Not an Image': 'not_image',
    'Non-image region': 'not_image',
  },
  type_l1_tp: {
    Photograph: 'photograph',
    'Not a Photograph': 'not_photograph',
  },
  type_l2_tp: {
    'Informative or Illustrative': 'informative_or_illustrative',
  },
  type_l3_tp: {
    'Caricature or Humoristic Drawing': 'caricature_humoristic_drawing',
    'Comic Strip': 'comic_strip',
    'Illustrated Story': 'illustrated_story',
    'Technical Drawing': 'technical_drawing',
    'Human Representation - Fashion Visual': 'human_rep_fashion_visual',
    'Human Representation - Portrait': 'human_rep_portrait',
    'Human Representation - Scene': 'human_rep_scene',
    'Scenery or Landscape': 'scenery_landscape',
    'Map - Geological': 'map_geological',
    'Map - Geopolitical': 'map_geopolitical',
    'Map - Physical or Roadmap': 'map_physical_or_roadmap',
    'Map - Plan': 'map_plan',
    'Map - Weather': 'map_weather',
    'Weather Infographic': 'weather_infographic',
    'Non-Figurative Visual Content': 'non_figurative_visual_content',
    'Ornament or Illustrated Title': 'ornament_illustrated_title',
  },
}

/** Solr value of an image type given as a value, a label or a former label. */
export const toImageTypeValue = (field: ImageTypeField, valueOrLabel: string): string =>
  FormerImageTypeLabels[field][valueOrLabel] ?? invertRecord(ImageTypeValueLookup[field])[valueOrLabel] ?? valueOrLabel
