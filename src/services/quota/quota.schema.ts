import type { ServiceSwaggerOptions } from 'feathers-swagger'
import { getStandardResponses } from '@/util/openapi.js'

export const docs: ServiceSwaggerOptions = {
  description: 'Quota of unique content items whose transcript the authenticated user can access in a time window.',
  securities: ['find'],
  operations: {
    find: {
      operationId: 'getQuota',
      description: 'Get the quota state of the authenticated user',
      parameters: [],
      responses: getStandardResponses({
        method: 'find',
        schema: 'QuotaStateResponse',
        standardPagination: false,
      }),
    },
  },
}
