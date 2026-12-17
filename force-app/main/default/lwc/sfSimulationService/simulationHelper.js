import { buildCsvString } from 'c/orgCockpitService';

const CHANGE_SOURCE_META = {
    USER_INPUT: { label: 'User Input', badgeClass: 'sim-src-badge sim-src-input' },
    AUTOMATION_OVERRIDE: { label: 'Overwritten by Automation', badgeClass: 'sim-src-badge sim-src-override' },
    FORMULA_ROLLUP: { label: 'Formula / Roll-Up', badgeClass: 'sim-src-badge sim-src-formula' },
    TRIGGER_FLOW: { label: 'Trigger / Flow', badgeClass: 'sim-src-badge sim-src-automation' },
    DEFAULT_VALUE: { label: 'Default / System', badgeClass: 'sim-src-badge sim-src-default' }
};

export function parseSimulationResponse(rawJsonOrObj) {
    if (!rawJsonOrObj) {
        throw new Error('Empty simulation response from Apex controller.');
    }
    if (typeof rawJsonOrObj === 'string') {
        try {
            return JSON.parse(rawJsonOrObj);
        } catch (err) {
            throw new Error('Failed to parse simulation response JSON: ' + (err.message || String(err)));
        }
    }
    if (typeof rawJsonOrObj === 'object') {
        return rawJsonOrObj;
    }
    throw new Error('Unexpected simulation response format.');
}

export function formatChangeSource(source) {
    return CHANGE_SOURCE_META[source] || { label: source || 'Changed', badgeClass: 'sim-src-badge' };
}

function getGaugeStatusClass(pct) {
    const num = Number(pct || 0);
    if (num >= 85) return 'danger';
    if (num >= 60) return 'warn';
    return 'good';
}

export function buildLimitGauges(limits = {}) {
    const safe = limits && typeof limits === 'object' ? limits : {};
    const specs = [
        { key: 'queries', label: 'SOQL Queries', unit: '' },
        { key: 'queryRows', label: 'Query Rows', unit: '' },
        { key: 'dmlStatements', label: 'DML Statements', unit: '' },
        { key: 'dmlRows', label: 'DML Rows', unit: '' },
        { key: 'cpuTimeMs', label: 'CPU Time', unit: ' ms' },
        { key: 'heapSizeBytes', label: 'Heap Size', unit: ' KB', divisor: 1024 }
    ];

    const gauges = specs.map((spec) => {
        const raw = safe[spec.key] || { used: 0, max: 1, pct: 0 };
        const divisor = spec.divisor || 1;
        const usedDisplay =
            divisor > 1 ? Math.round((Number(raw.used || 0) / divisor) * 10) / 10 : Number(raw.used || 0);
        const maxDisplay = divisor > 1 ? Math.round((Number(raw.max || 0) / divisor) * 10) / 10 : Number(raw.max || 0);
        const pct = Math.min(100, Math.max(0, Number(raw.pct || 0)));
        const statusClass = getGaugeStatusClass(pct);
        return {
            key: spec.key,
            label: spec.label,
            used: Number(raw.used || 0),
            max: Number(raw.max || 0),
            usedLabel: `${usedDisplay}${spec.unit} / ${maxDisplay}${spec.unit}`,
            pct,
            pctLabel: `${pct}%`,
            statusClass,
            barStyle: `width: ${pct}%`,
            fillClass: `sim-gauge-fill ${statusClass}`
        };
    });

    const extraSpecs = [
        { key: 'publishImmediateDml', label: 'Publish-Immediately Events', critical: true },
        { key: 'callouts', label: 'Callouts', critical: true },
        { key: 'futureCalls', label: '@future Calls', critical: false },
        { key: 'queueableJobs', label: 'Queueable Jobs', critical: false },
        { key: 'emailInvocations', label: 'Email Invocations', critical: false }
    ];

    const extraTelemetry = [];
    extraSpecs.forEach((es) => {
        const entry = safe[es.key];
        const used = Number(entry?.used || 0);
        if (used > 0) {
            extraTelemetry.push({
                key: es.key,
                label: `${es.label}: ${used}`,
                badgeClass: es.critical ? 'type-badge error' : 'type-badge warn'
            });
        }
    });

    return { gauges, extraTelemetry };
}

export function enrichSimulationDiffsWithLogAttribution(simulationResult, logAnalysis) {
    if (!simulationResult || typeof simulationResult !== 'object') return simulationResult;
    const fieldAttrMap =
        logAnalysis && logAnalysis.fieldAttributions instanceof Map
            ? logAnalysis.fieldAttributions
            : logAnalysis && logAnalysis.fieldAttributions && typeof logAnalysis.fieldAttributions === 'object'
              ? new Map(Object.entries(logAnalysis.fieldAttributions))
              : new Map();

    const rows = Array.isArray(simulationResult.rows) ? simulationResult.rows : [];
    const enrichedRows = rows.map((row) => {
        const diffs = Array.isArray(row.diffs) ? row.diffs : [];
        const enrichedDiffs = diffs.map((d) => {
            const lower = String(d.apiName || '').toLowerCase();
            const entries = fieldAttrMap.get(lower) || [];
            let attributedTo = '';
            let attributionType = '';

            if (d.changeSource === 'FORMULA_ROLLUP') {
                attributedTo = 'Formula / Roll-Up Summary';
                attributionType = 'formula';
            } else if (entries.length > 0) {
                const last = entries[entries.length - 1];
                attributedTo = `${last.sourceType}: ${last.sourceName}`;
                attributionType = last.sourceType.toLowerCase();
            } else if (d.changeSource === 'USER_INPUT') {
                attributedTo = 'User Input';
                attributionType = 'input';
            } else if (d.changeSource === 'DEFAULT_VALUE') {
                attributedTo = 'Default / System Audit';
                attributionType = 'default';
            } else if (d.changeSource === 'AUTOMATION_OVERRIDE') {
                attributedTo = 'Trigger / Flow (Override)';
                attributionType = 'automation';
            } else if (d.changeSource === 'TRIGGER_FLOW') {
                attributedTo = 'Trigger / Flow / Workflow';
                attributionType = 'automation';
            }

            return {
                ...d,
                attributedTo,
                attributionType,
                attributionCount: entries.length
            };
        });
        return {
            ...row,
            diffs: enrichedDiffs
        };
    });

    return {
        ...simulationResult,
        rows: enrichedRows
    };
}

export function filterDiffRows(diffs, { filterMode = 'changed', customOnly = false, searchTerm = '' } = {}) {
    const list = Array.isArray(diffs) ? diffs : [];
    const q = String(searchTerm || '')
        .trim()
        .toLowerCase();
    return list.filter((d) => {
        if (!d) return false;
        if (filterMode === 'changed' && !d.changed) return false;
        if (filterMode === 'automation') {
            if (!d.changed) return false;
            if (
                d.changeSource !== 'TRIGGER_FLOW' &&
                d.changeSource !== 'FORMULA_ROLLUP' &&
                d.changeSource !== 'AUTOMATION_OVERRIDE'
            ) {
                return false;
            }
        }
        if (customOnly && !d.isCustom) return false;
        if (q) {
            const hay =
                `${d.apiName || ''}\n${d.label || ''}\n${d.beforeValue || ''}\n${d.afterValue || ''}\n${d.attributedTo || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });
}

export function buildSimulationDiffCsv(simulationResult) {
    const sim = simulationResult || {};
    const headers = [
        'Row',
        'Record ID',
        'Status',
        'Action',
        'Field Label',
        'Field API Name',
        'Source',
        'Attributed To',
        'Changed',
        'Before Value',
        'After Value',
        'Errors'
    ];
    const csvRows = [];
    const rows = Array.isArray(sim.rows) ? sim.rows : [];
    rows.forEach((row) => {
        const errText = (row.errors || [])
            .map((e) => (e.statusCode ? `[${e.statusCode}] ` : '') + (e.message || ''))
            .join(' | ');
        const diffs = Array.isArray(row.diffs) ? row.diffs : [];
        if (diffs.length === 0) {
            csvRows.push([
                row.rowNumber,
                row.recordId || '',
                row.success ? 'Succeeded' : 'Failed',
                row.action || '',
                '',
                '',
                '',
                '',
                false,
                '',
                '',
                errText
            ]);
            return;
        }
        diffs.forEach((d) => {
            csvRows.push([
                row.rowNumber,
                row.recordId || '',
                row.success ? 'Succeeded' : 'Failed',
                row.action || '',
                d.label || d.apiName,
                d.apiName,
                formatChangeSource(d.changeSource).label,
                d.attributedTo || '',
                Boolean(d.changed),
                d.beforeValue ?? '',
                d.afterValue ?? '',
                errText
            ]);
        });
    });
    return buildCsvString(headers, csvRows);
}

export function mergeRelatedRecords(baseRecords = [], extraRecords = [], logAnalysis = null, primaryIds = []) {
    const primarySet = new Set(
        (Array.isArray(primaryIds) ? primaryIds : []).map((id) => String(id || '').toLowerCase()).filter(Boolean)
    );
    const cascadingByObj = new Map();
    const dmlList = Array.isArray(logAnalysis?.cascadingDml) ? logAnalysis.cascadingDml : [];
    dmlList.forEach((d) => {
        if (!d || !d.sobjectType) return;
        const key = d.sobjectType.toLowerCase();
        if (!cascadingByObj.has(key)) {
            cascadingByObj.set(key, []);
        }
        if (d.triggeredBy && !cascadingByObj.get(key).includes(d.triggeredBy)) {
            cascadingByObj.get(key).push(d.triggeredBy);
        }
    });

    const out = [];
    const seen = new Map();

    const addRecord = (rec) => {
        if (!rec || !rec.recordId) return;
        if (primarySet.has(String(rec.recordId).toLowerCase())) return;
        const key = `${rec.recordId}:${rec.action || 'Updated'}`;
        const objTriggers = cascadingByObj.get(String(rec.objectApiName || '').toLowerCase()) || [];
        const enrichedSource =
            rec.source && rec.source !== 'Cascading DML'
                ? rec.source
                : objTriggers.length > 0
                  ? objTriggers.join(', ')
                  : rec.source || 'Cascading DML';

        if (seen.has(key)) {
            const idx = seen.get(key);
            const existing = out[idx];
            if ((!existing.changedFields || !existing.changedFields.length) && rec.changedFields?.length) {
                out[idx] = { ...rec, source: enrichedSource };
            }
            return;
        }
        seen.set(key, out.length);
        out.push({
            ...rec,
            source: enrichedSource
        });
    };

    (Array.isArray(baseRecords) ? baseRecords : []).forEach(addRecord);
    (Array.isArray(extraRecords) ? extraRecords : []).forEach(addRecord);
    return out;
}

export function formatRelatedRecordSummary(rec) {
    if (!rec || typeof rec !== 'object') return [];
    const changed = Array.isArray(rec.changedFields) ? rec.changedFields : [];
    if (changed.length > 0) {
        return changed.map((c) => ({
            key: `${c.apiName}_chg`,
            apiName: c.apiName,
            label: c.label || c.apiName,
            text: `${c.apiName}: ${c.beforeValue ?? '(null)'} → ${c.afterValue ?? '(null)'}`,
            isChanged: true
        }));
    }
    const populated = Array.isArray(rec.populatedFields) ? rec.populatedFields : [];
    return populated.map((p) => ({
        key: `${p.apiName}_pop`,
        apiName: p.apiName,
        label: p.label || p.apiName,
        text: `${p.apiName} = ${p.value}`,
        isChanged: false
    }));
}
