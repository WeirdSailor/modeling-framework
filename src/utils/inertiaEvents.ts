import type { AreaRequirementRow, BMUnit, DraftPlan, SettlementPeriodData } from '@/models/types'
import { actionTypeOf, effectiveActionsAt } from '@/utils/actionEffects'
import { inertiaBreakdown } from '@/utils/inertiaBreakdown'
import { unitAreaContribution } from '@/utils/areaAggregates'

export interface InertiaDesync {
  bmUnitId: string
  name: string
  source: 'forecast' | 'modelled'
  contributionGvas: number
}

export interface InertiaEvent {
  sp: number
  time: string
  availabilityChange: number | null
  units: InertiaDesync[]
}

/** PN transitions indicate a forecast off boundary only when both adjacent 30-minute
 * periods explicitly report PN. Missing PN never means a unit is desynchronising.
 * Aggregate drops without corresponding unit events remain explicitly unattributed.
 */
export function inertiaEvents(periods: SettlementPeriodData[], units: BMUnit[], drafts: DraftPlan[], requirements: AreaRequirementRow[]): InertiaEvent[] {
  const promoted = drafts.filter(draft => draft.status === 'promoted').flatMap(draft => draft.actions)
  return periods.flatMap((sp, index) => {
    const previous = periods[index - 1]
    const adjacent = previous && Date.parse(sp.startTime) - Date.parse(previous.startTime) === 1_800_000
    const pnContinuous = adjacent && previous.hasConfirmedPn === sp.hasConfirmedPn
    const before = adjacent ? previous.areaAvailability?.inertia : undefined
    const after = sp.areaAvailability?.inertia
    const change = Number.isFinite(before) && Number.isFinite(after) ? after! - before! : null
    const priorRows = adjacent ? inertiaBreakdown(previous, requirements.find(row => row.sp === previous.settlementPeriod), units, drafts).rows : []
    const priorContribution = new Map(priorRows.map(row => [row.bmUnitId, row.availability]))
    const events: InertiaDesync[] = []
    for (const unit of units) {
      if (unitAreaContribution(unit.bmUnitId, 'inertia', sp, [unit]) <= 0) continue
      // Same first-covered promoted action precedence as the availability engine.
      const effective = effectiveActionsAt(promoted, sp.settlementPeriod).find(action => action.bmUnitId === unit.bmUnitId)
      const priorEffective = previous && effectiveActionsAt(promoted, previous.settlementPeriod).find(action => action.bmUnitId === unit.bmUnitId)
      const resumedDesync = adjacent && priorEffective && actionTypeOf(priorEffective) === 'extend' && (!effective || actionTypeOf(effective) === 'desync')
      const modelled = (effective && actionTypeOf(effective) === 'desync'
        && (effective.fromPeriod === sp.settlementPeriod || resumedDesync) && (sp.pn[unit.bmUnitId] ?? 0) > 1)
        || (resumedDesync && (sp.pn[unit.bmUnitId] ?? 0) <= 1)
      const previousPn = pnContinuous ? previous.pn[unit.bmUnitId] : undefined
      const currentPn = sp.pn[unit.bmUnitId]
      const forecast = actionTypeOf(effective ?? {}) !== 'extend' && Number.isFinite(previousPn) && Number.isFinite(currentPn) && previousPn! > 1 && currentPn <= 1
      if (!modelled && !forecast) continue
      events.push({
        bmUnitId: unit.bmUnitId,
        name: (unit.nationalGridBmUnit ?? unit.bmUnitId).replace(/_[A-Z]$/, ''),
        source: modelled ? 'modelled' : 'forecast',
        contributionGvas: modelled ? unitAreaContribution(unit.bmUnitId, 'inertia', sp, [unit]) : Math.max(0, priorContribution.get(unit.bmUnitId) ?? 0),
      })
    }
    if (events.length === 0 && (change === null || change >= -0.000001)) return []
    return [{ sp: sp.settlementPeriod, time: sp.startTime, availabilityChange: change, units: events.sort((a, b) => b.contributionGvas - a.contributionGvas || a.name.localeCompare(b.name)) }]
  })
}
