import { strict as assert } from 'assert'
import type { HookContext } from '@feathersjs/feathers'
import { BaristaErrorText, BaristaProxy } from '@/services/barista-proxy/barista-proxy.class.js'
import hooks, { BaristaRateLimitResource } from '@/services/barista-proxy/barista-proxy.hooks.js'
import type { ImpressoApplication } from '@/types.js'

describe('barista-proxy rate limiting', () => {
  it('uses an independent rate limiting resource', async () => {
    const calls: Array<{ userId: string; resource: string }> = []
    const context = {
      app: {
        service: (name: string) => {
          assert.equal(name, 'rateLimiter')
          return {
            allow: async (userId: string, resource: string) => {
              calls.push({ userId, resource })
              return { usedTokens: 1, totalTokens: 60, isAllowed: true }
            },
          }
        },
      },
      params: {
        headers: {},
        user: { uid: 'user-1' },
      },
    } as any as HookContext<ImpressoApplication>

    await hooks.around.all[1](context, async () => {})

    assert.deepEqual(calls, [{ userId: 'user-1', resource: BaristaRateLimitResource }])
    assert.deepEqual(context.params.rateLimitingResult, { usedTokens: 1, totalTokens: 60, isAllowed: true })
  })

  it('includes the remaining conversations in the streamed done event', async () => {
    const events: Array<{ name: string; payload: any }> = []
    const service: any = Object.create(BaristaProxy.prototype)
    service.emit = (name: string, payload: any) => events.push({ name, payload })

    const response = {
      body: (async function* () {
        yield Buffer.from('data: {"type":"done"}\n')
      })(),
    }

    await service.handleStream(response, {
      user: { uid: 'user-1' },
      rateLimitingResult: { usedTokens: 12, totalTokens: 60, isAllowed: true },
    })

    assert.deepEqual(events, [
      {
        name: 'barista-response',
        payload: {
          type: 'done',
          data: [],
          userUid: 'user-1',
          remainingConversations: 48,
        },
      },
    ])
  })
})

describe('barista-proxy errors in the stream', () => {
  const stream = async (lines: string[], sessionId?: string) => {
    const events: any[] = []
    const service: any = Object.create(BaristaProxy.prototype)
    service.conversationModel = { update: async () => {} }
    service.emit = (_name: string, payload: any) => events.push(payload)
    const response = {
      body: (async function* () {
        for (const line of lines) yield Buffer.from(line)
      })(),
    }
    await service.handleStream(response, { user: { uid: 'user-1' } }, sessionId)
    return events
  }

  it('sends an error message to the user, without the technical details, before done', async () => {
    const events = await stream(['data: {"type":"error","sessionId":"s-1","content":"Traceback: model failed"}\n\n'])

    assert.equal(events.length, 2)
    assert.deepEqual(events[0], {
      type: 'chunk',
      data: [{ type: 'error', sessionId: 's-1', content: BaristaErrorText }],
      userUid: 'user-1',
    })
    assert.equal(events[1].type, 'done')
  })

  it('uses the session of the request when the error has none', async () => {
    const events = await stream(['data: {"type":"error","content":"failed"}\n\n'], 's-2')

    assert.equal(events[0].data[0].sessionId, 's-2')
  })

  it('keeps the messages sent before the error, also when the error arrives in parts', async () => {
    const answer = { type: 'ai', sessionId: 's-1', content: 'Un moment' }
    const events = await stream([
      `data: ${JSON.stringify({ messages: [answer] })}\n\ndata: {"type":"err`,
      'or","sessionId":"s-1","content":"failed"}\n\n',
    ])

    assert.deepEqual(
      events.map(e => e.data),
      [[answer], [{ type: 'error', sessionId: 's-1', content: BaristaErrorText }], []]
    )
  })
})
