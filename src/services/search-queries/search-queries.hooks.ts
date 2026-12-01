import { hooks } from '@feathersjs/authentication'
import { validateWithSchema } from '@/hooks/schema.js'
import { queryWithCommonParams } from '@/hooks/params.js'
import { newAjvInstance } from '@/util/json.js'
import type { HookContext } from '@feathersjs/feathers'

const validationInstance = newAjvInstance([
  ['services/search-queries/schema/post/payload.json', 'request'],
  ['services/search-queries/schema/patch/payload.json', 'patch'],
])

const { authenticate } = hooks

const preserveFindQuery = (context: HookContext) => {
  const { term, order_by } = context.params.query ?? {}
  context.params.sanitized = { ...context.params.sanitized, term, order_by }
}

export default {
  before: {
    all: [authenticate('jwt')],
    find: [preserveFindQuery, queryWithCommonParams()],
    get: [],
    create: [validateWithSchema('request', validationInstance)],
    update: [],
    patch: [validateWithSchema('patch', validationInstance)],
    remove: [],
  },

  after: {
    all: [],
    find: [],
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
