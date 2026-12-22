"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { api, useApi, Icon, Avatar, Loading, ErrorBox, duration, cap, localMidnight, qs, type Any } from "@/components/kit";
import { useUI, useTitle } from "@/components/shell";
import { isOverdue } from "@/lib/tickets";

const KPIS = [["Unresolved", "unresolved"], ["Overdue", "overdue"], ["Due today", "duetoday"], ["Open", "open"], ["On hold", "pending"], ["Unassigned", "unassigned"]] as const;

export default function Dashboard() {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const { lookups: l, version, modal, closeAll, act, reloadLookups } = useUI();
  const workload = path.endsWith("/workload");
  const channel = sp.get("channel") ?? "";
  const dayStart = useMemo(() => localMidnight(), []);
  // Simple desk: boxes per ticket type, filtered by the organization's own dropdown fields instead of the source.
  const simple = !!l?.org.settings.simple_desk;
  const dropdowns = simple ? l!.fields.filter((f) => f.kind === "dropdown") : [];
  // Organizations with a people list (Settings) can pick one person's mail: sent by, to or copied to them.
  const hods = l?.org.settings.hods ?? [];
  const hod = sp.get("hod") ?? "";
  const picked: Record<string, string> = { ...(simple ? Object.fromEntries(dropdowns.map((f) => [`cf_${f.id}`, sp.get(`cf_${f.id}`) ?? ""])) : { channel }), ...(hods.length ? { hod } : {}) };
  // Boxes per ticket type: simple desk, or any organization that picked its dashboard types.
  const byType = simple || !!l?.org.settings.dashboard_types?.length;
  const d = useApi<Any>(!l ? null : `/api/dashboard${qs({ day_start: dayStart.toISOString(), ...picked, v: version })}`);
  useTitle(<span className="t">{workload ? "Agent workload" : "Dashboard"}</span>, [workload]);

  const ticketLink = (p: Record<string, string>) => `/tickets${qs({ ...p, ...picked })}`;
  const shown = (l?.types ?? []).filter((t) => l!.org.settings.dashboard_types?.includes(t.id));
  const chooseTypes = () => modal(<>
    <h2>Types on the dashboard</h2>
    <p className="small muted">Everyone in {l!.org.name} sees these. Types you leave out are counted under &quot;Everything else&quot;.</p>
    <form className="stack" onSubmit={async (e) => {
      e.preventDefault();
      const dashboard_types = new FormData(e.currentTarget).getAll("type");
      if (await act(() => api("PATCH", "/api/organizations/settings", { dashboard_types }), "Dashboard saved")) { reloadLookups(); closeAll(); }
    }}>
      {l!.types.map((t) => <label key={t.id} className="row" style={{ gap: 8 }}><input type="checkbox" name="type" value={t.id} defaultChecked={shown.some((x) => x.id === t.id)} />{t.name}</label>)}
      <div className="actions"><button type="button" className="btn" onClick={closeAll}>Cancel</button><button className="btn primary">Save</button></div>
    </form>
  </>);
  const typeBoxes = () => {
    const n = (id: string | null) => d.data.workload.filter((t: Any) => (t.type_id ?? null) === id).length;
    const rest = [...l!.types.filter((t) => !shown.includes(t)).map((t) => t.id), "none"];
    const box = (key: string, label: string, count: number, type?: string) => (
      <Link key={key} className={`card kpi ${count ? "" : "zero"}`} href={ticketLink(type ? { type } : {})}><div>{label}</div><div className="n">{count}</div></Link>
    );
    return <>
      {shown.map((t) => box(t.id, t.name, n(t.id), t.id))}
      {box("rest", "Everything else", rest.reduce((a, id) => a + n(id === "none" ? null : id), 0), rest.join(","))}
    </>;
  };
  const nav = (
    <div className="card dnav">
      <div className="small muted" style={{ fontWeight: 600, padding: "4px 12px 8px" }}>Dashboards</div>
      <Link href={`/dashboard${qs(picked)}`} className={workload ? "" : "on"}>Overview {workload ? null : <Icon name="check" />}</Link>
      <Link href={`/dashboard/workload${qs(picked)}`} className={workload ? "on" : ""}>Agent workload {workload ? <Icon name="check" /> : null}</Link>
    </div>
  );
  const filter = (
    <div className="card row wrap" style={{ padding: "10px 16px", marginBottom: 12 }}>
      <Icon name="filter" />
      {hods.length ? <div className="row wrap" role="group" aria-label="Whose mail" style={{ gap: 6 }}>
        {[{ name: "" }, ...hods].map((h) => (
          <button key={h.name || "all"} className={`btn sm ${hod === h.name ? "primary" : ""}`} aria-pressed={hod === h.name}
            onClick={() => router.replace(`${path}${qs({ ...picked, hod: h.name })}`)}>{h.name || "Everyone"}</button>
        ))}
      </div> : null}
      {simple ? dropdowns.map((f) => (
        <label key={f.id} className="row small muted">{f.label}
          <select style={{ width: "auto" }} value={picked[`cf_${f.id}`]} onChange={(e) => router.replace(`${path}${qs({ ...picked, [`cf_${f.id}`]: e.target.value })}`)}>
            <option value="">All</option>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
      )) : <label className="row small muted">Source
        <select style={{ width: "auto" }} value={channel} onChange={(e) => router.replace(`${path}${qs({ ...picked, channel: e.target.value })}`)}>
          <option value="">All sources</option>
          {l?.channels.map((c) => <option key={c} value={c}>{cap(c)}</option>)}
        </select>
      </label>}
      {byType && !workload && l!.me.role === "admin" ? <button className="btn sm" style={{ marginLeft: "auto" }} onClick={chooseTypes}><Icon name="settings" />Choose types</button> : null}
    </div>
  );

  let body: React.ReactNode;
  if (d.error) body = <ErrorBox error={d.error} retry={d.reload} />;
  else if (!d.data || !l) body = <Loading />;
  else if (workload) {
    const now = Date.now();
    const rows = [...l.agents.filter((a) => a.is_active), { id: null as string | null, full_name: "Unassigned", email: "" }].map((a) => {
      const mine = d.data.workload.filter((t: Any) => (t.assignee_id ?? null) === a.id);
      return (
        <tr key={a.id ?? "none"}>
          <td className="name"><span className="row"><Avatar name={a.full_name || a.email} small />{a.full_name || a.email}</span></td>
          <td>{mine.filter((t: Any) => t.status === "open" || t.status === "new").length}</td>
          <td>{mine.filter((t: Any) => t.status === "pending").length}</td>
          <td>{mine.filter((t: Any) => isOverdue(t, now)).length}</td>
          <td>{d.data.resolvedToday.filter((t: Any) => (t.assignee_id ?? null) === a.id).length}</td>
          <td><Link href={ticketLink({ view: "unresolved", agent: a.id ?? "none" })}>View tickets</Link></td>
        </tr>
      );
    });
    body = <div className="card tablewrap"><table><thead><tr><th>Agent</th><th>Open</th><th>On hold</th><th>Overdue</th><th>Resolved today</th><th /></tr></thead><tbody>{rows}</tbody></table></div>;
  } else {
    const { kpis, created, resolvedToday, respondedToday } = d.data;
    const t0 = dayStart.getTime(), hourNow = new Date().getHours();
    const today = Array(24).fill(0), yest = Array(24).fill(0);
    for (const t of created) {
      const at = new Date(t.created_at);
      if (at.getTime() >= t0) today[at.getHours()]++; else yest[at.getHours()]++;
    }
    const recvToday = today.reduce((a, b) => a + b, 0);
    const recvYest = yest.slice(0, hourNow + 1).reduce((a, b) => a + b, 0);
    const delta = recvYest ? Math.round(((recvToday - recvYest) / recvYest) * 100) : null;
    const withSla = resolvedToday.filter((t: Any) => t.resolution_due_at);
    const withinSla = withSla.length ? `${Math.round((withSla.filter((t: Any) => t.resolved_at <= t.resolution_due_at).length / withSla.length) * 100)}%` : "—";
    const avgFr = respondedToday.length
      ? duration(respondedToday.reduce((a: number, t: Any) => a + (Date.parse(t.first_responded_at) - Date.parse(t.created_at)), 0) / respondedToday.length)
      : "—";
    body = (
      <>
        <div className="kpis">
          {byType ? typeBoxes() : KPIS.map(([label, view]) => (
            <Link key={view} className={`card kpi ${kpis[view] ? "" : "zero"}`} href={ticketLink({ view, ...(view === "duetoday" ? { day_end: new Date(t0 + 86_400_000).toISOString() } : {}) })}>
              <div>{label}</div><div className="n">{kpis[view]}</div>
            </Link>
          ))}
        </div>
        <div className="card pad" style={{ marginTop: 12 }}>
          <h3>Tickets received today</h3>
          <p className="small muted" style={{ margin: "2px 0 8px" }}>By hour created, compared with yesterday</p>
          <div className="trend">
            <LineChart series={[{ label: "Yesterday", data: yest, color: "#9fc9b3", dash: "4 3" }, { label: "Today", data: today.slice(0, hourNow + 1), color: "var(--accent)" }]} />
            <div className="grid2">
              <div className="stat"><div className="small muted">Received</div><div className="n">{recvToday}</div>
                {delta === null ? null : <div className="small" style={{ color: delta >= 0 ? "var(--warning)" : "var(--success)" }}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta)}% vs. yesterday so far</div>}</div>
              <div className="stat"><div className="small muted">Resolved</div><div className="n">{resolvedToday.length}</div></div>
              <div className="stat"><div className="small muted">Avg. first response</div><div className="n" style={{ fontSize: 20 }}>{avgFr}</div></div>
              <div className="stat"><div className="small muted">Resolved within SLA</div><div className="n">{withinSla}</div></div>
            </div>
          </div>
        </div>
      </>
    );
  }
  return <div className="dash">{nav}<div>{filter}{body}</div></div>;
}

function LineChart({ series }: { series: { label: string; data: number[]; color: string; dash?: string }[] }) {
  const W = 640, H = 260, L = 32, R = 12, T = 16, B = 34;
  const yMax = Math.ceil(Math.max(4, ...series.flatMap((s) => s.data)) / 2) * 2;
  const X = (h: number) => L + (h * (W - L - R)) / 23, Y = (v: number) => T + (H - T - B) * (1 - v / yMax);
  return (
    <div>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Tickets created per hour, today versus yesterday">
        {[0, 1, 2, 3, 4].map((i) => { const v = (yMax / 4) * i; return <g key={i}><line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="#e8ecef" /><text x={L - 8} y={Y(v) + 4} textAnchor="end">{v}</text></g>; })}
        {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => <text key={h} x={X(h)} y={H - 14} textAnchor="middle">{String(h).padStart(2, "0")}:00</text>)}
        {series.map((s) => (
          <g key={s.label}>
            <polyline fill="none" stroke={s.color} strokeWidth={2.2} strokeDasharray={s.dash} points={s.data.map((v, h) => `${X(h)},${Y(v)}`).join(" ")} />
            {s.data.map((v, h) => (
              <g key={h}>
                <circle cx={X(h)} cy={Y(v)} r={3} fill={s.color}><title>{`${s.label} ${h}:00 — ${v}`}</title></circle>
                {v ? <text className="lbl" x={X(h)} y={Y(v) - 7} textAnchor="middle">{v}</text> : null}
              </g>
            ))}
          </g>
        ))}
      </svg>
      <div className="row" style={{ gap: 16, justifyContent: "center" }}>
        {series.map((s) => <span key={s.label} className="row small"><span className="pdot" style={{ background: s.color }} />{s.label}</span>)}
      </div>
    </div>
  );
}
