import { formatFieldTypeBadge } from 'c/orgCockpitService';

function formatDiffValue(rawVal) {
    if (rawVal === null || rawVal === undefined || rawVal === '') {
        return { text: '', isNull: true };
    }
    if (typeof rawVal === 'object') {
        try {
            return { text: JSON.stringify(rawVal), isNull: false };
        } catch {
            return { text: String(rawVal), isNull: false };
        }
    }
    return { text: String(rawVal), isNull: false };
}

/**
 * Pick default Left/Right record IDs from open console record tabs.
 */
export function selectDefaultDiffPair(recordTabs, preferredRecordId = '') {
    const tabs = Array.isArray(recordTabs) ? recordTabs.filter((t) => t && t.recordId) : [];
    if (tabs.length === 0) {
        return { leftId: preferredRecordId || '', rightId: '' };
    }
    const focusedTab = tabs.find((t) => t.isFocused);
    const preferredTab = preferredRecordId ? tabs.find((t) => t.recordId === preferredRecordId) : null;
    const leftTab = focusedTab || preferredTab || tabs[0];
    const leftId = leftTab.recordId;
    const leftPrefix = leftId.slice(0, 3);

    const others = tabs.filter((t) => t.recordId !== leftId);
    if (others.length === 0) {
        return { leftId, rightId: '' };
    }
    const sameType = others.find(
        (t) =>
            (leftTab.objectApiName && t.objectApiName && t.objectApiName === leftTab.objectApiName) ||
            (leftPrefix && t.recordId.slice(0, 3) === leftPrefix)
    );
    return {
        leftId,
        rightId: (sameType || others[0]).recordId
    };
}

/**
 * Compare two Salesforce records field-by-field using their REST payloads and optional describes.
 */
export function computeRecordFieldDiff({ recordA = {}, recordB = {}, describeA = null, describeB = null } = {}) {
    const recA = recordA && typeof recordA === 'object' ? recordA : {};
    const recB = recordB && typeof recordB === 'object' ? recordB : {};

    const metaMapA = new Map();
    const metaMapB = new Map();
    ((describeA && describeA.fields) || []).forEach((f) => {
        if (f && f.name) metaMapA.set(f.name, f);
    });
    ((describeB && describeB.fields) || []).forEach((f) => {
        if (f && f.name) metaMapB.set(f.name, f);
    });

    const fieldNames = new Set();
    metaMapA.forEach((_, name) => fieldNames.add(name));
    metaMapB.forEach((_, name) => fieldNames.add(name));
    Object.keys(recA).forEach((k) => {
        if (k !== 'attributes' && !metaMapA.has(k) && typeof recA[k] !== 'object') {
            fieldNames.add(k);
        }
    });
    Object.keys(recB).forEach((k) => {
        if (k !== 'attributes' && !metaMapB.has(k) && typeof recB[k] !== 'object') {
            fieldNames.add(k);
        }
    });

    const rows = [];
    let changedCount = 0;
    let sameCount = 0;
    let onlyACount = 0;
    let onlyBCount = 0;

    fieldNames.forEach((apiName) => {
        const metaA = metaMapA.get(apiName);
        const metaB = metaMapB.get(apiName);
        const meta = metaA || metaB;

        const hasInA = metaMapA.size > 0 ? metaMapA.has(apiName) : Object.prototype.hasOwnProperty.call(recA, apiName);
        const hasInB = metaMapB.size > 0 ? metaMapB.has(apiName) : Object.prototype.hasOwnProperty.call(recB, apiName);

        const formattedA = hasInA ? formatDiffValue(recA[apiName]) : { text: '', isNull: true };
        const formattedB = hasInB ? formatDiffValue(recB[apiName]) : { text: '', isNull: true };

        const isBothNull = formattedA.isNull && formattedB.isNull;
        let status = 'same';
        let statusLabel = 'Same';
        let rowClass = 'diff-row-same';
        let badgeClass = 'type-badge';

        if (!hasInB && hasInA) {
            status = 'onlyA';
            statusLabel = 'Only A';
            rowClass = 'diff-row-only-a';
            badgeClass = 'type-badge diff-badge-only-a';
            onlyACount++;
        } else if (!hasInA && hasInB) {
            status = 'onlyB';
            statusLabel = 'Only B';
            rowClass = 'diff-row-only-b';
            badgeClass = 'type-badge diff-badge-only-b';
            onlyBCount++;
        } else if (formattedA.text !== formattedB.text) {
            status = 'changed';
            statusLabel = 'Changed';
            rowClass = 'diff-row-changed';
            badgeClass = 'type-badge diff-badge-changed';
            changedCount++;
        } else {
            sameCount++;
        }

        const label = (meta && meta.label) || apiName;
        const typeLabel = meta ? formatFieldTypeBadge(meta) : 'string';
        const isCustom = Boolean((meta && meta.custom === true) || apiName.endsWith('__c'));

        rows.push({
            apiName,
            label,
            typeLabel,
            isCustom,
            valueA: formattedA.text,
            valueB: formattedB.text,
            isANull: formattedA.isNull,
            isBNull: formattedB.isNull,
            isBothNull,
            isDifferent: status !== 'same',
            status,
            statusLabel,
            rowClass,
            badgeClass,
            _searchText: `${apiName}\n${label}\n${formattedA.text}\n${formattedB.text}`.toLowerCase()
        });
    });

    rows.sort((a, b) => {
        if (a.apiName === 'Id') return -1;
        if (b.apiName === 'Id') return 1;
        if (a.apiName === 'Name') return -1;
        if (b.apiName === 'Name') return 1;
        return a.apiName.localeCompare(b.apiName);
    });

    return {
        rows,
        summary: {
            totalFields: rows.length,
            changedCount,
            sameCount,
            onlyACount,
            onlyBCount
        }
    };
}
