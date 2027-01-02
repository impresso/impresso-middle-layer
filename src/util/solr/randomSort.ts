/**
 * Random order that can be repeated: Solr returns the same order for the same seed
 * as long as the index does not change and the same replicas are used.
 */

const SeedPattern = /^[A-Za-z0-9]{1,32}$/
const RandomSortInRequestBody = /"sort"\s*:\s*"[^"]*\brandom_([A-Za-z0-9]+) /

/** Name of the request parameter that keeps a seed on the same replicas. Solr itself ignores it. */
const SeedParameter = 'randomSeed'

/** The seed contains only letters and digits because it becomes a part of a Solr field name. */
export const isValidSeed = (seed: string): boolean => SeedPattern.test(seed)

/** The seed shared by everyone on a day (UTC), e.g. `20270102`. */
export const getDailySeed = (now: Date = new Date()): string => now.toISOString().slice(0, 10).replace(/-/g, '')

/** `id` resolves the rare ties between random values. */
export const getRandomSort = (seed: string): string => `random_${seed} asc, id asc`

/**
 * The random order depends on the state of each index copy. These parameters make Solr
 * use the same replicas for all pages of a seed, so that no item is repeated or skipped.
 * See https://solr.apache.org/guide/solr/latest/deployment-guide/solrcloud-distributed-requests.html
 */
export const getStableReplicaParams = (seed: string): Record<string, string> => ({
  'shards.preference': `replica.base:stable:hash:${SeedParameter}`,
  [SeedParameter]: seed,
})

/**
 * Only the order of the day is worth caching. Other seeds are used by one person or only a few times,
 * and would fill the cache.
 */
export const isOneOffRandomRequest = (requestBody: string, now: Date = new Date()): boolean => {
  const seed = RandomSortInRequestBody.exec(requestBody)?.[1]
  return seed != null && seed !== getDailySeed(now)
}
