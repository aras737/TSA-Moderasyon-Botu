'use strict';

const assert = require('node:assert/strict');

const specs = [
    { file: 'kanal.js', name: 'kanal' },
    { file: 'rol.js', name: 'rol' },
    { file: 'uyar.js', name: 'uyar' },
    { file: 'uyari-gecmisi.js', name: 'uyari-gecmisi' },
    { file: 'yardim.js', name: 'yardim' }
];

for (const spec of specs) {
    const command = require('../commands/' + spec.file);
    assert.equal(command.data.toJSON().name, spec.name);
    assert.equal(typeof command.execute, 'function');
    assert.ok(command.data.toJSON().description.length > 0);
}

const role = require('../commands/rol');
const warning = require('../commands/uyar');
const history = require('../commands/uyari-gecmisi');
const channel = require('../commands/kanal');

const { PermissionFlagsBits } = require('discord.js');
assert.ok(role.requiredPerms.includes(PermissionFlagsBits.ManageRoles));
assert.ok(warning.requiredPerms.includes(PermissionFlagsBits.ModerateMembers));
assert.ok(history.requiredPerms.includes(PermissionFlagsBits.ModerateMembers));
assert.ok(channel.requiredPerms.includes(PermissionFlagsBits.ManageChannels));

console.log('TMF new command regression tests passed.');
