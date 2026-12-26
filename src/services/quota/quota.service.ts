import type { ServiceOptions } from '@feathersjs/feathers'
import { createSwaggerServiceOptions } from '@/util/feathers.js'
import { QuotaService } from '@/services/quota/quota.class.js'
import hooks from '@/services/quota/quota.hooks.js'
import { docs } from '@/services/quota/quota.schema.js'
import type { ImpressoApplication } from '@/types.js'

export default function (app: ImpressoApplication) {
  app.use('/quota', new QuotaService(app), {
    methods: ['find'],
    events: [],
    docs: createSwaggerServiceOptions({ schemas: {}, docs }),
  } as ServiceOptions)

  app.service('quota').hooks(hooks)
}
