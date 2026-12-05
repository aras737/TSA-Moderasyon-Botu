'use strict';

const assert = require('node:assert/strict');
const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const {
    WINDOW_MS,
    SCORE_THRESHOLD,
    getActionRisk,
    evaluateRisk
} = require('../utils/guard-policy');

const ordinaryActions = Array.from({ length: 5 }, (_, index) => ({
    timestamp: 1000 + index * 100,
    points: 1,
    highImpact: false
}));
assert.equal(evaluateRisk(ordinaryActions, 1500).trigger, false);

const channelDeletes = [
    { timestamp: 1000, ...getActionRisk({ action: AuditLogEvent.ChannelDelete }) },
    { timestamp: 2000, ...getActionRisk({ action: AuditLogEvent.ChannelDelete }) }
];
assert.equal(evaluateRisk(channelDeletes, 2000).trigger, true);

const twoBans = Array.from({ length: 2 }, (_, index) => ({
    timestamp: 1000 + index * 100,
    ...getActionRisk({ action: AuditLogEvent.MemberBanAdd })
}));
assert.equal(evaluateRisk(twoBans, 1200).trigger, false);

const fourBans = Array.from({ length: 4 }, (_, index) => ({
    timestamp: 1000 + index * 100,
    ...getActionRisk({ action: AuditLogEvent.MemberBanAdd })
}));
assert.equal(evaluateRisk(fourBans, 1400).trigger, true);

// Manuel bir kullanıcı art arda üye attığında da Guard tetiklenmeli.
const fourKicks = Array.from({ length: 4 }, (_, index) => ({
    timestamp: 1000 + index * 100,
    ...getActionRisk({ action: AuditLogEvent.MemberKick })
}));
assert.equal(evaluateRisk(fourKicks, 1400).trigger, true);

// Toplu üye temizleme ve toplu mesaj silme yüksek etkili olay sayılmalı.
assert.deepEqual(
    getActionRisk({ action: AuditLogEvent.MemberPrune }),
    { points: 4, highImpact: true }
);
assert.deepEqual(
    getActionRisk({ action: AuditLogEvent.MessageBulkDelete }),
    { points: 2, highImpact: true }
);

const permissionGrant = getActionRisk({
    action: AuditLogEvent.RoleUpdate,
    changes: [{
        key: 'permissions',
        old: '0',
        new: String(PermissionFlagsBits.Administrator)
    }]
});
assert.deepEqual(permissionGrant, { points: 4, highImpact: true });

const cosmeticRoleChange = getActionRisk({
    action: AuditLogEvent.RoleUpdate,
    changes: [{ key: 'color', old: 0, new: 123 }]
});
assert.deepEqual(cosmeticRoleChange, { points: 0, highImpact: false });

const privilegedRole = {
    permissions: { has: permission => permission === PermissionFlagsBits.Administrator }
};
const roleAssignment = getActionRisk({
    action: AuditLogEvent.MemberRoleUpdate,
    changes: [{ key: '$add', new: [{ id: 'admin-role' }] }]
}, {
    roles: { cache: new Map([['admin-role', privilegedRole]]) }
});
assert.deepEqual(roleAssignment, { points: 4, highImpact: true });

const expired = evaluateRisk([
    { timestamp: 1000, points: SCORE_THRESHOLD, highImpact: true },
    { timestamp: 1001, points: SCORE_THRESHOLD, highImpact: true }
], 1000 + WINDOW_MS + 1);
assert.equal(expired.trigger, false);

console.log('TMF guard policy tests passed.');
