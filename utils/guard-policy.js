'use strict';

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

const WINDOW_MS = 10_000;
const SCORE_THRESHOLD = 8;
const MIN_HIGH_IMPACT_ACTIONS = 2;

const HIGH_RISK_PERMISSIONS = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.MentionEveryone,
    PermissionFlagsBits.ModerateMembers,
    PermissionFlagsBits.ManageGuildExpressions
];

const HIGH_RISK_MASK = HIGH_RISK_PERMISSIONS.reduce(
    (mask, permission) => mask | BigInt(permission),
    0n
);

function toBitfield(value) {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return BigInt(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return BigInt(value);
    return 0n;
}

function grantsHighRiskPermission(entry, key = 'permissions') {
    const change = (Array.isArray(entry?.changes) ? entry.changes : [])
        .find(item => item?.key === key);
    if (!change || change.new == null) return false;

    const before = toBitfield(change.old);
    const after = toBitfield(change.new);
    const newlyGranted = (after & HIGH_RISK_MASK) & ~(before & HIGH_RISK_MASK);
    return newlyGranted !== 0n;
}

function getActionRisk(entry, guild = null) {
    if (!entry || !Number.isInteger(entry.action)) return null;

    switch (entry.action) {
        case AuditLogEvent.ChannelDelete:
        case AuditLogEvent.RoleDelete:
            return { points: 4, highImpact: true };

        case AuditLogEvent.ChannelCreate:
            return { points: 2, highImpact: true };

        case AuditLogEvent.RoleCreate:
            return grantsHighRiskPermission(entry)
                ? { points: 4, highImpact: true }
                : { points: 1, highImpact: false };

        case AuditLogEvent.RoleUpdate:
            return grantsHighRiskPermission(entry)
                ? { points: 4, highImpact: true }
                : { points: 0, highImpact: false };

        case AuditLogEvent.ChannelOverwriteCreate:
        case AuditLogEvent.ChannelOverwriteUpdate:
            return grantsHighRiskPermission(entry, 'allow')
                ? { points: 4, highImpact: true }
                : { points: 0, highImpact: false };

        case AuditLogEvent.MemberBanAdd:
            return { points: 2, highImpact: true };

        case AuditLogEvent.WebhookCreate:
        case AuditLogEvent.GuildUpdate:
        case AuditLogEvent.AutoModerationRuleDelete:
            return { points: 2, highImpact: true };

        case AuditLogEvent.WebhookUpdate:
        case AuditLogEvent.WebhookDelete:
        case AuditLogEvent.AutoModerationRuleCreate:
        case AuditLogEvent.AutoModerationRuleUpdate:
            return { points: 1, highImpact: false };

        case AuditLogEvent.MemberRoleUpdate: {
            const added = (Array.isArray(entry.changes) ? entry.changes : [])
                .find(change => change?.key === '$add')?.new;
            const grantsPrivilegedRole = Array.isArray(added) && added.some(item => {
                const role = guild?.roles?.cache?.get(item?.id);
                return role && HIGH_RISK_PERMISSIONS.some(permission => role.permissions.has(permission));
            });
            return grantsPrivilegedRole
                ? { points: 4, highImpact: true }
                : { points: 1, highImpact: false };
        }

        // Manuel kullanıcıların toplu kick/prune ve kanal izni kaldırma
        // işlemleri de yıkıcı saldırı zincirine dahil edilir.
        case AuditLogEvent.MemberKick:
            return { points: 2, highImpact: true };

        case AuditLogEvent.MemberPrune:
            return { points: 4, highImpact: true };

        case AuditLogEvent.ChannelOverwriteDelete:
        case AuditLogEvent.MessageBulkDelete:
            return { points: 2, highImpact: true };

        case AuditLogEvent.EmojiDelete:
        case AuditLogEvent.StickerDelete:
            return { points: 1, highImpact: false };

        default:
            return { points: 0, highImpact: false };
    }
}

function evaluateRisk(actions, now = Date.now()) {
    const recent = (Array.isArray(actions) ? actions : []).filter(item =>
        Number.isFinite(item?.timestamp) &&
        now - item.timestamp >= 0 &&
        now - item.timestamp < WINDOW_MS
    );

    const points = recent.reduce((total, item) => total + Math.max(0, Number(item.points) || 0), 0);
    const highImpactCount = recent.filter(item => item.highImpact === true).length;

    return {
        recent,
        points,
        highImpactCount,
        trigger: points >= SCORE_THRESHOLD && highImpactCount >= MIN_HIGH_IMPACT_ACTIONS
    };
}

module.exports = {
    WINDOW_MS,
    SCORE_THRESHOLD,
    MIN_HIGH_IMPACT_ACTIONS,
    getActionRisk,
    grantsHighRiskPermission,
    evaluateRisk
};
