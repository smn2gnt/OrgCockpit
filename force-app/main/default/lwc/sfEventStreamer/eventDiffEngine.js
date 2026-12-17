function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}

export function canonicalizeJson(value) {
    if (Array.isArray(value)) {
        return value.map((item) => canonicalizeJson(item));
    }
    if (isPlainObject(value)) {
        const sorted = {};
        Object.keys(value)
            .sort((a, b) => a.localeCompare(b))
            .forEach((key) => {
                if (value[key] !== undefined) {
                    sorted[key] = canonicalizeJson(value[key]);
                }
            });
        return sorted;
    }
    return value;
}

function formatDiffCell(val) {
    if (val === undefined) return '';
    if (val === null) return 'null';
    if (typeof val === 'string') return val;
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    try {
        return JSON.stringify(canonicalizeJson(val));
    } catch {
        return String(val);
    }
}

function makeDiffEntry(idx, path, status, beforeVal, afterVal) {
    const labelMap = {
        added: 'ADDED',
        removed: 'REMOVED',
        changed: 'CHANGED',
        unchanged: 'SAME'
    };
    return {
        key: `diff_${idx}_${path}`,
        path: path || '(root)',
        status,
        beforeText: formatDiffCell(beforeVal),
        afterText: formatDiffCell(afterVal),
        rowClass: `diff-row diff-row-${status}`,
        badgeLabel: labelMap[status] || status.toUpperCase(),
        badgeClass: `diff-badge diff-badge-${status}`,
        isChange: status !== 'unchanged'
    };
}

function walkStructuredDiff(left, right, currentPath, entries, summary) {
    if (left === undefined && right === undefined) {
        return;
    }
    if (left === undefined) {
        summary.added += 1;
        entries.push(makeDiffEntry(entries.length, currentPath, 'added', undefined, right));
        return;
    }
    if (right === undefined) {
        summary.removed += 1;
        entries.push(makeDiffEntry(entries.length, currentPath, 'removed', left, undefined));
        return;
    }

    if (isPlainObject(left) && isPlainObject(right)) {
        const keys = Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).sort((a, b) =>
            a.localeCompare(b)
        );
        if (keys.length === 0 && currentPath) {
            summary.unchanged += 1;
            entries.push(makeDiffEntry(entries.length, currentPath, 'unchanged', left, right));
            return;
        }
        keys.forEach((key) => {
            const nextPath = currentPath ? `${currentPath}.${key}` : key;
            walkStructuredDiff(left[key], right[key], nextPath, entries, summary);
        });
        return;
    }

    if (Array.isArray(left) && Array.isArray(right)) {
        const maxLen = Math.max(left.length, right.length);
        if (maxLen === 0 && currentPath) {
            summary.unchanged += 1;
            entries.push(makeDiffEntry(entries.length, currentPath, 'unchanged', left, right));
            return;
        }
        for (let i = 0; i < maxLen; i++) {
            const nextPath = `${currentPath || ''}[${i}]`;
            const lItem = i < left.length ? left[i] : undefined;
            const rItem = i < right.length ? right[i] : undefined;
            walkStructuredDiff(lItem, rItem, nextPath, entries, summary);
        }
        return;
    }

    if (Object.is(left, right)) {
        summary.unchanged += 1;
        entries.push(makeDiffEntry(entries.length, currentPath, 'unchanged', left, right));
    } else {
        summary.changed += 1;
        entries.push(makeDiffEntry(entries.length, currentPath, 'changed', left, right));
    }
}

export function computeStructuredDiff(leftVal, rightVal) {
    const entries = [];
    const summary = {
        added: 0,
        removed: 0,
        changed: 0,
        unchanged: 0,
        total: 0,
        hasChanges: false
    };

    walkStructuredDiff(leftVal, rightVal, '', entries, summary);
    summary.total = entries.length;
    summary.hasChanges = summary.added + summary.removed + summary.changed > 0;

    return { entries, summary };
}

function serializeCanonicalLines(val) {
    if (val === undefined) return [];
    const canon = canonicalizeJson(val);
    let formatted = '';
    try {
        formatted = JSON.stringify(canon, null, 2);
    } catch {
        formatted = String(canon);
    }
    return formatted ? formatted.split('\n') : [];
}

function buildUnifiedLine(idx, leftLineNum, rightLineNum, prefix, text) {
    let statusClass = 'unified-context';
    if (prefix === '+') statusClass = 'unified-added';
    else if (prefix === '-') statusClass = 'unified-removed';
    return {
        key: `ul_${idx}`,
        leftLineNum: leftLineNum !== null ? String(leftLineNum) : '',
        rightLineNum: rightLineNum !== null ? String(rightLineNum) : '',
        prefix,
        text,
        lineClass: `unified-line ${statusClass}`,
        isChange: prefix !== ' '
    };
}

export function computeUnifiedJsonLines(leftVal, rightVal, maxLcsLines = 800) {
    const leftLines = serializeCanonicalLines(leftVal);
    const rightLines = serializeCanonicalLines(rightVal);

    const m = leftLines.length;
    const n = rightLines.length;
    if (m === 0 && n === 0) return [];

    // Trim common prefix & suffix to keep DP matrix small even for large payloads
    let prefixLen = 0;
    while (prefixLen < m && prefixLen < n && leftLines[prefixLen] === rightLines[prefixLen]) {
        prefixLen += 1;
    }
    let suffixLen = 0;
    while (
        suffixLen < m - prefixLen &&
        suffixLen < n - prefixLen &&
        leftLines[m - 1 - suffixLen] === rightLines[n - 1 - suffixLen]
    ) {
        suffixLen += 1;
    }

    const result = [];
    for (let i = 0; i < prefixLen; i++) {
        result.push(buildUnifiedLine(result.length, i + 1, i + 1, ' ', leftLines[i]));
    }

    const midLeft = leftLines.slice(prefixLen, m - suffixLen);
    const midRight = rightLines.slice(prefixLen, n - suffixLen);
    const ml = midLeft.length;
    const mr = midRight.length;

    if (ml > 0 || mr > 0) {
        if (ml <= maxLcsLines && mr <= maxLcsLines && ml * mr <= 250000) {
            const dp = Array.from({ length: ml + 1 }, () => new Uint32Array(mr + 1));
            for (let i = ml - 1; i >= 0; i--) {
                for (let j = mr - 1; j >= 0; j--) {
                    if (midLeft[i] === midRight[j]) {
                        dp[i][j] = dp[i + 1][j + 1] + 1;
                    } else {
                        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
                    }
                }
            }

            let i = 0;
            let j = 0;
            while (i < ml && j < mr) {
                if (midLeft[i] === midRight[j]) {
                    result.push(buildUnifiedLine(result.length, prefixLen + i + 1, prefixLen + j + 1, ' ', midLeft[i]));
                    i += 1;
                    j += 1;
                } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                    result.push(buildUnifiedLine(result.length, prefixLen + i + 1, null, '-', midLeft[i]));
                    i += 1;
                } else {
                    result.push(buildUnifiedLine(result.length, null, prefixLen + j + 1, '+', midRight[j]));
                    j += 1;
                }
            }
            while (i < ml) {
                result.push(buildUnifiedLine(result.length, prefixLen + i + 1, null, '-', midLeft[i]));
                i += 1;
            }
            while (j < mr) {
                result.push(buildUnifiedLine(result.length, null, prefixLen + j + 1, '+', midRight[j]));
                j += 1;
            }
        } else {
            for (let i = 0; i < ml; i++) {
                result.push(buildUnifiedLine(result.length, prefixLen + i + 1, null, '-', midLeft[i]));
            }
            for (let j = 0; j < mr; j++) {
                result.push(buildUnifiedLine(result.length, null, prefixLen + j + 1, '+', midRight[j]));
            }
        }
    }

    for (let s = 0; s < suffixLen; s++) {
        const lNum = m - suffixLen + s + 1;
        const rNum = n - suffixLen + s + 1;
        result.push(buildUnifiedLine(result.length, lNum, rNum, ' ', leftLines[m - suffixLen + s]));
    }

    return result;
}

export function computeEventDiff(leftEvent, rightEvent, { scope = 'payload' } = {}) {
    const leftVal =
        scope === 'envelope'
            ? leftEvent
                ? leftEvent.rawMessage
                : undefined
            : leftEvent
              ? leftEvent.payload
              : undefined;
    const rightVal =
        scope === 'envelope'
            ? rightEvent
                ? rightEvent.rawMessage
                : undefined
            : rightEvent
              ? rightEvent.payload
              : undefined;

    const structured = computeStructuredDiff(leftVal, rightVal);
    const unifiedLines = computeUnifiedJsonLines(leftVal, rightVal);

    return {
        scope,
        entries: structured.entries,
        summary: structured.summary,
        unifiedLines
    };
}
