import type { Params } from '@feathersjs/feathers'
import { NotAuthenticated } from '@feathersjs/errors'
import type { SlimUser } from '@/authentication.js'
import type { QuotaStateResponse } from '@/models/generated/app/responses.js'
import type { ImpressoApplication } from '@/types.js'

const SecondsInDay = 24 * 60 * 60

/**
 * Read-only service exposing the quota of unique content items of the
 * authenticated user.
 */
export class QuotaService {
  constructor(private readonly app: ImpressoApplication) {}

  async find(params?: Params & { user?: SlimUser }): Promise<QuotaStateResponse> {
    const user = params?.user
    if (user?.id == null) throw new NotAuthenticated('Authentication is required')

    const state = await this.app.service('quotaChecker').getState(String(user.id))
    if (!state.enabled) return { enabled: false }

    return {
      enabled: true,
      quota: state.quota,
      used: state.currentPosition,
      remaining: Math.max(0, state.quota - state.currentPosition),
      percentageUsed: state.percentageUsed,
      windowDays: state.windowLengthSeconds / SecondsInDay,
      secondsUntilReset: state.secondsUntilReset,
    }
  }
}
