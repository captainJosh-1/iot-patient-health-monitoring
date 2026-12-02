import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SerialPort } from 'serialport';
import { ReadlineParser } from '@serialport/parser-readline';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// ------------------------------------------------------------------------------
// 1. Load Configuration from frontend/.env.local & bridge/.env
// ------------------------------------------------------------------------------
function loadEnvFile(filePath) {
  const vars = {};
  if (!fs.existsSync(filePath)) {
    return vars;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

const frontendEnv = loadEnvFile(path.join(ROOT_DIR, 'frontend', '.env.local'));
const bridgeEnv = loadEnvFile(path.join(__dirname, '.env'));

const SERIAL_PORT = process.env.SERIAL_PORT || bridgeEnv.SERIAL_PORT || 'COM13';
const SERIAL_BAUD = Number(process.env.SERIAL_BAUD || bridgeEnv.SERIAL_BAUD || 115200);

const FIREBASE_API_KEY =
  process.env.VITE_FIREBASE_API_KEY || frontendEnv.VITE_FIREBASE_API_KEY || '';
const FIREBASE_DATABASE_URL = (
  process.env.VITE_FIREBASE_DATABASE_URL ||
  frontendEnv.VITE_FIREBASE_DATABASE_URL ||
  ''
).replace(/\/+$/, '');

const DOCTOR_EMAIL =
  process.env.FIREBASE_DOCTOR_EMAIL || bridgeEnv.FIREBASE_DOCTOR_EMAIL || '';
const DOCTOR_PASSWORD =
  process.env.FIREBASE_DOCTOR_PASSWORD || bridgeEnv.FIREBASE_DOCTOR_PASSWORD || '';

const PATIENT_ID = 'patient_01';
const DEVICE_ID = 'esp8266_01';
const TELEMETRY_THROTTLE_MS = 1500;
const HISTORY_INTERVAL_MS = 15000;
const ALERT_COOLDOWN_MS = 30000;

if (!FIREBASE_API_KEY || !FIREBASE_DATABASE_URL) {
  console.error(
    '[BRIDGE] Missing VITE_FIREBASE_API_KEY or VITE_FIREBASE_DATABASE_URL in frontend/.env.local.'
  );
  process.exit(1);
}

if (!DOCTOR_EMAIL || !DOCTOR_PASSWORD) {
  console.error(
    '[BRIDGE] Missing FIREBASE_DOCTOR_EMAIL or FIREBASE_DOCTOR_PASSWORD in bridge/.env or environment.'
  );
  process.exit(1);
}

// ------------------------------------------------------------------------------
// 2. Clinical Threshold Evaluator (matches frontend/src/lib/thresholdEvaluator.ts)
// ------------------------------------------------------------------------------
const DEFAULT_THRESHOLDS = {
  heartRateMinNormal: 60,
  heartRateMaxNormal: 100,
  heartRateMinWarning: 50,
  heartRateMaxWarning: 115,
  tempMinNormal: 27.0,
  tempMaxNormal: 38.0,
  tempMinWarning: 27.0,
  tempMaxWarning: 38.9,
};

let activeThresholds = { ...DEFAULT_THRESHOLDS };

function evaluateHeartRateStatus(bpm, thresholds) {
  if (bpm < thresholds.heartRateMinWarning || bpm > thresholds.heartRateMaxWarning) {
    return 'ABNORMAL';
  }
  if (
    (bpm >= thresholds.heartRateMinWarning && bpm < thresholds.heartRateMinNormal) ||
    (bpm > thresholds.heartRateMaxNormal && bpm <= thresholds.heartRateMaxWarning)
  ) {
    return 'WARNING';
  }
  return 'NORMAL';
}

function evaluateTemperatureStatus(temp, thresholds) {
  if (temp === null || temp === undefined || !Number.isFinite(temp)) {
    return null;
  }
  if (temp < thresholds.tempMinWarning || temp >= thresholds.tempMaxWarning + 0.1) {
    return 'ABNORMAL';
  }
  if (
    (temp >= thresholds.tempMinWarning && temp < thresholds.tempMinNormal) ||
    (temp > thresholds.tempMaxNormal && temp <= thresholds.tempMaxWarning)
  ) {
    return 'WARNING';
  }
  return 'NORMAL';
}

function evaluateOverallStatus(hrStatus, tempStatus) {
  if (hrStatus === 'ABNORMAL' || tempStatus === 'ABNORMAL') return 'ABNORMAL';
  if (hrStatus === 'WARNING' || tempStatus === 'WARNING') return 'WARNING';
  return 'NORMAL';
}

// ------------------------------------------------------------------------------
// 3. Firebase Auth REST Client
// ------------------------------------------------------------------------------
let idToken = '';
let refreshToken = '';
let tokenExpiresAt = 0;

async function signInDoctor() {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: DOCTOR_EMAIL,
      password: DOCTOR_PASSWORD,
      returnSecureToken: true,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      `Firebase Auth failed (${res.status}): ${data?.error?.message || JSON.stringify(data)}`
    );
  }

  idToken = data.idToken;
  refreshToken = data.refreshToken;
  const expiresInSec = Number(data.expiresIn || 3600);
  tokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 300) * 1000;
  console.log(`[AUTH] Signed in as ${DOCTOR_EMAIL} (UID: ${data.localId})`);
}

async function refreshDoctorToken() {
  if (!refreshToken) {
    return signInDoctor();
  }
  const url = `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = await res.json();
  if (!res.ok) {
    console.warn('[AUTH] Token refresh failed, re-authenticating...');
    return signInDoctor();
  }

  idToken = data.id_token;
  refreshToken = data.refresh_token;
  const expiresInSec = Number(data.expires_in || 3600);
  tokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 300) * 1000;
  console.log('[AUTH] Refreshed Firebase ID token.');
}

async function ensureAuthToken() {
  if (!idToken) {
    await signInDoctor();
  } else if (Date.now() >= tokenExpiresAt) {
    await refreshDoctorToken();
  }
  return idToken;
}

async function rtdbRequest(method, dbPath, payload) {
  const token = await ensureAuthToken();
  const url = `${FIREBASE_DATABASE_URL}${dbPath}.json?auth=${token}`;

  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });

  if (res.status === 401) {
    idToken = '';
    await signInDoctor();
    const retryUrl = `${FIREBASE_DATABASE_URL}${dbPath}.json?auth=${idToken}`;
    const retryRes = await fetch(retryUrl, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    });
    if (!retryRes.ok) {
      const errText = await retryRes.text();
      throw new Error(`${method} ${dbPath} failed (${retryRes.status}): ${errText}`);
    }
    return retryRes.json();
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${method} ${dbPath} failed (${res.status}): ${errText}`);
  }

  return res.json();
}

async function loadPatientThresholds() {
  try {
    const remote = await rtdbRequest('GET', `/thresholds/${PATIENT_ID}`);
    if (remote && typeof remote === 'object') {
      activeThresholds = { ...DEFAULT_THRESHOLDS, ...remote };
      console.log('[THRESHOLDS] Loaded live thresholds from Firebase RTDB.');
    } else {
      console.log('[THRESHOLDS] Using default clinical thresholds.');
    }
  } catch (err) {
    console.warn(`[THRESHOLDS] Could not load RTDB thresholds (${err.message}); using defaults.`);
  }
}

// ------------------------------------------------------------------------------
// 4. Serial Telemetry Parser & Firebase Publisher
// ------------------------------------------------------------------------------
function parseTelemetryLine(line) {
  if (!line.includes('[TELEMETRY]')) {
    return null;
  }

  let heartRate = null;
  const hrMatch = line.match(/\bHR:\s*(\d+)\s*BPM\b/i);
  if (hrMatch) {
    const parsedHr = Number(hrMatch[1]);
    if (Number.isFinite(parsedHr) && parsedHr >= 30 && parsedHr <= 220) {
      heartRate = parsedHr;
    }
  }

  let temperature = null;
  let rawTempOutOfRtdbRange = false;
  if (!/\bTemp:\s*DISCONNECTED\b/i.test(line)) {
    const tempMatch = line.match(/\bTemp:\s*(-?\d+(?:\.\d+)?)\s*°?C\b/i);
    if (tempMatch) {
      const parsedTemp = Number(tempMatch[1]);
      if (Number.isFinite(parsedTemp) && parsedTemp >= 25.0 && parsedTemp <= 45.0) {
        temperature = Number(parsedTemp.toFixed(1));
      } else if (Number.isFinite(parsedTemp) && parsedTemp > -100) {
        rawTempOutOfRtdbRange = true;
      }
    }
  }

  return { heartRate, temperature, rawTempOutOfRtdbRange };
}

let lastPublishTime = 0;
let lastHistoryTime = 0;
let warnedSub25Temp = false;
const lastAlertSentAt = {
  HEART_RATE: 0,
  TEMPERATURE: 0,
};

async function maybeCreateAlert(parameter, value, severity, message, now) {
  if (severity !== 'WARNING' && severity !== 'ABNORMAL') return;
  if (now - lastAlertSentAt[parameter] < ALERT_COOLDOWN_MS) return;

  lastAlertSentAt[parameter] = now;
  const alertId = `alt_${now}_${parameter === 'HEART_RATE' ? 'hr' : 'temp'}`;
  const payload = {
    alertId,
    patientId: PATIENT_ID,
    parameter,
    value,
    severity,
    message,
    timestamp: now,
    acknowledged: false,
  };

  try {
    await rtdbRequest('PUT', `/alerts/${PATIENT_ID}/${alertId}`, payload);
    console.log(`[ALERT] Created ${severity} alert for ${parameter}: ${value}`);
  } catch (err) {
    console.error(`[ALERT] Failed to write alert: ${err.message}`);
  }
}

async function handleTelemetryLine(line) {
  const parsed = parseTelemetryLine(line);
  if (!parsed) return;

  const { heartRate, temperature, rawTempOutOfRtdbRange } = parsed;
  if (rawTempOutOfRtdbRange && !warnedSub25Temp) {
    warnedSub25Temp = true;
    console.warn(
      '[BRIDGE] Note: Temperature below 25.0°C (or > 45.0°C) is sent as null to match database.rules.json bounds (25.0–45.0°C).'
    );
  }

  const now = Date.now();
  if (now - lastPublishTime < TELEMETRY_THROTTLE_MS) {
    return;
  }
  lastPublishTime = now;

  const sensorsActive = heartRate !== null || temperature !== null;

  try {
    // 1. Always update device heartbeat
    await rtdbRequest('PUT', `/devices/${DEVICE_ID}`, {
      deviceId: DEVICE_ID,
      status: sensorsActive ? 'ONLINE' : 'STANDBY',
      lastSeen: now,
    });

    // 2. Publish vitals when valid Heart Rate is present (schema requires heartRate 30..220)
    if (heartRate !== null) {
      const hrStatus = evaluateHeartRateStatus(heartRate, activeThresholds);
      const tempStatus = evaluateTemperatureStatus(temperature, activeThresholds);
      const overallStatus = evaluateOverallStatus(hrStatus, tempStatus);

      await rtdbRequest('PUT', `/vitals/latest/${PATIENT_ID}`, {
        patientId: PATIENT_ID,
        deviceId: DEVICE_ID,
        heartRate,
        temperature,
        status: overallStatus,
        timestamp: now,
      });

      // 3. Append historical reading every 15s for Recharts trend graphs
      if (now - lastHistoryTime >= HISTORY_INTERVAL_MS) {
        lastHistoryTime = now;
        await rtdbRequest('POST', `/vitals/history/${PATIENT_ID}`, {
          heartRate,
          temperature,
          status: overallStatus,
          timestamp: now,
        });
      }

      // 4. Evaluate and dispatch clinical alerts if thresholds breached
      if (hrStatus === 'WARNING' || hrStatus === 'ABNORMAL') {
        const msg =
          hrStatus === 'ABNORMAL'
            ? `Critical Heart Rate: ${heartRate} BPM outside normal clinical threshold`
            : `Borderline Heart Rate: ${heartRate} BPM approaching threshold limit`;
        await maybeCreateAlert('HEART_RATE', heartRate, hrStatus, msg, now);
      }

      if (temperature !== null && (tempStatus === 'WARNING' || tempStatus === 'ABNORMAL')) {
        const msg =
          tempStatus === 'ABNORMAL'
            ? `Critical Body Temperature: ${temperature.toFixed(1)} °C outside normal clinical threshold`
            : `Borderline Body Temperature: ${temperature.toFixed(1)} °C approaching threshold limit`;
        await maybeCreateAlert('TEMPERATURE', temperature, tempStatus, msg, now);
      }

      console.log(
        `[SYNC] OK | HR: ${heartRate} BPM | Temp: ${temperature !== null ? `${temperature.toFixed(1)} °C` : 'null'} | Status: ${overallStatus}`
      );
    } else {
      console.log('[SYNC] Heartbeat OK (awaiting valid finger pulse 30–220 BPM)');
    }
  } catch (err) {
    console.error(`[SYNC ERROR] ${err.message}`);
  }
}

// ------------------------------------------------------------------------------
// 5. Startup
// ------------------------------------------------------------------------------
async function main() {
  console.log('==================================================================');
  console.log(' IoT Patient Monitor — USB Serial-to-Firebase Bridge');
  console.log(` Serial Port: ${SERIAL_PORT} @ ${SERIAL_BAUD} baud`);
  console.log(` Firebase DB: ${FIREBASE_DATABASE_URL}`);
  console.log(` Target:      ${PATIENT_ID} <- ${DEVICE_ID}`);
  console.log('==================================================================');

  await signInDoctor();
  await loadPatientThresholds();

  const port = new SerialPort({
    path: SERIAL_PORT,
    baudRate: SERIAL_BAUD,
    autoOpen: false,
  });

  const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

  port.open((err) => {
    if (err) {
      console.error(`[SERIAL] Failed to open ${SERIAL_PORT}: ${err.message}`);
      console.error('[SERIAL] Close Arduino IDE Serial Monitor if it is currently using this port.');
      process.exit(1);
    }
    console.log(`[SERIAL] Listening on ${SERIAL_PORT} @ ${SERIAL_BAUD} baud...`);
  });

  parser.on('data', (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    if (line.includes('[TELEMETRY]')) {
      handleTelemetryLine(line);
    } else {
      console.log(`[ESP8266] ${line}`);
    }
  });

  port.on('error', (err) => {
    console.error(`[SERIAL ERROR] ${err.message}`);
  });

  port.on('close', () => {
    console.warn('[SERIAL] Port closed.');
  });

  process.on('SIGINT', () => {
    console.log('\n[BRIDGE] Shutting down...');
    if (port.isOpen) {
      port.close(() => process.exit(0));
    } else {
      process.exit(0);
    }
  });
}

main().catch((err) => {
  console.error('[BRIDGE FATAL]', err);
  process.exit(1);
});
