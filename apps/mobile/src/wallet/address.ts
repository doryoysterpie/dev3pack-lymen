// Wallet account address (E-09). Pure module.
//
// The Mobile Wallet Adapter protocol returns an account address as the base64
// of the public key (Base64EncodedAddress in
// @solana-mobile/mobile-wallet-adapter-protocol 3.0.2, lib/types/index.d.ts).
// A wallet-standard account carries the key bytes as publicKey instead.

import { decodeBase64, encodeBase58 } from "@limen/preflight";

export interface WalletAccountLike {
  readonly address: string;
  readonly publicKey?: ArrayLike<number>;
}

/** The account's base58 address, or null when it does not hold 32 bytes. */
export function walletAddress(account: WalletAccountLike): string | null {
  if (typeof account !== "object" || account === null) return null;
  if (account.publicKey !== undefined) {
    const raw = account.publicKey;
    if (typeof raw !== "object" || raw === null || raw.length !== 32) {
      return null;
    }
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      const byte = raw[i];
      if (
        typeof byte !== "number" ||
        !Number.isInteger(byte) ||
        byte < 0 ||
        byte > 255
      ) {
        return null;
      }
      bytes[i] = byte;
    }
    return encodeBase58(bytes);
  }
  if (typeof account.address !== "string") return null;
  const bytes = decodeBase64(account.address);
  return bytes !== null && bytes.length === 32 ? encodeBase58(bytes) : null;
}
