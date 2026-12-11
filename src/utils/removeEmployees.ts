/**
 * Permanently remove wrongly-created employee records (and their login) so they can be added again.
 *
 *   cd /opt/hrms/backend
 *   npx ts-node src/utils/removeEmployees.ts --codes=V7079,V7081              # DRY RUN: shows what each one is linked to
 *   npx ts-node src/utils/removeEmployees.ts --codes=V7079,V7081 --execute    # actually deletes
 *
 * Every table that points at the employee is counted first. Rows that cascade (onDelete: Cascade) go with the employee;
 * if any OTHER table still holds rows for them the employee is skipped and listed, so nothing is half-deleted.
 */
import { Prisma } from '@prisma/client';
import prisma from '../config/database';

const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const codes = (arg('codes') || '').split(',').map((s) => s.trim()).filter(Boolean);
const execute = process.argv.includes('--execute');
const purge = process.argv.includes('--purge-linked'); // also delete the rows that block (salary structure, documents, ...)

async function main() {
  if (!codes.length) { console.error('Give --codes=V7079,V7081'); process.exit(1); }
  const emps = await prisma.employee.findMany({ where: { employeeCode: { in: codes } }, select: { id: true, userId: true, employeeCode: true, firstName: true, lastName: true, email: true, status: true, createdAt: true } });
  const missing = codes.filter((c) => !emps.some((e) => e.employeeCode === c));
  if (missing.length) console.log(`Not found: ${missing.join(', ')}`);

  // Every (model, fk field, onDelete) that references Employee.
  const refs: { model: string; field: string; onDelete?: string; required: boolean }[] = [];
  for (const m of Prisma.dmmf.datamodel.models) {
    for (const f of m.fields) {
      if (f.kind === 'object' && f.type === 'Employee' && f.relationFromFields?.length) {
        const fk = m.fields.find((x) => x.name === f.relationFromFields![0]);
        refs.push({ model: m.name, field: f.relationFromFields[0], onDelete: (f as unknown as { relationOnDelete?: string }).relationOnDelete, required: !!fk?.isRequired });
      }
    }
  }

  const userRefs: { model: string; field: string }[] = [];
  for (const m of Prisma.dmmf.datamodel.models) {
    if (m.name === 'Employee' || m.name === 'Student') continue; // never auto-purge student records
    for (const f of m.fields) if (f.kind === 'object' && f.type === 'User' && f.relationFromFields?.length) userRefs.push({ model: m.name, field: f.relationFromFields[0] });
  }
  const del = (c: unknown, model: string) => (c as Record<string, { deleteMany: (a: unknown) => Promise<unknown>; count: (a: unknown) => Promise<number> }>)[model[0].toLowerCase() + model.slice(1)];

  for (const e of emps) {
    console.log(`\n=== ${e.employeeCode}  ${e.firstName} ${e.lastName}  ${e.email}  ${e.status}  created ${e.createdAt.toISOString().slice(0, 16)}`);
    const cascade: string[] = []; const blockers: string[] = []; const setNull: string[] = [];
    const blockRefs: typeof refs = [];
    for (const r of refs) {
      const delegate = (prisma as unknown as Record<string, { count: (a: unknown) => Promise<number> }>)[r.model[0].toLowerCase() + r.model.slice(1)];
      if (!delegate) continue;
      const n = await delegate.count({ where: { [r.field]: e.id } }).catch(() => 0);
      if (!n) continue;
      const line = `${r.model}.${r.field}: ${n}`;
      if (r.onDelete === 'Cascade') cascade.push(line);
      else if (!r.required) setNull.push(line);
      else { blockers.push(line); blockRefs.push(r); }
    }
    console.log(cascade.length ? `  Will be deleted with it:\n    ${cascade.join('\n    ')}` : '  No dependent rows that cascade.');
    if (setNull.length) console.log(`  Optional links (may block depending on DB rule):\n    ${setNull.join('\n    ')}`);
    if (blockers.length) console.log(`  BLOCKING (required links, not cascading):\n    ${blockers.join('\n    ')}`);

    const studentLinked = await prisma.student.count({ where: { userId: e.userId } }).catch(() => 0);
    if (studentLinked) { console.log('  SKIPPED — this login is also linked to a Student record; not touching it.'); continue; }
    const userBlock: { model: string; field: string; n: number }[] = [];
    for (const r of userRefs) { const n = await del(prisma, r.model).count({ where: { [r.field]: e.userId } }).catch(() => 0); if (n) userBlock.push({ ...r, n }); }
    if (userBlock.length) console.log(`  Login-linked rows (sessions, notifications, logs...):\n    ${userBlock.map((x) => `${x.model}.${x.field}: ${x.n}`).join('\n    ')}`);

    if (!execute) continue;
    if ((blockers.length || userBlock.length) && !purge) { console.log('  SKIPPED — re-run with --purge-linked to also delete the blocking rows listed above.'); continue; }
    try {
      await prisma.$transaction(async (tx) => {
        if (purge) for (const r of blockRefs) { const d = (tx as unknown as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[r.model[0].toLowerCase() + r.model.slice(1)]; await d.deleteMany({ where: { [r.field]: e.id } }); }
        if (purge) for (const x of userBlock) await del(tx, x.model).deleteMany({ where: { [x.field]: e.userId } });
        await tx.employee.delete({ where: { id: e.id } });
        await tx.user.deleteMany({ where: { id: e.userId } });
      });
      console.log('  DELETED employee and login.');
    } catch (err) { console.log(`  FAILED: ${(err as Error).message.split('\n').pop()}`); }
  }
  if (!execute) console.log('\nDry run only. Add --execute to delete (and --purge-linked to also delete blocking rows).');
}
main().finally(() => prisma.$disconnect());
