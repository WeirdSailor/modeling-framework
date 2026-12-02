'use client'

import { useState } from 'react'
import { TypeChip } from '@/components/AvailableTable'
import type { FilteredCandidateRow } from '@/utils/candidateFilters'
import type { InertiaOpportunity, UnitTiming } from '@/utils/inertiaScheduling'
import { cumulativeAvailability } from '@/utils/candidateFilters'
import { fmtMw, slotLabel, inertiaTime, scheduleTimeLabel } from './scheduleUi'
import { ACTION_TYPE_LABELS, type SettlementPeriodData } from '@/models/types'

const number = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: 2 })
function Timing({ event }: { event?: UnitTiming }) {
  return event ? <>{scheduleTimeLabel(event.time)}{event.source !== 'PN inferred' && <small>{event.source}</small>}</> : <span className="schedule-hint">Unknown</span>
}

interface Props {
  rows: FilteredCandidateRow[]
  opportunities: Map<string, InertiaOpportunity>
  periods: SettlementPeriodData[]
  ticked: Set<string>
  blockedReason: (row: FilteredCandidateRow) => string | null
  onToggle: (id: string) => void
  onSetTicked: (ids: string[], selected: boolean) => void
}

export default function InertiaCandidateTable({ rows, opportunities, periods, ticked, blockedReason, onToggle, onSetTicked }: Props) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('price')
  const list = cumulativeAvailability(rows.filter(row => `${row.nationalGridBmUnit} ${row.bmUnitId} ${row.fuelType} ${row.gspGroup}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => {
    if (sort === 'inertia') return b.inertiaGvas - a.inertiaGvas
    if (sort === 'name') return a.nationalGridBmUnit.localeCompare(b.nationalGridBmUnit)
    return (a.priceToSel || Infinity) - (b.priceToSel || Infinity) || a.nationalGridBmUnit.localeCompare(b.nationalGridBmUnit)
  }))
  const selectable = list.filter(row => !blockedReason(row)).map(row => row.bmUnitId)
  return <>
    <div className="inertia-candidate-toolbar">
      <input className="reason-select" aria-label="Search inertia candidates" placeholder="Search BMU, type or GSP" value={query} onChange={e => setQuery(e.target.value)} />
      <label>Sort <select className="reason-select" value={sort} onChange={e => setSort(e.target.value)}><option value="price">£ to SEL · cheapest</option><option value="inertia">Inertia · highest</option><option value="name">BMU</option></select></label>
      <span className="schedule-hint">{list.length} opportunities</span>
    </div>
    <div className="table-scroll">
      <table className="data-table inertia-candidates-table">
        <thead><tr>
          <th><input type="checkbox" aria-label="Select all eligible inertia candidates" disabled={!selectable.length} checked={selectable.length > 0 && selectable.every(id => ticked.has(id))} onChange={e => onSetTicked(selectable, e.target.checked)} /></th>
          <th>BMU</th><th>Type</th><th>Event</th><th className="num">Inertia</th><th>Planned desync</th><th>Next sync</th><th>Earliest sync</th><th>Latest end</th><th>Proposed from</th><th>Proposed to</th><th>Run Time</th><th className="num">Output</th><th>NDZ / MNZT / MZT</th><th className="num">£ to SEL</th><th className="num">Avail</th><th className="num">Usable</th><th className="num">Cumul</th>
        </tr></thead>
        <tbody>{list.map(row => {
          const opportunity = opportunities.get(row.bmUnitId)!
          const blocked = blockedReason(row)
          const name = row.nationalGridBmUnit.replace(/_[A-Z]$/, '')
          return <tr key={row.bmUnitId} className={blocked ? 'inertia-option-blocked' : ''}>
            <td><input type="checkbox" aria-label={`Select ${name}`} disabled={!!blocked} checked={!blocked && ticked.has(row.bmUnitId)} onChange={() => onToggle(row.bmUnitId)} /></td>
            <td><strong>{name}</strong><small>{row.gspGroup}</small></td>
            <td><TypeChip fuelType={row.fuelType} /></td>
            <td>{ACTION_TYPE_LABELS[opportunity.option]}</td>
            <td className="num">{number(opportunity.inertiaGvas)}</td>
            <td><Timing event={opportunity.desync} /></td>
            <td><Timing event={opportunity.nextSync} /></td>
            <td>{opportunity.option === 'start' && opportunity.earliestSync ? scheduleTimeLabel(opportunity.earliestSync) : '—'}</td>
            <td>{opportunity.latestEnd ? inertiaTime(opportunity.latestEnd) : <span className="schedule-hint">Unverified</span>}</td>
            <td>{slotLabel(opportunity.action.fromPeriod, periods)}</td><td>{slotLabel(opportunity.action.toPeriod!, periods)}</td>
            <td>{number((opportunity.action.toPeriod! - opportunity.action.fromPeriod + 1) / 2)}</td>
            <td className="num">{fmtMw(opportunity.action.outputLevel)}</td>
            <td>{opportunity.noticeMinutes ?? '?'} / {row.mnzt ?? '?'} / {row.mzt ?? '?'}</td>
            <td className="num">{row.priceToSel ? fmtMw(row.priceToSel) : '—'}</td><td className="num">{fmtMw(row.availableMw)}</td><td className="num">{fmtMw(row.usableMw)}</td><td className="num">{fmtMw(row.cumulativeMw)}</td>
          </tr>
        })}{list.length === 0 && <tr><td colSpan={18} className="inertia-empty">No inertia opportunities match these selections.</td></tr>}</tbody>
      </table>
    </div>
  </>
}
