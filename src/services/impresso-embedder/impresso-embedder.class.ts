import { BadRequest } from '@feathersjs/errors'
import { ImpressoImageEmbeddingRequest, ImpressoTextEmbeddingRequest } from '@/models/generated/app/requests.js'
import { ImpressoEmbeddingResponse } from '@/models/generated/app/responses.js'
import { IFetchClient } from '@/utils/http/client/base.js'
import { createFetchClient } from '@/utils/http/client/index.js'
import { sendDownstreamRequest } from '@/utils/downstream-service.js'
import { EmbeddingsConfig } from '@/models/generated/app/configuration.js'
import { DefaultTextEmbeddingsConfig, getTextEmbeddingsDimensions } from '@/util/configuration.js'

type V2TextModel = 'gte' | 'openclip' | 'siglip2'
type V2ImageModel = 'dinov2' | 'openclip' | 'siglip2'

interface TextDownstreamRequest {
  model: V2TextModel
  data: string
  dimensions?: number
}

interface ImageDownstreamRequest {
  model: V2ImageModel
  bytes_b64: string
}

interface DownstreamResponse {
  embedding: number[]
}

/**
 * Mapping from IML embedding model tags to the model names of the v2 annotation API.
 */
const ImageModelToV2Model = {
  'dinov2-1024': 'dinov2',
  'openclip-768': 'openclip',
  'siglip2-768': 'siglip2',
} satisfies Record<NonNullable<ImpressoImageEmbeddingRequest['model']>, V2ImageModel>

const TextModelToV2Model = {
  'gte-768': 'gte',
  'gte-256': 'gte',
  'openclip-768': 'openclip',
  'siglip2-768': 'siglip2',
} satisfies Record<NonNullable<ImpressoTextEmbeddingRequest['model']>, V2TextModel>

const imageToDownstreamImageRequest = (
  data: ImpressoImageEmbeddingRequest,
  model: NonNullable<ImpressoImageEmbeddingRequest['model']>
): ImageDownstreamRequest => ({
  model: ImageModelToV2Model[model],
  bytes_b64: data.bytes,
})

const isGteModel = (model: NonNullable<ImpressoTextEmbeddingRequest['model']>): model is 'gte-768' | 'gte-256' =>
  model === 'gte-768' || model === 'gte-256'

const textToDownstreamTextRequest = (
  data: ImpressoTextEmbeddingRequest,
  model: NonNullable<ImpressoTextEmbeddingRequest['model']>
): TextDownstreamRequest => {
  const v2Model = TextModelToV2Model[model]
  return {
    model: v2Model,
    data: data.text,
    ...(isGteModel(model) ? { dimensions: getTextEmbeddingsDimensions(model) } : {}),
  }
}

const numberVectorToBase64 = (vector: number[]): string => {
  const floatArray = new Float32Array(vector)
  return Buffer.from(floatArray.buffer).toString('base64')
}

export const vectorToCanonicalEmbedding = (vector: number[], modelTag: string): string => {
  return `${modelTag}:${numberVectorToBase64(vector)}`
}

const downstreamResponseToEmbeddingResponseBuilder =
  (model: string) =>
  (data: DownstreamResponse): ImpressoEmbeddingResponse => ({
    embedding: vectorToCanonicalEmbedding(data.embedding, model),
  })

type ImageSearchTarget = ImpressoImageEmbeddingRequest['searchTarget']
type ImageModel = NonNullable<ImpressoImageEmbeddingRequest['model']>
type TextModel = NonNullable<ImpressoTextEmbeddingRequest['model']>
type MultimodalModel = Extract<ImageModel, TextModel>

/**
 * Downstream (annotation service) v2 embedding endpoint paths.
 */
const TextEmbeddingEndpoint = '/v2/embeddings/text/'
const ImageEmbeddingEndpoint = '/v2/embeddings/image/'

/**
 * Models available for each image search target. The first model is the default.
 */
const ImageSearchTargetModels = {
  image: ['dinov2-1024'],
  multimodal: ['openclip-768', 'siglip2-768'],
} satisfies Record<ImageSearchTarget, [ImageModel, ...ImageModel[]]>

/**
 * Multimodal models available for text embeddings. The first model is the default.
 */
const MultimodalTextModels = ['openclip-768', 'siglip2-768'] satisfies [MultimodalModel, ...MultimodalModel[]]

/**
 * Resolves the model to use: the requested one if it is supported, or the default (first) one.
 * Throws `BadRequest` if the requested model is not supported for the search target.
 */
const resolveModel = <M extends string>(
  searchTarget: string,
  supportedModels: readonly [M, ...M[]],
  requestedModel?: string
): M => {
  if (requestedModel == null) return supportedModels[0]
  const model = supportedModels.find(m => m === requestedModel)
  if (model == null) {
    throw new BadRequest(
      `Model "${requestedModel}" is not supported for search target "${searchTarget}". Supported models: ${supportedModels.join(', ')}`
    )
  }
  return model
}

export class ImpressoImageEmbeddingService {
  private readonly client: IFetchClient

  constructor(public options: { baseUrl: string; client?: IFetchClient }) {
    this.client = options.client ?? createFetchClient({})
  }

  async create(data: ImpressoImageEmbeddingRequest): Promise<ImpressoEmbeddingResponse> {
    const supportedModels: readonly [ImageModel, ...ImageModel[]] | undefined =
      ImageSearchTargetModels[data.searchTarget]
    if (supportedModels == null) throw new BadRequest(`Unknown search target: ${data.searchTarget}`)

    const model = resolveModel(data.searchTarget, supportedModels, data.model)
    const url = `${this.options.baseUrl}${ImageEmbeddingEndpoint}`
    const body = imageToDownstreamImageRequest(data, model)
    return sendDownstreamRequest(this.client, url, body, downstreamResponseToEmbeddingResponseBuilder(model))
  }
}

export class ImpressoTextEmbeddingService {
  private readonly client: IFetchClient
  private readonly embeddingsConfig?: EmbeddingsConfig

  constructor(public options: { baseUrl: string; embeddingsConfig?: EmbeddingsConfig; client?: IFetchClient }) {
    this.client = options.client ?? createFetchClient({})
    this.embeddingsConfig = options.embeddingsConfig
  }

  async create(data: ImpressoTextEmbeddingRequest): Promise<ImpressoEmbeddingResponse> {
    const { searchTarget } = data
    if (searchTarget === 'multimodal') {
      const model = resolveModel(searchTarget, MultimodalTextModels, data.model)
      const url = `${this.options.baseUrl}${TextEmbeddingEndpoint}`
      const body = textToDownstreamTextRequest(data, model)
      return sendDownstreamRequest(this.client, url, body, downstreamResponseToEmbeddingResponseBuilder(model))
    } else if (searchTarget === 'text') {
      const configuredTag = this.embeddingsConfig?.textEmbeddings?.tag ?? DefaultTextEmbeddingsConfig.tag
      // Only the configured text model is supported: its vectors are the ones indexed in Solr.
      const modelTag = resolveModel(searchTarget, [configuredTag], data.model)
      const url = `${this.options.baseUrl}${TextEmbeddingEndpoint}`
      const body = textToDownstreamTextRequest(data, modelTag)
      return sendDownstreamRequest(this.client, url, body, downstreamResponseToEmbeddingResponseBuilder(modelTag))
    } else {
      throw new BadRequest(`Unknown search target: ${searchTarget}`)
    }
  }
}
