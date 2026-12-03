/**
 * Bring back leads that were removed from the screen by mistake (Remove / bulk Delete only hide a lead —
 * nothing is erased, so every lead keeps its history, calls, notes and owner).
 *
 *   1. SEE what was deleted (read-only):
 *        npx ts-node src/utils/restoreDeletedLeads.ts --since="2026-12-03 09:00"
 *      Optional: --until="2026-12-03 12:00"   --by=<employeeId of whoever deleted>
 *
 *   2. PREVIEW the restore (still read-only):
 *        npx ts-node src/utils/restoreDeletedLeads.ts --since="..." --restore=others
 *
 *   3. RESTORE for real:
 *        npx ts-node src/utils/restoreDeletedLeads.ts --since="..." --restore=others --execute
 *
 * --restore=others : restore everything deleted in the window EXCEPT leads that are "Not interested"
 *                    (use this when the admin meant to delete only the Not-interested ones).
 * --restore=all    : restore every lead deleted in the window (then delete the right ones again from the Leads tab).
 *
 * Times are India time (IST). Only leads deleted within the window are touched.
 */
import prisma from '../config/database';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const execute = process.argv.includes('--execute');
const mode = arg('restore'); // 'others' | 'all' | undefined
const by = arg('by');

// "YYYY-MM-DD HH:mm" typed in IST → Date
function ist(v?: string): Date | undefined {
  if (!v) return undefined;
  const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?$/);
  if (!m) { console.error(`Bad date "${v}" — use "YYYY-MM-DD HH:mm"`); process.exit(1); }
  return new Date(`${m[1]}T${m[2] || '00:00'}:00+05:30`);
}
const fmt = (d: Date | null) => (d ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');

const isNotInterested = (l: { activityStatus: string | null; statusKey: string | null; stageKey: string | null; lostReason: string | null; lostReasonKey: string | null }) =>
  l.activityStatus === 'NOT_INTERESTED' || l.statusKey === 'CUSTOM_NOT_INTERESTED' || l.stageKey === 'CUSTOM_NOT_INTERESTED'
  || l.lostReason === 'NOT_INTERESTED' || l.lostReasonKey === 'NOT_INTERESTED';

async function main() {
  const since = ist(arg('since'));
  const until = ist(arg('until'));
  if (!since) { console.error('Give --since="YYYY-MM-DD HH:mm" (IST), roughly when the delete happened.'); process.exit(1); }

  const leads = await prisma.lead.findMany({
    where: {
      deletedAt: { gte: since, ...(until ? { lte: until } : {}) },
      ...(by ? { deletedById: by } : {}),
    },
    select: { id: true, name: true, phone: true, status: true, activityStatus: true, statusKey: true, stageKey: true, lostReason: true, lostReasonKey: true, deletedAt: true, deletedById: true, assignedToId: true },
    orderBy: { deletedAt: 'asc' },
  });
  if (!leads.length) { console.log('No leads were deleted in that window.'); return; }

  // Who deleted, and when
  const deleters = new Map<string, number>();
  leads.forEach((l) => deleters.set(l.deletedById || '(unknown)', (deleters.get(l.deletedById || '(unknown)') || 0) + 1));
  const emps = await prisma.employee.findMany({ where: { id: { in: Array.from(deleters.keys()).filter((k) => k !== '(unknown)') } }, select: { id: true, firstName: true, lastName: true } });
  console.log(`Deleted in window: ${leads.length} leads   (${fmt(leads[0].deletedAt)} → ${fmt(leads[leads.length - 1].deletedAt)})`);
  deleters.forEach((n, id) => { const e = emps.find((x) => x.id === id); console.log(`  by ${e ? `${e.firstName} ${e.lastName}` : id}  [${id}]: ${n}`); });

  const notInt = leads.filter(isNotInterested);
  const others = leads.filter((l) => !isNotInterested(l));
  console.log(`\n  Not interested (the ones he meant to delete): ${notInt.length}`);
  console.log(`  Everything else (deleted by mistake):         ${others.length}`);

  const byStage: Record<string, number> = {};
  others.forEach((l) => { const k = l.stageKey || l.status; byStage[k] = (byStage[k] || 0) + 1; });
  console.log('\n  Mistakenly deleted, by stage:');
  Object.entries(byStage).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`    ${k.padEnd(22)} ${n}`));

  if (!mode) { console.log('\nREAD-ONLY. Add --restore=others (or all) to preview a restore.'); return; }
  if (mode !== 'others' && mode !== 'all') { console.error('--restore must be "others" or "all"'); process.exit(1); }

  const todo = mode === 'all' ? leads : others;
  console.log(`\n${execute ? 'RESTORING' : 'WOULD RESTORE'} ${todo.length} lead(s) (${mode === 'all' ? 'all in window' : 'everything except Not interested'}).`);
  if (!execute) { console.log('Nothing changed. Add --execute to apply.'); return; }

  const ids = todo.map((l) => l.id);
  let restored = 0;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    // eslint-disable-next-line no-await-in-loop
    const r = await prisma.lead.updateMany({ where: { id: { in: chunk } }, data: { deletedAt: null, deletedById: null } });
    restored += r.count;
    // eslint-disable-next-line no-await-in-loop
    await prisma.leadHistory.createMany({ data: chunk.map((leadId) => ({ leadId, actorId: null, type: 'RESTORED', summary: 'Lead restored after a mistaken bulk delete' })) });
  }
  console.log(`DONE: ${restored} leads restored. Hard-refresh the Leads tab to see them.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
