export const SKIP_COLUMN_VALUE = '__SKIP__';
export const UNMAPPED_COLUMN_VALUE = '__UNMAPPED__';
export const UPSERT_ID_FIELD = 'Id';
export const VALUE_MODE_SOURCE = 'source';
export const VALUE_MODE_FIXED = 'fixed';
export const VALUE_MODE_NULL = 'null';
export const VALUE_MODE_DEFAULT_IF_BLANK = 'default_if_blank';

const VALID_VALUE_MODES = new Set([VALUE_MODE_SOURCE, VALUE_MODE_FIXED, VALUE_MODE_NULL, VALUE_MODE_DEFAULT_IF_BLANK]);

const METADATA_SKIP_COLUMNS = new Set(['_object', '_status', '_action', '_error', '_errors', '_row', '_recordid']);

export function isValidSalesforceId(str) {
    if (!str || typeof str !== 'string') return false;
    return /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(str.trim());
}

export function detectInputFormat(rawText) {
    if (!rawText || typeof rawText !== 'string') return 'csv';
    const stripped = rawText.replace(/^\uFEFF/, '').trim();
    if (!stripped) return 'csv';
    if (stripped.startsWith('[') || stripped.startsWith('{')) {
        return 'json';
    }

    let inQuotes = false;
    let tabs = 0;
    let commas = 0;
    let semicolons = 0;

    for (let i = 0; i < stripped.length; i++) {
        const ch = stripped[i];
        if (ch === '"') {
            if (inQuotes && stripped[i + 1] === '"') {
                i++;
            } else {
                inQuotes = !inQuotes;
            }
            continue;
        }
        if (!inQuotes) {
            if (ch === '\r' || ch === '\n') {
                break;
            }
            if (ch === '\t') tabs++;
            else if (ch === ',') commas++;
            else if (ch === ';') semicolons++;
        }
    }

    if (tabs > 0 && tabs >= commas) return 'tsv';
    if (semicolons > commas && commas === 0) return 'semicolon';
    return 'csv';
}

export function parseDelimitedText(text, delimiter = ',') {
    const warnings = [];
    if (!text || typeof text !== 'string') {
        return { headers: [], rows: [], warnings };
    }

    const clean = text.replace(/^\uFEFF/, '');
    if (!clean.trim()) {
        return { headers: [], rows: [], warnings };
    }

    const rawRows = [];
    let currentRow = [];
    let cellParts = [];
    let segStart = 0;
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i > segStart) {
                    cellParts.push(clean.slice(segStart, i));
                }
                if (clean[i + 1] === '"') {
                    cellParts.push('"');
                    i++;
                } else {
                    inQuotes = false;
                }
                segStart = i + 1;
            }
        } else if (ch === '"' && cellParts.length === 0 && i === segStart) {
            inQuotes = true;
            segStart = i + 1;
        } else if (ch === delimiter) {
            const val =
                cellParts.length === 0
                    ? clean.slice(segStart, i)
                    : i > segStart
                      ? cellParts.join('') + clean.slice(segStart, i)
                      : cellParts.join('');
            currentRow.push(val);
            cellParts = [];
            segStart = i + 1;
        } else if (ch === '\r' || ch === '\n') {
            const val =
                cellParts.length === 0
                    ? clean.slice(segStart, i)
                    : i > segStart
                      ? cellParts.join('') + clean.slice(segStart, i)
                      : cellParts.join('');
            currentRow.push(val);
            rawRows.push(currentRow);
            currentRow = [];
            cellParts = [];
            if (ch === '\r' && clean[i + 1] === '\n') {
                i++;
            }
            segStart = i + 1;
        }
    }

    const tailVal =
        cellParts.length === 0
            ? clean.slice(segStart)
            : clean.length > segStart
              ? cellParts.join('') + clean.slice(segStart)
              : cellParts.join('');
    if (inQuotes) {
        warnings.push('Unclosed double-quoted field detected at end of input.');
    }
    if (currentRow.length > 0 || tailVal !== '') {
        currentRow.push(tailVal);
        rawRows.push(currentRow);
    }

    const nonEmptyRows = rawRows.filter((row) => row.some((val) => val !== ''));
    if (nonEmptyRows.length === 0) {
        return { headers: [], rows: [], warnings };
    }

    const rawHeaders = nonEmptyRows[0];
    const seenHeaders = new Set();
    const headers = rawHeaders.map((rawHeader, idx) => {
        const trimmed = String(rawHeader ?? '').trim();
        let name = trimmed || `Column_${idx + 1}`;
        if (!trimmed) {
            warnings.push(`Empty header at column ${idx + 1} was named "${name}".`);
        }
        if (seenHeaders.has(name)) {
            let suffix = 2;
            while (seenHeaders.has(`${name} (${suffix})`)) {
                suffix++;
            }
            const uniqueName = `${name} (${suffix})`;
            warnings.push(`Duplicate header "${name}" renamed to "${uniqueName}".`);
            name = uniqueName;
        }
        seenHeaders.add(name);
        return name;
    });

    const rows = [];
    let extraCellRowCount = 0;
    for (let r = 1; r < nonEmptyRows.length; r++) {
        const rawRow = nonEmptyRows[r];
        if (rawRow.length > headers.length) {
            extraCellRowCount++;
        }
        const rowObj = {};
        for (let c = 0; c < headers.length; c++) {
            rowObj[headers[c]] = c < rawRow.length ? rawRow[c] : '';
        }
        rows.push(rowObj);
    }

    if (extraCellRowCount > 0) {
        warnings.push(`${extraCellRowCount} row(s) had extra cells beyond the header count; extra cells were ignored.`);
    }

    return { headers, rows, warnings };
}

export function parseJsonInput(text) {
    const warnings = [];
    if (!text || typeof text !== 'string' || !text.trim()) {
        return { headers: [], rows: [], detectedObjectType: '', warnings, error: '' };
    }

    const clean = text.replace(/^\uFEFF/, '').trim();
    let parsed;
    try {
        parsed = JSON.parse(clean);
    } catch (err) {
        return {
            headers: [],
            rows: [],
            detectedObjectType: '',
            warnings,
            error: 'Invalid JSON: ' + (err && err.message ? err.message : String(err))
        };
    }

    let detectedObjectType = '';
    let rawItems = null;

    if (Array.isArray(parsed)) {
        rawItems = parsed;
    } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.records)) {
            rawItems = parsed.records;
        } else if (parsed.fields && typeof parsed.fields === 'object' && !Array.isArray(parsed.fields)) {
            if (typeof parsed.objectApiName === 'string' && parsed.objectApiName.trim()) {
                detectedObjectType = parsed.objectApiName.trim();
            }
            const flatRecord = { ...parsed.fields };
            if (parsed.recordId && !Object.prototype.hasOwnProperty.call(flatRecord, 'Id')) {
                flatRecord.Id = parsed.recordId;
            }
            rawItems = [flatRecord];
        } else {
            rawItems = [parsed];
        }
    }

    if (!Array.isArray(rawItems)) {
        return {
            headers: [],
            rows: [],
            detectedObjectType: '',
            warnings,
            error: 'JSON input must be an object, an array of objects, or a Salesforce { records: [...] } payload.'
        };
    }

    const headerSet = new Set();
    const rows = [];
    let skippedNonObjects = 0;

    rawItems.forEach((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            skippedNonObjects++;
            return;
        }
        if (!detectedObjectType && item.attributes && typeof item.attributes.type === 'string') {
            detectedObjectType = item.attributes.type.trim();
        }
        const flat = {};
        Object.keys(item).forEach((key) => {
            if (key === 'attributes') return;
            const val = item[key];
            if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
                Object.keys(val).forEach((subKey) => {
                    if (subKey === 'attributes') return;
                    const colName = `${key}.${subKey}`;
                    const subVal = val[subKey];
                    flat[colName] = subVal !== null && typeof subVal === 'object' ? JSON.stringify(subVal) : subVal;
                    headerSet.add(colName);
                });
            } else if (Array.isArray(val)) {
                flat[key] = JSON.stringify(val);
                headerSet.add(key);
            } else {
                flat[key] = val;
                headerSet.add(key);
            }
        });
        rows.push(flat);
    });

    if (skippedNonObjects > 0) {
        warnings.push(`Skipped ${skippedNonObjects} non-object JSON item(s).`);
    }

    return {
        headers: Array.from(headerSet),
        rows,
        detectedObjectType,
        warnings,
        error: ''
    };
}

export function parseImportData(rawText, formatOverride = 'auto') {
    const clean = typeof rawText === 'string' ? rawText : '';
    if (!clean.trim()) {
        return {
            format: formatOverride === 'auto' ? 'csv' : formatOverride,
            detectedFormat: '',
            headers: [],
            rows: [],
            detectedObjectType: '',
            detectedKeyPrefix: '',
            warnings: [],
            error: ''
        };
    }

    const detectedFormat = detectInputFormat(clean);
    const format = !formatOverride || formatOverride === 'auto' ? detectedFormat : formatOverride;

    let result;
    if (format === 'json') {
        result = parseJsonInput(clean);
    } else if (format === 'tsv') {
        result = { ...parseDelimitedText(clean, '\t'), detectedObjectType: '', error: '' };
    } else if (format === 'semicolon') {
        result = { ...parseDelimitedText(clean, ';'), detectedObjectType: '', error: '' };
    } else {
        result = { ...parseDelimitedText(clean, ','), detectedObjectType: '', error: '' };
    }

    let detectedKeyPrefix = '';
    const idHeader = result.headers.find((h) => h.toLowerCase() === 'id');
    if (idHeader) {
        for (const row of result.rows) {
            const candidate = row[idHeader];
            if (typeof candidate === 'string' && isValidSalesforceId(candidate)) {
                detectedKeyPrefix = candidate.trim().slice(0, 3);
                break;
            }
        }
    }

    return {
        format,
        detectedFormat,
        headers: result.headers,
        rows: result.rows,
        detectedObjectType: result.detectedObjectType || '',
        detectedKeyPrefix,
        warnings: result.warnings || [],
        error: result.error || ''
    };
}

export function parseRelationshipTarget(expr, objectDescribe) {
    if (!expr || typeof expr !== 'string' || !objectDescribe || !Array.isArray(objectDescribe.fields)) {
        return null;
    }
    const match = /^([a-zA-Z0-9_]+)[.:]([a-zA-Z0-9_]+)$/.exec(expr.trim());
    if (!match) return null;

    const [, relPart, extPart] = match;
    const relLower = relPart.toLowerCase();
    const relField = objectDescribe.fields.find(
        (f) => f.relationshipName && f.relationshipName.toLowerCase() === relLower
    );
    if (!relField) return null;

    return {
        targetField: `${relField.relationshipName}.${extPart}`,
        relationshipName: relField.relationshipName,
        externalIdField: extPart,
        lookupFieldName: relField.name,
        referenceTo: Array.isArray(relField.referenceTo) ? relField.referenceTo : []
    };
}

export function getExternalIdFields(objectDescribe) {
    const fields = Array.isArray(objectDescribe?.fields) ? objectDescribe.fields : [];
    const extFields = fields
        .filter((f) => f.name !== UPSERT_ID_FIELD && (f.externalId === true || f.idLookup === true))
        .sort((a, b) => {
            if (Boolean(a.externalId) !== Boolean(b.externalId)) {
                return a.externalId ? -1 : 1;
            }
            return a.name.localeCompare(b.name);
        })
        .map((f) => ({
            name: f.name,
            label: f.label ? `${f.name} (${f.label})` : f.name,
            badge: f.externalId ? 'EXT ID' : 'ID LOOKUP',
            isCustomExternalId: f.externalId === true
        }));

    extFields.push({
        name: UPSERT_ID_FIELD,
        label: 'Id (Auto-split Update / Insert)',
        badge: 'ID',
        isCustomExternalId: false
    });

    return extFields;
}

function getSampleValueForColumn(rows, columnName) {
    if (!Array.isArray(rows)) return '';
    for (const row of rows) {
        const val = row[columnName];
        if (val !== undefined && val !== null) {
            const str = String(val).trim();
            if (str !== '') {
                return str.length > 60 ? str.slice(0, 57) + '...' : str;
            }
        }
    }
    return '';
}

function isFieldWritableForAction(fieldMeta, action, externalIdField) {
    if (!fieldMeta) return false;
    if (action === 'delete') return fieldMeta.name === 'Id';
    if (action === 'insert') return fieldMeta.createable === true;
    if (action === 'update') return fieldMeta.name === 'Id' || fieldMeta.updateable === true;
    if (action === 'upsert') {
        if (fieldMeta.name === externalIdField || (externalIdField === 'Id' && fieldMeta.name === 'Id')) {
            return true;
        }
        return fieldMeta.createable === true || fieldMeta.updateable === true;
    }
    return false;
}

export function isKeyTargetField(targetField, isRelationshipRef, action, externalIdField) {
    if (action === 'delete') return true;
    if (isRelationshipRef || !targetField) return false;
    if (action === 'update' && targetField === 'Id') return true;
    if (action === 'upsert' && targetField === externalIdField) return true;
    return false;
}

export function normalizeValueMode(valueMode, { isVirtual = false, isKeyField = false, action = 'insert' } = {}) {
    if (action === 'delete' || isKeyField) {
        return VALUE_MODE_SOURCE;
    }
    if (isVirtual) {
        return valueMode === VALUE_MODE_NULL ? VALUE_MODE_NULL : VALUE_MODE_FIXED;
    }
    return VALID_VALUE_MODES.has(valueMode) ? valueMode : VALUE_MODE_SOURCE;
}

export function evaluateColumnMapping(
    sourceColumn,
    sampleValue,
    targetField,
    objectDescribe,
    action,
    externalIdField,
    autoSkippedReason = '',
    options = {}
) {
    const fields = Array.isArray(objectDescribe?.fields) ? objectDescribe.fields : [];
    const fieldByLowerName =
        options?._fieldByLowerName instanceof Map
            ? options._fieldByLowerName
            : new Map(fields.map((f) => [f.name.toLowerCase(), f]));
    const isVirtual = Boolean(options?.isVirtual);
    const rawOverride =
        options?.overrideValue === undefined || options?.overrideValue === null ? '' : String(options.overrideValue);
    const rawValueMode = options?.valueMode;

    if (!targetField || targetField === SKIP_COLUMN_VALUE) {
        return {
            sourceColumn,
            sampleValue,
            targetField: SKIP_COLUMN_VALUE,
            isRelationshipRef: false,
            relationshipName: '',
            externalIdField: '',
            lookupFieldName: '',
            fieldMeta: null,
            isVirtual,
            valueMode: VALUE_MODE_SOURCE,
            overrideValue: '',
            status: autoSkippedReason ? `Skipped (${autoSkippedReason})` : 'Skipped',
            statusBadgeClass: 'type-badge',
            autoSkippedReason
        };
    }

    if (targetField === UNMAPPED_COLUMN_VALUE) {
        const mode = isVirtual
            ? normalizeValueMode(rawValueMode, { isVirtual: true, isKeyField: false, action })
            : VALUE_MODE_SOURCE;
        const overrideValue = isVirtual && mode !== VALUE_MODE_NULL ? rawOverride : '';
        return {
            sourceColumn,
            sampleValue,
            targetField: UNMAPPED_COLUMN_VALUE,
            isRelationshipRef: false,
            relationshipName: '',
            externalIdField: '',
            lookupFieldName: '',
            fieldMeta: null,
            isVirtual,
            valueMode: mode,
            overrideValue,
            status: isVirtual ? 'Select Field' : 'Unmapped',
            statusBadgeClass: 'type-badge warn',
            autoSkippedReason: ''
        };
    }

    if (targetField.includes('.') || targetField.includes(':')) {
        const rel = parseRelationshipTarget(targetField, objectDescribe);
        const mode = normalizeValueMode(rawValueMode, { isVirtual, isKeyField: false, action });
        const overrideValue = mode === VALUE_MODE_SOURCE || mode === VALUE_MODE_NULL ? '' : rawOverride;
        if (rel) {
            let status = 'Rel Lookup';
            let statusBadgeClass = 'type-badge formula';
            if (action === 'delete') {
                status = 'Unused on Delete';
                statusBadgeClass = 'type-badge warn';
            } else if (mode === VALUE_MODE_NULL) {
                status = 'Rel (Null)';
                statusBadgeClass = 'type-badge custom';
            } else if (mode === VALUE_MODE_FIXED) {
                status = 'Rel (Fixed)';
                statusBadgeClass = 'type-badge formula';
            } else if (mode === VALUE_MODE_DEFAULT_IF_BLANK) {
                status = 'Rel (Default)';
                statusBadgeClass = 'type-badge good';
            }
            return {
                sourceColumn,
                sampleValue,
                targetField: rel.targetField,
                isRelationshipRef: true,
                relationshipName: rel.relationshipName,
                externalIdField: rel.externalIdField,
                lookupFieldName: rel.lookupFieldName,
                fieldMeta: fieldByLowerName.get(rel.lookupFieldName.toLowerCase()) || null,
                isVirtual,
                valueMode: mode,
                overrideValue,
                status,
                statusBadgeClass,
                autoSkippedReason: ''
            };
        }
        return {
            sourceColumn,
            sampleValue,
            targetField,
            isRelationshipRef: false,
            relationshipName: '',
            externalIdField: '',
            lookupFieldName: '',
            fieldMeta: null,
            isVirtual,
            valueMode: mode,
            overrideValue,
            status: 'Invalid Rel',
            statusBadgeClass: 'type-badge error',
            autoSkippedReason: ''
        };
    }

    const fieldMeta = fieldByLowerName.get(targetField.toLowerCase()) || null;
    const canonicalName = fieldMeta ? fieldMeta.name : targetField;
    const isKeyField = isKeyTargetField(canonicalName, false, action, externalIdField);
    const mode = normalizeValueMode(rawValueMode, { isVirtual, isKeyField, action });
    const overrideValue = mode === VALUE_MODE_SOURCE || mode === VALUE_MODE_NULL ? '' : rawOverride;

    let status = 'Mapped';
    let statusBadgeClass = 'type-badge good';

    if (action === 'delete') {
        if (canonicalName === 'Id' && !isVirtual) {
            status = 'Delete Key';
            statusBadgeClass = 'type-badge good';
        } else {
            status = 'Unused on Delete';
            statusBadgeClass = 'type-badge warn';
        }
    } else if (!fieldMeta && objectDescribe) {
        status = 'Unknown Field';
        statusBadgeClass = 'type-badge error';
    } else if (isVirtual && isKeyField) {
        status = 'Key (Needs Data)';
        statusBadgeClass = 'type-badge error';
    } else if (action === 'insert' && canonicalName === 'Id' && isVirtual) {
        status = 'Ignored on Insert';
        statusBadgeClass = 'type-badge warn';
    } else if (!isVirtual && action === 'update' && canonicalName === 'Id') {
        status = 'Record ID';
        statusBadgeClass = 'type-badge good';
    } else if (!isVirtual && action === 'upsert' && canonicalName === externalIdField) {
        status = 'Match Key';
        statusBadgeClass = 'type-badge good';
    } else if (fieldMeta && !isFieldWritableForAction(fieldMeta, action, externalIdField)) {
        status = 'Read-Only';
        statusBadgeClass = 'type-badge warn';
    } else if (mode === VALUE_MODE_NULL) {
        status = 'Set Null';
        statusBadgeClass = 'type-badge custom';
    } else if (mode === VALUE_MODE_FIXED) {
        status = 'Fixed Value';
        statusBadgeClass = 'type-badge formula';
    } else if (mode === VALUE_MODE_DEFAULT_IF_BLANK) {
        status = 'Default/Blank';
        statusBadgeClass = 'type-badge good';
    }

    return {
        sourceColumn,
        sampleValue,
        targetField: canonicalName,
        isRelationshipRef: false,
        relationshipName: '',
        externalIdField: '',
        lookupFieldName: '',
        fieldMeta,
        isVirtual,
        valueMode: mode,
        overrideValue,
        status,
        statusBadgeClass,
        autoSkippedReason: ''
    };
}

export function buildInitialColumnMappings(headers, rows, objectDescribe, action, externalIdField) {
    if (!Array.isArray(headers) || headers.length === 0) return [];

    const fields = Array.isArray(objectDescribe?.fields) ? objectDescribe.fields : [];
    const fieldByLowerName = new Map();
    const labelCounts = new Map();
    const fieldByLowerLabel = new Map();

    fields.forEach((f) => {
        fieldByLowerName.set(f.name.toLowerCase(), f);
        if (f.label) {
            const lbl = f.label.trim().toLowerCase();
            labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
            fieldByLowerLabel.set(lbl, f);
        }
    });

    const sharedEvalOptions = { _fieldByLowerName: fieldByLowerName };

    return headers.map((header) => {
        const sampleValue = getSampleValueForColumn(rows, header);
        const lower = header.trim().toLowerCase();

        if (METADATA_SKIP_COLUMNS.has(lower) || lower.startsWith('attributes.')) {
            return evaluateColumnMapping(
                header,
                sampleValue,
                SKIP_COLUMN_VALUE,
                objectDescribe,
                action,
                externalIdField,
                'Metadata column',
                sharedEvalOptions
            );
        }

        if (action === 'delete') {
            if (lower === 'id') {
                return evaluateColumnMapping(
                    header,
                    sampleValue,
                    'Id',
                    objectDescribe,
                    action,
                    externalIdField,
                    '',
                    sharedEvalOptions
                );
            }
            return evaluateColumnMapping(
                header,
                sampleValue,
                SKIP_COLUMN_VALUE,
                objectDescribe,
                action,
                externalIdField,
                'Unused on Delete',
                sharedEvalOptions
            );
        }

        if (!objectDescribe) {
            return evaluateColumnMapping(
                header,
                sampleValue,
                UNMAPPED_COLUMN_VALUE,
                null,
                action,
                externalIdField,
                '',
                sharedEvalOptions
            );
        }

        let matchedField = fieldByLowerName.get(lower) || null;
        if (!matchedField && labelCounts.get(lower) === 1) {
            matchedField = fieldByLowerLabel.get(lower) || null;
        }

        if (matchedField) {
            if (action === 'insert' && !matchedField.createable) {
                return evaluateColumnMapping(
                    header,
                    sampleValue,
                    SKIP_COLUMN_VALUE,
                    objectDescribe,
                    action,
                    externalIdField,
                    'Read-only on Insert',
                    sharedEvalOptions
                );
            }
            if (action === 'update' && matchedField.name !== 'Id' && !matchedField.updateable) {
                return evaluateColumnMapping(
                    header,
                    sampleValue,
                    SKIP_COLUMN_VALUE,
                    objectDescribe,
                    action,
                    externalIdField,
                    'Read-only on Update',
                    sharedEvalOptions
                );
            }
            if (
                action === 'upsert' &&
                matchedField.name !== externalIdField &&
                !(externalIdField === 'Id' && matchedField.name === 'Id') &&
                !matchedField.createable &&
                !matchedField.updateable
            ) {
                return evaluateColumnMapping(
                    header,
                    sampleValue,
                    SKIP_COLUMN_VALUE,
                    objectDescribe,
                    action,
                    externalIdField,
                    'Read-only on Upsert',
                    sharedEvalOptions
                );
            }
            return evaluateColumnMapping(
                header,
                sampleValue,
                matchedField.name,
                objectDescribe,
                action,
                externalIdField,
                '',
                sharedEvalOptions
            );
        }

        const relTarget = parseRelationshipTarget(header, objectDescribe);
        if (relTarget) {
            return evaluateColumnMapping(
                header,
                sampleValue,
                relTarget.targetField,
                objectDescribe,
                action,
                externalIdField,
                '',
                sharedEvalOptions
            );
        }

        return evaluateColumnMapping(
            header,
            sampleValue,
            UNMAPPED_COLUMN_VALUE,
            objectDescribe,
            action,
            externalIdField,
            '',
            sharedEvalOptions
        );
    });
}

export function coerceImportValue(rawVal, fieldMeta, { treatBlankAsNull = false } = {}) {
    if (rawVal === undefined) {
        return { include: false };
    }
    if (rawVal === null) {
        return { include: true, value: null, isExplicitNull: true };
    }

    if (typeof rawVal === 'string') {
        const trimmed = rawVal.trim();
        if (trimmed.toUpperCase() === '#N/A') {
            return { include: true, value: null, isExplicitNull: true };
        }
        if (trimmed === '') {
            return treatBlankAsNull ? { include: true, value: null, isExplicitNull: true } : { include: false };
        }
    }

    const type = (fieldMeta?.type || 'string').toLowerCase();

    if (type === 'boolean') {
        if (typeof rawVal === 'boolean') {
            return { include: true, value: rawVal };
        }
        if (typeof rawVal === 'number') {
            if (rawVal === 1) return { include: true, value: true };
            if (rawVal === 0) return { include: true, value: false };
            return { error: `Invalid boolean value "${rawVal}"` };
        }
        const lower = String(rawVal).trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') {
            return { include: true, value: true };
        }
        if (lower === 'false' || lower === '0' || lower === 'no') {
            return { include: true, value: false };
        }
        return { error: `Invalid boolean value "${rawVal}"` };
    }

    if (type === 'int') {
        if (typeof rawVal === 'number') {
            return Number.isInteger(rawVal)
                ? { include: true, value: rawVal }
                : { error: `Invalid integer value "${rawVal}"` };
        }
        const trimmed = String(rawVal).trim();
        if (/^-?\d+$/.test(trimmed)) {
            const num = Number(trimmed);
            if (Number.isSafeInteger(num)) {
                return { include: true, value: num };
            }
        }
        return { error: `Invalid integer value "${rawVal}"` };
    }

    if (type === 'double' || type === 'currency' || type === 'percent') {
        if (typeof rawVal === 'number') {
            return Number.isFinite(rawVal)
                ? { include: true, value: rawVal }
                : { error: `Invalid number value "${rawVal}"` };
        }
        const trimmed = String(rawVal).trim();
        if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
            const num = Number(trimmed);
            if (Number.isFinite(num)) {
                return { include: true, value: num };
            }
        }
        return { error: `Invalid number value "${rawVal}"` };
    }

    if (type === 'date') {
        const trimmed = String(rawVal).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            const parsedDate = new Date(`${trimmed}T00:00:00Z`);
            if (!Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().startsWith(trimmed)) {
                return { include: true, value: trimmed };
            }
            return { error: `Invalid calendar date "${rawVal}"` };
        }
        if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
            const datePart = trimmed.slice(0, 10);
            const parsedDate = new Date(`${datePart}T00:00:00Z`);
            if (!Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().startsWith(datePart)) {
                return { include: true, value: datePart };
            }
        }
        return { error: `Invalid date "${rawVal}" (expected YYYY-MM-DD)` };
    }

    if (type === 'datetime') {
        const trimmed = String(rawVal).trim();
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
            const iso = trimmed.replace(' ', 'T') + 'Z';
            if (!Number.isNaN(Date.parse(iso))) {
                return { include: true, value: iso };
            }
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
            const iso = `${trimmed}T00:00:00Z`;
            if (!Number.isNaN(Date.parse(iso))) {
                return { include: true, value: iso };
            }
        }
        if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
            return { include: true, value: trimmed };
        }
        return { error: `Invalid datetime "${rawVal}" (expected ISO-8601)` };
    }

    if (type === 'id' || type === 'reference') {
        return { include: true, value: String(rawVal).trim() };
    }

    return { include: true, value: String(rawVal) };
}

export function buildImportPayloads({
    rows,
    mappings,
    objectName,
    objectDescribe,
    action,
    externalIdField,
    treatBlankAsNull = false,
    apiMode = 'rest',
    allOrNone = false
}) {
    const globalErrors = [];
    const warnings = [];
    const safeRows = Array.isArray(rows) ? rows : [];
    const safeMappings = Array.isArray(mappings) ? mappings : [];

    if (!objectName || !String(objectName).trim()) {
        globalErrors.push('Select a target Salesforce Object.');
    }
    if (safeRows.length === 0) {
        globalErrors.push('Paste or upload at least one data row.');
    }

    const activeMappings = safeMappings.filter(
        (m) =>
            m.targetField &&
            m.targetField !== SKIP_COLUMN_VALUE &&
            m.targetField !== UNMAPPED_COLUMN_VALUE &&
            m.targetField !== '__REL__'
    );
    const describeMappingSource = (m) => (m.isVirtual ? 'Constant field' : `"${m.sourceColumn}"`);

    const seenTargets = new Map();
    activeMappings.forEach((m) => {
        const key = m.targetField.toLowerCase();
        if (seenTargets.has(key)) {
            globalErrors.push(
                `Duplicate field mapping: multiple columns map to "${m.targetField}" (${seenTargets.get(key)} and ${describeMappingSource(m)}).`
            );
        } else {
            seenTargets.set(key, describeMappingSource(m));
        }
    });

    activeMappings.forEach((m) => {
        if ((m.targetField.includes('.') || m.targetField.includes(':')) && !m.isRelationshipRef) {
            globalErrors.push(
                `Invalid relationship mapping "${m.targetField}" on ${describeMappingSource(m)}. Use RelationshipName.ExternalIdField__c.`
            );
        }
    });

    const idMapping =
        activeMappings.find((m) => !m.isVirtual && !m.isRelationshipRef && m.targetField === 'Id') || null;
    let extIdMapping = null;

    if (action === 'update' || action === 'delete') {
        if (!idMapping) {
            globalErrors.push(`${action === 'delete' ? 'Delete' : 'Update'} requires a column mapped to "Id".`);
        }
    }

    if (action === 'upsert') {
        if (!externalIdField) {
            globalErrors.push('Upsert requires an External ID field selection.');
        } else {
            extIdMapping =
                activeMappings.find((m) => !m.isVirtual && !m.isRelationshipRef && m.targetField === externalIdField) ||
                null;
            if (!extIdMapping) {
                globalErrors.push(`Upsert requires a column mapped to External ID "${externalIdField}".`);
            }
        }
    }

    activeMappings.forEach((m) => {
        if (!m.isVirtual || m.isRelationshipRef) return;
        if (
            ((action === 'update' || action === 'delete') && m.targetField === 'Id') ||
            (action === 'upsert' && m.targetField === externalIdField)
        ) {
            globalErrors.push(
                `Constant field cannot target key field "${m.targetField}". Map a data column instead or remove the constant field.`
            );
        }
    });

    if (action === 'insert') {
        const writableMappings = activeMappings.filter((m) => m.targetField !== 'Id');
        if (writableMappings.length === 0) {
            globalErrors.push('Map at least one field to insert.');
        }
        if (idMapping) {
            warnings.push('Column mapped to "Id" is ignored on Insert.');
        }
    } else if (action === 'update') {
        const nonIdMappings = activeMappings.filter((m) => m.targetField !== 'Id');
        if (nonIdMappings.length === 0) {
            globalErrors.push('Update requires at least one field mapped besides "Id".');
        }
    } else if (action === 'upsert') {
        if (activeMappings.length === 0) {
            globalErrors.push('Map at least one field to upsert.');
        }
    }

    const unmappedSourceCount = safeMappings.filter(
        (m) => !m.isVirtual && m.targetField === UNMAPPED_COLUMN_VALUE
    ).length;
    if (unmappedSourceCount > 0) {
        warnings.push(`${unmappedSourceCount} unmapped column(s) will be ignored.`);
    }

    const unselectedVirtualCount = safeMappings.filter(
        (m) => m.isVirtual && m.targetField === UNMAPPED_COLUMN_VALUE
    ).length;
    if (unselectedVirtualCount > 0) {
        warnings.push(
            `${unselectedVirtualCount} constant field row(s) have no target field selected and will be ignored.`
        );
    }

    if (objectDescribe && Array.isArray(objectDescribe.fields)) {
        const mappedFieldNames = new Set(
            activeMappings.map((m) => (m.isRelationshipRef ? m.lookupFieldName : m.targetField).toLowerCase())
        );
        if (action === 'insert') {
            const missingRequired = objectDescribe.fields
                .filter(
                    (f) =>
                        !f.nillable &&
                        f.createable &&
                        !f.defaultedOnCreate &&
                        f.type !== 'boolean' &&
                        !mappedFieldNames.has(f.name.toLowerCase())
                )
                .map((f) => f.name);
            if (missingRequired.length > 0) {
                const preview = missingRequired.slice(0, 5).join(', ');
                const extra = missingRequired.length > 5 ? ` (+${missingRequired.length - 5} more)` : '';
                warnings.push(`Required createable field(s) not mapped: ${preview}${extra}.`);
            }
        }

        if (action !== 'delete') {
            const readOnlyManual = activeMappings
                .filter(
                    (m) =>
                        !m.isRelationshipRef &&
                        m.targetField !== 'Id' &&
                        m.fieldMeta &&
                        !isFieldWritableForAction(m.fieldMeta, action, externalIdField)
                )
                .map((m) => m.targetField);
            if (readOnlyManual.length > 0) {
                warnings.push(`Read-only field(s) mapped (${readOnlyManual.join(', ')}); Salesforce may reject them.`);
            }
        }
    }

    const overrideResolutionByMapping = new Map();
    if (action !== 'delete') {
        activeMappings.forEach((m) => {
            if (!m.isRelationshipRef && m.targetField === 'Id') return;
            if (action === 'upsert' && !m.isRelationshipRef && m.targetField === externalIdField) return;

            const mode = normalizeValueMode(m.valueMode, {
                isVirtual: Boolean(m.isVirtual),
                isKeyField: false,
                action
            });

            if (mode === VALUE_MODE_NULL) {
                if (!m.isRelationshipRef && m.fieldMeta) {
                    if (m.fieldMeta.type === 'boolean') {
                        warnings.push(
                            `Field "${m.targetField}" is a boolean (checkbox) field; Salesforce does not accept null for checkboxes (use Fixed Value "false" instead).`
                        );
                    } else if (m.fieldMeta.nillable === false) {
                        warnings.push(
                            `Field "${m.targetField}" is required (non-nillable); Salesforce may reject setting it to null.`
                        );
                    }
                }
                overrideResolutionByMapping.set(m, { mode });
                return;
            }

            if (mode === VALUE_MODE_FIXED || mode === VALUE_MODE_DEFAULT_IF_BLANK) {
                const rawOverride =
                    m.overrideValue === undefined || m.overrideValue === null ? '' : String(m.overrideValue);
                if (rawOverride.trim() === '') {
                    if (mode === VALUE_MODE_FIXED) {
                        if (m.fieldMeta?.type === 'boolean') {
                            globalErrors.push(`Field "${m.targetField}": select a Fixed Value.`);
                        } else {
                            globalErrors.push(
                                `Field "${m.targetField}": enter a Fixed Value (or choose "Set to Null" to clear the field).`
                            );
                        }
                    } else {
                        globalErrors.push(`Field "${m.targetField}": enter a Default if Blank value.`);
                    }
                    overrideResolutionByMapping.set(m, { mode, coerced: null, invalid: true });
                    return;
                }

                const coerced = coerceImportValue(rawOverride, m.isRelationshipRef ? { type: 'string' } : m.fieldMeta, {
                    treatBlankAsNull: false
                });
                if (coerced.error) {
                    const modeLabel = mode === VALUE_MODE_FIXED ? 'Fixed Value' : 'Default if Blank';
                    globalErrors.push(`Field "${m.targetField}" (${modeLabel}): ${coerced.error}.`);
                    overrideResolutionByMapping.set(m, { mode, coerced: null, invalid: true });
                    return;
                }

                if (
                    !m.isRelationshipRef &&
                    m.fieldMeta?.restrictedPicklist === true &&
                    Array.isArray(m.fieldMeta.picklistValues) &&
                    m.fieldMeta.picklistValues.length > 0 &&
                    coerced.value !== null
                ) {
                    const activeChoices = m.fieldMeta.picklistValues
                        .filter((pv) => pv && pv.active !== false)
                        .map((pv) => String(pv.value));
                    if (!activeChoices.includes(String(coerced.value))) {
                        warnings.push(
                            `Field "${m.targetField}": "${coerced.value}" is not in the active picklist values.`
                        );
                    }
                }

                overrideResolutionByMapping.set(m, { mode, coerced, invalid: false });
                return;
            }

            overrideResolutionByMapping.set(m, { mode: VALUE_MODE_SOURCE });
        });
    }

    const preparedRows = safeRows.map((row, idx) => {
        const rowNumber = idx + 1;
        const rowErrors = [];
        const coercedFlat = {};

        if (action === 'delete') {
            const rawId = idMapping ? row[idMapping.sourceColumn] : '';
            const cleanId = rawId === null || rawId === undefined ? '' : String(rawId).trim();
            if (!isValidSalesforceId(cleanId)) {
                rowErrors.push(cleanId ? `Invalid Record Id "${cleanId}"` : 'Missing Record Id');
            } else {
                coercedFlat.Id = cleanId;
            }
            return {
                rowIndex: idx,
                rowNumber,
                sourceRow: row,
                recordId: cleanId,
                upsertMode: 'delete',
                payload: { id: cleanId },
                coercedFlat,
                validationError: rowErrors.join(' | ')
            };
        }

        const payload = { attributes: { type: objectName } };
        let recordId = '';
        let upsertMode = action;

        if (action === 'update') {
            const rawId = idMapping ? row[idMapping.sourceColumn] : '';
            const cleanId = rawId === null || rawId === undefined ? '' : String(rawId).trim();
            if (!isValidSalesforceId(cleanId)) {
                rowErrors.push(cleanId ? `Invalid Record Id "${cleanId}"` : 'Missing Record Id');
            } else {
                recordId = cleanId;
                payload.id = cleanId;
                coercedFlat.Id = cleanId;
            }
        } else if (action === 'upsert' && externalIdField === UPSERT_ID_FIELD) {
            const rawId = extIdMapping ? row[extIdMapping.sourceColumn] : '';
            const cleanId = rawId === null || rawId === undefined ? '' : String(rawId).trim();
            if (cleanId) {
                if (!isValidSalesforceId(cleanId)) {
                    rowErrors.push(`Invalid Record Id "${cleanId}"`);
                } else {
                    recordId = cleanId;
                    payload.id = cleanId;
                    coercedFlat.Id = cleanId;
                    upsertMode = 'update';
                }
            } else {
                upsertMode = 'insert';
            }
        } else if (action === 'upsert' && extIdMapping) {
            const rawExt = row[extIdMapping.sourceColumn];
            const coercedExt = coerceImportValue(rawExt, extIdMapping.fieldMeta, { treatBlankAsNull: false });
            if (coercedExt.error) {
                rowErrors.push(`${externalIdField}: ${coercedExt.error}`);
            } else if (!coercedExt.include || coercedExt.value === null || coercedExt.value === '') {
                rowErrors.push(`Missing External ID "${externalIdField}"`);
            } else {
                payload[externalIdField] = coercedExt.value;
                coercedFlat[externalIdField] = coercedExt.value;
            }
        }

        activeMappings.forEach((m) => {
            if (!m.isRelationshipRef && m.targetField === 'Id') return;
            if (action === 'upsert' && !m.isRelationshipRef && m.targetField === externalIdField) return;

            const applyCoerced = (coercedObj) => {
                if (m.isRelationshipRef) {
                    if (coercedObj.value === null) {
                        payload[m.lookupFieldName] = null;
                        coercedFlat[m.targetField] = '#N/A';
                    } else {
                        const relVal = String(coercedObj.value).trim();
                        payload[m.relationshipName] = { [m.externalIdField]: relVal };
                        coercedFlat[m.targetField] = relVal;
                    }
                } else {
                    payload[m.targetField] = coercedObj.value;
                    coercedFlat[m.targetField] = coercedObj.value === null ? '#N/A' : coercedObj.value;
                }
            };

            const res = overrideResolutionByMapping.get(m) || { mode: VALUE_MODE_SOURCE };

            if (res.mode === VALUE_MODE_NULL) {
                applyCoerced({ include: true, value: null, isExplicitNull: true });
                return;
            }

            if (res.mode === VALUE_MODE_FIXED) {
                if (!res.invalid && res.coerced?.include) {
                    applyCoerced(res.coerced);
                }
                return;
            }

            if (res.mode === VALUE_MODE_DEFAULT_IF_BLANK) {
                const rawVal = row[m.sourceColumn];
                const isBlank =
                    rawVal === undefined || rawVal === null || (typeof rawVal === 'string' && rawVal.trim() === '');
                if (isBlank) {
                    if (!res.invalid && res.coerced?.include) {
                        applyCoerced(res.coerced);
                    }
                    return;
                }
                const coerced = coerceImportValue(rawVal, m.isRelationshipRef ? { type: 'string' } : m.fieldMeta, {
                    treatBlankAsNull: false
                });
                if (coerced.error) {
                    rowErrors.push(`${m.targetField}: ${coerced.error}`);
                } else if (coerced.include) {
                    applyCoerced(coerced);
                }
                return;
            }

            const rawVal = row[m.sourceColumn];
            if (m.isRelationshipRef) {
                const coercedRel = coerceImportValue(rawVal, { type: 'string' }, { treatBlankAsNull });
                if (coercedRel.error) {
                    rowErrors.push(`${m.targetField}: ${coercedRel.error}`);
                } else if (coercedRel.include) {
                    applyCoerced(coercedRel);
                }
                return;
            }

            const coerced = coerceImportValue(rawVal, m.fieldMeta, { treatBlankAsNull });
            if (coerced.error) {
                rowErrors.push(`${m.targetField}: ${coerced.error}`);
            } else if (coerced.include) {
                applyCoerced(coerced);
            }
        });

        return {
            rowIndex: idx,
            rowNumber,
            sourceRow: row,
            recordId,
            upsertMode,
            payload,
            coercedFlat,
            validationError: rowErrors.join(' | ')
        };
    });

    if (action === 'upsert' && externalIdField === UPSERT_ID_FIELD && apiMode === 'rest' && allOrNone === true) {
        const hasUpdates = preparedRows.some((r) => !r.validationError && r.upsertMode === 'update');
        const hasInserts = preparedRows.some((r) => !r.validationError && r.upsertMode === 'insert');
        if (hasUpdates && hasInserts) {
            globalErrors.push(
                'All-or-None cannot atomically mix Id-based Inserts and Updates in REST Collections mode. Disable All-or-None, select a custom External ID field, or switch to Bulk API 2.0.'
            );
        }
    }

    const validCount = preparedRows.filter((r) => !r.validationError).length;
    const invalidCount = preparedRows.length - validCount;

    return {
        globalErrors,
        warnings,
        preparedRows,
        validCount,
        invalidCount
    };
}

export function buildCsvFromRows(headers, rows, lineEnding = '\r\n') {
    const escapeCsv = (val) => {
        const s = val === null || val === undefined ? '' : String(val);
        if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
            return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
    };
    const lines = [headers.map(escapeCsv).join(','), ...rows.map((r) => r.map(escapeCsv).join(','))];
    return lines.join(lineEnding);
}

export function buildTsvFromRows(headers, rows) {
    const sanitizeTsv = (val) => {
        if (val === null || val === undefined) return '';
        const s = String(val);
        if (s.includes('\t') || s.includes('\n') || s.includes('\r') || s.includes('"')) {
            return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
    };
    const lines = [headers.map(sanitizeTsv).join('\t'), ...rows.map((r) => r.map(sanitizeTsv).join('\t'))];
    return lines.join('\n');
}

export function buildBulkCsvFromPreparedRows({ preparedRows, mappings, action }) {
    const validRows = (Array.isArray(preparedRows) ? preparedRows : []).filter((r) => !r.validationError);
    if (action === 'delete') {
        return buildCsvFromRows(
            ['Id'],
            validRows.map((r) => [r.recordId]),
            '\n'
        );
    }

    const activeMappings = (Array.isArray(mappings) ? mappings : []).filter(
        (m) =>
            m.targetField &&
            m.targetField !== SKIP_COLUMN_VALUE &&
            m.targetField !== UNMAPPED_COLUMN_VALUE &&
            m.targetField !== '__REL__'
    );

    const columns = [];
    activeMappings.forEach((m) => {
        if (action === 'insert' && !m.isRelationshipRef && m.targetField === 'Id') return;
        columns.push(m);
    });

    const headers = columns.map((m) =>
        m.isRelationshipRef ? `${m.relationshipName}.${m.externalIdField}` : m.targetField
    );
    const dataRows = validRows.map((r) =>
        columns.map((m) => {
            if (!m.isRelationshipRef && m.targetField === 'Id') {
                return r.recordId || '';
            }
            if (m.isRelationshipRef) {
                if (
                    Object.prototype.hasOwnProperty.call(r.payload, m.lookupFieldName) &&
                    r.payload[m.lookupFieldName] === null
                ) {
                    return '#N/A';
                }
                const relObj = r.payload[m.relationshipName];
                if (relObj && Object.prototype.hasOwnProperty.call(relObj, m.externalIdField)) {
                    return relObj[m.externalIdField];
                }
                return '';
            }
            if (Object.prototype.hasOwnProperty.call(r.payload, m.targetField)) {
                const v = r.payload[m.targetField];
                return v === null ? '#N/A' : v;
            }
            return '';
        })
    );

    return buildCsvFromRows(headers, dataRows, '\n');
}

export function generateTemplateTsv(objectDescribe, action, externalIdField) {
    if (action === 'delete') {
        return 'Id\n';
    }
    const fields = Array.isArray(objectDescribe?.fields) ? objectDescribe.fields : [];
    const selected = [];
    const addUnique = (name) => {
        if (name && !selected.includes(name)) selected.push(name);
    };

    if (action === 'update') {
        addUnique('Id');
    } else if (action === 'upsert') {
        addUnique(externalIdField || 'Id');
    }

    const requiredCreateable = fields
        .filter((f) => !f.nillable && f.createable && !f.defaultedOnCreate && f.type !== 'boolean')
        .map((f) => f.name);
    if (action === 'insert' || action === 'upsert') {
        requiredCreateable.forEach(addUnique);
    }

    const nameField = fields.find((f) => f.name === 'Name' && (action === 'update' ? f.updateable : f.createable));
    if (nameField) addUnique('Name');

    const extraCandidates = fields
        .filter((f) => {
            if (f.name === 'Id' || f.name === 'Name' || f.calculated) return false;
            if (f.type === 'address' || f.type === 'location' || f.type === 'base64') return false;
            return action === 'update' ? f.updateable : f.createable;
        })
        .slice(0, 8)
        .map((f) => f.name);

    for (const candidate of extraCandidates) {
        if (selected.length >= 8) break;
        addUnique(candidate);
    }

    if (selected.length === 0) addUnique('Name');
    return selected.join('\t') + '\n';
}
