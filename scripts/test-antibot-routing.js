'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '..');
const antiBot = fs.readFileSync(path.join(root, 'events', 'antibot.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

assert.match(
    antiBot,
    /client\.antibotInteractionHandler\s*=\s*async\s+interaction\s*=>/,
    'Anti-Bot kalıcı butonları için merkezi handler tanımlanmalı.'
);
assert.doesNotMatch(
    antiBot,
    /client\.on\s*\(\s*['"]interactionCreate['"]/,
    'Anti-Bot ayrı interactionCreate listener kaydetmemeli; yarış koşulu geri gelir.'
);
assert.match(
    index,
    /client\.antibotInteractionHandler\(interaction\)/,
    'Ana interaction dispatcher Anti-Bot handler çağırmalı.'
);

const dispatchAt = index.indexOf('client.antibotInteractionHandler(interaction)');
const fallbackAt = index.indexOf('Bu panel etkileşimi tanınmadı veya süresi doldu.');
assert.ok(dispatchAt >= 0 && fallbackAt > dispatchAt,
    'Anti-Bot butonları genel tanınmayan-panel yanıtından önce işlenmeli.');

console.log('✅ Anti-Bot kalıcı buton yönlendirme regresyon testi geçti.');
