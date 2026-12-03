import { createHash } from 'node:crypto'
import type { Sequelize } from 'sequelize'
import {
  CreationOptional,
  DataTypes,
  ForeignKey,
  InferAttributes,
  InferCreationAttributes,
  Model,
  NonAttribute,
} from 'sequelize'
import User from '@/models/users.model.js'

export const createSearchQueryId = (creatorUid: string, data: string): string =>
  `${creatorUid}-${createHash('md5').update(data).digest('hex')}`

/** The legacy collectable-item representation, separate from the persisted model. */
export class SearchQueryValue {
  id: string
  name: string
  description: string
  data: string
  creationDate?: Date
  lastModifiedDate?: Date
  countItems: number
  creator?: { uid: string }

  constructor({
    id = '',
    name = '',
    description = '',
    data = '',
    creationDate,
    lastModifiedDate,
    countItems = -1,
    creator,
  }: {
    id?: string
    name?: string
    description?: string
    data?: string
    creationDate?: Date
    lastModifiedDate?: Date
    countItems?: number
    creator?: { uid: string }
  }) {
    this.id = String(id)
    this.name = String(name)
    this.description = String(description)
    this.data = String(data)
    this.creationDate = creationDate
    this.lastModifiedDate = lastModifiedDate
    this.countItems = countItems
    this.creator = creator
    if (!this.id && creator) this.id = createSearchQueryId(creator.uid, this.data)
  }
}

type CreatorModel = InstanceType<ReturnType<typeof User.sequelize>>
const models = new WeakMap<Sequelize, typeof SearchQuery>()

export default class SearchQuery extends Model<InferAttributes<SearchQuery>, InferCreationAttributes<SearchQuery>> {
  declare id: string
  declare name: string | null
  declare description: string | null
  declare data: string | null
  declare creationDate: CreationOptional<Date>
  declare lastModifiedDate: CreationOptional<Date>
  declare countItems: CreationOptional<number>
  declare creatorId: ForeignKey<number>
  declare creator?: NonAttribute<CreatorModel>

  static initialize(sequelize: Sequelize): typeof SearchQuery {
    const existing = models.get(sequelize)
    if (existing) return existing

    const creator = User.sequelize(sequelize)
    // A subclass per client avoids reinitializing a model already used by another client.
    class SearchQueryModel extends SearchQuery {}
    SearchQueryModel.init(
      {
        id: { type: DataTypes.STRING(50), allowNull: false, primaryKey: true },
        name: { type: DataTypes.STRING(500), allowNull: true },
        description: { type: DataTypes.TEXT('long'), allowNull: true },
        data: { type: DataTypes.TEXT('long'), allowNull: true },
        creationDate: { type: DataTypes.DATE(6), allowNull: false, field: 'date_created', defaultValue: DataTypes.NOW },
        lastModifiedDate: {
          type: DataTypes.DATE(6),
          allowNull: false,
          field: 'date_last_modified',
          defaultValue: DataTypes.NOW,
        },
        countItems: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'count_items', defaultValue: 0 },
        creatorId: { type: DataTypes.INTEGER, allowNull: false, field: 'creator_id' },
      },
      {
        sequelize,
        modelName: 'searchquery',
        tableName: 'search_queries',
        timestamps: false,
        defaultScope: { include: [{ model: creator, as: 'creator' }] },
      }
    )
    SearchQueryModel.belongsTo(creator, { as: 'creator', foreignKey: 'creatorId', onDelete: 'CASCADE' })
    models.set(sequelize, SearchQueryModel)
    return SearchQueryModel
  }
}
