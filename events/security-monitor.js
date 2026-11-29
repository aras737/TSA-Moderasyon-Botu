'use strict';

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { ayarGetir } = require('../utils/db');

const AUDIT_MAX_AGE_MS = 20_000;
const DEDUPE_MS = 15_000;
const MAX_DEDUPE_ENTRIES = 500;
const recentAlerts = new Map();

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

function enabled(guildId) {
    return ayarGetir(guildId, 'guardAktif', false) === true;
}

function hasHighRiskPermission(permissions) {
    return HIGH_RISK_PERMISSIONS.some(permission => permissions?.has(permission));
}

function newlyGrantedPermissions(before, after) {
    return HIGH_RISK_PERMISSIONS.filter(permission =>
        !before?.has(permission) && after?.has(permission)
    );
}

function isTrusted(guild, userId, isBot = false) {
    if (!userId) return false;
    if (userId === guild.ownerId || userId === guild.client.user?.id) return true;

    const key = isBot ? 'guvenliBotlar' : 'guvenliKullanicilar';
    const trusted = ayarGetir(guild.id, key, []);
    return Array.isArray(trusted) && trusted.includes(userId);
}

function shouldSuppress(key, now = Date.now()) {
    const previous = recentAlerts.get(key);
    if (previous && now - previous < DEDUPE_MS) return true;
    recentAlerts.set(key, now);

    if (recentAlerts.size > MAX_DEDUPE_ENTRIES) {
        for (const [storedKey, timestamp] of recentAlerts) {
            if (now - timestamp > DEDUPE_MS) recentAlerts.delete(storedKey);
        }
    }
    return false;
}

async function findAuditEntry(guild, types, targetId, channelId = null) {
    for (const type of types) {
        try {
            const logs = await guild.fetchAuditLogs({ type, limit: 6 });
            const now = Date.now();
            const entry = logs.entries.find(item => {
                if (!item.executor?.id) return false;
                if (now - item.createdTimestamp < 0 || now - item.createdTimestamp > AUDIT_MAX_AGE_MS) return false;
                if (targetId && item.target?.id !== targetId) return false;
                if (channelId && item.extra?.channel?.id !== channelId &&
                    item.target?.channelId !== channelId && item.target?.id !== channelId) return false;
                return true;
            });
            if (entry) return entry;
        } catch (error) {
            console.warn('[SECURITY-MONITOR] Denetim kaydı okunamadı:', guild.id, type, error.message);
        }
    }
    return null;
}

async function notifyOwner(guild, details, dedupeKey) {
    if (shouldSuppress(`${guild.id}:${dedupeKey}`)) return;

    const ownerId = process.env.BOT_OWNER_ID || guild.ownerId;
    if (!ownerId) return;

    try {
        const owner = await guild.client.users.fetch(ownerId);
        await owner.send({
            content: details.slice(0, 1900),
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.warn('[SECURITY-MONITOR] Güvenlik bildirimi gönderilemedi:', guild.id, error.message);
    }
}

function executorDescription(entry) {
    if (!entry?.executor) return 'Denetim kaydından doğrulanamadı';
    const kind = entry.executor.bot ? 'BOT' : 'İNSAN';
    return `${entry.executor.tag || entry.executor.username || entry.executor.id} (${kind}) — ${entry.executor.id}`;
}

async function reportPermissionChange(guild, subject, entry, permissionNames, category) {
    const actor = entry?.executor;
    const trusted = actor ? isTrusted(guild, actor.id, actor.bot) : false;
    const lines = [
        '🚨 **TMF | Kritik Yetki Değişikliği**',
        `Sunucu: **${guild.name}** (${guild.id})`,
        `İşlem türü: **${category}**`,
        `Hedef: **${subject}**`,
        `Yeni verilen kritik yetkiler: **${permissionNames.join(', ') || 'İzin ayrıntısı alınamadı'}**`,
        `İşlemi yapan: **${executorDescription(entry)}**`,
        `Güvenilir listesi: **${trusted ? 'Evet' : 'Hayır / listede değil'}**`,
        `Denetim kaydı: ${entry?.id || 'Bulunamadı'}`,
        '',
        'Önerilen kontrol: Sunucu > Denetim Kaydı bölümünden işlemi doğrula; şüpheliyse verilen rolü/izinleri geri al.'
    ];
    await notifyOwner(guild, lines.join('\n'), `permission:${category}:${entry?.id || subject}`);
}

async function inspectMemberRoles(oldMember, newMember) {
    const guild = newMember.guild;
    if (!enabled(guild.id)) return;

    const addedRoles = newMember.roles.cache.filter(role => !oldMember.roles.cache.has(role.id));
    const elevated = addedRoles.filter(role => hasHighRiskPermission(role.permissions));
    if (!elevated.size) return;

    const entry = await findAuditEntry(guild, [AuditLogEvent.MemberRoleUpdate], newMember.id);
    const permissionNames = new Set();
    for (const role of elevated.values()) {
        for (const permission of HIGH_RISK_PERMISSIONS) {
            if (role.permissions.has(permission)) permissionNames.add(permission);
        }
    }

    await reportPermissionChange(
        guild,
        `${newMember.user.tag} (${newMember.id}); eklenen roller: ${elevated.map(role => role.name).join(', ')}`,
        entry,
        [...permissionNames],
        'Üyeye kritik yetkili rol verildi'
    );
}

async function inspectRoleUpdate(oldRole, newRole) {
    const guild = newRole.guild;
    if (!enabled(guild.id)) return;

    const gained = newlyGrantedPermissions(oldRole.permissions, newRole.permissions);
    if (!gained.length) return;

    const entry = await findAuditEntry(guild, [AuditLogEvent.RoleUpdate], newRole.id);
    const names = gained.map(permission => String(permission));
    await reportPermissionChange(
        guild,
        `${newRole.name} (${newRole.id})`,
        entry,
        names,
        'Rolün izinleri yükseltildi'
    );
}

async function inspectChannelUpdate(oldChannel, newChannel) {
    const guild = newChannel.guild;
    if (!guild || !enabled(guild.id)) return;

    const before = oldChannel.permissionOverwrites?.cache;
    const after = newChannel.permissionOverwrites?.cache;
    if (!before || !after) return;

    const changed = [];
    for (const overwrite of after.values()) {
        const previous = before.get(overwrite.id);
        const gained = HIGH_RISK_PERMISSIONS.filter(permission =>
            overwrite.allow.has(permission) && !previous?.allow?.has(permission)
        );
        if (gained.length) {
            changed.push(`${overwrite.id}: ${gained.map(String).join(', ')}`);
        }
    }
    if (!changed.length) return;

    const entry = await findAuditEntry(
        guild,
        [AuditLogEvent.ChannelOverwriteUpdate],
        null,
        newChannel.id
    );
    await reportPermissionChange(
        guild,
        `${newChannel.name} (${newChannel.id}); hedef izinleri: ${changed.join(' | ').slice(0, 500)}`,
        entry,
        ['Kanal izinleri üzerinden kritik yetki tanımlandı'],
        'Kanal izinleri yükseltildi'
    );
}

async function inspectWebhookChange(channel) {
    const guild = channel.guild;
    if (!guild || !enabled(guild.id)) return;

    const types = [
        AuditLogEvent.WebhookCreate,
        AuditLogEvent.WebhookUpdate,
        AuditLogEvent.WebhookDelete
    ];
    const entry = await findAuditEntry(guild, types, null, channel.id);
    if (!entry) return;

    await notifyOwner(
        guild,
        [
            '⚠️ **TMF | Webhook Güvenlik Uyarısı**',
            `Sunucu: **${guild.name}**`,
            `Kanal: **#${channel.name}** (${channel.id})`,
            `İşlemi yapan: **${executorDescription(entry)}**`,
            `Denetim kaydı: ${entry.id}`,
            'Webhook adını, hedef kanalını ve kullanım amacını kontrol et. Bu uyarı tek başına otomatik silme/ceza uygulamaz.'
        ].join('\n'),
        `webhook:${entry.id}`
    );
}

async function inspectGuildUpdate(oldGuild, newGuild) {
    if (!enabled(newGuild.id)) return;

    const changes = [];
    if (oldGuild.name !== newGuild.name) changes.push(`Sunucu adı: ${oldGuild.name} → ${newGuild.name}`);
    if (oldGuild.icon !== newGuild.icon) changes.push('Sunucu simgesi değiştirildi');
    if (oldGuild.verificationLevel !== newGuild.verificationLevel) changes.push('Doğrulama seviyesi değiştirildi');
    if (oldGuild.explicitContentFilter !== newGuild.explicitContentFilter) changes.push('İçerik filtresi değiştirildi');
    if (oldGuild.defaultMessageNotifications !== newGuild.defaultMessageNotifications) changes.push('Varsayılan bildirim ayarı değiştirildi');
    if (!changes.length) return;

    const entry = await findAuditEntry(newGuild, [AuditLogEvent.GuildUpdate], newGuild.id);
    await notifyOwner(
        newGuild,
        [
            '⚠️ **TMF | Sunucu Ayarı Değişikliği**',
            `Sunucu: **${newGuild.name}** (${newGuild.id})`,
            ...changes.map(change => `• ${change}`),
            `İşlemi yapan: **${executorDescription(entry)}**`,
            `Denetim kaydı: ${entry?.id || 'Bulunamadı'}`
        ].join('\n'),
        `guild-update:${entry?.id || changes.join('|')}`
    );
}

module.exports = function registerSecurityMonitor(client) {
    client.on('guildMemberUpdate', (oldMember, newMember) => {
        void inspectMemberRoles(oldMember, newMember).catch(error =>
            console.error('[SECURITY-MONITOR] Üye rol denetimi başarısız:', newMember.guild?.id, error)
        );
    });

    client.on('roleUpdate', (oldRole, newRole) => {
        void inspectRoleUpdate(oldRole, newRole).catch(error =>
            console.error('[SECURITY-MONITOR] Rol denetimi başarısız:', newRole.guild?.id, error)
        );
    });

    client.on('channelUpdate', (oldChannel, newChannel) => {
        void inspectChannelUpdate(oldChannel, newChannel).catch(error =>
            console.error('[SECURITY-MONITOR] Kanal izin denetimi başarısız:', newChannel.guild?.id, error)
        );
    });

    client.on('guildUpdate', (oldGuild, newGuild) => {
        void inspectGuildUpdate(oldGuild, newGuild).catch(error =>
            console.error('[SECURITY-MONITOR] Sunucu ayarı denetimi başarısız:', newGuild.id, error)
        );
    });

    // discord.js v14 Gateway olay adı "webhooksUpdate" şeklindedir.
    client.on('webhooksUpdate', channel => {
        void inspectWebhookChange(channel).catch(error =>
            console.error('[SECURITY-MONITOR] Webhook denetimi başarısız:', channel.guild?.id, error)
        );
    });
};

module.exports._newlyGrantedPermissions = newlyGrantedPermissions;
module.exports._shouldSuppress = shouldSuppress;
