import type { HookMap } from '@feathersjs/feathers'
import { authenticateAround as authenticate } from '@/hooks/authenticate.js'
import { rateLimit } from '@/hooks/rateLimiter.js'
import type { QuotaService } from '@/services/quota/quota.class.js'
import type { ImpressoApplication } from '@/types.js'

export default {
  around: {
    all: [authenticate(), rateLimit()],
  },
} satisfies HookMap<ImpressoApplication, QuotaService>
