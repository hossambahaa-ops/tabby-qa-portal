import { sb } from "../lib/supabase.js";

// ── CC Specialist call monitoring ───────────────────────────────────────
// Each CC Specialist owes 4 phone evaluations per Front Line agent on their
// TLs per month. The target is then pro-rated by the specialist's own
// WORKING HOURS:
//
//   base   = Σ over their agents of (4 − weeks the agent never logged in),
//            each agent capped at 4
//   ratio  = least(1, working_h / reference_h)          (cc_specialist_hours)
//   target = round(base × ratio)
//   done   = EVERY phone call the specialist evaluated this month, on any
//            agent — there is no per-agent coverage, because the
//            distribution changes daily and can't be tracked.
//
// working_h is planned "Floor support" time minus a 1-hour daily break;
// training, meetings, coaching, chat shifts, leave and technical issues are
// not working time. reference_h is a full-time month so far (5 days a week
// × 8h). Both come from the Calabrio plan, month-to-date.
//
// All tables are refreshed by a routine (supabase/queries/cc_calls_refresh.md).
// Identity is matched on the email LOCAL PART: people are split across
// @tabby.ai / @tabby.sa between the sheets and the CRM.

export const lp = (e) => String(e || "").split("@")[0].trim().toLowerCase();

// PostgREST caps a response at 1000 rows; a full month of calls passes that.
async function pageAll(table, { select, filters, token }) {
  const out = [];
  for (let off = 0; off < 20000; off += 1000) {
    const rows = await sb.query(table, { select, filters: `${filters ? filters + "&" : ""}limit=1000&offset=${off}`, token });
    out.push(...(rows || []));
    if (!rows || rows.length < 1000) break;
  }
  return out;
}

// `excluded` TLs were taken off a specialist's list in Pulse while the sheet
// still shows them; their agents drop out of every target.
export const listCcDistribution = ({ token }) =>
  sb.query("cc_distribution", { select: "tl_email,tl_name,specialist_email,specialist_role,country,synced_at", filters: "excluded=eq.false", token });

export const listCcAgents = ({ token }) =>
  pageAll("cc_agents", { select: "agent_email,tl_email,country,source", filters: "order=agent_email.asc", token });

export const listCcAgentWeeks = ({ token, month }) =>
  pageAll("cc_agent_weeks", { select: "agent_email,worked_days,horizon,synced_at", filters: `month=eq.${month}&order=agent_email.asc`, token });

// RLS returns only the viewer's own row unless they are a QA Lead or above.
export const listCcSpecialistHours = ({ token, month }) =>
  sb.query("cc_specialist_hours", { select: "specialist_email,working_h,reference_h,scheduled_days,activity_h,horizon,synced_at", filters: `month=eq.${month}`, token });

// RLS returns only the viewer's own calls unless they are a QA Lead or above.
export const listCcCalls = ({ token, from, to }) =>
  pageAll("cc_calls", {
    select: "ticket_id,agent_email,evaluator_email,completed_on,monitoring_source,score,synced_at",
    filters: `completed_on=gte.${from}&completed_on=lte.${to}&order=completed_on.asc`,
    token,
  });

// ── Target maths ────────────────────────────────────────────────────────
// Weeks are Monday-start and every week that touches the month is listed,
// so a month can have 5 (or 6). The target is capped at 4.
export function monthWeeks(month) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const dow = (first.getUTCDay() + 6) % 7; // 0 = Monday
  const start = new Date(first); start.setUTCDate(first.getUTCDate() - dow);
  const weeks = [];
  for (let d = new Date(start); d <= last; d.setUTCDate(d.getUTCDate() + 7)) {
    const ws = new Date(d);
    const we = new Date(d); we.setUTCDate(we.getUTCDate() + 6);
    const inFrom = ws < first ? first : ws;
    const inTo = we > last ? last : we;
    weeks.push({ start: iso(ws), from: iso(inFrom), to: iso(inTo) });
  }
  return weeks;
}
const iso = (d) => d.toISOString().slice(0, 10);

// Week state for one agent: "worked" (logged in at least once), "off" (fully
// elapsed with no login — lowers the target), or "open" (not finished yet,
// or no WFM data — still expected).
export function weekStates(weeks, workedDays, horizon) {
  return weeks.map((w, i) => {
    const n = workedDays?.[i];
    if (n > 0) return "worked";
    if (n === 0 && horizon && w.to <= horizon) return "off";
    return "open";
  });
}

export const targetFor = (states) => Math.min(4, states.filter((s) => s !== "off").length);
