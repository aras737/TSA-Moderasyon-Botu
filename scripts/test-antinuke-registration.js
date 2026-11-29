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

const registerAntiNuke = require(path.join(root, 'events', 'antinuke.js'));
const client = new EventEmitter();
registerAntiNuke(client);

assert.equal(
    client.listenerCount('guildAuditLogEntryCreate'),
    1,
    'AntiNuke guildAuditLogEntryCreate dinleyicisini kaydetmeli'
);

console.log('TMF AntiNuke kayıt testi geçti: gerçek index.js eventModules listesi doğrulandı; guildAuditLogEntryCreate dinleyicisi kaydedildi.');
