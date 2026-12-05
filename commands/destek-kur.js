const {
     
        SlashCommandBuilder, 
        EmbedBuilder, 
        ActionRowBuilder, 
        ButtonBuilder, 
        ButtonStyle, 
        PermissionsBitField, 
        ChannelType,
        StringSelectMenuBuilder,
    MessageFlags
} = require('discord.js');
const { ayarKaydet, ayarGetir } = require('../utils/db');
const Storage = require('../services/storage');
const ticketCreateLocks = new Set();

function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} işlemi ${Math.ceil(ms / 1000)} saniyede tamamlanmadı.`)), ms);
        })
    ]).finally(() => clearTimeout(timer));
}

module.exports = {
    requiredPerms: [PermissionsBitField.Flags.Administrator],

    data: new SlashCommandBuilder()
        .setName('destek-kur')
        .setDescription('TMF Moderasyon Destek Sistemini kurar.')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
        .addStringOption(option => 
            option.setName('yetkili-roller')
                .setDescription('Yetkili rolleri etiketle (Örn: @Rol1 @Rol2)')
                .setRequired(true)
        )
        .addChannelOption(option => 
            option.setName('log-kanali')
                .setDescription('Bilet kayıtlarının gideceği kanal')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(true)
        )
        .addChannelOption(option =>
            option.setName('bilimesaj-kanali')
                .setDescription('Bilet oluştur mesajının gideceği kanal')
                .addChannelTypes(ChannelType.GuildText)
                .setRequired(false)
        ),
    
    async execute(interaction) {
        console.log(`[DESTEK-KUR] Başladı | guild=${interaction.guildId} | interaction=${interaction.id}`);
        try {
            await withTimeout(interaction.deferReply({ flags: MessageFlags.Ephemeral }), 8000, 'Discord ilk yanıt');
        } catch (ackError) {
            console.error(`[DESTEK-KUR] İlk yanıt onaylanamadı | ${interaction.id}:`, ackError);
            return;
        }
        console.log(`[DESTEK-KUR] Etkileşim onaylandı | ${interaction.id}`);
        try {
            const rollerInput = interaction.options.getString('yetkili-roller', true);
            const logKanali = interaction.options.getChannel('log-kanali', true);
            const biletKanali = interaction.options.getChannel('bilimesaj-kanali') || interaction.channel;
            const rolIDleri = [...new Set(rollerInput.match(/\d{17,20}/g) || [])];

            if (rolIDleri.length === 0 || rolIDleri.length > 10) {
                return interaction.editReply({ content: '⚠️ 1-10 arasında geçerli yetkili rolü etiketlemelisin.' });
            }

            console.log(`[DESTEK-KUR] Rol kontrolü başladı | adet=${rolIDleri.length}`);
            const roller = await withTimeout(
                Promise.all(rolIDleri.map(id => interaction.guild.roles.fetch(id).catch(() => null))),
                10000,
                'Yetkili rolü sorgulama'
            );
            console.log('[DESTEK-KUR] Rol kontrolü tamamlandı');
            if (roller.some(role => !role || role.id === interaction.guild.id)) {
                return interaction.editReply({ content: '⚠️ Girilen rollerden biri bu sunucuda bulunamadı. Rol etiketlerini kontrol et.' });
            }

            console.log('[DESTEK-KUR] Bot üye/izin bilgisi hazırlanıyor');
            let botMember =
                interaction.guild.members.me ||
                interaction.guild.members.cache.get(interaction.client.user.id) ||
                null;

            // Cache'de bulunmayan bot üyesi için Discord API çağrısını sonsuza kadar bekleme.
            if (!botMember) {
                console.log('[DESTEK-KUR] Bot üyesi cache içinde yok; Discord API üzerinden sınırlı sorgu başlatılıyor');
                try {
                    botMember = await withTimeout(
                        interaction.guild.members.fetchMe(),
                        7000,
                        'Bot sunucu üyesi/izin sorgulaması'
                    );
                } catch (memberError) {
                    console.error('[DESTEK-KUR] Bot üye bilgisi alınamadı:', memberError);
                }
            }

            if (!botMember) {
                return interaction.editReply({
                    content: '⚠️ Botun bu sunucudaki üye/izin bilgisi Discord üzerinden alınamadı. Botu sunucudan çıkarıp yeniden davet etmeden önce botun sunucuda bulunduğunu ve Sunucuyu Yönet/Kanalları Yönet izinlerini kontrol edin.'
                });
            }

            console.log('[DESTEK-KUR] Bot üye bilgisi hazır; kanal izinleri hesaplanıyor');
            const panelPermissions = biletKanali.permissionsFor(botMember);
            const logPermissions = logKanali.permissionsFor(botMember);
            const everyonePanelPermissions = biletKanali.permissionsFor(interaction.guild.roles.everyone);
            console.log('[DESTEK-KUR] Kanal izinleri hesaplandı');
            const requiredChannelPermissions = [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.SendMessages,
                PermissionsBitField.Flags.EmbedLinks
            ];
            if (!botMember ||
                !botMember.permissions.has(PermissionsBitField.Flags.ManageChannels) ||
                !biletKanali.isTextBased?.() ||
                !everyonePanelPermissions?.has(PermissionsBitField.Flags.ViewChannel) ||
                !everyonePanelPermissions.has(PermissionsBitField.Flags.ReadMessageHistory) ||
                !requiredChannelPermissions.every(permission => panelPermissions?.has(permission)) ||
                !logKanali.isTextBased?.() ||
                !requiredChannelPermissions.every(permission => logPermissions?.has(permission))) {
                return interaction.editReply({
                    content: '⛔ Destek paneli görünürlüğü veya bot izinleri uygun değil. Panel kanalında @everyone için Kanalı Görüntüle ve Mesaj Geçmişini Oku açık olmalı; botta ayrıca Kanalları Yönet, Mesaj Gönder ve Embed Bağlantıları izinleri bulunmalı. Log kanalında da botun Görüntüle, Mesaj Gönder ve Embed Bağlantıları izinlerini aç.'
                });
            }

            const anaEmbed = new EmbedBuilder()
                .setTitle('<:tac:1505158450538352670> TMF MODERASYON | DESTEK SİSTEMİ')
                .setDescription('Yardıma mı ihtiyacınız var? Aşağıdaki butona tıklayarak bir destek talebi oluşturabilirsiniz.\n\nTalebiniz en kısa sürede TMF yetkililerimiz tarafından yanıtlanacaktır.')
                .addFields(
                    { name: '<:koruma1:1505143174190989352> MODERATÖRLÜK ÇÖZÜMLERİ', value: '`Discord içi sorunlar, moderasyon desteği ve disiplin konuları`', inline: false },
                    { name: '<:uzaybot_kullanicilar:1505146190973505567> GENEL DESTEK', value: '`Oyun içi sorunlar, hesap sorunları ve genel danışmanlık`', inline: false },
                    { name: '<:takviye:1505157853994815530> VIP/GAMEPASS', value: '`Rütbe satın alma, Gamepass sorunları ve özel yetkilendirmeler`', inline: false },
                    { name: '<a:uyari:1505166167189487757> ÜST YÖNETİM', value: '`Ciddi şikayetler, gizli konular ve yönetim sorunları`', inline: false }
                )
                .setColor('#2f3136')
                .setImage('https://r.resimlink.com/EnN8AFTihKvk.png')
                .setFooter({ text: '© 2026 TMF Moderasyon Sistemi | Biletiniz kayıtlı tutulacaktır', iconURL: interaction.guild.iconURL() || undefined })
                .setTimestamp();

            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('tmf_ticket_open')
                    .setLabel('DESTEK OLAYI BAŞLAT')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('<:bilet:1505453733969006602>')
            );

            console.log(`[DESTEK-KUR] Panel gönderimi başladı | channel=${biletKanali.id}`);
            const panelSend = await withTimeout(
                biletKanali.send({ embeds: [anaEmbed], components: [row] }),
                12000,
                'Panel mesajı gönderimi'
            );
            console.log(`[DESTEK-KUR] Panel gönderildi | message=${panelSend.id}`);
            ayarKaydet(interaction.guild.id, 'destekRolleri', rolIDleri);
            ayarKaydet(interaction.guild.id, 'logKanaliDestek', logKanali.id);
            ayarKaydet(interaction.guild.id, 'destekConfig', {
                roles: rolIDleri,
                logChannelId: logKanali.id
            });
            console.log('[DESTEK-KUR] Ayarlar kaydedildi; kullanıcıya sonuç gönderiliyor');
            return interaction.editReply({
                content: `✅ **TMF Destek Sistemi kuruldu.**\nLog Kanalı: ${logKanali}\nYetkili Rol Sayısı: ${rolIDleri.length}`
            });
        } catch (error) {
            console.error(`[DESTEK-KUR] Kurulum hatası | interaction=${interaction.id}:`, error);
            return interaction.editReply({ content: `⚠️ Destek kurulumu tamamlanamadı: ${String(error?.message || 'Bilinmeyen hata').slice(0, 250)}` }).catch(replyError => {
                console.error('[DESTEK-KUR] Hata yanıtı gönderilemedi:', replyError);
            });
        }
    },

    async interactionHandler(interaction) {
        if (!interaction.inGuild()) return;

        try {
            // --- 1. KATEGORİ SEÇİMİ ---
            if (interaction.isButton() && (interaction.customId === 'tmf_ticket_open' || interaction.customId.startsWith('tsa_setup_'))) {
                const modernPanel = interaction.customId === 'tmf_ticket_open';
                let roller = '';
                let logID = '';

                if (modernPanel) {
                    const config = ayarGetir(interaction.guild.id, 'destekConfig', null);
                    if (!config || !Array.isArray(config.roles) || !config.logChannelId) {
                        return interaction.reply({ content: '⚠️ Destek sistemi ayarı bulunamadı. Yöneticiden /destek-kur komutunu yeniden çalıştırmasını iste.', flags: MessageFlags.Ephemeral });
                    }
                    roller = config.roles.join('-');
                    logID = config.logChannelId;
                } else {
                    const withoutPrefix = interaction.customId.replace('tsa_setup_', '');
                    const lastUnderscoreIndex = withoutPrefix.lastIndexOf('_');
                    if (lastUnderscoreIndex <= 0) {
                        return interaction.reply({ content: '⚠️ Eski destek panelinin ayarları geçersiz. Paneli yeniden kurun.', flags: MessageFlags.Ephemeral });
                    }
                    roller = withoutPrefix.substring(0, lastUnderscoreIndex);
                    logID = withoutPrefix.substring(lastUnderscoreIndex + 1);
                }

                const menuRow = new ActionRowBuilder().addComponents(
                    new StringSelectMenuBuilder()
                        .setCustomId(modernPanel ? 'tmf_ticket_category' : `tsa_create_${roller}_${logID}`)
                        .setPlaceholder('Bilet Kategorisi Seçiniz...')
                        .addOptions([
                            { 
                                label: 'Moderatörlük Destek', 
                                value: 'Moderatörlük', 
                                description: 'Discord içi sorunlar ve moderasyon',
                                emoji: '<:koruma1:1505143174190989352>'
                            },
                            { 
                                label: 'Genel Destek', 
                                value: 'Genel', 
                                description: 'Oyun içi sorunlar ve genel konular',
                                emoji: '<:uzaybot_kullanicilar:1505146190973505567>'
                            },
                            { 
                                label: 'VIP/Gamepass', 
                                value: 'Gamepass', 
                                description: 'Rütbe ve özel yetkilendirme sorunları',
                                emoji: '<:takviye:1505157853994815530>'
                            },
                            { 
                                label: 'Üst Yönetim', 
                                value: 'Yönetim', 
                                description: 'Ciddi konular ve gizli şikayetler',
                                emoji: '<a:uyari:1505166167189487757>'
                            },
                        ])
                );

                const confirmEmbed = new EmbedBuilder()
                    .setTitle('<:bilet:1505453733969006602> DESTEK OLAYI OLUŞTURMA')
                    .setDescription('Lütfen sorununuzla ilgili **doğru kategoriyi** seçin. Yanlış kategori seçimi destek sürenizi uzatabilir.')
                    .setColor('#5865f2')
                    .setFooter({ text: 'TMF Destek Sistemi' });

                await interaction.reply({ 
                    embeds: [confirmEmbed],
                    components: [menuRow], 
                    flags: MessageFlags.Ephemeral 
                });
            }

            // --- 2. BİLET KANALI OLUŞTURMA ---
            if (interaction.isStringSelectMenu() && (interaction.customId === 'tmf_ticket_category' || interaction.customId.startsWith('tsa_create_'))) {
                await interaction.deferReply({ flags: MessageFlags.Ephemeral });

                const modernPanel = interaction.customId === 'tmf_ticket_category';
                let roller = [];
                let logID = '';

                if (modernPanel) {
                    const config = ayarGetir(interaction.guild.id, 'destekConfig', null);
                    roller = Array.isArray(config?.roles) ? config.roles : [];
                    logID = config?.logChannelId || '';
                } else {
                    const withoutPrefix = interaction.customId.replace('tsa_create_', '');
                    const lastUnderscoreIndex = withoutPrefix.lastIndexOf('_');
                    if (lastUnderscoreIndex <= 0) {
                        return interaction.editReply({ content: '⚠️ Destek paneli ayarları geçersiz. Yönetici paneli yeniden kurmalı.' });
                    }
                    roller = withoutPrefix.substring(0, lastUnderscoreIndex).split('-').filter(Boolean);
                    logID = withoutPrefix.substring(lastUnderscoreIndex + 1);
                }

                const kategori = interaction.values[0];
                if (!roller.length || !logID) {
                    return interaction.editReply({ content: '⚠️ Destek sistemi ayarları bulunamadı. Yönetici paneli yeniden kurmalı.' });
                }

                const kategoriBilgisi = {
                    'Moderatörlük': { emoji: '<:koruma1:1505143174190989352>', renk: '#ff6b6b', prefix: 'mod' },
                    'Genel': { emoji: '<:uzaybot_kullanicilar:1505146190973505567>', renk: '#4ecdc4', prefix: 'gen' },
                    'Gamepass': { emoji: '<:takviye:1505157853994815530>', renk: '#ffd93d', prefix: 'vip' },
                    'Yönetim': { emoji: '<a:uyari:1505166167189487757>', renk: '#ee5a6f', prefix: 'yön' }
                };

                const info = kategoriBilgisi[kategori];
                if (!info) {
                    return interaction.editReply({ content: '⚠️ Geçersiz destek kategorisi seçildi.' });
                }

                // Prevent two fast panel clicks from creating duplicate tickets.
                const lockKey = `${interaction.guild.id}:${interaction.user.id}`;
                if (ticketCreateLocks.has(lockKey)) {
                    return interaction.editReply({ content: '⏳ Biletin zaten oluşturuluyor. Birkaç saniye bekle.' });
                }
                ticketCreateLocks.add(lockKey);

                try {
                const existingTicket = interaction.guild.channels.cache.find(channel =>
                    channel.type === ChannelType.GuildText &&
                    channel.topic?.includes(`Açan: ${interaction.user.id} |`)
                );
                if (existingTicket) {
                    return interaction.editReply({ content: `⚠️ Zaten açık bir destek biletin var: ${existingTicket}` });
                }

                const validRoles = [];
                for (const roleId of roller) {
                    const role = await interaction.guild.roles.fetch(roleId).catch(() => null);
                    if (role && role.id !== interaction.guild.id) validRoles.push(role.id);
                }
                roller = [...new Set(validRoles)];
                if (!roller.length) {
                    return interaction.editReply({ content: '⚠️ Destek yetkili rolleri silinmiş. Yönetici /destek-kur komutunu yeniden çalıştırmalı.' });
                }

                const kanalAdi = `${info.prefix}-${interaction.user.username.substring(0, 10)}`.toLowerCase();

                const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe().catch(() => null);
                if (!botMember) {
                    return interaction.editReply({ content: '❌ Bot üye bilgisi alınamadı. Bilet kanalı oluşturulmadı.' });
                }
                const ticketLogChannel = await interaction.guild.channels.fetch(logID).catch(() => null);
                const logPermissions = ticketLogChannel?.permissionsFor(botMember);
                if (!ticketLogChannel?.isTextBased?.() ||
                    !logPermissions?.has(PermissionsBitField.Flags.ViewChannel) ||
                    !logPermissions.has(PermissionsBitField.Flags.SendMessages) ||
                    !logPermissions.has(PermissionsBitField.Flags.EmbedLinks)) {
                    return interaction.editReply({ content: '⚠️ Destek log kanalı bulunamadı veya botun mesaj/embed izni yok. Yönetici paneli yeniden kurmalı.' });
                }

                const izinler = [
                    {
                        id: interaction.guild.id,
                        deny: [PermissionsBitField.Flags.ViewChannel]
                    },
                    {
                        id: interaction.user.id,
                        allow: [
                            PermissionsBitField.Flags.ViewChannel,
                            PermissionsBitField.Flags.SendMessages,
                            PermissionsBitField.Flags.AttachFiles,
                            PermissionsBitField.Flags.ReadMessageHistory,
                            PermissionsBitField.Flags.EmbedLinks
                        ]
                    },
                    {
                        // @everyone engellense bile bot oluşturduğu bileti görebilmeli ve yönetebilmeli.
                        id: botMember.id,
                        allow: [
                            PermissionsBitField.Flags.ViewChannel,
                            PermissionsBitField.Flags.SendMessages,
                            PermissionsBitField.Flags.AttachFiles,
                            PermissionsBitField.Flags.ReadMessageHistory,
                            PermissionsBitField.Flags.EmbedLinks,
                            PermissionsBitField.Flags.ManageMessages,
                            PermissionsBitField.Flags.ManageChannels
                        ]
                    }
                ];

                roller.forEach(r => {
                    izinler.push({ 
                        id: r, 
                        allow: [
                            PermissionsBitField.Flags.ViewChannel, 
                            PermissionsBitField.Flags.SendMessages,
                            PermissionsBitField.Flags.AttachFiles,
                            PermissionsBitField.Flags.ReadMessageHistory,
                            PermissionsBitField.Flags.EmbedLinks,
                            PermissionsBitField.Flags.ManageMessages
                        ] 
                    });
                });

                const kanal = await interaction.guild.channels.create({
                    name: kanalAdi,
                    type: ChannelType.GuildText,
                    permissionOverwrites: izinler,
                    topic: `Açan: ${interaction.user.id} | Kategori: ${kategori} | Zaman: ${new Date().toLocaleString('tr-TR')} | Log: ${logID}`
                });

                const hosgeldin = new EmbedBuilder()
                    .setTitle(`${info.emoji} TMF DESTEK SİSTEMİ - BİLET AÇILDI`)
                    .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true, size: 512 }))
                    .setDescription(`Merhaba ${interaction.user.username}! <:tac:1505158450538352670>\n\nDestek talebiniz başarıyla oluşturuldu. Lütfen sorununuzu **detaylı bir şekilde** açıklayın. Yetkililerimiz size en kısa sürede yardımcı olacaktır.`)
                    .addFields(
                        { name: '<:uzaybot_kullanicilar:1505146190973505567> Talebini Açan', value: `${interaction.user.tag}`, inline: true },
                        { name: '<:appEmoji_kategori:1505159567879966811> Bilet Kategorisi', value: `${info.emoji} ${kategori}`, inline: true },
                        { name: '<:duration:1505171054497370275> Oluşturulma Saati', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: true },
                        { name: '<:bilet:1505453733969006602> Bilet Numarası', value: `\`#${kanal.id.substring(0, 8).toUpperCase()}\``, inline: true }
                    )
                    .setColor(info.renk)
                    .setFooter({ text: 'TMF Destek Sistemi | Lütfen sakin ve nazik bir şekilde iletişim kurunuz' })
                    .setTimestamp();

                const biletButonlar = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId('tsa_claim')
                        .setLabel('BİLETİ ÜSTLEN')
                        .setStyle(ButtonStyle.Success)
                        .setEmoji('<a:tik:1505164671081123840>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_assign')
                        .setLabel('BAŞKASINA AKTAR')
                        .setStyle(ButtonStyle.Secondary)
                        .setEmoji('<:change:1505202806666170501>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_fast_close')
                        .setLabel('KAPATMA OLAYI')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('<:riva_kilit:1505203119427162192>')
                );

                try {
                    await kanal.send({
                        content: `${roller.map(r => `<@&${r}>`).join(' ')} | ${interaction.user}`,
                        embeds: [hosgeldin],
                        components: [biletButonlar]
                    });
                } catch (sendError) {
                    await kanal.delete('TMF ticket setup failed while sending the welcome panel').catch(() => {});
                    throw sendError;
                }

                const logKanal = ticketLogChannel;
                if (logKanal?.isTextBased?.()) {
                    const logEmbed = new EmbedBuilder()
                        .setTitle('<:bilet:1505453733969006602> YENİ BİLET AÇILDI')
                        .addFields(
                            { name: '<:uzaybot_kullanicilar:1505146190973505567> Talebini Açan', value: `${interaction.user.tag}\n\`ID: ${interaction.user.id}\``, inline: true },
                            { name: '<:appEmoji_kategori:1505159567879966811> Kategori', value: `${info.emoji} ${kategori}`, inline: true },
                            { name: '<:uzaybot_kanal:1505159120074833931> Kanal', value: `${kanal}`, inline: true },
                            { name: '<:duration:1505171054497370275> Zaman', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: false }
                        )
                        .setColor(info.renk)
                        .setThumbnail(interaction.user.displayAvatarURL({ dynamic: true }))
                        .setFooter({ text: `Bilet #${kanal.id.substring(0, 8).toUpperCase()}` })
                        .setTimestamp();
                    await logKanal.send({ embeds: [logEmbed] }).catch(error => {
                        console.error('Bilet logu gönderilemedi:', error.message);
                    });
                }

                try {
                    Storage.addTicket({
                        guildId: interaction.guild.id,
                        channelId: kanal.id,
                        userId: interaction.user.id,
                        category: kategori,
                        status: 'open'
                    });
                } catch (storageError) {
                    console.error('Bilet kaydı datastore içine yazılamadı:', storageError.message);
                }

                await interaction.editReply({ 
                    content: `<a:tik:1505164671081123840> **Bilet başarıyla oluşturuldu!**\n\n<:uzaybot_kanal:1505159120074833931> Bilet Kanalı: ${kanal}\n📂 Kategori: ${info.emoji} ${kategori}`, 
                    components: []
                });
                } finally {
                    ticketCreateLocks.delete(lockKey);
                }
            }

            // --- 3. BİLETİ ÜSTLENME ---
            if (interaction.isButton() && interaction.customId === 'tsa_claim') {
                if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages)) {
                    return interaction.reply({ 
                        content: '<a:baarsz:1505146967817326675> Bu işlem için yeterli yetkiniz yok!', 
                        flags: MessageFlags.Ephemeral 
                    });
                }

                const originalEmbed = interaction.message.embeds[0];
                if (!originalEmbed) {
                    return interaction.reply({ content: '⚠️ Bilet mesajı bulunamadı veya embed silinmiş.', flags: MessageFlags.Ephemeral });
                }
                // Embed alanları değiştirildiğinde mevcut alanları koru.
                // Mevcut field sayısına göre ekliyoruz.
                const claimEmbed = EmbedBuilder.from(originalEmbed)
                    .addFields({ name: '<a:tik:1505164671081123840> ÜSTLENEN YETKİLİ', value: `${interaction.user.tag}\n<t:${Math.floor(Date.now() / 1000)}:R>`, inline: false })
                    .setColor('#ffd93d');

                const disabledRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId('tsa_claimed')
                        .setLabel('BİLET ÜSTLENİLDİ')
                        .setStyle(ButtonStyle.Success)
                        .setDisabled(true)
                        .setEmoji('<a:tik:1505164671081123840>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_reopen')
                        .setLabel('YENİDEN AÇ')
                        .setStyle(ButtonStyle.Secondary)
                        .setEmoji('<:change:1505202806666170501>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_fast_close')
                        .setLabel('KAPATMA OLAYI')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('<:riva_kilit:1505203119427162192>')
                );

                await interaction.update({ embeds: [claimEmbed], components: [disabledRow] });
                
                await interaction.followUp({ 
                    content: `<:Yetkili:1505192912680390827> **${interaction.user.tag}** bu biletle ilgilenmeye başladı!\n\n<:duration:1505171054497370275> Lütfen 24 saat içerisinde çözüm sağlayınız.` 
                });

                // BUG DÜZELTMESİ: topic null olabilir, null check eklendi.
                const topicData = interaction.channel.topic;
                if (!topicData) return;
                const logID = topicData.split('Log: ')[1]?.trim();
                if (!logID) return;
                const logKanal = interaction.guild.channels.cache.get(logID);
                
                if (logKanal) {
                    const claimLog = new EmbedBuilder()
                        .setTitle('<a:tik:1505164671081123840> BİLET ÜSTLENİLDİ')
                        .addFields(
                            { name: '<:uzaybot_kullanicilar:1505146190973505567> Üstlenen Yetkili', value: `${interaction.user.tag}`, inline: true },
                            { name: '<:duration:1505171054497370275> Üstlenme Saati', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: true }
                        )
                        .setColor('#ffd93d')
                        .setTimestamp();
                    await logKanal.send({ embeds: [claimLog] });
                }
            }

            // --- 4. HIZLI KAPATMA VE LOGLAMA ---
            if (interaction.isButton() && interaction.customId === 'tsa_fast_close') {
                // BUG DÜZELTMESİ: Bilet sahibi kontrolü topic'ten alınan ID ile yapılıyor.
                const topicData = interaction.channel.topic;
                if (!topicData) {
                    return interaction.reply({ content: '<a:baarsz:1505146967817326675> Kanal bilgisi okunamadı!', flags: MessageFlags.Ephemeral });
                }

                const acanID = topicData.split('Açan: ')[1]?.split(' |')[0]?.trim();
                const isOwner = interaction.user.id === acanID;
                const isStaff = interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages);

                if (!isStaff && !isOwner) {
                    return interaction.reply({ 
                        content: '<a:baarsz:1505146967817326675> Yalnızca bilet sahibi veya yetkili bu işlemi yapabilir!', 
                        flags: MessageFlags.Ephemeral 
                    });
                }

                const logID = topicData.split('Log: ')[1]?.trim();
                const kategori = topicData.split('Kategori: ')[1]?.split(' |')[0]?.trim();

                const kapanisEmbed = new EmbedBuilder()
                    .setTitle('<:riva_kilit:1505203119427162192> BİLET KAPATILIYOR...')
                    .setDescription(`Bu bilet **${interaction.user.tag}** tarafından kapatılıyor.\n\n⏱️ Kanal 5 saniye içinde siliniyor...`)
                    .setColor('#ff6b6b')
                    .setTimestamp();

                await interaction.reply({ embeds: [kapanisEmbed] });

                if (logID) {
                    const logKanal = interaction.guild.channels.cache.get(logID);
                    if (logKanal) {
                        const logEmbed = new EmbedBuilder()
                            .setTitle('<:riva_kilit:1505203119427162192> BİLET KAPATILDI')
                            .addFields(
                                { name: '<:appEmoji_kategori:1505159567879966811> Kategori', value: kategori || 'Bilinmiyor', inline: true },
                                { name: '<:uzaybot_kullanicilar:1505146190973505567> Bileti Açan', value: acanID ? `<@${acanID}>` : 'Bilinmiyor', inline: true },
                                { name: '<:sil:1505147967907037275> Kapatan', value: `${interaction.user.tag}`, inline: true },
                                { name: '<:uzaybot_kanal:1505159120074833931> Kanal', value: `\`${interaction.channel.name}\``, inline: false },
                                { name: '<:duration:1505171054497370275> Kapatılış Saati', value: `<t:${Math.floor(Date.now() / 1000)}:f>`, inline: false }
                            )
                            .setColor('#ff6b6b')
                            .setFooter({ text: `Bilet #${interaction.channel.id.substring(0, 8).toUpperCase()}` })
                            .setTimestamp();
                        
                        await logKanal.send({ embeds: [logEmbed] });
                    }
                }

                try {
                    Storage.updateTicket(
                        { guildId: interaction.guild.id, channelId: interaction.channel.id, status: 'open' },
                        { status: 'closed', closedAt: new Date().toISOString(), closedBy: interaction.user.id }
                    );
                } catch (storageError) {
                    console.error('Bilet kapanış kaydı güncellenemedi:', storageError.message);
                }

                setTimeout(async () => {
                    await interaction.channel.delete().catch(() => {
                        console.log('Bilet kanalı silinemedi');
                    });
                }, 5000);
            }

            // --- 5. YENİDEN AÇ ---
            if (interaction.isButton() && interaction.customId === 'tsa_reopen') {
                if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages)) {
                    return interaction.reply({ 
                        content: '<a:baarsz:1505146967817326675> Bu işlem için yeterli yetkiniz yok!', 
                        flags: MessageFlags.Ephemeral 
                    });
                }

                const originalEmbed = interaction.message.embeds[0];
                if (!originalEmbed?.title) {
                    return interaction.reply({ content: '⚠️ Bilet mesajı bulunamadı veya başlık eksik.', flags: MessageFlags.Ephemeral });
                }
                // BUG DÜZELTMESİ: spliceFields ile field silmek yerine
                // son field'ı (üstlenen yetkili) güvenli şekilde kaldırıyoruz.
                const fields = originalEmbed.fields.filter(f => !f.name.includes('ÜSTLENEN YETKİLİ'));
                const reopenEmbed = EmbedBuilder.from(originalEmbed)
                    .setFields(fields)
                    .setColor('#4ecdc4')
                    .setTitle(originalEmbed.title
                        .replace('BİLET AÇILDI', 'BİLET YENİDEN AÇILDI')
                        .replace('BİLET YENİDEN AÇILDI YENİDEN AÇILDI', 'BİLET YENİDEN AÇILDI')
                    );

                const enabledRow = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId('tsa_claim')
                        .setLabel('BİLETİ ÜSTLEN')
                        .setStyle(ButtonStyle.Success)
                        .setEmoji('<a:tik:1505164671081123840>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_assign')
                        .setLabel('BAŞKASINA AKTAR')
                        .setStyle(ButtonStyle.Secondary)
                        .setEmoji('<:change:1505202806666170501>'),
                    new ButtonBuilder()
                        .setCustomId('tsa_fast_close')
                        .setLabel('KAPATMA OLAYI')
                        .setStyle(ButtonStyle.Danger)
                        .setEmoji('<:riva_kilit:1505203119427162192>')
                );

                await interaction.update({ embeds: [reopenEmbed], components: [enabledRow] });
                await interaction.followUp({ 
                    content: `<:change:1505202806666170501> Bilet **${interaction.user.tag}** tarafından yeniden açıldı!` 
                });
            }

            // --- 6. BAŞKASINA AKTAR (tsa_assign) ---
            // BUG DÜZELTMESİ: Bu buton tanımlıydı ama handler yoktu, hata veriyordu.
            if (interaction.isButton() && interaction.customId === 'tsa_assign') {
                if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageMessages)) {
                    return interaction.reply({ 
                        content: '<a:baarsz:1505146967817326675> Bu işlem için yeterli yetkiniz yok!', 
                        flags: MessageFlags.Ephemeral 
                    });
                }

                await interaction.reply({
                    content: '<:change:1505202806666170501> Bileti aktarmak istediğiniz yetkiliyi etiketleyin (30 saniye süreniz var):',
                    flags: MessageFlags.Ephemeral
                });

                const filter = m => {
                    if (m.author.id !== interaction.user.id) return false;
                    const target = m.mentions.members.first();
                    return Boolean(
                        target &&
                        target.id !== interaction.user.id &&
                        target.permissionsIn(interaction.channel).has(PermissionsBitField.Flags.ManageMessages)
                    );
                };
                const collector = interaction.channel.createMessageCollector({ filter, time: 30000, max: 1 });

                collector.on('collect', async m => {
                    const hedef = m.mentions.members.first();
                    if (!hedef || hedef.id === interaction.user.id ||
                        !hedef.permissionsIn(interaction.channel).has(PermissionsBitField.Flags.ManageMessages)) {
                        await interaction.followUp({ content: '⚠️ Yalnızca bu bilette yetkili izni olan başka bir personeli aktarabilirsin.', flags: MessageFlags.Ephemeral }).catch(() => {});
                        return;
                    }
                    await interaction.channel.permissionOverwrites.edit(hedef.id, {
                        ViewChannel: true,
                        SendMessages: true,
                        AttachFiles: true,
                        ReadMessageHistory: true,
                        EmbedLinks: true,
                        ManageMessages: true
                    });
                    await m.delete().catch(() => {});
                    await interaction.channel.send({
                        content: `<:change:1505202806666170501> Bilet **${interaction.user.tag}** tarafından ${hedef} kullanıcısına aktarıldı!`
                    });
                });

                collector.on('end', (collected, reason) => {
                    if (reason === 'time' && collected.size === 0) {
                        interaction.followUp({ content: '<a:baarsz:1505146967817326675> Süre doldu, aktarma iptal edildi.', flags: MessageFlags.Ephemeral }).catch(() => {});
                    }
                });
            }

        } catch (error) {
            console.error('Destek sistemi hatası:', error);
            try {
                if (!interaction.replied && !interaction.deferred) {
                    await interaction.reply({ 
                        content: '<a:baarsz:1505146967817326675> Bir hata oluştu! Lütfen daha sonra tekrar deneyiniz.', 
                        flags: MessageFlags.Ephemeral 
                    });
                } else {
                    await interaction.followUp({ 
                        content: '<a:baarsz:1505146967817326675> Bir hata oluştu! Lütfen daha sonra tekrar deneyiniz.', 
                        flags: MessageFlags.Ephemeral 
                    });
                }
            } catch (e) {
                console.error('Hata yanıtı gönderilemedi:', e);
            }
        }
    }
};
