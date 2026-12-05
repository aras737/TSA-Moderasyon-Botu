'use strict';

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const Storage = require('../services/storage');
const { emoji } = require('../utils/emojis');

function safe(value, max = 500) {
    return String(value ?? 'Belirtilmedi').replace(/@/g, '@\u200b').replace(/[\r\n]+/g, ' ').slice(0, max);
}

module.exports = {
    requiredPerms: [PermissionFlagsBits.ModerateMembers],
    data: new SlashCommandBuilder()
        .setName('uyari-gecmisi')
        .setDescription('📜 Bir üyenin kayıtlı moderasyon uyarılarını listeler.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(opt => opt.setName('kullanici').setDescription('Geçmişi görüntülenecek üye.').setRequired(true)),

    async execute(interaction) {
        const user = interaction.options.getUser('kullanici', true);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            Storage.flushQueuedLogs();
            const database = Storage.getDatabase();
            const warnings = (database.punishments || [])
                .filter(item => item.guildId === interaction.guild.id && item.userId === user.id && item.type === 'warn')
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

            if (!warnings.length) {
                return interaction.editReply({ content: emoji('tik') + ' ' + user.tag + ' için kayıtlı uyarı bulunamadı.' });
            }

            const lines = warnings.slice(0, 10).map((item, index) => {
                const stamp = Number.isFinite(new Date(item.createdAt).getTime())
                    ? '<t:' + Math.floor(new Date(item.createdAt).getTime() / 1000) + ':R>'
                    : 'Tarih bilinmiyor';
                const state = item.active === false ? 'Kapatıldı' : 'Aktif';
                const moderator = item.moderatorId ? '<@' + item.moderatorId + '>' : 'Bilinmiyor';
                return '**' + (index + 1) + '.** ' + stamp + ' • **' + state + '**\n' +
                    '┗ ' + safe(item.reason, 220) + ' — ' + moderator;
            });

            const activeCount = warnings.filter(item => item.active !== false).length;
            const embed = new EmbedBuilder()
                .setTitle(emoji('Paper') + ' TMF | Uyarı Geçmişi')
                .setDescription(lines.join('\n\n').slice(0, 4000))
                .addFields(
                    { name: emoji('uzaybot_kullanicilar') + ' Üye', value: user.tag, inline: true },
                    { name: emoji('clip_board') + ' Toplam Uyarı', value: String(warnings.length), inline: true },
                    { name: emoji('uyari') + ' Aktif Uyarı', value: String(activeCount), inline: true }
                ).setThumbnail(user.displayAvatarURL()).setColor('#e0a12b')
                .setFooter({ text: 'Son 10 kayıt gösterilir • ' + interaction.guild.name }).setTimestamp();
            return interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[UYARI-GECMISI] Kayıtlar okunamadı:', error);
            return interaction.editReply({ content: emoji('baarsz') + ' Uyarı geçmişi okunamadı. Veri deposunu kontrol et.' });
        }
    }
};
