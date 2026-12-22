import { strict as assert } from 'assert'
import { Conflict } from '@feathersjs/errors'
import DBJob, { type Status } from '@/models/jobs.model.js'
import User from '@/models/users.model.js'
import { assertNoRunningExport, RunningExportTimeoutMs } from '@/services/search-exporter/runningExportGuard.js'
import { setupTestDatabase, teardownTestDatabase, type TestDatabase } from '../../../helpers/database.js'

describe('assertNoRunningExport', () => {
  let db: TestDatabase
  let Job: typeof DBJob

  const createUser = (id: number) =>
    db.sequelize.models['user'].create({
      id,
      email: `user${id}@example.com`,
      uid: '',
      username: `user${id}`,
      firstname: 'Jane',
      lastname: 'Doe',
      password: 'x',
      isActive: true,
      isStaff: false,
      isSuperuser: false,
    })

  const createJob = (
    creatorId: number,
    status: Status,
    { type = 'EXP', creationDate }: { type?: 'EXP' | 'BCQ'; creationDate?: Date } = {}
  ) => Job.create({ creatorId, status, type, description: 'test', extra: null, creationDate })

  before(async () => {
    db = setupTestDatabase()
    User.sequelize(db.sequelize)
    Job = DBJob.initialize(db.sequelize)
    await db.sequelize.sync({ force: true })
  })

  after(async () => {
    await teardownTestDatabase(db)
  })

  beforeEach(async () => {
    await db.sequelize.truncate({ cascade: true })
    await createUser(1)
    await createUser(2)
  })

  it('passes when the user has no export jobs', async () => {
    await assertNoRunningExport(db.sequelize, 1)
  })

  for (const status of ['REA', 'RUN', 'STO'] as const) {
    it(`rejects when the user has an export in status ${status}`, async () => {
      const job = await createJob(1, status)
      await assert.rejects(assertNoRunningExport(db.sequelize, 1), (error: unknown) => {
        assert.ok(error instanceof Conflict)
        assert.deepEqual(error.data, { jobId: job.id })
        return true
      })
    })
  }

  it('ignores finished, failed and killed exports', async () => {
    for (const status of ['DON', 'ERR', 'ARC', 'RIP'] as const) await createJob(1, status)
    await assertNoRunningExport(db.sequelize, 1)
  })

  it('ignores running jobs of other users and of other types', async () => {
    await createJob(2, 'RUN')
    await createJob(1, 'RUN', { type: 'BCQ' })
    await assertNoRunningExport(db.sequelize, 1)
  })

  it('ignores abandoned exports older than the timeout', async () => {
    const now = new Date()
    await createJob(1, 'RUN', { creationDate: new Date(now.getTime() - RunningExportTimeoutMs - 60_000) })
    await assertNoRunningExport(db.sequelize, 1, now)
  })
})
