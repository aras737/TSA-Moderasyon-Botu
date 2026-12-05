'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../commands/destek-kur.js'), 'utf8');

assert.match(source, /everyonePanelPermissions = biletKanali\.permissionsFor\(interaction\.guild\.roles\.everyone\)/);
assert.match(source, /everyonePanelPermissions\?\.has\(PermissionsBitField\.Flags\.ViewChannel\)/);
assert.match(source, /everyonePanelPermissions\.has\(PermissionsBitField\.Flags\.ReadMessageHistory\)/);
assert.match(source, /botMember\.permissions\.has\(PermissionsBitField\.Flags\.ManageChannels\)/);
assert.match(source, /Panel kanalında @everyone için Kanalı Görüntüle/);

console.log('TMF support panel public-visibility regression tests passed.');

assert.doesNotMatch(source, /await interaction\.guild\.members\.fetchMe\(/);
assert.match(source, /const botId = interaction\.client\.user\.id/);
assert.match(source, /id: botId/);
assert.match(source, /İzin verileri hazır/);
