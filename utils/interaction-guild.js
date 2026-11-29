'use strict';

async function resolveInteractionGuild(interaction) {
    if (!interaction || typeof interaction.inGuild !== 'function' ||
        !interaction.inGuild() || !interaction.guildId) return null;

    const guildId = interaction.guildId;
    let guild = interaction.guild;

    if (!guild || guild.id !== guildId) {
        const manager = interaction.client?.guilds;
        if (!manager || typeof manager.fetch !== 'function') return null;
        guild = await manager.fetch(guildId);
    }
    if (!guild || guild.id !== guildId) return null;

    // Compatibility for existing command modules that read interaction.guild.
    if (interaction.guild !== guild) {
        try { interaction.guild = guild; } catch {}
    }
    if (interaction.guild !== guild) {
        try {
            Object.defineProperty(interaction, 'guild', {
                configurable: true, enumerable: true, writable: true, value: guild
            });
        } catch { return null; }
    }
    return interaction.guild === guild ? guild : null;
}

module.exports = { resolveInteractionGuild };
