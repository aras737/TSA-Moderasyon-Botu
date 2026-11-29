'use strict';

const assert = require('node:assert/strict');
const { resolveInteractionGuild } = require('../utils/interaction-guild');

function makeInteraction({ guildId = '123456789012345678', inGuild = true, cachedGuild = null, fetchedGuild = null } = {}) {
    const cache = new Map(cachedGuild ? [[cachedGuild.id, cachedGuild]] : []);
    let fetchCount = 0;
    const interaction = {
        guildId,
        inGuild: () => inGuild,
        client: { guilds: {
            cache: { get: id => cache.get(id) || null },
            fetch: async id => {
                fetchCount++;
                if (fetchedGuild) cache.set(id, fetchedGuild);
                return fetchedGuild;
            }
        } },
        get guild() { return cache.get(guildId) || null; },
        get fetchCount() { return fetchCount; }
    };
    return interaction;
}

(async () => {
    const expected = { id: '123456789012345678' };

    const cacheHit = makeInteraction({ cachedGuild: expected });
    assert.equal(await resolveInteractionGuild(cacheHit), expected);
    assert.equal(cacheHit.fetchCount, 0);

    const cacheMiss = makeInteraction({ fetchedGuild: expected });
    assert.equal(cacheMiss.guild, null);
    assert.equal(await resolveInteractionGuild(cacheMiss), expected);
    assert.equal(cacheMiss.guild, expected);
    assert.equal(cacheMiss.fetchCount, 1);

    const dm = makeInteraction({ inGuild: false, guildId: null });
    assert.equal(await resolveInteractionGuild(dm), null);
    assert.equal(dm.fetchCount, 0);

    const fetchMiss = makeInteraction({ fetchedGuild: null });
    assert.equal(await resolveInteractionGuild(fetchMiss), null);
    assert.equal(fetchMiss.fetchCount, 1);

    const mismatch = makeInteraction({ fetchedGuild: { id: '999999999999999999' } });
    assert.equal(await resolveInteractionGuild(mismatch), null);

    console.log('✅ interaction guild tests passed (5 scenarios).');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
