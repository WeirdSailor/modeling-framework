'use client'

// Picker A: choose a candidate group independently of the automatically assigned action.

import { Fragment, useState } from 'react'
import type { SettlementPeriodData } from '@/models/types'
import type { InertiaOpportunity } from '@/utils/inertiaScheduling'
import InertiaCandidateTable from './InertiaCandidateTable'
import CandidateTable from './CandidateTable'
import type { FilteredCandidateRow } from '@/utils/candidateFilters'
import { filteredReason, setManyIn, toggleIn, type PickerProps } from './pickerTypes'
import { CANDIDATE_GROUPS, candidateGroupAction, type CandidateGroup } from './candidateGroups'

interface Props extends Pick<PickerProps, 'rows' | 'inPlan' | 'onAdd' | 'timeLabel'> {
  inertiaOpportunities?: Map<string, InertiaOpportunity>
  periods?: SettlementPeriodData[]
  inertiaOption?: 'all' | 'extend' | 'start'
  onInertiaOptionChange?: (option: 'all' | 'extend' | 'start') => void
  candidateGroup: CandidateGroup
  onCandidateGroupChange: (group: CandidateGroup) => void
}

export default function PickerTypeFirst({ rows, inPlan, onAdd, timeLabel, candidateGroup, onCandidateGroupChange, inertiaOpportunities, periods, inertiaOption, onInertiaOptionChange }: Props) {
  const [ticked, setTicked] = useState<Set<string>>(new Set())

  const list = rows
  const groupLabel = CANDIDATE_GROUPS.find(group => group.id === candidateGroup)!.label
  const blockedReason = (r: FilteredCandidateRow) => {
    const excluded = filteredReason(r)
    if (excluded) return excluded
    if (inPlan.has(r.bmUnitId)) return 'Already in working plan'
    if (candidateGroup === 'inertia' && inertiaOpportunities) return inertiaOpportunities.get(r.bmUnitId)?.errors[0] ?? null
    return candidateGroupAction(r, candidateGroup) === null ? 'No applicable automatic action' : null
  }

  const validIds = new Set(list.filter(r => blockedReason(r) === null).map(r => r.bmUnitId))
  const addable = [...ticked].filter(id => validIds.has(id))

  function add() {
    const byId = new Map(list.map(row => [row.bmUnitId, row]))
    onAdd(addable.flatMap(bmUnitId => {
      const row = byId.get(bmUnitId)
      const actionType = row && (candidateGroup === 'inertia' && inertiaOpportunities ? inertiaOpportunities.get(bmUnitId)?.option : candidateGroupAction(row, candidateGroup))
      return actionType ? [{ bmUnitId, actionType }] : []
    }))
    setTicked(new Set())
  }

  return (
    <>
      <div className="schedule-section-head">
        <label className="settle-select">
          <span className="settle-label">Candidate Units</span>
          <select value={candidateGroup} onChange={e => { onCandidateGroupChange(e.target.value as CandidateGroup); setTicked(new Set()) }}>
            {CANDIDATE_GROUPS.map(group => (
              <Fragment key={group.id}>
                {group.id === 'inertia' && <option value="candidate-group-separator" disabled aria-hidden="true">────────────────────</option>}
                <option value={group.id}>{group.label}</option>
              </Fragment>
            ))}
          </select>
        </label>
        {candidateGroup === 'inertia' && onInertiaOptionChange && <label className="settle-select"><span className="settle-label">Options</span><select value={inertiaOption} onChange={e => { onInertiaOptionChange(e.target.value as 'all' | 'extend' | 'start'); setTicked(new Set()) }}><option value="all">All opportunities</option><option value="extend">Extend running units</option><option value="start">Sync new units</option></select></label>}
        <span className="schedule-hint">{list.length} {candidateGroup === 'inertia' ? 'opportunities' : 'units qualify'} at {timeLabel}</span>
        <span className="schedule-spacer" />
        <button className="btn btn-primary" disabled={addable.length === 0} onClick={add}>
          Select
        </button>
      </div>
      {candidateGroup === 'inertia' && inertiaOpportunities && periods ? <InertiaCandidateTable rows={list} opportunities={inertiaOpportunities} periods={periods} ticked={ticked} blockedReason={blockedReason} onToggle={id => setTicked(t => toggleIn(t, id))} onSetTicked={(ids, on) => setTicked(t => setManyIn(t, ids, on))} /> : <CandidateTable
        rows={list}
        showState
        ticked={ticked}
        inPlan={inPlan}
        onToggle={id => setTicked(t => toggleIn(t, id))}
        onSetTicked={(ids, on) => setTicked(t => setManyIn(t, ids, on))}
        blockedReason={blockedReason}
        emptyText={`No candidate units for ${groupLabel} at ${timeLabel}`}
      />}
    </>
  )
}
