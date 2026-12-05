import {
    DEFAULT_PINNED_TOOL_IDS,
    OVERLAY_LOADERS,
    TOOL_CATEGORIES,
    TOOL_REGISTRY,
    VALID_TOOL_IDS,
    buildCommandPaletteTools,
    buildRailViewModel,
    getCategoryLabel,
    getToolById,
    normalizePinnedToolIds
} from '../toolRegistry';

describe('toolRegistry', () => {
    it('defines unique tools with valid categories, icons, and dynamic loader functions', () => {
        const categoryIds = new Set(TOOL_CATEGORIES.map((c) => c.id));
        const seenIds = new Set();

        expect(TOOL_REGISTRY.length).toBeGreaterThanOrEqual(8);
        TOOL_REGISTRY.forEach((tool) => {
            expect(tool.id).toBeTruthy();
            expect(seenIds.has(tool.id)).toBe(false);
            seenIds.add(tool.id);
            expect(categoryIds.has(tool.category)).toBe(true);
            expect(tool.label).toBeTruthy();
            expect(tool.icon).toMatch(/^utility:/);
            expect(typeof tool.loader).toBe('function');
            expect(VALID_TOOL_IDS.has(tool.id)).toBe(true);
        });

        expect(typeof OVERLAY_LOADERS.commandPalette).toBe('function');
        expect(typeof OVERLAY_LOADERS.quickUsers).toBe('function');
    });

    it('resolves tools and category labels safely', () => {
        expect(getToolById('soql')).toMatchObject({ id: 'soql', category: 'data', needsObjectCatalog: true });
        expect(getToolById('unknown')).toBeNull();
        expect(getToolById(null)).toBeNull();
        expect(getCategoryLabel('observability')).toBe('Observability');
        expect(getCategoryLabel('missing')).toBe('');
    });

    it('normalizes pinned tool IDs while preserving explicit empty selections', () => {
        expect(normalizePinnedToolIds(null)).toEqual(DEFAULT_PINNED_TOOL_IDS);
        expect(normalizePinnedToolIds(undefined)).toEqual(DEFAULT_PINNED_TOOL_IDS);
        expect(normalizePinnedToolIds([])).toEqual([]);
        expect(normalizePinnedToolIds(['events', 'invalid', 'events', 'health'])).toEqual(['events', 'health']);
    });

    it('builds expanded and collapsed rail view models with deduplication and live badges', () => {
        const vm = buildRailViewModel({
            activeTab: 'events',
            pinnedToolIds: ['record', 'events'],
            badgesByToolId: {
                events: { label: '2 live • 5', pillClass: 'nav-live-pill', dotClass: 'rail-badge-dot live' },
                health: {
                    label: '1 critical',
                    pillClass: 'nav-alert-pill critical',
                    dotClass: 'rail-badge-dot critical'
                }
            }
        });

        expect(vm.pinnedItems.map((i) => i.id)).toEqual(['record', 'events']);
        expect(vm.pinnedItems[1]).toMatchObject({
            isActive: true,
            hasBadge: true,
            badgeLabel: '2 live • 5'
        });

        expect(vm.categoryGroups).toHaveLength(TOOL_CATEGORIES.length);
        const obsGroup = vm.categoryGroups.find((g) => g.id === 'observability');
        const eventsNav = obsGroup.items.find((i) => i.id === 'events');
        expect(eventsNav).toMatchObject({
            isActive: true,
            isPinned: true,
            ariaSelected: 'true',
            badgeLabel: '2 live • 5'
        });

        // Collapsed items should contain each tool exactly once, pinned first with a divider before unpinned
        expect(vm.collapsedItems).toHaveLength(TOOL_REGISTRY.length);
        expect(vm.collapsedItems.slice(0, 2).map((i) => i.id)).toEqual(['record', 'events']);
        expect(vm.collapsedItems[2].showDividerBefore).toBe(true);
        const healthCollapsed = vm.collapsedItems.find((i) => i.id === 'health');
        expect(healthCollapsed).toMatchObject({
            hasBadge: true,
            dotClass: 'rail-badge-dot critical'
        });
    });

    it('builds command palette metadata list from registry', () => {
        const paletteTools = buildCommandPaletteTools();
        expect(paletteTools).toHaveLength(TOOL_REGISTRY.length);
        expect(paletteTools.find((t) => t.id === 'metadata')).toMatchObject({
            id: 'metadata',
            label: 'Metadata',
            categoryLabel: 'Schema'
        });
    });
});
