const {
     SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionsBitField, ChannelType,
    MessageFlags
} = require('discord.js');
const { registerPrefix } = require('../utils/interaction-registry');

// Bu paneldeki butonları aşağıdaki özel dinleyici ACK eder (genel yönetici dokunmaz).
registerPrefix('tsa_ses_olustur_');
registerPrefix('tsa_oda_sil_');
const Storage = require('../services/storage');

// Çift event kaydını önleyen koruma kilidi
let sesSistemiKilitlendi = false;
const activeRoomCreations = new Set();

function registerSesPanelEvents(client) {
    if (sesSistemiKilitlendi) return;

    const korumaEmoji = '<:koruma1:1505143174190989352>';
    const ayarlarEmoji = '<a:acs_ayarlar:1505165015127162994>';
    const silEmoji = '<:sil:1505147967907037275>';
    const uyariEmoji = '<a:uyari:1505166167189487757>';
    const basarisizEmoji = '<a:baarsz:1505146967817326675>';
    const linkEmoji = '<:Discord_Link:1505166617426923661>';


            
            client.on('interactionCreate', async (inter) => {
                if (!inter.isButton() || !inter.inGuild()) return;
                const guild = inter.guild;
                if (!guild) return;
                if (
                    !inter.customId.startsWith('tsa_ses_olustur_') &&
                    !inter.customId.startsWith('tsa_oda_sil_')
                ) return;

                // Member fetch / storage lookup can exceed Discord's 3s ACK window.
                await inter.deferReply({ flags: MessageFlags.Ephemeral });

                const member = await guild.members.fetch(inter.user.id).catch(() => null);
                if (!member) {
                    return inter.editReply({ content: `${uyariEmoji} Üye bilgisi alınamadı. İşlemi yeniden dene.` });
                }

                // 🔥 1. BUTON: ANA PANELDEKİ "ODA OLUŞTUR" BUTONU
                if (inter.customId.startsWith('tsa_ses_olustur_')) {
                    const targetKategoriId = inter.customId.split('tsa_ses_olustur_')[1];
                    const roomLockKey = `${guild.id}:${member.id}`;
                    if (activeRoomCreations.has(roomLockKey)) {
                        return inter.editReply({ content: `${uyariEmoji} Odan zaten oluşturuluyor. Birkaç saniye bekle.` });
                    }
                    activeRoomCreations.add(roomLockKey);

                    try {
                    // Aktif oda kontrolü (Dinamik arama)
                    const ownerRecords = Storage.getAll();
                    const odaArat = guild.channels.cache.find(channel =>
                        channel.type === ChannelType.GuildVoice &&
                        ownerRecords[`tempVoiceOwner:${channel.id}`] === member.id
                    );
                    if (odaArat) {
                        return inter.editReply({ 
                            content: `${uyariEmoji} **Hata:** Kanka zaten aktif olarak açık bir odan bulunuyor! Kanalın: ${odaArat}` 
                        });
                    }

                    let yeniSesKanali = null;
                    try {
                        const parent = await guild.channels.fetch(targetKategoriId).catch(() => null);
                        if (!parent || parent.type !== ChannelType.GuildCategory) {
                            return inter.editReply({ content: `${uyariEmoji} Ses odası kategorisi bulunamadı. Paneli yeniden kur.` });
                        }
                        const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
                        if (!botMember) {
                            return inter.editReply({ content: `${uyariEmoji} Bot üye bilgisi alınamadı.` });
                        }

                        // Ses kanalını oluşturuyoruz
                        yeniSesKanali = await guild.channels.create({
                            name: `🔊 ${member.user.username} Odası`,
                            type: ChannelType.GuildVoice,
                            parent: targetKategoriId,
                                permissionOverwrites: [
                                {
                                    id: guild.id, // @everyone görebilir ve girebilir
                                    deny: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.Connect],
                                },
                                {
                                    id: botMember.id,
                                    allow: [
                                        PermissionsBitField.Flags.ViewChannel,
                                        PermissionsBitField.Flags.Connect,
                                        PermissionsBitField.Flags.SendMessages,
                                        PermissionsBitField.Flags.EmbedLinks,
                                        PermissionsBitField.Flags.AttachFiles,
                                        PermissionsBitField.Flags.ReadMessageHistory,
                                        PermissionsBitField.Flags.ManageChannels,
                                        PermissionsBitField.Flags.ManageRoles
                                    ]
                                },
                                {
                                    id: member.id, // Oda Sahibi (Full Yetki)
                                    allow: [
                                        PermissionsBitField.Flags.ViewChannel,
                                        PermissionsBitField.Flags.Connect,
                                        PermissionsBitField.Flags.SendMessages,
                                        PermissionsBitField.Flags.EmbedLinks,
                                        PermissionsBitField.Flags.AttachFiles,
                                        PermissionsBitField.Flags.ReadMessageHistory,
                                        PermissionsBitField.Flags.ManageChannels,
                                        PermissionsBitField.Flags.MuteMembers,
                                        PermissionsBitField.Flags.DeafenMembers,
                                        PermissionsBitField.Flags.MoveMembers
                                    ],
                                }
                            ]
                        });

                        Storage.set(`tempVoiceOwner:${yeniSesKanali.id}`, member.id);

                        // 🔔 ODA İÇİ KONTROL PANELİ (Ses kanalının yerleşik sohbet alanına gönderilecek)
                        const icPanelEmbed = new EmbedBuilder()
                            .setTitle(`${korumaEmoji} TMF | Oda Yönetim Paneli`)
                            .setDescription(
                                `Hoş geldin, **${member.user.username}**! Burası senin tamamen kişisel odandır.\n\n` +
                                `• İşin bittiğinde odayı aşağıdaki butona basarak anında kapatabilirsin.\n` +
                                `• **Güvenlik Koruması:** Bu butonu senden başka hiçbir üye tetikleyemez!`
                            )
                            .setColor('#e74c3c')
                            .setFooter({ text: 'TMF Oda Kontrol Sistemi', iconURL: member.user.displayAvatarURL() })
                            .setTimestamp();

                        // Odayı Kapatma Butonu (Oda sahibinin ID'sini customId içine kilitliyoruz!)
                        const icRow = new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId(`tsa_oda_sil_${member.id}`)
                                .setLabel('Odayı Sil')
                                .setEmoji(silEmoji)
                                .setStyle(ButtonStyle.Danger)
                        );

                        // Butonlu mesajı ses kanalının içine (Metin kısmına) gönderiyoruz
                        await yeniSesKanali.send({ 
                            content: `👋 ${member}, odanın yönetim paneli aktif!`, 
                            embeds: [icPanelEmbed], 
                            components: [icRow] 
                        });

                        // Ana paneldeki üyeye yanıt
                        await inter.editReply({ 
                            content: `${korumaEmoji} **Odan Başarıyla İnşa Edildi!**\n${linkEmoji} **Oda Bağlantısı:** ${yeniSesKanali}` 
                        });

                        // Üye sestedeyse otomatik odasına taşı
                        if (member.voice.channel) {
                            await member.voice.setChannel(yeniSesKanali).catch(() => {});
                        }

                    } catch (error) {
                        console.error(error);
                        if (yeniSesKanali) {
                            await yeniSesKanali.delete('TMF ses odası kurulumu tamamlanamadı').catch(deleteError => {
                                console.warn(`[SES-PANELI] Ses odası geri alınırken kanal silinemedi (${yeniSesKanali.id}): ${deleteError?.message || deleteError}`);
                            });
                            Storage.delete(`tempVoiceOwner:${yeniSesKanali.id}`);
                        }
                        await inter.editReply({ content: `${basarisizEmoji} Oda oluşturulurken teknik bir hata meydana geldi!` });
                    }
                    } finally {
                        activeRoomCreations.delete(roomLockKey);
                    }
                }

                // 🗑️ 2. BUTON: ODA İÇİNDEKİ "ODAYI SİL" BUTONU
                if (inter.customId.startsWith('tsa_oda_sil_')) {
                    const odaSahibiId = inter.customId.split('tsa_oda_sil_')[1];

                    // Eski veya taklit edilmiş bir buton, farklı bir kanalı silemesin.
                    const registeredOwnerId = inter.channelId ? Storage.get(`tempVoiceOwner:${inter.channelId}`) : null;
                    if (!inter.channel?.isVoiceBased?.() || registeredOwnerId !== odaSahibiId) {
                        return inter.editReply({ content: `${uyariEmoji} Bu buton geçerli bir TMF geçici odasına ait değil.` });
                    }

                    // Güvenlik Duvarı: Basan kişi odayı açan kişi mi?
                    if (inter.user.id !== odaSahibiId) {
                        return inter.editReply({ 
                            content: `${uyariEmoji} **Hata:** Kanka bu odayı sen açmadın! Sadece oda sahibi (**<@${odaSahibiId}>**) bu odayı imha edebilir.` 
                        });
                    }

                    // Eğer sahibi bastıysa kanalı saniyeler içinde yok et
                    await inter.editReply({ content: `${silEmoji} Kanal imha ediliyor...` });
                    
                    setTimeout(async () => {
                        try {
                            await inter.channel.delete();
                            console.log(`${silEmoji} [TMF Ses Log] Oda sahibi tarafından kanal silindi: ${inter.channel.name}`);
                        } catch (err) {
                            // Kanal zaten silindiyse hata basmasın
                        }
                    }, 1000);
                }
            });

            // Keep the owner registry clean even if a channel is deleted manually.
            client.on('channelDelete', (channel) => {
                const ownerId = Storage.get(`tempVoiceOwner:${channel.id}`);
                if (ownerId) Storage.delete(`tempVoiceOwner:${channel.id}`);
            });

            // 🧹 3. EVENT: ODADAN HERKES ÇIKINCA OTOMATİK SİLME (Yedek Güvenlik Motoru)
            client.on('voiceStateUpdate', async (oldState, newState) => {
                const eskiKanal = oldState.channel;
                if (!eskiKanal?.isVoiceBased?.()) return;

                const ownerId = Storage.get(`tempVoiceOwner:${eskiKanal.id}`);
                if (!ownerId) return;

                const kalanInsanSayisi = eskiKanal.members.filter(m => !m.user.bot).size;
                if (kalanInsanSayisi === 0) {
                    setTimeout(async () => {
                        try {
                            const teyitKanali = await oldState.guild.channels.fetch(eskiKanal.id).catch(() => null);
                            const kayitliSahip = Storage.get(`tempVoiceOwner:${eskiKanal.id}`);
                            if (teyitKanali?.isVoiceBased?.() &&
                                kayitliSahip === ownerId &&
                                teyitKanali.members.filter(m => !m.user.bot).size === 0) {
                                await teyitKanali.delete('TMF temporary voice channel is empty');
                            }
                        } catch (error) {
                            console.error('TMF geçici ses odası temizleme hatası:', error.message);
                        }
                    }, 1500);
                }
            });

            sesSistemiKilitlendi = true;
            console.log(`${ayarlarEmoji} [TMF Ses Entegrasyonu] İçten butonlu ve sahiplik korumalı ses modülü başarıyla kilitlendi!`);

}

module.exports = {
    register: registerSesPanelEvents,
    requiredPerms: [PermissionsBitField.Flags.Administrator],

    data: new SlashCommandBuilder()
        .setName('ses-paneli-kur')
        .setDescription('🔊 TMF Gelişmiş İçten Butonlu Özel Ses Kanalı panelini kurar.')
        .setDefaultMemberPermissions(PermissionsBitField.Flags.Administrator)
        .addChannelOption(option =>
            option.setName('kategori')
                .setDescription('Özel odaların açılacağı ana kategoriyi seçin')
                .setRequired(true)
                .addChannelTypes(ChannelType.GuildCategory)
        ),

    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const kategori = interaction.options.getChannel('kategori');
        const client = interaction.client;
        const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe().catch(() => null);
        if (!botMember) {
            return interaction.editReply({ content: '❌ Botun sunucu üye bilgisi alınamadı.' });
        }
        const botPermissions = kategori.permissionsFor(botMember);
        if (!botPermissions?.has(PermissionsBitField.Flags.ManageChannels) ||
            !botPermissions.has(PermissionsBitField.Flags.ManageRoles) ||
            !botPermissions.has(PermissionsBitField.Flags.ViewChannel)) {
            return interaction.editReply({
                content: '⛔ Botun seçilen kategoride Kanal Yönet, Rolleri Yönet ve Kanalı Görüntüle izinleri olmalı.'
            });
        }
        registerSesPanelEvents(client);
        
        // Emojilerin kanka
        const korumaEmoji = '<:koruma1:1505143174190989352>';
        const ayarlarEmoji = '<a:acs_ayarlar:1505165015127162994>';
        const kategoriEmoji = '<:appEmoji_kategori:1505159567879966811>';
        const onlineEmoji = '<a:online:1505145208046878730>';
        const sesEmoji = '<:Ses:1505167107338535003>';
        const tikEmoji = '<a:tik:1505164671081123840>';
        const uyariEmoji = '<a:uyari:1505166167189487757>';
        const linkEmoji = '<:Discord_Link:1505166617426923661>';
        const basarisizEmoji = '<a:baarsz:1505146967817326675>';
        const silEmoji = '<:sil:1505147967907037275>';

        // --- 🤖 HER ŞEYİ KENDİ İÇİNDE YÖNETEN GELİŞMİŞ BACKEND ---
        // Olay dinleyicileri bot açılışında register() ile yüklenir.

        // --- 📝 ANA GÖRSEL PANEL KISMI (EMBED) ---
        const panelEmbed = new EmbedBuilder()
            .setTitle(`${korumaEmoji} TMF | Özel Oda Yönetim Sistemi`)
            .setDescription(
                `Aşağıdaki butona tıklayarak tamamen size ait, ayarlarını bizzat yöneteceğiniz **Geçici Ses Kanalı** oluşturabilirsiniz!\n\n` +
                `${ayarlarEmoji} **Gelişmiş Sistem Özellikleri:**\n` +
                `• Butona bastığınızda odanız saniyeler içinde otomatik olarak inşa edilir.\n` +
                `• Odanın içindeki metin kanalına **Sadece Sizin** kontrol edebileceğiniz bir imha paneli gönderilir.\n` +
                `• Başka hiçbir üye odanızı izinsiz butonla kapatamaz.\n` +
                `• Odada kimse kalmadığında sistem otomatik temizlik moduna geçer.`
            )
            .addFields(
                { name: `${kategoriEmoji} Odaların İnşa Edileceği Bölge`, value: `${kategoriEmoji} **${kategori.name}**`, inline: true },
                { name: `${korumaEmoji} Güvenlik Altyapısı`, value: `${onlineEmoji} Aktif (TMF Koruma v3)`, inline: true }
            )
            .setColor('#2ecc71')
            .setThumbnail(interaction.guild.iconURL({ dynamic: true, size: 512 }) || null)
            .setFooter({ text: 'Turkish Armed Forces | Sahiplik Korumalı Oda Modülü', iconURL: interaction.user.displayAvatarURL({ dynamic: true }) })
            .setTimestamp();

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`tsa_ses_olustur_${kategori.id}`)
                .setLabel('Özel Oda Oluştur')
                .setEmoji(sesEmoji)
                .setStyle(ButtonStyle.Success)
        );

        await interaction.editReply({ content: `${tikEmoji} **Başarılı:** Sahiplik korumalı ve oda içi butonlu sistem aktif edilip panel gönderildi!` });
        await interaction.channel.send({ embeds: [panelEmbed], components: [row] });
    }
};