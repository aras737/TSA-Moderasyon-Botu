'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
const settings = new Map([
    ['girisCikisKanal', 'channel-1'],
    ['girisCikisDurum', true],
    ['guvenliBotlar', []],
    ['logKanal', 'security-log']
]);

Module._load = function(request, parent, isMain) {
    if (request === '../utils/db' && parent?.filename?.endsWith(path.join('events', 'giriscikis.js'))) {
        return { ayarGetir: (_guildId, key, fallback) => settings.has(key) ? settings.get(key) : fallback };
    }
    if (request === '../utils/db' && parent?.filename?.endsWith(path.join('events', 'antibot.js'))) {
        return {
            ayarGetir: (_guildId, key, fallback) => settings.has(key) ? settings.get(key) : fallback,
            ayarKaydet: (_guildId, key, value) => settings.set(key, value)
        };
    }
    return originalLoad.call(this, request, parent, isMain);
};

const registerEntryExit = require('../events/giriscikis');
const registerAntiBot = require('../events/antibot');
Module._load = originalLoad;

const sent = [];
function fakeMember(bot = false) {
    const channel = { isTextBased: () => true, send: async payload => sent.push(payload) };
    return {
        id: bot ? 'bot-1' : 'user-1',
        user: {
            id: bot ? 'bot-1' : 'user-1',
            bot,
            username: bot ? 'TestBot' : 'TestUser',
            tag: bot ? 'TestBot#0001' : 'TestUser#0001',
            createdTimestamp: Date.now(),
            displayAvatarURL: () => 'https://example.com/avatar.png'
        },
        guild: {
            id: 'guild-1',
            memberCount: 12,
            channels: { fetch: async () => channel }
        }
    };
}

(async () => {
    const entryHandlers = {};
    registerEntryExit({ on: (event, handler) => { entryHandlers[event] = handler; } });
    await entryHandlers.guildMemberAdd(fakeMember(true));
    await entryHandlers.guildMemberRemove(fakeMember(true));
    assert.equal(sent.length, 2, 'bot giriş ve çıkış embedleri gönderilmeli');
    assert.match(sent[0].embeds[0].data.title, /Bot Sunucuya Katıldı/);
    assert.match(sent[1].embeds[0].data.title, /Bot Sunucudan Ayrıldı/);

    const antiHandlers = {};
    const panels = [];
    const owner = { id: 'owner-1', tag: 'Owner#0001', send: async payload => panels.push(payload) };
    const logChannel = { id: 'security-log', isTextBased: () => true, send: async payload => panels.push(payload) };
    const client = {
        user: { id: 'tmf-bot' },
        on: (event, handler) => { antiHandlers[event] = handler; },
        users: { fetch: async () => owner },
        channels: { fetch: async () => logChannel }
    };
    registerAntiBot(client);

    const addedByOwner = fakeMember(true);
    addedByOwner.kickable = true;
    addedByOwner.kick = async () => { throw new Error('Owner-added bot must not be kicked pending owner decision'); };
    addedByOwner.guild.ownerId = owner.id;
    addedByOwner.guild.fetchOwner = async () => owner;
    addedByOwner.guild.fetchAuditLogs = async () => ({
        entries: [{
            target: { id: addedByOwner.id },
            executorId: owner.id,
            executor: owner,
            createdTimestamp: Date.now()
        }]
    });
    await antiHandlers.guildMemberAdd(addedByOwner);

    assert.equal(panels.length, 1, 'owner-added bot should receive a visible approval panel');
    assert.match(panels[0].embeds[0].data.title, /Bot Güvenlik Kararı/);
    assert.equal(panels[0].components.length, 1);
    assert.equal(panels[0].components[0].components.length, 2);

    console.log('✅ Entry/exit bot event and owner-added bot approval tests passed.');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
