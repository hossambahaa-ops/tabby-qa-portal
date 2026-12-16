import React, { useState, useEffect, useMemo } from "react";
import {
  lp, listCcDistribution, listCcAgents, listCcAgentWeeks, listCcCalls,
  monthWeeks, weekStates, targetFor,
} from "../api/ccCalls.js";
import { nameFromEmail } from "../lib/utils.js";
import { hasRole } from "../lib/constants.js";
import { Icon, icons } from "../components/Icons.jsx";
import SkeletonPage from "../components/Skeleton.jsx";
import EmptyState from "../components/EmptyState.jsx";
import { useApp } from "../lib/AppContext.jsx";

// ── CC Calls ────────────────────────────────────────────────────────────
// Target: 4 phone evaluations per Front Line agent per month, one per
// Monday-start week, owned by the CC Specialist of the agent's TL. A week
// the agent never logged in lowers the target by one. Rules in
// src/api/ccCalls.js.
//
// Who sees what:
//  • a specialist sees only her own agents and her own calls (RLS on
//    cc_calls enforces the calls half);
//  • QA Leads and above see every specialist rolled up, and can expand any
//    one of them into the same view the specialist gets.
//
// "Done" only counts the ASSIGNED specialist's calls, capped at the agent's
// target. Anything beyond that — more calls on her own agent, or calls on
// another specialist's agent — is shown as Extra. Extra never fills a gap
// in someone else's target: coverage of an agent is the owner's job.

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const SOURCE_LABEL = {
  random: "Random", dsat_analysis: "DSAT", dsat: "DSAT",
  side_by_side: "Side by side", side_by_side_in_person: "Side by side (in person)",
};
const monthOptions = () => {
  const out = [];
  const now = new Date();
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push({ value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: `${MONTHS[d.getMonth()]}-${d.getFullYear()}` });
  }
  return out;
};
const dayLabel = (d) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const pctOf = (a, b) => (b ? Math.round((100 * a) / b) : null);
const pctColor = (p) => (p == null ? "var(--tx3)" : p >= 100 ? "var(--green,#16a34a)" : p >= 60 ? "var(--amber)" : "var(--red)");

// ── Expandable row ──────────────────────────────────────────────────────
function Group({ open, onToggle, label, sub, cells, colSpan, children }) {
  return (
    <>
      <tr onClick={onToggle} style={{ cursor: "pointer", background: open ? "var(--bg2,rgba(127,127,127,.06))" : undefined }}>
        <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
          <span style={{ display: "inline-block", width: 14, color: "var(--tx3)", transform: open ? "rotate(90deg)" : "none" }}>›</span>
          {label}
          {sub && <span style={{ fontWeight: 400, color: "var(--tx3)", fontSize: 11, marginLeft: 6 }}>{sub}</span>}
        </td>
        {cells.map((c, i) => (
          <td key={i} style={{ whiteSpace: "nowrap", fontWeight: c.strong ? 700 : 400, color: c.color }}>{c.value}</td>
        ))}
      </tr>
      {open && (
        <tr>
          <td colSpan={colSpan} style={{ padding: 0, background: "var(--bg2,rgba(127,127,127,.03))" }}>
            <div style={{ padding: "6px 10px 12px 28px" }}>{children}</div>
          </td>
        </tr>
      )}
    </>
  );
}

// One small box per week: the number is that week's calls by the owner;
// "off" means the agent never logged in that week (target lowered).
function WeekChips({ states, perWeek }) {
  return (
    <span style={{ display: "inline-flex", gap: 3 }}>
      {states.map((s, i) => {
        const n = perWeek[i] || 0;
        const off = s === "off";
        return (
          <span
            key={i}
            title={off ? `Week ${i + 1}: off all week — target lowered` : `Week ${i + 1}: ${n} call${n === 1 ? "" : "s"}${s === "open" ? " (week not finished)" : ""}`}
            style={{
              minWidth: 22, height: 20, padding: "0 4px", borderRadius: 4, fontSize: 10.5, fontWeight: 600,
              display: "inline-flex", alignItems: "center", justifyContent: "center",
              border: "1px solid var(--bd)",
              background: off ? "transparent" : n ? "var(--primary-light)" : s === "open" ? "transparent" : "var(--red-bg)",
              color: off ? "var(--tx3)" : n ? "var(--tabby-purple,#6A2C79)" : s === "open" ? "var(--tx3)" : "var(--red)",
              borderStyle: off ? "dashed" : "solid",
            }}
          >
            {off ? "off" : n}
          </span>
        );
      })}
    </span>
  );
}

function CallList({ calls, showOwner, ownerOf }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ fontSize: 12 }}>
        <thead>
          <tr>
            <th>Date</th>
            {showOwner && <th>Agent</th>}
            {showOwner && <th>Agent's specialist</th>}
            <th>Type</th><th>Score</th><th>Ticket</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={`${c.ticket_id}|${c.evaluator_email}`}>
              <td style={{ whiteSpace: "nowrap" }}>{dayLabel(c.completed_on)}</td>
              {showOwner && <td style={{ whiteSpace: "nowrap" }}>{nameFromEmail(c.agent_email)}</td>}
              {showOwner && <td style={{ whiteSpace: "nowrap", color: "var(--tx3)" }}>{ownerOf(c.agent_email) ? nameFromEmail(ownerOf(c.agent_email)) : "—"}</td>}
              <td style={{ whiteSpace: "nowrap" }}>{SOURCE_LABEL[c.monitoring_source] || c.monitoring_source || "—"}</td>
              <td>{c.score == null ? "—" : `${Math.round(c.score)}%`}</td>
              <td style={{ fontFamily: "var(--mono,monospace)", fontSize: 11, color: "var(--tx3)" }}>{c.ticket_id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── One specialist: their agents grouped by TL, then their extra calls ─
function SpecialistDetail({ spec, weeks }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (k) => setOpen((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const byTl = useMemo(() => {
    const m = new Map();
    for (const a of spec.agents) {
      if (!m.has(a.tl_email)) m.set(a.tl_email, { tl: a.tl_email, tlName: a.tlName, agents: [] });
      m.get(a.tl_email).agents.push(a);
    }
    for (const g of m.values()) g.agents.sort((x, y) => (y.target - y.done) - (x.target - x.done) || x.agent_email.localeCompare(y.agent_email));
    return [...m.values()].sort((x, y) => (x.tlName || x.tl).localeCompare(y.tlName || y.tl));
  }, [spec]);

  return (
    <>
      <div style={{ overflowX: "auto" }}>
        <table style={{ fontSize: 12.5 }}>
          <thead>
            <tr>
              <th>Agent</th>
              <th title="Calls per Monday-start week · off = never logged in that week">Weeks</th>
              <th>Target</th><th>Done</th><th>Left</th><th>Extra</th>
            </tr>
          </thead>
          <tbody>
            {byTl.map((g) => {
              const t = g.agents.reduce((s, a) => s + a.target, 0);
              const d = g.agents.reduce((s, a) => s + a.done, 0);
              return (
                <React.Fragment key={g.tl}>
                  <tr>
                    <td colSpan={6} style={{ background: "var(--bg2,rgba(127,127,127,.05))", fontSize: 11, fontWeight: 700, color: "var(--tx2)", textTransform: "uppercase", letterSpacing: .3 }}>
                      TL · {g.tlName || nameFromEmail(g.tl)} <span style={{ fontWeight: 400, color: "var(--tx3)", textTransform: "none" }}>· {d}/{t} · {g.agents.length} agents</span>
                    </td>
                  </tr>
                  {g.agents.map((a) => (
                    <Group
                      key={a.agent_email}
                      open={open.has(a.agent_email)}
                      onToggle={() => toggle(a.agent_email)}
                      label={nameFromEmail(a.agent_email)}
                      colSpan={6}
                      cells={[
                        { value: <WeekChips states={a.states} perWeek={a.perWeek} /> },
                        { value: a.target },
                        { value: a.done, strong: true, color: a.done >= a.target ? "var(--green,#16a34a)" : undefined },
                        { value: a.target - a.done || "—", color: a.target - a.done ? "var(--red)" : "var(--tx3)" },
                        { value: a.extra || "—", color: a.extra ? "var(--tabby-purple,#6A2C79)" : "var(--tx3)" },
                      ]}
                    >
                      {a.ownCalls.length
                        ? <CallList calls={a.ownCalls} />
                        : <div style={{ fontSize: 12, color: "var(--tx3)", padding: 6 }}>No calls evaluated for this agent yet this month.</div>}
                    </Group>
                  ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {!!spec.foreignCalls.length && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, margin: "6px 0" }}>
            Extra — calls on other specialists' agents · {spec.foreignCalls.length}
          </div>
          <CallList calls={spec.foreignCalls} showOwner ownerOf={spec.ownerOf} />
        </div>
      )}
    </>
  );
}

// ── Page ────────────────────────────────────────────────────────────────
export default function CcCallsPage() {
  const { token, userRole, profile } = useApp();
  const [month, setMonth] = useState(() => monthOptions()[0].value);
  const [country, setCountry] = useState("ALL");
  const [distro, setDistro] = useState([]);
  const [agents, setAgents] = useState([]);
  const [weekRows, setWeekRows] = useState([]);
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(() => new Set());

  const isLead = hasRole(userRole, "qa_lead");
  const me = lp(profile?.email);
  const weeks = useMemo(() => monthWeeks(month), [month]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(null); setOpen(new Set());
    const from = `${month}-01`;
    const to = weeks[weeks.length - 1].to;
    Promise.all([
      listCcDistribution({ token }),
      listCcAgents({ token }),
      listCcAgentWeeks({ token, month: from }),
      listCcCalls({ token, from, to }),
    ])
      .then(([d, a, w, c]) => {
        if (!alive) return;
        setDistro(d || []); setAgents(a || []); setWeekRows(w || []); setCalls(c || []);
      })
      .catch((e) => alive && setErr(e?.message || String(e)))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [token, month, weeks]);

  // Everything below is keyed on email local parts — see ccCalls.js.
  const specs = useMemo(() => {
    const tlInfo = new Map(distro.map((d) => [d.tl_email.toLowerCase(), d]));
    const weeksOf = new Map(weekRows.map((w) => [lp(w.agent_email), w]));
    const ownerOf = new Map();
    for (const a of agents) {
      const d = tlInfo.get(a.tl_email.toLowerCase());
      if (d) ownerOf.set(lp(a.agent_email), lp(d.specialist_email));
    }
    const ownerEmail = (agentEmail) => {
      const o = ownerOf.get(lp(agentEmail));
      const d = o && distro.find((x) => lp(x.specialist_email) === o);
      return d ? d.specialist_email : null;
    };

    const out = new Map();
    for (const d of distro) {
      const k = lp(d.specialist_email);
      if (!out.has(k)) out.set(k, { key: k, email: d.specialist_email, role: d.specialist_role, country: d.country, tls: new Set(), agents: [], foreignCalls: [], ownerOf: ownerEmail });
      out.get(k).tls.add(d.tl_email);
    }
    for (const a of agents) {
      const d = tlInfo.get(a.tl_email.toLowerCase());
      if (!d) continue;
      const spec = out.get(lp(d.specialist_email));
      const w = weeksOf.get(lp(a.agent_email));
      const states = weekStates(weeks, w?.worked_days, w?.horizon);
      const target = targetFor(states);
      const ownCalls = calls.filter((c) => lp(c.agent_email) === lp(a.agent_email) && lp(c.evaluator_email) === spec.key);
      const perWeek = weeks.map((wk) => ownCalls.filter((c) => c.completed_on >= wk.from && c.completed_on <= wk.to).length);
      spec.agents.push({
        ...a, tlName: d.tl_name, states, perWeek, target, ownCalls,
        done: Math.min(ownCalls.length, target),
        extra: Math.max(0, ownCalls.length - target),
      });
    }
    for (const c of calls) {
      const spec = out.get(lp(c.evaluator_email));
      if (spec && ownerOf.get(lp(c.agent_email)) !== spec.key) spec.foreignCalls.push(c);
    }
    for (const s of out.values()) {
      s.target = s.agents.reduce((n, a) => n + a.target, 0);
      s.done = s.agents.reduce((n, a) => n + a.done, 0);
      s.extra = s.agents.reduce((n, a) => n + a.extra, 0) + s.foreignCalls.length;
      s.pct = pctOf(s.done, s.target);
    }
    return [...out.values()];
  }, [distro, agents, weekRows, calls, weeks]);

  const visible = useMemo(() => {
    if (!isLead) return specs.filter((s) => s.key === me);
    return specs
      .filter((s) => country === "ALL" || s.country === country)
      .sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0) || a.key.localeCompare(b.key));
  }, [specs, isLead, me, country]);

  const totals = useMemo(() => ({
    target: visible.reduce((n, s) => n + s.target, 0),
    done: visible.reduce((n, s) => n + s.done, 0),
    extra: visible.reduce((n, s) => n + s.extra, 0),
    agents: visible.reduce((n, s) => n + s.agents.length, 0),
    synced: weekRows.reduce((mx, r) => (r.synced_at > mx ? r.synced_at : mx), ""),
    horizon: weekRows[0]?.horizon,
  }), [visible, weekRows]);

  if (loading) return <SkeletonPage />;

  const toggle = (k) => setOpen((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const pct = pctOf(totals.done, totals.target);

  return (
    <div className="page">
      <div className="card" style={{ padding: 12, marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Icon d={icons.phone} size={16} />
        <span style={{ fontSize: 12, color: "var(--tx3)" }}>
          4 phone evaluations per Front Line agent per month · one less for every week the agent never logged in.
        </span>
        <span style={{ flex: 1 }} />
        {isLead && (
          <select className="form-input" style={{ width: 120 }} value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="ALL">All countries</option>
            <option value="KSA">KSA</option>
            <option value="EGY">Egypt</option>
          </select>
        )}
        <select className="form-input" style={{ width: 150 }} value={month} onChange={(e) => setMonth(e.target.value)}>
          {monthOptions().map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      {err && (
        <div className="card" style={{ padding: 14, marginBottom: 12, background: "var(--red-bg)", color: "var(--red)" }}>
          Couldn't load call data: {err}
        </div>
      )}

      {!err && !visible.length && (
        <EmptyState
          title={isLead ? "No CC Specialists in this view" : "No Front Line agents are assigned to you"}
          description={isLead ? "The distribution sheet has no specialist for this filter." : "This page lists the agents assigned to you as a CC Specialist. Ask your lead if that looks wrong."}
        />
      )}

      {!err && !!visible.length && !weekRows.length && (
        <div className="card" style={{ padding: 14, marginBottom: 12, color: "var(--amber)", fontSize: 13 }}>
          No schedule data loaded for this month yet — every week counts as expected, so targets show the full 4.
        </div>
      )}

      {!!visible.length && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10, marginBottom: 12 }}>
            {[
              { label: "Target", value: totals.target, hint: `${totals.agents} agents` },
              { label: "Done", value: totals.done, hint: "by the assigned specialist", tone: "var(--tx1)" },
              { label: "Achieved", value: pct == null ? "—" : `${pct}%`, tone: pctColor(pct), hint: `${totals.target - totals.done} calls left` },
              { label: "Extra", value: totals.extra, tone: totals.extra ? "var(--tabby-purple,#6A2C79)" : "var(--tx1)", hint: "beyond target or other agents" },
            ].map((t, i) => (
              <div key={i} className="card" style={{ padding: 14 }}>
                <div style={{ fontSize: 11, color: "var(--tx3)", textTransform: "uppercase", letterSpacing: .4 }}>{t.label}</div>
                <div style={{ fontSize: 26, fontWeight: 700, color: t.tone || "var(--tx1)", lineHeight: 1.2 }}>{t.value}</div>
                <div style={{ fontSize: 11, color: "var(--tx3)" }}>{t.hint}</div>
              </div>
            ))}
          </div>

          <div className="card" style={{ padding: 0 }}>
            {isLead ? (
              <>
                <div className="card-header" style={{ padding: "10px 14px", display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="card-title">CC Specialists</span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 11, color: "var(--tx3)" }}>Click a specialist for their agents</span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead><tr><th>Specialist</th><th>Country</th><th>TLs</th><th>Agents</th><th>Target</th><th>Done</th><th>%</th><th>Extra</th></tr></thead>
                    <tbody>
                      {visible.map((s) => (
                        <Group
                          key={s.key}
                          open={open.has(s.key)}
                          onToggle={() => toggle(s.key)}
                          label={nameFromEmail(s.email)}
                          colSpan={8}
                          cells={[
                            { value: s.country },
                            { value: s.tls.size },
                            { value: s.agents.length },
                            { value: s.target },
                            { value: s.done, strong: true },
                            { value: s.pct == null ? "—" : `${s.pct}%`, strong: true, color: pctColor(s.pct) },
                            { value: s.extra || "—", color: s.extra ? "var(--tabby-purple,#6A2C79)" : "var(--tx3)" },
                          ]}
                        >
                          <SpecialistDetail spec={s} weeks={weeks} />
                        </Group>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div style={{ padding: 10 }}>
                <SpecialistDetail spec={visible[0]} weeks={weeks} />
              </div>
            )}
            <div style={{ padding: "8px 14px", fontSize: 11, color: "var(--tx3)", borderTop: "1px solid var(--bd)" }}>
              <strong>Done</strong> counts only calls by the agent's own specialist, up to the agent's target. Anything beyond — more calls on their
              own agent, or calls on another specialist's agent — is <strong>Extra</strong>: it counts for them, but doesn't cover someone else's target.
              Week boxes show that week's calls; <strong>off</strong> means the agent never logged in that week (leave, absence or no-show), which lowers the target.
              {totals.horizon && <> Schedule data runs to {dayLabel(totals.horizon)}.</>}
            </div>
          </div>

          {!!totals.synced && (
            <div style={{ fontSize: 11, color: "var(--tx3)", marginTop: 10, textAlign: "right" }}>
              Last refreshed {new Date(totals.synced).toLocaleString("en-GB")}
            </div>
          )}
        </>
      )}
    </div>
  );
}
