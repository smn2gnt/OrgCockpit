import { readSoqlProjection, splitTopLevelSelectFields } from './soqlSyntax';

export function buildQueryGrid(
    records,
    { query, resultObjectName = 'Account', isFind, queryColumns = [], queryRows = [] }
) {
    const parsedList = records.map((rec) => {
        const flat = isFind && rec.attributes?.type ? { _Object: rec.attributes.type } : {};
        const subqueries = {};
        const sobjectType = rec.attributes?.type || resultObjectName;
        flattenRecordWithSubqueries(rec, '', flat, subqueries);
        return {
            flat,
            subqueries,
            recordId: rec.Id || flat.Id || '',
            sobjectType
        };
    });

    const colSet = new Set(queryColumns);
    parsedList.forEach((item) => {
        Object.keys(item.flat).forEach((k) => colSet.add(k));
    });

    // If query returned 0 rows, still populate headers from SELECT clause
    if (!colSet.size && query) {
        const projection = readSoqlProjection(query);
        if (projection) {
            splitTopLevelSelectFields(query.slice(projection.start, projection.end)).forEach((c) => colSet.add(c));
        }
    }

    const firstIndex = (queryRows[queryRows.length - 1]?._rawIndex ?? -1) + 1;
    const newRows = parsedList.map((item, offset) => {
        const idx = firstIndex + offset;
        return {
            _rowKey: 'row_' + (idx + 1),
            _rawIndex: idx,
            _rowNum: idx + 1,
            _recordId: item.recordId,
            _sobjectType: item.sobjectType,
            _rawFlat: item.flat,
            _subqueries: item.subqueries
        };
    });
    return { queryColumns: Array.from(colSet), queryRows: [...queryRows, ...newRows] };
}

export function flattenRecordWithSubqueries(obj, prefix = '', out = {}, subqueries = {}) {
    if (!obj || typeof obj !== 'object') return;
    Object.keys(obj).forEach((key) => {
        if (key === 'attributes') return;
        const val = obj[key];
        const path = prefix ? `${prefix}.${key}` : key;
        if (val !== null && typeof val === 'object') {
            if (Array.isArray(val.records)) {
                out[path] = `[${val.records.length} child record(s)]`;
                subqueries[path] = val.records;
            } else {
                flattenRecordWithSubqueries(val, path, out, subqueries);
            }
        } else {
            out[path] = val;
        }
    });
}

export function filterQueryRows(queryRows, queryRowFilter, columnFilters, querySortColumn, querySortAsc) {
    const globalQ = (queryRowFilter || '').trim().toLowerCase();
    const activeColFilters = Object.entries(columnFilters || {})
        .filter(([, v]) => v && v.trim() !== '')
        .map(([colName, v]) => [colName, v.trim().toLowerCase()]);

    let list;
    if (!globalQ && activeColFilters.length === 0) {
        list = queryRows;
    } else {
        list = queryRows.filter((row) => {
            const rawFlat = row._rawFlat;
            for (let i = 0; i < activeColFilters.length; i++) {
                const [colName, filterLower] = activeColFilters[i];
                const cellVal = String(rawFlat[colName] ?? '').toLowerCase();
                if (!cellVal.includes(filterLower)) return false;
            }
            if (!globalQ) return true;
            for (const key in rawFlat) {
                if (Object.prototype.hasOwnProperty.call(rawFlat, key)) {
                    const v = rawFlat[key];
                    if (v !== null && v !== undefined && String(v).toLowerCase().includes(globalQ)) {
                        return true;
                    }
                }
            }
            return false;
        });
    }

    if (querySortColumn) {
        const sc = querySortColumn;
        const dir = querySortAsc ? 1 : -1;
        list = [...list].sort((a, b) => {
            const va = a._rawFlat[sc];
            const vb = b._rawFlat[sc];
            if (va === vb) return 0;
            if (va === null || va === undefined || va === '') return 1;
            if (vb === null || vb === undefined || vb === '') return -1;
            const na = Number(va);
            const nb = Number(vb);
            if (!Number.isNaN(na) && !Number.isNaN(nb)) {
                return (na - nb) * dir;
            }
            return String(va).localeCompare(String(vb)) * dir;
        });
    }
    return list;
}
