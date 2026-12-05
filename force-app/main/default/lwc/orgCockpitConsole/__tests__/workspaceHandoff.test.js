import {
    HANDOFF_KEY_PREFIX,
    HANDOFF_TTL_MS,
    LIVE_RECORD_KEY_PREFIX,
    MAX_IMPORT_RAW_TEXT_CHARS,
    MAX_LOCAL_LOG_CHARS,
    PINNED_TOOLS_PREF_KEY,
    RAIL_COLLAPSED_PREF_KEY,
    appendQueryParamsToUrl,
    broadcastActiveRecord,
    computeExpandedPanelDimensions,
    consumeWorkspaceHandoff,
    extractRecordIdFromPathname,
    generateHandoffToken,
    parseLiveRecordSyncEvent,
    pruneExpiredHandoffs,
    readFollowActiveRecordPref,
    readLatestActiveRecord,
    readPinnedToolsPref,
    readRailCollapsedPref,
    readStoredSoqlQueries,
    readThemePref,
    saveWorkspaceHandoff,
    writeFollowActiveRecordPref,
    writePinnedToolsPref,
    writeRailCollapsedPref,
    writeThemePref
} from '../workspaceHandoff';

describe('workspaceHandoff', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('generates unique handoff tokens and round-trips snapshots with one-shot consumption', () => {
        const t1 = generateHandoffToken();
        const t2 = generateHandoffToken();
        expect(t1).toMatch(/^h_/);
        expect(t1).not.toBe(t2);

        const now = 1_700_000_000_000;
        const { token, truncatedFields, error } = saveWorkspaceHandoff(
            {
                activeTab: 'soql',
                quickJumpId: '0015g00000ABCDEAA5',
                isSafeMode: false,
                soql: { activeQueryTabId: 'qtab_1', queryTabs: [{ id: 'qtab_1', queryText: 'SELECT Id FROM Account' }] }
            },
            window.localStorage,
            now
        );

        expect(error).toBeUndefined();
        expect(truncatedFields).toEqual([]);
        expect(token).toMatch(/^h_/);

        const consumed = consumeWorkspaceHandoff(token, window.localStorage, now + 5000);
        expect(consumed).not.toBeNull();
        expect(consumed.activeTab).toBe('soql');
        expect(consumed.quickJumpId).toBe('0015g00000ABCDEAA5');
        expect(consumed.isSafeMode).toBe(false);

        // One-shot consume deletes the key immediately
        expect(consumeWorkspaceHandoff(token, window.localStorage, now + 6000)).toBeNull();
    });

    it('prunes expired handoffs and rejects expired tokens', () => {
        const base = 1_700_000_000_000;
        window.localStorage.setItem(
            `${HANDOFF_KEY_PREFIX}old`,
            JSON.stringify({ version: 1, ts: base - HANDOFF_TTL_MS - 10, activeTab: 'record' })
        );
        window.localStorage.setItem(`${HANDOFF_KEY_PREFIX}corrupt`, '{invalid json');
        window.localStorage.setItem(
            `${HANDOFF_KEY_PREFIX}fresh`,
            JSON.stringify({ version: 1, ts: base - 1000, activeTab: 'metadata' })
        );

        pruneExpiredHandoffs(window.localStorage, base);
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}old`)).toBeNull();
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}corrupt`)).toBeNull();
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}fresh`)).not.toBeNull();

        expect(consumeWorkspaceHandoff('fresh', window.localStorage, base + HANDOFF_TTL_MS + 1)).toBeNull();
    });

    it('truncates oversized importRawText and localRawLogBody, and retries on QuotaExceededError', () => {
        const now = 1_700_000_000_000;
        const { token, truncatedFields } = saveWorkspaceHandoff(
            {
                activeTab: 'import',
                dataImport: { importRawText: 'a'.repeat(MAX_IMPORT_RAW_TEXT_CHARS + 10) },
                logs: { localRawLogBody: 'b'.repeat(MAX_LOCAL_LOG_CHARS + 10), localLogMetadata: { title: 'Big' } }
            },
            window.localStorage,
            now
        );

        expect(truncatedFields).toEqual(['importRawText', 'localRawLogBody']);
        const consumed = consumeWorkspaceHandoff(token, window.localStorage, now + 10);
        expect(consumed.dataImport.importRawText).toBe('');
        expect(consumed.logs.localRawLogBody).toBe('');
        expect(consumed.logs.localLogMetadata).toBeNull();

        // Simulate QuotaExceededError on first setItem attempt
        const backing = new Map();
        let setAttempts = 0;
        const mockStorage = {
            length: 0,
            key: () => null,
            getItem: (k) => (backing.has(k) ? backing.get(k) : null),
            removeItem: (k) => backing.delete(k),
            setItem: (k, v) => {
                setAttempts += 1;
                if (setAttempts === 1) {
                    throw new Error('QuotaExceededError');
                }
                backing.set(k, v);
            }
        };

        const retryRes = saveWorkspaceHandoff(
            {
                activeTab: 'import',
                dataImport: { importRawText: 'Id,Name\n001,Acme' },
                logs: { localRawLogBody: 'USER_DEBUG', localLogMetadata: { title: 'Test' } },
                events: { publishRawJson: '{"foo":"bar"}' }
            },
            mockStorage,
            now
        );
        expect(setAttempts).toBe(2);
        expect(retryRes.token).toMatch(/^h_/);
        expect(retryRes.truncatedFields).toEqual(['importRawText', 'localRawLogBody']);
        const retryConsumed = consumeWorkspaceHandoff(retryRes.token, mockStorage, now + 10);
        expect(retryConsumed.dataImport.importRawText).toBe('');
        expect(retryConsumed.events.publishRawJson).toBe('{}');
    });

    it('appends query parameters cleanly to paths with existing queries or hashes', () => {
        expect(appendQueryParamsToUrl('/lightning/n/OrgCockpit', { c__handoffId: 'h_1', c__tab: 'soql' })).toBe(
            '/lightning/n/OrgCockpit?c__handoffId=h_1&c__tab=soql'
        );
        expect(
            appendQueryParamsToUrl('https://acme.lightning.force.com/lightning/n/OrgCockpit?foo=bar#sec', {
                c__handoffId: 'h_2',
                c__detached: '1',
                c__recordId: ''
            })
        ).toBe('https://acme.lightning.force.com/lightning/n/OrgCockpit?foo=bar&c__handoffId=h_2&c__detached=1#sec');
    });

    it('broadcasts and parses live active record sync events while ignoring self-echo and invalid IDs', () => {
        expect(broadcastActiveRecord({ orgId: '00D1', recordId: 'bad', sourceInstanceId: 'inst_a' })).toBe(false);
        expect(
            broadcastActiveRecord({
                orgId: '00D1',
                recordId: '0015g00000ABCDE',
                objectApiName: 'Account',
                sourceInstanceId: 'inst_a'
            })
        ).toBe(true);

        const rawValue = window.localStorage.getItem(`${LIVE_RECORD_KEY_PREFIX}00D1`);
        expect(rawValue).not.toBeNull();

        // Self-echo ignored
        expect(
            parseLiveRecordSyncEvent(
                { key: `${LIVE_RECORD_KEY_PREFIX}00D1`, newValue: rawValue },
                { orgId: '00D1', selfInstanceId: 'inst_a' }
            )
        ).toBeNull();

        // Wrong org ignored
        expect(
            parseLiveRecordSyncEvent(
                { key: `${LIVE_RECORD_KEY_PREFIX}00D1`, newValue: rawValue },
                { orgId: '00D2', selfInstanceId: 'inst_b' }
            )
        ).toBeNull();

        // Different window receives normalized 18-char ID
        expect(
            parseLiveRecordSyncEvent(
                { key: `${LIVE_RECORD_KEY_PREFIX}00D1`, newValue: rawValue },
                { orgId: '00D1', selfInstanceId: 'inst_b' }
            )
        ).toEqual({
            recordId: '0015g00000ABCDEAA5',
            objectApiName: 'Account',
            ts: expect.any(Number)
        });

        // LWS-prefixed storage event key (e.g. LSKey[c]...) is also matched
        expect(
            parseLiveRecordSyncEvent(
                { key: `LSKey[c]${LIVE_RECORD_KEY_PREFIX}00D1`, newValue: rawValue },
                { orgId: '00D1', selfInstanceId: 'inst_b' }
            )
        ).toEqual({
            recordId: '0015g00000ABCDEAA5',
            objectApiName: 'Account',
            ts: expect.any(Number)
        });

        // readLatestActiveRecord pulls latest record across default/org keys
        expect(readLatestActiveRecord({ orgId: '00D1', selfInstanceId: 'inst_b' })).toEqual({
            recordId: '0015g00000ABCDEAA5',
            objectApiName: 'Account',
            ts: expect.any(Number)
        });
        expect(readLatestActiveRecord({ orgId: '00D2', selfInstanceId: 'inst_b' })).toBeNull();

        expect(extractRecordIdFromPathname('/lightning/r/Account/0015g00000ABCDE/view')).toBe('0015g00000ABCDEAA5');
        expect(extractRecordIdFromPathname('/lightning/n/OrgCockpit')).toBe('');
    });

    it('persists Follow Active Record preference per org and clamps expanded utility panel dimensions', () => {
        expect(readFollowActiveRecordPref('00D1')).toBe(false);
        writeFollowActiveRecordPref('00D1', true);
        expect(readFollowActiveRecordPref('00D1')).toBe(true);
        expect(readFollowActiveRecordPref('00D2')).toBe(false);

        expect(
            computeExpandedPanelDimensions({
                innerWidth: 1920,
                innerHeight: 1080,
                defaultWidth: 1150,
                defaultHeight: 680
            })
        ).toEqual({ width: 1680, height: 980 });

        expect(
            computeExpandedPanelDimensions({
                innerWidth: 1280,
                innerHeight: 760,
                defaultWidth: 1150,
                defaultHeight: 680
            })
        ).toEqual({ width: 1232, height: 680 });
    });

    it('persists Dark/Light theme preference in localStorage', () => {
        expect(readThemePref()).toBe('light');
        writeThemePref('dark');
        expect(readThemePref()).toBe('dark');
        writeThemePref('light');
        expect(readThemePref()).toBe('light');
    });

    it('persists left rail collapse and pinned tools preferences, and reads stored SOQL queries safely', () => {
        expect(readRailCollapsedPref()).toBeNull();
        writeRailCollapsedPref(true);
        expect(window.localStorage.getItem(RAIL_COLLAPSED_PREF_KEY)).toBe('true');
        expect(readRailCollapsedPref()).toBe(true);
        writeRailCollapsedPref(false);
        expect(readRailCollapsedPref()).toBe(false);

        expect(readPinnedToolsPref()).toBeNull();
        writePinnedToolsPref(['record', 'events']);
        expect(JSON.parse(window.localStorage.getItem(PINNED_TOOLS_PREF_KEY))).toEqual(['record', 'events']);
        expect(readPinnedToolsPref()).toEqual(['record', 'events']);

        window.localStorage.setItem(PINNED_TOOLS_PREF_KEY, '{bad-json');
        expect(readPinnedToolsPref()).toBeNull();

        expect(readStoredSoqlQueries()).toEqual({ savedQueries: [], queryHistory: [] });
        window.localStorage.setItem(
            'orgcockpit_saved_queries_v2',
            JSON.stringify([{ id: 'sq1', label: 'Open Cases', query: 'SELECT Id FROM Case' }])
        );
        window.localStorage.setItem('orgcockpit_soql_history_v2', JSON.stringify(['SELECT Id FROM Account']));
        expect(readStoredSoqlQueries()).toEqual({
            savedQueries: [{ id: 'sq1', label: 'Open Cases', query: 'SELECT Id FROM Case' }],
            queryHistory: ['SELECT Id FROM Account']
        });
    });
});
