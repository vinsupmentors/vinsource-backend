import { Response, NextFunction } from 'express';
import prisma from '../config/database';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../types';
import { parseRange, saveTarget } from '../utils/reportSheetsLive';

const WEIGHTS = [0.25, 0.5, 0.75, 1];
const fullName = (e: { firstName: string; lastName: string }) => `${e.firstName} ${e.lastName}`.trim();
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Team Manager view. Team Managers = the people BDAs report to (SalesTeamMap.tlId) who are not BDAs of someone else's team
 * themselves are still shown; anyone above them is the overall manager. Effective target = base daily target x days x weight.
 * Team target = sum of its BDAs' effective targets; overall = sum of teams.
 */
export const salesTeamManagerController = {
  async overview(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const r = parseRange(req.query as { from?: unknown; to?: unknown });
      const maps = await prisma.salesTeamMap.findMany({ select: { employeeId: true, tlId: true } });
      const managerIds = new Set(maps.map((m) => m.tlId));
      // Team managers: managers that directly lead at least one person who is not a manager themselves.
      const bdaMaps = maps.filter((m) => !managerIds.has(m.employeeId));
      const teamManagerIds = [...new Set(bdaMaps.map((m) => m.tlId))];
      const bdaIds = [...new Set(bdaMaps.map((m) => m.employeeId))];
      const emps = await prisma.employee.findMany({
        where: { id: { in: [...new Set([...teamManagerIds, ...bdaIds])] }, employeeCode: { notIn: ['V7080'] } },
        select: { id: true, firstName: true, lastName: true, status: true },
      });
      const name = new Map(emps.map((e) => [e.id, fullName(e)]));
      const [targets, weights, booked, conducted] = await Promise.all([
        prisma.bdaDailyTarget.findMany({ where: { employeeId: { in: bdaIds } } }),
        prisma.salesBdaWeight.findMany({ where: { employeeId: { in: bdaIds } } }),
        prisma.demo.findMany({ where: { createdAt: { gte: r.start, lt: r.end }, status: { not: 'CANCELLED' }, rescheduledFromId: null }, select: { conductedById: true, lead: { select: { assignedToId: true } } } }),
        prisma.demo.findMany({ where: { scheduledAt: { gte: r.start, lt: r.end }, status: 'COMPLETED' }, select: { conductedById: true, lead: { select: { assignedToId: true } } } }),
      ]);
      const tMap = new Map(targets.map((t) => [t.employeeId, t]));
      const wMap = new Map(weights.map((w) => [w.employeeId, w.weight]));
      const count = (rows: typeof booked) => { const m = new Map<string, number>(); for (const d of rows) { const o = d.lead.assignedToId || d.conductedById || ''; if (o) m.set(o, (m.get(o) || 0) + 1); } return m; };
      const bookedBy = count(booked), doneBy = count(conducted);

      const teams = teamManagerIds.filter((id) => name.has(id)).map((tm) => {
        const members = bdaMaps.filter((m) => m.tlId === tm && name.has(m.employeeId)).map((m) => {
          const t = tMap.get(m.employeeId);
          const weight = wMap.get(m.employeeId) ?? 1;
          const baseBooking = t?.bookingTarget ?? 5, baseDemo = t?.demoTarget ?? 2;
          return {
            employeeId: m.employeeId, name: name.get(m.employeeId)!, weight, baseBooking, baseDemo,
            bookingTarget: r1(baseBooking * r.days * weight), demoTarget: r1(baseDemo * r.days * weight),
            booked: bookedBy.get(m.employeeId) || 0, conducted: doneBy.get(m.employeeId) || 0,
          };
        }).sort((a, b) => a.name.localeCompare(b.name));
        const sum = (k: 'bookingTarget' | 'demoTarget' | 'booked' | 'conducted') => r1(members.reduce((s, x) => s + x[k], 0));
        return { teamManagerId: tm, teamManager: name.get(tm)!, bookingTarget: sum('bookingTarget'), demoTarget: sum('demoTarget'), booked: sum('booked'), conducted: sum('conducted'), members };
      }).sort((a, b) => a.teamManager.localeCompare(b.teamManager));
      const tot = (k: 'bookingTarget' | 'demoTarget' | 'booked' | 'conducted') => r1(teams.reduce((s, t) => s + t[k], 0));
      res.json({ success: true, data: { from: r.from, to: r.to, days: r.days, teams, total: { bookingTarget: tot('bookingTarget'), demoTarget: tot('demoTarget'), booked: tot('booked'), conducted: tot('conducted') } } });
    } catch (err) { next(err); }
  },

  /** Body: { employeeId, weight?, bookingTarget?, demoTarget? } — weight must be 0.25 / 0.5 / 0.75 / 1; targets are daily base targets. */
  async update(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { employeeId, weight, bookingTarget, demoTarget } = req.body || {};
      if (!employeeId) throw new AppError('Choose a BDA', 400);
      if (weight !== undefined) {
        const w = Number(weight);
        if (!WEIGHTS.includes(w)) throw new AppError('Weight must be 0.25, 0.5, 0.75 or 1', 400);
        await prisma.salesBdaWeight.upsert({ where: { employeeId: String(employeeId) }, create: { employeeId: String(employeeId), weight: w }, update: { weight: w } });
      }
      if (bookingTarget !== undefined || demoTarget !== undefined) {
        await saveTarget(String(employeeId), bookingTarget !== undefined ? Number(bookingTarget) : undefined, demoTarget !== undefined ? Number(demoTarget) : undefined);
      }
      res.json({ success: true });
    } catch (err) { next(err); }
  },
};
