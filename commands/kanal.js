'use strict';

const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const { emoji } = require('../utils/emojis');

const CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

module.exports = {
    requiredPerms: [PermissionFlagsBits.ManageChannels],
    data: new SlashCommandBuilder()
        .setName('kanal')
        .setDescription('🔒 Kanal kilidi ve yavaş mod ayarlarını yönetir.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand(sub => sub.setName('kilitle')
            .setDescription('Kanalda @everyone mesaj göndermesini engeller.')
            .addChannelOption(opt => opt.setName('kanal').setDescription('Kilitlemek istediğin kanal.')
                .addChannelTypes(...CHANNEL_TYPES).setRequired(false)))
        .addSubcommand(sub => sub.setName('kilit-ac')
            .setDescription('Kanalın @everyone mesaj kilidini açar.')
            .addChannelOption(opt => opt.setName('kanal').setDescription('Kilidini açmak istediğin kanal.')
                .addChannelTypes(...CHANNEL_TYPES).setRequired(false)))
        .addSubcommand(sub => sub.setName('yavas-mod')
            .setDescription('Kanalın mesaj gönderme bekleme süresini ayarlar.')
            .addIntegerOption(opt => opt.setName('saniye').setDescription('0 kapatır; en fazla 21600 saniye.')
                .setMinValue(0).setMaxValue(21600).setRequired(true))
            .addChannelOption(opt => opt.setName('kanal').setDescription('Yavaş mod uygulanacak kanal.')
                .addChannelTypes(...CHANNEL_TYPES).setRequired(false))),

    async execute(interaction) {
        const channel = interaction.options.getChannel('kanal') || interaction.channel;
        const subcommand = interaction.options.getSubcommand();
        if (!channel || !CHANNEL_TYPES.includes(channel.type)) {
            return interaction.reply({ content: emoji('baarsz') + ' Bu işlem yalnızca metin ve duyuru kanallarında kullanılabilir.', flags: MessageFlags.Ephemeral });
        }

        const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe().catch(() => null);
        if (!botMember?.permissions.has(PermissionFlagsBits.ManageChannels)) {
            return interaction.reply({ content: emoji('baarsz') + ' Botta Kanalları Yönet izni yok.', flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            if (subcommand === 'kilitle') {
                await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, {
                    SendMessages: false,
                    SendMessagesInThreads: false
                }, { reason: interaction.user.tag + ' tarafından TMF kanal kilidi' });
                const embed = new EmbedBuilder()
                    .setTitle(emoji('koruma1') + ' TMF | Kanal Kilitlendi')
                    .setDescription(channel.toString() + ' kanalında @everyone için mesaj gönderme kapatıldı.')
                    .addFields(
                        { name: emoji('Yetkili') + ' İşlemi yapan', value: interaction.user.toString(), inline: true },
                        { name: emoji('uzaybot_kanal') + ' Kanal', value: channel.toString(), inline: true }
                    ).setColor('#c0392b').setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            if (subcommand === 'kilit-ac') {
                await channel.permissionOverwrites.edit(interaction.guild.roles.everyone, {
                    SendMessages: true,
                    SendMessagesInThreads: true
                }, { reason: interaction.user.tag + ' tarafından TMF kanal kilidi açıldı' });
                const embed = new EmbedBuilder()
                    .setTitle(emoji('tik') + ' TMF | Kanal Kilidi Açıldı')
                    .setDescription(channel.toString() + ' kanalında @everyone için mesaj gönderme yeniden açıldı.')
                    .addFields(
                        { name: emoji('Yetkili') + ' İşlemi yapan', value: interaction.user.toString(), inline: true },
                        { name: emoji('uzaybot_kanal') + ' Kanal', value: channel.toString(), inline: true }
                    ).setColor('#2ecc71').setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }

            if (subcommand === 'yavas-mod') {
                const seconds = interaction.options.getInteger('saniye', true);
                await channel.setRateLimitPerUser(seconds, 'TMF yavaş mod — ' + interaction.user.tag);
                const embed = new EmbedBuilder()
                    .setTitle(emoji('acs_ayarlar') + ' TMF | Yavaş Mod Güncellendi')
                    .setDescription(channel.toString() + ' kanalının yavaş mod süresi ' + (seconds === 0 ? 'kapalı' : seconds + ' saniye') + ' olarak ayarlandı.')
                    .addFields({ name: emoji('Yetkili') + ' İşlemi yapan', value: interaction.user.toString(), inline: true })
                    .setColor('#57d9c0').setTimestamp();
                return interaction.editReply({ embeds: [embed] });
            }
        } catch (error) {
            console.error('[KANAL] İşlem başarısız:', error);
            return interaction.editReply({ content: emoji('baarsz') + ' Kanal ayarı değiştirilemedi. Botun kanal izinlerini kontrol et.' });
        }
    }
};
