import { EVENT_CATEGORIES } from './logParser';

export function formatDurationMs(ns) {
    const ms = Math.max(0, Number(ns || 0) / 1e6);
    if (ms === 0) return '0.00 ms';
    if (ms < 1) return `${ms.toFixed(2)} ms`;
    if (ms < 1000) return `${ms.toFixed(1)} ms`;
    return `${(ms / 1000).toFixed(2)} s`;
}

export function normalizeSoql(query) {
    return (query || '').replace(/\s+/g, ' ').trim();
}

function getCategoryMeta(categoryKey) {
    return EVENT_CATEGORIES[categoryKey] || EVENT_CATEGORIES.system;
}

function createSpanNode(ev, depth, idSeq) {
    const cat = getCategoryMeta(ev.category);
    return {
        id: `span_${idSeq}`,
        eventIndex: ev.index,
        endEventIndex: ev.index,
        lineNumber: ev.lineNumber,
        endLineNumber: ev.lineNumber,
        sourceLine: ev.sourceLine,
        depth,
        eventType: ev.eventType,
        pairKey: ev.pairKey,
        category: ev.category,
        categoryLabel: cat.label,
        categoryBadgeClass: cat.badgeClass,
        name: ev.name || ev.label || ev.eventType,
        label: ev.eventType === 'EXECUTION_STARTED' ? 'Apex Execution' : ev.label || ev.name || ev.eventType,
        detail: ev.detail || ev.label || '',
        startNs: ev.timestampNs,
        endNs: ev.timestampNs,
        offsetNs: ev.offsetNs,
        totalDurationNs: 0,
        selfDurationNs: 0,
        totalDurationMs: 0,
        selfDurationMs: 0,
        percentOfTotal: 0,
        selfPercentOfTotal: 0,
        isBottleneck: false,
        inferredClose: false,
        rowCount: ev.rows,
        explainPlan: '',
        dmlOp: ev.dmlOp || '',
        sobjectType: ev.sobjectType || '',
        endpoint: ev.endpoint || '',
        httpMethod: ev.httpMethod || '',
        status: '',
        statusCode: '',
        soqlCount: ev.eventType === 'SOQL_EXECUTE_BEGIN' || ev.eventType === 'SOSL_EXECUTE_BEGIN' ? 1 : 0,
        dmlCount: ev.eventType === 'DML_BEGIN' ? 1 : 0,
        calloutCount: ev.eventType === 'CALLOUT_REQUEST' ? 1 : 0,
        errorCount: 0,
        debugCount: 0,
        totalRows: ev.rows || 0,
        children: []
    };
}

function findMatchingStackIndex(stack, ev) {
    if (ev.name && (ev.pairKey === 'METHOD' || ev.pairKey === 'CODE_UNIT' || ev.pairKey === 'CONSTRUCTOR')) {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].pairKey === ev.pairKey && stack[i].name === ev.name) {
                return i;
            }
        }
    }
    for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].pairKey === ev.pairKey) {
            return i;
        }
    }
    return -1;
}

function computeSpanMetrics(node, logDurationNs, selfByCategory) {
    let childrenDur = 0;
    for (const child of node.children) {
        computeSpanMetrics(child, logDurationNs, selfByCategory);
        childrenDur += child.totalDurationNs;
        node.soqlCount += child.soqlCount;
        node.dmlCount += child.dmlCount;
        node.calloutCount += child.calloutCount;
        node.errorCount += child.errorCount;
        node.debugCount += child.debugCount;
        node.totalRows += child.totalRows;
    }

    node.totalDurationNs = Math.max(0, node.endNs - node.startNs);
    const boundedChildren = Math.min(node.totalDurationNs, childrenDur);
    node.selfDurationNs = Math.max(0, node.totalDurationNs - boundedChildren);
    node.totalDurationMs = node.totalDurationNs / 1e6;
    node.selfDurationMs = node.selfDurationNs / 1e6;

    const denom = Math.max(1, logDurationNs);
    node.percentOfTotal = Math.round((node.totalDurationNs / denom) * 1000) / 10;
    node.selfPercentOfTotal = Math.round((node.selfDurationNs / denom) * 1000) / 10;
    node.isBottleneck =
        logDurationNs > 0 &&
        node.depth > 0 &&
        (node.selfPercentOfTotal >= 10 || (node.children.length === 0 && node.percentOfTotal >= 15));

    const entry = selfByCategory.get(node.category) || { durationNs: 0, count: 0 };
    entry.durationNs += node.selfDurationNs;
    entry.count += 1;
    selfByCategory.set(node.category, entry);
}

export function analyzeLog(parsedLog) {
    const events = (parsedLog && parsedLog.events) || [];
    const metadata = (parsedLog && parsedLog.metadata) || {
        startNs: 0,
        endNs: 0,
        totalDurationMs: 0
    };
    const limitBlocks = (parsedLog && parsedLog.limitBlocks) || [];

    const roots = [];
    const allSpans = [];
    const spanById = new Map();
    const stack = [];
    const timelineMarkers = [];

    const soqlExecutions = [];
    const dmlOperations = [];
    const callouts = [];
    const errors = [];

    const spanBySoqlRef = new Map();
    const spanByDmlRef = new Map();
    const spanByCalloutRef = new Map();

    let spanSeq = 0;
    let lastSoqlEntry = null;
    let lastSoqlSpan = null;
    let maxDepth = 0;
    let debugCount = 0;
    let flowElementCount = 0;
    let peakHeapBytes = 0;
    let runningHeapBytes = 0;

    for (const ev of events) {
        if (ev.eventType === 'HEAP_ALLOCATE') {
            runningHeapBytes += ev.bytes || 0;
            peakHeapBytes = Math.max(peakHeapBytes, runningHeapBytes);
        }

        if (ev.eventType === 'FLOW_ELEMENT_BEGIN' || ev.eventType === 'FLOW_BULK_ELEMENT_BEGIN') {
            flowElementCount += 1;
        }

        if (ev.role === 'start') {
            const depth = stack.length;
            maxDepth = Math.max(maxDepth, depth);
            spanSeq += 1;
            const node = createSpanNode(ev, depth, spanSeq);
            if (stack.length > 0) {
                stack[stack.length - 1].children.push(node);
            } else {
                roots.push(node);
            }
            stack.push(node);
            allSpans.push(node);
            spanById.set(node.id, node);

            if (ev.eventType === 'SOQL_EXECUTE_BEGIN' || ev.eventType === 'SOSL_EXECUTE_BEGIN') {
                const soqlEntry = {
                    id: `soql_${soqlExecutions.length + 1}`,
                    eventIndex: ev.index,
                    lineNumber: ev.lineNumber,
                    sourceLine: ev.sourceLine,
                    query: ev.query || ev.name || '',
                    normalizedQuery: normalizeSoql(ev.query || ev.name || ''),
                    aggregations: ev.aggregations || 0,
                    rows: null,
                    durationNs: 0,
                    durationMs: 0,
                    explainPlan: '',
                    offsetMs: ev.offsetNs / 1e6,
                    spanId: node.id
                };
                soqlExecutions.push(soqlEntry);
                spanBySoqlRef.set(node.id, soqlEntry);
                lastSoqlEntry = soqlEntry;
                lastSoqlSpan = node;
            } else if (ev.eventType === 'DML_BEGIN') {
                const dmlEntry = {
                    id: `dml_${dmlOperations.length + 1}`,
                    eventIndex: ev.index,
                    lineNumber: ev.lineNumber,
                    sourceLine: ev.sourceLine,
                    dmlOp: ev.dmlOp || 'DML',
                    sobjectType: ev.sobjectType || '',
                    rows: ev.rows !== null && ev.rows !== undefined ? ev.rows : 0,
                    durationNs: 0,
                    durationMs: 0,
                    offsetMs: ev.offsetNs / 1e6,
                    spanId: node.id
                };
                dmlOperations.push(dmlEntry);
                spanByDmlRef.set(node.id, dmlEntry);
            } else if (ev.eventType === 'CALLOUT_REQUEST') {
                const calloutEntry = {
                    id: `callout_${callouts.length + 1}`,
                    eventIndex: ev.index,
                    lineNumber: ev.lineNumber,
                    sourceLine: ev.sourceLine,
                    httpMethod: ev.httpMethod || 'HTTP',
                    endpoint: ev.endpoint || ev.name || '',
                    status: '',
                    statusCode: '',
                    isError: false,
                    durationNs: 0,
                    durationMs: 0,
                    offsetMs: ev.offsetNs / 1e6,
                    spanId: node.id
                };
                callouts.push(calloutEntry);
                spanByCalloutRef.set(node.id, calloutEntry);
            }
            continue;
        }

        if (ev.role === 'end') {
            const matchIdx = findMatchingStackIndex(stack, ev);
            if (matchIdx >= 0) {
                while (stack.length - 1 >= matchIdx) {
                    const frame = stack.pop();
                    const isExact = stack.length === matchIdx;
                    frame.endNs = Math.max(frame.startNs, ev.timestampNs);
                    frame.endEventIndex = ev.index;
                    frame.endLineNumber = ev.lineNumber;
                    frame.inferredClose = !isExact;

                    const durNs = frame.endNs - frame.startNs;
                    if (isExact && (ev.pairKey === 'SOQL' || ev.pairKey === 'SOSL')) {
                        if (ev.rows !== null && ev.rows !== undefined) {
                            frame.rowCount = ev.rows;
                            frame.totalRows += ev.rows;
                        }
                        const soqlEntry = spanBySoqlRef.get(frame.id);
                        if (soqlEntry) {
                            soqlEntry.rows = ev.rows;
                            soqlEntry.durationNs = durNs;
                            soqlEntry.durationMs = durNs / 1e6;
                        }
                    } else if (isExact && ev.pairKey === 'DML') {
                        const dmlEntry = spanByDmlRef.get(frame.id);
                        if (dmlEntry) {
                            dmlEntry.durationNs = durNs;
                            dmlEntry.durationMs = durNs / 1e6;
                        }
                    } else if (isExact && ev.pairKey === 'CALLOUT') {
                        frame.status = ev.status || '';
                        frame.statusCode = ev.statusCode || '';
                        const calloutEntry = spanByCalloutRef.get(frame.id);
                        if (calloutEntry) {
                            calloutEntry.status = ev.status || '';
                            calloutEntry.statusCode = ev.statusCode || '';
                            const codeNum = Number(ev.statusCode);
                            calloutEntry.isError = !Number.isNaN(codeNum) && codeNum >= 400;
                            calloutEntry.durationNs = durNs;
                            calloutEntry.durationMs = durNs / 1e6;
                        }
                    }
                }
            }
            continue;
        }

        // Point events
        if (ev.eventType === 'SOQL_EXECUTE_EXPLAIN' && lastSoqlEntry) {
            lastSoqlEntry.explainPlan = ev.explainPlan || ev.detail || '';
            if (lastSoqlSpan) {
                lastSoqlSpan.explainPlan = lastSoqlEntry.explainPlan;
            }
        } else if (ev.eventType === 'USER_DEBUG') {
            debugCount += 1;
            if (stack.length > 0) {
                stack[stack.length - 1].debugCount += 1;
            }
            timelineMarkers.push({
                id: `marker_${timelineMarkers.length + 1}`,
                kind: 'debug',
                eventIndex: ev.index,
                lineNumber: ev.lineNumber,
                timestampNs: ev.timestampNs,
                offsetNs: ev.offsetNs,
                label: ev.message || ev.label,
                detail: `[${ev.debugLevel || 'DEBUG'}] ${ev.message || ''}`
            });
        } else if (ev.category === 'error') {
            if (stack.length > 0) {
                stack[stack.length - 1].errorCount += 1;
            }
            errors.push({
                id: `err_${errors.length + 1}`,
                eventIndex: ev.index,
                lineNumber: ev.lineNumber,
                sourceLine: ev.sourceLine,
                eventType: ev.eventType,
                exceptionType: ev.exceptionType || ev.eventType,
                message: ev.message || ev.detail || ev.eventType,
                offsetMs: ev.offsetNs / 1e6
            });
            timelineMarkers.push({
                id: `marker_${timelineMarkers.length + 1}`,
                kind: 'error',
                eventIndex: ev.index,
                lineNumber: ev.lineNumber,
                timestampNs: ev.timestampNs,
                offsetNs: ev.offsetNs,
                label: ev.message || ev.eventType,
                detail: `${ev.eventType}: ${ev.message || ''}`
            });
        }
    }

    // Auto-close any open frames at EOF
    const finalEndNs = metadata.endNs || (events.length ? events[events.length - 1].timestampNs : 0);
    while (stack.length > 0) {
        const frame = stack.pop();
        frame.endNs = Math.max(frame.startNs, finalEndNs);
        frame.inferredClose = true;
        const durNs = frame.endNs - frame.startNs;
        if (spanBySoqlRef.has(frame.id)) {
            const s = spanBySoqlRef.get(frame.id);
            s.durationNs = durNs;
            s.durationMs = durNs / 1e6;
        } else if (spanByDmlRef.has(frame.id)) {
            const d = spanByDmlRef.get(frame.id);
            d.durationNs = durNs;
            d.durationMs = durNs / 1e6;
        } else if (spanByCalloutRef.has(frame.id)) {
            const c = spanByCalloutRef.get(frame.id);
            c.durationNs = durNs;
            c.durationMs = durNs / 1e6;
        }
    }

    const logDurationNs = Math.max(0, (metadata.endNs || 0) - (metadata.startNs || 0));
    const selfByCategory = new Map();
    for (const root of roots) {
        computeSpanMetrics(root, logDurationNs, selfByCategory);
    }

    // Limits by namespace (keep peak usage per metric within each namespace)
    const limitsMap = new Map();
    for (const block of limitBlocks) {
        const ns = block.namespace || '(default)';
        if (!limitsMap.has(ns)) {
            limitsMap.set(ns, new Map());
        }
        const metricMap = limitsMap.get(ns);
        for (const m of block.metrics) {
            const existing = metricMap.get(m.name);
            if (!existing || m.used >= existing.used) {
                metricMap.set(m.name, { ...m });
            }
            if (m.name.toLowerCase().includes('heap size')) {
                peakHeapBytes = Math.max(peakHeapBytes, m.used);
            }
        }
    }
    const limitsByNamespace = {};
    const limitNamespaces = Array.from(limitsMap.keys()).sort((a, b) => {
        if (a === '(default)') return -1;
        if (b === '(default)') return 1;
        return a.localeCompare(b);
    });
    for (const ns of limitNamespaces) {
        limitsByNamespace[ns] = Array.from(limitsMap.get(ns).values());
    }

    // Group duplicate SOQL
    const soqlGroupMap = new Map();
    let soqlTotalRows = 0;
    for (const s of soqlExecutions) {
        if (s.rows !== null && s.rows !== undefined) {
            soqlTotalRows += s.rows;
        }
        const key = s.normalizedQuery || '(Empty Query)';
        if (!soqlGroupMap.has(key)) {
            soqlGroupMap.set(key, {
                key,
                query: s.query || key,
                count: 0,
                isDuplicate: false,
                totalRows: 0,
                totalDurationMs: 0,
                avgDurationMs: 0,
                firstLineNumber: s.lineNumber,
                firstEventIndex: s.eventIndex,
                explainPlan: s.explainPlan || ''
            });
        }
        const grp = soqlGroupMap.get(key);
        grp.count += 1;
        grp.isDuplicate = grp.count > 1;
        grp.totalRows += s.rows || 0;
        grp.totalDurationMs += s.durationMs || 0;
        grp.avgDurationMs = grp.totalDurationMs / grp.count;
        if (!grp.explainPlan && s.explainPlan) {
            grp.explainPlan = s.explainPlan;
        }
    }
    const soqlGrouped = Array.from(soqlGroupMap.values()).sort((a, b) => b.totalDurationMs - a.totalDurationMs);
    const soqlDuplicateCount = soqlGrouped.reduce((acc, g) => acc + (g.count > 1 ? g.count - 1 : 0), 0);

    // DML total rows
    const dmlTotalRows = dmlOperations.reduce((acc, d) => acc + (d.rows || 0), 0);

    // Method hotspots
    const hotspotMap = new Map();
    for (const span of allSpans) {
        if (
            span.eventType === 'METHOD_ENTRY' ||
            span.eventType === 'CONSTRUCTOR_ENTRY' ||
            span.eventType === 'CODE_UNIT_STARTED' ||
            span.eventType === 'FLOW_START_INTERVIEW_BEGIN' ||
            span.eventType === 'FLOW_ELEMENT_BEGIN'
        ) {
            const key = span.name;
            if (!hotspotMap.has(key)) {
                hotspotMap.set(key, {
                    key,
                    name: span.name,
                    category: span.category,
                    categoryLabel: span.categoryLabel,
                    categoryBadgeClass: span.categoryBadgeClass,
                    count: 0,
                    totalDurationMs: 0,
                    selfDurationMs: 0,
                    avgDurationMs: 0,
                    maxDurationMs: 0,
                    percentOfTotal: 0,
                    firstLineNumber: span.lineNumber,
                    firstEventIndex: span.eventIndex
                });
            }
            const h = hotspotMap.get(key);
            h.count += 1;
            h.totalDurationMs += span.totalDurationMs;
            h.selfDurationMs += span.selfDurationMs;
            h.maxDurationMs = Math.max(h.maxDurationMs, span.totalDurationMs);
            h.avgDurationMs = h.totalDurationMs / h.count;
            h.percentOfTotal =
                logDurationNs > 0 ? Math.round(((h.selfDurationMs * 1e6) / logDurationNs) * 1000) / 10 : 0;
        }
    }
    const methodHotspots = Array.from(hotspotMap.values()).sort((a, b) => b.selfDurationMs - a.selfDurationMs);

    // Category breakdown
    let totalSelfNs = 0;
    for (const val of selfByCategory.values()) {
        totalSelfNs += val.durationNs;
    }
    const catDenom = Math.max(1, totalSelfNs);
    const categoryTotals = Array.from(selfByCategory.entries())
        .map(([catKey, val]) => {
            const meta = getCategoryMeta(catKey);
            const pct = Math.round((val.durationNs / catDenom) * 1000) / 10;
            return {
                category: catKey,
                label: meta.label,
                color: meta.color,
                barClass: meta.barClass,
                badgeClass: meta.badgeClass,
                durationMs: val.durationNs / 1e6,
                durationLabel: formatDurationMs(val.durationNs),
                percent: pct,
                count: val.count
            };
        })
        .sort((a, b) => b.durationMs - a.durationMs);

    return {
        summary: {
            totalDurationMs: metadata.totalDurationMs || logDurationNs / 1e6,
            totalDurationLabel: formatDurationMs(logDurationNs),
            soqlCount: soqlExecutions.length,
            soqlDuplicateCount,
            soqlTotalRows,
            dmlCount: dmlOperations.length,
            dmlTotalRows,
            calloutCount: callouts.length,
            debugCount,
            errorCount: errors.length,
            flowElementCount,
            maxDepth,
            categoryTotals
        },
        roots,
        allSpans,
        spanById,
        timelineMarkers,
        limitsByNamespace,
        limitNamespaces,
        observedCounts: {
            soqlCount: soqlExecutions.length,
            soqlRows: soqlTotalRows,
            dmlCount: dmlOperations.length,
            dmlRows: dmlTotalRows,
            calloutCount: callouts.length,
            peakHeapBytes
        },
        soqlExecutions,
        soqlGrouped,
        dmlOperations,
        callouts,
        methodHotspots,
        errors
    };
}

export function buildFlamegraphTracks(allSpans, timelineMarkers, options = {}) {
    const windowStartNs = Number(options.windowStartNs || 0);
    const windowEndNs = Number(options.windowEndNs || windowStartNs + 1);
    const windowDurNs = Math.max(1, windowEndNs - windowStartNs);
    const enabledCategories = options.enabledCategories || new Set(Object.keys(EVENT_CATEGORIES));
    const minDurationNs = Number(options.minDurationMs || 0) * 1e6;
    const searchQuery = (options.searchQuery || '').trim().toLowerCase();
    const selectedSpanId = options.selectedSpanId || '';

    const trackMap = new Map();
    let hiddenMicroSpans = 0;
    let visibleSpanCount = 0;

    for (const span of allSpans || []) {
        if (!enabledCategories.has(span.category)) continue;
        if (span.totalDurationNs < minDurationNs) continue;
        if (span.endNs < windowStartNs || span.startNs > windowEndNs) continue;

        const clampedStart = Math.max(windowStartNs, span.startNs);
        const clampedEnd = Math.min(windowEndNs, Math.max(span.endNs, span.startNs));
        const leftPct = ((clampedStart - windowStartNs) / windowDurNs) * 100;
        const widthPct = ((clampedEnd - clampedStart) / windowDurNs) * 100;

        if (widthPct < 0.15 && span.totalDurationNs < windowDurNs * 0.0015 && span.id !== selectedSpanId) {
            hiddenMicroSpans += 1;
            continue;
        }

        const displayWidthPct = Math.min(100 - leftPct, Math.max(widthPct, 0.35));
        const showLabel = displayWidthPct >= 4;
        const isSelected = span.id === selectedSpanId;
        const matchesSearch =
            !searchQuery ||
            span.label.toLowerCase().includes(searchQuery) ||
            span.detail.toLowerCase().includes(searchQuery);
        const isHighlighted = Boolean(searchQuery && matchesSearch);
        const isDimmed = Boolean(searchQuery && !matchesSearch);

        const cat = getCategoryMeta(span.category);
        const classes = ['flame-span', cat.barClass];
        if (isSelected) classes.push('selected');
        if (isHighlighted) classes.push('highlighted');
        if (isDimmed) classes.push('dimmed');
        if (span.errorCount > 0) classes.push('has-error');

        if (!trackMap.has(span.depth)) {
            trackMap.set(span.depth, []);
        }
        visibleSpanCount += 1;
        trackMap.get(span.depth).push({
            id: span.id,
            depth: span.depth,
            label: span.label,
            category: span.category,
            categoryLabel: span.categoryLabel,
            durationLabel: formatDurationMs(span.totalDurationNs),
            selfLabel: formatDurationMs(span.selfDurationNs),
            showLabel,
            isSelected,
            isHighlighted,
            isDimmed,
            barStyle: `left: ${leftPct.toFixed(3)}%; width: ${displayWidthPct.toFixed(3)}%;`,
            barClass: classes.join(' '),
            title: `${span.label} (${formatDurationMs(span.totalDurationNs)} total, ${formatDurationMs(span.selfDurationNs)} self)`,
            lineNumber: span.lineNumber,
            eventIndex: span.eventIndex
        });
    }

    const tracks = Array.from(trackMap.keys())
        .sort((a, b) => a - b)
        .map((depth) => ({
            depth,
            depthLabel: `D${depth}`,
            spans: trackMap.get(depth)
        }));

    const markerPins = [];
    for (const marker of timelineMarkers || []) {
        if (marker.timestampNs < windowStartNs || marker.timestampNs > windowEndNs) continue;
        const leftPct = ((marker.timestampNs - windowStartNs) / windowDurNs) * 100;
        markerPins.push({
            id: marker.id,
            kind: marker.kind,
            pinClass: `timeline-pin ${marker.kind === 'error' ? 'pin-error' : 'pin-debug'}`,
            pinStyle: `left: ${Math.min(99.5, Math.max(0, leftPct)).toFixed(3)}%;`,
            title: `Line ${marker.lineNumber}: ${marker.detail}`,
            lineNumber: marker.lineNumber,
            eventIndex: marker.eventIndex
        });
    }

    const baseOffsetNs = allSpans && allSpans.length > 0 ? allSpans[0].startNs - allSpans[0].offsetNs : windowStartNs;
    const axisTicks = [0, 25, 50, 75, 100].map((pct) => {
        const tickNs = windowStartNs + (windowDurNs * pct) / 100;
        const relNs = Math.max(0, tickNs - baseOffsetNs);
        return {
            key: `tick_${pct}`,
            leftStyle: `left: ${pct}%;`,
            label: formatDurationMs(relNs)
        };
    });

    return {
        tracks,
        axisTicks,
        markerPins,
        hiddenMicroSpans,
        visibleSpanCount,
        totalSpanCount: (allSpans || []).length,
        windowDurationMs: windowDurNs / 1e6,
        windowDurationLabel: formatDurationMs(windowDurNs)
    };
}

function nodeMatchesTreeFilter(node, searchLower, categoryFilter) {
    if (categoryFilter && categoryFilter !== 'ALL') {
        if (categoryFilter === 'SLOW' && !node.isBottleneck) return false;
        if (categoryFilter === 'SOQL' && node.category !== 'soql' && node.soqlCount === 0) return false;
        if (categoryFilter === 'DML' && node.category !== 'dml' && node.dmlCount === 0) return false;
        if (categoryFilter === 'ERRORS' && node.category !== 'error' && node.errorCount === 0) return false;
        if (categoryFilter === 'FLOW' && node.category !== 'flow') return false;
    }
    if (searchLower) {
        const match =
            node.label.toLowerCase().includes(searchLower) ||
            node.detail.toLowerCase().includes(searchLower) ||
            (node.explainPlan && node.explainPlan.toLowerCase().includes(searchLower));
        if (!match) return false;
    }
    return true;
}

export function flattenCallTree(roots, options = {}) {
    const expandedIds = options.expandedIds || new Set();
    const searchLower = (options.searchQuery || '').trim().toLowerCase();
    const categoryFilter = options.categoryFilter || 'ALL';
    const maxRows = options.maxRows || 500;
    const selectedNodeId = options.selectedNodeId || '';
    const isFiltering = Boolean(searchLower || (categoryFilter && categoryFilter !== 'ALL'));

    const visibleIds = new Set();
    const autoExpandIds = new Set();

    if (isFiltering) {
        const markMatching = (node) => {
            const selfMatches = nodeMatchesTreeFilter(node, searchLower, categoryFilter);
            let childMatches = false;
            for (const c of node.children) {
                if (markMatching(c)) {
                    childMatches = true;
                }
            }
            if (selfMatches || childMatches) {
                visibleIds.add(node.id);
                if (childMatches) {
                    autoExpandIds.add(node.id);
                }
                return true;
            }
            return false;
        };
        for (const r of roots || []) {
            markMatching(r);
        }
    }

    const rows = [];
    let totalMatchingCount = 0;

    const walk = (node) => {
        if (isFiltering && !visibleIds.has(node.id)) return;
        totalMatchingCount += 1;
        if (rows.length >= maxRows) return;

        const hasChildren = node.children.length > 0;
        const isExpanded = isFiltering
            ? autoExpandIds.has(node.id) || expandedIds.has(node.id)
            : expandedIds.has(node.id);
        const totalWidth = Math.min(100, Math.max(node.totalDurationNs > 0 ? 2 : 0, node.percentOfTotal));
        const selfWidth = Math.min(100, Math.max(node.selfDurationNs > 0 ? 2 : 0, node.selfPercentOfTotal));

        const dbParts = [];
        if (node.soqlCount > 0) dbParts.push(`${node.soqlCount} SOQL`);
        if (node.dmlCount > 0) dbParts.push(`${node.dmlCount} DML`);
        if (node.calloutCount > 0) dbParts.push(`${node.calloutCount} HTTP`);
        if (node.totalRows > 0) dbParts.push(`${node.totalRows} rows`);

        const rowClasses = ['tree-row'];
        if (node.id === selectedNodeId) rowClasses.push('selected');
        if (node.isBottleneck) rowClasses.push('hotspot-row');
        if (node.errorCount > 0) rowClasses.push('error-row');

        rows.push({
            id: node.id,
            depth: node.depth,
            indentStyle: `padding-left: ${node.depth * 18 + 8}px;`,
            hasChildren,
            isExpanded,
            chevron: hasChildren ? (isExpanded ? '▾' : '▸') : '•',
            label: node.label,
            eventType: node.eventType,
            category: node.category,
            categoryLabel: node.categoryLabel,
            categoryBadgeClass: node.categoryBadgeClass,
            totalMsLabel: formatDurationMs(node.totalDurationNs),
            selfMsLabel: formatDurationMs(node.selfDurationNs),
            totalPctLabel: `${node.percentOfTotal.toFixed(1)}%`,
            totalBarStyle: `width: ${totalWidth.toFixed(1)}%;`,
            selfBarStyle: `width: ${selfWidth.toFixed(1)}%;`,
            isBottleneck: node.isBottleneck,
            hasError: node.errorCount > 0,
            errorCount: node.errorCount,
            dbSummary: dbParts.join(' • '),
            lineNumber: node.lineNumber,
            eventIndex: node.eventIndex,
            detail: node.detail,
            explainPlan: node.explainPlan,
            rowClass: rowClasses.join(' ')
        });

        if (hasChildren && isExpanded) {
            for (const c of node.children) {
                walk(c);
            }
        }
    };

    for (const r of roots || []) {
        walk(r);
    }

    return {
        rows,
        totalMatchingCount,
        truncated: totalMatchingCount > rows.length
    };
}

export function findSlowestPathIds(roots) {
    const expanded = new Set();
    if (!roots || roots.length === 0) return expanded;

    let current = roots.reduce(
        (best, item) => (!best || item.totalDurationNs > best.totalDurationNs ? item : best),
        null
    );

    while (current && current.children && current.children.length > 0) {
        expanded.add(current.id);
        current = current.children.reduce(
            (best, child) => (!best || child.totalDurationNs > best.totalDurationNs ? child : best),
            null
        );
    }
    if (current) {
        expanded.add(current.id);
    }
    return expanded;
}
