'use strict';

// TMF Anti-Nuke: "el ile patlatma" (nuke) saldırılarının Anti-Raid guard'ının
// 1 saniye / 5 işlem hızlı eşiğini aşan biçimlerini yakalar:
//   1. Yavaş patlatma: 60 saniyelik kayan pencerede yıkıcı işlem sayacı.
//   2. Dağıtılmış patlatma: birden fazla hesabın eşik altında topladığı toplam yük.
//   3. Yetki yükseltme: admin rolü ataması veya role Admin izni eklenmesi.
//
// KORUNAN DOSYA NOTU: Bu modül events/korumasistemleri.js ve services/sunucuYedek.js
// dosyalarını DEĞİŞTİRMEZ. Yalnızca services/sunucuYedek.js'in dışa açık API'sini
// (yedekAl / yedektenGeriYukle) tüketir; hızlı patlatmalar (5 işlem/1 sn ve guard
// aktifken) bilinçli olarak mevcut Anti-Raid guard'ına bırakılır.

const { EmbedBuilder, AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { ayarGetir, ayarKaydet } = require('../utils/db');
const { yedekAl, yedektenGeriYukle } = require('../services/sunucuYedek');

const PENCERE_MS = 60 * 1000;
const VARSAYILAN_ESIK = 10;
const ESIK_ALT_SINIRI = 5;
const ESIK_UST_SINIRI = 50;
const HIZLI_PENCERE_MS = 1000;
const HIZLI_ESIK = 5; // korumasistemleri.js ile aynı hızlı patlatma profili
const DAGITILMIS_CARPARI = 2;
const MUDAHALE_SOGUMA_MS = 5 * 60 * 1000;
const YETKI_SOGUMA_MS = 60 * 1000;
const GIRIS_TTL_MS = 2 * 60 * 1000;
const YEDEK_MAX_YAS_MS = 2 * 60 * 60 * 1000; // sunucuYedek güvenli temizlik penceresiyle aynı
const GUVENLI_LISTE_LIMITI = 25;
const ID_KALIP = /^\d{17,20}$/;
const ADMIN_BIT = BigInt(PermissionFlagsBits.Administrator);

const ANAHTARLAR = {
    acik: 'antinukeAcik',
    kapali: 'antinukeKapali',
    esik: 'antinukeEsik',
    guvenliListe: 'antinukeGuvenliListe'
};

const YIKICI_EYLEMLER = new Map([
    [AuditLogEvent.ChannelDelete, 'Kanal silme'],
    [AuditLogEvent.RoleDelete, 'Rol silme'],
    [AuditLogEvent.MemberBanAdd, 'Üye banlama'],
    [AuditLogEvent.MemberKick, 'Üye atma'],
    [AuditLogEvent.MemberPrune, 'Toplu üye temizleme'],
    [AuditLogEvent.WebhookCreate, 'Webhook oluşturma'],
    [AuditLogEvent.MessageBulkDelete, 'Toplu mesaj silme'],
    [AuditLogEvent.EmojiDelete, 'Emoji silme'],
    [AuditLogEvent.StickerDelete, 'Çıkartma silme'],
    [AuditLogEvent.GuildUpdate, 'Sunucu ayarı değiştirme']
]);

// ---------- Ayar yardımcıları (koruma komutuyla paylaşılır) ----------
// Not: Bu yardımcılar client'a bağlı olmadığı için modül seviyesindedir;
// komutlar (loadCommands) olay modüllerinden (loadEvents) önce require edilse bile
// dışa açılmış olmaları gerekir.

function antinukeAktifMi(guildId) {
    if (ayarGetir(guildId, ANAHTARLAR.kapali, false) === true) return false;
    if (ayarGetir(guildId, ANAHTARLAR.acik, false) === true) return true;
    // Anahtar hiç ayarlanmadıysa Anti-Raid guard durumu devralınır.
    return ayarGetir(guildId, 'guardAktif', false) === true;
}

function antinukeAyarla(guildId, aktif) {
    ayarKaydet(guildId, ANAHTARLAR.acik, aktif === true);
    ayarKaydet(guildId, ANAHTARLAR.kapali, aktif !== true);
}

function esikGetir(guildId) {
    const ham = Number(ayarGetir(guildId, ANAHTARLAR.esik, VARSAYILAN_ESIK));
    if (!Number.isFinite(ham)) return VARSAYILAN_ESIK;
    return Math.max(ESIK_ALT_SINIRI, Math.min(ESIK_UST_SINIRI, Math.round(ham)));
}

function esikAyarla(guildId, deger) {
    const ham = Number(deger);
    if (!Number.isFinite(ham)) return esikGetir(guildId);
    const sinirli = Math.max(ESIK_ALT_SINIRI, Math.min(ESIK_UST_SINIRI, Math.round(ham)));
    ayarKaydet(guildId, ANAHTARLAR.esik, sinirli);
    return sinirli;
}

function guvenliListeGetir(guildId) {
    const ham = ayarGetir(guildId, ANAHTARLAR.guvenliListe, []);
    if (!Array.isArray(ham)) return [];
    return ham.filter(id => typeof id === 'string' && ID_KALIP.test(id));
}

function guvenliListeyeEkle(guildId, kullaniciId) {
    if (typeof kullaniciId !== 'string' || !ID_KALIP.test(kullaniciId)) {
        return { basarili: false, sebep: 'Geçersiz kullanıcı.' };
    }
    const liste = guvenliListeGetir(guildId);
    if (liste.includes(kullaniciId)) {
        return { basarili: false, sebep: 'Bu kullanıcı zaten güvenli listesinde.', liste };
    }
    if (liste.length >= GUVENLI_LISTE_LIMITI) {
        return { basarili: false, sebep: 'Güvenli listesi dolu (en fazla ' + GUVENLI_LISTE_LIMITI + ' kullanıcı).', liste };
    }
    liste.push(kullaniciId);
    ayarKaydet(guildId, ANAHTARLAR.guvenliListe, liste);
    return { basarili: true, liste };
}

function guvenliListedenCikar(guildId, kullaniciId) {
    const liste = guvenliListeGetir(guildId);
    if (!liste.includes(kullaniciId)) {
        return { basarili: false, sebep: 'Bu kullanıcı güvenli listesinde değil.', liste };
    }
    const yeni = liste.filter(id => id !== kullaniciId);
    ayarKaydet(guildId, ANAHTARLAR.guvenliListe, yeni);
    return { basarili: true, liste: yeni };
}

module.exports = function kayitEt(client) {
    const islemPenceresi = new Map(); // "guildId:executorId" -> zaman damgaları
    const sunucuPenceresi = new Map(); // guildId -> [{ ts, executorId, agirlik }]
    const tuketilenGirisler = new Map(); // audit entry id -> zaman damgası
    const mudahaleSogumasi = new Map(); // guildId -> until
    const yetkiSogumasi = new Map(); // "guildId:executorId" -> until

    // ---------- Pencere hesapları ----------

    function maksPencereAdedi(zamanlar, aralik) {
        let enIyi = 0;
        let bas = 0;
        for (let son = 0; son < zamanlar.length; son++) {
            while (zamanlar[son] - zamanlar[bas] >= aralik) bas++;
            if (son - bas + 1 > enIyi) enIyi = son - bas + 1;
        }
        return enIyi;
    }

    function kaydet(guildId, executorId, agirlik) {
        const simdi = Date.now();
        const anahtar = guildId + ':' + executorId;
        const zamanlar = (islemPenceresi.get(anahtar) || []).filter(ts => simdi - ts < PENCERE_MS);
        for (let i = 0; i < agirlik; i++) zamanlar.push(simdi);
        islemPenceresi.set(anahtar, zamanlar);

        const girisler = (sunucuPenceresi.get(guildId) || []).filter(g => simdi - g.ts < PENCERE_MS);
        for (let i = 0; i < agirlik; i++) girisler.push({ ts: simdi, executorId, agirlik: 1 });
        if (girisler.length > 500) girisler.splice(0, girisler.length - 500);
        sunucuPenceresi.set(guildId, girisler);
    }

    function pencereOzeti(guildId, executorId) {
        const simdi = Date.now();
        const zamanlar = (islemPenceresi.get(guildId + ':' + executorId) || [])
            .filter(ts => simdi - ts < PENCERE_MS)
            .sort((a, b) => a - b);
        return {
            adet: zamanlar.length,
            hizliPatlama: maksPencereAdedi(zamanlar, HIZLI_PENCERE_MS) >= HIZLI_ESIK
        };
    }

    function dagitilmisOzeti(guildId) {
        const simdi = Date.now();
        const girisler = (sunucuPenceresi.get(guildId) || []).filter(g => simdi - g.ts < PENCERE_MS);
        const sayaclar = new Map();
        for (const g of girisler) sayaclar.set(g.executorId, (sayaclar.get(g.executorId) || 0) + g.agirlik);
        return {
            toplam: girisler.length,
            hizliPatlama: maksPencereAdedi(girisler.map(g => g.ts).sort((a, b) => a - b), HIZLI_PENCERE_MS) >= HIZLI_ESIK,
            katilimcilar: [...sayaclar.entries()]
                .filter(([, adet]) => adet >= 2)
                .map(([id]) => id)
        };
    }

    function sunucuSayaclariniTemizle(guildId) {
        for (const anahtar of islemPenceresi.keys()) {
            if (anahtar.startsWith(guildId + ':')) islemPenceresi.delete(anahtar);
        }
        sunucuPenceresi.delete(guildId);
    }

    const temizlikAraligi = setInterval(() => {
        const simdi = Date.now();
        for (const [anahtar, zamanlar] of islemPenceresi.entries()) {
            const aktif = zamanlar.filter(ts => simdi - ts < PENCERE_MS);
            if (aktif.length) islemPenceresi.set(anahtar, aktif);
            else islemPenceresi.delete(anahtar);
        }
        for (const [guildId, girisler] of sunucuPenceresi.entries()) {
            const aktif = girisler.filter(g => simdi - g.ts < PENCERE_MS);
            if (aktif.length) sunucuPenceresi.set(guildId, aktif);
            else sunucuPenceresi.delete(guildId);
        }
        for (const [guildId, until] of mudahaleSogumasi.entries()) {
            if (until <= simdi) mudahaleSogumasi.delete(guildId);
        }
        for (const [anahtar, until] of yetkiSogumasi.entries()) {
            if (until <= simdi) yetkiSogumasi.delete(anahtar);
        }
        for (const [girisId, ts] of tuketilenGirisler.entries()) {
            if (simdi - ts > GIRIS_TTL_MS) tuketilenGirisler.delete(girisId);
        }
    }, 15000);
    temizlikAraligi.unref?.();

    function _resetForTests() {
        islemPenceresi.clear();
        sunucuPenceresi.clear();
        tuketilenGirisler.clear();
        mudahaleSogumasi.clear();
        yetkiSogumasi.clear();
    }

    // ---------- Yetki yükseltme tespiti ----------

    function adminIzniVarMi(deger) {
        try {
            const bitler = typeof deger === 'bigint' ? deger : BigInt(deger);
            return (bitler & ADMIN_BIT) === ADMIN_BIT;
        } catch {
            return false;
        }
    }

    function yetkiYukseltmeTespitEt(guild, entry) {
        if (entry.action === AuditLogEvent.MemberRoleUpdate) {
            const atananlar = (entry.changes || [])
                .filter(deg => deg?.key === '$add' && Array.isArray(deg.new))
                .flatMap(deg => deg.new)
                .map(rol => guild.roles.cache.get(rol?.id))
                .filter(rol => rol && !rol.managed && rol.permissions.has(PermissionFlagsBits.Administrator));
            if (atananlar.length) {
                return { tip: 'rol-atama', roller: atananlar, aciklama: atananlar.map(rol => rol.name).join(', ') };
            }
            return null;
        }

        if (entry.action === AuditLogEvent.RoleUpdate) {
            const degisiklik = (entry.changes || []).find(deg =>
                deg?.key === 'permissions' && (adminIzniVarMi(deg.new) || adminIzniVarMi(deg.old))
            );
            if (degisiklik && adminIzniVarMi(degisiklik.new)) {
                return {
                    tip: 'rol-izin',
                    rolId: entry.targetId,
                    eskiIzin: degisiklik.old,
                    aciklama: '"' + (guild.roles.cache.get(entry.targetId)?.name || 'bilinmeyen rol') + '" rolüne Administrator izni eklendi'
                };
            }
        }
        return null;
    }

    // ---------- Ortak müdahale yardımcıları ----------

    function muafMi(guild, executorId) {
        return !executorId ||
            executorId === client.user.id ||
            executorId === guild.ownerId ||
            guvenliListeGetir(guild.id).includes(executorId);
    }

    async function botUyesiGetir(guild) {
        return guild.members.me || (guild.members.fetchMe ? await guild.members.fetchMe().catch(() => null) : null);
    }

    async function saldirganiUzaklastir(guild, hedefId) {
        if (hedefId === guild.ownerId || hedefId === client.user.id) {
            return 'Sunucu sahibi veya bot olduğu için uzaklaştırılmadı.';
        }

        const botMember = await botUyesiGetir(guild);
        if (!botMember) return 'Bot üyelik bilgisi alınamadığı için uzaklaştırılamadı.';

        const hedefUye = await guild.members.fetch(hedefId).catch(() => null);
        if (hedefUye && botMember.roles.highest.comparePositionTo(hedefUye.roles.highest) <= 0) {
            return 'Hedefin rolü botun rolüne eşit/yüksek; Discord hiyerarşisi nedeniyle uzaklaştırılamadı.';
        }

        if (botMember.permissions.has(PermissionFlagsBits.BanMembers)) {
            try {
                await guild.members.ban(hedefId, { reason: 'TMF Anti-Nuke: yıkıcı toplu sunucu işlemi' });
                return 'Yasaklandı.';
            } catch (error) {
                console.error('[ANTI-NUKE] Ban başarısız (' + hedefId + '):', error.message);
            }
        }

        if (hedefUye?.kickable && botMember.permissions.has(PermissionFlagsBits.KickMembers)) {
            try {
                await hedefUye.kick('TMF Anti-Nuke: şüpheli toplu sunucu işlemi');
                return 'Ban başarısız olduğu için sunucudan atıldı (kick).';
            } catch (error) {
                console.error('[ANTI-NUKE] Kick başarısız (' + hedefId + '):', error.message);
                return 'Ban/kick başarısız: ' + error.message;
            }
        }

        return 'Botta yeterli Ban/Kick izni yok; uzaklaştırılamadı.';
    }

    async function korumaBildirimi(guild, baslik, renk, satirlar) {
        const embed = new EmbedBuilder()
            .setTitle(baslik)
            .setDescription(satirlar.join('\n'))
            .setColor(renk)
            .setTimestamp();

        const logId = ayarGetir(guild.id, 'logKanal', null);
        const botMember = await botUyesiGetir(guild);

        if (logId) {
            const log = await client.channels.fetch(logId).catch(() => null);
            if (log?.isTextBased?.() && botMember && log.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)) {
                await log.send({ embeds: [embed], allowedMentions: { parse: [] } })
                    .catch(error => console.error('[ANTI-NUKE] Log gönderilemedi:', error.message));
            }
        }

        const sunucuSahibi = await guild.fetchOwner().catch(() => null);
        if (sunucuSahibi) {
            await sunucuSahibi.send({ embeds: [embed] }).catch(error => {
                console.warn('[ANTI-NUKE] Sunucu sahibine DM gönderilemedi:', error.message);
            });
        }

        const botSahibiId = (process.env.BOT_OWNER_ID || '').trim();
        if (ID_KALIP.test(botSahibiId) && botSahibiId !== sunucuSahibi?.id && botSahibiId !== client.user.id) {
            const botSahibi = await client.users.fetch(botSahibiId).catch(() => null);
            if (botSahibi) {
                await botSahibi.send({
                    content: '🚨 TMF botunun bulunduğu bir sunucuda Anti-Nuke müdahalesi gerçekleşti.',
                    embeds: [embed]
                }).catch(error => console.warn('[ANTI-NUKE] Bot sahibine DM gönderilemedi:', error.message));
            }
        }
    }

    // ---------- Yavaş / dağıtılmış patlatma müdahalesi ----------

    async function mudahaleEt(guild, hedefler, ozet, hizliPatlama) {
        const simdi = Date.now();
        if ((mudahaleSogumasi.get(guild.id) || 0) > simdi) return;
        mudahaleSogumasi.set(guild.id, simdi + MUDAHALE_SOGUMA_MS);

        // Hızlı patlatma (5 işlem/1 sn) ve Anti-Raid guard açıksa müdahaleyi guard'a bırak:
        // guard aynı olay akışını daha önce dinlediği için yedek bloke bilgisi buradan önce güncellenir.
        if (hizliPatlama && ayarGetir(guild.id, 'guardAktif', false) === true) {
            console.log('[ANTI-NUKE] ' + guild.name + ': hızlı patlatma profili; müdahale Anti-Raid guard\'ına bırakıldı.');
            return;
        }

        const sonucSatirlari = [];
        for (const hedefId of hedefler) {
            const sonuc = await saldirganiUzaklastir(guild, hedefId);
            sonucSatirlari.push('`' + hedefId + '` → ' + sonuc);
        }

        const yedek = ayarGetir(guild.id, 'sunucuYedek', null);
        const yedekZamani = Date.parse(yedek?.alinmaZamani || '');
        const yedekTaze = Number.isFinite(yedekZamani) &&
            Date.now() - yedekZamani >= 0 &&
            Date.now() - yedekZamani <= YEDEK_MAX_YAS_MS;
        const yedekBloke = ayarGetir(guild.id, 'guardYedekBloke', false) === true;

        let geriYukleme = 'Geri yükleme denenmedi.';
        if (yedekBloke) {
            geriYukleme = 'Kurtarma yedeği bloke durumda; otomatik geri yükleme yapılmadı (/koruma yedek-al ile yeni yedek alın).';
        } else if (!yedekTaze) {
            geriYukleme = 'Son yedek 2 saatten eski veya yok; otomatik geri yükleme güvenli olmadığı için yapılmadı.';
        } else {
            const sonuc = await yedektenGeriYukle(guild, 'TMF Anti-Nuke: patlatma sonrası otomatik geri yükleme')
                .catch(error => ({
                    calisti: false,
                    hata: error.message,
                    roller: 0,
                    kanallar: 0,
                    warnings: []
                }));

            if (sonuc?.calisti) {
                geriYukleme = sonuc.roller + ' rol ve ' + sonuc.kanallar + ' kanal geri yüklendi.';
                if (sonuc.warnings?.length) {
                    geriYukleme += ' ' + sonuc.warnings.length + ' uyarı oluştu.';
                } else {
                    const tazeYedek = await yedekAl(guild).catch(() => null);
                    geriYukleme += tazeYedek ? ' Temiz yeni yedek alındı.' : ' Yeni yedek alınamadı.';
                }
            } else {
                geriYukleme = 'Geri yükleme başarısız: ' + (sonuc?.hata || 'bilinmeyen hata');
            }
        }

        // Soğuma süresi boyunca tekrar tetiklenmemek için sayaçları sıfırla.
        sunucuSayaclariniTemizle(guild.id);

        const satirlar = [
            '**Özet:** ' + ozet,
            '**Yasaklama/Atma sonuçları:**\n' + (sonucSatirlari.join('\n') || '—'),
            '**Son güvenli yedek:** ' + (yedek?.alinmaZamani || 'Yok'),
            '**Geri yükleme:** ' + geriYukleme
        ];
        await korumaBildirimi(guild, '🚨 TMF | ANTI-NUKE MÜDAHALESİ', '#960018', satirlar);
        console.log('[ANTI-NUKE] ' + guild.name + ': müdahale uygulandı (' + ozet + ').');
    }

    // ---------- Yetki yükseltme müdahalesi ----------

    async function yetkiYukseltmeMudahalesi(guild, entry, executorId, tespit) {
        const sogumaAnahtari = guild.id + ':' + executorId;
        if ((yetkiSogumasi.get(sogumaAnahtari) || 0) > Date.now()) return;
        yetkiSogumasi.set(sogumaAnahtari, Date.now() + YETKI_SOGUMA_MS);

        const islemSatirlari = [];

        if (tespit.tip === 'rol-atama' && entry.targetId) {
            const hedefUye = await guild.members.fetch(entry.targetId).catch(() => null);
            const botMember = await botUyesiGetir(guild);

            if (hedefUye && botMember) {
                for (const rol of tespit.roller) {
                    const yonetilebilir = !rol.managed &&
                        botMember.roles.highest.comparePositionTo(rol) > 0 &&
                        botMember.permissions.has(PermissionFlagsBits.ManageRoles);
                    if (!yonetilebilir) {
                        islemSatirlari.push('Rol geri alınamadı (' + rol.name + '): hiyerarşi/izin yetersiz.');
                        continue;
                    }
                    try {
                        await hedefUye.roles.remove(rol.id, 'TMF Anti-Nuke: yetkisiz admin rolü ataması geri alındı');
                        islemSatirlari.push('Admin rolü geri alındı: ' + rol.name + ' → <@' + hedefUye.id + '>');
                    } catch (error) {
                        islemSatirlari.push('Rol geri alınamadı (' + rol.name + '): ' + error.message);
                    }
                }
            } else {
                islemSatirlari.push('Hedef üye bulunamadı; rol ataması geri alınamadı.');
            }
        }

        if (tespit.tip === 'rol-izin') {
            const rol = guild.roles.cache.get(tespit.rolId);
            const botMember = await botUyesiGetir(guild);
            const eskiBitler = tespit.eskiIzin != null &&
                (typeof tespit.eskiIzin === 'bigint' || /^\d+$/.test(String(tespit.eskiIzin)))
                ? BigInt(tespit.eskiIzin)
                : null;

            if (rol && botMember && eskiBitler != null &&
                !rol.managed && botMember.roles.highest.comparePositionTo(rol) > 0 &&
                botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                try {
                    await rol.edit({ permissions: eskiBitler }, 'TMF Anti-Nuke: yetkisiz Administrator izni geri alındı');
                    islemSatirlari.push('Rol izinleri saldırı öncesi haline geri alındı: ' + rol.name);
                } catch (error) {
                    islemSatirlari.push('Rol izinleri geri alınamadı (' + rol.name + '): ' + error.message);
                }
            } else {
                islemSatirlari.push('Rol izinleri otomatik geri alınamadı; manuel kontrol gerekli.');
            }
        }

        const uzaklastirma = await saldirganiUzaklastir(guild, executorId);

        const satirlar = [
            '**Tespit:** ' + tespit.aciklama,
            '**Yapan:** `' + executorId + '`',
            '**İşlemler:**\n' + (islemSatirlari.join('\n') || '—'),
            '**Yapan kişi hakkında:** ' + uzaklastirma
        ];
        await korumaBildirimi(guild, '🚨 TMF | YETKİ YÜKSELTMESİ ENGELLENDİ', '#c0392b', satirlar);
        console.log('[ANTI-NUKE] ' + guild.name + ': yetki yükseltme girişimi engellendi (' + executorId + ').');
    }

    // ---------- Audit log gateway dinleyicisi ----------

    client.on('guildAuditLogEntryCreate', async (entry, guild) => {
        try {
            if (!guild || !entry?.id) return;

            // Gateway tekrar oynatmalarında aynı olayı iki kez saymamak için.
            if (tuketilenGirisler.has(entry.id)) return;
            tuketilenGirisler.set(entry.id, Date.now());

            const executorId = entry.executorId || entry.executor?.id;
            if (!executorId) return;

            // 1) Yetki yükseltme (hızlı yol): rol izni düzenleme veya admin rol ataması.
            const yukseltme = yetkiYukseltmeTespitEt(guild, entry);
            if (yukseltme) {
                if (!antinukeAktifMi(guild.id) || muafMi(guild, executorId)) return;
                await yetkiYukseltmeMudahalesi(guild, entry, executorId, yukseltme);
                return;
            }

            // 2) Yavaş / dağıtılmış patlatma sayacı.
            const eylem = YIKICI_EYLEMLER.get(entry.action);
            if (!eylem) return;
            if (!antinukeAktifMi(guild.id)) return;
            if (muafMi(guild, executorId)) return;

            const esik = esikGetir(guild.id);
            let agirlik = 1;
            if (entry.action === AuditLogEvent.MemberPrune) {
                // korumasistemleri.js ile aynı ağırlık kaynağı; count alanı yedek olarak eklenir.
                agirlik = Number(entry.extra?.membersRemoved ?? entry.extra?.count ?? 1);
            }
            agirlik = Math.max(1, Math.min(esik, Math.round(agirlik) || 1));
            kaydet(guild.id, executorId, agirlik);

            const ozet = pencereOzeti(guild.id, executorId);
            if (ozet.adet >= esik) {
                await mudahaleEt(guild, [executorId], executorId + ' kullanıcısı 60 saniyede ' + ozet.adet + ' kez ' + eylem, ozet.hizliPatlama);
                return;
            }

            const dagitik = dagitilmisOzeti(guild.id);
            if (dagitik.toplam >= esik * DAGITILMIS_CARPARI && dagitik.katilimcilar.length) {
                const hedefler = dagitik.katilimcilar.filter(id => !muafMi(guild, id));
                if (hedefler.length) {
                    await mudahaleEt(
                        guild,
                        hedefler,
                        'Dağıtılmış patlatma: birden fazla hesaptan 60 saniyede ' + dagitik.toplam + ' yıkıcı işlem',
                        dagitik.hizliPatlama
                    );
                }
            }
        } catch (error) {
            console.error('[ANTI-NUKE] Denetim olayı işlenemedi:', error);
        }
    });

    // Testler için iç durum sıfırlama (kayıt yapıldıktan sonra kullanılabilir).
    module.exports._resetForTests = _resetForTests;
};

// Ayar yardımcılarını dışa aktar: /koruma komutu bunları require anında kullanabilmeli.
module.exports.antinukeAktifMi = antinukeAktifMi;
module.exports.antinukeAyarla = antinukeAyarla;
module.exports.esikGetir = esikGetir;
module.exports.esikAyarla = esikAyarla;
module.exports.guvenliListeGetir = guvenliListeGetir;
module.exports.guvenliListeyeEkle = guvenliListeyeEkle;
module.exports.guvenliListedenCikar = guvenliListedenCikar;
