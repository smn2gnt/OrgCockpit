import { formatFieldTypeBadge, isValidSalesforceId, to18CharId } from 'c/orgCockpitService';

export const MAX_STREAM_BUFFER = 500;

const SYSTEM_EVENT_FIELDS = new Set([
    'attributes',
    'ReplayId',
    'EventUuid',
    'CreatedDate',
    'CreatedById',
    'ChangeEventHeader'
]);

const CHANGE_TYPE_BADGES = {
    CREATE: 'type-badge badge-create',
    CREATED: 'type-badge badge-create',
    UPDATE: 'type-badge badge-update',
    UPDATED: 'type-badge badge-update',
    DELETE: 'type-badge badge-delete',
    DELETED: 'type-badge badge-delete',
    UNDELETE: 'type-badge badge-undelete',
    UNDELETED: 'type-badge badge-undelete',
    PUBLISHED: 'type-badge badge-event'
};

export function classifyChannel(channel) {
    const ch = String(channel || '').trim();
    if (ch.startsWith('/event/')) return 'platform_event';
    if (ch.startsWith('/data/')) return 'cdc';
    if (ch.startsWith('/topic/')) return 'pushtopic';
    return 'generic';
}

export function normalizeChannelPath(rawInput, channelType = 'platform_event') {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/')) return trimmed;
    if (channelType === 'platform_event') return `/event/${trimmed}`;
    if (channelType === 'cdc') return `/data/${trimmed}`;
    if (channelType === 'pushtopic') return `/topic/${trimmed}`;
    return `/${trimmed}`;
}

export function extractEventObjectName(channel) {
    const ch = String(channel || '').trim();
    if (ch.startsWith('/event/')) {
        return ch.slice('/event/'.length).trim();
    }
    return '';
}

function deriveEntityFromChangeEvent(changeEventName) {
    if (!changeEventName) return '';
    if (changeEventName.endsWith('__ChangeEvent')) {
        return changeEventName.replace(/__ChangeEvent$/, '__c');
    }
    if (changeEventName.endsWith('ChangeEvent')) {
        return changeEventName.slice(0, -'ChangeEvent'.length);
    }
    return changeEventName;
}

function isCdcEntityEnabled(changeEventName, enabledSet) {
    if (!enabledSet || enabledSet.size === 0 || !changeEventName) return false;
    const lowerName = changeEventName.toLowerCase();
    if (enabledSet.has(lowerName)) return true;
    const derived = deriveEntityFromChangeEvent(changeEventName).toLowerCase();
    return Boolean(derived && enabledSet.has(derived));
}

export function extractChannelCatalog(allObjectsList = [], enabledCdcEntities = [], pushTopics = []) {
    const enabledSet = new Set();
    (Array.isArray(enabledCdcEntities) ? enabledCdcEntities : []).forEach((item) => {
        const val = typeof item === 'string' ? item : item && (item.SelectedEntity || item.selectedEntity);
        if (val) {
            enabledSet.add(String(val).trim().toLowerCase());
        }
    });

    const objects = Array.isArray(allObjectsList) ? allObjectsList : [];

    const platformEvents = objects
        .filter((o) => {
            if (!o || !o.name) return false;
            if (o.name.endsWith('__e')) return true;
            return o.name.endsWith('Event') && !o.name.endsWith('ChangeEvent') && o.name !== 'Event' && !o.queryable;
        })
        .map((o) => {
            const isCustom = o.custom === true || o.name.endsWith('__e');
            const isCreateable = o.createable === true;
            return {
                channel: `/event/${o.name}`,
                name: o.name,
                label: o.label || o.name,
                custom: isCustom,
                createable: isCreateable,
                channelType: 'platform_event',
                badge: isCreateable ? 'Publishable' : 'Read-Only'
            };
        })
        .sort((a, b) => {
            if (a.custom !== b.custom) return a.custom ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

    const publishableEvents = platformEvents.filter((e) => e.createable);

    const cdcEntities = objects
        .filter((o) => o && o.name && o.name.endsWith('ChangeEvent'))
        .map((o) => {
            const enabled = isCdcEntityEnabled(o.name, enabledSet);
            return {
                channel: `/data/${o.name}`,
                name: o.name,
                label: o.label || o.name,
                entityName: deriveEntityFromChangeEvent(o.name),
                isAllChannel: false,
                isCdcEnabled: enabled,
                channelType: 'cdc',
                badge: enabled ? 'CDC Enabled' : 'ChangeEvent'
            };
        })
        .sort((a, b) => {
            if (a.isCdcEnabled !== b.isCdcEnabled) return a.isCdcEnabled ? -1 : 1;
            return a.name.localeCompare(b.name);
        });

    const cdcChannels = [
        {
            channel: '/data/ChangeEvents',
            name: 'ChangeEvents',
            label: 'All Change Events (All CDC-Enabled Objects)',
            entityName: '',
            isAllChannel: true,
            isCdcEnabled: true,
            channelType: 'cdc',
            badge: 'All CDC'
        },
        ...cdcEntities
    ];

    const pushTopicChannels = (Array.isArray(pushTopics) ? pushTopics : [])
        .filter((pt) => pt && pt.Name)
        .map((pt) => {
            const operations = [];
            if (pt.NotifyForOperationCreate) operations.push('Create');
            if (pt.NotifyForOperationUpdate) operations.push('Update');
            if (pt.NotifyForOperationDelete) operations.push('Delete');
            if (pt.NotifyForOperationUndelete) operations.push('Undelete');
            const isActive = pt.IsActive !== false;
            return {
                id: pt.Id || pt.Name,
                channel: `/topic/${pt.Name}`,
                name: pt.Name,
                label: pt.Name,
                query: pt.Query || '',
                apiVersion: pt.ApiVersion || '',
                notifyForFields: pt.NotifyForFields || '',
                isActive,
                operations,
                channelType: 'pushtopic',
                badge: isActive ? 'Active' : 'Inactive'
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

    return {
        platformEvents,
        publishableEvents,
        cdcChannels,
        pushTopicChannels
    };
}

export function formatEmpError(error) {
    if (!error) return 'Unknown EMP API error.';
    if (typeof error === 'string') return error;
    const parts = [];
    if (typeof error.error === 'string' && error.error.trim()) {
        parts.push(error.error.trim());
    } else if (error.error && typeof error.error === 'object' && error.error.message) {
        parts.push(error.error.message);
    }
    if (error.failure && error.failure.message) {
        parts.push(error.failure.message);
    }
    if (error.message && !parts.includes(error.message)) {
        parts.push(error.message);
    }
    if (error.channel) {
        parts.push(`Channel: ${error.channel}`);
    }
    if (error.advice && error.advice.reconnect) {
        parts.push(`Advice: reconnect=${error.advice.reconnect}`);
    }
    if (parts.length > 0) {
        return parts.join(' • ');
    }
    try {
        return JSON.stringify(error);
    } catch {
        return String(error);
    }
}

export function isEmpContextFallbackError(error) {
    const msg = formatEmpError(error);
    return /onMessageCallback|not supported|pop[- ]?out|emp api.*disabled|not enabled|incompatible receiver/i.test(msg);
}

export function isTransientEmpReconnectError(error) {
    if (!error || typeof error !== 'object') return false;
    const adviceReconnect =
        error.advice && typeof error.advice.reconnect === 'string' ? error.advice.reconnect.trim().toLowerCase() : '';
    if (adviceReconnect === 'none') return false;

    const channel = typeof error.channel === 'string' ? error.channel.trim() : '';
    const errText =
        typeof error.error === 'string'
            ? error.error
            : error.error && typeof error.error === 'object' && typeof error.error.message === 'string'
              ? error.error.message
              : typeof error.message === 'string'
                ? error.message
                : '';

    if (/BAYEUX_BROWSER|limit exceeded|invalid session|authentication/i.test(errText)) {
        return false;
    }
    if (channel === '/meta/connect' && (adviceReconnect === 'handshake' || adviceReconnect === 'retry')) {
        return true;
    }
    if (/40[23]::Unknown client|Unknown client/i.test(errText) && adviceReconnect === 'handshake') {
        return true;
    }
    return false;
}

function formatPreviewValue(val) {
    if (val === null) return 'null';
    if (val === undefined) return 'undefined';
    if (typeof val === 'string') {
        const trimmed = val.length > 36 ? `${val.slice(0, 33)}...` : val;
        return `"${trimmed}"`;
    }
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    if (Array.isArray(val)) return `[${val.length}]`;
    return '{...}';
}

function buildPayloadKeySummary(payload, maxPairs = 4) {
    if (!payload || typeof payload !== 'object') return '';
    const allKeys = Object.keys(payload).filter((k) => k !== 'attributes');
    const primaryKeys = allKeys.filter((k) => !SYSTEM_EVENT_FIELDS.has(k));
    const keysToShow = primaryKeys.length > 0 ? primaryKeys : allKeys;
    if (keysToShow.length === 0) return '(empty payload)';
    return keysToShow
        .slice(0, maxPairs)
        .map((k) => `${k}=${formatPreviewValue(payload[k])}`)
        .join(', ');
}

export function normalizeEmpMessage(rawMessage, fallbackChannel = '', seq = 1, receivedAtDate = new Date()) {
    const msg = rawMessage && typeof rawMessage === 'object' ? rawMessage : { data: { payload: rawMessage } };
    const channel = String(msg.channel || fallbackChannel || '').trim();
    const channelType = classifyChannel(channel);
    const data = msg.data && typeof msg.data === 'object' ? msg.data : msg;
    const eventMeta = data.event && typeof data.event === 'object' ? data.event : {};
    const replayId = eventMeta.replayId !== undefined && eventMeta.replayId !== null ? eventMeta.replayId : null;
    const schema = data.schema || '';

    let payload = {};
    if (data.payload && typeof data.payload === 'object') {
        payload = data.payload;
    } else if (data.sobject && typeof data.sobject === 'object') {
        payload = data.sobject;
    } else if (msg.data && typeof msg.data === 'object') {
        payload = msg.data;
    } else {
        payload = msg;
    }

    const eventUuid = String(eventMeta.EventUuid || (payload && payload.EventUuid) || '');
    const header =
        payload && payload.ChangeEventHeader && typeof payload.ChangeEventHeader === 'object'
            ? payload.ChangeEventHeader
            : null;

    let entityName = '';
    let changeType = 'PUBLISHED';
    let recordIds = [];
    let changedFields = [];
    let nulledFields = [];
    let commitUser = '';
    let transactionKey = '';
    let commitTimestamp = null;
    let changeOrigin = '';
    let summary = '';

    if (header) {
        entityName = String(header.entityName || '');
        changeType = String(header.changeType || 'CHANGE').toUpperCase();
        recordIds = (Array.isArray(header.recordIds) ? header.recordIds : [])
            .map((id) => (isValidSalesforceId(id) ? to18CharId(id) : String(id)))
            .filter(Boolean);
        changedFields = Array.isArray(header.changedFields) ? header.changedFields.map(String) : [];
        nulledFields = Array.isArray(header.nulledFields) ? header.nulledFields.map(String) : [];
        commitUser = header.commitUser ? String(header.commitUser) : '';
        transactionKey = header.transactionKey ? String(header.transactionKey) : '';
        commitTimestamp = header.commitTimestamp || null;
        changeOrigin = header.changeOrigin ? String(header.changeOrigin) : '';

        const summaryParts = [`${changeType} ${entityName || 'Record'}`];
        if (changedFields.length > 0) {
            const shown = changedFields.slice(0, 4).join(', ');
            const extra = changedFields.length > 4 ? ` (+${changedFields.length - 4})` : '';
            summaryParts.push(`Changed: ${shown}${extra}`);
        }
        if (nulledFields.length > 0) {
            const shownNull = nulledFields.slice(0, 3).join(', ');
            summaryParts.push(`Nulled: ${shownNull}`);
        }
        summary = summaryParts.join(' • ');
    } else if (channelType === 'pushtopic' || (data.sobject && typeof data.sobject === 'object')) {
        changeType = String(eventMeta.type || 'PUSHTOPIC').toUpperCase();
        if (payload && payload.Id) {
            const cleanId = isValidSalesforceId(payload.Id) ? to18CharId(payload.Id) : String(payload.Id);
            if (cleanId) recordIds = [cleanId];
        }
        const fieldKeys = Object.keys(payload || {}).filter((k) => k !== 'Id' && k !== 'attributes');
        const preview = fieldKeys
            .slice(0, 3)
            .map((k) => `${k}=${formatPreviewValue(payload[k])}`)
            .join(', ');
        summary = `${changeType}${recordIds.length ? ` (${recordIds[0]})` : ''}${preview ? ` • ${preview}` : ''}`;
    } else {
        changeType = 'PUBLISHED';
        summary = buildPayloadKeySummary(payload);
    }

    const changeTypeBadgeClass =
        CHANGE_TYPE_BADGES[changeType] ||
        (changeType.startsWith('GAP') || changeType === 'OVERFLOW'
            ? 'type-badge badge-warn'
            : 'type-badge badge-event');

    const safeDate =
        receivedAtDate instanceof Date && !Number.isNaN(receivedAtDate.getTime()) ? receivedAtDate : new Date();
    const receivedAtIso = safeDate.toISOString();
    const formattedTime = safeDate.toLocaleTimeString();

    let rawJsonString = '';
    try {
        rawJsonString = JSON.stringify(msg);
    } catch {
        rawJsonString = '';
    }

    const searchableText = [
        channel,
        channelType,
        changeType,
        entityName,
        eventUuid,
        replayId !== null ? String(replayId) : '',
        ...recordIds,
        ...changedFields,
        ...nulledFields,
        rawJsonString
    ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

    return {
        id: `evt_${seq}_${replayId !== null ? replayId : safeDate.getTime()}`,
        seq,
        channel,
        channelType,
        replayId,
        eventUuid,
        schema,
        payload,
        rawMessage: msg,
        rawJsonString,
        entityName,
        changeType,
        changeTypeBadgeClass,
        recordIds,
        changedFields,
        nulledFields,
        commitUser,
        transactionKey,
        commitTimestamp,
        changeOrigin,
        summary,
        receivedAtIso,
        formattedTime,
        searchableText
    };
}

export function validateFilterExpression(queryText, useRegex = false) {
    const q = String(queryText || '').trim();
    if (!useRegex || !q) {
        return { valid: true, error: '' };
    }
    try {
        // eslint-disable-next-line no-new
        new RegExp(q, 'i');
        return { valid: true, error: '' };
    } catch (err) {
        return { valid: false, error: err.message || 'Invalid regular expression' };
    }
}

export function getValueByDotPath(obj, dotPath) {
    if (!obj || typeof obj !== 'object' || !dotPath) return undefined;
    const segments = [];
    String(dotPath)
        .trim()
        .split('.')
        .forEach((part) => {
            if (!part) return;
            const arrayMatch = /^([^[\]]+)\[(\d+)\]$/.exec(part);
            if (arrayMatch) {
                segments.push(arrayMatch[1]);
                segments.push(Number(arrayMatch[2]));
            } else {
                segments.push(part);
            }
        });

    let current = obj;
    for (const seg of segments) {
        if (current === null || current === undefined) return undefined;
        if (typeof seg === 'number') {
            if (!Array.isArray(current) || seg >= current.length) return undefined;
            current = current[seg];
        } else if (typeof current === 'object') {
            if (Object.prototype.hasOwnProperty.call(current, seg)) {
                current = current[seg];
            } else {
                const lower = seg.toLowerCase();
                const matchedKey = Object.keys(current).find((k) => k.toLowerCase() === lower);
                if (!matchedKey) return undefined;
                current = current[matchedKey];
            }
        } else {
            return undefined;
        }
    }
    return current;
}

function splitFilterClauses(queryText) {
    const clauses = [];
    let current = '';
    let quoteChar = '';
    for (let i = 0; i < queryText.length; i++) {
        const ch = queryText[i];
        const next = queryText[i + 1];
        if ((ch === '"' || ch === "'") && queryText[i - 1] !== '\\') {
            if (!quoteChar) {
                quoteChar = ch;
            } else if (quoteChar === ch) {
                quoteChar = '';
            }
            current += ch;
            continue;
        }
        if (!quoteChar) {
            if (ch === '&' && next === '&') {
                if (current.trim()) clauses.push(current.trim());
                current = '';
                i += 1;
                continue;
            }
            if (/\s/.test(ch)) {
                if (current.trim()) clauses.push(current.trim());
                current = '';
                continue;
            }
        }
        current += ch;
    }
    if (current.trim()) clauses.push(current.trim());
    return clauses;
}

function stripQuotes(val) {
    const s = String(val || '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1);
    }
    return s;
}

function lookupEventField(eventItem, path) {
    const fromPayload = getValueByDotPath(eventItem.payload, path);
    if (fromPayload !== undefined) return fromPayload;
    const fromRaw = getValueByDotPath(eventItem.rawMessage, path);
    if (fromRaw !== undefined) return fromRaw;
    return getValueByDotPath(
        {
            channel: eventItem.channel,
            channelType: eventItem.channelType,
            replayId: eventItem.replayId,
            eventUuid: eventItem.eventUuid,
            changeType: eventItem.changeType,
            entityName: eventItem.entityName,
            recordIds: eventItem.recordIds,
            changedFields: eventItem.changedFields,
            nulledFields: eventItem.nulledFields
        },
        path
    );
}

function evaluateClauseOperator(actual, op, expected) {
    if (Array.isArray(actual)) {
        const lowerExpected = expected.toLowerCase();
        if (op === '=') {
            return actual.some((item) => String(item).toLowerCase() === lowerExpected);
        }
        if (op === '!=') {
            return !actual.some((item) => String(item).toLowerCase() === lowerExpected);
        }
        if (op === '~') {
            return actual.some((item) => String(item).toLowerCase().includes(lowerExpected));
        }
        const numExpected = Number(expected);
        if (!Number.isFinite(numExpected)) return false;
        if (op === '>') return actual.length > numExpected;
        if (op === '>=') return actual.length >= numExpected;
        if (op === '<') return actual.length < numExpected;
        if (op === '<=') return actual.length <= numExpected;
        return false;
    }

    if (actual === undefined || actual === null) {
        const isNullExpected = expected.toLowerCase() === 'null';
        if (op === '=') return isNullExpected;
        if (op === '!=') return !isNullExpected;
        return false;
    }

    const actualStr = typeof actual === 'object' ? JSON.stringify(actual) : String(actual);
    const actualLower = actualStr.toLowerCase();
    const expectedLower = expected.toLowerCase();

    if (op === '=') return actualLower === expectedLower;
    if (op === '!=') return actualLower !== expectedLower;
    if (op === '~') return actualLower.includes(expectedLower);

    const numActual = Number(actual);
    const numExpected = Number(expected);
    if (Number.isFinite(numActual) && Number.isFinite(numExpected)) {
        if (op === '>') return numActual > numExpected;
        if (op === '>=') return numActual >= numExpected;
        if (op === '<') return numActual < numExpected;
        if (op === '<=') return numActual <= numExpected;
    }
    return false;
}

function matchesChangeTypeFilter(eventChangeType, filterVal) {
    if (!filterVal || filterVal === 'all') return true;
    const actual = String(eventChangeType || '').toUpperCase();
    const target = String(filterVal).toUpperCase();
    if (actual === target) return true;
    if (target === 'CREATE') return actual === 'CREATED';
    if (target === 'UPDATE') return actual === 'UPDATED';
    if (target === 'DELETE') return actual === 'DELETED';
    if (target === 'UNDELETE') return actual === 'UNDELETED';
    if (target === 'GAP') return actual.startsWith('GAP') || actual === 'OVERFLOW';
    return false;
}

export function compilePayloadFilter({
    queryText = '',
    useRegex = false,
    channelFilter = 'all',
    changeTypeFilter = 'all'
} = {}) {
    const trimmed = String(queryText || '').trim();
    const hasChannel = Boolean(channelFilter && channelFilter !== 'all');
    const hasChangeType = Boolean(changeTypeFilter && changeTypeFilter !== 'all');

    let compiledRe = null;
    let regexInvalid = false;
    let plainLower = '';
    let parsedClauses = null;

    if (trimmed) {
        if (useRegex) {
            try {
                compiledRe = new RegExp(trimmed, 'i');
            } catch {
                regexInvalid = true;
            }
        } else {
            const clauses = splitFilterClauses(trimmed);
            const exprRe = /^([A-Za-z0-9_.[\]]+)\s*(!=|>=|<=|=|~|>|<)\s*(.+)$/;
            const hasExpr = clauses.some((c) => exprRe.test(c));
            if (!hasExpr) {
                plainLower = trimmed.toLowerCase();
            } else {
                parsedClauses = clauses.map((clause) => {
                    const match = exprRe.exec(clause);
                    if (!match) {
                        return { isExpr: false, lowerText: stripQuotes(clause).toLowerCase() };
                    }
                    return {
                        isExpr: true,
                        path: match[1],
                        op: match[2],
                        expected: stripQuotes(match[3])
                    };
                });
            }
        }
    }

    return (eventItem) => {
        if (!eventItem) return false;
        if (hasChannel && eventItem.channel !== channelFilter) {
            return false;
        }
        if (hasChangeType && !matchesChangeTypeFilter(eventItem.changeType, changeTypeFilter)) {
            return false;
        }
        if (!trimmed) return true;
        if (regexInvalid) return false;
        if (compiledRe) {
            return (
                compiledRe.test(eventItem.rawJsonString || '') ||
                compiledRe.test(eventItem.summary || '') ||
                compiledRe.test(eventItem.channel || '')
            );
        }
        if (plainLower) {
            return (eventItem.searchableText || '').includes(plainLower);
        }
        return parsedClauses.every((c) => {
            if (!c.isExpr) {
                return (eventItem.searchableText || '').includes(c.lowerText);
            }
            const actual = lookupEventField(eventItem, c.path);
            return evaluateClauseOperator(actual, c.op, c.expected);
        });
    };
}

export function evaluatePayloadFilter(eventItem, filterState = {}) {
    return compilePayloadFilter(filterState)(eventItem);
}

export function formatDateOnly(date = new Date()) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

export function formatDateTimeLocal(date = new Date()) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}T${hh}:${min}:${ss}`;
}

export function buildPublisherFieldsFromDescribe(describe) {
    if (!describe || !Array.isArray(describe.fields)) return [];
    return describe.fields
        .filter((f) => f && f.createable === true)
        .map((f) => {
            const type = String(f.type || 'string').toLowerCase();
            const isBoolean = type === 'boolean';
            const activePicklists = (f.picklistValues || [])
                .filter((p) => p && p.active !== false)
                .map((p) => ({
                    label: p.label || p.value,
                    value: p.value
                }));
            const isPicklist = (type === 'picklist' || type === 'multipicklist') && activePicklists.length > 0;
            const isDate = type === 'date';
            const isDateTime = type === 'datetime';
            const isNumber = type === 'int' || type === 'double' || type === 'currency' || type === 'percent';
            const isTextarea = type === 'textarea';
            const isText = !isBoolean && !isPicklist && !isDate && !isDateTime && !isNumber && !isTextarea;
            const isRequired = f.nillable === false && f.defaultedOnCreate !== true && !isBoolean;
            const defaultValue = isBoolean
                ? Boolean(f.defaultValue)
                : f.defaultValue !== null && f.defaultValue !== undefined
                  ? String(f.defaultValue)
                  : '';

            let placeholder = `Enter ${f.label || f.name}...`;
            if (isDate) placeholder = 'YYYY-MM-DD';
            else if (isDateTime) placeholder = 'YYYY-MM-DDTHH:mm:ss';
            else if (isNumber) placeholder = type === 'int' ? '0' : '0.00';

            return {
                name: f.name,
                label: f.label || f.name,
                type,
                typeBadge: formatFieldTypeBadge(f),
                isCustom: f.custom === true || f.name.endsWith('__c'),
                isRequired,
                isBoolean,
                isPicklist,
                isDate,
                isDateTime,
                isNumber,
                isTextarea,
                isText,
                numberStep: type === 'int' ? '1' : 'any',
                length: f.length || 0,
                precision: f.precision || 0,
                scale: f.scale || 0,
                defaultValue,
                helpText: f.inlineHelpText || '',
                picklistOptions: activePicklists,
                placeholder
            };
        })
        .sort((a, b) => {
            if (a.isRequired !== b.isRequired) return a.isRequired ? -1 : 1;
            if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
}

export function createInitialFormValues(fields = []) {
    const formValues = {};
    (Array.isArray(fields) ? fields : []).forEach((f) => {
        if (!f || !f.name) return;
        formValues[f.name] = f.isBoolean ? Boolean(f.defaultValue) : f.defaultValue !== undefined ? f.defaultValue : '';
    });
    return formValues;
}

export function generateSampleValuesForFields(fields = [], nowDate = new Date()) {
    const formValues = {};
    const touchedFields = {};
    (Array.isArray(fields) ? fields : []).forEach((f) => {
        if (!f || !f.name) return;
        touchedFields[f.name] = true;
        if (f.isBoolean) {
            formValues[f.name] = true;
        } else if (f.isPicklist && Array.isArray(f.picklistOptions) && f.picklistOptions.length > 0) {
            formValues[f.name] = f.picklistOptions[0].value;
        } else if (f.isDate) {
            formValues[f.name] = formatDateOnly(nowDate);
        } else if (f.isDateTime) {
            formValues[f.name] = formatDateTimeLocal(nowDate);
        } else if (f.isNumber) {
            formValues[f.name] = f.type === 'int' ? '1' : f.scale > 0 ? (12.5).toFixed(Math.min(f.scale, 2)) : '100';
        } else if (f.type === 'email') {
            formValues[f.name] = 'dev.test@example.com';
        } else if (f.type === 'url') {
            formValues[f.name] = 'https://example.com';
        } else if (f.type === 'phone') {
            formValues[f.name] = '555-0199';
        } else if (f.type === 'id' || f.type === 'reference') {
            formValues[f.name] = '001000000000001AAA';
        } else {
            const cleanLabel = String(f.label || f.name)
                .replace(/[^a-zA-Z0-9 _-]/g, '')
                .trim();
            let sample = `Sample ${cleanLabel || f.name}`;
            if (f.length > 0 && sample.length > f.length) {
                sample = sample.slice(0, f.length);
            }
            formValues[f.name] = sample;
        }
    });
    return { formValues, touchedFields };
}

export function buildPublishPayload(fields = [], formValues = {}, touchedFields = {}) {
    const payload = {};
    const errors = [];
    const safeValues = formValues && typeof formValues === 'object' ? formValues : {};
    const safeTouched = touchedFields && typeof touchedFields === 'object' ? touchedFields : {};

    (Array.isArray(fields) ? fields : []).forEach((f) => {
        if (!f || !f.name) return;
        const raw = safeValues[f.name];

        if (f.isBoolean) {
            const boolVal = Boolean(raw);
            const defVal = Boolean(f.defaultValue);
            if (boolVal === true || boolVal !== defVal || safeTouched[f.name] === true) {
                payload[f.name] = boolVal;
            }
            return;
        }

        const strVal = raw === null || raw === undefined ? '' : String(raw).trim();
        if (strVal === '') {
            if (f.isRequired) {
                errors.push(`${f.label || f.name} (${f.name}) is required.`);
            }
            return;
        }

        if (f.type === 'int') {
            if (!/^-?\d+$/.test(strVal)) {
                errors.push(`${f.label || f.name} (${f.name}) must be a whole integer.`);
            } else {
                payload[f.name] = parseInt(strVal, 10);
            }
            return;
        }

        if (f.isNumber) {
            const num = Number(strVal);
            if (!Number.isFinite(num)) {
                errors.push(`${f.label || f.name} (${f.name}) must be a valid number.`);
            } else {
                payload[f.name] = num;
            }
            return;
        }

        if (f.isDateTime) {
            const parsed = new Date(strVal);
            if (Number.isNaN(parsed.getTime())) {
                errors.push(`${f.label || f.name} (${f.name}) must be a valid date/time.`);
            } else {
                payload[f.name] = parsed.toISOString();
            }
            return;
        }

        if (f.isDate) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(strVal)) {
                errors.push(`${f.label || f.name} (${f.name}) must be in YYYY-MM-DD format.`);
            } else {
                payload[f.name] = strVal;
            }
            return;
        }

        const rawStr = String(raw);
        if (f.length > 0 && rawStr.length > f.length) {
            errors.push(`${f.label || f.name} (${f.name}) exceeds max length (${f.length}).`);
        } else {
            payload[f.name] = rawStr;
        }
    });

    return { payload, errors };
}

export function hydrateFormValuesFromPayload(fields = [], payloadObj = {}) {
    const safePayload = payloadObj && typeof payloadObj === 'object' ? payloadObj : {};
    const lowerMap = new Map();
    Object.keys(safePayload).forEach((k) => {
        lowerMap.set(k.toLowerCase(), safePayload[k]);
    });

    const formValues = {};
    const touchedFields = {};

    (Array.isArray(fields) ? fields : []).forEach((f) => {
        if (!f || !f.name) return;
        const hasExact = Object.prototype.hasOwnProperty.call(safePayload, f.name);
        const hasCaseInsensitive = hasExact || lowerMap.has(f.name.toLowerCase());
        const incoming = hasExact ? safePayload[f.name] : lowerMap.get(f.name.toLowerCase());

        if (!hasCaseInsensitive || incoming === undefined || incoming === null) {
            formValues[f.name] = f.isBoolean
                ? Boolean(f.defaultValue)
                : f.defaultValue !== undefined
                  ? f.defaultValue
                  : '';
            return;
        }

        touchedFields[f.name] = true;
        if (f.isBoolean) {
            formValues[f.name] = typeof incoming === 'string' ? incoming.toLowerCase() === 'true' : Boolean(incoming);
        } else if (f.isDateTime) {
            const parsed = new Date(incoming);
            formValues[f.name] = Number.isNaN(parsed.getTime()) ? String(incoming) : formatDateTimeLocal(parsed);
        } else if (f.isDate) {
            const str = String(incoming);
            formValues[f.name] = /^\d{4}-\d{2}-\d{2}/.test(str) ? str.slice(0, 10) : str;
        } else if (typeof incoming === 'object') {
            formValues[f.name] = JSON.stringify(incoming);
        } else {
            formValues[f.name] = String(incoming);
        }
    });

    return { formValues, touchedFields };
}
