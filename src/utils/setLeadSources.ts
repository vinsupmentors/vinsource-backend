/**
 * One-off: give every lead that has NO source the source "Meta", except KAVIN (phone 7397260717) who is "Referral".
 *
 *   PREVIEW (read-only):  npx ts-node src/utils/setLeadSources.ts
 *   APPLY:                npx ts-node src/utils/setLeadSources.ts --execute
 *
 * Leads that already have a source are never touched. Removed leads are included (they keep their data).
 */
import prisma from '../config/database';
import { ensureSource } from './leadConfig';
import { leadPhoneKey } from './leadPhone';

const execute = process.argv.includes('--execute');
const REFERRAL_PHONE_KEY = leadPhoneKey('7397260717');

async function main() {
  const blank = await prisma.lead.findMany({
    where: { OR: [{ source: null }, { source: '' }] },
    select: { id: true, name: true, phone: true, phoneKey: true, deletedAt: true },
  });
  const isKavin = (l: { phone: string; phoneKey: string | null }) => (l.phoneKey || leadPhoneKey(l.phone)) === REFERRAL_PHONE_KEY;
  const referral = blank.filter(isKavin);
  const meta = blank.filter((l) => !isKavin(l));
  console.log(`Leads with no source: ${blank.length}  (of which removed: ${blank.filter((l) => l.deletedAt).length})`);
  console.log(`  -> Meta:     ${meta.length}`);
  console.log(`  -> Referral: ${referral.length}${referral.length ? '  (' + referral.map((l) => l.name).join(', ') + ')' : ''}`);
  if (!execute) { console.log('\nNothing changed. Add --execute to apply.'); return; }

  await ensureSource('Meta'); await ensureSource('Referral');
  for (let i = 0; i < meta.length; i += 1000) {
    // eslint-disable-next-line no-await-in-loop
    await prisma.lead.updateMany({ where: { id: { in: meta.slice(i, i + 1000).map((l) => l.id) } }, data: { source: 'Meta' } });
  }
  if (referral.length) await prisma.lead.updateMany({ where: { id: { in: referral.map((l) => l.id) } }, data: { source: 'Referral' } });
  console.log(`DONE: ${meta.length} set to Meta, ${referral.length} set to Referral.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
