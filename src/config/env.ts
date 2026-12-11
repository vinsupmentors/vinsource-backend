import dotenv from 'dotenv';
dotenv.config();

const required = (key: string): string => {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
};

export const config = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: parseInt(process.env.PORT || '5000', 10),

  // Database
  DATABASE_URL: required('DATABASE_URL'),

  // Redis
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',

  // JWT
  JWT_SECRET: required('JWT_SECRET'),
  JWT_REFRESH_SECRET: required('JWT_REFRESH_SECRET'),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '2h',
  JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN || '7d',

  // Cloud Storage — Cloudflare R2 (S3-compatible)
  R2_ACCOUNT_ID:        process.env.R2_ACCOUNT_ID        || '',
  R2_ACCESS_KEY_ID:     process.env.R2_ACCESS_KEY_ID     || '',
  R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY || '',
  R2_BUCKET:            process.env.R2_BUCKET            || 'vinsource-docs',
  R2_ENDPOINT:          process.env.R2_ENDPOINT          || '', // https://<ACCOUNT_ID>.r2.cloudflarestorage.com
  R2_PUBLIC_URL:        process.env.R2_PUBLIC_URL        || '', // https://pub-xxxx.r2.dev

  // Google review page students are sent to before downloading a certificate
  GOOGLE_REVIEW_URL: process.env.GOOGLE_REVIEW_URL || '',

  // Email
  SMTP_HOST: process.env.SMTP_HOST || 'smtp.gmail.com',
  SMTP_PORT: parseInt(process.env.SMTP_PORT || '587', 10),
  SMTP_USER: process.env.SMTP_USER || '',
  SMTP_PASS: process.env.SMTP_PASS || '',
  EMAIL_FROM: process.env.EMAIL_FROM || 'no-reply@hrms.com',

  // Meta Lead Ads → portal (Sales → Meta Leads). All blank = integration idle.
  META_APP_SECRET:   process.env.META_APP_SECRET   || '',
  META_VERIFY_TOKEN: process.env.META_VERIFY_TOKEN || '',
  META_PAGE_TOKEN:   process.env.META_PAGE_TOKEN   || '',
  META_GRAPH_VERSION: process.env.META_GRAPH_VERSION || 'v21.0',

  // Frontend
  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:3000',

  // Live Classes — self-hosted LiveKit (WebRTC SFU). LIVEKIT_URL is the
  // public wss:// URL the *browser* connects to; the backend derives the
  // https:// server-API URL from it. Left blank = Live Classes' start/join
  // endpoints respond with a clear 503 instead of crashing, so the rest of
  // the app keeps working before this is provisioned on the VPS.
  LIVEKIT_URL:        process.env.LIVEKIT_URL        || '',
  LIVEKIT_API_KEY:    process.env.LIVEKIT_API_KEY     || '',
  LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET  || '',
  // Minutes before the scheduled start time a student/trainer may join the
  // waiting room. Not yet in AdmissionConfig-style admin UI (Phase 3) —
  // change here and redeploy until then.
  LIVE_CLASS_EARLY_JOIN_MINUTES: parseInt(process.env.LIVE_CLASS_EARLY_JOIN_MINUTES || '10', 10),
  // Attendance-from-video thresholds — % of the class's actual duration a
  // student was connected for. >= PRESENT_PCT => PRESENT, >= PARTIAL_PCT but
  // below PRESENT_PCT => PARTIAL, below PARTIAL_PCT (including never joined)
  // => ABSENT. Same "env var until there's an admin UI for it" pattern as
  // LIVE_CLASS_EARLY_JOIN_MINUTES above.
  LIVE_CLASS_ATTENDANCE_PRESENT_PCT: parseInt(process.env.LIVE_CLASS_ATTENDANCE_PRESENT_PCT || '80', 10),
  LIVE_CLASS_ATTENDANCE_PARTIAL_PCT: parseInt(process.env.LIVE_CLASS_ATTENDANCE_PARTIAL_PCT || '40', 10),
  // Recording (Phase 2) — a SEPARATE, private R2 bucket from R2_BUCKET above
  // (which is public, used for employee documents). Reuses the same
  // R2_ACCOUNT_ID/R2_ACCESS_KEY_ID/R2_SECRET_ACCESS_KEY/R2_ENDPOINT — the
  // existing R2 API token is account-wide, so no separate credentials are
  // needed, just a distinct bucket name with public access left off. Blank
  // bucket = recording is silently skipped (class still starts normally).
  R2_RECORDINGS_BUCKET: process.env.R2_RECORDINGS_BUCKET || '',
  // Call / demo transcription — free self-hosted Whisper (see /whisper-service). Blank WHISPER_URL = transcription off.
  WHISPER_URL: (process.env.WHISPER_URL || '').replace(/\/$/, ''),
  WHISPER_TOKEN: process.env.WHISPER_TOKEN || '',
  // Optional local LLM via Ollama (runs on your own server — nothing leaves the machine). Takes priority over Gemini.
  OLLAMA_URL: (process.env.OLLAMA_URL || '').replace(/\/$/, ''),
  OLLAMA_MODEL: process.env.OLLAMA_MODEL || 'qwen2.5:7b',
  // Optional free LLM (Google AI Studio free tier) for summary + action items. Blank = transcripts only.
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  // Same LIVEKIT_API_KEY/SECRET sign the Egress webhook LiveKit posts back to
  // this server — no separate webhook secret to configure.

  // GPS Geofencing for WFH detection (blank LAT/LNG = disabled)
  OFFICE_LAT: process.env.OFFICE_LAT ? parseFloat(process.env.OFFICE_LAT) : null,
  OFFICE_LNG: process.env.OFFICE_LNG ? parseFloat(process.env.OFFICE_LNG) : null,
  OFFICE_RADIUS_METERS: parseInt(process.env.OFFICE_RADIUS_METERS || '200', 10),

  // Escalation hours
  LEAVE_ESCALATION_REMINDER_1: parseInt(process.env.LEAVE_ESCALATION_REMINDER_1 || '24', 10),
  LEAVE_ESCALATION_REMINDER_2: parseInt(process.env.LEAVE_ESCALATION_REMINDER_2 || '48', 10),
  LEAVE_ESCALATION_HR: parseInt(process.env.LEAVE_ESCALATION_HR || '72', 10),
};
