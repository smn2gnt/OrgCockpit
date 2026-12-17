import { LightningElement, api } from 'lwc';
import { EVENT_CATEGORIES, parseApexLog } from './logParser';
import {
    analyzeLog,
    buildFlamegraphTracks,
    findSlowestPathIds,
    flattenCallTree,
    formatDurationMs
} from './logAnalytics';
import {
    REPLAY_MODES,
    computeStepBack,
    computeStepForward,
    computeStepOut,
    computeStepOver,
    createReplaySession,
    findNearestStepForLine,
    findNextMatchingStep,
    findStepForEventIndex,
    getReplayStateAt,
    matchesBreakpoint
} from './logReplayEngine';

const ALL_CATEGORY_KEYS = Object.keys(EVENT_CATEGORIES);
const DEFAULT_RAW_LINE_CAP = 2000;
const EDITABLE_TAG_NAMES = new Set([
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'LIGHTNING-INPUT',
    'LIGHTNING-TEXTAREA',
    'LIGHTNING-COMBOBOX'
]);

function isEditableElement(el) {
    try {
        if (!el || el.nodeType !== 1) return false;
        const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
        if (EDITABLE_TAG_NAMES.has(tag)) return true;
        if (typeof el.getAttribute === 'function') {
            const ce = el.getAttribute('contenteditable');
            if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
        }
    } catch {
        // Locker / LWS SecureElement wrappers may throw Illegal invocation on cross-origin/shadow nodes
        return false;
    }
    return false;
}

function isEditableEventTarget(event, template) {
    try {
        if (template && isEditableElement(template.activeElement)) return true;
    } catch {
        // Ignore shadow activeElement access errors
    }
    try {
        if (event && isEditableElement(event.target)) return true;
    } catch {
        // Ignore target access errors
    }
    try {
        if (typeof document !== 'undefined' && isEditableElement(document.activeElement)) return true;
    } catch {
        // Ignore document.activeElement access errors
    }
    try {
        if (event && typeof event.composedPath === 'function') {
            const path = event.composedPath();
            if (Array.isArray(path)) {
                for (const node of path) {
                    if (isEditableElement(node)) return true;
                }
            }
        }
    } catch {
        // Ignore Locker / LWS Illegal invocation on composedPath()
    }
    return false;
}

function getReplayShortcutAction(event) {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return '';
    if (event.key === ' ' || event.code === 'Space') return 'togglePlay';
    if (event.key === 'ArrowRight' || (event.key === 'F11' && !event.shiftKey)) return 'stepForward';
    if (event.key === 'ArrowLeft') return 'stepBack';
    if (event.key === 'F10') return 'stepOver';
    if (event.key === 'F11' && event.shiftKey) return 'stepOut';
    return '';
}

export default class SfLogVisualiser extends LightningElement {
    _rawLogBody = '';
    _isActiveTab = true;

    @api logMetadata = null;
    @api isLoading = false;

    @api
    get isActiveTab() {
        return this._isActiveTab;
    }
    set isActiveTab(val) {
        const next = val !== false;
        if (!next && this._isActiveTab) {
            this.stopPlayback();
        }
        this._isActiveTab = next;
    }

    @api
    get rawLogBody() {
        return this._rawLogBody;
    }
    set rawLogBody(value) {
        const next = typeof value === 'string' ? value : '';
        if (next === this._rawLogBody && this.parsedLog) {
            return;
        }
        this._rawLogBody = next;
        this.stopPlayback();
        this.processLogBody(next);
    }

    // Parsed & Analyzed Models
    parsedLog = null;
    analysis = null;
    _replaySession = null;
    _replaySessionMode = '';
    _replayStateCache = null;
    _flamegraphCache = null;
    _callTreeCache = null;
    _rawLinesCache = null;

    // Sub-View Navigation
    activeView = 'timeline';

    // Timeline State
    zoomStartNs = 0;
    zoomEndNs = 0;
    enabledCategories = new Set(ALL_CATEGORY_KEYS);
    timelineMinDurationMs = '0';
    timelineSearch = '';
    selectedSpanId = '';

    // Call Tree State
    expandedTreeIds = new Set();
    callTreeSearch = '';
    callTreeFilter = 'ALL';
    selectedTreeNodeId = '';

    // Replay Debugger State
    replayMode = REPLAY_MODES.ALL;
    replayStepIndex = 0;
    isPlaying = false;
    playbackSpeedMs = 250;
    breakpoints = new Set();
    pauseOnError = true;
    pauseOnSoql = false;
    pauseOnDml = false;
    watchVarName = '';
    varSearch = '';
    varChangedOnly = false;
    replayBottomTab = 'limits';
    pauseReasonMessage = '';
    _playbackTimer = null;

    // Analysis State
    selectedLimitNamespace = '';
    analysisSubTab = 'soql';
    groupDuplicateSoql = true;
    methodSortBy = 'self';

    // Raw Log State
    rawFilterMode = 'ALL';
    rawSearch = '';
    highlightedLineNumber = null;
    focusedRawWindow = false;
    showAllRawLines = false;

    _boundKeyDownHandler = null;

    connectedCallback() {
        this._boundKeyDownHandler = this.handleWindowKeyDown.bind(this);
        window.addEventListener('keydown', this._boundKeyDownHandler);
    }

    disconnectedCallback() {
        this.stopPlayback();
        if (this._boundKeyDownHandler) {
            window.removeEventListener('keydown', this._boundKeyDownHandler);
            this._boundKeyDownHandler = null;
        }
    }

    processLogBody(rawText) {
        if (!rawText || !rawText.trim()) {
            this.parsedLog = null;
            this.analysis = null;
            this._replaySession = null;
            this._replaySessionMode = '';
            this._replayStateCache = null;
            this._flamegraphCache = null;
            this._callTreeCache = null;
            this._rawLinesCache = null;
            this.selectedSpanId = '';
            this.selectedTreeNodeId = '';
            this.expandedTreeIds = new Set();
            this.breakpoints = new Set();
            this.replayStepIndex = 0;
            this.pauseReasonMessage = '';
            this.highlightedLineNumber = null;
            this.focusedRawWindow = false;
            this.showAllRawLines = false;
            return;
        }

        const parsed = parseApexLog(rawText);
        const analysis = analyzeLog(parsed);

        this.parsedLog = parsed;
        this.analysis = analysis;
        this._replaySession = null;
        this._replaySessionMode = '';
        this._replayStateCache = null;
        this._flamegraphCache = null;
        this._callTreeCache = null;
        this._rawLinesCache = null;

        // Reset Timeline zoom to full execution window
        this.zoomStartNs = parsed.metadata.startNs || 0;
        const endNs = parsed.metadata.endNs || this.zoomStartNs;
        this.zoomEndNs = endNs > this.zoomStartNs ? endNs : this.zoomStartNs + 1000;
        this.selectedSpanId = analysis.roots[0] ? analysis.roots[0].id : '';
        this.timelineSearch = '';

        // Auto-expand depth < 2 in Call Tree
        const initialExpanded = new Set();
        const collectInitial = (node) => {
            if (node.depth < 2 && node.children.length > 0) {
                initialExpanded.add(node.id);
                for (const child of node.children) {
                    collectInitial(child);
                }
            }
        };
        for (const root of analysis.roots) {
            collectInitial(root);
        }
        this.expandedTreeIds = initialExpanded;
        this.selectedTreeNodeId = analysis.roots[0] ? analysis.roots[0].id : '';

        // Reset Replay state
        this.replayStepIndex = 0;
        this.breakpoints = new Set();
        this.pauseReasonMessage = '';

        // Default Analysis namespace
        this.selectedLimitNamespace = analysis.limitNamespaces[0] || '';

        // Reset Raw state
        this.highlightedLineNumber = null;
        this.focusedRawWindow = false;
        this.showAllRawLines = false;
    }

    // =========================================================================
    // TOP-LEVEL STATE & SUMMARY GETTERS
    // =========================================================================

    get hasLog() {
        return Boolean(this._rawLogBody && this._rawLogBody.trim().length > 0 && this.parsedLog);
    }

    get showEmptyState() {
        return !this.isLoading && !this.hasLog;
    }

    get showVisualiser() {
        return !this.isLoading && this.hasLog;
    }

    get logTitle() {
        if (this.logMetadata && this.logMetadata.title) {
            return this.logMetadata.title;
        }
        return 'Apex Debug Log';
    }

    get logSubtitleParts() {
        const parts = [];
        if (this.logMetadata) {
            if (this.logMetadata.userName) parts.push(this.logMetadata.userName);
            if (this.logMetadata.formattedTime) parts.push(this.logMetadata.formattedTime);
            if (this.logMetadata.sizeKb) parts.push(`${this.logMetadata.sizeKb} KB`);
            if (this.logMetadata.sourceLabel) parts.push(this.logMetadata.sourceLabel);
        }
        if (this.parsedLog) {
            parts.push(`${this.parsedLog.metadata.lineCount} lines`);
            parts.push(`${this.parsedLog.metadata.eventCount} events`);
        }
        return parts.join(' • ');
    }

    get logStatusBadge() {
        return (this.logMetadata && this.logMetadata.status) || '';
    }

    get logStatusBadgeClass() {
        const s = (this.logStatusBadge || '').toLowerCase();
        if (s.includes('success')) return 'type-badge good';
        if (s && s !== 'local') return 'type-badge error';
        return 'type-badge';
    }

    get apiVersionBadge() {
        return this.parsedLog && this.parsedLog.metadata.apiVersion ? `API ${this.parsedLog.metadata.apiVersion}` : '';
    }

    get debugLevelSummary() {
        if (!this.parsedLog || !this.parsedLog.metadata.debugLevels) return '';
        const lvls = this.parsedLog.metadata.debugLevels;
        const keys = ['APEX_CODE', 'DB', 'WORKFLOW', 'CALLOUT'];
        return keys
            .filter((k) => lvls[k])
            .map((k) => `${k}:${lvls[k]}`)
            .join(' | ');
    }

    get isTruncatedLog() {
        return Boolean(this.parsedLog && this.parsedLog.metadata.isTruncated);
    }

    get truncationSummary() {
        if (!this.isTruncatedLog) return '';
        return this.parsedLog.metadata.truncationMessages.join(' | ');
    }

    get summaryStats() {
        return (
            (this.analysis && this.analysis.summary) || {
                totalDurationLabel: '0.00 ms',
                soqlCount: 0,
                soqlDuplicateCount: 0,
                soqlTotalRows: 0,
                dmlCount: 0,
                dmlTotalRows: 0,
                calloutCount: 0,
                debugCount: 0,
                errorCount: 0,
                flowElementCount: 0,
                categoryTotals: []
            }
        );
    }

    get hasErrorCount() {
        return this.summaryStats.errorCount > 0;
    }

    get errorKpiCardClass() {
        return `kpi-pill ${this.hasErrorCount ? 'kpi-danger' : ''}`;
    }

    get hasDuplicateSoqlCount() {
        return this.summaryStats.soqlDuplicateCount > 0;
    }

    get categoryLegendItems() {
        return (this.summaryStats.categoryTotals || []).map((c) => ({
            ...c,
            barStyle: `width: ${Math.max(2, c.percent).toFixed(1)}%; background: ${c.color};`,
            pctLabel: `${c.percent.toFixed(1)}%`
        }));
    }

    // Sub-View Navigation Getters
    get isViewTimeline() {
        return this.activeView === 'timeline';
    }
    get isViewCallTree() {
        return this.activeView === 'calltree';
    }
    get isViewReplay() {
        return this.activeView === 'replay';
    }
    get isViewAnalysis() {
        return this.activeView === 'analysis';
    }
    get isViewRaw() {
        return this.activeView === 'raw';
    }

    get viewTimelineClass() {
        return `subview-tab ${this.isViewTimeline ? 'active' : ''}`;
    }
    get viewCallTreeClass() {
        return `subview-tab ${this.isViewCallTree ? 'active' : ''}`;
    }
    get viewReplayClass() {
        return `subview-tab ${this.isViewReplay ? 'active' : ''}`;
    }
    get viewAnalysisClass() {
        return `subview-tab ${this.isViewAnalysis ? 'active' : ''}`;
    }
    get viewRawClass() {
        return `subview-tab ${this.isViewRaw ? 'active' : ''}`;
    }

    handleSwitchView(event) {
        const view = event.currentTarget.dataset.view;
        if (!view) return;
        if (this.activeView === 'replay' && view !== 'replay') {
            this.stopPlayback();
        }
        this.activeView = view;
    }

    handleDownloadClick() {
        this.dispatchEvent(new CustomEvent('downloadlog'));
    }

    // =========================================================================
    // VIEW 1: TIMELINE / FLAMEGRAPH
    // =========================================================================

    get timelineCategoryChips() {
        return ALL_CATEGORY_KEYS.map((key) => {
            const cat = EVENT_CATEGORIES[key];
            const active = this.enabledCategories.has(key);
            return {
                key,
                label: cat.label,
                chipClass: `filter-chip cat-chip-${key} ${active ? 'active' : ''}`
            };
        });
    }

    get minDurationOptions() {
        return [
            { value: '0', label: 'All Durations', selected: this.timelineMinDurationMs === '0' },
            { value: '1', label: '>= 1 ms', selected: this.timelineMinDurationMs === '1' },
            { value: '5', label: '>= 5 ms', selected: this.timelineMinDurationMs === '5' },
            { value: '25', label: '>= 25 ms', selected: this.timelineMinDurationMs === '25' }
        ];
    }

    get isZoomedIn() {
        if (!this.parsedLog) return false;
        const fullStart = this.parsedLog.metadata.startNs || 0;
        const fullEnd = Math.max(fullStart + 1000, this.parsedLog.metadata.endNs || fullStart);
        return this.zoomStartNs > fullStart || this.zoomEndNs < fullEnd;
    }

    get flamegraphData() {
        if (!this.analysis) {
            return {
                tracks: [],
                axisTicks: [],
                markerPins: [],
                hiddenMicroSpans: 0,
                visibleSpanCount: 0,
                totalSpanCount: 0,
                windowDurationLabel: '0.00 ms'
            };
        }
        const cache = this._flamegraphCache;
        if (
            cache &&
            cache.analysis === this.analysis &&
            cache.zoomStartNs === this.zoomStartNs &&
            cache.zoomEndNs === this.zoomEndNs &&
            cache.enabledCategories === this.enabledCategories &&
            cache.timelineMinDurationMs === this.timelineMinDurationMs &&
            cache.timelineSearch === this.timelineSearch &&
            cache.selectedSpanId === this.selectedSpanId
        ) {
            return cache.result;
        }
        const result = buildFlamegraphTracks(this.analysis.allSpans, this.analysis.timelineMarkers, {
            windowStartNs: this.zoomStartNs,
            windowEndNs: this.zoomEndNs,
            enabledCategories: this.enabledCategories,
            minDurationMs: Number(this.timelineMinDurationMs || 0),
            searchQuery: this.timelineSearch,
            selectedSpanId: this.selectedSpanId
        });
        this._flamegraphCache = {
            analysis: this.analysis,
            zoomStartNs: this.zoomStartNs,
            zoomEndNs: this.zoomEndNs,
            enabledCategories: this.enabledCategories,
            timelineMinDurationMs: this.timelineMinDurationMs,
            timelineSearch: this.timelineSearch,
            selectedSpanId: this.selectedSpanId,
            result
        };
        return result;
    }

    get hasFlamegraphTracks() {
        return this.flamegraphData.tracks.length > 0;
    }

    get hasTimelineMarkers() {
        return this.flamegraphData.markerPins.length > 0;
    }

    get hasHiddenMicroSpans() {
        return this.flamegraphData.hiddenMicroSpans > 0;
    }

    get selectedSpanDetail() {
        if (!this.analysis || !this.selectedSpanId) return null;
        const found =
            (this.analysis.spanById && this.analysis.spanById.get(this.selectedSpanId)) ||
            this.analysis.allSpans.find((s) => s.id === this.selectedSpanId);
        if (!found) return null;
        return {
            ...found,
            totalMsLabel: formatDurationMs(found.totalDurationNs),
            selfMsLabel: formatDurationMs(found.selfDurationNs),
            pctLabel: `${found.percentOfTotal.toFixed(1)}%`,
            hasExplainPlan: Boolean(found.explainPlan),
            hasRows: found.rowCount !== null && found.rowCount !== undefined
        };
    }

    handleToggleCategoryFilter(event) {
        const key = event.currentTarget.dataset.category;
        if (!key) return;
        const next = new Set(this.enabledCategories);
        if (next.has(key)) {
            if (next.size > 1) {
                next.delete(key);
            }
        } else {
            next.add(key);
        }
        this.enabledCategories = next;
    }

    handleTimelineMinDurationChange(event) {
        this.timelineMinDurationMs = event.target.value;
    }

    handleTimelineSearchChange(event) {
        this.timelineSearch = event.target.value;
    }

    handleSelectSpan(event) {
        const spanId = event.currentTarget.dataset.id;
        if (spanId) {
            this.selectedSpanId = spanId;
        }
    }

    handleDoubleClickSpan(event) {
        const spanId = event.currentTarget.dataset.id;
        if (spanId) {
            this.selectedSpanId = spanId;
            this.zoomToSpanById(spanId);
        }
    }

    handleZoomToSelectedSpan() {
        if (this.selectedSpanId) {
            this.zoomToSpanById(this.selectedSpanId);
        }
    }

    zoomToSpanById(spanId) {
        if (!this.analysis) return;
        const span =
            (this.analysis.spanById && this.analysis.spanById.get(spanId)) ||
            this.analysis.allSpans.find((s) => s.id === spanId);
        if (!span) return;
        const dur = Math.max(1000, span.endNs - span.startNs);
        const pad = Math.round(dur * 0.05);
        const fullStart = this.parsedLog.metadata.startNs || 0;
        const fullEnd = Math.max(fullStart + 1000, this.parsedLog.metadata.endNs || fullStart);
        this.zoomStartNs = Math.max(fullStart, span.startNs - pad);
        this.zoomEndNs = Math.min(fullEnd, Math.max(this.zoomStartNs + 1000, span.endNs + pad));
    }

    handleZoomIn() {
        const curDur = Math.max(1000, this.zoomEndNs - this.zoomStartNs);
        let center = this.zoomStartNs + curDur / 2;
        if (this.selectedSpanDetail) {
            const s = this.selectedSpanDetail;
            if (s.endNs >= this.zoomStartNs && s.startNs <= this.zoomEndNs) {
                center = (s.startNs + s.endNs) / 2;
            }
        }
        const nextHalf = Math.max(500, curDur / 4);
        const fullStart = this.parsedLog.metadata.startNs || 0;
        const fullEnd = Math.max(fullStart + 1000, this.parsedLog.metadata.endNs || fullStart);
        this.zoomStartNs = Math.max(fullStart, Math.round(center - nextHalf));
        this.zoomEndNs = Math.min(fullEnd, Math.round(center + nextHalf));
    }

    handleZoomOut() {
        if (!this.parsedLog) return;
        const fullStart = this.parsedLog.metadata.startNs || 0;
        const fullEnd = Math.max(fullStart + 1000, this.parsedLog.metadata.endNs || fullStart);
        const curDur = Math.max(1000, this.zoomEndNs - this.zoomStartNs);
        const center = this.zoomStartNs + curDur / 2;
        const nextHalf = curDur;
        this.zoomStartNs = Math.max(fullStart, Math.round(center - nextHalf));
        this.zoomEndNs = Math.min(fullEnd, Math.round(center + nextHalf));
    }

    handleResetZoom() {
        if (!this.parsedLog) return;
        this.zoomStartNs = this.parsedLog.metadata.startNs || 0;
        const fullEnd = this.parsedLog.metadata.endNs || this.zoomStartNs;
        this.zoomEndNs = fullEnd > this.zoomStartNs ? fullEnd : this.zoomStartNs + 1000;
    }

    handleClickMarkerPin(event) {
        const line = Number(event.currentTarget.dataset.line);
        const evIdx = Number(event.currentTarget.dataset.eventIndex);
        this.jumpToReplayAtEvent(evIdx, line);
    }

    handleOpenSpanInCallTree() {
        if (!this.selectedSpanDetail || !this.analysis) return;
        const targetId = this.selectedSpanDetail.id;
        const ancestors = new Set(this.expandedTreeIds);
        const collectPath = (node) => {
            if (node.id === targetId) return true;
            for (const c of node.children) {
                if (collectPath(c)) {
                    ancestors.add(node.id);
                    return true;
                }
            }
            return false;
        };
        for (const r of this.analysis.roots) {
            collectPath(r);
        }
        this.expandedTreeIds = ancestors;
        this.selectedTreeNodeId = targetId;
        this.activeView = 'calltree';
    }

    handleReplayFromSelectedSpan() {
        if (!this.selectedSpanDetail) return;
        this.jumpToReplayAtEvent(this.selectedSpanDetail.eventIndex, this.selectedSpanDetail.lineNumber);
    }

    handleJumpToRawFromSpan() {
        if (!this.selectedSpanDetail) return;
        this.jumpToRawLine(this.selectedSpanDetail.lineNumber);
    }

    // =========================================================================
    // VIEW 2: CALL TREE
    // =========================================================================

    get callTreeFilterOptions() {
        const filters = [
            { key: 'ALL', label: 'All Nodes' },
            { key: 'SLOW', label: 'Slow Hotspots' },
            { key: 'SOQL', label: 'Contains SOQL' },
            { key: 'DML', label: 'Contains DML' },
            { key: 'FLOW', label: 'Flows' },
            { key: 'ERRORS', label: 'Errors' }
        ];
        return filters.map((f) => ({
            ...f,
            chipClass: `filter-chip ${this.callTreeFilter === f.key ? 'active' : ''}`
        }));
    }

    get callTreeData() {
        if (!this.analysis) {
            return { rows: [], totalMatchingCount: 0, truncated: false };
        }
        const cache = this._callTreeCache;
        if (
            cache &&
            cache.analysis === this.analysis &&
            cache.expandedTreeIds === this.expandedTreeIds &&
            cache.callTreeSearch === this.callTreeSearch &&
            cache.callTreeFilter === this.callTreeFilter &&
            cache.selectedTreeNodeId === this.selectedTreeNodeId
        ) {
            return cache.result;
        }
        const result = flattenCallTree(this.analysis.roots, {
            expandedIds: this.expandedTreeIds,
            searchQuery: this.callTreeSearch,
            categoryFilter: this.callTreeFilter,
            selectedNodeId: this.selectedTreeNodeId,
            maxRows: 500
        });
        this._callTreeCache = {
            analysis: this.analysis,
            expandedTreeIds: this.expandedTreeIds,
            callTreeSearch: this.callTreeSearch,
            callTreeFilter: this.callTreeFilter,
            selectedTreeNodeId: this.selectedTreeNodeId,
            result
        };
        return result;
    }

    get callTreeRows() {
        return this.callTreeData.rows;
    }

    get hasCallTreeRows() {
        return this.callTreeRows.length > 0;
    }

    get isCallTreeTruncated() {
        return this.callTreeData.truncated;
    }

    get callTreeTruncatedCount() {
        return this.callTreeData.totalMatchingCount;
    }

    handleCallTreeSearchChange(event) {
        this.callTreeSearch = event.target.value;
    }

    handleCallTreeFilterChange(event) {
        const key = event.currentTarget.dataset.filter;
        if (key) {
            this.callTreeFilter = key;
        }
    }

    handleToggleTreeNode(event) {
        event.stopPropagation();
        const nodeId = event.currentTarget.dataset.id;
        if (!nodeId) return;
        const next = new Set(this.expandedTreeIds);
        if (next.has(nodeId)) {
            next.delete(nodeId);
        } else {
            next.add(nodeId);
        }
        this.expandedTreeIds = next;
    }

    handleSelectTreeRow(event) {
        const nodeId = event.currentTarget.dataset.id;
        if (nodeId) {
            this.selectedTreeNodeId = nodeId;
        }
    }

    handleExpandAllTree() {
        if (!this.analysis) return;
        const next = new Set();
        for (const span of this.analysis.allSpans) {
            if (span.children.length > 0 && span.depth < 8) {
                next.add(span.id);
            }
        }
        this.expandedTreeIds = next;
    }

    handleCollapseAllTree() {
        this.expandedTreeIds = new Set();
    }

    handleExpandSlowestPath() {
        if (!this.analysis) return;
        this.expandedTreeIds = findSlowestPathIds(this.analysis.roots);
    }

    handleReplayFromTreeNode(event) {
        event.stopPropagation();
        const evIdx = Number(event.currentTarget.dataset.eventIndex);
        const line = Number(event.currentTarget.dataset.line);
        this.jumpToReplayAtEvent(evIdx, line);
    }

    handleJumpToRawFromTreeNode(event) {
        event.stopPropagation();
        const line = Number(event.currentTarget.dataset.line);
        this.jumpToRawLine(line);
    }

    // =========================================================================
    // VIEW 3: REPLAY DEBUGGER (LOG-ONLY)
    // =========================================================================

    get replaySession() {
        if (!this.parsedLog) return null;
        if (!this._replaySession || this._replaySessionMode !== this.replayMode) {
            this._replaySession = createReplaySession(this.parsedLog, this.replayMode);
            this._replaySessionMode = this.replayMode;
        }
        return this._replaySession;
    }

    get hasReplaySteps() {
        return Boolean(this.replaySession && this.replaySession.steps.length > 0);
    }

    get replayState() {
        if (
            this._replayStateCache &&
            this._replayStateCache.session === this.replaySession &&
            this._replayStateCache.stepIndex === this.replayStepIndex
        ) {
            return this._replayStateCache.state;
        }
        const state = getReplayStateAt(this.replaySession, this.replayStepIndex, 40);
        this._replayStateCache = {
            session: this.replaySession,
            stepIndex: this.replayStepIndex,
            state
        };
        return state;
    }

    get replayStepDisplay() {
        return this.replayState.totalSteps > 0 ? this.replayState.stepIndex + 1 : 0;
    }

    get replayTotalSteps() {
        return this.replayState.totalSteps;
    }

    get replayMaxIndex() {
        return Math.max(0, this.replayTotalSteps - 1);
    }

    get replayCurrentStep() {
        return this.replayState.currentStep;
    }

    get replayCurrentLineNumber() {
        return this.replayCurrentStep ? this.replayCurrentStep.lineNumber : 0;
    }

    get replayCurrentDepth() {
        return this.replayState.callStack.length;
    }

    get replayPlayLabel() {
        return this.isPlaying ? 'Pause' : 'Play';
    }

    get replayPlayIcon() {
        return this.isPlaying ? 'utility:pause' : 'utility:play';
    }

    get replayPlayVariant() {
        return this.isPlaying ? 'destructive' : 'brand';
    }

    get isAtFirstStep() {
        return !this.hasReplaySteps || this.replayStepIndex <= 0;
    }

    get isAtLastStep() {
        return !this.hasReplaySteps || this.replayStepIndex >= this.replayMaxIndex;
    }

    get isReplayAllMode() {
        return this.replayMode === REPLAY_MODES.ALL;
    }

    get isReplayMilestonesMode() {
        return this.replayMode === REPLAY_MODES.MILESTONES;
    }

    get chipReplayAllClass() {
        return `filter-chip ${this.isReplayAllMode ? 'active' : ''}`;
    }

    get chipReplayMilestonesClass() {
        return `filter-chip ${this.isReplayMilestonesMode ? 'active' : ''}`;
    }

    get replaySpeedOptions() {
        return [
            { value: '1200', label: '0.5x', selected: this.playbackSpeedMs === 1200 },
            { value: '600', label: '1x', selected: this.playbackSpeedMs === 600 },
            { value: '250', label: '2x', selected: this.playbackSpeedMs === 250 },
            { value: '80', label: '5x', selected: this.playbackSpeedMs === 80 },
            { value: '30', label: '10x', selected: this.playbackSpeedMs === 30 }
        ];
    }

    get chipPauseErrorClass() {
        return `filter-chip ${this.pauseOnError ? 'active' : ''}`;
    }
    get chipPauseSoqlClass() {
        return `filter-chip ${this.pauseOnSoql ? 'active' : ''}`;
    }
    get chipPauseDmlClass() {
        return `filter-chip ${this.pauseOnDml ? 'active' : ''}`;
    }

    get replayScrubberMarkers() {
        return this.replaySession ? this.replaySession.miniMapMarkers : [];
    }

    get replayWindowSteps() {
        return this.replayState.visibleWindow.steps.map((s) => {
            const hasBreakpoint = this.breakpoints.has(s.stepIndex);
            const classes = ['replay-step-row'];
            if (s.isCurrent) classes.push('current');
            if (hasBreakpoint) classes.push('has-bp');
            if (s.category === 'error') classes.push('error-step');
            return {
                ...s,
                hasBreakpoint,
                rowClass: classes.join(' '),
                bpDotClass: `bp-dot ${hasBreakpoint ? 'active' : ''}`,
                bpTitle: hasBreakpoint ? 'Remove breakpoint' : 'Add breakpoint',
                pointerChar: s.isCurrent ? '▶' : ''
            };
        });
    }

    get replayCallStack() {
        return this.replayState.callStack;
    }

    get hasReplayCallStack() {
        return this.replayCallStack.length > 0;
    }

    get showFinestVariableHint() {
        return Boolean(
            this.parsedLog && !this.parsedLog.metadata.hasVariableEvents && this.replayState.variables.length === 0
        );
    }

    get filteredReplayVariables() {
        const q = (this.varSearch || '').trim().toLowerCase();
        return this.replayState.variables.filter((v) => {
            if (this.varChangedOnly && !v.isChangedThisStep) return false;
            if (!q) return true;
            return (
                v.name.toLowerCase().includes(q) ||
                String(v.value).toLowerCase().includes(q) ||
                v.varType.toLowerCase().includes(q) ||
                v.scopeLabel.toLowerCase().includes(q)
            );
        });
    }

    get hasFilteredReplayVariables() {
        return this.filteredReplayVariables.length > 0;
    }

    get replayChangedCount() {
        return this.replayState.changedVariableNames.length;
    }

    get hasReplayChanged() {
        return this.replayChangedCount > 0;
    }

    get chipVarChangedOnlyClass() {
        return `filter-chip ${this.varChangedOnly ? 'active' : ''}`;
    }

    get isReplayBottomLimits() {
        return this.replayBottomTab === 'limits';
    }

    get isReplayBottomConsole() {
        return this.replayBottomTab === 'console';
    }

    get chipReplayLimitsClass() {
        return `filter-chip ${this.isReplayBottomLimits ? 'active' : ''}`;
    }

    get chipReplayConsoleClass() {
        return `filter-chip ${this.isReplayBottomConsole ? 'active' : ''}`;
    }

    get replayRunningLimits() {
        return this.replayState.runningLimits;
    }

    get replayDebugConsole() {
        return this.replayState.debugConsole.map((d) => ({
            ...d,
            hasRecordIds: d.recordIds.length > 0
        }));
    }

    get hasReplayDebugConsole() {
        return this.replayDebugConsole.length > 0;
    }

    get replayDebugConsoleCount() {
        return this.replayDebugConsole.length;
    }

    get activeBreakpointsCount() {
        return this.breakpoints.size;
    }

    handleReplayModeChange(event) {
        const nextMode = event.currentTarget.dataset.mode;
        if (!nextMode || nextMode === this.replayMode || !this.parsedLog) return;
        this.stopPlayback();
        const curLine = this.replayCurrentLineNumber;
        this.replayMode = nextMode;
        this._replaySession = createReplaySession(this.parsedLog, nextMode);
        this._replaySessionMode = nextMode;
        this._replayStateCache = null;
        this.breakpoints = new Set();
        this.replayStepIndex = curLine > 0 ? findNearestStepForLine(this._replaySession, curLine) : 0;
        this.pauseReasonMessage = '';
    }

    handleReplayRestart() {
        this.stopPlayback();
        this.replayStepIndex = 0;
        this.pauseReasonMessage = '';
    }

    handleReplayEnd() {
        this.stopPlayback();
        this.replayStepIndex = this.replayMaxIndex;
        this.pauseReasonMessage = '';
    }

    handleStepBack() {
        this.stopPlayback();
        this.pauseReasonMessage = '';
        this.replayStepIndex = computeStepBack(this.replaySession, this.replayStepIndex);
    }

    handleStepForward() {
        this.stopPlayback();
        this.pauseReasonMessage = '';
        this.replayStepIndex = computeStepForward(this.replaySession, this.replayStepIndex);
    }

    handleStepOver() {
        this.stopPlayback();
        this.pauseReasonMessage = '';
        this.replayStepIndex = computeStepOver(this.replaySession, this.replayStepIndex);
    }

    handleStepOut() {
        this.stopPlayback();
        this.pauseReasonMessage = '';
        this.replayStepIndex = computeStepOut(this.replaySession, this.replayStepIndex);
    }

    handleTogglePlay() {
        if (this.isPlaying) {
            this.stopPlayback();
            return;
        }
        if (!this.hasReplaySteps) return;
        if (this.replayStepIndex >= this.replayMaxIndex) {
            this.replayStepIndex = 0;
        }
        this.pauseReasonMessage = '';
        this.startPlayback();
    }

    startPlayback() {
        this.stopPlayback();
        this.isPlaying = true;
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._playbackTimer = setInterval(() => {
            this.advancePlaybackTick();
        }, this.playbackSpeedMs);
    }

    stopPlayback() {
        if (this._playbackTimer) {
            clearInterval(this._playbackTimer);
            this._playbackTimer = null;
        }
        this.isPlaying = false;
    }

    advancePlaybackTick() {
        if (!this.hasReplaySteps) {
            this.stopPlayback();
            return;
        }
        if (this.replayStepIndex >= this.replayMaxIndex) {
            this.stopPlayback();
            this.pauseReasonMessage = 'Reached end of execution';
            return;
        }

        const nextIdx = this.replayStepIndex + 1;
        this.replayStepIndex = nextIdx;
        const step = this.replaySession.steps[nextIdx];
        const bpResult = matchesBreakpoint(step, this.breakpoints, {
            pauseOnError: this.pauseOnError,
            pauseOnSoql: this.pauseOnSoql,
            pauseOnDml: this.pauseOnDml,
            watchVarName: this.watchVarName
        });
        if (bpResult.hit) {
            this.stopPlayback();
            this.pauseReasonMessage = bpResult.reason;
        } else if (nextIdx >= this.replayMaxIndex) {
            this.stopPlayback();
            this.pauseReasonMessage = 'Reached end of execution';
        }
    }

    handleReplaySpeedChange(event) {
        const nextSpeed = Number(event.target.value) || 250;
        this.playbackSpeedMs = nextSpeed;
        if (this.isPlaying) {
            this.startPlayback();
        }
    }

    handleScrubberInput(event) {
        this.stopPlayback();
        this.pauseReasonMessage = '';
        this.replayStepIndex = Number(event.target.value) || 0;
    }

    handleClickScrubberMarker(event) {
        const idx = Number(event.currentTarget.dataset.step);
        if (!Number.isNaN(idx)) {
            this.stopPlayback();
            this.pauseReasonMessage = '';
            this.replayStepIndex = idx;
        }
    }

    handleJumpToStepRow(event) {
        const idx = Number(event.currentTarget.dataset.step);
        if (!Number.isNaN(idx)) {
            this.stopPlayback();
            this.pauseReasonMessage = '';
            this.replayStepIndex = idx;
        }
    }

    handleToggleBreakpoint(event) {
        event.stopPropagation();
        const idx = Number(event.currentTarget.dataset.step);
        if (Number.isNaN(idx)) return;
        const next = new Set(this.breakpoints);
        if (next.has(idx)) {
            next.delete(idx);
        } else {
            next.add(idx);
        }
        this.breakpoints = next;
    }

    handleClearBreakpoints() {
        this.breakpoints = new Set();
    }

    handleJumpNextKind(event) {
        const kind = event.currentTarget.dataset.kind;
        if (!kind || !this.replaySession) return;
        this.stopPlayback();
        const target = findNextMatchingStep(this.replaySession, this.replayStepIndex, kind, this.breakpoints, {
            pauseOnError: this.pauseOnError,
            pauseOnSoql: this.pauseOnSoql,
            pauseOnDml: this.pauseOnDml,
            watchVarName: this.watchVarName
        });
        if (target >= 0) {
            this.replayStepIndex = target;
            this.pauseReasonMessage = `Jumped to next ${kind.toUpperCase()} at Step #${target + 1}`;
        } else {
            this.pauseReasonMessage = `No further ${kind.toUpperCase()} events after Step #${this.replayStepIndex + 1}`;
        }
    }

    handleTogglePauseOnError() {
        this.pauseOnError = !this.pauseOnError;
    }
    handleTogglePauseOnSoql() {
        this.pauseOnSoql = !this.pauseOnSoql;
    }
    handleTogglePauseOnDml() {
        this.pauseOnDml = !this.pauseOnDml;
    }

    handleWatchVarChange(event) {
        this.watchVarName = event.target.value;
    }

    handleVarSearchChange(event) {
        this.varSearch = event.target.value;
    }

    handleToggleVarChangedOnly() {
        this.varChangedOnly = !this.varChangedOnly;
    }

    handleReplayBottomTabChange(event) {
        const tab = event.currentTarget.dataset.tab;
        if (tab) {
            this.replayBottomTab = tab;
        }
    }

    handleJumpToStackFrame(event) {
        const idx = Number(event.currentTarget.dataset.step);
        if (!Number.isNaN(idx)) {
            this.stopPlayback();
            this.pauseReasonMessage = '';
            this.replayStepIndex = idx;
        }
    }

    handleJumpToRawFromReplay() {
        if (this.replayCurrentLineNumber > 0) {
            this.jumpToRawLine(this.replayCurrentLineNumber);
        }
    }

    handleInspectRecordId(event) {
        const recordId = event.currentTarget.dataset.id;
        if (recordId) {
            this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId } }));
        }
    }

    handleWindowKeyDown(event) {
        if (!this._isActiveTab || !event || this.activeView !== 'replay' || !this.hasReplaySteps) return;
        const action = getReplayShortcutAction(event);
        if (!action) return;
        if (isEditableEventTarget(event, this.template)) return;

        event.preventDefault();
        if (action === 'togglePlay') {
            this.handleTogglePlay();
        } else if (action === 'stepForward') {
            this.handleStepForward();
        } else if (action === 'stepBack') {
            this.handleStepBack();
        } else if (action === 'stepOver') {
            this.handleStepOver();
        } else if (action === 'stepOut') {
            this.handleStepOut();
        }
    }

    jumpToReplayAtEvent(eventIndex, lineNumber) {
        if (!this.replaySession) return;
        this.stopPlayback();
        this.pauseReasonMessage = '';
        let stepIdx = findStepForEventIndex(this.replaySession, eventIndex);
        if (stepIdx <= 0 && lineNumber > 0) {
            stepIdx = findNearestStepForLine(this.replaySession, lineNumber);
        }
        this.replayStepIndex = stepIdx;
        this.activeView = 'replay';
    }

    // =========================================================================
    // VIEW 4: GOVERNOR LIMITS & PERFORMANCE ANALYSIS
    // =========================================================================

    get limitNamespaceOptions() {
        const list = (this.analysis && this.analysis.limitNamespaces) || [];
        return list.map((ns) => ({
            value: ns,
            label: ns,
            selected: ns === this.selectedLimitNamespace
        }));
    }

    get hasLimitNamespaces() {
        return this.limitNamespaceOptions.length > 0;
    }

    get activeNamespaceLimits() {
        if (!this.analysis || !this.selectedLimitNamespace) return [];
        const metrics = this.analysis.limitsByNamespace[this.selectedLimitNamespace] || [];
        return metrics.map((m) => ({
            ...m,
            barStyle: `width: ${m.barWidthPct.toFixed(1)}%;`,
            barClass: `limit-bar-fill severity-${m.severity}`,
            pctClass: `limit-pct severity-${m.severity}`,
            pctLabel: `${m.percent.toFixed(1)}%`
        }));
    }

    get isAnalysisSoql() {
        return this.analysisSubTab === 'soql';
    }
    get isAnalysisDml() {
        return this.analysisSubTab === 'dml';
    }
    get isAnalysisCallouts() {
        return this.analysisSubTab === 'callouts';
    }
    get isAnalysisMethods() {
        return this.analysisSubTab === 'methods';
    }
    get isAnalysisErrors() {
        return this.analysisSubTab === 'errors';
    }

    get chipAnalysisSoqlClass() {
        return `filter-chip ${this.isAnalysisSoql ? 'active' : ''}`;
    }
    get chipAnalysisDmlClass() {
        return `filter-chip ${this.isAnalysisDml ? 'active' : ''}`;
    }
    get chipAnalysisCalloutsClass() {
        return `filter-chip ${this.isAnalysisCallouts ? 'active' : ''}`;
    }
    get chipAnalysisMethodsClass() {
        return `filter-chip ${this.isAnalysisMethods ? 'active' : ''}`;
    }
    get chipAnalysisErrorsClass() {
        return `filter-chip ${this.isAnalysisErrors ? 'active' : ''}`;
    }
    get chipGroupDuplicateSoqlClass() {
        return `filter-chip ${this.groupDuplicateSoql ? 'active' : ''}`;
    }

    get soqlAnalysisRows() {
        if (!this.analysis) return [];
        if (this.groupDuplicateSoql) {
            return this.analysis.soqlGrouped.map((g) => ({
                id: g.key,
                query: g.query,
                count: g.count,
                isDuplicate: g.isDuplicate,
                rowsLabel: g.totalRows,
                durationLabel: `${g.totalDurationMs.toFixed(2)} ms`,
                avgLabel: `${g.avgDurationMs.toFixed(2)} ms`,
                explainPlan: g.explainPlan,
                hasExplainPlan: Boolean(g.explainPlan),
                lineNumber: g.firstLineNumber,
                eventIndex: g.firstEventIndex
            }));
        }
        return this.analysis.soqlExecutions.map((s) => ({
            id: s.id,
            query: s.query,
            count: 1,
            isDuplicate: false,
            rowsLabel: s.rows !== null && s.rows !== undefined ? s.rows : '—',
            durationLabel: `${s.durationMs.toFixed(2)} ms`,
            avgLabel: `${s.durationMs.toFixed(2)} ms`,
            explainPlan: s.explainPlan,
            hasExplainPlan: Boolean(s.explainPlan),
            lineNumber: s.lineNumber,
            eventIndex: s.eventIndex
        }));
    }

    get hasSoqlAnalysisRows() {
        return this.soqlAnalysisRows.length > 0;
    }

    get dmlAnalysisRows() {
        if (!this.analysis) return [];
        return this.analysis.dmlOperations.map((d) => ({
            ...d,
            durationLabel: `${d.durationMs.toFixed(2)} ms`,
            offsetLabel: `${d.offsetMs.toFixed(1)} ms`
        }));
    }

    get hasDmlAnalysisRows() {
        return this.dmlAnalysisRows.length > 0;
    }

    get calloutAnalysisRows() {
        if (!this.analysis) return [];
        return this.analysis.callouts.map((c) => ({
            ...c,
            durationLabel: `${c.durationMs.toFixed(2)} ms`,
            statusLabel: c.statusCode ? `${c.statusCode} ${c.status}`.trim() : c.status || 'Pending/Unknown',
            badgeClass: c.isError ? 'type-badge error' : 'type-badge good'
        }));
    }

    get hasCalloutAnalysisRows() {
        return this.calloutAnalysisRows.length > 0;
    }

    get methodHotspotRows() {
        if (!this.analysis) return [];
        const sorted = [...this.analysis.methodHotspots];
        if (this.methodSortBy === 'total') {
            sorted.sort((a, b) => b.totalDurationMs - a.totalDurationMs);
        } else if (this.methodSortBy === 'count') {
            sorted.sort((a, b) => b.count - a.count);
        } else {
            sorted.sort((a, b) => b.selfDurationMs - a.selfDurationMs);
        }
        return sorted.slice(0, 100).map((m) => ({
            ...m,
            selfLabel: `${m.selfDurationMs.toFixed(2)} ms`,
            totalLabel: `${m.totalDurationMs.toFixed(2)} ms`,
            avgLabel: `${m.avgDurationMs.toFixed(2)} ms`,
            maxLabel: `${m.maxDurationMs.toFixed(2)} ms`,
            pctLabel: `${m.percentOfTotal.toFixed(1)}%`
        }));
    }

    get hasMethodHotspots() {
        return this.methodHotspotRows.length > 0;
    }

    get errorAnalysisRows() {
        if (!this.analysis) return [];
        return this.analysis.errors.map((e) => ({
            ...e,
            offsetLabel: `${e.offsetMs.toFixed(1)} ms`
        }));
    }

    get hasErrorAnalysisRows() {
        return this.errorAnalysisRows.length > 0;
    }

    get methodSortOptions() {
        return [
            { value: 'self', label: 'Sort: Self Time', selected: this.methodSortBy === 'self' },
            { value: 'total', label: 'Sort: Total Time', selected: this.methodSortBy === 'total' },
            { value: 'count', label: 'Sort: Call Count', selected: this.methodSortBy === 'count' }
        ];
    }

    handleLimitNamespaceChange(event) {
        this.selectedLimitNamespace = event.target.value;
    }

    handleAnalysisSubTabChange(event) {
        const tab = event.currentTarget.dataset.sub;
        if (tab) {
            this.analysisSubTab = tab;
        }
    }

    handleToggleGroupDuplicateSoql() {
        this.groupDuplicateSoql = !this.groupDuplicateSoql;
    }

    handleMethodSortChange(event) {
        this.methodSortBy = event.target.value;
    }

    handleOpenSoqlInExport(event) {
        const query = event.currentTarget.dataset.query;
        if (query) {
            this.dispatchEvent(new CustomEvent('openquery', { detail: { query } }));
        }
    }

    handleReplayFromAnalysisRow(event) {
        const evIdx = Number(event.currentTarget.dataset.eventIndex);
        const line = Number(event.currentTarget.dataset.line);
        this.jumpToReplayAtEvent(evIdx, line);
    }

    handleJumpToRawFromAnalysisRow(event) {
        const line = Number(event.currentTarget.dataset.line);
        this.jumpToRawLine(line);
    }

    // =========================================================================
    // VIEW 5: ENHANCED RAW LOG
    // =========================================================================

    get rawFilterChips() {
        const defs = [
            { key: 'ALL', label: 'Full Log' },
            { key: 'USER_DEBUG', label: 'USER_DEBUG Only' },
            { key: 'ERRORS', label: 'Exceptions & Errors' },
            { key: 'SOQL', label: 'SOQL Queries' },
            { key: 'DML', label: 'DML' },
            { key: 'FLOW', label: 'Flow & Validation' },
            { key: 'LIMITS', label: 'Governor Limits' }
        ];
        return defs.map((d) => ({
            ...d,
            chipClass: `filter-chip ${this.rawFilterMode === d.key ? 'active' : ''}`
        }));
    }

    get rawLineEntries() {
        if (!this.parsedLog) {
            return { lines: [], totalMatched: 0, isCapped: false };
        }
        const cache = this._rawLinesCache;
        if (
            cache &&
            cache.parsedLog === this.parsedLog &&
            cache.rawFilterMode === this.rawFilterMode &&
            cache.rawSearch === this.rawSearch &&
            cache.highlightedLineNumber === this.highlightedLineNumber &&
            cache.focusedRawWindow === this.focusedRawWindow &&
            cache.showAllRawLines === this.showAllRawLines
        ) {
            return cache.result;
        }

        const allLines = this.parsedLog.lines;
        const search = (this.rawSearch || '').trim().toLowerCase();
        let result;

        if (this.focusedRawWindow && this.highlightedLineNumber) {
            const center = this.highlightedLineNumber - 1;
            const startIdx = Math.max(0, center - 80);
            const endIdx = Math.min(allLines.length - 1, center + 120);
            const slice = [];
            for (let i = startIdx; i <= endIdx; i++) {
                const ln = i + 1;
                const isHl = ln === this.highlightedLineNumber;
                slice.push({
                    lineNumber: ln,
                    text: allLines[i],
                    rowClass: `raw-line-row ${isHl ? 'highlighted' : ''}`
                });
            }
            result = { lines: slice, totalMatched: slice.length, isCapped: false };
        } else {
            const limit = this.showAllRawLines ? allLines.length : DEFAULT_RAW_LINE_CAP;
            const matched = [];
            let totalMatched = 0;
            for (let i = 0; i < allLines.length; i++) {
                const line = allLines[i];
                if (this.rawFilterMode === 'USER_DEBUG' && !line.includes('|USER_DEBUG|')) continue;
                if (
                    this.rawFilterMode === 'ERRORS' &&
                    !line.includes('EXCEPTION_THROWN') &&
                    !line.includes('FATAL_ERROR') &&
                    !line.includes('VALIDATION_FAIL') &&
                    !line.includes('FLOW_ELEMENT_ERROR') &&
                    !line.includes('WF_FLOW_ACTION_ERROR')
                ) {
                    continue;
                }
                if (
                    this.rawFilterMode === 'SOQL' &&
                    !line.includes('SOQL_EXECUTE_') &&
                    !line.includes('SOSL_EXECUTE_')
                ) {
                    continue;
                }
                if (this.rawFilterMode === 'DML' && !line.includes('DML_')) continue;
                if (
                    this.rawFilterMode === 'FLOW' &&
                    !line.includes('|FLOW_') &&
                    !line.includes('VALIDATION_') &&
                    !line.includes('|WF_')
                ) {
                    continue;
                }
                if (
                    this.rawFilterMode === 'LIMITS' &&
                    !line.includes('LIMIT_USAGE') &&
                    !line.includes('Number of ') &&
                    !line.includes('Maximum ')
                ) {
                    continue;
                }
                if (search && !line.toLowerCase().includes(search)) continue;

                totalMatched += 1;
                if (matched.length < limit) {
                    const ln = i + 1;
                    matched.push({
                        lineNumber: ln,
                        text: line,
                        rowClass: `raw-line-row ${ln === this.highlightedLineNumber ? 'highlighted' : ''}`
                    });
                }
            }

            result = {
                lines: matched,
                totalMatched,
                isCapped: totalMatched > matched.length
            };
        }

        this._rawLinesCache = {
            parsedLog: this.parsedLog,
            rawFilterMode: this.rawFilterMode,
            rawSearch: this.rawSearch,
            highlightedLineNumber: this.highlightedLineNumber,
            focusedRawWindow: this.focusedRawWindow,
            showAllRawLines: this.showAllRawLines,
            result
        };
        return result;
    }

    get displayedRawLines() {
        return this.rawLineEntries.lines;
    }

    get hasDisplayedRawLines() {
        return this.displayedRawLines.length > 0;
    }

    get isRawLinesCapped() {
        return this.rawLineEntries.isCapped;
    }

    get totalRawMatchedCount() {
        return this.rawLineEntries.totalMatched;
    }

    get isFocusedRawBannerVisible() {
        return Boolean(this.focusedRawWindow && this.highlightedLineNumber);
    }

    handleRawFilterModeChange(event) {
        const mode = event.currentTarget.dataset.mode;
        if (mode) {
            this.rawFilterMode = mode;
            this.focusedRawWindow = false;
        }
    }

    handleRawSearchChange(event) {
        this.rawSearch = event.target.value;
        this.focusedRawWindow = false;
    }

    handleShowFullRawFromWindow() {
        this.focusedRawWindow = false;
    }

    handleShowAllRawLines() {
        this.showAllRawLines = true;
    }

    handleReplayFromRawLine(event) {
        const line = Number(event.currentTarget.dataset.line);
        if (!Number.isNaN(line) && this.replaySession) {
            const stepIdx = findNearestStepForLine(this.replaySession, line);
            this.stopPlayback();
            this.pauseReasonMessage = '';
            this.replayStepIndex = stepIdx;
            this.activeView = 'replay';
        }
    }

    jumpToRawLine(lineNumber) {
        if (!lineNumber) return;
        this.rawFilterMode = 'ALL';
        this.rawSearch = '';
        this.highlightedLineNumber = lineNumber;
        this.focusedRawWindow = true;
        this.activeView = 'raw';
    }
}
