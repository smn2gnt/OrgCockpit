import {
    DEFAULT_UTILITY_ICON,
    DEFAULT_UTILITY_LABEL,
    MAX_TELEMETRY_ALERTS,
    computeUtilityBarAttrs,
    isGapOrErrorEvent,
    isUnhandledExceptionLog,
    upsertTelemetryAlert
} from '../utilityTelemetry';

describe('utilityTelemetry', () => {
    it('detects unhandled exception ApexLogs accurately', () => {
        expect(isUnhandledExceptionLog(null)).toBe(false);
        expect(isUnhandledExceptionLog({ Status: 'Success' })).toBe(false);
        expect(isUnhandledExceptionLog({ Status: '  success  ' })).toBe(false);
        expect(isUnhandledExceptionLog({ Status: '' })).toBe(false);
        expect(
            isUnhandledExceptionLog({ Status: 'System.NullPointerException: Attempt to de-reference a null object' })
        ).toBe(true);
        expect(isUnhandledExceptionLog({ Status: 'Unhandled Exception' })).toBe(true);
    });

    it('detects CDC GAP and overflow events', () => {
        expect(isGapOrErrorEvent(null)).toBe(false);
        expect(isGapOrErrorEvent({ changeType: 'CREATE' })).toBe(false);
        expect(isGapOrErrorEvent({ changeType: 'GAP_CREATE' })).toBe(true);
        expect(isGapOrErrorEvent({ changeType: 'GAP_OVERFLOW' })).toBe(true);
    });

    it('deduplicates and caps telemetry alerts at MAX_TELEMETRY_ALERTS', () => {
        let alerts = [];
        for (let i = 0; i < MAX_TELEMETRY_ALERTS + 5; i++) {
            alerts = upsertTelemetryAlert(alerts, { id: `alert_${i}`, source: 'events', severity: 'error' });
        }
        expect(alerts).toHaveLength(MAX_TELEMETRY_ALERTS);
        expect(alerts[0].id).toBe(`alert_${MAX_TELEMETRY_ALERTS + 4}`);

        // Updating an existing alert moves it to the front without duplicating
        alerts = upsertTelemetryAlert(alerts, {
            id: `alert_${MAX_TELEMETRY_ALERTS}`,
            source: 'events',
            severity: 'warning'
        });
        expect(alerts).toHaveLength(MAX_TELEMETRY_ALERTS);
        expect(alerts[0].id).toBe(`alert_${MAX_TELEMETRY_ALERTS}`);
        expect(alerts[0].severity).toBe('warning');
    });

    it('computes Utility Bar attributes across empty, single, and multiple alert states', () => {
        expect(computeUtilityBarAttrs([])).toEqual({
            label: DEFAULT_UTILITY_LABEL,
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: '',
            highlighted: false
        });

        expect(computeUtilityBarAttrs([{ id: '1', source: 'events', severity: 'error' }])).toEqual({
            label: 'OrgCockpit • Stream Error',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'error',
            highlighted: true
        });

        expect(computeUtilityBarAttrs([{ id: '2', source: 'events', severity: 'warning' }])).toEqual({
            label: 'OrgCockpit • Stream Error',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'warning',
            highlighted: true
        });

        expect(computeUtilityBarAttrs([{ id: '3', source: 'health', severity: 'error' }])).toEqual({
            label: 'OrgCockpit • Job Failed',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'error',
            highlighted: true
        });

        expect(computeUtilityBarAttrs([{ id: '4', source: 'logs', severity: 'error' }])).toEqual({
            label: 'OrgCockpit • Apex Exception',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'error',
            highlighted: true
        });

        expect(
            computeUtilityBarAttrs([
                { id: '1', source: 'events', severity: 'warning' },
                { id: '2', source: 'logs', severity: 'warning' }
            ])
        ).toEqual({
            label: 'OrgCockpit (2 Alerts)',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'warning',
            highlighted: true
        });

        expect(
            computeUtilityBarAttrs([
                { id: '1', source: 'events', severity: 'warning' },
                { id: '2', source: 'health', severity: 'error' }
            ])
        ).toEqual({
            label: 'OrgCockpit (2 Alerts)',
            icon: DEFAULT_UTILITY_ICON,
            iconVariant: 'error',
            highlighted: true
        });
    });
});
