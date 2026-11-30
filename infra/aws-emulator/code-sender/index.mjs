// LOCAL ONLY: CustomEmailSender trigger for the user pool in the AWS Emulator.
// Cognito encrypts each code (sign-in OTP, temporary password, reset code) with the AWS Encryption SDK.
// This decrypts it with KMS + node:crypto (no packaged dependency) and posts it to the SQS codes queue,
// which tests and `npm run mailbox` read, so no email leaves the PC. Prod sends email through SES instead.
// Adapted from the AWS Emulator evaluation suite (cognito-idp__kms__lambda__sqs checks).
import { KMSClient, DecryptCommand } from "@aws-sdk/client-kms";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import crypto from "node:crypto";
const kms = new KMSClient({}), sqs = new SQSClient({});
const SUITES = { 0x0014:[16,null,false],0x0046:[24,null,false],0x0078:[32,null,false],0x0114:[16,"sha256",false],0x0146:[24,"sha256",false],0x0178:[32,"sha256",false],0x0214:[16,"sha256",false],0x0346:[24,"sha384",false],0x0378:[32,"sha384",false],0x0478:[32,"sha512",true],0x0578:[32,"sha512",true] };
function gcm(alg,key,iv,aad,ct,tag){const d=crypto.createDecipheriv(alg,key,iv,{authTagLength:16});d.setAAD(aad);d.setAuthTag(tag);return Buffer.concat([d.update(ct),d.final()]);}
async function decryptCode(b64){
  const buf=Buffer.from(b64,"base64");let off=0;
  const u8=()=>buf.readUInt8(off++),u16=()=>{const v=buf.readUInt16BE(off);off+=2;return v;},u32=()=>{const v=buf.readUInt32BE(off);off+=4;return v;},u64=()=>{const v=Number(buf.readBigUInt64BE(off));off+=8;return v;},take=n=>{const v=buf.subarray(off,off+n);off+=n;return v;};
  const version=u8(); if(version===0x01){if(u8()!==0x80)throw new Error("bad v1 type");} else if(version!==0x02) throw new Error("unknown version "+version);
  const suiteId=u16(),suite=SUITES[suiteId]; if(!suite) throw new Error("suite 0x"+suiteId.toString(16));
  const [keyLen,digest,committing]=suite; const messageId=take(version===0x01?16:32);
  const aadLen=u16(),ec={}; if(aadLen>0){const n=u16();for(let i=0;i<n;i++){const k=take(u16()).toString("utf8");ec[k]=take(u16()).toString("utf8");}}
  const edks=[]; const ne=u16(); for(let i=0;i<ne;i++) edks.push({provider:take(u16()).toString("utf8"),info:take(u16()).toString("utf8"),blob:Buffer.from(take(u16()))});
  const contentType=u8(); let ivLen=12,frameLen,commitment=null;
  if(version===0x01){take(4);ivLen=u8();frameLen=u32();} else {frameLen=u32();commitment=take(32);}
  const headerBody=buf.subarray(0,off),headerIv=version===0x01?take(ivLen):Buffer.alloc(12),headerTag=take(16);
  const edk=edks.find(e=>e.provider==="aws-kms"); if(!edk) throw new Error("no aws-kms edk");
  const dk=await kms.send(new DecryptCommand({CiphertextBlob:edk.blob,EncryptionContext:ec,KeyId:edk.info}));
  const dataKey=Buffer.from(dk.Plaintext); const sid=Buffer.alloc(2); sid.writeUInt16BE(suiteId); let key;
  if(committing){key=Buffer.from(crypto.hkdfSync(digest,dataKey,messageId,Buffer.concat([sid,Buffer.from("DERIVEKEY")]),keyLen));const ck=Buffer.from(crypto.hkdfSync(digest,dataKey,messageId,Buffer.from("COMMITKEY"),32));if(!crypto.timingSafeEqual(ck,commitment))throw new Error("commitment mismatch");}
  else if(digest){key=Buffer.from(crypto.hkdfSync(digest,dataKey,Buffer.alloc(0),Buffer.concat([sid,messageId]),keyLen));} else key=dataKey;
  const alg="aes-"+(keyLen*8)+"-gcm"; gcm(alg,key,headerIv,headerBody,Buffer.alloc(0),headerTag);
  const aadFor=(label,seq,len)=>{const s=Buffer.alloc(4);s.writeUInt32BE(seq);const l=Buffer.alloc(8);l.writeBigUInt64BE(BigInt(len));return Buffer.concat([messageId,Buffer.from(label),s,l]);};
  const parts=[];
  if(contentType===0x02){for(;;){let seq=u32();if(seq===0xFFFFFFFF){seq=u32();const iv=take(ivLen),len=u32(),ct=take(len),tag=take(16);parts.push(gcm(alg,key,iv,aadFor("AWSKMSEncryptionClient Final Frame",seq,len),ct,tag));break;}const iv=take(ivLen),ct=take(frameLen),tag=take(16);parts.push(gcm(alg,key,iv,aadFor("AWSKMSEncryptionClient Frame",seq,frameLen),ct,tag));}}
  else if(contentType===0x01){const iv=take(ivLen),len=u64(),ct=take(len),tag=take(16);parts.push(gcm(alg,key,iv,aadFor("AWSKMSEncryptionClient Single Block",1,len),ct,tag));}
  else throw new Error("content type "+contentType);
  return Buffer.concat(parts).toString("utf8");
}
export const handler = async (event) => {
  const out = { triggerSource: event.triggerSource, userName: event.userName, email: (event.request?.userAttributes||{}).email||null };
  try { out.code = await decryptCode(event.request.code); out.ok = true; } catch (e) { out.ok = false; out.error = String(e?.stack||e); }
  await sqs.send(new SendMessageCommand({ QueueUrl: process.env.CODE_QUEUE_URL, MessageBody: JSON.stringify(out) }));
};
