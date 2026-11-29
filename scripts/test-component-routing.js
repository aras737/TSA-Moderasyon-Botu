'use strict';

const assert = require('node:assert/strict');
const { isCollectorManagedComponent } = require('../utils/component-routing');

const collectorIds = [
    'onceki_sayfa',
    'sonraki_sayfa',
    'filtre_hepsi',
    'filtre_tam',
    'filtre_standart',
    'roblox_groups_previous',
    'roblox_groups_next',
    'roblox_groups_expired'
];
for (const customId of collectorIds) {
    assert.equal(isCollectorManagedComponent({ customId }), true, customId);
}

assert.equal(isCollectorManagedComponent({ customId: 'tsa_ses_olustur_123456789012345678' }), true);
assert.equal(isCollectorManagedComponent({ customId: 'tsa_oda_sil_123456789012345678' }), true);
assert.equal(isCollectorManagedComponent({ customId: 'antibot_approve_123456789012345678_123456789012345678' }), true);
assert.equal(isCollectorManagedComponent({ customId: 'tmf_ticket_open' }), false);
assert.equal(isCollectorManagedComponent({ customId: 'tamyasakla:approve:abc' }), false);
assert.equal(isCollectorManagedComponent({ customId: 'unknown_button' }), false);
assert.equal(isCollectorManagedComponent(null), false);

console.log('✅ Collector component routing tests passed.');
