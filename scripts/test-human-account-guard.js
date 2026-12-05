'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const guard = fs.readFileSync(path.join(root, 'events', 'korumasistemleri.js'), 'utf8');
const policy = fs.readFileSync(path.join(root, 'utils', 'guard-policy.js'), 'utf8');

const control = guard.slice(
    guard.indexOf('async function guardKontrol'),
    guard.indexOf('const GUARD_ACTION_LABELS')
);

assert.doesNotMatch(control, /isTrustedExecutor|guvenliKullanicilar/,
    'Güvenli kullanıcı listesi gerçek kullanıcıları Guard denetiminden çıkarmamalı.');
assert.match(control, /if \(isBotActor && risk\.highImpact === true\)/,
    'Bot kaynaklı yüksek etkili işlemler ilk olayda durdurulmalı.');
assert.match(control, /evaluateRisk\(actions, now\)/,
    'Gerçek kullanıcıların işlemleri zaman pencereli risk analizine girmeli.');
assert.match(policy, /SCORE_THRESHOLD = 8/);
assert.match(policy, /MIN_HIGH_IMPACT_ACTIONS = 2/);
assert.match(policy, /highImpactCount >= MIN_HIGH_IMPACT_ACTIONS/,
    'Gerçek kullanıcı saldırısı birden fazla yüksek etkili işlemle doğrulanmalı.');

console.log('TMF human-account Anti-Raid regression tests passed.');
