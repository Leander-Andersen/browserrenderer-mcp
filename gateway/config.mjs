// Gateway configuration, read once from the environment (systemd EnvironmentFile).
import os from 'node:os';
import path from 'node:path';
import { validTeamHost } from './access.mjs';
import { SETTINGS, parseIntText, readOverrides, resolveSettings } from './settings.mjs';

export const OVERRIDES_FILE = 'admin-settings.json';

// Reads the environment object handed to loadConfig (process.env by default).
let env = process.env;
function int(name, def, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return def;
  return parseIntText(name, raw, { min, max });
}
const str = (name, def = '') => (env[name] ?? def).trim().replace(/^(["'])(.*)\1$/, '$2').trim();

// Upstream tools listed directly by default; the others are reached through browser_more.
export const DEFAULT_DIRECT_TOOLS = [
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_find', 'browser_click', 'browser_type',
  'browser_fill_form', 'browser_press_key', 'browser_select_option', 'browser_take_screenshot', 'browser_evaluate',
  'browser_wait_for', 'browser_tabs', 'browser_handle_dialog', 'browser_run_code_unsafe',
];

// BRMCP_DIRECT_TOOLS: comma list of upstream tools to list directly; "all" lists every tool (no browser_more).
// Returns a Set, or null for "all".
export function parseDirectTools(raw) {
  const v = (raw ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  if (v === '') return new Set(DEFAULT_DIRECT_TOOLS);
  if (v.toLowerCase() === 'all') return null;
  const names = v.split(',').map((n) => n.trim()).filter(Boolean);
  for (const n of names) if (!/^[A-Za-z0-9_.-]{1,80}$/.test(n)) throw new Error('BRMCP_DIRECT_TOOLS must be "all" or a comma-separated list of tool names');
  return new Set(names);
}

// opts: { env? (default process.env), log? } . Order: defaults, environment, then the admin overrides file
// (<data dir>/admin-settings.json), which is validated with the same rules; a bad override is ignored.
export function loadConfig({ env: envIn = process.env, log = (m) => console.error(`gateway: ${m}`) } = {}) {
  env = envIn;
  const hostnames = str('BRMCP_HOSTNAME')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (hostnames.length === 0) throw new Error('BRMCP_HOSTNAME is empty');
  for (const h of hostnames) {
    if (!/^[a-z0-9._:-]+$/.test(h)) throw new Error('BRMCP_HOSTNAME contains invalid characters');
  }
  const bind = str('BRMCP_BIND', '127.0.0.1');
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(bind)) throw new Error('BRMCP_BIND must be an IPv4 address');

  const smtpSecurity = str('SMTP_SECURITY', 'starttls').toLowerCase();
  if (!['starttls', 'tls', 'none'].includes(smtpSecurity)) {
    throw new Error('SMTP_SECURITY must be starttls, tls or none');
  }

  const prefixes = str('ALERT_LINK_PREFIXES', 'https://www.finn.no/')
    .split(';').map((p) => p.trim()).filter(Boolean)
    .map((p) => {
      let u;
      try { u = new URL(p); } catch { throw new Error(`ALERT_LINK_PREFIXES: invalid prefix "${p}"`); }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('ALERT_LINK_PREFIXES: http(s) only');
      return u.origin + u.pathname + u.search;
    });
  if (prefixes.length === 0) throw new Error('ALERT_LINK_PREFIXES is empty');

  // Price compare page: needs the Access team + AUD, or BRMCP_UI_AUTH=off on a loopback bind (local testing).
  const accessTeam = str('BRMCP_ACCESS_TEAM').toLowerCase();
  const accessAud = str('BRMCP_ACCESS_AUD');
  if (accessTeam && !validTeamHost(accessTeam)) throw new Error('BRMCP_ACCESS_TEAM must be a hostname such as example.cloudflareaccess.com');
  if (accessAud && !/^[A-Za-z0-9._-]{8,128}$/.test(accessAud)) throw new Error('BRMCP_ACCESS_AUD must be the Access application AUD tag');
  const uiAuth = str('BRMCP_UI_AUTH', 'on').toLowerCase();
  if (uiAuth !== 'on' && uiAuth !== 'off') throw new Error('BRMCP_UI_AUTH must be on or off');
  if (uiAuth === 'off' && bind !== '127.0.0.1') throw new Error('BRMCP_UI_AUTH=off is only allowed with BRMCP_BIND=127.0.0.1 (loopback)');
  const ui = { authOff: uiAuth === 'off', team: accessTeam, aud: accessAud, enabled: uiAuth === 'off' || Boolean(accessTeam && accessAud) };

  const dataDirV = str('BRMCP_GATEWAY_DATA_DIR', '/var/lib/browserrenderer-gateway');
  const eventsDir = str('BRMCP_EVENTS_DIR', `${dataDirV}/events`);

  // Admin page (/admin): its own Access application (own AUD, same team), or BRMCP_ADMIN_AUTH=off on loopback (local testing).
  const adminAud = str('BRMCP_ADMIN_AUD');
  if (adminAud && !/^[A-Za-z0-9._-]{8,128}$/.test(adminAud)) throw new Error('BRMCP_ADMIN_AUD must be the AUD tag of the admin Access application');
  const adminAuth = str('BRMCP_ADMIN_AUTH', 'on').toLowerCase();
  if (adminAuth !== 'on' && adminAuth !== 'off') throw new Error('BRMCP_ADMIN_AUTH must be on or off');
  if (adminAuth === 'off' && bind !== '127.0.0.1') throw new Error('BRMCP_ADMIN_AUTH=off is only allowed with BRMCP_BIND=127.0.0.1 (loopback)');
  const admin = { authOff: adminAuth === 'off', team: accessTeam, aud: adminAud, enabled: adminAuth === 'off' || Boolean(accessTeam && adminAud) };

  // Editable settings: environment first, then the overrides file the admin page writes (never stops the service).
  const overridesFile = path.join(dataDirV, OVERRIDES_FILE);
  const settingSources = resolveSettings(env, readOverrides(overridesFile, log), log);
  const editable = Object.fromEntries(SETTINGS.map((d) => [d.key, settingSources[d.env].value]));

  // Product info sources. The keys belong in notify.env, which the browser user cannot read.
  const icecatLang = str('BRMCP_ICECAT_LANG', 'no').toLowerCase();
  if (!/^[a-z]{2}(-[a-z]{2})?$/.test(icecatLang)) throw new Error('BRMCP_ICECAT_LANG must be a language code such as no or en');
  const icecatToken = str('BRMCP_ICECAT_TOKEN');
  // The message must never repeat the value: it ends up in the journal.
  if (icecatToken && !/^[\x21-\x7e]{1,200}$/.test(icecatToken)) {
    throw new Error('BRMCP_ICECAT_TOKEN must be printable characters without spaces, at most 200');
  }
  const kassalappToken = str('BRMCP_KASSALAPP_TOKEN');
  if (kassalappToken && !/^[\x21-\x7e]{1,400}$/.test(kassalappToken)) {
    throw new Error('BRMCP_KASSALAPP_TOKEN must be printable characters without spaces, at most 400');
  }
  const info = {
    kassalapp: { token: kassalappToken },
    icecat: { token: icecatToken, shopname: str('BRMCP_ICECAT_SHOPNAME'), lang: icecatLang },
    enabled: { icecat: editable.infoIcecat, upcitemdb: editable.infoUpcitemdb, openfacts: editable.infoOpenfacts, kassalapp: editable.infoKassalapp },
    limits: { upcitemdb: editable.infoUpcitemdbPerDay, kassalapp: editable.infoKassalappPerDay },
  };

  return {
    ui: { ...ui, requestsPerMinute: editable.uiRequestsPerMinute, autoRows: editable.uiAutoRows },
    info,
    admin,
    settingSources,
    overridesFile,
    ...editable,
    eventsDir: eventsDir.toLowerCase() === 'off' ? '' : eventsDir,
    hostnames,
    bind,
    port: int('BRMCP_PORT', 8931, { min: 1, max: 65535 }),
    upstreamPort: int('BRMCP_UPSTREAM_PORT', 8932, { min: 1, max: 65535 }),
    dataDir: str('BRMCP_GATEWAY_DATA_DIR', '/var/lib/browserrenderer-gateway'),
    upstreamCallTimeoutMs: int('BRMCP_UPSTREAM_TIMEOUT_MS', 120000, { min: 1000 }),
    smtp: {
      host: str('SMTP_HOST'),
      port: int('SMTP_PORT', 587, { min: 1, max: 65535 }),
      security: smtpSecurity,
      user: str('SMTP_USER'),
      pass: env.SMTP_PASS ?? '',
      from: str('MAIL_FROM'),
      to: str('MAIL_TO'),
    },
    alertPrefixes: prefixes,
    alertMaxPerDay: int('ALERT_MAX_PER_DAY', 20, { min: 1 }),
    directTools: parseDirectTools(env.BRMCP_DIRECT_TOOLS),
    hostname: os.hostname(),
  };
}
