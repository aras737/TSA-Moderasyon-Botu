'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const guard = fs.readFileSync(path.join(root, 'events', 'korumasistemleri.js'), 'utf8');
const command = fs.readFileSync(path.join(root, 'commands', 'koruma.js'), 'utf8');

assert.match(guard, /Güvenli bot listesi yalnızca sunucuya katılma onayıdır; Guard muafiyeti değildir/);
assert.match(guard, /approvedBotIds\.includes\(executorId\)/);
assert.match(guard, /if \(!isBotActor && isTrustedExecutor\(guild\.id, executorId\)\) return/);
assert.match(guard, /if \(isBotActor && risk\.highImpact === true\)/);
assert.match(guard, /await lockdown\(guild, executorId, eylem, risk\.points\)/);
assert.match(command, /PermissionFlagsBits\.KickMembers/);

console.log('TMF approved-bot immediate guard regression tests passed.');
