'use strict';

const {
    EmbedBuilder, AuditLogEvent, ActionRowBuilder, ButtonBuilder,
    ButtonStyle, PermissionFlagsBits, MessageFlags
} = require('discord.js');
const { ayarGetir, ayarKaydet } = require('../utils/db');

const AUDIT_MAX_AGE_MS = 30000;
const AUDIT_ATTEMPTS = 6;
const AUDIT_RETRY_MS = 700;
const EMOJI = {
    shield: '<:koruma1:1505143174190989352>',
    warning: '<a:uyari:1505166167189487757>',
    failed: '<a:baarsz:1505146967817326675>',
    success: '<a:tik:1505164671081123840>',
    delete: '<:sil:1505147967907037275>',
    users: '<:uzaybot_kullanicilar:1505146190973505567>',
    settings: '<a:acs_ayarlar:1505165015127162994>'
};

const handledBots = new Set();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = client => {
    async function getBotAdder(guild, botId) {
        for (let attempt = 0; attempt < AUDIT_ATTEMPTS; attempt++) {
            const logs = await guild.fetchAuditLogs({ limit: 15, type: AuditLogEvent.BotAdd }).catch(error => {
                console.warn('[ANTI-BOT] Audit log okunamadı:', guild.id, error.message);
                return null;
            });
            const entry = logs?.entries.find(item => {
                const createdAt = Number(item?.createdTimestamp);
                const age = Date.now() - createdAt;
                return item?.target?.id === botId && item?.executorId && Number.isFinite(createdAt) && age >= 0 && age <= AUDIT_MAX_AGE_MS;
            });
            if (entry) {
                const executor = entry.executor || await client.users.fetch(entry.executorId).catch(() => null);
                return { id: entry.executorId, tag: executor?.tag || executor?.username || 'Bilinmeyen kullanıcı' };
            }
            if (attempt < AUDIT_ATTEMPTS - 1) await sleep(AUDIT_RETRY_MS);
        }
        return null;
    }

    async function logMessage(guild, content) {
        const channelId = ayarGetir(guild.id, 'logKanal', null);
        if (!channelId) {
            console.warn('[ANTI-BOT] Log kanalı ayarlı değil:', guild.id, content);
            return false;
        }
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (!channel?.isTextBased?.()) return false;
        try {
            await channel.send({ content, allowedMentions: { parse: [] } });
            return true;
        } catch (error) {
            console.error('[ANTI-BOT] Log gönderilemedi:', error.message);
            return false;
        }
    }

    async function removeUnauthorizedBot(member) {
        const me = member.guild.members.me || await member.guild.members.fetchMe().catch(() => null);
        if (!me) return { removed: false, method: 'Bot üyeliği alınamadı' };
        if (me.permissions.has(PermissionFlagsBits.KickMembers) && member.kickable) {
            try {
                await member.kick('TMF Anti-Bot: Bot güvenli listede değil; yönetici onayı bekleniyor.');
                return { removed: true, method: 'Kick' };
            } catch (error) { console.error('[ANTI-BOT] Kick başarısız:', error.message); }
        }
        if (me.permissions.has(PermissionFlagsBits.BanMembers) && member.bannable) {
            try {
                await member.ban({ reason: 'TMF Anti-Bot: Bot güvenli listede değil; yönetici onayı bekleniyor.' });
                return { removed: true, method: 'Ban' };
            } catch (error) { console.error('[ANTI-BOT] Ban başarısız:', error.message); }
        }
        return { removed: false, method: !me.permissions.has(PermissionFlagsBits.KickMembers) && !me.permissions.has(PermissionFlagsBits.BanMembers) ? 'Kick Members ve Ban Members izinleri eksik' : 'Botun rolü hedef botun rolünden aşağıda veya işlem Discord tarafından reddedildi' };
    }

    client.on('guildMemberAdd', async member => {
        if (!member.user?.bot || (client.user && member.id === client.user.id)) return;
        const key = member.guild.id + ':' + member.id;
        if (handledBots.has(key)) return;
        const safeBots = ayarGetir(member.guild.id, 'guvenliBotlar', []);
        if (Array.isArray(safeBots) && safeBots.includes(member.id)) return;
        handledBots.add(key);
        try {
            const guild = member.guild;
            // Önce çıkar; Audit Log gecikmesi müdahaleyi geciktirmesin.
            const removal = await removeUnauthorizedBot(member);
            const inviter = await getBotAdder(guild, member.id);
            const owner = await guild.fetchOwner().catch(() => null);
            const inviterText = inviter ? inviter.tag + ' (' + inviter.id + ')' : 'Denetim kaydından doğrulanamadı';
            const embed = new EmbedBuilder()
                .setTitle(removal.removed ? EMOJI.delete + ' TMF | Yetkisiz Bot Engellendi' : EMOJI.warning + ' TMF | Yetkisiz Bot Tespit Edildi')
                .setDescription('Güvenli bot listesinde bulunmayan bir bot sunucuya eklendi.\n\n' +
                    '**' + EMOJI.users + ' Bot:** ' + (member.user.tag || member.user.username) + ' (' + member.id + ')\n' +
                    '**Davet eden:** ' + inviterText + '\n' +
                    '**' + EMOJI.settings + ' Otomatik müdahale:** ' + (removal.removed ? 'Başarılı (' + removal.method + ')' : 'BAŞARISIZ — ' + removal.method) + '\n\n' +
                    (removal.removed ? 'Bot sunucudan çıkarıldı. Sunucu sahibi onaylarsa güvenli listeye ekleyip yeniden davet edebilir.' : EMOJI.failed + ' Bot hâlâ sunucuda olabilir. Botun rol sırasını ve Kick Members / Ban Members izinlerini hemen kontrol et.'))
                .setColor(removal.removed ? '#e74c3c' : '#f1c40f').setTimestamp();
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder().setEmoji('1505164671081123840').setCustomId('antibot_approve_' + member.id + '_' + guild.id).setLabel('Güvenli Listeye Ekle').setStyle(ButtonStyle.Success),
                new ButtonBuilder().setEmoji('1505147967907037275').setCustomId('antibot_reject_' + member.id + '_' + guild.id).setLabel('Botu Yasakla').setStyle(ButtonStyle.Danger)
            );
            let ownerNotified = false;
            if (owner) {
                try { await owner.send({ embeds: [embed], components: [row] }); ownerNotified = true; }
                catch (error) { console.warn('[ANTI-BOT] Sunucu sahibine DM gönderilemedi:', guild.id, error.message); }
            }
            await logMessage(guild, (removal.removed ? EMOJI.delete : EMOJI.warning) + ' **TMF Anti-Bot:** ' + member.user.tag + ' (' + member.id + ') eklendi. Davet eden: ' + inviterText + '. Müdahale: ' + (removal.removed ? removal.method : 'BAŞARISIZ — ' + removal.method) + '. Sahip DM: ' + (ownerNotified ? 'Gönderildi' : 'Gönderilemedi') + '.');
            if (!ownerNotified) console.error('[ANTI-BOT] KRİTİK: Sunucu sahibi DM ile bilgilendirilemedi:', guild.id, member.id);
        } catch (error) {
            console.error('[ANTI-BOT] guildMemberAdd işleyicisi hata verdi:', member.guild.id, member.id, error);
        } finally {
            const timer = setTimeout(() => handledBots.delete(key), 60000);
            timer.unref?.();
        }
    });

    // Ana interactionCreate yönlendiricisi bu kalıcı butonları tek noktadan işler.
    // Ayrı bir EventEmitter listener'ı, ana yönlendiricinin "tanınmadı" yanıtıyla yarışıyordu.
    client.antibotInteractionHandler = async interaction => {
        if (!interaction.isButton() || !interaction.customId.startsWith('antibot_')) return false;
        const [, decision, botId, guildId] = interaction.customId.split('_');
        if (!['approve', 'reject'].includes(decision) || !botId || !guildId) return;
        try {
            await interaction.deferUpdate();
            const guild = await client.guilds.fetch(guildId).catch(() => null);
            if (!guild) return interaction.followUp({ content: EMOJI.warning + ' İlgili sunucu bulunamadı veya bot artık sunucuda değil.', flags: MessageFlags.Ephemeral });
            const owner = await guild.fetchOwner().catch(() => null);
            if (!owner || interaction.user.id !== owner.id || interaction.user.id !== guild.ownerId) {
                return interaction.followUp({ content: EMOJI.failed + ' Bu kararı yalnızca ilgili sunucunun sahibi verebilir.', flags: MessageFlags.Ephemeral });
            }
            if (decision === 'approve') {
                const current = ayarGetir(guild.id, 'guvenliBotlar', []);
                const safeBots = Array.isArray(current) ? [...new Set(current)] : [];
                if (!safeBots.includes(botId)) safeBots.push(botId);
                ayarKaydet(guild.id, 'guvenliBotlar', safeBots);
                const embed = new EmbedBuilder().setTitle(EMOJI.success + ' TMF | Bot Onaylandı').setDescription(botId + ' güvenli bot listesine eklendi. Bot çıkarıldıysa yeniden davet edebilirsin.').setColor('#2ecc71').setTimestamp();
                await interaction.editReply({ embeds: [embed], components: [] });
                await logMessage(guild, '✅ Sunucu sahibi ' + botId + ' ID\'li botu güvenli listeye ekledi.');
                return;
            }
            let banned = false;
            try { await guild.bans.create(botId, { reason: 'TMF Anti-Bot: Sunucu sahibi bot eklenmesini reddetti.' }); banned = true; }
            catch (error) { console.error('[ANTI-BOT] Reddedilen bot yasaklanamadı:', error.message); }
            const embed = new EmbedBuilder().setTitle(banned ? EMOJI.delete + ' TMF | Bot Reddedildi' : EMOJI.failed + ' TMF | Yasaklama Başarısız')
                .setDescription(banned ? botId + ' sunucudan yasaklandı.' : botId + ' yasaklanamadı. Ban Members iznini ve rol sırasını kontrol et.')
                .setColor(banned ? '#da373c' : '#f1c40f').setTimestamp();
            await interaction.editReply({ embeds: [embed], components: [] });
            await logMessage(guild, (banned ? EMOJI.delete : EMOJI.failed) + ' Sunucu sahibi ' + botId + ' ID\'li botu reddetti. Yasaklama: ' + (banned ? 'başarılı' : 'başarısız') + '.');
        } catch (error) {
            console.error('[ANTI-BOT] Karar etkileşimi hata verdi:', error);
            const response = { content: EMOJI.failed + ' Anti-Bot kararı uygulanırken hata oluştu.', embeds: [], components: [] };
            if (interaction.deferred || interaction.replied) await interaction.editReply(response).catch(() => {});
            else if (interaction.isRepliable()) await interaction.reply({ ...response, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        return true;
    };
};
