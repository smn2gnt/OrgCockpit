import { isValidSalesforceId, to18CharId } from 'c/orgCockpitService';

export const HANDOFF_KEY_PREFIX = 'orgcockpit_handoff_v1_';
export const HANDOFF_TTL_MS = 2 * 60 * 1000;
export const LIVE_RECORD_KEY_PREFIX = 'orgcockpit_live_record_v1_';
export const FOLLOW_RECORD_PREF_KEY_PREFIX = 'orgcockpit_follow_record_v1_';
export const THEME_PREF_KEY = 'orgcockpit_theme_v1';
export const RAIL_COLLAPSED_PREF_KEY = 'orgcockpit_rail_collapsed_v1';
export const PINNED_TOOLS_PREF_KEY = 'orgcockpit_pinned_tools_v1';
export const SOQL_SAVED_STORAGE_KEY = 'orgcockpit_saved_queries_v2';
export const SOQL_HISTORY_STORAGE_KEY = 'orgcockpit_soql_history_v2';
export const MAX_IMPORT_RAW_TEXT_CHARS = 150000;
export const MAX_LOCAL_LOG_CHARS = 250000;
export const DEFAULT_UTILITY_WIDTH = 1150;
export const DEFAULT_UTILITY_HEIGHT = 680;

function getLocalStorage() {
    if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
    }
    return null;
}

export function generateHandoffToken() {
    return `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function pruneExpiredHandoffs(storage = getLocalStorage(), now = Date.now()) {
    if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return;
    try {
        const keysToRemove = [];
        for (let i = 0; i < storage.length; i++) {
            const k = storage.key(i);
            if (!k || !k.startsWith(HANDOFF_KEY_PREFIX)) continue;
            try {
                const raw = storage.getItem(k);
                if (!raw) {
                    keysToRemove.push(k);
                    continue;
                }
                const parsed = JSON.parse(raw);
                if (
                    !parsed ||
                    typeof parsed !== 'object' ||
                    parsed.version !== 1 ||
                    !Number.isFinite(parsed.ts) ||
                    now - parsed.ts > HANDOFF_TTL_MS
                ) {
                    keysToRemove.push(k);
                }
            } catch {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach((k) => {
            try {
                storage.removeItem(k);
            } catch {
                // Ignore storage removal errors
            }
        });
    } catch {
        // Ignore storage iteration restrictions
    }
}

function buildSanitizedSnapshot(snapshot, now, stripLargeFields = false) {
    const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const truncatedFields = [];

    let dataImport = src.dataImport && typeof src.dataImport === 'object' ? { ...src.dataImport } : null;
    if (dataImport) {
        if (stripLargeFields) {
            if (dataImport.importRawText) {
                truncatedFields.push('importRawText');
            }
            dataImport.importRawText = '';
        } else if (
            typeof dataImport.importRawText === 'string' &&
            dataImport.importRawText.length > MAX_IMPORT_RAW_TEXT_CHARS
        ) {
            dataImport.importRawText = '';
            truncatedFields.push('importRawText');
        }
    }

    let logs = src.logs && typeof src.logs === 'object' ? { ...src.logs } : null;
    if (logs) {
        if (stripLargeFields) {
            if (logs.localRawLogBody) {
                truncatedFields.push('localRawLogBody');
            }
            logs.localRawLogBody = '';
            logs.localLogMetadata = null;
        } else if (typeof logs.localRawLogBody === 'string' && logs.localRawLogBody.length > MAX_LOCAL_LOG_CHARS) {
            logs.localRawLogBody = '';
            logs.localLogMetadata = null;
            truncatedFields.push('localRawLogBody');
        }
    }

    let events = src.events && typeof src.events === 'object' ? { ...src.events } : null;
    if (events && stripLargeFields) {
        events.publishRawJson = '{}';
    }

    const payload = {
        ...src,
        dataImport,
        logs,
        events,
        version: 1,
        ts: now
    };
    return { payload, truncatedFields };
}

export function saveWorkspaceHandoff(snapshot, storage = getLocalStorage(), now = Date.now()) {
    pruneExpiredHandoffs(storage, now);
    if (!storage || typeof storage.setItem !== 'function') {
        return { token: '', truncatedFields: [], error: true };
    }

    const token = generateHandoffToken();
    const key = HANDOFF_KEY_PREFIX + token;
    const initial = buildSanitizedSnapshot(snapshot, now, false);

    try {
        storage.setItem(key, JSON.stringify(initial.payload));
        return { token, truncatedFields: initial.truncatedFields };
    } catch {
        // Retry without oversized text payloads on QuotaExceededError
        const stripped = buildSanitizedSnapshot(snapshot, now, true);
        try {
            storage.setItem(key, JSON.stringify(stripped.payload));
            return { token, truncatedFields: stripped.truncatedFields };
        } catch {
            return { token: '', truncatedFields: stripped.truncatedFields, error: true };
        }
    }
}

export function readWorkspaceHandoff(token, storage = getLocalStorage(), now = Date.now()) {
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (!cleanToken || !storage || typeof storage.getItem !== 'function') {
        return null;
    }

    const key = HANDOFF_KEY_PREFIX + cleanToken;
    let raw = null;
    try {
        raw = storage.getItem(key);
    } catch {
        return null;
    }

    if (!raw) return null;

    try {
        const parsed = JSON.parse(raw);
        if (
            !parsed ||
            typeof parsed !== 'object' ||
            parsed.version !== 1 ||
            !Number.isFinite(parsed.ts) ||
            now - parsed.ts > HANDOFF_TTL_MS
        ) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function deleteWorkspaceHandoff(token, storage = getLocalStorage()) {
    const cleanToken = typeof token === 'string' ? token.trim() : '';
    if (!cleanToken || !storage || typeof storage.removeItem !== 'function') {
        return;
    }
    try {
        storage.removeItem(HANDOFF_KEY_PREFIX + cleanToken);
    } catch {
        // Ignore storage removal errors
    }
}

export function consumeWorkspaceHandoff(token, storage = getLocalStorage(), now = Date.now()) {
    const parsed = readWorkspaceHandoff(token, storage, now);
    deleteWorkspaceHandoff(token, storage);
    return parsed;
}

export function appendQueryParamsToUrl(baseUrl, params = {}) {
    const raw = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : '/lightning/n/OrgCockpit';
    const hashIdx = raw.indexOf('#');
    const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const hashPart = hashIdx >= 0 ? raw.slice(hashIdx) : '';

    const qIdx = withoutHash.indexOf('?');
    const pathPart = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
    const existingQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';

    const searchParams = new URLSearchParams(existingQuery);
    if (params && typeof params === 'object') {
        Object.keys(params).forEach((k) => {
            const v = params[k];
            if (v !== undefined && v !== null && String(v) !== '') {
                searchParams.set(k, String(v));
            }
        });
    }

    const serialized = searchParams.toString();
    return `${pathPart}${serialized ? '?' + serialized : ''}${hashPart}`;
}

export function extractRecordIdFromPathname(pathname) {
    if (typeof pathname !== 'string' || !pathname) return '';
    const match = /\/r\/(?:[^/]+\/)?([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?:\/|$)/.exec(pathname);
    return match && isValidSalesforceId(match[1]) ? to18CharId(match[1]) : '';
}

export function getLiveRecordSyncKey(orgId = 'default') {
    const cleanOrg = typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default';
    return `${LIVE_RECORD_KEY_PREFIX}${cleanOrg}`;
}

function normalizeLiveRecordPayload(parsed, { orgId = 'default', selfInstanceId = '' } = {}) {
    if (!parsed || typeof parsed !== 'object') return null;
    if (selfInstanceId && parsed.sourceInstanceId === selfInstanceId) {
        return null;
    }
    const cleanOrg = typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default';
    const payloadOrg = typeof parsed.orgId === 'string' && parsed.orgId.trim() ? parsed.orgId.trim() : 'default';
    if (cleanOrg !== 'default' && payloadOrg !== 'default' && cleanOrg !== payloadOrg) {
        return null;
    }
    if (!isValidSalesforceId(parsed.recordId)) {
        return null;
    }
    return {
        recordId: to18CharId(parsed.recordId),
        objectApiName: typeof parsed.objectApiName === 'string' ? parsed.objectApiName : '',
        ts: Number.isFinite(Number(parsed.ts)) ? Number(parsed.ts) : 0
    };
}

export function broadcastActiveRecord(
    { orgId = 'default', recordId, objectApiName = '', sourceInstanceId = '' } = {},
    storage = getLocalStorage(),
    now = Date.now()
) {
    if (!storage || typeof storage.setItem !== 'function' || !isValidSalesforceId(recordId)) {
        return false;
    }
    const cleanOrg = typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default';
    const id18 = to18CharId(recordId);
    const key = getLiveRecordSyncKey(cleanOrg);
    const serialized = JSON.stringify({
        recordId: id18,
        objectApiName: objectApiName || '',
        sourceInstanceId: sourceInstanceId || '',
        orgId: cleanOrg,
        ts: now
    });
    try {
        storage.setItem(key, serialized);
        if (cleanOrg !== 'default') {
            storage.setItem(getLiveRecordSyncKey('default'), serialized);
        }
        return true;
    } catch {
        return false;
    }
}

export function readLatestActiveRecord(
    { orgId = 'default', selfInstanceId = '', maxAgeMs = 10 * 60 * 1000 } = {},
    storage = getLocalStorage(),
    now = Date.now()
) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    const expectedKey = getLiveRecordSyncKey(orgId);
    const defaultKey = getLiveRecordSyncKey('default');
    let raw = null;
    try {
        raw = storage.getItem(expectedKey);
        if (!raw && expectedKey !== defaultKey) {
            raw = storage.getItem(defaultKey);
        }
    } catch {
        return null;
    }
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(Number(parsed.ts)) && maxAgeMs > 0 && now - Number(parsed.ts) > maxAgeMs) {
            return null;
        }
        return normalizeLiveRecordPayload(parsed, { orgId, selfInstanceId });
    } catch {
        return null;
    }
}

export function parseLiveRecordSyncEvent(
    storageEvent,
    { orgId = 'default', selfInstanceId = '' } = {},
    storage = getLocalStorage()
) {
    if (!storageEvent || typeof storageEvent.key !== 'string' || !storageEvent.key) {
        return null;
    }
    const eventKey = storageEvent.key;
    const expectedKey = getLiveRecordSyncKey(orgId);
    const defaultKey = getLiveRecordSyncKey('default');
    const isExpectedKey =
        eventKey === expectedKey ||
        eventKey.endsWith(expectedKey) ||
        eventKey === defaultKey ||
        eventKey.endsWith(defaultKey);
    if (!isExpectedKey) {
        return null;
    }

    const tryParse = (raw) => {
        if (!raw || typeof raw !== 'string') return null;
        try {
            return normalizeLiveRecordPayload(JSON.parse(raw), { orgId, selfInstanceId });
        } catch {
            return null;
        }
    };

    const fromEvent = tryParse(storageEvent.newValue);
    if (fromEvent) return fromEvent;

    if (storage && typeof storage.getItem === 'function') {
        try {
            const fallbackRaw =
                storage.getItem(expectedKey) || (expectedKey !== defaultKey ? storage.getItem(defaultKey) : null);
            return tryParse(fallbackRaw);
        } catch {
            return null;
        }
    }
    return null;
}

export function readFollowActiveRecordPref(orgId = 'default', storage = getLocalStorage()) {
    if (!storage || typeof storage.getItem !== 'function') return false;
    const cleanOrg = typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default';
    try {
        return storage.getItem(`${FOLLOW_RECORD_PREF_KEY_PREFIX}${cleanOrg}`) === 'true';
    } catch {
        return false;
    }
}

export function writeFollowActiveRecordPref(orgId = 'default', enabled, storage = getLocalStorage()) {
    if (!storage || typeof storage.setItem !== 'function') return;
    const cleanOrg = typeof orgId === 'string' && orgId.trim() ? orgId.trim() : 'default';
    try {
        storage.setItem(`${FOLLOW_RECORD_PREF_KEY_PREFIX}${cleanOrg}`, String(Boolean(enabled)));
    } catch {
        // Ignore localStorage restrictions
    }
}

export function readThemePref(storage = getLocalStorage()) {
    if (!storage || typeof storage.getItem !== 'function') return 'light';
    try {
        return storage.getItem(THEME_PREF_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
        return 'light';
    }
}

export function writeThemePref(theme, storage = getLocalStorage()) {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
        storage.setItem(THEME_PREF_KEY, theme === 'dark' ? 'dark' : 'light');
    } catch {
        // Ignore localStorage restrictions
    }
}

export function readRailCollapsedPref(storage = getLocalStorage()) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    try {
        const raw = storage.getItem(RAIL_COLLAPSED_PREF_KEY);
        if (raw === 'true') return true;
        if (raw === 'false') return false;
        return null;
    } catch {
        return null;
    }
}

export function writeRailCollapsedPref(collapsed, storage = getLocalStorage()) {
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
        storage.setItem(RAIL_COLLAPSED_PREF_KEY, String(Boolean(collapsed)));
    } catch {
        // Ignore localStorage restrictions
    }
}

export function readPinnedToolsPref(storage = getLocalStorage()) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    try {
        const raw = storage.getItem(PINNED_TOOLS_PREF_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

export function writePinnedToolsPref(toolIds, storage = getLocalStorage()) {
    if (!storage || typeof storage.setItem !== 'function' || !Array.isArray(toolIds)) return;
    try {
        storage.setItem(PINNED_TOOLS_PREF_KEY, JSON.stringify(toolIds));
    } catch {
        // Ignore localStorage restrictions
    }
}

export function readStoredSoqlQueries(storage = getLocalStorage()) {
    const readArray = (key) => {
        if (!storage || typeof storage.getItem !== 'function') return [];
        try {
            const raw = storage.getItem(key);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    };
    return {
        savedQueries: readArray(SOQL_SAVED_STORAGE_KEY),
        queryHistory: readArray(SOQL_HISTORY_STORAGE_KEY)
    };
}

export function computeExpandedPanelDimensions({
    innerWidth = 1440,
    innerHeight = 900,
    defaultWidth = DEFAULT_UTILITY_WIDTH,
    defaultHeight = DEFAULT_UTILITY_HEIGHT
} = {}) {
    const safeInnerW = Number.isFinite(innerWidth) && innerWidth > 0 ? innerWidth : 1440;
    const safeInnerH = Number.isFinite(innerHeight) && innerHeight > 0 ? innerHeight : 900;
    const safeDefaultW = Number.isFinite(defaultWidth) && defaultWidth > 0 ? defaultWidth : DEFAULT_UTILITY_WIDTH;
    const safeDefaultH = Number.isFinite(defaultHeight) && defaultHeight > 0 ? defaultHeight : DEFAULT_UTILITY_HEIGHT;

    const minW = Math.min(Math.max(safeDefaultW, 600), Math.max(safeInnerW - 24, 600));
    const minH = Math.min(Math.max(safeDefaultH, 480), Math.max(safeInnerH - 48, 480));

    const width = Math.max(Math.min(Math.round(safeInnerW - 48), 1680), minW);
    const height = Math.max(Math.min(Math.round(safeInnerH - 96), 980), minH);

    return { width, height };
}
