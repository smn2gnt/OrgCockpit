export const STANDARD_KEY_PREFIXES = {
    '001': 'Account',
    '002': 'Note',
    '003': 'Contact',
    '005': 'User',
    '006': 'Opportunity',
    '00D': 'Organization',
    '00E': 'UserRole',
    '00G': 'Group',
    '00I': 'Partner',
    '00K': 'OpportunityContactRole',
    '00L': 'ApexLog',
    '00N': 'CustomField',
    '00O': 'Report',
    '00P': 'Attachment',
    '00Q': 'Lead',
    '00T': 'Task',
    '00U': 'Event',
    '00X': 'EmailTemplate',
    '00e': 'Profile',
    '00l': 'Folder',
    '012': 'RecordType',
    '015': 'Document',
    '01I': 'CustomObject',
    '01p': 'ApexClass',
    '01q': 'ApexTrigger',
    '01s': 'Pricebook2',
    '01t': 'Product2',
    '01u': 'PricebookEntry',
    '02s': 'EmailMessage',
    '068': 'ContentVersion',
    '069': 'ContentDocument',
    '0PS': 'PermissionSet',
    500: 'Case',
    701: 'Campaign',
    800: 'Contract',
    801: 'Order',
    802: 'OrderItem'
};

export function isValidSalesforceId(str) {
    if (!str || typeof str !== 'string') return false;
    return /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(str.trim());
}

export function to18CharId(id) {
    if (!isValidSalesforceId(id)) return '';
    const clean = id.trim();
    if (clean.length === 18) return clean;
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    let suffix = '';
    for (let i = 0; i < 3; i++) {
        let flags = 0;
        for (let j = 0; j < 5; j++) {
            const c = clean.charAt(i * 5 + j);
            if (c >= 'A' && c <= 'Z') {
                flags += 1 << j;
            }
        }
        suffix += chars.charAt(flags);
    }
    return clean + suffix;
}

export function isSameRecord(firstId, secondId) {
    const first = to18CharId(firstId);
    return Boolean(first && first.toLowerCase() === to18CharId(secondId).toLowerCase());
}

export function formatFieldTypeBadge(fieldMeta) {
    if (!fieldMeta) return 'STRING';
    const base = (fieldMeta.type || 'string').toUpperCase();
    if (fieldMeta.calculated) return `FORMULA (${base})`;
    if (fieldMeta.type === 'reference' && fieldMeta.referenceTo && fieldMeta.referenceTo.length) {
        return `REF (${fieldMeta.referenceTo.join(',')})`;
    }
    if (fieldMeta.type === 'string' && fieldMeta.length) {
        return `TEXT(${fieldMeta.length})`;
    }
    if (
        (fieldMeta.type === 'double' || fieldMeta.type === 'currency' || fieldMeta.type === 'percent') &&
        fieldMeta.precision
    ) {
        return `${base}(${fieldMeta.precision - (fieldMeta.scale || 0)},${fieldMeta.scale || 0})`;
    }
    return base;
}

export function coerceValueForFieldType(val, type) {
    if (type === 'boolean') {
        if (typeof val === 'string') return val.toLowerCase() === 'true';
        return Boolean(val);
    }
    if (val === '' || val === null || val === undefined) {
        return null;
    }
    if (type === 'int') {
        const n = parseInt(val, 10);
        return Number.isNaN(n) ? val : n;
    }
    if (type === 'double' || type === 'currency' || type === 'percent') {
        const f = parseFloat(val);
        return Number.isNaN(f) ? val : f;
    }
    return val;
}

export function buildCsvString(headers, rows) {
    const escapeCsv = (val) => {
        const s = val === null || val === undefined ? '' : String(val);
        if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
            return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
    };
    const lines = [headers.map(escapeCsv).join(','), ...rows.map((r) => r.map(escapeCsv).join(','))];
    return lines.join('\r\n');
}

export async function copyTextToClipboard(text) {
    const str = text === null || text === undefined ? '' : String(text);
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        try {
            await navigator.clipboard.writeText(str);
            return;
        } catch {
            // Fall through to execCommand fallback
        }
    }
    if (typeof document !== 'undefined' && document.body) {
        const ta = document.createElement('textarea');
        ta.value = str;
        document.body.appendChild(ta);
        ta.select();
        if (typeof document.execCommand === 'function') {
            document.execCommand('copy');
        }
        document.body.removeChild(ta);
    }
}

export function downloadTextFile(fileName, content) {
    const text = content === null || content === undefined ? '' : String(content);
    const isCsv = String(fileName || '')
        .toLowerCase()
        .endsWith('.csv');
    // Prepend UTF-8 BOM for CSV files so Microsoft Excel renders UTF-8 characters properly
    const payload = isCsv && !text.startsWith('\uFEFF') ? '\uFEFF' + text : text;

    // Salesforce Lightning Locker Service blocks 'text/csv' and 'application/json' Blob MIME types,
    // while 'application/octet-stream' and 'text/plain' are permitted in both Locker Service and LWS.
    try {
        let url = '';
        let isObjectUrl = false;
        try {
            const blob = new Blob([payload], { type: 'application/octet-stream' });
            url = URL.createObjectURL(blob);
            isObjectUrl = true;
        } catch {
            try {
                const blob = new Blob([payload], { type: 'text/plain;charset=utf-8' });
                url = URL.createObjectURL(blob);
                isObjectUrl = true;
            } catch {
                url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(payload);
            }
        }

        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        a.target = '_self';
        a.style.display = 'none';
        a.click();

        if (isObjectUrl) {
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            setTimeout(() => {
                try {
                    URL.revokeObjectURL(url);
                } catch {
                    // Ignore object URL revocation errors
                }
            }, 5000);
        }

        return { ok: true };
    } catch (err) {
        try {
            const fallback = document.createElement('a');
            fallback.setAttribute('href', 'data:text/plain;charset=utf-8,' + encodeURIComponent(payload));
            fallback.setAttribute('download', fileName);
            fallback.click();
            return { ok: true };
        } catch (err2) {
            return {
                ok: false,
                error: (err2 && err2.message) || (err && err.message) || 'Browser blocked file download.'
            };
        }
    }
}

export class BridgeClient {
    constructor({ bridgeId = '', onBridgeReady, onCometdEvent, onCometdError, onLiveRecordSync } = {}) {
        this._bridgeId = bridgeId ? String(bridgeId) : '';
        this._pending = new Map();
        this._pendingByCancelKey = new Map();
        this._seq = 0;
        this._onBridgeReady = typeof onBridgeReady === 'function' ? onBridgeReady : null;
        this._onCometdEvent = typeof onCometdEvent === 'function' ? onCometdEvent : null;
        this._onCometdError = typeof onCometdError === 'function' ? onCometdError : null;
        this._onLiveRecordSync = typeof onLiveRecordSync === 'function' ? onLiveRecordSync : null;
    }

    handleMessage(event) {
        const msg = event && event.data;
        if (!msg || msg.source !== 'ORGCOCKPIT_BRIDGE') return;
        if (this._bridgeId && msg.bridgeId && msg.bridgeId !== this._bridgeId) {
            return;
        }
        if (msg.type === 'BRIDGE_READY') {
            if (this._onBridgeReady) {
                this._onBridgeReady(msg.data);
            }
            return;
        }
        if (msg.type === 'COMETD_EVENT') {
            if (this._onCometdEvent) {
                this._onCometdEvent(msg.data);
            }
            return;
        }
        if (msg.type === 'COMETD_ERROR') {
            if (this._onCometdError) {
                this._onCometdError(msg.data);
            }
            return;
        }
        if (msg.type === 'LIVE_RECORD_SYNC') {
            if (this._onLiveRecordSync) {
                this._onLiveRecordSync(msg.data);
            }
            return;
        }
        if (msg.requestId && this._pending.has(msg.requestId)) {
            const pending = this._pending.get(msg.requestId);
            this._pending.delete(msg.requestId);
            if (pending.cancelKey && this._pendingByCancelKey.get(pending.cancelKey) === msg.requestId) {
                this._pendingByCancelKey.delete(pending.cancelKey);
            }
            clearTimeout(pending.timer);
            if (msg.ok) {
                pending.resolve(msg.data);
            } else {
                const err = new Error(msg.error || `HTTP ${msg.status}`);
                err.status = msg.status;
                err.body = msg.data && msg.data.body;
                err.serverDate = msg.data && msg.data.serverDate;
                if (msg.status === 0 || (msg.data && msg.data.aborted)) {
                    err.isAborted = true;
                }
                pending.reject(err);
            }
        }
    }

    callBridge(iframe, action, payload, timeoutMs = 30000, cancelKey = '') {
        return new Promise((resolve, reject) => {
            if (!iframe || !iframe.contentWindow) {
                reject(new Error('Visualforce REST bridge iframe is not mounted yet.'));
                return;
            }
            if (cancelKey && this._pendingByCancelKey.has(cancelKey)) {
                const prevId = this._pendingByCancelKey.get(cancelKey);
                this._pendingByCancelKey.delete(cancelKey);
                const prev = this._pending.get(prevId);
                if (prev) {
                    this._pending.delete(prevId);
                    clearTimeout(prev.timer);
                    const abortErr = new Error('Request superseded');
                    abortErr.isAborted = true;
                    prev.reject(abortErr);
                }
            }
            const requestId = `req_${++this._seq}_${Date.now()}`;
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            const timer = setTimeout(() => {
                if (this._pending.has(requestId)) {
                    const entry = this._pending.get(requestId);
                    this._pending.delete(requestId);
                    if (entry && entry.cancelKey && this._pendingByCancelKey.get(entry.cancelKey) === requestId) {
                        this._pendingByCancelKey.delete(entry.cancelKey);
                    }
                    reject(new Error(`REST Bridge request timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
                }
            }, timeoutMs);

            this._pending.set(requestId, { resolve, reject, timer, cancelKey });
            if (cancelKey) {
                this._pendingByCancelKey.set(cancelKey, requestId);
            }
            iframe.contentWindow.postMessage(
                {
                    source: 'ORGCOCKPIT_LWC',
                    requestId,
                    action,
                    payload
                },
                '*'
            );
        });
    }

    restRequest(iframe, path, method = 'GET', body = null, responseType = 'json', options = null) {
        const payload = { path, method, body, responseType };
        if (options && options.headers) {
            payload.headers = options.headers;
        }
        const cancelKey = options && options.cancelKey ? String(options.cancelKey).trim() : '';
        if (cancelKey) {
            payload.cancelKey = cancelKey;
        }
        const timeoutMs = options && options.timeoutMs ? options.timeoutMs : 30000;
        return this.callBridge(iframe, 'REST_REQUEST', payload, timeoutMs, cancelKey);
    }

    cometdSubscribe(iframe, channel, replayId = -1) {
        return this.callBridge(iframe, 'COMETD_SUBSCRIBE', { channel, replayId }, 30000);
    }

    cometdUnsubscribe(iframe, channel) {
        return this.callBridge(iframe, 'COMETD_UNSUBSCRIBE', { channel }, 15000);
    }

    cometdDisconnect(iframe) {
        return this.callBridge(iframe, 'COMETD_DISCONNECT', {}, 10000);
    }

    dispose() {
        this._pending.forEach((pending) => {
            clearTimeout(pending.timer);
        });
        this._pending.clear();
        this._pendingByCancelKey.clear();
    }
}

export function resolveOrgEnvironment(orgInfo = {}, currentOrigin = '') {
    const safeInfo = orgInfo && typeof orgInfo === 'object' ? orgInfo : {};
    const hosts = [safeInfo.vfOrigin, currentOrigin].filter(Boolean).join(' ').toLowerCase();
    const hasScratchHost = /\.scratch\./.test(hosts);
    const hasSandboxHost = /\.sandbox\./.test(hosts) || /--c\.cs\d+\./.test(hosts);
    const hasDevHost = /\.(develop|trailblaze)\./.test(hosts);

    let envType = 'unknown';
    let label = '';

    if (safeInfo.isSandbox === true) {
        if (safeInfo.isScratch === true || hasScratchHost || Boolean(safeInfo.trialExpirationDate)) {
            envType = 'scratch';
            label = 'SCRATCH ORG';
        } else {
            envType = 'sandbox';
            label = 'SANDBOX';
        }
    } else if (safeInfo.isSandbox === false) {
        if (
            String(safeInfo.organizationType || '').trim() === 'Developer Edition' ||
            hasDevHost ||
            hasScratchHost ||
            hasSandboxHost
        ) {
            envType = 'developer';
            label = 'DEVELOPER';
        } else {
            envType = 'production';
            label = 'PRODUCTION';
        }
    } else if (hasScratchHost) {
        envType = 'scratch';
        label = 'SCRATCH ORG';
    } else if (hasSandboxHost) {
        envType = 'sandbox';
        label = 'SANDBOX';
    } else if (hasDevHost) {
        envType = 'developer';
        label = 'DEVELOPER';
    }

    const isProduction = envType === 'production';
    const isSandbox = envType === 'sandbox' || envType === 'scratch';
    const isScratch = envType === 'scratch';
    const instanceName = String(safeInfo.instanceName || '').trim();
    const badgeLabel = label ? (instanceName ? `${label} • ${instanceName}` : label) : '';
    const headerClass = isProduction ? 'devtools-header env-production' : 'devtools-header';
    const badgeClass = label ? `env-badge env-${envType}` : '';

    return {
        envType,
        isProduction,
        isSandbox,
        isScratch,
        label,
        badgeLabel,
        headerClass,
        badgeClass
    };
}

const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

export function isIsoDateTimeString(val) {
    return typeof val === 'string' && ISO_DATETIME_RE.test(val.trim());
}

export function parseIsoDateTime(val) {
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? null : val;
    }
    if (!isIsoDateTimeString(val)) {
        return null;
    }
    const normalized = val.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
    const d = new Date(normalized);
    return Number.isNaN(d.getTime()) ? null : d;
}

export function getLocalTimeZoneName() {
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (tz) return tz;
    } catch {
        // Ignore Intl errors in restricted runtimes
    }
    return 'Local';
}

export function formatDateTimeForDisplay(val, useLocalTime = false, options = {}) {
    if (val === null || val === undefined || val === '') {
        return '';
    }
    const { timeOnly = false, fallbackFormat = 'raw' } = options || {};
    const parsed = parseIsoDateTime(val);
    if (!parsed) {
        return String(val);
    }

    if (!useLocalTime) {
        if (timeOnly || fallbackFormat === 'utc') {
            try {
                if (timeOnly) {
                    return `${new Intl.DateTimeFormat(undefined, {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false,
                        timeZone: 'UTC'
                    }).format(parsed)} UTC`;
                }
                return `${new Intl.DateTimeFormat(undefined, {
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    hour12: false,
                    timeZone: 'UTC'
                }).format(parsed)} UTC`;
            } catch {
                return parsed.toISOString();
            }
        }
        return typeof val === 'string' ? val : parsed.toISOString();
    }

    try {
        if (timeOnly) {
            return new Intl.DateTimeFormat(undefined, {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            }).format(parsed);
        }
        return new Intl.DateTimeFormat(undefined, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'short'
        }).format(parsed);
    } catch {
        return timeOnly ? parsed.toLocaleTimeString() : parsed.toLocaleString();
    }
}
