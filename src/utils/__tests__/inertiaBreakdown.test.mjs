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
let inertiaBreakdown, computeAreaAvailabilities, inertiaEvents
try {
  Module._resolveFilename = function (request, parent, ...rest) {
    return originalResolve.call(this, request.startsWith('@/') ? path.join(src, request.slice(2)) : request, parent, ...rest)
  }
  require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename)
  ;({ inertiaBreakdown } = require('../inertiaBreakdown.ts'))
  ;({ computeAreaAvailabilities } = require('../areaAggregates.ts'))
  ;({ inertiaEvents } = require('../inertiaEvents.ts'))
} finally {
  Module._resolveFilename = originalResolve
  if (originalTs) require.extensions['.ts'] = originalTs
  else delete require.extensions['.ts']
}

const unit = (bmUnitId, registeredCapacity, fuelType = 'CCGT') => ({ bmUnitId, nationalGridBmUnit: `${bmUnitId}_J`, registeredCapacity, fuelType, gspGroup: '_A' })
const units = [unit('A', 100), unit('B', 300, 'NUCLEAR'), unit('OFF', 200), unit('WIND', 500, 'WIND'), unit('BESS', 500, 'BATTERY')]
const requirement = { sp: 1, contracted: 25, constrained: 5, requirement: 23 }
const period = extra => ({ settlementPeriod: 1, pn: { A: 50, B: 150, OFF: 0, WIND: 400, BESS: 100 }, mel: { A: 100, B: 300, OFF: 200 }, mil: {}, areaAvailability: { inertia: 20 }, ...extra })
const action = (bmUnitId, actionType, extra = {}) => ({ bmUnitId, actionType, fromPeriod: 1, toPeriod: 1, outputLevel: 0, reasonCode: 'INERTIA', timestamp: new Date(0), ...extra })
const draft = (actions, status = 'promoted') => ({ id: 'p', status, actions })
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} = ${b}`)

test('estimated baseline uses running synchronous units and reconciles with the current chart', () => {
  const result = inertiaBreakdown(period(), requirement, units, [])
  assert.equal(result.rows.length, 2)
  const byId = new Map(result.rows.map(row => [row.bmUnitId, row]))
  assert.equal(byId.get('A').estimatedBase, 5)
  assert.equal(byId.get('B').estimatedBase, 15)
  assert.equal(byId.get('A').name, 'A')
  assert.equal(result.unitTotal, 20)
  assert.equal(result.availability, 20)
  assert.equal(result.gap, -3)
  assert.equal(result.reconciliation, 0)
  near(result.groups.reduce((sum, group) => sum + group.availability, 0), result.unitTotal)
})

test('promoted additions and removals match the actual area engine; drafts and out-of-window actions do not count', () => {
  const drafts = [draft([action('OFF', 'start'), action('A', 'desync'), action('B', 'desync', { fromPeriod: 2, toPeriod: 3 })]), draft([action('B', 'desync')], 'draft')]
  const actions = drafts.filter(d => d.status === 'promoted').flatMap(d => d.actions)
  const [sp] = computeAreaAvailabilities([period()], actions, units, { inertia: [requirement] })
  const result = inertiaBreakdown(sp, requirement, units, drafts)
  assert.equal(result.availability, 25)
  assert.equal(result.rows.find(row => row.bmUnitId === 'OFF').promotedChange, 10)
  assert.equal(result.rows.find(row => row.bmUnitId === 'A').promotedChange, -5)
  assert.equal(result.rows.find(row => row.bmUnitId === 'B').promotedChange, 0)
  near(result.unitTotal + result.unassigned + result.reconciliation, sp.areaAvailability.inertia)
})

test('duplicate promoted actions use the same first-covered-action precedence as the chart', () => {
  const drafts = [draft([action('A', 'deload'), action('A', 'desync'), action('OFF', 'start'), action('OFF', 'start')])]
  const [sp] = computeAreaAvailabilities([period()], drafts[0].actions, units, { inertia: [requirement] })
  const result = inertiaBreakdown(sp, requirement, units, drafts)
  assert.equal(result.rows.find(row => row.bmUnitId === 'A').promotedChange, 0)
  assert.equal(result.rows.find(row => row.bmUnitId === 'OFF').promotedChange, 10)
  assert.equal(result.unitTotal, sp.areaAvailability.inertia)
})

test('unmapped contracted availability is retained when no running synchronous units are identifiable', () => {
  const result = inertiaBreakdown(period({ pn: { WIND: 400, BESS: 100, A: 1 } }), requirement, units, [])
  assert.equal(result.rows.length, 0)
  assert.equal(result.unassigned, 20)
  assert.equal(result.unitTotal + result.unassigned, result.availability)
})

test('aggregate clamps and source differences are explicit adjustments rather than invented unit shares', () => {
  const drafts = [draft([action('A', 'desync'), action('B', 'desync')])]
  const req = { ...requirement, contracted: 2, constrained: 0 }
  const [sp] = computeAreaAvailabilities([period()], drafts[0].actions, units, { inertia: [req] })
  const result = inertiaBreakdown(sp, req, units, drafts)
  assert.equal(result.unitTotal, -18)
  assert.equal(result.availability, 0)
  assert.equal(result.reconciliation, 18)
  near(result.unitTotal + result.unassigned + result.reconciliation, result.availability)
  const missing = inertiaBreakdown(period({ areaAvailability: undefined }), requirement, units, [])
  assert.equal(missing.availability, 0, 'same fallback as AreaChart')
  assert.equal(missing.reconciliation, -20)
})

test('empty data and constrained values above contracted capacity remain finite and zero', () => {
  const result = inertiaBreakdown(period({ pn: {}, areaAvailability: {} }), { ...requirement, constrained: 100 }, [], [])
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.groups, [])
  assert.equal(result.base, 0)
  assert.equal(result.unitTotal, 0)
  assert.equal(result.availability, 0)
  assert.equal(result.reconciliation, 0)
})

const eventPeriod = (n, pn, availability, extra = {}) => period({
  settlementPeriod: n, pn, areaAvailability: { inertia: availability },
  startTime: new Date(Date.UTC(2026, 10, 25, 0, (n - 1) * 30)).toISOString(), hasConfirmedPn: true, ...extra,
})

test('forecast off events group synchronous units by half-hour and use their prior estimated contributions', () => {
  const periods = [eventPeriod(1, { A: 50, B: 150, WIND: 100, BESS: 100 }, 20), eventPeriod(2, { A: 0, B: 0, WIND: 0, BESS: 0 }, 0)]
  const [event] = inertiaEvents(periods, units, [], [requirement])
  assert.equal(event.sp, 2)
  assert.equal(event.time, periods[1].startTime)
  assert.equal(event.availabilityChange, -20)
  assert.deepEqual(event.units.map(unit => unit.name), ['B', 'A'])
  assert.deepEqual(event.units.map(unit => unit.contributionGvas), [15, 5])
  assert.ok(event.units.every(unit => unit.source === 'forecast'))
})

test('missing PN, missing adjacent slots and confirmed/estimate seams never invent a desync', () => {
  const first = eventPeriod(1, { A: 50 }, 20)
  for (const next of [
    eventPeriod(2, {}, 20),
    eventPeriod(3, { A: 0 }, 20),
    eventPeriod(2, { A: 0 }, 20, { hasConfirmedPn: false }),
    eventPeriod(2, { A: NaN }, 20),
  ]) assert.deepEqual(inertiaEvents([first, next], units, [], [requirement]), [])
})

test('drops without a corresponding off transition are explicitly unattributed', () => {
  const [event] = inertiaEvents([eventPeriod(1, { A: 50 }, 20), eventPeriod(2, { A: 50 }, 15)], units, [], [requirement])
  assert.equal(event.availabilityChange, -5)
  assert.deepEqual(event.units, [])
})

test('promoted Desync actions retain their modelled time and contribution independently of PN transitions', () => {
  const periods = [eventPeriod(1, { A: 50 }, 20), eventPeriod(2, { A: 50 }, 15)]
  const drafts = [draft([action('A', 'desync', { fromPeriod: 2, toPeriod: 3 })])]
  const [event] = inertiaEvents(periods, units, drafts, [requirement])
  assert.equal(event.sp, 2)
  assert.equal(event.units[0].source, 'modelled')
  assert.equal(event.units[0].contributionGvas, 5)
  assert.equal(event.units[0].bmUnitId, 'A')
})

test('drafts and overridden promoted desyncs do not appear as current-model desync events', () => {
  const periods = [eventPeriod(1, { A: 50 }, 20), eventPeriod(2, { A: 50 }, 20)]
  const desync = action('A', 'desync', { fromPeriod: 2, toPeriod: 2 })
  assert.deepEqual(inertiaEvents(periods, units, [draft([desync], 'draft')], [requirement]), [])
  assert.deepEqual(inertiaEvents(periods, units, [draft([action('A', 'deload', { fromPeriod: 2, toPeriod: 2 }), desync])], [requirement]), [])
})

test('flat aggregate availability can still show a forecast desync without claiming it caused an inertia drop', () => {
  const [event] = inertiaEvents([eventPeriod(1, { A: 50, B: 150 }, 20), eventPeriod(2, { A: 0, B: 150 }, 20)], units, [], [requirement])
  assert.equal(event.availabilityChange, 0)
  assert.equal(event.units[0].source, 'forecast')
  assert.equal(event.units[0].contributionGvas, 5)
})
