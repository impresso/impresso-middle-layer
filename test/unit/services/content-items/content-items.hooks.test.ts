import { strict as assert } from 'assert'
import { feathers, type Params } from '@feathersjs/feathers'
import type { AppServices } from '@/types.js'
import { ensureServiceIsFeathersCompatible } from '@/util/feathers.js'
import type { Configuration } from '@/configuration.js'
import type { SlimUser } from '@/authentication.js'
import { AuthorizationBitmapsKey } from '@/models/authorization.js'
import { BufferUserPlanResearcher } from '@/models/user-bitmap.model.js'
import { contentItemsAfterFindHooks } from '@/services/content-items/content-items.hooks.js'
import type { IQuotaChecker } from '@/services/internal/quotaChecker/redis.js'

interface Item {
  id: string
  text: { title: string; content: string }
  access?: {
    accessBitmaps?: Record<string, string>
    userAccessRights?: { explore: boolean; getTranscript: boolean; getImages: boolean }
  }
  [key: symbol]: unknown
}

interface FindParams extends Params {
  user?: SlimUser
  asPublicApi?: boolean
}

// The researcher plan has bits 0b1011.
const GrantedToResearcher = BigInt(0b1000)
const DeniedToResearcher = BigInt(0b0100)

const researcher: SlimUser = {
  id: 1,
  uid: 'local-researcher',
  isStaff: false,
  bitmap: BufferUserPlanResearcher,
  groups: [],
}

const allowAllQuotaChecker: IQuotaChecker = {
  check: async () => ({ allowed: true, count: 1, wasCounted: true, windowStart: 0, secondsUntilReset: 0 }),
  getState: async () => ({
    enabled: true,
    currentPosition: 0,
    quota: 0,
    percentageUsed: 0,
    secondsUntilReset: 0,
    windowLengthSeconds: 0,
  }),
}

const serializedAccessBitmaps = { getTranscript: 'AQ==' }

const quotaState = {
  enabled: true,
  currentPosition: 0,
  quota: 0,
  percentageUsed: 0,
  secondsUntilReset: 0,
  windowLengthSeconds: 0,
}

/**
 * Runs the content-items `find` after-hooks in the web app (non public API) mode
 * against a single item with the given authorization bitmaps.
 */
const findInWebApp = async (bitmaps: { explore: bigint; getTranscript: bigint }, params: FindParams) => {
  // Same type as `ImpressoApplication`, so the real hooks can be attached without casts.
  const app = feathers<AppServices & Record<string, any>, Configuration>()
  app.set('isPublicApi', false)
  app.set('images', {
    baseUrl: '',
    proxy: { sources: [{ id: 'test', endpoint: 'https://example.com' }] },
    rewriteRules: [],
  })
  app.use('quotaChecker', ensureServiceIsFeathersCompatible(allowAllQuotaChecker), { methods: [] })
  app.use('content-items-test', {
    async find() {
      return {
        data: [{ id: 'item', text: { title: 'Title', content: 'Content' }, [AuthorizationBitmapsKey]: bitmaps }],
        total: 1,
        limit: 1,
        offset: 0,
      }
    },
  })
  const service = app.service('content-items-test')
  service.hooks({ after: { find: contentItemsAfterFindHooks } })
  const { data }: { data: Item[] } = await service.find(params)
  return data[0]
}

describe('content-items find redaction hooks in the public API', () => {
  /**
   * Runs the content-items `find` after-hooks in the public API mode
   * against a single item carrying serialized authorization bitmaps.
   */
  const findInPublicApi = async (
    bitmaps: { explore: bigint; getTranscript: bigint },
    params: FindParams,
    quotaChecker: IQuotaChecker = allowAllQuotaChecker
  ) => {
    const app = feathers<AppServices & Record<string, any>, Configuration>()
    app.set('isPublicApi', true)
    app.set('images', {
      baseUrl: '',
      proxy: { sources: [{ id: 'test', endpoint: 'https://example.com' }] },
      rewriteRules: [],
    })
    app.use('quotaChecker', ensureServiceIsFeathersCompatible(quotaChecker), { methods: [] })
    app.use('content-items-test', {
      async find() {
        return {
          data: [
            {
              id: 'item',
              text: { title: 'Title', content: 'Content' },
              access: { accessBitmaps: { ...serializedAccessBitmaps } },
              [AuthorizationBitmapsKey]: bitmaps,
            },
          ],
          total: 1,
          limit: 1,
          offset: 0,
        }
      },
    })
    const service = app.service('content-items-test')
    service.hooks({ after: { find: contentItemsAfterFindHooks } })
    const { data }: { data: Item[] } = await service.find(params)
    return data[0]
  }

  it('does not attach user access rights by default', async () => {
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
      { user: researcher }
    )
    assert.equal(item.access?.userAccessRights, undefined)
    assert.equal(item.text.content, 'Content')
  })

  it('attaches the user access rights of the current user when include_user_access_rights is true', async () => {
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
      { user: researcher, query: { include_user_access_rights: true } }
    )
    assert.equal(item.access?.userAccessRights?.explore, true)
    assert.equal(item.access?.userAccessRights?.getTranscript, true)
    assert.equal(item.access?.userAccessRights?.getImages, true)
    assert.equal(item.text.content, 'Content')
  })

  it('attaches user access rights when include_user_access_rights is the string "true"', async () => {
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
      { user: researcher, query: { include_user_access_rights: 'true' } }
    )
    assert.equal(item.access?.userAccessRights?.getTranscript, true)
  })

  it('keeps the raw authorization bitmaps redacted when user access rights are requested', async () => {
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
      { user: researcher, query: { include_user_access_rights: true } }
    )
    assert.equal(item.access?.accessBitmaps, undefined)
  })

  it('sets getTranscript to false and redacts the transcript when the permission is not granted', async () => {
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: DeniedToResearcher },
      { user: researcher, query: { include_user_access_rights: true } }
    )
    assert.equal(item.access?.userAccessRights?.getTranscript, false)
    assert.equal(item.access?.userAccessRights?.explore, true)
    assert.equal(item.text.title, '[REDACTED]')
    assert.equal(item.text.content, '[REDACTED]')
  })

  it('keeps getTranscript true when the quota is exhausted but still redacts the transcript', async () => {
    let quotaChecks = 0
    const exhaustedQuotaChecker: IQuotaChecker = {
      check: async () => {
        quotaChecks++
        return { allowed: false, count: 1, wasCounted: true, windowStart: 0, secondsUntilReset: 0 }
      },
      getState: async () => quotaState,
    }
    const item = await findInPublicApi(
      { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
      { user: researcher, query: { include_user_access_rights: true } },
      exhaustedQuotaChecker
    )
    // the user access rights are purely bitmap based, so the quota does not
    // affect them; the transcript is redacted independently by the redaction
    // hooks, which consult the quota checker exactly once per item
    assert.equal(quotaChecks, 1)
    assert.equal(item.access?.userAccessRights?.getTranscript, true)
    assert.equal(item.access?.userAccessRights?.explore, true)
    assert.equal(item.text.title, '[REDACTED]')
    assert.equal(item.text.content, '[REDACTED]')
  })
})

describe('content-items find redaction hooks in the web app', () => {
  describe('when called internally as public API (CSV export)', () => {
    const params = { user: researcher, asPublicApi: true }

    it('keeps title and content when public API permission is granted even if web app permission is not', async () => {
      const item = await findInWebApp({ explore: DeniedToResearcher, getTranscript: GrantedToResearcher }, params)
      assert.equal(item.text.title, 'Title')
      assert.equal(item.text.content, 'Content')
    })

    it('redacts title and content when public API permission is not granted even if web app permission is', async () => {
      const item = await findInWebApp({ explore: GrantedToResearcher, getTranscript: DeniedToResearcher }, params)
      assert.equal(item.text.title, '[REDACTED]')
      assert.equal(item.text.content, '[REDACTED]')
    })
  })

  describe('when called as the web app', () => {
    const params = { user: researcher }

    it('does not attach the user access rights property', async () => {
      const item = await findInWebApp(
        { explore: GrantedToResearcher, getTranscript: GrantedToResearcher },
        params
      )
      assert.equal(item.access?.userAccessRights, undefined)
    })

    it('redacts content but keeps title when web app permission is not granted', async () => {
      const item = await findInWebApp({ explore: DeniedToResearcher, getTranscript: GrantedToResearcher }, params)
      assert.equal(item.text.title, 'Title')
      assert.equal(item.text.content, '[REDACTED]')
    })

    it('keeps title and content when web app permission is granted, regardless of public API permission', async () => {
      const item = await findInWebApp({ explore: GrantedToResearcher, getTranscript: DeniedToResearcher }, params)
      assert.equal(item.text.title, 'Title')
      assert.equal(item.text.content, 'Content')
    })
  })
})
