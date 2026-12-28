import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.dirname(new URL(import.meta.url).pathname);
const zipPath = path.join(root, "langleaf.zip");
const keyPath = path.join(root, "extension-key.pem");
const crxPath = path.join(root, "langleaf.crx");

function encodeVarint(num) {
  const bytes = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

function encodeBytesField(fieldNumber, buf) {
  const tag = (fieldNumber << 3) | 2;
  return Buffer.concat([encodeVarint(tag), encodeVarint(buf.length), buf]);
}

function toExtensionId(crxIdBytes) {
  const alphabet = "abcdefghijklmnop";
  let out = "";
  for (const byte of crxIdBytes) {
    out += alphabet[(byte >> 4) & 0x0f];
    out += alphabet[byte & 0x0f];
  }
  return out;
}

if (!fs.existsSync(zipPath)) {
  throw new Error(`Zip archive not found at ${zipPath}. Run ./build.sh first.`);
}

let privateKeyPem;
if (fs.existsSync(keyPath)) {
  privateKeyPem = fs.readFileSync(keyPath, "utf8");
} else {
  const pair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  privateKeyPem = pair.privateKey;
  fs.writeFileSync(keyPath, privateKeyPem, { mode: 0o600 });
}

const privateKey = crypto.createPrivateKey(privateKeyPem);
const publicKeyDer = crypto
  .createPublicKey(privateKey)
  .export({ type: "spki", format: "der" });

const zipBytes = fs.readFileSync(zipPath);

// crx_id = first 16 bytes of SHA-256(DER SubjectPublicKeyInfo)
const crxId = crypto.createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
const signedHeaderData = encodeBytesField(1, crxId);

// Signature input per CRX3 spec
const prefix = Buffer.from("CRX3 SignedData\0", "ascii");
const signedHeaderLen = Buffer.alloc(4);
signedHeaderLen.writeUInt32LE(signedHeaderData.length, 0);

const signer = crypto.createSign("RSA-SHA256");
signer.update(prefix);
signer.update(signedHeaderLen);
signer.update(signedHeaderData);
signer.update(zipBytes);
const signature = signer.sign(privateKey);

// Self-verify signature before writing output
const verifier = crypto.createVerify("RSA-SHA256");
verifier.update(prefix);
verifier.update(signedHeaderLen);
verifier.update(signedHeaderData);
verifier.update(zipBytes);
const publicKeyObj = crypto.createPublicKey({ key: publicKeyDer, format: "der", type: "spki" });
if (!verifier.verify(publicKeyObj, signature)) {
  throw new Error("CRX3 signature verification failed");
}

const asymmetricProof = Buffer.concat([
  encodeBytesField(1, publicKeyDer),
  encodeBytesField(2, signature),
]);
const crxHeader = Buffer.concat([
  encodeBytesField(2, asymmetricProof),
  encodeBytesField(10000, signedHeaderData),
]);

const magic = Buffer.from("Cr24", "ascii");
const version = Buffer.alloc(4);
version.writeUInt32LE(3, 0);
const headerLen = Buffer.alloc(4);
headerLen.writeUInt32LE(crxHeader.length, 0);

const crxBytes = Buffer.concat([magic, version, headerLen, crxHeader, zipBytes]);
fs.writeFileSync(crxPath, crxBytes);

const sizeBytes = crxBytes.length;
const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2);
const sizeKiB = (sizeBytes / 1024).toFixed(1);
console.log(
  JSON.stringify(
    {
      crxPath,
      keyPath,
      extensionId: toExtensionId(crxId),
      crxSizeBytes: sizeBytes,
      crxSizeKiB: Number(sizeKiB),
      crxSizeMB: Number(sizeMB),
      zipSizeBytes: zipBytes.length,
      headerBytes: crxHeader.length,
      signatureVerified: true,
    },
    null,
    2,
  ),
);
