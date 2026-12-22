import { strict as assert } from 'assert'
import { NotAuthenticated } from '@feathersjs/errors'
import type { SlimUser } from '@/authentication.js'
import type { QuotaState } from '@/services/internal/quotaChecker/redis.js'
import { QuotaService } from '@/services/quota/quota.class.js'
import type { ImpressoApplication } from '@/types.js'

const user: SlimUser = { id: 7, uid: 'local-7', isStaff: false, bitmap: 1n, groups: [] }

const createService = (getState: (userId: string) => Promise<QuotaState>) => {
  const app = {
    service: (name: string) => {
      if (name !== 'quotaChecker') throw new Error(`Unexpected service request: ${name}`)
      return { getState }
    },
  } as unknown as ImpressoApplication
  return new QuotaService(app)
}

describe('QuotaService', () => {
  it('returns the quota state of the authenticated user', async () => {
    const requested: string[] = []
    const service = createService(async userId => {
      requested.push(userId)
      return {
        enabled: true,
        currentPosition: 1234,
        quota: 200000,
        percentageUsed: 1,
        secondsUntilReset: 1000,
        windowLengthSeconds: 30 * 86400,
      }
    })

    assert.deepEqual(await service.find({ user }), {
      enabled: true,
      quota: 200000,
      used: 1234,
      remaining: 198766,
      percentageUsed: 1,
      windowDays: 30,
      secondsUntilReset: 1000,
    })
    assert.deepEqual(requested, ['7'])
  })

  it('never reports negative remaining items', async () => {
    const service = createService(async () => ({
      enabled: true,
      currentPosition: 200010,
      quota: 200000,
      percentageUsed: 100,
      secondsUntilReset: 10,
      windowLengthSeconds: 86400,
    }))

    const result = await service.find({ user })
    assert.equal(result.remaining, 0)
  })

  it('returns only `enabled: false` when the quota is not enforced', async () => {
    const service = createService(async () => ({
      enabled: false,
      currentPosition: 0,
      quota: 0,
      percentageUsed: 0,
      secondsUntilReset: 0,
      windowLengthSeconds: 0,
    }))

    assert.deepEqual(await service.find({ user }), { enabled: false })
  })

  it('rejects unauthenticated requests', async () => {
    const service = createService(async () => {
      throw new Error('must not be called')
    })

    await assert.rejects(service.find({}), NotAuthenticated)
  })
})
