'use client'

import { useId, useMemo, useState, type ComponentProps } from 'react'
import AreaChart from './AreaChart'
import { TypeChip } from './AvailableTable'
import { inertiaBreakdown } from '@/utils/inertiaBreakdown'
import { nextUnitSync } from '@/utils/inertiaScheduling'
import { inertiaEvents } from '@/utils/inertiaEvents'

type Props = ComponentProps<typeof AreaChart>
type View = 'chart' | 'units' | 'summary'
const VIEWS: { id: View; label: string }[] = [{ id: 'chart', label: 'Chart' }, { id: 'units', label: 'Units' }, { id: 'summary', label: 'Summary' }]
const number = (value: number) => value.toLocaleString('en-GB', { maximumFractionDigits: 2 })
const signed = (value: number) => `${value > 0 ? '+' : ''}${number(value)}`
const time = (value: string) => new Date(value).toLocaleString('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })

export default function InertiaChartViews(props: Props) {
  const { settlementPeriods, areaRequirements, units, drafts, isLoading } = props
  const [view, setView] = useState<View>('chart')
  const [selectedSp, setSelectedSp] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [selectedEventSp, setSelectedEventSp] = useState<number | null>(null)
  const id = useId()
  const periods = useMemo(() => settlementPeriods.map(sp => ({
    sp, ...inertiaBreakdown(sp, areaRequirements.find(row => row.sp === sp.settlementPeriod), units, drafts),
  })), [settlementPeriods, areaRequirements, units, drafts])
  const events = useMemo(() => inertiaEvents(settlementPeriods, units, drafts, areaRequirements), [settlementPeriods, units, drafts, areaRequirements])
  const promotedActions = useMemo(() => drafts.filter(draft => draft.status === 'promoted').flatMap(draft => draft.actions), [drafts])
  const current = periods.find(period => period.sp.settlementPeriod === selectedSp) ?? periods[0]
  const query = search.trim().toLowerCase()
  const visibleRows = current?.rows.filter(row => `${row.name} ${row.bmUnitId} ${row.fuelType} ${row.gspGroup}`.toLowerCase().includes(query)) ?? []

  return (
    <div className="inertia-views">
      <div className="inertia-view-toolbar">
        <div className="inertia-view-switch" role="group" aria-label="Inertia view">
          {VIEWS.map(item => (
            <button key={item.id} type="button" aria-pressed={view === item.id} aria-controls={id}
              className={`btn ${view === item.id ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setView(item.id)}>{item.label}</button>
          ))}
        </div>
        {view !== 'chart' && current && (
          <label className="settle-select">
            <span className="settle-label">Settlement period</span>
            <select value={current.sp.settlementPeriod} onChange={event => setSelectedSp(Number(event.target.value))}>
              {settlementPeriods.map(sp => <option key={sp.settlementPeriod} value={sp.settlementPeriod}>{time(sp.startTime)} · SP {sp.settlementPeriod}</option>)}
            </select>
          </label>
        )}
      </div>
      <div id={id} className="inertia-view-panel">
        <div style={{ display: view === 'chart' ? 'flex' : 'none', flex: 1, minHeight: 0 }}>
          <AreaChart {...props} inertiaEvents={events} selectedInertiaEventSp={selectedEventSp} onInertiaEventSelect={setSelectedEventSp} />
        </div>
        {view !== 'chart' && (isLoading || !current ? (
          <div className="workspace-empty"><p>{isLoading ? 'Loading inertia data…' : 'No inertia data available.'}</p></div>
        ) : (
          <div className="inertia-table-view">
            <div className="inertia-metrics">
              <div><span>Available</span><strong>{number(current.availability)} <small>GVAs</small></strong></div>
              <div><span>Requirement</span><strong>{number(current.requirement)} <small>GVAs</small></strong></div>
              <div><span>Headroom</span><strong style={{ color: current.gap < 0 ? 'var(--red)' : 'var(--green)' }}>{signed(current.gap)} <small>GVAs</small></strong></div>
            </div>
            <div className="inertia-attribution-note">
              <span className="chip">Estimated breakdown</span>
              Contracted inertia is apportioned across running synchronous units by their inertia estimates. Promoted changes are included; totals match current chart availability.
            </div>
            {view === 'units' ? (
              <>
                <div className="inertia-table-heading">
                  <strong>Contributing units <span className="schedule-hint">{visibleRows.length} / {current.rows.length}</span></strong>
                  <input className="reason-select" aria-label="Search contributing units" placeholder="Search BMU, type or GSP" value={search} onChange={event => setSearch(event.target.value)} />
                </div>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead><tr><th>BMU</th><th>Type</th><th>GSP</th><th>State</th><th>Desync time</th><th>Next sync</th><th className="num">PN MW</th><th className="num">MEL MW</th><th className="num">Est. base GVAs</th><th className="num">Promoted Δ GVAs</th><th className="num">Avail GVAs</th></tr></thead>
                    <tbody>
                      {visibleRows.map(row => {
                        const unitEvents = events.filter(event => event.units.some(unit => unit.bmUnitId === row.bmUnitId))
                        const next = unitEvents.find(event => Date.parse(event.time) >= Date.parse(current.sp.startTime)) ?? unitEvents.at(-1)
                        const unitEvent = next?.units.find(unit => unit.bmUnitId === row.bmUnitId)
                        const unit = units.find(unit => unit.bmUnitId === row.bmUnitId)
                        const nextSync = unit && nextUnitSync(unit, settlementPeriods, promotedActions, next && Date.parse(next.time) > Date.parse(current.sp.startTime) ? next.time : current.sp.startTime)
                        return <tr key={row.bmUnitId}>
                        <td>{row.name}</td><td><TypeChip fuelType={row.fuelType} /></td><td>{row.gspGroup}</td><td>{row.running ? 'Running' : 'Off'}</td>
                        <td className="inertia-desync-time">{next && unitEvent ? (
                          <button type="button" className="inertia-period-link" onClick={() => { setSelectedEventSp(next.sp); setView('chart') }} title="Show this desync on the chart">
                            {time(next.time)}
                            <small>{unitEvent.source === 'forecast' ? 'Forecast off (PN)' : 'Modelled Desync'}{Date.parse(next.time) < Date.parse(current.sp.startTime) ? ' · earlier' : ''}</small>
                          </button>
                        ) : '—'}</td>
                        <td className="inertia-desync-time">{nextSync ? <>{time(nextSync.time)}{nextSync.source !== 'PN inferred' && <small>{nextSync.source}</small>}</> : <span className="schedule-hint">Unknown in forecast</span>}</td>
                        <td className="num mono">{number(row.pn)}</td><td className="num mono">{number(row.mel)}</td>
                        <td className="num mono">{number(row.estimatedBase)}</td><td className="num mono">{signed(row.promotedChange)}</td><td className="num mono">{number(row.availability)}</td>
                      </tr>})}
                      {visibleRows.length === 0 && <tr><td colSpan={11} className="inertia-empty">{query ? 'No units match your search.' : 'No unit-level contributions can be identified for this period.'}</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="inertia-reconciliation">
                  <span>All unit contributions: <strong>{number(current.unitTotal)} GVAs</strong></span>
                  {current.unassigned !== 0 && <span>Unassigned contracted: <strong>{number(current.unassigned)} GVAs</strong></span>}
                  {Math.abs(current.reconciliation) > 0.000001 && <span title="Difference between attributed contributions and the current chart, including aggregate limits or source adjustments.">Chart adjustment: <strong>{signed(current.reconciliation)} GVAs</strong></span>}
                  <span>Chart total: <strong>{number(current.availability)} GVAs</strong></span>
                </div>
              </>
            ) : (
              <div className="inertia-summary-scroll">
                <div className="inertia-table-heading"><strong>By fuel type · {time(current.sp.startTime)}</strong></div>
                <table className="data-table">
                  <thead><tr><th>Type</th><th className="num">Units</th><th className="num">Reg. MW</th><th className="num">Est. base GVAs</th><th className="num">Promoted Δ GVAs</th><th className="num">Avail GVAs</th></tr></thead>
                  <tbody>
                    {current.groups.map(group => <tr key={group.fuelType}>
                      <td><TypeChip fuelType={group.fuelType} /></td><td className="num mono">{group.units}</td><td className="num mono">{number(group.registeredCapacity)}</td>
                      <td className="num mono">{number(group.estimatedBase)}</td><td className="num mono">{signed(group.promotedChange)}</td><td className="num mono">{number(group.availability)}</td>
                    </tr>)}
                    {current.unassigned !== 0 && <tr><td colSpan={5}>Unassigned contracted availability</td><td className="num mono">{number(current.unassigned)}</td></tr>}
                    {Math.abs(current.reconciliation) > 0.000001 && <tr><td colSpan={5}>Chart adjustment</td><td className="num mono">{signed(current.reconciliation)}</td></tr>}
                    <tr className="inertia-total"><td colSpan={5}>Total current availability</td><td className="num mono">{number(current.availability)}</td></tr>
                  </tbody>
                </table>
                <div className="inertia-table-heading"><strong>Half-hourly summary</strong><span className="schedule-hint">Select a time to inspect its breakdown</span></div>
                <table className="data-table">
                  <thead><tr><th>Time</th><th className="num">Units</th><th className="num">Required GVAs</th><th className="num">Available GVAs</th><th className="num">Headroom GVAs</th><th>Status</th></tr></thead>
                  <tbody>{periods.map(period => <tr key={period.sp.settlementPeriod} className={period === current ? 'inertia-selected-period' : ''}>
                    <td><button type="button" className="inertia-period-link" onClick={() => setSelectedSp(period.sp.settlementPeriod)} aria-pressed={period === current}>{time(period.sp.startTime)}</button></td>
                    <td className="num mono">{period.rows.length}</td><td className="num mono">{number(period.requirement)}</td><td className="num mono">{number(period.availability)}</td>
                    <td className="num mono" style={{ color: period.gap < 0 ? 'var(--red)' : undefined }}>{signed(period.gap)}</td><td>{period.gap < 0 ? 'Shortfall' : 'Covered'}</td>
                  </tr>)}</tbody>
                </table>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
