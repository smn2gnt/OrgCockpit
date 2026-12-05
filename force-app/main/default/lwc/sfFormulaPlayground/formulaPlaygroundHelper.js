import { buildCsvString } from 'c/orgCockpitService';

export const FORMULA_RETURN_TYPES = [
    { value: 'AUTO', label: 'Auto-Detect Return Type' },
    { value: 'STRING', label: 'TEXT / STRING' },
    { value: 'BOOLEAN', label: 'CHECKBOX / BOOLEAN' },
    { value: 'DECIMAL', label: 'NUMBER / DECIMAL' },
    { value: 'DOUBLE', label: 'DOUBLE' },
    { value: 'INTEGER', label: 'INTEGER' },
    { value: 'LONG', label: 'LONG' },
    { value: 'DATE', label: 'DATE' },
    { value: 'DATETIME', label: 'DATETIME' },
    { value: 'TIME', label: 'TIME' },
    { value: 'ID', label: 'ID' }
];

export const FORMULA_FUNCTION_SNIPPETS = [
    { label: 'IF(...)', snippet: 'IF(condition, trueVal, falseVal)' },
    { label: 'CASE(...)', snippet: 'CASE(field, "A", "Val A", "B", "Val B", "Default")' },
    { label: 'ISPICKVAL(...)', snippet: 'ISPICKVAL(PicklistField, "Value")' },
    { label: 'ISBLANK(...)', snippet: 'ISBLANK(Field)' },
    { label: 'TEXT(...)', snippet: 'TEXT(Field)' },
    { label: 'TODAY()', snippet: 'TODAY()' },
    { label: 'NOW()', snippet: 'NOW()' },
    { label: 'CONTAINS(...)', snippet: 'CONTAINS(Field, "text")' },
    { label: 'ROUND(...)', snippet: 'ROUND(NumberField, 2)' },
    { label: 'AND(...)', snippet: 'AND(cond1, cond2)' },
    { label: 'OR(...)', snippet: 'OR(cond1, cond2)' }
];

export const MAX_FORMULA_LENGTH = 3900;

export function parseFormulaEvalResponse(rawJsonOrObj) {
    if (!rawJsonOrObj) {
        throw new Error('Empty response from OrgCockpitFormulaController.');
    }
    if (typeof rawJsonOrObj === 'string') {
        try {
            return JSON.parse(rawJsonOrObj);
        } catch (err) {
            throw new Error('Failed to parse formula response JSON: ' + (err.message || String(err)));
        }
    }
    if (typeof rawJsonOrObj === 'object') {
        return rawJsonOrObj;
    }
    throw new Error('Unexpected formula response format.');
}

export function normalizeFieldsForPicker(fieldsMetadata = []) {
    if (!Array.isArray(fieldsMetadata)) return [];
    return fieldsMetadata
        .map((f) => {
            if (!f) return null;
            const apiName = f.apiName || f.name || '';
            if (!apiName) return null;
            return {
                apiName,
                label: f.label || apiName,
                typeLabel: f.typeLabel || f.typeDisplay || f.type || ''
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.apiName.localeCompare(b.apiName));
}

export function buildFormulaResultsCsv(evalResult) {
    if (!evalResult || !Array.isArray(evalResult.rows)) return '';
    const refFields = Array.isArray(evalResult.referencedFields) ? evalResult.referencedFields : [];
    const headers = ['Record ID', 'Display Name', ...refFields, 'Formula Result', 'Return Type', 'Error'];
    const rows = evalResult.rows.map((r) => [
        r.recordId || '',
        r.displayName || '',
        ...refFields.map((rf) =>
            r.referencedValues && r.referencedValues[rf] !== undefined && r.referencedValues[rf] !== null
                ? r.referencedValues[rf]
                : ''
        ),
        r.formattedValue ?? '',
        evalResult.returnType || '',
        r.error || ''
    ]);
    return buildCsvString(headers, rows);
}
