export function extractFromObject(soql) {
    if (!soql) return '';
    // Match the outermost FROM <SObjectName> (ignoring subquery FROMs inside parentheses)
    let depth = 0;
    const tokens = soql.split(/(\s+|\(|\))/);
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t === '(') depth++;
        else if (t === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && /^FROM$/i.test(t)) {
            for (let j = i + 1; j < tokens.length; j++) {
                const candidate = tokens[j].trim();
                if (candidate && candidate !== '(' && candidate !== ')') {
                    return candidate.replace(/[^a-zA-Z0-9_]/g, '');
                }
            }
        }
    }
    return '';
}

/**
 * Replaces characters inside single-quoted string literals with spaces while preserving
 * exact string length so keyword regexes never match inside quoted values.
 */
export function maskQuotedStrings(str) {
    let out = '';
    let inQuote = false;
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuote) {
            if (ch === '\\' && i + 1 < str.length) {
                out += '  ';
                i++;
            } else if (ch === "'") {
                inQuote = false;
                out += "'";
            } else {
                out += ' ';
            }
        } else {
            if (ch === "'") {
                inQuote = true;
                out += "'";
            } else {
                out += ch;
            }
        }
    }
    return out;
}

export function formatSoqlStringLiteral(val) {
    return "'" + String(val).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

export function splitTopLevelSelectFields(selectPart) {
    const masked = maskQuotedStrings(selectPart);
    const out = [];
    let current = '';
    let depth = 0;
    for (let i = 0; i < selectPart.length; i++) {
        const ch = masked[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        if (ch === ',' && depth === 0) {
            if (current.trim()) out.push(current.trim());
            current = '';
        } else {
            current += selectPart[i];
        }
    }
    if (current.trim()) out.push(current.trim());
    return out;
}

export function readSoqlProjection(query) {
    const select = /^\s*SELECT\s+/i.exec(query);
    if (!select) return null;

    const start = select[0].length;
    const masked = maskQuotedStrings(query);
    const fieldsAll = [];
    let depth = 0;
    for (const token of masked.slice(start).matchAll(/\bFIELDS\s*\(\s*ALL\s*\)|[()]|\bFROM\b/gi)) {
        const value = token[0].toUpperCase();
        const index = start + token.index;
        if (value === '(') {
            depth++;
        } else if (value === ')') {
            depth--;
        } else if (depth === 0 && value === 'FROM') {
            const objectName = /^\s+([a-z][a-z0-9_]*)\b/i.exec(masked.slice(index + 4))?.[1];
            return objectName ? { start, end: index, objectName, fieldsAll } : null;
        } else if (
            depth === 0 &&
            /(?:^|,)\s*$/.test(masked.slice(start, index)) &&
            /^\s*(?:,|FROM\b)/i.test(masked.slice(index + token[0].length))
        ) {
            fieldsAll.push({ start: index, end: index + token[0].length });
        }
    }
    return null;
}

export function replaceFieldsAll(query, projection, fields) {
    const selectedFields = splitTopLevelSelectFields(query.slice(projection.start, projection.end));
    const explicitFields = new Set(selectedFields.map((field) => field.toLowerCase()));
    const additionalFields = fields.filter((field) => !explicitFields.has(field.toLowerCase()));
    if (projection.fieldsAll.length !== 1 || !additionalFields.length) {
        throw new Error('This SELECT list cannot be expanded automatically.');
    }
    const [macro] = projection.fieldsAll;
    return query.slice(0, macro.start) + additionalFields.join(', ') + query.slice(macro.end);
}

export function getSoqlAutocompleteScope(maskedSoql, cursorPos) {
    const outer = { start: 0, end: maskedSoql.length, depth: 0, children: [] };
    let scope = outer;
    let depth = 0;
    for (const token of maskedSoql.matchAll(/\(\s*SELECT\b|[()]|\bFROM\b(?:\s+([a-z_][a-z0-9_]*))?/gi)) {
        if (token[0].startsWith('(')) {
            depth++;
            if (token[0] !== '(') {
                const subquery = {
                    start: token.index + 1,
                    end: maskedSoql.length,
                    depth,
                    parent: scope,
                    isChildRelationship: !scope.hasFrom,
                    children: []
                };
                scope.children.push(subquery);
                scope = subquery;
            }
        } else if (token[0] === ')') {
            if (scope.parent && scope.depth === depth) {
                scope.end = token.index;
                scope = scope.parent;
            }
            depth = Math.max(0, depth - 1);
        } else if (scope.depth === depth && !scope.hasFrom) {
            scope.hasFrom = true;
            scope.sourceName = token[1];
        }
    }

    scope = outer;
    let child = scope.children.find((query) => query.start <= cursorPos && cursorPos <= query.end);
    while (child) {
        scope = child;
        child = scope.children.find((query) => query.start <= cursorPos && cursorPos <= query.end);
    }

    // Preserve editor offsets while hiding clauses belonging to other queries.
    let maskedBefore = ' '.repeat(scope.start);
    let start = scope.start;
    for (const query of scope.children) {
        const openingParen = query.start - 1;
        if (openingParen >= cursorPos) break;
        maskedBefore += maskedSoql.slice(start, openingParen);
        start = query.end + 1;
        maskedBefore += ' '.repeat(start - openingParen);
    }
    maskedBefore += maskedSoql.slice(start, cursorPos);
    return { scope, rootObject: outer.sourceName, maskedBefore };
}
