import { test } from 'node:test'
import assert from 'node:assert/strict'
import Module, { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const originalResolve = Module._resolveFilename
const originalTs = require.extensions['.ts']
const src = fileURLToPath(new URL('../../', import.meta.url))
let buildInertiaOpportunities, inertiaActionAssessment, computeAreaAvailabilities, applyDraftToAreaBaseline, computeAggregates, applyDraftToBaseline, inertiaEvents, store
try {
  Module._resolveFilename = function (request, parent, ...rest) {
    return originalResolve.call(this, request.startsWith('@/') ? path.join(src, request.slice(2)) : request, parent, ...rest)
  }
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename)
  ;({ buildInertiaOpportunities, inertiaActionAssessment } = require('../inertiaScheduling.ts'))
  ;({ computeAreaAvailabilities, applyDraftToAreaBaseline } = require('../areaAggregates.ts'))
  ;({ computeAggregates, applyDraftToBaseline } = require('../margin.ts'))
  ;({ inertiaEvents } = require('../inertiaEvents.ts'))
  store = require('../../store/useModellingStore.ts').useModellingStore
} finally {
  Module._resolveFilename = originalResolve
  if (originalTs) require.extensions['.ts'] = originalTs
  else delete require.extensions['.ts']
}

const unit = (bmUnitId, extra = {}) => ({ bmUnitId, nationalGridBmUnit: bmUnitId, fuelType: 'CCGT', registeredCapacity: 100, sel: 20, ndz: 0, mzt: 30, mnzt: 60, gspGroup: '_A', ...extra })
const units = [unit('A'), unit('B')]
const periodsFor = (a = [50, 50, 0, 0, 0, 0, 50, 50], b = a.map(() => 0)) => a.map((pn, index) => ({
  settlementPeriod: index + 1, settlementDate: '2026-11-25', startTime: new Date(Date.UTC(2026, 10, 25, 0, index * 30)).toISOString(),
  pn: { A: pn, B: b[index] }, mel: { A: 100, B: 100 }, mil: {}, hasConfirmedPn: true,
  demand: 50, emx: pn > 1 ? 100 : 0, eol: pn, emi: pn > 1 ? 20 : 0,
  areaAvailability: { inertia: 10 }, proxyEmx: 0, proxyEol: 0,
}))
const requirementsFor = periods => periods.map(sp => ({ sp: sp.settlementPeriod, requirement: 17, contracted: 10, constrained: 0 }))
const action = (bmUnitId, actionType, fromPeriod, toPeriod, extra = {}) => ({ bmUnitId, actionType, fromPeriod, toPeriod, outputLevel: 20, reasonCode: 'INERTIA', schedulingContext: 'inertia', timestamp: new Date(0), ...extra })
const window = { fromPeriod: 3, toPeriod: 6 }

test('Inertia offers forecast run extension alongside a new sync, with source-labelled next sync', () => {
  const periods = periodsFor()
  const list = buildInertiaOpportunities(units, periods, [], window)
  assert.equal(list.length, 2)
  const [extend, start] = list
  assert.equal(extend.option, 'extend')
  assert.equal(extend.desync.sp, 3)
  assert.equal(extend.nextSync.sp, 7)
  assert.equal(extend.nextSync.source, 'PN inferred')
  assert.equal(extend.action.outputLevel, 20)
  assert.equal(extend.inertiaGvas, 5)
  assert.equal(start.option, 'start')
  assert.equal(start.action.reasonCode, 'INERTIA')
  assert.deepEqual(start.errors, [])
})

test('extension end is capped to preserve MZT before the next sync, allowing partial coverage', () => {
  const periods = periodsFor()
  const [row] = buildInertiaOpportunities(units, periods, [], window)
  assert.equal(row.action.fromPeriod, 3)
  assert.equal(row.action.toPeriod, 5, 'SP 5 ends 02:30, next sync is 03:00 with 30 min MZT')
  assert.equal(row.latestEnd, periods[5].startTime)
  assert.deepEqual(row.errors, [])
  const invalid = inertiaActionAssessment({ ...row.action, toPeriod: 6 }, units[0], periods, [])
  assert.ok(invalid.errors.some(error => error.includes('minimum zero time')))
})

test('new syncs respect notice and MNZT, including run time beyond the selected shortfall', () => {
  const periods = periodsFor()
  const candidate = unit('B', { ndz: 75, mnzt: 90 })
  const [row] = buildInertiaOpportunities([candidate], periods, [], { fromPeriod: 1, toPeriod: 2 })
  assert.equal(row.action.fromPeriod, 4, 'notice is rounded up to the next loaded half-hour')
  assert.equal(row.action.toPeriod, 6, '90 minutes at 01:30, 02:00 and 02:30')
  assert.deepEqual(row.errors, [])
})

test('declared next sync is supported outside the forecast; scheduled syncs are distinguished from PN', () => {
  const periods = periodsFor([50, 50, 0, 0, 0, 0, 0, 0])
  const declared = unit('A', { declaredSyncTimes: ['2026-11-26T10:00:00Z'] })
  const [row] = buildInertiaOpportunities([declared], periods, [], window)
  assert.equal(row.nextSync.source, 'Declared')
  assert.equal(row.nextSync.time, '2026-11-26T10:00:00Z')
  const [scheduled] = buildInertiaOpportunities([units[0]], periods, [action('A', 'start', 7, 8)], window)
  assert.equal(scheduled.nextSync.source, 'Scheduled')
  assert.equal(scheduled.action.toPeriod, 5)
})

test('missing PN, source seams and forecast gaps never invent extension opportunities', () => {
  for (const alter of [periods => delete periods[1].pn.A, periods => { periods[2].hasConfirmedPn = false }, periods => { periods[2].startTime = '2026-11-25T02:00:00Z' }]) {
    const periods = periodsFor()
    alter(periods)
    const list = buildInertiaOpportunities([units[0]], periods, [], window)
    assert.ok(list.every(row => row.option !== 'extend'))
  }
})

test('unknown sync and dynamic parameters stay explicit; missing PN blocks promotion', () => {
  const periods = periodsFor([0, 0, 0, 0, 0, 0, 0, 0])
  const candidate = unit('A', { ndz: undefined, mzt: undefined, mnzt: undefined })
  const [row] = buildInertiaOpportunities([candidate], periods, [], window)
  assert.equal(row.nextSync, undefined)
  assert.ok(row.warnings.some(w => w.includes('Next sync unknown')))
  assert.ok(row.warnings.some(w => w.includes('MZT unknown')))
  delete periods[3].pn.A
  assert.ok(inertiaActionAssessment(row.action, candidate, periods, []).errors.some(e => e.includes('PN is missing')))
})

test('edited actions validate finite windows, output bounds, minimum run and promoted conflicts', () => {
  const periods = periodsFor()
  const candidate = units[1]
  const base = action('B', 'start', 3, 5)
  for (const [patch, expected] of [[{ toPeriod: undefined }, 'finite'], [{ outputLevel: 10 }, 'Output'], [{ outputLevel: 101 }, 'Output'], [{ toPeriod: 3 }, 'MNZT']]) {
    assert.ok(inertiaActionAssessment({ ...base, ...patch }, candidate, periods, []).errors.some(e => e.includes(expected)))
  }
  assert.ok(inertiaActionAssessment(base, candidate, periods, [action('B', 'start', 4, 5)]).errors.some(e => e.includes('Conflicts')))
  assert.ok(!inertiaActionAssessment(base, candidate, periods, [action('B', 'start', 1, 2)]).errors.some(e => e.includes('Conflicts')))
  assert.ok(inertiaActionAssessment(action('A', 'extend', 4, 5), units[0], periods, []).errors.some(e => e.includes('desync boundary')))
})

test('extension adds only missing PN contribution and mixed actions respect individual windows', () => {
  const periods = periodsFor()
  const requirements = requirementsFor(periods)
  const plan = [action('A', 'extend', 3, 5), action('B', 'start', 3, 6)]
  const withPlan = computeAreaAvailabilities(periods, plan, units, { inertia: requirements })
  assert.deepEqual(withPlan.slice(2, 6).map(sp => sp.areaAvailability.inertia), [20, 20, 20, 15])
  const running = computeAreaAvailabilities(periods, [action('A', 'extend', 1, 5)], units, { inertia: requirements })
  assert.equal(running[0].areaAvailability.inertia, 10, 'already running, no extra inertia')
  assert.equal(running[2].areaAvailability.inertia, 15)
})

test('extension delays a scheduled desync only in its window; overlays and clamps match promotion', () => {
  const periods = periodsFor(Array(8).fill(50))
  const requirements = requirementsFor(periods).map(row => ({ ...row, contracted: 2 }))
  const desync = action('A', 'desync', 3, 8)
  const extend = action('A', 'extend', 3, 5)
  const baseline = computeAreaAvailabilities(periods, [desync], units, { inertia: requirements })
  const promoted = computeAreaAvailabilities(periods, [desync, extend], units, { inertia: requirements })
  assert.deepEqual(promoted.slice(2, 6).map(sp => sp.areaAvailability.inertia), [2, 2, 2, 0])
  assert.equal(applyDraftToAreaBaseline(baseline[2], 0, [extend], new Set(['A']), units, 'inertia', [desync], 2), 2)
  const beforeMargin = computeAggregates(periods[2], [desync], units)
  const overlay = applyDraftToBaseline(periods[2], beforeMargin.emx, beforeMargin.eol, beforeMargin.emi, [extend], new Set(['A']), units, [desync])
  assert.deepEqual(overlay, computeAggregates(periods[2], [desync, extend], units))
  const [opportunity] = buildInertiaOpportunities([units[0]], periods, [desync], window)
  assert.equal(opportunity.desync.source, 'Scheduled')
  assert.deepEqual(opportunity.errors, [])
  const events = inertiaEvents(promoted, units, [{ status: 'promoted', actions: [desync, extend] }], requirements)
  assert.ok(!events.some(event => event.sp === 3 && event.units.some(unit => unit.bmUnitId === 'A')))
  assert.ok(events.some(event => event.sp === 6 && event.units.some(unit => unit.bmUnitId === 'A')))
})

test('store promotes mixed actions with individual windows and notes and discarding reverses them', () => {
  store.setState(store.getInitialState(), true)
  let state = store.getState()
  const periods = periodsFor()
  state.setUnits(units)
  state.setSettlementPeriods(periods)
  state.setAllAreaRequirements({ inertia: requirementsFor(periods) })
  state.setWorkingPlanWindow(3, 6)
  state.addToWorkingPlan([{ ...action('A', 'extend', 3, 5), operationType: 'DD' }, action('B', 'start', 3, 6)], 'INERTIA')
  state.updateWorkingPlanAction('A', { note: 'Keep running' })
  const before = store.getState().settlementPeriods.map(sp => sp.areaAvailability.inertia)
  const id = state.commitWorkingPlan('Mixed inertia', '')
  state = store.getState()
  const promoted = state.drafts.find(draft => draft.id === id)
  assert.deepEqual(promoted.actions.map(a => [a.actionType, a.fromPeriod, a.toPeriod]), [['extend', 3, 5], ['start', 3, 6]])
  assert.equal(promoted.unitNotes.A, 'Keep running')
  assert.equal(promoted.actions[0].operationType, 'DD')
  assert.deepEqual(state.settlementPeriods.slice(2, 6).map(sp => sp.areaAvailability.inertia), [20, 20, 20, 15])
  assert.equal(state.workingPlans[state.currentUser].length, 0)
  state.discardDraft(id)
  assert.deepEqual(store.getState().settlementPeriods.map(sp => sp.areaAvailability.inertia), before)
})

test('invalid mixed plan leaves all units unpromoted and preserves the working plan', () => {
  store.setState(store.getInitialState(), true)
  const state = store.getState()
  state.setUnits(units)
  state.setSettlementPeriods(periodsFor())
  state.addToWorkingPlan([action('A', 'extend', 3, 6), action('B', 'start', 3, 6)], 'INERTIA')
  assert.throws(() => state.commitWorkingPlan('Invalid', ''), /minimum zero time/)
  assert.equal(store.getState().drafts.length, 0)
  assert.equal(store.getState().workingPlans[state.currentUser].length, 2)
})

test('live notice uses the current clock; historical scheduling retains its supplied clock', () => {
  const originalNow = Date.now
  const periods = periodsFor()
  const candidate = unit('B', { ndz: 30, mnzt: 30 })
  try {
    Date.now = () => Date.parse(periods[0].startTime) + 15 * 60_000
    const [live] = buildInertiaOpportunities([candidate], periods, [], { fromPeriod: 1, toPeriod: 4 }, { time: periods[0].startTime, live: true })
    const [historical] = buildInertiaOpportunities([candidate], periods, [], { fromPeriod: 1, toPeriod: 4 }, { time: periods[0].startTime, live: false })
    assert.equal(live.action.fromPeriod, 3)
    assert.equal(historical.action.fromPeriod, 2)
  } finally { Date.now = originalNow }
})

test('inertia timing checks survive edits to the reason code', () => {
  store.setState(store.getInitialState(), true)
  const state = store.getState()
  state.setUnits(units)
  state.setSettlementPeriods(periodsFor())
  state.addToWorkingPlan([action('B', 'start', 3, 3, { reasonCode: 'MARGIN' })])
  assert.throws(() => state.commitWorkingPlan('Too short', ''), /MNZT/)
  assert.equal(store.getState().drafts.length, 0)
})

test('minimum run time outside the loaded horizon remains ineligible instead of silently shortening the run', () => {
  const periods = periodsFor()
  const [row] = buildInertiaOpportunities([unit('B', { mnzt: 240 })], periods, [], { fromPeriod: 7, toPeriod: 8 })
  assert.ok(row.errors.some(error => error.includes('MNZT')))
})
