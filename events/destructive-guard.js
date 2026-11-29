'use strict';

const {
    AuditLogEvent,
    PermissionFlagsBits
} = require('discord.js');
const { ayarGetir } = require('../utils/db');

const WINDOW_MS = 10_000;
const ACTION_THRESHOLD = 3;
const AUDIT_MAX_AGE_MS = 20_000;
const actorActions = new Map();
const inProgress = new Set();

const DANGEROUS_PERMISSIONS = [
    PermissionFlagsBits.Administrator,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageWebhooks,
    PermissionFlagsBits.BanMembers,
    PermissionFlagsBits.KickMembers,
    PermissionFlagsBits.ManageMessages,
    PermissionFlagsBits.ManageGuildExpressions,
    PermissionFlagsBits.ModerateMembers
];

const AUDIT_EVENTS = [
    ['channelCreate', AuditLogEvent.ChannelCreate, 'kanal oluşturma'],
    ['channelDelete', AuditLogEvent.ChannelDelete, 'kanal silme'],
    ['roleCreate', AuditLogEvent.RoleCreate, 'rol oluşturma'],
    ['roleDelete', AuditLogEvent.RoleDelete, 'rol silme'],
    ['roleUpdate', AuditLogEvent.RoleUpdate, 'rol yetkisi değiştirme'],
    ['guildBanAdd', AuditLogEvent.MemberBanAdd, 'üye yasaklama'],
    ['guildMemberRemove', AuditLogEvent.MemberKick, 'üye atma'],
    ['guildMemberAdd', AuditLogEvent.BotAdd, 'sunucuya bot ekleme']
];

function isGuardEnabled(guildId) {
    return ayarGetir(guildId, 'guardAktif', false) === true;
}

function recordAction(guildId, userId, now = Date.now()) {
    const key = `${guildId}:${userId}`;
    const recent = (actorActions.get(key) || []).filter(timestamp => now - timestamp < WINDOW_MS);
    recent.push(now);
    actorActions.set(key, recent);
    // Bellek büyümesini sınırla; eski/boş aktör kayıtlarını periyodik temizle.
    if (actorActions.size > 500) {
        for (const [storedKey, timestamps] of actorActions) {
            const active = timestamps.filter(timestamp => now - timestamp < WINDOW_MS);
            if (active.length) actorActions.set(storedKey, active);
            else actorActions.delete(storedKey);
        }
    }
    return recent.length;
}

function findDangerousRoles(member, botMember) {
    if (!member || !botMember) return [];
    // Discord hiyerarşisi hedef üyenin en yüksek rolüne de bakar.
    if (botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0) return [];
    return member.roles.cache.filter(role =>
        role.id !== member.guild.id &&
        !role.managed &&
        botMember.roles.highest.comparePositionTo(role) > 0 &&
        DANGEROUS_PERMISSIONS.some(permission => role.permissions.has(permission))
    ).map(role => role);
}

async function resolveExecutor(guild, auditType, targetId) {
    const logs = await guild.fetchAuditLogs({ type: auditType, limit: 6 });
    const now = Date.now();
    const entry = logs.entries.find(item =>
        item.target?.id === targetId &&
        item.executor?.id &&
        now - item.createdTimestamp >= 0 &&
        now - item.createdTimestamp <= AUDIT_MAX_AGE_MS
    );
    return entry || null;
}

async function notifyOwner(guild, message) {
    const ownerId = process.env.BOT_OWNER_ID || guild.ownerId;
    if (!ownerId) return;
    try {
        const owner = await guild.client.users.fetch(ownerId);
        await owner.send({
            content: message,
            allowedMentions: { parse: [] }
        });
    } catch (error) {
        console.warn('[DESTRUCTIVE-GUARD] Sahip bildirimi gönderilemedi:', error.message);
    }
}

async function mitigate(guild, executorId, actionCount) {
    const key = `${guild.id}:${executorId}`;
    if (inProgress.has(key)) return;
    inProgress.add(key);

    try {
        if (executorId === guild.ownerId || executorId === guild.client.user.id) return;

        const [executor, botMember] = await Promise.all([
            guild.members.fetch(executorId).catch(() => null),
            guild.members.fetchMe().catch(() => null)
        ]);

        if (!executor || !botMember) {
            await notifyOwner(
                guild,
                `🚨 **TMF Güvenlik Alarmı**\n${guild.name} sunucusunda ${actionCount} yıkıcı işlem algılandı. İşlemi yapan: <@${executorId}>. Üye veya bot rolü doğrulanamadığı için otomatik müdahale yapılamadı.`
            );
            return;
        }

        const actorType = executor.user.bot ? 'BOT' : 'İNSAN';

        // Bot saldırganlarda tehlikeli izinler managed role üzerinde olabilir;
        // rol sökmek mümkün değilse ve hiyerarşi izin veriyorsa botu sunucudan çıkar.
        if (executor.user.bot) {
            if (executor.kickable) {
                await executor.kick('TMF Guard: tekrarlanan yıkıcı bot işlemleri');
                await notifyOwner(
                    guild,
                    `🛡️ **TMF Guard kötü amaçlı botu çıkardı**\\nSunucu: **${guild.name}**\\nBot: **${executor.user.tag}** (<@${executorId}>)\\nAlgılanan yıkıcı işlem: ${actionCount}\\nBot sunucudan atıldı. Davet bağlantısını ve botu ekleyen hesabı denetle.`
                );
                return;
            }
            await notifyOwner(
                guild,
                `🚨 **TMF Guard bot saldırganı durduramadı**\\nSunucu: **${guild.name}**\\nBot: **${executor.user.tag}** (<@${executorId}>)\\nAlgılanan yıkıcı işlem: ${actionCount}\\nBot hiyerarşi/izin nedeniyle atılamadı. TMF botunun rolünü saldırgan botun en yüksek rolünün üstüne taşı ve Kick Members izni ver.`
            );
            return;
        }

        const dangerousRoles = findDangerousRoles(executor, botMember);
        if (!dangerousRoles.length) {
            await notifyOwner(
                guild,
                `🚨 **TMF Güvenlik Alarmı**\n${guild.name} sunucusunda ${actionCount} yıkıcı işlem algılandı. İşlemi yapan: <@${executorId}>. Botun konumu/izinleri nedeniyle kaldırılabilir tehlikeli rol bulunamadı. Bot rolünü saldırganın rollerinin üzerine taşı ve sunucu sahibini kontrol et.`
            );
            return;
        }

        await executor.roles.remove(
            dangerousRoles,
            'TMF Guard: 10 saniye içinde tekrarlanan yıkıcı sunucu işlemleri'
        );

        await notifyOwner(
            guild,
            `🛡️ **TMF Guard müdahale etti**\nSunucu: **${guild.name}**\nŞüpheli: <@${executorId}>\nAlgılanan işlem: ${actionCount}\nKaldırılan tehlikeli rol: ${dangerousRoles.map(role => role.name).join(', ').slice(0, 700)}\n\nHesabı ve denetim kayıtlarını hemen incele.`
        );
    } catch (error) {
        console.error('[DESTRUCTIVE-GUARD] Müdahale başarısız:', guild.id, executorId, error);
        await notifyOwner(
            guild,
            `🚨 **TMF Guard müdahale hatası**\n${guild.name} sunucusunda şüpheli yıkıcı işlem algılandı ancak otomatik rol kaldırma başarısız oldu. İşlemi yapan: <@${executorId}>. Hata: ${String(error.message || error).slice(0, 300)}`
        );
    } finally {
        inProgress.delete(key);
    }
}

async function handleDestructiveEvent(guild, auditType, targetId, label) {
    if (!guild || !isGuardEnabled(guild.id)) return;

    try {
        let entry = await resolveExecutor(guild, auditType, targetId);
        // Audit log event'i gecikirse yalnızca bir kez kısa süre sonra tekrar dene.
        if (!entry) {
            await new Promise(resolve => setTimeout(resolve, 900));
            entry = await resolveExecutor(guild, auditType, targetId);
        }
        if (!entry?.executor?.id) return;

        const executorId = entry.executor.id;
        const count = recordAction(guild.id, executorId);

        if (auditType === AuditLogEvent.BotAdd) {
            const addedBot = await guild.members.fetch(targetId).catch(() => null);
            const inviterType = entry.executor.bot ? 'BOT' : 'İNSAN';
            await notifyOwner(
                guild,
                `🤖 **TMF Bot Ekleme Uyarısı**\\nSunucu: **${guild.name}**\\nEklenen bot: **${addedBot?.user?.tag || targetId}** (<@${targetId}>)\\nEkleyen: <@${executorId}> (**${inviterType}**)\\nBotun izinlerini ve kim tarafından eklendiğini hemen kontrol et. Bu uyarı tek başına otomatik atma işlemi yapmaz.`,
            );
        }
        if (count < ACTION_THRESHOLD) return;

        console.warn(
            `[DESTRUCTIVE-GUARD] Şüpheli seri işlem: guild=${guild.id} actor=${executorId} count=${count} last=${label}`
        );
        await mitigate(guild, executorId, count);
    } catch (error) {
        console.error('[DESTRUCTIVE-GUARD] Denetim kaydı incelenemedi:', guild.id, label, error);
    }
}

module.exports = function registerDestructiveGuard(client) {
    for (const [eventName, auditType, label] of AUDIT_EVENTS) {
        client.on(eventName, target => {
            const guild = target?.guild;
            const targetId = target?.id || target?.user?.id;
            if (!guild || !targetId) return;
            void handleDestructiveEvent(guild, auditType, targetId, label);
        });
    }

    // Webhook güncellemesi tek başına yeterli kanıt değildir; yalnızca sahibine uyarı üretir.
    client.on('webhooksUpdate', async channel => {
        if (!channel?.guild || !isGuardEnabled(channel.guild.id)) return;
        try {
            const logs = await channel.guild.fetchAuditLogs({
                type: AuditLogEvent.WebhookCreate,
                limit: 3
            });
            const recent = logs.entries.find(entry =>
                entry.executor?.id &&
                entry.target?.channelId === channel.id &&
                Date.now() - entry.createdTimestamp <= AUDIT_MAX_AGE_MS
            );
            if (recent) {
                await notifyOwner(
                    channel.guild,
                    `⚠️ **TMF Güvenlik Uyarısı**\n${channel.guild.name} sunucusunda ${channel} kanalında webhook işlemi algılandı. İşlemi yapan: <@${recent.executor.id}>. Bu olay tek başına otomatik ceza oluşturmadı.`
                );
            }
        } catch (error) {
            console.warn('[DESTRUCTIVE-GUARD] Webhook denetimi başarısız:', error.message);
        }
    });
};

module.exports._recordAction = recordAction;
module.exports._findDangerousRoles = findDangerousRoles;
