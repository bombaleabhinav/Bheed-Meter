"use client";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ForecastPoint, TrainSnapshot } from "@/lib/schemas";
import { stationName } from "@/lib/mock/config";
import { COACH_COLORS } from "./shared";

function shortName(id: string) {
  const n = stationName(id);
  return n.length > 14 ? `${n.split(/[ (]/)[0]}` : n;
}

/** Predicted load % per coach at the next stations (first point = now). */
export function ForecastChart({ forecast, snapshot }: { forecast: ForecastPoint[]; snapshot?: TrainSnapshot }) {
  const coachCount = Math.max(snapshot?.coaches.length ?? 0, ...forecast.map((f) => f.coach_load_pct.length), 0);
  const rows: Array<Record<string, string | number>> = [];
  if (snapshot) {
    const r: Record<string, string | number> = { station: "Now", eta: "" };
    snapshot.coaches.forEach((c) => (r[`c${c.coach_no}`] = c.load_pct));
    rows.push(r);
  }
  for (const f of forecast) {
    const r: Record<string, string | number> = { station: shortName(f.station_id), eta: f.eta.slice(11, 16) };
    f.coach_load_pct.forEach((v, i) => (r[`c${i + 1}`] = v));
    rows.push(r);
  }

  if (rows.length === 0) return <p className="py-3 text-sm text-muted-foreground">No forecast yet.</p>;

  return (
    <div className="h-48 w-full" role="img" aria-label={`Forecast load per coach: ${rows.map((r) => `${r.station} ${Array.from({ length: coachCount }, (_, i) => r[`c${i + 1}`]).join("/")}%`).join("; ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 6, right: 24, bottom: 0, left: -18 }}>
          <CartesianGrid stroke="#ececee" strokeDasharray="3 3" />
          <XAxis dataKey="station" tick={{ fill: "#71717a", fontSize: 11 }} tickLine={false} axisLine={{ stroke: "#e4e4e7" }} interval={0} />
          <YAxis domain={[0, 100]} ticks={[0, 40, 70, 90, 100]} tick={{ fill: "#71717a", fontSize: 11 }} tickLine={false} axisLine={false} unit="%" />
          <ReferenceLine y={90} stroke="#ef4444" strokeDasharray="4 4" label={{ value: "crush", fill: "#ef4444", fontSize: 10, position: "insideTopRight" }} />
          <Tooltip
            contentStyle={{ background: "#ffffff", border: "1px solid #e4e4e7", borderRadius: 12, fontSize: 12, boxShadow: "0 8px 24px -8px rgba(0,0,0,.15)" }}
            labelStyle={{ color: "#18181b", fontWeight: 600 }}
            labelFormatter={(label, payload) => {
              const eta = payload?.[0]?.payload?.eta;
              return eta ? `${label} · ETA ${eta}` : String(label);
            }}
            formatter={(v: number, name: string) => [`${v}%`, name]}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} iconType="plainline" />
          {Array.from({ length: coachCount }, (_, i) => (
            <Line
              key={i}
              type="monotone"
              dataKey={`c${i + 1}`}
              name={`Coach ${i + 1}`}
              stroke={COACH_COLORS[i % COACH_COLORS.length]}
              strokeWidth={2}
              strokeDasharray={i === 2 ? "5 4" : undefined}
              dot={{ r: 3 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
