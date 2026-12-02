'use client'

// Schedule tab (spec §8.1): window + Battery-style availability filters, the configured candidate picker, and the
// working plan summary. Reads store data directly, like MarginChart.

import { useMemo, useState } from 'react'
import { useModellingStore } from '@/store/useModellingStore'
import type { ActionType, AreaRequirementRow, ModellingAction, WorkingPlanAction } from '@/models/types'
import type { TweakState } from '@/components/ConfigPanel'
import { UnitAvailabilityFilters, UnitAvailabilityCards } from '@/components/UnitAvailabilityFilters'
import { classifyCandidates, candidateCards, matchesCandidateCard, type ScheduleFilters } from '@/utils/candidateFilters'
import { buildInertiaOpportunities } from '@/utils/inertiaScheduling'
import { actionTypeOf } from '@/utils/actionEffects'
import { buildCandidateRows } from './candidates'
import { candidateGroupAction, matchesCandidateGroup, type CandidateGroup } from './candidateGroups'
import type { PickerProps } from './pickerTypes'
import { slotLabel } from './scheduleUi'
import PickerTypeFirst from './PickerTypeFirst'
import PickerUnitsFirst from './PickerUnitsFirst'
import PickerTabs from './PickerTabs'
import WorkingPlanSummary from './WorkingPlanSummary'
import CommitPlanModal from './CommitPlanModal'
import ScheduleActionModal from './ScheduleActionModal'
import { SCHEDULE_ACTION_CHOICES } from './ScheduleActionSelect'

const EMPTY_PLAN: WorkingPlanAction[] = []
const EMPTY_REQS: AreaRequirementRow[] = []

interface Props {
  picker: TweakState['schedulePicker']
  candidateGroup: CandidateGroup
  onCandidateGroupChange: (group: CandidateGroup) => void
  historical?: boolean
  scenario: string
  filters: ScheduleFilters
  onFiltersChange: (filters: ScheduleFilters) => void
  voltageArea: string
  reservePct: number
  reasonCode: ModellingAction['reasonCode']
  solveMw: number | null
  solveUnit?: string
  showOnCharts: boolean
  onToggleShowOnCharts: () => void
  onWindowEdited: () => void
  onAdded: (count: number) => void
  onCommitted: (name: string) => void
}

export default function ScheduleTab({
  picker, candidateGroup, onCandidateGroupChange, historical = false, scenario, filters, onFiltersChange, voltageArea, reservePct, reasonCode,
  solveMw, solveUnit = 'MW', showOnCharts, onToggleShowOnCharts, onWindowEdited, onAdded, onCommitted,
}: Props) {
  const currentUser       = useModellingStore(s => s.currentUser)
  const units             = useModellingStore(s => s.units)
  const settlementPeriods = useModellingStore(s => s.settlementPeriods)
  const unitServices      = useModellingStore(s => s.unitServices)
  const drafts            = useModellingStore(s => s.drafts)
  const areaRequirements  = useModellingStore(s => s.areaRequirements)
  const plan              = useModellingStore(s => s.workingPlans[s.currentUser]) ?? EMPTY_PLAN
  const planWindow        = useModellingStore(s => s.workingPlanWindow)
  const setPlanWindow     = useModellingStore(s => s.setWorkingPlanWindow)
  const addToWorkingPlan  = useModellingStore(s => s.addToWorkingPlan)
  const updateAction      = useModellingStore(s => s.updateWorkingPlanAction)
  const removeAction      = useModellingStore(s => s.removeFromWorkingPlan)
  const clearPlan         = useModellingStore(s => s.clearWorkingPlan)
  const commitWorkingPlan = useModellingStore(s => s.commitWorkingPlan)

  const [actionByUser, setActionByUser] = useState<Record<string, ActionType>>({})
  const activeAction = actionByUser[currentUser] ?? 'start'
  const includeAllFuelTypes = picker === 'typeFirst' && ['all', 'inertia', 'pullback'].includes(candidateGroup)
  const inertiaMode = picker === 'typeFirst' && candidateGroup === 'inertia'
  const inertiaPlanMode = inertiaMode || plan.some(action => actionTypeOf(action) === 'extend' || action.schedulingContext === 'inertia')
  const [inertiaOption, setInertiaOption] = useState<'all' | 'extend' | 'start'>('all')
  const [committing, setCommitting] = useState(false)

  const promotedActions = useMemo(
    () => drafts.filter(d => d.status === 'promoted').flatMap(d => d.actions),
    [drafts],
  )
  const promotedUnitIds = useMemo(() => new Set(promotedActions.map(a => a.bmUnitId)), [promotedActions])
  const opportunities = useMemo(() => inertiaMode ? buildInertiaOpportunities(units, settlementPeriods, promotedActions, planWindow, { time: historical ? settlementPeriods[0]?.startTime : new Date().toISOString(), live: !historical }) : [], [units, settlementPeriods, promotedActions, planWindow, inertiaMode, historical])
  const opportunityById = useMemo(() => new Map(opportunities.map(row => [row.bmUnitId, row])), [opportunities])
  const firstSp = settlementPeriods.find(sp => sp.settlementPeriod === planWindow.fromPeriod)
  const candidates = useMemo(
    () => buildCandidateRows({ units, sp: firstSp, settlementPeriods, planWindow, promotedUnitIds: inertiaMode ? new Set() : promotedUnitIds, scenario, voltageArea, includeAllFuelTypes }),
    [units, firstSp, settlementPeriods, planWindow, promotedUnitIds, scenario, voltageArea, includeAllFuelTypes, inertiaMode],
  )
  const availableTypes = useMemo(() => [...new Set(candidates.map(row => row.fuelType))].sort(), [candidates])
  const classified = useMemo(
    () => classifyCandidates(candidates, filters, unitServices),
    [candidates, filters, unitServices],
  )
  const scopedRows = picker === 'typeFirst' ? classified.filter(row => matchesCandidateGroup(row, candidateGroup) && (!inertiaMode || (opportunityById.has(row.bmUnitId) && (inertiaOption === 'all' || opportunityById.get(row.bmUnitId)?.option === inertiaOption))))
    : picker === 'tabs' ? classified.filter(row => row.qualifies.includes(activeAction)) : classified
  const cards = candidateCards(scopedRows)
  const rows = (picker === 'typeFirst' ? scopedRows : classified).filter(row => matchesCandidateCard(row, filters.selectedCard))
  function updateFilter<K extends keyof ScheduleFilters>(key: K, value: ScheduleFilters[K]) {
    onFiltersChange({ ...filters, [key]: value })
  }
  const inPlan = useMemo(() => new Map(plan.map(a => [a.bmUnitId, actionTypeOf(a)])), [plan])

  if (settlementPeriods.length === 0) {
    return <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading system data…</div>
  }

  const timeLabel = slotLabel(planWindow.fromPeriod, settlementPeriods)

  function changeFrom(v: number) {
    setPlanWindow(v, Math.max(v, planWindow.toPeriod))
    onWindowEdited()
  }
  function changeTo(v: number) {
    setPlanWindow(Math.min(v, planWindow.fromPeriod), v)
    onWindowEdited()
  }

  const pickerProps: PickerProps = {
    rows,
    activeAction,
    onActionChange: type => setActionByUser(prev => ({ ...prev, [currentUser]: type })),
    inPlan,
    timeLabel,
    onAdd: items => {
      const visibleById = new Map(rows.map(row => [row.bmUnitId, row]))
      if (inertiaMode) {
        const actions = items.flatMap(item => {
          const row = visibleById.get(item.bmUnitId)
          const opportunity = opportunityById.get(item.bmUnitId)
          return row?.category === 'usable' && opportunity && opportunity.option === item.actionType && opportunity.errors.length === 0 && !inPlan.has(item.bmUnitId) ? [opportunity.action] : []
        })
        const n = addToWorkingPlan(actions.map(action => ({ ...action, actionType: action.actionType! })), 'INERTIA')
        if (n > 0) onAdded(n)
        return
      }
      const valid = items.filter(item => {
        const row = visibleById.get(item.bmUnitId)
        return row?.category === 'usable' && row.qualifies.includes(item.actionType) && !inPlan.has(item.bmUnitId)
          && (picker !== 'typeFirst' || (matchesCandidateGroup(row, candidateGroup) && candidateGroupAction(row, candidateGroup) === item.actionType))
      })
      const n = addToWorkingPlan(valid, reasonCode)
      if (n > 0) onAdded(n)
    },
  }

  return (
    <div className="schedule-tab">
      {solveMw !== null && (
        <div className="schedule-bar">
          <span className="schedule-shortfall">{solveMw.toLocaleString('en-GB', { maximumFractionDigits: 2 })} {solveUnit} shortfall</span>
        </div>
      )}

      <section className="schedule-section schedule-candidates">
        <UnitAvailabilityFilters
          availableTypes={availableTypes}
          typeFilter={filters.typeFilter} onTypeFilterChange={value => updateFilter('typeFilter', value)}
          gspFilter={filters.gspFilter} onGspFilterChange={value => updateFilter('gspFilter', value)}
          asFilter={filters.asFilter} onAsFilterChange={value => updateFilter('asFilter', value)}
          deRatePct={filters.deRatePct} onDeRatePctChange={value => updateFilter('deRatePct', value)}
          priceThreshold={filters.priceThreshold} onPriceThresholdChange={value => updateFilter('priceThreshold', value)}
          trailingControls={
            <>
              <label className="settle-select">
                <span className="settle-label">From</span>
                <select value={planWindow.fromPeriod} onChange={e => changeFrom(Number(e.target.value))}>
                  {settlementPeriods.map(sp => (
                    <option key={sp.settlementPeriod} value={sp.settlementPeriod}>{slotLabel(sp.settlementPeriod, settlementPeriods)}</option>
                  ))}
                </select>
              </label>
              <span className="time-arrow">→</span>
              <label className="settle-select">
                <span className="settle-label">To</span>
                <select value={planWindow.toPeriod} onChange={e => changeTo(Number(e.target.value))}>
                  {settlementPeriods.map(sp => (
                    <option key={sp.settlementPeriod} value={sp.settlementPeriod}>{slotLabel(sp.settlementPeriod, settlementPeriods)}</option>
                  ))}
                </select>
              </label>
            </>
          }
        />
        <UnitAvailabilityCards
          cardData={cards} selectedCard={filters.selectedCard}
          onSelectCard={card => updateFilter('selectedCard', card ?? 'usable')}
          trailingControls={
            <label className="schedule-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              <input type="checkbox" checked={showOnCharts} onChange={onToggleShowOnCharts} /> Show on charts
            </label>
          }
        />
        {picker === 'typeFirst' && <PickerTypeFirst key={currentUser} {...pickerProps}
          candidateGroup={candidateGroup}
          onCandidateGroupChange={onCandidateGroupChange}
          inertiaOpportunities={opportunityById}
          periods={settlementPeriods}
          inertiaOption={inertiaOption}
          onInertiaOptionChange={setInertiaOption}
        />}
        {picker === 'unitsFirst' && <PickerUnitsFirst key={currentUser} {...pickerProps} />}
        {picker === 'tabs' && <PickerTabs key={currentUser} {...pickerProps} />}
      </section>

      <section className="schedule-section schedule-working-plan">
        <WorkingPlanSummary
          plan={plan}
          inertiaMode={inertiaPlanMode}
          settlementPeriods={settlementPeriods}
          units={units}
          promotedActions={promotedActions}
          planWindow={planWindow}
          reservePct={reservePct}
          generalReserveRequirements={areaRequirements['general_reserve'] ?? EMPTY_REQS}
          onUpdate={updateAction}
          onRemove={removeAction}
          onClear={clearPlan}
          onCommit={() => setCommitting(true)}
        />
      </section>

      {committing && picker === 'typeFirst' && (
        <ScheduleActionModal
          unitCount={plan.length}
          preserveUnitActions={inertiaPlanMode}
          actionSummary={inertiaPlanMode ? 'Promote the actions and individual windows shown in the working plan. Timing is checked again before promotion.' : undefined}
          onClose={() => setCommitting(false)}
          onAction={(choice, service) => {
            const selected = SCHEDULE_ACTION_CHOICES.find(item => item.id === choice)
            const name = !selected ? 'Inertia working plan' : service && selected.actionType === 'allocate' ? `${selected.label} · ${service}` : selected.label
            let id: string | null
            try {
              id = commitWorkingPlan(name, '', filters, selected?.actionType, service)
            } catch (error) {
              return error instanceof Error ? error.message : 'Could not promote the selected units.'
            }
            if (!id) return 'Select units before running an action.'
            setCommitting(false)
            onCommitted(name)
            return null
          }}
        />
      )}
      {committing && picker !== 'typeFirst' && (
        <CommitPlanModal
          actionCount={plan.length}
          onCancel={() => setCommitting(false)}
          onCommit={(name, description) => {
            commitWorkingPlan(name, description, filters)
            setCommitting(false)
            onCommitted(name)
          }}
        />
      )}
    </div>
  )
}
