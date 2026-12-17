import { LightningElement, api } from 'lwc';
import { RefreshEvent } from 'lightning/refresh';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import USER_ID from '@salesforce/user/Id';
import simulateDmlApex from '@salesforce/apex/OrgCockpitSimulatorController.simulateDml';
import {
    buildCsvString,
    coerceValueForFieldType,
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    isIsoDateTimeString,
    isValidSalesforceId,
    to18CharId
} from 'c/orgCockpitService';
import { inspectRelatedRecordsInDryRun, runSimulatedTransactionWithLog } from 'c/sfSimulationService';
import { updateSoqlAutocomplete } from './soqlAutocomplete';
import {
    applyEditorKeyEdit,
    computeCursorLineCol,
    computeInlineGhostCoords,
    computeInlineGhostPreview,
    formatSoqlOrSoslQuery,
    formatValuesAsSoqlInList,
    validateQueryDelimiters
} from './soqlEditorHelper';
import { makeSuggestion } from './soqlSuggestions';
import { extractFromObject, maskQuotedStrings, readSoqlProjection, replaceFieldsAll } from './soqlSyntax';
import { buildQueryGrid, filterQueryRows, flattenRecordWithSubqueries } from './queryResults';

const HISTORY_STORAGE_KEY = 'orgcockpit_soql_history_v2';
const SAVED_QUERIES_STORAGE_KEY = 'orgcockpit_saved_queries_v2';
const AUTOCOMPLETE_DEBOUNCE_MS = 120;
const FAST_AUTOCOMPLETE_DEBOUNCE_MS = 20;
const QUERY_LOADING_DELAY_MS = 200;

export default class SfSoqlWorkspace extends LightningElement {
    @api bridgeReady = false;
    @api readOnlyMode = false;
    @api displayLocalTime = false;
    @api isProduction = false;
    @api isConsoleNavigation = false;
    @api orgInfo = {};
    @api restRequestFn;
    @api getObjectDescribeFn;
    @api confirmWriteFn;
    @api simulateDmlFn;
    @api evaluateFormulaFn;
    @api getObjectsCatalogFn;
    @api objectsCatalogVersion = 0;

    _allObjectsList = [];
    _indexedObjects = null;

    @api
    get allObjectsList() {
        return this._allObjectsList;
    }
    set allObjectsList(val) {
        this._allObjectsList = Array.isArray(val) ? val : [];
        this._indexedObjects = null;
    }

    getIndexedObjects() {
        if (typeof this.getObjectsCatalogFn === 'function') {
            return this.getObjectsCatalogFn() || [];
        }
        if (this._indexedObjects !== null) {
            return this._indexedObjects;
        }
        const source = this._allObjectsList;
        const indexed = [];
        for (let i = 0; i < source.length; i++) {
            const o = source[i];
            if (!o || !o.name) continue;
            const name = String(o.name);
            const label = o.label ? String(o.label) : name;
            const keyPrefix = o.keyPrefix ? String(o.keyPrefix) : '';
            indexed.push({
                name,
                label,
                keyPrefix,
                _nameLower: o._nameLower || name.toLowerCase(),
                _labelLower: o._labelLower !== undefined ? o._labelLower : label.toLowerCase(),
                _prefixLower: o._prefixLower !== undefined ? o._prefixLower : keyPrefix.toLowerCase()
            });
        }
        this._indexedObjects = indexed;
        return indexed;
    }

    queryTabs = [
        {
            id: 'qtab_1',
            customTitle: '',
            queryText:
                'SELECT Id, Name, CreatedDate, LastModifiedDate FROM Account ORDER BY LastModifiedDate DESC LIMIT 50',
            includeDeletedRecords: false,
            useToolingApi: false,
            isSoslMode: false,
            autoFetchAll: false,
            queryColumns: [],
            queryRows: [],
            queryTotalSize: 0,
            queryDurationMs: 0,
            nextRecordsUrl: '',
            queryError: '',
            queryPlans: []
        }
    ];
    activeQueryTabId = 'qtab_1';
    _queryTabSeq = 1;

    queryText = 'SELECT Id, Name, CreatedDate, LastModifiedDate FROM Account ORDER BY LastModifiedDate DESC LIMIT 50';
    activeTabFromObject = 'Account';
    includeDeletedRecords = false;
    useToolingApi = false;
    isSoslMode = false;
    autoFetchAll = false;

    queryError = '';
    queryColumns = [];
    queryRows = [];
    queryTotalSize = 0;
    queryDurationMs = 0;
    nextRecordsUrl = '';
    queryPlans = [];

    cursorPosition = 0;
    cursorEnd = 0;
    detectedFromObject = 'Account';
    autocompleteContextTitle = 'SELECT Fields';
    autocompleteToken = '';
    autocompleteSuggestions = [];
    focusedSuggestionIndex = 0;
    isInlineGhostOpen = false;
    isAutocompletePending = false;
    _autocompleteSeq = 0;
    _lastCompletedAutocompleteSeq = 0;
    _pendingTabAccept = null;
    _ignoreNextArrowKeyUp = false;
    _lastMirrorClientWidth = 0;
    _mirrorStylesSynced = false;
    _autocompleteTimer = null;
    _loadingDelayTimers = new Map();
    _syncTextareaDom = true;

    queryRowFilter = '';
    querySortColumn = '';
    querySortAsc = true;
    showColumnFilters = false;
    columnFilters = {};
    gridInlineEditMode = false;
    dirtyGridEdits = {};
    isSavingGridEdits = false;
    gridFieldMetaByObject = {};

    activeSubqueryTitle = '';
    activeSubqueryCols = [];
    activeSubqueryRows = [];

    queryHistory = [];
    savedQueries = [];
    saveQueryLabelInput = '';

    _filteredExportCache = null;
    _filteredGridCache = null;

    isFormulaPlaygroundOpen = false;
    soqlObjectFieldsMeta = [];
    captureSimulationLog = true;
    isSimulatingGrid = false;
    isSimulatingGridRelated = false;
    gridSimulationDrawerOpen = false;
    gridSimulationResult = null;
    gridSimulationLogAnalysis = null;
    gridSimulationCapturedLog = null;
    gridSimulationLogWarning = '';
    gridSimulationPendingRelatedTargets = [];
    gridSimulationError = '';
    _lastGridSimRequestPayload = null;

    connectedCallback() {
        this.loadQueryHistory();
        this.loadSavedQueries();
        this.notifyQueriesUpdated();
        const endPos = (this.queryText || '').length;
        this.cursorPosition = endPos;
        this.cursorEnd = endPos;
    }

    disconnectedCallback() {
        this.clearAutocompleteTimer();
        this.clearAllLoadingTimers();
    }

    renderedCallback() {
        if (this._syncTextareaDom) {
            const textarea = this.template.querySelector('.soql-editor');
            if (textarea) {
                textarea.value = this.queryText || '';
                this._syncTextareaDom = false;
            }
        }
        this.syncEditorMirrorScrollAndWidth();
        if (this.showFloatingGhost) {
            this.syncInlineGhostPosition();
        }
    }

    @api
    openQuery(soqlString, { autoExecute = false } = {}) {
        if (!soqlString) return;
        this.openQueryInNewOrActiveTab(soqlString);
        if (autoExecute && this.bridgeReady) {
            this.handleExecuteQuery();
        }
    }

    @api
    refreshAutocomplete() {
        const endPos = (this.queryText || '').length;
        this.cursorPosition = endPos;
        this.cursorEnd = endPos;
        return this.runSoqlAutocomplete(this.queryText, endPos);
    }

    @api
    getWorkspaceSnapshot() {
        this.syncCurrentQueryTabState();
        return {
            activeQueryTabId: this.activeQueryTabId,
            queryTabs: this.queryTabs.map((t) => ({
                id: t.id,
                customTitle: t.customTitle || '',
                queryText: t.queryText || '',
                includeDeletedRecords: Boolean(t.includeDeletedRecords),
                useToolingApi: Boolean(t.useToolingApi),
                isSoslMode: Boolean(t.isSoslMode),
                autoFetchAll: Boolean(t.autoFetchAll)
            })),
            queryRowFilter: this.queryRowFilter || '',
            querySortColumn: this.querySortColumn || '',
            querySortAsc: this.querySortAsc !== false,
            showColumnFilters: Boolean(this.showColumnFilters)
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (Array.isArray(snapshot.queryTabs) && snapshot.queryTabs.length > 0) {
            let maxSeq = this._queryTabSeq;
            const restoredTabs = snapshot.queryTabs
                .filter((t) => t && typeof t === 'object')
                .map((t, idx) => {
                    const id = typeof t.id === 'string' && t.id ? t.id : `qtab_${idx + 1}`;
                    const match = /^qtab_(\d+)$/.exec(id);
                    if (match) {
                        maxSeq = Math.max(maxSeq, Number(match[1]));
                    }
                    return {
                        id,
                        customTitle: typeof t.customTitle === 'string' ? t.customTitle : '',
                        queryText: typeof t.queryText === 'string' ? t.queryText : '',
                        includeDeletedRecords: Boolean(t.includeDeletedRecords),
                        useToolingApi: Boolean(t.useToolingApi),
                        isSoslMode: Boolean(t.isSoslMode),
                        autoFetchAll: Boolean(t.autoFetchAll),
                        queryColumns: [],
                        queryRows: [],
                        queryTotalSize: 0,
                        queryDurationMs: 0,
                        nextRecordsUrl: '',
                        queryError: '',
                        queryPlans: []
                    };
                });
            if (restoredTabs.length > 0) {
                this._queryTabSeq = Math.max(maxSeq, restoredTabs.length);
                this.queryTabs = restoredTabs;
                const targetId = restoredTabs.some((t) => t.id === snapshot.activeQueryTabId)
                    ? snapshot.activeQueryTabId
                    : restoredTabs[0].id;
                this.loadQueryTabState(targetId);
            }
        }
        if (typeof snapshot.queryRowFilter === 'string') {
            this.queryRowFilter = snapshot.queryRowFilter;
        }
        if (typeof snapshot.querySortColumn === 'string') {
            this.querySortColumn = snapshot.querySortColumn;
        }
        if (typeof snapshot.querySortAsc === 'boolean') {
            this.querySortAsc = snapshot.querySortAsc;
        }
        if (typeof snapshot.showColumnFilters === 'boolean') {
            this.showColumnFilters = snapshot.showColumnFilters;
        }
        this.syncSoqlTextareaDom();
    }

    notifyQueriesUpdated() {
        this.dispatchEvent(
            new CustomEvent('queriesupdated', {
                detail: {
                    savedQueries: this.savedQueries,
                    queryHistory: this.queryHistory
                }
            })
        );
    }

    // --- Multi-Query Tabs Management ---

    get computedQueryTabs() {
        return this.queryTabs.map((t, idx) => {
            const isActive = t.id === this.activeQueryTabId;
            const rowCount = isActive ? this.queryRows.length : t.queryRows ? t.queryRows.length : 0;
            const fromObj = isActive ? this.activeTabFromObject : extractFromObject(t.queryText);
            const baseTitle = t.customTitle || (fromObj ? `${fromObj}` : `Query ${idx + 1}`);
            return {
                ...t,
                displayTitle: rowCount > 0 ? `${baseTitle} (${rowCount})` : baseTitle,
                tabClass: `query-tab-item ${isActive ? 'active' : ''}`
            };
        });
    }

    get canCloseQueryTab() {
        return this.queryTabs.length > 1;
    }

    get isRunningQuery() {
        return Boolean(this.queryTabs.find((tab) => tab.id === this.activeQueryTabId)?.isRunning);
    }

    get showQueryLoadingBanner() {
        const tab = this.queryTabs.find((item) => item.id === this.activeQueryTabId);
        return Boolean(tab?.isRunning && tab?.showLoading);
    }

    clearTabLoadingTimer(tabId) {
        const timerId = this._loadingDelayTimers.get(tabId);
        if (timerId) {
            clearTimeout(timerId);
            this._loadingDelayTimers.delete(tabId);
        }
    }

    clearAllLoadingTimers() {
        this._loadingDelayTimers.forEach((timerId) => clearTimeout(timerId));
        this._loadingDelayTimers.clear();
    }

    beginTabLoading(tabId, extraChanges = {}) {
        this.clearTabLoadingTimer(tabId);
        this.updateQueryTab(tabId, { ...extraChanges, isRunning: true, showLoading: false });
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        const timerId = setTimeout(() => {
            this._loadingDelayTimers.delete(tabId);
            const tab = this.queryTabs.find((item) => item.id === tabId);
            if (tab?.isRunning) {
                this.updateQueryTab(tabId, { showLoading: true });
            }
        }, QUERY_LOADING_DELAY_MS);
        this._loadingDelayTimers.set(tabId, timerId);
    }

    endTabLoading(tabId, extraChanges = {}) {
        this.clearTabLoadingTimer(tabId);
        this.updateQueryTab(tabId, { ...extraChanges, isRunning: false, showLoading: false });
    }

    get canStopBatchFetch() {
        const tab = this.queryTabs.find((item) => item.id === this.activeQueryTabId);
        return Boolean(tab?.isFetchingAll && !tab.stopRequested);
    }

    updateQueryTab(tabId, changes) {
        this.queryTabs = this.queryTabs.map((tab) => (tab.id === tabId ? { ...tab, ...changes } : tab));
    }

    showQueryTabResults(tab) {
        this.queryColumns = tab.queryColumns;
        this.queryRows = tab.queryRows;
        this.queryTotalSize = tab.queryTotalSize;
        this.queryDurationMs = tab.queryDurationMs;
        this.nextRecordsUrl = tab.nextRecordsUrl;
        this.queryError = tab.queryError;
        this.queryPlans = tab.queryPlans;
        this.loadGridDescribeMetadata(tab.queryRows, tab.resultObjectName, tab.useToolingApi);
    }

    updateQueryTabResults(tabId, changes) {
        this.updateQueryTab(tabId, changes);
        if (tabId === this.activeQueryTabId) {
            Object.assign(this, changes);
        }
    }

    syncCurrentQueryTabState() {
        this.syncActiveTabFromObject();
        this.updateQueryTab(this.activeQueryTabId, {
            queryText: this.queryText,
            includeDeletedRecords: this.includeDeletedRecords,
            useToolingApi: this.useToolingApi,
            isSoslMode: this.isSoslMode,
            autoFetchAll: this.autoFetchAll,
            queryColumns: this.queryColumns,
            queryRows: this.queryRows,
            queryTotalSize: this.queryTotalSize,
            queryDurationMs: this.queryDurationMs,
            nextRecordsUrl: this.nextRecordsUrl,
            queryError: this.queryError,
            queryPlans: this.queryPlans
        });
    }

    loadQueryTabState(tabId) {
        const target = this.queryTabs.find((t) => t.id === tabId);
        if (!target) return;
        this.isInlineGhostOpen = false;
        this._pendingTabAccept = null;
        this.activeQueryTabId = target.id;
        this.queryText = target.queryText || '';
        const endPos = this.queryText.length;
        this.cursorPosition = endPos;
        this.cursorEnd = endPos;
        this.includeDeletedRecords = Boolean(target.includeDeletedRecords);
        this.useToolingApi = Boolean(target.useToolingApi);
        this.isSoslMode = Boolean(target.isSoslMode);
        this.autoFetchAll = Boolean(target.autoFetchAll);
        this.showQueryTabResults(target);
        this.queryRowFilter = '';
        this.columnFilters = {};
        this.dirtyGridEdits = {};
        this.syncSoqlTextareaDom();
        this.runSoqlAutocomplete(this.queryText, endPos);
    }

    handleSwitchQueryTab(event) {
        const tabId = event.currentTarget.dataset.tabid;
        if (!tabId || tabId === this.activeQueryTabId) return;
        this.syncCurrentQueryTabState();
        this.loadQueryTabState(tabId);
    }

    handleAddQueryTab() {
        this.openQueryInNewOrActiveTab('SELECT Id, Name, CreatedDate FROM Account LIMIT 50');
    }

    handleCloseQueryTab(event) {
        event.stopPropagation();
        const tabId = event.currentTarget.dataset.tabid;
        if (this.queryTabs.length <= 1) return;
        this.clearTabLoadingTimer(tabId);
        const remaining = this.queryTabs.filter((t) => t.id !== tabId);
        this.queryTabs = remaining;
        if (this.activeQueryTabId === tabId) {
            this.loadQueryTabState(remaining[remaining.length - 1].id);
        }
    }

    openQueryInNewOrActiveTab(soqlString) {
        this.syncCurrentQueryTabState();
        const newId = 'qtab_' + ++this._queryTabSeq;
        const newTab = {
            id: newId,
            customTitle: '',
            queryText: soqlString,
            includeDeletedRecords: false,
            useToolingApi: false,
            isSoslMode: false,
            autoFetchAll: false,
            queryColumns: [],
            queryRows: [],
            queryTotalSize: 0,
            queryDurationMs: 0,
            nextRecordsUrl: '',
            queryError: '',
            queryPlans: []
        };
        this.queryTabs = [...this.queryTabs, newTab];
        this.loadQueryTabState(newId);
    }

    // --- Context-Aware SOQL Autocomplete Engine ---

    get detectedQueryObjectLabel() {
        return this.detectedFromObject || '(None)';
    }

    get hasAutocompleteSuggestions() {
        return this.autocompleteSuggestions.length > 0;
    }

    get computedAutocompleteSuggestions() {
        const list = this.autocompleteSuggestions || [];
        const focusIdx =
            this.focusedSuggestionIndex >= 0 && this.focusedSuggestionIndex < list.length
                ? this.focusedSuggestionIndex
                : 0;
        return list.map((sug, idx) => ({
            ...sug,
            pillClass: idx === focusIdx ? `${sug.pillClass || 'suggestion-pill'} focused` : sug.pillClass
        }));
    }

    get mirrorBeforeText() {
        return (this.queryText || '').slice(0, this.cursorPosition);
    }

    get inlineGhostPreview() {
        if (!this.isInlineGhostOpen || !this.autocompleteSuggestions.length) {
            return null;
        }
        const focusIdx =
            this.focusedSuggestionIndex >= 0 && this.focusedSuggestionIndex < this.autocompleteSuggestions.length
                ? this.focusedSuggestionIndex
                : 0;
        return computeInlineGhostPreview(
            this.queryText,
            this.cursorPosition,
            this.cursorEnd,
            this.autocompleteSuggestions[focusIdx],
            {
                index: focusIdx,
                total: this.autocompleteSuggestions.length,
                isStalePending: this.isAutocompletePending
            }
        );
    }

    get hasInlineGhost() {
        return Boolean(this.inlineGhostPreview);
    }

    get showBackdropGhost() {
        return Boolean(this.inlineGhostPreview && this.inlineGhostPreview.mode !== 'floating');
    }

    get showFloatingGhost() {
        return Boolean(this.inlineGhostPreview && this.inlineGhostPreview.mode === 'floating');
    }

    syncEditorMirrorScrollAndWidth() {
        const textarea = this.template.querySelector('.soql-editor');
        const mirror = this.template.querySelector('[data-role="caret-mirror"]');
        if (!textarea || !mirror) return;
        if (
            !this._mirrorStylesSynced &&
            typeof window !== 'undefined' &&
            typeof window.getComputedStyle === 'function'
        ) {
            const cs = window.getComputedStyle(textarea);
            if (cs && cs.fontSize) {
                mirror.style.fontFamily = cs.fontFamily;
                mirror.style.fontSize = cs.fontSize;
                mirror.style.fontWeight = cs.fontWeight;
                mirror.style.lineHeight = cs.lineHeight;
                mirror.style.letterSpacing = cs.letterSpacing;
                mirror.style.wordSpacing = cs.wordSpacing;
                mirror.style.paddingTop = cs.paddingTop;
                mirror.style.paddingRight = cs.paddingRight;
                mirror.style.paddingBottom = cs.paddingBottom;
                mirror.style.paddingLeft = cs.paddingLeft;
                mirror.style.borderTopWidth = cs.borderTopWidth;
                mirror.style.borderRightWidth = cs.borderRightWidth;
                mirror.style.borderBottomWidth = cs.borderBottomWidth;
                mirror.style.borderLeftWidth = cs.borderLeftWidth;
                this._mirrorStylesSynced = true;
            }
        }
        if (textarea.clientWidth > 0 && textarea.clientWidth !== this._lastMirrorClientWidth) {
            this._lastMirrorClientWidth = textarea.clientWidth;
            const borderX =
                (parseFloat(mirror.style.borderLeftWidth) || 1) + (parseFloat(mirror.style.borderRightWidth) || 1);
            mirror.style.width = `${textarea.clientWidth + borderX}px`;
        }
        mirror.scrollTop = textarea.scrollTop || 0;
        mirror.scrollLeft = textarea.scrollLeft || 0;
    }

    syncInlineGhostPosition() {
        const preview = this.inlineGhostPreview;
        this.syncEditorMirrorScrollAndWidth();
        if (!preview || preview.mode !== 'floating') return;
        const textarea = this.template.querySelector('.soql-editor');
        const shell = this.template.querySelector('.soql-editor-shell');
        const marker = this.template.querySelector('[data-role="caret-marker"]');
        const ghostEl = this.template.querySelector('.soql-inline-ghost.mode-floating');
        if (!textarea || !marker || !ghostEl) return;

        const shellRect = shell ? shell.getBoundingClientRect() : null;
        const markerRect = marker.getBoundingClientRect();
        const useViewportRects = Boolean(shellRect && shellRect.width > 0 && markerRect.height > 0);

        const coords = computeInlineGhostCoords({
            mode: preview.mode,
            caretLeft: useViewportRects ? markerRect.left - shellRect.left : marker.offsetLeft || 0,
            caretTop: useViewportRects ? markerRect.top - shellRect.top : marker.offsetTop || 0,
            lineHeight: useViewportRects ? markerRect.height : marker.offsetHeight || 20,
            editorWidth: textarea.clientWidth || 400,
            editorHeight: textarea.clientHeight || 120,
            scrollLeft: useViewportRects ? 0 : textarea.scrollLeft || 0,
            scrollTop: useViewportRects ? 0 : textarea.scrollTop || 0,
            chipHeight: ghostEl.offsetHeight || 26
        });
        ghostEl.style.left = `${coords.left}px`;
        ghostEl.style.top = `${coords.top}px`;
        ghostEl.style.maxWidth = `${coords.maxWidth}px`;
        ghostEl.style.visibility = coords.visible ? 'visible' : 'hidden';
    }

    get editorDelimiterStatus() {
        return validateQueryDelimiters(this.queryText);
    }

    get delimiterWarning() {
        return this.editorDelimiterStatus.warning;
    }

    get editorLineColLabel() {
        const { line, col } = computeCursorLineCol(this.queryText, this.cursorPosition);
        return `Ln ${line}, Col ${col}`;
    }

    get activeQueryModeLabel() {
        return this.isSoslMode || /^\s*FIND\b/i.test(this.queryText || '') ? 'SOSL' : 'SOQL';
    }

    syncActiveTabFromObject() {
        const nextObj = extractFromObject(this.queryText);
        if (!nextObj) {
            if (this.activeTabFromObject !== '') {
                this.activeTabFromObject = '';
            }
            return;
        }
        const objects = this.getIndexedObjects();
        if (objects.length > 0) {
            const beforeCursor = (this.queryText || '').slice(0, this.cursorPosition);
            if (/\bFROM\s+[a-zA-Z0-9_]+$/i.test(beforeCursor)) {
                const lower = nextObj.toLowerCase();
                if (!objects.some((o) => o && o._nameLower === lower)) {
                    return;
                }
            }
        }
        if (nextObj !== this.activeTabFromObject) {
            this.activeTabFromObject = nextObj;
        }
    }

    clearAutocompleteTimer() {
        if (this._autocompleteTimer) {
            clearTimeout(this._autocompleteTimer);
            this._autocompleteTimer = null;
        }
        this.isAutocompletePending = false;
    }

    scheduleSoqlAutocomplete(delayMs) {
        this.clearAutocompleteTimer();
        let resolvedDelay = delayMs;
        if (resolvedDelay === undefined) {
            const beforeCursor = (this.queryText || '').slice(0, this.cursorPosition);
            const isTypingFromObject = /\bFROM\s+[a-zA-Z0-9_]*$/i.test(beforeCursor);
            resolvedDelay = isTypingFromObject ? AUTOCOMPLETE_DEBOUNCE_MS : FAST_AUTOCOMPLETE_DEBOUNCE_MS;
        }
        this.isAutocompletePending = true;
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._autocompleteTimer = setTimeout(() => {
            this._autocompleteTimer = null;
            this.isAutocompletePending = false;
            this.syncActiveTabFromObject();
            this.runSoqlAutocomplete(this.queryText, this.cursorPosition, this.cursorEnd);
        }, resolvedDelay);
    }

    handleSoqlEditorInput(event) {
        this.queryText = event.target.value;
        this.cursorPosition = event.target.selectionStart || 0;
        this.cursorEnd = event.target.selectionEnd !== undefined ? event.target.selectionEnd : this.cursorPosition;
        this.isInlineGhostOpen = Boolean((this.queryText || '').trim());
        this._pendingTabAccept = null;
        this.scheduleSoqlAutocomplete();
    }

    handleSoqlEditorCursorMove(event) {
        const nextStart = event.target.selectionStart || 0;
        const nextEnd = event.target.selectionEnd !== undefined ? event.target.selectionEnd : nextStart;
        if (
            nextStart === this.cursorPosition &&
            nextEnd === this.cursorEnd &&
            this.autocompleteSuggestions.length > 0
        ) {
            return;
        }
        this.cursorPosition = nextStart;
        this.cursorEnd = nextEnd;
        this._pendingTabAccept = null;
        this.scheduleSoqlAutocomplete();
    }

    handleSoqlEditorScroll() {
        this.syncEditorMirrorScrollAndWidth();
        if (this.showFloatingGhost) {
            this.syncInlineGhostPosition();
        }
    }

    handleSoqlEditorBlur() {
        this.isInlineGhostOpen = false;
        this._pendingTabAccept = null;
    }

    handleSoqlEditorKeyUp(event) {
        if (
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
        ) {
            if (event.altKey || this._ignoreNextArrowKeyUp) {
                this._ignoreNextArrowKeyUp = false;
                return;
            }
            const nextStart = event.target.selectionStart || 0;
            const nextEnd = event.target.selectionEnd !== undefined ? event.target.selectionEnd : nextStart;
            if (nextStart === this.cursorPosition && nextEnd === this.cursorEnd) {
                return;
            }
            this.cursorPosition = nextStart;
            this.cursorEnd = nextEnd;
            this._pendingTabAccept = null;
            this.scheduleSoqlAutocomplete();
        }
    }

    handleSoqlEditorKeyDown(event) {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            this.isInlineGhostOpen = false;
            this._pendingTabAccept = null;
            this.clearAutocompleteTimer();
            this.syncActiveTabFromObject();
            this.handleExecuteQuery();
            return;
        }
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && String(event.key || '').toLowerCase() === 'f') {
            event.preventDefault();
            this.handleFormatSoql();
            return;
        }
        if (event.ctrlKey && event.code === 'Space') {
            event.preventDefault();
            this.clearAutocompleteTimer();
            this.syncActiveTabFromObject();
            this.cursorPosition = event.target.selectionStart || 0;
            this.cursorEnd = event.target.selectionEnd !== undefined ? event.target.selectionEnd : this.cursorPosition;
            this.isInlineGhostOpen = true;
            this._pendingTabAccept = null;
            this.runSoqlAutocomplete(this.queryText, this.cursorPosition, this.cursorEnd);
            return;
        }
        if (event.key === 'Escape' && this.isInlineGhostOpen) {
            event.preventDefault();
            this.isInlineGhostOpen = false;
            this._pendingTabAccept = null;
            return;
        }
        if (event.altKey && !event.ctrlKey && !event.metaKey && this.autocompleteSuggestions.length > 0) {
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                this.clearAutocompleteTimer();
                this._autocompleteSeq += 1;
                this._ignoreNextArrowKeyUp = true;
                this.isInlineGhostOpen = true;
                this.focusedSuggestionIndex = (this.focusedSuggestionIndex + 1) % this.autocompleteSuggestions.length;
                return;
            }
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                this.clearAutocompleteTimer();
                this._autocompleteSeq += 1;
                this._ignoreNextArrowKeyUp = true;
                this.isInlineGhostOpen = true;
                this.focusedSuggestionIndex =
                    (this.focusedSuggestionIndex - 1 + this.autocompleteSuggestions.length) %
                    this.autocompleteSuggestions.length;
                return;
            }
        }
        if (event.key === 'Tab' && !event.shiftKey) {
            const liveText = event.target.value !== undefined ? event.target.value : this.queryText;
            const liveStart = event.target.selectionStart || 0;
            const liveEnd = event.target.selectionEnd !== undefined ? event.target.selectionEnd : liveStart;
            if (this._autocompleteTimer) {
                this.clearAutocompleteTimer();
                this.syncActiveTabFromObject();
                this.queryText = liveText;
                this.cursorPosition = liveStart;
                this.cursorEnd = liveEnd;
                this.runSoqlAutocomplete(liveText, liveStart, liveEnd);
                const runSeq = this._autocompleteSeq;
                if (this._lastCompletedAutocompleteSeq !== runSeq) {
                    event.preventDefault();
                    this._pendingTabAccept = {
                        seq: runSeq,
                        expectedQuery: liveText,
                        expectedCursor: liveStart
                    };
                    return;
                }
            }
            if (this.autocompleteSuggestions.length > 0) {
                const targetIdx =
                    this.focusedSuggestionIndex >= 0 &&
                    this.focusedSuggestionIndex < this.autocompleteSuggestions.length
                        ? this.focusedSuggestionIndex
                        : 0;
                const top = this.autocompleteSuggestions[targetIdx];
                if (
                    this.isInlineGhostOpen ||
                    this.autocompleteToken ||
                    top.kind === 'value' ||
                    top.kind === 'operator'
                ) {
                    event.preventDefault();
                    this.cursorPosition = liveStart;
                    this.cursorEnd = liveEnd;
                    this.applyAutocompleteSuggestion(top);
                    return;
                }
            }
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            this.isInlineGhostOpen = false;
            this._pendingTabAccept = null;
        }
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
            const liveText = event.target.value !== undefined ? event.target.value : this.queryText;
            const liveStart = typeof event.target.selectionStart === 'number' ? event.target.selectionStart : 0;
            const liveEnd = typeof event.target.selectionEnd === 'number' ? event.target.selectionEnd : liveStart;
            const edit = applyEditorKeyEdit(liveText, liveStart, liveEnd, event.key);
            if (edit) {
                event.preventDefault();
                this.queryText = edit.value;
                this.cursorPosition = edit.selectionStart;
                this.cursorEnd = edit.selectionEnd;
                this.syncSoqlTextareaDom(edit.selectionStart, edit.selectionEnd);
                this.scheduleSoqlAutocomplete();
            }
        }
    }

    handleSuggestionMouseDown(event) {
        event.preventDefault();
    }

    runSoqlAutocomplete(soql, cursorPos, cursorEnd = cursorPos) {
        this.clearAutocompleteTimer();
        if (typeof this.getObjectDescribeFn !== 'function') {
            return Promise.resolve();
        }
        const seq = ++this._autocompleteSeq;
        return updateSoqlAutocomplete(soql, cursorPos, cursorEnd, {
            allObjectsList: this.getIndexedObjects(),
            currentUser: { id: (this.orgInfo && this.orgInfo.userId) || USER_ID, username: this.orgInfo?.username },
            getObjectDescribe: (name) => this.getObjectDescribeFn(name, { useToolingApi: this.useToolingApi }),
            isCurrent: () => seq === this._autocompleteSeq,
            updateState: (changes) => {
                if (changes && Object.prototype.hasOwnProperty.call(changes, 'autocompleteSuggestions')) {
                    this.focusedSuggestionIndex = 0;
                    this._lastCompletedAutocompleteSeq = seq;
                }
                Object.assign(this, changes);
            }
        }).then(() => {
            if (this._pendingTabAccept && this._pendingTabAccept.seq === seq) {
                const pending = this._pendingTabAccept;
                this._pendingTabAccept = null;
                if (
                    seq === this._autocompleteSeq &&
                    this.queryText === pending.expectedQuery &&
                    this.cursorPosition === pending.expectedCursor &&
                    this.autocompleteSuggestions.length > 0
                ) {
                    this.applyAutocompleteSuggestion(this.autocompleteSuggestions[0]);
                }
            }
        });
    }

    handleInsertAutocompleteSuggestion(event) {
        const sugKey = event.currentTarget.dataset.key;
        const sug = this.autocompleteSuggestions.find((s) => s.key === sugKey);
        if (sug) {
            this.applyAutocompleteSuggestion(sug);
            return;
        }
        const fallbackToken = event.currentTarget.dataset.token;
        if (fallbackToken) {
            this.applyAutocompleteSuggestion(
                makeSuggestion({
                    key: 'fallback',
                    displayText: fallbackToken,
                    insertValue: fallbackToken,
                    badge: '',
                    tooltip: '',
                    replaceStart: this.cursorPosition,
                    replaceEnd: this.cursorEnd
                })
            );
        }
    }

    applyAutocompleteSuggestion(sug) {
        const soql = this.queryText || '';
        const textarea = this.template.querySelector('.soql-editor');
        const liveStart =
            textarea && typeof textarea.selectionStart === 'number' ? textarea.selectionStart : this.cursorPosition;
        const liveEnd = textarea && typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : this.cursorEnd;

        let start = typeof sug.replaceStart === 'number' ? sug.replaceStart : liveStart;
        let end = typeof sug.replaceEnd === 'number' ? sug.replaceEnd : liveEnd;
        start = Math.max(0, Math.min(start, soql.length));
        end = Math.max(start, Math.min(end, soql.length));

        const before = soql.slice(0, start);
        const after = soql.slice(end);
        const insertText = sug.insertValue;
        let prefix = '';
        let suffix = '';

        if (sug.isSelectField) {
            const beforeTrimEnd = before.trimEnd();
            const endsWithSelectOrComma =
                /(?:^|[\s(])SELECT$/i.test(beforeTrimEnd) || beforeTrimEnd.endsWith(',') || beforeTrimEnd.endsWith('(');
            if (beforeTrimEnd.length > 0 && !endsWithSelectOrComma) {
                prefix = ', ';
            } else if (before.length > 0 && !/[\s(]$/.test(before)) {
                prefix = ' ';
            }

            const afterTrimStart = after.trimStart();
            const startsWithKeywordOrDelim =
                afterTrimStart.length === 0 ||
                afterTrimStart.startsWith(',') ||
                afterTrimStart.startsWith(')') ||
                /^FROM\b/i.test(afterTrimStart);
            if (!startsWithKeywordOrDelim) {
                suffix = ', ';
            } else if (/^FROM\b/i.test(after)) {
                suffix = ' ';
            }
        } else if (sug.listNeedsComma) {
            prefix = ', ';
        } else if (before.length > 0 && /[a-zA-Z0-9_']$/.test(before) && /^[a-zA-Z0-9_=!<>']/.test(insertText)) {
            prefix = ' ';
        }

        const insertedBlock = prefix + insertText + suffix;
        const newQuery = before + insertedBlock + after;
        const newCursor =
            typeof sug.cursorOffset === 'number'
                ? before.length + prefix.length + sug.cursorOffset
                : before.length + prefix.length + insertText.length;

        const shouldChain =
            Boolean(sug.insertValue && (sug.insertValue.endsWith('.') || sug.insertValue.endsWith(' '))) ||
            typeof sug.cursorOffset === 'number' ||
            Boolean(sug.listNeedsComma);

        this.isInlineGhostOpen = shouldChain;
        this._pendingTabAccept = null;
        this.queryText = newQuery;
        this.cursorPosition = newCursor;
        this.cursorEnd = newCursor;
        this.syncSoqlTextareaDom(newCursor);
        this.runSoqlAutocomplete(this.queryText, newCursor, newCursor);
    }

    syncSoqlTextareaDom(targetCursorPos, targetCursorEnd = targetCursorPos) {
        this.syncActiveTabFromObject();
        this._syncTextareaDom = true;
        const textarea = this.template.querySelector('.soql-editor');
        if (textarea) {
            textarea.value = this.queryText || '';
            this._syncTextareaDom = false;
            if (typeof targetCursorPos === 'number') {
                textarea.focus();
                textarea.setSelectionRange(targetCursorPos, targetCursorEnd);
            }
        }
    }

    // --- Macros: FIELDS(ALL), Custom Fields, Format SOQL ---

    async handleExpandFieldsAllMacro() {
        const { activeQueryTabId, queryText, useToolingApi } = this;
        const projection = readSoqlProjection(queryText);
        const objectName = projection?.objectName || this.detectedFromObject || 'Account';
        try {
            const fields = await this.getFieldsAllExpansion(objectName, useToolingApi);
            if (activeQueryTabId !== this.activeQueryTabId || queryText !== this.queryText) return;

            if (projection?.fieldsAll.length) {
                this.queryText = replaceFieldsAll(queryText, projection, fields);
            } else if (projection) {
                this.queryText =
                    queryText.slice(0, projection.start) + fields.join(', ') + ' ' + queryText.slice(projection.end);
            } else {
                this.queryText = `SELECT ${fields.join(', ')} FROM ${objectName} LIMIT 50`;
            }
            this.syncSoqlTextareaDom();
        } catch (err) {
            if (activeQueryTabId === this.activeQueryTabId && queryText === this.queryText) {
                const message = `${err.message || err} Use a bounded query or select fields explicitly.`;
                this.showToast('FIELDS(ALL) Expansion Failed', message, 'warning');
            }
        }
    }

    async handleInsertAllCustomFieldsMacro() {
        if (typeof this.getObjectDescribeFn !== 'function') return;
        const obj = extractFromObject(this.queryText) || this.detectedFromObject || 'Account';
        try {
            const desc = await this.getObjectDescribeFn(obj, { useToolingApi: this.useToolingApi });
            if (!desc || !desc.fields) return;
            const customFields = desc.fields
                .filter((f) => f.custom && f.type !== 'address' && f.type !== 'location' && f.type !== 'base64')
                .slice(0, 130)
                .map((f) => f.name);
            const list = ['Id', ...(desc.fields.some((f) => f.name === 'Name') ? ['Name'] : []), ...customFields];
            this.replaceSelectClauseWithFields(list, obj);
        } catch (err) {
            this.showToast('Describe Error', err.message || String(err), 'warning');
        }
    }

    replaceSelectClauseWithFields(fieldList, fallbackObj) {
        const match = this.queryText.match(/^\s*SELECT\s+([\s\S]+?)\s+FROM\s+([\s\S]+)$/i);
        if (match) {
            this.queryText = `SELECT ${fieldList.join(', ')} FROM ${match[2]}`;
        } else {
            this.queryText = `SELECT ${fieldList.join(', ')} FROM ${fallbackObj} LIMIT 50`;
        }
        this.syncSoqlTextareaDom();
    }

    handleFormatSoql() {
        const formatted = formatSoqlOrSoslQuery(this.queryText);
        if (!formatted) return;
        this.isInlineGhostOpen = false;
        this._pendingTabAccept = null;
        this.queryText = formatted;
        this.syncSoqlTextareaDom();
        this.runSoqlAutocomplete(this.queryText, this.cursorPosition, this.cursorEnd);
    }

    handleCopyQueryText() {
        const q = (this.queryText || '').trim();
        if (!q) {
            this.showToast('Empty Query', 'Type a SOQL or SOSL query before copying.', 'info');
            return;
        }
        copyTextToClipboard(q).then(() => {
            this.showToast('Copied', 'Query copied to clipboard!', 'success');
        });
    }

    handleClearQueryEditor() {
        this.isInlineGhostOpen = false;
        this._pendingTabAccept = null;
        this.queryText = '';
        this.cursorPosition = 0;
        this.cursorEnd = 0;
        this.detectedFromObject = '';
        this.activeTabFromObject = '';
        this.syncSoqlTextareaDom(0, 0);
        this.runSoqlAutocomplete('', 0, 0);
    }

    handleQuoteSelectionAsInList() {
        const soql = this.queryText || '';
        const textarea = this.template.querySelector('.soql-editor');
        const start =
            textarea && typeof textarea.selectionStart === 'number' ? textarea.selectionStart : this.cursorPosition;
        const end = textarea && typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : this.cursorEnd;
        if (end <= start) {
            this.showToast(
                'No Selection',
                'Select values or IDs in the editor first to wrap them as a SOQL IN (...) list.',
                'info'
            );
            return;
        }
        const formattedList = formatValuesAsSoqlInList(soql.slice(start, end));
        if (!formattedList) {
            this.showToast('Empty Selection', 'Selected text has no non-empty values to quote.', 'info');
            return;
        }
        this.queryText = soql.slice(0, start) + formattedList + soql.slice(end);
        const newCursor = start + formattedList.length;
        this.cursorPosition = newCursor;
        this.cursorEnd = newCursor;
        this.syncSoqlTextareaDom(newCursor, newCursor);
        this.runSoqlAutocomplete(this.queryText, newCursor, newCursor);
    }

    handleConvertToCountQuery() {
        const raw = (this.queryText || '').trim();
        const projection = readSoqlProjection(raw);
        if (projection) {
            this.queryText = `SELECT COUNT() ${raw.slice(projection.end)}`;
        } else {
            const match = raw.match(/^\s*SELECT\s+[\s\S]+?\s+FROM\s+([\s\S]+)$/i);
            if (match) {
                this.queryText = `SELECT COUNT() FROM ${match[1]}`;
            } else {
                this.queryText = `SELECT COUNT() FROM ${this.detectedFromObject || 'Account'}`;
            }
        }
        const pos = this.queryText.length;
        this.cursorPosition = pos;
        this.cursorEnd = pos;
        this.syncSoqlTextareaDom(pos, pos);
        this.runSoqlAutocomplete(this.queryText, pos, pos);
    }

    handleInsertSoslTemplate() {
        const template = 'FIND {SearchTerm} IN ALL FIELDS RETURNING Account(Id, Name), Contact(Id, Name, Email)';
        this.isSoslMode = true;
        this.queryText = template;
        const termStart = template.indexOf('SearchTerm');
        const termEnd = termStart + 'SearchTerm'.length;
        this.cursorPosition = termStart;
        this.cursorEnd = termEnd;
        this.syncSoqlTextareaDom(termStart, termEnd);
    }

    // --- Query Execution & Query Plan ---

    get soqlMacroMenuItems() {
        return [
            {
                id: 'expand-all',
                label: 'Expand FIELDS(ALL)',
                description: 'Insert all accessible fields on FROM SObject',
                iconName: 'utility:rows'
            },
            {
                id: 'select-custom',
                label: 'Select All Custom (__c)',
                description: 'Insert all custom fields on FROM SObject',
                iconName: 'utility:custom_apps'
            },
            {
                id: 'quote-in-list',
                label: 'Quote Selection as IN (...)',
                description: "Convert selected lines or comma values into ('a', 'b')",
                iconName: 'utility:list',
                dividerBefore: true
            },
            {
                id: 'toggle-count',
                label: 'Convert to SELECT COUNT()',
                description: 'Replace selected columns with COUNT()',
                iconName: 'utility:number_input'
            },
            {
                id: 'insert-sosl',
                label: 'Insert SOSL Template',
                description: 'Switch to FIND {...} IN ALL FIELDS RETURNING template',
                iconName: 'utility:search'
            }
        ];
    }

    get soqlExportMenuItems() {
        return [
            { id: 'copy-excel', label: 'Copy Excel (TSV)', iconName: 'utility:copy' },
            { id: 'copy-csv', label: 'Copy CSV', iconName: 'utility:copy' },
            { id: 'copy-json', label: 'Copy JSON', iconName: 'utility:copy' },
            { id: 'copy-ids-in', label: 'Copy IDs as SOQL IN (...)', iconName: 'utility:filterList' },
            { id: 'download-csv', label: 'Download CSV', iconName: 'utility:table', dividerBefore: true },
            { id: 'download-json', label: 'Download JSON', iconName: 'utility:download' },
            {
                id: 'send-to-import',
                label: 'Send to Data Import',
                iconName: 'utility:upload',
                dividerBefore: true
            }
        ];
    }

    handleSoqlMacroMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'expand-all') {
            this.handleExpandFieldsAllMacro();
        } else if (actionId === 'select-custom') {
            this.handleInsertAllCustomFieldsMacro();
        } else if (actionId === 'quote-in-list') {
            this.handleQuoteSelectionAsInList();
        } else if (actionId === 'toggle-count') {
            this.handleConvertToCountQuery();
        } else if (actionId === 'insert-sosl') {
            this.handleInsertSoslTemplate();
        }
    }

    handleSoqlExportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'copy-excel') {
            this.handleCopyQueryTable();
        } else if (actionId === 'copy-csv') {
            this.handleCopyQueryCsv();
        } else if (actionId === 'copy-json') {
            this.handleCopyQueryJson();
        } else if (actionId === 'copy-ids-in') {
            this.handleCopyIdsAsInClause();
        } else if (actionId === 'download-csv') {
            this.handleExportQueryCsv();
        } else if (actionId === 'download-json') {
            this.handleExportQueryJson();
        } else if (actionId === 'send-to-import') {
            this.handleSendQueryResultsToImport();
        }
    }

    get chipQueryAllClass() {
        return `oc-btn oc-btn-toggle ${this.includeDeletedRecords ? 'active' : ''}`;
    }

    get chipToolingQueryClass() {
        return `oc-btn oc-btn-toggle ${this.useToolingApi ? 'active' : ''}`;
    }

    get chipSoslModeClass() {
        return `oc-btn oc-btn-toggle ${this.isSoslMode ? 'active' : ''}`;
    }

    get chipAutoFetchAllClass() {
        return `oc-btn oc-btn-toggle ${this.autoFetchAll ? 'active' : ''}`;
    }

    get chipGridEditModeClass() {
        return `oc-btn oc-btn-toggle ${!this.readOnlyMode && this.gridInlineEditMode ? 'active' : ''}`;
    }

    get chipColumnFiltersClass() {
        return `oc-btn oc-btn-toggle ${this.showColumnFilters ? 'active' : ''}`;
    }

    get gridInlineEditLabel() {
        if (this.readOnlyMode) return 'Grid Inline Edit: Locked';
        return this.gridInlineEditMode ? 'Grid Inline Edit: ON' : 'Grid Inline Edit: OFF';
    }

    get deleteBtnTitle() {
        return this.readOnlyMode ? 'Locked while Read-Only Safe Mode is active' : 'Delete this record via REST DELETE';
    }

    get isSaveGridDisabled() {
        return this.isSavingGridEdits || this.readOnlyMode;
    }

    get showSafeModeGridWarning() {
        return this.readOnlyMode && (this.gridInlineEditMode || this.hasDirtyGridEdits);
    }

    get soqlBatchRecordIds() {
        const rows = this.getAllFilteredExportRows();
        const ids = [];
        for (let i = 0; i < rows.length && ids.length < 200; i++) {
            const rid = rows[i]?._recordId;
            if (rid && isValidSalesforceId(rid)) {
                ids.push(to18CharId(rid));
            }
        }
        return ids;
    }

    get canOpenFormulaPlayground() {
        return (
            this.hasQueryResults &&
            !this.useToolingApi &&
            !this.isSoslMode &&
            Boolean(this.detectedFromObject) &&
            this.soqlBatchRecordIds.length > 0
        );
    }

    get formulaPlaygroundBtnLabel() {
        return this.isFormulaPlaygroundOpen ? 'Hide Formula Playground' : 'Formula Playground';
    }

    get isSimulateGridDisabled() {
        return this.isSimulatingGrid || this.isSavingGridEdits || !this.hasDirtyGridEdits;
    }

    handleToggleQueryAll() {
        this.includeDeletedRecords = !this.includeDeletedRecords;
    }

    handleToggleToolingQuery() {
        this.useToolingApi = !this.useToolingApi;
    }

    handleToggleAutoFetchAll() {
        this.autoFetchAll = !this.autoFetchAll;
    }

    handleToggleGridInlineEdit() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to edit rows.', 'warning');
            return;
        }
        this.gridInlineEditMode = !this.gridInlineEditMode;
        if (this.gridInlineEditMode) {
            this.loadGridDescribeMetadata(this.queryRows, this.detectedFromObject, this.useToolingApi);
        }
    }

    async loadGridDescribeMetadata(rows, fallbackObjectName, useToolingApi = false) {
        if (typeof this.getObjectDescribeFn !== 'function') return;
        const objectNames = new Set();
        (Array.isArray(rows) ? rows : []).forEach((r) => {
            if (r && r._sobjectType) {
                objectNames.add(r._sobjectType);
            }
        });
        if (objectNames.size === 0 && fallbackObjectName) {
            objectNames.add(fallbackObjectName);
        }
        const pending = Array.from(objectNames).filter(
            (name) => name && !Object.prototype.hasOwnProperty.call(this.gridFieldMetaByObject, name)
        );
        if (pending.length === 0) return;

        const updates = {};
        await Promise.all(
            pending.map(async (objectName) => {
                try {
                    const desc = await this.getObjectDescribeFn(objectName, { useToolingApi });
                    if (!desc || !Array.isArray(desc.fields)) return;
                    const byLower = {};
                    desc.fields.forEach((f) => {
                        if (!f || !f.name) return;
                        byLower[f.name.toLowerCase()] = {
                            name: f.name,
                            label: f.label || f.name,
                            type: f.type || 'string',
                            updateable: f.updateable,
                            nillable: f.nillable,
                            calculated: Boolean(f.calculated),
                            picklistValues: Array.isArray(f.picklistValues) ? f.picklistValues : []
                        };
                    });
                    updates[objectName] = byLower;
                } catch {
                    // Gracefully fall back to plain text editing when describe is unavailable
                }
            })
        );
        if (Object.keys(updates).length > 0) {
            this.gridFieldMetaByObject = {
                ...this.gridFieldMetaByObject,
                ...updates
            };
        }
    }

    getGridFieldMeta(sobjectType, colName) {
        if (!colName || colName.includes('.')) return null;
        const objName = sobjectType || this.detectedFromObject;
        if (!objName) return null;
        const objMap = this.gridFieldMetaByObject[objName];
        if (!objMap) return null;
        return objMap[colName.toLowerCase()] || null;
    }

    handleToggleColumnFilters() {
        this.showColumnFilters = !this.showColumnFilters;
    }

    handleToggleSoslMode() {
        this.isSoslMode = !this.isSoslMode;
        if (this.isSoslMode && !this.queryText.trim().toUpperCase().startsWith('FIND')) {
            this.queryText = 'FIND {Test} IN ALL FIELDS RETURNING Account(Id, Name), Contact(Id, Name, Email)';
            this.syncSoqlTextareaDom();
        }
    }

    handleStopBatchFetch() {
        if (this.canStopBatchFetch) {
            this.updateQueryTab(this.activeQueryTabId, { stopRequested: true });
        }
    }

    async getFieldsAllExpansion(objectName, useToolingApi) {
        if (typeof this.getObjectDescribeFn !== 'function') {
            throw new Error('Describe service is unavailable.');
        }
        const desc = await this.getObjectDescribeFn(objectName, { useToolingApi, allowUiFallback: false });
        if (!desc?.fields?.length || desc.fields.some((field) => !field.name)) {
            throw new Error(`Salesforce did not return a complete field list for ${objectName}.`);
        }
        return desc.fields.map((field) => field.name);
    }

    async requestSoql(endpoint, query, tabId, useToolingApi) {
        try {
            return { response: await this.restRequestFn(endpoint + encodeURIComponent(query)), query };
        } catch (err) {
            if (!/SOQL FIELDS function must have a LIMIT of at most 200/i.test(err.message)) throw err;
            const projection = readSoqlProjection(query);
            if (!projection?.fieldsAll.length) throw err;
            if (!this.queryTabs.some((tab) => tab.id === tabId)) return null;

            try {
                const fields = await this.getFieldsAllExpansion(projection.objectName, useToolingApi);
                const expanded = replaceFieldsAll(query, projection, fields);
                if (!this.queryTabs.some((tab) => tab.id === tabId)) return null;
                return { response: await this.restRequestFn(endpoint + encodeURIComponent(expanded)), query: expanded };
            } catch (expansionError) {
                throw new Error(
                    `Could not run the full FIELDS(ALL) expansion. Bound the query or select fields explicitly. Salesforce detail: ${expansionError.message || expansionError}`
                );
            }
        }
    }

    async handleExecuteQuery() {
        if (typeof this.restRequestFn !== 'function') return;
        const {
            activeQueryTabId: tabId,
            queryText,
            isSoslMode,
            useToolingApi,
            includeDeletedRecords,
            autoFetchAll
        } = this;
        const rawInput = (queryText || '').trim();
        if (!rawInput || this.isRunningQuery) return;
        this.isInlineGhostOpen = false;
        this._pendingTabAccept = null;
        this.syncCurrentQueryTabState();
        const isFind = isSoslMode || /^FIND\b/i.test(rawInput);
        this.beginTabLoading(tabId, { isFetchingAll: autoFetchAll && !isFind, stopRequested: false });
        this.updateQueryTabResults(tabId, { queryError: '', nextRecordsUrl: '' });
        this.queryRowFilter = '';
        this.columnFilters = {};
        this.dirtyGridEdits = {};
        this.activeSubqueryTitle = '';
        this.activeSubqueryRows = [];

        try {
            let result;
            if (isFind) {
                result = {
                    response: await this.restRequestFn(`/search/?q=${encodeURIComponent(rawInput)}`),
                    query: rawInput
                };
            } else if (useToolingApi) {
                result = await this.requestSoql('/tooling/query/?q=', rawInput, tabId, useToolingApi);
            } else {
                const endpoint = includeDeletedRecords ? '/queryAll/?q=' : '/query/?q=';
                result = await this.requestSoql(endpoint, rawInput, tabId, useToolingApi);
            }
            if (!result || !this.queryTabs.some((tab) => tab.id === tabId)) return;

            const { response, query } = result;
            const body = response?.body || {};
            const records = isFind
                ? Array.isArray(body.searchRecords)
                    ? body.searchRecords
                    : Array.isArray(body)
                      ? body
                      : []
                : body.records || [];
            const resultObjectName = extractFromObject(maskQuotedStrings(query)) || 'Account';
            const grid = buildQueryGrid(records, { query, resultObjectName, isFind });

            this.saveQueryToHistory(rawInput);
            this.updateQueryTab(tabId, { resultObjectName });
            this.updateQueryTabResults(tabId, {
                ...grid,
                queryTotalSize: isFind ? records.length : (body.totalSize ?? records.length),
                queryDurationMs: response?.durationMs || 0,
                nextRecordsUrl: isFind ? '' : body.nextRecordsUrl || ''
            });
            this.loadGridDescribeMetadata(grid.queryRows, resultObjectName, useToolingApi);
            if (autoFetchAll && !isFind) {
                await this.fetchRemainingBatches(tabId);
            }
        } catch (err) {
            this.updateQueryTabResults(tabId, { queryError: err.message || String(err) });
        } finally {
            this.endTabLoading(tabId, { isFetchingAll: false });
        }
    }

    handleLoadNextBatch() {
        return this.loadQueryPages(false);
    }

    handleFetchAllRemainingBatches() {
        return this.loadQueryPages(true);
    }

    async loadQueryPages(fetchAll) {
        if (!this.nextRecordsUrl || this.isRunningQuery || typeof this.restRequestFn !== 'function') return;
        const tabId = this.activeQueryTabId;
        this.syncCurrentQueryTabState();
        this.beginTabLoading(tabId, { isFetchingAll: fetchAll, stopRequested: false });
        this.updateQueryTabResults(tabId, { queryError: '' });
        try {
            if (fetchAll) {
                await this.fetchRemainingBatches(tabId);
            } else {
                await this.fetchQueryPage(tabId, this.nextRecordsUrl);
            }
        } catch (err) {
            this.updateQueryTabResults(tabId, { queryError: err.message || String(err) });
        } finally {
            this.endTabLoading(tabId, { isFetchingAll: false });
        }
    }

    async fetchRemainingBatches(tabId) {
        const MAX_ROWS_CAP = 25000;
        let tab = this.queryTabs.find((item) => item.id === tabId);
        while (tab?.nextRecordsUrl && !tab.stopRequested && tab.queryRows.length < MAX_ROWS_CAP) {
            // eslint-disable-next-line no-await-in-loop
            await this.fetchQueryPage(tabId, tab.nextRecordsUrl);
            tab = this.queryTabs.find((item) => item.id === tabId);
        }
    }

    async fetchQueryPage(tabId, cursor) {
        const response = await this.restRequestFn(cursor);
        if (tabId === this.activeQueryTabId) this.syncCurrentQueryTabState();
        const tab = this.queryTabs.find((item) => item.id === tabId);
        if (!tab) return;

        const body = response?.body || {};
        const grid = buildQueryGrid(body.records || [], tab);
        this.updateQueryTabResults(tabId, { ...grid, nextRecordsUrl: body.nextRecordsUrl || '' });
    }

    async handleRunQueryPlan() {
        if (typeof this.restRequestFn !== 'function') return;
        const { activeQueryTabId: tabId, queryText } = this;
        const rawQuery = (queryText || '').trim();
        if (!rawQuery || this.isRunningQuery) return;
        this.syncCurrentQueryTabState();
        this.beginTabLoading(tabId);
        this.updateQueryTabResults(tabId, { queryError: '' });
        try {
            const result = await this.requestSoql('/query/?explain=', rawQuery, tabId, false);
            if (!result || !this.queryTabs.some((tab) => tab.id === tabId)) return;
            const plans = result.response?.body?.plans || [];
            const queryPlans = plans.map((p, idx) => {
                const cost = typeof p.relativeCost === 'number' ? p.relativeCost : 0;
                const notes = (p.notes || []).map((n) => n.description).join(' | ');
                return {
                    key: 'plan_' + idx,
                    leadingOperationType: p.leadingOperationType || 'Unknown',
                    opBadgeClass: p.leadingOperationType === 'TableScan' ? 'type-badge warn' : 'type-badge good',
                    sobjectType: p.sobjectType || '',
                    cardinality: p.cardinality !== undefined ? p.cardinality : 0,
                    sobjectCardinality: p.sobjectCardinality !== undefined ? p.sobjectCardinality : 0,
                    relativeCostFormatted: cost.toFixed(3),
                    costBadgeClass: cost > 1.0 ? 'type-badge warn' : 'type-badge good',
                    fieldsFormatted: (p.fields || []).join(', ') || '(None)',
                    notesFormatted: notes || 'Standard optimizer path'
                };
            });
            this.updateQueryTabResults(tabId, { queryPlans });
        } catch (err) {
            this.updateQueryTabResults(tabId, { queryError: 'Query Plan Error: ' + (err.message || String(err)) });
        } finally {
            this.endTabLoading(tabId);
        }
    }

    get hasQueryPlans() {
        return this.queryPlans && this.queryPlans.length > 0;
    }

    handleCloseQueryPlans() {
        this.queryPlans = [];
    }

    // --- Results Grid ---

    get hasQueryResults() {
        return this.queryColumns.length > 0;
    }

    get hasNextRecordsUrl() {
        return Boolean(this.nextRecordsUrl);
    }

    get querySortDirectionLabel() {
        return this.querySortAsc ? 'ASC' : 'DESC';
    }

    get computedQueryHeaders() {
        const primaryObj =
            (this.queryRows && this.queryRows[0] && this.queryRows[0]._sobjectType) || this.detectedFromObject;
        return this.queryColumns.map((col) => {
            let sortIndicator = '';
            if (this.querySortColumn === col) {
                sortIndicator = this.querySortAsc ? '▲' : '▼';
            }
            const fieldMeta = this.getGridFieldMeta(primaryObj, col);
            let headerTitle = 'Click to sort column';
            if (fieldMeta) {
                const typeStr = String(fieldMeta.type || 'string').toUpperCase();
                const roSuffix = fieldMeta.updateable === false ? ' • Read-only' : '';
                headerTitle = `${fieldMeta.label} (${fieldMeta.name}) • ${typeStr}${roSuffix} — Click to sort`;
            }
            return {
                col,
                sortIndicator,
                headerTitle,
                filterValue: this.columnFilters[col] || ''
            };
        });
    }

    get filteredQueryRows() {
        const list = this.getAllFilteredExportRows();
        const cache = this._filteredGridCache;
        if (
            cache &&
            cache.list === list &&
            cache.queryColumns === this.queryColumns &&
            cache.readOnlyMode === this.readOnlyMode &&
            cache.gridInlineEditMode === this.gridInlineEditMode &&
            cache.dirtyGridEdits === this.dirtyGridEdits &&
            cache.gridFieldMetaByObject === this.gridFieldMetaByObject &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }

        const canEditGrid = !this.readOnlyMode && this.gridInlineEditMode;
        const result = list.slice(0, 500).map((row) => {
            const recEdits =
                (row._recordId && this.dirtyGridEdits[row._recordId] && this.dirtyGridEdits[row._recordId].fields) ||
                {};
            const isRowDirty = Object.keys(recEdits).length > 0;

            return {
                ...row,
                _rowClass: isRowDirty ? 'row-dirty' : '',
                _cells: this.queryColumns.map((col) => {
                    const rawVal = row._rawFlat[col];
                    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);
                    const isSubquery = Boolean(row._subqueries && row._subqueries[col]);
                    const isTopLevelField =
                        !col.includes('.') &&
                        col !== 'Id' &&
                        col !== 'CreatedDate' &&
                        col !== 'LastModifiedDate' &&
                        col !== 'SystemModstamp' &&
                        !isSubquery;
                    const fieldMeta = isTopLevelField ? this.getGridFieldMeta(row._sobjectType, col) : null;
                    const isUpdateableByMeta = !fieldMeta || fieldMeta.updateable !== false;
                    const isEditableCell =
                        canEditGrid && Boolean(row._recordId) && isTopLevelField && isUpdateableByMeta;
                    const hasDraft = Object.prototype.hasOwnProperty.call(recEdits, col);
                    const rawDraft = hasDraft ? recEdits[col] : rawVal;
                    const draftValue = hasDraft
                        ? rawDraft === null || rawDraft === undefined
                            ? ''
                            : String(rawDraft)
                        : strVal;

                    const fieldType = fieldMeta ? fieldMeta.type : 'string';
                    const isBoolean = isEditableCell && fieldType === 'boolean';
                    const draftBoolValue = rawDraft === true || rawDraft === 'true';

                    const activePicklistValues =
                        isEditableCell && fieldType === 'picklist'
                            ? (fieldMeta.picklistValues || []).filter((p) => p && p.active !== false)
                            : [];
                    const isPicklist = isEditableCell && fieldType === 'picklist' && activePicklistValues.length > 0;
                    let picklistOptions = [];
                    if (isPicklist) {
                        const hasCurrentInActive =
                            !draftValue || activePicklistValues.some((p) => p.value === draftValue);
                        picklistOptions = activePicklistValues.map((p) => ({
                            value: p.value,
                            label: p.label && p.label !== p.value ? `${p.label} (${p.value})` : p.value,
                            selected: p.value === draftValue
                        }));
                        if (!hasCurrentInActive) {
                            picklistOptions = [
                                { value: draftValue, label: `${draftValue} (inactive)`, selected: true },
                                ...picklistOptions
                            ];
                        }
                    }

                    const isNillable = !fieldMeta || fieldMeta.nillable !== false;
                    const isDate = isEditableCell && fieldType === 'date';
                    const isNumber = isEditableCell && ['int', 'double', 'currency', 'percent'].includes(fieldType);
                    let inputTitle = '';
                    if (isEditableCell && fieldType === 'multipicklist' && fieldMeta.picklistValues.length > 0) {
                        const vals = fieldMeta.picklistValues
                            .filter((p) => p && p.active !== false)
                            .map((p) => p.value)
                            .slice(0, 12);
                        inputTitle = `Semicolon-separated values: ${vals.join('; ')}`;
                    }

                    const isLocalizedDateTime = !isSubquery && this.displayLocalTime && isIsoDateTimeString(strVal);
                    const displayValue = isLocalizedDateTime ? formatDateTimeForDisplay(strVal, true) : strVal;
                    const valueTitle = isLocalizedDateTime ? `Original UTC: ${strVal}` : '';

                    return {
                        col,
                        value: strVal,
                        displayValue,
                        valueTitle,
                        draftValue,
                        draftBoolValue,
                        isSubquery,
                        isEditableCell,
                        isBoolean,
                        isPicklist,
                        isNillable,
                        picklistOptions,
                        isDate,
                        isNumber,
                        inputTitle,
                        isRecordId: !isSubquery && isValidSalesforceId(strVal)
                    };
                })
            };
        });

        this._filteredGridCache = {
            list,
            queryColumns: this.queryColumns,
            readOnlyMode: this.readOnlyMode,
            gridInlineEditMode: this.gridInlineEditMode,
            dirtyGridEdits: this.dirtyGridEdits,
            gridFieldMetaByObject: this.gridFieldMetaByObject,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    get hasActiveGridFilters() {
        const hasGlobal = Boolean((this.queryRowFilter || '').trim());
        const hasCol = Object.values(this.columnFilters || {}).some((v) => v && v.trim() !== '');
        return hasGlobal || hasCol || Boolean(this.querySortColumn);
    }

    get isGridRowCapped() {
        return this.queryRows.length > 500;
    }

    handleClearGridFilters() {
        this.queryRowFilter = '';
        this.columnFilters = {};
        this.querySortColumn = '';
        this.querySortAsc = true;
    }

    handleQueryRowFilterChange(event) {
        this.queryRowFilter = event.target.value;
    }

    handleSortQueryColumn(event) {
        const col = event.currentTarget.dataset.col;
        if (!col) return;
        if (this.querySortColumn === col) {
            this.querySortAsc = !this.querySortAsc;
        } else {
            this.querySortColumn = col;
            this.querySortAsc = true;
        }
    }

    handleColumnFilterInput(event) {
        const col = event.target.dataset.col;
        const val = event.target.value;
        this.columnFilters = {
            ...this.columnFilters,
            [col]: val
        };
    }

    handleInspectRelatedId(event) {
        const targetId = event.currentTarget.dataset.id;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId: targetId } }));
    }

    handleOpenRecordSubtab(event) {
        event.stopPropagation();
        const targetId = event.currentTarget.dataset.id;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        this.dispatchEvent(new CustomEvent('opensubtab', { detail: { recordId: to18CharId(targetId) } }));
    }

    // --- Child Subquery Drawer ---

    get hasActiveSubqueryModal() {
        return this.activeSubqueryRows.length > 0;
    }

    handleOpenSubqueryModal(event) {
        const rowIndex = Number(event.currentTarget.dataset.rowindex);
        const col = event.currentTarget.dataset.col;
        const row = this.queryRows[rowIndex];
        if (!row || !row._subqueries || !row._subqueries[col]) return;

        const childRecs = row._subqueries[col];
        const flatChildren = childRecs.map((r) => {
            const out = {};
            flattenRecordWithSubqueries(r, '', out, {});
            return out;
        });

        const colSet = new Set();
        flatChildren.forEach((fc) => Object.keys(fc).forEach((k) => colSet.add(k)));
        const cols = Array.from(colSet);

        this.activeSubqueryTitle = `${col} (Parent: ${row._recordId || 'Row ' + row._rowNum})`;
        this.activeSubqueryCols = cols;
        this.activeSubqueryRows = flatChildren.map((fc, idx) => ({
            _key: 'subrow_' + idx,
            _raw: fc,
            _cells: cols.map((c) => {
                const v = fc[c] === undefined || fc[c] === null ? '' : String(fc[c]);
                const isLocalized = this.displayLocalTime && isIsoDateTimeString(v);
                return {
                    col: c,
                    value: v,
                    displayValue: isLocalized ? formatDateTimeForDisplay(v, true) : v,
                    valueTitle: isLocalized ? `Original UTC: ${v}` : '',
                    isRecordId: isValidSalesforceId(v)
                };
            })
        }));
    }

    handleCloseSubqueryModal() {
        this.activeSubqueryTitle = '';
        this.activeSubqueryCols = [];
        this.activeSubqueryRows = [];
    }

    handleCopySubqueryExcel() {
        const lines = [
            this.activeSubqueryCols.join('\t'),
            ...this.activeSubqueryRows.map((r) =>
                r._cells.map((c) => String(c.value || '').replace(/\t|\n/g, ' ')).join('\t')
            )
        ];
        copyTextToClipboard(lines.join('\n')).then(() => {
            this.showToast('Copied', `Copied ${this.activeSubqueryRows.length} child record(s) for Excel!`, 'success');
        });
    }

    // --- Inline Grid Editing & Row Delete ---

    handleGridCellEditInput(event) {
        const recId = event.target.dataset.recordid;
        const sobjectType = event.target.dataset.sobject || this.detectedFromObject || 'Account';
        const col = event.target.dataset.col;
        const val = event.target.value;
        this.stageGridCellEdit(recId, sobjectType, col, val);
    }

    handleGridCellCheckboxChange(event) {
        const recId = event.target.dataset.recordid;
        const sobjectType = event.target.dataset.sobject || this.detectedFromObject || 'Account';
        const col = event.target.dataset.col;
        const val = Boolean(event.target.checked);
        this.stageGridCellEdit(recId, sobjectType, col, val);
    }

    stageGridCellEdit(recId, sobjectType, col, val) {
        if (!recId || !col) return;

        const existing = this.dirtyGridEdits[recId] || { sobjectType, fields: {} };
        this.dirtyGridEdits = {
            ...this.dirtyGridEdits,
            [recId]: {
                sobjectType,
                fields: {
                    ...existing.fields,
                    [col]: val
                }
            }
        };
    }

    get dirtyGridRecordCount() {
        return Object.keys(this.dirtyGridEdits).length;
    }

    get hasDirtyGridEdits() {
        return this.dirtyGridRecordCount > 0;
    }

    handleDiscardGridEdits() {
        this.dirtyGridEdits = {};
    }

    async handleToggleFormulaPlayground() {
        this.isFormulaPlaygroundOpen = !this.isFormulaPlaygroundOpen;
        if (this.isFormulaPlaygroundOpen && this.detectedFromObject && typeof this.getObjectDescribeFn === 'function') {
            try {
                const desc = await this.getObjectDescribeFn(this.detectedFromObject);
                this.soqlObjectFieldsMeta = (desc && desc.fields) || [];
            } catch {
                this.soqlObjectFieldsMeta = [];
            }
        }
    }

    handleCloseFormulaPlayground() {
        this.isFormulaPlaygroundOpen = false;
    }

    handleToggleCaptureSimLog(event) {
        this.captureSimulationLog = Boolean(event.target.checked);
    }

    async handleSimulateGridEdits() {
        const recordIds = Object.keys(this.dirtyGridEdits);
        if (!recordIds.length || this.isSimulatingGrid) return;

        const targetObj = this.detectedFromObject || this.dirtyGridEdits[recordIds[0]]?.sobjectType || 'Account';

        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: targetObj,
                recordCount: Math.min(200, recordIds.length)
            });
            if (!allowed) return;
        }

        this.gridSimulationDrawerOpen = true;
        this.isSimulatingGrid = true;
        this.gridSimulationError = '';
        this.gridSimulationResult = null;
        this.gridSimulationLogAnalysis = null;
        this.gridSimulationCapturedLog = null;
        this.gridSimulationLogWarning = '';
        this.gridSimulationPendingRelatedTargets = [];

        try {
            const fieldTypeMap = new Map();
            if (typeof this.getObjectDescribeFn === 'function') {
                const desc = await this.getObjectDescribeFn(targetObj);
                ((desc && desc.fields) || []).forEach((f) => fieldTypeMap.set(f.name, f.type));
            }
            const sliceIds = recordIds.slice(0, 200);
            const records = sliceIds.map((recId) => {
                const entry = this.dirtyGridEdits[recId];
                const rec = { Id: recId };
                Object.keys(entry.fields || {}).forEach((col) => {
                    rec[col] = coerceValueForFieldType(entry.fields[col], fieldTypeMap.get(col) || 'string');
                });
                return rec;
            });

            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            const requestPayload = {
                operation: 'update',
                objectApiName: targetObj,
                allOrNone: false,
                includeParentRollups: records.length <= 25,
                records
            };
            this._lastGridSimRequestPayload = requestPayload;
            const out = await runSimulatedTransactionWithLog({
                simulateDmlFn: simInvoker,
                restRequestFn: this.restRequestFn,
                userId: USER_ID,
                captureLog: Boolean(this.captureSimulationLog),
                isProduction: Boolean(this.isProduction),
                requestPayload
            });

            this.gridSimulationResult = out.simulationResult;
            this.gridSimulationLogAnalysis = out.logAnalysis;
            this.gridSimulationCapturedLog = out.capturedLog;
            this.gridSimulationLogWarning = out.logCaptureWarning || '';
            this.gridSimulationPendingRelatedTargets = out.pendingRelatedTargets || [];
        } catch (err) {
            this.gridSimulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingGrid = false;
        }
    }

    async handleInspectRelatedFromGridSim(event) {
        const targets = (event && event.detail && event.detail.targets) || this.gridSimulationPendingRelatedTargets;
        if (
            !targets ||
            !targets.length ||
            !this._lastGridSimRequestPayload ||
            !this.gridSimulationResult ||
            this.isSimulatingGridRelated
        ) {
            return;
        }
        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'simulate_dry_run',
                objectName: this._lastGridSimRequestPayload.objectApiName || this.detectedFromObject || 'Record',
                recordCount: (this._lastGridSimRequestPayload.records || []).length
            });
            if (!allowed) return;
        }
        this.isSimulatingGridRelated = true;
        this.gridSimulationError = '';
        try {
            const simInvoker = typeof this.simulateDmlFn === 'function' ? this.simulateDmlFn : simulateDmlApex;
            this.gridSimulationResult = await inspectRelatedRecordsInDryRun({
                simulateDmlFn: simInvoker,
                requestPayload: this._lastGridSimRequestPayload,
                relatedDmlTargets: targets,
                simulationResult: this.gridSimulationResult,
                logAnalysis: this.gridSimulationLogAnalysis
            });
            this.gridSimulationPendingRelatedTargets = [];
        } catch (err) {
            this.gridSimulationError = (err && err.body && err.body.message) || (err && err.message) || String(err);
        } finally {
            this.isSimulatingGridRelated = false;
        }
    }

    handleCloseGridSimulation() {
        this.gridSimulationDrawerOpen = false;
    }

    handleOpenCapturedLog(event) {
        this.dispatchEvent(new CustomEvent('openlog', { detail: event.detail }));
    }

    async handleSaveGridEdits() {
        if (this.readOnlyMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to save changes.', 'warning');
            return;
        }
        const recordIds = Object.keys(this.dirtyGridEdits);
        if (!recordIds.length || typeof this.restRequestFn !== 'function') return;

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'grid_save',
                objectName: this.detectedFromObject || 'Record',
                recordCount: recordIds.length
            });
            if (!allowed) return;
        }

        this.isSavingGridEdits = true;
        this.queryError = '';

        let savedCount = 0;
        const savedPayloadsById = new Map();
        const remainingDirty = {};
        try {
            const uniqueTypes = Array.from(
                new Set(recordIds.map((recId) => this.dirtyGridEdits[recId]?.sobjectType).filter(Boolean))
            );
            const fieldTypeMapByObject = new Map();
            if (typeof this.getObjectDescribeFn === 'function' && uniqueTypes.length > 0) {
                const descPairs = await Promise.all(
                    uniqueTypes.map(async (sobjectType) => [sobjectType, await this.getObjectDescribeFn(sobjectType)])
                );
                descPairs.forEach(([sobjectType, desc]) => {
                    fieldTypeMapByObject.set(
                        sobjectType,
                        new Map(((desc && desc.fields) || []).map((f) => [f.name, f.type]))
                    );
                });
            }

            const preparedEntries = recordIds.map((recId) => {
                const entry = this.dirtyGridEdits[recId];
                const fieldTypeMap = fieldTypeMapByObject.get(entry.sobjectType) || new Map();
                const payload = {};
                Object.keys(entry.fields).forEach((col) => {
                    payload[col] = coerceValueForFieldType(entry.fields[col], fieldTypeMap.get(col) || 'string');
                });
                return { recId, entry, payload };
            });

            let firstError = '';
            if (preparedEntries.length === 1) {
                const { recId, entry, payload } = preparedEntries[0];
                await this.restRequestFn(
                    `/sobjects/${encodeURIComponent(entry.sobjectType)}/${encodeURIComponent(recId)}`,
                    'PATCH',
                    payload
                );
                savedPayloadsById.set(recId, payload);
                savedCount = 1;
            } else {
                for (let i = 0; i < preparedEntries.length; i += 200) {
                    const chunk = preparedEntries.slice(i, i + 200);
                    const batchBody = {
                        allOrNone: false,
                        records: chunk.map(({ recId, entry, payload }) => ({
                            attributes: { type: entry.sobjectType },
                            Id: recId,
                            ...payload
                        }))
                    };
                    let saveResults = null;
                    try {
                        // eslint-disable-next-line no-await-in-loop
                        const res = await this.restRequestFn('/composite/sobjects', 'PATCH', batchBody);
                        if (Array.isArray(res && res.body)) {
                            saveResults = res.body;
                        }
                    } catch (batchErr) {
                        if (Array.isArray(batchErr && batchErr.body)) {
                            saveResults = batchErr.body;
                        } else {
                            throw batchErr;
                        }
                    }

                    if (!Array.isArray(saveResults)) {
                        throw new Error('Unexpected response format from SObject Collections PATCH.');
                    }

                    for (let idx = 0; idx < chunk.length; idx++) {
                        const { recId, entry, payload } = chunk[idx];
                        const sr = saveResults[idx];
                        if (sr && sr.success === true) {
                            savedPayloadsById.set(recId, payload);
                            savedCount++;
                        } else {
                            remainingDirty[recId] = entry;
                            if (!firstError) {
                                const firstErrObj = sr && Array.isArray(sr.errors) && sr.errors[0];
                                firstError = (firstErrObj && firstErrObj.message) || `Failed updating record ${recId}`;
                            }
                        }
                    }
                }
            }

            if (savedPayloadsById.size > 0) {
                this.queryRows = this.queryRows.map((row) => {
                    const updated = savedPayloadsById.get(row._recordId);
                    if (!updated) return row;
                    return {
                        ...row,
                        _rawFlat: {
                            ...row._rawFlat,
                            ...updated
                        }
                    };
                });
                this.dispatchEvent(new RefreshEvent());
                this.dispatchEvent(
                    new CustomEvent('recordsmodified', {
                        detail: {
                            recordIds: Array.from(savedPayloadsById.keys()),
                            objectName: this.detectedFromObject || '',
                            action: 'update',
                            source: 'soql'
                        }
                    })
                );
            }

            this.dirtyGridEdits = remainingDirty;
            if (firstError) {
                this.queryError = `Grid update failed for ${Object.keys(remainingDirty).length} record(s): ${firstError}`;
                this.showToast('Grid Save Error', this.queryError, 'error');
            } else {
                this.showToast('Grid Changes Saved', `Updated ${savedCount} record(s) successfully.`, 'success');
            }
        } catch (err) {
            if (savedPayloadsById.size > 0) {
                this.queryRows = this.queryRows.map((row) => {
                    const updated = savedPayloadsById.get(row._recordId);
                    if (!updated) return row;
                    return {
                        ...row,
                        _rawFlat: {
                            ...row._rawFlat,
                            ...updated
                        }
                    };
                });
                const nextDirty = {};
                recordIds.forEach((recId) => {
                    if (!savedPayloadsById.has(recId)) {
                        nextDirty[recId] = this.dirtyGridEdits[recId];
                    }
                });
                this.dirtyGridEdits = nextDirty;
            }
            this.queryError = `Grid update failed after ${savedCount} record(s): ` + (err.message || String(err));
            this.showToast('Grid Save Error', this.queryError, 'error');
        } finally {
            this.isSavingGridEdits = false;
        }
    }

    async handleDeleteQueryRowRecord(event) {
        if (this.readOnlyMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header to delete records.',
                'warning'
            );
            return;
        }
        const recId = event.currentTarget.dataset.id;
        const sobjectType = event.currentTarget.dataset.sobject || this.detectedFromObject || 'Account';
        if (!recId || typeof this.restRequestFn !== 'function') return;

        if (typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'row_delete',
                objectName: sobjectType,
                recordCount: 1,
                recordId: recId
            });
            if (!allowed) return;
        }

        try {
            await this.restRequestFn(
                `/sobjects/${encodeURIComponent(sobjectType)}/${encodeURIComponent(recId)}`,
                'DELETE'
            );
            this.queryRows = this.queryRows.filter((r) => r._recordId !== recId);
            this.dispatchEvent(new RefreshEvent());
            this.dispatchEvent(
                new CustomEvent('recordsmodified', {
                    detail: {
                        recordIds: [recId],
                        objectName: sobjectType,
                        action: 'delete',
                        source: 'soql'
                    }
                })
            );
            this.showToast('Record Deleted', `Deleted ${sobjectType} (${recId}).`, 'success');
        } catch (err) {
            this.showToast('Delete Failed', err.message || String(err), 'error');
        }
    }

    // --- Saved Queries & Query History ---

    loadQueryHistory() {
        try {
            const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
            if (raw) this.queryHistory = JSON.parse(raw);
        } catch {
            this.queryHistory = [];
        }
    }

    saveQueryToHistory(q) {
        const clean = q.trim();
        const filtered = this.queryHistory.filter((item) => item.query !== clean);
        const next = [
            {
                id: 'h_' + Date.now(),
                query: clean,
                preview: clean.replace(/\s+/g, ' ').slice(0, 75)
            },
            ...filtered
        ].slice(0, 30);
        this.queryHistory = next;
        try {
            window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // Ignore localStorage quota/privacy errors
        }
        this.notifyQueriesUpdated();
    }

    get savedQueriesMenuLabel() {
        return `Saved (${this.savedQueries.length})`;
    }

    get savedQueriesMenuItems() {
        if (!this.savedQueries.length) {
            return [
                {
                    id: '__empty__',
                    label: 'No saved queries yet',
                    description: 'Enter a name and click Save to bookmark',
                    iconName: 'utility:favorite',
                    disabled: true
                }
            ];
        }
        return [
            ...this.savedQueries.map((sq) => ({
                id: sq.id,
                label: sq.label,
                description: String(sq.query || '')
                    .replace(/\s+/g, ' ')
                    .slice(0, 80),
                iconName: 'utility:bookmark'
            })),
            {
                id: '__clear_saved__',
                label: 'Clear All Saved',
                iconName: 'utility:delete',
                variant: 'danger',
                dividerBefore: true
            }
        ];
    }

    get queryHistoryMenuLabel() {
        return `History (${this.queryHistory.length})`;
    }

    get queryHistoryMenuItems() {
        if (!this.queryHistory.length) {
            return [
                {
                    id: '__empty__',
                    label: 'No query history yet',
                    description: 'Run a query to add it to history',
                    iconName: 'utility:clock',
                    disabled: true
                }
            ];
        }
        return [
            ...this.queryHistory.map((hq) => ({
                id: hq.id,
                label: hq.preview,
                iconName: /^FIND\b/i.test(hq.query || '') ? 'utility:search' : 'utility:database'
            })),
            {
                id: '__clear_history__',
                label: 'Clear History',
                iconName: 'utility:delete',
                variant: 'danger',
                dividerBefore: true
            }
        ];
    }

    loadQueryIntoEditor(val) {
        if (!val) return;
        this.queryText = val;
        this.cursorPosition = val.length;
        this.cursorEnd = val.length;
        this.syncSoqlTextareaDom(val.length, val.length);
        this.runSoqlAutocomplete(val, val.length, val.length);
    }

    handleSavedQueriesMenuSelect(event) {
        const actionId = event.detail?.id;
        if (!actionId || actionId === '__empty__') return;
        if (actionId === '__clear_saved__') {
            this.savedQueries = [];
            try {
                window.localStorage.removeItem(SAVED_QUERIES_STORAGE_KEY);
            } catch {
                // Ignore localStorage quota/privacy errors
            }
            this.notifyQueriesUpdated();
            this.showToast('Cleared', 'Cleared all saved queries.', 'info');
            return;
        }
        const entry = this.savedQueries.find((sq) => sq.id === actionId);
        if (entry && entry.query) {
            this.loadQueryIntoEditor(entry.query);
        }
    }

    handleQueryHistoryMenuSelect(event) {
        const actionId = event.detail?.id;
        if (!actionId || actionId === '__empty__') return;
        if (actionId === '__clear_history__') {
            this.queryHistory = [];
            try {
                window.localStorage.removeItem(HISTORY_STORAGE_KEY);
            } catch {
                // Ignore localStorage quota/privacy errors
            }
            this.notifyQueriesUpdated();
            this.showToast('Cleared', 'Cleared query history.', 'info');
            return;
        }
        const entry = this.queryHistory.find((hq) => hq.id === actionId);
        if (entry && entry.query) {
            this.loadQueryIntoEditor(entry.query);
        }
    }

    handleSaveQueryInputKeyDown(event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            this.handleSaveNamedQuery();
        }
    }

    handleSelectHistoryQuery(event) {
        const val = event.target.value;
        if (val) {
            this.loadQueryIntoEditor(val);
            event.target.value = '';
        }
    }

    loadSavedQueries() {
        try {
            const raw = window.localStorage.getItem(SAVED_QUERIES_STORAGE_KEY);
            if (raw) this.savedQueries = JSON.parse(raw);
        } catch {
            this.savedQueries = [];
        }
    }

    handleSaveQueryLabelChange(event) {
        this.saveQueryLabelInput = event.target.value;
    }

    handleSaveNamedQuery() {
        const cleanQuery = (this.queryText || '').trim();
        if (!cleanQuery) return;
        const label =
            (this.saveQueryLabelInput || '').trim() ||
            `${extractFromObject(cleanQuery) || 'Query'}: ${cleanQuery.slice(0, 35)}`;
        const next = [
            { id: 'sq_' + Date.now(), label, query: cleanQuery },
            ...this.savedQueries.filter((s) => s.label !== label)
        ];
        this.savedQueries = next;
        this.saveQueryLabelInput = '';
        try {
            window.localStorage.setItem(SAVED_QUERIES_STORAGE_KEY, JSON.stringify(next));
            this.showToast('Query Saved', `Saved "${label}" to your Saved Queries.`, 'success');
        } catch {
            // Ignore localStorage quota/privacy errors
        }
        this.notifyQueriesUpdated();
    }

    handleSelectSavedQuery(event) {
        const val = event.target.value;
        if (val) {
            this.loadQueryIntoEditor(val);
            event.target.value = '';
        }
    }

    // --- Export Actions ---

    getAllFilteredExportRows() {
        const cache = this._filteredExportCache;
        if (
            cache &&
            cache.queryRows === this.queryRows &&
            cache.queryRowFilter === this.queryRowFilter &&
            cache.columnFilters === this.columnFilters &&
            cache.querySortColumn === this.querySortColumn &&
            cache.querySortAsc === this.querySortAsc
        ) {
            return cache.result;
        }
        const result = filterQueryRows(
            this.queryRows,
            this.queryRowFilter,
            this.columnFilters,
            this.querySortColumn,
            this.querySortAsc
        );
        this._filteredExportCache = {
            queryRows: this.queryRows,
            queryRowFilter: this.queryRowFilter,
            columnFilters: this.columnFilters,
            querySortColumn: this.querySortColumn,
            querySortAsc: this.querySortAsc,
            result
        };
        return result;
    }

    handleCopyQueryTable() {
        const exportRows = this.getAllFilteredExportRows();
        const lines = [
            this.queryColumns.join('\t'),
            ...exportRows.map((r) =>
                this.queryColumns.map((col) => String(r._rawFlat[col] ?? '').replace(/\t|\n/g, ' ')).join('\t')
            )
        ];
        copyTextToClipboard(lines.join('\n')).then(() => {
            this.showToast('Copied', `Copied ${exportRows.length} row(s) for Excel!`, 'success');
        });
    }

    handleCopyQueryCsv() {
        const exportRows = this.getAllFilteredExportRows();
        const rows = exportRows.map((r) => this.queryColumns.map((col) => r._rawFlat[col] ?? ''));
        const csv = buildCsvString(this.queryColumns, rows);
        copyTextToClipboard(csv).then(() => {
            this.showToast('Copied', `Copied ${exportRows.length} row(s) as CSV!`, 'success');
        });
    }

    handleCopyQueryJson() {
        const exportRows = this.getAllFilteredExportRows().map((r) => r._rawFlat);
        copyTextToClipboard(JSON.stringify(exportRows, null, 2)).then(() => {
            this.showToast('Copied', `Copied ${exportRows.length} row(s) as JSON!`, 'success');
        });
    }

    handleCopyIdsAsInClause() {
        const exportRows = this.getAllFilteredExportRows();
        const seen = new Set();
        const ids = [];
        exportRows.forEach((r) => {
            const rawId = r?._recordId || (r?._rawFlat && r._rawFlat.Id) || '';
            if (rawId && isValidSalesforceId(rawId)) {
                const id18 = to18CharId(rawId);
                if (!seen.has(id18)) {
                    seen.add(id18);
                    ids.push(id18);
                }
            }
        });
        if (!ids.length) {
            this.showToast('No Record IDs', 'No valid Record IDs found in the current results.', 'info');
            return;
        }
        const inList = formatValuesAsSoqlInList(ids.join('\n'));
        copyTextToClipboard(inList).then(() => {
            this.showToast('Copied', `Copied ${ids.length} ID(s) as SOQL IN (...) list!`, 'success');
        });
    }

    handleExportQueryCsv() {
        const exportRows = this.getAllFilteredExportRows();
        const rows = exportRows.map((r) => this.queryColumns.map((col) => r._rawFlat[col] ?? ''));
        const csv = buildCsvString(this.queryColumns, rows);
        this.triggerDownload(`${this.detectedFromObject || 'soql'}_export_${Date.now()}.csv`, csv);
    }

    handleExportQueryJson() {
        const data = this.getAllFilteredExportRows().map((r) => r._rawFlat);
        this.triggerDownload(
            `${this.detectedFromObject || 'soql'}_export_${Date.now()}.json`,
            JSON.stringify(data, null, 2)
        );
    }

    handleSendQueryResultsToImport() {
        const exportRows = this.getAllFilteredExportRows();
        if (!exportRows.length) {
            this.showToast('No Rows', 'Run a query with results before sending to Data Import.', 'info');
            return;
        }
        const cols = this.queryColumns.filter(
            (col) => col !== '_Object' && !this.queryRows.some((r) => r._subqueries && r._subqueries[col])
        );
        if (!cols.length) {
            this.showToast('No Exportable Columns', 'No scalar columns found to send to Data Import.', 'warning');
            return;
        }
        const lines = [
            cols.join('\t'),
            ...exportRows.map((r) => cols.map((c) => String(r._rawFlat[c] ?? '').replace(/\t|\r?\n/g, ' ')).join('\t'))
        ];
        const tsv = lines.join('\n');
        const targetObj = this.detectedFromObject || exportRows[0]?._sobjectType || 'Account';
        const hasIdCol = cols.some((c) => c.toLowerCase() === 'id');
        this.dispatchEvent(
            new CustomEvent('sendtoimport', {
                detail: {
                    objectName: targetObj,
                    action: hasIdCol ? 'update' : 'insert',
                    rawText: tsv,
                    uploadFileName: 'From Data Export'
                }
            })
        );
    }

    triggerDownload(fileName, content) {
        const result = downloadTextFile(fileName, content);
        if (result.ok) {
            this.showToast('Download Started', `Downloading ${fileName}`, 'success');
        } else {
            this.showToast(
                'Download Failed',
                result.error || 'Browser blocked file download. Use Copy CSV / Copy JSON instead.',
                'error'
            );
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
