'use strict';

const crypto = require('node:crypto');

// Herkese açık /health ve /ready yalnızca Render'ın ihtiyaç duyduğu minimum bilgiyi döner.
// Bot adı, sunucu sayısı, bellek ve komut sayısı gibi ayrıntılar, HEALTH_TOKEN ayarlıysa ve istek
// doğru `X-Health-Token` başlığını taşıyorsa verilir.

function buildHealthPayload({
  ready, botTag, commandCount, commandsRegistered, guildCount, shardCount, memoryMb, uptimeSeconds, detailed
}) {
  const payload = {
    ok: true,
    process: 'alive',
    discord: ready ? 'ready' : 'connecting'
  };

  if (!detailed) return payload;

  return {
    ...payload,
    bot: ready ? botTag ?? null : null,
    commands: commandCount,
    commandsRegistered,
    guilds: guildCount,
    shards: shardCount,
    memoryMb,
    uptimeSeconds
  };
}

function buildReadyPayload({ ready, botTag, commandCount, commandsRegistered, guildCount, detailed }) {
  const payload = {
    ok: Boolean(ready),
    status: ready ? 'ready' : 'connecting'
  };

  if (!detailed) return payload;

  return {
    ...payload,
    bot: ready ? botTag ?? null : null,
    commands: commandCount,
    commandsRegistered,
    guilds: guildCount
  };
}

// Sabit zamanlı karşılaştırma; token tanımsız/boşsa ayrıntılı görünüm asla açılmaz.
function isHealthAuthorized(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (provided.length === 0 || expected.length === 0) return false;

  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b) && provided.length === expected.length;
}

module.exports = { buildHealthPayload, buildReadyPayload, isHealthAuthorized };
