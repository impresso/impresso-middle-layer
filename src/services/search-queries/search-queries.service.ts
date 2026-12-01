import type { ImpressoApplication } from '@/types.js'
import { SearchQueriesService } from './search-queries.class.js'
import hooks from './search-queries.hooks.js'

export default function (app: ImpressoApplication) {
  app.use('/search-queries', new SearchQueriesService(app), {
    methods: ['find', 'get', 'create', 'patch', 'remove'],
    events: [],
  })
  app.service('search-queries').hooks(hooks)
}
