import { strict as assert } from 'assert'
import { readFileSync } from 'fs'
import { NotAuthenticated, Unavailable } from '@feathersjs/errors'
import type { HookContext } from '@feathersjs/feathers'
import User from '@/models/users.model.js'
import { setupTestDatabase, teardownTestDatabase } from '../../../helpers/database.js'
import { getRateLimitPolicy, type RateLimiterConfiguration } from '@/services/internal/rateLimiter/redis.js'
import hooks, { SearchExporterRateLimitResource } from '@/services/search-exporter/search-exporter.hooks.js'
import { rejectIfExportRunning } from '@/services/search-exporter/runningExportGuard.js'
import type { ImpressoApplication } from '@/types.js'

const defaultConfig = JSON.parse(readFileSync('config/default.json', 'utf-8')) as {
  rateLimiter: RateLimiterConfiguration
}

describe('search-exporter throttle', () => {
  describe('default configuration', () => {
    it('allows one export every 2 minutes (30 per hour) and is enabled for this resource only', () => {
      const policy = getRateLimitPolicy(defaultConfig.rateLimiter, SearchExporterRateLimitResource)
      assert.equal(policy.capacity, 1)
      assert.equal(Math.round(policy.refillRate * 3600), 30)
      assert.ok(1 / policy.refillRate <= 120, 'one token must be refilled within 2 minutes')
      assert.equal(defaultConfig.rateLimiter.resources?.[SearchExporterRateLimitResource]?.enabled, true)
      assert.equal(defaultConfig.rateLimiter.enabled, false)
    })
  })

  describe('hooks', () => {
    it('runs authentication, then the running-export guard, then the rate limit on create', () => {
      const around = (hooks as { around: { create: unknown[] } }).around.create
      assert.equal(around.length, 3)
      assert.equal(around[1], rejectIfExportRunning)
    })
  })

  describe('rejectIfExportRunning', () => {
    const run = async (app: Record<string, unknown>, params: Record<string, unknown>) => {
      let called = false
      const context = { app, params } as unknown as HookContext<ImpressoApplication>
      const result = rejectIfExportRunning(context, async () => {
        called = true
      })
      return { result, wasCalled: () => called }
    }

    it('rejects when there is no authenticated user', async () => {
      const { result, wasCalled } = await run({ get: () => ({}) }, {})
      await assert.rejects(result, NotAuthenticated)
      assert.equal(wasCalled(), false)
    })

    it('rejects when the database client is not available', async () => {
      const { result, wasCalled } = await run({ get: () => undefined }, { user: { id: 1 } })
      await assert.rejects(result, Unavailable)
      assert.equal(wasCalled(), false)
    })

    it('rejects when the database cannot be reached', async () => {
      const db = setupTestDatabase()
      User.sequelize(db.sequelize)
      await teardownTestDatabase(db)
      const { result, wasCalled } = await run({ get: () => db.sequelize }, { user: { id: 1 } })
      await assert.rejects(result, Unavailable)
      assert.equal(wasCalled(), false)
    })
  })
})
