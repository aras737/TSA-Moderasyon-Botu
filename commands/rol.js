'use strict';

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { emoji } = require('../utils/emojis');

module.exports = {
    requiredPerms: [PermissionFlagsBits.ManageRoles],
    data: new SlashCommandBuilder()
        .setName('rol')
        .setDescription('🎭 Üyelere rol verir veya rollerini alır.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addSubcommand(sub => sub.setName('ver').setDescription('Bir üyeye rol verir.')
            .addUserOption(opt => opt.setName('kullanici').setDescription('Rol verilecek üye.').setRequired(true))
            .addRoleOption(opt => opt.setName('rol').setDescription('Verilecek rol.').setRequired(true)))
        .addSubcommand(sub => sub.setName('al').setDescription('Bir üyeden rolü alır.')
            .addUserOption(opt => opt.setName('kullanici').setDescription('Rolü alınacak üye.').setRequired(true))
            .addRoleOption(opt => opt.setName('rol').setDescription('Alınacak rol.').setRequired(true))),

    async execute(interaction) {
        const guild = interaction.guild;
        const user = interaction.options.getUser('kullanici', true);
        const role = interaction.options.getRole('rol', true);
        const isAdd = interaction.options.getSubcommand() === 'ver';

        if (role.id === guild.id || role.managed) {
            return interaction.reply({ content: emoji('baarsz') + ' @everyone veya bot/entegrasyon tarafından yönetilen rol değiştirilemez.', flags: MessageFlags.Ephemeral });
        }
        if (user.id === guild.ownerId) {
            return interaction.reply({ content: emoji('baarsz') + ' Sunucu sahibinin rolleri bu komutla değiştirilemez.', flags: MessageFlags.Ephemeral });
        }

        const moderator = await guild.members.fetch(interaction.user.id).catch(() => null);
        const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
        const target = await guild.members.fetch(user.id).catch(() => null);
        if (!moderator || !botMember || !target) {
            return interaction.reply({ content: emoji('baarsz') + ' Üye veya bot bilgisi alınamadı. İşlem yapılmadı.', flags: MessageFlags.Ephemeral });
        }
        if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
            return interaction.reply({ content: emoji('baarsz') + ' Botta Rolleri Yönet izni yok.', flags: MessageFlags.Ephemeral });
        }
        if (moderator.id !== guild.ownerId && moderator.roles.highest.comparePositionTo(role) <= 0) {
            return interaction.reply({ content: emoji('uyari') + ' Kendi en yüksek rolünle eşit veya üstte olan bir rolü yönetemezsin.', flags: MessageFlags.Ephemeral });
        }
        if (botMember.roles.highest.comparePositionTo(role) <= 0) {
            return interaction.reply({ content: emoji('uyari') + ' Botun en yüksek rolü hedef rolün üzerinde olmalı.', flags: MessageFlags.Ephemeral });
        }

        const alreadyHasRole = target.roles.cache.has(role.id);
        if (isAdd === alreadyHasRole) {
            return interaction.reply({
                content: emoji('uyari') + (isAdd ? ' Üye zaten bu role sahip.' : ' Üyede bu rol bulunmuyor.'),
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            if (isAdd) await target.roles.add(role, interaction.user.tag + ' tarafından TMF rol verme');
            else await target.roles.remove(role, interaction.user.tag + ' tarafından TMF rol alma');

            const embed = new EmbedBuilder()
                .setTitle(emoji('rol') + ' TMF | Rol ' + (isAdd ? 'Verildi' : 'Alındı'))
                .setDescription(user.toString() + ' üyesi için ' + role.toString() + ' rolü ' + (isAdd ? 'eklendi.' : 'kaldırıldı.'))
                .addFields(
                    { name: emoji('uzaybot_kullanicilar') + ' Üye', value: user.tag, inline: true },
                    { name: emoji('rol') + ' Rol', value: role.name, inline: true },
                    { name: emoji('Yetkili') + ' Yetkili', value: interaction.user.toString(), inline: true }
                ).setColor(isAdd ? '#2ecc71' : '#e67e22').setTimestamp();
            return interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[ROL] Rol işlemi başarısız:', error);
            return interaction.editReply({ content: emoji('baarsz') + ' Rol değiştirilemedi. Rol hiyerarşisini ve bot izinlerini kontrol et.' });
        }
    }
};
