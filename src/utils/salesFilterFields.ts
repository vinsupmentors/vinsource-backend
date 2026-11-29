import type { FieldMap } from './filterTree';

const STAGES = ['NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'DEMO_DONE', 'NEGOTIATION', 'ENROLLED', 'LOST'];
const ACT_ROW = { key: 'callLogs', wrapAll: (f: Record<string, unknown>[]) => ({ callLogs: { some: { AND: f } } }) };
// Every Log Activity / status update writes a LeadHistory row (type ACTIVITY, toValue = status key) — including
// status updates saved WITHOUT a call, which never reach the call log. Status + date filters read from here.
const HIST_ROW = { key: 'history', wrapAll: (f: Record<string, unknown>[]) => ({ history: { some: { type: 'ACTIVITY', AND: f } } }) };
const histWrap = (f: Record<string, unknown>) => ({ history: { some: { type: 'ACTIVITY', ...f } } });
const DEMO_ROW = { key: 'demos', wrapAll: (f: Record<string, unknown>[]) => ({ demos: { some: { AND: f } } }) };
const ACTIVITY_STATUSES = ['DNP', 'FOLLOW_UP', 'DEMO_BOOKED', 'DEMO_OVER', 'NOT_INTERESTED', 'DISQUALIFIED'];

/** Fields the advanced filter may use on the Leads list. */
export const LEAD_FILTER_FIELDS: FieldMap = {
  name: { type: 'text', path: ['name'] },
  phone: { type: 'text', path: ['phone'] },
  email: { type: 'text', path: ['email'], nullable: true },
  source: { type: 'text', path: ['source'], nullable: true },
  courseInterest: { type: 'text', path: ['courseInterest'], nullable: true },
  city: { type: 'text', path: ['city'], nullable: true },
  educationQualification: { type: 'text', path: ['educationQualification'], nullable: true },
  collegeName: { type: 'text', path: ['collegeName'], nullable: true },
  currentStatus: { type: 'text', path: ['currentStatus'], nullable: true },
  passedOutYear: { type: 'number', path: ['passedOutYear'], nullable: true },
  status: { type: 'select', path: ['status'], enumValues: STAGES },
  activityStatus: { type: 'select', path: ['activityStatus'], nullable: true, enumValues: ACTIVITY_STATUSES },
  statusKey: { type: 'select', path: ['statusKey'], nullable: true }, // custom Update Statuses (May Buy Later, Positive…)
  stageKey: { type: 'select', path: ['stageKey'], nullable: true }, // custom lead stages
  assignedToId: { type: 'select', path: ['assignedToId'], nullable: true },
  scoutKey: { type: 'select', path: ['scoutKey'], nullable: true },
  createdAt: { type: 'date', path: ['createdAt'] },
  lastContactAt: { type: 'date', path: ['lastContactAt'], nullable: true },
  firstContactedAt: { type: 'date', path: ['firstContactedAt'], nullable: true },
  assignedAt: { type: 'date', path: ['assignedAt'], nullable: true },
  nextFollowUpAt: { type: 'date', path: ['nextFollowUpAt'], nullable: true },
  // Any demo of the lead matches (to-many relation).
  demoMode: { type: 'select', path: ['mode'], enumValues: ['ONLINE', 'OFFLINE'], wrap: (f) => ({ demos: { some: f } }), rowGroup: DEMO_ROW },
  demoStatus: { type: 'select', path: ['status'], enumValues: ['SCHEDULED', 'COMPLETED', 'RESCHEDULED', 'NO_SHOW', 'CANCELLED'], wrap: (f) => ({ demos: { some: f } }), rowGroup: DEMO_ROW },
  demoDate: { type: 'date', path: ['scheduledAt'], wrap: (f) => ({ demos: { some: f } }), rowGroup: DEMO_ROW },
  // Logged activities (Log Activity calls / meetings) — the lead matches when ANY of its activities does.
  actType: { type: 'select', path: ['activityType'], enumValues: ['CALL', 'MEETING'], wrap: (f) => ({ callLogs: { some: f } }), rowGroup: ACT_ROW },
  actStatus: { type: 'select', path: ['toValue'], wrap: histWrap, rowGroup: HIST_ROW },
  actCustomStatus: { type: 'select', path: ['toValue'], wrap: histWrap, rowGroup: HIST_ROW },
  actBy: { type: 'select', path: ['actorId'], wrap: histWrap, rowGroup: HIST_ROW },
  actDate: { type: 'date', path: ['createdAt'], wrap: histWrap, rowGroup: HIST_ROW },
  actNotes: { type: 'text', path: ['summary'], wrap: histWrap, rowGroup: HIST_ROW },
};

/** Fields for the Call Log. */
export const CALL_FILTER_FIELDS: FieldMap = {
  calledAt: { type: 'date', path: ['calledAt'] },
  activityType: { type: 'select', path: ['activityType'], nullable: true, enumValues: ['CALL', 'MEETING'] },
  activityStatus: { type: 'select', path: ['activityStatus'], nullable: true, enumValues: ACTIVITY_STATUSES },
  direction: { type: 'select', path: ['direction'], nullable: true, enumValues: ['INBOUND', 'OUTBOUND', 'MISSED'] },
  source: { type: 'select', path: ['source'], enumValues: ['MANUAL', 'AUTO'] },
  durationSeconds: { type: 'number', path: ['durationSeconds'], nullable: true },
  calledById: { type: 'select', path: ['calledById'], nullable: true },
  notes: { type: 'text', path: ['notes'], nullable: true },
  rawPhoneNumber: { type: 'text', path: ['rawPhoneNumber'], nullable: true },
  leadName: { type: 'text', path: ['lead', 'name'] },
  leadPhone: { type: 'text', path: ['lead', 'phone'] },
};

/** Fields for the Activity Monitor (lead history). */
export const FEED_FILTER_FIELDS: FieldMap = {
  createdAt: { type: 'date', path: ['createdAt'] },
  type: {
    type: 'select', path: ['type'],
    enumValues: ['CREATED', 'ASSIGNED', 'STATUS', 'STAGE', 'ACTIVITY', 'FOLLOW_UP', 'EDIT', 'DELETED', 'DEMO', 'TASK', 'NOTE', 'RESTORED'],
  },
  actorId: { type: 'select', path: ['actorId'], nullable: true },
  summary: { type: 'text', path: ['summary'] },
  leadName: { type: 'text', path: ['lead', 'name'] },
  leadPhone: { type: 'text', path: ['lead', 'phone'] },
};
