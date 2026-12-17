export const EVENT_CATEGORIES = {
    apex: { key: 'apex', label: 'Apex', color: '#2563eb', badgeClass: 'cat-badge cat-apex', barClass: 'cat-apex' },
    soql: { key: 'soql', label: 'SOQL', color: '#059669', badgeClass: 'cat-badge cat-soql', barClass: 'cat-soql' },
    dml: { key: 'dml', label: 'DML', color: '#d97706', badgeClass: 'cat-badge cat-dml', barClass: 'cat-dml' },
    callout: {
        key: 'callout',
        label: 'Callout',
        color: '#7c3aed',
        badgeClass: 'cat-badge cat-callout',
        barClass: 'cat-callout'
    },
    flow: { key: 'flow', label: 'Flow', color: '#0d9488', badgeClass: 'cat-badge cat-flow', barClass: 'cat-flow' },
    automation: {
        key: 'automation',
        label: 'Validation / WF',
        color: '#6366f1',
        badgeClass: 'cat-badge cat-automation',
        barClass: 'cat-automation'
    },
    debug: {
        key: 'debug',
        label: 'USER_DEBUG',
        color: '#0284c7',
        badgeClass: 'cat-badge cat-debug',
        barClass: 'cat-debug'
    },
    error: { key: 'error', label: 'Error', color: '#dc2626', badgeClass: 'cat-badge cat-error', barClass: 'cat-error' },
    system: {
        key: 'system',
        label: 'System / Limits',
        color: '#64748b',
        badgeClass: 'cat-badge cat-system',
        barClass: 'cat-system'
    }
};

const EVENT_LINE_RE = /^(\d{2}:\d{2}:\d{2}\.\d{1,3})\s*\((\d+)\)\|([A-Z0-9_]+)(?:\|(.*))?$/;
const HEADER_LEVELS_RE = /^(\d+\.\d+)\s+([A-Z_]+,[A-Z]+(?:;[A-Z_]+,[A-Z]+)*)\s*$/;
const LIMIT_LINE_RE = /^\s*(.+?):\s*(\d+)\s+out of\s+(\d+)\*?\s*$/i;
const TRUNCATION_RE = /^\*{3,}\s*(Skipped|MAXIMUM DEBUG LOG SIZE)/i;
const BRACKET_LINE_RE = /^\[(\d+)\]$/;
const HEX_ADDR_RE = /^0x[0-9a-f]+$/i;
const SF_ID_TOKEN_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const ENDPOINT_ATTR_RE = /(?:^|[\s[,])Endpoint=([^,\]]+)/i;
const METHOD_ATTR_RE = /(?:^|[\s[,])Method=([^,\]]+)/i;
const STATUS_ATTR_RE = /(?:^|[\s[,])Status=([^,\]]+)/i;
const STATUS_CODE_ATTR_RE = /(?:^|[\s[,])StatusCode=([^,\]]+)/i;

const KEY_VAL_ATTR_REGEXES = {
    Endpoint: ENDPOINT_ATTR_RE,
    Method: METHOD_ATTR_RE,
    Status: STATUS_ATTR_RE,
    StatusCode: STATUS_CODE_ATTR_RE
};

function parseBracketLine(token) {
    if (!token) return null;
    const match = BRACKET_LINE_RE.exec(token.trim());
    return match ? Number(match[1]) : null;
}

function isBracketToken(token) {
    if (!token) return false;
    const trimmed = token.trim();
    return trimmed === '[EXTERNAL]' || BRACKET_LINE_RE.test(trimmed);
}

function parseKeyValAttribute(text, key) {
    const cachedRe = KEY_VAL_ATTR_REGEXES[key];
    if (cachedRe) {
        const m = cachedRe.exec(text || '');
        return m ? m[1].trim() : '';
    }
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[\\[,\\s])${escaped}=([^,\\]]+)`, 'i');
    const m = re.exec(text || '');
    return m ? m[1].trim() : '';
}

function parseDmlMeta(tokens) {
    let dmlOp = '';
    let sobjectType = '';
    let rows = null;
    for (const tok of tokens) {
        const trimmed = tok.trim();
        if (trimmed.startsWith('Op:')) {
            dmlOp = trimmed.slice(3).trim();
        } else if (trimmed.startsWith('Type:')) {
            sobjectType = trimmed.slice(5).trim();
        } else if (trimmed.startsWith('Rows:')) {
            const parsed = Number(trimmed.slice(5).trim());
            if (!Number.isNaN(parsed)) rows = parsed;
        }
    }
    return { dmlOp, sobjectType, rows };
}

function extractExceptionType(text) {
    if (!text) return 'Exception';
    const colonIdx = text.indexOf(':');
    if (colonIdx > 0 && colonIdx < 80) {
        return text.slice(0, colonIdx).trim();
    }
    return 'Exception';
}

function classifyPairRole(eventType) {
    switch (eventType) {
        case 'EXECUTION_STARTED':
            return { role: 'start', pairKey: 'EXECUTION' };
        case 'EXECUTION_FINISHED':
            return { role: 'end', pairKey: 'EXECUTION' };
        case 'CODE_UNIT_STARTED':
            return { role: 'start', pairKey: 'CODE_UNIT' };
        case 'CODE_UNIT_FINISHED':
            return { role: 'end', pairKey: 'CODE_UNIT' };
        case 'METHOD_ENTRY':
            return { role: 'start', pairKey: 'METHOD' };
        case 'METHOD_EXIT':
            return { role: 'end', pairKey: 'METHOD' };
        case 'CONSTRUCTOR_ENTRY':
            return { role: 'start', pairKey: 'CONSTRUCTOR' };
        case 'CONSTRUCTOR_EXIT':
            return { role: 'end', pairKey: 'CONSTRUCTOR' };
        case 'SYSTEM_METHOD_ENTRY':
            return { role: 'start', pairKey: 'SYSTEM_METHOD' };
        case 'SYSTEM_METHOD_EXIT':
            return { role: 'end', pairKey: 'SYSTEM_METHOD' };
        case 'SYSTEM_CONSTRUCTOR_ENTRY':
            return { role: 'start', pairKey: 'SYSTEM_CONSTRUCTOR' };
        case 'SYSTEM_CONSTRUCTOR_EXIT':
            return { role: 'end', pairKey: 'SYSTEM_CONSTRUCTOR' };
        case 'STATIC_CONSTRUCTOR_ENTRY':
            return { role: 'start', pairKey: 'STATIC_CONSTRUCTOR' };
        case 'STATIC_CONSTRUCTOR_EXIT':
            return { role: 'end', pairKey: 'STATIC_CONSTRUCTOR' };
        case 'SOQL_EXECUTE_BEGIN':
            return { role: 'start', pairKey: 'SOQL' };
        case 'SOQL_EXECUTE_END':
            return { role: 'end', pairKey: 'SOQL' };
        case 'SOSL_EXECUTE_BEGIN':
            return { role: 'start', pairKey: 'SOSL' };
        case 'SOSL_EXECUTE_END':
            return { role: 'end', pairKey: 'SOSL' };
        case 'DML_BEGIN':
            return { role: 'start', pairKey: 'DML' };
        case 'DML_END':
            return { role: 'end', pairKey: 'DML' };
        case 'CALLOUT_REQUEST':
            return { role: 'start', pairKey: 'CALLOUT' };
        case 'CALLOUT_RESPONSE':
            return { role: 'end', pairKey: 'CALLOUT' };
        case 'FLOW_CREATE_INTERVIEW_BEGIN':
            return { role: 'start', pairKey: 'FLOW_CREATE' };
        case 'FLOW_CREATE_INTERVIEW_END':
            return { role: 'end', pairKey: 'FLOW_CREATE' };
        case 'FLOW_START_INTERVIEWS_BEGIN':
            return { role: 'start', pairKey: 'FLOW_INTERVIEWS' };
        case 'FLOW_START_INTERVIEWS_END':
            return { role: 'end', pairKey: 'FLOW_INTERVIEWS' };
        case 'FLOW_START_INTERVIEW_BEGIN':
            return { role: 'start', pairKey: 'FLOW_INTERVIEW' };
        case 'FLOW_START_INTERVIEW_END':
            return { role: 'end', pairKey: 'FLOW_INTERVIEW' };
        case 'FLOW_ELEMENT_BEGIN':
            return { role: 'start', pairKey: 'FLOW_ELEMENT' };
        case 'FLOW_ELEMENT_END':
            return { role: 'end', pairKey: 'FLOW_ELEMENT' };
        case 'FLOW_BULK_ELEMENT_BEGIN':
            return { role: 'start', pairKey: 'FLOW_BULK_ELEMENT' };
        case 'FLOW_BULK_ELEMENT_END':
            return { role: 'end', pairKey: 'FLOW_BULK_ELEMENT' };
        case 'WF_RULE_EVAL_BEGIN':
            return { role: 'start', pairKey: 'WF_RULE_EVAL' };
        case 'WF_RULE_EVAL_END':
            return { role: 'end', pairKey: 'WF_RULE_EVAL' };
        case 'WF_CRITERIA_BEGIN':
            return { role: 'start', pairKey: 'WF_CRITERIA' };
        case 'WF_CRITERIA_END':
            return { role: 'end', pairKey: 'WF_CRITERIA' };
        case 'WF_FLOW_ACTION_BEGIN':
            return { role: 'start', pairKey: 'WF_FLOW_ACTION' };
        case 'WF_FLOW_ACTION_END':
            return { role: 'end', pairKey: 'WF_FLOW_ACTION' };
        default:
            return { role: 'point', pairKey: '' };
    }
}

function parseEventPayload(eventType, rawPayload) {
    const payload = rawPayload === undefined || rawPayload === null ? '' : rawPayload;
    const parts = payload ? payload.split('|') : [];
    const { role, pairKey } = classifyPairRole(eventType);

    const parsed = {
        category: 'system',
        role,
        pairKey,
        sourceLine: null,
        name: '',
        label: eventType,
        detail: payload,
        unitId: '',
        varName: '',
        varType: '',
        value: '',
        heapAddress: '',
        isReference: false,
        isStatic: false,
        bytes: 0,
        query: '',
        aggregations: 0,
        rows: null,
        explainPlan: '',
        dmlOp: '',
        sobjectType: '',
        endpoint: '',
        httpMethod: '',
        status: '',
        statusCode: '',
        debugLevel: '',
        message: '',
        exceptionType: '',
        namespace: '',
        elementType: ''
    };

    switch (eventType) {
        case 'EXECUTION_STARTED':
        case 'EXECUTION_FINISHED':
            parsed.category = 'system';
            parsed.name = 'Apex Execution';
            parsed.label = eventType === 'EXECUTION_STARTED' ? 'Execution Started' : 'Execution Finished';
            break;

        case 'CODE_UNIT_STARTED': {
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            if (parts.length - idx >= 2 && SF_ID_TOKEN_RE.test((parts[idx] || '').trim())) {
                parsed.unitId = parts[idx].trim();
                parsed.name = parts[idx + 1] || parsed.unitId;
                parsed.detail = parts.slice(idx + 2).join('|') || parsed.name;
            } else {
                parsed.name = parts.slice(idx).join('|') || 'Code Unit';
                parsed.detail = parsed.name;
            }
            if (parsed.name.startsWith('Flow:')) {
                parsed.category = 'flow';
            } else if (parsed.name.startsWith('Validation:') || parsed.name.startsWith('Workflow:')) {
                parsed.category = 'automation';
            } else {
                parsed.category = 'apex';
            }
            parsed.label = parsed.name;
            break;
        }

        case 'CODE_UNIT_FINISHED': {
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            parsed.name = parts.slice(idx).join('|') || 'Code Unit';
            if (parsed.name.startsWith('Flow:')) {
                parsed.category = 'flow';
            } else if (parsed.name.startsWith('Validation:') || parsed.name.startsWith('Workflow:')) {
                parsed.category = 'automation';
            } else {
                parsed.category = 'apex';
            }
            parsed.label = parsed.name;
            parsed.detail = parsed.name;
            break;
        }

        case 'METHOD_ENTRY':
        case 'METHOD_EXIT':
        case 'CONSTRUCTOR_ENTRY':
        case 'CONSTRUCTOR_EXIT':
        case 'SYSTEM_METHOD_ENTRY':
        case 'SYSTEM_METHOD_EXIT':
        case 'SYSTEM_CONSTRUCTOR_ENTRY':
        case 'SYSTEM_CONSTRUCTOR_EXIT':
        case 'STATIC_CONSTRUCTOR_ENTRY':
        case 'STATIC_CONSTRUCTOR_EXIT': {
            parsed.category = eventType.startsWith('SYSTEM_') ? 'system' : 'apex';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            if (parts.length - idx >= 2 && SF_ID_TOKEN_RE.test((parts[idx] || '').trim())) {
                parsed.unitId = parts[idx].trim();
                idx += 1;
            }
            parsed.name = parts.slice(idx).join('|') || eventType;
            parsed.label = parsed.name;
            parsed.detail = parsed.name;
            break;
        }

        case 'STATEMENT_EXECUTE':
            parsed.category = 'apex';
            parsed.sourceLine = parseBracketLine(parts[0]);
            parsed.label = parsed.sourceLine !== null ? `Line ${parsed.sourceLine}` : 'Statement';
            parsed.detail = payload;
            break;

        case 'VARIABLE_SCOPE_BEGIN': {
            parsed.category = 'apex';
            parsed.sourceLine = parseBracketLine(parts[0]);
            parsed.varName = (parts[1] || '').trim();
            parsed.varType = (parts[2] || '').trim();
            parsed.isReference = (parts[3] || '').trim() === 'true';
            parsed.isStatic = (parts[4] || '').trim() === 'true';
            parsed.label = `${parsed.varName} (${parsed.varType || 'Object'})`;
            parsed.detail = payload;
            break;
        }

        case 'VARIABLE_ASSIGNMENT': {
            parsed.category = 'apex';
            parsed.sourceLine = parseBracketLine(parts[0]);
            parsed.varName = (parts[1] || '').trim();
            const rest = parts.slice(2);
            if (rest.length > 1 && HEX_ADDR_RE.test((rest[rest.length - 1] || '').trim())) {
                parsed.heapAddress = rest[rest.length - 1].trim();
                parsed.value = rest.slice(0, -1).join('|');
            } else {
                parsed.value = rest.join('|');
            }
            parsed.label = `${parsed.varName} = ${parsed.value}`;
            parsed.detail = parsed.value;
            break;
        }

        case 'HEAP_ALLOCATE': {
            parsed.category = 'system';
            parsed.sourceLine = parseBracketLine(parts[0]);
            const bytesPart = parts.find((p) => p.trim().startsWith('Bytes:'));
            if (bytesPart) {
                const n = Number(bytesPart.trim().slice(6));
                if (!Number.isNaN(n)) parsed.bytes = n;
            }
            parsed.label = `Heap +${parsed.bytes} B`;
            break;
        }

        case 'SOQL_EXECUTE_BEGIN': {
            parsed.category = 'soql';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            if (parts[idx] && parts[idx].trim().startsWith('Aggregations:')) {
                const agg = Number(parts[idx].trim().slice(13));
                if (!Number.isNaN(agg)) parsed.aggregations = agg;
                idx += 1;
            }
            parsed.query = parts.slice(idx).join('|').trim();
            parsed.name = parsed.query || 'SOQL Query';
            parsed.label = parsed.name;
            parsed.detail = parsed.query;
            break;
        }

        case 'SOQL_EXECUTE_END': {
            parsed.category = 'soql';
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
            }
            const rowsPart = parts.find((p) => p.trim().startsWith('Rows:'));
            if (rowsPart) {
                const r = Number(rowsPart.trim().slice(5));
                if (!Number.isNaN(r)) parsed.rows = r;
            }
            parsed.label = parsed.rows !== null ? `SOQL End (Rows: ${parsed.rows})` : 'SOQL End';
            break;
        }

        case 'SOQL_EXECUTE_EXPLAIN': {
            parsed.category = 'soql';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            parsed.explainPlan = parts.slice(idx).join('|').trim();
            parsed.label = 'Query Plan';
            parsed.detail = parsed.explainPlan;
            break;
        }

        case 'SOSL_EXECUTE_BEGIN': {
            parsed.category = 'soql';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            parsed.query = parts.slice(idx).join('|').trim();
            parsed.name = parsed.query || 'SOSL Search';
            parsed.label = parsed.name;
            parsed.detail = parsed.query;
            break;
        }

        case 'SOSL_EXECUTE_END': {
            parsed.category = 'soql';
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
            }
            const rowsPart = parts.find((p) => p.trim().startsWith('Rows:'));
            if (rowsPart) {
                const r = Number(rowsPart.trim().slice(5));
                if (!Number.isNaN(r)) parsed.rows = r;
            }
            parsed.label = parsed.rows !== null ? `SOSL End (Rows: ${parsed.rows})` : 'SOSL End';
            break;
        }

        case 'DML_BEGIN': {
            parsed.category = 'dml';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            const meta = parseDmlMeta(parts.slice(idx));
            parsed.dmlOp = meta.dmlOp;
            parsed.sobjectType = meta.sobjectType;
            parsed.rows = meta.rows;
            const opLabel = [meta.dmlOp, meta.sobjectType].filter(Boolean).join(' ') || 'DML';
            parsed.name = meta.rows !== null ? `${opLabel} (${meta.rows} rows)` : opLabel;
            parsed.label = parsed.name;
            parsed.detail = payload;
            break;
        }

        case 'DML_END':
            parsed.category = 'dml';
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
            }
            parsed.label = 'DML End';
            break;

        case 'CALLOUT_REQUEST': {
            parsed.category = 'callout';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            const body = parts.slice(idx).join('|');
            parsed.endpoint = parseKeyValAttribute(body, 'Endpoint');
            parsed.httpMethod = parseKeyValAttribute(body, 'Method') || 'HTTP';
            parsed.name = parsed.endpoint ? `${parsed.httpMethod} ${parsed.endpoint}` : body || 'Callout Request';
            parsed.label = parsed.name;
            parsed.detail = body;
            break;
        }

        case 'CALLOUT_RESPONSE': {
            parsed.category = 'callout';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            const body = parts.slice(idx).join('|');
            parsed.status = parseKeyValAttribute(body, 'Status');
            parsed.statusCode = parseKeyValAttribute(body, 'StatusCode');
            parsed.label = parsed.statusCode
                ? `HTTP ${parsed.statusCode}${parsed.status ? ' ' + parsed.status : ''}`
                : body || 'Callout Response';
            parsed.detail = body;
            break;
        }

        case 'USER_DEBUG': {
            parsed.category = 'debug';
            parsed.sourceLine = parseBracketLine(parts[0]);
            parsed.debugLevel = (parts[1] || 'DEBUG').trim();
            parsed.message = parts.slice(2).join('|');
            parsed.label = parsed.message || `[${parsed.debugLevel}]`;
            parsed.detail = parsed.message;
            break;
        }

        case 'EXCEPTION_THROWN':
        case 'FATAL_ERROR': {
            parsed.category = 'error';
            let idx = 0;
            if (isBracketToken(parts[0])) {
                parsed.sourceLine = parseBracketLine(parts[0]);
                idx = 1;
            }
            parsed.message = parts.slice(idx).join('|');
            parsed.exceptionType = extractExceptionType(parsed.message);
            parsed.label = parsed.message || eventType;
            parsed.detail = parsed.message;
            break;
        }

        case 'FLOW_ELEMENT_ERROR':
        case 'WF_FLOW_ACTION_ERROR':
        case 'VALIDATION_FAIL': {
            parsed.category = 'error';
            parsed.message = payload || eventType;
            parsed.exceptionType = eventType;
            parsed.label = parsed.message;
            parsed.detail = parsed.message;
            break;
        }

        case 'FLOW_VALUE_ASSIGNMENT': {
            parsed.category = 'flow';
            parsed.varName = (parts[1] || parts[0] || '').trim();
            parsed.value = parts.length >= 3 ? parts.slice(2).join('|') : parts.slice(1).join('|');
            parsed.label = parsed.varName ? `${parsed.varName} = ${parsed.value}` : payload;
            parsed.detail = payload;
            break;
        }

        case 'FLOW_ELEMENT_BEGIN':
        case 'FLOW_ELEMENT_END':
        case 'FLOW_BULK_ELEMENT_BEGIN':
        case 'FLOW_BULK_ELEMENT_END': {
            parsed.category = 'flow';
            parsed.elementType = (parts[1] || '').trim();
            parsed.name = parts.slice(2).join('|') || parts[1] || parts[0] || eventType;
            parsed.label = parsed.elementType ? `${parsed.elementType}: ${parsed.name}` : parsed.name;
            parsed.detail = payload;
            break;
        }

        case 'FLOW_CREATE_INTERVIEW_BEGIN':
        case 'FLOW_CREATE_INTERVIEW_END':
        case 'FLOW_START_INTERVIEWS_BEGIN':
        case 'FLOW_START_INTERVIEWS_END':
        case 'FLOW_START_INTERVIEW_BEGIN':
        case 'FLOW_START_INTERVIEW_END': {
            parsed.category = 'flow';
            const candidate = parts.length >= 3 ? parts.slice(2).join('|') : parts.slice(1).join('|') || parts[0];
            parsed.name = (candidate || eventType).trim();
            parsed.label = parsed.name;
            parsed.detail = payload;
            break;
        }

        case 'VALIDATION_RULE':
        case 'VALIDATION_FORMULA':
        case 'VALIDATION_PASS':
        case 'WF_RULE_EVAL_BEGIN':
        case 'WF_RULE_EVAL_END':
        case 'WF_CRITERIA_BEGIN':
        case 'WF_CRITERIA_END':
        case 'WF_RULE_INVOCATION':
        case 'WF_FIELD_UPDATE':
        case 'WF_FLOW_ACTION_BEGIN':
        case 'WF_FLOW_ACTION_END':
        case 'WF_ACTION':
        case 'WF_ACTIONS_END':
        case 'WF_RULE_FILTER':
        case 'WF_RULE_NOT_EVALUATED': {
            parsed.category = 'automation';
            parsed.name = parts.slice(1).join('|') || parts[0] || eventType;
            parsed.label = `${eventType}: ${parsed.name}`;
            parsed.detail = payload;
            break;
        }

        case 'LIMIT_USAGE_FOR_NS':
            parsed.category = 'system';
            parsed.namespace = (parts[0] || '(default)').trim();
            parsed.label = `Limits ${parsed.namespace}`;
            break;

        case 'CUMULATIVE_LIMIT_USAGE':
        case 'CUMULATIVE_LIMIT_USAGE_END':
        case 'CUMULATIVE_PROFILING':
        case 'CUMULATIVE_PROFILING_BEGIN':
        case 'CUMULATIVE_PROFILING_END':
            parsed.category = 'system';
            parsed.label = eventType;
            break;

        case 'ENTERING_MANAGED_PKG':
            parsed.category = 'system';
            parsed.namespace = (parts[0] || '').trim();
            parsed.label = parsed.namespace ? `Managed Pkg (${parsed.namespace})` : 'Managed Pkg';
            break;

        default: {
            if (eventType.startsWith('FLOW_')) {
                parsed.category = 'flow';
            } else if (eventType.startsWith('WF_') || eventType.startsWith('VALIDATION_')) {
                parsed.category = 'automation';
            } else if (eventType.startsWith('SOQL_') || eventType.startsWith('SOSL_')) {
                parsed.category = 'soql';
            } else if (eventType.startsWith('DML_')) {
                parsed.category = 'dml';
            } else if (eventType.startsWith('CALLOUT_')) {
                parsed.category = 'callout';
            } else if (eventType.includes('ERROR') || eventType.includes('EXCEPTION')) {
                parsed.category = 'error';
            } else {
                parsed.category = 'system';
            }
            parsed.name = payload || eventType;
            parsed.label = payload ? `${eventType}: ${payload}` : eventType;
            break;
        }
    }

    return parsed;
}

const MULTILINE_CONTINUABLE_TYPES = new Set([
    'USER_DEBUG',
    'VARIABLE_ASSIGNMENT',
    'EXCEPTION_THROWN',
    'FATAL_ERROR',
    'SOQL_EXECUTE_BEGIN',
    'SOSL_EXECUTE_BEGIN',
    'VALIDATION_FORMULA',
    'FLOW_ELEMENT_ERROR',
    'WF_FLOW_ACTION_ERROR',
    'CALLOUT_REQUEST',
    'CALLOUT_RESPONSE'
]);

export function parseApexLog(rawText) {
    const normalized = typeof rawText === 'string' ? rawText.replace(/\r\n?/g, '\n') : '';
    const lines = normalized ? normalized.split('\n') : [];

    const metadata = {
        apiVersion: '',
        debugLevels: {},
        executeAnonymousHeader: [],
        lineCount: lines.length,
        eventCount: 0,
        startNs: 0,
        endNs: 0,
        totalDurationMs: 0,
        isTruncated: false,
        truncationMessages: [],
        hasVariableEvents: false,
        hasStatementEvents: false
    };

    const events = [];
    const limitBlocks = [];
    let currentLimitBlock = null;
    let lastEvent = null;
    let seenFirstEvent = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const lineNumber = i + 1;

        if (TRUNCATION_RE.test(line.trim())) {
            metadata.isTruncated = true;
            metadata.truncationMessages.push(line.trim());
            currentLimitBlock = null;
            continue;
        }

        const eventMatch = EVENT_LINE_RE.exec(line);
        if (eventMatch) {
            seenFirstEvent = true;
            currentLimitBlock = null;

            const timestampStr = eventMatch[1];
            const timestampNs = Number(eventMatch[2]);
            const eventType = eventMatch[3];
            const rawPayload = eventMatch[4] || '';

            if (events.length === 0) {
                metadata.startNs = timestampNs;
            }
            metadata.endNs = Math.max(metadata.endNs, timestampNs);

            if (eventType === 'VARIABLE_SCOPE_BEGIN' || eventType === 'VARIABLE_ASSIGNMENT') {
                metadata.hasVariableEvents = true;
            } else if (eventType === 'STATEMENT_EXECUTE') {
                metadata.hasStatementEvents = true;
            }

            const payloadParsed = parseEventPayload(eventType, rawPayload);
            const ev = {
                index: events.length,
                lineNumber,
                endLineNumber: lineNumber,
                timestampStr,
                timestampNs,
                offsetNs: Math.max(0, timestampNs - metadata.startNs),
                eventType,
                ...payloadParsed,
                continuationLines: [],
                rawLine: line
            };

            events.push(ev);
            lastEvent = ev;

            if (eventType === 'LIMIT_USAGE_FOR_NS') {
                currentLimitBlock = {
                    eventIndex: ev.index,
                    lineNumber,
                    timestampStr,
                    timestampNs,
                    namespace: ev.namespace || '(default)',
                    metrics: []
                };
                limitBlocks.push(currentLimitBlock);
            }
            continue;
        }

        if (!seenFirstEvent) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const hdrMatch = HEADER_LEVELS_RE.exec(trimmed);
            if (hdrMatch) {
                metadata.apiVersion = hdrMatch[1];
                hdrMatch[2].split(';').forEach((pair) => {
                    const [k, v] = pair.split(',');
                    if (k && v) {
                        metadata.debugLevels[k.trim()] = v.trim();
                    }
                });
            } else if (trimmed.startsWith('Execute Anonymous:')) {
                metadata.executeAnonymousHeader.push(trimmed.slice('Execute Anonymous:'.length).trim());
            } else if (metadata.executeAnonymousHeader.length > 0) {
                metadata.executeAnonymousHeader.push(line);
            }
            continue;
        }

        if (currentLimitBlock) {
            const limitMatch = LIMIT_LINE_RE.exec(line);
            if (limitMatch) {
                const name = limitMatch[1].trim();
                const used = Number(limitMatch[2]);
                const max = Number(limitMatch[3]);
                const rawPct = max > 0 ? (used / max) * 100 : used > 0 ? 100 : 0;
                const percent = Math.round(rawPct * 10) / 10;
                const severity = percent >= 80 ? 'danger' : percent >= 50 ? 'warn' : 'ok';
                currentLimitBlock.metrics.push({
                    name,
                    used,
                    max,
                    percent,
                    barWidthPct: Math.min(100, Math.max(used > 0 ? 2 : 0, percent)),
                    severity
                });
            }
            continue;
        }

        if (lastEvent && MULTILINE_CONTINUABLE_TYPES.has(lastEvent.eventType)) {
            if (!line && lastEvent.continuationLines.length === 0) {
                continue;
            }
            lastEvent.continuationLines.push(line);
            lastEvent.endLineNumber = lineNumber;
            const joinedExtra = '\n' + line;
            lastEvent.detail = (lastEvent.detail || '') + joinedExtra;
            if (
                lastEvent.eventType === 'USER_DEBUG' ||
                lastEvent.eventType === 'EXCEPTION_THROWN' ||
                lastEvent.eventType === 'FATAL_ERROR'
            ) {
                lastEvent.message = (lastEvent.message || '') + joinedExtra;
            } else if (lastEvent.eventType === 'VARIABLE_ASSIGNMENT') {
                lastEvent.value = (lastEvent.value || '') + joinedExtra;
            } else if (lastEvent.eventType === 'SOQL_EXECUTE_BEGIN' || lastEvent.eventType === 'SOSL_EXECUTE_BEGIN') {
                lastEvent.query = (lastEvent.query || '') + joinedExtra;
            }
        }
    }

    metadata.eventCount = events.length;
    metadata.totalDurationMs = events.length > 0 ? Math.max(0, (metadata.endNs - metadata.startNs) / 1e6) : 0;

    return {
        metadata,
        lines,
        events,
        limitBlocks
    };
}
