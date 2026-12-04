import { getSoqlAutocompleteScope, maskQuotedStrings } from './soqlSyntax';
import { buildWhereOperatorSuggestions, buildWhereValueSuggestions, makeSuggestion } from './soqlSuggestions';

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

    // Case 1: Typing right after FROM
    if (/\bFROM\s+[a-zA-Z0-9_]*$/i.test(maskedBefore)) {
        const contextTitle = scope.isChildRelationship ? 'Child Relationships (FROM)' : 'SObject Suggestions (FROM)';
        const casePatch = {
            autocompleteContextTitle: contextTitle,
            autocompleteToken: rawToken
        };
        if (rootObject) {
            casePatch.detectedFromObject = rootObject;
        }
        const q = rawToken.toLowerCase();
        let sources = allObjectsList || [];
        if (scope.isChildRelationship) {
            updateState({ ...casePatch, autocompleteSuggestions: [] });
            try {
                const parent = await describeSoqlAutocompleteScope(scope.parent, getObjectDescribe, false);
                if (!isCurrent()) return;
                sources = (parent?.childRelationships || [])
                    .filter((item) => item.relationshipName && item.childSObject)
                    .map((item) => ({ name: item.relationshipName, label: item.childSObject }));
            } catch {
                return;
            }
        }
        const prefixMatches = [];
        const otherMatches = [];
        for (let i = 0; i < sources.length; i++) {
            const o = sources[i];
            if (!o || !o.name) continue;
            const nameLower = o._nameLower || String(o.name).toLowerCase();
            const labelLower = o._labelLower !== undefined ? o._labelLower : String(o.label || '').toLowerCase();
            const prefixLower = o._prefixLower !== undefined ? o._prefixLower : String(o.keyPrefix || '').toLowerCase();

            if (!q) {
                prefixMatches.push(o);
                if (prefixMatches.length >= 35) break;
                continue;
            }
            if (nameLower.startsWith(q) || labelLower.startsWith(q) || (prefixLower && prefixLower === q)) {
                prefixMatches.push(o);
                if (prefixMatches.length >= 35) break;
            } else if (otherMatches.length < 35 && (nameLower.includes(q) || labelLower.includes(q))) {
                otherMatches.push(o);
            }
        }
        const suggestions = [];
        const pushObjSuggestion = (o) => {
            const label = o.label || o.name;
            suggestions.push(
                makeSuggestion({
                    key: 'obj_' + o.name,
                    displayText: o.name,
                    insertValue: o.name,
                    badge: label,
                    tooltip: scope.isChildRelationship
                        ? `${o.name} → ${label}`
                        : `${label} (${o.keyPrefix || 'SObject'})`,
                    kind: 'object',
                    replaceStart: tokenReplaceStart,
                    replaceEnd: tokenReplaceEnd
                })
            );
        };
        for (let i = 0; i < prefixMatches.length && suggestions.length < 35; i++) {
            pushObjSuggestion(prefixMatches[i]);
        }
        for (let i = 0; i < otherMatches.length && suggestions.length < 35; i++) {
            pushObjSuggestion(otherMatches[i]);
        }
        if (scope.isChildRelationship) {
            updateState({ autocompleteSuggestions: suggestions });
        } else {
            updateState({ ...casePatch, autocompleteSuggestions: suggestions });
        }
        return;
    }

    if (rootObject) {
        updateState({ detectedFromObject: rootObject });
    }
    updateState({ autocompleteToken: rawToken });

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
            updateState({ autocompleteContextTitle: `${activeClause.name} Value` });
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
            updateState({ autocompleteSuggestions: suggestions });
            return;
        }
    }

    // Use the nearest query's object or child relationship, including FROM after the cursor.
    let baseDescribe;
    try {
        baseDescribe = await describeSoqlAutocompleteScope(scope, getObjectDescribe);
    } catch {
        if (isCurrent()) {
            updateState({ autocompleteSuggestions: [] });
        }
        return;
    }
    if (!isCurrent()) return;
    if (!baseDescribe) {
        updateState({ autocompleteSuggestions: [] });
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

            updateState({ autocompleteToken: partialVal });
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
                updateState({ autocompleteContextTitle: res.title, autocompleteSuggestions: res.suggestions });
                return;
            }
        }

        // 3b. Binary comparison operators: =, !=, <>, <=, >=, <, >, LIKE
        const binMatch = predicate.match(/^(\s*\(*\s*)([a-zA-Z0-9_.]+)\s*(=|!=|<>|<=|>=|<|>|\bLIKE\b)\s*([\s\S]*)$/i);
        if (binMatch) {
            const fieldPath = binMatch[2];
            const op = binMatch[3].toUpperCase();
            const valRaw = binMatch[4];
            const maskedVal = maskQuotedStrings(valRaw);

            // If user has already finished the value and typed a space (e.g. "StageName = 'Closed Won' |"),
            // suggest logical connectors & next clauses!
            const isValueCompleted =
                /^'[^']*'\s+$/.test(maskedVal) || (/^[^'\s]+\s+$/.test(maskedVal) && !valRaw.startsWith("'"));

            if (isValueCompleted) {
                updateState({ autocompleteContextTitle: 'Continue Query (Logical / Next Clause)' });
                updateState({ autocompleteToken: '' });
                const nextClauses = [
                    { display: 'AND ', insert: 'AND ', badge: 'Logical' },
                    { display: 'OR ', insert: 'OR ', badge: 'Logical' },
                    { display: 'ORDER BY ', insert: 'ORDER BY ', badge: 'Clause' },
                    { display: 'GROUP BY ', insert: 'GROUP BY ', badge: 'Clause' },
                    { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Clause' },
                    { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Clause' }
                ];
                const suggestions = nextClauses.map((c, idx) =>
                    makeSuggestion({
                        key: 'cont_' + idx,
                        displayText: c.display.trim(),
                        insertValue: c.insert,
                        badge: c.badge,
                        tooltip: `Insert ${c.display.trim()}`,
                        kind: 'operator',
                        replaceStart: pos,
                        replaceEnd: end
                    })
                );
                updateState({ autocompleteSuggestions: suggestions });
                return;
            }

            // Otherwise we are actively typing or about to pick a field value!
            const inQuotes = valRaw.startsWith("'");
            const partialVal = inQuotes ? valRaw.slice(1) : valRaw;
            const replaceStart = pos - valRaw.length;
            const replaceEnd = inQuotes && safeSoql[end] === "'" ? end + 1 : end;
            updateState({ autocompleteToken: partialVal });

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
                updateState({ autocompleteContextTitle: res.title, autocompleteSuggestions: res.suggestions });
                return;
            }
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
                    updateState({ autocompleteContextTitle: res.title });
                    updateState({ autocompleteToken: '' });
                    updateState({ autocompleteSuggestions: res.suggestions });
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
                    updateState
                }
            );
            if (handled) return;
        }

        // 3e. Typing a field name inside WHERE
        updateState({ autocompleteContextTitle: `WHERE Fields (${baseDescribe.name})` });
        const q = rawToken.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const fieldSugs = [];
        const relSugs = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (
                fieldSugs.length < 35 &&
                f.filterable !== false &&
                (!q || f.name.toLowerCase().includes(q) || (f.label && f.label.toLowerCase().includes(q)))
            ) {
                const pvCount = (f.picklistValues || []).filter((p) => p.active !== false).length;
                const badge = pvCount > 0 ? `${f.type} (${pvCount})` : f.type;
                fieldSugs.push(
                    makeSuggestion({
                        key: 'wf_' + f.name,
                        displayText: f.name,
                        insertValue: f.name,
                        badge,
                        tooltip: `${f.label} (${f.type})${pvCount > 0 ? ' — has ' + pvCount + ' picklist options' : ''}`,
                        kind: 'field',
                        replaceStart: tokenReplaceStart,
                        replaceEnd: tokenReplaceEnd
                    })
                );
            }
            if (relSugs.length < 8 && f.relationshipName && (!q || f.relationshipName.toLowerCase().includes(q))) {
                relSugs.push(
                    makeSuggestion({
                        key: 'wrel_' + f.relationshipName,
                        displayText: `${f.relationshipName}.`,
                        insertValue: `${f.relationshipName}.`,
                        badge: `Rel -> ${f.referenceTo ? f.referenceTo[0] : ''}`,
                        tooltip: `Filter by ${f.relationshipName} parent field`,
                        kind: 'rel',
                        replaceStart: tokenReplaceStart,
                        replaceEnd: tokenReplaceEnd
                    })
                );
            }
            if (fieldSugs.length >= 35 && relSugs.length >= 8) break;
        }

        updateState({ autocompleteSuggestions: [...fieldSugs, ...relSugs] });
        return;
    }

    // Case 4: Inside ORDER BY clause
    if (activeClause.name === 'ORDER BY') {
        const afterOrder = maskedBefore.slice(activeClause.m.end);
        // If cursor is right after a field name + space (e.g. "ORDER BY CreatedDate |")
        if (/^\s*[a-zA-Z0-9_.]+\s+$/.test(afterOrder)) {
            updateState({ autocompleteContextTitle: 'ORDER BY Direction / Limit' });
            updateState({ autocompleteToken: '' });
            const dirs = [
                { display: 'DESC', insert: 'DESC', badge: 'Sort' },
                { display: 'ASC', insert: 'ASC', badge: 'Sort' },
                { display: 'NULLS LAST', insert: 'NULLS LAST', badge: 'Nulls' },
                { display: 'NULLS FIRST', insert: 'NULLS FIRST', badge: 'Nulls' },
                { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Clause' },
                { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Clause' }
            ];
            const suggestions = dirs.map((d, idx) =>
                makeSuggestion({
                    key: 'ord_' + idx,
                    displayText: d.display,
                    insertValue: d.insert,
                    badge: d.badge,
                    tooltip: `Insert ${d.display}`,
                    kind: 'operator',
                    replaceStart: pos,
                    replaceEnd: end
                })
            );
            updateState({ autocompleteSuggestions: suggestions });
            return;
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
                    updateState
                }
            );
            if (handled) return;
        }
        updateState({ autocompleteContextTitle: `ORDER BY Fields (${baseDescribe.name})` });
        const q = rawToken.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const suggestions = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (
                f.sortable !== false &&
                (!q || f.name.toLowerCase().includes(q) || (f.label && f.label.toLowerCase().includes(q)))
            ) {
                suggestions.push(
                    makeSuggestion({
                        key: 'of_' + f.name,
                        displayText: f.name,
                        insertValue: f.name,
                        badge: f.type,
                        tooltip: `${f.label} (${f.type})`,
                        kind: 'field',
                        replaceStart: tokenReplaceStart,
                        replaceEnd: tokenReplaceEnd
                    })
                );
                if (suggestions.length >= 35) break;
            }
        }
        updateState({ autocompleteSuggestions: suggestions });
        return;
    }

    // Case 5: Inside GROUP BY clause
    if (activeClause.name === 'GROUP BY') {
        updateState({ autocompleteContextTitle: `GROUP BY Fields (${baseDescribe.name})` });
        const q = rawToken.toLowerCase();
        const descFields = baseDescribe.fields || [];
        const suggestions = [];
        for (let i = 0; i < descFields.length; i++) {
            const f = descFields[i];
            if (
                f.groupable !== false &&
                (!q || f.name.toLowerCase().includes(q) || (f.label && f.label.toLowerCase().includes(q)))
            ) {
                suggestions.push(
                    makeSuggestion({
                        key: 'gf_' + f.name,
                        displayText: f.name,
                        insertValue: f.name,
                        badge: f.type,
                        tooltip: `${f.label} (${f.type})`,
                        kind: 'field',
                        replaceStart: tokenReplaceStart,
                        replaceEnd: tokenReplaceEnd
                    })
                );
                if (suggestions.length >= 35) break;
            }
        }
        updateState({ autocompleteSuggestions: suggestions });
        return;
    }

    // Case 6: After FROM <Object> + space (suggest next clauses: WHERE, ORDER BY, LIMIT)
    if (activeClause.name === 'FROM') {
        updateState({ autocompleteContextTitle: `Next Clause for ${baseDescribe.name}` });
        updateState({ autocompleteToken: '' });
        const nextClauses = [
            { display: 'WHERE ', insert: 'WHERE ', badge: 'Filter' },
            { display: 'ORDER BY CreatedDate DESC', insert: 'ORDER BY CreatedDate DESC', badge: 'Sort' },
            { display: 'ORDER BY LastModifiedDate DESC', insert: 'ORDER BY LastModifiedDate DESC', badge: 'Sort' },
            { display: 'GROUP BY ', insert: 'GROUP BY ', badge: 'Aggregate' },
            { display: 'LIMIT 50', insert: 'LIMIT 50', badge: 'Limit' },
            { display: 'LIMIT 200', insert: 'LIMIT 200', badge: 'Limit' }
        ];
        const suggestions = nextClauses.map((c, idx) =>
            makeSuggestion({
                key: 'fnext_' + idx,
                displayText: c.display.trim(),
                insertValue: c.insert,
                badge: c.badge,
                tooltip: `Insert ${c.display.trim()}`,
                kind: 'operator',
                replaceStart: pos,
                replaceEnd: end
            })
        );
        updateState({ autocompleteSuggestions: suggestions });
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
    updateState({ autocompleteContextTitle: `SELECT Fields & Relationships (${baseDescribe.name})` });
    const q = rawToken.toLowerCase();
    const descFields = baseDescribe.fields || [];
    const fieldSuggestions = [];
    const relSuggestions = [];

    for (let i = 0; i < descFields.length; i++) {
        const f = descFields[i];
        if (
            fieldSuggestions.length < 34 &&
            (!q || f.name.toLowerCase().includes(q) || (f.label && f.label.toLowerCase().includes(q)))
        ) {
            fieldSuggestions.push(
                makeSuggestion({
                    key: 'sf_' + f.name,
                    displayText: f.name,
                    insertValue: f.name,
                    badge: f.type,
                    tooltip: `${f.label} (${f.name})`,
                    kind: 'field',
                    replaceStart: tokenReplaceStart,
                    replaceEnd: tokenReplaceEnd,
                    isSelectField: true
                })
            );
        }
        if (relSuggestions.length < 10 && f.relationshipName && (!q || f.relationshipName.toLowerCase().includes(q))) {
            relSuggestions.push(
                makeSuggestion({
                    key: 'srel_' + f.relationshipName,
                    displayText: `${f.relationshipName}.Name`,
                    insertValue: `${f.relationshipName}.Name`,
                    badge: `Parent -> ${f.referenceTo ? f.referenceTo[0] : ''}`,
                    tooltip: `Traverse ${f.relationshipName} relationship`,
                    kind: 'rel',
                    replaceStart: tokenReplaceStart,
                    replaceEnd: tokenReplaceEnd,
                    isSelectField: true
                })
            );
        }
        if (fieldSuggestions.length >= 34 && relSuggestions.length >= 10) break;
    }

    const childRels = baseDescribe.childRelationships || [];
    const childSuggestions = [];
    for (let i = 0; i < childRels.length; i++) {
        const cr = childRels[i];
        if (cr.relationshipName && (!q || cr.relationshipName.toLowerCase().includes(q))) {
            childSuggestions.push(
                makeSuggestion({
                    key: 'sub_' + cr.relationshipName,
                    displayText: `(SELECT Id FROM ${cr.relationshipName})`,
                    insertValue: `(SELECT Id FROM ${cr.relationshipName} LIMIT 10)`,
                    badge: 'Subquery',
                    tooltip: `Child subquery on ${cr.childSObject}`,
                    kind: 'rel',
                    replaceStart: tokenReplaceStart,
                    replaceEnd: tokenReplaceEnd,
                    cursorOffset: '(SELECT '.length,
                    isSelectField: true
                })
            );
            if (childSuggestions.length >= 6) break;
        }
    }

    updateState({ autocompleteSuggestions: [...fieldSuggestions, ...relSuggestions, ...childSuggestions] });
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
        updateState({ autocompleteContextTitle: `Parent Relationship Fields (${prefixStr}*)` });
        const relFields = currentDesc.fields;
        const suggestions = [];
        for (let i = 0; i < relFields.length; i++) {
            const f = relFields[i];
            if (
                !fieldSearch ||
                f.name.toLowerCase().includes(fieldSearch) ||
                (f.label && f.label.toLowerCase().includes(fieldSearch))
            ) {
                suggestions.push(
                    makeSuggestion({
                        key: 'rel_' + prefixStr + f.name,
                        displayText: prefixStr + f.name,
                        insertValue: prefixStr + f.name,
                        badge: f.type,
                        tooltip: `${f.label} (${prefixStr}${f.name})`,
                        kind: 'rel',
                        replaceStart,
                        replaceEnd,
                        isSelectField
                    })
                );
                if (suggestions.length >= 40) break;
            }
        }
        updateState({ autocompleteSuggestions: suggestions });
        return true;
    }
    return false;
}
