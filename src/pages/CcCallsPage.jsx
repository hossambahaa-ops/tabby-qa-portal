import React, { useState, useEffect, useMemo } from "react";
import {
  lp, listCcDistribution, listCcAgents, listCcAgentWeeks, listCcSpecialistHours, listCcCalls,
  monthWeeks, weekStates, targetFor,
} from "../api/ccCalls.js";
import { nameFromEmail } from "../lib/utils.js";
import { hasRole } from "../lib/constants.js";
import { Icon, icons } from "../components/Icons.jsx";
import SkeletonPage from "../components/Skeleton.jsx";
import EmptyState from "../components/EmptyState.jsx";
import { useApp } from "../lib/AppContext.jsx";

// ── CC Calls ────────────────────────────────────────────────────────────
// Target = 4 phone evaluations per Front Line agent on the specialist's
// TLs, pro-rated by the specialist's own working hours. Done = every phone
// call the specialist evaluated, on any agent. Rules in src/api/ccCalls.js.
//
// Who sees what: a specialist sees only their own numbers and calls (RLS on
// cc_calls and cc_specialist_hours); QA Leads and above see every specialist,
// each expandable into the specialist's own view.

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const SOURCE_LABEL = {
  random: "Random", dsat_analysis: "DSAT", dsat: "DSAT",
  side_by_side: "Side by side", side_by_side_in_person: "Side by side (in person)",
};
// Activities that are working time; everything else in the plan is not.
const WORK_ACTIVITY = "Floor support";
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
const h1 = (v) => `${Math.round(Number(v) * 10) / 10}h`;

function Group({ open, onToggle, label, cells, colSpan, children }) {
  return (
    <>
      <tr onClick={onToggle} style={{ cursor: "pointer", background: open ? "var(--bg2,rgba(127,127,127,.06))" : undefined }}>
        <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
          <span style={{ display: "inline-block", width: 14, color: "var(--tx3)", transform: open ? "rotate(90deg)" : "none" }}>›</span>
          {label}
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

// How the target was reached, then where the hours went, then the calls.
function SpecialistDetail({ spec }) {
  const acts = Object.entries(spec.hours?.activity_h || {}).sort((a, b) => b[1] - a[1]);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ fontSize: 12.5, lineHeight: 1.7 }}>
        <strong>Target {spec.target}</strong> = 4 calls × {spec.agents} agents
        {spec.offWeeks > 0 && <> − {spec.offWeeks} agent week{spec.offWeeks === 1 ? "" : "s"} off</>}
        {" "}= {spec.base}, × {spec.ratioPct}% working time.
        {spec.hours ? (
          <span style={{ color: "var(--tx3)" }}>
            {" "}Working time: {h1(spec.hours.working_h)} of {h1(spec.hours.reference_h)} full-time so far
            ({spec.hours.scheduled_days} scheduled days, 1h break a day taken out).
          </span>
        ) : (
          <span style={{ color: "var(--amber)" }}> No schedule data for this month — counted as full time.</span>
        )}
      </div>

      {!!acts.length && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {acts.map(([name, h]) => (
            <span key={name} className="badge" style={{
              background: name === WORK_ACTIVITY ? "var(--primary-light)" : "var(--bg2,rgba(127,127,127,.08))",
              color: name === WORK_ACTIVITY ? "var(--tabby-purple,#6A2C79)" : "var(--tx2)",
              fontWeight: 600,
            }}>
              {name} {h1(h)}
            </span>
          ))}
        </div>
      )}

      {spec.calls.length ? (
        <div style={{ overflowX: "auto" }}>
          <table style={{ fontSize: 12 }}>
            <thead><tr><th>Date</th><th>Agent</th><th>Type</th><th>Score</th><th>Ticket</th></tr></thead>
            <tbody>
              {spec.calls.map((c) => (
                <tr key={`${c.ticket_id}|${c.evaluator_email}`}>
                  <td style={{ whiteSpace: "nowrap" }}>{dayLabel(c.completed_on)}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{c.agent_email.includes("@") ? nameFromEmail(c.agent_email) : c.agent_email}</td>
                  <td style={{ whiteSpace: "nowrap" }}>{SOURCE_LABEL[c.monitoring_source] || c.monitoring_source || "—"}</td>
                  <td>{c.score == null ? "—" : `${Math.round(c.score)}%`}</td>
                  <td style={{ fontFamily: "var(--mono,monospace)", fontSize: 11, color: "var(--tx3)" }}>{c.ticket_id}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ fontSize: 12, color: "var(--tx3)" }}>No phone calls evaluated yet this month.</div>
      )}
    </div>
  );
}

export default function CcCallsPage() {
  const { token, userRole, profile } = useApp();
  const [month, setMonth] = useState(() => monthOptions()[0].value);
  const [country, setCountry] = useState("ALL");
  const [distro, setDistro] = useState([]);
  const [agents, setAgents] = useState([]);
  const [weekRows, setWeekRows] = useState([]);
  const [hours, setHours] = useState([]);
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
      listCcSpecialistHours({ token, month: from }),
      listCcCalls({ token, from, to }),
    ])
      .then(([d, a, w, h, c]) => {
        if (!alive) return;
        setDistro(d || []); setAgents(a || []); setWeekRows(w || []); setHours(h || []); setCalls(c || []);
      })
      .catch((e) => alive && setErr(e?.message || String(e)))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [token, month, weeks]);

  const specs = useMemo(() => {
    const tlInfo = new Map(distro.map((d) => [d.tl_email.toLowerCase(), d]));
    const weeksOf = new Map(weekRows.map((w) => [lp(w.agent_email), w]));
    const hoursOf = new Map(hours.map((h) => [lp(h.specialist_email), h]));
    const out = new Map();
    for (const d of distro) {
      const k = lp(d.specialist_email);
      if (!out.has(k)) out.set(k, { key: k, email: d.specialist_email, country: d.country, agents: 0, base: 0, offWeeks: 0, calls: [] });
    }
    for (const a of agents) {
      const d = tlInfo.get(a.tl_email.toLowerCase());
      if (!d) continue;
      const s = out.get(lp(d.specialist_email));
      const w = weeksOf.get(lp(a.agent_email));
      const t = targetFor(weekStates(weeks, w?.worked_days, w?.horizon));
      s.agents += 1;
      s.base += t;
      s.offWeeks += 4 - t;
    }
    for (const c of calls) {
      const s = out.get(lp(c.evaluator_email));
      if (s) s.calls.push(c);
    }
    for (const s of out.values()) {
      s.hours = hoursOf.get(s.key) || null;
      const ratio = s.hours && Number(s.hours.reference_h) > 0
        ? Math.min(1, Number(s.hours.working_h) / Number(s.hours.reference_h))
        : 1;
      s.ratioPct = Math.round(ratio * 100);
      s.target = Math.round(s.base * ratio);
      s.done = s.calls.length;
      s.pct = pctOf(s.done, s.target);
      s.calls.sort((a, b) => (a.completed_on < b.completed_on ? 1 : -1));
    }
    return [...out.values()];
  }, [distro, agents, weekRows, hours, calls, weeks]);

  const visible = useMemo(() => {
    if (!isLead) return specs.filter((s) => s.key === me);
    return specs
      .filter((s) => country === "ALL" || s.country === country)
      .sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0) || a.key.localeCompare(b.key));
  }, [specs, isLead, me, country]);

  const totals = useMemo(() => {
    const t = visible.reduce((n, s) => n + s.target, 0);
    const d = visible.reduce((n, s) => n + s.done, 0);
    const wh = visible.reduce((n, s) => n + Number(s.hours?.working_h || 0), 0);
    const rh = visible.reduce((n, s) => n + Number(s.hours?.reference_h || 0), 0);
    return {
      target: t, done: d, pct: pctOf(d, t), workPct: pctOf(wh, rh),
      horizon: hours[0]?.horizon,
      synced: hours.reduce((mx, r) => (r.synced_at > mx ? r.synced_at : mx), ""),
    };
  }, [visible, hours]);

  if (loading) return <SkeletonPage />;
  const toggle = (k) => setOpen((p) => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });

  return (
    <div className="page">
      <div className="card" style={{ padding: 12, marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Icon d={icons.phone} size={16} />
        <span style={{ fontSize: 12, color: "var(--tx3)" }}>
          4 phone evaluations per Front Line agent per month, pro-rated by the specialist's working hours.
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
          title={isLead ? "No CC Specialists in this view" : "You're not listed as a CC Specialist"}
          description={isLead ? "The distribution sheet has no specialist for this filter." : "This page shows a CC Specialist's call target. Ask your lead if that looks wrong."}
        />
      )}

      {!!visible.length && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10, marginBottom: 12 }}>
            {[
              { label: "Target", value: totals.target, hint: "pro-rated by working hours" },
              { label: "Done", value: totals.done, hint: "every phone call evaluated" },
              { label: "Achieved", value: totals.pct == null ? "—" : `${totals.pct}%`, tone: pctColor(totals.pct), hint: `${Math.max(0, totals.target - totals.done)} calls left` },
              { label: "Working time", value: totals.workPct == null ? "—" : `${totals.workPct}%`, hint: "of full time so far" },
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
                  <span style={{ fontSize: 11, color: "var(--tx3)" }}>Click a specialist for their hours and calls</span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead><tr><th>Specialist</th><th>Country</th><th>Agents</th><th>Working time</th><th>Target</th><th>Done</th><th>%</th></tr></thead>
                    <tbody>
                      {visible.map((s) => (
                        <Group
                          key={s.key}
                          open={open.has(s.key)}
                          onToggle={() => toggle(s.key)}
                          label={nameFromEmail(s.email)}
                          colSpan={7}
                          cells={[
                            { value: s.country },
                            { value: s.agents },
                            { value: s.hours ? `${s.ratioPct}%` : "—", color: s.ratioPct < 100 ? "var(--tx2)" : undefined },
                            { value: s.target },
                            { value: s.done, strong: true },
                            { value: s.pct == null ? "—" : `${s.pct}%`, strong: true, color: pctColor(s.pct) },
                          ]}
                        >
                          <SpecialistDetail spec={s} />
                        </Group>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div style={{ padding: 14 }}>
                <SpecialistDetail spec={visible[0]} />
              </div>
            )}
            <div style={{ padding: "8px 14px", fontSize: 11, color: "var(--tx3)", borderTop: "1px solid var(--bd)" }}>
              <strong>Working time</strong> is planned Floor support time minus a 1-hour daily break; training, meetings, coaching,
              chat shifts, leave and technical issues don't count. It's compared with a full-time month so far (5 days a week × 8h).
              An agent week counts as off when the agent never logged in that week.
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
