'use strict';

const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { emoji } = require('../utils/emojis');

const COMMAND_ICONS = Object.freeze({
    ban: '🔨', banlist: '📋', datastore: '💾', 'destek-kur': '🎫',
    duyuru: '📢', grup_listele: '👥', kick: '👢', koruma: '🛡️',
    'kullanici-bilgi': '👤', log: '📋', mute: '🔇', ping: '🏓',
    'roblox-oyun': '🎮', 'rutbe-degistir': '🎖️', 'ses-paneli-kur': '🔊',
    sil: '🗑️', 'sunucu-bilgi': '🏠', tamyasakla: '🌐', unmute: '🔊',
    kanal: '🔒', rol: '🎭', uyar: '⚠️', 'uyari-gecmisi': '📜', yardim: '❔'
});

const GROUPS = [
    { title: '🛡️ Moderasyon', names: ['ban', 'kick', 'mute', 'unmute', 'uyar', 'uyari-gecmisi', 'banlist', 'sil'] },
    { title: '🔐 Güvenlik ve Kanal', names: ['koruma', 'kanal', 'log', 'tamyasakla'] },
    { title: '⚙️ Sunucu Yönetimi', names: ['rol', 'duyuru', 'destek-kur', 'datastore', 'sunucu-bilgi', 'kullanici-bilgi'] },
    { title: '🎮 Roblox ve Diğer', names: ['grup_listele', 'rutbe-degistir', 'roblox-oyun', 'ses-paneli-kur', 'ping', 'yardim'] }
];

module.exports = {
    data: new SlashCommandBuilder()
        .setName('yardim')
        .setDescription('❔ TMF botunun komutlarını kategorilere göre gösterir.'),

    async execute(interaction) {
        const commands = interaction.client.commands;
        const fields = [];

        for (const group of GROUPS) {
            const lines = group.names.map(name => {
                const command = commands.get(name);
                if (!command?.data) return null;
                const data = command.data.toJSON();
                const icon = COMMAND_ICONS[data.name] || '🔹';
                const firstCharacter = data.description.trim().codePointAt(0) || 0;
                const hasEmoji = data.description.trim().startsWith('<') || firstCharacter > 0x2000;
                const description = hasEmoji ? data.description : icon + ' ' + data.description;
                return '• /' + data.name + ' — ' + description;
            }).filter(Boolean);

            if (lines.length) fields.push({
                name: group.title,
                value: lines.join('\n').slice(0, 1024),
                inline: false
            });
        }

        const embed = new EmbedBuilder()
            .setTitle(emoji('tac') + ' TMF | Komut Merkezi')
            .setDescription(
                emoji('koruma1') + ' Moderasyon, sunucu yönetimi, koruma ve yardımcı komutlar tek panelde.\n' +
                '**Toplam komut:** ' + commands.size + '\n' +
                'Komutları kullanmak için Discord’da / yazıp komut adını seç.'
            )
            .addFields(fields)
            .setColor('#57d9c0')
            .setFooter({ text: 'TMF Moderasyon Sistemi' })
            .setTimestamp();

        return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
};
