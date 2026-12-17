import { coerceValueForFieldType } from 'c/orgCockpitService';

export const EXCLUDED_CLONE_FIELD_TYPES = new Set(['address', 'location', 'base64', 'complexvalue']);

export const EXCLUDED_CLONE_API_NAMES = new Set([
    'Id',
    'MasterRecordId',
    'IsDeleted',
    'SystemModstamp',
    'CreatedDate',
    'CreatedById',
    'LastModifiedDate',
    'LastModifiedById',
    'LastActivityDate',
    'LastViewedDate',
    'LastReferencedDate'
]);

/**
 * Determine whether a field can be copied and submitted when cloning a record.
 */
export function isFieldCloneable(fieldMeta) {
    if (!fieldMeta || !fieldMeta.apiName) {
        return false;
    }
    if (fieldMeta.isCreateable !== true) {
        return false;
    }
    if (fieldMeta.isCalculated === true || fieldMeta.isAutoNumber === true) {
        return false;
    }
    if (EXCLUDED_CLONE_API_NAMES.has(fieldMeta.apiName)) {
        return false;
    }
    if (EXCLUDED_CLONE_FIELD_TYPES.has(String(fieldMeta.type || '').toLowerCase())) {
        return false;
    }
    return true;
}

/**
 * Build initial draft values for Clone Mode from inspected record fields.
 */
export function buildCloneDraftValues(
    allRecordFields = [],
    existingDirtyOverrides = {},
    { clearUniqueFields = true } = {}
) {
    const draftValues = {};
    const clearedUniqueFields = [];
    let cloneableCount = 0;

    (Array.isArray(allRecordFields) ? allRecordFields : []).forEach((f) => {
        if (!isFieldCloneable(f)) {
            return;
        }
        cloneableCount++;
        const hasOverride =
            Boolean(existingDirtyOverrides) && Object.prototype.hasOwnProperty.call(existingDirtyOverrides, f.apiName);
        if (hasOverride) {
            draftValues[f.apiName] = existingDirtyOverrides[f.apiName];
        } else if (
            clearUniqueFields &&
            f.isUnique === true &&
            f.rawValue !== null &&
            f.rawValue !== undefined &&
            f.rawValue !== ''
        ) {
            draftValues[f.apiName] = '';
            clearedUniqueFields.push(f.apiName);
        } else if (f.rawValue !== null && f.rawValue !== undefined) {
            draftValues[f.apiName] = f.rawValue;
        } else {
            draftValues[f.apiName] = f.isBoolean ? false : '';
        }
    });

    return { draftValues, clearedUniqueFields, cloneableCount };
}

/**
 * Build a REST POST / UI API insert payload from Clone Mode draft values.
 */
export function buildCloneInsertPayload(allRecordFields = [], cloneDraftValues = {}) {
    const payload = {};
    const safeDrafts = cloneDraftValues && typeof cloneDraftValues === 'object' ? cloneDraftValues : {};

    (Array.isArray(allRecordFields) ? allRecordFields : []).forEach((f) => {
        if (!isFieldCloneable(f)) {
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(safeDrafts, f.apiName)) {
            return;
        }
        const rawDraft = safeDrafts[f.apiName];
        if (rawDraft === '' || rawDraft === null || rawDraft === undefined) {
            return;
        }
        const coerced = coerceValueForFieldType(rawDraft, f.type || 'string');
        if (coerced === null || coerced === undefined || coerced === '') {
            return;
        }
        payload[f.apiName] = coerced;
    });

    return payload;
}
