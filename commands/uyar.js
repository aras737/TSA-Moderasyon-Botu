'use strict';

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const Storage = require('../services/storage');
const { emoji } = require('../utils/emojis');

function safe(value, max = 900) {
    return String(value ?? 'Belirtilmedi').replace(/@/g, '@\u200b').slice(0, max);
}

module.exports = {
    requiredPerms: [PermissionFlagsBits.ModerateMembers],
    data: new SlashCommandBuilder()
        .setName('uyar')
        .setDescription('⚠️ Bir üyeye resmi moderasyon uyarısı verir ve kaydeder.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(opt => opt.setName('kullanici').setDescription('Uyarılacak üye.').setRequired(true))
        .addStringOption(opt => opt.setName('sebep').setDescription('Uyarı sebebi.').setMaxLength(500).setRequired(true)),

    async execute(interaction) {
        const guild = interaction.guild;
        const user = interaction.options.getUser('kullanici', true);
        const reason = interaction.options.getString('sebep', true).trim();
        if (!reason) {
            return interaction.reply({ content: emoji('uyari') + ' Uyarı sebebi boş bırakılamaz.', flags: MessageFlags.Ephemeral });
        }
        if (user.id === interaction.user.id || user.id === guild.ownerId) {
            return interaction.reply({ content: emoji('baarsz') + ' Kendini veya sunucu sahibini uyaramazsın.', flags: MessageFlags.Ephemeral });
        }

        const target = await guild.members.fetch(user.id).catch(() => null);
        const moderator = await guild.members.fetch(interaction.user.id).catch(() => null);
        if (!target || !moderator) {
            return interaction.reply({ content: emoji('baarsz') + ' Üye bilgisi alınamadı. İşlem yapılmadı.', flags: MessageFlags.Ephemeral });
        }
        if (moderator.id !== guild.ownerId && moderator.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
            return interaction.reply({ content: emoji('uyari') + ' Eşit veya daha yüksek rütbeli bir üyeyi uyaramazsın.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const record = Storage.addPunishment({
                type: 'warn',
                guildId: guild.id,
                guildName: guild.name,
                userId: user.id,
                userTag: user.tag,
                moderatorId: interaction.user.id,
                moderatorTag: interaction.user.tag,
                reason: safe(reason, 500)
            });

            const embed = new EmbedBuilder()
                .setTitle(emoji('uyari') + ' TMF | Uyarı Kaydedildi')
                .setDescription(user.toString() + ' kullanıcısına resmi moderasyon uyarısı verildi.')
                .addFields(
                    { name: emoji('uzaybot_kullanicilar') + ' Üye', value: user.tag, inline: true },
                    { name: emoji('Yetkili') + ' Yetkili', value: interaction.user.tag, inline: true },
                    { name: emoji('n_id') + ' Kayıt No', value: record.id, inline: true },
                    { name: '📝 Sebep', value: safe(reason, 1000), inline: false }
                ).setColor('#e0a12b').setTimestamp(new Date(record.createdAt));
            await interaction.editReply({ embeds: [embed] });

            const dmEmbed = new EmbedBuilder()
                .setTitle(emoji('uyari') + ' TMF | Moderasyon Uyarısı')
                .setDescription(safe(guild.name, 100) + ' sunucusunda bir uyarı aldın.')
                .addFields(
                    { name: '📝 Sebep', value: safe(reason, 1000) },
                    { name: emoji('n_id') + ' Kayıt No', value: record.id }
                ).setColor('#e0a12b').setTimestamp(new Date(record.createdAt));
            await user.send({ embeds: [dmEmbed] }).catch(error => {
                console.warn('[UYAR] Kullanıcıya DM gönderilemedi:', error?.message || error);
            });
        } catch (error) {
            console.error('[UYAR] Uyarı kaydedilemedi:', error);
            return interaction.editReply({ content: emoji('baarsz') + ' Uyarı kaydedilemedi. Veri deposunu kontrol et.' });
        }
    }
};
