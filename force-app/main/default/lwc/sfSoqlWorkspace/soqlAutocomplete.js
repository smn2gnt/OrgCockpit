import { getSoqlAutocompleteScope, maskQuotedStrings } from './soqlSyntax';
import {
    buildWhereOperatorSuggestions,
    buildWhereValueSuggestions,
    compareScoredMatches,
    makeSuggestion,
    scoreMetadataMatch
} from './soqlSuggestions';

const SOQL_CLAUSE_KEYWORDS = ['WHERE', 'ORDER', 'GROUP', 'LIMIT', 'OFFSET', 'HAVING', 'WITH', 'USING', 'FOR'];
const FIELD_CLAUSE_STOP_KEYWORDS = [
    'FROM',
    'WHERE',
    'AND',
    'OR',
    'ORDER',
    'GROUP',
    'LIMIT',
    'OFFSET',
    'HAVING',
    'ASC',
    'DESC',
    'NULLS',
    'IN',
    'NOT',
    'LIKE',
    'INCLUDES',
    'EXCLUDES',
    'WITH',
    'AS'
];

const OBJECT_LABEL_MAP_CACHE = new WeakMap();

function getObjectLabelMap(allObjectsList) {
    if (!Array.isArray(allObjectsList) || allObjectsList.length === 0) {
        return new Map();
    }
    const cached = OBJECT_LABEL_MAP_CACHE.get(allObjectsList);
    if (cached) {
        return cached;
    }
    const map = new Map();
    for (let i = 0; i < allObjectsList.length; i++) {
        const o = allObjectsList[i];
        if (o && o.name && o.label) {
            map.set(String(o.name).toLowerCase(), String(o.label));
        }
    }
    OBJECT_LABEL_MAP_CACHE.set(allObjectsList, map);
    return map;
}

function getLastSelectSegment(beforeCursor, maskedBefore) {
    const lastSelect = findLastRegexMatch(maskedBefore, /\bSELECT\b/i);
    const startIdx = lastSelect ? lastSelect.end : 0;
    let depth = 0;
    let lastBreak = startIdx;
    for (let i = startIdx; i < maskedBefore.length; i++) {
        const ch = maskedBefore[i];
        if (ch === '(') {
            depth++;
            lastBreak = i + 1;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
        } else if (ch === ',' && depth === 0) {
            lastBreak = i + 1;
        }
    }
    return {
        segmentText: beforeCursor.slice(lastBreak),
        segmentStartOffset: lastBreak
    };
}

function resolveClauseFieldToken(
    segmentText,
    segmentStartOffset,
    pos,
    tokenReplaceStart,
    tokenReplaceEnd,
    rawToken,
    baseDescribe
) {
    const defaultToken = {
        query: rawToken,
        replaceStart: tokenReplaceStart,
        replaceEnd: tokenReplaceEnd
    };
    if (!segmentText || !baseDescribe || !Array.isArray(baseDescribe.fields)) {
        return defaultToken;
    }
    const leadingMatch = /^[\s(]*/.exec(segmentText);
    const leadingLen = leadingMatch ? leadingMatch[0].length : 0;
    const phrase = segmentText.slice(leadingLen);
    if (!phrase || !/\s/.test(phrase) || /\s$/.test(phrase)) {
        return defaultToken;
    }

    const parts = phrase.split(/\s+/);
    if (parts.length < 2) {
        return defaultToken;
    }

    const firstLower = parts[0].toLowerCase();
    const lastUpper = parts[parts.length - 1].toUpperCase();
    const isFirstExactField = baseDescribe.fields.some((f) => f && f.name && f.name.toLowerCase() === firstLower);
    const isStopPrefix = FIELD_CLAUSE_STOP_KEYWORDS.some((kw) => kw.startsWith(lastUpper));
    if (isFirstExactField && isStopPrefix) {
        return defaultToken;
    }

    const hasFieldMatch = baseDescribe.fields.some((f) => f && f.name && scoreMetadataMatch(phrase, f.name, f.label));
    if (!hasFieldMatch) {
        return defaultToken;
    }

    return {
        query: phrase,
        replaceStart: segmentStartOffset + leadingLen,
        replaceEnd: tokenReplaceEnd
    };
}

function findLastRegexMatch(str, regex) {
    const flags = regex.flags.includes('g') ? regex.flags : regex.flags + 'g';
    const re = new RegExp(regex.source, flags);
    let last = null;
    let m;
    while ((m = re.exec(str)) !== null) {
        last = { index: m.index, end: m.index + m[0].length, match: m[0] };
    }
    return last;
}

async function resolveFieldMetadata(baseDescribe, fieldPath, getObjectDescribe) {
    if (!baseDescribe || !fieldPath) return null;
    if (!fieldPath.includes('.')) {
        const field = (baseDescribe.fields || []).find((f) => f.name.toLowerCase() === fieldPath.toLowerCase());
        return field
            ? { field, parentDescribe: baseDescribe, isRecordTypeDevName: false, isRecordTypeName: false }
            : null;
    }
    const parts = fieldPath.split('.');
    const leafName = parts.pop();
    if (parts.length === 1 && parts[0].toLowerCase() === 'recordtype') {
        const lowerLeaf = (leafName || '').toLowerCase();
        if (lowerLeaf === 'developername' || lowerLeaf === 'name') {
            return {
                field: { name: leafName, label: `RecordType.${leafName}`, type: 'string', nillable: false },
                parentDescribe: baseDescribe,
                isRecordTypeDevName: lowerLeaf === 'developername',
                isRecordTypeName: lowerLeaf === 'name'
            };
        }
    }
    let currentDesc = baseDescribe;
    for (const relName of parts) {
        const relField = (currentDesc.fields || []).find(
            (f) => f.relationshipName && f.relationshipName.toLowerCase() === relName.toLowerCase()
        );
        if (!relField || !relField.referenceTo || !relField.referenceTo.length) {
            return null;
        }
        try {
            // eslint-disable-next-line no-await-in-loop
            currentDesc = await getObjectDescribe(relField.referenceTo[0]);
        } catch {
            return null;
        }
        if (!currentDesc) return null;
    }
    const leafField = (currentDesc.fields || []).find((f) => f.name.toLowerCase() === (leafName || '').toLowerCase());
    return leafField
        ? { field: leafField, parentDescribe: currentDesc, isRecordTypeDevName: false, isRecordTypeName: false }
        : null;
}

async function describeSoqlAutocompleteScope(scope, getObjectDescribe, useDefaultObject = true) {
    if (!scope.isChildRelationship) {
        const objectName = scope.sourceName || (!scope.parent && useDefaultObject ? 'Account' : null);
        return objectName ? getObjectDescribe(objectName) : null;
    }
    if (!scope.sourceName) return null;

    const parent = await describeSoqlAutocompleteScope(scope.parent, getObjectDescribe, false);
    const sourceName = scope.sourceName.toLowerCase();
    const relationship = parent?.childRelationships?.find(
        (item) => item.relationshipName?.toLowerCase() === sourceName
    );
    return relationship?.childSObject ? getObjectDescribe(relationship.childSObject) : null;
}

export async function updateSoqlAutocomplete(
    soql,
    cursorPos,
    cursorEnd,
    { allObjectsList, currentUser, getObjectDescribe, isCurrent, updateState }
) {
    const safeSoql = soql || '';
    const pos = Math.max(0, Math.min(cursorPos || 0, safeSoql.length));
    const end = Math.max(pos, Math.min(cursorEnd !== undefined ? cursorEnd : pos, safeSoql.length));

    const { scope, rootObject, maskedBefore } = getSoqlAutocompleteScope(maskQuotedStrings(safeSoql), pos);
    const beforeCursor = safeSoql.slice(0, pos);
    const tokenMatch = beforeCursor.match(/([a-zA-Z0-9_.]*)$/);
    const rawToken = tokenMatch ? tokenMatch[1] : '';
    const tokenReplaceStart = pos - rawToken.length;
    const tokenTail = rawToken && end === pos ? /^[a-zA-Z0-9_.]*/.exec(safeSoql.slice(pos))[0] : '';
    const tokenReplaceEnd = end + tokenTail.length;

    // Case 1: Typing right after FROM (single token or multi-word object Label)
    const fromSingleMatch = /\bFROM\s+[a-zA-Z0-9_]*$/i.test(maskedBefore);
    let fromPhraseToken = '';
    if (!fromSingleMatch && !scope.isChildRelationship) {
        const fromPhraseMatch = maskedBefore.match(/\bFROM\s+([a-zA-Z0-9_]+(?:\s+[a-zA-Z0-9_]+)+)$/i);
        if (fromPhraseMatch) {
            const candidatePhrase = safeSoql.slice(pos - fromPhraseMatch[1].length, pos);
            const parts = candidatePhrase.split(/\s+/);
            const firstLower = parts[0].toLowerCase();
            const lastUpper = parts[parts.length - 1].toUpperCase();
            const isFirstExactObj = (allObjectsList || []).some(
                (o) => o && o.name && o.name.toLowerCase() === firstLower
            );
            const isClausePrefix = SOQL_CLAUSE_KEYWORDS.some((kw) => kw.startsWith(lastUpper));
            if (!(isFirstExactObj && isClausePrefix)) {
                const hasObjMatch = (allObjectsList || []).some(
                    (o) =>
                        o &&
                        o.name &&
                        scoreMetadataMatch(candidatePhrase, o.name, o.label, {
                            keyPrefixLower: o._prefixLower || String(o.keyPrefix || '').toLowerCase()
                        })
                );
                if (hasObjMatch) {
                    fromPhraseToken = candidatePhrase;
                }
            }
        }
    }

    if (fromSingleMatch || fromPhraseToken) {
        const effectiveToken = fromPhraseToken || rawToken;
        const effectiveReplaceStart = fromPhraseToken ? pos - effectiveToken.length : tokenReplaceStart;
        const effectiveReplaceEnd = tokenReplaceEnd;
        const contextTitle = scope.isChildRelationship ? 'Child Relationships (FROM)' : 'SObject Suggestions (FROM)';
        const casePatch = {
            autocompleteContextTitle: contextTitle,
            autocompleteToken: effectiveToken
        };
        if (!scope.isChildRelationship) {
            if (!rootObject) {
                casePatch.detectedFromObject = '';
            } else if (
                !Array.isArray(allObjectsList) ||
                allObjectsList.length === 0 ||
                allObjectsList.some((o) => o && o.name && String(o.name).toLowerCase() === rootObject.toLowerCase())
            ) {
                casePatch.detectedFromObject = rootObject;
            }
        } else if (rootObject) {
            casePatch.detectedFromObject = rootObject;
        }
        const q = effectiveToken.toLowerCase();
        let sources = allObjectsList || [];
        if (scope.isChildRelationship) {
            updateState({ ...casePatch, autocompleteSuggestions: [] });
            try {
                const parent = await describeSoqlAutocompleteScope(scope.parent, getObjectDescribe, false);
                if (!isCurrent()) return;
                const objectLabelMap = getObjectLabelMap(allObjectsList);
                sources = (parent?.childRelationships || [])
                    .filter((item) => item.relationshipName && item.childSObject)
                    .map((item) => {
                        const childLabel = objectLabelMap.get(String(item.childSObject).toLowerCase()) || '';
                        return {
                            name: item.relationshipName,
                            label: childLabel ? `${item.childSObject} ${childLabel}` : item.childSObject,
                            childLabel,
                            childSObject: item.childSObject
                        };
                    });
            } catch {
                return;
            }
        }

        const scored = [];
        for (let i = 0; i < sources.length; i++) {
            const o = sources[i];
            if (!o || !o.name) continue;
            const nameStr = String(o.name);
            const nameLower = o._nameLower || nameStr.toLowerCase();
            const labelStr = o.label ? String(o.label) : '';
            const prefixLower = o._prefixLower !== undefined ? o._prefixLower : String(o.keyPrefix || '').toLowerCase();
            const match = scoreMetadataMatch(q, nameStr, labelStr, {
                keyPrefixLower: prefixLower,
                deprioritize: o.queryable === false
            });
            if (!match) continue;
            scored.push({
                o,
                score: match.score,
                matchSource: match.matchSource,
                nameLength: nameStr.length,
                nameLower
            });
            if (!q && scored.length >= 35 && o.queryable !== false) {
                break;
            }
        }

        if (q) {
            scored.sort(compareScoredMatches);
        }

        const suggestions = [];
        for (let i = 0; i < scored.length && suggestions.length < 35; i++) {
            const { o, matchSource } = scored[i];
            const childObj = o.childSObject || '';
            const distinctChildLabel =
                o.childLabel && o.childLabel.toLowerCase() !== childObj.toLowerCase() ? o.childLabel : '';
            const suggestionLabel = scope.isChildRelationship ? distinctChildLabel : o.label || '';
            const badge = scope.isChildRelationship
                ? childObj || distinctChildLabel
                : o.keyPrefix || (o.custom ? 'Custom' : 'SObject');
            const displayLabel = suggestionLabel || o.name;
            suggestions.push(
                makeSuggestion({
                    key: 'obj_' + o.name,
                    displayText: o.name,
                    insertValue: o.name,
                    label: suggestionLabel,
                    badge,
                    tooltip: scope.isChildRelationship
                        ? `${o.name} \u2192 ${childObj || displayLabel}`
                        : `${displayLabel} (${o.keyPrefix || 'SObject'})`,
                    kind: 'object',
                    replaceStart: effectiveReplaceStart,
                    replaceEnd: effectiveReplaceEnd,
                    matchSource
                })
            );
        }

        if (scope.isChildRelationship) {
            updateState({ autocompleteSuggestions: suggestions });
        } else {
            updateState({ ...casePatch, autocompleteSuggestions: suggestions });
        }
        return;
    }

    const basePatch = {
        detectedFromObject: rootObject || '',
        autocompleteToken: rawToken
    };

    // Determine active SOQL clause from masked text (ignores keywords inside quoted strings)
    const lastFrom = findLastRegexMatch(maskedBefore, /\bFROM\b/i);
    const lastWhere = findLastRegexMatch(maskedBefore, /\bWHERE\b/i);
    const lastGroup = findLastRegexMatch(maskedBefore, /\bGROUP\s+BY\b/i);
    const lastOrder = findLastRegexMatch(maskedBefore, /\bORDER\s+BY\b/i);
    const lastLimit = findLastRegexMatch(maskedBefore, /\bLIMIT\b/i);
    const lastOffset = findLastRegexMatch(maskedBefore, /\bOFFSET\b/i);

    const clauses = [
        { name: 'FROM', m: lastFrom },
        { name: 'WHERE', m: lastWhere },
        { name: 'GROUP BY', m: lastGroup },
        { name: 'ORDER BY', m: lastOrder },
        { name: 'LIMIT', m: lastLimit },
        { name: 'OFFSET', m: lastOffset }
    ].filter((c) => c.m !== null);
    clauses.sort((a, b) => b.m.index - a.m.index);
    const activeClause = clauses.length > 0 ? clauses[0] : { name: 'SELECT', m: null };

    // Case 2: LIMIT / OFFSET quick numbers
    if (activeClause.name === 'LIMIT' || activeClause.name === 'OFFSET') {
        const afterClause = maskedBefore.slice(activeClause.m.end);
        if (/^\s*\d*$/.test(afterClause)) {
            const nums =
                activeClause.name === 'LIMIT'
                    ? ['10', '50', '100', '200', '500', '1000', '2000']
                    : ['0', '50', '100', '200'];
            const suggestions = nums
                .filter((n) => !rawToken || n.startsWith(rawToken))
                .map((n) =>
                    makeSuggestion({
                        key: 'lim_' + n,
                        displayText: n,
                        insertValue: n,
                        badge: activeClause.name,
                        tooltip: `${activeClause.name} ${n}`,
                        kind: 'value',
                        replaceStart: tokenReplaceStart,
                        replaceEnd: tokenReplaceEnd
                    })
                );
            updateState({
                ...basePatch,
                autocompleteContextTitle: `${activeClause.name} Value`,
                autocompleteSuggestions: suggestions
            });
            return;
        }
    }

    // Use the nearest query's object or child relationship, including FROM after the cursor.
    let baseDescribe;
    try {
        baseDescribe = await describeSoqlAutocompleteScope(scope, getObjectDescribe);
    } catch {
        if (isCurrent()) {
            updateState({ ...basePatch, autocompleteSuggestions: [] });
        }
        return;
    }
    if (!isCurrent()) return;
    if (!baseDescribe) {
        updateState({ ...basePatch, autocompleteSuggestions: [] });
        return;
    }

    // Case 3: Inside WHERE clause (Values, Operators, Continuation Keywords, or Fields)
    if (activeClause.name === 'WHERE') {
        const whereStart = activeClause.m.end;
        const maskedWhere = maskedBefore.slice(whereStart);
        const lastLogical = findLastRegexMatch(maskedWhere, /\b(AND|OR)\b/i);
        const predicateStart = whereStart + (lastLogical ? lastLogical.end : 0);
        const predicate = beforeCursor.slice(predicateStart);

        // 3a. List operators: IN (...), NOT IN (...), INCLUDES (...), EXCLUDES (...)
        const listMatch = predicate.match(
            /^(\s*\(*\s*)([a-zA-Z0-9_.]+)\s+(NOT\s+IN|IN|INCLUDES|EXCLUDES)\s*\(([^)]*)$/i
        );
        if (listMatch) {
            const fieldPath = listMatch[2];
            const op = listMatch[3].toUpperCase();
            const insideParens = listMatch[4];
            const maskedInside = maskQuotedStrings(insideParens);
            const lastComma = maskedInside.lastIndexOf(',');
            const rawSeg = lastComma >= 0 ? insideParens.slice(lastComma + 1) : insideParens;
            const segTrimmed = rawSeg.replace(/^\s*/, '');

            const isCompleteQuotedVal = /^'[^']*'\s*$/.test(segTrimmed);
            let replaceStart = pos;
            let replaceEnd = end;
            let partialVal = '';
            let listNeedsComma = false;

            if (isCompleteQuotedVal) {
                // User already inserted one value like IN ('Closed Won'|) — next click appends ", 'Val'"
                listNeedsComma = true;
                replaceStart = pos;
                replaceEnd = end;
                partialVal = '';
            } else {
                const inQuotes = segTrimmed.startsWith("'");
                partialVal = inQuotes ? segTrimmed.slice(1) : segTrimmed;
                replaceStart = pos - segTrimmed.length;
                if (inQuotes && safeSoql[end] === "'") {
                    replaceEnd = end + 1;
                }
            }

            const resolved = await resolveFieldMetadata(baseDescribe, fieldPath, getObjectDescribe);
            if (!isCurrent()) return;
            if (resolved) {
                const res = buildWhereValueSuggestions(
                    resolved,
                    fieldPath,
                    op,
                    partialVal,
                    replaceStart,
                    replaceEnd,
                    listNeedsComma,
                    currentUser
                );
                updateState({
                    ...basePatch,
                    autocompleteToken: partialVal,
                    autocompleteContextTitle: res.title,
                    autocompleteSuggestions: res.suggestions
                });
                return;
            }
            updateState({ ...basePatch, autocompleteToken: partialVal });
        }

        // 3b. Binary comparison operators: =, !=, <>, <=, >=, <, >, LIKE
        const binMatch = predicate.match(/^(\s*\(*\s*)([a-zA-Z0-9_.]+)\s*(=|!=|<>|<=|>=|<|>|\bLIKE\b)\s*([\s\S]*)$/i);
        if (binMatch) {
            const fieldPath = binMatch[2];
            const op = binMatch[3].toUpperCase();
            const valRaw = binMatch[4];
            const maskedVal = maskQuotedStrings(valRaw);

            // If user has already finished the value and typed a space (e.g. "StageName = 'Closed Won' |" or "... 'Closed Won' AN"),
            // suggest logical connectors & next clauses!
            const postValMatch =
                maskedVal.match(/^'[^']*'\s+([a-zA-Z_]*)$/) ||
                (!valRaw.startsWith("'") ? maskedVal.match(/^[^'\s]+\s+([a-zA-Z_]*)$/) : null);

            if (postValMatch) {
                const partialCont = postValMatch[1] || '';
                const contLower = partialCont.toLowerCase();
                const nextClauses = [
                    { display: 'AND ', insert: 'AND ', badge: 'Logical' },
                    { display: 'OR ', insert: 'OR ', badge: 'Logical' },
                    { display: 'ORDER BY ', insert: 'ORDER BY ', badge: 'Clause' },
                    { display: 'GROUP BY ', insert: 'GROUP BY ', badge: 'Clause' },
                    { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Clause' },
                    { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Clause' }
                ];
                const filteredClauses = contLower
                    ? nextClauses.filter((c) => c.display.trim().toLowerCase().includes(contLower))
                    : nextClauses;
                filteredClauses.sort((a, b) => {
                    const aStart = a.display.trim().toLowerCase().startsWith(contLower) ? 0 : 1;
                    const bStart = b.display.trim().toLowerCase().startsWith(contLower) ? 0 : 1;
                    return aStart - bStart;
                });
                const suggestions = filteredClauses.map((c, idx) =>
                    makeSuggestion({
                        key: 'cont_' + idx,
                        displayText: c.display.trim(),
                        insertValue: c.insert,
                        badge: c.badge,
                        tooltip: `Insert ${c.display.trim()}`,
                        kind: 'operator',
                        replaceStart: partialCont ? tokenReplaceStart : pos,
                        replaceEnd: partialCont ? tokenReplaceEnd : end
                    })
                );
                updateState({
                    ...basePatch,
                    autocompleteContextTitle: 'Continue Query (Logical / Next Clause)',
                    autocompleteToken: partialCont,
                    autocompleteSuggestions: suggestions
                });
                return;
            }

            // Otherwise we are actively typing or about to pick a field value!
            const inQuotes = valRaw.startsWith("'");
            const hasClosingQuote = inQuotes && valRaw.length >= 2 && valRaw.endsWith("'");
            const partialVal = hasClosingQuote ? valRaw.slice(1, -1) : inQuotes ? valRaw.slice(1) : valRaw;
            const replaceStart = pos - valRaw.length;
            const replaceEnd = inQuotes && !hasClosingQuote && safeSoql[end] === "'" ? end + 1 : end;

            const resolved = await resolveFieldMetadata(baseDescribe, fieldPath, getObjectDescribe);
            if (!isCurrent()) return;
            if (resolved) {
                const res = buildWhereValueSuggestions(
                    resolved,
                    fieldPath,
                    op,
                    partialVal,
                    replaceStart,
                    replaceEnd,
                    false,
                    currentUser
                );
                updateState({
                    ...basePatch,
                    autocompleteToken: partialVal,
                    autocompleteContextTitle: res.title,
                    autocompleteSuggestions: res.suggestions
                });
                return;
            }
            updateState({ ...basePatch, autocompleteToken: partialVal });
        }

        // 3c. Field name followed by space (awaiting operator, e.g. "WHERE StageName |")
        const awaitingOpMatch = predicate.match(/^\s*\(*\s*([a-zA-Z0-9_.]+)\s+$/i);
        if (awaitingOpMatch) {
            const fieldPath = awaitingOpMatch[1];
            if (!/^(NOT|AND|OR)$/i.test(fieldPath)) {
                const resolved = await resolveFieldMetadata(baseDescribe, fieldPath, getObjectDescribe);
                if (!isCurrent()) return;
                if (resolved) {
                    const res = buildWhereOperatorSuggestions(resolved.field, fieldPath, pos, end);
                    updateState({
                        ...basePatch,
                        autocompleteContextTitle: res.title,
                        autocompleteToken: '',
                        autocompleteSuggestions: res.suggestions
                    });
                    return;
                }
            }
        }

        // 3d. Dot-notation relationship traversal inside WHERE (e.g. "WHERE Account.Ind|")
        if (rawToken.includes('.')) {
            const handled = await populateDotRelationshipSuggestions(
                baseDescribe,
                rawToken,
                tokenReplaceStart,
                tokenReplaceEnd,
                false,
                {
                    getObjectDescribe,
                    isCurrent,
                    updateState: (patch) => updateState({ ...basePatch, ...patch })
                }
            );
            if (handled) return;
        }

        // 3e. Typing a field name or label inside WHERE
        const resolvedWhereTok = resolveClauseFieldToken(
            predicate,
            predicateStart,
            pos,
            tokenReplaceStart,
            tokenReplaceEnd,
            rawToken,
            baseDescribe
        );
        const q = resolvedWhereTok.query.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const scoredFields = [];
        const scoredRels = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (!f || !f.name) continue;
            if (f.filterable !== false) {
                const match = scoreMetadataMatch(q, f.name, f.label);
                if (match) {
                    scoredFields.push({
                        f,
                        score: match.score,
                        matchSource: match.matchSource,
                        nameLength: f.name.length,
                        nameLower: f.name.toLowerCase()
                    });
                }
            }
            if (f.relationshipName) {
                const relSearchLabel = `${f.label || ''} ${f.referenceTo ? f.referenceTo[0] || '' : ''}`.trim();
                const relMatch = scoreMetadataMatch(q, f.relationshipName, relSearchLabel);
                if (relMatch) {
                    scoredRels.push({
                        f,
                        score: relMatch.score,
                        matchSource: relMatch.matchSource,
                        nameLength: f.relationshipName.length,
                        nameLower: f.relationshipName.toLowerCase()
                    });
                }
            }
        }
        if (q) {
            scoredFields.sort(compareScoredMatches);
            scoredRels.sort(compareScoredMatches);
        }

        const fieldSugs = [];
        for (let i = 0; i < scoredFields.length && fieldSugs.length < 35; i++) {
            const { f, matchSource } = scoredFields[i];
            const pvCount = (f.picklistValues || []).filter((p) => p.active !== false).length;
            const badge = pvCount > 0 ? `${f.type} (${pvCount})` : f.type;
            fieldSugs.push(
                makeSuggestion({
                    key: 'wf_' + f.name,
                    displayText: f.name,
                    insertValue: f.name,
                    label: f.label,
                    badge,
                    tooltip: `${f.label} (${f.type})${pvCount > 0 ? ' — has ' + pvCount + ' picklist options' : ''}`,
                    kind: 'field',
                    replaceStart: resolvedWhereTok.replaceStart,
                    replaceEnd: resolvedWhereTok.replaceEnd,
                    matchSource
                })
            );
        }
        const relSugs = [];
        for (let i = 0; i < scoredRels.length && relSugs.length < 8; i++) {
            const { f, matchSource } = scoredRels[i];
            relSugs.push(
                makeSuggestion({
                    key: 'wrel_' + f.relationshipName,
                    displayText: `${f.relationshipName}.`,
                    insertValue: `${f.relationshipName}.`,
                    label: f.label,
                    badge: `Rel -> ${f.referenceTo ? f.referenceTo[0] : ''}`,
                    tooltip: `Filter by ${f.relationshipName} parent field`,
                    kind: 'rel',
                    replaceStart: resolvedWhereTok.replaceStart,
                    replaceEnd: resolvedWhereTok.replaceEnd,
                    matchSource
                })
            );
        }

        updateState({
            ...basePatch,
            autocompleteContextTitle: `WHERE Fields (${baseDescribe.name})`,
            autocompleteToken: resolvedWhereTok.query,
            autocompleteSuggestions: [...fieldSugs, ...relSugs]
        });
        return;
    }

    // Case 4: Inside ORDER BY clause
    if (activeClause.name === 'ORDER BY') {
        const afterOrder = maskedBefore.slice(activeClause.m.end);
        const lastCommaOrder = afterOrder.lastIndexOf(',');
        const activeOrderSeg = lastCommaOrder >= 0 ? afterOrder.slice(lastCommaOrder + 1) : afterOrder;
        const activeOrderSegStart = activeClause.m.end + (lastCommaOrder >= 0 ? lastCommaOrder + 1 : 0);

        const dirs = [
            { display: 'DESC', insert: 'DESC', badge: 'Sort' },
            { display: 'ASC', insert: 'ASC', badge: 'Sort' },
            { display: 'NULLS LAST', insert: 'NULLS LAST', badge: 'Nulls' },
            { display: 'NULLS FIRST', insert: 'NULLS FIRST', badge: 'Nulls' },
            { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Clause' },
            { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Clause' }
        ];

        const orderDirMatch = activeOrderSeg.match(/^\s*[a-zA-Z0-9_.]+\s+([a-zA-Z_]*)$/);
        if (orderDirMatch) {
            const partialDir = orderDirMatch[1] || '';
            const dirLower = partialDir.toLowerCase();
            const matchingDirs = dirLower ? dirs.filter((d) => d.display.toLowerCase().includes(dirLower)) : dirs;
            if (!partialDir || matchingDirs.length > 0) {
                matchingDirs.sort((a, b) => {
                    const aStart = a.display.toLowerCase().startsWith(dirLower) ? 0 : 1;
                    const bStart = b.display.toLowerCase().startsWith(dirLower) ? 0 : 1;
                    return aStart - bStart;
                });
                const suggestions = matchingDirs.map((d, idx) =>
                    makeSuggestion({
                        key: 'ord_' + idx,
                        displayText: d.display,
                        insertValue: d.insert,
                        badge: d.badge,
                        tooltip: `Insert ${d.display}`,
                        kind: 'operator',
                        replaceStart: partialDir ? tokenReplaceStart : pos,
                        replaceEnd: partialDir ? tokenReplaceEnd : end
                    })
                );
                updateState({
                    ...basePatch,
                    autocompleteContextTitle: 'ORDER BY Direction / Limit',
                    autocompleteToken: partialDir,
                    autocompleteSuggestions: suggestions
                });
                return;
            }
        }
        if (rawToken.includes('.')) {
            const handled = await populateDotRelationshipSuggestions(
                baseDescribe,
                rawToken,
                tokenReplaceStart,
                tokenReplaceEnd,
                false,
                {
                    getObjectDescribe,
                    isCurrent,
                    updateState: (patch) => updateState({ ...basePatch, ...patch })
                }
            );
            if (handled) return;
        }
        const resolvedOrderTok = resolveClauseFieldToken(
            beforeCursor.slice(activeOrderSegStart),
            activeOrderSegStart,
            pos,
            tokenReplaceStart,
            tokenReplaceEnd,
            rawToken,
            baseDescribe
        );
        const q = resolvedOrderTok.query.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const scoredOrder = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (!f || !f.name || f.sortable === false) continue;
            const match = scoreMetadataMatch(q, f.name, f.label);
            if (match) {
                scoredOrder.push({
                    f,
                    score: match.score,
                    matchSource: match.matchSource,
                    nameLength: f.name.length,
                    nameLower: f.name.toLowerCase()
                });
            }
        }
        if (q) {
            scoredOrder.sort(compareScoredMatches);
        }
        const suggestions = [];
        for (let i = 0; i < scoredOrder.length && suggestions.length < 35; i++) {
            const { f, matchSource } = scoredOrder[i];
            suggestions.push(
                makeSuggestion({
                    key: 'of_' + f.name,
                    displayText: f.name,
                    insertValue: f.name,
                    label: f.label,
                    badge: f.type,
                    tooltip: `${f.label} (${f.type})`,
                    kind: 'field',
                    replaceStart: resolvedOrderTok.replaceStart,
                    replaceEnd: resolvedOrderTok.replaceEnd,
                    matchSource
                })
            );
        }
        updateState({
            ...basePatch,
            autocompleteContextTitle: `ORDER BY Fields (${baseDescribe.name})`,
            autocompleteToken: resolvedOrderTok.query,
            autocompleteSuggestions: suggestions
        });
        return;
    }

    // Case 5: Inside GROUP BY clause
    if (activeClause.name === 'GROUP BY') {
        const afterGroup = maskedBefore.slice(activeClause.m.end);
        const lastCommaGroup = afterGroup.lastIndexOf(',');
        const activeGroupSegStart = activeClause.m.end + (lastCommaGroup >= 0 ? lastCommaGroup + 1 : 0);
        const resolvedGroupTok = resolveClauseFieldToken(
            beforeCursor.slice(activeGroupSegStart),
            activeGroupSegStart,
            pos,
            tokenReplaceStart,
            tokenReplaceEnd,
            rawToken,
            baseDescribe
        );
        const q = resolvedGroupTok.query.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const scoredGroup = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (!f || !f.name || f.groupable === false) continue;
            const match = scoreMetadataMatch(q, f.name, f.label);
            if (match) {
                scoredGroup.push({
                    f,
                    score: match.score,
                    matchSource: match.matchSource,
                    nameLength: f.name.length,
                    nameLower: f.name.toLowerCase()
                });
            }
        }
        if (q) {
            scoredGroup.sort(compareScoredMatches);
        }
        const suggestions = [];
        for (let i = 0; i < scoredGroup.length && suggestions.length < 35; i++) {
            const { f, matchSource } = scoredGroup[i];
            suggestions.push(
                makeSuggestion({
                    key: 'gf_' + f.name,
                    displayText: f.name,
                    insertValue: f.name,
                    label: f.label,
                    badge: f.type,
                    tooltip: `${f.label} (${f.type})`,
                    kind: 'field',
                    replaceStart: resolvedGroupTok.replaceStart,
                    replaceEnd: resolvedGroupTok.replaceEnd,
                    matchSource
                })
            );
        }
        updateState({
            ...basePatch,
            autocompleteContextTitle: `GROUP BY Fields (${baseDescribe.name})`,
            autocompleteToken: resolvedGroupTok.query,
            autocompleteSuggestions: suggestions
        });
        return;
    }

    // Case 6: After FROM <Object> + space (suggest next clauses: WHERE, ORDER BY, LIMIT)
    if (activeClause.name === 'FROM') {
        const qClause = rawToken.toLowerCase();
        const nextClauses = [
            { display: 'WHERE ', insert: 'WHERE ', badge: 'Filter' },
            { display: 'ORDER BY CreatedDate DESC', insert: 'ORDER BY CreatedDate DESC', badge: 'Sort' },
            { display: 'ORDER BY LastModifiedDate DESC', insert: 'ORDER BY LastModifiedDate DESC', badge: 'Sort' },
            { display: 'GROUP BY ', insert: 'GROUP BY ', badge: 'Aggregate' },
            { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Limit' },
            { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Limit' }
        ];
        const filteredClauses = qClause
            ? nextClauses.filter((c) => c.display.trim().toLowerCase().includes(qClause))
            : nextClauses;
        if (qClause) {
            filteredClauses.sort((a, b) => {
                const aStart = a.display.trim().toLowerCase().startsWith(qClause) ? 0 : 1;
                const bStart = b.display.trim().toLowerCase().startsWith(qClause) ? 0 : 1;
                return aStart - bStart;
            });
        }
        const suggestions = filteredClauses.map((c, idx) =>
            makeSuggestion({
                key: 'fnext_' + idx,
                displayText: c.display.trim(),
                insertValue: c.insert,
                badge: c.badge,
                tooltip: `Insert ${c.display.trim()}`,
                kind: 'operator',
                replaceStart: rawToken ? tokenReplaceStart : pos,
                replaceEnd: rawToken ? tokenReplaceEnd : end
            })
        );
        updateState({
            ...basePatch,
            autocompleteContextTitle: `Next Clause for ${baseDescribe.name}`,
            autocompleteToken: rawToken,
            autocompleteSuggestions: suggestions
        });
        return;
    }

    // Case 7: Dot-notation Relationship Traversal in SELECT (e.g. "Account." or "Owner.")
    if (rawToken.includes('.')) {
        const handled = await populateDotRelationshipSuggestions(
            baseDescribe,
            rawToken,
            tokenReplaceStart,
            tokenReplaceEnd,
            true,
            {
                getObjectDescribe,
                isCurrent,
                updateState
            }
        );
        if (handled) return;
    }

    // Case 8: Inside SELECT clause (Fields + Parent Relationships + Child Subqueries)
    const { segmentText, segmentStartOffset } = getLastSelectSegment(beforeCursor, maskedBefore);
    const resolvedSelectTok = resolveClauseFieldToken(
        segmentText,
        segmentStartOffset,
        pos,
        tokenReplaceStart,
        tokenReplaceEnd,
        rawToken,
        baseDescribe
    );
    const q = resolvedSelectTok.query.toLowerCase();
    const descFields = baseDescribe.fields || [];
    const scoredSelectFields = [];
    const scoredSelectRels = [];

    for (let i = 0; i < descFields.length; i++) {
        const f = descFields[i];
        if (!f || !f.name) continue;
        const fieldMatch = scoreMetadataMatch(q, f.name, f.label);
        if (fieldMatch) {
            scoredSelectFields.push({
                f,
                score: fieldMatch.score,
                matchSource: fieldMatch.matchSource,
                nameLength: f.name.length,
                nameLower: f.name.toLowerCase()
            });
        }
        if (f.relationshipName) {
            const relSearchLabel = `${f.label || ''} ${f.referenceTo ? f.referenceTo[0] || '' : ''}`.trim();
            const relMatch = scoreMetadataMatch(q, f.relationshipName, relSearchLabel);
            if (relMatch) {
                scoredSelectRels.push({
                    f,
                    score: relMatch.score,
                    matchSource: relMatch.matchSource,
                    nameLength: f.relationshipName.length,
                    nameLower: f.relationshipName.toLowerCase()
                });
            }
        }
    }

    if (q) {
        scoredSelectFields.sort(compareScoredMatches);
        scoredSelectRels.sort(compareScoredMatches);
    }

    const fieldSuggestions = [];
    for (let i = 0; i < scoredSelectFields.length && fieldSuggestions.length < 34; i++) {
        const { f, matchSource } = scoredSelectFields[i];
        fieldSuggestions.push(
            makeSuggestion({
                key: 'sf_' + f.name,
                displayText: f.name,
                insertValue: f.name,
                label: f.label,
                badge: f.type,
                tooltip: `${f.label} (${f.name})`,
                kind: 'field',
                replaceStart: resolvedSelectTok.replaceStart,
                replaceEnd: resolvedSelectTok.replaceEnd,
                isSelectField: true,
                matchSource
            })
        );
    }

    const relSuggestions = [];
    for (let i = 0; i < scoredSelectRels.length && relSuggestions.length < 10; i++) {
        const { f, matchSource } = scoredSelectRels[i];
        relSuggestions.push(
            makeSuggestion({
                key: 'srel_' + f.relationshipName,
                displayText: `${f.relationshipName}.Name`,
                insertValue: `${f.relationshipName}.Name`,
                label: f.label,
                badge: `Parent -> ${f.referenceTo ? f.referenceTo[0] : ''}`,
                tooltip: `Traverse ${f.relationshipName} relationship`,
                kind: 'rel',
                replaceStart: resolvedSelectTok.replaceStart,
                replaceEnd: resolvedSelectTok.replaceEnd,
                isSelectField: true,
                matchSource
            })
        );
    }

    const childRels = baseDescribe.childRelationships || [];
    const scoredChildren = [];
    if (childRels.length > 0) {
        const objectLabelMap = getObjectLabelMap(allObjectsList);
        for (let i = 0; i < childRels.length; i++) {
            const cr = childRels[i];
            if (!cr || !cr.relationshipName) continue;
            const childLabel = cr.childSObject ? objectLabelMap.get(String(cr.childSObject).toLowerCase()) || '' : '';
            const childSearchLabel = `${cr.childSObject || ''} ${childLabel}`.trim();
            const childMatch = scoreMetadataMatch(q, cr.relationshipName, childSearchLabel);
            if (childMatch) {
                scoredChildren.push({
                    cr,
                    childLabel: childLabel || cr.childSObject || '',
                    score: childMatch.score,
                    matchSource: childMatch.matchSource,
                    nameLength: cr.relationshipName.length,
                    nameLower: cr.relationshipName.toLowerCase()
                });
            }
        }
        if (q) {
            scoredChildren.sort(compareScoredMatches);
        }
    }

    const childSuggestions = [];
    for (let i = 0; i < scoredChildren.length && childSuggestions.length < 6; i++) {
        const { cr, childLabel, matchSource } = scoredChildren[i];
        childSuggestions.push(
            makeSuggestion({
                key: 'sub_' + cr.relationshipName,
                displayText: `(SELECT Id FROM ${cr.relationshipName})`,
                insertValue: `(SELECT Id FROM ${cr.relationshipName} LIMIT 10)`,
                label: childLabel,
                badge: 'Subquery',
                tooltip: `Child subquery on ${cr.childSObject}`,
                kind: 'rel',
                replaceStart: resolvedSelectTok.replaceStart,
                replaceEnd: resolvedSelectTok.replaceEnd,
                cursorOffset: '(SELECT '.length,
                isSelectField: true,
                matchSource
            })
        );
    }

    updateState({
        ...basePatch,
        autocompleteContextTitle: `SELECT Fields & Relationships (${baseDescribe.name})`,
        autocompleteToken: resolvedSelectTok.query,
        autocompleteSuggestions: [...fieldSuggestions, ...relSuggestions, ...childSuggestions]
    });
}

async function populateDotRelationshipSuggestions(
    baseDescribe,
    rawToken,
    replaceStart,
    replaceEnd,
    isSelectField,
    { getObjectDescribe, isCurrent, updateState }
) {
    const parts = rawToken.split('.');
    const fieldSearch = (parts.pop() || '').toLowerCase();
    const relChain = parts;
    let currentDesc = baseDescribe;

    for (const relName of relChain) {
        const relField = (currentDesc.fields || []).find(
            (f) => f.relationshipName && f.relationshipName.toLowerCase() === relName.toLowerCase()
        );
        if (!relField || !relField.referenceTo || !relField.referenceTo.length) {
            currentDesc = null;
            break;
        }
        try {
            // eslint-disable-next-line no-await-in-loop
            currentDesc = await getObjectDescribe(relField.referenceTo[0]);
        } catch {
            currentDesc = null;
            break;
        }
    }

    if (!isCurrent()) return true;
    if (currentDesc && currentDesc.fields) {
        const prefixStr = relChain.join('.') + '.';
        const relFields = currentDesc.fields;
        const scoredRelFields = [];
        for (let i = 0; i < relFields.length; i++) {
            const f = relFields[i];
            if (!f || !f.name) continue;
            const match = scoreMetadataMatch(fieldSearch, f.name, f.label);
            if (match) {
                scoredRelFields.push({
                    f,
                    score: match.score,
                    matchSource: match.matchSource,
                    nameLength: f.name.length,
                    nameLower: f.name.toLowerCase()
                });
            }
        }
        if (fieldSearch) {
            scoredRelFields.sort(compareScoredMatches);
        }

        const suggestions = [];
        for (let i = 0; i < scoredRelFields.length && suggestions.length < 40; i++) {
            const { f, matchSource } = scoredRelFields[i];
            suggestions.push(
                makeSuggestion({
                    key: 'rel_' + prefixStr + f.name,
                    displayText: prefixStr + f.name,
                    insertValue: prefixStr + f.name,
                    label: f.label,
                    badge: f.type,
                    tooltip: `${f.label} (${prefixStr}${f.name})`,
                    kind: 'rel',
                    replaceStart,
                    replaceEnd,
                    isSelectField,
                    matchSource
                })
            );
        }
        updateState({
            autocompleteContextTitle: `Parent Relationship Fields (${prefixStr}*)`,
            autocompleteSuggestions: suggestions
        });
        return true;
    }
    return false;
}
