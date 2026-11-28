'use strict';

// Gözlemlenebilirlik ve sessiz hata düzeltmeleri: güvenli log gönderimi, timeout sonucu,
// /health bilgi sızıntısı ve geri alma silmelerinin loglanması.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmf-observability-'));
process.env.DATA_DIR = tmpDir;

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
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

function captureWarn(fn) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => lines.push(args.join(' '));
  return Promise.resolve()
    .then(fn)
    .then(value => ({ value, lines }))
    .finally(() => { console.warn = original; });
}

(async () => {
  const health = require('../utils/health');
  const gelismis = require('../events/gelismislog');

  // ---------- /health ----------
  await test('health: herkese açık yanıt yalnızca ok/process/discord içerir', () => {
    const payload = health.buildHealthPayload({
      ready: true, botTag: 'TMF#0001', commandCount: 18, commandsRegistered: true,
      guildCount: 7, shardCount: 1, memoryMb: 120, uptimeSeconds: 99, detailed: false
    });
    assert.deepEqual(Object.keys(payload).sort(), ['discord', 'ok', 'process']);
    assert.equal(payload.discord, 'ready');
    assert.equal(health.buildHealthPayload({ ready: false, detailed: false }).discord, 'connecting');
  });

  await test('health: yetkili istekte eski ayrıntılı alanlar korunur', () => {
    const payload = health.buildHealthPayload({
      ready: true, botTag: 'TMF#0001', commandCount: 18, commandsRegistered: true,
      guildCount: 7, shardCount: 1, memoryMb: 120, uptimeSeconds: 99, detailed: true
    });
    for (const key of ['bot', 'commands', 'commandsRegistered', 'guilds', 'shards', 'memoryMb', 'uptimeSeconds']) {
      assert.ok(key in payload, `${key} eksik`);
    }
    assert.equal(payload.bot, 'TMF#0001');
  });

  await test('ready: herkese açık yanıt yalnızca ok/status, ayrıntı yetkiyle', () => {
    const open = health.buildReadyPayload({ ready: false, detailed: false });
    assert.deepEqual(Object.keys(open).sort(), ['ok', 'status']);
    assert.equal(open.ok, false);
    const detail = health.buildReadyPayload({ ready: true, botTag: 'TMF#0001', commandCount: 18, commandsRegistered: true, guildCount: 7, detailed: true });
    assert.equal(detail.guilds, 7);
    assert.equal(detail.bot, 'TMF#0001');
  });

  await test('health: token karşılaştırması güvenli (boş/yanlış/uzunluk farkı/tür hatası)', () => {
    assert.equal(health.isHealthAuthorized('abc', 'abc'), true);
    assert.equal(health.isHealthAuthorized('abd', 'abc'), false);
    assert.equal(health.isHealthAuthorized('abcd', 'abc'), false);
    assert.equal(health.isHealthAuthorized('', ''), false);
    assert.equal(health.isHealthAuthorized('x', undefined), false);
    assert.equal(health.isHealthAuthorized(undefined, 'abc'), false);
    assert.equal(health.isHealthAuthorized(['abc'], 'abc'), false);
  });

  await test('index.js: /health ve /ready açık yolları ayrıntıyı yalnızca yetkiyle verir', () => {
    const src = read('index.js');
    assert.match(src, /buildHealthPayload\(/);
    assert.match(src, /buildReadyPayload\(/);
    assert.match(src, /isHealthAuthorized\(/);
    const route = src.slice(src.indexOf("app.get('/health'"), src.indexOf('const server = app.listen'));
    assert.ok(!/memoryMb|client\.user\.tag|guilds\.cache\.size/.test(route), 'rota içinde ham ayrıntı kalmış');
  });

  // ---------- gelismislog: güvenli log + timeout ----------
  await test('guvenliLogGonder: başarıda mesajı döner, hata fırlatmaz', async () => {
    const ch = { id: 'c1', guildId: 'g1', send: async p => ({ sent: p }) };
    assert.deepEqual(await gelismis.guvenliLogGonder(ch, { embeds: [] }), { sent: { embeds: [] } });
  });

  await test('guvenliLogGonder: hata yutulmaz — uyarı loglanır, aynı kanal için 5 dk içinde tekrar edilmez', async () => {
    gelismis._logUyariSifirla();
    const ch = { id: 'c2', guildId: 'g2', send: async () => { throw new Error('Missing Access'); } };
    const { value, lines } = await captureWarn(async () => {
      const a = await gelismis.guvenliLogGonder(ch, { embeds: [] }, 1000);
      const b = await gelismis.guvenliLogGonder(ch, { embeds: [] }, 2000);
      const c = await gelismis.guvenliLogGonder(ch, { embeds: [] }, 1000 + 5 * 60 * 1000 + 1);
      return [a, b, c];
    });
    assert.deepEqual(value, [null, null, null]);
    assert.equal(lines.length, 2);
    assert.match(lines[0], /c2/);
    assert.match(lines[0], /Missing Access/);
  });

  await test('zamanAsimiUygula: başarıda true; hatada false ve uyarı', async () => {
    const ok = { id: 'u1', timeout: async () => ({}) };
    assert.equal(await gelismis.zamanAsimiUygula(ok, 1000, 'Spam'), true);

    const bad = { id: 'u2', timeout: async () => { throw new Error('Missing Permissions'); } };
    const { value, lines } = await captureWarn(() => gelismis.zamanAsimiUygula(bad, 1000, 'Spam'));
    assert.equal(value, false);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /u2/);
    assert.match(lines[0], /Missing Permissions/);
  });

  // ---------- Entegrasyon: gerçek messageCreate işleyicisi ----------
  const { ayarKaydet } = require('../utils/db');
  const mentionSetup = (timeoutImpl) => {
    const guildId = `g-${Math.random().toString(36).slice(2, 8)}`;
    ayarKaydet(guildId, 'logKanal', 'log1');

    const logSends = [];
    const chatSends = [];
    const handlers = {};
    const client = {
      on: (event, fn) => { handlers[event] = fn; },
      channels: { cache: new Map([['log1', { id: 'log1', guildId, send: async p => logSends.push(p) }]]) },
      sistemBellegi: new Map([[guildId, { kufur: false, spam: false, mention: true, caps: false }]])
    };
    gelismis(client);

    const member = { id: 'u1', moderatable: true, permissions: { has: () => false }, timeout: timeoutImpl };
    const message = {
      guild: { id: guildId },
      author: { bot: false, id: 'u1', tag: 'kisi#0001', toString: () => '<@u1>' },
      partial: false,
      member,
      content: 'selam',
      mentions: { users: { size: 6 }, roles: { size: 0 }, everyone: false },
      delete: async () => {},
      channel: { send: async p => { chatSends.push(p); return null; } }
    };
    return { handlers, message, chatSends, logSends };
  };

  await test('entegrasyon: susturma başarılıysa duyuru ve log gider', async () => {
    const { handlers, message, chatSends, logSends } = mentionSetup(async () => ({}));
    await handlers.messageCreate(message);
    assert.equal(chatSends.length, 1);
    assert.match(chatSends[0].content, /susturuldun/);
    assert.equal(logSends.length, 1);
  });

  await test('entegrasyon: susturma başarısızsa olmayan ceza duyurulmaz/loglanmaz, hata uyarılır', async () => {
    const { handlers, message, chatSends, logSends } = mentionSetup(async () => { throw new Error('Missing Permissions'); });
    const { lines } = await captureWarn(() => handlers.messageCreate(message));
    assert.equal(chatSends.length, 0);
    assert.equal(logSends.length, 0);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Missing Permissions/);
  });

  await test('gelismislog.js: sessiz log catch kalmadı, susturma duyurusu sonuca bağlı', () => {
    const src = read('events/gelismislog.js');
    assert.equal((src.match(/logChan\.send\([^;]*?\)\.catch\(\(\) => \{\}\)/g) || []).length, 0);
    assert.equal((src.match(/\.timeout\([^)]*\)\.catch\(\(\) => null\)/g) || []).length, 0);
    assert.equal((src.match(/if \(susturuldu/g) || []).length >= 2, true);
  });

  // ---------- geri alma silmeleri ----------
  await test('destek-kur / ses-paneli-kur: geri alma silmesi başarısızsa loglanır', () => {
    const rollbacks = [
      ['commands/destek-kur.js', "kanal.delete('TMF ticket setup failed while sending the welcome panel')", /Ticket kurulumu geri alınırken kanal silinemedi/],
      ['commands/ses-paneli-kur.js', "yeniSesKanali.delete('TMF ses odası kurulumu tamamlanamadı')", /Ses odası geri alınırken kanal silinemedi/]
    ];
    for (const [file, call, message] of rollbacks) {
      const src = read(file);
      const at = src.indexOf(call);
      assert.ok(at > -1, `${file}: geri alma silmesi bulunamadı`);
      const stmt = src.slice(at, src.indexOf(');', at + call.length + 40) + 2);
      assert.ok(!/\.catch\(\(\) => \{\}\)/.test(stmt), `${file}: geri alma silmesi hâlâ sessiz`);
      assert.match(src, message);
    }
  });

  console.log(results.join('\n'));
  console.log(`✅ Gözlemlenebilirlik testleri geçti (${results.length} test).`);
  fs.rmSync(tmpDir, { recursive: true, force: true });
})().catch(error => {
  console.error(error);
  process.exit(1);
});
