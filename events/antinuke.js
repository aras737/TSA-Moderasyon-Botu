'use strict';

const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { ayarGetir } = require('../utils/db');

const WINDOW_MS = 8_000;
const ACTION_THRESHOLD = 3;
const MAX_AUDIT_AGE_MS = 20_000;
const MAX_TRACKED_ACTORS = 500;
const actorActions = new Map();
const processedEntries = new Map();
const interventions = new Set();

const DANGEROUS_PERMISSIONS = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.MentionEveryone,
    PermissionFlagsBits.ManageGuildExpressions,
    PermissionFlagsBits.ModerateMembers
];

// destructive-guard.js already handles channel/role create-delete-update,
// member ban/kick and bot-add events. Keep only additional audit actions here
// to avoid two independent modules attempting the same mitigation.
const DESTRUCTIVE_ACTIONS = new Set([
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
].filter(value => typeof value === 'number'));

function isEnabled(guildId) {
    try {
        return ayarGetir(guildId, 'guardAktif', false) === true;
    } catch (error) {
        console.error('[ANTINUKE] Koruma ayarı okunamadı; güvenli tarafta kalınarak işlem atlandı:', error);
        return false;
    }
}

function isTrusted(guild, executor) {
    if (!executor?.id) return false;
    if (executor.id === guild.ownerId || executor.id === guild.client.user?.id) return true;

    const key = executor.bot ? 'guvenliBotlar' : 'guvenliKullanicilar';
    let trusted = [];
    try {
        trusted = ayarGetir(guild.id, key, []);
    } catch (error) {
        console.warn('[ANTINUKE] Güvenilir liste okunamadı:', error.message);
    }
    return Array.isArray(trusted) && trusted.includes(executor.id);
}

function recordAction(guildId, executorId, now = Date.now()) {
    const key = `${guildId}:${executorId}`;
    const recent = (actorActions.get(key) || []).filter(timestamp =>
        now >= timestamp && now - timestamp < WINDOW_MS
    );
    recent.push(now);
    actorActions.set(key, recent);

    if (actorActions.size > MAX_TRACKED_ACTORS) {
        for (const [storedKey, timestamps] of actorActions) {
            const active = timestamps.filter(timestamp =>
                now >= timestamp && now - timestamp < WINDOW_MS
            );
            if (active.length) actorActions.set(storedKey, active);
            else actorActions.delete(storedKey);
        }
    }
    return recent.length;
}

function hasDangerousPermission(role) {
    return DANGEROUS_PERMISSIONS.some(permission => role.permissions.has(permission));
}

async function notifyOwner(guild, message) {
    const ownerId = process.env.BOT_OWNER_ID || guild.ownerId;
    if (!ownerId) return;

    try {
        const owner = await guild.client.users.fetch(ownerId);
        await owner.send({
            content: message.slice(0, 1900),
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.warn('[ANTINUKE] Sahip bildirimi gönderilemedi:', guild.id, error.message);
    }
}

async function containExecutor(guild, executorId, count, lastAction) {
    const key = `${guild.id}:${executorId}`;
    if (interventions.has(key)) return;
    interventions.add(key);

    try {
        if (executorId === guild.ownerId || executorId === guild.client.user?.id) return;

        const [member, botMember] = await Promise.all([
            guild.members.fetch(executorId).catch(() => null),
            guild.members.fetchMe().catch(() => null)
        ]);

        if (!member || !botMember) {
            await notifyOwner(
                guild,
                `🚨 **TMF AntiNuke alarmı**\nSunucu: **${guild.name}**\n8 saniyede ${count} yıkıcı işlem algılandı. Aktör: ${executorId}. Üye doğrulanamadığı için otomatik müdahale yapılamadı. Son işlem: ${lastAction}.`
            );
            return;
        }

        if (member.user.bot) {
            if (member.kickable) {
                await member.kick('TMF AntiNuke: kısa sürede tekrarlanan yıkıcı denetim kaydı işlemleri');
                await notifyOwner(
                    guild,
                    `🛡️ **TMF AntiNuke botu sunucudan çıkardı**\nSunucu: **${guild.name}**\nBot: **${member.user.tag}** (${executorId})\nAlgılanan işlem: ${count}\nSon işlem: ${lastAction}. Botu ekleyen hesabı ve davet bağlantısını denetle.`
                );
            } else {
                await notifyOwner(
                    guild,
                    `🚨 **TMF AntiNuke müdahale edemedi**\nŞüpheli bot: **${member.user.tag}** (${executorId})\nBotun rolü TMF rolünün üzerinde veya Kick Members izni eksik. TMF rolünü yükselt ve izinlerini kontrol et.`
                );
            }
            return;
        }

        if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) ||
            botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
            await notifyOwner(
                guild,
                `🚨 **TMF AntiNuke müdahale edemedi**\nŞüpheli hesap: <@${executorId}>\nBotun Manage Roles izni veya rol hiyerarşisi yetersiz. TMF rolünü şüpheli hesabın rollerinin üzerine taşı.`
            );
            return;
        }

        const dangerousRoles = member.roles.cache.filter(role =>
            role.id !== guild.id &&
            !role.managed &&
            botMember.roles.highest.comparePositionTo(role) > 0 &&
            hasDangerousPermission(role)
        );

        if (!dangerousRoles.size) {
            await notifyOwner(
                guild,
                `🚨 **TMF AntiNuke alarmı**\n<@${executorId}> 8 saniyede ${count} yıkıcı işlem yaptı; ancak botun kaldırabileceği kritik yetkili rol bulunamadı. Hesabı ve denetim kayıtlarını hemen kontrol et.`
            );
            return;
        }

        await member.roles.remove(
            [...dangerousRoles.keys()],
            'TMF AntiNuke: kısa sürede tekrarlanan yıkıcı işlemler'
        );

        await notifyOwner(
            guild,
            `🛡️ **TMF AntiNuke müdahale etti**\nSunucu: **${guild.name}**\nŞüpheli: <@${executorId}>\nAlgılanan işlem: ${count}\nKaldırılan kritik roller: ${dangerousRoles.map(role => role.name).join(', ').slice(0, 650)}\nSon işlem: ${lastAction}. Denetim kayıtlarını incele.`
        );
    } catch (error) {
        console.error('[ANTINUKE] Müdahale hatası:', guild.id, executorId, error);
        await notifyOwner(
            guild,
            `🚨 **TMF AntiNuke hata bildirimi**\nSunucu: **${guild.name}**\nŞüpheli: ${executorId}\nOtomatik müdahale başarısız oldu: ${String(error.message || error).slice(0, 300)}`
        );
    } finally {
        interventions.delete(key);
    }
}

async function handleAuditEntry(entry, guild) {
    if (!guild || !isEnabled(guild.id)) return;
    if (!entry || !DESTRUCTIVE_ACTIONS.has(entry.action)) return;
    if (!entry.id || !entry.executor?.id) return;

    const now = Date.now();
    const age = now - entry.createdTimestamp;
    if (!Number.isFinite(age) || age < 0 || age > MAX_AUDIT_AGE_MS) return;

    if (processedEntries.has(entry.id)) return;
    processedEntries.set(entry.id, now);
    if (processedEntries.size > 1000) {
        for (const [id, timestamp] of processedEntries) {
            if (now - timestamp > MAX_AUDIT_AGE_MS) processedEntries.delete(id);
        }
    }

    if (isTrusted(guild, entry.executor)) return;

    const count = recordAction(guild.id, entry.executor.id, now);
    if (count < ACTION_THRESHOLD) return;

    const actionName = Object.entries(AuditLogEvent)
        .find(([, value]) => value === entry.action)?.[0] || String(entry.action);

    console.warn(
        `[ANTINUKE] Yıkıcı işlem eşiği aşıldı: guild=${guild.id} actor=${entry.executor.id} count=${count} action=${actionName}`
    );
    await containExecutor(guild, entry.executor.id, count, actionName);
}

module.exports = function registerAntiNuke(client) {
    client.on('guildAuditLogEntryCreate', (entry, guild) => {
        void handleAuditEntry(entry, guild).catch(error =>
            console.error('[ANTINUKE] Audit log olayı işlenemedi:', guild?.id, error)
        );
    });
};

module.exports._recordAction = recordAction;
module.exports._isTrusted = isTrusted;
module.exports._handleAuditEntry = handleAuditEntry;
module.exports._destructiveActions = DESTRUCTIVE_ACTIONS;
