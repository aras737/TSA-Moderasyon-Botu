'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
    path.join(__dirname, '..', 'services', 'guild-invite-notice.js'),
    'utf8'
);

assert.match(source, /client\.on\(['"]guildCreate['"]/,
    'Gerçek yeni sunucu katılımı olayı bildirilebilmeli.');
assert.doesNotMatch(source, /client\.once\(['"]clientReady['"]/,
    'Bot açılışında mevcut sunucular topluca DM ile bildirilmemeli.');
assert.doesNotMatch(source, /for\s*\(const guild of client\.guilds\.cache\.values\(\)\)/,
    'Açılışta tüm sunucu listesi dolaşılmamalı.');

console.log('TMF startup guild-notification regression test passed.');
