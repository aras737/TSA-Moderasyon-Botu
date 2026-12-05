const { EmbedBuilder, AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { ayarGetir, ayarKaydet } = require('../utils/db');
const { yedekAl, yedektenGeriYukle } = require('../services/sunucuYedek');
const { WINDOW_MS, SCORE_THRESHOLD, getActionRisk, evaluateRisk } = require('../utils/guard-policy');

module.exports = client => {
    const userActions = new Map();
    const activeGuilds = new Set();
    const suspectGuildUntil = new Map();
    const consumedAuditEntries = new Map();

    const YEDEK_ARALIGI_MS = 60 * 1000;
    const GUILD_COOLDOWN_MS = 15000;
    const SUSPECT_BACKUP_PAUSE_MS = 30000;

    let backupRunActive = false;

    async function tumSunuculariYedekle() {
        if (backupRunActive) return;
        backupRunActive = true;
        try {
        for (const guild of client.guilds.cache.values()) {
            // Guard kapalı sunucular için sürekli yedek almak hem gereksiz API
            // çağrısı hem de komut yanıtlarını geciktiren disk yazımı oluşturur.
            if (ayarGetir(guild.id, 'guardAktif', false) !== true) continue;
            const now = Date.now();
            const suspectUntil = suspectGuildUntil.get(guild.id) || 0;

            if (
                activeGuilds.has(guild.id) ||
                ayarGetir(guild.id, 'guardYedekBloke', false) === true ||
                suspectUntil > now
            ) continue;

            const backup = await yedekAl(guild, {
                shouldAbort: () => activeGuilds.has(guild.id) ||
                    ayarGetir(guild.id, 'guardYedekBloke', false) === true ||
                    (suspectGuildUntil.get(guild.id) || 0) > Date.now()
            });
            if (backup) {
                console.log(
                    '[GUARD] ' + guild.name + ': otomatik sunucu yedeği alındı (' +
                    backup.roller.length + ' rol, ' + backup.kanallar.length + ' kanal).'
                );
            }
        }
        } finally {
            backupRunActive = false;
        }
    }

    client.once('clientReady', () => {
        tumSunuculariYedekle().catch(error =>
            console.error('[GUARD] İlk yedekleme başlatılamadı:', error)
        );
    });

    const backupInterval = setInterval(() => {
        tumSunuculariYedekle().catch(error =>
            console.error('[GUARD] Otomatik yedekleme hatası:', error)
        );
    }, YEDEK_ARALIGI_MS);
    backupInterval.unref?.();

    const cleanupInterval = setInterval(() => {
        const now = Date.now();

        for (const [key, actions] of userActions.entries()) {
            const active = evaluateRisk(actions, now).recent;
            if (active.length) userActions.set(key, active);
            else userActions.delete(key);
        }

        for (const [guildId, until] of suspectGuildUntil.entries()) {
            if (until <= now) suspectGuildUntil.delete(guildId);
        }
        for (const [entryId, timestamp] of consumedAuditEntries.entries()) {
            if (now - timestamp > 60000) consumedAuditEntries.delete(entryId);
        }
    }, 10000);
    cleanupInterval.unref?.();

    function yoneticiRolleriniBul(guild) {
        return guild.roles.cache.filter(role =>
            role.id !== guild.id &&
            !role.managed &&
            role.permissions.has(PermissionFlagsBits.Administrator)
        );
    }

    async function sendGuardLog(guild, executorId, eylem, count, status, restoreResult = null) {
        const warnings = restoreResult?.warnings?.length
            ? '\n**Uyarılar:**\n' + restoreResult.warnings.slice(0, 5).map(item => '• ' + item).join('\n')
            : '';

        const embed = new EmbedBuilder()
            .setTitle('🚨 TMF | GUARD MÜDAHALESİ')
            .setDescription(
                '**Saldırgan:** `' + executorId + '`\n' +
                '**Risk skoru:** ' + count + ' / ' + SCORE_THRESHOLD + '\n' +
                '**Son tetikleyici:** ' + eylem + '\n' +
                '**Son güvenli yedek:** ' + (restoreResult?.alinmaZamani || 'Kullanılamadı') + '\n' +
                '**Geri yükleme:** ' + status + warnings
            )
            .setColor('#960018')
            .setTimestamp();

        const logId = ayarGetir(guild.id, 'logKanal', null);
        const botMember = guild.members.me;

        if (logId) {
            const log = await client.channels.fetch(logId).catch(() => null);
            if (
                log?.isTextBased?.() &&
                botMember &&
                log.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)
            ) {
                const adminRoles = yoneticiRolleriniBul(guild);
                const mentions = adminRoles.map(role => role.id);
                await log.send({
                    content: mentions.length ? adminRoles.map(role => role.toString()).join(' ') : undefined,
                    embeds: [embed],
                    allowedMentions: { roles: mentions }
                }).catch(error => console.error('[GUARD] Log gönderilemedi:', error.message));
            }
        }

        // Sunucu sahibi DM'i yanında, BOT_OWNER_ID ayarlıysa geliştiriciye de rapor ilet.
        const serverOwner = await guild.fetchOwner().catch(() => null);
        if (serverOwner) {
            await serverOwner.send({ embeds: [embed] }).catch(error => {
                console.warn('[GUARD] Sunucu sahibine DM gönderilemedi:', error.message);
            });
        }

        const botOwnerId = (process.env.BOT_OWNER_ID || '').trim();
        if (/^\d{17,20}$/.test(botOwnerId) &&
            botOwnerId !== serverOwner?.id &&
            botOwnerId !== client.user.id) {
            const botOwner = await client.users.fetch(botOwnerId).catch(error => {
                console.error('[GUARD] BOT_OWNER_ID kullanıcısı bulunamadı:', error.message);
                return null;
            });
            if (botOwner) {
                await botOwner.send({
                    content: '🚨 TMF botunun bulunduğu bir sunucuda Anti-Raid müdahalesi gerçekleşti.',
                    embeds: [embed]
                }).catch(error => {
                    console.warn('[GUARD] Bot sahibine DM gönderilemedi:', error.message);
                });
            }
        } else if (!botOwnerId) {
            console.warn('[GUARD] BOT_OWNER_ID ayarlı değil; bot geliştiricisine DM raporu gönderilmedi.');
        } else if (!/^\d{17,20}$/.test(botOwnerId)) {
            console.error('[GUARD] BOT_OWNER_ID geçersiz; Discord kullanıcı ID olmalı.');
        }
    }

    async function removeAttacker(guild, executorId) {
        if (executorId === guild.ownerId || executorId === client.user.id) {
            return 'Sunucu sahibi veya bot olduğu için otomatik müdahale uygulanmadı.';
        }

        const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
        if (!botMember) return 'Bot üyelik bilgisi alınamadığı için saldırgan sınırlandırılamadı.';

        const targetMember = await guild.members.fetch(executorId).catch(() => null);
        if (!targetMember) {
            return 'İşlemi yapan hesap sunucuda bulunamadı; manuel inceleme gerekiyor.';
        }

        if (targetMember.user.bot) {
            if (!targetMember.kickable || !botMember.permissions.has(PermissionFlagsBits.KickMembers)) {
                return 'Şüpheli bot bulundu ancak rol/izin nedeniyle sunucudan çıkarılamadı.';
            }
            await targetMember.kick('TMF Anti-Raid: doğrulanmış yüksek riskli saldırı dizisi');
            return 'Şüpheli bot sunucudan çıkarıldı.';
        }

        const dangerousPermissions = [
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

        const dangerousRoles = targetMember.roles.cache.filter(role =>
            role.id !== guild.id &&
            !role.managed &&
            botMember.roles.highest.comparePositionTo(role) > 0 &&
            dangerousPermissions.some(permission => role.permissions.has(permission))
        );

        if (!dangerousRoles.size) {
            return 'Hesap tespit edildi ancak botun güvenle kaldırabileceği yüksek yetkili rol bulunamadı; ban uygulanmadı.';
        }

        await targetMember.roles.remove(
            dangerousRoles,
            'TMF Anti-Raid: yüksek riskli ve tekrarlanan yıkıcı işlem dizisi'
        );

        return 'Saldırganın yüksek yetkili rolleri karantinaya alındı: ' +
            dangerousRoles.map(role => role.name).join(', ');
    }

    async function lockdown(guild, executorId, eylem, count) {
        if (activeGuilds.has(guild.id)) return;
        activeGuilds.add(guild.id);
        ayarKaydet(guild.id, 'guardYedekBloke', true);

        let removalStatus = 'Uzaklaştırma denenmedi.';
        let restoreResult = null;
        let restoreStatus = 'Geri yükleme başlatılamadı.';

        try {
            removalStatus = await removeAttacker(guild, executorId);

            restoreResult = await yedektenGeriYukle(
                guild,
                'TMF Anti-Raid: ' + eylem + ' sonrası otomatik geri yükleme'
            ).catch(error => {
                console.error('[GUARD] Geri yükleme başarısız:', error);
                return {
                    calisti: false,
                    hata: error.message,
                    roller: 0,
                    kanallar: 0,
                    warnings: []
                };
            });

            if (!restoreResult?.calisti) {
                restoreStatus = 'Başarısız: ' + (restoreResult?.hata || 'bilinmeyen hata');
            } else {
                restoreStatus =
                    restoreResult.roller + ' rol ve ' + restoreResult.kanallar +
                    ' kanal yeniden oluşturuldu; ' +
                    (restoreResult.silinenRoller || 0) + ' yeni rol ve ' +
                    (restoreResult.silinenKanallar || 0) + ' yeni kanal temizlendi.';

                if (restoreResult.warnings?.length) {
                    restoreStatus += ' ' + restoreResult.warnings.length +
                        ' uyarı oluştu; güvenli yedek üzerine yazılmadı.';
                } else {
                    const freshBackup = await yedekAl(guild);
                    if (freshBackup) {
                        ayarKaydet(guild.id, 'guardYedekBloke', false);
                        restoreStatus += ' Yeni temiz yedek kaydedildi.';
                    } else {
                        restoreStatus += ' Yeni yedek kaydedilemedi; önceki yedek korundu.';
                    }
                }
            }
        } catch (error) {
            restoreStatus = 'Kurtarma sırasında hata: ' + error.message;
            console.error('[GUARD] Müdahale hatası:', error);
        } finally {
            const status = removalStatus + '\n' + restoreStatus;
            await sendGuardLog(guild, executorId, eylem, count, status, restoreResult);

            setTimeout(() => {
                activeGuilds.delete(guild.id);
            }, GUILD_COOLDOWN_MS).unref?.();
        }
    }

    function isTrustedExecutor(guildId, executorId) {
        const trustedUsers = ayarGetir(guildId, 'guvenliKullanicilar', []);
        const trustedBots = ayarGetir(guildId, 'guvenliBotlar', []);
        return (Array.isArray(trustedUsers) && trustedUsers.includes(executorId)) ||
            (Array.isArray(trustedBots) && trustedBots.includes(executorId));
    }

    async function guardKontrol(guild, executorId, eylem, risk, isBotActor = false) {
        if (!executorId || executorId === client.user.id || executorId === guild.ownerId) return;
        // Güvenli bot listesi yalnızca sunucuya katılma onayıdır; Guard muafiyeti değildir.
        // Onaylanan botun manuel komutu veya otomatik görevi aynı şekilde denetlenir.
        if (!isBotActor && isTrustedExecutor(guild.id, executorId)) return;
        if (ayarGetir(guild.id, 'guardAktif', false) !== true) return;
        if (activeGuilds.has(guild.id) || !risk || risk.points <= 0) return;

        // Bot kaynaklı yüksek etkili bir işlemde seri saldırı eşiğini bekleme.
        // Discord Audit Log olayı işlemden sonra gelir; en erken bu noktada botu çıkarıp kurtarma başlatabiliriz.
        if (isBotActor && risk.highImpact === true) {
            suspectGuildUntil.set(guild.id, Date.now() + SUSPECT_BACKUP_PAUSE_MS);
            console.warn('[GUARD] BOT HIGH-IMPACT ACTION: guild=' + guild.id +
                ' actor=' + executorId + ' action=' + eylem + ' — immediate lockdown');
            await lockdown(guild, executorId, eylem, risk.points);
            return;
        }

        const now = Date.now();
        suspectGuildUntil.set(guild.id, now + SUSPECT_BACKUP_PAUSE_MS);

        const key = guild.id + ':' + executorId;
        const actions = userActions.get(key) || [];
        actions.push({
            timestamp: now,
            points: risk.points,
            highImpact: risk.highImpact === true,
            action: eylem
        });

        const evaluation = evaluateRisk(actions, now);
        if (evaluation.recent.length) userActions.set(key, evaluation.recent);
        else userActions.delete(key);

        if (evaluation.trigger) {
            userActions.delete(key);
            console.warn(
                '[GUARD] Yüksek riskli saldırı dizisi: guild=' + guild.id +
                ' actor=' + executorId +
                ' score=' + evaluation.points +
                ' highImpact=' + evaluation.highImpactCount +
                ' last=' + eylem
            );
            await lockdown(guild, executorId, eylem, evaluation.points);
        }
    }

    const GUARD_ACTION_LABELS = new Map([
        [AuditLogEvent.ChannelDelete, 'Kanal silme'],
        [AuditLogEvent.ChannelCreate, 'Kanal oluşturma'],
        [AuditLogEvent.ChannelUpdate, 'Kanal düzenleme'],
        [AuditLogEvent.ChannelOverwriteCreate, 'Kanal izni oluşturma'],
        [AuditLogEvent.ChannelOverwriteUpdate, 'Kanal izni değiştirme'],
        [AuditLogEvent.ChannelOverwriteDelete, 'Kanal izni silme'],
        [AuditLogEvent.ChannelPositionUpdate, 'Kanal sırası değiştirme'],
        [AuditLogEvent.RoleDelete, 'Rol silme'],
        [AuditLogEvent.RoleCreate, 'Rol oluşturma'],
        [AuditLogEvent.RoleUpdate, 'Rol/izin düzenleme'],
        [AuditLogEvent.RolePositionUpdate, 'Rol sırası değiştirme'],
        [AuditLogEvent.MemberBanAdd, 'Üye banlama'],
        [AuditLogEvent.MemberKick, 'Üye atma'],
        [AuditLogEvent.MemberPrune, 'Toplu üye temizleme'],
        [AuditLogEvent.MemberRoleUpdate, 'Üye rol değiştirme'],
        [AuditLogEvent.WebhookCreate, 'Webhook oluşturma'],
        [AuditLogEvent.WebhookUpdate, 'Webhook düzenleme'],
        [AuditLogEvent.WebhookDelete, 'Webhook silme'],
        [AuditLogEvent.GuildUpdate, 'Sunucu ayarı değiştirme'],
        [AuditLogEvent.EmojiDelete, 'Emoji silme'],
        [AuditLogEvent.StickerDelete, 'Çıkartma silme'],
        [AuditLogEvent.MessageBulkDelete, 'Toplu mesaj silme'],
        [AuditLogEvent.AutoModerationRuleCreate, 'Otomatik moderasyon kuralı oluşturma'],
        [AuditLogEvent.AutoModerationRuleUpdate, 'Otomatik moderasyon kuralı değiştirme'],
        [AuditLogEvent.AutoModerationRuleDelete, 'Otomatik moderasyon kuralı silme']
    ]);

    // Discord'un Audit Log Entry gateway olayı, her işlem için API'yi tekrar
    // sorgulamaktan daha hızlı ve güvenilir bir kaynak sağlar. GuildModeration
    // intent'i ve ViewAuditLog izni gereklidir.
    client.on('guildAuditLogEntryCreate', async (entry, guild) => {
        try {
            const eylem = GUARD_ACTION_LABELS.get(entry.action);
            if (!eylem || !guild) return;

            const executorId = entry.executorId || entry.executor?.id;
            if (!executorId || !entry.id) {
                console.warn('[GUARD] Denetim olayı geldi ancak yapan kullanıcı/olay ID bilgisi eksik.');
                return;
            }

            if (consumedAuditEntries.has(entry.id)) return;
            consumedAuditEntries.set(entry.id, Date.now());

            if (ayarGetir(guild.id, 'guardAktif', false) !== true) return;
            suspectGuildUntil.set(guild.id, Date.now() + SUSPECT_BACKUP_PAUSE_MS);

            const risk = getActionRisk(entry, guild);
            if (!risk || risk.points <= 0) return;

            const approvedBotIds = ayarGetir(guild.id, 'guvenliBotlar', []);
            const isBotActor = Boolean(entry.executor?.bot) ||
                (Array.isArray(approvedBotIds) && approvedBotIds.includes(executorId));
            await guardKontrol(guild, executorId, eylem, risk, isBotActor);
        } catch (error) {
            console.error('[GUARD] Audit gateway olayı işlenemedi:', error);
        }
    });
};