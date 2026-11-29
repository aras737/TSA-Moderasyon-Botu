'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const root = path.resolve(__dirname, '..');
const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const listMatch = indexSource.match(/const eventModules\s*=\s*\[([\s\S]*?)\];/);

assert.ok(listMatch, 'index.js içindeki gerçek eventModules listesi bulunmalı');

const eventModules = [...listMatch[1].matchAll(/['"]([^'"]+\.js)['"]/g)]
    .map(match => match[1]);

for (const file of eventModules) {
    assert.ok(fs.existsSync(path.join(root, 'events', file)), `eventModules içinde olmayan dosya var: ${file}`);
}

assert.ok(eventModules.includes('antinuke.js'), 'index.js antinuke.js modülünü yüklemeli');
assert.ok(
    eventModules.indexOf('destructive-guard.js') < eventModules.indexOf('antinuke.js'),
    'AntiNuke mevcut yıkıcı işlem korumasından sonra yüklenmeli'
);
assert.ok(
    eventModules.indexOf('antinuke.js') < eventModules.indexOf('korumasistemleri.js'),
    'AntiNuke korumasistemleri.js dosyasından önce yüklenmeli'
);

const { AuditLogEvent } = require('discord.js');
const antiNukeModule = require(path.join(root, 'events', 'antinuke.js'));
const actions = antiNukeModule._destructiveActions;

// The existing destructive guard owns these event types; AntiNuke must not
// race it by attempting the same role-removal or bot-kick response.
for (const action of [
    AuditLogEvent.ChannelDelete,
    AuditLogEvent.RoleDelete,
    AuditLogEvent.RoleUpdate,
    AuditLogEvent.MemberBanAdd,
    AuditLogEvent.MemberKick,
    AuditLogEvent.BotAdd
]) {
    assert.equal(actions.has(action), false, `duplicate destructive action: ${action}`);
}
for (const action of [
    AuditLogEvent.MemberPrune,
    AuditLogEvent.WebhookDelete,
    AuditLogEvent.EmojiDelete,
    AuditLogEvent.StickerDelete,
    AuditLogEvent.ChannelOverwriteCreate,
    AuditLogEvent.ChannelOverwriteUpdate,
    AuditLogEvent.ChannelOverwriteDelete,
    AuditLogEvent.ChannelPositionUpdate,
    AuditLogEvent.RolePositionUpdate,
    AuditLogEvent.GuildUpdate,
    AuditLogEvent.AutoModerationRuleCreate,
    AuditLogEvent.AutoModerationRuleUpdate,
    AuditLogEvent.AutoModerationRuleDelete
]) {
    if (typeof action === 'number') assert.equal(actions.has(action), true, `missing AntiNuke action: ${action}`);
}

const registerAntiNuke = antiNukeModule;
const client = new EventEmitter();
registerAntiNuke(client);

assert.equal(
    client.listenerCount('guildAuditLogEntryCreate'),
    1,
    'AntiNuke guildAuditLogEntryCreate dinleyicisini kaydetmeli'
);

console.log('TMF AntiNuke kayıt testi geçti: gerçek index.js eventModules listesi doğrulandı; guildAuditLogEntryCreate dinleyicisi kaydedildi.');
