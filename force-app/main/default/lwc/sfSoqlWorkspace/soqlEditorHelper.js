export const AUTO_CLOSE_PAIRS = {
    '(': ')',
    "'": "'",
    '{': '}'
};

export const CLOSING_CHARS = new Set([')', "'", '}']);

function isEscapedAt(text, index) {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
        backslashes++;
    }
    return backslashes % 2 === 1;
}

/**
 * Pure key-edit transform for the SOQL/SOSL editor:
 * - Auto-closes (, ', and { with cursor placed between them (or wraps active selection)
 * - Skips over existing closing ', ), or } when typed at cursor
 * - Smart Backspace deletes matching empty (), '', or {} pairs
 * - Preserves leading indentation on Enter
 */
export function applyEditorKeyEdit(text, selectionStart, selectionEnd, key) {
    const str = String(text || '');
    const start = Math.max(0, Math.min(selectionStart || 0, str.length));
    const end = Math.max(start, Math.min(selectionEnd !== undefined ? selectionEnd : start, str.length));
    const hasSelection = end > start;

    if (key === '(' || key === "'" || key === '{') {
        const closeChar = AUTO_CLOSE_PAIRS[key];
        if (hasSelection) {
            const wrapped = key + str.slice(start, end) + closeChar;
            return {
                value: str.slice(0, start) + wrapped + str.slice(end),
                selectionStart: start + 1,
                selectionEnd: end + 1
            };
        }
        if (key === "'") {
            if (isEscapedAt(str, start)) {
                return null;
            }
            if (str[start] === "'") {
                return {
                    value: str,
                    selectionStart: start + 1,
                    selectionEnd: start + 1
                };
            }
        }
        return {
            value: str.slice(0, start) + key + closeChar + str.slice(end),
            selectionStart: start + 1,
            selectionEnd: start + 1
        };
    }

    if (key === ')' || key === '}') {
        if (!hasSelection && str[start] === key) {
            return {
                value: str,
                selectionStart: start + 1,
                selectionEnd: start + 1
            };
        }
        return null;
    }

    if (key === 'Backspace') {
        if (!hasSelection && start > 0 && start < str.length) {
            const prev = str[start - 1];
            const next = str[start];
            if (AUTO_CLOSE_PAIRS[prev] === next && !(prev === "'" && isEscapedAt(str, start - 1))) {
                return {
                    value: str.slice(0, start - 1) + str.slice(start + 1),
                    selectionStart: start - 1,
                    selectionEnd: start - 1
                };
            }
        }
        return null;
    }

    if (key === 'Enter') {
        const lineStart = str.lastIndexOf('\n', start - 1) + 1;
        const indentMatch = /^[ \t]*/.exec(str.slice(lineStart, start));
        const indent = indentMatch ? indentMatch[0] : '';
        if (indent.length > 0) {
            return {
                value: str.slice(0, start) + '\n' + indent + str.slice(end),
                selectionStart: start + 1 + indent.length,
                selectionEnd: start + 1 + indent.length
            };
        }
        return null;
    }

    return null;
}

/**
 * Validates single quotes, parentheses, and curly braces in a SOQL/SOSL query.
 */
export function validateQueryDelimiters(queryText) {
    const str = String(queryText || '');
    let inQuote = false;
    const stack = [];

    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuote) {
            if (ch === '\\' && i + 1 < str.length) {
                i++;
            } else if (ch === "'") {
                inQuote = false;
            }
        } else if (ch === "'") {
            inQuote = true;
        } else if (ch === '(' || ch === '{') {
            stack.push(ch);
        } else if (ch === ')' || ch === '}') {
            const expected = ch === ')' ? '(' : '{';
            if (stack.length === 0 || stack[stack.length - 1] !== expected) {
                return { valid: false, warning: `Unexpected '${ch}'` };
            }
            stack.pop();
        }
    }

    if (inQuote) {
        return { valid: false, warning: "Unclosed single quote '" };
    }
    if (stack.length > 0) {
        const unclosed = stack[stack.length - 1];
        return { valid: false, warning: `Unclosed '${unclosed}'` };
    }
    return { valid: true, warning: '' };
}

/**
 * Computes 1-based line and column number from a string and cursor offset.
 */
export function computeCursorLineCol(text, cursorPos = 0) {
    const str = String(text || '');
    const pos = Math.max(0, Math.min(cursorPos || 0, str.length));
    const before = str.slice(0, pos);
    const lines = before.split('\n');
    return {
        line: lines.length,
        col: lines[lines.length - 1].length + 1
    };
}

/**
 * Converts a raw list of values (separated by newlines, commas, tabs, or semicolons)
 * into a deduplicated, single-quoted SOQL IN (...) literal list.
 */
export function formatValuesAsSoqlInList(rawText) {
    const str = String(rawText || '').trim();
    if (!str) return '';

    const rawTokens = str.split(/[\r\n,\t;]+/);
    const seen = new Set();
    const formatted = [];

    rawTokens.forEach((tok) => {
        let clean = tok.trim();
        if (!clean) return;
        if (
            (clean.startsWith("'") && clean.endsWith("'") && clean.length >= 2) ||
            (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2)
        ) {
            clean = clean.slice(1, -1).replace(/\\'/g, "'");
        }
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        formatted.push("'" + clean.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'");
    });

    return formatted.length > 0 ? `(${formatted.join(', ')})` : '';
}

const SOQL_INDENT = '    ';

const SOQL_CLAUSE_PATTERNS = [
    'WITH DATA CATEGORY',
    'WITH SECURITY_ENFORCED',
    'WITH USER_MODE',
    'WITH SYSTEM_MODE',
    'GROUP BY ROLLUP',
    'GROUP BY CUBE',
    'UPDATE TRACKING',
    'UPDATE VIEWSTAT',
    'USING SCOPE',
    'FOR REFERENCE',
    'FOR UPDATE',
    'FOR VIEW',
    'GROUP BY',
    'ORDER BY',
    'SELECT',
    'FROM',
    'WHERE',
    'HAVING',
    'LIMIT',
    'OFFSET',
    'WITH'
];

const PARAMETERLESS_CLAUSES = new Set([
    'WITH SECURITY_ENFORCED',
    'WITH USER_MODE',
    'WITH SYSTEM_MODE',
    'FOR VIEW',
    'FOR REFERENCE',
    'FOR UPDATE',
    'UPDATE TRACKING',
    'UPDATE VIEWSTAT'
]);

const SOSL_CLAUSE_REGEX = /\b(FIND|IN\s+(?:ALL|NAME|EMAIL|PHONE|SIDEBAR)\s+FIELDS|RETURNING|WITH|LIMIT|OFFSET)\b/gi;

function findMatchingParen(str, openIdx) {
    if (str[openIdx] !== '(') return -1;
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
        if (str[i] === '(') depth++;
        else if (str[i] === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function splitTopLevel(str, delimiterChar = ',') {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && ch === delimiterChar) {
            const piece = str.slice(start, i).trim();
            if (piece) parts.push(piece);
            start = i + 1;
        }
    }
    const tail = str.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
}

function normalizeQuerySpacing(str) {
    return str
        .replace(/\s+/g, ' ')
        .replace(/\(\s+/g, '(')
        .replace(/\s+\)/g, ')')
        .replace(/\s*,\s*/g, ', ')
        .trim();
}

function matchClauseAt(str, index) {
    if (index > 0 && /[a-zA-Z0-9_.]/.test(str[index - 1])) {
        return null;
    }
    const rest = str.slice(index);
    for (let i = 0; i < SOQL_CLAUSE_PATTERNS.length; i++) {
        const kw = SOQL_CLAUSE_PATTERNS[i];
        if (rest.slice(0, kw.length).toUpperCase() !== kw) continue;
        const nextChar = rest[kw.length];
        if (nextChar !== undefined && !/[\s(]/.test(nextChar)) continue;
        // Require whitespace boundary or end of string (avoid matching e.g. SELECT inside a field name)
        return kw;
    }
    return null;
}

function splitTopLevelSoqlClauses(query) {
    const matches = [];
    let depth = 0;
    for (let i = 0; i < query.length; i++) {
        const ch = query[i];
        if (ch === '(') {
            depth++;
            continue;
        }
        if (ch === ')') {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth === 0) {
            const kw = matchClauseAt(query, i);
            if (kw) {
                matches.push({ keyword: kw, index: i, end: i + kw.length });
                i += kw.length - 1;
            }
        }
    }

    if (!matches.length || matches[0].keyword !== 'SELECT') {
        return null;
    }

    return matches.map((m, idx) => {
        const nextStart = idx + 1 < matches.length ? matches[idx + 1].index : query.length;
        return {
            keyword: m.keyword,
            body: query.slice(m.end, nextStart).trim()
        };
    });
}

function isParenthesizedSubquery(expr) {
    const trimmed = expr.trim();
    if (!trimmed.startsWith('(')) return false;
    const closeIdx = findMatchingParen(trimmed, 0);
    if (closeIdx !== trimmed.length - 1) return false;
    const inner = trimmed.slice(1, -1).trim();
    return /^\s*SELECT\b/i.test(inner);
}

function splitTopLevelWhereConditions(body) {
    const segments = [];
    let depth = 0;
    let segStart = 0;
    let currentOp = '';
    let hasPendingBetween = false;

    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === '(') {
            depth++;
            continue;
        }
        if (ch === ')') {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth !== 0) continue;

        if (i > 0 && /[a-zA-Z0-9_.]/.test(body[i - 1])) continue;
        const rest = body.slice(i);
        const betweenMatch = /^BETWEEN\b/i.exec(rest);
        if (betweenMatch) {
            hasPendingBetween = true;
            i += betweenMatch[0].length - 1;
            continue;
        }

        const opMatch = /^(AND|OR)\b/i.exec(rest);
        if (opMatch) {
            const op = opMatch[1].toUpperCase();
            if (op === 'AND' && hasPendingBetween) {
                hasPendingBetween = false;
                i += opMatch[0].length - 1;
                continue;
            }
            const expr = body.slice(segStart, i).trim();
            if (expr) {
                segments.push({ op: currentOp, expr });
            }
            currentOp = op;
            hasPendingBetween = false;
            segStart = i + opMatch[0].length;
            i = segStart - 1;
        }
    }

    const tail = body.slice(segStart).trim();
    if (tail) {
        segments.push({ op: currentOp, expr: tail });
    }
    return segments;
}

function formatEmbeddedSubqueriesInExpr(expr, exprIndentLevel) {
    let out = '';
    let i = 0;
    while (i < expr.length) {
        if (expr[i] === '(') {
            const closeIdx = findMatchingParen(expr, i);
            if (closeIdx !== -1) {
                const inner = expr.slice(i + 1, closeIdx).trim();
                if (/^SELECT\b/i.test(inner)) {
                    const formattedInner = formatSoqlRecursive(inner, exprIndentLevel + 1);
                    const closingIndent = SOQL_INDENT.repeat(exprIndentLevel);
                    out += `(\n${formattedInner}\n${closingIndent})`;
                    i = closeIdx + 1;
                    continue;
                }
            }
        }
        out += expr[i];
        i++;
    }
    return out;
}

function formatOrderByBody(body) {
    return body
        .replace(/\bASC\b/gi, 'ASC')
        .replace(/\bDESC\b/gi, 'DESC')
        .replace(/\bNULLS\s+FIRST\b/gi, 'NULLS FIRST')
        .replace(/\bNULLS\s+LAST\b/gi, 'NULLS LAST');
}

function formatSoqlRecursive(query, indentLevel = 0) {
    const normalized = normalizeQuerySpacing(query);
    const clauses = splitTopLevelSoqlClauses(normalized);
    if (!clauses) {
        return SOQL_INDENT.repeat(indentLevel) + normalized;
    }

    const baseIndent = SOQL_INDENT.repeat(indentLevel);
    const childIndent = SOQL_INDENT.repeat(indentLevel + 1);
    const lines = [];

    clauses.forEach(({ keyword, body }) => {
        if (keyword === 'SELECT') {
            const items = splitTopLevel(body, ',');
            const hasSubquery = items.some((item) => isParenthesizedSubquery(item));
            const singleLineText = items.join(', ');
            if (!hasSubquery && items.length <= 3 && singleLineText.length <= 60) {
                lines.push(`${baseIndent}SELECT ${singleLineText}`);
            } else if (items.length > 0) {
                const formattedItems = items.map((item) => {
                    if (isParenthesizedSubquery(item)) {
                        const inner = item.trim().slice(1, -1).trim();
                        const innerFormatted = formatSoqlRecursive(inner, indentLevel + 2);
                        return `${childIndent}(\n${innerFormatted}\n${childIndent})`;
                    }
                    return `${childIndent}${item}`;
                });
                lines.push(`${baseIndent}SELECT\n${formattedItems.join(',\n')}`);
            } else {
                lines.push(`${baseIndent}SELECT`);
            }
            return;
        }

        if (keyword === 'WHERE' || keyword === 'HAVING') {
            const segments = splitTopLevelWhereConditions(body);
            if (!segments.length) {
                lines.push(`${baseIndent}${keyword}`);
                return;
            }
            segments.forEach((seg, idx) => {
                if (idx === 0) {
                    const exprFormatted = formatEmbeddedSubqueriesInExpr(seg.expr, indentLevel);
                    lines.push(`${baseIndent}${keyword} ${exprFormatted}`);
                } else {
                    const exprFormatted = formatEmbeddedSubqueriesInExpr(seg.expr, indentLevel + 1);
                    lines.push(`${childIndent}${seg.op} ${exprFormatted}`);
                }
            });
            return;
        }

        if (PARAMETERLESS_CLAUSES.has(keyword) && !body) {
            lines.push(`${baseIndent}${keyword}`);
            return;
        }

        const formattedBody = keyword === 'ORDER BY' ? formatOrderByBody(body) : body;
        lines.push(formattedBody ? `${baseIndent}${keyword} ${formattedBody}` : `${baseIndent}${keyword}`);
    });

    return lines.join('\n');
}

function formatSoslNormalized(tokenized) {
    const braces = [];
    const withBracesTokenized = tokenized.replace(/\{(?:\\.|[^}\\])*\}/g, (m) => {
        const idx = braces.length;
        braces.push(m);
        return `__SOSL_TERM_${idx}__`;
    });

    const normalized = normalizeQuerySpacing(withBracesTokenized);
    const matches = [];
    const regex = new RegExp(SOSL_CLAUSE_REGEX.source, 'gi');
    let m;
    while ((m = regex.exec(normalized)) !== null) {
        const kwUpper = m[1].replace(/\s+/g, ' ').toUpperCase();
        // Avoid matching "IN" inside RETURNING specs unless it's IN ... FIELDS
        if (kwUpper.startsWith('IN ') && matches.some((prev) => prev.keyword === 'RETURNING')) {
            continue;
        }
        matches.push({ keyword: kwUpper, index: m.index, end: m.index + m[0].length });
    }

    if (!matches.length || matches[0].keyword !== 'FIND') {
        return normalized.replace(/__SOSL_TERM_(\d+)__/g, (_, i) => braces[Number(i)]);
    }

    const lines = matches.map((entry, idx) => {
        const nextStart = idx + 1 < matches.length ? matches[idx + 1].index : normalized.length;
        const body = normalized.slice(entry.end, nextStart).trim();
        if (entry.keyword === 'RETURNING' && body) {
            const specs = splitTopLevel(body, ',');
            if (specs.length > 1) {
                return `RETURNING\n${specs.map((s) => `${SOQL_INDENT}${s}`).join(',\n')}`;
            }
            return `RETURNING ${specs[0] || body}`;
        }
        return body ? `${entry.keyword} ${body}` : entry.keyword;
    });

    return lines.join('\n').replace(/__SOSL_TERM_(\d+)__/g, (_, i) => braces[Number(i)]);
}

/**
 * Formats either a SOQL or SOSL query into clean, indented multi-line clauses while
 * recursively formatting nested subqueries and preserving string literals and SOSL {terms}.
 */
export function formatSoqlOrSoslQuery(rawQuery) {
    const raw = String(rawQuery || '').trim();
    if (!raw) return '';

    const literals = [];
    const tokenized = raw.replace(/'(?:\\.|[^'\\])*'/g, (m) => {
        const idx = literals.length;
        literals.push(m);
        return `__SOQL_LIT_${idx}__`;
    });

    const isSosl = /^\s*FIND\b/i.test(tokenized);
    const formatted = isSosl ? formatSoslNormalized(tokenized) : formatSoqlRecursive(tokenized, 0);
    return formatted.replace(/__SOQL_LIT_(\d+)__/g, (_, i) => literals[Number(i)]);
}

/**
 * Computes the inline ghost preview descriptor for the active autocomplete suggestion.
 * Returns null when selection is non-empty, suggestion is missing, or text already matches exactly.
 */
export function computeInlineGhostPreview(
    queryText,
    cursorPos,
    cursorEnd,
    suggestion,
    { index = 0, total = 0, isStalePending = false } = {}
) {
    if (!suggestion || cursorPos !== cursorEnd) return null;
    const text = String(queryText || '');
    if (!text.trim()) return null;
    const pos = Math.max(0, Math.min(cursorPos || 0, text.length));
    const insertValue = String(suggestion.insertValue || '');
    if (!insertValue) return null;

    const replaceStart =
        typeof suggestion.replaceStart === 'number' ? Math.max(0, Math.min(suggestion.replaceStart, pos)) : pos;
    const typedPrefix = text.slice(replaceStart, pos);
    const afterCursor = text.slice(pos);
    const isEndOfLine = /^[ \t]*(?:\r?\n|$)/.test(afterCursor);
    const isPrefixMatch = typedPrefix.length > 0 && insertValue.toLowerCase().startsWith(typedPrefix.toLowerCase());

    if (typedPrefix.length > 0 && insertValue === typedPrefix) {
        return null;
    }

    if (isStalePending && (!isPrefixMatch || !insertValue.slice(typedPrefix.length))) {
        return null;
    }

    const countText = total > 1 ? `${index + 1}/${total}` : '';
    const label = suggestion.secondaryLabel || '';

    if (isEndOfLine) {
        if (isPrefixMatch) {
            const suffix = insertValue.slice(typedPrefix.length);
            if (suffix) {
                return { mode: 'inline', text: suffix, label, countText };
            }
            return { mode: 'inline-replace', text: ` \u2192 ${insertValue}`, label, countText };
        }
        if (typedPrefix.length === 0) {
            return { mode: 'inline', text: insertValue, label, countText };
        }
        return {
            mode: 'inline-replace',
            text: ` \u2192 ${insertValue}`,
            label: label || suggestion.label || '',
            countText
        };
    }

    return {
        mode: 'floating',
        text: isPrefixMatch ? insertValue : `\u2192 ${insertValue}`,
        label,
        countText
    };
}

/**
 * Computes clamped left/top coordinates and visibility for the inline ghost overlay relative to the editor shell.
 */
export function computeInlineGhostCoords({
    mode = 'inline',
    caretLeft = 0,
    caretTop = 0,
    lineHeight = 20,
    editorWidth = 400,
    editorHeight = 120,
    scrollLeft = 0,
    scrollTop = 0,
    chipHeight = 26
} = {}) {
    const x = caretLeft - scrollLeft;
    const y = caretTop - scrollTop;

    if (y < -4 || y > editorHeight - 4 || x < 0 || x > editorWidth) {
        return { visible: false, left: 0, top: 0, maxWidth: 0 };
    }

    if (mode === 'floating') {
        const chipMaxWidth = Math.max(120, Math.min(340, editorWidth - 16));
        const left = Math.max(8, Math.min(x, Math.max(8, editorWidth - chipMaxWidth - 8)));
        const belowTop = y + lineHeight + 2;
        let top = belowTop;
        if (belowTop + chipHeight > editorHeight && y - chipHeight - 2 >= 2) {
            top = y - chipHeight - 2;
        } else {
            top = Math.min(belowTop, Math.max(2, editorHeight - chipHeight - 2));
        }
        return { visible: true, left, top, maxWidth: chipMaxWidth };
    }

    const maxWidth = Math.max(0, editorWidth - x - 12);
    return { visible: maxWidth >= 16, left: x, top: y, maxWidth };
}
