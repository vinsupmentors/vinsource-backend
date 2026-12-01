import { Response, NextFunction } from 'express';
import prisma from '../config/database';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../types';
import { pickModules } from '../utils/curriculum';

const employeeSelect = { id: true, firstName: true, lastName: true, employeeCode: true };
const studentSelect = { id: true, firstName: true, lastName: true, studentCode: true, track: true, status: true, phone: true, email: true };
// Extended profile fields shown only on the full A-Z student report (kept separate from
// studentSelect so the lightweight list/search endpoint doesn't pull all this every keystroke).
const studentProfileSelect = {
  ...studentSelect,
  dateOfBirth: true, gender: true, address: true, city: true, state: true, pincode: true,
  joiningDate: true, fatherName: true, fatherPhone: true, motherName: true, motherPhone: true,
  photo: true, aadharNumber: true, aadharPhoto: true, emergencyContactName: true, emergencyContactPhone: true,
  movedToPlacementAt: true,
};

/** Parses `?from=YYYY-MM-DD&to=YYYY-MM-DD` into a Prisma date-range filter, defaulting to the last 30 days. */
function parseDateRange(req: AuthRequest) {
  const { from, to } = req.query;
  const toDate = to ? new Date(String(to)) : new Date();
  const fromDate = from ? new Date(String(from)) : new Date(toDate.getTime() - 29 * 86400000);
  fromDate.setHours(0, 0, 0, 0);
  toDate.setHours(23, 59, 59, 999);
  return { fromDate, toDate };
}

/** Comma-separated query value (or repeated param) → list of non-empty strings. Lets every report filter take several values. */
function idList(v: unknown): string[] {
  const parts = Array.isArray(v) ? v : String(v ?? '').split(',');
  return parts.map((x) => String(x).trim()).filter(Boolean);
}

/** Weekend = classes only on Sat/Sun (Sat+Sun, Sunday-only, or a custom Sat/Sun pick); everything else is a weekday batch. */
function weekendWhere() {
  return { OR: [{ dayPattern: { in: ['SAT_SUN', 'SUNDAY_ONLY'] as never[] } }, { dayPattern: 'CUSTOM' as never, customWeekdays: { in: [1, 64, 65] } }] };
}
function daysTypeWhere(v: unknown): Record<string, unknown> | null {
  const t = idList(v);
  if (t.length !== 1) return null; // none or both = no filter
  return t[0] === 'WEEKEND' ? weekendWhere() : { NOT: weekendWhere() };
}

/** Builds the sub-batch (schedule) filter shared by the reports: batches, sub-batches, courses, trainers, sessions, weekday/weekend — each can hold several values. */
function scheduleFilter(q: Record<string, unknown>): Record<string, unknown> {
  const w: Record<string, unknown> = {};
  const and: Record<string, unknown>[] = [];
  const sched = idList(q.scheduleId), batches = idList(q.batchId), courses = idList(q.courseId), trainers = idList(q.trainerId), timing = idList(q.timing);
  if (sched.length) w.id = { in: sched };
  if (batches.length) w.batchId = { in: batches };
  if (courses.length) w.courseId = { in: courses };
  if (trainers.length) w.trainers = { some: { trainerId: { in: trainers } } };
  if (timing.length) w.timing = { in: timing };
  const dt = daysTypeWhere(q.daysType);
  if (dt) and.push(dt);
  if (and.length) w.AND = and;
  return w;
}

export const productionReportsController = {
  // ── TRAINER REPORT ──────────────────────────────────────────────────────────
  // Per-trainer rollup: schedules assigned, students taught, KRA logs filed,
  // tests set, and feedback given — across an optional date range.
  async trainerReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { fromDate, toDate } = parseDateRange(req);
      const { trainerId } = req.query;

      const assignments = await prisma.trainerAssignment.findMany({
        where: idList(trainerId).length ? { trainerId: { in: idList(trainerId) } } : undefined,
        include: {
          trainer: { select: employeeSelect },
          schedule: {
            include: {
              course: { select: { id: true, name: true } },
              batch: { select: { id: true, code: true } },
              _count: { select: { enrollments: true } },
            },
          },
        },
      });

      const byTrainer = new Map<string, {
        trainer: typeof assignments[number]['trainer'];
        schedules: { scheduleId: string; courseName: string; batchCode: string; studentCount: number }[];
      }>();
      for (const a of assignments) {
        if (!a.trainer) continue;
        if (!byTrainer.has(a.trainerId)) byTrainer.set(a.trainerId, { trainer: a.trainer, schedules: [] });
        byTrainer.get(a.trainerId)!.schedules.push({
          scheduleId: a.scheduleId,
          courseName: a.schedule.course.name,
          batchCode: a.schedule.batch.code,
          studentCount: a.schedule._count.enrollments,
        });
      }

      const trainerIds = Array.from(byTrainer.keys());
      const [kraCounts, testCounts, feedbackCounts] = await Promise.all([
        prisma.kRAEntry.groupBy({
          by: ['trainerId'],
          where: { trainerId: { in: trainerIds }, date: { gte: fromDate, lte: toDate } },
          _count: { _all: true },
        }),
        prisma.moduleTest.findMany({
          where: { schedule: { trainers: { some: { trainerId: { in: trainerIds } } } }, testDate: { gte: fromDate, lte: toDate } },
          include: { schedule: { include: { trainers: true } } },
        }),
        prisma.moduleFeedback.groupBy({
          by: ['trainerId'],
          where: { trainerId: { in: trainerIds }, createdAt: { gte: fromDate, lte: toDate } },
          _count: { _all: true },
        }),
      ]);
      const kraByTrainer = new Map(kraCounts.map((k) => [k.trainerId, k._count._all]));
      const feedbackByTrainer = new Map(feedbackCounts.map((f) => [f.trainerId, f._count._all]));
      const testsByTrainer = new Map<string, number>();
      for (const t of testCounts) {
        for (const tr of t.schedule.trainers) {
          if (trainerIds.includes(tr.trainerId)) testsByTrainer.set(tr.trainerId, (testsByTrainer.get(tr.trainerId) || 0) + 1);
        }
      }

      const data = Array.from(byTrainer.entries()).map(([id, v]) => ({
        trainerId: id,
        trainerName: `${v.trainer!.firstName} ${v.trainer!.lastName}`,
        employeeCode: v.trainer!.employeeCode,
        scheduleCount: v.schedules.length,
        totalStudents: v.schedules.reduce((s, sch) => s + sch.studentCount, 0),
        schedules: v.schedules,
        kraEntriesLogged: kraByTrainer.get(id) || 0,
        testsSet: testsByTrainer.get(id) || 0,
        feedbackGiven: feedbackByTrainer.get(id) || 0,
      }));

      res.json({ success: true, data, range: { from: fromDate, to: toDate } });
    } catch (err) { next(err); }
  },

  // ── BATCH-WISE & SUB-BATCH-WISE REPORT ──────────────────────────────────────
  // "Batch-wise" = one row per Batch (rolled up across all its course schedules).
  // "Sub-batch-wise" = one row per BatchCourseSchedule, further broken down by
  // student track (JRP/IOP/PAP) since that's how trainers think of "sub-batch".
  async batchReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { batchId, courseId } = req.query;
      const where: Record<string, unknown> = {};
      const sf = scheduleFilter({ courseId, daysType: req.query.daysType });
      if (idList(batchId).length) where.id = { in: idList(batchId) };
      if (Object.keys(sf).length) where.schedules = { some: sf };
      const batches = await prisma.batch.findMany({
        where: Object.keys(where).length ? where : undefined,
        include: {
          schedules: {
            where: Object.keys(sf).length ? sf : undefined,
            include: {
              course: { select: { id: true, name: true } },
              trainers: { include: { trainer: { select: employeeSelect } } },
              enrollments: { include: { student: { select: studentSelect } } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      const data = batches.map((b) => {
        const subBatches = b.schedules.map((s) => {
          const trackCounts: Record<string, number> = { JRP: 0, IOP: 0, PAP: 0 };
          for (const e of s.enrollments) trackCounts[e.student.track] = (trackCounts[e.student.track] || 0) + 1;
          return {
            scheduleId: s.id,
            courseName: s.course.name,
            timing: s.timing,
            dayPattern: s.dayPattern,
            mode: s.mode,
            trainers: s.trainers.map((t) => `${t.trainer.firstName} ${t.trainer.lastName}`),
            studentCount: s.enrollments.length,
            trackBreakdown: trackCounts,
          };
        });
        return {
          batchId: b.id,
          batchCode: b.code,
          status: b.status,
          startDate: b.startDate,
          endDate: b.endDate,
          subBatchCount: subBatches.length,
          totalStudents: subBatches.reduce((s, sb) => s + sb.studentCount, 0),
          subBatches,
        };
      });

      res.json({ success: true, data });
    } catch (err) { next(err); }
  },

  // ── STUDENT ATTENDANCE REPORT ────────────────────────────────────────────────
  // Per-student attendance % and absentee list over a date range, optionally
  // scoped to a schedule (sub-batch) or batch.
  async attendanceReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { fromDate, toDate } = parseDateRange(req);
      const { scheduleId, batchId, courseId, track, trainerId, studentStatus, neverAttended } = req.query;

      const scheduleWhere = scheduleFilter(req.query);

      const enrollmentWhere: Record<string, unknown> = { status: 'ACTIVE' };
      if (Object.keys(scheduleWhere).length) enrollmentWhere.schedule = scheduleWhere;
      const studentWhere: Record<string, unknown> = {};
      if (idList(track).length) studentWhere.track = { in: idList(track) };
      // Student status filter, e.g. INACTIVE (attendance < 60%) or ACTIVE,ENROLLED,ONBOARDED. Comma-separated.
      const statuses = String(studentStatus || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length) studentWhere.status = { in: statuses };
      if (Object.keys(studentWhere).length) enrollmentWhere.student = studentWhere;

      const enrollments = await prisma.studentBatchEnrollment.findMany({
        where: enrollmentWhere,
        include: {
          student: { select: studentSelect },
          schedule: { select: { id: true, batch: { select: { code: true } }, course: { select: { name: true } } } },
        },
      });

      const studentIds = enrollments.map((e) => e.studentId);
      const attendances = await prisma.studentAttendance.findMany({
        where: { studentId: { in: studentIds }, date: { gte: fromDate, lte: toDate } },
      });
      // Attendance counts for the sub-batch the student is enrolled in (not their other sub-batches).
      const byStudent = new Map<string, typeof attendances>();
      for (const a of attendances) {
        const k = `${a.studentId}|${a.scheduleId}`;
        if (!byStudent.has(k)) byStudent.set(k, []);
        byStudent.get(k)!.push(a);
      }

      // "Never attended": no PRESENT/LATE record at all, EVER (ignores the date range).
      let everPresent: Set<string> | null = null;
      if (String(neverAttended) === '1' || String(neverAttended) === 'true') {
        const ever = await prisma.studentAttendance.groupBy({
          by: ['studentId', 'scheduleId'],
          where: { studentId: { in: studentIds }, status: { in: ['PRESENT', 'LATE'] } },
        });
        everPresent = new Set(ever.map((x) => `${x.studentId}|${x.scheduleId}`));
      }

      const data = enrollments.filter((e) => !everPresent || !everPresent.has(`${e.studentId}|${e.scheduleId}`)).map((e) => {
        const records = byStudent.get(`${e.studentId}|${e.scheduleId}`) || [];
        const present = records.filter((r) => r.status === 'PRESENT' || r.status === 'LATE').length;
        const absent = records.filter((r) => r.status === 'ABSENT').length;
        const total = records.length;
        return {
          enrollmentId: e.id,
          studentId: e.studentId,
          studentName: `${e.student.firstName} ${e.student.lastName}`,
          studentCode: e.student.studentCode,
          phone: e.student.phone,
          studentStatus: e.student.status,
          track: e.student.track,
          batchCode: e.schedule.batch.code,
          courseName: e.schedule.course.name,
          totalDays: total,
          present,
          absent,
          attendancePct: total ? Math.round((present / total) * 1000) / 10 : null,
          absentDates: records.filter((r) => r.status === 'ABSENT').map((r) => r.date),
        };
      });

      res.json({ success: true, data, range: { from: fromDate, to: toDate } });
    } catch (err) { next(err); }
  },

  // ── COMFORT REPORT ──────────────────────────────────────────────────────────
  // One row per (student, sub-batch) in the spreadsheet layout the Production
  // team keeps by hand: contact, type, slot, track, attendance (Total/P/A/%),
  // module-wise assessment marks, average, project + presentation proof,
  // trainer comments and status. Filters: batch, course, session (timing), trainer.
  async comfortReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const scheduleWhere = scheduleFilter(req.query);

      const enrollments = await prisma.studentBatchEnrollment.findMany({
        where: { status: { not: 'DROPPED' }, schedule: scheduleWhere },
        include: {
          student: { select: { ...studentSelect, trainingMode: true } },
          schedule: {
            select: {
              id: true, courseId: true, timing: true, startTime: true, endTime: true, mode: true,
              course: { select: { id: true, name: true } },
              batch: { select: { id: true, code: true } },
              trainers: { select: { trainer: { select: employeeSelect } } },
            },
          },
        },
        orderBy: [{ schedule: { batch: { code: 'asc' } } }, { student: { studentCode: 'asc' } }],
      });

      const studentIds = Array.from(new Set(enrollments.map((e) => e.studentId)));
      const scheduleIds = Array.from(new Set(enrollments.map((e) => e.scheduleId)));
      const courseIds = Array.from(new Set(enrollments.map((e) => e.schedule.courseId)));

      const [attendance, marks, attempts, modules, feedbacks, submissions] = await Promise.all([
        prisma.studentAttendance.findMany({
          where: { scheduleId: { in: scheduleIds } },
          select: { studentId: true, scheduleId: true, date: true, status: true },
        }),
        prisma.moduleMark.findMany({
          where: { studentId: { in: studentIds }, test: { scheduleId: { in: scheduleIds } } },
          select: { studentId: true, marksObtained: true, test: { select: { scheduleId: true, moduleId: true, maxMarks: true } } },
        }),
        prisma.onlineTestAttempt.findMany({
          where: { studentId: { in: studentIds }, release: { scheduleId: { in: scheduleIds } }, score: { not: null }, totalMarks: { not: null } },
          select: { studentId: true, score: true, totalMarks: true, release: { select: { scheduleId: true, test: { select: { moduleId: true } } } } },
        }),
        prisma.academyModule.findMany({
          where: { courseId: { in: courseIds } },
          select: { id: true, courseId: true, order: true, title: true, curriculum: true },
          orderBy: [{ courseId: 'asc' }, { curriculum: 'asc' }, { order: 'asc' }],
        }),
        prisma.trainerFeedback.findMany({
          where: { studentId: { in: studentIds }, courseId: { in: courseIds } },
          select: {
            studentId: true, courseId: true, placementReadinessNote: true, jrpToIopRecommended: true,
            certificateEligible: true, presentationDone: true, presentationAt: true, presentationPhotos: true,
          },
        }),
        prisma.projectSubmission.findMany({
          where: { studentId: { in: studentIds }, release: { scheduleId: { in: scheduleIds } } },
          select: {
            studentId: true, status: true, grade: true, maxGrade: true, linkUrl: true, submittedAt: true,
            release: { select: { scheduleId: true, project: { select: { title: true, isCapstone: true } } } },
          },
        }),
      ]);

      // Class days held per schedule (distinct dates anyone was marked on).
      const heldDates = new Map<string, Set<string>>();
      const attBy = new Map<string, { present: number; absent: number }>();
      for (const a of attendance) {
        const d = a.date.toISOString().slice(0, 10);
        if (!heldDates.has(a.scheduleId)) heldDates.set(a.scheduleId, new Set());
        heldDates.get(a.scheduleId)!.add(d);
        const k = `${a.studentId}|${a.scheduleId}`;
        const cur = attBy.get(k) ?? { present: 0, absent: 0 };
        if (a.status === 'ABSENT') cur.absent++; else cur.present++;
        attBy.set(k, cur);
      }

      // Module score per (student, schedule, module): sum obtained / sum max.
      const modScore = new Map<string, { got: number; max: number }>();
      const addScore = (sid: string, schId: string, modId: string, got: number, max: number) => {
        const k = `${sid}|${schId}|${modId}`;
        const cur = modScore.get(k) ?? { got: 0, max: 0 };
        cur.got += got; cur.max += max;
        modScore.set(k, cur);
      };
      for (const m of marks) addScore(m.studentId, m.test.scheduleId, m.test.moduleId, m.marksObtained, m.test.maxMarks);
      for (const a of attempts) addScore(a.studentId, a.release.scheduleId, a.release.test.moduleId, a.score ?? 0, a.totalMarks ?? 0);

      const fbBy = new Map(feedbacks.map((f) => [`${f.studentId}|${f.courseId}`, f]));
      const subBy = new Map<string, typeof submissions>();
      for (const s of submissions) {
        const k = `${s.studentId}|${s.release.scheduleId}`;
        if (!subBy.has(k)) subBy.set(k, []);
        subBy.get(k)!.push(s);
      }

      const statusLabel = (studentStatus: string, enrStatus: string, pct: number | null) => {
        if (enrStatus === 'ON_HOLD') return 'Long Leave';
        const map: Record<string, string> = {
          ENROLLED: 'Enrolled', ONBOARDED: 'Onboarded', ACTIVE: 'Active', INACTIVE: 'Inactive (<60%)',
          COMPLETED: 'Completed', IN_PLACEMENT: 'In Placement', PLACED: 'Placed', BATCH_TRANSFER: 'Batch Transfer',
        };
        void pct;
        return map[studentStatus] ?? studentStatus;
      };

      const usedModuleIds = new Set<string>(); // only the modules these batches actually follow (V1 vs V2)
      const rows = enrollments.map((e) => {
        const sid = e.studentId;
        const sch = e.schedule;
        const total = heldDates.get(sch.id)?.size ?? 0;
        const att = attBy.get(`${sid}|${sch.id}`) ?? { present: 0, absent: 0 };
        const pct = total ? Math.round((att.present / total) * 100) : null;
        const fb = fbBy.get(`${sid}|${sch.courseId}`);

        const moduleMarks: Record<string, { got: number; max: number } | null> = {};
        let gotSum = 0; let maxSum = 0; let done = 0;
        for (const m of pickModules(modules.filter((x) => x.courseId === sch.courseId), sch.batch.code)) {
          usedModuleIds.add(m.id);
          const s = modScore.get(`${sid}|${sch.id}|${m.id}`);
          moduleMarks[m.id] = s && s.max > 0 ? s : null;
          if (s && s.max > 0) { gotSum += s.got; maxSum += s.max; done++; }
        }

        const subs = subBy.get(`${sid}|${sch.id}`) ?? [];
        const main = subs.find((s) => s.release.project.isCapstone) ?? subs[0];
        const trainers = sch.trainers.map((t) => t.trainer ? `${t.trainer.firstName} ${t.trainer.lastName}` : '').filter(Boolean);
        const modeText = e.student.trainingMode || (sch.mode === 'HYBRID' ? '' : sch.mode === 'ONLINE' ? 'Online' : 'Offline');

        return {
          enrollmentId: e.id,
          studentId: sid,
          studentCode: e.student.studentCode,
          studentName: `${e.student.firstName} ${e.student.lastName}`.trim(),
          phone: e.student.phone,
          email: e.student.email,
          type: modeText,
          slot: sch.timing.charAt(0) + sch.timing.slice(1).toLowerCase(),
          slotTime: sch.startTime && sch.endTime ? `${sch.startTime}-${sch.endTime}` : '',
          track: e.student.track,
          placementStatus: e.student.track === 'JRP' && fb?.jrpToIopRecommended ? 'JRP-IOP' : e.student.track,
          batchCode: sch.batch.code,
          courseName: sch.course.name,
          trainers: trainers.join(', '),
          scheduleId: sch.id,
          courseId: sch.courseId,
          total, present: att.present, absent: att.absent, attendancePct: pct,
          moduleMarks,
          modulesDone: done,
          avgMark: done ? Math.round((gotSum / done) * 10) / 10 : null,
          avgPct: maxSum ? Math.round((gotSum / maxSum) * 1000) / 10 : null,
          mainProject: main
            ? `${main.release.project.title} — ${main.status === 'REVIEWED' ? (main.grade != null ? `${main.grade}/${main.maxGrade ?? 100}` : 'Reviewed') : 'Submitted'}`
            : '',
          presentationDone: !!fb?.presentationDone,
          presentationAt: fb?.presentationAt ?? null,
          presentationPhotos: (Array.isArray(fb?.presentationPhotos) ? fb!.presentationPhotos : []) as string[],
          certificateEligible: !!fb?.certificateEligible,
          trainerComments: fb?.placementReadinessNote ?? '',
          status: statusLabel(e.student.status, e.status, pct),
        };
      });

      // Module columns: each course's modules in order (de-duplicated by course+order).
      const moduleCols = modules.filter((m) => usedModuleIds.has(m.id)).map((m) => ({ id: m.id, courseId: m.courseId, order: m.order, title: m.title }));

      res.json({ success: true, data: { modules: moduleCols, rows } });
    } catch (err) { next(err); }
  },

  // ── CONSOLIDATED STUDENT REPORT ("A to Z") ──────────────────────────────────
  // Everything about one student in one place: enrollments, rank/marks,
  // projects, trainer module feedback, and attendance — reusing the same
  // ranking logic as the student-facing Rank Card.
  async studentReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { studentId } = req.params;
      const student = await prisma.student.findUnique({ where: { id: studentId }, select: studentProfileSelect });
      if (!student) throw new AppError('Student not found', 404);

      const certificates = await prisma.certificate.findMany({
        where: { studentId },
        include: { course: { select: { name: true } } },
        orderBy: { issuedAt: 'desc' },
      });

      const enrollments = await prisma.studentBatchEnrollment.findMany({
        where: { studentId },
        orderBy: { enrolledAt: 'desc' },
        include: { schedule: { include: { course: { select: { id: true, name: true } }, batch: { select: { code: true } } } } },
      });

      // Trainer's internal holistic per-course assessment (certificate eligibility,
      // placement readiness note, JRP->IOP recommendation) — distinct from the
      // per-module moduleFeedback below. Previously fetched on the Students tab
      // (production.controller.ts) but missing here on the A-Z report detail.
      const trainerFeedbacks = await prisma.trainerFeedback.findMany({
        where: { studentId },
        include: { course: { select: { id: true, name: true } }, trainer: { select: employeeSelect } },
        orderBy: { updatedAt: 'desc' },
      });
      const trainerFeedbackByCourse = new Map(trainerFeedbacks.map((tf) => [tf.courseId, tf]));

      const data = [];
      for (const e of enrollments) {
        const scheduleId = e.scheduleId;
        const classmateIds = (
          await prisma.studentBatchEnrollment.findMany({ where: { scheduleId }, select: { studentId: true } })
        ).map((c) => c.studentId);

        const marks = await prisma.moduleMark.findMany({
          where: { studentId: { in: classmateIds }, test: { scheduleId } },
          include: { test: { select: { maxMarks: true } } },
        });
        const totalsByStudent = new Map<string, { obtained: number; max: number }>();
        for (const id of classmateIds) totalsByStudent.set(id, { obtained: 0, max: 0 });
        for (const m of marks) {
          const t = totalsByStudent.get(m.studentId)!;
          t.obtained += m.marksObtained;
          t.max += m.test.maxMarks;
        }
        // Online (self-administered) test scores count toward marks/rank too —
        // previously only offline ModuleMark entries were counted here, so a
        // student/batch whose only tests were online ones showed 0/0 (0%)
        // even though the "Online tests" list below clearly had graded scores.
        const onlineAttemptTotals = await prisma.onlineTestAttempt.findMany({
          where: { studentId: { in: classmateIds }, release: { scheduleId }, score: { not: null }, totalMarks: { not: null } },
          select: { studentId: true, score: true, totalMarks: true },
        });
        for (const a of onlineAttemptTotals) {
          const t = totalsByStudent.get(a.studentId);
          if (!t) continue;
          t.obtained += a.score ?? 0;
          t.max += a.totalMarks ?? 0;
        }
        const ranked = Array.from(totalsByStudent.entries())
          .map(([id, t]) => ({ id, pct: t.max ? (t.obtained / t.max) * 100 : 0 }))
          .sort((a, b) => b.pct - a.pct);
        const myIndex = ranked.findIndex((r) => r.id === studentId);
        const myTotals = totalsByStudent.get(studentId)!;
        const classAverage = ranked.length ? ranked.reduce((s, r) => s + r.pct, 0) / ranked.length : 0;

        const projectSubmissions = await prisma.projectSubmission.findMany({
          where: { studentId, release: { scheduleId } },
          include: { release: { include: { project: { select: { title: true, module: { select: { title: true } } } } } } },
          orderBy: { submittedAt: 'desc' },
        });
        const moduleFeedback = await prisma.moduleFeedback.findMany({
          where: { studentId, scheduleId },
          include: { module: { select: { title: true, order: true } }, trainer: { select: { firstName: true, lastName: true } } },
          orderBy: { updatedAt: 'desc' },
        });
        const attendance = await prisma.studentAttendance.findMany({ where: { studentId, scheduleId }, orderBy: { date: 'desc' } });
        const present = attendance.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').length;

        const testAttempts = await prisma.onlineTestAttempt.findMany({
          where: { studentId, release: { scheduleId } },
          include: {
            release: { include: { test: { select: { title: true, module: { select: { title: true } } } } } },
            violationSnapshots: { orderBy: { createdAt: 'asc' } },
          },
          orderBy: { submittedAt: 'desc' },
        });

        data.push({
          scheduleId,
          batchCode: e.schedule.batch.code,
          courseId: e.schedule.course.id,
          courseName: e.schedule.course.name,
          enrollmentStatus: e.status,
          enrolledAt: e.enrolledAt,
          rank: myIndex === -1 ? null : myIndex + 1,
          totalStudents: ranked.length,
          marksObtained: myTotals.obtained,
          marksMax: myTotals.max,
          percentage: Math.round((myTotals.max ? (myTotals.obtained / myTotals.max) * 100 : 0) * 10) / 10,
          classAverage: Math.round(classAverage * 10) / 10,
          attendancePct: attendance.length ? Math.round((present / attendance.length) * 1000) / 10 : null,
          attendanceLog: attendance.map((a) => ({ date: a.date, status: a.status })),
          onlineTests: testAttempts.map((t) => ({
            id: t.id,
            testTitle: t.release.test.title,
            moduleTitle: t.release.test.module.title,
            status: t.status,
            score: t.score,
            totalMarks: t.totalMarks,
            submittedAt: t.submittedAt,
            violationCount: t.violationCount,
            violations: t.violationSnapshots.map((v) => ({
              id: v.id,
              type: v.type,
              snapshotUrl: v.snapshotUrl,
              createdAt: v.createdAt,
            })),
          })),
          projects: projectSubmissions.map((s) => ({
            id: s.id,
            projectTitle: s.release.project.title,
            moduleTitle: s.release.project.module.title,
            status: s.status,
            submittedAt: s.submittedAt,
            graded: s.grade !== null,
            grade: s.grade,
            maxGrade: s.maxGrade,
            reviewNote: s.reviewNote,
            fileUrl: s.fileUrl,
            linkUrl: s.linkUrl,
          })),
          moduleFeedback: moduleFeedback.map((f) => ({
            id: f.id,
            moduleTitle: f.module.title,
            rating: f.rating,
            comments: f.comments,
            trainerName: f.trainer ? `${f.trainer.firstName} ${f.trainer.lastName}` : null,
            updatedAt: f.updatedAt,
          })),
          trainerFeedback: (() => {
            const tf = trainerFeedbackByCourse.get(e.schedule.course.id);
            if (!tf) return null;
            return {
              id: tf.id,
              performanceRating: tf.performanceRating,
              placementReadinessNote: tf.placementReadinessNote,
              jrpToIopRecommended: tf.jrpToIopRecommended,
              certificateEligible: tf.certificateEligible,
              trainerName: tf.trainer ? `${tf.trainer.firstName} ${tf.trainer.lastName}` : null,
              updatedAt: tf.updatedAt,
            };
          })(),
        });
      }

      // ── Placement (surfaced only once the student has been pushed in; harmless empty-state otherwise) ──
      const [portfolio, softskillAttendanceDays, driveCandidacies, interviews, placementResults] = await Promise.all([
        prisma.studentPortfolio.findFirst({ where: { studentId }, select: { status: true, publicSlug: true } }),
        prisma.softskillAttendanceDay.findMany({
          where: { studentId },
          include: { session: { select: { type: true, topic: true, startDate: true, endDate: true } } },
          orderBy: [{ sessionId: 'asc' }, { date: 'asc' }],
        }),
        prisma.placementDriveCandidate.findMany({
          where: { studentId },
          include: { drive: { include: { partner: { select: { name: true } } } } },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.placementInterview.findMany({
          where: { studentId },
          include: {
            drive: { include: { partner: { select: { name: true } } } },
            feedbackGivenBy: { select: { firstName: true, lastName: true } },
          },
          orderBy: { scheduledAt: 'desc' },
        }),
        prisma.placementResult.findMany({
          where: { studentId },
          include: { drive: { include: { partner: { select: { name: true } } } } },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      const capstoneSubmissions = await prisma.projectSubmission.findMany({
        where: { studentId, release: { project: { isCapstone: true } } },
        select: { status: true, release: { select: { project: { select: { title: true } } } } },
      });

      const placementMissing: string[] = [];
      if (capstoneSubmissions.length === 0) {
        placementMissing.push('Capstone project not yet assigned/submitted');
      } else if (capstoneSubmissions.some((s) => s.status !== 'REVIEWED')) {
        placementMissing.push('Capstone project awaiting trainer review');
      }
      if (!portfolio) placementMissing.push('Portfolio not yet submitted');
      else if (portfolio.status !== 'APPROVED') placementMissing.push(portfolio.status === 'PENDING' ? 'Portfolio awaiting approval' : 'Portfolio rejected — needs resubmission');

      // Day-wise attendance rolled up per session — a session can span
      // multiple days now, so this reports days-present/absent/late + an
      // average score rather than a single present/score pair.
      type SessionAgg = {
        type: string; topic: string; startDate: Date; endDate: Date | null;
        present: number; absent: number; late: number; scores: number[];
      };
      const bySession = new Map<string, SessionAgg>();
      for (const d of softskillAttendanceDays) {
        let entry = bySession.get(d.sessionId);
        if (!entry) {
          entry = { type: d.session.type, topic: d.session.topic, startDate: d.session.startDate, endDate: d.session.endDate, present: 0, absent: 0, late: 0, scores: [] };
          bySession.set(d.sessionId, entry);
        }
        if (d.status === 'PRESENT') entry.present += 1;
        else if (d.status === 'ABSENT') entry.absent += 1;
        else if (d.status === 'LATE') entry.late += 1;
        if (d.score !== null && d.score !== undefined) entry.scores.push(d.score);
      }
      const softskillAttendance = Array.from(bySession.entries()).map(([sessionId, s]) => ({
        sessionId, type: s.type, topic: s.topic, startDate: s.startDate, endDate: s.endDate,
        daysPresent: s.present, daysAbsent: s.absent, daysLate: s.late, daysMarked: s.present + s.absent + s.late,
        avgScore: s.scores.length ? Math.round((s.scores.reduce((a, b) => a + b, 0) / s.scores.length) * 100) / 100 : null,
      }));

      res.json({
        success: true,
        data: {
          student,
          certificates: certificates.map((c) => ({ id: c.id, certificateNo: c.certificateNo, courseName: c.course.name, issuedAt: c.issuedAt })),
          schedules: data,
          placement: {
            movedToPlacementAt: student.movedToPlacementAt ?? null,
            readiness: { ready: placementMissing.length === 0, missing: placementMissing },
            portfolio: portfolio ? { status: portfolio.status, publicSlug: portfolio.publicSlug } : null,
            softskillAttendance,
            driveCandidacies: driveCandidacies.map((c) => ({
              id: c.id, status: c.status, partnerName: c.drive.partner.name, role: c.drive.role, driveDate: c.drive.driveDate,
            })),
            interviews: interviews.map((iv) => ({
              id: iv.id, companyName: iv.companyName || iv.drive?.partner.name || null, round: iv.round,
              scheduledAt: iv.scheduledAt, outcome: iv.outcome, rating: iv.rating, feedback: iv.feedback,
              feedbackGivenBy: iv.feedbackGivenBy ? `${iv.feedbackGivenBy.firstName} ${iv.feedbackGivenBy.lastName}` : null,
            })),
            results: placementResults.map((r) => ({
              id: r.id, partnerName: r.drive?.partner?.name ?? null, result: r.result, package: r.package,
              designation: r.designation, joiningDate: r.joiningDate, offerLetterUrl: r.offerLetterUrl,
            })),
          },
        },
      });
    } catch (err) { next(err); }
  },

  /** Lightweight list for the Reports tab's student picker. */
  async studentList(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { batchId, scheduleId, courseId, track, trainerId, search } = req.query;
      const where: Record<string, unknown> = {};
      if (idList(track).length) where.track = { in: idList(track) };
      if (search) {
        where.OR = [
          { firstName: { contains: String(search) } },
          { lastName: { contains: String(search) } },
          { studentCode: { contains: String(search) } },
        ];
      }
      const scheduleWhere = scheduleFilter(req.query);
      if (Object.keys(scheduleWhere).length) where.enrollments = { some: { schedule: scheduleWhere } };
      const students = await prisma.student.findMany({
        where, select: studentSelect, orderBy: { firstName: 'asc' }, take: 500,
      });
      res.json({ success: true, data: students });
    } catch (err) { next(err); }
  },

  // ── DAILY KRA — cross-trainer read-only view for PM/admin ──────────────────
  // Trainer-initiated writes (create/update/delete) live in trainerPortal.controller.ts,
  // scoped via assertOwnsSchedule, consistent with attendance/marks/module-feedback.
  async listKra(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { scheduleId, batchId, courseId, track, trainerId, from, to } = req.query;
      const where: Record<string, unknown> = {};
      const scheduleWhere = scheduleFilter({ scheduleId, batchId, courseId, daysType: req.query.daysType });
      if (Object.keys(scheduleWhere).length) {
        const matching = await prisma.batchCourseSchedule.findMany({ where: scheduleWhere, select: { id: true } });
        where.scheduleId = { in: matching.map((s) => s.id) };
      }
      if (idList(track).length) where.track = { in: idList(track) };
      if (idList(trainerId).length) where.trainerId = { in: idList(trainerId) };
      if (from || to) {
        where.date = {
          ...(from ? { gte: new Date(String(from)) } : {}),
          ...(to ? { lte: new Date(String(to)) } : {}),
        };
      }
      const entries = await prisma.kRAEntry.findMany({
        where,
        include: {
          schedule: { select: { id: true, batch: { select: { code: true } }, course: { select: { name: true } } } },
          module: { select: { id: true, title: true } },
          trainer: { select: employeeSelect },
        },
        orderBy: { date: 'desc' },
      });
      res.json({ success: true, data: entries });
    } catch (err) { next(err); }
  },

  // ── TRAINER KRA — batch KRAs (after completion) + "other work" posted from My Training ──
  async trainerKra(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { fromDate, toDate } = parseDateRange(req);
      const trainers = idList(req.query.trainerId);
      const scheduleWhere = scheduleFilter({ scheduleId: req.query.scheduleId, batchId: req.query.batchId, courseId: req.query.courseId, daysType: req.query.daysType });
      const [batchKras, otherWork] = await Promise.all([
        prisma.trainerBatchKra.findMany({
          where: {
            updatedAt: { gte: fromDate, lte: toDate },
            ...(trainers.length ? { trainerId: { in: trainers } } : {}),
            ...(Object.keys(scheduleWhere).length ? { schedule: scheduleWhere } : {}),
          },
          include: {
            trainer: { select: employeeSelect },
            schedule: { select: { id: true, code: true, timing: true, classesCompletedAt: true, batch: { select: { code: true } }, course: { select: { name: true } } } },
          },
          orderBy: { updatedAt: 'desc' },
        }),
        prisma.trainerOtherWork.findMany({
          where: { date: { gte: fromDate, lte: toDate }, ...(trainers.length ? { trainerId: { in: trainers } } : {}) },
          include: { trainer: { select: employeeSelect } },
          orderBy: { date: 'desc' },
        }),
      ]);
      res.json({ success: true, data: { batchKras, otherWork } });
    } catch (err) { next(err); }
  },

  // ── REPORT RECIPIENTS (settings) ────────────────────────────────────────────
  async listRecipients(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { type } = req.query;
      const recipients = await prisma.reportRecipient.findMany({
        where: type ? { type: String(type) as never } : undefined,
        orderBy: { createdAt: 'asc' },
      });
      res.json({ success: true, data: recipients });
    } catch (err) { next(err); }
  },

  async addRecipient(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { type, email, name } = req.body;
      if (!type || !email) throw new AppError('type and email are required', 400);
      const recipient = await prisma.reportRecipient.upsert({
        where: { type_email: { type, email: String(email).toLowerCase() } },
        update: { name },
        create: { type, email: String(email).toLowerCase(), name },
      });
      res.status(201).json({ success: true, data: recipient });
    } catch (err) { next(err); }
  },

  async removeRecipient(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await prisma.reportRecipient.delete({ where: { id: req.params.id } });
      res.json({ success: true });
    } catch (err) { next(err); }
  },
};
