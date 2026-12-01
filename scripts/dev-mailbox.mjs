// LOCAL ONLY. Shows the "emails" Cognito would have sent: sign-in codes, invitation temporary
// passwords and password-reset codes, read from the SQS codes queue in the AWS Emulator.
// Messages stay in the queue (shown again next time) unless --clear is given.
// Usage: npm run mailbox [-- --email someone@x.com] [-- --watch] [-- --clear]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import awsLocal from '../lib/aws-local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const watch = args.includes('--watch');
const clear = args.includes('--clear');
const only = args.includes('--email') ? args[args.indexOf('--email') + 1]?.toLowerCase() : null;
const LABEL = {
  CustomEmailSender_AdminCreateUser: 'invitation, temporary password',
  CustomEmailSender_ResendCode: 'resent code',
  CustomEmailSender_Authentication: 'sign-in code',
  CustomEmailSender_ForgotPassword: 'password reset code',
  CustomEmailSender_SignUp: 'sign-up code',
  CustomEmailSender_UpdateUserAttribute: 'email change code',
  CustomEmailSender_VerifyUserAttribute: 'email verification code'
};

let env;
try { env = JSON.parse(fs.readFileSync(path.join(ROOT, 'env.auth.local.json'), 'utf8')); }
catch { console.error('env.auth.local.json missing: run "npm run seed:auth" first.'); process.exit(1); }
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const sqs = new SQSClient(sdk);

let shown = 0;
const seen = new Set(); // peeked messages come back on every receive: show each once
do {
  const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, MaxNumberOfMessages: 10, WaitTimeSeconds: watch ? 20 : 1,
    // Peek: VisibilityTimeout 0 leaves each message visible for the next reader.
    VisibilityTimeout: 0, MessageSystemAttributeNames: ['SentTimestamp'] }));
  const fresh = (r.Messages || []).filter((m) => !seen.has(m.MessageId));
  for (const m of fresh) {
    seen.add(m.MessageId);
    const msg = JSON.parse(m.Body);
    if (only && (msg.email || '').toLowerCase() !== only) continue; // leave it for someone else
    const when = new Date(Number(m.Attributes?.SentTimestamp) || Date.now()).toLocaleTimeString();
    console.log(msg.ok
      ? `${when}  ${msg.email}  ${LABEL[msg.triggerSource] || msg.triggerSource}:  ${msg.code}`
      : `${when}  ${msg.email}  ${msg.triggerSource}: could not decrypt (${msg.error?.split('\n')[0]})`);
    if (clear) await sqs.send(new DeleteMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, ReceiptHandle: m.ReceiptHandle }));
    shown++;
  }
  if (!watch && !fresh.length) break;
  if (watch && !fresh.length) await new Promise((res) => setTimeout(res, 2000));
} while (true);
if (!watch && !shown) console.log('mailbox empty');
