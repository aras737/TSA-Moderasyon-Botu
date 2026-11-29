'use strict';

// Discord.js GuildManager.fetch() populates the client guild cache. Existing
// command modules can then safely read interaction.guild through its getter.
async function resolveInteractionGuild(interaction) {
    if (!interaction || typeof interaction.inGuild !== 'function' ||
        !interaction.inGuild() || !interaction.guildId) {
        return null;
    }

    const guildId = interaction.guildId;
    const cached = interaction.guild;
    if (cached?.id === guildId) return cached;

    const manager = interaction.client?.guilds;
    if (!manager || typeof manager.fetch !== 'function') return null;

    const guild = await manager.fetch(guildId);
    if (!guild || guild.id !== guildId) return null;

    // Verify that the fetch populated the interaction's guild cache view.
    const resolved = interaction.guild;
    return resolved?.id === guildId ? resolved : guild;
}

module.exports = { resolveInteractionGuild };
