'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, PermissionFlagsBits } = require('discord.js');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmf-interaction-guild-'));
process.env.DATA_DIR = dataDir;
const Storage = require('../services/storage');
const { resolveInteractionGuild } = require('../utils/interaction-guild');
const koruma = require('../commands/koruma');

const passed = [];
async function test(name, fn) { await fn(); passed.push(name); }

function makeInteraction({ guild = null, guildId = '123456789012345678', inGuild = true, channel = null, fetchedGuild } = {}) {
    const replies = [];
    let fetchCount = 0;
    const fallbackGuild = {
        id: guildId,
        members: { me: { id: '999999999999999999' }, fetchMe: async () => ({ id: '999999999999999999' }) }
    };
    const source = fetchedGuild || fallbackGuild;
    const interaction = {
        guild, guildId, inGuild: () => inGuild,
        client: { guilds: { fetch: async id => { fetchCount++; assert.equal(id, guildId); return typeof source === 'function' ? source(id) : source; } } },
        options: {
            getSubcommand: () => 'giris-cikis',
            getChannel: name => { assert.equal(name, 'kanal'); return channel; }
        },
        reply: async payload => { replies.push(payload); interaction.replied = true; return payload; },
        replies, replied: false,
        get fetchCount() { return fetchCount; }
    };
    return interaction;
}

(async () => {
    try {
        await test('cache miss fetches and attaches the expected guild', async () => {
            const guild = { id: '123456789012345678', members: {} };
            const i = makeInteraction({ fetchedGuild: guild });
            assert.equal(await resolveInteractionGuild(i), guild);
            assert.equal(i.guild, guild);
            assert.equal(i.fetchCount, 1);
            assert.equal(await resolveInteractionGuild(i), guild);
            assert.equal(i.fetchCount, 1);
        });

        await test('DM and unavailable guild contexts return null', async () => {
            const dm = makeInteraction({ inGuild: false, guildId: null });
            assert.equal(await resolveInteractionGuild(dm), null);
            assert.equal(dm.fetchCount, 0);
            const missing = makeInteraction({ fetchedGuild: async () => null });
            assert.equal(await resolveInteractionGuild(missing), null);
        });

        await test('/koruma giris-cikis works when interaction.guild is null', async () => {
            Storage.cache = null;
            Storage.lastGoodSerialized = null;
            const guildId = '123456789012345678';
            const channelId = '234567890123456789';
            const perms = new Set([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]);
            const guild = { id: guildId, members: { me: { id: '999999999999999999' } } };
            const channel = {
                id: channelId, guildId, type: ChannelType.GuildText,
                permissionsFor: member => {
                    assert.equal(member.id, '999999999999999999');
                    return { has: permission => perms.has(permission) };
                }
            };
            const i = makeInteraction({ guild: null, guildId, channel, fetchedGuild: guild });
            await koruma.execute(i);
            assert.equal(i.guild, guild);
            assert.equal(i.fetchCount, 1);
            assert.equal(Storage.getGuildSetting(guildId, 'girisCikisKanal'), channelId);
            assert.equal(Storage.getGuildSetting(guildId, 'girisCikisDurum'), true);
            assert.equal(i.replies.length, 1);
            assert.match(i.replies[0].content, /etkinleştirildi/i);
        });

        await test('/koruma giris-cikis rejects a missing channel without saving', async () => {
            const guildId = '333333333333333333';
            const guild = { id: guildId, members: { me: { id: '999999999999999999' } } };
            const i = makeInteraction({ guild, guildId, fetchedGuild: guild });
            const before = Storage.getGuildSetting(guildId, 'girisCikisDurum', false);
            await koruma.execute(i);
            assert.equal(i.replies.length, 1);
            assert.match(i.replies[0].content, /metin kanalı/i);
            assert.equal(Storage.getGuildSetting(guildId, 'girisCikisDurum', false), before);
        });

        await test('shared slash dispatcher resolves guild before command execution', async () => {
            const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
            const resolveAt = source.indexOf('await resolveInteractionGuild(interaction)');
            const executeAt = source.indexOf('await command.execute(interaction)');
            assert.ok(resolveAt >= 0 && executeAt > resolveAt);
        });

        console.log(passed.map(name => 'ok  ' + name).join('\n'));
        console.log('✅ Interaction guild regression tests passed (' + passed.length + ').');
    } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
