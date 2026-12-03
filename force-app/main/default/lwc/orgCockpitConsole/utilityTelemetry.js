export const DEFAULT_UTILITY_LABEL = 'OrgCockpit';
export const DEFAULT_UTILITY_ICON = 'setup_assistant_guide';
export const MAX_TELEMETRY_ALERTS = 25;
export const EXCEPTION_LOG_POLL_INTERVAL_MS = 30000;

/**
 * Determine whether an ApexLog record represents an unhandled exception or non-success execution.
 */
export function isUnhandledExceptionLog(logRecord) {
    if (!logRecord || typeof logRecord.Status !== 'string') return false;
    const status = logRecord.Status.trim();
    return status !== '' && status.toLowerCase() !== 'success';
}

/**
 * Determine whether a normalized streaming event is a CDC Gap or error event.
 */
export function isGapOrErrorEvent(normalizedEvent) {
    if (!normalizedEvent || typeof normalizedEvent.changeType !== 'string') return false;
    return /^GAP/i.test(normalizedEvent.changeType);
}

/**
 * Prepend or update a telemetry alert deduplicated by `id`, capped at `MAX_TELEMETRY_ALERTS`.
 */
export function upsertTelemetryAlert(alerts, newAlert) {
    const existing = Array.isArray(alerts) ? alerts : [];
    if (!newAlert || !newAlert.id) return existing;
    const filtered = existing.filter((item) => item && item.id !== newAlert.id);
    return [newAlert, ...filtered].slice(0, MAX_TELEMETRY_ALERTS);
}

/**
 * Compute `lightning/platformUtilityBarApi` `updateUtility()` attributes from active telemetry alerts.
 */
export function computeUtilityBarAttrs(alerts) {
    const list = Array.isArray(alerts) ? alerts.filter(Boolean) : [];
    if (list.length === 0) {
        return {
            label: DEFAULT_UTILITY_LABEL,
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: '',
            highlighted: false
        };
    }

    if (list.length === 1) {
        const alert = list[0];
        let label = `${DEFAULT_UTILITY_LABEL} • 1 Alert`;
        if (alert.source === 'events') {
            label = `${DEFAULT_UTILITY_LABEL} • Stream Error`;
        } else if (alert.source === 'health') {
            label = `${DEFAULT_UTILITY_LABEL} • Job Failed`;
        } else if (alert.source === 'logs') {
            label = `${DEFAULT_UTILITY_LABEL} • Apex Exception`;
        }
        return {
            label,
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: alert.severity === 'warning' ? 'warning' : 'error',
            highlighted: true
        };
    }

    const hasError = list.some((item) => item.severity !== 'warning');
    return {
        label: `${DEFAULT_UTILITY_LABEL} (${list.length} Alerts)`,
        icon: DEFAULT_UTILITY_ICON,
        iconVariant: hasError ? 'error' : 'warning',
        highlighted: true
    };
}
