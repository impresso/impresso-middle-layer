import { HookContext, HookOptions } from '@feathersjs/feathers'
import { authenticateAround as authenticate } from '@/hooks/authenticate.js'
import { rateLimit } from '@/hooks/rateLimiter.js'
import { ImpressoApplication } from '@/types.js'
import { ICollectableItemsService } from './collectable-items.class.js'

export default {
  around: {
    all: [authenticate({ allowUnauthenticated: true }), rateLimit()],
  },
  after: {
    create: [
      /**
       * Create method returns 202 Accepted. The public API has an empty body, the Web App gets
       * the job, to follow its outcome.
       */
      (context: HookContext<ImpressoApplication, ICollectableItemsService>) => {
        if (context.http) {
          context.http.status = 202
        }
        if (context.app.get('isPublicApi')) context.result = ''
      },
    ],
  },
} as HookOptions<ImpressoApplication, ICollectableItemsService>
