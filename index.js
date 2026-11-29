const {
    Client,
    GatewayIntentBits,
    Collection,
    PermissionFlagsBits,
    REST,
    Routes,
    MessageFlags
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { sendOwnerStartupNotice } = require('./utils/owner-notice');
const { isHandledElsewhere } = require('./utils/interaction-registry');
const { buildHealthPayload, buildReadyPayload, isHealthAuthorized } = require('./utils/health');
const { loadApplicationEmojis, replaceLegacyEmojis, emojiData, FALLBACKS, emoji } = require('./utils/emojis');

require('dotenv').config();

if (!process.env.TOKEN) {
    console.error('❌ TOKEN ortam değişkeni bulunamadı. Bot başlatılmadı.');
    process.exit(1);
}

const app = express();
app.disable('x-powered-by');
const PORT = Number(process.env.PORT) || 3000;

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildModeration,
        GatewayIntentBits.GuildWebhooks,
        GatewayIntentBits.DirectMessages
    ]
});

client.commands = new Collection();
const slashCommands = [];
let isShuttingDown = false;
let commandRegistrationPromise = null;
let commandsRegistered = false;

function loadCommands() {
    const commandsPath = path.join(__dirname, 'commands');
    if (!fs.existsSync(commandsPath)) {
        throw new Error(`Komut klasörü bulunamadı: ${commandsPath}`);
    }

    for (const file of fs.readdirSync(commandsPath).filter(name => name.endsWith('.js')).sort()) {
        try {
            const command = require(path.join(commandsPath, file));
            if (!command.data || typeof command.execute !== 'function') {
                console.error(`❌ Komut yüklenmedi: ${file} (data/execute eksik)`);
                continue;
            }

            const data = command.data.toJSON();
            if (!data.name || client.commands.has(data.name)) {
                console.error(`❌ Yinelenen/geçersiz komut adı: ${data.name || file}`);
                continue;
            }

            client.commands.set(data.name, command);
            slashCommands.push(data);
            console.log(`✅ Komut yüklendi: /${data.name}`);
        } catch (error) {
            console.error(`❌ Komut yüklenemedi (${file}):`, error);
        }
    }

    console.log(`📋 Toplam ${slashCommands.length} komut yüklendi.`);
}

function loadEvents() {
    // Aynı Discord olaylarını iki kez çalıştıran eski modüller bilerek yüklenmez.
    // Anti-Raid modülünün içeriği ve davranışı bu düzenlemede değiştirilmemiştir.
    // antinuke.js bilinçli olarak korumasistemleri.js'ten SONRA yüklenir: hızlı
    // patlatmalarda (5 işlem/1 sn) Anti-Raid guard'ı önce tetiklenir ve Anti-Nuke
    // modülü müdahaleyi guard'a devredebilsin.
    const eventModules = [
        'antibot.js',
        'gelismislog.js',
        'giriscikis.js',
        'korumasistemleri.js',
        'antinuke.js'
    ];
    const eventsPath = path.join(__dirname, 'events');

    for (const file of eventModules) {
        try {
            const register = require(path.join(eventsPath, file));
            if (typeof register !== 'function') {
                console.error(`❌ Olay modülü geçersiz: ${file}`);
                continue;
            }
            register(client);
            console.log(`✅ Olay modülü yüklendi: ${file}`);
        } catch (error) {
            console.error(`❌ Olay modülü yüklenemedi (${file}):`, error);
        }
    }
}

loadCommands();

const sesPanelCommand = client.commands.get('ses-paneli-kur');
if (typeof sesPanelCommand?.register === 'function') {
    try {
        sesPanelCommand.register(client);
        console.log('✅ TMF geçici ses odası olayları hazır.');
    } catch (error) {
        console.error('❌ Ses odası olayları başlatılamadı:', error);
    }
}

let Storage;
try {
    Storage = require('./services/storage');
    client.storage = Storage;

    if (process.env.RENDER === 'true' && !process.env.DATA_DIR) {
        console.warn(
            '⚠️ [STORAGE] DATA_DIR ayarlı değil. Render dosya sistemi kalıcı olmayabilir; ' +
            'ayarlar ve Anti-Raid yedekleri yeniden başlatma/deploy sonrası kaybolabilir.'
        );
    }

    require('./services/datastore-events')(client);
} catch (error) {
    console.error('❌ Veri sistemi başlatılamadı:', error);
    process.exit(1);
}

loadEvents();

// Botun bulunduğu yeni/bildirimi yapılmamış sunucular için sahibine katılım daveti gönder.
const { registerGuildInviteNotifications } = require('./services/guild-invite-notice');
registerGuildInviteNotifications(client, Storage);

app.get('/', (_req, res) => {
    res.status(200).send('TMF Moderasyon Sistemi Aktif! ✅');
});

// Liveness: HTTP process ayakta mı? Render sağlık kontrolü bu endpoint'i kullanır.
// Ayrıntılar (bot adı, sunucu/bellek bilgisi) yalnızca HEALTH_TOKEN + X-Health-Token ile gelir.
function healthSnapshot(req) {
    return {
        ready: client.isReady(),
        botTag: client.isReady() ? client.user.tag : null,
        commandCount: slashCommands.length,
        commandsRegistered,
        guildCount: client.guilds.cache.size,
        shardCount: client.ws.shards.size,
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        uptimeSeconds: Math.floor(process.uptime()),
        detailed: isHealthAuthorized(req.get('x-health-token'), process.env.HEALTH_TOKEN)
    };
}

app.get('/health', (req, res) => {
    res.status(200).json(buildHealthPayload(healthSnapshot(req)));
});

// Readiness: Discord bağlantısı hazır değilse 503 döndürür.
app.get('/ready', (req, res) => {
    const snapshot = healthSnapshot(req);
    res.status(snapshot.ready ? 200 : 503).json(buildReadyPayload(snapshot));
});

const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`📡 TMF sağlık sunucusu ${PORT} portunda çalışıyor.`);
});

async function registerSlashCommands() {
    if (commandRegistrationPromise) return commandRegistrationPromise;

    commandRegistrationPromise = (async () => {
        if (!client.application?.id) {
            throw new Error('Discord Application ID hazır değil.');
        }
        if (slashCommands.length === 0) {
            throw new Error('Kaydedilecek slash komutu bulunamadı.');
        }

        const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
        console.log(`🔄 ${slashCommands.length} slash komutu Discord'a kaydediliyor...`);

        const registered = await rest.put(
            Routes.applicationCommands(client.application.id),
            { body: slashCommands }
        );

        commandsRegistered = true;
        console.log(`✅ ${registered.length} slash komut Discord'a kaydedildi.`);
        return registered;
    })();

    try {
        return await commandRegistrationPromise;
    } catch (error) {
        commandsRegistered = false;
        commandRegistrationPromise = null;
        throw error;
    }
}

client.once('clientReady', async () => {
    console.log(`✅ Bot Discord'a giriş yaptı: ${client.user.tag}`);

    // Sahip bildirimi komut kaydını bekletmez; başarısızlık botu durdurmaz.
    void sendOwnerStartupNotice(client, Storage, slashCommands.length)
        .catch(error => console.error('[OWNER-DM] Beklenmeyen bildirim hatası:', error));

    void loadApplicationEmojis(client).catch(error => {
        console.warn('[EMOJIS] Application Emoji yüklenemedi; Unicode yedekleri kullanılacak:', error?.message || error);
    });

    // Süresi dolmuş küresel yasaklama onaylarını açılışta temizle.
    try {
        const { cleanupExpiredRequests } = require('./commands/tamyasakla');
        cleanupExpiredRequests();
    } catch (error) {
        console.warn('[TAMYASAKLA] Eski talepler temizlenemedi:', error?.message || error);
    }

    try {
        await registerSlashCommands();
    } catch (error) {
        console.error('❌ Slash komut kayıt hatası:', error);
    }
});

async function sendInteractionError(interaction, content) {
    if (!interaction.isRepliable()) return;

    try {
        if (interaction.deferred) {
            await interaction.editReply({ content });
        } else if (interaction.replied) {
            await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
        } else {
            await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        }
    } catch (error) {
        console.error('❌ Etkileşim hata mesajı gönderilemedi:', error);
    }
}


function normalizeEmojiPayload(value, key = '') {
    if (typeof value === 'string') return replaceLegacyEmojis(value);
    if (Array.isArray(value)) return value.map(item => normalizeEmojiPayload(item));
    if (!value || typeof value !== 'object') return value;

    if (key === 'emoji' && typeof value.name === 'string') {
        const custom = emojiData(value.name);
        if (custom) return custom;
        return { name: FALLBACKS[value.name] || '🔹' };
    }

    if (typeof value.toJSON === 'function') {
        try {
            return normalizeEmojiPayload(value.toJSON());
        } catch {
            // Bilinmeyen builder nesnelerinde normal nesne işlemine devam et.
        }
    }

    const normalized = {};
    for (const [childKey, childValue] of Object.entries(value)) {
        normalized[childKey] = normalizeEmojiPayload(childValue, childKey);
    }
    return normalized;
}

function patchEmojiOutput(interaction) {
    for (const method of ['reply', 'editReply', 'followUp', 'update']) {
        if (typeof interaction[method] !== 'function') continue;
        const original = interaction[method].bind(interaction);
        interaction[method] = (...args) => original(...args.map(arg => normalizeEmojiPayload(arg)));
    }

    if (interaction.channel && typeof interaction.channel.send === 'function') {
        const channel = interaction.channel;
        if (!channel.__tmfEmojiPatched) {
            const originalSend = channel.send.bind(channel);
            channel.send = (...args) => originalSend(...args.map(arg => normalizeEmojiPayload(arg)));
            Object.defineProperty(channel, '__tmfEmojiPatched', { value: true });
        }
    }
}

client.on('interactionCreate', async interaction => {
    patchEmojiOutput(interaction);
    try {
        if (interaction.isChatInputCommand()) {
            const command = client.commands.get(interaction.commandName);

            if (!command) {
                return sendInteractionError(interaction, `${emoji('baarsz')} Bu komut botun mevcut sürümünde bulunamadı. Biraz sonra tekrar dene.`);
            }

            if (!interaction.inGuild()) {
                return sendInteractionError(interaction, `${emoji('uyari')} Bu komut yalnızca bir Discord sunucusunda kullanılabilir.`);
            }

            if (Array.isArray(command.requiredPerms) && command.requiredPerms.length > 0) {
                const permissions = interaction.memberPermissions;
                const isAdmin = permissions?.has(PermissionFlagsBits.Administrator) === true;
                const hasAllRequiredPermissions = command.requiredPerms.every(permission => permissions?.has(permission));

                if (!isAdmin && !hasAllRequiredPermissions) {
                    return sendInteractionError(interaction, `${emoji('uyari')} Bu komutu kullanmak için gerekli sunucu yetkilerine sahip değilsin.`);
                }
            }

            const startedAt = Date.now();
            console.log(`📥 Komut alındı: /${interaction.commandName} | ${interaction.user.tag} | ${interaction.id}`);

            try {
                await command.execute(interaction);
            } catch (error) {
                console.error(`❌ Komut hatası: /${interaction.commandName} | ${interaction.id}`, error);
                await sendInteractionError(interaction, `${emoji('baarsz')} Komut çalıştırılırken hata oluştu. Hata kaydedildi; daha sonra tekrar dene.`);
                return;
            }

            const acknowledged = interaction.replied || interaction.deferred;
            console.log(
                `${acknowledged ? '✅' : '⚠️'} Komut tamamlandı: /${interaction.commandName} | ` +
                `${Date.now() - startedAt}ms | ${interaction.replied ? 'replied' : interaction.deferred ? 'deferred' : 'yanıtsız'}`
            );

            if (!acknowledged) {
                await sendInteractionError(interaction, `${emoji('uyari')} Komut yanıt üretmedi. Lütfen tekrar dene.`);
            }
            return;
        }

        if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
            // Kendi dinleyicisi/collector'ı olan paneller (antibot, ses paneli, banlist,
            // grup_listele) etkileşimi kendisi ACK eder; burada ikinci kez yanıtlanmaz.
            if (isHandledElsewhere(interaction)) return;

            // Her komutun handler'ı yalıtılmış çalışır. Bir modüldeki hata,
            // diğer modüllerin etkileşim yöneticisini veya botun tamamını düşürmez.
            for (const [commandName, command] of client.commands) {
                if (typeof command.interactionHandler !== 'function') continue;
                if (interaction.replied || interaction.deferred) break;

                try {
                    await command.interactionHandler(interaction);
                } catch (handlerError) {
                    console.error(
                        `❌ Etkileşim modülü hatası: /${commandName} | ${interaction.customId || interaction.id}`,
                        handlerError
                    );
                    if (!interaction.replied && !interaction.deferred) {
                        await sendInteractionError(
                            interaction,
                            `${emoji('baarsz')} Bu panel işlemi tamamlanamadı. Hata kaydedildi; paneli yeniden açmayı dene.`
                        );
                    }
                    break;
                }
            }

            // Buton/select collector'ları kendi etkileşimlerini ayrıca dinler.
            // Burada tanınmayan her bileşeni otomatik ACK etmek collector'larla
            // yarışıp sayfalama ve panel butonlarını bozabilir. Bu yüzden
            // eşleşmeyen bileşenleri sessizce bırakıyoruz; ilgili collector
            // veya komut kendi süresini ve yanıtını yönetir.
        }
    } catch (error) {
        console.error('❌ Etkileşim işleyici hatası:', error);
        await sendInteractionError(interaction, `${emoji('baarsz')} İşlem sırasında beklenmeyen bir hata oluştu. Lütfen daha sonra tekrar dene.`);
    }
});

client.on('shardResume', (shardId, replayedEvents) => {
    console.log(`✅ Discord shard yeniden bağlandı: ${shardId} | tekrar oynatılan olay: ${replayedEvents}`);
});
client.on('rateLimit', rateLimitData => {
    console.warn(
        `⚠️ Discord API rate limit: ${rateLimitData.route || 'bilinmeyen rota'} | ` +
        `süre: ${rateLimitData.timeToReset || 0}ms | global: ${Boolean(rateLimitData.global)}`
    );
});
client.on('shardReconnecting', shardId => {
    console.warn('🔄 Discord shard yeniden bağlanıyor:', shardId);
});
client.on('shardDisconnect', (event, shardId) => {
    console.warn('⚠️ Discord shard bağlantısı kesildi:', shardId, event?.code || '');
});
client.on('shardError', (error, shardId) => {
    console.error('❌ Discord shard hatası:', shardId, error);
});
client.on('warn', warning => console.warn('⚠️ Discord uyarısı:', warning));
client.on('error', error => console.error('❌ Discord istemci hatası:', error));
process.on('unhandledRejection', error => console.error('❌ Yakalanmamış Promise hatası:', error));

process.on('uncaughtException', error => {
    console.error('❌ Yakalanmamış işlem hatası; süreç güvenli biçimde kapatılıyor:', error);
    shutdown('uncaughtException', 1);
});

function shutdown(signal, exitCode = 0) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`🛑 ${signal} alındı. TMF güvenli şekilde kapatılıyor...`);

    try {
        const flushed = Storage?.flushQueuedLogs?.() || 0;
        if (flushed) console.log(`💾 ${flushed} bekleyen veri kaydı diske yazıldı.`);
    } catch (error) {
        console.error('❌ Bekleyen veriler kaydedilemedi:', error);
    }

    const forceExit = setTimeout(() => {
        console.error('⚠️ Kapatma zaman aşımı. Süreç sonlandırılıyor.');
        client.destroy();
        process.exit(exitCode || 1);
    }, 10000);
    forceExit.unref();

    server.close(() => {
        client.destroy();
        clearTimeout(forceExit);
        process.exit(exitCode);
    });
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

client.login(process.env.TOKEN).catch(error => {
    console.error('❌ Discord bot girişi başarısız:', error);
    process.exit(1);
});

console.log('🚀 TMF başlatılıyor...');
