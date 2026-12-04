/**
 * Read-only check of who holds which leads, to spot a wrong assignment (e.g. two employees with almost the same name).
 *
 *   npx ts-node src/utils/inspectEmployeeLeads.ts --name=santhos        # every employee whose name contains "santhos"
 *   npx ts-node src/utils/inspectEmployeeLeads.ts --code=V7080
 *   npx ts-node src/utils/inspectEmployeeLeads.ts --name=santhos --days=14
 *
 * For each match: employee code/id/status, how many live leads they hold (by source), and the recent
 * assignments TO them from the lead history — who assigned, when, and how many leads in each go.
 */
import prisma from '../config/database';

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const name = arg('name'); const code = arg('code'); const days = Number(arg('days')) || 7;
const IST = 330 * 60000;
const fmt = (d: Date) => new Date(d.getTime() + IST).toISOString().replace('T', ' ').slice(0, 16);

async function main() {
  if (!name && !code) { console.error('Give --name=<part of name> or --code=<employee code>'); process.exit(1); }
  const emps = await prisma.employee.findMany({
    where: code ? { employeeCode: { equals: code } } : { OR: [{ firstName: { contains: name } }, { lastName: { contains: name } }] },
    select: { id: true, employeeCode: true, firstName: true, lastName: true, status: true, department: { select: { name: true } }, designation: { select: { name: true } } },
  });
  if (!emps.length) { console.log('No employee matched.'); return; }
  const since = new Date(Date.now() - days * 86400000);

  for (const e of emps) {
    console.log(`\n=== ${e.firstName} ${e.lastName}  code ${e.employeeCode}  id ${e.id}  status ${e.status}  ${e.department?.name || ''} / ${e.designation?.name || ''}`);
    const held = await prisma.lead.groupBy({ by: ['source'], where: { assignedToId: e.id, deletedAt: null }, _count: { _all: true } });
    const total = held.reduce((s, x) => s + x._count._all, 0);
    console.log(`  Leads held now: ${total}`);
    held.sort((a, b) => b._count._all - a._count._all).forEach((x) => console.log(`    ${(x.source || '(no source)').padEnd(24)} ${x._count._all}`));

    const hist = await prisma.leadHistory.findMany({
      where: { type: 'ASSIGNED', createdAt: { gte: since }, summary: { contains: `${e.firstName} ${e.lastName}` } },
      select: { createdAt: true, actorId: true, summary: true },
      orderBy: { createdAt: 'asc' },
    });
    // Group assignments TO this person by actor + minute.
    const groups = new Map<string, { n: number; first: Date; actor: string | null; sample: string }>();
    for (const h of hist) {
      if (!/ to /.test(h.summary) || !h.summary.includes(`${e.firstName} ${e.lastName}`)) continue;
      const k = `${h.actorId || '-'}|${h.createdAt.toISOString().slice(0, 16)}`;
      const g = groups.get(k) || { n: 0, first: h.createdAt, actor: h.actorId, sample: h.summary };
      g.n++; groups.set(k, g);
    }
    const actors = await prisma.employee.findMany({ where: { id: { in: Array.from(groups.values()).map((g) => g.actor).filter(Boolean) as string[] } }, select: { id: true, firstName: true, lastName: true } });
    console.log(`  Assignments to this person in the last ${days} days:`);
    if (!groups.size) console.log('    (none recorded)');
    groups.forEach((g) => {
      const a = actors.find((x) => x.id === g.actor);
      console.log(`    ${fmt(g.first)}  ${String(g.n).padStart(5)} leads  by ${a ? `${a.firstName} ${a.lastName}` : 'system'}  — ${g.sample.slice(0, 90)}`);
    });
  }
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
