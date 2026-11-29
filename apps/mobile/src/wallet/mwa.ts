// Mobile Wallet Adapter calls (E-09). In production transact opens the native
// adapter on Android; tests pass a session runner in its place.

import { transact } from "@solana-mobile/mobile-wallet-adapter-protocol";

import { APP_IDENTITY, WALLET_CHAIN } from "../config.ts";
import { decodeBase64, encodeBase58 } from "@limen/preflight";
import { walletAddress } from "./address.ts";

export interface WalletSession {
  readonly address: string;
  readonly authToken: string;
}

export class WalletError extends Error {}

/** Asks the wallet to connect on devnet and returns its first account. */
export async function connectWallet(
  run: typeof transact = transact,
): Promise<WalletSession> {
  try {
    return await run(async (wallet) => {
      let auth;
      try {
        auth = await wallet.authorize({
          identity: APP_IDENTITY,
          chain: WALLET_CHAIN,
        });
      } catch {
        throw new WalletError("wallet authorization did not complete");
      }
      const first = Array.isArray(auth?.accounts)
        ? auth.accounts[0]
        : undefined;
      const address = first === undefined ? null : walletAddress(first);
      if (address === null) {
        throw new WalletError("the wallet gave no readable account");
      }
      return {
        address,
        authToken: typeof auth.auth_token === "string" ? auth.auth_token : "",
      };
    });
  } catch (error) {
    if (error instanceof WalletError) throw error;
    throw new WalletError("wallet authorization did not complete");
  }
}

/**
 * Hands the transaction to the wallet to sign and send, and returns the
 * signature in base58. Refuses when the wallet gives no readable account,
 * answers with a different account than the one checked, or gives no readable
 * 64-byte signature.
 */
export async function signAndSend(
  session: WalletSession,
  transactionBase64: string,
  run: typeof transact = transact,
): Promise<string> {
  try {
    return await run(async (wallet) => {
      let auth;
      try {
        auth = await wallet.authorize({
          identity: APP_IDENTITY,
          chain: WALLET_CHAIN,
          auth_token: session.authToken,
        });
      } catch {
        throw new WalletError("wallet authorization did not complete");
      }
      const first = Array.isArray(auth?.accounts)
        ? auth.accounts[0]
        : undefined;
      const address = first === undefined ? null : walletAddress(first);
      if (address === null) {
        throw new WalletError("the wallet gave no readable account");
      }
      if (address !== session.address) {
        throw new WalletError(
          "the wallet answered with a different account than the one checked",
        );
      }
      let signed;
      try {
        signed = await wallet.signAndSendTransactions({
          payloads: [transactionBase64],
        });
      } catch {
        throw new WalletError("wallet sign-and-send did not complete");
      }
      const rawSignature = Array.isArray(signed?.signatures)
        ? signed.signatures[0]
        : undefined;
      if (rawSignature === undefined) {
        throw new WalletError("the wallet returned no signature");
      }
      const signature =
        typeof rawSignature === "string" ? decodeBase64(rawSignature) : null;
      if (signature === null) {
        throw new WalletError("the wallet gave no readable signature");
      }
      if (signature.length !== 64) {
        throw new WalletError(
          "the wallet returned a signature of the wrong length",
        );
      }
      return encodeBase58(signature);
    });
  } catch (error) {
    if (error instanceof WalletError) throw error;
    throw new WalletError("the wallet session did not complete");
  }
}
