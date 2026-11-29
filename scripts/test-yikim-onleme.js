'use strict';

// events/yikim-onleme.js testleri: kayan pencereler, elle/yavaş yıkım, dağıtık saldırı,
// yedek dondurma + arşiv, müdahale + geri yükleme, açılış taraması, serbest bırakma ve bot zayıflığı.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Collection, AuditLogEvent, PermissionFlagsBits: P } = require('discord.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmf-yikim-'));
process.env.DATA_DIR = tmpDir;
delete process.env.BOT_OWNER_ID;

const { ayarGetir, ayarKaydet } = require('../utils/db');
const yikim = require('../events/yikim-onleme');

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

// ---------- sahte nesneler ----------
let seq = 0;
const nextId = () => String(100000000000000000n + BigInt(++seq)); // BigInt: 1e17 üstü Number hassasiyeti yetmez

const perms = (...flags) => ({ has: flag => flags.includes(P.Administrator) || flags.includes(flag) });
function mkRole(name, position, flags = [], managed = false, id = nextId()) {
  return { id, name, position, managed, permissions: perms(...flags), toString: () => `<@&${id}>` };
}

function scenario({ executorRoles, hasExecutor = true, executorIsBot = false, executorId = nextId(), ownerId = nextId(), guardOn = true, depsOverride = {} } = {}) {
  const guildId = nextId();
  const everyone = mkRole('@everyone', 0, [], false, guildId);
  const adminRole = mkRole('Yönetici', 10, [P.Administrator]);
  const modRole = mkRole('Mod', 8, [P.BanMembers]);
  const memberRole = mkRole('Üye', 1, []);
  const roles = new Collection([everyone, adminRole, modRole, memberRole].map(r => [r.id, r]));

  const calls = [];
  const exRoles = executorRoles || [modRole, memberRole];
  const executor = {
    id: executorId,
    user: { bot: executorIsBot },
    roles: {
      cache: new Collection(exRoles.map(r => [r.id, r])),
      remove: async (ids, reason) => { calls.push(['remove', ids, reason]); }
    },
    kick: async () => { calls.push(['kick']); }
  };

  const members = new Collection();
  if (hasExecutor) members.set(executorId, executor);

  const ownerDMs = [];
  const channelsList = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map(name => ({ id: nextId(), name, type: 0 }));
  const guild = {
    id: guildId,
    name: 'Deneme',
    ownerId,
    roles: { cache: roles, everyone },
    channels: { cache: new Collection(channelsList.map(c => [c.id, c])) },
    members: {
      me: { permissions: perms(P.Administrator), roles: { highest: { position: 50 }, cache: new Collection() } },
      fetch: async id => {
        const m = members.get(id);
        if (!m) throw new Error('Unknown Member');
        return m;
      }
    },
    fetchOwner: async () => ({ send: async p => { ownerDMs.push(p); } })
  };

  const logSends = [];
  const botOwnerDMs = [];
  const handlers = {};
  const once = {};
  const client = {
    user: { id: nextId() },
    on: (event, fn) => { handlers[event] = fn; },
    once: (event, fn) => { once[event] = fn; },
    isReady: () => false,
    channels: { fetch: async () => ({ isTextBased: () => true, send: async p => { logSends.push(p); } }) },
    users: { fetch: async () => ({ send: async p => { botOwnerDMs.push(p); } }) },
    guilds: { cache: new Collection([[guildId, guild]]) }
  };

  if (guardOn) ayarKaydet(guildId, 'guardAktif', true);
  ayarKaydet(guildId, 'logKanal', 'log1');
  ayarKaydet(guildId, 'sunucuYedek', {
    alinmaZamani: 'T0',
    roller: [{ id: adminRole.id, name: 'Yönetici' }, { id: modRole.id, name: 'Mod' }],
    kanallar: channelsList.map(c => ({ id: c.id, name: c.name, type: 0 }))
  });

  let clock = 1_700_000_000_000;
  const restoreCalls = [];
  const deps = {
    now: () => clock,
    sleep: async () => {},
    actionDelayMs: 0,
    yedektenGeriYukle: async (g, reason) => { calls.push(['restore']); restoreCalls.push(reason); return { calisti: true, roller: 2, kanallar: 5 }; },
    ...depsOverride // olustur() sleep/actionDelayMs'i oluşturulurken okur; sonradan değiştirmek etkisizdir
  };
  const instance = yikim.olustur(client, deps);

  let entryNo = 0;
  const entry = (action, by = executorId, extra = {}) => ({ id: `e${guildId}-${++entryNo}`, action, executorId: by, ...extra });

  return {
    guild, guildId, client, instance, deps, calls, ownerDMs, logSends, botOwnerDMs, handlers, once, executor,
    adminRole, modRole, memberRole, executorId, ownerId, channelsList, entry, restoreCalls,
    tick: ms => { clock += ms; },
    setNow: v => { clock = v; },
    nowMs: () => clock,
    send: (e) => instance.onAuditEntry(e, guild)
  };
}

(async () => {
  // ---------- saf mantık ----------
  await test('tracker/classify: 3 işlem şüphe değil, 4 şüpheli, 8 yıkıcı saldırı', () => {
    const tr = yikim.createTracker();
    let c;
    for (let i = 0; i < 3; i++) c = tr.record('g', 'u', 1, true, 1000 + i);
    assert.equal(yikim.classify(c), 'none');
    c = tr.record('g', 'u', 1, true, 1004);
    assert.equal(yikim.classify(c), 'suspect');
    for (let i = 0; i < 4; i++) c = tr.record('g', 'u', 1, true, 1005 + i);
    assert.equal(yikim.classify(c), 'attack');
  });

  await test('ELLE yıkım: 3 sn arayla tek tek silen saniyede 5 eşiğine hiç çıkmaz ama yakalanır', () => {
    const tr = yikim.createTracker();
    let tier = 'none';
    let firstSuspect = null;
    let firstAttack = null;
    for (let i = 0; i < 12; i++) {
      const counts = tr.record('g', 'u', 1, true, 1_000_000 + i * 3000);
      tier = yikim.classify(counts);
      if (tier === 'suspect' && firstSuspect === null) firstSuspect = i + 1;
      if (tier === 'attack' && firstAttack === null) firstAttack = i + 1;
    }
    assert.equal(firstSuspect, 4);
    assert.equal(firstAttack, 8);
  });

  await test('çok yavaş (15 sn arayla) silen 10 dk penceresinden yakalanır; sakin temizlik yakalanmaz', () => {
    const tr = yikim.createTracker();
    let tier = 'none';
    let at = null;
    for (let i = 0; i < 40; i++) {
      tier = yikim.classify(tr.record('g', 'slow', 1, true, 5_000_000 + i * 15000));
      if (tier !== 'none' && at === null) at = i + 1;
    }
    assert.ok(at !== null && at <= 8, `yavaş saldırı ${at}. işlemde yakalandı`);

    const calm = yikim.createTracker();
    let worst = 'none';
    for (let i = 0; i < 6; i++) worst = yikim.classify(calm.record('g', 'admin', 1, true, 9_000_000 + i * 120000));
    assert.equal(worst, 'none'); // 2 dakikada bir silen meşru temizlik
  });

  await test('eski kayıtlar pencereden düşer', () => {
    const tr = yikim.createTracker();
    for (let i = 0; i < 7; i++) tr.record('g', 'u', 1, true, 1000);
    const later = tr.record('g', 'u', 1, true, 1000 + 11 * 60 * 1000);
    assert.equal(later.longTotal, 1);
    assert.equal(yikim.classify(later), 'none');
  });

  await test('dağıtık saldırı: 3 hesap x 2 işlem eşiğin altında kalsa da sunucu geneli yakalanır', () => {
    const tr = yikim.createTracker();
    let c;
    for (const u of ['a', 'b', 'c']) for (let i = 0; i < 2; i++) c = tr.record('g', u, 1, true, 1000 + i);
    assert.equal(c.shortTotal, 2);
    assert.equal(c.guildShortActors, 3);
    assert.equal(yikim.classify(c), 'suspect');
  });

  await test('güncelleme/oluşturma kısmi ağırlıklı: tek başına saldırı (ceza) tetiklemez', () => {
    const tr = yikim.createTracker();
    let c;
    for (let i = 0; i < 30; i++) c = tr.record('g', 'u', 0.5, false, 1000 + i);
    assert.equal(c.shortDestructive, 0);
    assert.equal(yikim.classify(c), 'suspect'); // uyarı + dondurma var, ceza yok
  });

  await test('healthRatio: ID ya da ad+tür eşleşmesi (geri yüklenen yeni ID\'li kanal sayılır)', () => {
    const guild = {
      channels: { cache: new Collection([['x1', { id: 'x1', name: 'a', type: 0 }], ['new9', { id: 'new9', name: 'b', type: 0 }]]) },
      roles: { cache: new Collection() }
    };
    const backup = { kanallar: [{ id: 'x1', name: 'a', type: 0 }, { id: 'old2', name: 'b', type: 0 }, { id: 'old3', name: 'c', type: 0 }], roller: [] };
    const h = yikim.healthRatio(backup, guild);
    assert.equal(h.missingChannels, 1);
    assert.ok(Math.abs(h.channels - 2 / 3) < 1e-9);
  });

  // ---------- entegrasyon ----------
  await test('ELLE yıkım (3 sn arayla 8 kanal silme): 4.de dondur+uyar, 8.de rolleri al + geri yükle', async () => {
    const s = scenario();
    for (let i = 1; i <= 8; i++) {
      s.tick(3000);
      await s.send(s.entry(AuditLogEvent.ChannelDelete));
      if (i === 3) {
        assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), false, '3. işlemde henüz dondurulmamalı');
        assert.equal(s.logSends.length, 0);
      }
      if (i === 4) {
        assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true, '4. işlemde yedek donmalı');
        assert.equal(ayarGetir(s.guildId, 'yikimOnlemeArsiv', []).length, 1, 'sağlam yedek arşivlenmeli');
        assert.equal(s.calls.length, 0, 'şüphede ceza/geri yükleme olmamalı');
        assert.equal(s.logSends.length, 1);
        assert.ok(s.logSends[0].content.includes(s.adminRole.id), 'yönetici rolü etiketlenmeli');
        assert.deepEqual(s.logSends[0].allowedMentions.roles, [s.adminRole.id]);
        assert.equal(s.ownerDMs.length, 1);
      }
    }
    const kinds = s.calls.map(c => c[0]);
    assert.deepEqual(kinds, ['remove', 'restore']); // önce yapan etkisizleştirilir, sonra geri yükleme
    assert.deepEqual(s.calls[0][1], [s.modRole.id], 'yalnızca tehlikeli rol alınmalı, "Üye" rolüne dokunulmamalı');
    assert.equal(ayarGetir(s.guildId, 'yikimOnlemeKarantina', [])[0].userId, s.executorId);
    const attackEmbed = s.logSends[s.logSends.length - 1].embeds[0].data;
    assert.match(attackEmbed.description, /Tehlikeli roller alındı: Mod/);
    assert.match(attackEmbed.description, /2 rol, 5 kanal geri yüklendi/);
  });

  await test('sunucu sahibi yıkım yaparsa: ceza/geri yükleme yok, yalnızca uyarı + yedek dondurma', async () => {
    const owner = nextId();
    const s = scenario({ executorId: owner, ownerId: owner });
    for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.calls.length, 0);
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);
    const texts = s.logSends.map(p => p.embeds[0].data.description).join('\n');
    assert.match(texts, /YALNIZCA uyarı/);
  });

  await test('BOT_OWNER_ID hesabı da güvenilir: ceza yok, uyarı var', async () => {
    const trusted = '123456789012345678';
    process.env.BOT_OWNER_ID = trusted;
    try {
      const s = scenario({ executorId: trusted });
      for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
      assert.equal(s.calls.length, 0);
      assert.ok(s.logSends.length >= 1);
    } finally {
      delete process.env.BOT_OWNER_ID;
    }
  });

  await test('yapan sunucuda değilse (guard zaten banladı) ek ceza ve ikinci geri yükleme yapılmaz', async () => {
    const s = scenario({ hasExecutor: false });
    for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.calls.length, 0);
    assert.ok(s.logSends.some(p => /ek ceza gerekmedi/.test(p.embeds[0].data.description)));
  });

  await test('rol alınamazsa (hiyerarşi) geri yükleme yapılmaz, MANUEL uyarısı gider', async () => {
    const s = scenario();
    s.executor.roles.remove = async () => { throw new Error('Missing Permissions'); };
    for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.calls.filter(c => c[0] === 'restore').length, 0);
    assert.ok(s.logSends.some(p => /MANUEL/.test(p.embeds[0].data.description)));
  });

  await test('geri yükleme hata verirse çökmez ve rapor eder', async () => {
    const s = scenario();
    s.deps.yedektenGeriYukle = async () => { throw new Error('boom'); };
    const orig = console.warn; console.warn = () => {};
    try {
      for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    } finally { console.warn = orig; }
    assert.ok(s.logSends.some(p => /Geri yükleme başarısız/.test(p.embeds[0].data.description)));
  });

  await test('saldıran bot atılır (kick)', async () => {
    const s = scenario({ executorIsBot: true });
    for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.deepEqual(s.calls.map(c => c[0]), ['kick', 'restore']);
  });

  await test('guard kapalıysa hiçbir şey yapmaz', async () => {
    const s = scenario({ guardOn: false });
    for (let i = 0; i < 12; i++) { s.tick(1000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.calls.length, 0);
    assert.equal(s.logSends.length, 0);
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), false);
  });

  await test('botun kendi işlemleri (geri yükleme) sayılmaz; aynı olay iki kez sayılmaz', async () => {
    const s = scenario();
    for (let i = 0; i < 20; i++) await s.send(s.entry(AuditLogEvent.ChannelCreate, s.client.user.id));
    assert.equal(s.logSends.length, 0);

    const dup = s.entry(AuditLogEvent.ChannelDelete);
    for (let i = 0; i < 10; i++) await s.send(dup);
    assert.equal(s.logSends.length, 0, 'aynı entry ID tekrar sayılmamalı');
  });

  await test('dağıtık saldırı: 3 hesap x 2 silme -> uyarı + dondurma, ceza yok', async () => {
    const s = scenario();
    for (const who of [nextId(), nextId(), nextId()]) {
      for (let i = 0; i < 2; i++) { s.tick(500); await s.send(s.entry(AuditLogEvent.ChannelDelete, who)); }
    }
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);
    assert.equal(s.calls.length, 0);
    assert.ok(s.logSends.length >= 1);
  });

  await test('korumasistemleri kendi bloğunu koyduysa (byUs=false) yedek serbest bırakılmaz', async () => {
    const s = scenario();
    ayarKaydet(s.guildId, 'guardYedekBloke', true);
    for (let i = 0; i < 4; i++) { s.tick(1000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(ayarGetir(s.guildId, 'yikimOnlemeDondurma', null).byUs, false);
    s.tick(7 * 60 * 60 * 1000);
    assert.equal(s.instance.checkRelease(s.guild), 'yok');
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);
  });

  // ---------- açılış taraması ----------
  await test('açılış: bot kapalıyken kanalların yarısı silindiyse yedek yazılmadan dondurulur', async () => {
    const s = scenario();
    for (const c of s.channelsList.slice(0, 6)) s.guild.channels.cache.delete(c.id);
    s.instance.startup = s.instance.startupScan();
    await new Promise(r => setImmediate(r));
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);
    assert.equal(ayarGetir(s.guildId, 'yikimOnlemeArsiv', []).length, 1);
    assert.ok(s.logSends.length >= 1);
    assert.match(s.logSends[0].embeds[0].data.description, /kanal %40/);
  });

  await test('açılış: sunucu sağlıklıysa dokunmaz', async () => {
    const s = scenario();
    s.instance.startupScan();
    await new Promise(r => setImmediate(r));
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), false);
    assert.equal(s.logSends.length, 0);
  });

  await test('start(): clientReady dinleyicisi ve audit olayı kayıtlı', () => {
    const s = scenario();
    const interval = s.instance.start();
    assert.equal(typeof s.handlers.guildAuditLogEntryCreate, 'function');
    assert.equal(typeof s.once.clientReady, 'function');
    clearInterval(interval);
  });

  // ---------- serbest bırakma ----------
  await test('serbest bırakma: sakin + sağlıklıysa 30 dk sonra; eksikse 6 saate kadar dondurulmuş kalır', async () => {
    const s = scenario();
    for (let i = 0; i < 4; i++) { s.tick(1000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.instance.checkRelease(s.guild), 'bekliyor');

    // sağlıklı: kanallar yerinde
    s.tick(31 * 60 * 1000);
    assert.equal(s.instance.checkRelease(s.guild), 'serbest-saglikli');
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), false);

    // yeniden yıkım + eksik yapı
    for (let i = 0; i < 4; i++) { s.tick(1000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    for (const c of s.channelsList.slice(0, 6)) s.guild.channels.cache.delete(c.id);
    s.tick(31 * 60 * 1000);
    assert.equal(s.instance.checkRelease(s.guild), 'dondurulmus-eksik');
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);

    s.tick(6 * 60 * 60 * 1000);
    assert.equal(s.instance.checkRelease(s.guild), 'serbest-zorla');
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), false);
    assert.ok(ayarGetir(s.guildId, 'yikimOnlemeArsiv', []).length >= 1, 'sağlam yedek arşivde kalmalı');
  });

  // ---------- bot zayıflığı ----------
  await test('bot zayıflığı: ilk ölçüm sessiz, kötüleşme bir kez uyarılır, tekrar spam yok', async () => {
    const s = scenario();
    await s.instance.checkBotWeakness(s.guild); // taban çizgisi
    assert.equal(s.logSends.length, 0);

    // saldırgan botun üstüne yönetici rol koyar
    const evil = mkRole('Evil', 99, [P.Administrator]);
    s.guild.roles.cache.set(evil.id, evil);
    await s.instance.checkBotWeakness(s.guild);
    assert.equal(s.logSends.length, 1);
    assert.match(s.logSends[0].embeds[0].data.description, /Botun üstünde tehlikeli yetkili rol: Evil/);

    await s.instance.checkBotWeakness(s.guild);
    assert.equal(s.logSends.length, 1, 'aynı durum için tekrar uyarı gitmemeli');
  });

  await test('gelismis entegrasyon: audit olayı bot rolü değişimini izler', async () => {
    const s = scenario();
    await s.send(s.entry(AuditLogEvent.RoleUpdate)); // taban + sayaç
    const evil = mkRole('Evil2', 99, [P.Administrator]);
    s.guild.roles.cache.set(evil.id, evil);
    await s.send(s.entry(AuditLogEvent.RolePositionUpdate));
    assert.ok(s.logSends.some(p => /BOTUN KORUMA GÜCÜ ZAYIFLADI/.test(p.embeds[0].data.title)));
  });

  await test('bekleme sırasında yapan banlanırsa (korumasistemleri) yanlış MANUEL alarmı ve ikinci geri yükleme olmaz', async () => {
    let s;
    s = scenario({
      depsOverride: {
        actionDelayMs: 10,
        // Bekleme sırasında korumasistemleri.js yapanı banlar: üye artık sunucuda yok.
        sleep: async () => { s.guild.members.fetch = async () => { throw new Error('Unknown Member'); }; }
      }
    });
    for (let i = 0; i < 9; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    assert.equal(s.calls.length, 0);
    const texts = s.logSends.map(p => p.embeds[0].data.description).join('\n');
    assert.ok(!/MANUEL/.test(texts));
    assert.match(texts, /ek ceza gerekmedi/);
  });

  await test('GERÇEK korumasistemleri.js ile yükleme sırası: yıkım görülen sunucuda otomatik yedek iptal, sağlıklıda sürer', async () => {
    const EventEmitter = require('node:events');
    const sy = require('../services/sunucuYedek');
    const originalYedekAl = sy.yedekAl;
    const yedekCalls = [];
    sy.yedekAl = async guild => { yedekCalls.push(guild.id); return null; };

    try {
      const broken = scenario();
      const healthy = scenario();
      for (const c of broken.channelsList.slice(0, 6)) broken.guild.channels.cache.delete(c.id);

      const bus = new EventEmitter();
      const client = {
        user: { id: nextId() },
        on: (e, f) => bus.on(e, f),
        once: (e, f) => bus.once(e, f),
        isReady: () => false,
        channels: broken.client.channels,
        users: broken.client.users,
        guilds: { cache: new Collection([[broken.guildId, broken.guild], [healthy.guildId, healthy.guild]]) }
      };

      // index.js'teki sıra: yikim-onleme.js, sonra korumasistemleri.js
      const mine = yikim(client);
      const protectedGuard = require('../events/korumasistemleri');
      protectedGuard(client);

      bus.emit('clientReady');
      await new Promise(resolve => setTimeout(resolve, 30));

      assert.equal(ayarGetir(broken.guildId, 'guardYedekBloke', false), true);
      assert.ok(!yedekCalls.includes(broken.guildId), 'hasarlı sunucuda otomatik yedek alınmamalı (iyi yedek ezilmemeli)');
      assert.ok(yedekCalls.includes(healthy.guildId), 'sağlıklı sunucuda otomatik yedek devam etmeli');
      assert.equal(ayarGetir(broken.guildId, 'sunucuYedek', null).alinmaZamani, 'T0');
      clearInterval(mine);
    } finally {
      sy.yedekAl = originalYedekAl;
    }
  });

  // ---------- ikinci şans (diğer koruma katmanlarıyla koordinasyon) ----------
  const gated = () => {
    const gates = [];
    return { gates, sleep: () => new Promise(resolve => gates.push(resolve)), open: () => gates.splice(0).forEach(r => r()) };
  };

  await test('başka katman saldırganı banlayıp "bloke" diye geri yüklemeyi atlarsa, ikinci şans bir kez geri yükler', async () => {
    const g = gated();
    const s = scenario({ depsOverride: { sleep: g.sleep, secondChanceDelayMs: 30000 } });
    for (let i = 0; i < 4; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }

    // Diğer katman (örn. antinuke eşiği 5): saldırganı banlar; yedek donuk olduğu için kendisi geri yüklemez.
    assert.equal(ayarGetir(s.guildId, 'guardYedekBloke', false), true);
    s.guild.members.fetch = async () => { throw new Error('Unknown Member'); };
    for (const c of s.channelsList.slice(0, 5)) s.guild.channels.cache.delete(c.id);

    g.open();
    await Promise.all([...s.instance.pendingTasks]);

    assert.deepEqual(s.calls.map(c => c[0]), ['restore']);
    assert.match(s.restoreCalls[0], /ikinci şans/);
    assert.ok(s.logSends.some(p => /YIKIM SONRASI GERİ YÜKLEME/.test(p.embeds[0].data.title)));
  });

  await test('ikinci şans: bilinçli temizlik yapan yönetici hâlâ sunucudaysa kanallar GERİ GELMEZ', async () => {
    const g = gated();
    const s = scenario({ depsOverride: { sleep: g.sleep, secondChanceDelayMs: 30000 } });
    for (let i = 0; i < 4; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    for (const c of s.channelsList.slice(0, 5)) s.guild.channels.cache.delete(c.id); // yönetici 5 kanalı bilerek sildi

    g.open();
    await Promise.all([...s.instance.pendingTasks]);
    assert.equal(s.calls.length, 0);
    assert.equal(s.restoreCalls.length, 0);
  });

  await test('ikinci şans: diğer katman zaten geri yüklediyse (yapı sağlıklı) tekrar geri yüklemez', async () => {
    const g = gated();
    const s = scenario({ depsOverride: { sleep: g.sleep, secondChanceDelayMs: 30000 } });
    for (let i = 0; i < 4; i++) { s.tick(2000); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }
    s.guild.members.fetch = async () => { throw new Error('Unknown Member'); }; // banlandı
    // yapı eksilmedi/diğer katman geri yükledi: tüm kanallar yerinde

    g.open();
    await Promise.all([...s.instance.pendingTasks]);
    assert.equal(s.calls.length, 0);
  });

  await test('ikinci şans: saldırı kademesinde yapan başka katmanca gitmişse de çalışır, aynı sunucuda tekrar spamlamaz', async () => {
    const g = gated();
    const s = scenario({
      hasExecutor: false,
      depsOverride: { sleep: g.sleep, secondChanceDelayMs: 30000 }
    });
    for (const c of s.channelsList.slice(0, 6)) s.guild.channels.cache.delete(c.id);
    for (let i = 0; i < 12; i++) { s.tick(1500); await s.send(s.entry(AuditLogEvent.ChannelDelete)); }

    g.open();
    await Promise.all([...s.instance.pendingTasks]);
    assert.equal(s.calls.filter(c => c[0] === 'restore').length, 1, 'tek geri yükleme');
  });

  // ---------- kablolama ----------
  await test('index.js: yikim-onleme.js, korumasistemleri.js\'ten ÖNCE yüklenir; korumasistemleri.js\'e kod bağımlılığı yok', () => {
    const idx = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
    const a = idx.indexOf("'yikim-onleme.js'");
    const b = idx.indexOf("'korumasistemleri.js'");
    assert.ok(a > -1 && b > -1 && a < b);

    const src = fs.readFileSync(path.join(__dirname, '../events/yikim-onleme.js'), 'utf8');
    assert.ok(!/korumasistemleri/.test(src.replace(/\/\/.*$/gm, '')), 'korumasistemleri.js ile kod bağımlılığı olmamalı');
  });

  console.log(results.join('\n'));
  console.log(`✅ Yıkım önleme testleri geçti (${results.length} test).`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(0); // korumasistemleri.js kendi zamanlayıcılarını kurar; test sürecini kapat
})().catch(error => {
  console.error(error);
  process.exit(1);
});
