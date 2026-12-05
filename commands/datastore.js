'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const Storage = require('../services/storage');
const { emoji } = require('../utils/emojis');

const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '../data');
const storagePath = path.join(dataDir, 'storage.json');
const backupPath = path.join(dataDir, 'storage.backup.json');

module.exports = {
    requiredPerms: [PermissionFlagsBits.Administrator],
    data: new SlashCommandBuilder()
        .setName('datastore')
        .setDescription('💾 TMF veri deposunun ve kayıt durumunun özetini gösterir.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        try {
            Storage.flushQueuedLogs?.();
            const data = Storage.getDatabase();
            const storageExists = fs.existsSync(storagePath);
            const backupExists = fs.existsSync(backupPath);
            const stats = storageExists ? fs.statSync(storagePath) : null;

            const persistentStorage = process.env.RENDER === 'true'
                ? Boolean(process.env.DATA_DIR)
                : true;

            const embed = new EmbedBuilder()
                .setTitle(emoji('Paper') + ' TMF | Veri Deposu')
                .setDescription('TMF ayarları, kullanıcı geçmişi, cezalar, destek kayıtları ve log verilerinin genel durumu.')
                .addFields(
                    { name: emoji('clip_board') + ' Ana Kayıt', value: storageExists ? emoji('tik') + ' Hazır' : emoji('uyari') + ' Henüz oluşturulmadı', inline: true },
                    { name: emoji('global') + ' Yedek Kayıt', value: backupExists ? emoji('tik') + ' Hazır' : emoji('uyari') + ' Henüz yok', inline: true },
                    { name: emoji('uzaybot_kullanicilar') + ' Sunucular', value: String(Object.keys(data.guilds || {}).length), inline: true },
                    { name: emoji('uzaybot_kullanicilar') + ' Kullanıcılar', value: String(Object.keys(data.users || {}).length), inline: true },
                    { name: emoji('acs_ayarlar') + ' Ayar Grupları', value: String(Object.keys(data.settings || {}).length), inline: true },
                    { name: emoji('clip_board') + ' Log Kayıtları', value: String((data.logs || []).length), inline: true },
                    { name: emoji('yasaklandi') + ' Ceza Kayıtları', value: String((data.punishments || []).length), inline: true },
                    { name: emoji('bilet') + ' Destek Kayıtları', value: String((data.tickets || []).length), inline: true },
                    { name: emoji('duration') + ' Son Kayıt', value: data.updatedAt ? '<t:' + Math.floor(new Date(data.updatedAt).getTime() / 1000) + ':R>' : 'Henüz yok', inline: true },
                    { name: emoji('Paper') + ' Dosya Boyutu', value: stats ? Math.ceil(stats.size / 1024) + ' KB' : 'Bilinmiyor', inline: true },
                    { name: emoji('koruma1') + ' Kalıcılık', value: persistentStorage ? '✅ Kalıcı dizin ayarlı veya yerel ortam' : '⚠️ Render üzerinde DATA_DIR ayarlı değil; yeniden dağıtımda yerel dosyalar kaybolabilir.', inline: false }
                )
                .setColor('#57d9c0')
                .setTimestamp();

            return interaction.editReply({ embeds: [embed] });
        } catch (error) {
            console.error('[DATASTORE] Durum okunamadı:', error);
            return interaction.editReply({
                content: emoji('baarsz') + ' Veri deposu okunamadı. Depolama ayarlarını kontrol et.'
            });
        }
    }
};
