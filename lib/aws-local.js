// Client settings for the official AWS Emulator on the PC (https://127.0.0.1:9297).
// The owner copies ca.pem and emulator_credentials out of the container after each start into
// %USERPROFILE%\.aws\emulator\<port>\ (SigV4 auth stays on). Never used in AWS.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { NodeHttpHandler } = require('@smithy/node-http-handler');

const DEFAULT_PORT = 9297;

// Windows PowerShell `>` writes UTF-16LE with a BOM; accept that as well as ASCII/UTF-8.
function readText(file) {
  const b = fs.readFileSync(file);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return b.subarray(3).toString('utf8');
  return b.toString('utf8');
}

function emulatorDir(port = DEFAULT_PORT) {
  return process.env.AWS_EMULATOR_DIR || path.join(os.homedir(), '.aws', 'emulator', String(port));
}

// Returns { region, endpoint, credentials, requestHandler, agent, ca } for AWS SDK v3 clients.
// One Region for everything in the emulator (AWS guidance). us-east-1, because the emulator's DynamoDB
// rejects ap-southeast-7 (UnrecognizedClientException). Prod still runs in ap-southeast-7 (samconfig.toml).
const EMULATOR_REGION = process.env.AWS_EMULATOR_REGION || 'us-east-1';

function localAwsConfig({ port = Number(process.env.AWS_EMULATOR_PORT) || DEFAULT_PORT, region = EMULATOR_REGION } = {}) {
  const dir = emulatorDir(port);
  const caFile = path.join(dir, 'ca.pem');
  const credFile = path.join(dir, 'emulator_credentials');
  for (const f of [caFile, credFile]) {
    if (!fs.existsSync(f)) {
      throw new Error(`AWS Emulator file missing: ${f}\nStart the emulator and copy ca.pem and emulator_credentials out of the container (see compose.yaml).`);
    }
  }
  const ca = readText(caFile);
  const ini = readText(credFile);
  const id = /aws_access_key_id\s*=\s*(\S+)/.exec(ini);
  const secret = /aws_secret_access_key\s*=\s*(\S+)/.exec(ini);
  if (!id || !secret) throw new Error(`No keys found in ${credFile}`);
  const agent = new https.Agent({ ca, keepAlive: true });
  return {
    region,
    endpoint: `https://127.0.0.1:${port}`,
    credentials: { accessKeyId: id[1], secretAccessKey: secret[1] },
    requestHandler: new NodeHttpHandler({ httpsAgent: agent, connectionTimeout: 5000, requestTimeout: 30000 }),
    agent,
    ca
  };
}

// GET a JSON document from the emulator over its TLS (used for JWKS / discovery).
function getJson(url, agent) {
  return new Promise((resolve, reject) => {
    https.get(url, { agent }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); } catch { resolve({ status: res.statusCode, body }); }
      });
    }).on('error', reject);
  });
}

module.exports = { localAwsConfig, emulatorDir, readText, getJson, DEFAULT_PORT, EMULATOR_REGION };
