import { authenticate } from '@/hooks/authenticate.js'
import { redactResponseDataItem, unlessHasPermission } from '@/hooks/redaction.js'
import { loadYamlFile } from '@/util/yaml.js'
import { fileURLToPath } from 'url'
import { dirname } from 'path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/** @type {import('@/hooks/redaction.js').RedactionPolicy} */
const redactionPolicy = loadYamlFile(`${__dirname}/resources/trClusterPassageRedactionPolicy.yml`)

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
    find: [
      redactResponseDataItem(redactionPolicy, unlessHasPermission('explore'), 'passages'),
      // validateWithSchema('services/text-reuse-cluster-passages/schema/find/response.json', 'result'),
    ],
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
