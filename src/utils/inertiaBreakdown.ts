import type { AreaRequirementRow, BMUnit, DraftPlan, SettlementPeriodData } from '@/models/types'
import { actionAreaContribution, unitAreaContribution } from '@/utils/areaAggregates'
import { effectiveActionsAt } from '@/utils/actionEffects'

export interface InertiaUnitRow {
  bmUnitId: string
  name: string
  fuelType: string
  gspGroup: string
  running: boolean
  pn: number
  mel: number
  registeredCapacity: number
  estimatedBase: number
  promotedChange: number
  availability: number
}

/** Prototype attribution only: preserve the chart's aggregate and apportion its contracted
 * baseline across running synchronous units by their existing inertia contribution proxy.
 * Promoted actions retain the same deduplication, ordering and window rules as the chart.
 */
export function inertiaBreakdown(
  sp: SettlementPeriodData,
  requirement: AreaRequirementRow | undefined,
  units: BMUnit[],
  drafts: DraftPlan[],
) {
  const unitById = new Map(units.map(unit => [unit.bmUnitId, unit]))
  const weights = new Map<string, number>()
  for (const unit of unitById.values()) {
    if ((sp.pn[unit.bmUnitId] ?? 0) <= 1) continue
    const weight = unitAreaContribution(unit.bmUnitId, 'inertia', sp, [unit])
    if (weight > 0) weights.set(unit.bmUnitId, weight)
  }
  const totalWeight = [...weights.values()].reduce((sum, value) => sum + value, 0)
  const base = Math.max(0, (requirement?.contracted ?? 0) - (requirement?.constrained ?? 0))
  const changes = new Map<string, number>()
  const promoted = drafts.filter(draft => draft.status === 'promoted').flatMap(draft => draft.actions)
  for (const action of effectiveActionsAt(promoted, sp.settlementPeriod)) {
    const change = actionAreaContribution(action, 'inertia', sp, units)
    if (change !== 0) changes.set(action.bmUnitId, change)
  }
  const ids = new Set([...weights.keys(), ...changes.keys()])
  const rows: InertiaUnitRow[] = [...ids].map(bmUnitId => {
    const unit = unitById.get(bmUnitId)
    const estimatedBase = totalWeight > 0 ? base * (weights.get(bmUnitId) ?? 0) / totalWeight : 0
    const promotedChange = changes.get(bmUnitId) ?? 0
    return {
      bmUnitId, name: (unit?.nationalGridBmUnit ?? bmUnitId).replace(/_[A-Z]$/, ''),
      fuelType: unit?.fuelType ?? 'Unknown', gspGroup: unit?.gspGroup ?? '—',
      running: (sp.pn[bmUnitId] ?? 0) > 1,
      pn: sp.pn[bmUnitId] ?? 0, mel: sp.mel[bmUnitId] ?? sp.pn[bmUnitId] ?? 0,
      registeredCapacity: unit?.registeredCapacity ?? 0,
      estimatedBase, promotedChange, availability: estimatedBase + promotedChange,
    }
  }).filter(row => row.estimatedBase !== 0 || row.promotedChange !== 0)
    .sort((a, b) => b.availability - a.availability || a.name.localeCompare(b.name))
  const unassigned = totalWeight > 0 ? 0 : base
  const unitTotal = rows.reduce((sum, row) => sum + row.availability, 0)
  // Match the same current-availability series read by AreaChart, including its zero fallback.
  const availability = sp.areaAvailability?.inertia ?? 0
  const reconciliation = availability - unitTotal - unassigned
  const required = requirement?.requirement ?? 0
  const groups = new Map<string, { fuelType: string; units: number; registeredCapacity: number; estimatedBase: number; promotedChange: number; availability: number }>()
  for (const row of rows) {
    const group = groups.get(row.fuelType) ?? { fuelType: row.fuelType, units: 0, registeredCapacity: 0, estimatedBase: 0, promotedChange: 0, availability: 0 }
    group.units++
    group.registeredCapacity += row.registeredCapacity
    group.estimatedBase += row.estimatedBase
    group.promotedChange += row.promotedChange
    group.availability += row.availability
    groups.set(row.fuelType, group)
  }
  return {
    rows, groups: [...groups.values()].sort((a, b) => b.availability - a.availability),
    base, unitTotal, unassigned, reconciliation, availability, requirement: required, gap: availability - required,
  }
}
