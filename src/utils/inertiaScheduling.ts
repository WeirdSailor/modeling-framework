import type { BMUnit, ModellingAction, SettlementPeriodData, WorkingPlanAction } from '@/models/types'
import { actionTypeOf, covers, effectiveActionsAt } from '@/utils/actionEffects'
import { unitAreaContribution } from '@/utils/areaAggregates'

const HALF_HOUR = 1_800_000
export type InertiaOption = 'extend' | 'start'
export interface UnitTiming { time: string; source: 'Declared' | 'Scheduled' | 'PN inferred'; sp?: number }
export interface InertiaOpportunity {
  bmUnitId: string
  option: InertiaOption
  inertiaGvas: number
  desync?: UnitTiming
  nextSync?: UnitTiming
  noticeMinutes?: number
  earliestSync?: string
  latestEnd?: string
  action: WorkingPlanAction
  errors: string[]
  warnings: string[]
}
const ms = (sp: SettlementPeriodData) => Date.parse(sp.startTime)

function transitions(unit: BMUnit, periods: SettlementPeriodData[], promoted: ModellingAction[]) {
  const off: UnitTiming[] = [], on: UnitTiming[] = []
  periods.forEach((sp, index) => {
    const previous = periods[index - 1]
    const pn = sp.pn[unit.bmUnitId], prior = previous?.pn[unit.bmUnitId]
    if (previous && ms(sp) - ms(previous) === HALF_HOUR && sp.hasConfirmedPn === previous.hasConfirmedPn && Number.isFinite(pn) && Number.isFinite(prior)) {
      if (prior! > 1 && pn <= 1) off.push({ time: sp.startTime, sp: sp.settlementPeriod, source: 'PN inferred' })
      if (prior! <= 1 && pn > 1) on.push({ time: sp.startTime, sp: sp.settlementPeriod, source: 'PN inferred' })
    }
    const effective = effectiveActionsAt(promoted, sp.settlementPeriod).find(a => a.bmUnitId === unit.bmUnitId)
    if (effective?.fromPeriod !== sp.settlementPeriod) return
    if (actionTypeOf(effective) === 'desync' && pn > 1) off.push({ time: sp.startTime, sp: sp.settlementPeriod, source: 'Scheduled' })
    if (actionTypeOf(effective) === 'start' || actionTypeOf(effective) === 'extend') on.push({ time: sp.startTime, sp: sp.settlementPeriod, source: 'Scheduled' })
  })
  for (const time of unit.declaredSyncTimes ?? []) if (Number.isFinite(Date.parse(time))) on.push({ time, source: 'Declared' })
  const order = (a: UnitTiming, b: UnitTiming) => Date.parse(a.time) - Date.parse(b.time) || ['Declared', 'Scheduled', 'PN inferred'].indexOf(a.source) - ['Declared', 'Scheduled', 'PN inferred'].indexOf(b.source)
  return { off: off.sort(order), on: on.sort(order) }
}

export function nextUnitSync(unit: BMUnit, periods: SettlementPeriodData[], promoted: ModellingAction[], after: string): UnitTiming | undefined {
  return transitions(unit, periods, promoted).on.find(event => Date.parse(event.time) > Date.parse(after))
}

/** Half-hour prototype: retain provenance and never infer transitions across missing PN or a source seam. */
export function inertiaActionAssessment(action: ModellingAction, unit: BMUnit, periods: SettlementPeriodData[], promoted: ModellingAction[]) {
  const errors: string[] = [], warnings: string[] = []
  const type = actionTypeOf(action)
  const from = periods.find(sp => sp.settlementPeriod === action.fromPeriod)
  const to = periods.find(sp => sp.settlementPeriod === action.toPeriod)
  const { off, on } = transitions(unit, periods, promoted)
  if (!from || !to || action.toPeriod! < action.fromPeriod) return { errors: ['Choose a finite From / To inside the loaded forecast.'], warnings }
  const start = ms(from), end = ms(to) + HALF_HOUR
  const referenceTime = action.schedulingReference?.live ? Date.now() : Date.parse(action.schedulingReference?.time ?? periods[0].startTime)
  const desync = off.find(event => event.sp === action.fromPeriod)
  const nextSync = on.find(event => type === 'start' ? Date.parse(event.time) >= start : Date.parse(event.time) > start)
  const lastOff = off.filter(event => Date.parse(event.time) <= start).at(-1)
  const latestEnd = nextSync && unit.mzt !== undefined ? new Date(Date.parse(nextSync.time) - Math.max(0, unit.mzt) * 60_000).toISOString() : undefined
  const earliest = Math.max(referenceTime + Math.max(0, unit.ndz ?? 0) * 60_000,
    lastOff && unit.mzt !== undefined ? Date.parse(lastOff.time) + Math.max(0, unit.mzt) * 60_000 : -Infinity)
  if (unitAreaContribution(unit.bmUnitId, 'inertia', from, [unit]) <= 0) errors.push('No synchronous inertia contribution.')
  if (type === 'extend' && start < referenceTime) errors.push('The desync is before the planning time; use a new sync instead.')
  if (type === 'extend' && !desync) errors.push('An extension must start at an identified desync boundary.')
  if (type === 'start' && start < earliest) errors.push('From is earlier than notice / minimum zero time allows.')
  if (type === 'start' && unit.mnzt !== undefined && end - start < unit.mnzt * 60_000) errors.push('The proposed run is shorter than MNZT.')
  if (nextSync && end > Date.parse(nextSync.time)) errors.push('The proposed run overlaps the next sync.')
  if (latestEnd && end > Date.parse(latestEnd)) errors.push('Insufficient minimum zero time before the next sync.')
  const window = periods.filter(sp => covers(action, sp.settlementPeriod))
  if (window.length !== action.toPeriod! - action.fromPeriod + 1 || window.some((sp, i) => i > 0 && ms(sp) - ms(window[i - 1]) !== HALF_HOUR)) errors.push('The proposed window contains missing forecast periods.')
  if (window.some(sp => !Number.isFinite(sp.pn[unit.bmUnitId]))) errors.push('PN is missing within the proposed window.')
  if (type === 'start' && window.some(sp => (sp.pn[unit.bmUnitId] ?? 0) > 1)) errors.push('The unit is already running within the proposed window.')
  const conflicts = window.some(sp => {
    const effective = effectiveActionsAt(promoted, sp.settlementPeriod).find(a => a.bmUnitId === unit.bmUnitId)
    return effective && !(type === 'extend' && actionTypeOf(effective) === 'desync')
  })
  if (conflicts) errors.push('Conflicts with an existing promoted action.')
  const melLimit = Math.min(unit.registeredCapacity, ...window.map(sp => sp.mel[unit.bmUnitId]).filter(value => Number.isFinite(value) && value > 0))
  if (!Number.isFinite(action.outputLevel) || action.outputLevel <= 1 || action.outputLevel < (unit.sel ?? 0) || action.outputLevel > melLimit) errors.push('Output must be above zero, at least SEL and within capacity.')
  if (!nextSync) warnings.push('Next sync unknown beyond the loaded forecast.')
  if (unit.mzt === undefined) warnings.push('MZT unknown; next-sync separation cannot be verified.')
  if (type === 'start' && unit.mnzt === undefined) warnings.push('MNZT unknown.')
  if (type === 'start' && unit.ndz === undefined) warnings.push('Notice unknown.')
  if (type === 'start' && !lastOff) warnings.push('Previous off time unknown; MZT before this sync cannot be verified.')
  return { errors: [...new Set(errors)], warnings, desync, nextSync, latestEnd, earliestSync: new Date(earliest).toISOString() }
}

export function buildInertiaOpportunities(units: BMUnit[], periods: SettlementPeriodData[], promoted: ModellingAction[], window: { fromPeriod: number; toPeriod: number }, reference?: { time: string; live: boolean }): InertiaOpportunity[] {
  const first = periods.find(sp => sp.settlementPeriod === window.fromPeriod)
  const last = periods.find(sp => sp.settlementPeriod === window.toPeriod)
  if (!first || !last) return []
  return units.flatMap(unit => {
    const inertiaGvas = unitAreaContribution(unit.bmUnitId, 'inertia', first, [unit])
    if (inertiaGvas <= 0) return []
    const { off, on } = transitions(unit, periods, promoted)
    // Most recent desync up to the target start, or the first one during the target window.
    const eligibleOff = off.filter(event => Date.parse(event.time) <= ms(last) && !on.some(sync => Date.parse(sync.time) > Date.parse(event.time) && Date.parse(sync.time) <= ms(first)))
    const desync = eligibleOff.filter(event => Date.parse(event.time) <= ms(first)).at(-1) ?? eligibleOff[0]
    const extend = !!desync
    if (!extend && (!Number.isFinite(first.pn[unit.bmUnitId]) || first.pn[unit.bmUnitId] > 1)) return []
    const option: InertiaOption = extend ? 'extend' : 'start'
    const provisional: WorkingPlanAction = {
      bmUnitId: unit.bmUnitId, actionType: option, fromPeriod: extend ? desync!.sp! : window.fromPeriod,
      toPeriod: window.toPeriod, outputLevel: unit.sel && unit.sel > 1 ? unit.sel : unit.registeredCapacity,
      reasonCode: 'INERTIA', schedulingReference: reference ?? { time: periods[0].startTime, live: false }, schedulingContext: 'inertia', operationType: extend ? 'DD' : 'ADS', timestamp: new Date(0),
    }
    let assessment = inertiaActionAssessment(provisional, unit, periods, promoted)
    if (option === 'start') {
      const earliest = periods.find(sp => ms(sp) >= Math.max(ms(first), Date.parse(assessment.earliestSync ?? first.startTime)))
      if (earliest) provisional.fromPeriod = earliest.settlementPeriod
      assessment = inertiaActionAssessment(provisional, unit, periods, promoted)
    }
    // Offer partial coverage when preserving the next sync requires an earlier end.
    const latestEnd = assessment.latestEnd ?? assessment.nextSync?.time
    if (latestEnd) {
      const capped = periods.filter(sp => sp.settlementPeriod <= window.toPeriod && ms(sp) + HALF_HOUR <= Date.parse(latestEnd)).at(-1)
      if (capped) provisional.toPeriod = capped.settlementPeriod
    }
    if (option === 'start' && unit.mnzt !== undefined) {
      const start = periods.find(sp => sp.settlementPeriod === provisional.fromPeriod)!
      const minimumEnd = ms(start) + Math.max(HALF_HOUR, unit.mnzt * 60_000)
      const minimumTo = periods.find(sp => sp.settlementPeriod >= provisional.fromPeriod && ms(sp) + HALF_HOUR >= minimumEnd)
      if (minimumTo) provisional.toPeriod = Math.max(provisional.toPeriod!, minimumTo.settlementPeriod)
    }
    assessment = inertiaActionAssessment(provisional, unit, periods, promoted)
    return [{ bmUnitId: unit.bmUnitId, option, inertiaGvas, noticeMinutes: unit.ndz, action: provisional, ...assessment }]
  })
}
