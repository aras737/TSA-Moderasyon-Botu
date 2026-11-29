'use strict';

// TMF | Yıkım Önleme
//
// events/korumasistemleri.js saniyede 5+ işlem arıyor; elle ve yavaş yapılan yıkımı (tek tek kanal
// silmek), birkaç hesaba bölünmüş saldırıyı ve bot kapalıyken yapılan yıkımı yakalayamaz. Bu modül
// korumalı dosyalara DOKUNMADAN ek bir katman sağlar:
//   - 60 sn / 10 dk kayan pencereler + sunucu geneli toplam sayaç
//   - ŞÜPHELİ: uyarı + otomatik yedeği dondur (sağlam yedek arşivlenir, hasarlı hâl üstüne yazılmaz)
//   - SALDIRI: yapanın tehlikeli rollerini al (bot ise at), sonra dondurulmuş yedekten eksikleri geri yükle
//   - Açılışta, bot kapalıyken olmuş yıkımı yedekten ÖNCE yakalayıp yedeği dondur
//   - Botun yetkisi/hiyerarşisi zayıflarsa uyar
// Sunucu sahibi ve BOT_OWNER_ID'ye ceza uygulanamaz/uygulanmaz; yalnızca uyarı gider.
// Yalnızca `guardAktif` açık sunucularda çalışır (/koruma ile).

const { AuditLogEvent, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { ayarGetir, ayarKaydet } = require('../utils/db');

const SHORT_WINDOW_MS = 60 * 1000;
const LONG_WINDOW_MS = 10 * 60 * 1000;

const SUSPECT = { shortTotal: 4, longTotal: 8, guildShortTotal: 6, guildMinActors: 2 };
const ATTACK = { shortDestructive: 8, longDestructive: 15 };

const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const ACTION_COOLDOWN_MS = 2 * 60 * 1000;
const BOT_WEAK_ALERT_COOLDOWN_MS = 30 * 60 * 1000;
const QUIET_RELEASE_MS = 30 * 60 * 1000;
const FORCE_RELEASE_MS = 6 * 60 * 60 * 1000;
const REALERT_FROZEN_MS = 3 * 60 * 60 * 1000;
const HEALTHY_RATIO = 0.9;
const STARTUP_DEFICIT_RATIO = 0.7;
const STARTUP_MIN_CHANNELS = 8;
const ARCHIVE_LIMIT = 3;
const QUARANTINE_LOG_LIMIT = 20;
const ACTION_DELAY_MS = 3000;
const RELEASE_CHECK_MS = 5 * 60 * 1000;
const SECOND_CHANCE_DELAY_MS = 30 * 1000;
const RESTORE_COOLDOWN_MS = 10 * 60 * 1000;

// Yıkıcı işlemler (ağırlık 1).
const DESTRUCTIVE = new Map([
  [AuditLogEvent.ChannelDelete, 'Kanal silme'],
  [AuditLogEvent.RoleDelete, 'Rol silme'],
  [AuditLogEvent.MemberBanAdd, 'Üye banlama'],
  [AuditLogEvent.MemberKick, 'Üye atma'],
  [AuditLogEvent.MemberPrune, 'Toplu üye temizleme'],
  [AuditLogEvent.WebhookDelete, 'Webhook silme'],
  [AuditLogEvent.EmojiDelete, 'Emoji silme'],
  [AuditLogEvent.StickerDelete, 'Çıkartma silme'],
  [AuditLogEvent.AutoModerationRuleDelete, 'Otomatik moderasyon kuralı silme']
]);

// Hasar verebilecek ama tek başına yıkım sayılmayan işlemler (kısmi ağırlık, ceza tetiklemez).
const DAMAGING = new Map([
  [AuditLogEvent.ChannelUpdate, ['Kanal düzenleme', 0.5]],
  [AuditLogEvent.ChannelOverwriteUpdate, ['Kanal izni değiştirme', 0.5]],
  [AuditLogEvent.ChannelOverwriteDelete, ['Kanal izni silme', 0.5]],
  [AuditLogEvent.RoleUpdate, ['Rol/izin düzenleme', 0.5]],
  [AuditLogEvent.GuildUpdate, ['Sunucu ayarı değiştirme', 0.5]],
  [AuditLogEvent.ChannelCreate, ['Kanal oluşturma', 0.25]],
  [AuditLogEvent.RoleCreate, ['Rol oluşturma', 0.25]]
]);

const BOT_WATCH_ACTIONS = new Set([
  AuditLogEvent.RoleUpdate,
  AuditLogEvent.RolePositionUpdate,
  AuditLogEvent.MemberRoleUpdate,
  AuditLogEvent.RoleCreate,
  AuditLogEvent.RoleDelete
]);

const DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ManageWebhooks
];

const BOT_REQUIRED_PERMISSIONS = [
  ['Denetim Kaydını Görüntüle', PermissionFlagsBits.ViewAuditLog],
  ['Üyeleri Yasakla', PermissionFlagsBits.BanMembers],
  ['Rolleri Yönet', PermissionFlagsBits.ManageRoles],
  ['Kanalları Yönet', PermissionFlagsBits.ManageChannels]
];

// ---------------------------------------------------------------------------
// Saf yardımcılar (test edilebilir)
// ---------------------------------------------------------------------------

function createTracker() {
  const byActor = new Map();
  const byGuild = new Map();

  function prune(list, now) {
    while (list.length > 0 && now - list[0].t >= LONG_WINDOW_MS) list.shift();
  }

  return {
    record(guildId, actorId, weight, destructive, now = Date.now()) {
      const actorKey = `${guildId}:${actorId}`;
      const actorList = byActor.get(actorKey) || [];
      const guildList = byGuild.get(guildId) || [];
      prune(actorList, now);
      prune(guildList, now);

      actorList.push({ t: now, w: weight, d: destructive });
      guildList.push({ t: now, w: weight, a: actorId });
      byActor.set(actorKey, actorList);
      byGuild.set(guildId, guildList);

      const counts = {
        shortTotal: 0, longTotal: 0, shortDestructive: 0, longDestructive: 0,
        guildShortTotal: 0, guildShortActors: 0
      };
      for (const item of actorList) {
        counts.longTotal += item.w;
        if (item.d) counts.longDestructive += item.w;
        if (now - item.t < SHORT_WINDOW_MS) {
          counts.shortTotal += item.w;
          if (item.d) counts.shortDestructive += item.w;
        }
      }
      const actors = new Set();
      for (const item of guildList) {
        if (now - item.t < SHORT_WINDOW_MS) {
          counts.guildShortTotal += item.w;
          actors.add(item.a);
        }
      }
      counts.guildShortActors = actors.size;
      return counts;
    },

    sweep(now = Date.now()) {
      for (const [key, list] of byActor) {
        prune(list, now);
        if (list.length === 0) byActor.delete(key);
      }
      for (const [key, list] of byGuild) {
        prune(list, now);
        if (list.length === 0) byGuild.delete(key);
      }
    },

    size() {
      return byActor.size + byGuild.size;
    }
  };
}

function classify(counts) {
  if (counts.shortDestructive >= ATTACK.shortDestructive || counts.longDestructive >= ATTACK.longDestructive) {
    return 'attack';
  }
  if (
    counts.shortTotal >= SUSPECT.shortTotal ||
    counts.longTotal >= SUSPECT.longTotal ||
    (counts.guildShortTotal >= SUSPECT.guildShortTotal && counts.guildShortActors >= SUSPECT.guildMinActors)
  ) {
    return 'suspect';
  }
  return 'none';
}

// Yedekteki kanal/rollerin ne kadarı hâlâ sunucuda (ID ya da ad+tür eşleşmesiyle).
function healthRatio(backup, guild) {
  const channels = Array.isArray(backup?.kanallar) ? backup.kanallar : [];
  const roles = Array.isArray(backup?.roller) ? backup.roller : [];
  const channelCache = guild.channels.cache;
  const roleCache = guild.roles.cache;

  let missingChannels = 0;
  for (const snapshot of channels) {
    const name = snapshot.name || snapshot.ad;
    const type = snapshot.type ?? snapshot.tip;
    const present = (snapshot.id && channelCache.has(snapshot.id)) ||
      channelCache.some(channel => channel.name === name && channel.type === type);
    if (!present) missingChannels++;
  }

  let missingRoles = 0;
  for (const snapshot of roles) {
    const name = snapshot.name || snapshot.ad;
    const present = (snapshot.id && roleCache.has(snapshot.id)) ||
      roleCache.some(role => role.name === name && !role.managed);
    if (!present) missingRoles++;
  }

  const channelRatio = channels.length === 0 ? 1 : 1 - missingChannels / channels.length;
  const roleRatio = roles.length === 0 ? 1 : 1 - missingRoles / roles.length;
  return {
    channels: channelRatio,
    roles: roleRatio,
    min: Math.min(channelRatio, roleRatio),
    backupChannels: channels.length,
    backupRoles: roles.length,
    missingChannels,
    missingRoles
  };
}

function isDangerousRole(role) {
  return DANGEROUS_PERMISSIONS.some(permission => role.permissions.has(permission));
}

function isValidSnowflake(value) {
  return /^\d{17,20}$/.test(String(value || ''));
}

// ---------------------------------------------------------------------------
// Modül
// ---------------------------------------------------------------------------

function olustur(client, deps = {}) {
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const actionDelayMs = deps.actionDelayMs ?? ACTION_DELAY_MS;
  const secondChanceDelayMs = deps.secondChanceDelayMs ?? SECOND_CHANCE_DELAY_MS;
  const getRestore = () => deps.yedektenGeriYukle || require('../services/sunucuYedek').yedektenGeriYukle;

  const tracker = createTracker();
  const seenEntries = new Map();
  const alertAt = new Map(); // `${guildId}:${tier}` -> ms
  const actingGuilds = new Set();
  const lastActionAt = new Map();
  const lastActivityAt = new Map(); // guildId -> ms
  const botWeakSignature = new Map(); // guildId -> imza
  const botWeakAlertAt = new Map();
  const lastRestoreAt = new Map();
  const secondChanceAt = new Map();
  const pendingTasks = new Set(); // test ve kapanış için bekleyen ikinci-şans görevleri

  const guardOpen = guildId => ayarGetir(guildId, 'guardAktif', false) === true;
  const trustedId = () => (process.env.BOT_OWNER_ID || '').trim();
  const isTrusted = (guild, userId) => userId === guild.ownerId || (isValidSnowflake(trustedId()) && userId === trustedId());

  // --- Yedek dondurma / arşiv ---------------------------------------------

  function archiveBackup(guildId, backup) {
    if (!backup || !backup.alinmaZamani) return false;
    const archive = ayarGetir(guildId, 'yikimOnlemeArsiv', []);
    const list = Array.isArray(archive) ? archive : [];
    if (list.some(item => item.alinmaZamani === backup.alinmaZamani)) return false;
    list.unshift({ alinmaZamani: backup.alinmaZamani, arsivZamani: new Date(now()).toISOString(), backup });
    ayarKaydet(guildId, 'yikimOnlemeArsiv', list.slice(0, ARCHIVE_LIMIT));
    return true;
  }

  // Yedeği dondurur; zaten donduruluysa false döner.
  function freezeBackup(guildId, reason) {
    const existing = ayarGetir(guildId, 'yikimOnlemeDondurma', null);
    if (existing) {
      // Zaten kayıtlı: saldırı boyunca her olayda diske yeniden yazma.
      lastActivityAt.set(guildId, now());
      return { frozen: false, archived: false };
    }

    const backup = ayarGetir(guildId, 'sunucuYedek', null);
    const archived = archiveBackup(guildId, backup);
    const alreadyBlocked = ayarGetir(guildId, 'guardYedekBloke', false) === true;
    ayarKaydet(guildId, 'guardYedekBloke', true);
    ayarKaydet(guildId, 'yikimOnlemeDondurma', {
      since: now(),
      lastActivityAt: now(),
      byUs: !alreadyBlocked,
      reason
    });
    lastActivityAt.set(guildId, now());
    return { frozen: true, archived, hadBackup: Boolean(backup) };
  }

  function releaseFreeze(guildId) {
    ayarKaydet(guildId, 'guardYedekBloke', false);
    ayarKaydet(guildId, 'yikimOnlemeDondurma', null);
    lastActivityAt.delete(guildId);
  }

  // Dondurma kaydını denetler: sakinse ve yapı sağlıklıysa (ya da 6 saat geçtiyse) serbest bırakır.
  function checkRelease(guild) {
    const record = ayarGetir(guild.id, 'yikimOnlemeDondurma', null);
    if (!record || record.byUs !== true) return 'yok';

    const last = lastActivityAt.get(guild.id) ?? record.lastActivityAt ?? record.since ?? 0;
    const quiet = now() - last;
    if (quiet < QUIET_RELEASE_MS) return 'bekliyor';

    const backup = ayarGetir(guild.id, 'sunucuYedek', null);
    const health = backup ? healthRatio(backup, guild) : { min: 1 };

    if (health.min >= HEALTHY_RATIO) {
      releaseFreeze(guild.id);
      return 'serbest-saglikli';
    }
    if (quiet >= FORCE_RELEASE_MS) {
      archiveBackup(guild.id, backup);
      releaseFreeze(guild.id);
      return 'serbest-zorla';
    }
    return 'dondurulmus-eksik';
  }

  // --- Bildirim -------------------------------------------------------------

  function adminRoles(guild) {
    return guild.roles.cache.filter(role =>
      role.id !== guild.id && !role.managed && role.permissions.has(PermissionFlagsBits.Administrator)
    );
  }

  async function notify(guild, embed, { pingAdmins }) {
    const sent = { log: false, owner: false, botOwner: false };

    const logId = ayarGetir(guild.id, 'logKanal', null);
    if (logId) {
      try {
        const channel = await client.channels.fetch(logId);
        if (channel?.isTextBased?.()) {
          const roles = pingAdmins ? adminRoles(guild) : null;
          await channel.send({
            content: roles && roles.size > 0 ? roles.map(role => role.toString()).join(' ') : undefined,
            embeds: [embed],
            allowedMentions: { roles: roles ? roles.map(role => role.id) : [] }
          });
          sent.log = true;
        }
      } catch (error) {
        console.warn(`[YIKIM-ONLEME] Log kanalına yazılamadı (${logId}): ${error?.message || error}`);
      }
    }

    try {
      const owner = await guild.fetchOwner();
      await owner.send({ embeds: [embed] });
      sent.owner = true;
    } catch (error) {
      console.warn(`[YIKIM-ONLEME] Sunucu sahibine DM gönderilemedi (${guild.id}): ${error?.message || error}`);
    }

    const botOwnerId = trustedId();
    if (isValidSnowflake(botOwnerId) && botOwnerId !== guild.ownerId) {
      try {
        const user = await client.users.fetch(botOwnerId);
        await user.send({ embeds: [embed] });
        sent.botOwner = true;
      } catch (error) {
        console.warn(`[YIKIM-ONLEME] BOT_OWNER_ID'ye DM gönderilemedi: ${error?.message || error}`);
      }
    }

    return sent;
  }

  function cooldownOk(map, key, ms) {
    const last = map.get(key);
    if (last !== undefined && now() - last < ms) return false;
    map.set(key, now());
    return true;
  }

  function buildEmbed({ tier, guild, executorId, label, counts, freeze, action, restore, health }) {
    const attack = tier === 'attack';
    const lines = [
      `**Yapan:** <@${executorId}> (\`${executorId}\`)`,
      `**Son işlem:** ${label}`,
      `**Sayaç:** 60 sn → ${counts.shortTotal} (yıkıcı ${counts.shortDestructive}) · 10 dk → ${counts.longTotal} (yıkıcı ${counts.longDestructive})` +
        (counts.guildShortActors > 1 ? ` · sunucu geneli 60 sn → ${counts.guildShortTotal} (${counts.guildShortActors} hesap)` : '')
    ];

    const measures = [];
    if (freeze?.frozen) {
      measures.push(freeze.archived ? 'Otomatik yedek donduruldu, sağlam yedek arşivlendi.' : 'Otomatik yedek donduruldu.');
    } else if (freeze) {
      measures.push('Otomatik yedek zaten donduruluydu.');
    }
    if (action) measures.push(action);
    if (restore) measures.push(restore);
    if (measures.length > 0) lines.push(`**Alınan önlem:** ${measures.join(' ')}`);

    if (health && health.backupChannels > 0) {
      lines.push(
        `**Yapı sağlığı:** kanal %${Math.round(health.channels * 100)} (${health.missingChannels} eksik) · ` +
        `rol %${Math.round(health.roles * 100)} (${health.missingRoles} eksik)`
      );
    }

    lines.push(
      attack
        ? '\n**Sonraki adım:** Denetim Kaydı\'ndan yapanı doğrula. Yanlış alarmsa alınan rolleri geri ver ve `/koruma yedek-al` ile yedeği serbest bırak.'
        : '\n**Sonraki adım:** Denetim Kaydı\'nı kontrol et. Sorun yoksa `/koruma yedek-al` ile yedeği serbest bırak; yoksa otomatik yedek sakinlik sonrası kendiliğinden devam eder.'
    );

    return new EmbedBuilder()
      .setTitle(attack ? '🚨 TMF | YIKIM SALDIRISI ENGELLENİYOR' : '⚠️ TMF | ŞÜPHELİ YIKIM ETKİNLİĞİ')
      .setDescription(lines.join('\n').slice(0, 3900))
      .setColor(attack ? '#960018' : '#e67e22')
      .setFooter({ text: guild.name || 'TMF' })
      .setTimestamp(new Date(now()));
  }

  // --- Müdahale ------------------------------------------------------------

  async function intervene(guild, executorId) {
    if (isTrusted(guild, executorId)) {
      return { action: 'Yapan sunucu sahibi/güvenilen hesap olduğu için otomatik ceza uygulanamaz; YALNIZCA uyarı.', neutralized: false };
    }

    let member = await guild.members.fetch(executorId).catch(() => null);
    if (!member) {
      return { action: 'Yapan sunucuda değil (banlanmış/ayrılmış); ek ceza gerekmedi.', neutralized: false, alreadyGone: true };
    }

    // Hızlı saldırıda korumasistemleri.js yapanı bu arada banlamış olabilir: beklemeden sonra üyeyi
    // yeniden al ki yanlış "manuel müdahale" alarmı verilmesin ve ikinci kez ceza/geri yükleme yapılmasın.
    if (actionDelayMs > 0) {
      await sleep(actionDelayMs);
      const fresh = await guild.members.fetch(executorId).catch(() => null);
      if (!fresh) {
        return { action: 'Yapan sunucuda değil (banlanmış/ayrılmış); ek ceza gerekmedi.', neutralized: false, alreadyGone: true };
      }
      member = fresh;
    }

    if (member.user?.bot) {
      try {
        await member.kick('TMF Yıkım Önleme: yıkım saldırısı');
        return { action: `Saldıran bot sunucudan atıldı (<@${executorId}>).`, neutralized: true };
      } catch (error) {
        return { action: `Saldıran bot atılamadı: ${error?.message || error}. MANUEL müdahale gerekli.`, neutralized: false };
      }
    }

    const targets = member.roles.cache.filter(role => role.id !== guild.id && !role.managed && isDangerousRole(role));
    if (targets.size === 0) {
      return { action: 'Yapanın tehlikeli yetkili rolü yok; rol alınamadı (kanal bazlı yetki olabilir). MANUEL kontrol gerekli.', neutralized: false };
    }

    const roleIds = [...targets.keys()];
    const roleNames = targets.map(role => role.name).join(', ');
    try {
      await member.roles.remove(roleIds, 'TMF Yıkım Önleme: yıkım saldırısı');
      const log = ayarGetir(guild.id, 'yikimOnlemeKarantina', []);
      const list = Array.isArray(log) ? log : [];
      list.unshift({ userId: executorId, roleIds, at: new Date(now()).toISOString() });
      ayarKaydet(guild.id, 'yikimOnlemeKarantina', list.slice(0, QUARANTINE_LOG_LIMIT));
      return { action: `Tehlikeli roller alındı: ${roleNames}.`, neutralized: true };
    } catch (error) {
      return {
        action: `Roller alınamadı (${error?.message || error}); bot rolü yapanın rolünün altında olabilir. MANUEL müdahale gerekli.`,
        neutralized: false
      };
    }
  }


  // Geri yüklemeyi tek yerden çalıştırır (aynı sunucuda eşzamanlı çift çalışmayı ve sık tekrarı engeller).
  async function runRestore(guild, reason) {
    if (actingGuilds.has(guild.id)) return { skipped: 'meşgul' };
    if (!cooldownOk(lastRestoreAt, guild.id, RESTORE_COOLDOWN_MS)) return { skipped: 'yakın zamanda yapıldı' };

    actingGuilds.add(guild.id);
    try {
      const restore = await getRestore()(guild, reason);
      return {
        text: restore?.calisti
          ? `Dondurulmuş yedekten ${restore.roller} rol, ${restore.kanallar} kanal geri yüklendi.`
          : `Geri yükleme yapılamadı${restore?.hata ? ` (${restore.hata})` : ''}.`
      };
    } catch (error) {
      console.warn(`[YIKIM-ONLEME] Geri yükleme başarısız (${guild.id}): ${error?.message || error}`);
      return { text: 'Geri yükleme başarısız oldu; log\'lara bak.' };
    } finally {
      actingGuilds.delete(guild.id);
    }
  }

  // Saldırgan başka bir katman (korumasistemleri/antinuke/destructive-guard) tarafından zaten etkisizleştirildiyse
  // ve yapı hâlâ eksikse, o katmanlar işini bitirdikten sonra bir kez geri yüklemeyi dene. Dondurulmuş yedek
  // bazı katmanlarda "bloke" sayılıp geri yükleme atlanabildiği için bu, boşlukta kalmayı önler.
  function scheduleSecondChance(guild, executorId, { onlyIfGone = false } = {}) {
    const task = (async () => {
      await sleep(secondChanceDelayMs);

      // Şüpheli kademede yalnızca yapan sunucudan GİTTİYSE (başka katman banladı/attı) geri yükle;
      // hâlâ sunucudaki bir yönetici bilinçli temizlik yapıyor olabilir, kanalları geri getirme.
      if (onlyIfGone) {
        const stillThere = await guild.members.fetch(executorId).catch(() => null);
        if (stillThere) return;
      }

      const backup = ayarGetir(guild.id, 'sunucuYedek', null);
      if (!backup) return;

      const health = healthRatio(backup, guild);
      if (health.min >= HEALTHY_RATIO) return; // diğer katman zaten geri yükledi

      const result = await runRestore(guild, 'TMF Yıkım Önleme: ikinci şans geri yükleme');
      if (!result.text) return;

      const embed = new EmbedBuilder()
        .setTitle('♻️ TMF | YIKIM SONRASI GERİ YÜKLEME')
        .setDescription(
          `**Yapan:** <@${executorId}> başka bir koruma katmanı tarafından etkisizleştirilmişti, yapı hâlâ yedekten eksikti ` +
          `(kanal %${Math.round(health.channels * 100)}, rol %${Math.round(health.roles * 100)}).\n**Sonuç:** ${result.text}`
        )
        .setColor('#2ecc71')
        .setFooter({ text: guild.name || 'TMF' })
        .setTimestamp(new Date(now()));
      await notify(guild, embed, { pingAdmins: false });
    })()
      .catch(error => console.warn(`[YIKIM-ONLEME] İkinci şans geri yükleme hatası (${guild.id}): ${error?.message || error}`))
      .finally(() => pendingTasks.delete(task));
    pendingTasks.add(task);
    return task;
  }

  async function handleTier(guild, executorId, tier, counts, label) {
    const freeze = freezeBackup(guild.id, `${tier}:${label}`);
    const backup = ayarGetir(guild.id, 'sunucuYedek', null);
    const health = backup ? healthRatio(backup, guild) : null;

    let action = null;
    let restoreText = null;

    if (tier === 'attack' && !actingGuilds.has(guild.id) && cooldownOk(lastActionAt, guild.id, ACTION_COOLDOWN_MS)) {
      const result = await intervene(guild, executorId);
      action = result.action;

      if (result.neutralized) {
        const restore = await runRestore(guild, 'TMF Yıkım Önleme: saldırı sonrası geri yükleme');
        restoreText = restore.text || null;
      } else if (result.alreadyGone) {
        scheduleSecondChance(guild, executorId);
        restoreText = `Diğer koruma katmanları işini bitirdikten ${Math.round(secondChanceDelayMs / 1000)} sn sonra yapı hâlâ eksikse geri yükleme denenecek.`;
      }
    }

    if (tier === 'suspect' && !isTrusted(guild, executorId) &&
        cooldownOk(secondChanceAt, `${guild.id}:${executorId}`, ACTION_COOLDOWN_MS)) {
      scheduleSecondChance(guild, executorId, { onlyIfGone: true });
    }

    if (cooldownOk(alertAt, `${guild.id}:${tier}`, ALERT_COOLDOWN_MS)) {
      const embed = buildEmbed({ tier, guild, executorId, label, counts, freeze, action, restore: restoreText, health });
      await notify(guild, embed, { pingAdmins: true });
    }
  }

  // --- Olaylar --------------------------------------------------------------

  async function onAuditEntry(entry, guild) {
    try {
      if (!entry || !guild || !entry.id) return;

      if (BOT_WATCH_ACTIONS.has(entry.action)) await checkBotWeakness(guild);

      const destructiveLabel = DESTRUCTIVE.get(entry.action);
      const damaging = DAMAGING.get(entry.action);
      if (!destructiveLabel && !damaging) return;

      const executorId = entry.executorId || entry.executor?.id;
      if (!executorId || executorId === client.user?.id) return;
      if (!guardOpen(guild.id)) return;

      if (seenEntries.has(entry.id)) return;
      seenEntries.set(entry.id, now());

      let weight = damaging ? damaging[1] : 1;
      if (entry.action === AuditLogEvent.MemberPrune) {
        weight = Math.max(1, Math.min(5, Number(entry.extra?.membersRemoved || 1)));
      }
      const label = destructiveLabel || damaging[0];

      const counts = tracker.record(guild.id, executorId, weight, Boolean(destructiveLabel), now());
      const tier = classify(counts);
      if (tier === 'none') return;

      await handleTier(guild, executorId, tier, counts, label);
    } catch (error) {
      console.error('[YIKIM-ONLEME] Denetim olayı işlenemedi:', error);
    }
  }

  async function checkBotWeakness(guild) {
    if (!guardOpen(guild.id)) return;
    const me = guild.members?.me;
    const problems = [];

    if (!me) {
      problems.push('Bot üye kaydı alınamadı');
    } else {
      if (!me.permissions.has(PermissionFlagsBits.Administrator)) {
        for (const [name, flag] of BOT_REQUIRED_PERMISSIONS) {
          if (!me.permissions.has(flag)) problems.push(`Bot izni eksik: ${name}`);
        }
      }
      const botTop = me.roles?.highest?.position ?? 0;
      const above = guild.roles.cache
        .filter(role => role.id !== guild.id && !role.managed && role.position >= botTop && isDangerousRole(role) && !me.roles.cache.has(role.id))
        .map(role => role.name)
        .slice(0, 3);
      if (above.length > 0) problems.push(`Botun üstünde tehlikeli yetkili rol: ${above.join(', ')}`);
    }

    const signature = problems.slice().sort().join('|');
    const previous = botWeakSignature.get(guild.id);
    botWeakSignature.set(guild.id, signature);

    // İlk ölçüm yalnızca taban çizgisi; sadece DEĞİŞİM ve kötüleşme uyarılır.
    if (previous === undefined || signature === previous || problems.length === 0) return;
    if (!cooldownOk(botWeakAlertAt, guild.id, BOT_WEAK_ALERT_COOLDOWN_MS)) return;

    const embed = new EmbedBuilder()
      .setTitle('⚠️ TMF | BOTUN KORUMA GÜCÜ ZAYIFLADI')
      .setDescription(
        problems.map(problem => `• ${problem}`).join('\n') +
        '\n\nBu durumda bot yıkım yapan kişiyi cezalandıramayabilir. Bot rolünü en üste taşıyıp eksik izinleri geri ver.'
      )
      .setColor('#e67e22')
      .setFooter({ text: guild.name || 'TMF' })
      .setTimestamp(new Date(now()));
    await notify(guild, embed, { pingAdmins: true });
  }

  // Bot kapalıyken olmuş yıkımı, otomatik yedek hasarlı hâli yazmadan ÖNCE yakala.
  function startupScan() {
    for (const guild of client.guilds.cache.values()) {
      try {
        if (!guardOpen(guild.id)) continue;
        if (ayarGetir(guild.id, 'guardYedekBloke', false) === true) continue;

        const backup = ayarGetir(guild.id, 'sunucuYedek', null);
        if (!backup || !Array.isArray(backup.kanallar) || backup.kanallar.length < STARTUP_MIN_CHANNELS) continue;

        const health = healthRatio(backup, guild);
        if (health.channels >= STARTUP_DEFICIT_RATIO && health.roles >= STARTUP_DEFICIT_RATIO) continue;

        // Senkron: korumasistemleri.js'in ilk yedeği, kayıt anında bu bayrağı görüp iptal eder.
        const freeze = freezeBackup(guild.id, 'acilis-eksiklik');
        const embed = new EmbedBuilder()
          .setTitle('🚨 TMF | BOT KAPALIYKEN YIKIM TESPİT EDİLDİ')
          .setDescription(
            `Son yedeğe göre sunucuda belirgin eksiklik var: kanal %${Math.round(health.channels * 100)} ` +
            `(${health.missingChannels} eksik), rol %${Math.round(health.roles * 100)} (${health.missingRoles} eksik).\n` +
            `**Alınan önlem:** ${freeze.archived ? 'Sağlam yedek arşivlendi ve ' : ''}otomatik yedek donduruldu; hasarlı hâl yedeğin üstüne yazılmayacak.\n\n` +
            '**Sonraki adım:** Denetim Kaydı\'nı kontrol et. Eksiklik bilinçliyse `/koruma yedek-al` ile yedeği yenile.'
          )
          .setColor('#960018')
          .setFooter({ text: guild.name || 'TMF' })
          .setTimestamp(new Date(now()));
        void notify(guild, embed, { pingAdmins: true });
      } catch (error) {
        console.error(`[YIKIM-ONLEME] Açılış taraması başarısız (${guild?.id}):`, error);
      }
    }
  }

  function periodic() {
    const current = now();
    tracker.sweep(current);
    for (const [id, at] of seenEntries) {
      if (current - at > LONG_WINDOW_MS) seenEntries.delete(id);
    }

    for (const guild of client.guilds.cache.values()) {
      try {
        const result = checkRelease(guild);
        if (result === 'dondurulmus-eksik' && cooldownOk(alertAt, `${guild.id}:frozen`, REALERT_FROZEN_MS)) {
          const backup = ayarGetir(guild.id, 'sunucuYedek', null);
          const health = backup ? healthRatio(backup, guild) : null;
          const embed = new EmbedBuilder()
            .setTitle('⏸️ TMF | OTOMATİK YEDEK DONDURULMUŞ')
            .setDescription(
              'Yıkım şüphesi sonrası otomatik yedek donduruldu ve sunucu hâlâ yedekten eksik.' +
              (health ? ` (kanal %${Math.round(health.channels * 100)}, rol %${Math.round(health.roles * 100)})` : '') +
              '\nEksiklik bilinçliyse `/koruma yedek-al` ile yedeği yenile. Yoksa 6 saat sakinlikten sonra yedek kendiliğinden devam eder (sağlam yedek arşivde saklanır).'
            )
            .setColor('#e67e22')
            .setFooter({ text: guild.name || 'TMF' })
            .setTimestamp(new Date(current));
          void notify(guild, embed, { pingAdmins: false });
        }
      } catch (error) {
        console.error(`[YIKIM-ONLEME] Dondurma denetimi başarısız (${guild?.id}):`, error);
      }
    }
  }

  function start() {
    client.on('guildAuditLogEntryCreate', (entry, guild) => { void onAuditEntry(entry, guild); });

    if (client.isReady?.()) startupScan();
    else client.once('clientReady', startupScan);

    const interval = setInterval(periodic, RELEASE_CHECK_MS);
    interval.unref?.();
    return interval;
  }

  return { start, onAuditEntry, startupScan, periodic, checkRelease, freezeBackup, checkBotWeakness, tracker, pendingTasks };
}

function register(client) {
  const instance = olustur(client);
  instance.start();
  return instance;
}

module.exports = register;
module.exports.olustur = olustur;
module.exports.createTracker = createTracker;
module.exports.classify = classify;
module.exports.healthRatio = healthRatio;
module.exports.isDangerousRole = isDangerousRole;
module.exports.THRESHOLDS = { SUSPECT, ATTACK, SHORT_WINDOW_MS, LONG_WINDOW_MS };
