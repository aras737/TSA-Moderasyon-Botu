'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registerDestructiveGuard = require('../events/destructive-guard');

const guildId = 'test-guild-threshold';
const actorId = 'test-actor-threshold';

assert.equal(registerDestructiveGuard._recordAction(guildId, actorId, 1000), 1);
assert.equal(registerDestructiveGuard._recordAction(guildId, actorId, 2000), 2);
assert.equal(registerDestructiveGuard._recordAction(guildId, actorId, 3000), 3);
assert.equal(registerDestructiveGuard._recordAction(guildId, actorId, 13001), 1);

const client = new EventEmitter();
registerDestructiveGuard(client);
assert.equal(client.listenerCount('webhooksUpdate'), 1);
assert.equal(client.listenerCount('webhookUpdate'), 0);
assert.equal(client.listenerCount('channelDelete'), 1);
assert.equal(client.listenerCount('guildBanAdd'), 1);

console.log('TMF destructive guard tests passed.');
