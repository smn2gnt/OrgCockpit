import { isValidSalesforceId, to18CharId } from 'c/orgCockpitService';
import { extractRecordIdFromPathname } from './workspaceHandoff';

/**
 * Extract the Salesforce record ID, object API name, and display label from a workspace tab info object.
 */
function resolveTabRecordMeta(tab) {
    if (!tab || typeof tab !== 'object') return null;
    const attrs = (tab.pageReference && tab.pageReference.attributes) || {};
    const candidates = [tab.recordId, attrs.recordId, extractRecordIdFromPathname(tab.url || '')];
    let recordId = '';
    for (const candidate of candidates) {
        if (candidate && isValidSalesforceId(candidate)) {
            recordId = to18CharId(candidate);
            break;
        }
    }
    if (!recordId) return null;

    const objectApiName =
        (typeof tab.objectApiName === 'string' && tab.objectApiName.trim()) ||
        (typeof attrs.objectApiName === 'string' && attrs.objectApiName.trim()) ||
        '';
    const rawTitle = (tab.title || tab.customTitle || '').trim();
    return {
        tabId: tab.tabId || '',
        parentTabId: tab.parentTabId || '',
        isSubtab: Boolean(tab.isSubtab),
        isFocused: Boolean(tab.focused),
        recordId,
        objectApiName,
        title: rawTitle || recordId
    };
}

/**
 * Recursively walk `getAllTabInfo()` results (primary tabs + nested subtabs) and return
 * deduplicated record tabs in workspace order.
 */
export function extractConsoleRecordTabs(allTabInfo) {
    if (!Array.isArray(allTabInfo) || allTabInfo.length === 0) return [];
    const byRecordId = new Map();

    const visit = (tabs, fallbackParentId = '') => {
        if (!Array.isArray(tabs)) return;
        for (const tab of tabs) {
            if (!tab || typeof tab !== 'object') continue;
            const meta = resolveTabRecordMeta(tab);
            if (meta) {
                if (!meta.parentTabId && fallbackParentId) {
                    meta.parentTabId = fallbackParentId;
                }
                const existing = byRecordId.get(meta.recordId);
                if (!existing) {
                    byRecordId.set(meta.recordId, meta);
                } else if (meta.isFocused && !existing.isFocused) {
                    byRecordId.set(meta.recordId, { ...existing, ...meta });
                }
            }
            if (Array.isArray(tab.subtabs) && tab.subtabs.length > 0) {
                visit(tab.subtabs, tab.tabId || fallbackParentId);
            }
        }
    };

    visit(allTabInfo);
    return Array.from(byRecordId.values());
}

/**
 * Find all tabIds (including duplicate tabs/subtabs of the same record) whose record ID matches `targetIds`.
 */
export function findMatchingConsoleTabIds(allTabInfo, targetRecordIds) {
    if (!Array.isArray(allTabInfo) || !Array.isArray(targetRecordIds) || targetRecordIds.length === 0) {
        return [];
    }
    const targetSet = new Set(
        targetRecordIds.map((id) => (isValidSalesforceId(id) ? to18CharId(id) : '')).filter(Boolean)
    );
    if (targetSet.size === 0) return [];

    const matchedTabIds = [];
    const seenTabIds = new Set();

    const visit = (tabs) => {
        if (!Array.isArray(tabs)) return;
        for (const tab of tabs) {
            if (!tab || typeof tab !== 'object') continue;
            const meta = resolveTabRecordMeta(tab);
            if (meta && meta.tabId && targetSet.has(meta.recordId) && !seenTabIds.has(meta.tabId)) {
                seenTabIds.add(meta.tabId);
                matchedTabIds.push(meta.tabId);
            }
            if (Array.isArray(tab.subtabs) && tab.subtabs.length > 0) {
                visit(tab.subtabs);
            }
        }
    };

    visit(allTabInfo);
    return matchedTabIds;
}

/**
 * Pick default Left/Right record IDs from open console record tabs:
 * Left = focused record tab (or first tab),
 * Right = next distinct tab (preferring same objectApiName or 3-char key prefix).
 */
export function pickDefaultDiffTabPair(recordTabs) {
    if (!Array.isArray(recordTabs) || recordTabs.length === 0) {
        return { leftId: '', rightId: '' };
    }
    const focusedIdx = recordTabs.findIndex((t) => t && t.isFocused);
    const leftTab = focusedIdx >= 0 ? recordTabs[focusedIdx] : recordTabs[0];
    const leftId = leftTab.recordId || '';
    const leftPrefix = leftId.slice(0, 3);

    const candidates = recordTabs.filter((t) => t && t.recordId && t.recordId !== leftId);
    if (candidates.length === 0) {
        return { leftId, rightId: '' };
    }

    const sameType = candidates.find(
        (t) =>
            (leftTab.objectApiName && t.objectApiName && t.objectApiName === leftTab.objectApiName) ||
            (leftPrefix && t.recordId.slice(0, 3) === leftPrefix)
    );
    return {
        leftId,
        rightId: (sameType || candidates[0]).recordId
    };
}
