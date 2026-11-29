const {
    
        SlashCommandBuilder,
        EmbedBuilder,
        PermissionFlagsBits,
        ChannelType,
    MessageFlags
} = require('discord.js');
const { ayarKaydet, ayarGetir } = require('../utils/db');
const { yedekAl } = require('../services/sunucuYedek');
const antinukeModul = require('../events/antinuke');

// Güvenlik durumu değiştiğinde (guard/Anti-Nuke kapatma dahil) sunucu sahibine DM gönder.
// Sustu kapatma saldırısını (önce guard'ı kapat, sonra patlat) görünür kılar.
async function sunucuSahibineGuvenceBildirimi(guild, baslik, aciklama) {
    try {
        const owner = await guild.fetchOwner();
        if (!owner) return;
        const embed = new EmbedBuilder()
            .setTitle(baslik)
            .setDescription(aciklama)
            .setColor('#e67e22')
            .setTimestamp();
        await owner.send({ embeds: [embed] });
    } catch (error) {
        // Sahibin DM'i kapalı olabilir; sessiz geç, komut akışını etkilemesin.
        console.warn('[KORUMA] Sunucu sahibine güvenlik bildirimi gönderilemedi:', error.message);
    }
}

function getThreatRolesAboveBot(guild, botMember) {
    if (!botMember) return [];
    const dangerousPermissions = [
        PermissionFlagsBits.Administrator,
        PermissionFlagsBits.ManageGuild,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageRoles,
        PermissionFlagsBits.ManageWebhooks,
        PermissionFlagsBits.BanMembers,
        PermissionFlagsBits.KickMembers,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ManageEmojisAndStickers,
        PermissionFlagsBits.ModerateMembers
    ];

    return guild.roles.cache.filter(role =>
        role.id !== guild.id &&
        !role.managed &&
        botMember.roles.highest.comparePositionTo(role) <= 0 &&
        dangerousPermissions.some(permission => role.permissions.has(permission))
    );
}

function getSecurityCache(client, guildId) {
    if (!client.sistemBellegi) client.sistemBellegi = new Map();
    let settings = client.sistemBellegi.get(guildId);

    if (!settings) {
        settings = {
            kufur: ayarGetir(guildId, 'kufurEngelDurum', false) === true,
            spam: ayarGetir(guildId, 'spamEngelDurum', false) === true,
            mention: ayarGetir(guildId, 'topluEtiketEngelDurum', false) === true,
            caps: ayarGetir(guildId, 'capsEngelDurum', false) === true
        };
    }

    client.sistemBellegi.set(guildId, settings);
    return settings;
}

module.exports = {
    requiredPerms: [PermissionFlagsBits.Administrator],

    data: new SlashCommandBuilder()
        .setName('koruma')
        .setDescription('🛡️ TMF güvenlik ve giriş-çıkış koruma ayarlarını yönetir.')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .addSubcommand(subcommand =>
            subcommand.setName('durum').setDescription('Bu sunucunun güvenlik ayarlarını gösterir.'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('guard')
                .setDescription('Anti-raid Guard korumasını açar veya kapatır.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Guard koruması aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand.setName('yedek-al').setDescription('Sunucunun rol, kanal ve izin yapısının anlık yedeğini alır.'))
        .addSubcommand(subcommand =>
            subcommand.setName('yedek-durum').setDescription('Son sunucu yedeğinin tarihini ve kapsamını gösterir.'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('kufur')
                .setDescription('Küfür filtresini açar veya kapatır.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Küfür filtresi aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('spam')
                .setDescription('3 saniyede 5 mesaj spam korumasını yönetir.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Spam koruması aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('etiket')
                .setDescription('Toplu etiket korumasını yönetir.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Toplu etiket koruması aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('caps')
                .setDescription('Büyük harf (caps lock) korumasını yönetir.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Caps koruması aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('giris-cikis')
                .setDescription('Üye giriş-çıkış log kanalını ayarlar.')
                .addChannelOption(option =>
                    option.setName('kanal')
                        .setDescription('Giriş-çıkış mesajlarının gönderileceği kanal.')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand.setName('giris-cikis-kapat').setDescription('Üye giriş-çıkış loglarını kapatır.'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('antinuke')
                .setDescription('Anti-Nuke yavaş patlatma korumasını açar veya kapatır.')
                .addBooleanOption(option =>
                    option.setName('aktif').setDescription('Anti-Nuke aktif olsun mu?').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('antinuke-esik')
                .setDescription('Anti-Nuke eşiğini ayarlar: 60 saniyedeki yıkıcı işlem sınırı.')
                .addIntegerOption(option =>
                    option.setName('adet')
                        .setDescription('5-50 arası işlem sınırı (varsayılan 10)')
                        .setMinValue(5)
                        .setMaxValue(50)
                        .setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('antinuke-guvenli-ekle')
                .setDescription('Anti-Nuke güvenli listesine kullanıcı ekler (toplu bakım yapabilir).')
                .addUserOption(option =>
                    option.setName('kullanici').setDescription('Güvenli listeye eklenecek kullanıcı').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('antinuke-guvenli-cikar')
                .setDescription('Anti-Nuke güvenli listesinden kullanıcı çıkarır.')
                .addUserOption(option =>
                    option.setName('kullanici').setDescription('Çıkarılacak kullanıcı').setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand.setName('antinuke-guvenli-liste').setDescription('Anti-Nuke güvenli listesini gösterir.')),

    async execute(interaction) {
        const guildId = interaction.guild.id;
        const subcommand = interaction.options.getSubcommand();
        const persistenceWarning = process.env.RENDER === 'true' && !process.env.DATA_DIR
            ? '\n\n⚠️ Render kalıcı depolama ayarlı değil. Bot yeniden başlar, yeniden dağıtılır veya uykuya geçerse bu yedek/ayarlar kaybolabilir.'
            : '';

        if (subcommand === 'durum') {
            const guard = ayarGetir(guildId, 'guardAktif', false) === true;
            const guardBackupBlocked = ayarGetir(guildId, 'guardYedekBloke', false) === true;
            const kufur = ayarGetir(guildId, 'kufurEngelDurum', false) === true;
            const spam = ayarGetir(guildId, 'spamEngelDurum', false) === true;
            const mention = ayarGetir(guildId, 'topluEtiketEngelDurum', false) === true;
            const caps = ayarGetir(guildId, 'capsEngelDurum', false) === true;
            const girisCikis = ayarGetir(guildId, 'girisCikisDurum', false) === true;
            const channelId = ayarGetir(guildId, 'girisCikisKanal', null);
            const antinukeDurum = antinukeModul.antinukeAktifMi(guildId);
            const antinukeEsik = antinukeModul.esikGetir(guildId);
            const antinukeListe = antinukeModul.guvenliListeGetir(guildId);

            const botMember = interaction.guild.members.me ||
                await interaction.guild.members.fetchMe().catch(() => null);
            const guardMissingPermissions = [];
            if (!botMember?.permissions.has(PermissionFlagsBits.ViewAuditLog)) guardMissingPermissions.push('Denetim Kaydını Görüntüle');
            if (!botMember?.permissions.has(PermissionFlagsBits.ManageChannels)) guardMissingPermissions.push('Kanalları Yönet');
            if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) guardMissingPermissions.push('Rolleri Yönet');
            if (
                !botMember?.permissions.has(PermissionFlagsBits.BanMembers) &&
                !botMember?.permissions.has(PermissionFlagsBits.KickMembers)
            ) guardMissingPermissions.push('Üyeleri Yasakla veya Üyeleri At');

            const threatRolesAboveBot = getThreatRolesAboveBot(interaction.guild, botMember);
            const guardStatus = !guard
                ? '⛔ Kapalı'
                : guardMissingPermissions.length || threatRolesAboveBot.size
                    ? '⚠️ Açık görünüyor; izin veya rol sıralaması sorunu var'
                    : '✅ Açık';

            const embed = new EmbedBuilder()
                .setTitle('🛡️ TMF | Güvenlik Ayarları')
                .addFields(
                    { name: '📌 Anti-Raid Guard', value: guardStatus, inline: true },
                    {
                        name: '📌 Kurtarma Yedeği',
                        value: !guard ? '—' : guardBackupBlocked
                            ? '⚠️ Bloke — /koruma yedek-al ile yeni güvenli yedek al'
                            : '✅ Kullanılabilir',
                        inline: false
                    },
                    ...(guard && guardMissingPermissions.length
                        ? [{ name: '📌 Eksik Bot İzinleri', value: guardMissingPermissions.join(', '), inline: false }]
                        : []),
                    ...(guard && threatRolesAboveBot.size
                        ? [{
                            name: '📌 Bot Rolünün Üzerindeki Tehlikeli Roller',
                            value: (
                                threatRolesAboveBot.map(role => role.name).slice(0, 10).join(', ') +
                                (threatRolesAboveBot.size > 10 ? ' …' : '') +
                                '\nBotun en yüksek rolünü bu rollerin üzerine taşı.'
                            ).slice(0, 1024),
                            inline: false
                        }]
                        : []),
                    { name: '📌 Anti-Nuke', value: antinukeDurum ? '✅ Açık (eşik: 60 sn / ' + antinukeEsik + ' işlem)' : '⛔ Kapalı', inline: true },
                    { name: '📌 Anti-Nuke Güvenli Liste', value: antinukeListe.length ? antinukeListe.length + ' kullanıcı' : 'Boş', inline: true },
                    { name: '📌 Küfür Filtresi', value: kufur ? '✅ Açık' : '⛔ Kapalı', inline: true },
                    { name: '📌 Spam Koruması', value: spam ? '✅ Açık' : '⛔ Kapalı', inline: true },
                    { name: '📌 Toplu Etiket', value: mention ? '✅ Açık' : '⛔ Kapalı', inline: true },
                    { name: '📌 Caps Koruması', value: caps ? '✅ Açık' : '⛔ Kapalı', inline: true },
                    { name: '📌 Giriş-Çıkış Logları', value: girisCikis ? '✅ Açık' : '⛔ Kapalı', inline: true },
                    { name: '📌 Giriş-Çıkış Kanalı', value: channelId ? `<#${channelId}>` : 'Ayarlanmamış', inline: false }
                )
                .setColor('#2ecc71')
                .setTimestamp();

            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        if (subcommand === 'yedek-al') {
            await interaction.deferReply({ flags: MessageFlags.Ephemeral });
            const backup = await yedekAl(interaction.guild);
            if (!backup) {
                return interaction.editReply('❌ Yedek alınamadı. Botun kanal ve rol bilgilerini görüntüleme izinlerini kontrol et.');
            }
            ayarKaydet(guildId, 'guardYedekBloke', false);
            return interaction.editReply(
                '✅ Sunucu yedeği alındı. ' + backup.roller.length + ' rol ve ' +
                backup.kanallar.length + ' kanal kaydedildi. Tarih: ' + backup.alinmaZamani + persistenceWarning
            );
        }

        if (subcommand === 'yedek-durum') {
            const backup = ayarGetir(guildId, 'sunucuYedek', null);
            if (!backup?.alinmaZamani) {
                return interaction.reply({ content: '⚠️ Henüz sunucu yedeği yok. Önce /koruma yedek-al komutunu kullan.', flags: MessageFlags.Ephemeral });
            }
            return interaction.reply({
                content: '🗂️ Son yedek: ' + new Date(backup.alinmaZamani).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }) +
                    ' | Roller: ' + (backup.roller?.length || 0) +
                    ' | Kanallar: ' + (backup.kanallar?.length || 0),
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'guard') {
            const enabled = interaction.options.getBoolean('aktif', true);
            if (enabled) {
                if (ayarGetir(guildId, 'guardYedekBloke', false) === true) {
                    return interaction.reply({
                        content: '⛔ Önce sunucunun mevcut durumunu kontrol et. Güvenli olduğundan emin olduktan sonra /koruma yedek-al ile bilinçli olarak yeni yedek oluştur.',
                        flags: MessageFlags.Ephemeral
                    });
                }
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });

                const botMember = interaction.guild.members.me ||
                    await interaction.guild.members.fetchMe().catch(() => null);
                if (!botMember) {
                    return interaction.editReply('⛔ Botun sunucu üyeliği doğrulanamadı. Anti-Raid açılmadı.');
                }

                const missing = [];
                if (!botMember.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
                    missing.push('Denetim Kaydını Görüntüle');
                }
                if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
                    missing.push('Kanalları Yönet');
                }
                if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                    missing.push('Rolleri Yönet');
                }
                if (
                    !botMember.permissions.has(PermissionFlagsBits.BanMembers) &&
                    !botMember.permissions.has(PermissionFlagsBits.KickMembers)
                ) {
                    missing.push('Üyeleri Yasakla veya Üyeleri At');
                }

                const threatRolesAboveBot = getThreatRolesAboveBot(interaction.guild, botMember);
                if (threatRolesAboveBot.size) {
                    missing.push(
                        'Botun en yüksek rolünü şu tehlikeli rollerin üzerine taşı: ' +
                        threatRolesAboveBot.map(role => role.name).slice(0, 8).join(', ')
                    );
                }

                if (missing.length) {
                    return interaction.editReply(
                        '⛔ Anti-Raid açılmadı. Botta şu izinler eksik: **' + missing.join(', ') +
                        '**. İzinleri verdikten sonra komutu tekrar kullan.'
                    );
                }

                const backup = await yedekAl(interaction.guild);
                if (!backup) {
                    return interaction.editReply('⛔ Yedek alınamadığı için Anti-Raid açılmadı. Önce bot izinlerini düzelt.');
                }
                ayarKaydet(guildId, 'guardAktif', true);
                return interaction.editReply(
                    '✅ TMF Anti-Raid etkinleştirildi. Ön güvenlik yedeği alındı: ' +
                    backup.roller.length + ' rol, ' + backup.kanallar.length + ' kanal.' + persistenceWarning
                );
            }

            ayarKaydet(guildId, 'guardAktif', false);
            void sunucuSahibineGuvenceBildirimi(
                interaction.guild,
                '⚠️ TMF | Anti-Raid Guard kapatıldı',
                '**Kullanan:** <@' + interaction.user.id + '> (`' + interaction.user.id + '`)\n' +
                '**Zaman:** <t:' + Math.floor(Date.now() / 1000) + ':F>\n\n' +
                'Bu sunucuda TMF Anti-Raid Guard **kapatıldı**. Siz kapatmadıysanız sunucuda yetkili hesabınızı gözden geçirin. ' +
                'Yeniden açmak için: `/koruma guard aktif:True`'
            );
            return interaction.reply({
                content: '⛔ TMF Anti-Raid Guard bu sunucuda devre dışı bırakıldı. Sunucu sahibi bilgilendirildi.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'antinuke') {
            const enabled = interaction.options.getBoolean('aktif', true);
            antinukeModul.antinukeAyarla(guildId, enabled);

            if (!enabled) {
                void sunucuSahibineGuvenceBildirimi(
                    interaction.guild,
                    '⚠️ TMF | Anti-Nuke koruması kapatıldı',
                    '**Kullanan:** <@' + interaction.user.id + '> (`' + interaction.user.id + '`)\n' +
                    '**Zaman:** <t:' + Math.floor(Date.now() / 1000) + ':F>\n\n' +
                    'Yavaş patlatma ve yetki yükseltme koruması **kapalı**. Siz kapatmadıysanız yetkili hesaplarınızı gözden geçirin. ' +
                    'Yeniden açmak için: `/koruma antinuke aktif:True`'
                );
            }

            const esik = antinukeModul.esikGetir(guildId);
            return interaction.reply({
                content: enabled
                    ? '✅ Anti-Nuke koruması etkinleştirildi. Eşik: 60 saniyede ' + esik + ' yıkıcı işlem. Yetkili yöneticilerinizi `/koruma antinuke-guvenli-ekle` ile güvenli listeye ekleyin.'
                    : '⛔ Anti-Nuke koruması devre dışı bırakıldı. Sunucu sahibi bilgilendirildi.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'antinuke-esik') {
            const adet = interaction.options.getInteger('adet', true);
            const uygulanan = antinukeModul.esikAyarla(guildId, adet);
            return interaction.reply({
                content: '✅ Anti-Nuke eşiği güncellendi: 60 saniyede **' + uygulanan + '** yıkıcı işlem.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'antinuke-guvenli-ekle') {
            const kullanici = interaction.options.getUser('kullanici', true);
            const sonuc = antinukeModul.guvenliListeyeEkle(guildId, kullanici.id);
            if (!sonuc.basarili) {
                return interaction.reply({ content: '⚠️ ' + sonuc.sebep, flags: MessageFlags.Ephemeral });
            }
            return interaction.reply({
                content: '✅ <@' + kullanici.id + '> Anti-Nuke güvenli listesine eklendi (toplam ' + sonuc.liste.length + ' kullanıcı). Bu kullanıcıya artık Anti-Nuke müdahalesi uygulanmaz.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'antinuke-guvenli-cikar') {
            const kullanici = interaction.options.getUser('kullanici', true);
            const sonuc = antinukeModul.guvenliListedenCikar(guildId, kullanici.id);
            if (!sonuc.basarili) {
                return interaction.reply({ content: '⚠️ ' + sonuc.sebep, flags: MessageFlags.Ephemeral });
            }
            return interaction.reply({
                content: '✅ <@' + kullanici.id + '> Anti-Nuke güvenli listesinden çıkarıldı.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'antinuke-guvenli-liste') {
            const liste = antinukeModul.guvenliListeGetir(guildId);
            if (!liste.length) {
                return interaction.reply({ content: '📋 Anti-Nuke güvenli listesi boş. Yetkili yöneticilerinizi `/koruma antinuke-guvenli-ekle` ile ekleyin.', flags: MessageFlags.Ephemeral });
            }
            const satirlar = liste.map((id, i) => (i + 1) + '. <@' + id + '> (`' + id + '`)').join('\n');
            return interaction.reply({
                content: '📋 **Anti-Nuke güvenli listesi (' + liste.length + ' kullanıcı):**\n' + satirlar,
                flags: MessageFlags.Ephemeral,
                allowedMentions: { parse: [] }
            });
        }

        const filters = {
            kufur: { cacheKey: 'kufur', dbKey: 'kufurEngelDurum', label: 'Küfür filtresi' },
            spam: { cacheKey: 'spam', dbKey: 'spamEngelDurum', label: 'Spam koruması' },
            etiket: { cacheKey: 'mention', dbKey: 'topluEtiketEngelDurum', label: 'Toplu etiket koruması' },
            caps: { cacheKey: 'caps', dbKey: 'capsEngelDurum', label: 'Caps koruması' }
        };

        if (filters[subcommand]) {
            const enabled = interaction.options.getBoolean('aktif', true);
            const filter = filters[subcommand];
            ayarKaydet(guildId, filter.dbKey, enabled);

            const settings = getSecurityCache(interaction.client, guildId);
            settings[filter.cacheKey] = enabled;
            interaction.client.sistemBellegi.set(guildId, settings);

            return interaction.reply({
                content: enabled
                    ? `✅ ${filter.label} etkinleştirildi.`
                    : `⛔ ${filter.label} devre dışı bırakıldı.`,
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'giris-cikis') {
            const channel = interaction.options.getChannel('kanal', true);
            const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe().catch(() => null);
            const permissions = botMember ? channel.permissionsFor(botMember) : null;

            if (!permissions?.has(PermissionFlagsBits.ViewChannel) ||
                !permissions.has(PermissionFlagsBits.SendMessages) ||
                !permissions.has(PermissionFlagsBits.EmbedLinks)) {
                return interaction.reply({
                    content: '⛔ Botun seçilen kanalda Görüntüle, Mesaj Gönder ve Embed Bağlantıları izinleri olmalı.',
                    flags: MessageFlags.Ephemeral
                });
            }

            ayarKaydet(guildId, 'girisCikisKanal', channel.id);
            ayarKaydet(guildId, 'girisCikisDurum', true);

            return interaction.reply({
                content: `✅ Giriş-çıkış logları ${channel} kanalında etkinleştirildi.`,
                flags: MessageFlags.Ephemeral
            });
        }

        if (subcommand === 'giris-cikis-kapat') {
            ayarKaydet(guildId, 'girisCikisDurum', false);
            return interaction.reply({
                content: '⛔ Üye giriş-çıkış logları kapatıldı.',
                flags: MessageFlags.Ephemeral
            });
        }
    }
};
