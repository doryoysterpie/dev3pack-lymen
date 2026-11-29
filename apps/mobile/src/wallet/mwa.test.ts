import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { decodePublicKey, encodeBase58, encodeBase64 } from "@limen/preflight";
import type { MobileWallet } from "@solana-mobile/mobile-wallet-adapter-protocol";

import { stoppedReason } from "../tx/request.ts";
import { connectWallet, signAndSend, type WalletSession } from "./mwa.ts";

const USER = "3vMQ3uubVTa1BQf9cQE5FETCDhSP5ZbLjfv87zvvMe7p";
const OTHER = "GsJrhpq3YeSBYmKAtkbQFjYN9EoLJvVJvfvs9pTQ84Hc";
const USER_BYTES = decodePublicKey(USER) ?? new Uint8Array();
const OTHER_BYTES = decodePublicKey(OTHER) ?? new Uint8Array();
const USER_BASE64 = encodeBase64(USER_BYTES);
const OTHER_BASE64 = encodeBase64(OTHER_BYTES);
const VALID_SIG_BYTES = new Uint8Array(64).fill(9);
const VALID_SIG_BASE64 = encodeBase64(VALID_SIG_BYTES);
const SHORT_SIG_BASE64 = encodeBase64(new Uint8Array(63).fill(9));
const LONG_SIG_BASE64 = encodeBase64(new Uint8Array(65).fill(9));

const SESSION: WalletSession = { address: USER, authToken: "token-1" };

type TransactFn = <T>(callback: (wallet: MobileWallet) => T) => Promise<T>;

function mockWallet(
  accounts: readonly { address: string; publicKey?: ArrayLike<number> }[],
  signatures: readonly string[] = [VALID_SIG_BASE64],
): TransactFn {
  return async (callback) =>
    callback({
      authorize: async () => ({
        accounts: accounts as never,
        auth_token: "token-2",
        wallet_uri_base: "",
      }),
      signAndSendTransactions: async () => ({
        signatures: signatures as string[],
      }),
    } as unknown as MobileWallet);
}

async function signStoppedReason(run: TransactFn): Promise<string> {
  try {
    await signAndSend(SESSION, "AQ==", run);
  } catch (error) {
    return stoppedReason(error);
  }
  return "sent";
}

async function connectStoppedReason(run: TransactFn): Promise<string> {
  try {
    await connectWallet(run);
  } catch (error) {
    return stoppedReason(error);
  }
  return "connected";
}

describe("the audit of 451aa8d, Major 1: wallet accounts and signatures on the Stopped screen", () => {
  it("reports no readable account when reauthorization gives an empty list or an unreadable address", async () => {
    assert.equal(
      await signStoppedReason(mockWallet([])),
      "the wallet gave no readable account",
    );
    assert.equal(
      await signStoppedReason(mockWallet([{ address: "QUJD" }])),
      "the wallet gave no readable account",
    );
    assert.equal(
      await signStoppedReason(mockWallet([{ address: "not base64!" }])),
      "the wallet gave no readable account",
    );
    assert.equal(
      await connectStoppedReason(mockWallet([])),
      "the wallet gave no readable account",
    );
    assert.equal(
      await connectStoppedReason(mockWallet([{ address: "QUJD" }])),
      "the wallet gave no readable account",
    );
  });

  it("reports a different account only when reauthorization gives a readable, different address", async () => {
    assert.equal(
      await signStoppedReason(mockWallet([{ address: OTHER_BASE64 }])),
      "the wallet answered with a different account than the one checked",
    );
    assert.equal(
      await signStoppedReason(
        mockWallet([{ address: "ignored", publicKey: OTHER_BYTES }]),
      ),
      "the wallet answered with a different account than the one checked",
    );
  });

  it("distinguishes an absent signature, an unreadable signature, and a signature of the wrong length", async () => {
    assert.equal(
      await signStoppedReason(mockWallet([{ address: USER_BASE64 }], [])),
      "the wallet returned no signature",
    );
    assert.equal(
      await signStoppedReason(
        mockWallet([{ address: USER_BASE64 }], ["not base64!"]),
      ),
      "the wallet gave no readable signature",
    );
    for (const wrongLength of ["", SHORT_SIG_BASE64, LONG_SIG_BASE64]) {
      assert.equal(
        await signStoppedReason(
          mockWallet([{ address: USER_BASE64 }], [wrongLength]),
        ),
        "the wallet returned a signature of the wrong length",
      );
    }
  });

  it("returns the base58 signature when reauthorization and signature checks pass, and fixed wording when wallet calls reject", async () => {
    assert.deepEqual(
      await connectWallet(mockWallet([{ address: USER_BASE64 }])),
      {
        address: USER,
        authToken: "token-2",
      },
    );
    assert.equal(
      await signAndSend(
        SESSION,
        "AQ==",
        mockWallet([{ address: USER_BASE64 }]),
      ),
      encodeBase58(VALID_SIG_BYTES),
    );
    assert.equal(
      await connectStoppedReason(async () => {
        throw new Error("external wallet text");
      }),
      "wallet authorization did not complete",
    );
    assert.equal(
      await signStoppedReason(async (callback) =>
        callback({
          authorize: async () => ({
            accounts: [{ address: USER_BASE64 }] as never,
            auth_token: "token-2",
            wallet_uri_base: "",
          }),
          signAndSendTransactions: async () => {
            throw new Error("external wallet text");
          },
        } as unknown as MobileWallet),
      ),
      "wallet sign-and-send did not complete",
    );
    assert.equal(
      await signStoppedReason(async () => {
        throw new Error("session dropped");
      }),
      "the wallet session did not complete",
    );
  });
});
