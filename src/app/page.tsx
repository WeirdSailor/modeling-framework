'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useModellingStore } from '@/store/useModellingStore'
import type { AppSection, ModellingAction, OperationType, UserId } from '@/models/types'
import { fetchAllData, fetchHistoricalData } from '@/services/elexon'
import { loadAreaRequirements, saveAreaRequirements } from '@/services/requirementsSync'
import { dateToSp, dateToSettlementDate } from '@/utils/settlements'
import { isUnitPnCommitted } from '@/utils/margin'
import { EXCLUDED_FUEL_TYPES, PULLBACK_FUEL_TYPES } from '@/utils/fuelTypes'
import { MarginChart } from '@/components/MarginChart'
import DraftSidebar from '@/components/DraftSidebar'
import DraftDetails from '@/components/DraftDetails'
import AvailableTable from '@/components/AvailableTable'
import SelectedTable from '@/components/SelectedTable'
import ConfigPanel, { type TweakState } from '@/components/ConfigPanel'
import ConfirmModal from '@/components/ConfirmModal'
import FeedbackModal from '@/components/FeedbackModal'
import PromotedTab from '@/components/PromotedTab'
import RedeclareTab from '@/components/RedeclareTab'
import BatterySummaryTab from '@/components/BatterySummaryTab'
import BatteryRedeclareTab from '@/components/BatteryRedeclareTab'
import BatteryReliabilityTab from '@/components/BatteryReliabilityTab'
import type { AsServicesFilter } from '@/components/BatteryFilters'
import GraphTab from '@/components/GraphTab'
import RequirementsTab from '@/components/RequirementsTab'
import Dashboard from '@/components/Dashboard'
import OperationalDashboard from '@/dashboard2/components/OperationalDashboard'
import type { DrillDownEvent } from '@/dashboard2/types'
import ConstraintsDetailPage from '@/components/ConstraintsDetailPage'
import OperationalAreaDetailPage from '@/components/OperationalAreaDetailPage'
import ScheduleTab from '@/components/schedule/ScheduleTab'
import type { CandidateGroup } from '@/components/schedule/candidateGroups'
import type { ScheduleFilters } from '@/utils/candidateFilters'
import { workingPlanAsDraft, workingPlanDraftId } from '@/utils/workingPlan'
import { useAreaSources } from '@/dashboard2/state/areaSources'
import AreaChart from '@/components/AreaChart'
import InertiaChartViews from '@/components/InertiaChartViews'
import type { AreaId } from '@/config/areas'
import { AREAS, getArea } from '@/config/areas'
import { computeAreaStatus } from '@/utils/areaAggregates'

type Tab = 'dashboard' | 'dashboard2' | 'constraints' | 'areaDetail' | 'workspace' | 'schedule' | 'chart' | 'promoted' | 'redeclare' | 'graph' | 'requirements'
type BatteryTab = 'summary' | 'redeclare' | 'reliability'

interface ConfirmState {
  message: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
}

let toastTimer: ReturnType<typeof setTimeout> | undefined

const STATUS_DOT_COLOR: Record<string, string> = {
  shortfall: '#ef4444',
  tight:     '#f59e0b',
  ok:        '#22c55e',
}

export default function Home() {
  // ── tweaks ──
  const [tweaks, setTweaksState] = useState<TweakState>({
    theme: 'dark',
    layout: 'three-col',
    showSidebar: true,
    selectionPattern: 'buttons',
    reservePct: 10,
    chartInteractionMode: 'twoClick',
    schedulePicker: 'typeFirst',
    solveDestination: 'schedule',
  })
  const setTweak = useCallback(<K extends keyof TweakState>(key: K, value: TweakState[K]) => {
    setTweaksState(prev => ({ ...prev, [key]: value }))
  }, [])

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', tweaks.theme)
  }, [tweaks.theme])

  const [activeTab, setActiveTab] = useState<Tab>('dashboard2')
  const [activeSection, setActiveSection] = useState<AppSection>('balancing')
  const [activeBatteryTab, setActiveBatteryTab] = useState<BatteryTab>('summary')
  const handleSectionChange = useCallback((section: AppSection) => {
    setActiveSection(section)
    setActiveTab('dashboard')
    setActiveBatteryTab('summary')
  }, [])
  const [activeAreaTab, setActiveAreaTab] = useState<AreaId>('margin')
  const [hiddenDraftIds, setHiddenDraftIds] = useState<Set<string>>(new Set())
  const toggleDraftChartVisibility = useCallback((id: string) => {
    setHiddenDraftIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }, [])
  const [showConfig, setShowConfig] = useState(false)
  const { sources: d2Sources, setSource: setD2Source, resetSources: resetD2Sources } = useAreaSources()
  const [showFeedback, setShowFeedback] = useState(false)
  const [showArchive, setShowArchive] = useState(true)
  const [toast, setToast] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null)
  const [voltageArea, setVoltageArea] = useState('')
  const [scenario, setScenario] = useState('none')
  const [gspFilter, setGspFilter] = useState<Record<string, 'include' | 'exclude'>>({})
  const [scheduleFilters, setScheduleFilters] = useState<ScheduleFilters>({
    typeFilter: new Set(), gspFilter: {}, asFilter: { sr: false, qr: false },
    deRatePct: 0, priceThreshold: '', selectedCard: 'usable',
  })
  const [scheduleCandidateGroups, setScheduleCandidateGroups] = useState<Partial<Record<UserId, CandidateGroup>>>({})
  const [batteryGspFilter, setBatteryGspFilter] = useState<Record<string, 'include' | 'exclude'>>({})
  const [batteryAsFilter, setBatteryAsFilter] = useState<AsServicesFilter>({ sr: false, qr: false })
  const [batteryTfIndex, setBatteryTfIndex] = useState(0)
  const [batteryDeRatePct, setBatteryDeRatePct] = useState(0)
  const [batteryPriceThreshold, setBatteryPriceThreshold] = useState('')
  const [solveTarget, setSolveTarget] = useState<{
    fromSp: number
    toSp: number
    area: AreaId
    worstDeficitMw: number
    adjustedMw: number
  } | null>(null)
  // Deficit Solver checkbox/highlight state for AvailableTable, lifted here because
  // AvailableTable unmounts every time the Workspace tab is left (see its own
  // "activeTab === 'workspace'" guard below) — state local to that component would
  // reset on every remount and cause the covering-set seed to re-run against units
  // already moved into the draft, re-ticking/re-highlighting the next batch of rows.
  const [availablePendingIds, setAvailablePendingIds] = useState<Set<string>>(new Set())
  const [availableDisplayCoveringSet, setAvailableDisplayCoveringSet] = useState<Set<string>>(new Set())
  const [availableSeededSolveMw, setAvailableSeededSolveMw] = useState<number | null>(null)
  const [clearSelectionKey, setClearSelectionKey] = useState(0)
  const [solvePanelVisible, setSolvePanelVisible] = useState(false)
  const [dataMode, setDataMode] = useState<'real' | 'historical'>('real')
  const [historicalDate, setHistoricalDate] = useState<string>(
    () => dateToSettlementDate(new Date(Date.now() - 24 * 60 * 60 * 1000))
  )
  const [historicalStartSp, setHistoricalStartSp] = useState<number>(
    () => dateToSp(new Date())
  )

  // ── store ──
  const units             = useModellingStore(s => s.units)
  const settlementPeriods = useModellingStore(s => s.settlementPeriods)
  const drafts            = useModellingStore(s => s.drafts)
  const activeDraftId     = useModellingStore(s => s.activeDraftId)
  const isLoading         = useModellingStore(s => s.isLoading)
  const error             = useModellingStore(s => s.error)
  const setLoading        = useModellingStore(s => s.setLoading)
  const setError          = useModellingStore(s => s.setError)
  const setUnits          = useModellingStore(s => s.setUnits)
  const setSPs            = useModellingStore(s => s.setSettlementPeriods)
  const clearAllDrafts    = useModellingStore(s => s.clearAllDrafts)
  const createDraft       = useModellingStore(s => s.createDraft)
  const setActiveDraft    = useModellingStore(s => s.setActiveDraft)
  const addUnitsToDraft   = useModellingStore(s => s.addUnitsToDraft)
  const removeUnitFromDraft = useModellingStore(s => s.removeUnitFromDraft)
  const renameDraft             = useModellingStore(s => s.renameDraft)
  const updateDraftDescription  = useModellingStore(s => s.updateDraftDescription)
  const updateDraftWindow = useModellingStore(s => s.updateDraftWindow)
  const updateUnitNotes   = useModellingStore(s => s.updateUnitNotes)
  const updateUnitReason        = useModellingStore(s => s.updateUnitReason)
  const updateUnitOperationType = useModellingStore(s => s.updateUnitOperationType)
  const updateUnitWindow        = useModellingStore(s => s.updateUnitWindow)
  const currentUser       = useModellingStore(s => s.currentUser)
  const setCurrentUser    = useModellingStore(s => s.setCurrentUser)
  const duplicateDraft    = useModellingStore(s => s.duplicateDraft)
  const shareDraft        = useModellingStore(s => s.shareDraft)
  const unshareDraft      = useModellingStore(s => s.unshareDraft)
  const promoteDraft       = useModellingStore(s => s.promoteDraft)
  const discardDraft      = useModellingStore(s => s.discardDraft)
  const reopenDraft       = useModellingStore(s => s.reopenDraft)
  const deleteDraft       = useModellingStore(s => s.deleteDraft)
  const dataOverrides     = useModellingStore(s => s.dataOverrides)
  const setDataOverride   = useModellingStore(s => s.setDataOverride)
  const clearDataOverride = useModellingStore(s => s.clearDataOverride)
  const clearAllDataOverrides = useModellingStore(s => s.clearAllDataOverrides)
  const unitServices      = useModellingStore(s => s.unitServices)
  const setUnitService    = useModellingStore(s => s.setUnitService)
  const areaRequirements       = useModellingStore(s => s.areaRequirements)
  const setAllAreaRequirements = useModellingStore(s => s.setAllAreaRequirements)
  const areaThresholds         = useModellingStore(s => s.areaThresholds)
  const setAllAreaThresholds   = useModellingStore(s => s.setAllAreaThresholds)
  const workingPlans          = useModellingStore(s => s.workingPlans)
  const setWorkingPlanWindow  = useModellingStore(s => s.setWorkingPlanWindow)

  // ── requirements sync ──
  const requirementsReady = useRef(false)

  useEffect(() => {
    loadAreaRequirements().then(result => {
      if (result) {
        setAllAreaRequirements(result.requirements)
        setAllAreaThresholds(result.thresholds)
      }
      requirementsReady.current = true
    })
  }, [setAllAreaRequirements, setAllAreaThresholds])

  useEffect(() => {
    if (!requirementsReady.current) return
    const timer = setTimeout(() => { void saveAreaRequirements(areaRequirements, areaThresholds) }, 500)
    return () => clearTimeout(timer)
  }, [areaRequirements, areaThresholds])

  // ── data fetch ──
  const loadData = useCallback(async () => {
    clearAllDrafts()
    setLoading(true)
    setError(null)
    try {
      const { units, settlementPeriods } = await fetchAllData()
      setUnits(units)
      setSPs(settlementPeriods)
      setSolveTarget(null)
      setAvailablePendingIds(new Set())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data')
    } finally {
      setLoading(false)
    }
  }, [setLoading, setError, setUnits, setSPs, clearAllDrafts])

  const loadHistoricalData = useCallback(async (date: string, startSp: number) => {
    const doLoad = async () => {
      clearAllDrafts()
      setLoading(true)
      setError(null)
      try {
        const { units, settlementPeriods } = await fetchHistoricalData(date, startSp)
        setUnits(units)
        setSPs(settlementPeriods)
        setSolveTarget(null)
        setAvailablePendingIds(new Set())
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load historical data')
      } finally {
        setLoading(false)
      }
    }

    const hasWorkingPlans = Object.values(workingPlans).some(p => (p?.length ?? 0) > 0)
    if (drafts.length > 0 || hasWorkingPlans) {
      setConfirmState({
        message: 'Loading new data will delete all current drafts and working plans. Continue?',
        confirmLabel: 'Load data',
        danger: true,
        onConfirm: () => {
          setConfirmState(null)
          void doLoad()
        },
      })
    } else {
      await doLoad()
    }
  }, [clearAllDrafts, setLoading, setError, setUnits, setSPs, drafts, workingPlans, setConfirmState])

  useEffect(() => { loadData() }, [loadData])

  // ── auto-select first draft ──
  useEffect(() => {
    if (!activeDraftId && drafts.length > 0) {
      const myDrafts = drafts.filter(d => d.ownerId === currentUser)
      const first = myDrafts.find(d => d.status === 'draft') ?? myDrafts[0] ?? drafts[0]
      setActiveDraft(first.id)
    }
  }, [drafts, activeDraftId, setActiveDraft, currentUser])

  // ── toast ──
  const flashToast = useCallback((msg: string) => {
    setToast(msg)
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => setToast(null), 1800)
  }, [])

  const handleSolveSelect = useCallback((fromSp: number, toSp: number, worstDeficitMw: number) => {
    setSolveTarget({ area: 'margin', fromSp, toSp, worstDeficitMw, adjustedMw: Math.abs(worstDeficitMw) })
    setSolvePanelVisible(true)
  }, [])

  const handleAreaSolveSelect = useCallback((fromSp: number, toSp: number, worstDeficitMw: number) => {
    setSolveTarget({ area: activeAreaTab, fromSp, toSp, worstDeficitMw, adjustedMw: Math.abs(worstDeficitMw) })
    setSolvePanelVisible(true)
  }, [activeAreaTab])

  const handleSolveMwChange = useCallback((mw: number) => {
    setSolveTarget(t => t ? { ...t, adjustedMw: Math.max(1, mw) } : t)
  }, [])

  const handleSolveNavigate = useCallback(() => {
    if (!solveTarget) return
    if (tweaks.solveDestination === 'schedule') {
      setWorkingPlanWindow(solveTarget.fromSp, solveTarget.toSp)
      setScheduleCandidateGroups(prev => ({ ...prev, [currentUser]: solveTarget.area === 'inertia' ? 'inertia' : 'syncs' }))
      setSolvePanelVisible(false)
      setClearSelectionKey(k => k + 1)
      setScenario(getArea(activeAreaTab).defaultScenario)
      setActiveTab('schedule')
      return
    }
    const draftId = createDraft()
    updateDraftWindow(draftId, solveTarget.fromSp, solveTarget.toSp)
    setSolvePanelVisible(false)
    setClearSelectionKey(k => k + 1)
    setScenario(getArea(activeAreaTab).defaultScenario)
    setActiveTab('workspace')
  }, [solveTarget, createDraft, updateDraftWindow, setScenario, activeAreaTab, tweaks.solveDestination, setWorkingPlanWindow, currentUser])

  const handleDashboardTileClick = useCallback((area: AreaId) => {
    setActiveAreaTab(area)
    setActiveTab('chart')
  }, [])

  // Dashboard drill-down preserves the selected window for each detail page.
  const [constraintsSpCount, setConstraintsSpCount] = useState(8)
  const [dashboardDetail, setDashboardDetail] = useState<DrillDownEvent | null>(null)
  const handleDashboard2DrillDown = useCallback((e: DrillDownEvent) => {
    if (e.areaId === 'posMargin' || e.areaId === 'negMargin') {
      handleDashboardTileClick('margin')
      return
    }
    if (e.areaId === 'inertia') {
      handleDashboardTileClick('inertia')
      return
    }
    if (e.areaId !== 'constraints') {
      setDashboardDetail(e)
      setActiveTab('areaDetail')
      return
    }
    if (e.window) {
      const sps = Math.round((Date.parse(e.window.end) - Date.parse(e.window.start)) / 1_800_000)
      if (sps > 0) setConstraintsSpCount(sps)
    }
    setActiveTab('constraints')
  }, [handleDashboardTileClick])

  // ── derived data ──
  const activeDraft = drafts.find(d => d.id === activeDraftId) ?? null

  const promotedUnitIds = useMemo(() => new Set(
    drafts.filter(d => d.status === 'promoted').flatMap(d => d.actions.map(a => a.bmUnitId))
  ), [drafts])

  // The current operator's working plan, drawn like a draft on AreaChart (spec §8.4).
  const draftsWithWorkingPlan = useMemo(() => {
    const wp = workingPlanAsDraft(workingPlans[currentUser], currentUser)
    return wp ? [...drafts, wp] : drafts
  }, [drafts, workingPlans, currentUser])

  const pnCommittedUnitIds = useMemo(() => new Set(
    units
      .filter(u => settlementPeriods.some(sp => isUnitPnCommitted(u.bmUnitId, sp)))
      .map(u => u.bmUnitId)
  ), [units, settlementPeriods])

  const availableUnits = useMemo(() =>
    units.filter(u =>
      !EXCLUDED_FUEL_TYPES.has(u.fuelType) &&
      u.registeredCapacity > 0 &&
      !promotedUnitIds.has(u.bmUnitId) &&
      !pnCommittedUnitIds.has(u.bmUnitId)
    )
  , [units, promotedUnitIds, pnCommittedUnitIds])

  // Wind units for Pullback — not filtered by pnCommittedUnitIds since generating
  // wind is exactly what we want to curtail
  const pullbackUnits = useMemo(() =>
    units.filter(u =>
      PULLBACK_FUEL_TYPES.has(u.fuelType) &&
      u.registeredCapacity > 0 &&
      !promotedUnitIds.has(u.bmUnitId)
    )
  , [units, promotedUnitIds])

  const unitsForAvailableTable = scenario === 'pullback' ? pullbackUnits : availableUnits

  const unitPnByBmUnit = useMemo<Record<string, number>>(() => {
    const out: Record<string, number> = {}
    for (const u of units) {
      let max = 0
      for (const sp of settlementPeriods) {
        const pn = sp.pn[u.bmUnitId] ?? 0
        if (pn > max) max = pn
      }
      // Fall back to SEL for cold units with no PN data in the window
      out[u.bmUnitId] = max > 0 ? max : (u.sel ?? 0)
    }
    return out
  }, [units, settlementPeriods])

  const unitById = useMemo(() => new Map(units.map(u => [u.bmUnitId, u])), [units])

  const batteryUnits = useMemo(() =>
    units.filter(u => u.fuelType === 'BATTERY')
  , [units])

  const activeDraftUnitIds = useMemo(
    () => new Set(activeDraft?.actions.map(a => a.bmUnitId) ?? []),
    [activeDraft]
  )

  const otherDraftUnitMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const d of drafts) {
      if (d.id === activeDraftId || d.status !== 'draft') continue
      for (const a of d.actions) {
        const names = map.get(a.bmUnitId)
        if (names) names.push(d.name)
        else map.set(a.bmUnitId, [d.name])
      }
    }
    return map
  }, [drafts, activeDraftId])

  // ── helpers ──
  function fmtSlot(sp: number | undefined): string {
    if (!sp) return '—'
    const found = settlementPeriods.find(s => s.settlementPeriod === sp)
    return found ? found.startTime.slice(11, 16) : `SP ${sp}`
  }

  // ── handlers ──
  function handleCreateDraft() {
    createDraft()
    flashToast('New draft created')
  }

  function handleDuplicate() {
    if (!activeDraftId) return
    duplicateDraft(activeDraftId)
    flashToast('Draft duplicated')
  }

  function handlePromote() {
    if (!activeDraftId || !activeDraft) return
    setConfirmState({
      message: `Promote "${activeDraft.name}"?`,
      confirmLabel: 'Promote',
      onConfirm: () => {
        promoteDraft(activeDraftId)
        setSolveTarget(null)
        setAvailablePendingIds(new Set())
        flashToast('Draft promoted')
        setConfirmState(null)
      },
    })
  }

  function handleDiscard() {
    if (!activeDraftId || !activeDraft) return
    setConfirmState({
      message: `Discard "${activeDraft.name}"?`,
      confirmLabel: 'Discard',
      onConfirm: () => {
        discardDraft(activeDraftId)
        setSolveTarget(null)
        setAvailablePendingIds(new Set())
        flashToast('Draft discarded')
        setConfirmState(null)
      },
    })
  }

  function handleReopen() {
    if (!activeDraftId || !activeDraft) return
    const wasPromoted = activeDraft.status === 'promoted'
    reopenDraft(activeDraftId)
    flashToast(wasPromoted ? 'Draft unpromoted' : 'Draft restored')
  }

  function handleDelete() {
    if (!activeDraftId || !activeDraft) return
    setConfirmState({
      message: `Permanently delete "${activeDraft.name}"?`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        deleteDraft(activeDraftId)
        setSolveTarget(null)
        setAvailablePendingIds(new Set())
        flashToast('Draft deleted')
        setConfirmState(null)
      },
    })
  }

  const SCENARIO_REASON: Record<string, ModellingAction['reasonCode']> = {
    margin:   'MARGIN',
    inertia:  'INERTIA',
    voltage:  'VOLTAGE',
    reserve:  'RECOVERY_RESERVE',
    response: 'RESPONSE',
    pullback: 'MARGIN',
  }

  function handleAddUnits(ids: string[]) {
    if (!activeDraftId) return
    const reasonCode = SCENARIO_REASON[scenario] ?? 'MARGIN'
    addUnitsToDraft(activeDraftId, ids, reasonCode)
    flashToast(ids.length === 1 ? `Added ${ids[0]}` : `Added ${ids.length} units`)
  }

  function handleRemoveUnit(bmUnitId: string) {
    if (!activeDraftId) return
    removeUnitFromDraft(activeDraftId, bmUnitId)
    flashToast(`Removed ${bmUnitId}`)
  }

  function handleRemovePromotedUnits(removals: { draftId: string; bmUnitId: string }[]) {
    for (const { draftId, bmUnitId } of removals) {
      removeUnitFromDraft(draftId, bmUnitId)
    }
    flashToast(
      removals.length === 1
        ? `Removed ${removals[0].bmUnitId} from promoted draft`
        : `Removed ${removals.length} units from promoted drafts`
    )
  }

  const areaStatusMap = useMemo(() =>
    Object.fromEntries(
      AREAS.map(a => [
        a.id,
        computeAreaStatus(a.id, settlementPeriods, areaRequirements, 48, tweaks.reservePct),
      ])
    )
  , [settlementPeriods, areaRequirements, tweaks.reservePct])

  const isOwner = activeDraft?.ownerId === currentUser
  const readOnly = !activeDraft || activeDraft.status !== 'draft' || !isOwner

  const [sidebarOpen, setSidebarOpen] = useState(true)

  const appClass = [
    'app',
    'layout-' + tweaks.layout,
    tweaks.showSidebar ? 'with-sidebar' : 'no-sidebar',
    tweaks.showSidebar && !sidebarOpen ? 'sidebar-collapsed' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={appClass}>
      {tweaks.showSidebar && (
        <DraftSidebar
          drafts={drafts}
          activeId={activeDraftId}
          currentUser={currentUser}
          onSelectUser={setCurrentUser}
          onSelect={setActiveDraft}
          onCreate={handleCreateDraft}
          showArchive={showArchive}
          setShowArchive={setShowArchive}
          settlementPeriods={settlementPeriods}
          isLoading={isLoading}
          onRefresh={loadData}
          hiddenDraftIds={hiddenDraftIds}
          onToggleChartVisibility={toggleDraftChartVisibility}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(v => !v)}
          activeSection={activeSection}
          onSectionChange={handleSectionChange}
        />
      )}

      {activeSection === 'battery' && (
        <main className="workspace">
          {/* Tab bar */}
          <div className="tab-bar">
            <button
              className={`tab-btn${activeBatteryTab === 'summary' ? ' active' : ''}`}
              onClick={() => setActiveBatteryTab('summary')}
            >
              Summary
            </button>
            <button
              className={`tab-btn${activeBatteryTab === 'reliability' ? ' active' : ''}`}
              onClick={() => setActiveBatteryTab('reliability')}
            >
              Graph
            </button>
            <div className="tab-spacer" />
            <button
              className="tweaks-trigger"
              onClick={() => setActiveBatteryTab('redeclare')}
              style={{
                margin: '0 0 0 8px',
                ...(activeBatteryTab === 'redeclare' ? { borderColor: 'var(--accent)', color: 'var(--text)' } : {}),
              }}
            >
              Redeclare
            </button>
          </div>

          {/* All three tabs stay mounted so BatterySummaryTab's local filter state
              (GSP/AS Services filters, timeframe, card selection) survives
              switching tabs and back. */}
          <div style={{ display: activeBatteryTab === 'summary' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <BatterySummaryTab
              units={units}
              settlementPeriods={settlementPeriods}
              unitServices={unitServices}
              gspFilter={batteryGspFilter}
              onGspFilterChange={setBatteryGspFilter}
              asFilter={batteryAsFilter}
              onAsFilterChange={setBatteryAsFilter}
              tfIndex={batteryTfIndex}
              onTfIndexChange={setBatteryTfIndex}
              deRatePct={batteryDeRatePct}
              onDeRatePctChange={setBatteryDeRatePct}
              priceThreshold={batteryPriceThreshold}
              onPriceThresholdChange={setBatteryPriceThreshold}
            />
          </div>

          <div style={{ display: activeBatteryTab === 'redeclare' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <BatteryRedeclareTab
              units={batteryUnits}
              settlementPeriods={settlementPeriods}
              unitServices={unitServices}
              onSetService={setUnitService}
            />
          </div>

          <div style={{ display: activeBatteryTab === 'reliability' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <BatteryReliabilityTab
              units={batteryUnits}
              settlementPeriods={settlementPeriods}
              unitServices={unitServices}
              gspFilter={batteryGspFilter}
              onGspFilterChange={setBatteryGspFilter}
              asFilter={batteryAsFilter}
              onAsFilterChange={setBatteryAsFilter}
              tfIndex={batteryTfIndex}
              onTfIndexChange={setBatteryTfIndex}
              deRatePct={batteryDeRatePct}
              priceThreshold={batteryPriceThreshold}
            />
          </div>
        </main>
      )}

      {activeSection === 'balancing' && (
      <main className="workspace">
        {/* Tab bar */}
        <div className="tab-bar">
          <button
            className={`tab-btn${activeTab === 'dashboard2' || activeTab === 'constraints' || activeTab === 'areaDetail' ? ' active' : ''}`}
            onClick={() => setActiveTab('dashboard2')}
          >
            Dashboard
          </button>
          <button
            className={`tab-btn${activeTab === 'dashboard' ? ' active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
          >
            Dashboard 2
          </button>
          <button
            className={`tab-btn${activeTab === 'chart' ? ' active' : ''}`}
            onClick={() => setActiveTab('chart')}
          >
            Chart
          </button>
          <button
            className={`tab-btn${activeTab === 'workspace' ? ' active' : ''}`}
            onClick={() => setActiveTab('workspace')}
          >
            Workspace
          </button>
          <button
            className={`tab-btn${activeTab === 'schedule' ? ' active' : ''}`}
            onClick={() => setActiveTab('schedule')}
          >
            Schedule
          </button>
          <button
            className={`tab-btn${activeTab === 'promoted' ? ' active' : ''}`}
            onClick={() => setActiveTab('promoted')}
          >
            Promoted
          </button>
          <button
            className={`tab-btn${activeTab === 'graph' ? ' active' : ''}`}
            onClick={() => setActiveTab('graph')}
          >
            BMU Summary
          </button>
          <div className="tab-spacer" />
          {!tweaks.showSidebar && (
            <button
              className="tab-btn"
              style={{ fontSize: 11 }}
              onClick={loadData}
              disabled={isLoading}
            >
              {isLoading ? 'Loading…' : 'Refresh'}
            </button>
          )}
          <button
            className="tweaks-trigger"
            onClick={() => setActiveTab('redeclare')}
            style={{
              margin: '0 0 0 8px',
              ...(activeTab === 'redeclare' ? { borderColor: 'var(--accent)', color: 'var(--text)' } : {}),
            }}
          >
            Redeclare
          </button>
          <button
            className="tweaks-trigger"
            onClick={() => setActiveTab('requirements')}
            style={{
              margin: '0 0 0 6px',
              ...(activeTab === 'requirements' ? { borderColor: 'var(--accent)', color: 'var(--text)' } : {}),
            }}
          >
            Requirements
          </button>
          <button
            className="tweaks-trigger"
            onClick={() => setShowConfig(v => !v)}
            style={{ margin: '0 0 0 6px' }}
          >
            ⚙ Config
          </button>
          <button
            className="tweaks-trigger"
            onClick={() => setShowFeedback(true)}
            style={{ margin: '0 0 0 6px' }}
          >
            💬 Feedback
          </button>
        </div>

        {/* Dashboard tab */}
        {activeTab === 'dashboard' && (
          <Dashboard
            settlementPeriods={settlementPeriods}
            areaRequirements={areaRequirements}
            areaThresholds={areaThresholds}
            reservePct={tweaks.reservePct}
            drafts={drafts}
            dataOverrides={dataOverrides}
            onTileClick={handleDashboardTileClick}
          />
        )}

        {/* Dashboard 2 tab — cross-area operational awareness view */}
        {activeTab === 'dashboard2' && (
          <OperationalDashboard
            reservePct={tweaks.reservePct}
            areaSources={d2Sources}
            hiddenDraftIds={hiddenDraftIds}
            onDrillDown={handleDashboard2DrillDown}
          />
        )}

        {/* Constraints — level-2 detail page opened from Dashboard 2's CONSTRAINTS row */}
        {activeTab === 'constraints' && (
          <ConstraintsDetailPage
            initialSpCount={constraintsSpCount}
            onBack={() => setActiveTab('dashboard2')}
          />
        )}

        {activeTab === 'areaDetail' && dashboardDetail && dashboardDetail.areaId !== 'constraints' && (
          <OperationalAreaDetailPage
            areaId={dashboardDetail.areaId}
            initialWindow={dashboardDetail.window}
            source={d2Sources[dashboardDetail.areaId]}
            onBack={() => setActiveTab('dashboard2')}
          />
        )}

        {/* Schedule tab — Scheduling Actions (Docs/superpowers/specs/2026-11-21-scheduling-actions-design.md) */}
        {activeTab === 'schedule' && (
          <ScheduleTab
            picker={tweaks.schedulePicker}
            historical={dataMode === 'historical'}
            candidateGroup={scheduleCandidateGroups[currentUser] ?? 'syncs'}
            onCandidateGroupChange={group => setScheduleCandidateGroups(prev => ({ ...prev, [currentUser]: group }))}
            scenario={scenario}
            filters={scheduleFilters}
            onFiltersChange={setScheduleFilters}
            voltageArea={voltageArea}
            reservePct={tweaks.reservePct}
            reasonCode={SCENARIO_REASON[scenario] ?? 'MARGIN'}
            solveMw={solveTarget?.adjustedMw ?? null}
            solveUnit={solveTarget ? getArea(solveTarget.area).unit : 'MW'}
            showOnCharts={!hiddenDraftIds.has(workingPlanDraftId(currentUser))}
            onToggleShowOnCharts={() => toggleDraftChartVisibility(workingPlanDraftId(currentUser))}
            onWindowEdited={() => setSolveTarget(null)}
            onAdded={n => flashToast(n === 1 ? 'Added 1 action' : `Added ${n} actions`)}
            onCommitted={name => { setSolveTarget(null); flashToast(`Committed "${name}"`) }}
          />
        )}

        {/* Workspace tab */}
        {activeTab === 'workspace' && (
          <div className="workspace-content">
            {drafts.length === 0 ? (
              <div className="workspace-empty">
                <h2>No drafts yet</h2>
                <p>Create a draft to start modelling units.</p>
                <button className="btn btn-primary" onClick={handleCreateDraft}>
                  <span className="plus">+</span> New draft
                </button>
              </div>
            ) : activeDraft ? (
              <>
                <DraftDetails
                  draft={activeDraft}
                  settlementPeriods={settlementPeriods}
                  currentUser={currentUser}
                  onChangeName={name => renameDraft(activeDraftId!, name)}
                  onChangeDescription={desc => updateDraftDescription(activeDraftId!, desc)}
                  solveMw={solveTarget?.adjustedMw ?? null}
                  onSolveMwChange={handleSolveMwChange}
                  onChangeFrom={from => {
                    setSolveTarget(null)
                    updateDraftWindow(activeDraftId!, from, activeDraft.toPeriod)
                  }}
                  onChangeTo={to => {
                    setSolveTarget(null)
                    updateDraftWindow(activeDraftId!, activeDraft.fromPeriod, to)
                  }}
                  onPromote={handlePromote}
                  onDiscard={handleDiscard}
                  onReopen={handleReopen}
                  onDelete={handleDelete}
                  onDuplicate={handleDuplicate}
                  onShare={userId => shareDraft(activeDraftId!, userId)}
                  onUnshare={userId => unshareDraft(activeDraftId!, userId)}
                  scenario={scenario}
                  onScenarioChange={setScenario}
                  gspFilter={gspFilter}
                  onGspFilterChange={setGspFilter}
                />
                <div className={`workspace-grid grid-${tweaks.layout}`}>
                  <AvailableTable
                    units={unitsForAvailableTable}
                    unitPnByBmUnit={unitPnByBmUnit}
                    unitServices={unitServices}
                    activeDraftUnitIds={activeDraftUnitIds}
                    otherDraftUnitMap={otherDraftUnitMap}
                    selectionPattern={tweaks.selectionPattern}
                    readOnly={readOnly}
                    voltageArea={voltageArea}
                    scenario={scenario}
                    gspFilter={gspFilter}
                    onAddUnits={handleAddUnits}
                    solveMode={solveTarget !== null}
                    solveMw={solveTarget?.adjustedMw ?? null}
                    pendingIds={availablePendingIds}
                    setPendingIds={setAvailablePendingIds}
                    displayCoveringSet={availableDisplayCoveringSet}
                    setDisplayCoveringSet={setAvailableDisplayCoveringSet}
                    seededSolveMw={availableSeededSolveMw}
                    setSeededSolveMw={setAvailableSeededSolveMw}
                  />
                  <SelectedTable
                    draft={activeDraft}
                    unitById={unitById}
                    unitPnByBmUnit={unitPnByBmUnit}
                    unitServices={unitServices}
                    settlementPeriods={settlementPeriods}
                    readOnly={readOnly}
                    scenario={scenario}
                    onRemoveUnit={handleRemoveUnit}
                    onUpdateNotes={(bmUnitId, notes) =>
                      updateUnitNotes(activeDraftId!, bmUnitId, notes)
                    }
                    onUpdateReason={(bmUnitId, reasonCode) =>
                      updateUnitReason(activeDraftId!, bmUnitId, reasonCode)
                    }
                    onUpdateOperationType={(bmUnitId, operationType) =>
                      updateUnitOperationType(activeDraftId!, bmUnitId, operationType)
                    }
                    onUpdateUnitWindow={(bmUnitId, fromPeriod, toPeriod) =>
                      updateUnitWindow(activeDraftId!, bmUnitId, fromPeriod, toPeriod)
                    }
                  />
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* Chart tab */}
        {activeTab === 'chart' && (
          <div className="chart-tab" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {error && (
              <div className="error-banner">Error: {error}</div>
            )}
            {isLoading && (
              <div className="loading-banner">Loading data…</div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
              {/* Area selector */}
              {(() => {
                const st = areaStatusMap[activeAreaTab]
                const dotColor = STATUS_DOT_COLOR[st?.status ?? 'ok']
                const activeArea = AREAS.find(a => a.id === activeAreaTab)
                return (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 10,
                    padding: '6px 14px', borderBottom: '1px solid var(--border)',
                    background: 'var(--surface)', flexShrink: 0,
                  }}>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 500 }}>Area:</span>
                    <select
                      value={activeAreaTab}
                      onChange={e => setActiveAreaTab(e.target.value as AreaId)}
                      style={{
                        fontSize: 11, padding: '3px 8px',
                        border: '1px solid var(--border)', borderRadius: 4,
                        background: 'var(--bg)', color: 'var(--text)', cursor: 'pointer',
                      }}
                    >
                      {AREAS.map(a => {
                        const s = areaStatusMap[a.id]
                        const label = s?.status === 'shortfall' ? ` ⚠ ${a.name}` : a.name
                        return <option key={a.id} value={a.id}>{label}</option>
                      })}
                    </select>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, display: 'inline-block', flexShrink: 0 }} />
                    <span style={{ fontSize: 11, color: dotColor, fontWeight: 600 }}>
                      {st?.status === 'shortfall' ? 'Shortfall' : st?.status === 'tight' ? 'Tight' : 'OK'}
                    </span>
                    {st && (
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 4 }}>
                        {st.worstGap >= 0 ? '+' : ''}{Math.round(st.worstGap).toLocaleString()} {activeArea?.unit}
                      </span>
                    )}
                  </div>
                )
              })()}

              {/* Margin chart */}
              {activeAreaTab === 'margin' && (
                <MarginChart
                  hiddenDraftIds={hiddenDraftIds}
                  reservePct={tweaks.reservePct}
                  generalReserveRequirements={areaRequirements['general_reserve'] ?? []}
                  chartInteractionMode={tweaks.chartInteractionMode}
                  clearSelectionKey={clearSelectionKey}
                  onSolveSelect={handleSolveSelect}
                />
              )}

              {/* Non-Margin area charts */}
              {activeAreaTab !== 'margin' && (() => {
                const areaConfig = getArea(activeAreaTab)
                const reqs = areaRequirements[activeAreaTab] ?? []
                const ChartView = activeAreaTab === 'inertia' ? InertiaChartViews : AreaChart
                return (
                  <ChartView
                    area={areaConfig}
                    settlementPeriods={settlementPeriods}
                    areaRequirements={reqs}
                    drafts={draftsWithWorkingPlan}
                    units={units}
                    hiddenDraftIds={hiddenDraftIds}
                    chartInteractionMode={tweaks.chartInteractionMode}
                    onSolveSelect={handleAreaSolveSelect}
                    isLoading={isLoading}
                  />
                )
              })()}
            </div>

            {/* Solve bar */}
            <div style={{
              display: 'flex', alignItems: 'center', gap: 20,
              padding: '10px 16px',
              background: 'var(--bg-panel)',
              border: `1px solid ${solvePanelVisible ? '#6366f1' : 'var(--border)'}`,
              borderRadius: 8,
              flexShrink: 0,
            }}>
              {(['From', 'To', 'Duration', 'Worst Shortfall'] as const).map(lbl => {
                let val = '—'
                let color: string | undefined
                if (solveTarget && solvePanelVisible) {
                  const dur = (solveTarget.toSp - solveTarget.fromSp + 1) * 30
                  if (lbl === 'From')          val = fmtSlot(solveTarget.fromSp)
                  if (lbl === 'To')            val = fmtSlot(solveTarget.toSp)
                  if (lbl === 'Duration')      val = dur < 60 ? `${dur} min` : `${(dur / 60).toFixed(1)} h`
                  if (lbl === 'Worst Shortfall') {
                    val = `${Math.abs(solveTarget.worstDeficitMw).toLocaleString('en-GB', { maximumFractionDigits: 2 })} ${getArea(solveTarget.area).unit}`
                    color = '#ef4444'
                  }
                }
                return (
                  <div key={lbl} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-faint)' }}>{lbl}</span>
                    <span style={{ fontSize: 12, fontFamily: 'monospace', color: color ?? (solvePanelVisible ? 'var(--text)' : 'var(--text-faint)'), fontWeight: color ? 700 : 400 }}>{val}</span>
                  </div>
                )
              })}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
                {solvePanelVisible && (
                  <button
                    style={{ fontSize: 11, color: 'var(--text-faint)', background: 'none', border: 'none', cursor: 'pointer' }}
                    onClick={() => { setSolveTarget(null); setSolvePanelVisible(false) }}
                  >
                    ✕ Clear
                  </button>
                )}
                <button
                  className="btn btn-primary"
                  disabled={!solvePanelVisible}
                  onClick={handleSolveNavigate}
                  style={{ fontSize: 12, opacity: solvePanelVisible ? 1 : 0.35, padding: '6px 16px' }}
                >
                  Solve ↗
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Promoted tab */}
        {activeTab === 'promoted' && (
          <PromotedTab
            drafts={drafts}
            unitById={unitById}
            unitPnByBmUnit={unitPnByBmUnit}
            dataOverrides={dataOverrides}
            unitServices={unitServices}
            settlementPeriods={settlementPeriods}
            onRemoveUnits={handleRemovePromotedUnits}
            currentUser={currentUser}
            onUpdateUnitWindow={updateUnitWindow}
            onUpdateReason={updateUnitReason}
            onUpdateOperationType={updateUnitOperationType}
            onUpdateNotes={updateUnitNotes}
          />
        )}

        {/* Redeclare tab */}
        {activeTab === 'redeclare' && (
          <RedeclareTab
            drafts={drafts}
            unitById={unitById}
            unitPnByBmUnit={unitPnByBmUnit}
            dataOverrides={dataOverrides}
            unitServices={unitServices}
            onSetOverride={setDataOverride}
            onClearOverride={clearDataOverride}
            onClearAll={clearAllDataOverrides}
            onSetService={setUnitService}
          />
        )}

        {/* Requirements tab */}
        {activeTab === 'requirements' && (
          <RequirementsTab
            reservePct={tweaks.reservePct}
            onReservePctChange={v => setTweak('reservePct', v)}
          />
        )}

        {/* Graph tab */}
        {activeTab === 'graph' && (
          <GraphTab
            settlementPeriods={settlementPeriods}
            units={units}
            drafts={drafts}
          />
        )}

      </main>
      )}

      {showConfig && (
        <ConfigPanel
          tweaks={tweaks}
          onChangeTweak={setTweak}
          voltageArea={voltageArea}
          onVoltageAreaChange={setVoltageArea}
          onClose={() => setShowConfig(false)}
          dataMode={dataMode}
          onDataModeChange={setDataMode}
          historicalDate={historicalDate}
          onHistoricalDateChange={setHistoricalDate}
          historicalStartSp={historicalStartSp}
          onHistoricalStartSpChange={setHistoricalStartSp}
          onLoadHistorical={loadHistoricalData}
          d2Sources={d2Sources}
          onD2SourceChange={setD2Source}
          onD2SourcesReset={resetD2Sources}
        />
      )}

      {showFeedback && (
        <FeedbackModal onClose={() => setShowFeedback(false)} />
      )}

      {confirmState && (
        <ConfirmModal
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
