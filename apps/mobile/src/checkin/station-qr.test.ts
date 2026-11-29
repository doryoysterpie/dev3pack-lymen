// E-05 app half: the device verifies E-03's fixture station QRs to the answers E-03's own
// verifier gives. Ed25519 here is node:crypto; on the device it is the library passed in.
import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  issueStationQr,
  stationAllowlist,
  verifyStationQr,
  type StationSigner,
} from "../../../../services/api/src/station-qr.ts";
import { ed25519Verify } from "./ed25519.ts";
import { verifyStationQrOnDevice, type Ed25519Verify } from "./station-qr.ts";

const FIXTURE = JSON.parse(
  readFileSync(
    new URL("../../../../fixtures/station-qr/e05-app.json", import.meta.url),
    "utf8",
  ),
) as {
  issued_at: number;
  nonce: string;
  organizer_signer_id: string;
  stranger_signer_id: string;
  valid: string;
  stranger: string;
  tampered: string;
  cut_short: string;
  cut_at_end: string;
};
const T = FIXTURE.issued_at;
const ALLOWLIST = new Set([FIXTURE.organizer_signer_id]);

const nodeVerify: Ed25519Verify = (publicKey, message, signature) =>
  verify(
    null,
    message,
    createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        publicKey,
      ]),
      format: "der",
      type: "spki",
    }),
    signature,
  );

const reasonAt = (
  text: string,
  now: number,
  allowlist: ReadonlySet<string> = ALLOWLIST,
) => {
  const r = verifyStationQrOnDevice(text, {
    allowlist,
    nowMs: Math.round(now * 1000),
    verify: nodeVerify,
  });
  return r.ok ? "ok" : r.reason;
};

test("the valid fixture QR verifies to exactly the payload E-03 issued", () => {
  assert.deepEqual(
    verifyStationQrOnDevice(FIXTURE.valid, {
      allowlist: ALLOWLIST,
      nowMs: (T + 30) * 1000,
      verify: nodeVerify,
    }),
    {
      ok: true,
      payload: {
        station: "st-front",
        session: "day-2",
        nonce: FIXTURE.nonce,
        issued_at: T,
        expires_at: T + 60,
      },
      signer: FIXTURE.organizer_signer_id,
    },
  );
});

test("an expired QR is refused: ok at 60 s, expired at 61 s", () => {
  assert.equal(reasonAt(FIXTURE.valid, T), "ok");
  assert.equal(reasonAt(FIXTURE.valid, T + 60), "ok");
  assert.equal(reasonAt(FIXTURE.valid, T + 61), "expired");
  // Measured in milliseconds, as E-03 measures it.
  assert.equal(reasonAt(FIXTURE.valid, T + 60.001), "expired");
  assert.equal(reasonAt(FIXTURE.valid, T + 60.999), "expired");
  assert.equal(reasonAt(FIXTURE.valid, T - 6), "not_yet_valid");
});

test("a QR cut short by its session's end is refused from its expires_at on, as E-03 does", () => {
  // Issued at T with expires_at T + 30: the session ends then, and the API issues for the next
  // session (or none) from that instant, so the QR is refused at it, not 1 ms later.
  assert.equal(reasonAt(FIXTURE.cut_short, T + 30 - 0.001), "ok");
  assert.equal(reasonAt(FIXTURE.cut_short, T + 30), "expired");
  // E-03 cuts a QR whose 60 s would end exactly at the session's end to 59 s, so it reads as
  // cut short too and is refused from T + 59.
  assert.equal(reasonAt(FIXTURE.cut_at_end, T + 59 - 0.001), "ok");
  assert.equal(reasonAt(FIXTURE.cut_at_end, T + 59), "expired");
  // A full-length QR keeps its 60 s: ok at exactly 60,000 ms, expired 1 ms later.
  assert.equal(reasonAt(FIXTURE.valid, T + 60), "ok");
  assert.equal(reasonAt(FIXTURE.valid, T + 60.001), "expired");
});

test("a QR with one payload byte changed is refused as bad_signature", () => {
  assert.equal(reasonAt(FIXTURE.tampered, T), "bad_signature");
});

test("no QR with one character changed, to any base64url character or a dot, is accepted, at every position", () => {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.";
  let tried = 0;
  let owed = 0;
  for (let i = 0; i < FIXTURE.valid.length; i++) {
    owed += alphabet.length - (alphabet.includes(FIXTURE.valid[i]!) ? 1 : 0);
    for (const c of alphabet) {
      if (FIXTURE.valid[i] === c) continue;
      const changed =
        FIXTURE.valid.slice(0, i) + c + FIXTURE.valid.slice(i + 1);
      assert.notEqual(
        reasonAt(changed, T),
        "ok",
        `character ${i} changed to ${c}`,
      );
      tried++;
    }
  }
  // Every position, every character but the one already there.
  assert.equal(tried, owed);
});

/**
 * The backend test's 15 QRs (services/api/src/station-qr.test.ts, respelledPayloadQrs): a
 * 121-byte payload re-spelled in its last character, each signed over its own text by the
 * organizer key, RFC 8032 TEST 1. Ed25519 signing is deterministic, so the same SHA-256 shows they
 * are the same 15 texts.
 */
const RESPELLED_PAYLOAD_QRS_SHA256 =
  "febf959a807543922f905199635de4b09c6913e9fdb26e84bba654cc26f946f9";
function respelledPayloadQrs(): string[] {
  const organizer = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(
        "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "hex",
      ),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const json =
    '{"station":"st-front","session":"day-21","nonce":"AAECAwQFBgcICQoLDA0ODw","issued_at":1795000000,"expires_at":1795000060}';
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const canonical = Buffer.from(json, "utf8").toString("base64url");
  const qrs: string[] = [];
  for (const c of alphabet) {
    const payload = canonical.slice(0, -1) + c;
    if (
      payload === canonical ||
      Buffer.from(payload, "base64url").toString("utf8") !== json
    )
      continue;
    const message = `limen:station:v1.${payload}`;
    const signature = sign(null, Buffer.from(message, "ascii"), organizer);
    qrs.push(
      `${message}.${FIXTURE.organizer_signer_id}.${signature.toString("base64url")}`,
    );
  }
  return qrs;
}

test("a payload re-spelled in non-canonical base64url, or empty, is refused as malformed before the signature, as E-03's verifier refuses it at e1ee9b3", () => {
  const qrs = respelledPayloadQrs();
  assert.equal(qrs.length, 15);
  assert.equal(
    createHash("sha256").update(qrs.join("\n")).digest("hex"),
    RESPELLED_PAYLOAD_QRS_SHA256,
  );
  for (const qr of qrs)
    assert.equal(reasonAt(qr, 1_795_000_010), "malformed", qr);
  // An empty payload is no base64url spelling at all.
  const [head, , ...rest] = FIXTURE.valid.split(".");
  assert.equal(reasonAt([head, "", ...rest].join("."), T), "malformed");
});

test("a signed payload that repeats a key is refused as invalid_payload, as the backend refuses it", () => {
  // The backend test's QR (services/api/src/station-qr.test.ts, repeatedSessionQr): the session
  // named twice, signed by the organizer key. The same SHA-256 shows it is the same text.
  const organizer = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(
        "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "hex",
      ),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const json =
    '{"station":"st-front","session":"day-2","session":"day-3","nonce":"AAECAwQFBgcICQoLDA0ODw","issued_at":1795000000,"expires_at":1795000060}';
  const message = `limen:station:v1.${Buffer.from(json, "utf8").toString("base64url")}`;
  const qr = `${message}.${FIXTURE.organizer_signer_id}.${sign(null, Buffer.from(message, "ascii"), organizer).toString("base64url")}`;
  assert.equal(
    createHash("sha256").update(qr).digest("hex"),
    "feffa49047995ec2b47a045f51228298712d5f0c61f09b84ccb9d6ea03bca5a2",
  );
  assert.equal(reasonAt(qr, 1_795_000_010), "invalid_payload");
});

test("a QR signed by a key off the allowlist is refused as signer_not_allowlisted", () => {
  assert.equal(reasonAt(FIXTURE.stranger, T), "signer_not_allowlisted");
  // The same QR passes once its key is allowlisted, so the allowlist is what refused it.
  assert.equal(
    reasonAt(FIXTURE.stranger, T, new Set([FIXTURE.stranger_signer_id])),
    "ok",
  );
  assert.equal(reasonAt(FIXTURE.valid, T, new Set()), "signer_not_allowlisted");
});

test("other text and wrong shapes are refused with the owed reason, and a verifier that throws is no bad signature", () => {
  assert.equal(reasonAt("https://example.com/", T), "not_station_qr");
  assert.equal(reasonAt(`${FIXTURE.valid}.x`, T), "malformed");
  assert.equal(
    reasonAt(
      FIXTURE.valid.replace("limen:station:v1.", "limen:station:v2."),
      T,
    ),
    "unsupported_version",
  );
  const throwing = verifyStationQrOnDevice(FIXTURE.valid, {
    allowlist: ALLOWLIST,
    nowMs: T * 1000,
    verify: () => {
      throw new Error("library failure");
    },
  });
  // The check could not run, so the QR is refused as unchecked, not as badly signed.
  assert.deepEqual(throwing, { ok: false, reason: "verify_failed" });
});

test("with no usable clock the device fails closed, as E-03 does: missing, NaN or infinite nowMs is invalid_clock", () => {
  const verdict = (nowMs: unknown) => {
    const r = verifyStationQrOnDevice(FIXTURE.valid, {
      allowlist: ALLOWLIST,
      nowMs: nowMs as number,
      verify: nodeVerify,
    });
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(verdict(T * 1000), "ok");
  for (const nowMs of [
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.equal(verdict(nowMs), "invalid_clock", String(nowMs));
  }
});

test("in-tree parity: backend verifyStationQr and app verifyStationQrOnDevice give identical answers across canonical and re-spelled payloads", () => {
  const organizerKey: StationSigner = {
    publicKey: Buffer.from(
      "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
      "hex",
    ),
    privateKey: createPrivateKey({
      key: Buffer.concat([
        Buffer.from("302e020100300506032b657004220420", "hex"),
        Buffer.from(
          "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
          "hex",
        ),
      ]),
      format: "der",
      type: "pkcs8",
    }),
  };
  const allowlist = stationAllowlist([organizerKey.publicKey]);
  const b64Alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const editAlphabet = `${b64Alphabet}.`;

  const signRaw = (payloadSegment: string): string => {
    const message = `limen:station:v1.${payloadSegment}`;
    const sig = sign(
      null,
      Buffer.from(message, "ascii"),
      organizerKey.privateKey,
    ).toString("base64url");
    return `${message}.${FIXTURE.organizer_signer_id}.${sig}`;
  };
  const signJson = (json: string): string =>
    signRaw(Buffer.from(json, "utf8").toString("base64url"));

  // Canonical QRs covering all three payload byte-length mod-3 classes, cut-short windows,
  // stranger/tampered fixtures, repeated keys, invalid fields and non-station strings.
  const canonicalIssued = ["day-2", "day-22", "day-222"].map(
    (session) =>
      issueStationQr({
        station: "st-front",
        session,
        now: T,
        signer: organizerKey,
        nonce: FIXTURE.nonce,
      }).text,
  );

  const qrs: string[] = [
    ...canonicalIssued,
    FIXTURE.valid,
    FIXTURE.stranger,
    FIXTURE.tampered,
    FIXTURE.cut_short,
    FIXTURE.cut_at_end,
    ...respelledPayloadQrs(),
    signJson(
      '{"station":"st-front","session":"day-2","session":"day-3","nonce":"AAECAwQFBgcICQoLDA0ODw","issued_at":1795000000,"expires_at":1795000060}',
    ),
    signJson("{not json"),
    signJson(
      `{"station":"st-front","session":"day-2","nonce":"${FIXTURE.nonce}","issued_at":${T},"expires_at":${T + 3600}}`,
    ),
    signJson(
      `{"station":"st-front","session":"day-2","nonce":"AAECAwQFBgcICQoLDA0ODx","issued_at":${T},"expires_at":${T + 60}}`,
    ),
    "https://example.com/",
    "limen:station:v2.a.b.c",
    `${FIXTURE.valid}.extra`,
    `${FIXTURE.valid}${"A".repeat(1024)}`,
  ];

  // Re-spelled payloads (both padding-bit and incomplete-group spellings across mod-3 classes,
  // both with original signature and re-signed by the organizer), re-spelled signers/signatures,
  // and each segment empty.
  for (const baseQr of canonicalIssued) {
    const [head, payload, signer, signature] = baseQr.split(".") as [
      string,
      string,
      string,
      string,
    ];
    const payloadBytes = Buffer.from(payload, "base64url");
    for (const candidate of [
      ...[...b64Alphabet].map((c) => payload + c),
      ...[...b64Alphabet].map((c) => payload.slice(0, -1) + c),
    ]) {
      if (
        candidate === payload ||
        !Buffer.from(candidate, "base64url").equals(payloadBytes)
      ) {
        continue;
      }
      qrs.push([head, candidate, signer, signature].join("."));
      qrs.push(signRaw(candidate));
    }

    for (const [idx, seg] of [
      [2, signer],
      [3, signature],
    ] as const) {
      const segBytes = Buffer.from(seg, "base64url");
      for (const c of b64Alphabet) {
        const variant = seg.slice(0, -1) + c;
        if (
          variant === seg ||
          !Buffer.from(variant, "base64url").equals(segBytes)
        ) {
          continue;
        }
        const parts = [head, payload, signer, signature];
        parts[idx] = variant;
        qrs.push(parts.join("."));
      }
    }

    for (let idx = 0; idx < 4; idx++) {
      const parts = [head, payload, signer, signature];
      parts[idx] = "";
      qrs.push(parts.join("."));
    }
  }

  const singleCharMutations: string[] = [];
  // Every single-character mutation of FIXTURE.valid across base64url + dot.
  for (let i = 0; i < FIXTURE.valid.length; i++) {
    for (const c of editAlphabet) {
      if (FIXTURE.valid[i] === c) continue;
      singleCharMutations.push(
        FIXTURE.valid.slice(0, i) + c + FIXTURE.valid.slice(i + 1),
      );
    }
  }

  assert.ok(
    qrs.length + singleCharMutations.length > 18_000,
    `expected >18k QR spellings, got ${qrs.length + singleCharMutations.length}`,
  );

  const atMs = (T + 10) * 1000;
  for (const qr of qrs) {
    const backend = verifyStationQr(qr, { allowlist, nowMs: atMs });
    const device = verifyStationQrOnDevice(qr, {
      allowlist,
      nowMs: atMs,
      verify: ed25519Verify,
    });
    assert.deepEqual(device, backend, qr);
  }
  for (const qr of singleCharMutations) {
    const backend = verifyStationQr(qr, { allowlist, nowMs: atMs });
    const device = verifyStationQrOnDevice(qr, {
      allowlist,
      nowMs: atMs,
      verify: nodeVerify,
    });
    assert.deepEqual(device, backend, qr);
  }

  // Time boundaries and unusable clocks on canonical QRs also agree identically.
  for (const qr of [FIXTURE.valid, FIXTURE.cut_short, FIXTURE.cut_at_end]) {
    for (const nowMs of [
      (T - 6) * 1000,
      (T - 5) * 1000,
      T * 1000,
      (T + 30) * 1000 - 1,
      (T + 30) * 1000,
      (T + 59) * 1000 - 1,
      (T + 59) * 1000,
      (T + 60) * 1000,
      (T + 60) * 1000 + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      assert.deepEqual(
        verifyStationQrOnDevice(qr, {
          allowlist,
          nowMs,
          verify: ed25519Verify,
        }),
        verifyStationQr(qr, { allowlist, nowMs }),
        `${qr.slice(0, 32)} @ ${String(nowMs)}`,
      );
    }
  }
});
