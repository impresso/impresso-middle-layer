import { authenticate } from '@/hooks/authenticate.js'
import { redactResponseDataItem, unlessHasPermission } from '@/hooks/redaction.js'
import { trPassageRedactionPolicy } from '@/services/text-reuse-clusters/text-reuse-clusters.hooks.js'

export default {
  before: {
    all: [],
    find: [
      authenticate('jwt', {
        allowUnauthenticated: true,
      }),
    ],
    get: [],
    create: [],
    update: [],
    patch: [],
    remove: [],
  },

  after: {
    all: [],
    find: [redactResponseDataItem(trPassageRedactionPolicy, unlessHasPermission('explore'), 'clusters')],
    get: [],
    create: [],
    update: [],
    patch: [],
    remove: [],
  },

  error: {
    all: [],
    find: [],
    get: [],
    create: [],
    update: [],
    patch: [],
    remove: [],
  },
}
