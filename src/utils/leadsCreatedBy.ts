/**
 * Who created leads in the last N days (read-only).
 *
 *   npx ts-node src/utils/leadsCreatedBy.ts            # last 4 days
 *   npx ts-node src/utils/leadsCreatedBy.ts --days=7
 *
 * Counts per person, split by day (IST) and by source. Leads with no creator were created automatically
 * (Meta lead ads, website forms, inbound calls) — shown as "(automatic / no creator)". Removed leads are included
 * and counted separately so nothing is hidden.
 */
import prisma from '../config/database';

const daysArg = Number(process.argv.find((a) => a.startsWith('--days='))?.split('=')[1]) || 4;
const IST = 330 * 60000;
const dayKey = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);

async function main() {
  // N days = today (IST) plus the N-1 days before it.
  const startOfTodayIst = new Date(Math.floor((Date.now() + IST) / 86400000) * 86400000 - IST);
  const since = new Date(startOfTodayIst.getTime() - (daysArg - 1) * 86400000);

  const leads = await prisma.lead.findMany({
    where: { createdAt: { gte: since } },
    select: { id: true, createdAt: true, createdById: true, source: true, deletedAt: true, assignedToId: true },
  });
  const ids = Array.from(new Set(leads.map((l) => l.createdById).filter(Boolean) as string[]));
  const emps = await prisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, employeeCode: true } });
  const nameOf = (id: string | null) => {
    if (!id) return '(automatic / no creator)';
    const e = emps.find((x) => x.id === id);
    return e ? `${e.firstName} ${e.lastName} (${e.employeeCode || ''})` : id;
  };

  const days: string[] = [];
  for (let i = 0; i < daysArg; i++) days.push(dayKey(new Date(since.getTime() + i * 86400000 + 12 * 3600000)));

  type Row = { total: number; removed: number; perDay: Record<string, number>; sources: Record<string, number> };
  const by = new Map<string, Row>();
  for (const l of leads) {
    const k = l.createdById || '';
    const r = by.get(k) || { total: 0, removed: 0, perDay: {}, sources: {} };
    r.total++;
    if (l.deletedAt) r.removed++;
    const d = dayKey(l.createdAt);
    r.perDay[d] = (r.perDay[d] || 0) + 1;
    const s = l.source || 'Unknown';
    r.sources[s] = (r.sources[s] || 0) + 1;
    by.set(k, r);
  }

  console.log(`Leads created in the last ${daysArg} day(s) (since ${dayKey(since)}): ${leads.length}\n`);
  console.log(['Created by'.padEnd(38), 'Total'.padStart(6), ...days.map((d) => d.slice(5).padStart(6)), 'Removed'.padStart(8)].join(' '));
  Array.from(by.entries()).sort((a, b) => b[1].total - a[1].total).forEach(([id, r]) => {
    console.log([nameOf(id || null).padEnd(38), String(r.total).padStart(6), ...days.map((d) => String(r.perDay[d] || 0).padStart(6)), String(r.removed).padStart(8)].join(' '));
  });
  console.log('\nSources per person:');
  Array.from(by.entries()).sort((a, b) => b[1].total - a[1].total).forEach(([id, r]) => {
    console.log(`  ${nameOf(id || null)}: ${Object.entries(r.sources).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ')}`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
