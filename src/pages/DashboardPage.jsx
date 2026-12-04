import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'
import './DashboardPage.css'

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 }

function relativeDate(dateStr) {
  if (!dateStr) return 'No date'
  const today = new Date()
  const todayMid = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const target = new Date(dateStr + 'T00:00:00')
  const diff = Math.round((target - todayMid) / 86400000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  if (diff < 0) return `${Math.abs(diff)}d ago`
  return `In ${diff}d`
}

function relativeDateISO(isoStr) {
  if (!isoStr) return 'Never'
  return relativeDate(isoStr.slice(0, 10))
}

function DashboardPage({ onNavigate }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [stats, setStats] = useState({ overdue: 0, dueThisWeek: 0, upcomingMeetings: 0, goingCold: 0 })
  const [actionItems, setActionItems] = useState([])
  const [totalOpenTasks, setTotalOpenTasks] = useState(0)
  const [pulseRows, setPulseRows] = useState([])

  useEffect(() => {
    async function load() {
      setLoading(true)
      setError(null)

      const [tasksRes, eventsRes, companiesRes, oppsRes, peopleRes] = await Promise.all([
        supabase.from('tasks')
          .select('id, name, due_date, priority, status, person_id, company_id, event_id, opportunity_id, people(full_name), companies(name), events(event_type, event_date), opportunities(name)')
          .neq('status', 'done'),
        supabase.from('events')
          .select('id, event_type, event_date, company_id')
          .order('event_date', { ascending: false }),
        supabase.from('companies')
          .select('id, name'),
        supabase.from('opportunities')
          .select('id, name, estimated_value, status, stage, company_id'),
        supabase.from('people')
          .select('id, full_name, title, company_id')
          .order('full_name')
      ])

      if (tasksRes.error) { setError(tasksRes.error.message); setLoading(false); return }

      const tasks = tasksRes.data || []
      const events = eventsRes.data || []
      const companies = companiesRes.data || []
      const opportunities = oppsRes.data || []
      const people = peopleRes.data || []

      const now = new Date()
      const todayStr = now.toISOString().slice(0, 10)
      const weekStr = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10)
      const ninetyStr = new Date(now.getTime() + 90 * 86400000).toISOString().slice(0, 10)
      const fourteenAgo = new Date(now.getTime() - 14 * 86400000).toISOString()

      // Index by company
      const lastContactByCompany = {}
      for (const ev of events) {
        if (!ev.company_id || !ev.event_date) continue
        if (!lastContactByCompany[ev.company_id] || ev.event_date > lastContactByCompany[ev.company_id])
          lastContactByCompany[ev.company_id] = ev.event_date
      }

      const oppsByCompany = {}
      for (const o of opportunities) {
        if (o.company_id) (oppsByCompany[o.company_id] ||= []).push(o)
      }

      const tasksByCompany = {}
      for (const t of tasks) {
        if (t.company_id) (tasksByCompany[t.company_id] ||= []).push(t)
      }

      const peopleByCompany = {}
      for (const p of people) {
        if (p.company_id) (peopleByCompany[p.company_id] ||= []).push(p)
      }

      function isDormant(cid) {
        const co = oppsByCompany[cid] || []
        const allClosed = co.length === 0 || co.every(o => o.status !== 'open')
        const ct = tasksByCompany[cid] || []
        const hasDueSoon = ct.some(t => t.due_date && t.due_date <= ninetyStr)
        return allClosed && !hasDueSoon
      }

      // === TODAY BAR ===
      const overdueCount = tasks.filter(t => t.due_date && t.due_date < todayStr).length
      const dueThisWeekCount = tasks.filter(t => t.due_date && t.due_date >= todayStr && t.due_date <= weekStr).length

      const upcomingMeetings = events.filter(ev => {
        if (!ev.event_date) return false
        const d = ev.event_date.slice(0, 10)
        return d > todayStr && d <= weekStr
      }).length

      let goingColdCount = 0
      for (const c of companies) {
        if (isDormant(c.id)) continue
        const lc = lastContactByCompany[c.id]
        if (!lc || lc < fourteenAgo) goingColdCount++
      }

      setStats({ overdue: overdueCount, dueThisWeek: dueThisWeekCount, upcomingMeetings, goingCold: goingColdCount })
      setTotalOpenTasks(tasks.length)

      // === ACTION LIST ===
      const sorted = tasks
        .filter(t => {
          if (!t.due_date) return true
          if (t.due_date < todayStr) return true
          return t.due_date <= ninetyStr
        })
        .sort((a, b) => {
          const ao = a.due_date && a.due_date < todayStr
          const bo = b.due_date && b.due_date < todayStr
          if (ao && !bo) return -1
          if (!ao && bo) return 1
          if (a.due_date && b.due_date && a.due_date !== b.due_date)
            return a.due_date < b.due_date ? -1 : 1
          if (a.due_date && !b.due_date) return -1
          if (!a.due_date && b.due_date) return 1
          return (PRIORITY_ORDER[a.priority] ?? 2) - (PRIORITY_ORDER[b.priority] ?? 2)
        })
        .slice(0, 10)

      setActionItems(sorted)

      // === RELATIONSHIP PULSE ===
      const pulse = companies
        .filter(c => !isDormant(c.id))
        .map(c => {
          const lc = lastContactByCompany[c.id] || null
          const daysSince = lc ? Math.round((now - new Date(lc)) / 86400000) : Infinity
          const cp = peopleByCompany[c.id] || []
          const ct = tasksByCompany[c.id] || []
          const nextDue = ct.filter(t => t.due_date).sort((a, b) => a.due_date < b.due_date ? -1 : 1)[0]
          const openOpps = (oppsByCompany[c.id] || []).filter(o => o.status === 'open')
          const topOpp = openOpps.sort((a, b) => (Number(b.estimated_value) || 0) - (Number(a.estimated_value) || 0))[0]

          return {
            id: c.id, name: c.name,
            lastContact: lc, daysSince, isCold: daysSince > 14,
            keyContact: cp[0] || null,
            openTaskCount: ct.length,
            nextDueDate: nextDue?.due_date || null,
            topOpp: topOpp || null
          }
        })
        .sort((a, b) => b.daysSince - a.daysSince)

      setPulseRows(pulse)
      setLoading(false)
    }

    load()
  }, [])

  if (loading) return <p className="muted-text">Loading dashboard...</p>

  const todayStr = new Date().toISOString().slice(0, 10)

  return (
    <div className="dashboard">
      {error && <div className="error-banner">{error}</div>}

      <div className="stat-cards">
        <div className="stat-card" onClick={() => onNavigate('tasks')}>
          <p className="stat-label">Overdue</p>
          <p className={`stat-value${stats.overdue > 0 ? ' danger' : ''}`}>{stats.overdue}</p>
        </div>
        <div className="stat-card" onClick={() => onNavigate('tasks')}>
          <p className="stat-label">Due This Week</p>
          <p className="stat-value">{stats.dueThisWeek}</p>
        </div>
        <div className="stat-card" onClick={() => onNavigate('events')}>
          <p className="stat-label">Upcoming Meetings</p>
          <p className="stat-value">{stats.upcomingMeetings}</p>
        </div>
        <div className="stat-card" onClick={() => onNavigate('companies')}>
          <p className="stat-label">Going Cold</p>
          <p className={`stat-value${stats.goingCold > 0 ? ' warning' : ''}`}>{stats.goingCold}</p>
        </div>
      </div>

      <h3 className="dashboard-section-heading">Relationship Pulse</h3>
      {pulseRows.length === 0 ? (
        <p className="muted-text">No active relationships.</p>
      ) : (
        <div className="pulse-list">
          {pulseRows.map(row => (
            <div key={row.id} className={`pulse-row${row.isCold ? ' cold' : ''}`}>
              <div className="pulse-header">
                <span className="pulse-company">
                  <button className="link-button" onClick={() => onNavigate('companies', row.id)}>
                    {row.name}
                  </button>
                </span>
                <span className={`pulse-last-contact${row.isCold ? ' warning' : ''}`}>
                  {row.lastContact ? relativeDateISO(row.lastContact) : 'Never contacted'}
                </span>
              </div>
              {row.keyContact && (
                <div className="pulse-detail">
                  <button className="link-button" onClick={() => onNavigate('people', row.keyContact.id)}>
                    {row.keyContact.full_name}
                  </button>
                  {row.keyContact.title && ` · ${row.keyContact.title}`}
                </div>
              )}
              <div className="pulse-detail">
                {row.openTaskCount} open task{row.openTaskCount !== 1 ? 's' : ''}
                {row.nextDueDate && <>{' · '}Next due: {relativeDate(row.nextDueDate)}</>}
              </div>
              {row.topOpp && (
                <div className="pulse-opp">
                  <button className="link-button" onClick={() => onNavigate('opportunities', row.topOpp.id)}>
                    {row.topOpp.name}
                  </button>
                  {row.topOpp.estimated_value && ` · $${Number(row.topOpp.estimated_value).toLocaleString()}`}
                  {row.topOpp.stage && ` · ${row.topOpp.stage.replace('_', ' ')}`}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <h3 className="dashboard-section-heading">Action List</h3>
      {actionItems.length === 0 ? (
        <p className="muted-text">No open tasks.</p>
      ) : (
        <div className="action-list">
          {actionItems.map(t => {
            const isOverdue = t.due_date && t.due_date < todayStr
            return (
              <div key={t.id} className={`action-item${isOverdue ? ' overdue' : ''}`}>
                <div className="action-item-line1">
                  <span className={`status-badge status-${t.priority || 'medium'}`}>
                    {(t.priority || 'medium').toUpperCase()}
                  </span>
                  <button className="link-button action-item-name" onClick={() => onNavigate('tasks', t.id)}>
                    {t.name}
                  </button>
                </div>
                <div className="action-item-context">
                  <span className={isOverdue ? 'danger' : ''}>{relativeDate(t.due_date)}</span>
                  {t.people?.full_name && (
                    <>{' · '}<button className="link-button" onClick={() => onNavigate('people', t.person_id)}>{t.people.full_name}</button></>
                  )}
                  {t.companies?.name && (
                    <>{' · '}<button className="link-button" onClick={() => onNavigate('companies', t.company_id)}>{t.companies.name}</button></>
                  )}
                </div>
                {t.events && (
                  <div className="action-item-muted">
                    From:{' '}
                    <button className="link-button" onClick={() => onNavigate('events', t.event_id)}>
                      {t.events.event_type || 'Event'} — {new Date(t.events.event_date).toLocaleDateString()}
                    </button>
                  </div>
                )}
                {t.opportunities && (
                  <div className="action-item-muted">
                    Opp:{' '}
                    <button className="link-button" onClick={() => onNavigate('opportunities', t.opportunity_id)}>
                      {t.opportunities.name}
                    </button>
                  </div>
                )}
              </div>
            )
          })}
          {totalOpenTasks > 10 && (
            <div className="action-list-footer">
              <button className="link-button" onClick={() => onNavigate('tasks')}>View all {totalOpenTasks} tasks →</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default DashboardPage
