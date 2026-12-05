export const TOOL_CATEGORIES = [
    { id: 'data', label: 'Data' },
    { id: 'schema', label: 'Schema' },
    { id: 'observability', label: 'Observability' },
    { id: 'admin', label: 'Admin' }
];

const CATEGORY_LABEL_MAP = new Map(TOOL_CATEGORIES.map((c) => [c.id, c.label]));

export const TOOL_REGISTRY = [
    {
        id: 'record',
        label: 'Record Inspector',
        shortLabel: 'Inspector',
        description: 'Inspect & inline-edit all accessible fields on any record',
        category: 'data',
        icon: 'utility:search',
        defaultPinned: true,
        needsObjectCatalog: false,
        snapshotKey: 'recordInspector',
        commandKeywords: 'record inspector fields edit',
        loader: () => import('c/sfRecordInspector')
    },
    {
        id: 'soql',
        label: 'SOQL / SOSL',
        shortLabel: 'SOQL',
        description: 'Run SOQL/SOSL queries, Query Plan, and export results',
        category: 'data',
        icon: 'utility:database',
        defaultPinned: true,
        needsObjectCatalog: true,
        snapshotKey: 'soql',
        commandKeywords: 'soql sosl query export',
        loader: () => import('c/sfSoqlWorkspace')
    },
    {
        id: 'import',
        label: 'Data Import',
        shortLabel: 'Import',
        description: 'Insert, Update, Upsert, or Delete via REST or Bulk API 2.0',
        category: 'data',
        icon: 'utility:upload',
        defaultPinned: false,
        needsObjectCatalog: true,
        snapshotKey: 'dataImport',
        commandKeywords: 'import insert update upsert delete bulk csv',
        loader: () => import('c/sfDataImport')
    },
    {
        id: 'metadata',
        label: 'Metadata',
        shortLabel: 'Metadata',
        description: 'Browse SObjects, formulas, picklists, child relationships, and record types',
        category: 'schema',
        icon: 'utility:custom_apps',
        defaultPinned: false,
        needsObjectCatalog: true,
        snapshotKey: 'metadata',
        commandKeywords: 'metadata explorer describe object schema dictionary',
        loader: () => import('c/sfMetadataExplorer')
    },
    {
        id: 'logs',
        label: 'Debug Logs',
        shortLabel: 'Logs',
        description: 'Inspect ApexLogs, flamegraphs, call trees, and Replay Debugger',
        category: 'observability',
        icon: 'utility:bug',
        defaultPinned: true,
        needsObjectCatalog: false,
        snapshotKey: null,
        commandKeywords: 'debug logs trace visualiser replay flamegraph',
        loader: () => import('c/sfLogVisualiser')
    },
    {
        id: 'events',
        label: 'Events & CDC',
        shortLabel: 'Events',
        description: 'Stream /event/*, /data/* CDC, PushTopics, JSON diff, and publish events',
        category: 'observability',
        icon: 'utility:broadcast',
        defaultPinned: false,
        needsObjectCatalog: true,
        snapshotKey: 'events',
        commandKeywords: 'events cdc platform event pushtopic stream publish empapi diff',
        loader: () => import('c/sfEventStreamer')
    },
    {
        id: 'health',
        label: 'Org Health',
        shortLabel: 'Health',
        description: 'Monitor GET /limits/, AsyncApexJob queues, and CronTrigger scheduled jobs',
        category: 'observability',
        icon: 'utility:metrics',
        defaultPinned: false,
        needsObjectCatalog: false,
        snapshotKey: 'orgHealth',
        commandKeywords: 'org health limits api storage async batch queueable future cron scheduled',
        loader: () => import('c/sfOrgHealth')
    },
    {
        id: 'users',
        label: 'Users',
        shortLabel: 'Users',
        description: 'Search users, LoginAs, PSets, freeze, reset password, and TraceFlags',
        category: 'admin',
        icon: 'utility:people',
        defaultPinned: false,
        needsObjectCatalog: false,
        snapshotKey: null,
        commandKeywords: 'users permissions loginas freeze pset',
        loader: () => import('c/sfUserQuickActions')
    }
];

export const OVERLAY_LOADERS = {
    commandPalette: () => import('c/sfCommandPalette'),
    quickUsers: () => import('c/sfUserQuickActions')
};

const TOOL_BY_ID = new Map(TOOL_REGISTRY.map((t) => [t.id, t]));

export const VALID_TOOL_IDS = new Set(TOOL_REGISTRY.map((t) => t.id));
export const DEFAULT_PINNED_TOOL_IDS = TOOL_REGISTRY.filter((t) => t.defaultPinned).map((t) => t.id);

export function getToolById(id) {
    if (!id || typeof id !== 'string') return null;
    return TOOL_BY_ID.get(id) || null;
}

export function getCategoryLabel(categoryId) {
    return CATEGORY_LABEL_MAP.get(categoryId) || '';
}

export function normalizePinnedToolIds(rawIds) {
    if (rawIds === null || rawIds === undefined || !Array.isArray(rawIds)) {
        return [...DEFAULT_PINNED_TOOL_IDS];
    }
    const seen = new Set();
    const out = [];
    rawIds.forEach((id) => {
        if (typeof id === 'string' && VALID_TOOL_IDS.has(id) && !seen.has(id)) {
            seen.add(id);
            out.push(id);
        }
    });
    return out;
}

export function buildRailViewModel({
    activeTab = 'record',
    pinnedToolIds = DEFAULT_PINNED_TOOL_IDS,
    badgesByToolId = {}
} = {}) {
    const normalizedPins = normalizePinnedToolIds(pinnedToolIds);
    const pinnedSet = new Set(normalizedPins);

    const resolveBadge = (toolId) => {
        const b = badgesByToolId && badgesByToolId[toolId];
        const label = b && typeof b.label === 'string' ? b.label.trim() : '';
        return {
            hasBadge: Boolean(label),
            badgeLabel: label,
            badgeClass: (b && b.pillClass) || 'nav-live-pill',
            dotClass: (b && b.dotClass) || 'rail-badge-dot live'
        };
    };

    const pinnedItems = normalizedPins
        .map((id) => getToolById(id))
        .filter(Boolean)
        .map((tool) => {
            const isActive = tool.id === activeTab;
            const badge = resolveBadge(tool.id);
            return {
                id: tool.id,
                label: tool.label,
                shortLabel: tool.shortLabel,
                icon: tool.icon,
                isActive,
                btnClass: `rail-pinned-btn${isActive ? ' active' : ''}`,
                ...badge,
                title: badge.hasBadge ? `${tool.label} (${badge.badgeLabel})` : tool.label,
                unpinTitle: `Unpin ${tool.label}`
            };
        });

    const categoryGroups = TOOL_CATEGORIES.map((cat) => {
        const items = TOOL_REGISTRY.filter((t) => t.category === cat.id).map((tool) => {
            const isActive = tool.id === activeTab;
            const isPinned = pinnedSet.has(tool.id);
            const badge = resolveBadge(tool.id);
            return {
                id: tool.id,
                label: tool.label,
                icon: tool.icon,
                description: tool.description,
                isActive,
                isPinned,
                ariaSelected: String(isActive),
                btnClass: `nav-tab${isActive ? ' active' : ''}`,
                pinBtnClass: `rail-pin-btn${isPinned ? ' pinned' : ''}`,
                pinIcon: isPinned ? 'utility:pinned' : 'utility:pin',
                pinTitle: isPinned ? `Unpin ${tool.label}` : `Pin ${tool.label}`,
                ...badge,
                title: badge.hasBadge ? `${tool.label} (${badge.badgeLabel})` : tool.description || tool.label
            };
        });
        return {
            id: cat.id,
            label: cat.label,
            items
        };
    });

    const orderedCollapsedTools = [
        ...normalizedPins.map((id) => getToolById(id)).filter(Boolean),
        ...TOOL_REGISTRY.filter((t) => !pinnedSet.has(t.id))
    ];
    const hasPinned = normalizedPins.length > 0;
    const collapsedItems = orderedCollapsedTools.map((tool, index) => {
        const isActive = tool.id === activeTab;
        const isPinned = pinnedSet.has(tool.id);
        const badge = resolveBadge(tool.id);
        return {
            id: tool.id,
            label: tool.label,
            icon: tool.icon,
            isActive,
            isPinned,
            ariaSelected: String(isActive),
            btnClass: `nav-tab rail-icon-tab${isActive ? ' active' : ''}`,
            showDividerBefore: hasPinned && index === normalizedPins.length,
            ...badge,
            title: badge.hasBadge ? `${tool.label} (${badge.badgeLabel})` : tool.label
        };
    });

    return {
        pinnedItems,
        categoryGroups,
        collapsedItems
    };
}

export function buildCommandPaletteTools(tools = TOOL_REGISTRY) {
    return (Array.isArray(tools) ? tools : []).map((t) => ({
        id: t.id,
        label: t.label,
        description: t.description || '',
        categoryLabel: getCategoryLabel(t.category) || 'Tool',
        keywords: t.commandKeywords || t.label
    }));
}
