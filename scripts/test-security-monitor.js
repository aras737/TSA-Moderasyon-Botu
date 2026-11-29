'use strict';

const assert = require('node:assert/strict');
const { PermissionFlagsBits } = require('discord.js');
const monitor = require('../events/security-monitor');

const before = new Set();
const after = new Set([PermissionFlagsBits.Administrator, PermissionFlagsBits.ViewChannel]);
const gained = monitor._newlyGrantedPermissions(before, after);

assert.deepEqual(gained, [PermissionFlagsBits.Administrator]);
assert.equal(monitor._shouldSuppress('test-alert-unique', 1000), false);
assert.equal(monitor._shouldSuppress('test-alert-unique', 2000), true);
assert.equal(monitor._shouldSuppress('test-alert-unique', 2000 + 15_001), false);

console.log('TMF security monitor tests passed.');
