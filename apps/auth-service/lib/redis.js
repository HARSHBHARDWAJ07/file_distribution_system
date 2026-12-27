const Redis = require('ioredis');

const { redisUrl } = require('@cloudstore/http-utils');
const { createLogger } = require('@cloudstore/logger');

const logger = createLogger('auth-service');
// Few retries: with Redis down, answer with an error in seconds, not a long hang.
const redis = new Redis(redisUrl(process.env.REDIS_URL), { maxRetriesPerRequest: 2 });
redis.on('error', err => logger.warn({ err: err.message }, 'redis error'));

const REFRESH_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function refreshKey(userId, tokenId) { return `refresh:${userId}:${tokenId}`; }

async function storeRefreshToken(userId, tokenId) {
  await redis.set(refreshKey(userId, tokenId), '1', 'EX', REFRESH_TTL_SECONDS);
}

// Returns true only for the one caller whose DEL actually removed the token.
async function revokeRefreshToken(userId, tokenId) {
  return (await redis.del(refreshKey(userId, tokenId))) === 1;
}

module.exports = { redis, storeRefreshToken, revokeRefreshToken };
