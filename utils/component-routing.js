'use strict';

// These controls are handled by message collectors or a dedicated client
// listener inside their command module, not by command.interactionHandler.
const COLLECTOR_CUSTOM_IDS = new Set([
    'onceki_sayfa',
    'sonraki_sayfa',
    'filtre_hepsi',
    'filtre_tam',
    'filtre_standart',
    'b1',
    'roblox_groups_previous',
    'roblox_groups_next',
    'roblox_groups_expired'
]);

function isCollectorManagedComponent(interaction) {
    const customId = interaction?.customId;
    if (typeof customId !== 'string') return false;
    return customId.startsWith('antibot_') ||
        COLLECTOR_CUSTOM_IDS.has(customId) ||
        customId.startsWith('tsa_ses_olustur_') ||
        customId.startsWith('tsa_oda_sil_');
}

module.exports = { isCollectorManagedComponent, COLLECTOR_CUSTOM_IDS };
