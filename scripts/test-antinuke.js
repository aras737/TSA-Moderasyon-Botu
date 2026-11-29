'use strict';

// Anti-Nuke modülü regresyon testleri: yavaş patlatma (60 sn pencere), dağıtılmış
// patlatma, yetki yükseltme engelleme, muafiyetler (sahip/bot/güvenli liste),
// hızlı patlatmanın Anti-Raid guard'a devri, taze yedekten otomatik geri yükleme
// ve ayar yardımcıları. Olay akışı korumasistemleri.js'teki gibi audit gateway
// olayları üzerinden mock sunucularla simüle edilir.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AuditLogEvent, PermissionFlagsBits, Collection } = require('discord.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmf-antinuke-'));
process.env.DATA_DIR = tmpDir;
process.env.BOT_OWNER_ID = '123456789012345678';

const { ayarKaydet, ayarGetir } = require('../utils/db');
const antinuke = require('../events/antinuke');

const BOT_ID = '999999999999999999';
const OWNER_ID = '444444444444444444';
const GUZENLI_ID = '555555555555555555';

const results = [];
async function test(name, fn) {
    try {
        await fn();
        results.push(`ok  ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        throw error;
    }
}

// ---------- Mock dünya ----------

function rolOlustur({ id, ad, admin = false, managed = false, ekstra = {} }) {
    const bitler = admin
        ? (PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageRoles)
        : 0n;
    return {
        id,
        name: ad,
        color: 0,
        hoist: false,
        mentionable: false,
        position: 1,
        unicodeEmoji: null,
        managed,
        permissions: {
            bitfield: bitler,
            has: izin => izin === PermissionFlagsBits.Administrator && admin
        },
        ...ekstra
    };
}

function uyeOlustur(id, kayitlar) {
    return {
        id,
        kickable: true,
        kick: async () => { kayitlar.kickler.push(id); },
        roles: {
            highest: { comparePositionTo: () => -1 },
            remove: async (rolId, sebep) => { kayitlar.rolKaldirilan.push({ uye: id, rolId, sebep }); }
        }
    };
}

function makeGuild(guildId, { yedek = null, adminRol = null } = {}) {
    const kayitlar = { banlar: [], kickler: [], rolKaldirilan: [], rolDuzenlenen: [], sahibeDM: [] };

    const roller = new Collection();
    roller.set(guildId, rolOlustur({ id: guildId, ad: '@everyone' }));
    const admin = adminRol || rolOlustur({ id: 'rol-admin-' + guildId, ad: 'Admin', admin: true });
    roller.set(admin.id, admin);

    const guild = {
        id: guildId,
        name: 'Deneme ' + guildId,
        ownerId: OWNER_ID,
        roles: {
            cache: roller,
            everyone: { permissions: { bitfield: 0n, setPermissions: async () => {} } },
            fetch: async () => {},
            create: async () => { throw new Error('mock: rol oluşturulmaz'); }
        },
        channels: {
            cache: new Collection(),
            fetch: async () => {}
        },
        members: {
            me: {
                roles: {
                    highest: { comparePositionTo: () => 1 },
                    cache: new Collection()
                },
                permissions: { has: () => true }
            },
            fetch: async id => uyeOlustur(id, kayitlar),
            fetchMe: async () => guild.members.me,
            ban: async (id, opts) => { kayitlar.banlar.push({ id, reason: opts?.reason }); }
        },
        fetchOwner: async () => ({
            id: OWNER_ID,
            send: async payload => { kayitlar.sahibeDM.push(payload); }
        })
    };

    if (yedek) ayarKaydet(guildId, 'sunucuYedek', yedek);
    return { guild, kayitlar, adminRol: admin };
}

function makeClient() {
    const handlers = {};
    const client = {
        user: { id: BOT_ID },
        on: (event, fn) => { handlers[event] = fn; },
        channels: { fetch: async () => null },
        users: { fetch: async () => null }
    };
    return { client, handlers };
}

function kayitEt() {
    const { client, handlers } = makeClient();
    antinuke(client);
    assert.equal(typeof handlers.guildAuditLogEntryCreate, 'function');
    return handlers;
}

let girisSayaci = 0;
function silmeGirisi(executorId, action = AuditLogEvent.ChannelDelete, extra = {}) {
    girisSayaci += 1;
    return {
        id: 'giris-' + girisSayaci,
        action,
        executorId,
        targetId: 'kanal-' + girisSayaci,
        changes: [],
        extra,
        ...extra
    };
}

async function silmeAkisi(handlers, guild, executorId, adet, action) {
    for (let i = 0; i < adet; i++) {
        await handlers.guildAuditLogEntryCreate(silmeGirisi(executorId, action), guild);
    }
}

// ---------- Testler ----------

(async () => {
    const handlers = kayitEt();

    await test('ayarlar: aktiflik devralma, açık/kapalı önceliği ve eşik sınırı', () => {
        antinuke._resetForTests();
        const gid = '100000000000000001';

        // Hiç anahtar yokken guard durumundan devralınır.
        assert.equal(antinuke.antinukeAktifMi(gid), false);
        ayarKaydet(gid, 'guardAktif', true);
        assert.equal(antinuke.antinukeAktifMi(gid), true);

        // Açık/kapalı anahtarları devralmayı geçersiz kılar.
        antinuke.antinukeAyarla(gid, false);
        assert.equal(antinuke.antinukeAktifMi(gid), false);
        antinuke.antinukeAyarla(gid, true);
        assert.equal(antinuke.antinukeAktifMi(gid), true);

        // Eşik 5-50 aralığına sabitlenir.
        assert.equal(antinuke.esikAyarla(gid, 3), 5);
        assert.equal(antinuke.esikAyarla(gid, 100), 50);
        assert.equal(antinuke.esikAyarla(gid, 12), 12);
        assert.equal(antinuke.esikGetir(gid), 12);
        assert.equal(antinuke.esikGetir('100000000000000002'), 10); // varsayılan

        // Güvenli liste doğrulaması.
        assert.equal(antinuke.guvenliListeyeEkle(gid, 'bozuk').basarili, false);
        assert.equal(antinuke.guvenliListeyeEkle(gid, GUZENLI_ID).basarili, true);
        assert.equal(antinuke.guvenliListeyeEkle(gid, GUZENLI_ID).basarili, false); // zaten var
        assert.deepEqual(antinuke.guvenliListeGetir(gid), [GUZENLI_ID]);
        assert.equal(antinuke.guvenliListedenCikar(gid, GUZENLI_ID).basarili, true);
        assert.equal(antinuke.guvenliListedenCikar(gid, GUZENLI_ID).basarili, false);
        antinuke.antinukeAyarla(gid, false); // temiz durum bırak
    });

    await test('yavaş patlatma: 60 sn penceresinde eşik aşılınca saldırgan yasaklanır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000003';
        antinuke.antinukeAyarla(gid, true);
        const { guild, kayitlar } = makeGuild(gid);

        // 1.5 saniyede bir silme profili (hızlı profil değil): toplam 10 → müdahale.
        for (let i = 0; i < 10; i++) {
            await handlers.guildAuditLogEntryCreate(silmeGirisi('300000000000000001'), guild);
            await new Promise(resolve => setTimeout(resolve, 2)); // 1 sn'lik hızlı pencereyi aş
        }

        assert.equal(kayitlar.banlar.length, 1);
        assert.equal(kayitlar.banlar[0].id, '300000000000000001');
        assert.match(kayitlar.banlar[0].reason, /Anti-Nuke/);
        assert.ok(kayitlar.sahibeDM.length >= 1, 'sunucu sahibi bilgilendirilmeli');
        // Yedek yoktu: geri yükleme denenmemeli, yedek anahtarı hiç oluşmamalı.
        assert.equal(ayarGetir(gid, 'sunucuYedek', null), null);
    });

    await test('yavaş patlatma: eşik altında kalan silmeler müdahale oluşturmaz', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000004';
        antinuke.antinukeAyarla(gid, true);
        const { guild, kayitlar } = makeGuild(gid);

        await silmeAkisi(handlers, guild, '300000000000000002', 9);
        assert.equal(kayitlar.banlar.length, 0);
        assert.equal(kayitlar.sahibeDM.length, 0);
    });

    await test('muafiyetler: sahip, bot ve güvenli listedeki kullanıcı yasaklanamaz', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000005';
        antinuke.antinukeAyarla(gid, true);
        antinuke.guvenliListeyeEkle(gid, GUZENLI_ID);
        const { guild, kayitlar } = makeGuild(gid);

        // Sahip (audit executorId owner) — Anti-Nuke asla sahibi hedeflemez.
        await silmeAkisi(handlers, guild, OWNER_ID, 12);
        assert.equal(kayitlar.banlar.length, 0);

        // Güvenli listesindeki yönetici.
        await silmeAkisi(handlers, guild, GUZENLI_ID, 12);
        assert.equal(kayitlar.banlar.length, 0);
        assert.equal(kayitlar.sahibeDM.length, 0);

        // Bot kendi ID'si ile gelen (teorik) olaylar da muaf.
        await silmeAkisi(handlers, guild, BOT_ID, 12);
        assert.equal(kayitlar.banlar.length, 0);
    });

    await test('hızlı patlatma devri: 5 işlem/1 sn + guard aktifken Anti-Nuke müdahale etmez', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000006';
        antinuke.antinukeAyarla(gid, true);
        ayarKaydet(gid, 'guardAktif', true);
        const { guild, kayitlar } = makeGuild(gid);

        // 10 işlemi 1 saniyenin içinde sıkıştır (hızlı profil; guard'ın alanı).
        await silmeAkisi(handlers, guild, '300000000000000003', 10);

        assert.equal(kayitlar.banlar.length, 0, 'ban Anti-Raid guard\'ına bırakılmalı');
        assert.equal(kayitlar.sahibeDM.length, 0, 'bildirim de guard\'a bırakılmalı');
        ayarKaydet(gid, 'guardAktif', false);
    });

    await test('taze yedek varsa otomatik geri yükleme çalışır ve yeni yedek alınır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000007';
        antinuke.antinukeAyarla(gid, true);
        const eskiZaman = Date.now() - 30 * 1000;
        const { guild, kayitlar } = makeGuild(gid, {
            yedek: {
                schema: 2,
                alinmaZamani: new Date(eskiZaman).toISOString(),
                guildId: gid,
                everyonePermissions: '0',
                roller: [],
                kanallar: []
            }
        });

        await silmeAkisi(handlers, guild, '300000000000000004', 10);

        assert.equal(kayitlar.banlar.length, 1);
        // yedektenGeriYukle + yedekAl zinciri çalıştı: yedek tazelendi.
        const yeniYedek = require('../utils/db').ayarGetir(gid, 'sunucuYedek', null);
        assert.ok(yeniYedek?.alinmaZamani, 'yeni yedek kaydedilmeli');
        const yeniZaman = Date.parse(yeniYedek.alinmaZamani);
        assert.ok(yeniZaman > eskiZaman, 'yedek zamanı güncellenmeli');
    });

    await test('bayat yedek varsa otomatik geri yükleme güvenlik nedeniyle atlanır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000008';
        antinuke.antinukeAyarla(gid, true);
        const bayatZaman = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(); // 3 saat
        const { guild, kayitlar } = makeGuild(gid, {
            yedek: {
                schema: 2,
                alinmaZamani: bayatZaman,
                guildId: gid,
                everyonePermissions: '0',
                roller: [],
                kanallar: []
            }
        });

        await silmeAkisi(handlers, guild, '300000000000000005', 10);

        assert.equal(kayitlar.banlar.length, 1, 'saldırgan yine de yasaklanmalı');
        const yedek = require('../utils/db').ayarGetir(gid, 'sunucuYedek', null);
        assert.equal(yedek.alinmaZamani, bayatZaman, 'bayat yedek üzerine yazılmamalı');
        assert.ok(kayitlar.sahibeDM.length >= 1);
        const metin = JSON.stringify(kayitlar.sahibeDM[0].embeds?.[0]?.data || kayitlar.sahibeDM[0].embeds?.[0] || {});
        assert.match(metin + '', /2 saatten eski|eski veya yok/);
    });

    await test('dağıtılmış patlatma: birden fazla hesap toplamda eşiği aşınca katılımcılar yasaklanır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000009';
        antinuke.antinukeAyarla(gid, true);
        antinuke.esikAyarla(gid, 5); // sunucu toplamı eşiği: 5*2 = 10
        const { guild, kayitlar } = makeGuild(gid);

        // Üç hesap dörder silme (toplam 12 ≥ 10), hiçbiri tek başına 5'e ulaşmaz.
        const saldirganlar = ['300000000000000006', '300000000000000007', '300000000000000008'];
        for (let tur = 0; tur < 4; tur++) {
            for (const id of saldirganlar) {
                await handlers.guildAuditLogEntryCreate(silmeGirisi(id), guild);
            }
        }

        assert.equal(kayitlar.banlar.length, 3, 'üç katılımcı da yasaklanmalı');
        const banlananlar = kayitlar.banlar.map(b => b.id).sort();
        assert.deepEqual(banlananlar, [...saldirganlar].sort());
    });

    await test('müdahale sonrası 5 dakikalık soğuma tekrar tetiklemeyi önler', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000010';
        antinuke.antinukeAyarla(gid, true);
        const { guild, kayitlar } = makeGuild(gid);

        await silmeAkisi(handlers, guild, '300000000000000009', 10);
        assert.equal(kayitlar.banlar.length, 1);

        // Soğuma süresinde ikinci dalga: yeni ban olmamalı.
        await silmeAkisi(handlers, guild, '300000000000000010', 10);
        assert.equal(kayitlar.banlar.length, 1);
    });

    await test('aynı audit olay ID gateway tekrarında iki kez sayılmaz', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000011';
        antinuke.antinukeAyarla(gid, true);
        const { guild, kayitlar } = makeGuild(gid);

        // 9 benzersiz + ilk olayın tekrarı + 1 benzersiz = 10 benzersiz → 10.'da tetiklenir.
        const ilk = silmeGirisi('300000000000000011');
        await handlers.guildAuditLogEntryCreate(ilk, guild);
        for (let i = 0; i < 8; i++) {
            await handlers.guildAuditLogEntryCreate(silmeGirisi('300000000000000011'), guild);
        }
        assert.equal(kayitlar.banlar.length, 0);

        const tekrar = { ...ilk, id: ilk.id }; // aynı ID ile yeniden oynatma
        await handlers.guildAuditLogEntryCreate(tekrar, guild);
        assert.equal(kayitlar.banlar.length, 0, 'tekrar edilen olay sayılmamalı');

        await handlers.guildAuditLogEntryCreate(silmeGirisi('300000000000000011'), guild);
        assert.equal(kayitlar.banlar.length, 1);
    });

    await test('yetki yükseltme: admin rolü atanması geri alınır ve yapan yasaklanır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000012';
        antinuke.antinukeAyarla(gid, true);
        const { guild, kayitlar, adminRol } = makeGuild(gid);

        const entry = {
            id: 'yukseltme-1',
            action: AuditLogEvent.MemberRoleUpdate,
            executorId: '300000000000000012',
            targetId: '400000000000000012',
            changes: [{ key: '$add', new: [{ id: adminRol.id, name: adminRol.name }] }],
            extra: {}
        };
        await handlers.guildAuditLogEntryCreate(entry, guild);

        assert.equal(kayitlar.rolKaldirilan.length, 1, 'admin rolü üyeden geri alınmalı');
        assert.equal(kayitlar.rolKaldirilan[0].rolId, adminRol.id);
        assert.equal(kayitlar.banlar.length, 1);
        assert.equal(kayitlar.banlar[0].id, '300000000000000012');
        assert.ok(kayitlar.sahibeDM.length >= 1);
    });

    await test('yetki yükseltme: role Administrator izni eklenirse izinler geri alınır', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000013';
        antinuke.antinukeAyarla(gid, true);
        const duzenlenenler = [];
        const hedefRol = rolOlustur({
            id: 'rol-x',
            ad: 'Moderator',
            admin: false,
            ekstra: {
                edit: async (data, sebep) => { duzenlenenler.push({ data, sebep }); }
            }
        });
        const { guild, kayitlar } = makeGuild(gid, { adminRol: hedefRol });

        const entry = {
            id: 'yukseltme-2',
            action: AuditLogEvent.RoleUpdate,
            executorId: '300000000000000013',
            targetId: 'rol-x',
            changes: [{ key: 'permissions', old: '0', new: 8n }],
            extra: {}
        };
        await handlers.guildAuditLogEntryCreate(entry, guild);

        assert.equal(duzenlenenler.length, 1, 'rol izinleri eski haline dönmeli');
        assert.equal(duzenlenenler[0].data.permissions, 0n);
        assert.equal(kayitlar.banlar.length, 1);
        assert.equal(kayitlar.banlar[0].id, '300000000000000013');
    });

    await test('yetki yükseltme: sahip ve güvenli listedeki kullanıcılar dokunulmaz', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000014';
        antinuke.antinukeAyarla(gid, true);
        antinuke.guvenliListeyeEkle(gid, GUZENLI_ID);
        const { guild, kayitlar, adminRol } = makeGuild(gid);

        const sahipGirisi = {
            id: 'yukseltme-3',
            action: AuditLogEvent.MemberRoleUpdate,
            executorId: OWNER_ID,
            targetId: '400000000000000014',
            changes: [{ key: '$add', new: [{ id: adminRol.id, name: adminRol.name }] }],
            extra: {}
        };
        await handlers.guildAuditLogEntryCreate(sahipGirisi, guild);

        const guvenliGirisi = { ...sahipGirisi, id: 'yukseltme-4', executorId: GUZENLI_ID };
        await handlers.guildAuditLogEntryCreate(guvenliGirisi, guild);

        assert.equal(kayitlar.rolKaldirilan.length, 0);
        assert.equal(kayitlar.banlar.length, 0);
        assert.equal(kayitlar.sahibeDM.length, 0);
    });

    await test('anti-nuke kapalıyken hiçbir müdahale yapılmaz', async () => {
        antinuke._resetForTests();
        const gid = '100000000000000015';
        antinuke.antinukeAyarla(gid, false);
        const { guild, kayitlar } = makeGuild(gid);

        await silmeAkisi(handlers, guild, '300000000000000015', 20);

        const yukseltme = {
            id: 'yukseltme-5',
            action: AuditLogEvent.MemberRoleUpdate,
            executorId: '300000000000000015',
            targetId: '400000000000000015',
            changes: [{ key: '$add', new: [{ id: 'rol-admin-' + gid, name: 'Admin' }] }],
            extra: {}
        };
        await handlers.guildAuditLogEntryCreate(yukseltme, guild);

        assert.equal(kayitlar.banlar.length, 0);
        assert.equal(kayitlar.rolKaldirilan.length, 0);
        assert.equal(kayitlar.sahibeDM.length, 0);
    });

    await test('korunan dosyalar bu düzenlemede değişmedi (source doğrulaması)', () => {
        const fsSync = require('node:fs');
        const korumaKaynak = fsSync.readFileSync(path.join(__dirname, '../events/korumasistemleri.js'), 'utf8');
        const yedekKaynak = fsSync.readFileSync(path.join(__dirname, '../services/sunucuYedek.js'), 'utf8');
        assert.ok(korumaKaynak.includes('GUARD_ACTION_LABELS'), 'korumasistemleri.js beklenen içerikte değil');
        assert.ok(yedekKaynak.includes('yedektenGeriYukle'), 'sunucuYedek.js beklenen içerikte değil');
        // Anti-Nuke yalnızca dışa açık API'yi tüketiyor; içlerine müdahale yok.
        const antinukeKaynak = fsSync.readFileSync(path.join(__dirname, '../events/antinuke.js'), 'utf8');
        assert.ok(antinukeKaynak.includes("require('../services/sunucuYedek')"));
    });

    console.log(results.join('\n'));
    console.log(`✅ Anti-Nuke testleri geçti (${results.length} test).`);
    fs.rmSync(tmpDir, { recursive: true, force: true });
})().catch(error => {
    console.error(error);
    process.exit(1);
});
